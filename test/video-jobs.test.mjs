import test from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createJobs } from '../src/main/jobs.mjs';

async function waitFor(jobs, id) {
  for (let i = 0; i < 100; i += 1) {
    const result = jobs.getMcpJob(id, 'phone');
    if (!['queued', 'running'].includes(result.status)) return result;
    await new Promise(resolve => setTimeout(resolve, 30));
  }
  throw new Error('Video job did not settle');
}

test('typed transfer indexes a video or an ordered image album and reuses verified files', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'agenmobi-video-job-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const source = join(dir, 'clip.mp4');
  const statePath = join(dir, 'state.json');
  const adbPath = join(dir, 'fake-adb');
  await writeFile(source, Buffer.from('fake mp4 test payload'));
  await writeFile(statePath, JSON.stringify({ files: {}, pushes: 0 }));
  await writeFile(adbPath, `#!/usr/bin/env node
const fs = require('node:fs');
const crypto = require('node:crypto');
const statePath = ${JSON.stringify(statePath)};
const state = JSON.parse(fs.readFileSync(statePath, 'utf8'));
const args = process.argv.slice(2);
const command = args[2] === 'shell' ? [...args[3].matchAll(/'([^']*)'/g)].map(m => m[1]) : args.slice(2);
const [op, ...rest] = command;
let output = '';
if (op === 'push') {
  const data = fs.readFileSync(rest[0]);
  state.files[rest[1]] = { size: data.length, hash: crypto.createHash('sha256').update(data).digest('hex') };
  state.pushes++;
} else if (op === 'stat') {
  const file = state.files[rest[2]];
  if (!file) process.exit(1);
  output = String(file.size);
} else if (op === 'sha256sum') {
  const file = state.files[rest[0]];
  if (!file) process.exit(1);
  output = (state.corrupt ? '0'.repeat(64) : file.hash) + '  ' + rest[0];
} else if (op === 'rm') {
  delete state.files[rest.at(-1)];
} else if (op === 'mv') {
  state.files[rest[1]] = state.files[rest[0]];
  delete state.files[rest[0]];
} else if (op === 'content') {
  const paths = Object.keys(state.files);
  const index = paths.findIndex(path => args[3].includes(path.split('/').at(-1)));
  if (index >= 0) output = 'Row: 0 _id=' + (42 + index) + ', _display_name=' + paths[index].split('/').at(-1) + ', duration=12000';
}
fs.writeFileSync(statePath, JSON.stringify(state));
process.stdout.write(output);
`);
  await chmod(adbPath, 0o700);
  const data = { jobs: [] };
  const store = { read: () => data, update: async fn => fn(data) };
  const gate = async (_id, operation) => operation({ platform: 'android', transportId: 1, assertCurrent() {} });
  const jobs = createJobs({ store, adbPath, withDevice: gate });
  const transferKey = '918e7d2b-4585-43d8-89ee-a09b57190c5a';
  const run = () => jobs.run({ kind: 'videos', deviceIds: ['phone'], files: [source], transferKey }, gate);
  const first = await waitFor(jobs, await run());
  assert.equal(first.status, 'succeeded');
  assert.deepEqual(first.items[0].fileId, '42');
  assert.equal(first.items[0].mediaUri, 'content://media/external/video/media/42');
  assert.equal(first.items[0].durationMs, 12000);
  assert.equal(first.items[0].bytes, (await readFile(source)).length);
  assert.equal(first.items[0].sha256, createHash('sha256').update(await readFile(source)).digest('hex'));
  assert.equal(first.items[0].filename, `agenmobi-${transferKey}.mp4`);
  assert.equal(first.items[0].albumName, `AgenMobi-${transferKey.replaceAll('-', '').slice(0, 12)}`);
  const second = await waitFor(jobs, await run());
  assert.equal(second.status, 'succeeded');
  assert.equal(JSON.parse(await readFile(statePath, 'utf8')).pushes, 1);
  await assert.rejects(jobs.run({ kind: 'videos', deviceIds: ['phone'], files: [source, source] }, gate), /one MP4/);
  const images = [join(dir, '02-card.png'), join(dir, '01-cover.png')];
  for (const file of images) await writeFile(file, file);
  const pictures = () => jobs.run({ kind: 'pictures', deviceIds: ['phone'], files: images, transferKey }, gate);
  const album = await waitFor(jobs, await pictures());
  assert.equal(album.status, 'succeeded');
  assert.deepEqual(album.items.map(item => item.label), ['02-card.png', '01-cover.png']);
  assert.deepEqual(album.items.map(item => item.filename), [`agenmobi-01-${transferKey}.png`, `agenmobi-02-${transferKey}.png`]);
  assert.ok(album.items.every(item => item.albumName === first.items[0].albumName && /^content:\/\/media\/external\/images\/media\/\d+$/u.test(item.mediaUri)));
  assert.notEqual(album.items[0].mediaUri, album.items[1].mediaUri);
  assert.equal((await waitFor(jobs, await pictures())).status, 'succeeded');
  assert.equal(JSON.parse(await readFile(statePath, 'utf8')).pushes, 3);
  const prior = JSON.parse(await readFile(statePath, 'utf8'));
  await writeFile(statePath, JSON.stringify({ ...prior, corrupt: true }));
  const rejected = await waitFor(jobs, await run());
  assert.equal(rejected.status, 'failed');
  assert.equal(rejected.items[0].errorCode, 'HASH_MISMATCH');
  assert.equal(rejected.items[0].retryable, true);
  assert.equal(rejected.items[0].mediaUri, undefined);
  assert.deepEqual(JSON.parse(await readFile(statePath, 'utf8')).files, prior.files);
});

test('cancelling a queued video does not start a transfer', async () => {
  const data = { jobs: [] };
  const store = { read: () => data, update: async fn => fn(data) };
  let release;
  let entered = false;
  const gate = async (_id, operation) => {
    await new Promise(resolve => { release = resolve; });
    entered = true;
    return operation({ platform: 'android', transportId: 1 });
  };
  const jobs = createJobs({ store, adbPath: '/unused', withDevice: gate });
  const id = await jobs.run({ kind: 'videos', deviceIds: ['phone'], files: ['/unused/clip.mp4'] }, gate);
  for (let i = 0; i < 20 && !release; i += 1) await new Promise(resolve => setTimeout(resolve, 1));
  assert.ok(release);
  await jobs.cancel(id);
  release();
  assert.equal((await waitFor(jobs, id)).status, 'cancelled');
  assert.equal(entered, true);
});
