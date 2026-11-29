import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import http from 'node:http';
import net from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { fault } from '../../shared/contracts.mjs';
import { hvccSize } from './hevc.mjs';
import { bridgeScript } from './python.mjs';

const REQUEST_TIMEOUT_MS = 20_000;
const HTTP_TIMEOUT_MS = 5_000;
const HID_MAX = 65535;
// HID Keyboard usages (page 0x07).
const USAGE = Object.freeze({ ENTER: 0x28, DELETE: 0x2a, V: 0x19, LEFT_GUI: 0xe3 });
const BUTTONS = Object.freeze({ HOME: 'home', VOLUME_UP: 'volume-up', VOLUME_DOWN: 'volume-down' });

export const iosStateText = Object.freeze({
  starting: '正在连接 iPhone',
  pairing: '正在配对',
  trust: '请在 iPhone 上点「信任」此电脑',
  unlock: '请解锁 iPhone 后再信任此电脑',
  mounting: '正在挂载开发者磁盘映像（首次需联网下载）',
  tunnel: '正在建立连接',
  stream: '正在启动投屏',
});

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

function pngSize(png) {
  if (png.length < 24 || png.readUInt32BE(12) !== 0x49484452) throw fault('SCREEN_UNAVAILABLE', 'iPhone 返回的截图不是 PNG');
  return { width: png.readUInt32BE(16), height: png.readUInt32BE(20) };
}

/** Splits the server's framing: [4-byte BE length][1-byte type][payload]. */
export function createFrameParser(onFrame) {
  let buffer = Buffer.alloc(0);
  return chunk => {
    buffer = buffer.length ? Buffer.concat([buffer, chunk]) : chunk;
    while (buffer.length >= 4) {
      const length = buffer.readUInt32BE(0);
      if (length < 1 || length > 32 * 1024 * 1024) throw new Error('Invalid iOS stream frame');
      if (buffer.length < 4 + length) break;
      onFrame(buffer[4], buffer.subarray(5, 4 + length));
      buffer = buffer.subarray(4 + length);
    }
  };
}

/** Maps a pixel in a width × height frame to the 0–65535 HID touch range. */
export function toHid(x, y, size) {
  const clamp = value => Math.max(0, Math.min(HID_MAX, Math.round(value)));
  return { x: clamp((x + 0.5) / size.width * HID_MAX), y: clamp((y + 0.5) / size.height * HID_MAX) };
}

/**
 * One bridge process per attached iOS 27+ phone. It owns the tunnel and the
 * ScreenStreamServer; mirror sessions are HTTP subscriptions to it, so switching
 * between preview and detail never re-pairs or re-tunnels the phone.
 */
export function createIosAgent({ python, udid, onState }) {
  let child;
  let port;
  let token;
  let state = 'starting';
  let error;
  let info = null;
  let stopped = false;
  let nextId = 0;
  let stderr = '';
  const pending = new Map();
  const hidAgent = new http.Agent({ keepAlive: true, maxSockets: 1 });
  let readyResolve;
  const ready = new Promise(resolve => { readyResolve = resolve; });

  function setState(next, message, extra = {}) {
    state = next;
    error = message;
    onState({ state, error, info, ...extra });
  }

  function onLine(line) {
    let message;
    try { message = JSON.parse(line); } catch { return; }
    if (message.id !== undefined) {
      const request = pending.get(message.id);
      if (!request) return;
      pending.delete(message.id);
      clearTimeout(request.timer);
      if (message.ok) request.resolve(message.result);
      else request.reject(fault('RESULT_UNKNOWN', String(message.error || 'iPhone 操作失败')));
      return;
    }
    if (message.event === 'status') setState(message.state);
    else if (message.event === 'ready') {
      info = message.info;
      setState('ready');
      readyResolve(true);
    } else if (message.event === 'fatal') {
      setState('error', message.message, { code: message.code });
    }
  }

  async function start() {
    port = await freePort();
    token = randomBytes(18).toString('base64url');
    setState('starting');
    child = spawn(python, [bridgeScript, 'serve', '--udid', udid, '--port', String(port)], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, PYTHONUNBUFFERED: '1', AGENMOBI_IOS_TOKEN: token },
    });
    let partial = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      partial += chunk;
      const lines = partial.split('\n');
      partial = lines.pop();
      for (const line of lines) if (line.trim()) onLine(line);
    });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-4000); });
    child.stdin.on('error', () => {});
    const exited = new Promise(resolve => {
      child.on('error', spawnError => resolve({ code: -1, message: spawnError.message }));
      child.on('close', code => resolve({ code }));
    });
    void exited.then(({ code, message }) => {
      for (const request of pending.values()) {
        clearTimeout(request.timer);
        request.reject(fault('DEVICE_OFFLINE', 'iPhone 连接已断开'));
      }
      pending.clear();
      readyResolve(false);
      if (stopped) return;
      const last = stderr.trim().split('\n').at(-1);
      if (state !== 'error') setState('error', message || (last ? `iOS 桥接进程退出：${last}` : `iOS 桥接进程退出（${code}）`), { exited: true });
      else onState({ state, error, info, exited: true });
    });
    return exited;
  }

  function request(op, args = {}, timeoutMs = REQUEST_TIMEOUT_MS) {
    if (state !== 'ready' || !child?.stdin.writable) return Promise.reject(fault('DEVICE_OFFLINE', 'iPhone 尚未就绪'));
    const id = ++nextId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(fault('RESULT_UNKNOWN', 'iPhone 操作超时，结果未知'));
      }, timeoutMs);
      pending.set(id, { resolve, reject, timer });
      child.stdin.write(JSON.stringify({ id, op, ...args }) + '\n');
    });
  }

  function auth() {
    return 'Basic ' + Buffer.from('agenmobi:' + token).toString('base64');
  }

  function httpRequest(method, path, body, { agent, timeoutMs = HTTP_TIMEOUT_MS } = {}) {
    if (state !== 'ready') return Promise.reject(fault('DEVICE_OFFLINE', 'iPhone 尚未就绪'));
    const payload = body === undefined ? undefined : Buffer.from(JSON.stringify(body));
    return new Promise((resolve, reject) => {
      const req = http.request({
        host: '127.0.0.1', port, method, path, agent: agent ?? false,
        headers: { Authorization: auth(), ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': payload.length } : {}) },
      }, res => {
        const chunks = [];
        res.on('data', chunk => chunks.push(chunk));
        res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks) }));
        res.on('error', reject);
      });
      req.setTimeout(timeoutMs, () => req.destroy(fault('RESULT_UNKNOWN', 'iPhone 未响应，操作结果未知')));
      req.on('error', reject);
      req.end(payload);
    });
  }

  async function post(path, body) {
    const result = await httpRequest('POST', path, body, { agent: hidAgent });
    if (result.status !== 200) throw fault('RESULT_UNKNOWN', `iPhone 拒绝了输入（HTTP ${result.status}）`);
  }

  async function codec() {
    const end = Date.now() + 20_000;
    while (Date.now() < end) {
      const result = await httpRequest('GET', '/codec', undefined, { timeoutMs: 9_000 }).catch(() => null);
      if (result?.status === 200) {
        const { codec, description } = JSON.parse(result.body.toString('utf8'));
        const record = Buffer.from(description, 'base64');
        return { codec, description: new Uint8Array(record), ...hvccSize(record) };
      }
      if (stopped || state !== 'ready') break;
      await delay(500);
    }
    throw fault('SCREEN_UNAVAILABLE', 'iPhone 投屏启动超时');
  }

  /** Opens a mirror session with the same surface as the scrcpy session in mirror.mjs. */
  async function openMirror({ profile }) {
    if (!await ready || state !== 'ready') throw fault('SCREEN_UNAVAILABLE', error || 'iPhone 尚未就绪');
    let config = await codec();
    let closed = false;
    let response;
    let lastPoint = null;
    let resolveExited;
    const exited = new Promise(resolve => { resolveExited = resolve; });
    const queue = [];
    let wake;
    let failure;
    let hasKey = false;
    let reconfiguring = Promise.resolve();

    const configuration = () => ({ type: 'configuration', codec: 'hevc', codecString: config.codec,
      description: config.description, width: config.width, height: config.height });
    const push = packet => {
      if (packet.type === 'data' && queue.length > 90) {
        // The renderer fell behind: drop the backlog and resume from a fresh keyframe.
        queue.length = 0;
        queue.push(configuration());
        hasKey = false;
        void httpRequest('POST', '/pli').catch(() => {});
        if (!packet.keyframe) return;
        hasKey = true;
      }
      queue.push(packet);
      wake?.();
    };
    push(configuration());

    const parse = createFrameParser((type, data) => {
      if (type === 2) {
        // The server saw an upstream drop or a new resolution: fetch fresh parameter sets first.
        const frame = new Uint8Array(data);
        hasKey = true;
        reconfiguring = reconfiguring.then(async () => {
          config = await codec().catch(() => config);
          push(configuration());
          push({ type: 'data', codec: 'hevc', keyframe: true, data: frame });
        });
        return;
      }
      if (type === 0) hasKey = true;
      if (!hasKey) return;
      const frame = new Uint8Array(data);
      void reconfiguring.then(() => push({ type: 'data', codec: 'hevc', keyframe: type === 0, data: frame }));
    });

    function close() {
      if (closed) return Promise.resolve();
      closed = true;
      response?.destroy();
      if (lastPoint) void post('/touch', { type: 'release', ...lastPoint }).catch(() => {});
      lastPoint = null;
      wake?.();
      resolveExited();
      return Promise.resolve();
    }

    await new Promise((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port, method: 'GET', path: '/stream.bin', agent: false,
        headers: { Authorization: auth() } }, res => {
        if (res.statusCode !== 200) {
          res.resume();
          reject(fault('SCREEN_UNAVAILABLE', `iPhone 投屏未就绪（HTTP ${res.statusCode}）`));
          return;
        }
        response = res;
        res.on('data', chunk => {
          try { parse(chunk); } catch (parseError) { failure = parseError; void close(); }
        });
        res.on('end', () => void close());
        res.on('error', streamError => { failure = streamError; void close(); });
        resolve();
      });
      req.setTimeout(15_000, () => req.destroy(fault('SCREEN_UNAVAILABLE', 'iPhone 投屏连接超时')));
      req.on('error', reject);
      req.end();
    });

    const videoStream = new ReadableStream({
      async pull(controller) {
        while (!queue.length && !closed) await new Promise(resolve => { wake = resolve; });
        wake = null;
        if (queue.length) controller.enqueue(queue.shift());
        else if (failure) controller.error(failure);
        else controller.close();
      },
      cancel() { return close(); },
    });

    function getSize() {
      return closed ? null : { width: config.width, height: config.height };
    }

    function point(x, y) {
      const size = getSize();
      if (!size) throw fault('SCREEN_UNAVAILABLE', 'iPhone 投屏已关闭');
      if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0 || x >= size.width || y >= size.height) {
        throw new RangeError('Touch coordinates are outside the current video frame');
      }
      return toHid(x, y, size);
    }

    async function pressUsages(usages) {
      await post('/key', { usages });
      await delay(30);
      await post('/key', { usages: [] });
    }

    async function drag(from, to, durationMs, steps) {
      await post('/touch', { type: 'contact', ...from });
      for (let i = 1; i <= steps; i++) {
        await delay(durationMs / steps);
        await post('/touch', { type: 'contact', x: Math.round(from.x + (to.x - from.x) * i / steps),
          y: Math.round(from.y + (to.y - from.y) * i / steps) });
      }
      await post('/touch', { type: 'release', ...to });
    }

    return {
      videoStream,
      getSize,
      profile,
      exited,
      get aborted() { return closed; },
      close,
      async pointer({ action, x, y }) {
        if (!['down', 'move', 'up', 'cancel'].includes(action)) throw new TypeError('Invalid pointer action');
        if (action === 'cancel') {
          if (!lastPoint) return { status: 'sent' };
          const at = lastPoint;
          lastPoint = null;
          await post('/touch', { type: 'release', ...at });
          return { status: 'sent' };
        }
        const at = point(x, y);
        if (action === 'down' && lastPoint) throw new Error('A pointer is already down');
        if (action !== 'down' && !lastPoint) throw new Error('Pointer down is required');
        lastPoint = action === 'up' ? null : at;
        await post('/touch', { type: action === 'up' ? 'release' : 'contact', ...at });
        return { status: 'sent' };
      },
      async tap({ x, y }) {
        if (lastPoint) throw new Error('Release the pointer before tapping');
        await post('/touch', { type: 'tap', ...point(x, y) });
        return { status: 'sent' };
      },
      async scroll({ x, y, dx, dy }) {
        if (lastPoint) throw new Error('Release the pointer before scrolling');
        const size = getSize();
        const from = point(x, y);
        // iOS has no scroll wheel: turn wheel notches into a short finger drag.
        const reach = 0.06 * HID_MAX;
        const to = { x: Math.max(0, Math.min(HID_MAX, Math.round(from.x + dx * reach * size.height / size.width / 2))),
          y: Math.max(0, Math.min(HID_MAX, Math.round(from.y + dy * reach))) };
        await drag(from, to, 120, 6);
        return { status: 'sent' };
      },
      async pressKey(key) {
        if (lastPoint) throw new Error('Release the pointer before pressing a key');
        if (Object.hasOwn(BUTTONS, key)) await post('/button', { name: BUTTONS[key], state: 'press' });
        else if (key === 'ENTER') await pressUsages([USAGE.ENTER]);
        else if (key === 'DELETE') await pressUsages([USAGE.DELETE]);
        else if (key === 'RECENTS') {
          // A double press of Home opens the App Switcher.
          await post('/button', { name: 'home', state: 'press' });
          await delay(120);
          await post('/button', { name: 'home', state: 'press' });
        } else if (key === 'BACK') {
          // iOS has no back key; most apps go back with a swipe from the left edge.
          await drag({ x: 300, y: HID_MAX / 2 }, { x: Math.round(HID_MAX * 0.6), y: HID_MAX / 2 }, 220, 10);
        } else throw new TypeError('Unsupported key');
        return { status: 'sent' };
      },
      async paste(text) {
        if (typeof text !== 'string') throw new TypeError('Clipboard text must be a string');
        if (lastPoint) throw new Error('Release the pointer before pasting');
        const result = await httpRequest('POST', '/clipboard', { text });
        if (result.status !== 200) throw fault('RESULT_UNKNOWN', `无法写入 iPhone 剪贴板（HTTP ${result.status}）`);
        // Command-V from the virtual keyboard pastes without the "Allow Paste" prompt.
        await pressUsages([USAGE.LEFT_GUI, USAGE.V]);
        return { status: 'acknowledged', clipboardAcknowledged: true, pasteEffectConfirmed: false };
      },
      async resetVideo() {
        await httpRequest('POST', '/pli').catch(() => {});
      },
    };
  }

  async function screenshot() {
    const { png } = await request('screenshot');
    const buffer = Buffer.from(png, 'base64');
    return { png: buffer, ...pngSize(buffer) };
  }

  function stop() {
    stopped = true;
    hidAgent.destroy();
    if (!child || child.exitCode !== null) return Promise.resolve();
    return new Promise(resolve => {
      const timer = setTimeout(() => { child.kill('SIGKILL'); resolve(); }, 4000);
      child.once('close', () => { clearTimeout(timer); resolve(); });
      child.stdin.end();
      setTimeout(() => child.exitCode === null && child.kill('SIGTERM'), 1500).unref();
    });
  }

  return {
    udid,
    start,
    stop,
    openMirror,
    screenshot,
    launchApp: bundleId => request('launch', { bundleId }),
    listApps: () => request('apps', {}, 30_000),
    get state() { return state; },
    get error() { return error; },
    get info() { return info; },
  };
}
