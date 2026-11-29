// The coordinator treats an iPhone like any other phone, but routes screenshots, app
// launches and app lists through its iOS bridge and never runs ADB screen checks on it.
import assert from 'node:assert/strict';
import test from 'node:test';
import { createControl } from '../src/main/control.mjs';

function fixture() {
  const logs = new Map();
  const bridge = [];
  const screenChecks = [];
  const spec = [
    ['android', { width: 1080, height: 2400 }, 'android'],
    ['iphone', { width: 1179, height: 2556 }, 'ios'],
  ];
  const devices = new Map(spec.map(([id, size, platform], index) => {
    const events = [];
    logs.set(id, events);
    const session = Object.fromEntries(['pointer', 'tap', 'pressKey', 'paste', 'scroll'].map(method => [method,
      async value => { events.push({ method, value }); return { status: 'sent' }; }]));
    const ios = platform === 'ios' ? {
      async screenshot() { bridge.push('screenshot'); return { png: Buffer.from('iphone-png'), width: 1179, height: 2556 }; },
      async launchApp(bundleId) { bridge.push('launch:' + bundleId); return { bundleId, requested: true }; },
      async listApps() { bridge.push('apps'); return [{ bundleId: 'com.example.my-app', name: 'My App', userApp: true }]; },
    } : undefined;
    return [id, {
      id, platform, record: { name: id, platform, osVersion: platform === 'ios' ? '27.0' : '', aliases: [{ serial: id }] },
      row: { serial: id, transportId: index + 1, ...(ios ? { platform, ios } : {}) }, status: 'online', epoch: 1,
      size, rotation: 0, geometryRevision: 1, writeRevision: 0, permissionRevision: 0,
      humanAt: 0, owner: null, snapshot: null, tail: Promise.resolve(), queued: 0,
      cast: { session }, gesture: null, busy: false, takingOver: false,
    }];
  }));
  const sessions = {
    sync() {},
    async waitForCast(device, check) { check?.(); return device.cast; },
    async refreshGeometry(device) { return { ...device.size, rotation: device.rotation, revision: device.geometryRevision }; },
  };
  const control = createControl({
    devices, sessions, changed() {},
    screenReady: async ({ transportId, check }) => { screenChecks.push(transportId); check(); return false; },
    capture: async () => { throw new Error('ADB capture must not run for an iPhone'); },
    listApps: async () => { throw new Error('ADB app list must not run for an iPhone'); },
  });
  const drain = () => Promise.all([...devices.values()].map(device => device.tail));
  return { control, devices, logs, bridge, screenChecks, drain };
}

test('MCP drives an iPhone through its bridge', async () => {
  const { control, logs, bridge, screenChecks, drain } = fixture();
  const client = { destroyed: false };
  const listed = (await control.mcp(client, 'list_devices', {})).devices;
  const iphone = listed.find(item => item.deviceId === 'iphone');
  assert.equal(iphone.platform, 'ios');
  assert.equal(iphone.osVersion, '27.0');
  assert.equal(listed.find(item => item.deviceId === 'android').platform, 'android');

  const screen = await control.mcp(client, 'get_screen', { deviceId: 'iphone', maxSize: 4096 });
  assert.deepEqual({ width: screen.width, height: screen.height }, { width: 1179, height: 2556 });
  assert.equal(Buffer.from(screen.pngBase64, 'base64').toString(), 'iphone-png');
  await control.mcp(client, 'tap', { deviceId: 'iphone', snapshotId: screen.snapshotId, x: 589, y: 1278 });
  assert.deepEqual(logs.get('iphone').at(-1), { method: 'tap', value: { x: 589, y: 1278 } });

  await control.mcp(client, 'press_key', { deviceId: 'iphone', key: 'BACK' });
  await control.mcp(client, 'type_text', { deviceId: 'iphone', text: '你好' });
  assert.deepEqual(logs.get('iphone').slice(-2).map(entry => entry.value), ['BACK', '你好']);

  const launched = await control.mcp(client, 'launch_app', { deviceId: 'iphone', packageName: 'com.example.my-app' });
  assert.deepEqual(launched, { deviceId: 'iphone', packageName: 'com.example.my-app', requested: true });
  const apps = await control.mcp(client, 'list_apps', { deviceId: 'iphone' });
  assert.deepEqual(apps.apps, [{ packageName: 'com.example.my-app', name: 'My App', userApp: true }]);

  assert.deepEqual(bridge, ['screenshot', 'launch:com.example.my-app', 'apps']);
  assert.deepEqual(screenChecks, [], 'no ADB screen check runs for an iPhone');
  assert.deepEqual(logs.get('android'), []);
  await drain();
});

test('a mixed Android and iPhone group mirrors the leader gesture by ratio', async () => {
  const { control, devices, logs, drain } = fixture();
  await control.startGroup({ groupId: 'mixed', leaderId: 'android', memberIds: ['android', 'iphone'] });
  const leader = devices.get('android');
  const input = (action, x, y) => ({ deviceId: 'android', action, x, y, ...leader.size, rotation: 0, revision: leader.geometryRevision });
  await control.pointer(input('down', 540, 1200));
  await control.pointer(input('move', 540, 600));
  await control.pointer(input('up', 540, 600));
  await drain();
  const follow = logs.get('iphone').filter(entry => entry.method === 'pointer').map(entry => entry.value);
  assert.deepEqual(follow.map(point => point.action), ['down', 'move', 'up']);
  assert.deepEqual(follow[0], { action: 'down', x: 590, y: 1278 });
  assert.deepEqual(follow[1], { action: 'move', x: 590, y: 639 });
  control.stopGroup();
});
