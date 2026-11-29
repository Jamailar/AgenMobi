// Drives bridge.py and the Node agent end to end against a fake pymobiledevice3
// (test/fixtures/fake-pmd) that serves the same HTTP surface as ScreenStreamServer.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { createFrameParser, createIosAgent, toHid } from '../src/main/ios/agent.mjs';
import { createIosDevices } from '../src/main/ios/devices.mjs';
import { runBridge } from '../src/main/ios/python.mjs';
import { runtime } from '../src/main/registry.mjs';

const fake = resolve('test/fixtures/fake-pmd');
const python = process.env.PYTHON || 'python3';

async function withFake(fn) {
  const dir = await mkdtemp(join(tmpdir(), 'agenmobi-ios-'));
  const log = join(dir, 'log.jsonl');
  const saved = { PYTHONPATH: process.env.PYTHONPATH, FAKE_PMD_LOG: process.env.FAKE_PMD_LOG };
  process.env.PYTHONPATH = fake;
  process.env.FAKE_PMD_LOG = log;
  const entries = async () => (await readFile(log, 'utf8').catch(() => '')).split('\n').filter(Boolean).map(line => JSON.parse(line));
  try { await fn({ entries }); } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(dir, { recursive: true, force: true });
  }
}

async function until(check, timeoutMs = 15_000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const value = await check();
    if (value) return value;
    await delay(50);
  }
  throw new Error('Timed out waiting for condition');
}

test('frame parser reassembles frames split across chunks', () => {
  const frames = [];
  const parse = createFrameParser((type, data) => frames.push([type, data.toString()]));
  const frame = (type, text) => Buffer.concat([Buffer.from([0, 0, 0, text.length + 1, type]), Buffer.from(text)]);
  const all = Buffer.concat([frame(0, 'key'), frame(1, 'delta')]);
  parse(all.subarray(0, 2));
  parse(all.subarray(2, 9));
  parse(all.subarray(9));
  assert.deepEqual(frames, [[0, 'key'], [1, 'delta']]);
  assert.throws(() => createFrameParser(() => {})(Buffer.from([0, 0, 0, 0])), /Invalid/);
});

test('maps frame pixels into the HID touch range', () => {
  assert.deepEqual(toHid(0, 0, { width: 100, height: 200 }), { x: 328, y: 164 });
  assert.deepEqual(toHid(99, 199, { width: 100, height: 200 }), { x: 65207, y: 65371 });
});

test('probe accepts a pymobiledevice3 with the iOS 27 streaming modules', async () => {
  await withFake(async () => {
    const { lines } = await runBridge(python, ['probe']);
    assert.equal(lines[0].ok, true);
  });
});

test('agent streams HEVC and turns input into HID requests', async t => {
  await withFake(async ({ entries }) => {
    const states = [];
    const agent = createIosAgent({ python, udid: 'FAKE-UDID', onState: event => states.push(event.state) });
    t.after(() => agent.stop());
    const exited = agent.start();
    await until(() => agent.state === 'ready');
    assert.ok(states.includes('pairing') && states.includes('mounting'));
    assert.equal(agent.info.version, '27.0');

    const session = await agent.openMirror({ profile: 'detail' });
    t.after(() => session.close());
    assert.deepEqual(session.getSize(), { width: 1179, height: 2556 });
    const reader = session.videoStream.getReader();
    const config = (await reader.read()).value;
    assert.equal(config.type, 'configuration');
    assert.equal(config.codec, 'hevc');
    assert.equal(config.codecString, 'hev1.1.6.L153.B0');
    const key = (await reader.read()).value;
    assert.equal(key.keyframe, true, 'deltas before the first keyframe are dropped');
    assert.equal(Buffer.from(key.data).toString(), 'key-frame');
    assert.equal(Buffer.from((await reader.read()).value.data).toString(), 'delta-1');
    reader.releaseLock();

    await session.pointer({ action: 'down', x: 0, y: 0 });
    await session.pointer({ action: 'move', x: 589, y: 1278 });
    await session.pointer({ action: 'up', x: 1178, y: 2555 });
    await session.tap({ x: 589, y: 1278 });
    await session.pressKey('HOME');
    await session.pressKey('ENTER');
    await session.paste('你好 iPhone');
    await assert.rejects(() => session.pointer({ action: 'move', x: 1, y: 1 }), /Pointer down is required/);
    await assert.rejects(() => session.pointer({ action: 'down', x: 1179, y: 0 }), /outside/);

    const log = await until(async () => {
      const list = await entries();
      return list.filter(entry => entry.kind === '/key').length >= 4 ? list : null;
    });
    const touches = log.filter(entry => entry.kind === '/touch').map(entry => entry.payload);
    assert.deepEqual(touches[0], { type: 'contact', x: 28, y: 13 });
    assert.equal(touches[1].type, 'contact');
    assert.deepEqual(touches[2], { type: 'release', x: 65507, y: 65522 });
    assert.equal(touches[3].type, 'tap');
    assert.deepEqual(log.find(entry => entry.kind === '/button').payload, { name: 'home', state: 'press' });
    assert.deepEqual(log.find(entry => entry.kind === '/clipboard').payload, { text: '你好 iPhone' });
    const keys = log.filter(entry => entry.kind === '/key').map(entry => entry.payload.usages);
    assert.deepEqual(keys, [[0x28], [], [0xe3, 0x19], []]);

    const shot = await agent.screenshot();
    assert.deepEqual({ width: shot.width, height: shot.height }, { width: 1179, height: 2556 });
    assert.deepEqual(await agent.launchApp('com.example.my-app'), { bundleId: 'com.example.my-app', requested: true });
    assert.deepEqual((await entries()).find(entry => entry.kind === 'launch').payload, { bundleId: 'com.example.my-app', killExisting: false });
    assert.deepEqual(await agent.listApps(), [
      { bundleId: 'com.example.my-app', name: 'My App', userApp: true },
      { bundleId: 'com.apple.mobilesafari', name: 'Safari', userApp: false },
    ]);

    await session.close();
    await agent.stop();
    await exited;
  });
});

test('agent reports an iPhone below iOS 27 as unsupported', async () => {
  await withFake(async () => {
    process.env.FAKE_PMD_VERSION = '26.1';
    try {
      const events = [];
      const agent = createIosAgent({ python, udid: 'FAKE-UDID', onState: event => events.push(event) });
      await agent.start();
      assert.equal(agent.state, 'error');
      assert.ok(events.some(event => event.code === 'IOS_TOO_OLD'));
    } finally {
      delete process.env.FAKE_PMD_VERSION;
    }
  });
});

test('discovered iPhones register as devices and come online', async () => {
  await withFake(async () => {
    process.env.AGENMOBI_PYTHON = python;
    let data = { devices: [{ id: 'android-1', name: 'Pixel', aliases: [{ serial: 'abc', connectionType: 'usb' }] }], groups: [] };
    const store = { read: () => data, update: async fn => { data = structuredClone(data); fn(data); } };
    const devices = new Map();
    const transports = [];
    const ios = createIosDevices({ store, devices, runtime, changed: () => {}, transportChanged: device => transports.push(device.status) });
    try {
      await ios.start();
      assert.equal(ios.status().state, 'ready');
      const device = await until(() => [...devices.values()].find(item => item.platform === 'ios' && item.status === 'online'));
      assert.equal(device.record.platform, 'ios');
      assert.equal(device.record.strongId, 'ios:FAKE-UDID');
      assert.equal(device.record.osVersion, '27.0');
      assert.equal(device.row.serial, 'FAKE-UDID');
      assert.equal(typeof device.row.ios.openMirror, 'function');
      assert.ok(transports.includes('preparing') && transports.at(-1) === 'online');
      assert.equal(data.devices.filter(record => record.platform === 'ios').length, 1, 'the iPhone is stored once');
    } finally {
      await ios.stop();
      delete process.env.AGENMOBI_PYTHON;
    }
  });
});
