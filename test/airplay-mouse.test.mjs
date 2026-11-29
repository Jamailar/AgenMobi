import assert from 'node:assert/strict';
import test from 'node:test';
import { createAirplayControllers, createAirplayMouse } from '../src/main/airplay-mouse.mjs';

const board = 'AABBCCDDEEFF';
const first = '111122223333';
const second = '444455556666';
const path = '/dev/cu.usbmodem-test';

function fixture() {
  const state = { peers: [first, second], mode: 'multi', token: 'ABCDEF0123456789', identified: board,
    peerReply: undefined, versionReply: 'Pointer 3', writes: [], opens: 0 };
  async function openPort() {
    state.opens++;
    let input = '';
    let closed = false;
    return {
      async read(buffer) {
        if (closed) throw new Error('closed');
        if (!input) throw Object.assign(new Error('retry'), { code: 'EAGAIN' });
        const bytesRead = buffer.write(input);
        input = input.slice(bytesRead);
        return { bytesRead };
      },
      async write(bytes, offset, length) {
        const command = bytes.toString('ascii', offset, offset + length).trim();
        state.writes.push(command);
        const reply = command === '#' ? `C3 ${state.identified}` : command === '@'
          ? state.peerReply ?? (state.mode === 'legacy' ? 'ERR unknown command' : `PEERS ${state.peers.join(',') || '-'}`)
          : command === 'v' ? state.versionReply
          : command === '?' ? `BLE paired ${state.token}` : 'OK';
        input += reply + '\n';
        return { bytesWritten: length };
      },
      async close() { closed = true; },
    };
  }
  const createSerial = options => createAirplayMouse({ ...options, openPort });
  const serial = createSerial({ devicePath: path, controllerId: board });
  return { state, serial, createSerial };
}

test('two peers share a queue and every movement/click is explicitly targeted', async t => {
  const { state, serial } = fixture();
  t.after(() => serial.close());
  assert.equal(await serial.status(), true);
  assert.deepEqual(serial.peers(), [first, second]);
  await Promise.all([
    serial.send('w', first, () => true, first),
    serial.send('d', second, () => true, second),
    serial.send('c', first, () => true, first),
  ]);
  assert.deepEqual(state.writes, ['#', '@', 'v', '@', `w ${first}`, '@', `d ${second}`, '@', `c ${first}`]);
  assert.equal(state.opens, 1);
  assert.equal(serial.token(), undefined, 'a multi-peer board is never an untargeted endpoint');
});

test('system buttons address the verified peer and require the compatible firmware', async t => {
  const { state, serial } = fixture();
  t.after(() => serial.close());
  const home = { type: 'system', button: 2 };
  const appSwitcher = { type: 'system', button: 3 };
  await assert.rejects(serial.send(home, first, () => true, first), /系统按钮/);
  state.versionReply = 'Pointer 4';
  await serial.status();
  await Promise.all([
    serial.send(home, first, () => true, first),
    serial.send(appSwitcher, second, () => true, second),
  ]);
  await assert.rejects(serial.send(home, second, () => true, first), { code: 'PAIRING_REQUIRED' });
  await assert.rejects(serial.send(appSwitcher, second, () => false, second), /已停止|已过期/);
  await assert.rejects(serial.send({ type: 'position', x: 0, y: 0 }, first, () => true, first), /更新 ESP32/);
  assert.throws(() => serial.send({ type: 'system', button: 1 }, first, () => true, first), TypeError);
  assert.deepEqual(state.writes.filter(command => command.startsWith('k ')), [`k 2 ${first}`, `k 3 ${second}`]);
  assert.equal(state.writes.some(command => command.startsWith('p ')), false);
});

test('disconnect removes only that peer and queued input cannot move another peer', async t => {
  const { state, serial } = fixture();
  t.after(() => serial.close());
  await serial.status();
  const sending = serial.send('a', first, () => true, first);
  state.peers = [second];
  await assert.rejects(sending, { code: 'PAIRING_REQUIRED' });
  assert.equal(state.writes.some(command => command.startsWith('a')), false);
  await serial.status();
  assert.equal(serial.token(first), undefined);
  assert.equal(serial.token(second), second);
  state.peers = [first, second];
  await serial.status();
  assert.equal(serial.token(first), first, 'reconnection retains the logical endpoint identity');
});

test('wrong token and stopped-screen checks reject input before writing', async t => {
  const { state, serial } = fixture();
  t.after(() => serial.close());
  await serial.status();
  await assert.rejects(serial.send('c', second, () => true, first), { code: 'PAIRING_REQUIRED' });
  await serial.status();
  await assert.rejects(serial.send('w', first, () => false, first), /已停止|已过期/);
  assert.equal(state.writes.some(command => /^[wasdc](?: |$)/.test(command)), false);
});

test('legacy compatibility requires exact unsupported response and retains click token', async t => {
  const { state, serial } = fixture();
  t.after(() => serial.close());
  state.mode = 'legacy';
  await serial.status();
  assert.equal(serial.mode(), 'legacy');
  const oldToken = serial.token();
  await serial.send('w', oldToken, () => true);
  await serial.send('c', oldToken, () => true);
  assert.ok(state.writes.includes('w'));
  assert.ok(state.writes.includes(`c ${oldToken}`));
  state.token = '9876543210ABCDEF';
  await assert.rejects(serial.send('d', oldToken, () => true), { code: 'PAIRING_REQUIRED' });
  assert.ok(!state.writes.includes('d'));
});

test('invalid PEERS does not fall back and an established multi board cannot downgrade', async t => {
  const { state, serial } = fixture();
  t.after(() => serial.close());
  state.peerReply = 'PEERS not-valid';
  assert.equal(await serial.status(), false);
  assert.equal(serial.mode(), undefined);
  assert.ok(!state.writes.includes('?'));
  state.peerReply = undefined;
  await serial.status();
  state.peerReply = 'ERR unknown command';
  assert.equal(await serial.status(), false);
  assert.equal(serial.mode(), 'multi');
  assert.ok(!state.writes.includes('?'));
});

test('legacy board that upgrades to multi never emits untargeted movement', async t => {
  const { state, serial } = fixture();
  t.after(() => serial.close());
  state.mode = 'legacy';
  await serial.status();
  const oldToken = serial.token();
  state.mode = 'multi';
  await assert.rejects(serial.send('w', oldToken, () => true), { code: 'PAIRING_REQUIRED' });
  assert.equal(serial.mode(), 'multi');
  assert.ok(!state.writes.includes('w'));
});

test('board identity mismatch prevents peer discovery and input', async t => {
  const { state, serial } = fixture();
  t.after(() => serial.close());
  state.identified = '000000000000';
  assert.equal(await serial.status(), false);
  assert.deepEqual(state.writes, ['#']);
});

test('controller discovery exposes stable unique peer endpoints and keeps multi-only across USB replug', async t => {
  const { state, serial, createSerial } = fixture();
  await serial.close();
  let connected = true;
  const controllers = createAirplayControllers({ changed() {}, createSerial,
    discover: async () => connected ? [{ id: board, path, label: 'C3 test' }] : [] });
  t.after(() => controllers.close());
  await controllers.refresh();
  assert.deepEqual(controllers.list().map(item => item.id), [`${board}:${first}`, `${board}:${second}`]);
  assert.equal(controllers.list()[0].label, 'C3 test · iPhone 223333');
  assert.equal(controllers.version(`${board}:${first}`), 3);
  assert.equal(controllers.version(board), 0);
  state.peers = [first, 'AAAAAA223333'];
  await controllers.refresh();
  assert.equal(controllers.list()[0].label, `C3 test · iPhone ${first}`, 'colliding short IDs show full peer IDs');
  assert.equal(controllers.token(board), undefined);
  state.peers = [second];
  await controllers.refresh();
  assert.deepEqual(controllers.list().map(item => item.id), [`${board}:${second}`]);
  await assert.rejects(controllers.send(`${board}:${first}`, 'w', undefined, () => true), { code: 'PAIRING_REQUIRED' });
  state.peers = [first, second];
  await controllers.refresh();
  assert.equal(controllers.token(`${board}:${first}`), first);
  connected = false;
  await controllers.refresh();
  assert.deepEqual(controllers.list(), []);
  connected = true;
  state.mode = 'legacy';
  await controllers.refresh();
  assert.deepEqual(controllers.list(), []);
  assert.ok(!state.writes.includes('?'), 'a replugged known multi board cannot become legacy');
});

test('absolute position and button are serialized and addressed to their selected peers', async t => {
  const { state, serial } = fixture();
  t.after(() => serial.close());
  await serial.status();
  assert.equal(serial.version(), 3);
  await Promise.all([
    serial.send({ type: 'position', x: 123, y: 32767 }, first, () => true, first),
    serial.send({ type: 'button', down: true }, second, () => true, second),
    serial.send({ type: 'button', down: false }, second, () => true, second),
  ]);
  assert.deepEqual(state.writes.filter(command => /^[pb] /.test(command)), [
    `p 123 32767 ${first}`, `b 1 ${second}`, `b 0 ${second}`,
  ]);
  assert.equal(state.opens, 1);
});

test('relative movement is bounded, serialized, and addressed only to its selected peer', async t => {
  const { state, serial } = fixture();
  t.after(() => serial.close());
  await serial.status();
  await Promise.all([
    serial.send({ type: 'move', x: -127, y: 127 }, second, () => true, second),
    serial.send({ type: 'move', x: 4, y: 0 }, first, () => true, first),
  ]);
  assert.deepEqual(state.writes.filter(command => /^m /.test(command)), [
    `m -127 127 ${second}`, `m 4 0 ${first}`,
  ]);
  await assert.rejects(serial.send({ type: 'move', x: 1, y: 1 }, first, () => true, second),
    { code: 'PAIRING_REQUIRED' });
  assert.throws(() => serial.send({ type: 'move', x: 128, y: 0 }, second, () => true, second), TypeError);
  assert.equal(state.writes.filter(command => /^m /.test(command)).length, 2);
});

test('absolute commands reject wrong peer token, stale screen, and invalid coordinates before writing', async t => {
  const { state, serial } = fixture();
  t.after(() => serial.close());
  await serial.status();
  await assert.rejects(serial.send({ type: 'position', x: 2, y: 2 }, second, () => true, first),
    { code: 'PAIRING_REQUIRED' });
  await assert.rejects(serial.send({ type: 'button', down: true }, first, () => false, first),
    /已停止|已过期/);
  assert.throws(() => serial.send({ type: 'position', x: 32768, y: 0 }, first, () => true, first),
    TypeError);
  assert.equal(state.writes.some(command => /^[pb] /.test(command)), false);
});

test('known multi board rejects protocol downgrade and never issues untargeted absolute input', async t => {
  const { state, serial } = fixture();
  t.after(() => serial.close());
  await serial.status();
  state.peerReply = 'ERR unknown command';
  await assert.rejects(serial.send({ type: 'button', down: true }, first, () => true, first));
  assert.equal(serial.mode(), 'multi');
  assert.equal(state.writes.some(command => /^b /.test(command)), false);
  assert.equal(state.writes.includes('?'), false);
});

test('unknown pointer version keeps legacy movement but blocks advanced input', async t => {
  const { state, serial } = fixture();
  t.after(() => serial.close());
  state.versionReply = 'ERR unknown command';
  await serial.status();
  assert.equal(serial.version(), 0);
  await serial.send('w', first, () => true, first);
  await assert.rejects(serial.send({ type: 'position', x: 1, y: 1 }, first, () => true, first),
    /更新 ESP32-C3/);
  await assert.rejects(serial.send({ type: 'move', x: 1, y: 1 }, first, () => true, first),
    /更新 ESP32-C3/);
  assert.ok(state.writes.includes(`w ${first}`));
  assert.equal(state.writes.some(command => /^p /.test(command)), false);
});

test('Pointer 2 multi-peer board permits targeted relative move and button but rejects position', async t => {
  const { state, serial } = fixture();
  t.after(() => serial.close());
  state.versionReply = 'Pointer 2';
  await serial.status();
  assert.equal(serial.version(), 2);
  await serial.send({ type: 'move', x: -12, y: 30 }, second, () => true, second);
  await serial.send({ type: 'button', down: true }, first, () => true, first);
  await serial.send({ type: 'button', down: false }, first, () => true, first);
  await assert.rejects(serial.send({ type: 'position', x: 1, y: 1 }, first, () => true, first),
    /更新 ESP32-C3/);
  assert.deepEqual(state.writes.filter(command => /^[mpb] /.test(command)), [
    `m -12 30 ${second}`, `b 1 ${first}`, `b 0 ${first}`,
  ]);
});

test('Pointer 2 legacy board does not unlock token-targeted advanced commands', async t => {
  const { state, serial } = fixture();
  t.after(() => serial.close());
  state.mode = 'legacy';
  state.versionReply = 'Pointer 2';
  await serial.status();
  assert.equal(serial.version(), 2);
  await assert.rejects(serial.send({ type: 'move', x: 1, y: 1 }, state.token, () => true),
    /更新 ESP32-C3/);
  await assert.rejects(serial.send({ type: 'button', down: true }, state.token, () => true),
    /更新 ESP32-C3/);
  assert.equal(state.writes.some(command => /^[mb] /.test(command)), false);
});

test('single-peer Pointer 3 board accepts token-targeted position and button', async t => {
  const { state, serial } = fixture();
  t.after(() => serial.close());
  state.mode = 'legacy';
  await serial.status();
  assert.equal(serial.version(), 3);
  await serial.send({ type: 'position', x: 0, y: 32767 }, state.token, () => true);
  await serial.send({ type: 'button', down: true }, state.token, () => true);
  assert.ok(state.writes.includes(`p 0 32767 ${state.token}`));
  assert.ok(state.writes.includes(`b 1 ${state.token}`));
});

test('malformed pointer version fails closed instead of advertising direct input', async t => {
  const { state, serial } = fixture();
  t.after(() => serial.close());
  state.versionReply = 'Pointer invalid';
  assert.equal(await serial.status(), false);
  assert.equal(serial.version(), 0);
  assert.equal(state.writes.some(command => /^p /.test(command)), false);
});

test('controller detach removes peer endpoint and refuses later absolute input', async t => {
  const { state, createSerial } = fixture();
  let connected = true;
  const controllers = createAirplayControllers({ changed() {}, createSerial,
    discover: async () => connected ? [{ id: board, path, label: 'C3 test' }] : [] });
  t.after(() => controllers.close());
  await controllers.refresh();
  assert.equal(controllers.version(`${board}:${second}`), 3);
  connected = false;
  await controllers.refresh();
  assert.equal(controllers.version(`${board}:${second}`), 0);
  await assert.rejects(controllers.send(`${board}:${second}`, { type: 'button', down: true }, second,
    () => true), { code: 'PAIRING_REQUIRED' });
  assert.equal(state.writes.some(command => /^b /.test(command)), false);
});
