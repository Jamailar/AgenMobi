import { createWriteStream } from 'node:fs';
import { mkdir, mkdtemp, open, readdir, rm } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join, extname } from 'node:path';
import { pipeline } from 'node:stream/promises';

const limits = { pictures: 32, videos: 512, install: 512 };
const MiB = 1024 ** 2;
const formats = {
  '.apk': ['install', '504b0304'], '.png': ['pictures', '89504e470d0a1a0a'],
  '.jpg': ['pictures', 'ffd8ff'], '.jpeg': ['pictures', 'ffd8ff'],
  '.webp': ['pictures', '57454250', 8], '.mp4': ['videos', '66747970', 4],
};

// Files are staged under a server-assigned directory. The client only receives an opaque id.
export async function createUploads(root) {
  await mkdir(root, { recursive: true, mode: 0o700 });
  for (const dir of await readdir(root)) {
    if (/^batch-[a-zA-Z0-9]{6}$/.test(dir)) await rm(join(root, dir), { recursive: true, force: true });
  }
  let reserved = 0;
  const files = new Map();
  async function discard(item) {
    if (!files.delete(item.id)) return;
    await rm(item.dir, { recursive: true, force: true });
    reserved -= item.size;
  }
  async function save(input, filename, size, owner) {
    const ext = extname(filename).toLowerCase();
    const [kind, signature, offset = 0] = formats[ext] ?? [];
    if (!kind || !Number.isSafeInteger(size) || size < 1 || size > limits[kind] * MiB ||
        reserved + size > 1024 * MiB || files.size >= 64) throw new Error('不支持的文件类型或文件过大');
    const id = randomUUID();
    const label = filename.slice(0, -ext.length).replace(/[^\p{L}\p{N}_.()-]/gu, '_').slice(0, 60) || id;
    reserved += size;
    const dir = await mkdtemp(join(root, 'batch-')).catch(error => { reserved -= size; throw error; });
    const item = { id, dir, path: join(dir, label + ext), size, owner, kind, expires: Infinity };
    files.set(id, item);
    try {
      await pipeline(input, createWriteStream(item.path, { flags: 'wx', mode: 0o600 }));
      const file = await open(item.path, 'r');
      try {
        const header = Buffer.alloc(signature.length / 2);
        await file.read(header, 0, header.length, offset);
        if ((await file.stat()).size !== size || header.toString('hex') !== signature) throw new Error('文件内容与格式不符');
      } finally { await file.close(); }
      item.expires = Date.now() + 10 * 60_000;
      return { id };
    } catch (error) { await discard(item); throw error; }
  }
  async function run(ids, kind, owner, submit) {
    const items = [...new Set(ids)].map(id => files.get(id));
    if (!items.length || items.some(item => !item || item.owner !== owner || item.kind !== kind ||
        !Number.isFinite(item.expires) || item.expires < Date.now())) throw new Error('请重新选择文件');
    for (const item of items) item.expires = Infinity;
    try {
      const job = await submit(items.map(item => item.path));
      for (const item of items) item.job = job;
      return job;
    } catch (error) { await Promise.all(items.map(discard)); throw error; }
  }
  async function sweep(jobs) {
    for (const item of files.values()) {
      const job = item.job && jobs.find(entry => entry.id === item.job);
      if (job && !job.targets.some(t => ['running', 'queued'].includes(t.status))) {
        if (job.targets.every(t => t.status === 'succeeded')) item.expires = 0;
        else if (item.expires === Infinity) item.expires = Date.now() + 30 * 60_000;
      }
      if (item.expires < Date.now() && !job?.targets.some(t => ['running','queued'].includes(t.status))) await discard(item);
    }
  }
  return { save, run, sweep, available: jobId => [...files.values()].some(f => f.job === jobId) };
}
