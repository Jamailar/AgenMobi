import assert from 'node:assert/strict';
import test from 'node:test';
import { createClipboardSync, MAX_CLIPBOARD_SYNC_BYTES } from '../src/main/clipboard-sync.mjs';
import { createControl } from '../src/main/control.mjs';
import { computeScrollDrag } from '../src/shared/phone-scroll.mjs';

test('computeScrollDrag maps wheel direction, locks primary axis, and respects safe margins', () => {
  const down = computeScrollDrag({ x: 240, y: 540, dx: 0, dy: -1, width: 486, height: 1080 });
  assert.ok(down);
  assert.equal(down.from.x, down.to.x);
  assert.ok(down.to.y < down.from.y, 'wheel down drags finger upward');

  const up = computeScrollDrag({ x: 240, y: 540, dx: 0, dy: 1, width: 486, height: 1080 });
  assert.ok(up);
  assert.equal(up.from.x, up.to.x);
  assert.ok(up.to.y > up.from.y, 'wheel up drags finger downward');

  const right = computeScrollDrag({ x: 240, y: 540, dx: -1, dy: 0, width: 486, height: 1080 });
  assert.ok(right);
  assert.equal(right.from.y, right.to.y);
  assert.ok(right.to.x < right.from.x, 'scroll right drags finger left');

  const left = computeScrollDrag({ x: 240, y: 540, dx: 1, dy: 0, width: 486, height: 1080 });
  assert.ok(left);
  assert.equal(left.from.y, left.to.y);
  assert.ok(left.to.x > left.from.x, 'scroll left drags finger right');

  // Vertical-dominant scroll suppresses horizontal wobble
  const verticalDominant = computeScrollDrag({ x: 240, y: 540, dx: 0.4, dy: -1, width: 486, height: 1080 });
  assert.ok(verticalDominant);
  assert.equal(verticalDominant.from.x, verticalDominant.to.x);

  // Small notch still exceeds touch slop (>= 64px on 486x1080)
  const smallNotch = computeScrollDrag({ x: 240, y: 540, dx: 0, dy: -0.15, width: 486, height: 1080 });
  assert.ok(smallNotch);
  assert.ok(Math.abs(smallNotch.to.y - smallNotch.from.y) >= 64);

  // Edge cursors stay within safe 10% margins
  const topEdge = computeScrollDrag({ x: 240, y: 10, dx: 0, dy: 2, width: 486, height: 1080 });
  assert.ok(topEdge);
  assert.ok(topEdge.from.y >= 108 && topEdge.to.y <= 1079 - 108);

  const bottomEdge = computeScrollDrag({ x: 240, y: 1070, dx: 0, dy: -2, width: 486, height: 1080 });
  assert.ok(bottomEdge);
  assert.ok(bottomEdge.from.y <= 1079 - 108 && bottomEdge.to.y >= 108);

  // Sub-threshold / zero delta returns null
  assert.equal(computeScrollDrag({ x: 240, y: 540, dx: 0.01, dy: -0.02, width: 486, height: 1080 }), null);
  assert.equal(computeScrollDrag({ x: 240, y: 540, dx: 0, dy: 0, width: 486, height: 1080 }), null);
});

test('createClipboardSync syncs bidirectionally without echo loops and respects device state', async () => {
  let hostClipboard = 'initial';
  const hostWrites = [];
  const phoneWrites = [];
  let focused = { id: 'p1', platform: 'android', status: 'online', owner: null, takingOver: false, busy: false, gesture: null };
  let skipNext = false;

  const sync = createClipboardSync({
    readClipboard: () => hostClipboard,
    writeClipboard: value => { hostClipboard = value; hostWrites.push(value); },
    getFocusedDevice: () => focused,
    setDeviceClipboard: async (deviceId, text) => {
      if (skipNext) {
        skipNext = false;
        return { status: 'skipped' };
      }
      phoneWrites.push({ deviceId, text });
      return { status: 'acknowledged' };
    },
  });

  // Computer -> Phone on focus
  assert.equal(await sync.syncHostToDevice({ force: true }), true);
  assert.deepEqual(phoneWrites, [{ deviceId: 'p1', text: 'initial' }]);

  // Repeat poll with unchanged text does nothing
  assert.equal(await sync.syncHostToDevice(), false);
  assert.equal(phoneWrites.length, 1);

  // Phone -> Computer updates host clipboard and does NOT echo back to phone
  assert.equal(sync.onDeviceClipboard(focused, 'from phone'), true);
  assert.equal(hostClipboard, 'from phone');
  assert.deepEqual(hostWrites, ['from phone']);
  assert.equal(await sync.syncHostToDevice({ force: true }), false);
  assert.equal(phoneWrites.length, 1);

  // Host change pushes to phone; skipped write retries on next sync
  hostClipboard = 'retry me';
  skipNext = true;
  assert.equal(await sync.syncHostToDevice(), false);
  assert.equal(phoneWrites.length, 1);
  assert.equal(await sync.syncHostToDevice(), true);
  assert.deepEqual(phoneWrites.at(-1), { deviceId: 'p1', text: 'retry me' });

  // Ignores unfocused, AI-held, iOS, empty, and oversized text
  assert.equal(sync.onDeviceClipboard({ id: 'other', platform: 'android', status: 'online' }, 'x'), false);
  focused = { id: 'p1', platform: 'android', status: 'online', owner: { id: 'ai' }, takingOver: false, busy: false, gesture: null };
  assert.equal(sync.onDeviceClipboard(focused, 'ai text'), false);
  assert.equal(await sync.syncHostToDevice({ force: true }), false);

  focused = { id: 'ios1', platform: 'ios', status: 'online', owner: null, takingOver: false, busy: false, gesture: null };
  assert.equal(sync.onDeviceClipboard(focused, 'ios text'), false);
  assert.equal(await sync.syncHostToDevice({ force: true }), false);

  focused = { id: 'p1', platform: 'android', status: 'online', owner: null, takingOver: false, busy: false, gesture: null };
  assert.equal(sync.onDeviceClipboard(focused, ''), false);
  assert.equal(sync.onDeviceClipboard(focused, 'a'.repeat(MAX_CLIPBOARD_SYNC_BYTES + 1)), false);
});

test('control.setClipboard stays silent on humanAt/snapshot and skips when unavailable', async () => {
  const calls = [];
  const devices = new Map([
    ['a', {
      id: 'a', platform: 'android', record: { name: 'a', aliases: [{ serial: 'a' }] },
      row: { serial: 'a', transportId: 1 }, status: 'online', epoch: 1,
      size: { width: 1080, height: 2400 }, rotation: 0, geometryRevision: 1,
      writeRevision: 0, permissionRevision: 0, humanAt: 0, owner: null, snapshot: { id: 'snap-1' },
      tail: Promise.resolve(), queued: 0, gesture: null, busy: false, takingOver: false,
      cast: {
        session: {
          async setClipboard(text) { calls.push(text); return { status: 'acknowledged' }; },
        },
      },
    }],
    ['ios', {
      id: 'ios', platform: 'ios', record: { name: 'ios', aliases: [{ serial: 'ios' }] },
      row: { serial: 'ios', transportId: 2 }, status: 'online', epoch: 1,
      size: { width: 1179, height: 2556 }, rotation: 0, geometryRevision: 1,
      writeRevision: 0, permissionRevision: 0, humanAt: 0, owner: null, snapshot: null,
      tail: Promise.resolve(), queued: 0, gesture: null, busy: false, takingOver: false,
      cast: { session: {} },
    }],
  ]);
  const sessions = {
    sync() {},
    async waitForCast(device) { return device.cast; },
    async refreshGeometry(device) { return { ...device.size, rotation: device.rotation, revision: device.geometryRevision }; },
  };
  const control = createControl({ devices, sessions, changed() {} });

  const ack = await control.setClipboard({ deviceId: 'a', text: 'hello' });
  assert.deepEqual(ack, { status: 'acknowledged' });
  assert.deepEqual(calls, ['hello']);
  assert.equal(devices.get('a').humanAt, 0);
  assert.equal(devices.get('a').writeRevision, 0);
  assert.equal(devices.get('a').snapshot.id, 'snap-1');

  devices.get('a').owner = { destroyed: false };
  assert.deepEqual(await control.setClipboard({ deviceId: 'a', text: 'blocked' }), { status: 'skipped' });
  devices.get('a').owner = null;

  devices.get('a').gesture = { point: { x: 1, y: 1 } };
  assert.deepEqual(await control.setClipboard({ deviceId: 'a', text: 'gesture' }), { status: 'skipped' });
  devices.get('a').gesture = null;

  assert.deepEqual(await control.setClipboard({ deviceId: 'ios', text: 'nope' }), { status: 'skipped' });
});
