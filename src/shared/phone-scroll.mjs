function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function axisRange({ cursor, distance, size, margin }) {
  if (!distance || size < 2) return null;
  const minPos = Math.min(margin, Math.floor((size - 1) / 2));
  const maxPos = Math.max(minPos, size - 1 - minPos);
  let from = clamp(Math.round(cursor - distance * 0.35), minPos, maxPos);
  let to = from + distance;
  if (to < minPos) {
    from += minPos - to;
    to = minPos;
  } else if (to > maxPos) {
    from -= to - maxPos;
    to = maxPos;
  }
  from = clamp(Math.round(from), 0, size - 1);
  to = clamp(Math.round(to), 0, size - 1);
  return { from, to };
}

/**
 * Converts wheel deltas (matching VideoCanvas where dy > 0 means scrolling UP)
 * into a safe touch-drag segment inside the active video frame.
 */
export function computeScrollDrag({ x, y, dx, dy, width, height }) {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width < 2 || height < 2) return null;
  if (!Number.isFinite(dx) || !Number.isFinite(dy) || !Number.isFinite(x) || !Number.isFinite(y)) return null;
  if (Math.hypot(dx, dy) < 0.05) return null;

  let effDx = dx;
  let effDy = dy;
  if (Math.abs(dy) >= Math.abs(dx) * 0.8) {
    effDx = 0;
  } else if (Math.abs(dx) >= Math.abs(dy) * 0.8) {
    effDy = 0;
  }

  const marginX = Math.min(Math.max(8, Math.round(width * 0.1)), Math.floor((width - 2) / 2));
  const marginY = Math.min(Math.max(8, Math.round(height * 0.1)), Math.floor((height - 2) / 2));
  const spanX = Math.max(0, width - 1 - 2 * marginX);
  const spanY = Math.max(0, height - 1 - 2 * marginY);

  let distX = 0;
  if (effDx !== 0 && spanX > 0) {
    const minDist = Math.min(spanX, Math.max(48, Math.round(width * 0.16)));
    const maxDist = Math.min(spanX, Math.round(width * 0.6));
    const rawDist = Math.round(Math.abs(effDx) * width * 0.24);
    distX = Math.sign(effDx) * clamp(rawDist, minDist, Math.max(minDist, maxDist));
  }

  let distY = 0;
  if (effDy !== 0 && spanY > 0) {
    const minDist = Math.min(spanY, Math.max(64, Math.round(height * 0.14)));
    const maxDist = Math.min(spanY, Math.round(height * 0.55));
    const rawDist = Math.round(Math.abs(effDy) * height * 0.2);
    distY = Math.sign(effDy) * clamp(rawDist, minDist, Math.max(minDist, maxDist));
  }

  const cursorX = clamp(Math.round(x), 0, width - 1);
  const cursorY = clamp(Math.round(y), 0, height - 1);
  const rx = axisRange({ cursor: cursorX, distance: distX, size: width, margin: marginX }) ?? { from: cursorX, to: cursorX };
  const ry = axisRange({ cursor: cursorY, distance: distY, size: height, margin: marginY }) ?? { from: cursorY, to: cursorY };

  if (rx.from === rx.to && ry.from === ry.to) return null;
  return {
    from: { x: rx.from, y: ry.from },
    to: { x: rx.to, y: ry.to },
    steps: 6,
    durationMs: 110,
  };
}
