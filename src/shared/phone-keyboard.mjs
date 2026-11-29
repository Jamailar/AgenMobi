const MAX_TEXT_CHUNK = 4096;
const MAX_PENDING_ITEMS = 16;

/** Returns true when a keydown event belongs to an active IME composition. */
export function isImeEvent(event) {
  return Boolean(event?.isComposing || event?.key === 'Process' || event?.keyCode === 229);
}

const SYSTEM_COMBOS = {
  '1': 'BACK',
  '2': 'HOME',
  '3': 'RECENTS',
  ArrowUp: 'VOLUME_UP',
  ArrowDown: 'VOLUME_DOWN',
};

const REPEATABLE_KEYS = {
  Backspace: { key: 'DELETE', allowShift: false },
  Delete: { key: 'FORWARD_DELETE', allowShift: false },
  ' ': { key: 'SPACE', allowShift: false },
  ArrowUp: { key: 'ARROW_UP', allowShift: true },
  ArrowDown: { key: 'ARROW_DOWN', allowShift: true },
  ArrowLeft: { key: 'ARROW_LEFT', allowShift: true },
  ArrowRight: { key: 'ARROW_RIGHT', allowShift: true },
  PageUp: { key: 'PAGE_UP', allowShift: false },
  PageDown: { key: 'PAGE_DOWN', allowShift: false },
};

const SINGLE_KEYS = {
  Enter: { key: 'ENTER', allowShift: true },
  Tab: { key: 'TAB', allowShift: true },
  Home: { key: 'MOVE_HOME', allowShift: true },
  End: { key: 'MOVE_END', allowShift: true },
};

/** Maps a browser keyboard event to an Android phone control action, or ignores it. */
export function mapPhoneKeyEvent(event, { isMac = false } = {}) {
  if (!event || isImeEvent(event)) return { action: 'ignore' };

  const primary = isMac ? Boolean(event.metaKey) : Boolean(event.ctrlKey);
  const otherMod = isMac ? Boolean(event.ctrlKey) : Boolean(event.metaKey);
  const alt = Boolean(event.altKey);
  const shift = Boolean(event.shiftKey);
  const repeat = Boolean(event.repeat);

  if (event.key === 'Escape' && !primary && !otherMod && !alt && !shift) {
    return { action: 'close' };
  }

  if (primary && !otherMod && !alt) {
    if (repeat) return { action: 'ignore' };
    if (!shift && Object.hasOwn(SYSTEM_COMBOS, event.key)) {
      return { action: 'key', key: SYSTEM_COMBOS[event.key], shift: false, repeat: false };
    }
    const lower = typeof event.key === 'string' ? event.key.toLowerCase() : '';
    if (!shift && lower === 'a') return { action: 'key', key: 'SELECT_ALL', shift: false, repeat: false };
    if (!shift && lower === 'c') return { action: 'key', key: 'COPY', shift: false, repeat: false };
    if (!shift && lower === 'x') return { action: 'key', key: 'CUT', shift: false, repeat: false };
    if (!shift && lower === 'z') return { action: 'key', key: 'UNDO', shift: false, repeat: false };
    if (shift && lower === 'z') return { action: 'key', key: 'REDO', shift: false, repeat: false };
    if (!isMac && !shift && lower === 'y') return { action: 'key', key: 'REDO', shift: false, repeat: false };
    return { action: 'ignore' };
  }

  if (!primary && !otherMod && !alt) {
    if (Object.hasOwn(REPEATABLE_KEYS, event.key)) {
      const spec = REPEATABLE_KEYS[event.key];
      return { action: 'key', key: spec.key, shift: spec.allowShift ? shift : false, repeat };
    }
    if (Object.hasOwn(SINGLE_KEYS, event.key)) {
      if (repeat) return { action: 'ignore' };
      const spec = SINGLE_KEYS[event.key];
      return { action: 'key', key: spec.key, shift: spec.allowShift ? shift : false, repeat: false };
    }
  }

  return { action: 'ignore' };
}

/**
 * Serializes phone text and key injections in strict FIFO order while coalescing
 * consecutive text chunks and dropping duplicate key-repeat bursts under backpressure.
 */
export function createKeyboardQueue({ sendText, sendKey, onError }) {
  const pending = [];
  let running = false;
  let generation = 0;

  function start() {
    if (running || pending.length === 0) return;
    running = true;
    void drain(generation);
  }

  async function drain(activeGeneration) {
    try {
      while (activeGeneration === generation && pending.length > 0) {
        const item = pending.shift();
        try {
          if (item.kind === 'text') await sendText(item.text);
          else await sendKey(item.key, item.shift);
        } catch (error) {
          if (activeGeneration === generation) onError?.(error);
        }
      }
    } finally {
      if (activeGeneration === generation) {
        running = false;
        if (pending.length > 0) start();
      }
    }
  }

  function pushTextChunk(chunk) {
    const last = pending[pending.length - 1];
    if (last && last.kind === 'text' && last.text.length + chunk.length <= MAX_TEXT_CHUNK) {
      last.text += chunk;
      return;
    }
    if (pending.length >= MAX_PENDING_ITEMS) {
      const repeatIndex = pending.findIndex(item => item.kind === 'key' && item.repeat);
      if (repeatIndex >= 0) pending.splice(repeatIndex, 1);
      else pending.shift();
    }
    pending.push({ kind: 'text', text: chunk });
  }

  function enqueueText(text) {
    if (typeof text !== 'string' || !text.length) return;
    for (let offset = 0; offset < text.length; offset += MAX_TEXT_CHUNK) {
      pushTextChunk(text.slice(offset, offset + MAX_TEXT_CHUNK));
    }
    start();
  }

  function enqueueKey({ key, shift = false, repeat = false }) {
    if (repeat && pending.some(item => item.kind === 'key' && item.key === key && item.shift === shift && item.repeat)) {
      return;
    }
    if (pending.length >= MAX_PENDING_ITEMS) {
      if (repeat) return;
      const repeatIndex = pending.findIndex(item => item.kind === 'key' && item.repeat);
      if (repeatIndex >= 0) pending.splice(repeatIndex, 1);
      else pending.shift();
    }
    pending.push({ kind: 'key', key, shift: Boolean(shift), repeat: Boolean(repeat) });
    start();
  }

  function clear() {
    generation += 1;
    pending.length = 0;
    running = false;
  }

  return { enqueueText, enqueueKey, clear };
}
