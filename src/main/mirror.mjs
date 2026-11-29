import { randomBytes } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { AdbServerClient } from '@yume-chan/adb';
import { AdbServerNodeTcpConnector } from '@yume-chan/adb-server-node-tcp';
import { AdbScrcpyClient, AdbScrcpyOptions3_3_3 } from '@yume-chan/adb-scrcpy';
import { AndroidKeyCode, AndroidKeyEventAction, AndroidKeyEventMeta, AndroidMotionEventAction, ScrcpyControlMessageSerializer } from '@yume-chan/scrcpy';
import { computeScrollDrag } from '../shared/phone-scroll.mjs';

const START_TIMEOUT_MS = 30_000;
const CONTROL_TIMEOUT_MS = 5_000;
const INJECT_TEXT_MAX_LENGTH = 300;
const PRINTABLE_ASCII = /^[\x20-\x7e]+$/;
const PROFILES = Object.freeze({
  preview: { maxSize: 480, maxFps: 10, videoBitRate: 750_000 },
  detail: { maxSize: 1080, maxFps: 30, videoBitRate: 4_000_000 },
});
const CTRL = AndroidKeyEventMeta.Ctrl | AndroidKeyEventMeta.CtrlLeft;
const SHIFT = AndroidKeyEventMeta.Shift | AndroidKeyEventMeta.ShiftLeft;
const KEYS = Object.freeze({
  HOME: { keyCode: AndroidKeyCode.AndroidHome },
  BACK: { keyCode: AndroidKeyCode.AndroidBack },
  ENTER: { keyCode: AndroidKeyCode.Enter },
  RECENTS: { keyCode: AndroidKeyCode.AndroidAppSwitch },
  DELETE: { keyCode: AndroidKeyCode.Backspace },
  FORWARD_DELETE: { keyCode: AndroidKeyCode.Delete },
  SPACE: { keyCode: AndroidKeyCode.Space },
  TAB: { keyCode: AndroidKeyCode.Tab },
  ARROW_UP: { keyCode: AndroidKeyCode.ArrowUp },
  ARROW_DOWN: { keyCode: AndroidKeyCode.ArrowDown },
  ARROW_LEFT: { keyCode: AndroidKeyCode.ArrowLeft },
  ARROW_RIGHT: { keyCode: AndroidKeyCode.ArrowRight },
  MOVE_HOME: { keyCode: AndroidKeyCode.Home },
  MOVE_END: { keyCode: AndroidKeyCode.End },
  PAGE_UP: { keyCode: AndroidKeyCode.PageUp },
  PAGE_DOWN: { keyCode: AndroidKeyCode.PageDown },
  VOLUME_UP: { keyCode: AndroidKeyCode.VolumeUp },
  VOLUME_DOWN: { keyCode: AndroidKeyCode.VolumeDown },
  SELECT_ALL: { keyCode: AndroidKeyCode.KeyA, metaState: CTRL },
  COPY: { keyCode: AndroidKeyCode.KeyC, metaState: CTRL },
  CUT: { keyCode: AndroidKeyCode.KeyX, metaState: CTRL },
  UNDO: { keyCode: AndroidKeyCode.KeyZ, metaState: CTRL },
  REDO: { keyCode: AndroidKeyCode.KeyZ, metaState: CTRL | SHIFT },
});

/** scrcpy's INJECT_TEXT caps at 300 bytes and relies on KeyCharacterMap ASCII events. */
export function shouldInjectAsciiText(text) {
  return typeof text === 'string' && text.length > 0 && text.length <= INJECT_TEXT_MAX_LENGTH && PRINTABLE_ASCII.test(text);
}
// One wheel notch is 1; scrcpy 3.x normalises the value by 16 on the wire.
const SCROLL_LIMIT = 16;

function timeout(promise, milliseconds, message) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => {
        const error = new Error(message);
        error.code = 'operation_timeout';
        reject(error);
      }, milliseconds);
    }),
  ]).finally(() => clearTimeout(timer));
}

// Drain protocol side channels so clipboard notifications cannot block ACKs.
function discard(stream) {
  if (!stream) return;
  void stream.pipeTo(new WritableStream({ write() {} })).catch(() => {});
}

/** A single official scrcpy 3.3.3 session; coordinates are video-stream pixels. */
export async function startMirror({
  serial, transportId, serverPath, adbHost = '127.0.0.1', adbPort = 5037, profile = 'detail', onClipboard,
}) {
  if (typeof serial !== 'string' || !serial.trim()) throw new TypeError('serial is required');
  if (!Object.hasOwn(PROFILES, profile)) throw new TypeError('Unknown mirror profile');
  if (!Number.isSafeInteger(Number(transportId)) || Number(transportId) < 1) throw new TypeError('Explicit ADB transport ID required');
  if (!Number.isInteger(adbPort) || adbPort < 1 || adbPort > 65535) {
    throw new TypeError('Invalid ADB server port');
  }
  if (!(await stat(serverPath)).isFile()) throw new TypeError('serverPath must be a file');

  const scid = (randomBytes(4).readUInt32BE() & 0x7fffffff).toString(16);
  const remotePath = `/data/local/tmp/agenmobi-${scid}-${randomBytes(4).toString('hex')}.jar`;
  const options = new AdbScrcpyOptions3_3_3({
    scid, video: true, audio: false, control: true, videoCodec: 'h264',
    ...PROFILES[profile],
    // Forward mode opens ADB device sockets, not a shared host forward or listener.
    tunnelForward: true, clipboardAutosync: true, cleanup: true,
  });
  const connector = new AdbServerNodeTcpConnector({ host: adbHost, port: adbPort });
  const connections = new Set();
  const connect = connector.connect.bind(connector);
  let closed = false;
  let closePromise;
  let adb;
  let client;
  let video;
  let reader;
  let upload;
  let sequence = 0n;
  let controlQueue = Promise.resolve();
  let pointerState = null;
  let suppressedClipboard = null;
  const abortController = new AbortController();
  let resolveExited;
  const exited = new Promise((resolve) => { resolveExited = resolve; });

  function assertOpen() {
    if (closed) throw new Error('Mirror session is closed');
  }

  // Also own discovery/disconnect-monitor connections, which adb.close() does not own.
  connector.connect = async (...args) => {
    assertOpen();
    const connection = await connect(...args);
    if (closed) {
      await connection.close();
      assertOpen();
    }
    connections.add(connection);
    void connection.closed.then(
      () => connections.delete(connection), () => connections.delete(connection),
    );
    return connection;
  };

  function close() {
    if (closePromise) return closePromise;
    closed = true;
    abortController.abort();
    resolveExited();
    upload?.destroy();
    // Reject and release outstanding clipboard ACKs, including timed-out requests.
    options.deviceMessageParsers.error(new Error('Mirror session is closed'));
    closePromise = (async () => {
      // Close the outstanding gesture before terminating our own server/socket.
      if (pointerState && client?.controller) {
        const point = pointerState;
        pointerState = null;
        await timeout(client.controller.injectTouch({ ...point, action: AndroidMotionEventAction.Cancel, pressure: 0 }),
          300, 'Touch cancellation timed out').catch(() => {});
      }
      const cleanups = [
        client && timeout(client.close(), 2_000, 'scrcpy close timed out'),
        adb && timeout(adb.close(), 2_000, 'ADB transport close timed out'),
        reader && timeout(reader.cancel().catch(() => {}), 2_000, 'Video cancel timed out'),
        ...Array.from(connections, (connection) =>
          timeout(Promise.resolve(connection.close()), 2_000, 'ADB socket close timed out')),
      ];
      await Promise.allSettled(cleanups);
      connections.clear();
    })();
    return closePromise;
  }

  try {
    video = await timeout((async () => {
      const server = new AdbServerClient(connector);
      // adb 2.3.1 has an unhandled finally() on the monitor promise. A monitor
      // failure means this session is disconnected; never keep writing through it.
      const waitForDisconnect = server.waitForDisconnect.bind(server);
      server.waitForDisconnect = (...args) => waitForDisconnect(...args).catch(() => {});
      const selector = { transportId: BigInt(transportId) };
      adb = await server.createAdb(selector);
      if (closed) {
        await timeout(adb.close(), 2_000, 'Late ADB transport close timed out').catch(() => {});
        assertOpen();
      }
      void adb.disconnected.then(() => close(), () => close());
      assertOpen();
      if (adb.serial !== serial) throw new Error('ADB transport no longer matches the selected device');
      upload = createReadStream(serverPath);
      await AdbScrcpyClient.pushServer(adb, Readable.toWeb(upload), remotePath);
      assertOpen();
      client = await AdbScrcpyClient.start(adb, remotePath, options);
      if (closed) {
        await client.close();
        assertOpen();
      }
      discard(client.output);
      if (client.clipboard) {
        void client.clipboard.pipeTo(new WritableStream({
          write(text) {
            if (typeof text !== 'string' || !text.length) return;
            if (suppressedClipboard && text === suppressedClipboard.text && Date.now() < suppressedClipboard.until) return;
            try { onClipboard?.(text); } catch {}
          },
        })).catch(() => {});
      }
      discard(options.uHidOutput);
      // Observing rejection here avoids an unhandled rejection before our caller attaches.
      void client.exited.then(() => close(), () => close());
      const result = await client.videoStream;
      assertOpen();
      return result;
    })(), START_TIMEOUT_MS, 'scrcpy startup timed out');
    if (!video || !client.controller) throw new Error('scrcpy video/control stream is unavailable');
    reader = video.stream.getReader();
  } catch (error) {
    await close();
    throw error;
  }

  function getSize() {
    // Tango updates width/height from each H.264 configuration packet (including rotation).
    const width = video.width || video.metadata.width;
    const height = video.height || video.metadata.height;
    return !closed && Number.isInteger(width) && Number.isInteger(height)
      && width > 0 && height > 0 && width <= 16384 && height <= 16384 ? { width, height } : null;
  }

  function writeControl(action) {
    const operation = controlQueue.then(async () => {
      assertOpen();
      try {
        return await timeout(action(), CONTROL_TIMEOUT_MS,
          'Control response timed out; device outcome is unknown. Reconnect before retrying.');
      } catch (error) {
        // Never continue with an uncertain touch state or a leaked clipboard ACK.
        await close();
        throw error;
      }
    });
    controlQueue = operation.catch(() => {});
    return operation;
  }

  const serializer = new ScrcpyControlMessageSerializer(options);
  function checkedPoint(x, y) {
    const size = getSize();
    if (!size) throw new Error('Video geometry is not ready');
    if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0 || x >= size.width || y >= size.height) {
      throw new RangeError('Touch coordinates are outside the current video frame');
    }
    return { pointerId: -2n, pointerX: Math.floor(x), pointerY: Math.floor(y),
      videoWidth: size.width, videoHeight: size.height, actionButton: 0, buttons: 0 };
  }
  function assertGeometry(point) {
    const size = getSize();
    if (!size || size.width !== point.videoWidth || size.height !== point.videoHeight) {
      throw new Error('Video geometry changed before input; read the screen again');
    }
  }
  const videoStream = new ReadableStream({
    async pull(controller) {
      try {
        const result = await reader.read();
        if (result.done) {
          controller.close();
          await close();
        } else {
          controller.enqueue(result.value);
        }
      } catch (error) {
        controller.error(error);
        await close();
      }
    },
    async cancel() { await close(); },
  });

  function writeClipboard(text, { paste, skipWhenPointerDown = false }) {
    if (typeof text !== 'string') throw new TypeError('Clipboard text must be a string');
    // scrcpy's maximum control message is 256 KiB, including its 14-byte header.
    if (Buffer.byteLength(text, 'utf8') > 256 * 1024 - 14) throw new RangeError('Clipboard text is too long');
    return writeControl(async () => {
      if (pointerState) {
        if (skipWhenPointerDown) return { status: 'skipped' };
        throw new Error('Release the pointer before pasting');
      }
      suppressedClipboard = { text, until: Date.now() + 2_500 };
      const [message, acknowledged] = serializer.setClipboard({
        content: text, paste, sequence: ++sequence,
      });
      // Attach before writing: stable writer.setClipboard otherwise leaves this
      // promise unhandled if the socket write fails before awaiting the ACK.
      void acknowledged.catch(() => {});
      await client.controller.write(message);
      await acknowledged;
      return { status: 'acknowledged', clipboardAcknowledged: true, pasteEffectConfirmed: false };
    });
  }

  return {
    videoStream,
    getSize,
    profile,
    exited,
    get aborted() { return closed; },
    signal: abortController.signal,
    close,
    pointer({ action, x, y }) {
      if (!['down', 'move', 'up', 'cancel'].includes(action)) throw new TypeError('Invalid pointer action');
      const point = action === 'cancel' ? null : checkedPoint(x, y);
      return writeControl(async () => {
        if (action === 'cancel') {
          if (!pointerState) return { status: 'sent' };
          await client.controller.injectTouch({ ...pointerState, action: AndroidMotionEventAction.Cancel, pressure: 0 });
          pointerState = null;
          return { status: 'sent' };
        }
        assertGeometry(point);
        if (action === 'down' && pointerState) throw new Error('A pointer is already down');
        if (action !== 'down' && !pointerState) throw new Error('Pointer down is required');
        if (pointerState) assertGeometry(pointerState);
        // Set before writing so close can release a partially delivered Down.
        pointerState = point;
        await client.controller.injectTouch({ ...point,
          action: { down: AndroidMotionEventAction.Down, move: AndroidMotionEventAction.Move, up: AndroidMotionEventAction.Up }[action],
          pressure: action === 'up' ? 0 : 1 });
        if (action === 'up') pointerState = null;
        return { status: 'sent' };
      });
    },
    pressKey(key, { shift = false } = {}) {
      if (!Object.hasOwn(KEYS, key)) throw new TypeError('Unsupported key');
      const spec = KEYS[key];
      const metaState = (spec.metaState ?? 0) | (shift ? SHIFT : 0);
      return writeControl(async () => {
        if (pointerState) throw new Error('Release the pointer before pressing a key');
        const message = { keyCode: spec.keyCode, repeat: 0, metaState };
        await client.controller.injectKeyCode({ ...message, action: AndroidKeyEventAction.Down });
        await client.controller.injectKeyCode({ ...message, action: AndroidKeyEventAction.Up });
        return { status: 'sent' };
      });
    },
    async tap({ x, y }) {
      const point = checkedPoint(x, y);
      return writeControl(async () => {
        assertGeometry(point);
        if (pointerState) throw new Error('Release the pointer before tapping');
        pointerState = point;
        await client.controller.injectTouch({ ...point, action: AndroidMotionEventAction.Down, pressure: 1 });
        assertOpen();
        await client.controller.injectTouch({ ...point, action: AndroidMotionEventAction.Up, pressure: 0 });
        pointerState = null;
        return { status: 'sent' };
      });
    },
    scroll({ x, y, dx, dy }) {
      const point = checkedPoint(x, y);
      if (!Number.isFinite(dx) || !Number.isFinite(dy)) throw new TypeError('Invalid scroll delta');
      const clamp = value => Math.max(-SCROLL_LIMIT, Math.min(SCROLL_LIMIT, value));
      const drag = computeScrollDrag({
        x: point.pointerX, y: point.pointerY, dx: clamp(dx), dy: clamp(dy),
        width: point.videoWidth, height: point.videoHeight,
      });
      if (!drag) return Promise.resolve({ status: 'sent' });
      const touchPoint = (pt) => ({
        pointerId: -2n, pointerX: pt.x, pointerY: pt.y,
        videoWidth: point.videoWidth, videoHeight: point.videoHeight, actionButton: 0, buttons: 0,
      });
      return writeControl(async () => {
        assertGeometry(point);
        if (pointerState) return { status: 'skipped' };
        let current = touchPoint(drag.from);
        pointerState = current;
        await client.controller.injectTouch({ ...current, action: AndroidMotionEventAction.Down, pressure: 1 });
        for (let i = 1; i <= drag.steps; i++) {
          await delay(Math.round(drag.durationMs / drag.steps));
          assertOpen();
          current = touchPoint({
            x: Math.round(drag.from.x + (drag.to.x - drag.from.x) * i / drag.steps),
            y: Math.round(drag.from.y + (drag.to.y - drag.from.y) * i / drag.steps),
          });
          pointerState = current;
          await client.controller.injectTouch({ ...current, action: AndroidMotionEventAction.Move, pressure: 1 });
        }
        await client.controller.injectTouch({ ...current, action: AndroidMotionEventAction.Up, pressure: 0 });
        pointerState = null;
        return { status: 'sent' };
      });
    },
    paste(text) {
      return writeClipboard(text, { paste: true });
    },
    setClipboard(text) {
      return writeClipboard(text, { paste: false, skipWhenPointerDown: true });
    },
    typeText(text) {
      if (typeof text !== 'string' || !text.length) throw new TypeError('Text must be a non-empty string');
      if (Buffer.byteLength(text, 'utf8') > 256 * 1024 - 14) throw new RangeError('Text is too long');
      if (shouldInjectAsciiText(text)) {
        return writeControl(async () => {
          if (pointerState) throw new Error('Release the pointer before typing');
          await client.controller.injectText(text);
          return { status: 'sent', mode: 'inject_text' };
        });
      }
      return writeClipboard(text, { paste: true });
    },
    resetVideo() { return writeControl(() => client.controller.resetVideo()); },
  };
}
