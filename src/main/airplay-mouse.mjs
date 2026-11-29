import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';

const run = promisify(execFile);
const DEFAULT_BAUD_RATE = 115200;
const COMMAND_TIMEOUT_MS = 3000;
const PORT_PATTERN = /^\/dev\/cu\.usbmodem[\w.-]+$/;
const CONTROL_COMMANDS = new Set(['w', 'a', 's', 'd', 'c']);

function pointerCommand(command) {
  if (command?.type === 'position' && [command.x, command.y].every(value =>
    Number.isInteger(value) && value >= 0 && value <= 32767)) return `p ${command.x} ${command.y}`;
  if (command?.type === 'move' && [command.x, command.y].every(value =>
    Number.isInteger(value) && value >= -127 && value <= 127)) return `m ${command.x} ${command.y}`;
  if (command?.type === 'button' && typeof command.down === 'boolean') return `b ${Number(command.down)}`;
  if (command?.type === 'system' && (command.button === 2 || command.button === 3)) return `k ${command.button}`;
  throw new TypeError('Unsupported AirPlay pointer command');
}

function pairingRequired() {
  const error = new Error('iPhone Bluetooth pairing is required');
  error.code = 'PAIRING_REQUIRED';
  return error;
}

export function parseAirplayControllers(output) {
  const devices = output.split(/^ *[| ]*\+-o .* <class IOUSBHostDevice,/m);
  const candidates = new Map();
  for (const device of devices.slice(1)) {
    const properties = device.split(/^ *[| ]*\+-o /m, 1)[0];
    if (!/"idVendor" = 12346\b/.test(properties) || !/"idProduct" = 4097\b/.test(properties)) continue;
    const serial = properties.match(/"USB Serial Number" = "((?:[0-9a-f]{2}:){5}[0-9a-f]{2})"/i)?.[1];
    const paths = [...new Set([...device.matchAll(/"IOCalloutDevice" = "([^"]+)"/g)]
      .map(match => match[1]).filter(path => PORT_PATTERN.test(path)))];
    if (!serial || paths.length !== 1) continue;
    const id = serial.replaceAll(':', '').toUpperCase();
    const [path] = paths;
    const previous = candidates.get(id);
    if (previous === null) continue;
    candidates.set(id, previous && previous.path !== path ? null : { id, path, label: `AgenMobi C3 ${id.slice(-6)}` });
  }
  const controllers = [...candidates.values()].filter(Boolean);
  return controllers.filter(item => controllers.filter(other => other.path === item.path).length === 1)
    .sort((left, right) => left.id.localeCompare(right.id));
}

async function discoverControllers() {
  const { stdout } = await run('/usr/sbin/ioreg', ['-r', '-c', 'IOUSBHostDevice', '-l', '-w0'],
    { timeout: 2500, maxBuffer: 8 * 1024 * 1024 });
  return parseAirplayControllers(stdout);
}

export function createAirplayControllers({ changed, discover = discoverControllers, createSerial = createAirplayMouse }) {
  let controllers = new Map();
  const links = new Map();
  const multiBoards = new Set();
  let scanning;
  let closed = false;

  function endpoints() {
    return [...controllers.values()].flatMap(controller => {
      const serial = links.get(controller.id)?.serial;
      if (serial?.mode() === 'multi') {
        const peers = serial.peers();
        return peers.map(peerId => ({
          ...controller, id: `${controller.id}:${peerId}`, boardId: controller.id, peerId,
          label: `${controller.label} · iPhone ${peers.some(other => other !== peerId &&
            other.slice(-6) === peerId.slice(-6)) ? peerId : peerId.slice(-6)}`,
        }));
      }
      if (serial?.mode() === 'legacy') return [{ ...controller, boardId: controller.id }];
      return [];
    });
  }

  async function scan() {
    const snapshot = () => JSON.stringify(endpoints().map(endpoint => [endpoint, links.get(endpoint.boardId)?.serial.token(endpoint.peerId)]));
    const before = snapshot();
    const list = await discover().catch(() => []);
    if (closed) return;
    const next = new Map(list.map(item => [item.id, item]));
    controllers = next;
    for (const [id, link] of links) {
      if (next.get(id)?.path === link.path) continue;
      links.delete(id);
      await link.serial.close();
    }
    await Promise.all(list.map(async controller => {
      if (closed) return;
      let link = links.get(controller.id);
      if (!link) {
        link = { path: controller.path, serial: createSerial({ devicePath: controller.path,
          controllerId: controller.id, multiOnly: multiBoards.has(controller.id) }) };
        links.set(controller.id, link);
      }
      await link.serial.status();
      if (link.serial.mode() === 'multi') multiBoards.add(controller.id);
    }));
    if (before !== snapshot()) changed();
  }

  function refresh() {
    if (closed) return;
    scanning ??= scan().finally(() => { scanning = undefined; });
    return scanning;
  }

  function resolve(id) {
    const [boardId, peerId] = String(id ?? '').split(':');
    return { serial: links.get(boardId)?.serial, peerId };
  }

  const watch = setInterval(() => void refresh(), 2_000);
  watch.unref();
  return {
    list: endpoints,
    token(id) { const { serial, peerId } = resolve(id); return serial?.token(peerId); },
    version(id) {
      const { serial, peerId } = resolve(id);
      return serial?.token(peerId) ? serial.version() : 0;
    },
    refresh,
    async status(id) {
      if (!id) return false;
      await refresh();
      const { serial, peerId } = resolve(id);
      return Boolean(serial?.token(peerId));
    },
    async send(id, command, requiredToken, canSend) {
      // Capture this physical link before awaiting: an old queued command must
      // never migrate to a replugged board or a newly selected peer.
      const { serial, peerId } = resolve(id);
      const token = requiredToken ?? serial?.token(peerId);
      if (!serial || !token) throw pairingRequired();
      try { return await serial.send(command, token, canSend, peerId); }
      finally { changed(); }
    },
    async close() {
      closed = true;
      clearInterval(watch);
      await Promise.allSettled([...links.values()].map(link => link.serial.close()));
      links.clear();
      controllers.clear();
    },
  };
}

/** One USB serial descriptor per identified C3, with an independent command queue. */
export function createAirplayMouse({ devicePath, controllerId, baudRate = DEFAULT_BAUD_RATE, multiOnly = false, openPort }) {
  if (!openPort && process.platform !== 'darwin') throw new Error('AirPlay mouse serial control requires macOS');
  if (!Number.isInteger(baudRate) || baudRate < 1) throw new TypeError('Invalid serial baud rate');

  let handle;
  let opening;
  let resetting;
  let reader;
  let closed = false;
  let closePromise;
  let queue = Promise.resolve();
  let pending;
  let input = '';
  let identified = false;
  let peerToken;
  let protocol = multiOnly ? 'multi' : undefined;
  let peers = [];
  let pointerVersion;

  function clearPending(error, response) {
    const operation = pending;
    if (!operation) return;
    pending = null;
    clearTimeout(operation.timer);
    if (error) operation.reject(error);
    else operation.resolve(response);
  }

  function consumeInput(chunk) {
    input = (input + chunk).slice(-2048);
    const lines = input.split(/\r?\n|\r/);
    input = lines.pop() ?? '';
    for (const line of lines) {
      const answer = line.trim();
      if (!answer || !pending) continue;
      if (pending.kind === 'identify') {
        const match = /^C3 ([0-9A-F]{12})$/.exec(answer);
        if (match) clearPending(null, match[1]);
        else if (/^Unknown command/i.test(answer)) clearPending(new Error('请更新所选 C3 的固件'));
      } else if (pending.kind === 'peers') {
        const match = /^PEERS (-|[0-9A-F]{12}(?:,[0-9A-F]{12})*)$/.exec(answer);
        if (match) clearPending(null, match[1] === '-' ? [] : [...new Set(match[1].split(','))]);
        else if (answer === 'ERR unknown command') clearPending(null, null);
        else if (/^(?:PEERS|ERR|ERROR)\b/.test(answer)) clearPending(new Error('C3 返回了无效的蓝牙端点列表'));
      } else if (pending.kind === 'version') {
        const match = /^Pointer (\d{1,2})$/.exec(answer);
        if (match) clearPending(null, Number(match[1]));
        else if (answer === 'ERR unknown command') clearPending(null, 0);
        else if (/^(?:Pointer|ERR|ERROR)\b/.test(answer)) clearPending(new Error('C3 返回了无效的指针协议版本'));
      } else if (pending.kind === 'status') {
        const match = /^BLE paired ([0-9A-F]{12,64})$/.exec(answer);
        if (match) clearPending(null, match[1]);
        else if (/^BLE paired$|waiting|not paired|disconnected|not connected/i.test(answer)) clearPending(null, null);
      } else if (/waiting.*(?:iPhone|pair)|(?:iPhone|pair).*waiting/i.test(answer)) {
        clearPending(pairingRequired());
      } else if (/^OK\b/i.test(answer)) clearPending(null, answer);
      else if (/^(?:ERR|ERROR)\b/i.test(answer)) clearPending(new Error(answer));
    }
  }

  async function readLoop(fd) {
    const buffer = Buffer.alloc(256);
    while (!closed && handle === fd) {
      try {
        const { bytesRead } = await fd.read(buffer, 0, buffer.length, null);
        if (closed || handle !== fd) return;
        if (bytesRead) consumeInput(buffer.toString('utf8', 0, bytesRead));
        else await delay(15);
      } catch (error) {
        if (closed || handle !== fd) return;
        if (error.code === 'EAGAIN' || error.code === 'EWOULDBLOCK' || error.code === 'EINTR') {
          await delay(15);
          continue;
        }
        clearPending(error);
        void resetConnection();
        return;
      }
    }
  }

  function resetConnection() {
    if (resetting) return resetting;
    const fd = handle;
    handle = null;
    input = '';
    identified = false;
    peerToken = undefined;
    peers = [];
    pointerVersion = undefined;
    resetting = (async () => {
      if (fd) await fd.close().catch(() => {});
    })().finally(() => { resetting = null; });
    return resetting;
  }

  async function ensureOpen() {
    if (closed) throw new Error('AirPlay mouse connection is closed');
    if (!PORT_PATTERN.test(devicePath)) throw new Error('ESP32-C3 USB port is invalid');
    if (handle) return handle;
    if (!opening) opening = (async () => {
      if (resetting) await resetting;
      if (closed) throw new Error('AirPlay mouse connection is closed');
      const port = devicePath;
      // stty opens the CDC port separately; disable hangup so closing that
      // short-lived descriptor does not drop DTR before Node opens it.
      if (!openPort) await run('stty', ['-f', port, String(baudRate), 'raw', '-echo', '-ixon', '-ixoff', '-hupcl'],
        { timeout: 2000 });
      const fd = openPort ? await openPort() : await open(port, constants.O_RDWR | constants.O_NOCTTY | constants.O_NONBLOCK);
      if (closed) { await fd.close(); throw new Error('AirPlay mouse connection is closed'); }
      handle = fd;
      reader = readLoop(fd);
      return fd;
    })().finally(() => { opening = null; });
    return opening;
  }

  async function exchange(fd, kind, command) {
    input = '';
    const response = new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        clearPending(new Error(`AirPlay mouse ${kind} timed out`));
      }, COMMAND_TIMEOUT_MS);
      pending = { kind, resolve, reject, timer };
    });
    void response.catch(() => {});
    const bytes = Buffer.from(`${command}\n`, 'ascii');
    let offset = 0;
    const writeDeadline = Date.now() + COMMAND_TIMEOUT_MS;
    while (offset < bytes.length) {
      if (closed || handle !== fd || Date.now() >= writeDeadline) throw new Error(`AirPlay mouse ${kind} write timed out`);
      try {
        const result = await fd.write(bytes, offset, bytes.length - offset, null);
        if (result.bytesWritten === 0) await delay(10);
        offset += result.bytesWritten;
      } catch (error) {
        if (error.code !== 'EAGAIN' && error.code !== 'EWOULDBLOCK' && error.code !== 'EINTR') throw error;
        await delay(10);
      }
    }
    return response;
  }

  function token(peerId) {
    if (!identified) return undefined;
    if (protocol === 'multi') return peerId && peers.includes(peerId) ? peerId : undefined;
    return peerId ? undefined : peerToken;
  }

  async function updatePeers(fd) {
    // Only the exact unsupported-command response enables legacy compatibility.
    // Once a board speaks PEERS it can never fall back to untargeted movement.
    {
      const connected = await exchange(fd, 'peers', '@');
      if (connected !== null) {
        protocol = 'multi';
        peers = connected;
        return;
      }
      if (protocol === 'multi') throw new Error('多机 C3 协议异常，请检查固件');
      protocol = 'legacy';
    }
    peerToken = await exchange(fd, 'status', '?') ?? undefined;
  }

  function transact(command, requiredToken, canSend, peerId) {
    const queuedAt = Date.now();
    const task = queue.then(async () => {
      const fd = await ensureOpen();
      if (closed) throw new Error('AirPlay mouse connection is closed');
      try {
        if (!identified) {
          const actualId = await exchange(fd, 'identify', '#');
          if (actualId !== controllerId) throw new Error('ESP32-C3 固件身份与 USB 设备不一致');
          identified = true;
        }
        await updatePeers(fd);
        if (pointerVersion === undefined) pointerVersion = await exchange(fd, 'version', 'v');
        if (!command) return protocol === 'multi' ? peers.length > 0 : Boolean(peerToken);
        const currentToken = token(peerId);
        if (!currentToken || requiredToken !== currentToken) throw pairingRequired();
        if (Date.now() - queuedAt > COMMAND_TIMEOUT_MS || !canSend()) throw new Error('投屏已停止或指令已过期');
        const advanced = typeof command !== 'string';
        if (advanced && command.type === 'system') {
          if (protocol !== 'multi' || pointerVersion !== 4) throw new Error('请更新 ESP32-C3 固件以使用系统按钮');
        } else if (advanced) {
          const relative = command.type !== 'position';
          const supported = pointerVersion === 3 || (relative && protocol === 'multi' &&
            (pointerVersion === 2 || pointerVersion === 4));
          if (!supported) throw new Error('请更新 ESP32-C3 固件以直接点击画面');
        }
        const body = advanced ? pointerCommand(command) : command;
        const wireCommand = protocol === 'multi' ? `${body} ${peerId}`
          : advanced || command === 'c' ? `${body} ${requiredToken}` : body;
        return { response: await exchange(fd, 'command', wireCommand), token: currentToken };
      } catch (error) {
        clearPending(error);
        // Reopen after a failure so a late response cannot confirm a new command.
        await resetConnection();
        throw error;
      }
    });
    queue = task.catch(() => {});
    return task;
  }

  async function status() {
    try { return await transact(); }
    catch { return false; }
  }

  function send(command, requiredToken, canSend, peerId) {
    if (typeof command === 'string') {
      if (!CONTROL_COMMANDS.has(command)) throw new TypeError('Unsupported AirPlay mouse command');
    } else pointerCommand(command);
    if (!requiredToken) throw pairingRequired();
    return transact(command, requiredToken, canSend, peerId);
  }

  function close() {
    if (closePromise) return closePromise;
    closed = true;
    clearPending(new Error('AirPlay mouse connection is closed'));
    closePromise = (async () => {
      if (opening) await opening.catch(() => {});
      const oldReader = reader;
      await resetConnection();
      await oldReader?.catch(() => {});
    })();
    return closePromise;
  }

  return { status, send, close, token, mode: () => protocol, peers: () => [...peers],
    version: () => pointerVersion ?? 0 };
}
