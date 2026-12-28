import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile, mkdir, access } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as sleep } from 'node:timers/promises';
import { createMediaManager, mediaCommands, testTarget } from '../src/main/media/manager.mjs';
import { copyable, normalizeSubtitles } from '../src/main/media/prepare.mjs';
import { packetMeter } from '../src/main/media/runner.mjs';
import { mediaError } from '../src/main/media/tools.mjs';

test('media contracts accept references only and reject credentials and arbitrary destinations', () => {
  assert(!mediaCommands.mediaPick.safeParse({ path: '/not/a/selection' }).success);
  assert(!mediaCommands.mediaStart.safeParse({ ids: [] }).success);
  assert(!mediaCommands.mediaStop.safeParse({ pid: 23 }).success);
  for (const value of ['file:///tmp/x', 'rtmp://user:pass@host/app/key', 'rtmp://host/app/id?key=1',
    'rtmp://host/app/id#secret', 'rtmp://host/app/../test', 'rtmp://host/app/key\n', 'rtmp://host:0/app/key']) {
    assert.throws(() => testTarget(value));
  }
  assert.equal(testTarget('rtmp://localhost:9911/feed/test1'), 'rtmp://localhost:9911/feed/test1');
});

test('subtitle import preserves multilingual text, validates timing and strips formatting', () => {
  const text = '1\r\n00:00:00,000 --> 00:00:01,250\r\n<i>Caffè</i>\r\n咖啡';
  assert.equal(normalizeSubtitles(text), '1\n00:00:00,000 --> 00:00:01,250\nCaffè\n咖啡\n');
  for (const data of ['', 'invalid', text.replace('01,250', '00,000'), text.replace('01,250', '65,000')]) {
    assert.throws(() => normalizeSubtitles(data), { code: 'subtitle' });
  }
});

test('copy path requires compatible rotation, timeline, resolution and audio', () => {
  const video = { codec_name: 'h264', width: 720, height: 1280, avg_frame_rate: '30/1',
    pix_fmt: 'yuv420p', has_b_frames: 0, duration: '1', start_time: '0' };
  const audio = { codec_name: 'aac', sample_rate: '48000', channels: 2, duration: '1', start_time: '0' };
  const good = { video, audio, bitrate: 1000000 };
  assert(copyable(good));
  assert(!copyable({ ...good, video: { ...video, side_data_list: [{ rotation: 90 }] } }));
  assert(!copyable({ ...good, audio: { ...audio, duration: '2' } }));
  assert(!copyable({ ...good, video: { ...video, width: 1280 } }));
  assert(!copyable({ ...good, audio: { ...audio, sample_rate: '44100' } }));
});

test('audio and video timing and digests are checked independently', () => {
  const meter = packetMeter();
  meter.line('#tb 0: 1/1000');
  meter.line('#tb 1: 1/48000');
  meter.line('0, 1, 1, 1, 10, aaaa');
  meter.line('1, 1024, 1024, 1, 10, bbbb');
  meter.line('0, 1, 1, 1, 10, aaaa');
  assert.equal(meter.seconds(), 0.001);
  const [v, a] = meter.summary();
  assert.equal(v.backwards, 1);
  assert.equal(a.backwards, 0);
  assert.notEqual(v.digest, a.digest);
});

async function fixture(t, override = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'media-test-'));
  const inputs = [1, 2, 3, 4].map(i => join(directory, i + '.mp4'));
  let holds = 0;
  const events = [];
  const manager = await createMediaManager({
    directory, analyze: async () => ({ duration: 1, video: {} }), detect: async () => ({ rtmp: true }), pick: async () => inputs,
    hold: () => { holds++; return () => holds--; },
    prepareFile: async ({ files }) => ({ file: files[0].path, duration: 1 }),
    async send({ ready, file, signal, report, onThumbnail }) {
      await ready(signal);
      signal.throwIfAborted();
      events.push(file);
      report({ seconds: 0.1, received: 0.1 });
      onThumbnail('test');
      await sleep(120, null, { signal });
      return { seconds: 1, received: 1 };
    },
    ...override,
  });
  t.after(async () => { await manager.close(); await rm(directory, { recursive: true, force: true }); });
  const { rows } = await manager.invoke('mediaPick', {});
  const ids = rows.map(r => r.id);
  return { manager, ids, events, directory, held: () => holds };
}

async function waitUntil(predicate) {
  for (let i = 0; i < 150; i++) {
    if (predicate()) return;
    await sleep(10);
  }
  assert.fail('Timed out');
}

test('four independent channels, duplicate rejection, single stop and balanced shutdown', async t => {
  const { manager, ids, held, events, directory } = await fixture(t);
  await manager.invoke('mediaStart', { ids });
  await assert.rejects(manager.invoke('mediaStart', { ids }), { code: 'busy' });
  await waitUntil(() => events.length === 4);
  assert.equal(held(), 1);
  await manager.invoke('mediaStop', { id: ids[1] });
  await waitUntil(() => !held());
  assert.deepEqual(manager.snapshot().rows.map(row => row.status), ['completed','stopped','completed','completed']);
  await manager.close();
  assert.doesNotMatch(await readFile(join(directory, 'programs.json'), 'utf8'), /thumbnail/);
});

test('one failed preflight prevents the group from sending', async t => {
  const { manager, ids, held, events } = await fixture(t, {
    prepareFile: async ({ files }) => {
      if (files[0].path.endsWith('2.mp4')) throw mediaError('noAudio');
      return { duration: 1 };
    },
  });
  await manager.invoke('mediaStart', { ids });
  await waitUntil(() => !held());
  assert.equal(events.length, 0);
  assert.equal(manager.snapshot().rows[1].error, 'noAudio');
  assert.equal(manager.snapshot().rows[0].error, 'blocked');
});

test('an occupied external target cannot be reused or persisted', async t => {
  const { manager, ids, directory } = await fixture(t);
  const target = 'rtmp://localhost:4387/live/session';
  await manager.invoke('mediaStart', { ids: ids.slice(0, 1), targets: [target] });
  await assert.rejects(manager.invoke('mediaStart', { ids: [ids[1]], targets: [target] }), { code: 'target' });
  await manager.invoke('mediaStop', {});
  await manager.close();
  assert.doesNotMatch(await readFile(join(directory, 'programs.json'), 'utf8'), /rtmp:/);
});

test('cache cleanup is scoped and does not touch source media', async t => {
  const { manager, directory } = await fixture(t);
  const cache = join(directory, 'cache');
  await mkdir(cache);
  const file = join(cache, 'a'.repeat(64) + '.mp4');
  const other = join(cache, 'clip.mp4');
  await writeFile(file, 'cache');
  await writeFile(other, 'original');
  await manager.invoke('mediaClearCache', {});
  await assert.rejects(access(file));
  assert.equal(await readFile(other, 'utf8'), 'original');
});

test('structured subtitles accept integer milliseconds and bilingual text', () => {
  const cue = { startMs: 1250, endMs: 3010, text: 'Città', translation: '城市' };
  assert.equal(normalizeSubtitles(JSON.stringify([cue])), '1\n00:00:01,250 --> 00:00:03,010\nCittà\n城市\n');
  for (const value of ['[', '[]', '[null]', JSON.stringify([{ ...cue, startMs: -1 }])]) {
    assert.throws(() => normalizeSubtitles(value), { code: 'subtitle' });
  }
});

test('a batch locks each explicit target once, without persisting the addresses', async t => {
  const sent = [];
  const { manager, ids, directory, held } = await fixture(t, {
    async send({ ready, target }) { await ready(); sent.push(target); return { seconds: 1 }; },
  });
  const targets = ids.map((_, i) => 'rtmp://localhost:5678/live/test' + i);
  await assert.rejects(manager.invoke('mediaStart', { ids, targets: targets.slice(1) }), { code: 'target' });
  await assert.rejects(manager.invoke('mediaStart', { ids, targets: [...targets.slice(1), targets[1]] }), { code: 'target' });
  assert(!held());
  await manager.invoke('mediaStart', { ids, targets });
  await waitUntil(() => !held());
  assert.deepEqual(sent.sort(), targets);
  await manager.close();
  assert.doesNotMatch(await readFile(join(directory, 'programs.json'), 'utf8'), /rtmp:/);
});

test('a queued job stops before an unrelated render finishes and closing cancels the render', async t => {
  const { manager, ids, held, events } = await fixture(t, {
    prepareFile: ({ signal }) => sleep(30000, null, { signal }),
  });
  await manager.invoke('mediaStart', { ids: [ids[0]] });
  await waitUntil(() => manager.snapshot().rows[0].status === 'preparing');
  await manager.invoke('mediaStart', { ids: ids.slice(1) });
  await manager.invoke('mediaStop', { id: ids[2] });
  assert.equal(manager.snapshot().rows[2].status, 'stopped');
  await manager.close();
  assert.equal(held(), 0);
  assert.equal(events.length, 0);
  assert(manager.snapshot().rows.every(r => r.status === 'stopped'));
});

test('failure to bind prevents any peer crossing the startup barrier', async t => {
  let sent = false;
  const { manager, ids, held } = await fixture(t, {
    async send({ ready, file, signal }) {
      if (file.endsWith('3.mp4')) throw mediaError('listen');
      await ready();
      signal.throwIfAborted();
      sent = true;
    },
  });
  await manager.invoke('mediaStart', { ids });
  await waitUntil(() => !held());
  assert(!sent);
  assert.deepEqual(manager.snapshot().rows.map(r => r.error), ['blocked','blocked','listen','blocked']);
});

test('interrupted streams are not replayed when opened without media tools', async t => {
  const { manager, directory } = await fixture(t);
  await manager.close();
  const file = join(directory, 'programs.json');
  const rows = JSON.parse(await readFile(file, 'utf8'));
  rows[0].status = 'sending';
  await writeFile(file, JSON.stringify(rows));
  const next = await createMediaManager({ directory, detect: async () => { throw Error('missing'); } });
  assert(!next.snapshot().available);
  assert.equal(next.snapshot().rows[0].status, 'interrupted');
  await assert.rejects(next.invoke('mediaStart', { ids: [rows[0].id] }), { code: 'tools' });
  await next.close();
});
