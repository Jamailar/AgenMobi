import { setTimeout as delay } from 'node:timers/promises';
import { fault } from '../shared/contracts.mjs';
import { shellAdb } from './adb.mjs';

function parsePolicy(output) {
  const lines = output.split(/\r?\n/);
  const header = lines.findIndex(line => /^[ \t]*KeyguardServiceDelegate:?[ \t]*$/.test(line));
  if (header < 0) return null;
  const indent = lines[header].match(/^[ \t]*/)[0].length;
  const fields = new Map();
  for (const line of lines.slice(header + 1)) {
    if (!line.trim()) continue;
    if (line.match(/^[ \t]*/)[0].length <= indent) break;
    const entry = line.trim().match(/^(\w+)=(\w+)$/);
    if (entry) fields.set(entry[1], entry[2]);
  }
  const showing = fields.get('showing');
  const restricted = fields.get('inputRestricted');
  const screen = fields.get('screenState');
  const interactive = fields.get('interactiveState');
  if (!['true', 'false'].includes(showing) || !['true', 'false'].includes(restricted) ||
      !['SCREEN_STATE_ON', 'SCREEN_STATE_OFF', 'SCREEN_STATE_TURNING_ON', 'SCREEN_STATE_TURNING_OFF'].includes(screen)) return null;
  return {
    awake: screen === 'SCREEN_STATE_ON' && (!interactive || interactive === 'INTERACTIVE_STATE_AWAKE'),
    locked: showing === 'true' || restricted === 'true' || fields.get('mIsShowing') === 'true' || fields.get('mSimSecure') === 'true',
    dismissible: fields.get('secure') === 'false' && fields.get('mSimSecure') === 'false',
  };
}

export async function ensureScreenReady({ adbPath, transportId, check, recover = true }) {
  async function run(args) {
    check();
    const result = await shellAdb({ adbPath, transportId, args, timeoutMs: 2200, maxBytes: 256 * 1024 });
    check();
    return result;
  }
  async function read() {
    const state = parsePolicy(await run(['dumpsys', 'window', 'policy']));
    if (!state) throw fault('SCREEN_STATE_UNAVAILABLE', '无法确认手机的亮屏和锁屏状态');
    return state;
  }
  async function waitFor(ready) {
    let current;
    for (let attempt = 0; attempt < 6; attempt++) {
      if (attempt) await delay(150);
      current = await read();
      if (ready(current)) break;
    }
    return current;
  }

  let state = await read();
  let recovered = false;
  if (!state.awake && recover) {
    // WAKEUP is idempotent, unlike the POWER key.
    await run(['input', 'keyevent', 'KEYCODE_WAKEUP']);
    state = await waitFor(current => current.awake);
    recovered = true;
  }
  if (state.locked && state.awake && state.dismissible && recover) {
    await run(['wm', 'dismiss-keyguard']);
    state = await waitFor(current => !current.locked);
    recovered = true;
  }
  if (state.locked) throw fault('DEVICE_LOCKED', '请在手机上解锁，再重新获取画面');
  if (!state.awake) throw fault('SCREEN_ASLEEP', '手机屏幕尚未唤醒，请重新获取画面');
  return recovered;
}
