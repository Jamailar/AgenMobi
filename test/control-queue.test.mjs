import assert from 'node:assert/strict';
import test from 'node:test';
import { createControl } from '../src/main/control.mjs';

function makeFixture() {
  const session = Object.fromEntries(['pointer', 'tap', 'pressKey', 'paste', 'scroll'].map(method => [method, async () => ({ status: 'sent' })]));
  const devices = new Map([['phone1', {
    id: 'phone1', platform: 'android',
    record: { name: 'Phone 1', platform: 'android', aliases: [{ serial: 's1' }] },
    row: { serial: 's1', transportId: 1 }, status: 'online', epoch: 1,
    size: { width: 1080, height: 2400 }, rotation: 0, geometryRevision: 1, writeRevision: 0, permissionRevision: 0,
    humanAt: 0, owner: null, snapshot: null, tail: Promise.resolve(), queued: 0,
    cast: { session }, gesture: null, busy: false, takingOver: false,
  }]]);
  const sessions = {
    sync() {},
    async waitForCast(device, check) { check?.(); return device.cast; },
    async refreshGeometry(device) { return { ...device.size, rotation: device.rotation, revision: device.geometryRevision }; },
  };
  const control = createControl({
    devices, sessions, changed() {},
    screenReady: async ({ check }) => { check(); return false; },
    capture: async () => ({ png: Buffer.from('png'), width: 1080, height: 2400 }),
    listApps: async () => [],
  });
  return { control, devices };
}

test('acquire_device queues multiple MCP clients in FIFO order and release_device hands off immediately', async () => {
  const { control } = makeFixture();
  const c1 = { destroyed: false };
  const c2 = { destroyed: false };
  const c3 = { destroyed: false };

  const first = await control.mcp(c1, 'acquire_device', { deviceId: 'phone1', timeoutMs: 5000 });
  assert.equal(first.acquired, true);
  assert.equal(first.waitedMs, 0);

  const p2 = control.mcp(c2, 'acquire_device', { deviceId: 'phone1', timeoutMs: 5000 });
  const p3 = control.mcp(c3, 'acquire_device', { deviceId: 'phone1', timeoutMs: 5000 });
  const listed = (await control.mcp(c1, 'list_devices', {})).devices[0];
  assert.equal(listed.controlledBy, 'this_session');
  assert.equal(listed.queuedWaiters, 2);

  // c2 cannot release c1's lock.
  const deniedRelease = await control.mcp(c2, 'release_device', { deviceId: 'phone1' });
  assert.equal(deniedRelease.released, false);
  assert.equal(deniedRelease.reason, 'HELD_BY_ANOTHER_SESSION');

  // c1 releases; c2 should wake first in FIFO order.
  const released1 = await control.mcp(c1, 'release_device', { deviceId: 'phone1' });
  assert.equal(released1.released, true);
  const res2 = await p2;
  assert.equal(res2.acquired, true);
  const stateWhileC2Holds = (await control.mcp(c2, 'list_devices', {})).devices[0];
  assert.equal(stateWhileC2Holds.controlledBy, 'this_session');
  assert.equal(stateWhileC2Holds.queuedWaiters, 1);

  // Disconnecting c2 wakes c3.
  control.disconnect(c2);
  const res3 = await p3;
  assert.equal(res3.acquired, true);
  assert.equal((await control.mcp(c3, 'release_device', { deviceId: 'phone1' })).released, true);
});

test('acquire_device times out cleanly and takeover rejects waiting clients with CONTROL_DENIED', async () => {
  const { control } = makeFixture();
  const c1 = { destroyed: false };
  const c2 = { destroyed: false };

  assert.equal((await control.mcp(c1, 'acquire_device', { deviceId: 'phone1', timeoutMs: 5000 })).acquired, true);
  const timedOut = await control.mcp(c2, 'acquire_device', { deviceId: 'phone1', timeoutMs: 1000 });
  assert.equal(timedOut.acquired, false);
  assert.equal(timedOut.reason, 'DEVICE_BUSY');
  assert.equal(timedOut.controlledBy, 'another_session');

  const waiting = control.mcp(c2, 'acquire_device', { deviceId: 'phone1', timeoutMs: 5000 });
  control.takeover('phone1');
  await assert.rejects(waiting, err => err.code === 'CONTROL_DENIED');
});

test('MCP sends one MP4 or ordered pictures with a server-owned album and respects the phone lease', async () => {
  const { control } = makeFixture();
  const c1 = { destroyed: false }, c2 = { destroyed: false };
  const jobs = { run: async request => { jobs.last = request; return 'job-id'; } };
  const send = (client, files, extra) => control.mcp(client, 'send_media', { deviceId: 'phone1', files, ...extra }, jobs);
  await assert.rejects(send(c1, ['relative.png']), { code: 'INVALID_ARGUMENT' });
  await assert.rejects(send(c1, ['/tmp/app.apk']), { code: 'INVALID_ARGUMENT' });
  await assert.rejects(send(c1, ['/tmp/test.png', '/tmp/test.mp4']), { code: 'INVALID_ARGUMENT' });
  await assert.rejects(send(c1, ['/tmp/test.mp4'], { transferKey: '918e7d2b-4585-43d8-89ee-a09b57190c5a' }), { code: 'INVALID_ARGUMENT' });
  assert.ok(!jobs.last);
  assert.deepEqual(await send(c1, ['/tmp/test.MP4']), { jobId: 'job-id' });
  assert.equal(jobs.last.kind, 'videos');
  assert.match(jobs.last.transferKey, /^[\da-f-]{36}$/);
  const before = jobs.last.transferKey;
  const photos = ['/tmp/2.PNG', '/tmp/1.jpeg', '/tmp/3.webp'];
  await assert.rejects(send(c2, photos), { code: 'DEVICE_BUSY' });
  await control.mcp(c1, 'release_device', { deviceId: 'phone1' });
  await send(c2, photos);
  assert.equal(jobs.last.kind, 'pictures');
  assert.deepEqual(jobs.last.files, photos);
  assert.notEqual(jobs.last.transferKey, before);
  control.disconnect(c2);
});
