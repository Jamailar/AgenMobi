import { setTimeout as delay } from 'node:timers/promises';
import { fault } from '../shared/contracts.mjs';
import { locatePointerMovement } from './airplay-pointer-motion.mjs';

const hidMaximum = 32767;
const positionSettleMs = 65;
const sampleWidth = 240;

export function decodePointerFrame(nativeImage, frame) {
  const image = nativeImage.createFromBuffer(frame.jpeg);
  const { width, height } = image.getSize();
  if (width < 1 || height <= width) throw fault('SCREEN_UNAVAILABLE', '请将 iPhone 切到竖屏后直接操作');
  const sample = image.resize({ width: Math.min(width, sampleWidth), quality: 'good' });
  const size = sample.getSize();
  return { ...size, geometry: `${width}x${height}`, pixels: sample.toBitmap(), timestamp: frame.timestamp };
}

function difference(before, after, point, radius) {
  const x = Math.round(point.x * (before.width - 1));
  const y = Math.round(point.y * (before.height - 1));
  let changed = 0;
  let count = 0;
  for (let row = Math.max(0, y - radius); row <= Math.min(before.height - 1, y + radius); row++) {
    for (let column = Math.max(0, x - radius); column <= Math.min(before.width - 1, x + radius); column++) {
      if ((column - x) ** 2 + (row - y) ** 2 > radius ** 2) continue;
      const index = 4 * (row * before.width + column);
      const delta = Math.max(
        Math.abs(before.pixels[index] - after.pixels[index]),
        Math.abs(before.pixels[index + 1] - after.pixels[index + 1]),
        Math.abs(before.pixels[index + 2] - after.pixels[index + 2]),
      );
      if (delta >= 15) changed++;
      count++;
    }
  }
  return { changed, count };
}

function pointerChange(before, after, point) {
  const radius = Math.max(4, Math.round(before.width * 0.023));
  const core = difference(before, after, point, radius);
  const local = difference(before, after, point, radius * 3);
  const background = (local.changed - core.changed) / Math.max(1, local.count - core.count);
  return core.changed >= 6 && core.changed / core.count > Math.max(0.12, background * 2.2);
}

function compareGeometry(expected, sample) {
  if (sample.geometry !== expected.geometry) throw fault('SCREEN_UNAVAILABLE', 'iPhone 画面尺寸已变化，请重新点按');
}

function position(point) {
  return { type: 'position', x: Math.round(point.x * hidMaximum), y: Math.round(point.y * hidMaximum) };
}

function relativeMove(x, y) {
  const limit = value => Math.max(-127, Math.min(127, Math.round(value)));
  return { type: 'move', x: limit(x), y: limit(y) };
}

function changedPixels(before, after) {
  let changed = 0;
  for (let i = 0; i < before.pixels.length; i += 4) {
    if (Math.max(
      Math.abs(before.pixels[i] - after.pixels[i]),
      Math.abs(before.pixels[i + 1] - after.pixels[i + 1]),
      Math.abs(before.pixels[i + 2] - after.pixels[i + 2]),
    ) >= 7) changed++;
  }
  return changed;
}

async function waitForFrame({ latest, active, decodeFrame }, timestamp, deadline, accept) {
  let lastSeen = timestamp;
  while (Date.now() < deadline) {
    if (!active()) throw fault('SCREEN_UNAVAILABLE', 'iPhone 连接已变化');
    const frame = latest();
    if (frame && frame.timestamp > lastSeen) {
      lastSeen = frame.timestamp;
      const sample = decodeFrame(frame);
      if (accept(sample)) return sample;
    }
    await delay(20);
  }
  return undefined;
}

async function observeRelative(context, send, before, movement, previous, phase) {
  await send(movement);
  let observed;
  let frames = 0;
  let lastFrame;
  const sample = await waitForFrame(context, before.timestamp, Date.now() + 520, frame => {
    compareGeometry(before, frame);
    frames++;
    lastFrame = frame;
    observed = locatePointerMovement(before, frame, movement, previous);
    return Boolean(observed);
  });
  if (!sample) {
    const changed = lastFrame ? changedPixels(before, lastFrame) : 0;
    try {
      context.onDiagnostic?.({ phase, reason: !frames ? 'no_new_frame' : changed < 8
        ? 'no_visual_change' : 'motion_not_confirmed',
        frames, changedPixels: changed, movement, previous, geometry: before.geometry });
    } catch { /* Diagnostics must not change whether a click is safe. */ }
  }
  return sample ? { ...observed, sample } : undefined;
}

function pointerUnavailable() {
  return fault('POINTER_NOT_FOUND', '未能确认指针落点。请确认辅助触控指针可见后重试');
}

function relativeGain(from, to, movement) {
  const distance = Math.hypot(to.x - from.x, to.y - from.y);
  return Math.max(0.25, Math.min(3, distance / Math.hypot(movement.x, movement.y)));
}

async function aimRelative({ context, send, baseline, target, remembered }) {
  const { width, height } = baseline;
  const point = { x: target.x * (width - 1), y: target.y * (height - 1) };
  const tolerance = Math.max(3, width * 0.018);
  const probe = relativeMove(26, 18);
  let sample = baseline;
  let previous = remembered?.geometry === baseline.geometry ? remembered.point : undefined;
  let gain = remembered?.gain;
  // Wake the pointer and confirm its location with a second, opposite move.
  // The first observation alone might be an unrelated change in the video.
  if (!previous || Math.hypot(point.x - previous.x, point.y - previous.y) <= tolerance) {
    const first = await observeRelative(context, send, sample, probe, undefined, 'probe');
    const latestFrame = context.latest();
    const next = first?.sample ?? (latestFrame ? context.decodeFrame(latestFrame) : baseline);
    const reverse = relativeMove(-probe.x, -probe.y);
    const second = await observeRelative(context, send, next, reverse, first?.to, 'reverse');
    if (!second) throw pointerUnavailable();
    if (first?.to || second.from) {
      gain = relativeGain(first?.to ?? second.from, second.to, reverse);
      sample = second.sample;
      previous = second.to;
    } else {
      // The previous frame may have hidden the cursor. A sole new spot only
      // becomes a position after another movement starts from that spot.
      const confirm = await observeRelative(context, send, second.sample, probe, second.to, 'confirm');
      if (!confirm) throw pointerUnavailable();
      gain = relativeGain(second.to, confirm.to, probe);
      sample = confirm.sample;
      previous = confirm.to;
    }
  }

  for (let attempt = 0; attempt < 24; attempt++) {
    const x = point.x - previous.x;
    const y = point.y - previous.y;
    const distance = Math.hypot(x, y);
    if (distance <= tolerance) return { point: previous, gain, geometry: baseline.geometry, sample };
    const fraction = Math.min(1, 88 / distance);
    const movement = relativeMove(fraction * x / gain, fraction * y / gain);
    const moved = await observeRelative(context, send, sample, movement, previous, `aim_${attempt + 1}`);
    if (!moved) throw pointerUnavailable();
    gain = (gain + relativeGain(previous, moved.to, movement)) / 2;
    sample = moved.sample;
    previous = moved.to;
  }
  if (Math.hypot(point.x - previous.x, point.y - previous.y) <= tolerance) {
    return { point: previous, gain, geometry: baseline.geometry, sample };
  }
  throw pointerUnavailable();
}

function requireUnchangedTarget(reference, sample, target) {
  compareGeometry(reference, sample);
  // Cursor movement changes a small patch. A larger change under the selected
  // point usually means the screen scrolled or a different view appeared.
  const targetRegion = difference(reference, sample, target, Math.max(10, Math.round(reference.width * 0.065)));
  if (targetRegion.changed / targetRegion.count > 0.38) {
    throw fault('SCREEN_UNAVAILABLE', '点按位置的画面已变化，请重新选择');
  }
}

async function clickOrDrag({ send, target, end, move }) {
  if (!end) {
    await send('c');
    return;
  }
  try {
    await send({ type: 'button', down: true });
    await delay(30);
    const length = Math.hypot(end.x - target.x, end.y - target.y);
    const segments = Math.max(5, Math.min(13, Math.ceil(length * 15)));
    for (let segment = 1; segment <= segments; segment++) {
      const progress = segment / segments;
      const eased = progress * progress * (3 - 2 * progress);
      await move(eased);
      await delay(26);
    }
  } finally {
    await send({ type: 'button', down: false }, { cleanup: true });
  }
}

export async function performRelativeAirplayPointer({
  frame, latest, active, send, target, end, decodeFrame, remembered, onDiagnostic,
}) {
  const reference = decodeFrame(frame);
  const baseline = decodeFrame(latest() ?? frame);
  compareGeometry(reference, baseline);
  const context = { latest, active, decodeFrame, onDiagnostic };
  const { sample, ...aim } = await aimRelative({ context, send, baseline, target, remembered });
  requireUnchangedTarget(reference, sample, target);
  let sentX = 0;
  let sentY = 0;
  await clickOrDrag({ send, target, end, move: progress => {
    const dx = progress * (end.x * (baseline.width - 1) - aim.point.x) / aim.gain;
    const dy = progress * (end.y * (baseline.height - 1) - aim.point.y) / aim.gain;
    const movement = relativeMove(dx - sentX, dy - sentY);
    sentX += movement.x;
    sentY += movement.y;
    if (movement.x || movement.y) return send(movement);
  } });
  // A drag may move the interface and has no verified final pointer location.
  return end ? undefined : aim;
}

export async function performAirplayPointer({
  frame, latest, active, send, target, end, calibratedGeometry, maxFrameAge, decodeFrame, lastTarget,
}) {
  const reference = decodeFrame(frame);
  const baseline = decodeFrame(latest() ?? frame);
  compareGeometry(reference, baseline);
  const context = { latest, active, decodeFrame };
  const needsCalibration = calibratedGeometry !== reference.geometry;
  const stale = Date.now() - frame.timestamp > maxFrameAge;
  const alreadyThere = lastTarget && Math.hypot(lastTarget.x - target.x, lastTarget.y - target.y) < 0.006;
  let beforeTarget = baseline;
  let probe;

  if (needsCalibration || stale) {
    // Two separate points make it possible to check that iOS is accepting
    // the absolute report before sending the first press.
    probe = { x: target.x < 0.78 ? target.x + 0.12 : target.x - 0.12, y: target.y };
    await send(position(probe));
    await delay(positionSettleMs);
    beforeTarget = await waitForFrame(context, baseline.timestamp, Date.now() + 260, sample => {
      compareGeometry(reference, sample);
      return pointerChange(baseline, sample, probe);
    }) ?? decodeFrame(latest() ?? frame);
    compareGeometry(reference, beforeTarget);
  }

  await send(position(target));
  await delay(positionSettleMs);
  const atTarget = needsCalibration || stale || !alreadyThere
    ? await waitForFrame(context, beforeTarget.timestamp, Date.now() + 680, sample => {
      compareGeometry(reference, sample);
      return pointerChange(beforeTarget, sample, target) &&
        (needsCalibration ? pointerChange(beforeTarget, sample, probe) : true);
    })
    : decodeFrame(latest() ?? frame);
  if (!atTarget) throw pointerUnavailable();
  requireUnchangedTarget(reference, atTarget, target);
  await clickOrDrag({ send, target, end, move: eased => send(position({
    x: target.x + (end.x - target.x) * eased,
    y: target.y + (end.y - target.y) * eased,
  })) });
  return reference.geometry;
}
