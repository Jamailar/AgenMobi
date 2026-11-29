import { readFile, stat } from 'node:fs/promises';
import { basename, extname } from 'node:path';
import { fault } from '../shared/contracts.mjs';
import { assertFetchableUrl, hostPath } from './workspace.mjs';

export const MAX_LINK_BYTES = 200 * 1024 * 1024;
const TIMEOUT_MS = 120_000;
const MAX_REDIRECTS = 5;
const typeByExt = { '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png',
  '.webp': 'image/webp', '.gif': 'image/gif', '.heic': 'image/heic', '.txt': 'text/plain', '.html': 'text/html', '.pdf': 'application/pdf' };
const extByType = Object.fromEntries(Object.entries(typeByExt).map(([ext, type]) => [type, ext]));

const safeDecode = text => { try { return decodeURIComponent(text); } catch { return text; } };
const cleanName = name => basename(String(name ?? '')).replace(/[\\/:*?"<>|\u0000-\u001f]/gu, '_').slice(0, 180).replace(/^\.{1,2}$/u, '');

function nameFromHeaders(response) {
  const disposition = response.headers.get('content-disposition') ?? '';
  const encoded = /filename\*\s*=\s*(?:UTF-8'')?([^;]+)/iu.exec(disposition)?.[1];
  if (encoded) { try { return decodeURIComponent(encoded.trim().replace(/^"|"$/gu, '')); } catch { /* fall through */ } }
  return /filename\s*=\s*"?([^";]+)"?/iu.exec(disposition)?.[1];
}

/**
 * Read one link the operator supplied: a Mac file (file://, absolute or ~/ path) or an http(s) URL,
 * LAN and localhost included. Returns the bytes with a filename and media type.
 */
export async function fetchLink(value, { fetcher = fetch, lookup, maxBytes = MAX_LINK_BYTES, allowPrivateNetwork = true } = {}) {
  const local = hostPath(value);
  if (local) {
    const info = await stat(local).catch(() => null);
    if (!info?.isFile()) throw fault('NOT_FOUND', `找不到本机文件：${local}`);
    if (info.size > maxBytes) throw fault('FILE_TOO_LARGE', `文件超过 ${Math.round(maxBytes / 1024 / 1024)} MiB：${local}`);
    const filename = cleanName(local) || 'file';
    return { filename, mediaType: typeByExt[extname(filename).toLowerCase()] ?? 'application/octet-stream', data: await readFile(local) };
  }
  let current = value;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const url = await assertFetchableUrl(current, lookup, { allowPrivate: allowPrivateNetwork });
    const response = await fetcher(url.href, { redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS) });
    const location = response.headers.get('location');
    if (response.status >= 300 && response.status < 400 && location) {
      await response.body?.cancel();
      current = new URL(location, url).href;
      continue;
    }
    if (!response.ok) { await response.body?.cancel(); throw fault('DOWNLOAD_FAILED', `下载失败（HTTP ${response.status}）：${url.href}`); }
    if (Number(response.headers.get('content-length')) > maxBytes) { await response.body?.cancel(); throw fault('FILE_TOO_LARGE', `文件超过 ${Math.round(maxBytes / 1024 / 1024)} MiB`); }
    const chunks = [];
    let length = 0;
    for await (const chunk of response.body ?? []) {
      length += chunk.length;
      if (length > maxBytes) throw fault('FILE_TOO_LARGE', `文件超过 ${Math.round(maxBytes / 1024 / 1024)} MiB`);
      chunks.push(chunk);
    }
    const mediaType = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() || 'application/octet-stream';
    let filename = cleanName(nameFromHeaders(response)) || cleanName(safeDecode(url.pathname)) || 'download';
    if (!extname(filename) && extByType[mediaType]) filename += extByType[mediaType];
    return { filename, mediaType, data: Buffer.concat(chunks) };
  }
  throw fault('DOWNLOAD_FAILED', '重定向次数过多');
}
