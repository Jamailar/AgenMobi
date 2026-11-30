import { randomUUID } from 'node:crypto';
import { fault } from '../shared/contracts.mjs';
import { readDeviceIdentity } from './adb.mjs';

function strongId(identity) {
  return identity?.fingerprint || null;
}

export function runtime(record) {
  return {
    id: record.id, record, platform: record.platform === 'ios' ? 'ios' : 'android', row: null, status: 'offline', epoch: 0,
    rotation: null, geometryRevision: 0, writeRevision: 0, permissionRevision: 0,
    owner: null, humanAt: 0, aiIdleTimer: null, snapshot: null, tail: Promise.resolve(), queued: 0,
    mirror: 'idle', cast: null, gesture: null, busy: false, takingOver: false,
  };
}

export function createRegistry({ store, adbPath, changed, transportChanged }) {
  const devices = new Map(store.read().devices.map(record => [record.id, runtime(record)]));
  const identities = new Map();
  const discovered = new Map();
  let wanted = [];
  let generation = 0;
  let tail = Promise.resolve();

  function applyTransport(device, row, status) {
    const previous = device.row;
    if (previous?.serial !== row?.serial || previous?.transportId !== row?.transportId ||
        device.status !== status) {
      device.row = row;
      device.status = status;
      device.epoch++;
      transportChanged(device);
    } else device.row = row;
  }

  function makeRecord(row, identity) {
    return {
      id: randomUUID(), name: identity?.model || row.model || 'Android',
      manufacturer: identity?.manufacturer || '', model: identity?.model || row.model || '',
      androidVersion: identity?.androidVersion || '', strongId: strongId(identity),
      aliases: [{ serial: row.serial, connectionType: row.connectionType }],
    };
  }

  function candidates(records, row, identity) {
    const confirmed = records.find(record => record.id === identity?.confirmedId);
    if (confirmed) return { record: confirmed };
    const strong = strongId(identity);
    const sameStrong = strong && records.filter(record => record.strongId === strong);
    if (sameStrong?.length === 1) return { record: sameStrong[0] };
    if (sameStrong?.length > 1) return { ambiguous: true };
    const sameAlias = records.filter(record => record.aliases.some(alias => alias.serial === row.serial));
    if (row.connectionType === 'usb' && sameAlias.length === 1 &&
        (!strong || !sameAlias[0].strongId || sameAlias[0].strongId === strong)) return { record: sameAlias[0] };
    const plausible = records.some(record =>
      (!strong || !record.strongId) && (!row.model || !record.model || row.model === record.model || identity?.model === record.model));
    return { ambiguous: sameAlias.length > 0 || plausible };
  }

  async function reconcile(rows, revision) {
    const activeKeys = new Set(rows.map(row => row.serial + '/' + row.transportId));
    for (const key of identities.keys()) if (!activeKeys.has(key)) identities.delete(key);
    for (const row of rows) {
      if (!['device', 'online'].includes(row.state) || row.transportId == null) continue;
      const key = row.serial + '/' + row.transportId;
      if (identities.has(key)) continue;
      const identity = await readDeviceIdentity({ transportId: row.transportId, adbPath }).catch(() => null);
      if (identity) identities.set(key, identity);
      if (revision !== generation) return;
    }
    if (revision !== generation) return;
    // iPhones are tracked by ios/devices.mjs; ADB rows must never claim or reset them.
    const records = store.read().devices.filter(record => record.platform !== 'ios');
    const updates = new Map();
    const selected = new Map();
    const pendingKeys = new Set();
    for (const row of rows) {
      const online = ['device', 'online'].includes(row.state) && row.transportId != null;
      const identity = identities.get(row.serial + '/' + row.transportId);
      let { record, ambiguous } = candidates(records, row, identity);
      if (!online && row.connectionType !== 'usb') record = undefined;
      if (!record && online && !ambiguous && identity) {
        record = makeRecord(row, identity);
        records.push(record);
        updates.set(record.id, record);
      }
      if (!record) {
        const pendingKey = row.serial;
        pendingKeys.add(pendingKey);
        const entry = discovered.get(pendingKey) || runtime({ id: randomUUID(), name: row.model || row.serial, model: row.model || '' });
        entry.identity = identity;
        discovered.set(pendingKey, entry);
        devices.set(entry.id, entry);
        applyTransport(entry, row, online ? 'pending' : row.state === 'unauthorized' ? 'unauthorized' : 'offline');
        continue;
      }
      if (online && !record.aliases.some(alias => alias.serial === row.serial)) {
        record = { ...record, aliases: [...record.aliases, { serial: row.serial, connectionType: row.connectionType }] };
        updates.set(record.id, record);
        records.splice(records.findIndex(item => item.id === record.id), 1, record);
      }
      const current = selected.get(record.id);
      const wasActive = devices.get(record.id)?.row?.transportId === row.transportId;
      if (!current || online && (!current.online || wasActive)) selected.set(record.id, { row, online });
    }
    if (updates.size) {
      await store.update(draft => {
        for (const record of updates.values()) {
          const index = draft.devices.findIndex(item => item.id === record.id);
          if (index === -1) draft.devices.push(record);
          else {
            const previous = draft.devices[index];
            // Keep what the person edited since this reconcile started: name and per-device data.
            draft.devices[index] = { ...record, name: previous.name, sims: previous.sims,
              installedPlatforms: previous.installedPlatforms, scannedAt: previous.scannedAt, smsPairing: previous.smsPairing,
              note: previous.note, context: previous.context, contextUpdatedAt: previous.contextUpdatedAt };
          }
        }
      });
    }
    for (const record of store.read().devices) {
      if (record.platform === 'ios') continue;
      const device = devices.get(record.id) || runtime(record);
      device.record = record;
      devices.set(record.id, device);
      const candidate = selected.get(record.id);
      applyTransport(device, candidate?.row || null,
        candidate?.online ? 'online' : candidate?.row.state === 'unauthorized' ? 'unauthorized' : 'offline');
    }
    for (const [serial, device] of discovered) {
      if (pendingKeys.has(serial)) continue;
      applyTransport(device, null, 'offline');
      devices.delete(device.id);
      discovered.delete(serial);
    }
    changed();
  }

  function update(rows) {
    wanted = rows;
    const revision = ++generation;
    const result = tail.then(() => revision === generation && reconcile(rows, revision));
    tail = result.catch(() => {});
    return result;
  }

  async function link(deviceId, existingId) {
    const device = devices.get(deviceId);
    if (device?.status !== 'pending' || !device.row) throw fault('DEVICE_OFFLINE', '待确认设备已经离线');
    const row = device.row;
    await store.update(draft => {
      if (existingId === null) draft.devices.push(makeRecord(row, device.identity));
      else {
        const record = draft.devices.find(item => item.id === existingId);
        if (!record || record.platform === 'ios') throw fault('DEVICE_NOT_FOUND', '设备不存在');
        if (record.strongId && strongId(device.identity) && record.strongId !== strongId(device.identity)) {
          throw fault('IDENTITY_MISMATCH', '两台设备的硬件标识不同');
        }
        record.strongId ||= strongId(device.identity);
        record.aliases = [...record.aliases.filter(alias => alias.serial !== row.serial), {
          serial: row.serial, connectionType: row.connectionType,
        }];
      }
    });
    // User confirmation applies to this transport. Future sessions still need identity evidence.
    const confirmed = store.read().devices.find(record => record.id === existingId) || store.read().devices.at(-1);
    identities.set(row.serial + '/' + row.transportId, { ...device.identity, confirmedId: confirmed.id });
    await update(wanted);
  }

  async function forget(deviceId) {
    const device = devices.get(deviceId);
    if (!device) throw fault('DEVICE_NOT_FOUND', '设备不存在');
    if (device.status !== 'offline' || device.row) throw fault('DEVICE_BUSY', '只能移除离线设备');
    await store.update(draft => {
      draft.devices = draft.devices.filter(record => record.id !== deviceId);
      for (const group of draft.groups) group.deviceIds = group.deviceIds.filter(id => id !== deviceId);
      draft.groups = draft.groups.filter(group => group.deviceIds.length);
      // Accounts outlive the phone they were on; they stay listed, unbound, until moved to another device.
      for (const account of draft.accounts ?? []) if (account.deviceId === deviceId) { account.deviceId = null; account.simSlot = null; }
    });
    devices.delete(deviceId);
    changed();
  }

  return { devices, update, link, forget };
}
