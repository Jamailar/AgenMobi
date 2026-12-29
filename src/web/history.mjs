import { constants, realpathSync } from 'node:fs';
import { lstat, open, readdir, realpath } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';

// The web client gets only display fields and opaque references. Never accept a host
// path from the client, follow run symlinks or expose agent credentials and payloads.
const runId = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const safeName = name => typeof name === 'string' && name === basename(name) &&
  !/^[.]|[\\/\x00-\x1f\x7f]/.test(name) && /\.(mp4|webm|mov|png|jpe?g|webp|txt|md|pdf)$/i.test(name);
const pick = (object, keys) => Object.fromEntries(keys.map(key => [key, object[key]]));

export function createHistory(directory, store) {
  const root = resolve(realpathSync(directory), 'runs');
  let files = new Map();
  async function attachments(run, nextFiles) {
    if (!runId.test(run.id)) return [];
    const candidates = (run.attachments?.files ?? []).filter(f =>
      safeName(f.name) && f.path === 'inputs/' + f.name).map(f => ['inputs', f.name]);
    const work = join(root, run.id, 'work');
    if (await realpath(work).catch(() => '') === work) {
      for (const name of await readdir(work)) if (safeName(name)) candidates.push(['work', name]);
    }
    const result = [];
    for (const [folder, name] of candidates) {
      const path = join(root, run.id, folder, name);
      if (await realpath(path).catch(() => '') !== path) continue;
      const info = await lstat(path).catch(() => null);
      if (!info?.isFile() || info.nlink !== 1) continue;
      const id = randomUUID();
      nextFiles.set(id, { path, size: info.size, dev: info.dev, ino: info.ino });
      result.push({ id, name, size: info.size });
    }
    return result;
  }
  async function list(data, nextFiles) {
    // The browser is a read-only viewer of workflow runs, including live desktop runs.
    const templates = (data.deviceAgentTemplates ?? []).map(template => ({
      ...pick(template, ['id', 'name', 'prompt', 'description', 'useCount', 'updatedAt']),
      steps: (template.steps ?? []).map(step => pick(step, ['title', 'detail'])),
    }));
    const runs = await Promise.all((data.deviceAgentRuns ?? []).map(async run => ({
      ...pick(run, ['id', 'deviceId', 'templateId', 'status', 'createdAt', 'finishedAt', 'prompt', 'message']),
      steps: (run.steps ?? []).map(step => pick(step, ['at', 'tool', 'detail', 'error'])),
      content: run.result?.content && pick(run.result.content, ['title', 'body']),
      files: await attachments(run, nextFiles),
    })));
    return { templates, runs };
  }
  let cached, snapshot;
  return {
    list() {
      const current = store.read();
      if (!cached || current !== snapshot) {
        snapshot = current;
        const nextFiles = new Map();
        cached = list(current, nextFiles).then(result => {
          if (snapshot === current) files = nextFiles;
          return result;
        }).catch(error => {
          if (snapshot === current) { cached = null; files.clear(); }
          throw error;
        });
      }
      return cached;
    },
    async openFile(id) {
      const record = files.get(id);
      if (!record || await realpath(record.path) !== record.path) throw new Error('文件已不可用');
      const handle = await open(record.path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const info = await handle.stat();
        if (!info.isFile() || info.nlink !== 1 || record.dev !== info.dev || record.ino !== info.ino ||
            record.size !== info.size) throw new Error('文件已变化');
        return { size: info.size, stream: handle.createReadStream() };
      } catch (error) { await handle.close(); throw error; }
    },
  };
}
