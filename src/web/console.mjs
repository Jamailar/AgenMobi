import { hostname } from 'node:os';
import { join } from 'node:path';
import { MessageChannel } from 'node:worker_threads';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import { device, id, ids, packageName } from '../shared/contracts.mjs';
import { captureScreen, runAdb, shellAdb, watchDevices } from '../main/adb.mjs';
import { createRegistry } from '../main/registry.mjs';
import { openStore } from '../main/store.mjs';
import { createControl } from '../main/control.mjs';
import { createSessions } from '../main/sessions.mjs';
import { createJobs } from '../main/jobs.mjs';
import { createAccounts } from '../main/accounts.mjs';
import { createQrPairing } from '../main/qr-pair.mjs';
import { createWirelessReconnect } from '../main/wireless-reconnect.mjs';
import { balanceView } from '../main/sim-balances.mjs';
import { createHistory } from './history.mjs';
import { consoleCommands, consoleJobs, consoleView, dispatchConsole } from '../main/device-console.mjs';
import { privateAddresses, wirelessAddress } from '../network/interfaces.mjs';
import { discoverServices } from './discovery.mjs';
import { createPhoneAgent, resizePng } from './phone-tools.mjs';
import { createUploads } from './uploads.mjs';

const shape = fields => z.object(fields).strict();
const operations = {
  ...consoleCommands,
  state: shape({}),
  history: shape({}),
  setActive: shape({ active: z.boolean() }),
  focus: shape({ deviceId: id.nullable() }),
  setVisible: shape({ deviceIds: ids }),
  forget: shape(device),
  wake: shape(device),
  startGroup: shape({ groupId: id, leaderId: id }),
  stopGroup: shape({}),
  runJob: z.discriminatedUnion('kind', [
    shape({ kind: z.literal('launch'), deviceIds: ids.min(1), packageName }),
    shape({ kind: z.enum(['pictures', 'videos', 'install']), deviceIds: ids.min(1), uploads: z.array(z.uuid()).min(1).max(32) }),
  ]),
  retryJob: shape({ jobId: id }),
  cancelJob: shape({ jobId: id }),
};
export function parseCommand(name, input) {
  if (typeof name !== 'string' || !Object.hasOwn(operations, name)) throw new Error('未知的设备操作');
  const result = operations[name].safeParse(input ?? {});
  if (!result.success) throw new Error('设备操作参数无效');
  if ((name === 'pair' || name === 'connect') && !wirelessAddress(result.data.address)) {
    throw new Error('请填写与主机同网段的手机 IPv4 地址和无线调试端口');
  }
  return result.data;
}

export async function createConsole({ directory, serverPath, adbPath, version, httpsPort, fingerprint }) {
  const store = await openStore(join(directory, 'state.json'));
  let manager;
  let watcher;
  let adbError;
  const changed = () => manager?.changed();
  const registry = createRegistry({ store, adbPath, changed, transportChanged(d) {
    control.onTransportChanged(d);
    sessions.sync(d);
  } });
  const devices = registry.devices;
  const sessions = createSessions({
    ...webOutput(() => manager), devices, adbPath, serverPath, changed,
    desiredProfile: d => manager?.profile(d) || (d.owner || control.inGroup(d) ? 'preview' : null),
    onGeometryChanged: d => control.onGeometryChanged(d),
  });
  const control = createControl({ devices, sessions, adbPath, changed, resizePng });
  const accounts = createAccounts({ store, adbPath, changed, getDevice: control.getDevice });
  const jobs = createJobs({ store, adbPath, withDevice: control.withDevice, onChange: changed });
  const qrPairing = createQrPairing({ adbPath, changed, discover: discoverServices });
  const wirelessReconnect = createWirelessReconnect({ adbPath, devices, discoverServices, refresh: () => watcher?.refresh() });
  const context = { registry, control, store, accounts, jobs, adbPath, changed, sessions, qrPairing, wirelessReconnect };
  manager = await createWebViewer({ context, directory, version, httpsPort, fingerprint,
    getAdbError: () => adbError, refresh: () => watcher?.refresh() });
  await jobs.init();
  watcher = await watchDevices({ adbPath,
    async onChange(rows) {
      adbError = rows.some(row => row.state === 'no permissions') ? 'USB 访问受限，请检查主机的 Android udev 规则。' : undefined;
      await registry.update(rows);
    },
    onError(error) {
      adbError = error.message;
      void registry.update([]).catch(() => {});
      changed();
    },
  });
  wirelessReconnect.start();
  const orientation = setInterval(() => {
    for (const d of devices.values()) {
      if (d.cast && (manager.focused(d) || d.gesture || control.inGroup(d))) {
        void Promise.resolve().then(() => sessions.refreshGeometry(d)).catch(() => {});
      }
    }
  }, 650);
  return {
    ...manager,
    get fingerprint() { return manager.fingerprint; },
    async stop() {
      clearInterval(orientation);
      manager.stop();
      wirelessReconnect.stop();
      await watcher.stop();
      await sessions.stop();
    },
  };
}

export function webOutput(getViewer) {
  return {
    createChannel: () => new MessageChannel(),
    wantsVideo: d => getViewer()?.wantsVideo(d) ?? false,
    sendVideo: (...args) => getViewer()?.sendVideo(...args) ?? false,
  };
}

// A viewer borrows the host's registry, store, jobs and device leases. It never
// starts an ADB watcher, opens a second store or invokes unrestricted desktop IPC.
export async function createWebViewer({ context, directory, webDirectory = directory, version, httpsPort, fingerprint,
  getAdbError = () => undefined, refresh, forget }) {
  const { registry, control, store, accounts, jobs, adbPath, sessions, qrPairing } = context;
  const { devices } = registry;
  const uploads = await createUploads(join(webDirectory, 'uploads'));
  const history = createHistory(directory, store);
  const simBalances = { view: device => balanceView(device, store.read().simBalances) };
  let webEnabled = false;
  let viewer = null;
  let active = true;
  let pairId;
  let broadcast;
  let focusedId = null;
  let visible = new Set();
  let warming;
  const wantsVideo = d => Boolean(d.platform !== 'ios' && viewer && active && (focusedId ? d.id === focusedId : visible.has(d.id)));
  function changed() {
    if (!viewer || broadcast) return;
    broadcast = setTimeout(() => { broadcast = null; viewer?.send({ type: 'state', state: state() }); }, 35);
  }
  const sweep = setInterval(() => void uploads.sweep(store.read().jobs).catch(() => console.error('Upload cleanup failed')), 30_000);

  const canRetry = job => job.kind === 'launch' || uploads.available(job.id);
  function limitRetries(jobs) {
    for (const job of jobs) if (!canRetry(job)) job.retryable = false;
    return jobs;
  }
  function addresses() {
    return httpsPort ? privateAddresses().map(ip => 'https://' + ip + ':' + httpsPort) : [];
  }
  function state() {
    const view = consoleView({ ...context, focusedId, simBalances });
    view.devices = view.devices.filter(d => d.platform !== 'ios');
    const ids = new Set(view.devices.map(d => d.id));
    view.accounts = view.accounts.filter(a => !a.deviceId || ids.has(a.deviceId));
    view.groups = view.groups.map(g => ({ ...g, deviceIds: g.deviceIds.filter(id => ids.has(id)) }));
    limitRetries(view.jobs);
    const urls = webEnabled ? addresses() : [];
    return { ...view, webEnabled, adbPath: adbPath ? 'adb' : null, adbError: getAdbError(), version, host: hostname(), urls, fingerprint, qrPair: qrPairing.state(),
      airplayDevices: [], airplayControllers: [], agent: { ready: false, providers: [], tasks: [], route: null },
      deviceAgent: { runs: [], templates: [], schedules: [] } };
  }

  function detach(client) {
    if (viewer !== client) return;
    viewer = null;
    focusedId = null;
    visible.clear();
    warming = null;
    if (pairId) qrPairing.cancel(pairId);
    pairId = undefined;
    control.stopGroup(client);
    sessions.syncAll();
    client.video.close();
  }
  function attach(client) {
    if (viewer) throw new Error('已有浏览器在操控');
    viewer = client;
    active = true;
  }

  async function invoke(client, name, input) {
    if (client !== viewer) throw new Error('请重新连接');
    const args = parseCommand(name, input);
    const targets = [args.deviceId, args.leaderId, args.existingId, ...(args.deviceIds ?? [])];
    if (targets.some(id => id && devices.get(id)?.platform === 'ios')) throw new Error('Web 端仅支持安卓手机');
    if (name === 'startQrPair') {
      const pair = await dispatchConsole(name, args, context);
      if (viewer !== client) qrPairing.cancel(pair.id);
      else pairId = pair.id;
      return pair;
    }
    if (['pointer', 'scroll', 'typeText', 'paste', 'pressKey', 'resync', 'wake'].includes(name) &&
        focusedId !== args.deviceId) throw new Error('请先打开这台手机');
    if (Object.hasOwn(consoleCommands, name)) return dispatchConsole(name, args, context);
    switch (name) {
      case 'state': return state();
      case 'history': return { ...await history.list(), jobs: limitRetries(consoleJobs(store.read().jobs)) };
      case 'setActive':
        active = args.active;
        if (!active) { warming = null; control.stopGroup(client); }
        sessions.syncAll();
        break;
      case 'focus':
        if (args.deviceId !== null) control.getDevice(args.deviceId);
        focusedId = args.deviceId;
        sessions.syncAll();
        changed();
        break;
      case 'setVisible':
        visible = new Set(args.deviceIds.slice(0, 12));
        sessions.syncAll();
        break;
      case 'wake':
        return control.withDevice(args.deviceId, async ({ transportId, assertCurrent }) => {
          assertCurrent();
          await shellAdb({ adbPath, transportId, args: ['input', 'keyevent', 'KEYCODE_WAKEUP'] });
        });
      case 'forget': {
        if (forget) {
          await forget(args.deviceId);
          if (focusedId === args.deviceId) focusedId = null;
          changed();
          return;
        }
        const d = control.getDevice(args.deviceId);
        if (d.row?.connectionType === 'wifi') {
          await runAdb(adbPath, ['disconnect', d.row.serial]);
          await refresh();
          for (let i = 0; i < 20 && d.row; i++) await delay(150);
        }
        if (viewer !== client) return;
        await registry.forget(d.id);
        if (focusedId === d.id) focusedId = null;
        break;
      }
      case 'startGroup': {
        if (warming || control.groupState()) throw new Error('请先结束当前同步');
        const group = store.read().groups.find(g => g.id === args.groupId);
        const memberIds = (group?.deviceIds ?? []).filter(id => devices.get(id)?.status === 'online' && devices.get(id)?.platform !== 'ios');
        if (!memberIds.includes(args.leaderId) || memberIds.length < 2) throw new Error('请选择至少两台在线手机');
        const warm = warming = new Set(memberIds);
        const previous = focusedId;
        focusedId = args.leaderId;
        changed();
        sessions.syncAll();
        try {
          await control.startGroup({ ...args, memberIds }, client);
          if (viewer !== client || warming !== warm) control.stopGroup(client);
        } catch (error) {
          if (viewer === client && warming === warm) focusedId = previous;
          throw error;
        } finally {
          if (warming === warm) warming = null;
          sessions.syncAll();
          changed();
        }
        break;
      }
      case 'stopGroup':
        warming = null;
        control.stopGroup();
        break;
      case 'runJob': {
        for (const id of args.deviceIds) {
          if (control.getDevice(id).status !== 'online') throw new Error('请选择在线手机');
        }
        if (args.kind === 'launch') return jobs.run(args);
        return uploads.run(args.uploads, args.kind, client, files => jobs.run({ kind: args.kind, deviceIds: args.deviceIds, files }));
      }
      case 'retryJob': {
        const job = store.read().jobs.find(job => job.id === args.jobId);
        if (!job || !canRetry(job)) throw new Error('请重新选择文件');
        return jobs.retry(args.jobId);
      }
      case 'cancelJob': return jobs.cancel(args.jobId);
    }
  }

  return {
    attach, detach, invoke, uploads, addresses, openFile: history.openFile, changed, wantsVideo,
    focused: d => Boolean(viewer && active && d.id === focusedId),
    profile: d => wantsVideo(d) && d.id === focusedId ? 'detail' : wantsVideo(d) || warming?.has(d.id) ? 'preview' : null,
    sendVideo: (...args) => viewer?.video.sendVideo(...args) ?? false,
    setCertificate(value) { fingerprint = value; changed(); },
    get fingerprint() { return fingerprint; },
    agent: createPhoneAgent({ registry, control, accounts, jobs, uploads }),
    setWebEnabled(value) { webEnabled = value; changed(); context.changed(); },
    async screenshot(id) {
      return control.withDevice(id, async ({ transportId, assertCurrent }) => {
        assertCurrent();
        const { png } = await captureScreen({ adbPath, transportId });
        assertCurrent();
        return png;
      }, { readOnly: true });
    },
    stop() {
      clearInterval(sweep);
      clearTimeout(broadcast);
      if (viewer) detach(viewer);
    },
  };
}
