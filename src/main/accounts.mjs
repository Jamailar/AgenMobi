import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { accountPlatformId, customPlatformId, fault, id } from '../shared/contracts.mjs';
import { platformForAccountType, platformIds, platformOf, platforms } from '../shared/platforms.mjs';
import { readDeviceProfile } from './adb.mjs';

/*
 * Per-device data: which SIM cards sit in which slot, and which platform accounts are signed in on it.
 * Accounts are their own records (store.accounts) because posting is done per account, not per device;
 * each one points at the device it lives on. Removing a device keeps its accounts, unbound, so nothing is lost.
 */

const shortText = max => z.string().trim().max(max);
export const contextText = z.string().max(32_000);
const normalizeContext = value => (typeof value === 'string' && value.trim() ? value : '');
export const slot = z.number().int().min(1).max(4);
export const platform = z.enum(platformIds);
export const accountPlatformInput = {
  id: customPlatformId.optional(),
  name: z.string().trim().min(1).max(40),
  icon: z.string().max(128 * 1024).regex(/^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/).optional(),
};

export const accountInput = {
  id: id.optional(),
  platform: accountPlatformId,
  handle: z.string().trim().min(1).max(120),
  name: shortText(60).optional(),
  deviceId: id.nullable(),
  simSlot: slot.nullable().optional(),
  note: shortText(200).optional(),
  context: contextText.optional(),
};

export const accountPatchInput = {
  platform: accountPlatformId.optional(),
  handle: z.string().trim().min(1).max(120).optional(),
  name: shortText(60).optional(),
  deviceId: id.nullable().optional(),
  simSlot: slot.nullable().optional(),
  note: shortText(200).optional(),
  context: contextText.optional(),
};

export const deviceContextInput = {
  deviceId: id,
  note: shortText(200).optional(),
  context: contextText.optional(),
};

export const simInput = z.object({
  slot, carrier: shortText(40), number: shortText(32), note: shortText(60),
}).strict();

export function createAccounts({ store, adbPath, getDevice, changed }) {
  const all = () => store.read().accounts ?? [];

  function findDeviceRecord(data, deviceId) {
    return data.devices.find(record => record.id === deviceId)
      ?? (data.airplaySlots ?? []).find(slotRecord => slotRecord.id === deviceId);
  }

  function view() {
    return all().map(account => ({
      ...account,
      context: account.context || '',
      updatedAt: account.updatedAt ?? null,
    }));
  }

  function deviceExists(deviceId) {
    return Boolean(findDeviceRecord(store.read(), deviceId));
  }

  async function save(input, checkDevice) {
    if (input.deviceId !== null && !deviceExists(input.deviceId)) throw fault('DEVICE_NOT_FOUND', '请先登记设备');
    const accountId = input.id || randomUUID();
    const now = new Date().toISOString();
    await store.update(draft => {
      checkDevice?.(input.deviceId);
      if (!platformIds.includes(input.platform) && !draft.customPlatforms?.some(item => item.id === input.platform)) {
        throw fault('INVALID_ARGUMENT', '请先创建应用列');
      }
      draft.accounts ??= [];
      const index = draft.accounts.findIndex(item => item.id === accountId);
      if (input.id && index === -1) throw fault('NOT_FOUND', '账号不存在');
      const duplicate = draft.accounts.find(item => item.id !== accountId && item.platform === input.platform &&
        item.handle.toLowerCase() === input.handle.toLowerCase() && item.deviceId === input.deviceId);
      if (duplicate) throw fault('DUPLICATE', '这台设备上已经登记过这个账号');
      const previous = index === -1 ? null : draft.accounts[index];
      const account = {
        id: accountId, platform: input.platform, handle: input.handle, name: input.name || '',
        deviceId: input.deviceId, simSlot: input.deviceId ? (input.simSlot ?? null) : null, note: input.note || '',
        context: input.context !== undefined ? normalizeContext(input.context) : (previous?.context ?? ''),
        source: previous?.source ?? 'manual', createdAt: previous?.createdAt ?? now,
        updatedAt: now,
      };
      if (index === -1) draft.accounts.push(account);
      else draft.accounts[index] = account;
    });
    changed();
    return { accountId };
  }

  async function patch(accountId, input, checkDevice) {
    if (input.deviceId !== undefined && input.deviceId !== null && !deviceExists(input.deviceId)) {
      throw fault('DEVICE_NOT_FOUND', '请先登记设备');
    }
    const now = new Date().toISOString();
    await store.update(draft => {
      draft.accounts ??= [];
      const index = draft.accounts.findIndex(item => item.id === accountId);
      if (index === -1) throw fault('NOT_FOUND', '账号不存在');
      const previous = draft.accounts[index];
      checkDevice?.(previous.deviceId);
      const nextPlatform = input.platform ?? previous.platform;
      if (!platformIds.includes(nextPlatform) && !draft.customPlatforms?.some(item => item.id === nextPlatform)) {
        throw fault('INVALID_ARGUMENT', '请先创建应用列');
      }
      const nextHandle = input.handle ?? previous.handle;
      const nextDeviceId = input.deviceId !== undefined ? input.deviceId : previous.deviceId;
      checkDevice?.(nextDeviceId);
      const duplicate = draft.accounts.find(item => item.id !== accountId && item.platform === nextPlatform &&
        item.handle.toLowerCase() === nextHandle.toLowerCase() && item.deviceId === nextDeviceId);
      if (duplicate) throw fault('DUPLICATE', '这台设备上已经登记过这个账号');
      const deviceChanged = nextDeviceId !== previous.deviceId;
      const nextSimSlot = !nextDeviceId ? null
        : input.simSlot !== undefined ? input.simSlot
        : deviceChanged ? null : (previous.simSlot ?? null);
      draft.accounts[index] = {
        ...previous,
        platform: nextPlatform,
        handle: nextHandle,
        name: input.name !== undefined ? input.name : (previous.name || ''),
        deviceId: nextDeviceId,
        simSlot: nextSimSlot,
        note: input.note !== undefined ? input.note : (previous.note || ''),
        context: input.context !== undefined ? normalizeContext(input.context) : (previous.context || ''),
        updatedAt: now,
      };
    });
    changed();
    return { accountId, account: getForMcp(accountId) };
  }

  async function savePlatform(input) {
    const platformId = input.id ?? `custom-${randomUUID()}`;
    await store.update(draft => {
      draft.customPlatforms ??= [];
      const existing = draft.customPlatforms.find(item => item.id === platformId);
      if (input.id && !existing) throw fault('NOT_FOUND', '应用列不存在');
      const duplicate = [...platforms, ...draft.customPlatforms].some(item =>
        item.id !== platformId && item.name.toLowerCase() === input.name.toLowerCase());
      if (duplicate) throw fault('DUPLICATE', '已有同名应用列');
      const entry = { id: platformId, name: input.name, icon: input.icon, packageName: existing?.packageName ?? null, accountTypes: [] };
      if (existing) Object.assign(existing, entry);
      else draft.customPlatforms.push(entry);
    });
    changed();
    return { platformId };
  }

  async function remove(accountId, { strict = false, checkDevice } = {}) {
    let removed = false;
    await store.update(draft => {
      const current = draft.accounts ?? [];
      checkDevice?.(current.find(item => item.id === accountId)?.deviceId);
      const next = current.filter(item => item.id !== accountId);
      if (strict && next.length === current.length) throw fault('NOT_FOUND', '账号不存在');
      removed = next.length !== current.length;
      draft.accounts = next;
    });
    changed();
    return { deleted: removed, accountId };
  }

  async function saveDeviceContext({ deviceId, note, context }, checkDevice) {
    const now = new Date().toISOString();
    await store.update(draft => {
      checkDevice?.(deviceId);
      const record = findDeviceRecord(draft, deviceId);
      if (!record) throw fault('DEVICE_NOT_FOUND', '设备不存在');
      if (note !== undefined) record.note = note;
      if (context !== undefined) record.context = normalizeContext(context);
      record.contextUpdatedAt = now;
    });
    syncRuntime(deviceId);
    changed();
    return deviceContextForMcp(deviceId);
  }

  async function saveSims(deviceId, sims, checkDevice) {
    if (!deviceExists(deviceId)) throw fault('DEVICE_NOT_FOUND', '请先登记设备');
    const slots = new Set(sims.map(sim => sim.slot));
    if (slots.size !== sims.length) throw fault('INVALID_ARGUMENT', '卡槽不能重复');
    await store.update(draft => {
      checkDevice?.(deviceId);
      const record = draft.devices.find(item => item.id === deviceId);
      record.sims = [...sims].sort((a, b) => a.slot - b.slot);
      // An account cannot stay tied to a slot that no longer holds a card.
      for (const account of draft.accounts ?? []) {
        if (account.deviceId === deviceId && account.simSlot && !slots.has(account.simSlot)) account.simSlot = null;
      }
    });
    syncRuntime(deviceId);
    changed();
  }

  /** Read SIM slots, AccountManager accounts and installed platform apps from the phone and merge them in. */
  async function scan(deviceId) {
    const device = getDevice(deviceId);
    if (device.platform === 'ios') throw fault('UNSUPPORTED', 'iPhone 的账号和 SIM 卡需要手动登记');
    if (!adbPath) throw fault('ADB_UNAVAILABLE', '请先选择 Android Platform Tools 中的 adb');
    if (!device.record.aliases) throw fault('DEVICE_NOT_FOUND', '请先登记设备');
    if (device.status !== 'online' || !device.row) throw fault('DEVICE_OFFLINE', '设备不在线');
    const epoch = device.epoch;
    const profile = await readDeviceProfile({ adbPath, transportId: device.row.transportId });
    const installed = new Set(profile.packages);
    const installedPlatforms = platforms.filter(item => item.packageName && installed.has(item.packageName)).map(item => item.id);
    let addedSims = 0;
    let addedNumbers = 0;
    let addedAccounts = 0;
    await store.update(draft => {
      if (device.epoch !== epoch) throw fault('DEVICE_OFFLINE', '设备连接已变化，请重新读取');
      draft.accounts ??= [];
      const record = draft.devices.find(item => item.id === deviceId);
      if (!record) throw fault('DEVICE_NOT_FOUND', '设备不存在');
      const sims = [...(record.sims ?? [])];
      for (const found of profile.sims) {
        const existing = sims.find(sim => sim.slot === found.slot);
        if (found.number && !existing?.number) addedNumbers++;
        if (existing) {
          existing.carrier ||= found.carrier;
          existing.number ||= found.number;
          continue;
        }
        sims.push({ slot: found.slot, carrier: found.carrier, number: found.number, note: '' });
        addedSims++;
      }
      record.sims = sims.sort((a, b) => a.slot - b.slot);
      record.installedPlatforms = installedPlatforms;
      record.scannedAt = new Date().toISOString();
      for (const found of profile.accounts) {
        const platformId = platformForAccountType(found.type);
        if (!platformId || !found.name) continue;
        const label = found.name.replace(/\s*(?:账号|帐号|账户)$/, '').toLowerCase();
        if (label === platformOf(platformId).name.toLowerCase() || label === found.type.toLowerCase()) continue;
        const handle = found.name.slice(0, 120);
        const known = draft.accounts.some(item => item.deviceId === deviceId && item.platform === platformId &&
          item.handle.toLowerCase() === handle.toLowerCase());
        if (known) continue;
        draft.accounts.push({
          id: randomUUID(), platform: platformId, handle, name: '', deviceId, simSlot: null, note: '',
          source: 'detected', createdAt: new Date().toISOString(),
        });
        addedAccounts++;
      }
    });
    syncRuntime(deviceId);
    changed();
    return { sims: addedSims, numbers: addedNumbers, accounts: addedAccounts, installed: installedPlatforms.length };
  }

  function syncRuntime(deviceId) {
    try { getDevice(deviceId).record = store.read().devices.find(item => item.id === deviceId); } catch {}
  }

  function projectAccount(account, { includeContext = false, includeCreatedAt = false } = {}) {
    let device = null;
    if (account.deviceId) try { device = getDevice(account.deviceId); } catch {}
    const airplay = !device && account.deviceId
      ? (store.read().airplaySlots ?? []).find(item => item.id === account.deviceId)
      : null;
    const meta = platformOf(account.platform, store.read().customPlatforms);
    const sim = account.simSlot && device?.record.sims?.find(item => item.slot === account.simSlot);
    return {
      accountId: account.id, platform: account.platform, platformName: meta.name, handle: account.handle,
      name: account.name || undefined, deviceId: account.deviceId,
      deviceName: device?.record.name ?? airplay?.name ?? null,
      deviceStatus: device?.status ?? null, packageName: device?.platform === 'ios' || airplay ? null : meta.packageName,
      sim: sim ? { slot: sim.slot, carrier: sim.carrier || undefined, number: sim.number || undefined } : undefined,
      note: account.note || undefined,
      hasContext: Boolean(account.context),
      ...(includeContext ? { context: account.context || '' } : {}),
      ...(account.updatedAt ? { updatedAt: account.updatedAt } : {}),
      ...(includeCreatedAt ? { createdAt: account.createdAt } : {}),
    };
  }

  /** Read view for MCP / HTTP clients: the agent picks an account, reads its context, then acts on its deviceId. */
  function forMcp({ platform: platformId, deviceId, query, includeContext = false } = {}) {
    const term = typeof query === 'string' ? query.trim().toLowerCase() : '';
    const customPlatforms = store.read().customPlatforms;
    return all()
      .filter(account => (!platformId || account.platform === platformId) && (!deviceId || account.deviceId === deviceId))
      .map(account => projectAccount(account, { includeContext }))
      .filter(item => {
        if (!term) return true;
        const account = all().find(entry => entry.id === item.accountId);
        const meta = platformOf(item.platform, customPlatforms);
        return [item.handle, item.name, item.note, account?.context, meta.name, item.deviceName]
          .some(value => typeof value === 'string' && value.toLowerCase().includes(term));
      });
  }

  function getForMcp(accountId) {
    const account = all().find(item => item.id === accountId);
    if (!account) throw fault('NOT_FOUND', '账号不存在');
    return projectAccount(account, { includeContext: true, includeCreatedAt: true });
  }

  function deviceContextForMcp(deviceId) {
    const data = store.read();
    const deviceRecord = data.devices.find(item => item.id === deviceId);
    const airplayRecord = !deviceRecord ? (data.airplaySlots ?? []).find(item => item.id === deviceId) : null;
    const record = deviceRecord ?? airplayRecord;
    if (!record) throw fault('DEVICE_NOT_FOUND', '设备不存在');
    let runtime = null;
    try { runtime = getDevice(deviceId); } catch {}
    return {
      deviceId,
      name: record.name,
      platform: airplayRecord || record.platform === 'ios' ? 'ios' : 'android',
      status: runtime?.status ?? (airplayRecord ? null : 'offline'),
      note: record.note || '',
      context: record.context || '',
      contextUpdatedAt: record.contextUpdatedAt ?? null,
      sims: (record.sims ?? []).map(sim => ({ slot: sim.slot, carrier: sim.carrier || undefined, number: sim.number || undefined, note: sim.note || undefined })),
      accounts: forMcp({ deviceId, includeContext: true }),
    };
  }

  function listPlatformsForMcp() {
    const custom = store.read().customPlatforms ?? [];
    return [...platforms, ...custom].map(item => ({
      id: item.id,
      name: item.name,
      packageName: item.packageName ?? null,
      custom: item.id.startsWith('custom-'),
    }));
  }

  return {
    view, save, patch, savePlatform, remove, saveDeviceContext, saveSims, scan,
    forMcp, getForMcp, deviceContextForMcp, listPlatformsForMcp,
  };
}
