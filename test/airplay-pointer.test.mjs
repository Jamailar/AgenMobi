import assert from 'node:assert/strict';
import test from 'node:test';
import { performAirplayPointer, performRelativeAirplayPointer } from '../src/main/airplay-pointer.mjs';

const width = 240;
const height = 480;
const geometry = `${width}x${height}`;
const black = Buffer.alloc(width * height * 4);

function imageWithPointer(point) {
  const pixels = Buffer.from(black);
  if (!point) return pixels;
  const cx = Math.round(point.x * (width - 1));
  const cy = Math.round(point.y * (height - 1));
  for (let y = cy - 5; y <= cy + 5; y++) {
    for (let x = cx - 5; x <= cx + 5; x++) {
      if (x < 0 || y < 0 || x >= width || y >= height || (x - cx) ** 2 + (y - cy) ** 2 > 25) continue;
      const offset = 4 * (y * width + x);
      pixels.fill(230, offset, offset + 3);
      pixels[offset + 3] = 255;
    }
  }
  return pixels;
}

function fakeFrame(point, timestamp = Date.now()) {
  return {
    // The injected decoder supplies pixels; these bytes deliberately cannot be
    // decoded by Electron, so the test cannot accidentally use the native path.
    jpeg: Buffer.from([0xff, 0xd8, 0xff, 0xd9]),
    pixels: imageWithPointer(point),
    timestamp,
  };
}

function decodeFrame(frame) {
  return { width, height, geometry, pixels: frame.pixels, timestamp: frame.timestamp };
}

function harness({ showPointer = true, failAtPosition } = {}) {
  const initial = fakeFrame(null);
  let current = initial;
  let sequence = 0;
  let positions = 0;
  const commands = [];
  const send = async (command, options) => {
    commands.push({ command, options });
    if (command?.type !== 'position') return;
    positions++;
    if (positions === failAtPosition) throw new Error('movement interrupted');
    if (showPointer === true || showPointer === positions) {
      current = fakeFrame({ x: command.x / 32767, y: command.y / 32767 }, initial.timestamp + ++sequence);
    }
  };
  return { initial, latest: () => current, active: () => true, send, commands };
}

test('first calibration observes probe and target before an exact-position click', async () => {
  const h = harness();
  const target = { x: 0.25, y: 0.5 };
  const result = await performAirplayPointer({
    frame: h.initial, latest: h.latest, active: h.active, send: h.send,
    target, calibratedGeometry: undefined, maxFrameAge: 2000, decodeFrame,
  });
  assert.equal(result, geometry);
  assert.deepEqual(h.commands.map(({ command }) => command), [
    { type: 'position', x: Math.round(0.37 * 32767), y: Math.round(0.5 * 32767) },
    { type: 'position', x: Math.round(0.25 * 32767), y: Math.round(0.5 * 32767) },
    'c',
  ]);
});

test('calibration does not click when the screen never confirms the pointer', async () => {
  const h = harness({ showPointer: false });
  await assert.rejects(performAirplayPointer({
    frame: h.initial, latest: h.latest, active: h.active, send: h.send,
    target: { x: 0.25, y: 0.5 }, calibratedGeometry: undefined,
    maxFrameAge: 2000, decodeFrame,
  }), error => error.code === 'POINTER_NOT_FOUND');
  assert.equal(h.commands.some(({ command }) => command === 'c' || command?.type === 'button'), false);
});

test('first calibration does not click when only the probe position is visible', async () => {
  const h = harness({ showPointer: 1 });
  await assert.rejects(performAirplayPointer({
    frame: h.initial, latest: h.latest, active: h.active, send: h.send,
    target: { x: 0.25, y: 0.5 }, calibratedGeometry: undefined,
    maxFrameAge: 2000, decodeFrame,
  }), error => error.code === 'POINTER_NOT_FOUND');
  assert.equal(h.commands.some(({ command }) => command === 'c' || command?.type === 'button'), false);
});

test('an interrupted drag releases the button with cleanup', async () => {
  const h = harness({ failAtPosition: 2 });
  await assert.rejects(performAirplayPointer({
    frame: h.initial, latest: h.latest, active: h.active, send: h.send,
    target: { x: 0.25, y: 0.5 }, end: { x: 0.75, y: 0.5 },
    calibratedGeometry: geometry, maxFrameAge: 2000, decodeFrame,
  }), /movement interrupted/);
  assert.deepEqual(h.commands.map(({ command }) => command?.type ?? command), [
    'position', 'button', 'position', 'button',
  ]);
  assert.deepEqual(h.commands[1].command, { type: 'button', down: true });
  assert.deepEqual(h.commands.at(-1), {
    command: { type: 'button', down: false }, options: { cleanup: true },
  });
});

test('relative aiming measures visible movement and only clicks the verified location', async () => {
  const initial = fakeFrame(null);
  let frame = initial;
  let sequence = 0;
  const pointer = { x: 124, y: 365 };
  const target = { x: 0.38, y: 0.65 };
  const commands = [];
  await performRelativeAirplayPointer({
    frame: initial, latest: () => frame, active: () => true, target, decodeFrame,
    send: async command => {
      commands.push(command);
      if (command === 'c') {
        assert.ok(Math.hypot(pointer.x - target.x * (width - 1), pointer.y - target.y * (height - 1)) < 4.5);
        return;
      }
      pointer.x += command.x * 0.85;
      pointer.y += command.y * 0.85;
      frame = fakeFrame({ x: pointer.x / (width - 1), y: pointer.y / (height - 1) }, initial.timestamp + ++sequence);
    },
  });
  assert.equal(commands.at(-1), 'c');
  assert.equal(commands.filter(command => command === 'c').length, 1);
});

test('relative aiming confirms a cursor that only appears on the reverse move', async () => {
  const initial = fakeFrame(null);
  let frame = initial;
  let sequence = 0;
  let moves = 0;
  const pointer = { x: 124, y: 365 };
  const target = { x: 0.38, y: 0.65 };
  const commands = [];
  const diagnostics = [];
  await performRelativeAirplayPointer({
    frame: initial, latest: () => frame, active: () => true, target, decodeFrame,
    onDiagnostic: detail => diagnostics.push(detail),
    send: async command => {
      commands.push(command);
      if (command === 'c') {
        assert.ok(Math.hypot(pointer.x - target.x * (width - 1), pointer.y - target.y * (height - 1)) < 4.5);
        return;
      }
      pointer.x += command.x * 0.85;
      pointer.y += command.y * 0.85;
      if (++moves === 1) return;
      frame = fakeFrame({ x: pointer.x / (width - 1), y: pointer.y / (height - 1) }, initial.timestamp + ++sequence);
    },
  });
  assert.equal(commands.at(-1), 'c');
  assert.ok(moves >= 3);
  assert.deepEqual(diagnostics.map(({ phase, reason }) => ({ phase, reason })),
    [{ phase: 'probe', reason: 'no_new_frame' }]);
});

test('relative aiming reaches a far target with low movement gain', async () => {
  const initial = fakeFrame(null);
  let frame = initial;
  let sequence = 0;
  const pointer = { x: 18, y: 18 };
  const target = { x: 0.88, y: 0.9 };
  let moves = 0;
  await performRelativeAirplayPointer({
    frame: initial, latest: () => frame, active: () => true, target, decodeFrame,
    send: async command => {
      if (command === 'c') {
        assert.ok(Math.hypot(pointer.x - target.x * (width - 1), pointer.y - target.y * (height - 1)) < 4.5);
        return;
      }
      moves++;
      pointer.x += command.x * 0.28;
      pointer.y += command.y * 0.28;
      frame = fakeFrame({ x: pointer.x / (width - 1), y: pointer.y / (height - 1) }, initial.timestamp + ++sequence);
    },
  });
  assert.ok(moves > 9);
});

test('relative aiming reports missing frames and never clicks without verified motion', async () => {
  const initial = fakeFrame(null);
  const commands = [];
  const diagnostics = [];
  await assert.rejects(performRelativeAirplayPointer({
    frame: initial, latest: () => initial, active: () => true,
    target: { x: 0.5, y: 0.5 }, decodeFrame,
    onDiagnostic: detail => diagnostics.push(detail),
    send: async command => commands.push(command),
  }), error => error.code === 'POINTER_NOT_FOUND');
  assert.equal(commands.some(command => command === 'c' || command?.type === 'button'), false);
  assert.deepEqual(diagnostics.map(({ phase, reason }) => ({ phase, reason })), [
    { phase: 'probe', reason: 'no_new_frame' },
    { phase: 'reverse', reason: 'no_new_frame' },
  ]);
});

test('relative aiming distinguishes unchanged video from missing frames', async () => {
  const initial = fakeFrame(null);
  let frame = initial;
  let sequence = 0;
  const diagnostics = [];
  await assert.rejects(performRelativeAirplayPointer({
    frame: initial, latest: () => frame, active: () => true,
    target: { x: 0.5, y: 0.5 }, decodeFrame,
    onDiagnostic: detail => diagnostics.push(detail),
    send: async () => { frame = fakeFrame(null, initial.timestamp + ++sequence); },
  }), error => error.code === 'POINTER_NOT_FOUND');
  assert.deepEqual(diagnostics.map(({ reason, changedPixels }) => ({ reason, changedPixels })), [
    { reason: 'no_visual_change', changedPixels: 0 },
    { reason: 'no_visual_change', changedPixels: 0 },
  ]);
});
