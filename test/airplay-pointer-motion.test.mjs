import assert from 'node:assert/strict';
import test from 'node:test';
import { locatePointerMovement } from '../src/main/airplay-pointer-motion.mjs';

const width = 240, height = 520;

function frame(point, square = false, pointerLevel = 160) {
  const pixels = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    pixels[4 * i] = pixels[4 * i + 1] = pixels[4 * i + 2] = 35;
    pixels[4 * i + 3] = 255;
  }
  if (point) for (let y = Math.max(0, point.y - 6); y <= Math.min(height - 1, point.y + 6); y++) {
    for (let x = Math.max(0, point.x - 6); x <= Math.min(width - 1, point.x + 6); x++) {
      const distance = Math.hypot(x - point.x, y - point.y);
      if (!square && distance > 6) continue;
      const alpha = square || distance <= 5 ? 0.7 : 0.35;
      const value = Math.round(35 * (1 - alpha) + pointerLevel * alpha);
      const offset = 4 * (y * width + x);
      pixels[offset] = pixels[offset + 1] = pixels[offset + 2] = value;
    }
  }
  return { width, height, pixels };
}

test('finds two separated pointer disks in the reported direction', () => {
  assert.deepEqual(locatePointerMovement(frame({ x: 60, y: 200 }), frame({ x: 80, y: 200 }), { x: 15, y: 0 }),
    { from: { x: 60, y: 200 }, to: { x: 80, y: 200 } });
});

test('allows a sole new disk when the pointer started hidden', () => {
  assert.deepEqual(locatePointerMovement(frame(), frame({ x: 80, y: 200 }), { x: 15, y: 0 }),
    { from: undefined, to: { x: 80, y: 200 } });
});

test('finds a gray pointer whose pixel difference is below the normal threshold', () => {
  assert.deepEqual(locatePointerMovement(frame({ x: 60, y: 200 }, false, 48),
    frame({ x: 82, y: 200 }, false, 48), { x: 26, y: 0 }),
  { from: { x: 60, y: 200 }, to: { x: 82, y: 200 } });
});

test('fits a verified move when foreground text splits the cursor at its destination', () => {
  const before = frame({ x: 60, y: 200 });
  const after = frame({ x: 82, y: 200 });
  // Text stays fixed in both frames and covers the center of the new cursor.
  for (const sample of [before, after]) for (let y = 193; y <= 207; y++) {
    for (let x = 80; x <= 83; x++) {
      const offset = 4 * (y * width + x);
      sample.pixels[offset] = sample.pixels[offset + 1] = sample.pixels[offset + 2] = 235;
    }
  }
  assert.deepEqual(locatePointerMovement(before, after, { x: 20, y: 0 }, { x: 60, y: 200 }),
    { from: { x: 60, y: 200 }, to: { x: 82, y: 200 } });
});

test('resolves overlapping crescents with a verified prior point', () => {
  assert.deepEqual(locatePointerMovement(frame({ x: 60, y: 200 }), frame({ x: 63, y: 200 }),
    { x: 3, y: 0 }, { x: 60, y: 200 }),
  { from: { x: 60, y: 200 }, to: { x: 63, y: 200 } });
});

test('rejects motion against direction and broad rectangular animation', () => {
  assert.equal(locatePointerMovement(frame({ x: 60, y: 200 }), frame({ x: 80, y: 200 }),
    { x: -15, y: 0 }, { x: 60, y: 200 }), undefined);
  assert.equal(locatePointerMovement(frame({ x: 60, y: 200 }, true), frame({ x: 80, y: 200 }, true), { x: 15, y: 0 }), undefined);
});
