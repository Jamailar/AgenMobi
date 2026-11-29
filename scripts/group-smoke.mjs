import assert from 'node:assert/strict';
import { createControl, screenshotSize } from '../src/main/control.mjs';

// No ADB command, scrcpy server, or real device is used by this test.
function fixture(screenReady, options = {}) {
  const logs = new Map();
  const devices = new Map(['leader', 'follower', 'unselected'].map((id, index) => {
    const size = index === 1 ? { width: 720, height: 1600 } : { width: 1080, height: 2400 };
    const events = [];
    logs.set(id, events);
    const session = Object.fromEntries(['pointer', 'tap', 'pressKey', 'paste', 'scroll'].map(method => [method,
      async value => { events.push({ method, value }); return { status: 'sent' }; }]));
    return [id, {
      id, record: { name: id, aliases: [{ serial: id }] },
      row: { serial: id, transportId: index + 1 }, status: 'online', epoch: 1,
      size, rotation: 0, geometryRevision: 1, writeRevision: 0, permissionRevision: 0,
      owner: null, humanAt: 0, snapshot: null, tail: Promise.resolve(), queued: 0,
      cast: { session }, gesture: null, busy: false, takingOver: false,
    }];
  }));
  const sessions = {
    sync() {},
    async waitForCast(device, check) { check?.(); return device.cast; },
    async refreshGeometry(device) {
      return { ...device.size, rotation: device.rotation, revision: device.geometryRevision };
    },
  };
  const control = createControl({ devices, sessions, changed() {}, screenReady, ...options });
  const drain = () => Promise.all([...devices.values()].map(device => device.tail));
  const input = (action, x = 100, y = 200) => ({ deviceId: 'leader', action, x, y,
    ...devices.get('leader').size, rotation: devices.get('leader').rotation,
    revision: devices.get('leader').geometryRevision });
  return { control, devices, logs, sessions, input, drain };
}

function latch() {
  let release;
  return { promise: new Promise(resolve => { release = resolve; }), release: () => release() };
}

function seedSnapshot(device, owner) {
  device.owner = owner;
  device.snapshot = {
    id: 'fake-screen', cast: device.cast,
    geometry: { ...device.size, rotation: device.rotation, revision: device.geometryRevision },
    epoch: device.epoch, permission: device.permissionRevision, writeRevision: device.writeRevision,
    ...device.size, expires: Date.now() + 30_000,
  };
}

async function groupScopeAndGeometry() {
  const { control, devices, logs, input, drain } = fixture();
  const selected = ['leader', 'follower'];
  try {
    await control.startGroup({ groupId: 'selected-two', leaderId: 'leader', memberIds: selected });
    selected.push('unselected');
    assert.deepEqual(control.groupState().memberIds, ['leader', 'follower'], 'membership must be frozen');
    for (const [action, x, y] of [['down', 100, 200], ['move', 600, 1200], ['up', 900, 2200]]) {
      await control.pointer(input(action, x, y));
    }
    await drain();
    assert.deepEqual(logs.get('leader').map(event => event.value), [
      { action: 'down', x: 100, y: 200 }, { action: 'move', x: 600, y: 1200 }, { action: 'up', x: 900, y: 2200 },
    ]);
    assert.deepEqual(logs.get('follower').map(event => event.value), [
      { action: 'down', x: 67, y: 133 }, { action: 'move', x: 400, y: 800 }, { action: 'up', x: 600, y: 1467 },
    ], 'followers receive normalized coordinates in their own resolution');
    assert.deepEqual(logs.get('unselected'), [], 'third device must receive zero input');
    const follower = devices.get('follower');
    follower.rotation = 180;
    follower.geometryRevision++;
    control.onGeometryChanged(follower);
    assert.deepEqual(control.groupState().memberIds, ['leader']);
    assert.match(control.groupState().excluded.follower, /方向|尺寸/);
    await control.pressKey({ deviceId: 'leader', key: 'HOME' });
    await drain();
    assert.equal(logs.get('follower').length, 3, 'rotated follower must receive no subsequent writes');
    assert.equal(logs.get('leader').at(-1).value, 'HOME');
    control.stopGroup();
    await control.startGroup({ groupId: 'again', leaderId: 'leader', memberIds: ['leader', 'follower'] });
    const leader = devices.get('leader');
    leader.rotation = 180;
    leader.geometryRevision++;
    control.onGeometryChanged(leader);
    assert.equal(control.groupState(), null, 'leader rotation must stop the group');
    assert.deepEqual(logs.get('unselected'), []);
  } finally { control.stopGroup(); await drain(); }
}

async function transportAndOwner() {
  const { control, devices, logs, input, drain } = fixture();
  const leader = devices.get('leader');
  const gate = latch();
  leader.tail = gate.promise;
  const queued = control.pointer(input('down'));
  const rejected = assert.rejects(queued, error => error.code === 'DEVICE_OFFLINE');
  leader.epoch++;
  control.onTransportChanged(leader);
  gate.release();
  await rejected;
  await drain();
  assert.deepEqual(logs.get('leader'), [], 'queued input must not cross a transport epoch');
  leader.size = { width: 1080, height: 2400 };
  leader.rotation = 0;
  const owner = { destroyed: false };
  const intruder = { destroyed: false };
  seedSnapshot(leader, owner);
  await assert.rejects(control.mcp(intruder, 'tap', { deviceId: 'leader', snapshotId: 'fake-screen', x: 100, y: 200 }),
    error => error.code === 'DEVICE_BUSY');
  assert.deepEqual(logs.get('leader'), [], 'a different MCP owner must not inject input');
  control.disconnect(owner);
  assert.equal(leader.owner, null);
}

async function revokeQueuedAI() {
  const { control, devices, logs, drain } = fixture();
  const device = devices.get('leader');
  const client = { destroyed: false };
  seedSnapshot(device, client);
  const gate = latch();
  device.tail = gate.promise;
  const pending = control.mcp(client, 'tap', { deviceId: device.id, snapshotId: 'fake-screen', x: 10, y: 20 });
  const rejected = assert.rejects(pending, error => error.code === 'CONTROL_DENIED');
  control.takeover(device.id);
  gate.release();
  await rejected;
  await drain();
  assert.deepEqual(logs.get(device.id), [], 'revoked queued AI input must never reach a session');
  assert.equal(device.queued, 0);
  assert.equal(device.owner, null);
  assert.equal(device.snapshot, null);
  assert.equal(control.mode(device), 'human');
}

async function leaderGeometryRace() {
  const { control, devices, logs, sessions, input, drain } = fixture();
  await control.startGroup({ groupId: 'geometry-race', leaderId: 'leader', memberIds: ['leader', 'follower'] });
  const entered = latch();
  const releaseGeometry = latch();
  const refresh = sessions.refreshGeometry;
  let readStarted = false;
  sessions.refreshGeometry = async device => {
    if (device.id === 'leader' && !readStarted) {
      readStarted = true;
      entered.release();
      await releaseGeometry.promise;
      // Simulate discovering a same-size 180° rotation in the asynchronous read.
      device.rotation = 180;
      device.geometryRevision++;
      control.onGeometryChanged(device);
    }
    return refresh(device);
  };
  const outcome = promise => promise.then(value => ({ value }), error => ({ error }));
  const down = outcome(control.pointer(input('down')));
  const up = outcome(control.pointer(input('up')));
  try {
    await entered.promise;
    // Give a mistakenly concurrent follower dispatch time to reach its fake session.
    await new Promise(resolve => setImmediate(resolve));
    for (const [id, events] of logs) {
      assert.deepEqual(events, [], `${id} must wait for the leader's fresh geometry`);
    }
    releaseGeometry.release();
    for (const result of await Promise.all([down, up])) {
      assert.ok(result.error, 'stale queued group input must reject');
      assert.ok(['DEVICE_BUSY', 'SNAPSHOT_STALE'].includes(result.error.code));
    }
    await drain();
    assert.equal(control.groupState(), null, 'newly discovered leader rotation stops the group');
    for (const [id, events] of logs) {
      assert.deepEqual(events, [], `${id} must receive no stale down, up, or cancel`);
    }
  } finally {
    releaseGeometry.release();
    await Promise.all([down, up]);
    control.stopGroup();
    await drain();
  }
}

async function lockDuringAI() {
  let locked = true;
  const { control, devices, logs } = fixture(async ({ check }) => {
    check();
    if (locked) throw Object.assign(new Error('locked'), { code: 'DEVICE_LOCKED' });
    return true;
  });
  const device = devices.get('leader');
  const client = { destroyed: false };
  const args = { deviceId: device.id, snapshotId: 'fake-screen', x: 10, y: 20 };
  seedSnapshot(device, client);
  await assert.rejects(control.mcp(client, 'tap', args), { code: 'DEVICE_LOCKED' });
  assert.equal(device.snapshot, null);
  locked = false;
  seedSnapshot(device, client);
  await assert.rejects(control.mcp(client, 'tap', args), { code: 'SNAPSHOT_STALE' });
  assert.equal(device.snapshot, null);
  assert.deepEqual(logs.get(device.id), []);
}

async function groupScrollAndKeys() {
  const { control, devices, logs, input, drain } = fixture();
  try {
    await control.startGroup({ groupId: 'scroll', leaderId: 'leader', memberIds: ['leader', 'follower'] });
    const { action, ...point } = input('down', 540, 1200);
    void action;
    await control.scroll({ ...point, dx: 0, dy: -3 });
    await control.pressKey({ deviceId: 'leader', key: 'RECENTS' });
    await drain();
    assert.deepEqual(logs.get('leader').map(event => event.value), [{ x: 540, y: 1200, dx: 0, dy: -3 }, 'RECENTS']);
    assert.deepEqual(logs.get('follower').map(event => event.value), [{ x: 360, y: 800, dx: 0, dy: -3 }, 'RECENTS'],
      'followers scroll at the same relative point');
    assert.deepEqual(logs.get('unselected'), []);
    control.stopGroup();
    devices.get('unselected').owner = { destroyed: false };
    await assert.rejects(control.scroll({ ...point, deviceId: 'unselected', dx: 0, dy: 1 }), { code: 'DEVICE_BUSY' });
    assert.deepEqual(logs.get('unselected'), [], 'AI-held devices reject manual scrolling');
  } finally { control.stopGroup(); await drain(); }
}

async function equalRights() {
  const { control, devices, logs, input, drain } = fixture();
  const device = devices.get('leader');
  const client = { destroyed: false };
  const list = () => control.mcp(client, 'list_devices', {}).then(({ devices: rows }) => rows.find(row => row.deviceId === device.id));
  // No grant step: an idle device is open to AI.
  assert.equal((await list()).aiAvailable, true);
  assert.equal(control.mode(device), 'human');
  // A person's input makes AI wait.
  await control.pointer(input('down'));
  await control.pointer(input('up'));
  await drain();
  assert.equal((await list()).aiAvailable, false, 'recent human input holds the device');
  await assert.rejects(control.mcp(client, 'press_key', { deviceId: device.id, snapshotId: 'x', key: 'HOME' }), { code: 'DEVICE_BUSY' });
  device.humanAt = Date.now() - 60_000;
  assert.equal((await list()).aiAvailable, true, 'the hold ends after the person stops');
  // While AI holds the device, people are blocked until they take over.
  seedSnapshot(device, client);
  assert.equal(control.mode(device), 'ai');
  const before = logs.get(device.id).length;
  await assert.rejects(control.pointer(input('down')), { code: 'DEVICE_BUSY' });
  assert.equal(logs.get(device.id).length, before);
  control.takeover(device.id);
  assert.equal(control.mode(device), 'human');
  assert.equal(device.owner, null);
  assert.equal((await list()).aiAvailable, false, 'taking over holds the device for the person');
  await control.pointer(input('down'));
  await control.pointer(input('up'));
  await drain();
}

async function mcpTargetsOneDevice() {
  const resized = [];
  const { control, devices, logs, drain } = fixture(async ({ check }) => { check(); return false; }, {
    capture: async ({ serial }) => ({ png: Buffer.from('full-' + serial), ...devices.get(serial).size }),
    resizePng: async (png, size) => { resized.push(size); return { png: Buffer.from('small'), ...size }; },
  });
  const client = { destroyed: false };
  const other = { destroyed: false };
  try {
    const listed = (await control.mcp(client, 'list_devices', {})).devices;
    const leader = listed.find(item => item.deviceId === 'leader');
    assert.equal(leader.aiAvailable, true);
    assert.equal(leader.serial, 'leader');
    assert.equal(listed.find(item => item.deviceId === 'follower').controlledBy, null);

    // Default screenshots fit a vision model's own limit, and taps map from that image back to the device.
    const screen = await control.mcp(client, 'get_screen', { deviceId: 'leader' });
    assert.deepEqual({ width: screen.width, height: screen.height }, { width: 706, height: 1568 });
    assert.deepEqual({ width: screen.screenWidth, height: screen.screenHeight }, { width: 1080, height: 2400 });
    assert.ok(screen.width * screen.height <= 1_150_000);
    assert.deepEqual(screenshotSize(1080, 2400, 4096), { width: 1080, height: 2400 });
    assert.equal((await control.mcp(other, 'list_devices', {})).devices.find(item => item.deviceId === 'leader').controlledBy,
      'another_session');
    await assert.rejects(control.mcp(other, 'press_key', { deviceId: 'leader', key: 'BACK' }), { code: 'DEVICE_BUSY' });

    await assert.rejects(control.mcp(client, 'tap', { deviceId: 'leader', snapshotId: screen.snapshotId, x: 706, y: 10 }),
      error => error.code === 'INVALID_ARGUMENT' && error.message.includes('0–705'));
    await control.mcp(client, 'tap', { deviceId: 'leader', snapshotId: screen.snapshotId, x: 353, y: 784 });
    assert.deepEqual(logs.get('leader').at(-1), { method: 'tap', value: { x: 540, y: 1200 } },
      'an out-of-range call leaves the snapshot usable, and the centre of the image is the centre of the screen');
    await assert.rejects(control.mcp(client, 'tap', { deviceId: 'leader', snapshotId: screen.snapshotId, x: 1, y: 1 }),
      { code: 'SNAPSHOT_STALE' });

    // Text and keys follow a tap without another screenshot, but only for the holding session.
    await control.mcp(client, 'type_text', { deviceId: 'leader', text: '你好' });
    await control.mcp(client, 'press_key', { deviceId: 'leader', key: 'DELETE' });
    assert.deepEqual(logs.get('leader').slice(-2).map(entry => entry.value), ['你好', 'DELETE']);

    const press = await control.mcp(client, 'get_screen', { deviceId: 'leader', maxSize: 1200 });
    assert.deepEqual({ width: press.width, height: press.height }, { width: 540, height: 1200 });
    await control.mcp(client, 'long_press', { deviceId: 'leader', snapshotId: press.snapshotId, x: 0, y: 0, durationMs: 300 });
    const gesture = logs.get('leader').filter(entry => entry.method === 'pointer').map(entry => entry.value);
    assert.equal(gesture[0].action, 'down');
    assert.equal(gesture.at(-1).action, 'up');
    assert.ok(gesture.every(point => point.x === 1 && point.y === 1), 'long press stays on the centre of pixel (0, 0)');
    assert.deepEqual(logs.get('follower'), [], 'no other phone receives MCP input');
    assert.equal(resized.length, 2);
  } finally { await drain(); }
}

for (const [name, test] of [
  ['MCP targets one device with scaled coordinates, key-only input and long press', mcpTargetsOneDevice],
  ['people and AI share control without a grant step', equalRights],
  ['group scroll and extra keys reach only group members', groupScrollAndKeys],
  ['frozen two-device group, relative coordinates, zero third-device input, rotation exclusion', groupScopeAndGeometry],
  ['transport epoch and MCP ownership', transportAndOwner],
  ['queued AI writes revoked before dispatch', revokeQueuedAI],
  ['leader geometry blocks follower dispatch and rejects the stale queued gesture', leaderGeometryRace],
  ['locked or just-awakened screens cannot receive a tap based on an old snapshot', lockDuringAI],
]) {
  await test();
  console.log(`PASS ${name}`);
}
