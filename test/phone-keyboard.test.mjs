import assert from 'node:assert/strict';
import test from 'node:test';
import { createControl } from '../src/main/control.mjs';
import { shouldInjectAsciiText } from '../src/main/mirror.mjs';
import { deviceKey, key } from '../src/shared/contracts.mjs';
import { createKeyboardQueue, isImeEvent, mapPhoneKeyEvent } from '../src/shared/phone-keyboard.mjs';

test('mapPhoneKeyEvent maps Mac and non-Mac keys while ignoring IME and OS combos', () => {
  assert.deepEqual(mapPhoneKeyEvent({ key: 'Backspace', repeat: true }, { isMac: true }), {
    action: 'key', key: 'DELETE', shift: false, repeat: true,
  });
  assert.deepEqual(mapPhoneKeyEvent({ key: 'Delete', repeat: true }, { isMac: true }), {
    action: 'key', key: 'FORWARD_DELETE', shift: false, repeat: true,
  });
  assert.deepEqual(mapPhoneKeyEvent({ key: ' ', shiftKey: true }, { isMac: true }), {
    action: 'key', key: 'SPACE', shift: false, repeat: false,
  });
  assert.deepEqual(mapPhoneKeyEvent({ key: 'Enter', shiftKey: true }, { isMac: true }), {
    action: 'key', key: 'ENTER', shift: true, repeat: false,
  });
  assert.deepEqual(mapPhoneKeyEvent({ key: 'Enter', repeat: true }, { isMac: true }), { action: 'ignore' });
  assert.deepEqual(mapPhoneKeyEvent({ key: 'Tab', shiftKey: true }, { isMac: false }), {
    action: 'key', key: 'TAB', shift: true, repeat: false,
  });
  assert.deepEqual(mapPhoneKeyEvent({ key: 'ArrowLeft', shiftKey: true, repeat: true }, { isMac: true }), {
    action: 'key', key: 'ARROW_LEFT', shift: true, repeat: true,
  });
  assert.deepEqual(mapPhoneKeyEvent({ key: 'Home', shiftKey: true }, { isMac: true }), {
    action: 'key', key: 'MOVE_HOME', shift: true, repeat: false,
  });
  assert.deepEqual(mapPhoneKeyEvent({ key: 'End' }, { isMac: true }), {
    action: 'key', key: 'MOVE_END', shift: false, repeat: false,
  });
  assert.deepEqual(mapPhoneKeyEvent({ key: 'PageUp', repeat: true }, { isMac: true }), {
    action: 'key', key: 'PAGE_UP', shift: false, repeat: true,
  });
  assert.deepEqual(mapPhoneKeyEvent({ key: 'PageDown' }, { isMac: true }), {
    action: 'key', key: 'PAGE_DOWN', shift: false, repeat: false,
  });

  // System shortcuts on Mac vs Windows/Linux
  assert.deepEqual(mapPhoneKeyEvent({ key: '1', metaKey: true }, { isMac: true }), {
    action: 'key', key: 'BACK', shift: false, repeat: false,
  });
  assert.deepEqual(mapPhoneKeyEvent({ key: '2', ctrlKey: true }, { isMac: false }), {
    action: 'key', key: 'HOME', shift: false, repeat: false,
  });
  assert.deepEqual(mapPhoneKeyEvent({ key: '3', metaKey: true }, { isMac: true }), {
    action: 'key', key: 'RECENTS', shift: false, repeat: false,
  });
  assert.deepEqual(mapPhoneKeyEvent({ key: 'ArrowUp', metaKey: true }, { isMac: true }), {
    action: 'key', key: 'VOLUME_UP', shift: false, repeat: false,
  });
  assert.deepEqual(mapPhoneKeyEvent({ key: 'ArrowDown', ctrlKey: true }, { isMac: false }), {
    action: 'key', key: 'VOLUME_DOWN', shift: false, repeat: false,
  });

  // Editing shortcuts
  assert.deepEqual(mapPhoneKeyEvent({ key: 'A', metaKey: true }, { isMac: true }), {
    action: 'key', key: 'SELECT_ALL', shift: false, repeat: false,
  });
  assert.deepEqual(mapPhoneKeyEvent({ key: 'c', ctrlKey: true }, { isMac: false }), {
    action: 'key', key: 'COPY', shift: false, repeat: false,
  });
  assert.deepEqual(mapPhoneKeyEvent({ key: 'x', metaKey: true }, { isMac: true }), {
    action: 'key', key: 'CUT', shift: false, repeat: false,
  });
  assert.deepEqual(mapPhoneKeyEvent({ key: 'z', metaKey: true }, { isMac: true }), {
    action: 'key', key: 'UNDO', shift: false, repeat: false,
  });
  assert.deepEqual(mapPhoneKeyEvent({ key: 'Z', metaKey: true, shiftKey: true }, { isMac: true }), {
    action: 'key', key: 'REDO', shift: false, repeat: false,
  });
  assert.deepEqual(mapPhoneKeyEvent({ key: 'y', ctrlKey: true }, { isMac: false }), {
    action: 'key', key: 'REDO', shift: false, repeat: false,
  });
  assert.deepEqual(mapPhoneKeyEvent({ key: 'y', metaKey: true }, { isMac: true }), { action: 'ignore' });

  // Escape closes detail view; paste, OS combos, printable chars, and IME events are ignored
  assert.deepEqual(mapPhoneKeyEvent({ key: 'Escape' }, { isMac: true }), { action: 'close' });
  assert.deepEqual(mapPhoneKeyEvent({ key: 'v', metaKey: true }, { isMac: true }), { action: 'ignore' });
  assert.deepEqual(mapPhoneKeyEvent({ key: 'w', metaKey: true }, { isMac: true }), { action: 'ignore' });
  assert.deepEqual(mapPhoneKeyEvent({ key: 'q', metaKey: true }, { isMac: true }), { action: 'ignore' });
  assert.deepEqual(mapPhoneKeyEvent({ key: 'a' }, { isMac: true }), { action: 'ignore' });

  assert.equal(isImeEvent({ isComposing: true }), true);
  assert.equal(isImeEvent({ key: 'Process' }), true);
  assert.equal(isImeEvent({ keyCode: 229 }), true);
  assert.deepEqual(mapPhoneKeyEvent({ key: 'Enter', isComposing: true }, { isMac: true }), { action: 'ignore' });
  assert.deepEqual(mapPhoneKeyEvent({ key: 'Escape', keyCode: 229 }, { isMac: true }), { action: 'ignore' });
  assert.deepEqual(mapPhoneKeyEvent({ key: 'Process' }, { isMac: true }), { action: 'ignore' });
});

test('createKeyboardQueue preserves FIFO order, coalesces text and repeat bursts, and clears', async () => {
  const sent = [];
  let releaseFirst;
  const firstPending = new Promise(resolve => { releaseFirst = resolve; });
  let first = true;
  const queue = createKeyboardQueue({
    sendText: async text => {
      sent.push({ kind: 'text', text });
      if (first) {
        first = false;
        await firstPending;
      }
    },
    sendKey: async (keyName, shift) => {
      sent.push({ kind: 'key', key: keyName, shift });
    },
  });

  queue.enqueueText('a');
  // In-flight first item blocks drain; subsequent queued items are buffered and coalesced.
  queue.enqueueText('b');
  queue.enqueueText('c');
  queue.enqueueKey({ key: 'DELETE', repeat: true });
  queue.enqueueKey({ key: 'DELETE', repeat: true });
  queue.enqueueKey({ key: 'DELETE', repeat: true });
  queue.enqueueText('d');
  queue.enqueueText('e');
  queue.enqueueKey({ key: 'ENTER', shift: true, repeat: false });

  releaseFirst();
  await new Promise(resolve => setTimeout(resolve, 10));

  assert.deepEqual(sent, [
    { kind: 'text', text: 'a' },
    { kind: 'text', text: 'bc' },
    { kind: 'key', key: 'DELETE', shift: false },
    { kind: 'text', text: 'de' },
    { kind: 'key', key: 'ENTER', shift: true },
  ]);

  // Verify clear() drops pending items while in-flight call finishes cleanly.
  let releaseSecond;
  const secondPending = new Promise(resolve => { releaseSecond = resolve; });
  const clearedSent = [];
  const queue2 = createKeyboardQueue({
    sendText: async text => {
      clearedSent.push(text);
      await secondPending;
    },
    sendKey: async keyName => { clearedSent.push(keyName); },
  });
  queue2.enqueueText('x');
  queue2.enqueueKey({ key: 'SPACE' });
  queue2.clear();
  releaseSecond();
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.deepEqual(clearedSent, ['x']);
});

test('shouldInjectAsciiText gates scrcpy injectText to printable ASCII <= 300 chars', () => {
  assert.equal(shouldInjectAsciiText('hello world! 123 ~'), true);
  assert.equal(shouldInjectAsciiText('a'.repeat(300)), true);
  assert.equal(shouldInjectAsciiText(''), false);
  assert.equal(shouldInjectAsciiText('a'.repeat(301)), false);
  assert.equal(shouldInjectAsciiText('hello\nworld'), false);
  assert.equal(shouldInjectAsciiText('你好'), false);
  assert.equal(shouldInjectAsciiText('，。'), false);
  assert.equal(shouldInjectAsciiText('hi 😀'), false);
});

test('contracts.mjs expands deviceKey without changing MCP key enum', () => {
  assert.deepEqual(key.options, ['HOME', 'BACK', 'ENTER', 'RECENTS', 'DELETE']);
  for (const name of [
    'FORWARD_DELETE', 'SPACE', 'TAB', 'ARROW_UP', 'ARROW_DOWN', 'ARROW_LEFT', 'ARROW_RIGHT',
    'MOVE_HOME', 'MOVE_END', 'PAGE_UP', 'PAGE_DOWN', 'SELECT_ALL', 'COPY', 'CUT', 'UNDO', 'REDO',
  ]) {
    assert.equal(deviceKey.parse(name), name);
  }
});

test('control.typeText and control.pressKey dispatch to session and broadcast to group', async () => {
  const calls = new Map();
  const makeDevice = (id, withTypeText) => {
    const events = [];
    calls.set(id, events);
    const session = {
      async pointer(value) { events.push({ method: 'pointer', value }); return { status: 'sent' }; },
      async paste(text) { events.push({ method: 'paste', text }); return { status: 'acknowledged' }; },
      async pressKey(...args) { events.push({ method: 'pressKey', args }); return { status: 'sent' }; },
      ...(withTypeText ? {
        async typeText(text) { events.push({ method: 'typeText', text }); return { status: 'sent' }; },
      } : {}),
    };
    return [id, {
      id, platform: 'android', record: { name: id, aliases: [{ serial: id }] },
      row: { serial: id, transportId: id === 'a' ? 1 : 2 }, status: 'online', epoch: 1,
      size: { width: 1080, height: 2400 }, rotation: 0, geometryRevision: 1,
      writeRevision: 0, permissionRevision: 0, humanAt: 0, owner: null, snapshot: null,
      tail: Promise.resolve(), queued: 0, cast: { session }, gesture: null, busy: false, takingOver: false,
    }];
  };

  const devices = new Map([makeDevice('a', true), makeDevice('b', false)]);
  const sessions = {
    sync() {},
    async waitForCast(device, check) { check?.(); return device.cast; },
    async refreshGeometry(device) { return { ...device.size, rotation: device.rotation, revision: device.geometryRevision }; },
  };
  const control = createControl({ devices, sessions, changed() {} });

  await control.typeText({ deviceId: 'a', text: 'hi' });
  await control.typeText({ deviceId: 'b', text: 'fallback' });
  await control.pressKey({ deviceId: 'a', key: 'SPACE' });
  await control.pressKey({ deviceId: 'a', key: 'ARROW_RIGHT', shift: true });

  assert.deepEqual(calls.get('a'), [
    { method: 'typeText', text: 'hi' },
    { method: 'pressKey', args: ['SPACE'] },
    { method: 'pressKey', args: ['ARROW_RIGHT', { shift: true }] },
  ]);
  assert.deepEqual(calls.get('b'), [
    { method: 'paste', text: 'fallback' },
  ]);

  await control.startGroup({ groupId: 'g1', leaderId: 'a', memberIds: ['a', 'b'] });
  await control.typeText({ deviceId: 'a', text: 'sync' });
  assert.deepEqual(calls.get('a').at(-1), { method: 'typeText', text: 'sync' });
  assert.deepEqual(calls.get('b').at(-1), { method: 'paste', text: 'sync' });
  control.stopGroup();
});
