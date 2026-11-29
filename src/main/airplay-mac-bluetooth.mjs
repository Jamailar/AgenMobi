import { execFile } from 'node:child_process';
import { access, mkdtemp, rm } from 'node:fs/promises';
import { createConnection } from 'node:net';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { fault } from '../shared/contracts.mjs';

const run = promisify(execFile);
const uuidPattern = /^[A-F0-9]{8}(?:-[A-F0-9]{4}){3}-[A-F0-9]{12}$/;
const directions = { w: [0, -32], a: [-32, 0], s: [0, 32], d: [32, 0] };
const maxQueueAge = 2_000;

function launchHelper(path, socketPath) {
  return run('/usr/bin/open', ['-g', '-a', path, '--args', '--socket', socketPath,
    '--parent-pid', String(process.pid)], { timeout: 3_000 });
}

function request(path, message) {
  return new Promise((resolve, reject) => {
    const socket = createConnection({ path });
    socket.setEncoding('utf8');
    socket.setTimeout(1_500, () => socket.destroy(new Error('Mac 蓝牙请求超时')));
    socket.once('connect', () => socket.write(JSON.stringify(message) + '\n'));
    let reply = '';
    socket.on('data', chunk => {
      reply += chunk;
      if (reply.length > 65_536) {
        socket.destroy(new Error('Mac 蓝牙响应太长'));
        return;
      }
      const end = reply.indexOf('\n');
      if (end < 0) return;
      try { resolve(JSON.parse(reply.slice(0, end))); }
      catch (error) { reject(error); }
      socket.destroy();
    });
    socket.once('error', reject);
    socket.once('close', () => reject(new Error('Mac 蓝牙连接已关闭')));
  });
}

function inputMessage(command) {
  if (command === 'c') return { cmd: 'click' };
  if (typeof command === 'string' && Object.hasOwn(directions, command)) {
    const [dx, dy] = directions[command];
    return { cmd: 'move', dx, dy };
  }
  if (command?.type === 'position') return { cmd: 'point', x: command.x, y: command.y };
  if (command?.type === 'move') return { cmd: 'move', dx: command.x, dy: command.y };
  if (command?.type === 'button') return { cmd: 'button', down: command.down };
  throw fault('INVALID_ARGUMENT', '不支持的 Mac 蓝牙指令');
}

export function createMacBluetooth({ helperPath, changed, enabled, launch = launchHelper }) {
  let directory;
  let socketPath;
  let closed = false;
  let launchedAt = 0;
  let polling;
  let writes = Promise.resolve();
  let endpoints = new Map();
  let view = { state: 'starting' };

  function publish(nextView, nextEndpoints = new Map()) {
    const before = JSON.stringify([view, [...endpoints]]);
    view = nextView;
    endpoints = nextEndpoints;
    if (before !== JSON.stringify([view, [...endpoints]])) changed();
  }

  function readStatus(reply) {
    if (!reply?.ok || !Array.isArray(reply.status?.hosts)) throw new Error('Mac 蓝牙状态无效');
    const status = reply.status;
    const hosts = new Map();
    for (const item of status.hosts) {
      const uuid = typeof item?.uuid === 'string' ? item.uuid.toUpperCase() : '';
      if (typeof uuid !== 'string' || !uuidPattern.test(uuid) ||
        item.capabilities?.move_click !== true || !Number.isSafeInteger(item.generation) || item.generation < 1) continue;
      if (hosts.has(`mac:${uuid}`)) throw new Error('Mac 蓝牙返回重复端点');
      hosts.set(`mac:${uuid}`, { uuid, generation: item.generation, point: item.capabilities.point === true });
    }
    if (status.published && status.advertising) publish({ state: 'ready' }, hosts);
    else if (/not allowed|unauthorized/i.test(status.bluetooth)) publish({ state: 'permissionRequired' });
    else if (/off|failed|unavailable|unsupported/i.test(status.bluetooth)) {
      publish({ state: 'unavailable', detail: /off/i.test(status.bluetooth) ? '请开启 Mac 蓝牙' : 'Mac 蓝牙服务未就绪' });
    } else publish({ state: 'starting' });
  }

  async function poll() {
    if (!directory && !enabled()) return;
    if (!directory) {
      try { await access(helperPath); }
      catch { publish({ state: 'unavailable', detail: '未找到 Mac 蓝牙控制组件' }); return; }
      directory = await mkdtemp('/tmp/agenmobi-ble-');
      socketPath = join(directory, 'input.sock');
    }
    if (closed) return;
    if (launchedAt) {
      try { readStatus(await request(socketPath, { cmd: 'status' })); return; }
      catch {
        if (Date.now() - launchedAt < 6_000) {
          publish({ state: 'starting' });
          return;
        }
      }
    }
    launchedAt = Date.now();
    publish({ state: 'starting' });
    try {
      await rm(socketPath, { force: true });
      if (closed) return;
      await launch(helperPath, socketPath);
    } catch {
      if (!closed) publish({ state: 'unavailable', detail: '无法启动 Mac 蓝牙控制组件' });
    }
  }

  function refresh() {
    if (closed) return;
    polling ??= poll().catch(() => {
      if (!closed) publish({ state: 'unavailable', detail: '无法读取 Mac 蓝牙状态' });
    }).finally(() => { polling = undefined; });
    return polling;
  }

  const timer = setInterval(() => void refresh(), 850);
  timer.unref();
  return {
    view: () => view,
    list: () => [...endpoints].map(([id, host]) => ({
      id, peerId: host.uuid, transport: 'macBluetooth',
      label: `Mac 蓝牙 · iPhone ${host.uuid.slice(-6)}`,
    })),
    token: id => endpoints.get(id)?.uuid,
    connection: id => endpoints.has(id) ? `${launchedAt}:${endpoints.get(id).generation}` : undefined,
    version: id => endpoints.has(id) ? (endpoints.get(id).point ? 3 : 2) : 0,
    refresh,
    async status(id) {
      await refresh();
      return endpoints.has(id);
    },
    send(id, command, requiredToken, canSend) {
      const expected = endpoints.get(id);
      const expectedLaunch = launchedAt;
      const queuedAt = Date.now();
      const message = inputMessage(command);
      const task = writes.then(async () => {
        const current = endpoints.get(id);
        if (closed || expectedLaunch !== launchedAt || !expected || !current || current.uuid !== requiredToken ||
          current.generation !== expected.generation) throw fault('PAIRING_REQUIRED', 'iPhone 的 Mac 蓝牙连接已变化');
        if (Date.now() - queuedAt > maxQueueAge || !canSend()) throw fault('CONTROL_DENIED', '设备卡或投屏已变化');
        let reply;
        try {
          reply = await request(socketPath, { ...message, uuid: expected.uuid, generation: expected.generation });
        } catch {
          // The request may have reached CoreBluetooth. Never replay a click.
          throw fault('RESULT_UNKNOWN', 'Mac 蓝牙未返回操作结果，请查看手机画面');
        }
        if (!reply?.ok || reply.accepted !== true) {
          if (reply?.downAccepted) throw fault('RESULT_UNKNOWN', 'Mac 蓝牙点击已发出，释放未确认，请查看手机画面');
          throw fault('CONTROL_DENIED', 'Mac 蓝牙未接受操作，请检查 iPhone 的连接状态');
        }
        return { response: 'OK', token: current.uuid };
      });
      writes = task.catch(() => {});
      return task;
    },
    async close() {
      closed = true;
      clearInterval(timer);
      await polling;
      await writes;
      if (socketPath) await request(socketPath, { cmd: 'shutdown' }).catch(() => {});
      if (directory) await rm(directory, { recursive: true, force: true });
    },
  };
}
