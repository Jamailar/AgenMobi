import { lookup as dnsLookup } from 'node:dns/promises';
import { copyFile, mkdir, open, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { basename, extname, join, relative, resolve, sep } from 'node:path';
import { isIP } from 'node:net';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';
import { execFile } from 'node:child_process';

const MAX_FILE_BYTES = 200 * 1024 * 1024;
const MAX_RUN_BYTES = 1024 * 1024 * 1024;
const MAX_TEXT_CHARS = 20_000;
const MAX_INPUT_FILES = 64;
export const IMAGE_TYPES = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.heic', '.heif', '.bmp', '.tif', '.tiff']);
export const PHONE_IMAGE_TYPES = new Set(['.png', '.jpg', '.jpeg', '.webp']);
export const PHONE_MEDIA_TYPES = new Set([...PHONE_IMAGE_TYPES, '.mp4']);
const VIDEO_TYPES = new Set(['.mp4', '.mov', '.m4v', '.webm']);
const HTML_TYPES = new Set(['.html', '.htm', '.xhtml']);
const TEXT_TYPES = new Set(['.txt', '.md', '.markdown', '.json', '.csv', '.tsv', '.xml', '.yaml', '.yml', '.srt', '.vtt', '.log',
  ...HTML_TYPES]);
const DOCUMENT_TYPES = new Set(['.pdf', '.doc', '.docx', '.ppt', '.pptx', '.xls', '.xlsx', '.pages', '.key', '.numbers']);

const fault = (code, message) => Object.assign(new Error(message), { code });

export function fileKind(name) {
  const ext = extname(name).toLowerCase();
  if (IMAGE_TYPES.has(ext)) return 'image';
  if (VIDEO_TYPES.has(ext)) return 'video';
  if (HTML_TYPES.has(ext)) return 'html';
  if (TEXT_TYPES.has(ext)) return 'text';
  if (DOCUMENT_TYPES.has(ext)) return 'document';
  return 'other';
}

/** A filename that is safe on the host and accepted by the phone transfer job. */
export function safeFileName(name, fallback = 'file') {
  const ext = extname(String(name)).toLowerCase().replace(/[^a-z0-9.]/g, '').slice(0, 10).replace(/^\.$/, '');
  let stem = basename(String(name), extname(String(name))).normalize('NFC')
    .replace(/[^\p{L}\p{N}_ ().\[\]-]+/gu, '_').replace(/^[.\s_]+|[.\s]+$/g, '').slice(0, 80);
  if (!stem) stem = fallback;
  if (/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(stem)) stem = '_' + stem;
  return stem + ext;
}

// Addresses a page or download must never reach: loopback, private networks,
// link-local (cloud metadata), carrier NAT and unspecified addresses.
export function isPrivateAddress(address) {
  const version = isIP(address);
  if (version === 4) {
    const [a, b] = address.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  if (version === 6) {
    const lower = address.toLowerCase();
    const mapped = lower.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return isPrivateAddress(mapped[1]);
    return lower === '::' || lower === '::1' || /^f[cd]/.test(lower) || /^fe[89ab]/.test(lower) || /^ff/.test(lower);
  }
  return true;
}

/**
 * Validates an http(s) URL. With `allowPrivate` (the agent default) localhost and LAN hosts are reachable,
 * because the operator explicitly wants local material read. Without it, public addresses only.
 */
export async function assertFetchableUrl(value, lookup = dnsLookup, { allowPrivate = true } = {}) {
  let url;
  try { url = new URL(value); } catch { throw fault('INVALID_URL', '链接格式无效'); }
  if (!['http:', 'https:'].includes(url.protocol)) throw fault('INVALID_URL', '只能读取 http 或 https 链接');
  if (allowPrivate) return url;
  return assertPublicUrl(value, lookup);
}

/** Rejects URLs that are not public http(s). Resolves the host so a public name pointing at a private address is caught too. */
export async function assertPublicUrl(value, lookup = dnsLookup) {
  let url;
  try { url = new URL(value); } catch { throw fault('INVALID_URL', '链接格式无效'); }
  if (!['http:', 'https:'].includes(url.protocol)) throw fault('INVALID_URL', '只能读取 http 或 https 链接');
  if (url.username || url.password) throw fault('INVALID_URL', '链接不能包含账号密码');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) throw fault('URL_BLOCKED', '不能访问本机或局域网地址');
  const addresses = isIP(host) ? [{ address: host }] : await lookup(host, { all: true }).catch(() => {
    throw fault('URL_UNREACHABLE', `无法解析 ${host}`);
  });
  if (!addresses.length || addresses.some(item => isPrivateAddress(item.address))) throw fault('URL_BLOCKED', '不能访问本机或局域网地址');
  return url;
}

/** A host path given as an absolute path, `~/...` or a file:// URL; undefined for workspace-relative paths. */
export function hostPath(value) {
  if (typeof value !== 'string') return undefined;
  const text = value.trim();
  if (/^file:\/\//iu.test(text)) {
    try { return resolve(fileURLToPath(text)); } catch { throw fault('INVALID_ARGUMENT', `无效的本机文件地址：${text}`); }
  }
  if (text === '~' || text.startsWith('~/')) return resolve(join(homedir(), text.slice(1)));
  if (process.platform === 'win32') {
    if (/^[a-z]:[\\/]/i.test(text)) return resolve(text);
    if (text.startsWith('~\\')) return resolve(homedir(), text.slice(2));
    return undefined;
  }
  if (text.startsWith('/')) return resolve(text);
  return undefined;
}

const DOCUMENT_TEXT_TIMEOUT_MS = 30_000;
/** Plain text of an office document or PDF using tools that ship with macOS (textutil) or are commonly installed (pdftotext). */
function documentText(full, run = execFile) {
  const ext = extname(full).toLowerCase();
  const [command, args] = ext === '.pdf' ? ['pdftotext', ['-layout', '-enc', 'UTF-8', full, '-']]
    : ['textutil', ['-convert', 'txt', '-stdout', full]];
  return new Promise((done, fail) => run(command, args, { windowsHide: true, timeout: DOCUMENT_TEXT_TIMEOUT_MS, maxBuffer: 32 * 1024 * 1024, encoding: 'utf8' },
    (error, stdout) => error ? fail(error) : done(stdout)));
}

/**
 * Files for one run: `inputs/` holds copies of what the person attached, `work/` holds what the AI makes.
 * The AI addresses workspace files by these relative paths. Host paths (absolute, `~/` or file://) are first
 * copied into `inputs/`, so the AI can read any local file the operator points it at.
 */
export function createWorkspace({ root, image, fetcher = fetch, lookup = dnsLookup, allowPrivateNetwork = true, extractText = documentText }) {
  const inputsDir = join(root, 'inputs');
  const workDir = join(root, 'work');
  /** Attached files, in order, with where they came from. */
  const attached = [];
  const urls = [];

  async function ensure() {
    await mkdir(inputsDir, { recursive: true, mode: 0o700 });
    await mkdir(workDir, { recursive: true, mode: 0o700 });
  }

  async function usedBytes() {
    let total = 0;
    for (const dir of [inputsDir, workDir]) {
      for (const name of await readdir(dir).catch(() => [])) total += (await stat(join(dir, name)).catch(() => ({ size: 0 }))).size;
    }
    return total;
  }

  async function uniquePath(dir, name) {
    const ext = extname(name);
    const stem = basename(name, ext);
    for (let index = 0; index < 1000; index++) {
      const candidate = join(dir, index ? `${stem}-${index + 1}${ext}` : name);
      try { await stat(candidate); } catch { return candidate; }
    }
    throw fault('INVALID_ARGUMENT', '文件名重复过多');
  }

  async function reserveBytes(size) {
    if (size > MAX_FILE_BYTES) throw fault('FILE_TOO_LARGE', `单个文件不能超过 ${MAX_FILE_BYTES / 1024 / 1024} MB`);
    if (await usedBytes() + size > MAX_RUN_BYTES) throw fault('FILE_TOO_LARGE', '这次任务的文件总量超过上限');
  }

  async function importFiles(paths, { staged = false } = {}) {
    if (paths.length + attached.length > MAX_INPUT_FILES) throw fault('INVALID_ARGUMENT', `每次最多附带 ${MAX_INPUT_FILES} 个文件`);
    await ensure();
    for (const source of paths) {
      const info = await stat(source);
      if (!info.isFile()) throw fault('INVALID_ARGUMENT', `${basename(source)} 不是文件`);
      await reserveBytes(info.size);
      const target = await uniquePath(inputsDir, safeFileName(basename(source)));
      await copyFile(source, target);
      const origin = staged ? target : source;
      const kind = fileKind(source);
      attached.push({ path: rel(target), name: basename(source), source: origin, size: info.size, kind });
    }
  }

  function addUrls(list) {
    for (const value of list) {
      let url;
      try { url = new URL(value); } catch { throw fault('INVALID_URL', `链接格式无效：${value}`); }
      if (!['http:', 'https:'].includes(url.protocol)) throw fault('INVALID_URL', `只支持 http 或 https 链接：${value}`);
      if (!urls.includes(url.href)) urls.push(url.href);
    }
  }

  function rel(path) { return relative(root, path).split(sep).join('/'); }

  /** Accepts a workspace path or a host path; a local file is copied into inputs/ once and its workspace path returned. */
  async function localize(value) {
    const source = hostPath(value);
    if (!source) return value;
    if (source === root || source.startsWith(root + sep)) return rel(source);
    const known = attached.find(item => item.source === source);
    if (known) return known.path;
    const info = await stat(source).catch(() => null);
    if (!info) throw fault('NOT_FOUND', `找不到本机文件：${source}`);
    if (!info.isFile()) throw fault('INVALID_ARGUMENT', `${source} 不是文件`);
    await importFiles([source]);
    return attached.at(-1).path;
  }

  /** Resolves a workspace-relative path such as `inputs/a.jpg`. */
  function resolvePath(value, { write = false } = {}) {
    if (typeof value !== 'string' || !value.trim()) throw fault('INVALID_ARGUMENT', '请提供文件路径');
    const cleaned = value.trim().replace(/^\.?\//, '');
    const full = resolve(root, cleaned);
    const inside = full.startsWith(inputsDir + sep) || full.startsWith(workDir + sep);
    if (!inside) throw fault('INVALID_ARGUMENT', '只能使用 inputs/ 或 work/ 里的文件');
    if (write && !full.startsWith(workDir + sep)) throw fault('INVALID_ARGUMENT', '只能写入 work/');
    return full;
  }

  /** Validate one workspace asset before handing its absolute path to a phone transfer job. */
  async function validatePhoneMediaPath(path) {
    const full = resolvePath(path);
    const ext = extname(full).toLowerCase();
    if (!PHONE_MEDIA_TYPES.has(ext)) throw fault('INVALID_ARGUMENT', '只能传 JPG、PNG、WebP 图片或 MP4 视频');
    const info = await stat(full).catch(() => null);
    if (!info?.isFile() || info.size < 1 || info.size > MAX_FILE_BYTES) {
      throw fault('INVALID_ARGUMENT', '文件不存在、为空或超过大小限制');
    }
    return { path: full, kind: ext === '.mp4' ? 'video' : 'image', name: basename(full), size: info.size };
  }

  async function listing() {
    const work = [];
    for (const name of (await readdir(workDir).catch(() => [])).sort()) {
      const info = await stat(join(workDir, name)).catch(() => null);
      if (info?.isFile()) work.push({ path: `work/${name}`, size: info.size, kind: fileKind(name) });
    }
    return {
      files: attached.map(({ path, name, size, kind }) => ({ path, name, size, kind })),
      urls: [...urls],
      work,
    };
  }

  async function readText(full, offset = 0) {
    const handle = await open(full, 'r');
    try {
      const { size } = await handle.stat();
      const start = Math.max(0, Math.min(offset, size));
      const length = Math.min(size - start, MAX_TEXT_CHARS * 4);
      const buffer = Buffer.alloc(length);
      await handle.read(buffer, 0, length, start);
      let text = buffer.toString('utf8');
      // Avoid ending in the middle of a multi-byte character.
      if (start + length < size) text = text.replace(/�+$/, '');
      if (text.length > MAX_TEXT_CHARS) text = text.slice(0, MAX_TEXT_CHARS);
      const consumed = Buffer.byteLength(text, 'utf8');
      const next = start + consumed < size ? start + consumed : undefined;
      return { kind: 'text', text, size, offset: start, ...(next ? { nextOffset: next } : {}) };
    } finally { await handle.close(); }
  }

  async function readFile(value, { offset = 0 } = {}) {
    const path = await localize(value);
    const full = resolvePath(path);
    const info = await stat(full).catch(() => { throw fault('NOT_FOUND', `找不到 ${path}`); });
    if (!info.isFile()) throw fault('NOT_FOUND', `找不到 ${path}`);
    const kind = fileKind(full);
    if (kind === 'image') {
      const view = await image.convert(full, { maxSize: 1568, quality: 82 });
      return { kind: 'image', path, width: view.width, height: view.height, mediaType: 'image/jpeg', data: view.data.toString('base64') };
    }
    if (kind === 'text' || kind === 'html') {
      return { path, ...(await readText(full, offset)),
        ...(kind === 'html' ? { hint: '这是 HTML 源码。用 read_web 可以读取渲染后的正文和图片，用 render_page 可以截成图片。' } : {}) };
    }
    if (kind === 'video') return { kind: 'video', path, size: info.size,
      hint: extname(full).toLowerCase() === '.mp4'
        ? '视频不能直接预览；可用 send_video 将这个 MP4 传到已连接的 Android 手机。'
        : '视频不能直接预览；传到手机前请转换为 MP4。' };
    if (kind === 'document') {
      let text;
      try { text = await extractText(full); }
      catch { return { kind: 'document', path, size: info.size, hint: '这台电脑缺少读取该文档的工具（PDF 需要 pdftotext，Office 文档需要 macOS textutil）。可用 render_page 或让用户提供文字、图片版本。' }; }
      const start = Math.max(0, Math.min(offset, text.length));
      const slice = text.slice(start, start + MAX_TEXT_CHARS);
      const next = start + slice.length < text.length ? start + slice.length : undefined;
      return { kind: 'document', path, text: slice, size: info.size, offset: start, ...(next ? { nextOffset: next } : {}) };
    }
    return { kind: 'other', path, size: info.size, hint: '无法读取这种文件。' };
  }

  async function writeText(name, content) {
    await ensure();
    const fileName = safeFileName(name, 'note');
    const target = resolvePath(`work/${extname(fileName) ? fileName : `${fileName}.txt`}`, { write: true });
    const bytes = Buffer.byteLength(content, 'utf8');
    await reserveBytes(bytes);
    await writeFile(target, content, { mode: 0o600 });
    return { path: rel(target), size: bytes };
  }

  async function convertImage(value, { maxSize, crop, name } = {}) {
    await ensure();
    const full = resolvePath(await localize(value));
    if (fileKind(full) !== 'image') throw fault('INVALID_ARGUMENT', '只能转换图片');
    const result = await image.convert(full, { maxSize: maxSize ?? 2560, crop, quality: 90 });
    await reserveBytes(result.data.length);
    const fileName = safeFileName(name ? basename(name, extname(name)) : basename(full, extname(full)), 'image') + '.jpg';
    const target = await uniquePath(workDir, fileName);
    await writeFile(target, result.data, { mode: 0o600 });
    return { path: rel(target), width: result.width, height: result.height, size: result.data.length };
  }

  async function saveBuffer(name, data) {
    await ensure();
    await reserveBytes(data.length);
    const target = await uniquePath(workDir, safeFileName(name, 'download'));
    await writeFile(target, data, { mode: 0o600 });
    return { path: rel(target), size: data.length, kind: fileKind(target) };
  }

  /** Downloads an http(s) URL (LAN included unless disabled), or copies a local file (absolute path, `~/` or file://) into work/. */
  async function download(value, name) {
    const source = hostPath(value);
    if (!source) { try { new URL(value); } catch { throw fault('INVALID_URL', '链接格式无效'); } }
    if (source) {
      const info = await stat(source).catch(() => null);
      if (!info?.isFile()) throw fault('NOT_FOUND', '找不到这个文件');
      await ensure();
      await reserveBytes(info.size);
      const target = await uniquePath(workDir, safeFileName(name || basename(source)));
      await copyFile(source, target);
      return { path: rel(target), size: info.size, kind: fileKind(target) };
    }
    let current = value;
    for (let hop = 0; hop < 5; hop++) {
      const checked = await assertFetchableUrl(current, lookup, { allowPrivate: allowPrivateNetwork });
      const response = await fetcher(checked.href, { redirect: 'manual', signal: AbortSignal.timeout(60_000),
        headers: { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15' } });
      if (response.status >= 300 && response.status < 400 && response.headers.get('location')) {
        await response.body?.cancel();
        current = new URL(response.headers.get('location'), checked).href;
        continue;
      }
      if (!response.ok) { await response.body?.cancel(); throw fault('DOWNLOAD_FAILED', `下载失败（HTTP ${response.status}）`); }
      const declared = Number(response.headers.get('content-length'));
      if (declared > MAX_FILE_BYTES) { await response.body?.cancel(); throw fault('FILE_TOO_LARGE', '文件太大'); }
      const chunks = [];
      let length = 0;
      for await (const chunk of response.body) {
        length += chunk.length;
        if (length > MAX_FILE_BYTES) throw fault('FILE_TOO_LARGE', '文件太大');
        chunks.push(chunk);
      }
      const type = response.headers.get('content-type')?.split(';')[0].trim() ?? '';
      const ext = extname(checked.pathname) || { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'image/gif': '.gif',
        'video/mp4': '.mp4', 'text/html': '.html', 'text/plain': '.txt', 'application/pdf': '.pdf' }[type] || '';
      const fallback = basename(decodeURIComponent(checked.pathname)) || 'download';
      const fileName = name ? (extname(name) ? name : name + ext) : (extname(fallback) ? fallback : fallback + ext);
      return saveBuffer(fileName, Buffer.concat(chunks));
    }
    throw fault('DOWNLOAD_FAILED', '重定向次数过多');
  }

  /** The original file for an attached HTML, so relative images and styles still load when rendered. */
  function htmlSource(path) {
    const full = resolvePath(path);
    const entry = attached.find(item => resolve(root, item.path) === full);
    return entry?.kind === 'html' ? entry.source : full;
  }

  return { root, inputsDir, workDir, ensure, importFiles, addUrls, listing, resolvePath, localize, validatePhoneMediaPath, readFile, writeText, convertImage,
    download, saveBuffer, htmlSource, attached: () => attached.map(({ path, name, size, kind }) => ({ path, name, size, kind })),
    urls: () => [...urls], remove: () => rm(root, { recursive: true, force: true }) };
}
