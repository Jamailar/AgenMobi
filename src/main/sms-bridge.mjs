import { createDecipheriv } from 'node:crypto';
import { createServer } from 'node:net';
import { z } from 'zod';
import { runAdb, shellAdb } from './adb.mjs';
import { fault } from '../shared/contracts.mjs';

const PHONE_PORT = 'tcp:48763';
const LIMIT = 54 * 1024;
const TTL = 5 * 60_000;
const MAX_MESSAGES = 25;
const LINK_CHECK_MS = 10_000;
const HELPER_URI = 'content://app.agenmobi.sms.balance';
export const smsPairingKey = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const messageInput = z.object({
  kind: z.literal('sms'), id: z.uuid(), body: z.string().min(1).max(8192),
  sender: z.string().max(128).optional(), receivedAt: z.number().int().positive(),
  slot: z.number().int().min(1).max(4).nullable(),
}).strict();

function codeFrom(body) {
  const codes = [...body.matchAll(/(?:验证码|校验码|动态码|verification code|security code|one[- ]time (?:code|password)|\bOTP\b)[^\d\r\n]{0,18}(?<!\d)(\d{4,8})(?!\d)|(?<!\d)(\d{4,8})(?!\d)[^\d\r\n]{0,14}(?:为.{0,3})?(?:验证码|校验码|动态码|verification code|security code|\bOTP\b)/giu)];
  const unique = new Set(codes.map(match => match[1] ?? match[2]));
  return unique.size === 1 ? unique.values().next().value : null;
}

function decrypt(payload, key) {
  try {
    const cipher = createDecipheriv('aes-256-gcm', key, payload.subarray(0, 12));
    cipher.setAuthTag(payload.subarray(-16));
    return JSON.parse(Buffer.concat([cipher.update(payload.subarray(12, -16)), cipher.final()]).toString('utf8'));
  } catch {
    return null;
  }
}

export function createSmsBridge({ store, safeStorage, getAdbPath, changed, writeClipboard, onMessage }) {
  const connections = new Map();
  const messages = new Map();
  const sockets = new Set();
  const work = new Map();
  const pairedDevices = new Map();
  const verified = new Set();
  let stopped = false;
  let starting;

  function prune(deviceId) {
    const inbox = messages.get(deviceId) ?? [];
    const fresh = inbox.filter(message => message.expiresAt > Date.now());
    if (!fresh.length) messages.delete(deviceId);
    else if (fresh.length !== inbox.length) messages.set(deviceId, fresh);
    return fresh;
  }

  function state(deviceId) {
    if (!store.read().devices.some(record => record.id === deviceId && record.smsPairing)) return null;
    const inbox = prune(deviceId);
    const active = connections.get(deviceId);
    return {
      connected: Boolean(active && verified.has(deviceId) && active.receiveSms !== false),
      receiveSms: active?.receiveSms, sendSms: active?.sendSms, keyRejected: active?.keyRejected,
      count: inbox.length, latestId: inbox[0]?.id ?? null,
    };
  }

  function list(deviceId) {
    return prune(deviceId).map(({ expiresAt, ...message }) => message);
  }

  function copy(deviceId, messageId) {
    const message = prune(deviceId).find(item => item.id === messageId);
    if (!message?.code) throw fault('NOT_FOUND', '验证码已过期或无法识别');
    writeClipboard(message.code);
  }

  function accept(payload, expectedDeviceId) {
    for (const [deviceId, connection] of connections) {
      if (expectedDeviceId !== undefined && expectedDeviceId !== deviceId) continue;
      const event = decrypt(payload, connection.key);
      if (!event) continue;
      if (event.kind === 'ping') {
        if (!verified.has(deviceId)) {
          verified.add(deviceId);
          changed();
        }
        return true;
      }
      const parsed = messageInput.safeParse(event);
      if (!parsed.success) return false;
      const { kind, receivedAt, ...message } = parsed.data;
      const now = Date.now();
      // Prefer wall time when it agrees with the host, including after the phone syncs its clock.
      const arrival = Math.abs(now - receivedAt) <= TTL ? receivedAt : receivedAt + connection.clockOffset;
      if (Math.abs(now - arrival) > TTL) return false;
      const inbox = prune(deviceId);
      verified.add(deviceId);
      if (inbox.some(item => item.id === message.id)) return true;
      const expiresAt = Math.min(now, arrival) + TTL;
      const received = { ...message, receivedAt: arrival, code: codeFrom(message.body), expiresAt };
      messages.set(deviceId, [received, ...inbox].sort((a, b) => b.receivedAt - a.receivedAt).slice(0, MAX_MESSAGES));
      if (onMessage) void Promise.resolve().then(() => onMessage(deviceId, received)).catch(() => {});
      changed();
      return true;
    }
    return false;
  }

  const server = createServer(socket => {
    sockets.add(socket);
    socket.setTimeout(2_000, () => socket.destroy());
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => socket.destroy());
    let frame = Buffer.alloc(0);
    socket.on('data', chunk => {
      if (frame.length + chunk.length > LIMIT) return socket.destroy();
      frame = Buffer.concat([frame, chunk]);
      if (frame.length < 4) return;
      const size = frame.readUInt32BE();
      if (size < 29 || size > LIMIT - 4 || frame.length > size + 4) return socket.destroy();
      if (frame.length === size + 4) socket.end(Buffer.from([Number(accept(frame.subarray(4)))]));
    });
  });
  server.maxConnections = 16;

  async function port() {
    starting ??= new Promise((resolve, reject) => {
      const failed = error => { starting = undefined; reject(error); };
      server.once('error', failed);
      server.listen(0, '127.0.0.1', () => {
        server.off('error', failed);
        resolve(server.address().port);
      });
    });
    return starting;
  }

  function serial(deviceId, operation) {
    const previous = work.get(deviceId) ?? Promise.resolve();
    const current = previous.catch(() => {}).then(operation);
    work.set(deviceId, current);
    const cleanup = () => { if (work.get(deviceId) === current) work.delete(deviceId); };
    void current.then(cleanup, cleanup);
    return current;
  }

  function target(device) {
    const adb = getAdbPath();
    if (!device.record.aliases || device.platform !== 'android' || device.status !== 'online'
        || device.row?.connectionType !== 'usb' || !device.row.transportId || !adb) return null;
    return { adb, transportId: device.row.transportId };
  }

  async function removeLink(connection) {
    if (!connection) return;
    const { adb, transportId } = connection;
    await runAdb(adb, ['-t', String(transportId), 'reverse', '--remove', PHONE_PORT], { timeoutMs: 2_000 }).catch(() => {});
  }

  async function link(device, key) {
    const currentTarget = target(device);
    if (stopped || !currentTarget) throw fault('DEVICE_OFFLINE', '请使用 USB 连接已登记的安卓手机');
    const { adb, transportId } = currentTarget;
    const epoch = device.epoch;
    const hostPort = await port();
    const args = ['-t', String(transportId)];
    const sampledAt = Date.now();
    const phoneTime = await runAdb(adb, [...args, 'shell', 'date', '+%s'], { timeoutMs: 2_000, maxBytes: 128 })
      .then(output => output.toString().trim()).catch(() => '');
    const phoneMillis = Number(phoneTime) * 1_000;
    const difference = Math.round((sampledAt + Date.now()) / 2) - phoneMillis;
    const clockOffset = /^\d{1,11}$/.test(phoneTime) && Math.abs(difference) > TTL ? difference : 0;
    await runAdb(adb, [...args, 'reverse', PHONE_PORT, `tcp:${hostPort}`], { timeoutMs: 3_000 });
    const connection = { ...currentTarget, key, epoch, clockOffset, hostPort };
    if (stopped || epoch !== device.epoch) {
      await removeLink(connection);
      throw fault('DEVICE_OFFLINE', '手机连接已变化');
    }
    connections.set(device.id, connection);
  }

  async function pair(device, pairingKey) {
    if (!safeStorage.isEncryptionAvailable()) throw fault('UNAVAILABLE', '系统安全存储不可用，无法保存配对密钥');
    const key = Buffer.from(pairingKey, 'base64url');
    if (key.length !== 32 || key.toString('base64url') !== pairingKey) throw fault('INVALID_ARGUMENT', '配对密钥无效');
    await serial('pair', () => serial(device.id, async () => {
      for (const record of store.read().devices) {
        if (!record.smsPairing) continue;
        if (record.id === device.id) throw fault('DUPLICATE', '请先解除现有短信配对');
        const previousKey = safeStorage.decryptString(Buffer.from(record.smsPairing, 'base64'));
        if (previousKey === pairingKey) throw fault('DUPLICATE', '此密钥已配对到另一台手机');
      }
      await link(device, key);
      try {
        const encrypted = safeStorage.encryptString(pairingKey).toString('base64');
        await store.update(draft => {
          const record = draft.devices.find(item => item.id === device.id);
          if (!record) throw fault('DEVICE_NOT_FOUND', '手机尚未登记');
          record.smsPairing = encrypted;
        });
        messages.delete(device.id);
        verified.delete(device.id);
        pairedDevices.set(device.id, device);
        changed();
      } catch (error) {
        const connection = connections.get(device.id);
        connections.delete(device.id);
        await removeLink(connection);
        throw error;
      }
    }));
    void sync(device);
  }

  function invalidate(deviceId) {
    if (verified.delete(deviceId)) changed();
  }

  async function probe(device, active) {
    const { adb, transportId } = active;
    const listing = await runAdb(adb, ['-t', String(transportId), 'reverse', '--list'], { timeoutMs: 2_000 });
    const linked = listing.toString().trim().split(/\r?\n/).some(line =>
      line.trim().split(/\s+/).slice(-2).join(' ') === `${PHONE_PORT} tcp:${active.hostPort}`);
    if (!linked) return false;

    const output = await shellAdb({ adbPath: adb, transportId, timeoutMs: 6_000, maxBytes: 256 * 1024,
      args: ['content', 'call', '--uri', HELPER_URI, '--method', 'bridgeStatus'] });
    if (active.epoch !== device.epoch) return false;
    // Older helpers have no health method. Their reverse mapping and normal SMS still work.
    const reachable = output.match(/\breachable=(true|false)\b/)?.[1];
    if (reachable === undefined) return true;
    for (const name of ['receiveSms', 'sendSms', 'keyRejected']) {
      const value = output.match(new RegExp(`\\b${name}=(true|false)\\b`))?.[1];
      if (value === undefined || active[name] === (value === 'true')) continue;
      active[name] = value === 'true';
      changed();
    }
    if (reachable === 'true') return true;
    const usbPing = output.match(/\busbPing=([\w-]+)/)?.[1];
    if (usbPing && acceptUsb(usbPing, device.id)) {
      const batch = output.match(/\busbFrames=([\w:.;-]+)/)?.[1];
      const acknowledged = [];
      for (const entry of batch?.split(';') ?? []) {
        const [id, frame] = entry.split('.');
        if (/^\d{13}:\w{8}(?:-\w{4}){3}-\w{12}$/.test(id) && frame && acceptUsb(frame, device.id)) acknowledged.push(id);
      }
      if (acknowledged.length && active.epoch === device.epoch) {
        await shellAdb({ adbPath: adb, transportId, timeoutMs: 3_000, maxBytes: 4096,
          args: ['content', 'call', '--uri', HELPER_URI, '--method', 'bridgeAck', '--arg', acknowledged.join(';')] })
          .catch(() => {});
      }
      return true;
    }
    if (usbPing && !active.keyRejected) {
      active.keyRejected = true;
      changed();
    }
    // A missing or rejected key requires pairing. Rebuilding a working tunnel cannot help.
    invalidate(device.id);
    return active.keyRejected || !/\bpaired=true\b/.test(output);
  }

  function acceptUsb(encoded, deviceId) {
    const frame = Buffer.from(encoded, 'base64url');
    return frame.length >= 33 && frame.length <= LIMIT && frame.readUInt32BE() === frame.length - 4
      && accept(frame.subarray(4), deviceId);
  }

  function sync(device) {
    const { id } = device;
    if (stopped || !store.read().devices.some(record => record.id === id && record.smsPairing)) return;
    pairedDevices.set(id, device);
    return serial(id, async () => {
      const encrypted = store.read().devices.find(record => record.id === id)?.smsPairing;
      if (stopped || !encrypted) return;
      const active = connections.get(id);
      const current = target(device);
      const sameLink = active && current && active.epoch === device.epoch
        && active.adb === current.adb && active.transportId === current.transportId;
      if (sameLink) {
        try {
          if (await probe(device, active)) return;
        } catch {
          invalidate(id);
          // Leave the mapping in place on an ADB timeout and check again on the next tick.
          return;
        }
      }
      if (connections.delete(id)) changed();
      invalidate(id);
      await removeLink(active);
      if (!target(device) || stopped) return;
      const key = Buffer.from(safeStorage.decryptString(Buffer.from(encrypted, 'base64')), 'base64url');
      await link(device, key);
      await probe(device, connections.get(id));
    }).catch(() => { invalidate(id); });
  }

  function unpair(deviceId) {
    return serial(deviceId, async () => {
      await store.update(draft => {
        const record = draft.devices.find(item => item.id === deviceId);
        if (record) delete record.smsPairing;
      });
      const active = connections.get(deviceId);
      pairedDevices.delete(deviceId);
      connections.delete(deviceId);
      messages.delete(deviceId);
      verified.delete(deviceId);
      changed();
      await removeLink(active);
    });
  }

  const expiration = setInterval(() => {
    let expired = false;
    for (const [deviceId, inbox] of messages) expired = prune(deviceId).length !== inbox.length || expired;
    if (expired) changed();
  }, 5_000);
  expiration.unref();
  const monitoring = setInterval(() => {
    for (const [id, device] of pairedDevices) {
      if (!work.has(id) && target(device)) void sync(device);
    }
  }, LINK_CHECK_MS);
  monitoring.unref();

  async function stop() {
    stopped = true;
    clearInterval(expiration);
    clearInterval(monitoring);
    await Promise.allSettled(work.values());
    await Promise.allSettled([...connections.values()].map(removeLink));
    connections.clear();
    pairedDevices.clear();
    messages.clear();
    for (const socket of sockets) socket.destroy();
    if (server.listening) await new Promise(resolve => server.close(resolve));
  }

  return { state, list, copy, pair, sync, unpair, stop };
}
