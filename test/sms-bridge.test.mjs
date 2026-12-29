import assert from 'node:assert/strict';
import { createCipheriv, randomBytes, randomUUID } from 'node:crypto';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createSmsBridge } from '../src/main/sms-bridge.mjs';

function frame(key, event) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  const bytes = Buffer.concat([nonce, cipher.update(JSON.stringify(event)), cipher.final(), cipher.getAuthTag()]);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(bytes.length);
  return Buffer.concat([length, bytes]);
}

async function deliver(port, key, event) {
  return new Promise((resolve, reject) => {
    const socket = connect(port, '127.0.0.1', () => {
      const bytes = frame(key, event);
      socket.write(bytes.subarray(0, 3));
      socket.write(bytes.subarray(3));
    });
    socket.on('data', reply => resolve(reply[0]));
    socket.on('error', reject);
    socket.on('end', () => resolve(null));
  });
}

test('SMS bridge authenticates the device, preserves both SIM slots, deduplicates and copies only the chosen code', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'agenmobi-test-sms-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const adb = join(dir, 'adb');
  await writeFile(adb, `#!/bin/sh
if [ "$3" = shell ]; then
  case "$4" in
    *bridgeStatus*) [ ! -f "${dir}/status" ] || cat "${dir}/status" ;;
    *bridgeAck*) printf '%s\\n' "$4" > "${dir}/ack" ;;
    *) if [ "$2" = 78 ]; then echo 99000; else date +%s; fi ;;
  esac
elif [ "$4" = "--list" ]; then
  [ ! -f "${dir}/reverse-$2" ] || sed 's/^/UsbFfs tcp:48763 /' "${dir}/reverse-$2"
elif [ "$4" = "--remove" ]; then
  rm -f "${dir}/reverse-$2"
else
  printf '%s\\n' "$5" > "${dir}/port"
  printf '%s\\n' "$5" > "${dir}/reverse-$2"
fi
`);
  await chmod(adb, 0o700);
  const device = { id: randomUUID(), record: { aliases: [] }, platform: 'android', status: 'online',
    row: { connectionType: 'usb', transportId: 77 }, epoch: 1 };
  const earlyClock = { ...device, id: randomUUID(), row: { ...device.row, transportId: 78 } };
  const store = { data: { devices: [{ id: device.id }, { id: earlyClock.id }] }, read() { return this.data; },
    async update(write) { write(this.data); } };
  const clipboard = [];
  const bridge = createSmsBridge({ store, getAdbPath: () => adb,
    safeStorage: { isEncryptionAvailable: () => true, encryptString: value => Buffer.from(value), decryptString: value => value.toString() },
    changed() {}, writeClipboard: value => clipboard.push(value) });
  t.after(() => bridge.stop());
  const key = randomBytes(32);
  await bridge.pair(device, key.toString('base64url'));
  await bridge.sync(device);
  const port = Number((await readFile(join(dir, 'port'), 'utf8')).trim().split(':')[1]);

  const first = { kind: 'sms', id: randomUUID(), body: 'AgenMobi 测试验证码：618201', receivedAt: Date.now(), slot: 1 };
  const second = { ...first, id: randomUUID(), body: 'Your verification code is 618202.', slot: 2 };
  const expired = { ...first, id: randomUUID(), receivedAt: Date.now() - 300_001 };
  assert.equal(await deliver(port, randomBytes(32), first), 0);
  assert.equal(await deliver(port, key, expired), 0);
  assert.equal(await deliver(port, key, { kind: 'ping' }), 1);
  assert.equal(await deliver(port, key, first), 1);
  assert.equal(await deliver(port, key, second), 1);
  assert.equal(await deliver(port, key, second), 1);
  assert.deepEqual(bridge.list(device.id).map(({ slot, code }) => ({ slot, code })), [
    { slot: 2, code: '618202' }, { slot: 1, code: '618201' },
  ]);
  assert.deepEqual(bridge.list(randomUUID()), []);
  bridge.copy(device.id, first.id);
  bridge.copy(device.id, second.id);
  assert.deepEqual(clipboard, ['618201', '618202']);
  assert.equal(JSON.stringify(store.data).includes('618201'), false);

  // ADB still reports the same USB device after a reverse mapping silently disappears.
  await rm(join(dir, 'reverse-77'));
  await bridge.sync(device);
  assert.equal(bridge.state(device.id).connected, false);
  assert.equal((await readFile(join(dir, 'reverse-77'), 'utf8')).trim(), `tcp:${port}`);
  assert.equal(await deliver(port, key, { kind: 'ping' }), 1);
  await writeFile(join(dir, 'status'), 'Result: Bundle[{receiveSms=false, sendSms=false, paired=true, reachable=true}]');
  await bridge.sync(device);
  assert.equal(bridge.state(device.id).receiveSms, false);
  assert.equal(bridge.state(device.id).sendSms, false);
  assert.equal(bridge.state(device.id).connected, false);
  const queued = { ...first, id: randomUUID(), receivedAt: Date.now() };
  await writeFile(join(dir, 'status'), 'Result: Bundle[{receiveSms=true, sendSms=true, paired=true, reachable=false, '
    + `usbPing=${frame(key, { kind: 'ping' }).toString('base64url')}, `
    + `usbFrames=${queued.receivedAt}:${queued.id}.${frame(key, queued).toString('base64url')}}]`);
  await bridge.sync(device);
  assert.equal(bridge.state(device.id).connected, true);
  assert.equal(bridge.list(device.id)[0].id, queued.id);
  assert.match(await readFile(join(dir, 'ack'), 'utf8'), new RegExp(queued.id));
  await rm(join(dir, 'status'));

  await bridge.unpair(device.id);
  assert.equal(bridge.state(device.id), null);
  assert.deepEqual(bridge.list(device.id), []);
  assert.equal(await deliver(port, key, second), 0);

  const clockKey = randomBytes(32);
  await bridge.pair(earlyClock, clockKey.toString('base64url'));
  const skewed = { ...first, id: randomUUID(), receivedAt: 99_000_000 };
  assert.equal(await deliver(port, clockKey, skewed), 1);
  assert.ok(Math.abs(bridge.list(earlyClock.id)[0].receivedAt - Date.now()) < 5_000);
  assert.equal(await deliver(port, clockKey, { ...skewed, id: randomUUID(), receivedAt: 98_600_000 }), 0);
});
