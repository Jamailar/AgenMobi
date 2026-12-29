import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { accountPlatformId, device as deviceFields, deviceKey, fault, id, ids, pixel, text } from '../shared/contracts.mjs';
import { platformOf } from '../shared/platforms.mjs';
import { connectDevice, listLaunchableApps, pairDevice } from './adb.mjs';
import { accountInput, accountPlatformInput, deviceContextInput, platform, simInput } from './accounts.mjs';
import { readAppAccount } from './account-profile.mjs';
import { supportsWirelessReconnect } from './wireless-reconnect.mjs';

// Only device operations. Host file dialogs, credentials and desktop settings stay in Electron.
const shape = fields => z.object(fields).strict();
const address = z.string().trim().min(1).max(255);
const jobErrorMessage = error => typeof error === 'string' ? error : error?.message;
export const consoleCommands = {
  pair: shape({ address, code: z.string().regex(/^\d{6}$/) }),
  startQrPair: shape({}),
  cancelQrPair: shape({ id }),
  connect: shape({ address }),
  reconnectDevice: shape(deviceFields),
  rename: shape({ ...deviceFields, name: z.string().trim().min(1).max(60) }),
  link: shape({ ...deviceFields, existingId: id.nullable() }),
  saveGroup: shape({ id: id.optional(), name: z.string().trim().min(1).max(60), deviceIds: ids.min(1) }),
  deleteGroup: shape({ groupId: id }),
  pointer: shape({ ...deviceFields, action: z.enum(['down', 'move', 'up', 'cancel']), x: pixel, y: pixel,
    width: pixel.min(1), height: pixel.min(1), rotation: z.number().int().min(0).max(270), revision: z.number().int().nonnegative() }),
  scroll: shape({ ...deviceFields, x: pixel, y: pixel, width: pixel.min(1), height: pixel.min(1),
    rotation: z.number().int().min(0).max(270), revision: z.number().int().nonnegative(),
    dx: z.number().min(-16).max(16), dy: z.number().min(-16).max(16) }),
  paste: shape({ ...deviceFields, text }),
  typeText: shape({ ...deviceFields, text }),
  pressKey: shape({ ...deviceFields, key: deviceKey, shift: z.boolean().optional() }),
  listApps: shape({ deviceIds: ids.min(1) }),
  takeover: shape(deviceFields),
  resync: shape(deviceFields),
  launchAccount: shape({ ...deviceFields, accountId: id, platform: accountPlatformId }),
  saveAccount: shape(accountInput),
  saveAccountPlatform: shape(accountPlatformInput),
  saveDeviceContext: shape(deviceContextInput),
  readAppAccount: shape({ ...deviceFields, platform }),
  deleteAccount: shape({ accountId: id }),
  saveSims: shape({ ...deviceFields, sims: z.array(simInput).max(4) }),
  scanDevice: shape(deviceFields),
};

export function consoleView({ registry, control, store, accounts, adbPath, focusedId, smsBridge, simBalances }) {
  return {
    devices: [...registry.devices.values()].map(device => ({
      id: device.id, name: device.record.name, model: device.record.model, status: device.status,
      mirror: device.mirror, control: control.mode(device), rotation: device.rotation, error: device.error,
      platform: device.platform, osVersion: device.record.osVersion || '',
      manufacturer: device.record.manufacturer || '', androidVersion: device.record.androidVersion || '',
      connection: device.row?.connectionType ?? null, address: device.row?.serial ?? null,
      registered: Boolean(device.record.aliases),
      canReconnect: Boolean(adbPath && supportsWirelessReconnect(device)),
      note: device.record.note || '',
      context: device.record.context || '',
      contextUpdatedAt: device.record.contextUpdatedAt ?? null,
      sims: device.record.sims ?? [], installedPlatforms: device.record.installedPlatforms ?? [],
      scannedAt: device.record.scannedAt ?? null,
      sms: smsBridge?.state(device.id) ?? null,
      simBalances: simBalances?.view(device.record) ?? {},
    })),
    accounts: accounts.view(),
    customPlatforms: store.read().customPlatforms ?? [],
    groups: store.read().groups,
    group: control.groupState(),
    focusedId,
    jobs: consoleJobs(store.read().jobs.slice(-30)),
  };
}

export function consoleJobs(jobs) {
  return jobs.map(job => ({
    id: job.id, kind: job.kind, createdAt: job.createdAt, packageName: job.packageName,
    retryable: job.targets.some(target => target.status === 'failed' && target.retryable ||
      target.items?.some(item => item.status === 'failed' && item.retryable)),
    targets: job.targets.map(target => ({
      deviceId: target.deviceId, status: target.status, error: jobErrorMessage(target.error),
      items: target.items?.map(item => ({ label: item.label, status: item.status, error: jobErrorMessage(item.error) })),
    })),
  }));
}

async function readApps(device, adbPath) {
  if (device.platform !== 'ios') return listLaunchableApps({ adbPath, transportId: device.row.transportId });
  const apps = await device.row.ios.listApps();
  return apps.map(app => ({ packageName: app.bundleId, name: app.name, userApp: app.userApp }));
}

export async function dispatchConsole(name, args, { registry, control, store, accounts, jobs, adbPath, changed, sessions, qrPairing, wirelessReconnect }) {
  function requireAdb() {
    if (!adbPath) throw fault('ADB_UNAVAILABLE', '请先选择 Android Platform Tools 中的 adb');
  }
  switch (name) {
    case 'pair':
      requireAdb();
      return pairDevice({ adbPath, ...args });
    case 'startQrPair':
      requireAdb();
      return qrPairing.start();
    case 'cancelQrPair':
      qrPairing.cancel(args.id);
      return;
    case 'connect':
      requireAdb();
      return connectDevice({ adbPath, ...args });
    case 'reconnectDevice': {
      requireAdb();
      const device = control.getDevice(args.deviceId);
      if (!supportsWirelessReconnect(device)) throw fault('INVALID_ARGUMENT', '该设备没有无线调试连接记录');
      return wirelessReconnect.reconnect(device);
    }
    case 'rename': {
      const device = control.getDevice(args.deviceId);
      if (!device.record.aliases) throw fault('DEVICE_NOT_FOUND', '请先登记设备');
      await store.update(draft => { draft.devices.find(item => item.id === device.id).name = args.name; });
      device.record = store.read().devices.find(item => item.id === device.id);
      changed();
      return;
    }
    case 'link': return registry.link(args.deviceId, args.existingId);
    case 'saveGroup': {
      const deviceIds = [...new Set(args.deviceIds)];
      for (const id of deviceIds) if (!control.getDevice(id).record.aliases) throw fault('DEVICE_NOT_FOUND', '请先登记设备');
      const groupId = args.id || randomUUID();
      await store.update(draft => {
        const index = draft.groups.findIndex(group => group.id === groupId);
        const group = { id: groupId, name: args.name, deviceIds };
        if (index === -1) draft.groups.push(group);
        else draft.groups[index] = group;
      });
      changed();
      return { groupId };
    }
    case 'deleteGroup':
      await store.update(draft => { draft.groups = draft.groups.filter(group => group.id !== args.groupId); });
      changed();
      return;
    case 'pointer': return control.pointer(args);
    case 'scroll': return control.scroll(args);
    case 'listApps': {
      if (args.deviceIds.some(id => control.getDevice(id).platform !== 'ios')) requireAdb();
      const online = args.deviceIds.map(id => control.getDevice(id)).filter(device => device.status === 'online' && device.row);
      if (!online.length) throw fault('DEVICE_OFFLINE', '所选设备都不在线');
      const results = await Promise.allSettled(online.slice(0, 8).map(device => readApps(device, adbPath)));
      const apps = new Map();
      for (const result of results) {
        if (result.status !== 'fulfilled') continue;
        for (const item of result.value) {
          const prior = apps.get(item.packageName);
          apps.set(item.packageName, { ...item, devices: (prior?.devices ?? 0) + 1 });
        }
      }
      if (!apps.size) throw fault('RESULT_UNKNOWN', results.find(item => item.status === 'rejected')?.reason?.message || '无法读取应用列表');
      return { scanned: results.filter(item => item.status === 'fulfilled').length,
        apps: [...apps.values()].sort((a, b) => b.devices - a.devices || Number(b.userApp) - Number(a.userApp) || a.packageName.localeCompare(b.packageName)) };
    }
    case 'paste': return control.paste(args);
    case 'typeText': return control.typeText(args);
    case 'pressKey': return control.pressKey(args);
    case 'takeover': return control.takeover(args.deviceId);
    case 'resync': {
      const device = control.getDevice(args.deviceId);
      const cast = await sessions.waitForCast(device);
      device.snapshot = null;
      return cast.session.resetVideo();
    }
    case 'launchAccount': {
      // Resolve the current binding on the host. A stale cell must never open a different phone.
      const data = store.read();
      const account = data.accounts.find(entry => entry.id === args.accountId);
      if (!account || account.deviceId !== args.deviceId || account.platform !== args.platform) {
        throw fault('INVALID_ARGUMENT', '账号绑定已变化，请刷新后重试');
      }
      const device = control.getDevice(account.deviceId);
      if (device.status !== 'online') throw fault('DEVICE_OFFLINE', '请先连接这台手机');
      const app = platformOf(account.platform, data.customPlatforms);
      if (!app.packageName || device.platform !== 'android') return { chooseApp: true };
      requireAdb();
      if (control.mode(device) !== 'human') throw fault('DEVICE_BUSY', '请先结束当前手机操作');
      const multiple = data.accounts.some(other => other.id !== account.id &&
        other.deviceId === device.id && platformOf(other.platform, data.customPlatforms).packageName === app.packageName);
      const jobId = await jobs.run({ kind: 'launch', deviceIds: [device.id], packageName: app.packageName });
      return { jobId, multiple };
    }
    case 'saveAccount': return accounts.save(args);
    case 'saveAccountPlatform': return accounts.savePlatform(args);
    case 'saveDeviceContext': return accounts.saveDeviceContext(args);
    case 'deleteAccount': return accounts.remove(args.accountId);
    case 'saveSims': return accounts.saveSims(args.deviceId, args.sims);
    case 'scanDevice': return accounts.scan(args.deviceId);
    case 'readAppAccount': {
      if (control.getDevice(args.deviceId).platform !== 'android') throw fault('UNSUPPORTED', '从主页读取仅支持安卓设备');
      if (!adbPath) throw fault('ADB_UNAVAILABLE', '请先选择 Android Platform Tools 中的 adb');
      return control.withDevice(args.deviceId, ({ transportId, assertCurrent }) =>
        readAppAccount({ adbPath, transportId, assertCurrent, platformId: args.platform }));
    }
    default: throw fault('INVALID_ARGUMENT', '未知设备操作');
  }
}
