import { execFile, spawn } from 'node:child_process';
import { createHash, randomInt, randomUUID } from 'node:crypto';
import { appendFile, chmod, mkdir, open } from 'node:fs/promises';
import { join } from 'node:path';
import { MessageChannelMain, nativeImage } from 'electron';
import { fault } from '../shared/contracts.mjs';
import { decodePointerFrame, performAirplayPointer, performRelativeAirplayPointer } from './airplay-pointer.mjs';

const maxFrameAge = 8_000;
const maxFrameBytes = 4 * 1024 * 1024;
const jpegStart = Buffer.from([0xff, 0xd8]);
const jpegEnd = Buffer.from([0xff, 0xd9]);
const commands = new Set(['w', 'a', 's', 'd', 'c']);
const systemButtons = Object.freeze({ home: 2, appSwitcher: 3 });
// UxPlay appends this to rtph264pay. FD 3 carries JPEGs, separate from its logs.
const videoPipeline = 'config-interval=1 ! rtph264depay ! h264parse ! decodebin ! videoconvert ! videorate drop-only=true max-rate=15 ! jpegenc quality=78 ! fdsink fd=3 sync=false';

function commandOutput(executable, args) {
  return new Promise(resolve => {
    execFile(executable, args, { timeout: 3_000 }, (_error, stdout) => resolve(stdout));
  });
}

async function supportsPeerToPeer(receiver) {
  const enabled = await commandOutput('/usr/bin/defaults', [
    '-currentHost', 'read', 'com.apple.controlcenter', 'AirplayReceiverEnabled',
  ]);
  if (!/^(1|true)$/.test(enabled.trim())) return false;
  const help = await commandOutput(receiver, ['-rc', '/dev/null', '-h']);
  return /^\s*-p2p(?:\s|$)/m.test(help);
}

export function createAirplay({ changed, diagnosticsPath, keyDir, findReceiver, mouse,
  sendVideo, wantsInput, readSlots, bindPhone }) {
  const sessions = new Map();
  const operations = new Map();
  const stopping = new Map();
  const errors = new Map();
  let generation = 0;
  let closing = false;

  function diagnose(id, event) {
    void appendFile(diagnosticsPath, `${new Date().toISOString()} ${id} ${event}\n`, { mode: 0o600 }).catch(() => {});
  }

  function getSlot(id) {
    const slot = readSlots().find(item => item.id === id);
    if (!slot) throw fault('DEVICE_NOT_FOUND', '此 iPhone 机位已不存在');
    return slot;
  }

  function pointerVersion(controllerId) {
    const version = mouse.version?.(controllerId) ?? 0;
    return version === 3 || ((version === 2 || version === 4) && controllerId?.includes(':')) ? version : 0;
  }

  function state() {
    return readSlots().map(slot => {
      const current = sessions.get(slot.id);
      const error = errors.get(slot.id);
      const version = pointerVersion(slot.controllerId);
      return {
        id: slot.id, name: slot.name, controllerId: slot.controllerId, phoneId: slot.phoneId,
        status: error ? 'error' : current?.live ? 'online' : current ? 'waiting' : 'idle',
        password: current?.pin,
        fresh: Boolean(current?.fresh),
        paired: Boolean(current?.paired && current.controllerId === slot.controllerId),
        pointerReady: Boolean(current?.live && current.seen && version),
        pointerDragReady: Boolean(current?.live && current.seen && version),
        systemActionsReady: version === 4,
        pointerBusy: Boolean(current?.pointerBusy),
        error,
      };
    });
  }

  function enqueue(id, action) {
    const previous = operations.get(id) ?? Promise.resolve();
    const next = previous.catch(() => {}).then(action);
    operations.set(id, next);
    void next.finally(() => {
      if (operations.get(id) === next) operations.delete(id);
    }).catch(() => {});
    return next;
  }

  function closeSession(current) {
    if (current.stopping) return current.stopping;
    if (sessions.get(current.id) === current) sessions.delete(current.id);
    current.live = false;
    current.agent?.revoked();
    current.confirmedPhoneId = undefined;
    clearInterval(current.watch);
    current.port.close();
    if (current.child.exitCode === null && current.child.signalCode === null) current.child.kill();
    const forceKill = setTimeout(() => current.child.kill('SIGKILL'), 2_000);
    forceKill.unref();
    current.stopping = current.closed.finally(() => {
      clearTimeout(forceKill);
      if (stopping.get(current.id) === current.stopping) stopping.delete(current.id);
    });
    stopping.set(current.id, current.stopping);
    return current.stopping;
  }

  function fail(current, message) {
    if (sessions.get(current.id) !== current) return;
    errors.set(current.id, message);
    diagnose(current.id, 'receiver stopped: ' + message);
    void closeSession(current);
    changed();
  }

  function clearVideo(current) {
    current.agent?.revoked();
    current.live = false;
    current.fresh = false;
    current.latest = undefined;
    current.pending = undefined;
    current.delivered = undefined;
    current.seen = undefined;
    current.rendered = [];
    current.absoluteGeometry = undefined;
    current.lastPointerTarget = undefined;
    current.relativePointer = undefined;
    current.pointerMode = undefined;
    current.confirmedPhoneId = undefined;
    current.firstFrameAt = undefined;
    current.buffer = Buffer.alloc(0);
  }

  function updateFreshness(current) {
    const fresh = Boolean(current.seen && Date.now() - current.seen <= maxFrameAge);
    if (fresh !== current.fresh) {
      current.fresh = fresh;
      changed();
    }
  }

  function pushFrame(current) {
    if (!current.live || !current.ready || current.pending || !current.latest) return;
    const { jpeg, timestamp } = current.latest;
    if (timestamp === current.delivered) return;
    try {
      current.port.postMessage({ jpeg: new Uint8Array(jpeg), timestamp });
      current.pending = timestamp;
      current.pendingFrame = current.latest;
      current.delivered = timestamp;
    } catch {
      current.ready = false;
    }
  }

  async function confirmSource(current) {
    if (current.binding || !current.phoneId || !current.latest || current.confirmedPhoneId) return;
    const phoneId = current.phoneId;
    current.binding = true;
    try {
      // Persistence also rejects a phone already assigned to another device card.
      await bindPhone(current.id, phoneId);
      if (sessions.get(current.id) !== current || current.phoneId !== phoneId) return;
      if (getSlot(current.id).phoneId !== phoneId) throw new Error('投屏来源绑定未保存');
      current.confirmedPhoneId = phoneId;
      if (Date.now() - current.latest.timestamp <= maxFrameAge) current.live = true;
      diagnose(current.id, 'phone identity bound and first JPEG frame received');
      changed();
      pushFrame(current);
    } catch (error) {
      fail(current, error.message || '此 iPhone 已绑定到其他设备卡');
    } finally {
      current.binding = false;
    }
  }

  function readFrames(current, chunk) {
    if (sessions.get(current.id) !== current) return;
    current.buffer = Buffer.concat([current.buffer, chunk]);
    while (current.buffer.length) {
      const start = current.buffer.indexOf(jpegStart);
      if (start < 0) {
        current.buffer = current.buffer.subarray(-1);
        return;
      }
      current.buffer = current.buffer.subarray(start);
      const end = current.buffer.indexOf(jpegEnd, 2);
      if (end < 0) {
        if (current.buffer.length > maxFrameBytes) current.buffer = Buffer.alloc(0);
        return;
      }
      if (end < maxFrameBytes) {
        current.firstFrameAt ??= Date.now();
        const timestamp = Math.max(Date.now(), (current.latest?.timestamp ?? 0) + 1);
        current.latest = { jpeg: current.buffer.subarray(0, end + 2), timestamp };
        if (current.confirmedPhoneId) {
          if (!current.live) { current.live = true; changed(); }
          pushFrame(current);
        } else {
          void confirmSource(current);
        }
      }
      current.buffer = current.buffer.subarray(end + 2);
    }
  }

  function trackLine(current, line) {
    if (sessions.get(current.id) !== current) return;
    const identity = /^connection request from .* with deviceID = ([A-Za-z0-9:-]{8,128})\s*$/.exec(line);
    if (identity) {
      const phoneId = identity[1];
      const slot = readSlots().find(item => item.id === current.id);
      if (!slot) {
        fail(current, '此 iPhone 机位已不存在');
        return;
      }
      if ((slot.phoneId && slot.phoneId !== phoneId) || (current.phoneId && current.phoneId !== phoneId)) {
        fail(current, '投屏的 iPhone 与此机位绑定的设备不一致，请连接对应设备卡');
        return;
      }
      current.phoneId = phoneId;
      diagnose(current.id, 'phone identity received');
      void confirmSource(current);
    }
    if (/PAIR-PIN-START|client requested pair-setup-pin/i.test(line)) diagnose(current.id, 'PIN pairing requested');
    if (/authentication fail|incorrect pair-verify signature/i.test(line)) diagnose(current.id, 'authentication failed');
    if (/Begin streaming to GStreamer video pipeline/i.test(line)) diagnose(current.id, 'first decrypted video packet');
    if (/gstreamer.*error|gst_parse_launch failed|missing plugin/i.test(line)) {
      fail(current, '投屏视频解码失败，请检查 UxPlay 和 GStreamer 运行环境');
    }
    if (/raop_rtp_mirror tcp socket was closed by client/i.test(line)) {
      current.agent?.revoked();
      current.seen = undefined;
      current.pending = undefined;
      current.latest = undefined;
      current.rendered = [];
      current.absoluteGeometry = undefined;
      current.lastPointerTarget = undefined;
      current.relativePointer = undefined;
      updateFreshness(current);
    }
    if (/lost connection with client|raop_rtp_mirror exiting TCP thread/i.test(line)) {
      clearVideo(current);
      current.phoneId = undefined;
      diagnose(current.id, 'mirror transport ended');
      changed();
    }
  }

  function attachLog(current, stream) {
    let buffer = '';
    stream.on('data', data => {
      buffer = (buffer + data.toString()).slice(-32_768);
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? '';
      for (const line of lines) trackLine(current, line);
    });
  }

  async function poll(current) {
    if (sessions.get(current.id) !== current || current.checking) return;
    // iOS may send no new video while the screen is static. Keep the last
    // frame until the mirror actually ends, but stop accepting clicks on it.
    updateFreshness(current);
    if (current.firstFrameAt && !current.confirmedPhoneId && Date.now() - current.firstFrameAt > maxFrameAge) {
      fail(current, '已收到视频，但无法验证 iPhone 来源。请使用支持实时日志的 UxPlay 版本');
      return;
    }
    if (current.sending) return;
    current.checking = true;
    try {
      const slot = getSlot(current.id);
      const paired = Boolean(slot.controllerId && slot.controllerId === current.controllerId &&
        await mouse.status(current.controllerId).catch(() => false));
      if (sessions.get(current.id) === current && current.controllerId === slot.controllerId &&
          !current.rebinding && paired !== current.paired) {
        current.paired = paired;
        if (!paired) current.agent?.revoked();
        changed();
      }
    } catch {
      if (sessions.get(current.id) === current && current.paired) { current.paired = false; changed(); }
    } finally { current.checking = false; }
  }

  async function startReceiver(id) {
    if (closing) throw fault('AIRPLAY_UNAVAILABLE', 'AgenMobi 正在退出');
    if (sessions.has(id)) return;
    await stopping.get(id);
    getSlot(id);
    errors.delete(id);
    const receiver = await findReceiver();
    if (!receiver) throw fault('AIRPLAY_UNAVAILABLE', '未找到 UxPlay。请安装支持 -vrtp 的版本，或设置 AGENMOBI_UXPLAY。');
    const peerToPeer = await supportsPeerToPeer(receiver);
    await mkdir(keyDir, { recursive: true, mode: 0o700 });
    const identity = createHash('sha256').update(id).digest();
    identity[0] = (identity[0] & 0xfc) | 0x02;
    const mac = [...identity.subarray(0, 6)].map(byte => byte.toString(16).padStart(2, '0')).join(':');
    const keyPath = join(keyDir, `${identity.toString('hex')}.pem`);
    const key = await open(keyPath, 'a', 0o600);
    await key.close();
    await chmod(keyPath, 0o600);
    if (closing) throw fault('AIRPLAY_UNAVAILABLE', 'AgenMobi 正在退出');
    const slot = getSlot(id);
    const pin = String(randomInt(1000, 10000));
    const { port1, port2 } = new MessageChannelMain();
    // Omitting -p asks UxPlay/the OS for distinct free TCP and UDP ports per process.
    const args = ['-rc', '/dev/null', '-n', slot.name, '-nh', '-m', mac, '-key', keyPath, '-pin', pin,
      '-a', '-vsync', 'no', '-nofreeze', '-d', '1', '-vrtp', videoPipeline];
    if (slot.phoneId) args.push('-restrict', '-allow', slot.phoneId);
    if (peerToPeer) args.push('-p2p');
    const child = spawn(receiver, args, { stdio: ['ignore', 'pipe', 'pipe', 'pipe'] });
    const current = {
      id, child, pin, controllerId: slot.controllerId, port: port1, buffer: Buffer.alloc(0),
      ready: false, paired: false, latest: undefined, pending: undefined, delivered: undefined,
      seen: undefined, rendered: [], live: false, fresh: false, phoneId: undefined, confirmedPhoneId: undefined,
      closed: new Promise(resolve => child.once('close', resolve)),
    };
    sessions.set(id, current);
    diagnose(id, peerToPeer ? 'receiver starting with Apple peer-to-peer' : 'receiver starting on LAN');
    attachLog(current, child.stdout);
    attachLog(current, child.stderr);
    child.stdio[3].on('data', data => readFrames(current, data));
    child.stdio[3].on('error', () => {});
    child.once('error', failure => fail(current, `UxPlay 启动失败（${failure.code ?? '未知错误'}）`));
    child.once('exit', (code, signal) => fail(current, `UxPlay 接收器已停止（${signal ?? code ?? '已退出'}）`));
    port1.on('message', ({ data }) => {
      if (sessions.get(id) !== current) return;
      if (typeof data?.ready === 'boolean') {
        current.ready = data.ready;
        current.pending = undefined;
        current.delivered = undefined;
        current.seen = undefined;
        current.rendered = [];
      } else if (data?.ack === current.pending && Number.isSafeInteger(data?.ack)) {
        current.seen = data.decoded === true ? current.pending : undefined;
        if (current.seen && current.pendingFrame) {
          current.rendered.push(current.pendingFrame);
          if (current.rendered.length > 4) current.rendered.shift();
        }
        current.pending = undefined;
        current.pendingFrame = undefined;
      }
      updateFreshness(current);
      pushFrame(current);
    });
    port1.on('close', () => {
      current.ready = false;
      current.seen = undefined;
      current.rendered = [];
      updateFreshness(current);
    });
    port1.start();
    if (!sendVideo(id, ++generation, port2)) {
      port2.close();
      await closeSession(current);
      throw fault('AIRPLAY_UNAVAILABLE', '设备墙尚未打开');
    }
    current.watch = setInterval(() => void poll(current), 1_000);
    void poll(current);
    changed();
  }

  function start(id) {
    return enqueue(id, async () => {
      try { await startReceiver(id); }
      catch (error) {
        errors.set(id, error.message);
        changed();
        throw error;
      }
    });
  }

  function stop(id) {
    return enqueue(id, async () => {
      const current = sessions.get(id);
      if (current) await closeSession(current);
      else await stopping.get(id);
      errors.delete(id);
      changed();
    });
  }

  function rebind(id, controllerId, persist) {
    return enqueue(id, async () => {
      const current = sessions.get(id);
      if (current?.sending) throw fault('CONTROL_BUSY', '请等当前操作完成后再更换控制端点');
      current?.agent?.revoked();
      if (current) current.rebinding = true;
      try {
        await persist();
        if (current && sessions.get(id) === current) {
          current.controllerId = controllerId;
          current.paired = false;
          current.pointerMode = undefined;
          current.absoluteGeometry = undefined;
          current.lastPointerTarget = undefined;
          current.relativePointer = undefined;
        }
      } finally {
        if (current) {
          current.rebinding = false;
          void poll(current);
        }
      }
    });
  }

  async function stopAll() {
    closing = true;
    const ids = new Set([...sessions.keys(), ...operations.keys(), ...stopping.keys()]);
    await Promise.allSettled([...ids].map(stop));
  }

  async function input(id, command) {
    if (!commands.has(command)) throw fault('INVALID_ARGUMENT', '不支持的鼠标指令');
    const slot = getSlot(id);
    const current = sessions.get(id);
    const uniqueController = slot.controllerId && !readSlots().some(other =>
      other.id !== id && other.controllerId === slot.controllerId);
    if (!current?.live || current.agent || current.rebinding || !current.paired || !uniqueController || current.controllerId !== slot.controllerId ||
      !current.confirmedPhoneId || current.confirmedPhoneId !== slot.phoneId || !wantsInput(id) ||
      !current.seen || (command === 'c' && Date.now() - current.seen > maxFrameAge)) {
      throw fault('SCREEN_UNAVAILABLE', '请先连接此机位的 iPhone 投屏，并配对蓝牙控制端点');
    }
    if (current.sending) throw fault('CONTROL_BUSY', '上一条鼠标指令还在发送');
    current.sending = true;
    const connection = mouse.connection?.(slot.controllerId);
    if (command !== 'c') {
      current.lastPointerTarget = undefined;
      current.relativePointer = undefined;
    }
    try {
      return await mouse.send(current.controllerId, command, () =>
        sessions.get(id) === current && current.live && !current.rebinding && current.confirmedPhoneId === slot.phoneId &&
        wantsInput(id) && Boolean(current.seen) &&
        (connection === undefined || mouse.connection?.(slot.controllerId) === connection) &&
        (command !== 'c' || Date.now() - current.seen <= maxFrameAge));
    }
    finally { current.sending = false; }
  }

  function verifiedRoute(slot, current, token, client) {
    const connection = mouse.connection?.(slot.controllerId);
    const sameRoute = () => {
      const slots = readSlots();
      return token && slot.phoneId && slot.controllerId && current?.controllerId === slot.controllerId &&
        (connection === undefined || mouse.connection?.(slot.controllerId) === connection) &&
        slots.some(item => item.id === slot.id && item.controllerId === slot.controllerId &&
          item.phoneId === slot.phoneId && item.verifiedPeer === token) &&
        !slots.some(item => item.id !== slot.id && item.controllerId === slot.controllerId);
    };
    const active = () => sessions.get(slot.id) === current && Boolean(current?.live && current?.paired) && !current.rebinding &&
      current.confirmedPhoneId === slot.phoneId && sameRoute() && (client
        ? current.agent?.client === client && !client.destroyed && Boolean(current.latest)
        : !current.agent && Boolean(current.seen) && wantsInput(slot.id));
    return { active, sameRoute };
  }

  async function systemAction(id, action, token, client) {
    if (!Object.hasOwn(systemButtons, action)) throw fault('INVALID_ARGUMENT', '不支持的 iPhone 系统操作');
    const current = sessions.get(id);
    const slot = getSlot(id);
    const { active } = verifiedRoute(slot, current, token, client);
    if (!active() || pointerVersion(slot.controllerId) !== 4) {
      throw fault('CONTROL_DENIED', '请确认投屏、蓝牙配对和支持系统按钮的 C3 固件');
    }
    if (current.sending) throw fault('CONTROL_BUSY', '上一条 iPhone 指令还在发送');
    current.sending = current.pointerBusy = true;
    current.lastPointerTarget = undefined;
    current.relativePointer = undefined;
    changed();
    try {
      const { response } = await mouse.send(slot.controllerId, { type: 'system', button: systemButtons[action] }, active, token);
      diagnose(id, `system action ${action} acknowledged by C3`);
      return response;
    } finally {
      current.sending = current.pointerBusy = false;
      changed();
    }
  }

  async function pointer(id, { x, y, toX, toY, frameTimestamp }, token, client) {
    const current = sessions.get(id);
    const slot = getSlot(id);
    const { active, sameRoute } = verifiedRoute(slot, current, token, client);
    const version = pointerVersion(slot.controllerId);
    if (!active() || !version) {
      throw fault('SCREEN_UNAVAILABLE', '请确认投屏和蓝牙控制端点已连接');
    }
    if (current.sending) throw fault('CONTROL_BUSY', '上一条鼠标指令还在发送');
    const frame = client ? current.agent?.frame : current.rendered.find(item => item.timestamp === frameTimestamp);
    if (client && frame?.timestamp !== frameTimestamp) throw fault('SNAPSHOT_STALE', '请重新读取 iPhone 画面');
    if (!frame) throw fault('SCREEN_UNAVAILABLE', '投屏画面已变化，请重新点按');

    const startedAt = performance.now();
    const action = toX === undefined ? 'tap' : 'drag';
    current.sending = current.pointerBusy = true;
    changed();
    try {
      const options = {
        frame,
        latest: () => current.latest,
        active,
        target: { x, y },
        end: toX === undefined ? undefined : { x: toX, y: toY },
        decodeFrame: image => decodePointerFrame(nativeImage, image),
        maxFrameAge,
        onDiagnostic: ({ phase, reason, frames, changedPixels, movement, previous, geometry }) =>
          diagnose(id, `relative pointer ${phase} ${reason} frames=${frames} changed=${changedPixels} movement=${JSON.stringify(movement)} previous=${JSON.stringify(previous)} geometry=${geometry}`),
        send: (command, { cleanup = false } = {}) => mouse.send(slot.controllerId, command,
          cleanup ? sameRoute : active, token),
      };
      if (version !== 3) current.pointerMode = 'relative';
      if (current.pointerMode !== 'relative') {
        try {
          current.absoluteGeometry = await performAirplayPointer({
            ...options, calibratedGeometry: current.absoluteGeometry, lastTarget: current.lastPointerTarget,
          });
          current.pointerMode = 'absolute';
          current.lastPointerTarget = toX === undefined ? { x, y } : { x: toX, y: toY };
        } catch (error) {
          // This error is only raised before a press. Never replay a partially
          // delivered click or drag when the serial transport fails.
          if (error.code !== 'POINTER_NOT_FOUND') throw error;
          current.pointerMode = 'relative';
          diagnose(id, 'absolute pointer not seen, trying relative movement');
        }
      }
      if (current.pointerMode === 'relative') {
        current.relativePointer = await performRelativeAirplayPointer({ ...options, remembered: current.relativePointer });
      }
      diagnose(id, `pointer ${action} acknowledged in ${Math.round(performance.now() - startedAt)} ms (${current.pointerMode})`);
    } catch (error) {
      current.absoluteGeometry = undefined;
      current.lastPointerTarget = undefined;
      current.relativePointer = undefined;
      diagnose(id, `pointer ${action} stopped (${error.code ?? 'transport'})`);
      throw error;
    } finally {
      current.sending = current.pointerBusy = false;
      changed();
    }
  }

  /** What the agent could do on this card right now, without taking it. */
  function describeAgent(id) {
    const slot = getSlot(id);
    const current = sessions.get(id);
    if (!current?.live || !current.latest) throw fault('DEVICE_OFFLINE', '请先连接这台 iPhone 的 AirPlay 投屏');
    if (current.agent || current.sending || current.rebinding) throw fault('DEVICE_BUSY', 'iPhone 正在执行其他操作');
    if (!slot.verifiedPeer || !pointerVersion(slot.controllerId)) throw fault('CONTROL_DENIED', '请先连接并验证这张卡的蓝牙控制端点');
    return { name: slot.name, tools: ['tap', 'swipe', ...(pointerVersion(slot.controllerId) === 4 ? ['press_key'] : [])], keys: ['HOME', 'RECENTS'] };
  }

  function reserveAgent(id, client, onRevoked) {
    const slot = getSlot(id);
    const current = sessions.get(id);
    if (!current?.live || !current.latest) throw fault('DEVICE_OFFLINE', '请先连接这台 iPhone 的 AirPlay 投屏');
    if (current.agent || current.sending || current.rebinding) throw fault('DEVICE_BUSY', 'iPhone 正在执行其他操作');
    const token = slot.verifiedPeer;
    const { active } = verifiedRoute(slot, current, token, client);
    const lease = { client, revoked: onRevoked, frame: undefined, snapshotId: undefined };
    const release = () => { if (current.agent === lease) { current.agent = undefined; changed(); } };
    current.agent = lease;
    if (!active() || !pointerVersion(slot.controllerId)) {
      release();
      throw fault('CONTROL_DENIED', '请先连接并验证这张卡的蓝牙控制端点');
    }
    changed();
    const check = () => { if (!active()) throw fault('CONTROL_DENIED', 'iPhone 投屏或蓝牙连接已变化'); };
    const call = async (name, args) => {
      check();
      if (name === 'get_screen') {
        const frame = current.latest;
        if (Date.now() - frame.timestamp > maxFrameAge) throw fault('SCREEN_UNAVAILABLE', 'iPhone 画面过久未更新，请唤醒手机');
        const image = nativeImage.createFromBuffer(frame.jpeg);
        if (image.isEmpty()) throw fault('SCREEN_UNAVAILABLE', '无法读取 iPhone 投屏画面');
        const size = image.getSize();
        const scale = Math.min(1, 1568 / Math.max(size.width, size.height));
        const view = scale < 1 ? image.resize({ width: Math.max(1, Math.round(size.width * scale)) }) : image;
        const dimensions = view.getSize();
        Object.assign(lease, { frame, snapshotId: randomUUID(), ...dimensions });
        return { snapshotId: lease.snapshotId, ...dimensions, expiresAt: new Date(frame.timestamp + maxFrameAge).toISOString(),
          pngBase64: view.toPNG().toString('base64') };
      }
      if (!lease.frame || args.snapshotId !== lease.snapshotId || Date.now() - lease.frame.timestamp > maxFrameAge) {
        throw fault('SNAPSHOT_STALE', '请重新读取 iPhone 画面');
      }
      lease.snapshotId = undefined;
      if (name === 'press_key' && (args.key === 'HOME' || args.key === 'RECENTS')) {
        return systemAction(id, args.key === 'HOME' ? 'home' : 'appSwitcher', token, client);
      }
      if (name !== 'tap' && name !== 'swipe') throw fault('UNSUPPORTED', 'AirPlay 蓝牙控制不支持此操作');
      const x = name === 'swipe' ? args.fromX : args.x;
      const y = name === 'swipe' ? args.fromY : args.y;
      const points = [[x, y]];
      if (name === 'swipe') points.push([args.toX, args.toY]);
      if (points.some(([px, py]) => !Number.isInteger(px) || !Number.isInteger(py) || px < 0 || py < 0 || px >= lease.width || py >= lease.height)) {
        throw fault('INVALID_ARGUMENT', '坐标超出 iPhone 截图范围');
      }
      const to = name === 'swipe' ? { toX: (args.toX + 0.5) / lease.width, toY: (args.toY + 0.5) / lease.height } : {};
      await pointer(id, { x: (x + 0.5) / lease.width, y: (y + 0.5) / lease.height,
        frameTimestamp: lease.frame.timestamp, ...to }, token, client);
      return { dispatched: true };
    };
    return { name: slot.name, tools: ['tap', 'swipe', ...(pointerVersion(slot.controllerId) === 4 ? ['press_key'] : [])],
      keys: ['HOME', 'RECENTS'], check, call, release };
  }

  return { state, start, stop, stopAll, input, pointer, systemAction, rebind, describeAgent, reserveAgent };
}
