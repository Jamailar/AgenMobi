import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { open } from 'node:fs/promises';
import { AdbServerClient } from '@yume-chan/adb';
import { AdbServerNodeTcpConnector } from '@yume-chan/adb-server-node-tcp';
import { fault } from '../shared/contracts.mjs';

const TEXT_LIMIT = 256 * 1024;
const PNG_LIMIT = 32 * 1024 * 1024;
const DEST_DIR = '/sdcard/Pictures/AgenMobi-M0';
const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function adbBinary(adbPath) {
  if (adbPath === undefined) return 'adb';
  if (typeof adbPath !== 'string' || !adbPath.trim()) throw new Error('adbPath must be a nonempty path');
  return adbPath;
}

function transportArg(transportId) {
  const id = Number(transportId);
  if (!Number.isSafeInteger(id) || id < 1) throw new Error('Valid ADB transport ID required');
  return ['-t', String(id)];
}

export function runAdb(adbPath, args, { timeoutMs = 12_000, maxBytes = TEXT_LIMIT, stdin, signal } = {}) {
  if (!Array.isArray(args) || !args.every((arg) => typeof arg === 'string' && !arg.includes('\0'))) {
    throw new TypeError('ADB arguments must be strings without NUL');
  }
  return new Promise((resolve, reject) => {
    const child = spawn(adbBinary(adbPath), args, { stdio: [stdin === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'], windowsHide: true, signal });
    const stdout = [];
    const stderr = [];
    let outSize = 0;
    let errSize = 0;
    let failure;
    if (stdin !== undefined) {
      child.stdin.on('error', () => {});
      child.stdin.end(stdin);
    }
    const timer = setTimeout(() => {
      const command = args[0] === '-t' ? args[2] : args[0];
      const description = command === 'shell' && args.includes('uiautomator') ? 'uiautomator dump' : command;
      failure ??= fault('ADB_TIMEOUT', `手机 ADB 指令 ${description ?? ''} 在 ${timeoutMs} 毫秒内未响应`);
      child.kill('SIGKILL');
    }, timeoutMs);
    const collect = (chunks, kind) => (chunk) => {
      if (kind === 'out') outSize += chunk.length;
      else errSize += chunk.length;
      if (outSize > maxBytes || errSize > TEXT_LIMIT) {
        failure ??= new Error('ADB output exceeded limit');
        child.kill('SIGKILL');
        return;
      }
      chunks.push(chunk);
    };
    child.stdout.on('data', collect(stdout, 'out'));
    child.stderr.on('data', collect(stderr, 'err'));
    child.once('error', (error) => { failure ??= error; });
    child.once('close', (code) => {
      clearTimeout(timer);
      if (failure) return reject(failure);
      if (code !== 0) {
        const detail = (Buffer.concat(stderr).toString('utf8').trim() ||
          Buffer.concat(stdout).toString('utf8').trim()).slice(0, 500);
        return reject(new Error(`ADB exited ${code}: ${detail || args[0]}`));
      }
      resolve(Buffer.concat(stdout));
    });
  });
}

async function textAdb(adbPath, args, options) {
  return (await runAdb(adbPath, args, options)).toString('utf8').trim();
}

// adb shell concatenates arguments before handing them to the device's shell.
// Quote every argument here, including paths, instead of relying on spawn's argv.
export function shellAdb({ adbPath, transportId, args, timeoutMs, maxBytes, signal } = {}) {
  if (!Array.isArray(args) || !args.length || !args.every((arg) => typeof arg === 'string' && !arg.includes('\0'))) {
    throw new TypeError('Shell arguments must be nonempty strings without NUL');
  }
  const command = args.map((arg) => `'${arg.replaceAll("'", "'\\''")}'`).join(' ');
  return textAdb(adbPath, [...transportArg(transportId), 'shell', command], { timeoutMs, maxBytes, signal });
}

export function dumpUiHierarchy({ adbPath, transportId, timeoutMs }) {
  // Force a PTY so UiAutomator can stream the XML to /dev/tty without leaving it on the phone.
  return textAdb(adbPath, [...transportArg(transportId), 'shell', '-tt', 'uiautomator', 'dump', '/dev/tty'],
    { timeoutMs, maxBytes: 1024 * 1024 });
}

export async function listDevices({ adbPath, signal, timeoutMs } = {}) {
  const listing = await textAdb(adbPath, ['devices', '-l'], { signal, timeoutMs });
  return listing.split(/\r?\n/).flatMap((line) => {
    const match = line.match(/^(\S+)\s+(device|offline|unauthorized|recovery|sideload|bootloader|no permissions)(?:\s+(.*))?$/);
    if (!match) return [];
    const [, serial, state, raw = ''] = match;
    const fields = Object.fromEntries([...raw.matchAll(/(?:^|\s)([\w_]+):(\S+)/g)].map((m) => [m[1], m[2]]));
    const id = Number(fields.transport_id);
    const wifi = /(?:^\[.*\]|^[^:]+):\d+$/.test(serial) || /\._adb-tls-connect\._tcp\.?$/.test(serial);
    return [{ serial, state, transportId: Number.isSafeInteger(id) && id > 0 ? id : null,
      model: fields.model || null, product: fields.product || null, device: fields.device || null,
      connectionType: fields.usb ? 'usb' : wifi ? 'wifi' : 'other' }];
  });
}

/** Tango supplies immediate notifications; reconciliation also covers its omitted
 * offline states and reconnects after an ADB server restart (including v37). */
export async function watchDevices({ adbPath, adbHost = '127.0.0.1', adbPort = 5037,
  onChange, onError = () => {}, pollIntervalMs = 3_000 } = {}) {
  if (typeof onChange !== 'function') throw new TypeError('onChange is required');
  let stopped = false;
  let observer;
  let tracking;
  let refreshing;
  let refreshAgain = false;
  let signature;
  const connections = new Set();
  const connector = new AdbServerNodeTcpConnector({ host: adbHost, port: adbPort });
  const connect = connector.connect.bind(connector);
  connector.connect = async (...args) => {
    const connection = await connect(...args);
    if (stopped) { await connection.close(); throw new Error('Device watcher stopped'); }
    connections.add(connection);
    void connection.closed.then(() => connections.delete(connection), () => connections.delete(connection));
    return connection;
  };
  const report = (error) => {
    signature = undefined;
    if (!stopped) { try { onError(error); } catch {} }
  };
  function refresh() {
    if (stopped) return Promise.resolve();
    if (refreshing) { refreshAgain = true; return refreshing; }
    refreshing = (async () => {
      do {
        refreshAgain = false;
        try {
          const rows = await listDevices({ adbPath });
          const next = JSON.stringify(rows);
          if (!stopped && next !== signature) { signature = next; await onChange(rows); }
        } catch (error) { report(error); }
      } while (refreshAgain && !stopped);
    })().finally(() => { refreshing = undefined; });
    return refreshing;
  }
  function track() {
    if (stopped || observer || tracking) return;
    tracking = (async () => {
      try {
        // A fresh client avoids reusing an errored observer owner in Tango 2.3.1.
        const candidate = await new AdbServerClient(connector).trackDevices({ includeStates: ['device', 'unauthorized', 'offline'] });
        if (stopped) { await candidate.stop(); return; }
        observer = candidate;
        candidate.onListChange(() => { void refresh(); });
        candidate.onError((error) => {
          if (observer === candidate) observer = undefined;
          void Promise.resolve(candidate.stop()).catch(() => {});
          report(error);
          void refresh();
        });
      } catch (error) { report(error); }
    })().finally(() => { tracking = undefined; });
  }
  await refresh(); // Also starts the system ADB server before Tango connects.
  track();
  const timer = setInterval(() => { void refresh(); track(); }, Math.max(500, pollIntervalMs));
  timer.unref?.();
  async function stop() {
    if (stopped) return;
    stopped = true;
    clearInterval(timer);
    await Promise.allSettled([observer?.stop(), ...Array.from(connections, (connection) => connection.close())]);
    connections.clear();
  }
  return { refresh, stop };
}

function connectionAddress(address) {
  if (typeof address !== 'string' || !/^(?:[a-zA-Z0-9](?:[a-zA-Z0-9.-]*[a-zA-Z0-9])?|\[[a-fA-F0-9:]+(?:%[a-zA-Z0-9_.-]+)?\]):\d{1,5}$/.test(address)) {
    throw new TypeError('Use a host:port address (IPv6 must be bracketed)');
  }
  const port = Number(address.slice(address.lastIndexOf(':') + 1));
  if (port < 1 || port > 65535) throw new RangeError('Invalid connection port');
  return address;
}

export async function pairDevice({ adbPath, address, code } = {}) {
  if (typeof code !== 'string' || !/^\d{6}$/.test(code)) throw new TypeError('Pairing code must contain six digits');
  const result = await pairWireless({ adbPath, address, secret: code });
  return { address: result.address, status: result.status };
}

export async function pairWireless({ adbPath, address, secret, signal }) {
  const output = await textAdb(adbPath, ['pair', connectionAddress(address)], {
    timeoutMs: 30_000, stdin: `${secret}\n`, signal,
  });
  if (!/Successfully paired to\b/i.test(output)) throw new Error('ADB did not confirm pairing');
  return { address, status: 'paired', guid: output.match(/\[guid=([a-zA-Z0-9_-]{1,63})\]/)?.[1] };
}

export async function connectDevice({ adbPath, address, signal, timeoutMs = 20_000 } = {}) {
  const output = await textAdb(adbPath, ['connect', connectionAddress(address)], { timeoutMs, signal });
  if (!/\b(?:already )?connected to\b/i.test(output)) throw new Error(`ADB connection failed: ${output.slice(0, 300)}`);
  return { address, status: 'connected' };
}

export async function listMdnsServices({ adbPath, signal }) {
  const output = await textAdb(adbPath, ['mdns', 'services'], { timeoutMs: 2000, signal });
  return output.split(/\r?\n/).flatMap(line => {
    const match = line.trim().match(/^(\S+)\s+(_adb-tls-(?:pairing|connect)\._tcp)\.?\s+(\S+)$/);
    if (!match) return [];
    const [, name, type, address] = match;
    try { return [{ name, type, address: connectionAddress(address) }]; }
    catch { return []; }
  });
}

export function androidFingerprint(manufacturer, serial) {
  return manufacturer && serial
    ? createHash('sha256').update(`android-hardware-v1\0${manufacturer}\0${serial}`).digest('hex') : null;
}

export async function readDeviceIdentity({ transportId, adbPath } = {}) {
  const properties = ['ro.product.manufacturer', 'ro.product.model', 'ro.build.version.release', 'ro.boot.serialno', 'ro.serialno'];
  const values = await Promise.all(properties.map((property) => shellAdb({ adbPath, transportId, args: ['getprop', property] })));
  const [manufacturer, model, androidVersion, bootSerial, propertySerial] = values;
  const valid = (value) => /^[a-zA-Z0-9_-]{6,128}$/.test(value)
    && !/^(?:unknown|null|none|android|0123456789abcdef|1234567890(?:abcdef)?|default)$/i.test(value)
    && !/^(.)\1+$/.test(value);
  const candidates = [bootSerial, propertySerial].filter(valid);
  // Do not infer identity from IP, build fingerprint, model, or transport serial.
  const hardwareSerial = candidates.length && new Set(candidates).size === 1 ? candidates[0] : null;
  const fingerprint = androidFingerprint(manufacturer, hardwareSerial);
  return { manufacturer, model, androidVersion, hardwareSerial, fingerprint };
}

export async function selectDevice({ serial, adbPath } = {}) {
  if (typeof serial !== 'string' || !serial.trim() || serial !== serial.trim()) {
    throw new Error('Explicit --serial is required');
  }
  const listing = await textAdb(adbPath, ['devices', '-l']);
  const matches = listing.split(/\r?\n/).slice(1).map((line) => {
    const match = line.match(/^(\S+)\s+(\S+)(?:\s+(.*))?$/);
    if (!match || match[1] !== serial) return null;
    const fields = match[3] || '';
    const transport = fields.match(/(?:^|\s)transport_id:(\d+)(?:\s|$)/);
    const model = fields.match(/(?:^|\s)model:(\S+)(?:\s|$)/);
    return { state: match[2], transportId: transport?.[1], model: model?.[1] || null };
  }).filter(Boolean);
  if (matches.length !== 1 || matches[0].state !== 'device' || !matches[0].transportId) {
    throw new Error(`Serial ${serial} must match exactly one online ADB transport with transport_id`);
  }
  const { transportId, model } = matches[0];
  const target = transportArg(transportId);
  const [androidVersion, manufacturer] = await Promise.all([
    textAdb(adbPath, [...target, 'shell', 'getprop', 'ro.build.version.release']),
    textAdb(adbPath, [...target, 'shell', 'getprop', 'ro.product.manufacturer']),
  ]);
  return { serial, transportId: Number(transportId), model, androidVersion, manufacturer };
}

function parseRotation(output) {
  // InputReader's default-display viewport distinguishes 180° changes and avoids
  // guessing from external displays or historical WindowManager entries.
  const viewports = [...output.matchAll(/(?:DisplayViewport|Viewport)\s*\{([^}]+)\}/g),
    ...output.matchAll(/\bViewport\s+[A-Z_]+:\s*([^\n]+)/g)]
    .map((match) => match[1]).filter((value) => /\bdisplayId\s*=\s*0\b/.test(value)
      && !/\b(?:valid|isActive)\s*=\s*false\b/.test(value));
  if (viewports.length) {
    const rotations = viewports.map((value) => value.match(/\borientation\s*=\s*([0-3])\b/)?.[1]).filter((value) => value !== undefined);
    if (new Set(rotations).size > 1) throw new Error('Conflicting default-display rotations');
    if (rotations.length) {
      const frame = viewports[0].match(/\blogicalFrame\s*=\s*\[\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\]/);
      const width = frame ? Number(frame[3]) - Number(frame[1]) : null;
      const height = frame ? Number(frame[4]) - Number(frame[2]) : null;
      return { rotation: Number(rotations[0]) * 90,
        ...(width > 0 && height > 0 && width <= 16384 && height <= 16384 ? { width, height } : {}) };
    }
  }
  // Legacy single-display dumps: ambiguous multi-display output must fail closed.
  const displayIds = [...output.matchAll(/\b(?:displayId|mDisplayId)\s*[=:]\s*(\d+)\b/g)].map((m) => m[1]);
  if (displayIds.some((id) => id !== '0')) return null;
  const patterns = [
    /\bSurfaceOrientation:\s*([0-3])\b/g,
    /\bmCurrentRotation\s*=\s*(?:ROTATION_)?(0|90|180|270)\b/g,
    /\bmRotation\s*=\s*(?:ROTATION_)?(0|1|2|3|90|180|270)\b/g,
    /\bdisplayId=0\b[^\n]*\borientation=([0-3])\b/g,
  ];
  for (const pattern of patterns) {
    const values = [...output.matchAll(pattern)].map((match) => Number(match[1]));
    if (!values.length) continue;
    const degrees = values.map((value) => value <= 3 ? value * 90 : value);
    if (new Set(degrees).size !== 1) throw new Error('Conflicting default-display rotations');
    return { rotation: degrees[0] };
  }
  return null;
}

export async function readGeometry({ transportId, adbPath } = {}) {
  const target = transportArg(transportId);
  let geometry = null;
  let input;
  try {
    input = await textAdb(adbPath, [...target, 'shell', 'dumpsys', 'input'], { timeoutMs: 15_000, maxBytes: 2 * 1024 * 1024 });
  } catch {
    // Some Android versions omit or restrict this dump; try WindowManager.
  }
  if (input) geometry = parseRotation(input);
  if (geometry === null) {
    const window = await textAdb(adbPath, [...target, 'shell', 'dumpsys', 'window'], { timeoutMs: 15_000, maxBytes: 2 * 1024 * 1024 });
    geometry = parseRotation(window);
  }
  if (geometry === null) throw new Error('Default-display rotation unavailable; refusing to guess');
  return geometry;
}

export async function captureScreen({ transportId, adbPath, timeoutMs = 20_000 } = {}) {
  const png = await runAdb(adbPath, [...transportArg(transportId), 'exec-out', 'screencap', '-p'], {
    timeoutMs,
    maxBytes: PNG_LIMIT,
  });
  if (png.length < 24 || !png.subarray(0, 8).equals(PNG_SIGNATURE) || png.toString('ascii', 12, 16) !== 'IHDR') {
    throw new Error('ADB screencap did not return a PNG');
  }
  const width = png.readUInt32BE(16);
  const height = png.readUInt32BE(20);
  if (!width || !height || width > 16384 || height > 16384) throw new Error('Invalid PNG dimensions');
  return { png, width, height };
}

async function validatePngPath(localPath) {
  if (typeof localPath !== 'string' || !localPath) throw new Error('localPath is required');
  const file = await open(localPath, 'r');
  try {
    const header = Buffer.alloc(8);
    const { bytesRead } = await file.read(header, 0, 8, 0);
    if (bytesRead !== 8 || !header.equals(PNG_SIGNATURE)) throw new Error('Test image must be a PNG');
  } finally {
    await file.close();
  }
}

export async function pushTestImage({ transportId, adbPath, localPath } = {}) {
  const target = transportArg(transportId);
  await validatePngPath(localPath);
  const filename = `agenmobi-m0-${randomUUID()}.png`;
  const remotePath = `${DEST_DIR}/${filename}`;
  const result = {
    remotePath,
    push: { status: 'pending', succeeded: false, error: null },
    scan: { requested: false, error: null },
    index: { confirmed: false, uri: null, error: null },
  };
  try {
    await textAdb(adbPath, [...target, 'shell', 'mkdir', '-p', DEST_DIR]);
  } catch (error) {
    result.push.status = 'failed';
    result.push.error = error.message;
    return result;
  }
  try {
    await textAdb(adbPath, [...target, 'push', localPath, remotePath], { timeoutMs: 120_000 });
    result.push.status = 'succeeded';
    result.push.succeeded = true;
  } catch (error) {
    // A lost reply cannot prove whether bytes reached the device.
    result.push.status = 'unknown';
    result.push.error = error.message;
    return result;
  }

  // This broadcast is a deprecated best-effort request, not proof of indexing.
  try {
    await textAdb(adbPath, [...target, 'shell', 'am', 'broadcast', '-a',
      'android.intent.action.MEDIA_SCANNER_SCAN_FILE', '-d', `file://${remotePath}`]);
    result.scan.requested = true;
  } catch (error) {
    result.scan.error = error.message;
  }

  // adb shell runs a remote command interpreter; quote this generated SQL
  // expression as one remote argument. No caller-controlled value enters it.
  const where = `_display_name='${filename}'`;
  const remoteWhereArg = `'${where.replaceAll("'", "'\\''")}'`;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    if (attempt) await new Promise((resolve) => setTimeout(resolve, 500));
    try {
      const output = await textAdb(adbPath, [...target, 'shell', 'content', 'query', '--uri',
        'content://media/external/images/media', '--projection', '_id:_display_name', '--where', remoteWhereArg],
      { timeoutMs: 10_000 });
      const row = output.split(/\r?\n/).find((line) =>
        line.includes(`_display_name=${filename}`));
      const id = row?.match(/(?:^|[,\s])_id=(\d+)(?:[,\s]|$)/)?.[1];
      if (id) {
        result.index.confirmed = true;
        result.index.uri = `content://media/external/images/media/${id}`;
        result.index.error = null;
        break;
      }
    } catch (error) {
      result.index.error = error.message;
      break;
    }
  }
  return result;
}

const PACKAGE_LINE = /^([A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z0-9_]+)+)\/\S+$/;

/** Launcher apps on one device. Third-party apps are marked so the picker can list them first. */
export async function listLaunchableApps({ adbPath, transportId } = {}) {
  const [launchable, thirdParty] = await Promise.allSettled([
    shellAdb({ adbPath, transportId, args: ['cmd', 'package', 'query-activities', '--brief',
      '-a', 'android.intent.action.MAIN', '-c', 'android.intent.category.LAUNCHER'], timeoutMs: 15_000 }),
    shellAdb({ adbPath, transportId, args: ['pm', 'list', 'packages', '-3'], timeoutMs: 15_000 }),
  ]);
  const user = new Set(thirdParty.status === 'fulfilled'
    ? thirdParty.value.split(/\r?\n/).map(line => line.trim().replace(/^package:/, '')).filter(Boolean) : []);
  let packages = launchable.status === 'fulfilled'
    ? launchable.value.split(/\r?\n/).map(line => line.trim().match(PACKAGE_LINE)?.[1]).filter(Boolean) : [];
  if (!packages.length) {
    if (!user.size) throw launchable.status === 'rejected' ? launchable.reason : new Error('无法读取应用列表');
    packages = [...user];
  }
  return [...new Set(packages)]
    .map(packageName => ({ packageName, userApp: user.has(packageName) }))
    .sort((a, b) => Number(b.userApp) - Number(a.userApp) || a.packageName.localeCompare(b.packageName));
}

const ACCOUNT_LINE = /Account \{name=(.+?), type=([^}\s]+)\}/g;

function parcelWords(output) {
  const lines = output.matchAll(/^\s*(?:Result: Parcel\(|0x[\da-f]+:\s*)((?:[\da-f]{8}[ \t]*)+)/gim);
  return [...lines].flatMap(([, hex]) => hex.trim().split(/\s+/).map(word => Number.parseInt(word, 16)));
}

async function readAndroid12SimNumber({ adbPath, transportId, slot }) {
  // Android 12 AIDL transactions for ISub.getSubId and IPhoneSubInfo.getLine1NumberForSubscriber.
  // The transaction numbers are private and vary with Android versions; only SDK 31 uses this path.
  const call = async (...args) => parcelWords(await shellAdb({
    adbPath, transportId, args: ['service', 'call', ...args], timeoutMs: 2500,
  }));
  const [subError, count, subId] = await call('isub', '28', 'i32', String(slot - 1));
  if (subError !== 0 || count !== 1 || subId === undefined || subId >= 0x7fffffff) return '';

  const [numberError, length, ...data] = await call('iphonesubinfo', '16', 'i32', String(subId), 's16', 'com.android.shell', 's16', '');
  if (numberError !== 0 || !length || length > 32 || length * 2 > data.length * 4) return '';
  const bytes = Buffer.alloc(data.length * 4);
  data.forEach((word, index) => bytes.writeUInt32LE(word, index * 4));
  const value = bytes.toString('utf16le', 0, length * 2).trim();
  if (!/^\+?[\d ()-]+$/.test(value)) return '';
  const number = value.replace(/[ ()-]/g, '');
  return /^\+?\d{6,15}$/.test(number) && /[1-9]/.test(number) ? number : '';
}

/**
 * Read SIM state, available line numbers, system accounts and installed packages without root.
 * A line number may be missing even when the slot and carrier are known.
 */
export async function readDeviceProfile({ adbPath, transportId } = {}) {
  const [states, carriers, accounts, packages, sdk] = await Promise.allSettled([
    shellAdb({ adbPath, transportId, args: ['getprop', 'gsm.sim.state'] }),
    shellAdb({ adbPath, transportId, args: ['getprop', 'gsm.sim.operator.alpha'] }),
    shellAdb({ adbPath, transportId, args: ['dumpsys', 'account'], timeoutMs: 15_000 }),
    shellAdb({ adbPath, transportId, args: ['pm', 'list', 'packages', '-3'], timeoutMs: 15_000 }),
    shellAdb({ adbPath, transportId, args: ['getprop', 'ro.build.version.sdk'], timeoutMs: 2500 }),
  ]);
  const split = result => result.status === 'fulfilled' ? result.value.split(',').map(value => value.trim()) : [];
  const carrierList = split(carriers);
  const activeSlots = split(states).slice(0, 4)
    .map((state, index) => ({ slot: index + 1, state, carrier: carrierList[index] || '' }))
    .filter(sim => /^(?:READY|LOADED|PIN_REQUIRED|PUK_REQUIRED|NETWORK_LOCKED)$/.test(sim.state));
  const sims = await Promise.all(activeSlots.map(async sim => ({
    ...sim,
    number: sdk.status === 'fulfilled' && sdk.value === '31'
      ? await readAndroid12SimNumber({ adbPath, transportId, slot: sim.slot }).catch(() => '')
      : '',
  })));
  const seen = new Set();
  const found = [];
  if (accounts.status === 'fulfilled') {
    for (const [, name, type] of accounts.value.matchAll(ACCOUNT_LINE)) {
      const key = type + '\0' + name;
      if (seen.has(key)) continue;
      seen.add(key);
      found.push({ name: name.trim(), type });
    }
  }
  const installed = packages.status === 'fulfilled'
    ? packages.value.split(/\r?\n/).map(line => line.trim().replace(/^package:/, '')).filter(Boolean) : [];
  if (states.status === 'rejected' && accounts.status === 'rejected' && packages.status === 'rejected') throw packages.reason;
  return { sims, accounts: found, packages: installed };
}
