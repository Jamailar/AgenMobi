import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createIosAgent, iosStateText } from './agent.mjs';
import { bridgeScript, findIosPython } from './python.mjs';

export const MIN_IOS_MAJOR = 27;
const RETRY_MS = [3_000, 8_000, 20_000, 60_000];
// Problems the user must fix on the phone; retrying sooner only repeats the message.
const SLOW_RETRY = new Set(['DEVELOPER_MODE_OFF', 'PAIRING_DENIED', 'MEDIA_IN_USE']);

export const iosStrongId = udid => 'ios:' + udid;
const major = version => Number.parseInt(String(version || '').split('.')[0], 10) || 0;

/**
 * Discovers USB iPhones through the bridge's watch mode and keeps one bridge
 * agent per attached iOS 27+ phone. Devices share the registry's runtime map,
 * so the coordinator, sessions and MCP treat them like any other phone.
 */
export function createIosDevices({ store, devices, runtime, changed, transportChanged }) {
  let python;
  let status = { state: 'checking', error: undefined, version: undefined };
  let watcher;
  let stopped = false;
  let attached = new Map();
  const agents = new Map();
  let tail = Promise.resolve();

  function setStatus(next) {
    status = { ...status, ...next };
    changed();
  }

  function applyTransport(device, row, nextStatus) {
    const previous = device.row;
    if (previous?.serial !== row?.serial || previous?.ios !== row?.ios || device.status !== nextStatus) {
      device.row = row;
      device.status = nextStatus;
      device.epoch++;
      transportChanged(device);
    } else device.row = row;
  }

  function recordFor(udid) {
    return store.read().devices.find(record => record.platform === 'ios' && record.strongId === iosStrongId(udid));
  }

  async function ensureRecord(entry) {
    let record = recordFor(entry.udid);
    const fields = {
      model: entry.productType || record?.model || 'iPhone',
      osVersion: entry.version || record?.osVersion || '',
    };
    if (!record) {
      record = { id: randomUUID(), platform: 'ios', name: entry.name || 'iPhone', manufacturer: 'Apple', ...fields,
        strongId: iosStrongId(entry.udid), aliases: [{ serial: entry.udid, connectionType: 'usb' }] };
      await store.update(draft => { draft.devices.push(record); });
    } else if (record.model !== fields.model || record.osVersion !== fields.osVersion) {
      await store.update(draft => {
        const stored = draft.devices.find(item => item.id === record.id);
        Object.assign(stored, fields);
      });
    }
    return store.read().devices.find(item => item.id === record.id);
  }

  function deviceFor(record) {
    const device = devices.get(record.id) || runtime(record);
    device.record = record;
    device.platform = 'ios';
    devices.set(record.id, device);
    return device;
  }

  function refresh(udid) {
    const record = recordFor(udid);
    if (!record) return;
    const device = deviceFor(record);
    const entry = attached.get(udid);
    const slot = agents.get(udid);
    if (!entry) {
      device.error = undefined;
      applyTransport(device, null, 'offline');
    } else if (major(entry.version) && major(entry.version) < MIN_IOS_MAJOR) {
      device.error = `iOS ${entry.version} 不支持原生投屏，需要 iOS ${MIN_IOS_MAJOR} 或更高版本`;
      applyTransport(device, null, 'unsupported');
    } else if (slot?.agent.state === 'ready') {
      device.error = undefined;
      applyTransport(device, { serial: udid, connectionType: 'usb', platform: 'ios', ios: slot.agent }, 'online');
    } else {
      const state = slot?.agent.state;
      device.error = state === 'error' ? slot.agent.error : iosStateText[state] || iosStateText.starting;
      applyTransport(device, null, state === 'trust' || state === 'unlock' ? 'unauthorized' : 'preparing');
    }
    changed();
  }

  function launch(udid) {
    if (stopped || !python || agents.get(udid)?.running) return;
    const slot = agents.get(udid) || { failures: 0, timer: null, running: false, agent: null };
    agents.set(udid, slot);
    clearTimeout(slot.timer);
    slot.running = true;
    let code;
    const agent = createIosAgent({
      python, udid,
      onState(event) {
        if (event.code) code = event.code;
        if (event.state === 'ready') slot.failures = 0;
        if (slot.agent === agent) refresh(udid);
      },
    });
    slot.agent = agent;
    refresh(udid);
    void agent.start().then(() => {
      slot.running = false;
      if (slot.agent !== agent || stopped) return;
      refresh(udid);
      if (!attached.has(udid)) return;
      const delayMs = SLOW_RETRY.has(code) ? 15_000 : RETRY_MS[Math.min(slot.failures, RETRY_MS.length - 1)];
      slot.failures++;
      slot.timer = setTimeout(() => launch(udid), delayMs);
      slot.timer.unref?.();
    });
  }

  async function drop(udid) {
    const slot = agents.get(udid);
    if (!slot) return;
    agents.delete(udid);
    clearTimeout(slot.timer);
    const agent = slot.agent;
    slot.agent = null;
    await agent?.stop();
  }

  async function reconcile(list) {
    const next = new Map(list.map(entry => [entry.udid, entry]));
    const previous = attached;
    attached = next;
    for (const entry of list) {
      await ensureRecord(entry);
      if (major(entry.version) && major(entry.version) < MIN_IOS_MAJOR) await drop(entry.udid);
      else launch(entry.udid);
      refresh(entry.udid);
    }
    for (const udid of previous.keys()) {
      if (next.has(udid)) continue;
      await drop(udid);
      refresh(udid);
    }
  }

  function startWatcher() {
    const child = spawn(python, [bridgeScript, 'watch'], { stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, PYTHONUNBUFFERED: '1' } });
    watcher = child;
    let partial = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      partial += chunk;
      const lines = partial.split('\n');
      partial = lines.pop();
      for (const line of lines) {
        let message;
        try { message = JSON.parse(line); } catch { continue; }
        if (message.event === 'devices') {
          setStatus({ state: 'ready', error: message.error ? 'usbmuxd 不可用：' + message.error : undefined });
          const list = message.devices.filter(entry => typeof entry.udid === 'string' && entry.udid);
          tail = tail.then(() => reconcile(list)).catch(error => setStatus({ error: error.message }));
        } else if (message.event === 'fatal') setStatus({ state: 'error', error: message.message });
      }
    });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-2000); });
    child.on('close', code => {
      if (stopped || watcher !== child) return;
      setStatus({ state: 'error', error: `iPhone 发现进程退出（${code}）${stderr ? '：' + stderr.trim().split('\n').at(-1) : ''}` });
      tail = tail.then(() => reconcile([]));
      setTimeout(() => { if (!stopped) startWatcher(); }, 5_000).unref();
    });
  }

  async function start() {
    // Known iPhones show up as offline cards before discovery finishes.
    for (const record of store.read().devices) {
      if (record.platform !== 'ios') continue;
      const device = deviceFor(record);
      if (device.status !== 'offline') applyTransport(device, null, 'offline');
    }
    changed();
    const found = await findIosPython();
    if (stopped) return;
    if (!found.python) {
      setStatus({ state: 'unavailable', error: found.error, code: found.code });
      return;
    }
    python = found.python;
    setStatus({ state: 'ready', error: undefined, version: found.version, python });
    startWatcher();
  }

  async function stop() {
    stopped = true;
    watcher?.kill('SIGTERM');
    await Promise.allSettled([...agents.keys()].map(drop));
  }

  return { start, stop, status: () => status };
}
