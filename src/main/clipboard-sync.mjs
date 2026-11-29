export const MAX_CLIPBOARD_SYNC_BYTES = 64 * 1024;

function validText(text) {
  return typeof text === 'string' && text.length > 0 && Buffer.byteLength(text, 'utf8') <= MAX_CLIPBOARD_SYNC_BYTES;
}

function canSyncDevice(device) {
  return Boolean(
    device &&
    device.platform === 'android' &&
    device.status === 'online' &&
    !device.owner &&
    !device.takingOver &&
    !device.busy &&
    !device.gesture,
  );
}

/**
 * Keeps the focused Android phone's clipboard in sync with the host clipboard
 * without disturbing AI sessions, snapshots, or ongoing touch gestures.
 */
export function createClipboardSync({
  readClipboard,
  writeClipboard,
  getFocusedDevice,
  setDeviceClipboard,
  isWindowActive = () => true,
  pollIntervalMs = 700,
}) {
  let lastHostText = null;
  const lastDeviceText = new Map();
  let syncing = false;
  let stopped = false;
  let timer = null;

  function onDeviceClipboard(device, text) {
    if (stopped || !validText(text)) return false;
    const focused = getFocusedDevice();
    if (!focused || focused.id !== device?.id || !canSyncDevice(focused)) return false;

    lastDeviceText.set(device.id, text);
    let current = '';
    try {
      current = readClipboard() ?? '';
    } catch {
      current = '';
    }
    if (text === lastHostText || text === current) {
      lastHostText = text;
      return false;
    }
    lastHostText = text;
    try {
      writeClipboard(text);
      return true;
    } catch {
      return false;
    }
  }

  async function syncHostToDevice({ force = false } = {}) {
    if (stopped || syncing) return false;
    const device = getFocusedDevice();
    if (!canSyncDevice(device)) return false;

    let text = '';
    try {
      text = readClipboard() ?? '';
    } catch {
      return false;
    }
    if (!validText(text)) return false;

    if (!force && text === lastHostText && lastDeviceText.get(device.id) === text) return false;
    if (lastDeviceText.get(device.id) === text) {
      lastHostText = text;
      return false;
    }

    syncing = true;
    try {
      const result = await setDeviceClipboard(device.id, text);
      if (result?.status === 'acknowledged') {
        lastHostText = text;
        lastDeviceText.set(device.id, text);
        return true;
      }
      return false;
    } catch {
      return false;
    } finally {
      syncing = false;
    }
  }

  function onFocusChanged() {
    void syncHostToDevice({ force: true });
  }

  function onSessionReady(device) {
    if (getFocusedDevice()?.id === device?.id) {
      void syncHostToDevice({ force: true });
    }
  }

  function onDeviceDisconnected(deviceId) {
    lastDeviceText.delete(deviceId);
  }

  function start() {
    if (stopped || timer) return;
    timer = setInterval(() => {
      if (isWindowActive()) void syncHostToDevice();
    }, pollIntervalMs);
    timer.unref?.();
  }

  function stop() {
    stopped = true;
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
  }

  return {
    onDeviceClipboard,
    syncHostToDevice,
    onFocusChanged,
    onSessionReady,
    onDeviceDisconnected,
    start,
    stop,
  };
}
