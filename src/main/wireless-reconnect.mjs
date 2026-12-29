import { androidFingerprint, connectDevice, listMdnsServices } from './adb.mjs';
import { queryBonjour, resolveBonjour } from './bonjour.mjs';
import { setTimeout as delay } from 'node:timers/promises';

const CONNECT = '_adb-tls-connect._tcp';
const SCAN_INTERVAL = 6000;

export function supportsWirelessReconnect(device) {
  return device.platform === 'android' &&
    Boolean(device.record.aliases?.some(alias => alias.connectionType === 'wifi'));
}

function matchesService(record, name) {
  if (record.aliases.some(alias => alias.connectionType === 'wifi' &&
      alias.serial.replace(/\.$/, '') === `${name}.${CONNECT}`)) return true;
  // ADB normally builds this instance name from the hardware serial and a random suffix.
  const serial = name.match(/^adb-([a-zA-Z0-9_-]{6,128})-[a-zA-Z0-9]{6}$/)?.[1];
  return Boolean(serial && record.strongId &&
    androidFingerprint(record.manufacturer, serial) === record.strongId);
}

async function browseBonjour(signal) {
  const names = new Set();
  await queryBonjour(['-B', CONNECT, 'local.'], AbortSignal.any([signal, AbortSignal.timeout(1400)]), line => {
    const match = line.match(/^\S+\s+Add\s+\d+\s+\d+\s+local\.\s+_adb-tls-connect\._tcp\.\s+(\S+)\s*$/);
    if (match) names.add(match[1]);
  });
  return names;
}

export function createWirelessReconnect({ adbPath, devices, refresh, discoverServices = listMdnsServices }) {
  const controller = new AbortController();
  const { signal } = controller;
  const attempts = new Map();
  let discovery;
  let timer;

  function discover() {
    discovery ??= Promise.all([
      discoverServices({ adbPath, signal, type: CONNECT }).catch(() => []),
      browseBonjour(signal),
    ]).finally(() => { discovery = undefined; });
    return discovery;
  }

  async function connectOffline(device) {
    const offline = () => !signal.aborted && devices.get(device.id) === device && device.status === 'offline';
    if (!offline()) return device.status === 'online';
    const [services, names] = await discover();
    const knownDevices = [...devices.values()].filter(entry => entry.platform === 'android' && entry.record.aliases);
    const matchesDevice = name => {
      const matches = knownDevices.filter(entry => matchesService(entry.record, name));
      return matches.length === 1 && matches[0] === device;
    };
    const candidates = new Map();
    for (const { name, type, address } of services) {
      if (type === CONNECT && matchesDevice(name)) candidates.set(name, address);
    }
    for (const name of names) {
      if (!candidates.has(name) && matchesDevice(name)) candidates.set(name, null);
    }

    const tried = new Set();
    async function connect(address) {
      if (!address || tried.has(address) || !offline()) return false;
      tried.add(address);
      if (!await connectDevice({ adbPath, address, signal, timeoutMs: 3000 }).catch(() => null)) return false;
      // ADB can acknowledge the connection before the device finishes authorizing the transport.
      for (let attempt = 0; attempt < 4 && offline(); attempt++) {
        await refresh();
        if (offline() && attempt < 3) await delay(250);
      }
      return device.status === 'online';
    }

    for (const [name, address] of candidates) {
      if (await connect(address)) return true;
      if (names.has(name) && offline()) {
        const endpoint = await resolveBonjour(name, CONNECT, AbortSignal.any([signal, AbortSignal.timeout(1600)]));
        if (await connect(endpoint)) return true;
      }
    }
    return device.status === 'online';
  }

  function reconnect(device) {
    if (!attempts.has(device.id)) {
      attempts.set(device.id, connectOffline(device).finally(() => attempts.delete(device.id)));
    }
    return attempts.get(device.id);
  }

  return {
    start() {
      const scanInBackground = () => {
        for (const device of devices.values()) {
          if (device.status === 'offline' && supportsWirelessReconnect(device)) {
            void reconnect(device).catch(error => console.warn('Wireless reconnect failed:', error.message));
          }
        }
      };
      scanInBackground();
      timer = setInterval(scanInBackground, SCAN_INTERVAL);
      timer.unref();
    },
    async reconnect(device) {
      await refresh();
      return reconnect(device);
    },
    stop() {
      clearInterval(timer);
      controller.abort();
    },
  };
}
