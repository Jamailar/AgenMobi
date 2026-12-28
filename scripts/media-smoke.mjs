// End-to-end smoke test of local tools or a finished app bundle. Loopback traffic only.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { createMediaManager } from '../src/main/media/manager.mjs';
import { mediaTools, probe } from '../src/main/media/tools.mjs';

const directory = await mkdtemp(join(tmpdir(), 'agenmobi-loopback-'));
const tools = mediaTools(process.argv[2] ? resolve(process.argv[2], 'Contents') : resolve('.m0/media', process.arch));
const files = [];
let nextPick;
let manager;

async function wait(predicate, timeout = 30000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const { rows } = manager.snapshot();
    if (rows.some(r => r.status === 'failed')) throw Error(JSON.stringify(rows.map(r => [r.status, r.error])));
    if (predicate(rows)) return rows;
    await delay(100);
  }
  throw Error('Timed out');
}

try {
  for (let i = 0; i < 4; i++) {
    const file = join(directory, 'test ' + i + '.mp4');
    const video = 'testsrc2=size=720x1280:rate=30:duration=4.8,hue=h=' + i * 70;
    // A distinct constant measurement tone identifies each audio channel.
    await promisify(execFile)(tools.ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', video, '-f', 'lavfi',
      '-i', 'sine=frequency=' + (300 + 100 * i) + ':sample_rate=48000:duration=4.8', '-c:a', 'aac', '-ac', '2',
      '-c:v', 'h264_videotoolbox', '-allow_sw', '1', '-b:v', '2500k', '-g', '60', '-bf', '0', file]);
    files.push(file);
  }
  manager = await createMediaManager({ directory, tools, pick: async () => nextPick, hold: () => () => {} });
  nextPick = files;
  const ids = (await manager.invoke('mediaPick', {})).rows.map(r => r.id);
  await manager.invoke('mediaStart', { ids });
  const first = await wait(rows => rows.every(r => r.status === 'completed'));
  for (const r of first) {
    assert.equal(r.progress.frames, 144);
    assert(r.preview);
    const sample = await probe(tools, join(directory, r.id + '.mp4'));
    assert(Math.abs(sample.duration - 4.8) < 0.1);
  }
  for (const track of [0, 1]) assert.equal(new Set(first.map(r => r.progress.tracks[track].digest)).size, 4);
  const arrival = first.map(r => r.progress.firstPacketAt);
  const spread = Math.max(...arrival) - Math.min(...arrival);
  assert(spread < 1000);
  const id = ids[0];
  nextPick = [files[1]];
  await manager.invoke('mediaPick', { id });
  nextPick = [join(directory, 'sub.srt')];
  await writeFile(nextPick[0], '1\n00:00:00,000 --> 00:00:03,000\nCanale uno\n第一路\n');
  await manager.invoke('mediaPick', { id, subtitleIndex: 0 });
  await manager.invoke('mediaStart', { ids });
  await wait(rows => rows.every(r => r.status === 'sending' && r.thumbnail));
  await manager.invoke('mediaStop', { id: ids[1] });
  const last = await wait(rows => rows.every(r => r.status === 'completed' || r.status === 'stopped'));
  assert.deepEqual(last.map(r => r.status), ['completed', 'stopped', 'completed', 'completed']);
  assert.equal(last[0].progress.frames, 288);
  console.log(JSON.stringify({ spread, independentAudioAndVideo: true, frames: last.map(r => r.progress.frames) }));
} finally {
  await manager?.close();
  await rm(directory, { recursive: true, force: true });
}
