import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile, rename, readdir, rm, stat } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { z } from 'zod';
import { checkTools, mediaError, probe } from './tools.mjs';
import { copyable, prepare } from './prepare.mjs';
import { startChannel } from './runner.mjs';

const id = z.string().uuid();
const item = z.object({ id }).strict();
const index = z.number().int().min(0).max(15);
const empty = z.object({}).strict();
export const mediaCommands = {
  mediaSnapshot: empty,
  mediaPick: z.object({ id: id.optional(), subtitleIndex: index.optional() }).strict(),
  mediaEdit: item.extend({ name: z.string().trim().min(1).max(100).optional(),
    moveUp: index.optional(), remove: index.optional(), clearSubtitle: index.optional() }),
  mediaRemove: item,
  mediaStart: z.object({ ids: z.array(id).min(1).max(4), targets: z.array(z.string().min(1).max(300)).min(1).max(4).optional() }).strict(),
  mediaStop: z.object({ id: id.optional() }).strict(),
  mediaReplay: item.extend({ full: z.boolean().optional() }),
  mediaClearCache: empty,
};

export function testTarget(input) {
  if (!input) throw mediaError('target');
  const url = new URL(input);
  // Explicit, non-secret test endpoints only. Never persist the URL or pass shell input.
  if (!/^rtmp:\/\/[a-z0-9.-]+(:[0-9]{1,5})?\/[a-zA-Z0-9_-]+\/[a-zA-Z0-9_-]+$/.test(input) ||
      url.port === '0') throw mediaError('target');
  return url.href;
}

const busy = new Set(['queued', 'preparing', 'connecting', 'sending', 'stopping']);
const errorCode = e => e?.code === 'ENOENT' ? 'missing' : e?.code === 'ENOSPC' ? 'disk' :
  ['invalid', 'noAudio', 'multiAudio', 'timestamps', 'tools', 'listen', 'receive', 'timeout', 'incomplete',
    'subtitle', 'subtitleTools', 'encoder', 'disk', 'stalled', 'blocked'].includes(e?.code) ? e.code : 'worker';

export async function createMediaManager({ directory, tools, pick, replay, hold, prepareFile = prepare,
  send = startChannel, detect = checkTools, analyze = probe }) {
  const db = join(directory, 'programs.json');
  const cache = join(directory, 'cache');
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const records = JSON.parse(await readFile(db, 'utf8').catch(e => {
    if (e.code === 'ENOENT') return '[]';
    throw e;
  }));
  const lifetime = new AbortController();
  // The desktop holds a single-instance lock for this profile. A forced exit
  // can leave a half-rendered program, never a complete cache entry.
  for (const name of await readdir(cache).catch(() => [])) {
    if (/^temp-[a-zA-Z0-9]{6}$/.test(name)) {
      await rm(join(cache, name), { recursive: true, force: true }).catch(() => {});
    }
  }
  const rows = new Map();
  const active = new Map();
  const thumbnails = new Map();
  let closing = false;
  let clearing = false;
  let unlock = null;
  let writes = Promise.resolve();
  let preparing = Promise.resolve();
  const capabilities = await detect(tools).catch(() => null);
  for (const record of records) {
    id.parse(record.id);
    if (busy.has(record.status)) Object.assign(record, { status: 'interrupted', preview: false });
    rows.set(record.id, record);
  }
  const sample = row => join(directory, row.id + '.mp4');
  const save = () => {
    const json = JSON.stringify([...rows.values()]);
    writes = writes.catch(() => {}).then(async () => {
      await writeFile(db + '.tmp', json, { mode: 0o600 });
      await rename(db + '.tmp', db);
    });
    return writes;
  };
  // Import only reads headers. Always check the actual files again before sending.
  async function inspect(path) {
    try {
      const info = await analyze(tools, path, lifetime.signal);
      return { path, duration: info.duration, compatible: copyable(info) };
    } catch (error) {
      return { path, issue: errorCode(error) };
    }
  }
  function summary(files) {
    const problem = files.find(f => f.issue);
    if (problem) return { issue: problem.issue, file: basename(problem.path) };
    const seconds = files.reduce((sum, f) => sum + (f.duration || 0), 0);
    const render = files.length > 1 || files[0].subtitle || !files[0].compatible;
    return { seconds, estimateMB: render ? Math.ceil(seconds * 0.5) : 0 };
  }
  function snapshot() {
    return { available: Boolean(capabilities?.rtmp), rows: [...rows.values()].map(({ files, ...data }) => ({
      ...data, analysis: summary(files), thumbnail: thumbnails.get(data.id), files: files.map(f => ({ name: basename(f.path), subtitle: f.subtitle && basename(f.subtitle) })),
    })) };
  }
  function editable(key) {
    const row = rows.get(key);
    if (!row || active.has(key) || closing) throw mediaError('busy');
    return row;
  }
  async function edit(name, args) {
    if (name === 'mediaPick') {
      const subtitle = args.subtitleIndex !== undefined;
      const paths = await pick(subtitle, Boolean(args.id));
      if (!paths.length || closing) return;
      if (paths.length > (args.id ? 16 : 4)) throw mediaError('limit');
      const clips = [];
      if (!subtitle) {
        for (let i = 0; i < paths.length; i += 4) {
          clips.push(...await Promise.all(paths.slice(i, i + 4).map(inspect)));
          if (closing) return;
        }
      }
      if (args.id) {
        const row = editable(args.id);
        if (subtitle) {
          if (!row.files[args.subtitleIndex]) throw mediaError('invalid');
          row.files[args.subtitleIndex].subtitle = paths[0];
        } else {
          if (row.files.length + paths.length > 16) throw mediaError('limit');
          row.files.push(...clips);
        }
        Object.assign(row, { status: 'idle', preview: false, progress: null, error: null, duration: 0 });
      } else {
        if (rows.size + paths.length > 4 || subtitle) throw mediaError('limit');
        for (const clip of clips) {
          const key = randomUUID();
          rows.set(key, { id: key, name: basename(clip.path).slice(0, 100), files: [clip], status: 'idle' });
        }
      }
    } else {
      const row = editable(args.id);
      if (name === 'mediaReplay') {
        if (!row.preview) return;
        const path = !args.full ? sample(row) : /^[a-f0-9]{64}$/.test(row.cacheKey)
          ? join(cache, row.cacheKey + '.mp4') : row.files[0].path;
        if (!(await stat(path).catch(() => null))?.isFile()) throw mediaError('missing');
        await replay(path);
        return;
      }
      if (name === 'mediaRemove') {
        thumbnails.delete(row.id);
        rows.delete(row.id);
        await rm(sample(row), { force: true });
      } else if (args.name) row.name = args.name;
      else {
        const { moveUp, remove, clearSubtitle } = args;
        if (moveUp && row.files[moveUp]) [row.files[moveUp - 1], row.files[moveUp]] = [row.files[moveUp], row.files[moveUp - 1]];
        else if (remove !== undefined && row.files.length > 1) row.files.splice(remove, 1);
        else if (clearSubtitle !== undefined && row.files[clearSubtitle]) delete row.files[clearSubtitle].subtitle;
        else throw mediaError('invalid');
        Object.assign(row, { status: 'idle', preview: false, progress: null, error: null, duration: 0 });
      }
    }
    await save();
  }

  async function launch({ ids, targets: input }) {
    if (clearing || closing) throw mediaError('busy');
    if (!capabilities?.rtmp) throw mediaError('tools');
    let targets;
    try { targets = input?.map(testTarget); } catch { throw mediaError('target'); }
    if (targets && (targets.length !== ids.length || new Set(targets).size !== ids.length ||
        [...active.values()].some(t => targets.includes(t.target)))) throw mediaError('target');
    if (new Set(ids).size !== ids.length) throw mediaError('busy');
    const selected = ids.map(editable);
    unlock ??= hold();
    const jobs = selected.map((row, i) => {
      const target = targets?.[i];
      thumbnails.delete(row.id);
      const job = { row, target, cancel: new AbortController(), done: null };
      active.set(row.id, job);
      Object.assign(row, { runId: randomUUID(), status: 'queued', progress: null, preview: false,
        external: Boolean(target), cacheCleared: false, duration: 0, error: null });
      return job;
    });
    // All rows have to pass preparation before the first listener is started.
    let release;
    const barrier = new Promise(resolve => { release = resolve; });
    let launched = false;
    let failedJob;
    const enter = job => {
      job.arrived = true;
      if (jobs.every(j => j.arrived || j.cancel.signal.aborted)) {
        launched = true;
        release();
      }
      return barrier;
    };
    for (const job of jobs) job.cancel.signal.addEventListener('abort', () => enter(job), { once: true });
    const prepareGroup = async () => {
      await save();
      for (const job of jobs) {
        const { row, cancel: { signal } } = job;
        if (signal.aborted) continue;
        row.status = 'preparing';
        job.rendering = true;
        try {
          await rm(sample(row), { force: true });
          job.program = await prepareFile({ tools, files: row.files, cache, signal, capabilities,
            progress: p => { row.progress = p; } });
        } catch (error) {
          if (signal.aborted) { job.cancelled?.(); continue; }
          failedJob = job;
          throw error;
        } finally { job.rendering = false; }
        if (signal.aborted) { job.cancelled(); continue; }
        row.duration = job.program.duration;
        row.cacheKey = job.program.file === row.files[0].path ? null : job.program.key;
        row.progress = null;
        row.status = 'queued';
      }
    };
    const prepared = preparing.then(prepareGroup);
    preparing = prepared.catch(() => {});
    for (const job of jobs) {
      const { row, target, cancel: { signal } } = job;
      job.done = (async () => {
        let preparedOK = false;
        try {
          // Stop queued rows immediately, even behind an unrelated long render.
          // A running render still waits for its child to be reaped before unlocking.
          const cancelled = new Promise(resolve => {
            job.cancelled = resolve;
            signal.addEventListener('abort', () => { if (!job.rendering) resolve(); }, { once: true });
          });
          await Promise.race([prepared, cancelled]);
          preparedOK = true;
          signal.throwIfAborted();
          row.status = 'connecting';
          const result = await send({ tools, ...job.program, signal, target, ready: () => enter(job),
            preview: target ? null : sample(row),
            onThumbnail: data => thumbnails.set(row.id, data),
            report(p) {
              if (signal.aborted) return;
              row.progress = p;
              if (target || p.received > 0) row.status = 'sending';
            },
          });
          signal.throwIfAborted();
          row.progress = result;
          row.status = 'completed';
          row.preview = !target;
        } catch (error) {
          if (preparedOK && !signal.aborted && !launched) {
            release();
            for (const other of jobs) if (other !== job) other.cancel.abort(mediaError('blocked'));
          }
          const reason = signal.reason ?? (failedJob && failedJob !== job ? mediaError('blocked') : error);
          row.status = reason.code === 'stopped' ? 'stopped' : 'failed';
          row.error = row.status === 'failed' ? errorCode(reason) : null;
        } finally {
          thumbnails.delete(row.id);
          active.delete(row.id);
          if (!active.size) { unlock?.(); unlock = null; }
          await save().catch(() => { row.error = 'disk'; });
        }
      })();
    }
  }

  async function stop(key) {
    const jobs = [...active.values()].filter(j => !key || j.row.id === key);
    for (const job of jobs) {
      job.row.status = 'stopping';
      job.cancel.abort(mediaError('stopped'));
    }
    await Promise.all(jobs.map(j => j.done));
  }

  async function invoke(name, args) {
    if (name === 'mediaSnapshot') return snapshot();
    if (name === 'mediaStart') await launch(args);
    else if (name === 'mediaStop') await stop(args.id);
    else if (name === 'mediaClearCache') {
      if (active.size || clearing || closing) throw mediaError('busy');
      clearing = true;
      try {
        for (const file of await readdir(cache).catch(() => [])) {
          if (/^([a-f0-9]{64}\.mp4|temp-[a-zA-Z0-9]+)$/.test(file)) {
            await rm(join(cache, file), { recursive: true, force: true });
          }
        }
        for (const row of rows.values()) if (row.cacheKey) row.cacheCleared = true;
        await save();
      } finally { clearing = false; }
    } else await edit(name, args);
    return snapshot();
  }
  return { invoke, snapshot, async close() { closing = true; lifetime.abort(); await stop(); await writes; } };
}
