import { app, BrowserWindow, ipcMain, MessageChannelMain, nativeImage } from 'electron';
import { randomUUID } from 'node:crypto';
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { captureScreen, pushTestImage, readGeometry, selectDevice } from './adb.mjs';
import { startMirror } from './mirror.mjs';

const { values: options } = parseArgs({
  args: process.argv.slice(2),
  options: { serial: { type: 'string' }, 'check-runtime': { type: 'boolean' }, 'remote-debugging-port': { type: 'string' } },
});
const dataDir = fileURLToPath(new URL('../.m0/', import.meta.url));
const adbPath = process.env.AGENMOBI_ADB ? resolve(process.env.AGENMOBI_ADB) : join(dataDir, 'platform-tools/adb');
const serverPath = join(dataDir, 'scrcpy-server-v3.3.3');
const checkRuntime = options['check-runtime'] === true;
const deviceId = 'm0-device';
const maxText = 4096;
let window;
let target;
let mirror;
let server;
let socketDirectory;
let reader;
let videoPort;
let rotation = null;
let rotationRevision = 0;
let rotationRead;
let online = false;
let allowed = false;
let owner;
let snapshot;
let permissionRevision = 0;
let work = Promise.resolve();
let queued = 0;
let closing = false;
const clients = new Set();

function error(code, message) {
  return Object.assign(new Error(message), { code });
}

function requireOnline() {
  if (!online) throw error('DEVICE_OFFLINE', '设备或投屏会话已断开');
}

function updateRotation(value) {
  if (rotation === value) return;
  rotation = value;
  rotationRevision++;
  snapshot = undefined;
}

async function currentRotation() {
  rotationRead ??= readGeometry({ ...target, adbPath }).then(({ rotation: value }) => {
    updateRotation(value);
    return value;
  }).finally(() => { rotationRead = undefined; });
  return rotationRead;
}

function status() {
  return { checkRuntime, online, model: target?.model, rotation, control: owner ? 'ai' : allowed ? 'ready' : 'human' };
}

function revoke() {
  allowed = false;
  owner = undefined;
  permissionRevision++;
  snapshot = undefined;
}

function humanOnly() {
  requireOnline();
  if (allowed) throw error('DEVICE_BUSY', '请先人工接管');
}

function aiOnly(client) {
  requireOnline();
  if (!allowed || client.destroyed) throw error('CONTROL_DENIED', '此设备的 AI 授权已撤销');
  if (owner && owner !== client) throw error('DEVICE_BUSY', '设备已由另一个 MCP 会话控制');
}

function serialize(operation) {
  if (queued >= 8) throw error('DEVICE_BUSY', '操作队列已满');
  const deadline = Date.now() + 6000;
  queued++;
  const result = work.then(() => {
    if (Date.now() >= deadline) throw error('DEVICE_BUSY', '等待设备操作超时，请重试');
    return operation();
  });
  work = result.catch(() => {}).finally(() => queued--);
  return result;
}

function sameSize(first, second) {
  return first?.width === second?.width && first?.height === second?.height;
}

function pointAt(point, from, to) {
  if (!Number.isInteger(point?.x) || !Number.isInteger(point?.y) ||
      point.x < 0 || point.y < 0 || point.x >= from.width || point.y >= from.height) {
    throw error('INVALID_ARGUMENT', '点击超出画面区域');
  }
  return {
    x: Math.floor((point.x + 0.5) * to.width / from.width),
    y: Math.floor((point.y + 0.5) * to.height / from.height),
  };
}

function validateText(text) {
  if (typeof text !== 'string' || !text.length || text.length > maxText) {
    throw error('INVALID_ARGUMENT', '文本需包含 1 到 4096 个字符');
  }
}

function requireScreenSize() {
  const size = mirror?.getSize();
  if (!size?.width || !size?.height) throw error('SCREEN_UNAVAILABLE', '投屏尺寸尚未就绪');
  return size;
}

async function screenshotWithGeometry() {
  requireOnline();
  const before = await currentRotation();
  const revision = rotationRevision;
  const initialSize = requireScreenSize();
  const capture = await captureScreen({ ...target, adbPath });
  const after = await currentRotation();
  const size = requireScreenSize();
  const aspectError = Math.abs((capture.width / capture.height) / (size.width / size.height) - 1);
  if (before !== after || revision !== rotationRevision || !sameSize(size, initialSize) || aspectError > 0.025) {
    throw error('SCREEN_UNAVAILABLE', '截图与投屏几何暂未对齐，请等画面稳定后重试');
  }
  return { ...capture, size, rotation: after, capturedAt: new Date().toISOString() };
}

async function mcpRequest(client, method, params) {
  if (method === 'list_devices') {
    return [{ deviceId, name: target.model || 'Android', status: online ? 'online' : 'offline',
      aiAvailable: online && allowed && (!owner || owner === client) }];
  }
  if (!['get_screen', 'tap', 'type_text'].includes(method) || params?.deviceId !== deviceId) {
    throw error('INVALID_ARGUMENT', '未知操作或设备');
  }
  aiOnly(client);
  const revision = permissionRevision;
  return serialize(async () => {
    aiOnly(client);
    if (revision !== permissionRevision) throw error('CONTROL_DENIED', 'AI 授权已变化');
    if (method === 'get_screen') {
      owner = client;
      snapshot = undefined;
      const capture = await screenshotWithGeometry();
      aiOnly(client);
      if (revision !== permissionRevision) throw error('CONTROL_DENIED', 'AI 授权已变化');
      if (capture.png.length > 11 * 1024 * 1024) throw error('SCREEN_UNAVAILABLE', 'PNG 超过 MCP 大小上限');
      snapshot = { id: randomUUID(), expires: Date.now() + 30_000, width: capture.width, height: capture.height,
        size: capture.size, rotation: capture.rotation };
      return { deviceId, snapshotId: snapshot.id, width: capture.width, height: capture.height,
        rotation: capture.rotation, capturedAt: capture.capturedAt, pngBase64: capture.png.toString('base64') };
    }

    const screen = snapshot;
    const actualRotation = await currentRotation();
    const size = requireScreenSize();
    aiOnly(client);
    if (revision !== permissionRevision) throw error('CONTROL_DENIED', 'AI 授权已变化');
    if (owner !== client || !screen || screen !== snapshot || screen.id !== params.snapshotId ||
        Date.now() >= screen.expires || actualRotation !== screen.rotation || !sameSize(size, screen.size)) {
      throw error('SNAPSHOT_STALE', '截图已过期，请重新读屏');
    }
    if (method === 'tap') {
      const point = pointAt(params, screen, size);
      snapshot = undefined;
      await mirror.tap(point);
      return { dispatched: true };
    }
    validateText(params.text);
    snapshot = undefined;
    await mirror.paste(params.text);
    return { clipboardAcknowledged: true };
  });
}

async function startSocket() {
  socketDirectory = await mkdtemp(join(tmpdir(), 'agenmobi-'));
  const socketPath = join(socketDirectory, 'm0.sock');
  server = net.createServer(client => {
    if (clients.size >= 8) { client.destroy(); return; }
    clients.add(client);
    client.setEncoding('utf8');
    let buffered = '';
    client.on('error', () => {});
    client.on('close', () => {
      clients.delete(client);
      if (owner === client) revoke();
    });
    client.on('data', chunk => {
      buffered += chunk;
      if (buffered.length > 65_536) { client.destroy(); return; }
      for (let end; (end = buffered.indexOf('\n')) !== -1;) {
        const line = buffered.slice(0, end);
        buffered = buffered.slice(end + 1);
        let request;
        try { request = JSON.parse(line); } catch { client.destroy(); return; }
        if (!Number.isSafeInteger(request?.id)) { client.destroy(); return; }
        const respond = result => {
          if (!client.destroyed) client.write(JSON.stringify({ id: request.id, ...result }) + '\n');
        };
        void mcpRequest(client, request.method, request.params).then(
          result => respond({ result }),
          failure => respond({ error: { code: failure.code || 'DEVICE_ERROR', message: failure.message } }),
        );
      }
    });
  });
  await new Promise((resolve, reject) => server.listen(socketPath, resolve).once('error', reject));
  await chmod(socketPath, 0o600);
  console.log('AGENMOBI_SOCKET=' + socketPath);
}

async function startVideo() {
  if (videoPort) return;
  const { port1, port2 } = new MessageChannelMain();
  videoPort = port1;
  let receive;
  let pendingId;
  let sequence = 0;
  port1.on('message', ({ data }) => {
    if (data.ready || data.ack === pendingId) receive?.();
  });
  port1.on('close', () => receive?.());
  port1.start();
  function waitForConsumer() {
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Renderer 视频端口响应超时')), 5000);
      receive = () => { clearTimeout(timeout); resolve(); };
    });
  }
  try {
    const ready = waitForConsumer();
    window.webContents.postMessage('m0:video', null, [port2]);
    await ready;
    reader = mirror.videoStream.getReader();
    while (!closing) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value.type === 'configuration') {
        try { await currentRotation(); } catch { updateRotation(null); }
      }
      pendingId = ++sequence;
      const ack = waitForConsumer();
      port1.postMessage({ id: pendingId, packet: value, rotation, revision: rotationRevision });
      await ack;
    }
  } finally {
    reader?.releaseLock();
    reader = undefined;
    port1.close();
  }
}

function ipc(name, handler) {
  ipcMain.handle('m0:' + name, (event, data) => {
    if (event.sender !== window?.webContents || event.senderFrame !== window.webContents.mainFrame) {
      throw error('CONTROL_DENIED', '无效的桌面请求来源');
    }
    return handler(data);
  });
}

function setupIpc() {
  ipc('ready', () => {
    if (!checkRuntime) {
      void startVideo().catch(failure => {
        console.error(failure.message);
        online = false;
        revoke();
        void mirror.close().catch(() => {});
      });
    }
    return status();
  });
  ipc('check', result => {
    if (!checkRuntime) return;
    console.log(JSON.stringify(result));
    app.exit(result.webCodecsH264 && result.secureContext ? 0 : 1);
  });
  ipc('status', status);
  ipc('grant', () => {
    humanOnly();
    if (queued) throw error('DEVICE_BUSY', '请等当前操作结束后授权');
    allowed = true;
    permissionRevision++;
  });
  ipc('takeover', revoke);
  ipc('tap', point => serialize(async () => {
    humanOnly();
    await currentRotation();
    const size = requireScreenSize();
    if (rotation !== point?.rotation || rotationRevision !== point?.revision || !sameSize(point, size)) {
      throw error('SNAPSHOT_STALE', '设备画面正在变化，请等画面更新后重试');
    }
    humanOnly();
    await mirror.tap(pointAt(point, size, size));
  }));
  ipc('paste', text => serialize(async () => {
    humanOnly();
    validateText(text);
    await mirror.paste(text);
  }));
  ipc('screenshot', () => serialize(async () => {
    const capture = await screenshotWithGeometry();
    const evidence = join(dataDir, 'evidence');
    await mkdir(evidence, { recursive: true, mode: 0o700 });
    const path = join(evidence, 'screen-' + randomUUID() + '.png');
    await writeFile(path, capture.png, { mode: 0o600 });
    return { path, rotation: capture.rotation, width: capture.width, height: capture.height };
  }));
  ipc('push', () => serialize(async () => {
    humanOnly();
    const path = join(dataDir, 'test-image.png');
    const width = 480;
    const height = 320;
    const bitmap = Buffer.alloc(width * height * 4);
    const colors = [[40, 170, 245], [90, 220, 130], [240, 80, 160]];
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const [r, g, b] = colors[Math.floor(x / 160)];
        bitmap.set([b, g, r, 255], (y * width + x) * 4);
      }
    }
    await writeFile(path, nativeImage.createFromBitmap(bitmap, { width, height }).toPNG(), { mode: 0o600 });
    return pushTestImage({ ...target, adbPath, localPath: path });
  }));
  ipc('resync', () => serialize(() => {
    requireOnline();
    snapshot = undefined;
    return mirror.resetVideo();
  }));
}

async function stop() {
  if (closing) return;
  closing = true;
  online = false;
  revoke();
  for (const client of clients) client.destroy();
  server?.close();
  videoPort?.close();
  await mirror?.close().catch(() => {});
  if (socketDirectory) await rm(socketDirectory, { recursive: true, force: true });
}

app.on('window-all-closed', () => app.quit());
app.on('before-quit', event => {
  if (closing) return;
  event.preventDefault();
  void stop().finally(() => app.quit());
});

async function boot() {
  try {
    if (!app.requestSingleInstanceLock()) throw new Error('已有 AgenMobi M0 实例');
    await app.whenReady();
    if (!checkRuntime) {
      target = await selectDevice({ serial: options.serial, adbPath });
      await currentRotation();
      mirror = await startMirror({ ...target, serverPath });
      online = true;
      mirror.exited.then(() => {
        online = false;
        revoke();
      }, failure => {
        online = false;
        revoke();
        if (!closing) console.error(failure.message);
      });
      await startSocket();
    }
    setupIpc();
    window = new BrowserWindow({ width: 840, height: 850, show: !checkRuntime,
      webPreferences: { preload: fileURLToPath(new URL('./preload.cjs', import.meta.url)),
        sandbox: true, contextIsolation: true, nodeIntegration: false } });
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    window.webContents.on('will-navigate', event => event.preventDefault());
    await window.loadFile(fileURLToPath(new URL('./index.html', import.meta.url)));
    if (checkRuntime) setTimeout(() => app.exit(1), 8000).unref();
    else {
      let reading = false;
      const timer = setInterval(async () => {
        if (!online || reading) return;
        reading = true;
        try { await currentRotation(); } catch { updateRotation(null); }
        finally { reading = false; }
      }, 750);
      timer.unref();
    }
  } catch (failure) {
    console.error(failure.message);
    await stop();
    app.exit(1);
  }
}

void boot();
