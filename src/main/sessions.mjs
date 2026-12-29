import { setTimeout as delay } from 'node:timers/promises';
import { fault } from '../shared/contracts.mjs';
import { readGeometry } from './adb.mjs';
import { startMirror } from './mirror.mjs';

const maxConcurrentStarts = 3;

export function createSessions({ createChannel, devices, adbPath, serverPath, desiredProfile, wantsVideo, sendVideo, extraOutputs = [], changed, onGeometryChanged, onClipboard, onSessionReady }) {
  // The desktop and Web viewer share one encoder per phone. Each decoder
  // owns its own MessagePort, readiness handshake and bounded in-flight packet.
  const outputs = [{ createChannel, wantsVideo, sendVideo }, ...extraOutputs];
  let stopped = false;
  let nextGeneration = 0;
  let starting = 0;
  const controllers = new Map();

  function changeGeometry(device, rotation, size) {
    if (device.rotation === rotation && device.size?.width === size?.width && device.size?.height === size?.height) return;
    device.rotation = rotation;
    device.size = size;
    device.geometryRevision++;
    device.snapshot = null;
    onGeometryChanged(device);
    changed();
  }

  function refreshGeometry(device) {
    if (device.geometryRead?.epoch === device.epoch && device.geometryRead.cast === device.cast) return device.geometryRead.promise;
    if (!device.row || device.status !== 'online') throw fault('DEVICE_OFFLINE', '设备离线');
    const epoch = device.epoch;
    const cast = device.cast;
    // iOS frames arrive in the phone's own buffer orientation and touches use the same space, so rotation stays 0.
    const read = device.platform === 'ios' ? Promise.resolve({ rotation: 0 }) : readGeometry({ ...device.row, adbPath });
    const promise = read.then(({ rotation }) => {
      if (device.epoch !== epoch || device.cast !== cast) throw fault('DEVICE_OFFLINE', '设备连接或画面已变化');
      const size = cast?.session.getSize();
      changeGeometry(device, rotation, size);
      if (!size) throw fault('SCREEN_UNAVAILABLE', '投屏尺寸未就绪');
      return { rotation, ...size, revision: device.geometryRevision };
    }).finally(() => {
      if (device.geometryRead?.promise === promise) device.geometryRead = null;
    });
    device.geometryRead = { epoch, cast, promise };
    return promise;
  }

  function dropPort(cast, output) {
    const sub = cast.subscriptions.get(output);
    if (!sub) return;
    cast.subscriptions.delete(output);
    sub.release?.();
    sub.port.close();
  }

  function syncPort(device, cast) {
    for (const output of outputs) {
      if (!output.wantsVideo(device)) { dropPort(cast, output); continue; }
      if (cast.subscriptions.has(output)) continue;
      const { port1, port2 } = output.createChannel();
      const sub = { port: port1, ready: false, pending: 0, release: null };
      cast.subscriptions.set(output, sub);
      port1.on('message', message => {
        const data = message.data ?? message;
        if (cast.subscriptions.get(output) !== sub) return;
        if (data?.ready) {
          sub.ready = true;
          if (cast.consumed) {
            sub.skipUntilConfig = true;
            void cast.session.resetVideo().catch(() => {});
          }
        } else if (data?.ack === sub.pending) sub.release?.();
      });
      port1.on('close', () => {
        sub.release?.();
        if (cast.subscriptions.get(output) === sub) cast.subscriptions.delete(output);
      });
      port1.start();
      if (!output.sendVideo(device.id, cast.generation, port2)) {
        dropPort(cast, output);
        port2.close();
      }
    }
  }

  function sendPacket(device, cast, packet, output, sub) {
    if (!sub.ready) return;
    if (sub.skipUntilConfig && packet.type !== 'configuration') return;
    sub.skipUntilConfig = false;
    return new Promise(resolve => {
      const id = ++cast.packetId;
      const timeout = setTimeout(() => {
        if (cast.subscriptions.get(output) === sub) dropPort(cast, output);
        resolve();
      }, 1200);
      sub.pending = id;
      sub.release = () => {
        clearTimeout(timeout);
        sub.release = null;
        resolve();
      };
      try {
        sub.port.postMessage({ id, packet, rotation: device.rotation, revision: device.geometryRevision });
      } catch {
        dropPort(cast, output);
      }
    });
  }

  async function pump(device, cast) {
    const reader = cast.session.videoStream.getReader();
    try {
      while (device.cast === cast && !stopped) {
        const { value, done } = await reader.read();
        if (done || device.cast !== cast) break;
        cast.consumed = true;
        if (value.type === 'configuration') {
          try { await refreshGeometry(device); }
          catch { if (device.cast === cast) changeGeometry(device, null, cast.session.getSize()); }
        }
        if (device.cast !== cast) break;
        const deliveries = [];
        for (const [output, sub] of cast.subscriptions) {
          const sent = sendPacket(device, cast, value, output, sub);
          if (sent) deliveries.push(sent);
        }
        if (deliveries.length) await Promise.all(deliveries);
      }
    } finally {
      reader.releaseLock();
    }
  }

  async function closeCast(device) {
    const cast = device.cast;
    if (!cast) return;
    device.cast = null;
    for (const output of outputs) dropPort(cast, output);
    changeGeometry(device, null, null);
    await cast.session.close();
  }

  function sync(device) {
    if (stopped) return;
    let state = controllers.get(device.id);
    if (!state) {
      state = { running: false, retryAt: 0 };
      controllers.set(device.id, state);
    }
    if (state.running) return;
    const profile = device.status === 'online' ? desiredProfile(device) : null;
    const cast = device.cast;
    if (cast && profile === cast.profile && cast.epoch === device.epoch) {
      syncPort(device, cast);
      return;
    }
    if (!cast && !profile && device.mirror !== 'idle') {
      device.mirror = 'idle';
      changed();
    }
    if (!cast && (!profile || starting >= maxConcurrentStarts || Date.now() < state.retryAt)) return;

    state.running = true;
    void (async () => {
      const wasCurrent = cast?.epoch === device.epoch;
      if (!profile && wasCurrent) await delay(450);
      if (device.cast === cast && cast && wasCurrent && desiredProfile(device) === cast.profile && device.status === 'online') {
        syncPort(device, cast);
        return;
      }
      await closeCast(device);
      const next = device.status === 'online' ? desiredProfile(device) : null;
      if (stopped || !next) {
        device.mirror = 'idle';
        return;
      }
      if (starting >= maxConcurrentStarts) return;
      starting++;
      const epoch = device.epoch;
      device.mirror = 'starting';
      device.error = undefined;
      changed();
      try {
        const session = device.platform === 'ios'
          ? await device.row.ios.openMirror({ profile: next })
          : await startMirror({ ...device.row, serverPath, profile: next, onClipboard: text => onClipboard?.(device, text) });
        if (stopped || device.epoch !== epoch || desiredProfile(device) !== next) {
          await session.close();
          return;
        }
        const active = { session, profile: next, epoch, generation: ++nextGeneration, packetId: 0, consumed: false, subscriptions: new Map() };
        device.cast = active;
        device.mirror = 'ready';
        syncPort(device, active);
        onSessionReady?.(device);
        void pump(device, active).catch(error => failed(device, active, error.message));
        void session.exited.then(() => failed(device, active, '投屏会话已断开'), error => failed(device, active, error.message));
      } finally {
        starting--;
      }
    })().catch(error => {
      state.retryAt = Date.now() + 1800;
      device.mirror = 'error';
      device.error = error.message;
    }).finally(() => {
      state.running = false;
      changed();
      if (!stopped) setImmediate(syncAll);
    });
  }

  function failed(device, cast, message) {
    if (device.cast !== cast) return;
    controllers.get(device.id).retryAt = Date.now() + 1200;
    device.mirror = 'error';
    device.error = message;
    void closeCast(device).catch(() => {});
    changed();
  }

  function syncAll() {
    for (const device of devices.values()) sync(device);
  }

  const scheduler = setInterval(syncAll, 500);
  scheduler.unref();

  async function waitForCast(device, check = () => {}) {
    const epoch = device.epoch;
    const end = Date.now() + 12_000;
    sync(device);
    do {
      check();
      if (device.status !== 'online' || device.epoch !== epoch) throw fault('DEVICE_OFFLINE', '设备连接已变化');
      if (device.cast?.epoch === epoch && device.cast.profile === desiredProfile(device) && device.cast.session.getSize()) return device.cast;
      if (device.mirror === 'error') throw fault('SCREEN_UNAVAILABLE', device.error || '投屏启动失败');
      await delay(80);
    } while (Date.now() < end);
    throw fault('SCREEN_UNAVAILABLE', '等待投屏超时');
  }

  async function stop() {
    stopped = true;
    clearInterval(scheduler);
    await Promise.allSettled([...devices.values()].map(closeCast));
  }

  return { sync, syncAll, waitForCast, refreshGeometry, stop };
}
