import { createWriteStream } from 'node:fs';
import { mkdir, mkdtemp, open, readdir, rm, truncate } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { join, extname } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';
import { fault } from '../shared/contracts.mjs';
import { digest, secret } from './security-store.mjs';

const limits = { pictures: 32, videos: 512, install: 512 };
const MiB = 1024 ** 2;
const lifetime = 10 * 60_000;
export const chunkBytes = 32 * 1024;
const partBytes = 4 * MiB;
const formats = {
  '.apk': ['install', '504b0304'], '.png': ['pictures', '89504e470d0a1a0a'],
  '.jpg': ['pictures', 'ffd8ff'], '.jpeg': ['pictures', 'ffd8ff'],
  '.webp': ['pictures', '57454250', 8], '.mp4': ['videos', '66747970', 4],
};
const invalid = () => fault('INVALID_MEDIA', '请检查文件类型、内容、字节数和 SHA-256');
const unavailable = () => fault('UPLOAD_UNAVAILABLE', '上传标识不可用，请检查设备和授权或重新上传');

async function checkFile(item) {
  const file = await open(item.path, 'r');
  try {
    const [, signature, offset = 0] = formats[item.ext];
    const header = Buffer.alloc(16);
    const { bytesRead } = await file.read(header, 0, header.length, 0);
    if ((await file.stat()).size !== item.size || bytesRead < offset + signature.length / 2 ||
        header.toString('hex', offset, offset + signature.length / 2) !== signature ||
        (item.ext === '.webp' && header.toString('ascii', 0, 4) !== 'RIFF')) throw invalid();
    if (item.kind === 'videos' && (bytesRead < 16 || header.readUInt32BE(0) < 16 ||
        header.readUInt32BE(0) > item.size)) throw invalid();
  } finally { await file.close(); }
}

// One bounded spool for browser and agent uploads. Browser files belong to
// a WebSocket client. MCP files belong to one grant, origin and Android device.
export async function createUploads(root) {
  await mkdir(root, { recursive: true, mode: 0o700 });
  for (const dir of await readdir(root)) {
    if (/^batch-[a-zA-Z0-9]{6}$/.test(dir)) await rm(join(root, dir), { recursive: true, force: true });
  }
  let reserved = 0;
  const files = new Map();
  const tickets = new Map();
  async function discard(item) {
    if (!files.delete(item.id)) return;
    if (item.ticket) tickets.delete(item.ticket);
    reserved -= item.size;
    if (item.dir) await rm(item.dir, { recursive: true, force: true, maxRetries: 3 });
  }
  function reserve(filename, size, owner, scope) {
    const ext = extname(filename).toLowerCase();
    const [kind] = formats[ext] ?? [];
    if (!kind || (scope && kind === 'install') || !Number.isSafeInteger(size) || size < 1 || size > limits[kind] * MiB) {
      throw invalid();
    }
    if (reserved + size > 1024 * MiB || files.size >= 64) throw fault('UPLOAD_LIMIT', '暂存区已满');
    const id = randomUUID();
    let label = filename.slice(0, -ext.length).replace(/[^\p{L}\p{N}_.()-]/gu, '_').slice(0, 60) || id;
    if (/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(label)) label = '_' + label;
    const item = { id, size, owner, scope, kind, ext, name: label + ext, expires: Date.now() + lifetime,
      offset: 0, hash: createHash('sha256'), abort: new AbortController() };
    reserved += size;
    files.set(id, item);
    return item;
  }
  async function write(item, input, length, resumable = false) {
    if (item.busy || item.revoked || item.sha256 || item.expires <= Date.now()) throw unavailable();
    if (!Number.isSafeInteger(length) || length <= 0 || item.offset + length > item.size) throw invalid();
    item.busy = true;
    if (item.ticket) tickets.delete(item.ticket);
    const start = item.offset;
    try {
      if (!item.dir) {
        item.dir = await mkdtemp(join(root, 'batch-'));
        item.path = join(item.dir, item.name);
      }
      let received = 0;
      const hash = resumable ? item.hash.copy() : item.hash;
      await pipeline(input, async function* (source) {
        for await (const chunk of source) {
          received += chunk.length;
          if (received > length) throw invalid();
          hash.update(chunk);
          yield chunk;
        }
      }, createWriteStream(item.path, { flags: item.offset ? 'a' : 'wx', mode: 0o600 }), { signal: item.abort.signal });
      if (received !== length || item.revoked) throw invalid();
      item.hash = hash;
      item.offset += length;
      if (item.offset === item.size) {
        await checkFile(item);
        const hash = item.hash.digest('hex');
        if (item.revoked || (item.scope?.sha256 && item.scope.sha256 !== hash)) throw invalid();
        item.sha256 = hash;
      }
      item.expires = Date.now() + lifetime;
      return { uploadId: item.id, bytes: item.offset, complete: !!item.sha256, sha256: item.sha256,
        expiresAt: new Date(item.expires).toISOString() };
    } catch (error) {
      // A disconnected ranged PUT may have written a prefix. Only committed
      // parts count toward the hash and offset returned on the next prepare.
      if (resumable && !item.revoked && item.offset === start && item.path && !input.complete) {
        try {
          if (start) await truncate(item.path, start);
          else await rm(item.path, { force: true });
        } catch { await discard(item); }
      } else await discard(item);
      throw error;
    }
    finally { item.busy = false; }
  }
  async function save(input, filename, size, owner) {
    const item = reserve(filename, size, owner);
    await write(item, input, size);
    return { id: item.id };
  }
  function permit(item) {
    if (item.ticket) tickets.delete(item.ticket);
    const token = 'am_up_' + secret();
    item.ticket = digest(token);
    tickets.set(item.ticket, item);
    return { method: 'PUT', url: item.scope.origin + '/mcp/media', headers: { Authorization: 'Bearer ' + token } };
  }
  function prepare(client, { deviceId, filename, bytes, sha256, uploadId }) {
    if (!client.grantId || !client.origin || client.destroyed) throw unavailable();
    const scope = { deviceId, origin: client.origin, sha256: sha256?.toLowerCase(), filename };
    const item = uploadId ? files.get(uploadId) : reserve(filename, bytes, client.grantId, scope);
    if (uploadId && (!owns(item, client, deviceId) || item.busy || item.job || item.expires <= Date.now() ||
        item.size !== bytes || item.scope.filename !== filename || !scope.sha256 || item.scope.sha256 !== scope.sha256)) {
      throw unavailable();
    }
    return { uploadId: item.id, bytes, offset: item.offset, expiresAt: new Date(item.expires).toISOString(),
      maxChunkBytes: chunkBytes, maxPartBytes: partBytes, complete: !!item.sha256,
      ...(item.sha256 ? { sha256: item.sha256 } : permit(item)) };
  }
  async function receive(req, origin, allowed) {
    const token = req.headers.authorization?.match(/^Bearer (am_up_[\w-]{43})$/i)?.[1];
    const item = token && tickets.get(digest(token));
    if (!item || item.scope.origin !== origin || item.expires <= Date.now() ||
        !allowed(item.owner, item.scope.deviceId)) throw unavailable();
    const length = Number(req.headers['content-length']);
    if (req.headers['content-encoding']) throw invalid();
    const range = req.headers['content-range'];
    if (range === undefined) {
      if (item.offset || length !== item.size) throw invalid();
      return write(item, req, length);
    }
    if (!item.scope.sha256 || length > partBytes || (length < chunkBytes && item.offset + length !== item.size) ||
        range !== `bytes ${item.offset}-${item.offset + length - 1}/${item.size}`) throw invalid();
    const receipt = await write(item, req, length, true);
    if (item.revoked) throw unavailable();
    return receipt.complete ? receipt : { ...receipt, ...permit(item) };
  }
  function owns(item, client, deviceId) {
    return item?.scope && !item.revoked && !client.destroyed && item.owner === client.grantId &&
      item.scope.origin === client.origin && item.scope.deviceId === deviceId;
  }
  function chunk(client, { deviceId, uploadId, offset, base64 }) {
    const item = files.get(uploadId);
    if (!owns(item, client, deviceId)) throw unavailable();
    if (offset !== item.offset) throw fault('UPLOAD_OFFSET', '请按已接收字节数续传');
    const data = Buffer.from(base64, 'base64');
    if (data.length > chunkBytes || data.toString('base64') !== base64) throw invalid();
    return write(item, Readable.from(data), data.length);
  }
  async function run(ids, kind, owner, submit, agent) {
    const items = [...new Set(ids)].map(id => files.get(id));
    if (!items.length || items.length !== ids.length ||
        items.some(item => !item || item.owner !== owner || item.kind !== kind || !item.sha256 || item.busy ||
          item.revoked || item.job || item.expires <= Date.now())) throw unavailable();
    for (const item of items) item.busy = true;
    try {
      const job = await submit(items.map(item => item.path));
      for (const item of items) { item.job = job; item.expires = Infinity; }
      return job;
    } catch (error) {
      if (!agent || items.some(i => i.revoked)) await Promise.all(items.map(discard));
      throw error;
    } finally { for (const item of items) item.busy = false; }
  }
  async function send(client, { deviceId, uploads }, submit) {
    const items = uploads.map(id => files.get(id));
    if (!items.length || !items.every(item => owns(item, client, deviceId))) throw unavailable();
    const kind = items[0].kind;
    if ((kind === 'videos' && items.length !== 1) || items.some(item => item.kind !== kind)) throw invalid();
    const jobId = await run(uploads, kind, client.grantId, submit, true);
    return { jobId, deviceId, kind, count: items.length };
  }
  function revoke(grantId, origin) {
    for (const item of files.values()) {
      if (!item.scope || (grantId && item.owner !== grantId) || (origin && item.scope.origin !== origin)) continue;
      item.revoked = true;
      item.abort.abort();
      if (item.ticket) tickets.delete(item.ticket);
      if (!item.busy && !item.job) void discard(item).catch(() => console.error('Upload cleanup failed'));
    }
  }
  async function sweep(jobs) {
    for (const item of files.values()) {
      if (item.busy) continue;
      const job = item.job && jobs.find(entry => entry.id === item.job);
      if (job?.targets.some(t => ['running', 'queued'].includes(t.status))) continue;
      if (item.job && item.expires === Infinity) {
        item.expires = !job || job.targets.every(t => t.status === 'succeeded') ? 0 : Date.now() + 30 * 60_000;
      }
      if (item.revoked || item.expires <= Date.now()) await discard(item);
    }
  }
  return { save, run, sweep, prepare, receive, chunk, send, revoke,
    available: jobId => [...files.values()].some(f => f.job === jobId && !f.revoked && f.expires > Date.now()) };
}
