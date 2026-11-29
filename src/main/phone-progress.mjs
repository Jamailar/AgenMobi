const MAX_REPEAT = 3;
const HISTORY_SIZE = 12;
const SUPPORTED_KEYS = new Set(['BACK', 'HOME', 'RECENTS']);

/** Ignore small visual changes such as a blinking caret, but retain scrolling and page changes. */
function similarPage(left, right) {
  if (!left || !right || left.length !== right.length) return false;
  let changed = 0;
  const allowed = Math.floor(left.length / 4 * 0.025);
  for (let index = 0; index < left.length; index += 4) {
    const difference = Math.abs(left[index] - right[index]) + Math.abs(left[index + 1] - right[index + 1]) +
      Math.abs(left[index + 2] - right[index + 2]);
    if (difference > 36 && ++changed > allowed) return false;
  }
  return true;
}

function operation(name, args, { width, height }) {
  if (name === 'press_key' && SUPPORTED_KEYS.has(args.key)) return { name, direction: args.key };
  if (name === 'tap' || name === 'long_press') return { name, x: args.x / width, y: args.y / height };
  if (name === 'swipe') {
    const dx = (args.toX - args.fromX) / width;
    const dy = (args.toY - args.fromY) / height;
    const direction = Math.abs(dx) > Math.abs(dy) ? (dx >= 0 ? 'right' : 'left') : (dy >= 0 ? 'down' : 'up');
    return { name, direction, x: args.fromX / width, y: args.fromY / height };
  }
}

function similarOperation(left, right) {
  if (left.name !== right.name || left.direction !== right.direction) return false;
  if (left.x === undefined) return true;
  const tolerance = left.name === 'swipe' ? 0.12 : 0.035;
  return Math.abs(left.x - right.x) <= tolerance && Math.abs(left.y - right.y) <= tolerance;
}

/** Compare only recent, dispatched operations, including short loops across two screens. */
export function createPhoneProgress() {
  const recent = [];
  function inspect(name, args, screen) {
    if (!screen?.progressPixels?.length || !screen.width || !screen.height) return;
    const action = operation(name, args, screen);
    if (!action) return;
    const repeats = recent.filter(entry => similarOperation(entry.action, action) &&
      similarPage(entry.screen.progressPixels, screen.progressPixels)).length;
    return { action, screen, stopped: repeats >= MAX_REPEAT };
  }
  function dispatched(attempt) {
    if (!attempt) return;
    recent.push(attempt);
    if (recent.length > HISTORY_SIZE) recent.shift();
  }
  return { inspect, dispatched };
}
