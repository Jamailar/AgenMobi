import assert from 'node:assert/strict';
import test from 'node:test';
import { createAccounts } from '../src/main/accounts.mjs';
import { createRegistry } from '../src/main/registry.mjs';
import { createWorkflowApi, hashToken } from '../src/main/workflow-api.mjs';

function memoryStore(initial) {
  let current = structuredClone(initial);
  let writes = Promise.resolve();
  return {
    read: () => current,
    update(mutate) {
      const write = writes.then(() => {
        const draft = structuredClone(current);
        const result = mutate(draft);
        current = draft;
        return result;
      });
      writes = write.catch(() => {});
      return write;
    },
  };
}

test('accounts and device contexts support full CRUD, partial patches, AirPlay devices, and query filtering', async () => {
  const store = memoryStore({
    devices: [
      { id: 'dev-1', name: 'Pixel 8', platform: 'android', aliases: [{ serial: 'ser-1' }], sims: [{ slot: 1, carrier: 'CMCC', number: '13800138000', note: '' }] },
    ],
    airplaySlots: [
      { id: 'airplay-1', name: 'Studio iPhone' },
    ],
    accounts: [],
    customPlatforms: [],
  });
  const runtimeDevices = new Map([
    ['dev-1', { id: 'dev-1', platform: 'android', status: 'online', record: store.read().devices[0] }],
  ]);
  const getDevice = id => {
    const dev = runtimeDevices.get(id);
    if (!dev) throw Object.assign(new Error('missing'), { code: 'DEVICE_NOT_FOUND' });
    return dev;
  };
  let changes = 0;
  const accounts = createAccounts({ store, adbPath: null, getDevice, changed: () => { changes++; } });

  // Create account with full Markdown context
  const { accountId } = await accounts.save({
    platform: 'xiaohongshu',
    handle: 'creator_01',
    name: '小美评测',
    deviceId: 'dev-1',
    simSlot: 1,
    note: 'AI 效率工具',
    context: '# 内容方向\n每天分享实用 Mac 工具\n# 规范\n不要带竞品链接',
  });
  assert.ok(accountId);
  assert.equal(changes, 1);

  // Saving without context field preserves existing context
  await accounts.save({
    id: accountId,
    platform: 'xiaohongshu',
    handle: 'creator_01',
    name: '小美评测V2',
    deviceId: 'dev-1',
    simSlot: 1,
    note: 'AI 效率工具主力',
  });
  const afterSave = accounts.getForMcp(accountId);
  assert.equal(afterSave.name, '小美评测V2');
  assert.match(afterSave.context, /不要带竞品链接/);

  // Partial patch updates only specified fields
  const patched = await accounts.patch(accountId, { note: '更新后的分工摘要' });
  assert.equal(patched.account.note, '更新后的分工摘要');
  assert.equal(patched.account.handle, 'creator_01');
  assert.match(patched.account.context, /每天分享实用 Mac 工具/);

  // Binding to an AirPlay iPhone clears simSlot and resolves deviceName
  const moved = await accounts.patch(accountId, { deviceId: 'airplay-1' });
  assert.equal(moved.account.deviceId, 'airplay-1');
  assert.equal(moved.account.deviceName, 'Studio iPhone');
  assert.equal(moved.account.sim, undefined);

  // Query filtering searches context & note & deviceName
  assert.equal(accounts.forMcp({ query: '竞品链接' }).length, 1);
  assert.equal(accounts.forMcp({ query: 'Studio iPhone' }).length, 1);
  assert.equal(accounts.forMcp({ query: '不存在的词' }).length, 0);
  assert.equal(accounts.forMcp({ includeContext: true })[0].context, afterSave.context);

  // Device context CRUD works for both Android and AirPlay iPhones
  const devCtx = await accounts.saveDeviceContext({
    deviceId: 'dev-1',
    note: '主力内容发布机',
    context: '## 环境\n已连接稳定 Wi-Fi',
  });
  assert.equal(devCtx.note, '主力内容发布机');
  assert.equal(devCtx.context, '## 环境\n已连接稳定 Wi-Fi');
  assert.equal(runtimeDevices.get('dev-1').record.note, '主力内容发布机');

  const airplayCtx = await accounts.saveDeviceContext({
    deviceId: 'airplay-1',
    note: 'iPhone 测试机',
    context: '只做图文发布',
  });
  assert.equal(airplayCtx.platform, 'ios');
  assert.equal(airplayCtx.accounts.length, 1);

  // Strict delete throws NOT_FOUND when missing
  const del = await accounts.remove(accountId, { strict: true });
  assert.equal(del.deleted, true);
  await assert.rejects(accounts.remove(accountId, { strict: true }), err => err.code === 'NOT_FOUND');
});

test('registry reconcile preserves device note, context, and contextUpdatedAt', async () => {
  const store = memoryStore({
    devices: [{
      id: 'd1', name: 'My Phone', model: 'Pixel', strongId: 'fp-1',
      aliases: [{ serial: 'old-ser', connectionType: 'usb' }],
      note: '矩阵主力机', context: '# 规划\n每日两更', contextUpdatedAt: '2026-11-30T00:00:00.000Z',
    }],
    groups: [], jobs: [], accounts: [],
  });
  const registry = createRegistry({ store, adbPath: null, changed: () => {}, transportChanged: () => {} });
  // Trigger reconcile with an offline USB row that adds no alias, and verify stored fields remain intact
  await registry.update([{ serial: 'old-ser', state: 'offline', connectionType: 'usb', transportId: null, model: 'Pixel' }]);
  const stored = store.read().devices[0];
  assert.equal(stored.note, '矩阵主力机');
  assert.equal(stored.context, '# 规划\n每日两更');
  assert.equal(stored.contextUpdatedAt, '2026-11-30T00:00:00.000Z');
});

test('local HTTP API exposes /v1/platforms, /v1/devices/:id/context, and /v1/accounts CRUD', async t => {
  const token = 'secret-context-token';
  const store = memoryStore({
    devices: [{ id: 'd1', name: 'Phone A', platform: 'android', aliases: [{ serial: 's1' }], sims: [] }],
    airplaySlots: [],
    accounts: [],
    customPlatforms: [],
  });
  const runtimeDevices = new Map([['d1', { id: 'd1', platform: 'android', status: 'online', record: store.read().devices[0] }]]);
  const accounts = createAccounts({ store, adbPath: null, getDevice: id => runtimeDevices.get(id), changed: () => {} });

  const api = createWorkflowApi({
    port: 0,
    tokenHash: () => hashToken(token),
    handlers: {
      listPlatforms: () => accounts.listPlatformsForMcp(),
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
    },
  });
  await api.start();
  t.after(() => api.stop());

  const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
  const pfRes = await fetch(`${api.url}/v1/platforms`, { headers });
  assert.equal(pfRes.status, 200);
  const pfBody = await pfRes.json();
  assert.ok(pfBody.platforms.some(item => item.id === 'xiaohongshu'));

  const patchDev = await fetch(`${api.url}/v1/devices/d1/context`, {
    method: 'PATCH', headers,
    body: JSON.stringify({ note: '出海号手机', context: '只发英文视频' }),
  });
  assert.equal(patchDev.status, 200);
  assert.equal((await patchDev.json()).note, '出海号手机');

  const createRes = await fetch(`${api.url}/v1/accounts`, {
    method: 'POST', headers,
    body: JSON.stringify({ platform: 'youtube', handle: '@agenmobi', deviceId: 'd1', note: '英文频道', context: '每周三更新演示' }),
  });
  assert.equal(createRes.status, 201);
  const created = await createRes.json();
  assert.equal(created.account.handle, '@agenmobi');

  const dupRes = await fetch(`${api.url}/v1/accounts`, {
    method: 'POST', headers,
    body: JSON.stringify({ platform: 'youtube', handle: '@agenmobi', deviceId: 'd1' }),
  });
  assert.equal(dupRes.status, 409);

  const listRes = await fetch(`${api.url}/v1/accounts?query=${encodeURIComponent('英文')}&includeContext=true`, { headers });
  assert.equal(listRes.status, 200);
  const listed = await listRes.json();
  assert.equal(listed.accounts.length, 1);
  assert.equal(listed.accounts[0].context, '每周三更新演示');

  const patchAcc = await fetch(`${api.url}/v1/accounts/${created.accountId}`, {
    method: 'PATCH', headers,
    body: JSON.stringify({ context: '每周三、周六更新' }),
  });
  assert.equal(patchAcc.status, 200);
  assert.equal((await patchAcc.json()).account.context, '每周三、周六更新');

  const delAcc = await fetch(`${api.url}/v1/accounts/${created.accountId}`, { method: 'DELETE', headers });
  assert.equal(delAcc.status, 200);

  const getMissing = await fetch(`${api.url}/v1/accounts/${created.accountId}`, { headers });
  assert.equal(getMissing.status, 404);
});
