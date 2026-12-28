import { app, BrowserWindow, clipboard, dialog, ipcMain, nativeImage, nativeTheme, powerSaveBlocker, safeStorage, session, shell } from 'electron';
import { constants } from 'node:fs';
import { access, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { basename, delimiter, isAbsolute, join, resolve } from 'node:path';
import { homedir, tmpdir } from 'node:os';
import { z } from 'zod';
import { device as deviceFields, deviceKey, fault, id, ids, localeSchema, packageName, pixel, publishFields, publishTools, text, tools as mcpTools, workflowTools } from '../shared/contracts.mjs';
import { connectDevice, listLaunchableApps, pairDevice, runAdb, watchDevices } from './adb.mjs';
import { createMediaManager, mediaCommands } from './media/manager.mjs';
import { mediaTools } from './media/tools.mjs';
import { openStore } from './store.mjs';
import { createRegistry, runtime } from './registry.mjs';
import { createIosDevices } from './ios/devices.mjs';
import { createSessions } from './sessions.mjs';
import { createControl } from './control.mjs';
import { createJobs } from './jobs.mjs';
import { createPublishAgent } from './publish-agent.mjs';
import { createDeviceAgent } from './device-agent.mjs';
import { createDeviceAgentSchedules } from './device-agent-schedules.mjs';
import { deviceAgentCommands, fillTemplate } from '../shared/device-agent.mjs';
import { agentProviderCommands, createAgentProviderConfig } from './agent-provider-config.mjs';
import { testAgentModel } from './agent-model.mjs';
import { startLocalRpc } from './local-rpc.mjs';
import { createWorkspace } from './workspace.mjs';
import { fetchLink } from './link-fetch.mjs';
import { createWebReader } from './web-reader.mjs';
import { createWorkflowApi, hashToken, newToken, parseA2aClients } from './workflow-api.mjs';
import { createWorkflowEventDelivery } from './workflow-events.mjs';
import { createA2aAgent, projectA2aTask } from './a2a-agent.mjs';
import { createA2aPushNotifications } from './a2a-push.mjs';
import { resolveWorkflowTargets, resolveVideoTask, videoRequestFingerprint } from './workflow-targets.mjs';
import { xhsVideoPreset } from './xhs-video-preset.mjs';
import { prepareXhsPublication } from './xhs-publication-request.mjs';
import { createQrPairing } from './qr-pair.mjs';
import { createWirelessReconnect, supportsWirelessReconnect } from './wireless-reconnect.mjs';
import { accountInput, accountPlatformInput, createAccounts, deviceContextInput, platform, simInput, slot } from './accounts.mjs';
import { createAirplay } from './airplay.mjs';
import { readAppAccount } from './account-profile.mjs';
import { createAirplayControllers } from './airplay-mouse.mjs';
import { createMacBluetooth } from './airplay-mac-bluetooth.mjs';
import { createSmsBridge, smsPairingKey } from './sms-bridge.mjs';
import { createSimBalances } from './sim-balances.mjs';
import { createClipboardSync } from './clipboard-sync.mjs';

const root = app.getAppPath();
const adbFromEnv = process.env.AGENMOBI_ADB;
const platformToolsUrl = 'https://developer.android.com/tools/releases/platform-tools';
const testData = process.env.AGENMOBI_USER_DATA;
if (testData) app.setPath('userData', resolve(testData));

let window;
let media;
let adbWatcher;
let wirelessReconnect;
let stopRpc;
let sessions;
let control;
let registry;
let iosDevices;
let jobs;
let publishAgent;
let deviceAgent;
let workflowEvents;
let a2aPush;
let agentSchedules;
let agentProviders;
let store;
let adbPath;
let adbError;
let qrPairing;
let airplay;
let airplayControllers;
let airplayMacBluetooth;
let airplayChanges = Promise.resolve();
const airplayMoves = new Map();
let accounts;
let smsBridge;
let simBalances;
let clipboardSync;
let focusedId = null;
let visibleIds = new Set();
let warming;
let mcpConfig;
let workflowApi;
let workflowApiError;
let broadcast;
let orientationTimer;
let closing = false;
let uiLocale = app.getLocale().toLowerCase().startsWith('zh') ? 'zh-CN' : 'en';
const selections = new Map();

const shape = fields => z.object(fields).strict();
const address = z.string().trim().min(1).max(255);
const airplaySlotId = z.string().regex(/^iphone-airplay-[a-f0-9-]{36}$/);
const airplayControllerId = z.string().regex(/^(?:[A-F0-9]{12}(?::[A-F0-9]{12})?|mac:[A-F0-9]{8}(?:-[A-F0-9]{4}){3}-[A-F0-9]{12})$/);
const pointerCoordinate = z.number().min(0).max(1);
const airplayPoint = {
  id: airplaySlotId, x: pointerCoordinate, y: pointerCoordinate, frameTimestamp: z.number().int().positive(),
};
const kind = z.enum(['pictures', 'install', 'launch', 'screenshot']);
const jobErrorMessage = error => typeof error === 'string' ? error : error?.message;
const commands = {
  ...mediaCommands,
  state: shape({}),
  setLocale: shape({ locale: localeSchema }),
  addAirplay: shape({ name: z.string().trim().min(1).max(40) }),
  removeAirplay: shape({ id: airplaySlotId }),
  renameAirplay: shape({ id: airplaySlotId, name: z.string().trim().min(1).max(40) }),
  startAirplay: shape({ id: airplaySlotId }),
  stopAirplay: shape({ id: airplaySlotId }),
  setAirplayController: shape({ id: airplaySlotId, controllerId: airplayControllerId.nullable() }),
  confirmAirplayController: shape({ id: airplaySlotId }),
  refreshAirplayControllers: shape({}),
  airplayMouse: shape({ id: airplaySlotId, command: z.enum(['w', 'a', 's', 'd', 'c']) }),
  airplaySystemAction: shape({ id: airplaySlotId, action: z.enum(['home', 'appSwitcher']) }),
  airplayTap: shape(airplayPoint),
  airplayDrag: shape({ ...airplayPoint, toX: pointerCoordinate, toY: pointerCoordinate }),
  pair: shape({ address, code: z.string().regex(/^\d{6}$/) }),
  startQrPair: shape({}),
  cancelQrPair: shape({ id }),
  connect: shape({ address }),
  reconnectDevice: shape(deviceFields),
  setAdbPath: shape({}),
  openAdbDownload: shape({}),
  rename: shape({ ...deviceFields, name: z.string().trim().min(1).max(60) }),
  link: shape({ ...deviceFields, existingId: id.nullable() }),
  saveGroup: shape({ id: id.optional(), name: z.string().trim().min(1).max(60), deviceIds: ids.min(1) }),
  deleteGroup: shape({ groupId: id }),
  focus: shape({ deviceId: id.nullable() }),
  setVisible: shape({ deviceIds: ids }),
  pointer: shape({ ...deviceFields, action: z.enum(['down', 'move', 'up', 'cancel']), x: pixel, y: pixel,
    width: pixel.min(1), height: pixel.min(1), rotation: z.number().int().min(0).max(270), revision: z.number().int().nonnegative() }),
  scroll: shape({ ...deviceFields, x: pixel, y: pixel, width: pixel.min(1), height: pixel.min(1),
    rotation: z.number().int().min(0).max(270), revision: z.number().int().nonnegative(),
    dx: z.number().min(-16).max(16), dy: z.number().min(-16).max(16) }),
  paste: shape({ ...deviceFields, text }),
  typeText: shape({ ...deviceFields, text }),
  pressKey: shape({ ...deviceFields, key: deviceKey, shift: z.boolean().optional() }),
  listApps: shape({ deviceIds: ids.min(1) }),
  forget: shape(deviceFields),
  takeover: shape(deviceFields),
  resync: shape(deviceFields),
  startGroup: shape({ groupId: id, leaderId: id }),
  stopGroup: shape({}),
  chooseFiles: shape({ kind: z.enum(['pictures', 'install', 'attachments']) }),
  agentRunThumbnail: shape({ runId: id, path: z.string().min(1).max(500) }),
  chooseDirectory: shape({}),
  runJob: shape({ kind, deviceIds: ids.min(1), selectionId: id.optional(), packageName: packageName.optional() }),
  retryJob: shape({ jobId: id }),
  cancelJob: shape({ jobId: id }),
  ...agentProviderCommands,
  ...deviceAgentCommands,
  startPublishTask: shape({ ...publishFields, selectionId: id.optional() }),
  cancelPublishTask: publishTools.cancel_publish_task.params,
  saveAccount: shape(accountInput),
  saveAccountPlatform: shape(accountPlatformInput),
  saveDeviceContext: shape(deviceContextInput),
  readAppAccount: shape({ ...deviceFields, platform }),
  deleteAccount: shape({ accountId: id }),
  saveSims: shape({ ...deviceFields, sims: z.array(simInput).max(4) }),
  scanDevice: shape(deviceFields),
  pairSms: shape({ ...deviceFields, key: smsPairingKey }),
  listSms: shape(deviceFields),
  copySmsCode: shape({ ...deviceFields, messageId: z.uuid() }),
  unpairSms: shape(deviceFields),
  querySimBalances: shape({ targets: z.array(shape({ ...deviceFields, slot })).min(1).max(200) }),
};

async function executable(candidates) {
  for (const path of candidates) {
    if (!path || !isAbsolute(path)) continue;
    try { await access(path, constants.X_OK); return path; } catch {}
  }
}

function fromPath(name) {
  return (process.env.PATH || '').split(delimiter).filter(isAbsolute).map(path => join(path, name));
}

function wantsVideo(device) {
  return Boolean(window && !window.isDestroyed() && window.isVisible() && !window.isMinimized() &&
    (focusedId ? device.id === focusedId : visibleIds.has(device.id)));
}

function sendVideo(deviceId, generation, port) {
  if (!window || window.isDestroyed()) return false;
  window.webContents.postMessage('agenmobi:video', { deviceId, generation }, [port]);
  return true;
}

function readAirplaySlots() {
  return store.read().airplaySlots ?? [];
}

function findAirplaySlot(slotId, slots = readAirplaySlots()) {
  const slot = slots.find(item => item.id === slotId);
  if (!slot) throw fault('AIRPLAY_UNAVAILABLE', '找不到这台 iPhone');
  return slot;
}

function mutateAirplay(action) {
  const operation = airplayChanges.then(action);
  airplayChanges = operation.catch(() => {});
  return operation;
}

async function bindAirplayPhone(slotId, phoneId) {
  await store.update(draft => {
    const slots = draft.airplaySlots ?? [];
    const slot = findAirplaySlot(slotId, slots);
    const identity = phoneId.toLowerCase();
    if (slot.phoneId && slot.phoneId.toLowerCase() !== identity) {
      throw fault('AIRPLAY_UNAVAILABLE', '这张卡已绑定另一台 iPhone');
    }
    if (slots.some(item => item.id !== slotId && item.phoneId?.toLowerCase() === identity)) {
      throw fault('AIRPLAY_UNAVAILABLE', '这台 iPhone 已绑定另一张卡');
    }
    slot.phoneId ??= phoneId;
  });
}

function airplayVerification(slot) {
  const token = airplayControllers?.token(slot.controllerId);
  const move = airplayMoves.get(slot.id);
  const verified = Boolean(slot.phoneId && token && slot.verifiedPeer === token);
  const verificationReady = !verified && Boolean(slot.phoneId && token && move?.token === token &&
    move.controllerId === slot.controllerId && move.phoneId === slot.phoneId && Date.now() - move.at < 120_000);
  return { verified, verificationReady };
}

function airplayDeviceState() {
  return (airplay?.state() ?? []).map(device => {
    const slot = findAirplaySlot(device.id);
    const { phoneId, ...view } = device;
    return {
      ...view,
      note: slot.note || '',
      context: slot.context || '',
      contextUpdatedAt: slot.contextUpdatedAt ?? null,
      paired: view.paired && Boolean(airplayControllers?.token(slot.controllerId)),
      ...airplayVerification(slot),
    };
  });
}

function state() {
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
    jobs: store.read().jobs.slice(-30).map(job => ({
      id: job.id, kind: job.kind, createdAt: job.createdAt,
      retryable: job.targets.some(target => target.status === 'failed' && target.retryable ||
        target.items?.some(item => item.status === 'failed' && item.retryable)),
      targets: job.targets.map(target => ({
        deviceId: target.deviceId, status: target.status, error: jobErrorMessage(target.error),
        items: target.items?.map(item => ({ label: item.label, status: item.status, error: jobErrorMessage(item.error) })),
      })),
    })),
    mcp: mcpConfig,
    workflowApi: workflowApiState(),
    agent: publishAgent.state(),
    deviceAgent: { ...agentSchedules.state(), runs: deviceAgent.state() },
    adbPath: adbPath ?? null,
    version: app.getVersion(),
    adbError,
    ios: iosDevices?.status() ?? null,
    qrPair: qrPairing.state(),
    airplayDevices: airplayDeviceState(),
    airplayMacBluetooth: airplayMacBluetooth?.view(),
    airplayControllers: (airplayControllers?.list() ?? []).map(controller => ({
      ...controller, cardId: readAirplaySlots().find(slot => slot.controllerId === controller.id)?.id,
    })),
  };
}

function changed() {
  if (broadcast || closing) return;
  broadcast = setTimeout(() => {
    broadcast = undefined;
    if (window && !window.isDestroyed()) window.webContents.send('agenmobi:state', state());
  }, 35);
}

function transportChanged(device) {
  clipboardSync?.onDeviceDisconnected(device.id);
  control.onTransportChanged(device);
  sessions.sync(device);
  smsBridge?.sync(device);
}

function requireAdb() {
  if (!adbPath) throw fault('ADB_UNAVAILABLE', '请先选择 Android Platform Tools 中的 adb');
}

/** ADB is only needed when an Android phone takes part; iPhones run through the iOS bridge. */
function requireAdbFor(deviceIds) {
  if (deviceIds.some(id => registry.devices.get(id)?.platform !== 'ios')) requireAdb();
}

async function readApps(device) {
  if (device.platform !== 'ios') return listLaunchableApps({ adbPath, transportId: device.row.transportId });
  const apps = await device.row.ios.listApps();
  return apps.map(app => ({ packageName: app.bundleId, name: app.name, userApp: app.userApp }));
}

async function pickSelection(selectionKind) {
  const directory = selectionKind === 'screenshot';
  const install = selectionKind === 'install';
  const zh = uiLocale === 'zh-CN';
  const title = directory ? (zh ? '选择截图保存目录' : 'Select Screenshot Folder')
    : install ? (zh ? '选择 APK' : 'Select APK')
      : selectionKind === 'attachments' ? (zh ? '选择附件' : 'Select Attachments')
        : (zh ? '选择图片' : 'Select Images');
  const result = await dialog.showOpenDialog(window, {
    title,
    properties: directory ? ['openDirectory', 'createDirectory'] : install ? ['openFile'] : ['openFile', 'multiSelections'],
    ...(directory || selectionKind === 'attachments' ? {} : { filters: [{ name: install ? 'Android APK' : (zh ? '图片' : 'Images'), extensions: install ? ['apk'] : ['png', 'jpg', 'jpeg', 'webp'] }] }),
  });
  if (result.canceled) return null;
  if (result.filePaths.length > 64) throw fault('INVALID_ARGUMENT', '每个任务最多选择 64 个文件');
  const selectionId = randomUUID();
  selections.set(selectionId, { kind: selectionKind, paths: result.filePaths });
  if (selections.size > 20) selections.delete(selections.keys().next().value);
  return { selectionId, labels: result.filePaths.map(path => basename(path)) };
}

async function invokeAirplay(name, args) {
  if (!airplay) throw fault('AIRPLAY_UNAVAILABLE', 'iPhone 无线投屏仅支持 macOS');
  if (name === 'refreshAirplayControllers') return airplayControllers.refresh();
  if (name === 'airplaySystemAction') {
    const slot = findAirplaySlot(args.id);
    if (!airplayVerification(slot).verified) throw fault('CONTROL_DENIED', '请先确认此卡绑定的蓝牙控制端点');
    return airplay.systemAction(args.id, args.action, slot.verifiedPeer);
  }
  if (name === 'airplayTap' || name === 'airplayDrag') {
    const slot = findAirplaySlot(args.id);
    if (!airplayVerification(slot).verified) throw fault('CONTROL_DENIED', '请先确认指针在这张卡上移动');
    return airplay.pointer(args.id, args, slot.verifiedPeer);
  }
  if (name === 'airplayMouse') {
    const slot = findAirplaySlot(args.id);
    if (args.command === 'c' && !airplayVerification(slot).verified) {
      throw fault('CONTROL_DENIED', '请先确认指针在这张卡上移动');
    }
    const result = await airplay.input(args.id, args.command);
    if (args.command !== 'c' && result?.token && slot.phoneId) {
      airplayMoves.set(slot.id, { controllerId: slot.controllerId, phoneId: slot.phoneId, token: result.token, at: Date.now() });
      changed();
    }
    return result?.response;
  }

  return mutateAirplay(async () => {
    if (name === 'addAirplay') {
      if (Buffer.byteLength(args.name, 'utf8') > 63) {
        throw fault('INVALID_ARGUMENT', 'iPhone 名称太长，请缩短后重试');
      }
      const slotId = `iphone-airplay-${randomUUID()}`;
      await store.update(draft => {
        const slots = draft.airplaySlots ??= [];
        if (slots.some(slot => slot.name.normalize().toLowerCase() === args.name.normalize().toLowerCase())) {
          throw fault('INVALID_ARGUMENT', '已有同名 iPhone，请换个名字');
        }
        slots.push({ id: slotId, name: args.name });
      });
      changed();
      return slotId;
    }

    const slot = findAirplaySlot(args.id);
    if (name === 'renameAirplay') {
      if (Buffer.byteLength(args.name, 'utf8') > 63) throw fault('INVALID_ARGUMENT', 'iPhone 名称太长，请缩短后重试');
      await store.update(draft => {
        const slots = draft.airplaySlots ?? [];
        const lower = args.name.normalize().toLowerCase();
        if (slots.some(item => item.id !== slot.id && item.name.normalize().toLowerCase() === lower)) {
          throw fault('INVALID_ARGUMENT', '已有同名 iPhone，请换个名字');
        }
        findAirplaySlot(slot.id, slots).name = args.name;
      });
      changed();
      // The receiver advertises its name when it starts; the new name applies on the next start.
      return { restartRequired: airplay.state().find(device => device.id === slot.id)?.status !== 'idle' };
    }
    if (name === 'startAirplay') {
      airplayMoves.delete(slot.id);
      return airplay.start(slot.id);
    }
    if (name === 'stopAirplay') {
      airplayMoves.delete(slot.id);
      return airplay.stop(slot.id);
    }
    if (name === 'confirmAirplayController') {
      const move = airplayMoves.get(slot.id);
      if (!airplayVerification(slot).verificationReady ||
          airplay.state().find(device => device.id === slot.id)?.status !== 'online') {
        throw fault('CONTROL_DENIED', '请先在这张卡上移动指针');
      }
      await store.update(draft => {
        findAirplaySlot(slot.id, draft.airplaySlots).verifiedPeer = move.token;
      });
      airplayMoves.delete(slot.id);
      changed();
      return;
    }
    if (name === 'removeAirplay') {
      await airplay.stop(slot.id);
      await store.update(draft => {
        draft.airplaySlots = draft.airplaySlots.filter(item => item.id !== slot.id);
      });
      airplayMoves.delete(slot.id);
      if (focusedId === slot.id) focusedId = null;
      await agentSchedules.removeDevice(slot.id);
      await deviceAgent.clearHistory(slot.id).catch(() => {});
      changed();
      return;
    }

    if (slot.controllerId === args.controllerId) return;
    if (args.controllerId && !airplayControllers.list().some(item => item.id === args.controllerId)) {
      throw fault('AIRPLAY_UNAVAILABLE', '所选蓝牙控制端点未连接');
    }
    await airplay.rebind(slot.id, args.controllerId, () => store.update(draft => {
      const slots = draft.airplaySlots;
      if (args.controllerId && slots.some(item => item.id !== slot.id && item.controllerId === args.controllerId)) {
        throw fault('CONTROL_DENIED', '这个蓝牙控制端点已分配给另一张卡');
      }
      const target = findAirplaySlot(slot.id, slots);
      if (target.controllerId === args.controllerId) return;
      target.controllerId = args.controllerId;
      delete target.verifiedPeer;
    }));
    airplayMoves.delete(slot.id);
    changed();
  });
}

async function invoke(name, input) {
  if (!Object.hasOwn(commands, name)) throw fault('INVALID_ARGUMENT', '未知的桌面操作');
  const parsed = commands[name].safeParse(input ?? {});
  if (!parsed.success) throw fault('INVALID_ARGUMENT', '操作参数无效');
  const args = parsed.data;
  if (Object.hasOwn(mediaCommands, name)) {
    if (!media) {
      if (name === 'mediaSnapshot') return { available: false, rows: [] };
      throw fault('MEDIA_UNAVAILABLE', 'Media tools unavailable');
    }
    try { return await media.invoke(name, args); }
    catch (error) { return { ...media.snapshot(), alert: error.code ?? 'worker' }; }
  }
  switch (name) {
    case 'state': return state();
    case 'setLocale':
      uiLocale = args.locale;
      return;
    case 'addAirplay':
    case 'removeAirplay':
    case 'renameAirplay':
    case 'startAirplay':
    case 'stopAirplay':
    case 'setAirplayController':
    case 'confirmAirplayController':
    case 'refreshAirplayControllers':
    case 'airplayMouse':
    case 'airplaySystemAction':
    case 'airplayTap':
    case 'airplayDrag': return invokeAirplay(name, args);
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
    case 'setAdbPath': {
      const result = await dialog.showOpenDialog(window, { title: uiLocale === 'zh-CN' ? '选择 adb 可执行文件' : 'Select adb executable', properties: ['openFile'] });
      if (result.canceled) return null;
      const [path] = result.filePaths;
      if (basename(path) !== 'adb' || !await executable([path])) throw fault('INVALID_ARGUMENT', '请选择 Platform Tools 中的 adb');
      await store.update(draft => { draft.adbPath = path; });
      app.relaunch();
      app.quit();
      return null;
    }
    case 'openAdbDownload':
      await shell.openExternal(platformToolsUrl);
      return;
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
    case 'focus':
      if (args.deviceId !== null && !readAirplaySlots().some(slot => slot.id === args.deviceId)) control.getDevice(args.deviceId);
      focusedId = args.deviceId;
      changed();
      sessions.syncAll();
      clipboardSync?.onFocusChanged();
      return;
    case 'setVisible':
      visibleIds = new Set(args.deviceIds.slice(0, 8));
      sessions.syncAll();
      return;
    case 'pointer': return control.pointer(args);
    case 'scroll': return control.scroll(args);
    case 'listApps': {
      requireAdbFor(args.deviceIds);
      const online = args.deviceIds.map(id => control.getDevice(id)).filter(device => device.status === 'online' && device.row);
      if (!online.length) throw fault('DEVICE_OFFLINE', '所选设备都不在线');
      const results = await Promise.allSettled(online.slice(0, 8).map(readApps));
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
    case 'forget': {
      const device = control.getDevice(args.deviceId);
      if (device.status !== 'offline' || device.row) {
        // A Wi-Fi phone can be disconnected from here; a cable has to be unplugged by hand.
        if (device.platform !== 'android' || device.row?.connectionType !== 'wifi' || !adbPath) {
          throw fault('DEVICE_BUSY', '请先拔掉这台手机的 USB 数据线，再移除');
        }
        await runAdb(adbPath, ['disconnect', device.row.serial]).catch(() => {});
        for (let attempt = 0; attempt < 30 && (device.status !== 'offline' || device.row); attempt++) {
          await new Promise(resolve => setTimeout(resolve, 200));
        }
      }
      if (focusedId === args.deviceId) focusedId = null;
      const smsPaired = smsBridge.state(args.deviceId);
      await registry.forget(args.deviceId);
      if (smsPaired) await smsBridge.unpair(args.deviceId);
      await deviceAgent.clearHistory(args.deviceId).catch(() => {});
      return agentSchedules.removeDevice(args.deviceId);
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
    case 'startGroup': {
      if (warming || control.groupState()) throw fault('DEVICE_BUSY', '请先停止当前群控');
      const group = store.read().groups.find(item => item.id === args.groupId);
      // The roster is the group's online devices at start; offline members sit this round out.
      const memberIds = (group?.deviceIds ?? []).filter(id => registry.devices.get(id)?.status === 'online');
      if (!memberIds.includes(args.leaderId) || memberIds.length < 2) throw fault('INVALID_ARGUMENT', '至少需要包含主控在内的两台在线设备');
      const previous = focusedId;
      warming = new Set(memberIds);
      focusedId = args.leaderId;
      changed();
      sessions.syncAll();
      try { await control.startGroup({ ...args, memberIds }); }
      catch (error) {
        focusedId = previous;
        throw error;
      } finally {
        warming = null;
        changed();
        sessions.syncAll();
      }
      return;
    }
    case 'stopGroup': return control.stopGroup();
    case 'chooseFiles': return pickSelection(args.kind);
    case 'chooseDirectory': return pickSelection('screenshot');
    case 'runJob': {
      requireAdbFor(args.deviceIds);
      const selection = selections.get(args.selectionId);
      const launch = args.kind === 'launch';
      if (!launch && selection?.kind !== args.kind) throw fault('INVALID_ARGUMENT', '请重新选择文件或目录');
      for (const id of args.deviceIds) if (!control.getDevice(id).record.aliases) throw fault('DEVICE_NOT_FOUND', '请先登记设备');
      const result = await jobs.run({
        kind: args.kind, deviceIds: [...new Set(args.deviceIds)], packageName: args.packageName,
        files: selection?.paths, directory: selection?.paths[0],
      });
      selections.delete(args.selectionId);
      return result;
    }
    case 'retryJob':
      requireAdbFor(store.read().jobs.find(job => job.id === args.jobId)?.targets.map(target => target.deviceId) ?? []);
      return jobs.retry(args.jobId);
    case 'cancelJob': return jobs.cancel(args.jobId);
    case 'saveAgentProvider': await agentProviders.save(args); return publishAgent.state();
    case 'deleteAgentProvider': await agentProviders.remove(args.providerId); return publishAgent.state();
    case 'setAgentModel': await agentProviders.setRoute(args); return publishAgent.state();
    case 'fetchAgentModels': return agentProviders.fetchModels(args);
    case 'testAgentModel': return testAgentModel(agentProviders.resolve(args));
    case 'startDeviceAgent': {
      const template = args.templateId ? agentSchedules.template(args.templateId) : undefined;
      const { selectionId, ...request } = args;
      const { accepted } = await deviceAgent.start({ ...request, workflowTemplate: template?.builtIn ? undefined : template,
        approval: template?.approval, files: attachmentPaths(selectionId) });
      if (selectionId) selections.delete(selectionId);
      void agentSchedules.markTemplateUsed(args.templateId);
      return accepted;
    }
    case 'runAgentTemplate': {
      const result = await runAgentOnDevices({ ...args, files: attachmentPaths(args.selectionId) });
      if (args.selectionId) selections.delete(args.selectionId);
      return result;
    }
    case 'agentRunThumbnail': {
      const full = workspaceFor(args.runId).resolvePath(args.path);
      const view = await agentImage.convert(full, { maxSize: 360, quality: 72 });
      return `data:image/jpeg;base64,${view.data.toString('base64')}`;
    }
    case 'cancelDeviceAgent': return deviceAgent.cancel(args.id);
    case 'resumeDeviceAgent': return (await deviceAgent.resume(args.deviceId, args.id)).accepted;
    case 'confirmDeviceAgent': return deviceAgent.confirm(args.id, args.confirmationId, args.approved, {
      answer: args.answer, fields: args.fields, revision: args.revision, replyId: args.replyId });
    case 'clearDeviceAgentHistory': return deviceAgent.clearHistory(args.deviceId);
    case 'saveAgentTemplate': return agentSchedules.saveTemplate(args);
    case 'deleteAgentTemplate': return agentSchedules.deleteTemplate(args.id);
    case 'saveAgentSchedule': return agentSchedules.saveSchedule(args);
    case 'deleteAgentSchedule': return agentSchedules.deleteSchedule(args.id);
    case 'runAgentScheduleNow': return agentSchedules.runNow(args.id);
    case 'setWorkflowApi': {
      await store.update(draft => { draft.workflowApi = { ...draft.workflowApi, enabled: args.enabled }; });
      await syncWorkflowApi();
      return workflowApiState();
    }
    case 'resetWorkflowApiToken': {
      // The token is shown once; only its hash is stored.
      const token = newToken();
      await store.update(draft => { draft.workflowApi = { ...draft.workflowApi, tokenHash: hashToken(token), tokenHint: token.slice(-4) }; });
      changed();
      return { token };
    }
    case 'startPublishTask': {
      const { selectionId, ...request } = args;
      const selection = selections.get(selectionId);
      if (selectionId && selection?.kind !== 'pictures') throw fault('INVALID_ARGUMENT', '请重新选择图片');
      return publishAgent.submit({ ...request, files: selection?.paths });
    }
    case 'cancelPublishTask': return publishAgent.cancel(args.taskId);
    case 'saveAccount': return accounts.save(args);
    case 'saveAccountPlatform': return accounts.savePlatform(args);
    case 'saveDeviceContext': return accounts.saveDeviceContext(args);
    case 'deleteAccount': return accounts.remove(args.accountId);
    case 'pairSms': return smsBridge.pair(control.getDevice(args.deviceId), args.key);
    case 'listSms': return smsBridge.list(args.deviceId);
    case 'copySmsCode': return smsBridge.copy(args.deviceId, args.messageId);
    case 'unpairSms': return smsBridge.unpair(args.deviceId);
    case 'querySimBalances': {
      const byDevice = new Map();
      for (const { deviceId, slot } of args.targets) {
        if (!byDevice.has(deviceId)) byDevice.set(deviceId, new Set());
        byDevice.get(deviceId).add(slot);
      }
      const results = await Promise.all([...byDevice].map(async ([deviceId, slots]) => {
        const results = [];
        for (const slot of slots) {
          try {
            const device = control.getDevice(deviceId);
            await control.withDevice(deviceId, transport => simBalances.send(device, slot, transport));
            results.push({ deviceId, slot });
          } catch (error) {
            results.push({ deviceId, slot, error: error.code ? error.message : '无法启动后台查询' });
          }
        }
        return results;
      }));
      return results.flat();
    }
    case 'saveSims': return accounts.saveSims(args.deviceId, args.sims);
    case 'scanDevice': return accounts.scan(args.deviceId);
    case 'readAppAccount': {
      if (control.getDevice(args.deviceId).platform !== 'android') throw fault('UNSUPPORTED', '从主页读取仅支持安卓设备');
      if (!adbPath) throw fault('ADB_UNAVAILABLE', '请先选择 Android Platform Tools 中的 adb');
      return control.withDevice(args.deviceId, ({ transportId, assertCurrent }) =>
        readAppAccount({ adbPath, transportId, assertCurrent, platformId: args.platform }));
    }
  }
}

async function mcpRequest(client, name, input) {
  if (closing) throw fault('APP_CLOSING', 'AgenMobi 正在退出');
  if (name === 'get_a2a_agent_card') {
    const card = workflowApi?.getAgentCard();
    if (!card) throw fault('A2A_NOT_RUNNING', '请在 AgenMobi「设置 → 外部客户端」开启本地 HTTP 接口后读取 A2A Agent Card。');
    return card;
  }
  if (Object.hasOwn(publishTools, name)) {
    const parsed = publishTools[name].params.safeParse(input);
    if (!parsed.success) throw fault('INVALID_ARGUMENT', '发布任务参数无效');
    const args = parsed.data;
    if (name === 'submit_publish_task') return publishAgent.submit(args);
    if (name === 'get_publish_task') return publishAgent.get(args.taskId);
    return publishAgent.cancel(args.taskId);
  }
  if (Object.hasOwn(workflowTools, name)) {
    const parsed = workflowTools[name].params.safeParse(input);
    if (!parsed.success) throw fault('INVALID_ARGUMENT', `工作流参数无效：${parsed.error.issues.map(issue => `${issue.path.join('.')} ${issue.message}`).join('；')}`);
    return workflowRequest(name, parsed.data);
  }
  // Account & context ledger operations need no phone screen permission; everything else goes through control.
  if (name === 'list_devices') {
    const base = await control.mcp(client, name, input, jobs);
    const registered = accounts.forMcp({});
    const runs = deviceAgent.state();
    const recordById = new Map(store.read().devices.map(item => [item.id, item]));
    return {
      devices: base.devices.map(item => {
        const record = recordById.get(item.deviceId);
        const active = runs.find(run => run.deviceId === item.deviceId && run.status === 'running');
        const queued = runs.filter(run => run.deviceId === item.deviceId && run.status === 'queued');
        return {
          ...item,
          ...(record?.note ? { note: record.note } : {}),
          hasContext: Boolean(record?.context),
          accounts: registered.filter(account => account.deviceId === item.deviceId)
            .map(({ accountId, platform, platformName, handle, name: nickname, note, hasContext }) => ({
              accountId, platform, platformName, handle,
              ...(nickname ? { name: nickname } : {}),
              ...(note ? { note } : {}),
              hasContext,
            })),
          ...(active ? { activeRunId: active.id } : {}),
          ...(queued.length ? { queuedCount: queued.length } : {}),
        };
      }),
    };
  }
  if (name === 'list_accounts') {
    const parsed = mcpTools.list_accounts.params.safeParse(input ?? {});
    if (!parsed.success) throw fault('INVALID_ARGUMENT', 'MCP 工具参数无效');
    return accounts.forMcp(parsed.data);
  }
  if (name === 'get_account') {
    const parsed = mcpTools.get_account.params.safeParse(input ?? {});
    if (!parsed.success) throw fault('INVALID_ARGUMENT', 'MCP 工具参数无效');
    return accounts.getForMcp(parsed.data.accountId);
  }
  if (name === 'save_account') {
    const parsed = mcpTools.save_account.params.safeParse(input ?? {});
    if (!parsed.success) throw fault('INVALID_ARGUMENT', `账号参数无效：${parsed.error.issues.map(i => i.message).join('；')}`);
    const { accountId, ...fields } = parsed.data;
    if (accountId) return accounts.patch(accountId, fields);
    const saved = await accounts.save({ ...fields, deviceId: fields.deviceId ?? null });
    return { accountId: saved.accountId, account: accounts.getForMcp(saved.accountId) };
  }
  if (name === 'delete_account') {
    const parsed = mcpTools.delete_account.params.safeParse(input ?? {});
    if (!parsed.success) throw fault('INVALID_ARGUMENT', 'MCP 工具参数无效');
    return accounts.remove(parsed.data.accountId, { strict: true });
  }
  if (name === 'get_device_context') {
    const parsed = mcpTools.get_device_context.params.safeParse(input ?? {});
    if (!parsed.success) throw fault('INVALID_ARGUMENT', 'MCP 工具参数无效');
    return accounts.deviceContextForMcp(parsed.data.deviceId);
  }
  if (name === 'update_device_context') {
    const parsed = mcpTools.update_device_context.params.safeParse(input ?? {});
    if (!parsed.success) throw fault('INVALID_ARGUMENT', `设备说明参数无效：${parsed.error.issues.map(i => i.message).join('；')}`);
    return accounts.saveDeviceContext(parsed.data);
  }
  return control.mcp(client, name, input, jobs);
}

function modelImage({ pngBase64, width, height }) {
  const image = nativeImage.createFromBuffer(Buffer.from(pngBase64, 'base64'));
  if (image.isEmpty()) throw fault('SCREEN_UNAVAILABLE', '无法读取截图');
  const size = image.getSize();
  const top = Math.floor(size.height * 0.06);
  const bottom = Math.floor(size.height * 0.04);
  const progressPixels = image.crop({ x: 0, y: top, width: size.width, height: size.height - top - bottom })
    .resize({ width: 32, height: 48, quality: 'best' }).toBitmap();
  return { width, height, data: image.toJPEG(88).toString('base64'), mediaType: 'image/jpeg', progressPixels };
}

/** Starts the same prompt (or filled template) on several devices. Runs beyond the concurrency limit queue. */
async function runAgentOnDevices({ deviceIds, templateId, prompt, message, variables, files = [], urls = [], source = 'batch', requestId,
  callbackUrl, notes = {}, videoTask, selectedAccounts = [] }) {
  let text = prompt;
  let template;
  if (templateId) {
    template = videoTask ? xhsVideoPreset : agentSchedules.template(templateId);
    if (videoTask) {
      text = message || `为「${videoTask.account}」准备本次视频，在发布前停下。`;
    } else {
      text = message || template.name;
    }
  } else if (prompt) {
    const filled = fillTemplate(prompt, variables);
    if (filled.missing.length) throw fault('INVALID_ARGUMENT', `请填写变量：${filled.missing.join('、')}`);
    text = filled.prompt;
  }
  if (!text?.trim()) throw fault('INVALID_ARGUMENT', '请选择工作流或填写要求');
  if (text.length > 8000) throw fault('INVALID_ARGUMENT', '要求和本次输入合计最多 8000 个字符');
  const started = [];
  const failed = [];
  for (const deviceId of [...new Set(deviceIds)]) {
    try {
      const xhsAccounts = selectedAccounts.filter(account => account.deviceId === deviceId && account.platform === 'xiaohongshu');
      const { accepted } = await deviceAgent.start({ deviceId, prompt: text.trim(), source, templateId, approval: template?.approval, files, urls,
        variables, requestId, callbackUrl, externalApproval: source === 'external' && template?.externalApproval, videoTask,
        workflowTemplate: template?.builtIn ? undefined : template, message, note: notes[deviceId], xiaohongshu: xhsAccounts.length > 0, xhsAccounts });
      started.push({ runId: accepted.id, deviceId, status: accepted.status });
    } catch (error) {
      const name = registry.devices.get(deviceId)?.record.name ?? readAirplaySlots().find(slot => slot.id === deviceId)?.name ?? '设备';
      failed.push({ deviceId, name, message: error?.message || '任务未开始' });
    }
  }
  if (templateId) void agentSchedules.markTemplateUsed(templateId, started.length);
  return { started: started.length, runs: started, failed };
}

// Workflows triggered from outside (MCP and the local HTTP API) -----------------------------

function deviceLabel(deviceId) {
  return registry.devices.get(deviceId)?.record.name ?? readAirplaySlots().find(slot => slot.id === deviceId)?.name ?? null;
}

function workflowSummary(template) {
  return { id: template.id, name: template.name, description: template.description || undefined, instructions: template.prompt || undefined,
    steps: template.steps, variables: template.variables, approval: template.approval, externalApproval: template.externalApproval,
    ...(template.id === xhsVideoPreset.id ? { externalInput: { accountIds: '一个已绑定设备的小红书账号', deviceIds: '可指定该账号绑定的手机',
      media: '一个 MP4，以 files 或 HTTP attachments 传入', variables: '内容声明、内容来源、封面均可选：指定才设置，不指定保持 App 默认', effect: 'video_prepared' } } : {}),
    defaultDevices: template.deviceIds.map(deviceId => ({ deviceId, name: deviceLabel(deviceId) })).filter(item => item.name),
    useCount: template.useCount, lastUsedAt: template.lastUsedAt };
}

/** Writes uploaded attachments to a temporary folder; the run copies them into its workspace. */
async function saveUploads(attachments) {
  if (!attachments?.length) return { paths: [], cleanup: async () => {} };
  const folder = await mkdtemp(join(tmpdir(), 'agenmobi-upload-'));
  const paths = [];
  try {
    for (const [index, item] of attachments.entries()) {
      const name = basename(item.name).replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').slice(0, 120) || `file-${index + 1}`;
      const itemFolder = join(folder, String(index));
      await mkdir(itemFolder, { mode: 0o700 });
      const path = join(itemFolder, /^\.{1,2}$/.test(name) ? `file-${index + 1}` : name);
      await writeFile(path, Buffer.from(item.base64, 'base64'));
      paths.push(path);
    }
  } catch (error) {
    await rm(folder, { recursive: true, force: true });
    throw error;
  }
  return { paths, cleanup: () => rm(folder, { recursive: true, force: true }) };
}

function workflowDevices() {
  const registered = accounts.forMcp({});
  const runs = deviceAgent.state();
  const taskInfo = deviceId => {
    const active = runs.find(run => run.deviceId === deviceId && run.status === 'running');
    const queued = runs.filter(run => run.deviceId === deviceId && run.status === 'queued');
    const waiting = runs.filter(run => run.deviceId === deviceId && run.confirmation);
    return { accounts: registered.filter(account => account.deviceId === deviceId)
      .map(({ accountId, platform, platformName, name, handle, note, hasContext }) => ({
        accountId, platform, platformName, name, handle, ...(note ? { note } : {}), hasContext,
      })),
      busy: Boolean(active),
      ...(active ? { activeRunId: active.id } : {}),
      ...(queued.length ? { queuedRunIds: queued.map(run => run.id), queuedCount: queued.length } : {}),
      ...(waiting.length ? { waitingRunIds: waiting.map(run => run.id) } : {}) };
  };
  const devices = [...registry.devices.values()].filter(device => device.record.aliases).map(device => {
    let available = true;
    let reason;
    try { describeDevice(device.id); } catch (error) { available = false; reason = error.message; }
    return {
      deviceId: device.id, name: device.record.name, platform: device.platform === 'ios' ? 'ios' : 'android',
      ...(device.record.note ? { note: device.record.note } : {}),
      hasContext: Boolean(device.record.context),
      available, ...(reason ? { reason } : {}), ...taskInfo(device.id),
    };
  });
  const iphones = readAirplaySlots().map(slot => {
    let available = true;
    let reason;
    try { describeDevice(slot.id); } catch (error) { available = false; reason = error.message; }
    return {
      deviceId: slot.id, name: slot.name, platform: 'ios',
      ...(slot.note ? { note: slot.note } : {}),
      hasContext: Boolean(slot.context),
      available, ...(reason ? { reason } : {}), ...taskInfo(slot.id),
    };
  });
  return [...devices, ...iphones];
}

const pendingRequests = new Map();

/** Starts a workflow for an outside caller. A repeated requestId returns the runs it already started. */
async function runWorkflowFromOutside({ workflow, deviceIds, accountIds, message, variables, files = [], urls = [], requestId, callbackUrl, attachments },
  { publication, target, useVideoPreset = false } = {}) {
  if (closing) throw fault('APP_CLOSING', 'AgenMobi 正在退出');
  const template = useVideoPreset ? xhsVideoPreset : agentSchedules.findTemplate(workflow);
  const directory = accounts.forMcp({});
  const videoTask = template.id === xhsVideoPreset.id && accountIds?.length
    ? { ...(target ?? resolveVideoTask({ deviceIds, accountIds, variables }, directory)), ...publication } : undefined;
  if (videoTask && requestId) {
    videoTask.requestFingerprint = await videoRequestFingerprint({ files, attachments, variables, message, urls, callbackUrl }, videoTask);
  }
  if (requestId) {
    const pending = pendingRequests.get(requestId);
    const receipt = store.read().videoTaskRequests?.[requestId];
    if ((pending && pending.fingerprint !== videoTask?.requestFingerprint) || (receipt && receipt.fingerprint !== videoTask?.requestFingerprint))
      throw fault('INVALID_ARGUMENT', '此 requestId 已用于内容或目标不同的任务');
    if (pending) return pending.work;
    if (receipt) {
      const run = deviceAgent.byRequest(requestId).find(item => item.id === receipt.runId);
      return { repeated: true, runs: [{ runId: receipt.runId, deviceId: receipt.deviceId, status: run?.status ?? 'archived' }], failed: [] };
    }
    const earlier = deviceAgent.byRequest(requestId);
    if (earlier.length) return { repeated: true, runs: earlier.map(run => ({ runId: run.id, deviceId: run.deviceId, status: run.status })), failed: [] };
  }
  const work = (async () => {
    if (publication && store.read().videoPublicationReceipts?.[publication.mediaKey]) {
      throw fault('XHS_DUPLICATE_PUBLICATION', '同一小红书号的这份素材已有发布任务，请查询原任务。');
    }
    const targets = videoTask ? { deviceIds: [videoTask.deviceId] }
      : resolveWorkflowTargets(template, { deviceIds, accountIds }, { accounts: directory, exists: deviceId => Boolean(deviceLabel(deviceId)) });
    const selectedAccounts = directory.filter(account => accountIds?.includes(account.accountId));
    for (const path of files) {
      if (!isAbsolute(path) || !(await stat(path).catch(() => null))?.isFile()) throw fault('NOT_FOUND', `找不到文件：${path}`);
    }
    const uploads = await saveUploads(attachments);
    try {
      const result = await runAgentOnDevices({ deviceIds: targets.deviceIds, notes: targets.notes, templateId: template.id, message, variables,
        files: [...files, ...uploads.paths], urls, source: 'external', requestId, callbackUrl, videoTask, selectedAccounts });
      return { workflow: { id: template.id, name: template.name }, runs: result.runs, failed: result.failed };
    } finally {
      await uploads.cleanup().catch(() => {});
    }
  })();
  if (requestId) pendingRequests.set(requestId, { work, fingerprint: videoTask?.requestFingerprint });
  try { return await work; } finally { if (requestId) pendingRequests.delete(requestId); }
}

function runXhsPresetFromA2a(args, options) {
  return runWorkflowFromOutside(args, { ...options, useVideoPreset: true });
}

async function publishVideoFromA2a(request) {
  const template = request.workflow ? agentSchedules.template(request.workflow) : undefined;
  const { publication, variables, target } = prepareXhsPublication({ request, template, accounts: accounts.forMcp({}) });
  return runXhsPresetFromA2a({ ...request, variables,
    message: '发布本次已指定的小红书视频并核对结果。' }, { publication, target });
}

async function publishImagesFromA2a(request) {
  const template = request.workflow ? agentSchedules.template(request.workflow) : undefined;
  const { publication, variables, target } = prepareXhsPublication({ request, template, accounts: accounts.forMcp({}), operation: 'xhs_publish_images' });
  for (const file of request.attachments) {
    if (nativeImage.createFromBuffer(Buffer.from(file.base64, 'base64')).isEmpty()) {
      throw fault('INVALID_ARGUMENT', `无法读取本次图片「${basename(file.name)}」。`);
    }
  }
  return runXhsPresetFromA2a({ ...request, variables,
    message: '按本次的图片顺序与原文发布小红书图文笔记，并核对提交结果。' }, { publication, target });
}

async function chatFromA2a({ deviceId, accountId, requestId, owner, contextId, prompt, attachments, urls }) {
  if (closing) throw fault('APP_CLOSING', 'AgenMobi 正在退出');
  const prior = deviceAgent.byRequest(requestId);
  if (prior.length) return { runs: prior.map(run => ({ runId: run.id, deviceId: run.deviceId, status: run.status })) };
  const account = accountId ? accounts.forMcp({}).find(item => item.accountId === accountId && item.deviceId === deviceId) : undefined;
  if (accountId && !account) throw fault('INVALID_ARGUMENT', '指定账号与手机的登记信息不一致。');
  const data = store.read();
  const previousRuns = new Map((data.deviceAgentRuns ?? []).map(run => [run.id, run]));
  const conversationHistory = (data.a2aTasks ?? []).filter(task => task.owner === owner && task.contextId === contextId && task.operation === 'agent_chat')
    .flatMap(task => {
      const run = previousRuns.get(task.runId);
      return run?.deviceId === deviceId && !['queued', 'running'].includes(run.status)
        ? [{ request: run.prompt, response: run.message, status: run.status }] : [];
    }).slice(-6);
  const uploads = await saveUploads(attachments);
  try {
    const { accepted } = await deviceAgent.start({ deviceId, source: 'external', prompt, urls, files: uploads.paths, requestId, stagedFiles: true,
      note: account ? `目标账号为 ${account.platformName ?? account.platform}「${account.name || account.handle}」。操作前核对当前登录账号。` : undefined,
      xiaohongshu: account?.platform === 'xiaohongshu', xhsAccounts: account?.platform === 'xiaohongshu' ? [account] : [], conversationHistory });
    return { runs: [{ runId: accepted.id, deviceId, status: accepted.status }] };
  } finally { await uploads.cleanup(); }
}

async function workflowRequest(name, args) {
  if (name === 'list_workflows') return { workflows: agentSchedules.state().templates.map(workflowSummary) };
  if (name === 'run_workflow') return runWorkflowFromOutside(args);
  if (name === 'get_workflow_run') return deviceAgent.get(args.runId);
  if (name === 'list_workflow_run_events') return { events: workflowEvents.events(args.runId).filter(event => event.seq > (args.afterSeq ?? 0)) };
  if (name === 'resume_workflow_run') {
    const run = deviceAgent.get(args.runId);
    return (await deviceAgent.resume(run.deviceId, args.runId)).accepted;
  }
  if (name === 'respond_workflow_run') {
    const run = deviceAgent.get(args.runId);
    const interactionId = args.interactionId ?? run.confirmation?.id;
    if (!interactionId) throw fault('INVALID_ARGUMENT', `这次运行没有在等待回应（当前状态：${run.status}）`);
    if (run.confirmation?.durable && !args.interactionId) throw fault('INVALID_ARGUMENT', '请按澄清卡提供 interactionId、revision 和 replyId');
    await deviceAgent.confirm(args.runId, interactionId, args.approved ?? true, {
      ...(typeof args.answer === 'object' ? { fields: args.answer } : { answer: args.answer }),
      external: true, revision: args.revision, responseId: args.replyId });
    return { responded: true, run: deviceAgent.get(args.runId) };
  }
  if (name === 'list_workflow_runs') {
    const templateId = args.workflow ? agentSchedules.findTemplate(args.workflow).id : undefined;
    const runs = deviceAgent.state().filter(run => run.templateId && (!templateId || run.templateId === templateId) && (!args.deviceId || run.deviceId === args.deviceId))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, args.limit ?? 20)
      .map(({ id, templateId: workflowId, deviceId, source, status, message, createdAt, finishedAt, confirmation }) =>
        ({ runId: id, workflowId, deviceId, deviceName: deviceLabel(deviceId), source, status, message, createdAt, finishedAt, confirmation }));
    return { runs };
  }
  return deviceAgent.cancel(args.runId).then(run => run ?? deviceAgent.get(args.runId));
}

function workflowApiState() {
  const config = store.read().workflowApi ?? {};
  return { enabled: Boolean(config.enabled), running: Boolean(workflowApi?.running()), url: workflowApi?.url ?? null,
    hasToken: Boolean(config.tokenHash), tokenHint: config.tokenHint ?? null, error: workflowApiError ?? null };
}

/** Starts or stops the local HTTP API to match the saved setting. */
async function syncWorkflowApi() {
  let a2aClients;
  try { a2aClients = parseA2aClients(process.env.AGENMOBI_A2A_CLIENTS_JSON); }
  catch (error) { workflowApiError = error.message; changed(); return; }
  workflowApi ??= createWorkflowApi({
    ...(testData && process.env.AGENMOBI_WORKFLOW_PORT ? { port: Number(process.env.AGENMOBI_WORKFLOW_PORT) } : {}),
    tokenHash: () => store.read().workflowApi?.tokenHash,
    a2aClients,
    createAgent: ({ handlers, ...options }) => createA2aAgent({ ...options, store, pushNotifications: a2aPush,
      handlers: { ...handlers, run: runXhsPresetFromA2a } }),
    handlers: {
      listWorkflows: () => workflowRequest('list_workflows'),
      listPlatforms: () => accounts.listPlatformsForMcp(),
      listDevices: () => ({ devices: workflowDevices() }),
      getDeviceContext: deviceId => accounts.deviceContextForMcp(deviceId),
      updateDeviceContext: args => accounts.saveDeviceContext(args),
      listAccounts: args => accounts.forMcp(args),
      getAccount: accountId => accounts.getForMcp(accountId),
      createAccount: async args => {
        const saved = await accounts.save({ ...args, deviceId: args.deviceId ?? null });
        return { accountId: saved.accountId, account: accounts.getForMcp(saved.accountId) };
      },
      updateAccount: (accountId, args) => accounts.patch(accountId, args),
      deleteAccount: accountId => accounts.remove(accountId, { strict: true }),
      run: args => runWorkflowFromOutside(args),
      publishVideo: args => publishVideoFromA2a(args),
      publishImages: args => publishImagesFromA2a(args),
      retryImagePreflight: runId => {
        const run = deviceAgent.get(runId);
        return deviceAgent.resume(run.deviceId, runId, { retryImagePreflight: true });
      },
      chat: args => chatFromA2a(args),
      fetchLink: url => fetchLink(url),
      get: runId => deviceAgent.get(runId),
      cancel: runId => workflowRequest('cancel_workflow_run', { runId }),
      respond: args => workflowRequest('respond_workflow_run', args),
      resume: runId => workflowRequest('resume_workflow_run', { runId }),
      events: (runId, afterSeq) => workflowRequest('list_workflow_run_events', { runId, afterSeq }),
      evidence: async runId => {
        const evidence = deviceAgent.get(runId).result?.evidence;
        if (evidence?.runId !== runId || evidence.mimeType !== 'image/png' || !evidence.filename ||
            basename(evidence.filename) !== evidence.filename || evidence.path !== `work/${evidence.filename}`) {
          throw fault('NOT_FOUND', '这次任务还没有可读取的完成截图');
        }
        const data = await readFile(workspaceFor(runId).resolvePath(evidence.path)).catch(error => {
          if (error.code === 'ENOENT') throw fault('NOT_FOUND', '找不到该任务的完成截图');
          throw error;
        });
        if (createHash('sha256').update(data).digest('hex') !== evidence.sha256) throw fault('EVIDENCE_INVALID', '完成截图与回执摘要不一致');
        return { data, mediaType: evidence.mimeType };
      },
      listRuns: args => workflowRequest('list_workflow_runs', args),
    },
  });
  workflowApiError = undefined;
  try {
    if (store.read().workflowApi?.enabled && !closing) await workflowApi.start();
    else await workflowApi.stop();
  } catch (error) {
    workflowApiError = error?.code === 'EADDRINUSE' ? '端口 47380 已被占用' : error?.message || '无法启动';
  }
  changed();
}

function attachmentPaths(selectionId) {
  if (!selectionId) return [];
  const selection = selections.get(selectionId);
  if (!selection || !['attachments', 'pictures'].includes(selection.kind)) throw fault('INVALID_ARGUMENT', '请重新选择附件');
  return selection.paths;
}

const runsDirectory = () => join(app.getPath('userData'), 'runs');
const workspaceFor = runId => {
  if (!/^[0-9a-f-]{36}$/.test(runId)) throw fault('INVALID_ARGUMENT', '无效的任务');
  return createWorkspace({ root: join(runsDirectory(), runId), image: agentImage });
};

/** Image conversion for agent workspaces, using the system decoders (HEIC, GIF and TIFF included on macOS). */
const agentImage = {
  async convert(path, { maxSize = 2560, crop, quality = 88 } = {}) {
    let picture = nativeImage.createFromPath(path);
    if (picture.isEmpty()) throw fault('INVALID_IMAGE', '无法读取这张图片');
    let { width, height } = picture.getSize();
    if (crop) {
      const ratio = crop[0] / crop[1];
      const cropWidth = width / height > ratio ? Math.round(height * ratio) : width;
      const cropHeight = width / height > ratio ? height : Math.round(width / ratio);
      picture = picture.crop({ x: Math.floor((width - cropWidth) / 2), y: Math.floor((height - cropHeight) / 2), width: cropWidth, height: cropHeight });
      ({ width, height } = picture.getSize());
    }
    const scale = Math.min(1, maxSize / Math.max(width, height));
    if (scale < 1) {
      picture = picture.resize({ width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)), quality: 'best' });
      ({ width, height } = picture.getSize());
    }
    return { data: picture.toJPEG(quality), width, height };
  },
};

/** Whether the agent can use a device right now, and which phone tools it has. Takes nothing. */
function describeDevice(deviceId) {
  if (readAirplaySlots().some(slot => slot.id === deviceId)) return airplay.describeAgent(deviceId);
  const device = control.getDevice(deviceId);
  if (!device.record.aliases) throw fault('DEVICE_NOT_FOUND', '请先登记设备');
  if (device.status !== 'online' || !device.row) throw fault('DEVICE_OFFLINE', '设备离线');
  const mode = control.mode(device);
  if (mode === 'group' || mode === 'busy' || mode === 'taking_over') throw fault('DEVICE_BUSY', '设备正在执行其他操作');
  const android = device.platform !== 'ios';
  return { name: device.record.name, tools: ['list_apps', 'launch_app', 'tap', 'swipe', 'long_press', 'type_text', 'press_key',
    ...(android ? ['send_images', 'get_job', 'send_media', 'send_image_set', 'get_ui_tree'] : [])] };
}

/** Removes run folders no longer referenced by any run record. */
async function pruneRunFolders() {
  const keep = new Set((store.read().deviceAgentRuns ?? []).map(run => run.id));
  for (const name of await readdir(runsDirectory()).catch(() => [])) {
    if (!keep.has(name)) await rm(join(runsDirectory(), name), { recursive: true, force: true }).catch(() => {});
  }
}

function reserveDeviceAgent(deviceId, client, revoked) {
  if (readAirplaySlots().some(slot => slot.id === deviceId)) return airplay.reserveAgent(deviceId, client, revoked);
  const device = control.getDevice(deviceId);
  const check = control.reserveAgent(deviceId, client, revoked, { allowIos: true });
  return { name: device.record.name, tools: ['list_apps', 'launch_app', 'tap', 'swipe', 'long_press', 'type_text', 'press_key',
    ...(device.platform !== 'ios' ? ['send_images', 'get_job', 'send_media', 'send_image_set', 'get_ui_tree'] : [])], check,
    call: (name, args) => control.mcp(client, name, { deviceId, ...args }, jobs, { internal: true }), release: () => control.disconnect(client) };
}

/** Downscales an MCP screenshot. The reported size is read back so taps always map against the delivered image. */
async function resizePng(png, { width, height }) {
  const image = nativeImage.createFromBuffer(png).resize({ width, height, quality: 'best' });
  const size = image.getSize();
  if (image.isEmpty() || !size.width || !size.height) throw fault('SCREEN_UNAVAILABLE', '截图缩放失败');
  return { png: image.toPNG(), ...size };
}

async function boot() {
  if (!app.requestSingleInstanceLock()) {
    app.exit();
    return;
  }
  await app.whenReady();
  const dataDir = app.getPath('userData');
  await mkdir(dataDir, { recursive: true, mode: 0o700 });
  store = await openStore(join(dataDir, 'state.json'));
  media = await createMediaManager({
    directory: join(dataDir, 'media'),
    tools: mediaTools(app.isPackaged ? join(process.resourcesPath, '..') : join(root, '.m0/media', process.arch)),
    async pick(subtitle) {
      const { filePaths } = await dialog.showOpenDialog(window, {
        properties: subtitle ? ['openFile'] : ['openFile', 'multiSelections'],
        filters: subtitle ? [{ name: 'SRT / JSON', extensions: ['srt', 'json'] }] : [{ name: 'MP4 / MOV', extensions: ['mp4', 'mov', 'm4v'] }],
      });
      return filePaths;
    },
    replay: path => window.previewFile(path),
    hold() {
      const token = powerSaveBlocker.start('prevent-app-suspension');
      return () => powerSaveBlocker.stop(token);
    },
  }).catch(() => undefined);
  adbPath = await executable([adbFromEnv, store.read().adbPath,
    !app.isPackaged && join(root, '.m0/platform-tools/adb'),
    join(homedir(), 'Library/Android/sdk/platform-tools/adb'), '/opt/homebrew/bin/adb', '/usr/local/bin/adb', ...fromPath('adb'),
    // The installer ships Platform Tools; an existing local install wins so its ADB server version is kept.
    app.isPackaged && join(process.resourcesPath, 'platform-tools/adb')]);
  adbError = adbPath ? undefined : '未找到 ADB，请选择 Android Platform Tools 中的 adb';
  qrPairing = createQrPairing({ adbPath, changed });
  if (process.platform === 'darwin') {
    const usb = createAirplayControllers({ changed });
    airplayMacBluetooth = createMacBluetooth({
      changed, enabled: () => readAirplaySlots().length > 0,
      helperPath: join(app.isPackaged ? process.resourcesPath : join(root, '.m0'),
        'native-bluetooth', 'AgenMobiMacMouse.app'),
    });
    const adapter = id => id?.startsWith('mac:') ? airplayMacBluetooth : usb;
    airplayControllers = {
      list: () => [...airplayMacBluetooth.list(), ...usb.list()],
      token: id => adapter(id).token(id),
      version: id => adapter(id).version(id),
      status: id => adapter(id).status(id),
      refresh: () => Promise.allSettled([airplayMacBluetooth.refresh(), usb.refresh()]),
      send(id, command, token, active) {
        const control = adapter(id);
        return control.send(id, command, token ?? control.token(id), active);
      },
      close: () => Promise.allSettled([airplayMacBluetooth.close(), usb.close()]),
    };
    airplay = createAirplay({
      changed, diagnosticsPath: join(dataDir, 'airplay.log'), keyDir: join(dataDir, 'airplay-keys'),
      readSlots: readAirplaySlots, bindPhone: bindAirplayPhone, sendVideo,
      mouse: {
        status: airplayControllers.status,
        version: airplayControllers.version,
        connection: id => adapter(id).connection?.(id),
        send(controllerId, command, canSend, token) {
          const slot = readAirplaySlots().find(item => item.controllerId === controllerId);
          return airplayControllers.send(controllerId, command,
            token ?? (command === 'c' ? slot?.verifiedPeer : undefined), canSend);
        },
      },
      findReceiver: () => executable([process.env.AGENMOBI_UXPLAY, join(homedir(), '.local/bin/uxplay-p2p'),
        join(homedir(), '.local/bin/uxplay'),
        '/opt/homebrew/bin/uxplay', '/usr/local/bin/uxplay', ...fromPath('uxplay')]),
      wantsInput: () => Boolean(window && !window.isDestroyed() && window.isFocused() &&
        window.isVisible() && !window.isMinimized()),
    });
  }
  const node = await executable([process.env.AGENMOBI_NODE, process.env.npm_node_execpath, ...fromPath('node'),
    '/opt/homebrew/bin/node', '/usr/local/bin/node']);
  const rendezvous = join(dataDir, 'mcp-socket');
  const bridgePath = join(root, 'src/mcp/index.mjs');
  mcpConfig = {
    command: node || '/usr/bin/env', args: node ? [bridgePath] : ['node', bridgePath],
    env: { AGENMOBI_RENDEZVOUS: rendezvous },
  };

  registry = createRegistry({ store, adbPath, changed, transportChanged });
  if (adbPath) {
    wirelessReconnect = createWirelessReconnect({
      adbPath, devices: registry.devices, refresh: () => adbWatcher?.refresh(),
    });
  }
  iosDevices = createIosDevices({ store, devices: registry.devices, runtime, changed, transportChanged });
  sessions = createSessions({
    devices: registry.devices, adbPath, changed,
    serverPath: join(app.isPackaged ? process.resourcesPath : join(root, '.m0'), 'scrcpy-server-v3.3.3'),
    desiredProfile: device => device.id === focusedId && wantsVideo(device) ? 'detail'
      : wantsVideo(device) || device.owner || control.inGroup(device) || warming?.has(device.id) ? 'preview' : null,
    wantsVideo,
    sendVideo,
    onGeometryChanged: device => control.onGeometryChanged(device),
    onClipboard: (device, value) => clipboardSync?.onDeviceClipboard(device, value),
    onSessionReady: device => clipboardSync?.onSessionReady(device),
  });
  control = createControl({ devices: registry.devices, sessions, adbPath, changed, resizePng });
  clipboardSync = createClipboardSync({
    readClipboard: () => clipboard.readText(),
    writeClipboard: value => clipboard.writeText(value),
    getFocusedDevice: () => (focusedId ? registry.devices.get(focusedId) ?? null : null),
    setDeviceClipboard: (deviceId, value) => control.setClipboard({ deviceId, text: value }),
    isWindowActive: () => Boolean(window && !window.isDestroyed() && window.isVisible() && !window.isMinimized()),
  });
  clipboardSync.start();
  accounts = createAccounts({ store, adbPath, getDevice: control.getDevice, changed });
  simBalances = createSimBalances({ store, getAdbPath: () => adbPath, changed });
  smsBridge = createSmsBridge({ store, safeStorage, getAdbPath: () => adbPath, changed,
    writeClipboard: value => clipboard.writeText(value), onMessage: simBalances.receive });
  jobs = createJobs({ store, adbPath, withDevice: control.withDevice, onChange: changed });
  agentProviders = createAgentProviderConfig({ store, safeStorage, changed });
  publishAgent = createPublishAgent({ store, control, jobs, providers: agentProviders, image: modelImage, changed });
  workflowEvents = createWorkflowEventDelivery({ store, signingKey: process.env.AGENMOBI_CALLBACK_SIGNING_KEY });
  a2aPush = createA2aPushNotifications({ store, workflowEvents, projectTask: projectA2aTask,
    allowedOrigins: (process.env.AGENMOBI_A2A_PUSH_ALLOWED_ORIGINS ?? 'http://127.0.0.1:47381').split(',').map(origin => origin.trim()).filter(Boolean) });
  deviceAgent = createDeviceAgent({ store, providers: agentProviders, reserve: reserveDeviceAgent, describe: describeDevice, image: modelImage, changed,
    workspaceFor, removeWorkspace: runId => workspaceFor(runId).remove(),
    workflows: { list: () => agentSchedules.state().templates, find: ref => agentSchedules.findTemplate(ref), save: input => agentSchedules.saveTemplate(input) },
    queueEvent: workflowEvents.enqueue, onEventsReady: workflowEvents.kick,
    web: createWebReader({ BrowserWindow, session, nativeImage }) });
  agentSchedules = createDeviceAgentSchedules({ store, changed,
    eligible: deviceId => Boolean(registry.devices.get(deviceId)?.record.aliases || readAirplaySlots().some(slot => slot.id === deviceId)),
    start: async request => (await deviceAgent.start({ ...request, approval: agentSchedules.template(request.templateId).approval })).done });
  await jobs.init();
  await publishAgent.init();
  await deviceAgent.init();
  void workflowEvents.start();
  void a2aPush.start();
  void pruneRunFolders();
  await agentSchedules.init();
  stopRpc = await startLocalRpc({ rendezvous, request: mcpRequest, onDisconnect: control.disconnect });
  await syncWorkflowApi();

  ipcMain.handle('agenmobi:invoke', (event, name, args) => {
    if (event.sender !== window?.webContents || event.senderFrame !== window.webContents.mainFrame) throw fault('CONTROL_DENIED', '无效的桌面请求');
    if (closing && name === 'mediaSnapshot') return { available: false, rows: [] };
    if (closing) throw fault('APP_CLOSING', 'AgenMobi 正在退出');
    return invoke(name, args);
  });
  const icon = join(root, 'assets/icon/icon-512.png');
  if (process.platform === 'darwin' && !app.isPackaged) app.dock?.setIcon(icon);
  window = new BrowserWindow({
    width: 1280, height: 840, minWidth: 900, minHeight: 600, show: false,
    title: 'AgenMobi', icon, backgroundColor: nativeTheme.shouldUseDarkColors ? '#121214' : '#FAFAFA',
    ...(process.platform === 'darwin' ? { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 18, y: 20 } } : {}),
    webPreferences: { preload: join(root, 'src/preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', event => event.preventDefault());
  for (const event of ['hide', 'show', 'minimize', 'restore']) window.on(event, sessions.syncAll);
  window.on('focus', () => { void clipboardSync?.syncHostToDevice({ force: true }); });
  window.once('ready-to-show', () => window.show());
  await window.loadFile(join(root, 'dist/renderer/index.html'));

  if (adbPath) {
    const reconcile = rows => registry.update(rows).catch(error => { adbError = error.message; changed(); });
    adbWatcher = await watchDevices({
      adbPath, onChange(rows) { adbError = undefined; return reconcile(rows); },
      onError(error) { adbError = error.message; void reconcile([]); },
    });
    wirelessReconnect.start();
  }
  void iosDevices.start().catch(error => console.error('iOS discovery failed:', error.message));
  orientationTimer = setInterval(() => {
    for (const device of registry.devices.values()) {
      if (!device.cast || !(device.id === focusedId || device.owner || device.gesture || control.inGroup(device))) continue;
      void Promise.resolve().then(() => sessions.refreshGeometry(device)).catch(() => {});
    }
  }, 550);
  orientationTimer.unref();
}

async function shutdown() {
  if (closing) return;
  closing = true;
  await media?.close().catch(() => {});
  clearInterval(orientationTimer);
  clearTimeout(broadcast);
  clipboardSync?.stop();
  qrPairing?.cancel();
  simBalances?.stop();
  wirelessReconnect?.stop();
  control?.stopGroup();
  await agentSchedules?.stop();
  await deviceAgent?.stop();
  await a2aPush?.stop();
  await workflowEvents?.stop();
  await publishAgent?.stop();
  await Promise.allSettled([adbWatcher?.stop(), stopRpc?.(), workflowApi?.stop(), sessions?.stop(), iosDevices?.stop(),
    airplay?.stopAll(), airplayControllers?.close(), smsBridge?.stop()]);
}

app.on('window-all-closed', () => app.quit());
app.on('second-instance', () => { if (window && !window.isDestroyed()) window.focus(); });
app.on('before-quit', event => {
  if (closing) return;
  event.preventDefault();
  void shutdown().finally(() => app.quit());
});

void boot().catch(async error => {
  console.error(error.message);
  if (app.isReady()) dialog.showErrorBox('AgenMobi 无法启动', error.message);
  await shutdown();
  app.exit(1);
});
