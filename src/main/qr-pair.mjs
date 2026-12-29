import { randomBytes, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import QRCode from 'qrcode';
import { connectDevice, listDevices, listMdnsServices, pairWireless } from './adb.mjs';
import { queryBonjour, resolveBonjour } from './bonjour.mjs';

const PAIRING = '_adb-tls-pairing._tcp';
const CONNECT = '_adb-tls-connect._tcp';
const SCAN_MS = 5 * 60_000;
const CONNECT_MS = 9000;

async function browsePairingBonjour(name, signal) {
  const service = await queryBonjour(['-B', PAIRING, 'local.'], signal, line => {
    const added = line.match(/^\S+\s+Add\s+\d+\s+\d+\s+local\.\s+_adb-tls-pairing\._tcp\.\s+(\S+)\s*$/);
    if (added?.[1] === name) return name;
  });
  if (service) return resolveBonjour(service, PAIRING, signal);
  return null;
}

async function waitForPairing({ adbPath, signal, discover }, name) {
  const lookup = new AbortController();
  const lookupSignal = AbortSignal.any([signal, lookup.signal, AbortSignal.timeout(SCAN_MS)]);
  let bonjour;
  void browsePairingBonjour(name, lookupSignal).then(address => { bonjour = address; });
  try {
    while (!lookupSignal.aborted) {
      const services = await discover({ adbPath, signal: lookupSignal, type: PAIRING }).catch(() => []);
      lookupSignal.throwIfAborted();
      const address = services.find(service => service.name === name && service.type === PAIRING)?.address || bonjour;
      if (address) return address;
      await delay(500, undefined, { signal: lookupSignal });
    }
    lookupSignal.throwIfAborted();
  } catch (error) {
    signal.throwIfAborted();
    if (!lookupSignal.aborted) throw error;
    return null;
  } finally {
    lookup.abort();
  }
}

async function waitForConnection({ adbPath, signal, discover }, guid) {
  if (!guid) return false;
  const lookup = new AbortController();
  const lookupSignal = AbortSignal.any([signal, lookup.signal, AbortSignal.timeout(CONNECT_MS)]);
  const attempted = new Set();
  let bonjour;
  void resolveBonjour(guid, CONNECT, lookupSignal).then(address => { bonjour = address; });
  try {
    while (!lookupSignal.aborted) {
      const options = { adbPath, signal: lookupSignal, timeoutMs: 2000 };
      const [devices, services] = await Promise.all([
        listDevices(options).catch(() => []), discover({ ...options, type: CONNECT }).catch(() => []),
      ]);
      lookupSignal.throwIfAborted();
      const endpoint = services.find(service => service.name === guid && service.type === CONNECT)?.address || bonjour;
      const serial = guid + '.' + CONNECT;
      if (devices.some(device => device.state === 'device' &&
        (device.serial.replace(/\.$/, '') === serial || (endpoint && device.serial === endpoint)))) return true;
      if (endpoint && !attempted.has(endpoint)) {
        attempted.add(endpoint);
        if (await connectDevice({ ...options, address: endpoint }).catch(() => null)) return true;
      }
      await delay(450, undefined, { signal: lookupSignal });
    }
  } catch (error) {
    signal.throwIfAborted();
    if (!lookupSignal.aborted) throw error;
  } finally {
    lookup.abort();
  }
  return false;
}

export function createQrPairing({ adbPath, changed, discover = listMdnsServices }) {
  let active = null;

  function publish(session, status, message, image) {
    if (active !== session || session.controller.signal.aborted) return;
    session.state = { id: session.id, status, message, ...(image ? { image } : {}) };
    changed();
  }

  async function pair(session, name, secret) {
    const { signal } = session.controller;
    const options = { adbPath, signal, discover };
    let paired = false;
    try {
      const address = await waitForPairing(options, name);
      if (!address) {
        publish(session, 'error', '二维码已过期。请先退出手机上的扫码页，再重试并扫描新码。');
        return;
      }
      signal.throwIfAborted();
      publish(session, 'pairing', '已发现手机，正在配对…');
      const result = await pairWireless({ ...options, address, secret });
      paired = true;
      publish(session, 'connecting', '配对成功，正在连接…');
      const connected = await waitForConnection(options, result.guid);
      if (connected) publish(session, 'connected', '手机已连接，可以在设备墙查看。');
      else publish(session, 'paired', '配对成功。请填写手机「无线调试」主页面的 IP 地址和端口，再点击连接。');
    } catch {
      if (paired) publish(session, 'paired', '配对成功。请填写手机「无线调试」主页面的 IP 地址和端口，再点击连接。');
      else publish(session, 'error', '配对失败，请重新生成二维码并扫码。');
    }
  }

  function cancel(id = active?.id) {
    if (!active || active.id !== id) return;
    active.controller.abort();
    active = null;
    changed();
  }

  return {
    async start() {
      const name = 'studio-' + randomBytes(5).toString('hex');
      const secret = randomBytes(8).toString('hex');
      const image = await QRCode.toDataURL(`WIFI:T:ADB;S:${name};P:${secret};;`, { width: 256, margin: 4 });
      cancel();
      const session = { id: randomUUID(), controller: new AbortController(), state: null };
      active = session;
      const expiresAt = new Date(Date.now() + SCAN_MS).toLocaleTimeString('zh-CN', { hour12: false });
      publish(session, 'waiting', `等待手机扫码。二维码有效至 ${expiresAt}。`, image);
      void pair(session, name, secret);
      return session.state;
    },
    state: () => active?.state ?? null,
    cancel,
  };
}
