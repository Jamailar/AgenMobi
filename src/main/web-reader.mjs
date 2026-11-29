import { pathToFileURL } from 'node:url';
import { isIP } from 'node:net';
import { assertFetchableUrl, isPrivateAddress } from './workspace.mjs';

const LOAD_TIMEOUT_MS = 25_000;
const SETTLE_MS = 1_200;
const MAX_TEXT = 30_000;
const MAX_CAPTURE_HEIGHT = 16_000;
const fault = (code, message) => Object.assign(new Error(message), { code });

// Runs inside the page. Returns readable text and the images worth reusing.
const extract = `(() => {
  const pick = document.querySelector('article') || document.querySelector('main') || document.body;
  const text = (pick ? pick.innerText : '').replace(/\\n{3,}/g, '\\n\\n').trim();
  const meta = name => document.querySelector('meta[property="' + name + '"],meta[name="' + name + '"]')?.content || '';
  const seen = new Set();
  const images = [];
  for (const img of document.images) {
    const src = img.currentSrc || img.src;
    if (!src || src.startsWith('data:') || seen.has(src)) continue;
    const width = img.naturalWidth, height = img.naturalHeight;
    if (width && height && (width < 160 || height < 160)) continue;
    seen.add(src);
    images.push({ src, alt: (img.alt || '').slice(0, 200), width, height });
    if (images.length >= 60) break;
  }
  const ogImage = meta('og:image');
  if (ogImage && !seen.has(ogImage)) images.unshift({ src: ogImage, alt: 'og:image', width: 0, height: 0 });
  return { title: document.title || meta('og:title'), description: meta('description') || meta('og:description'),
    url: location.href, text, images, height: Math.max(document.documentElement.scrollHeight, document.body?.scrollHeight || 0) };
})()`;

/**
 * Reads and screenshots pages in a hidden, sandboxed window with its own throwaway session:
 * no cookies from anywhere else, no Node, no popups and no downloads. Local and LAN addresses are
 * reachable by default because the operator directs what is read; pass allowPrivateNetwork:false to block them.
 */
export function createWebReader({ BrowserWindow, session, nativeImage, lookup, allowPrivateNetwork = true }) {
  let reader;
  function readerSession() {
    if (reader) return reader;
    reader = session.fromPartition('agenmobi-reader');
    reader.setPermissionRequestHandler((_contents, _permission, done) => done(false));
    reader.on('will-download', event => event.preventDefault());
    reader.webRequest.onBeforeRequest((details, done) => {
      try {
        const url = new URL(details.url);
        if (url.protocol === 'http:' || url.protocol === 'https:') {
          const host = url.hostname.replace(/^\[|\]$/g, '');
          const blocked = !allowPrivateNetwork && (host === 'localhost' || host.endsWith('.localhost') || (isIP(host) && isPrivateAddress(host)));
          return done({ cancel: blocked });
        }
        return done({ cancel: !['file:', 'data:', 'blob:', 'about:'].includes(url.protocol) });
      } catch { return done({ cancel: true }); }
    });
    return reader;
  }

  async function open(target, width) {
    let address;
    if (target.file) address = pathToFileURL(target.file).href;
    else address = (await assertFetchableUrl(target.url, lookup, { allowPrivate: allowPrivateNetwork })).href;
    const window = new BrowserWindow({
      show: false, width, height: Math.round(width * 16 / 9), useContentSize: true, paintWhenInitiallyHidden: true,
      webPreferences: { session: readerSession(), sandbox: true, contextIsolation: true, nodeIntegration: false,
        javascript: true, images: true, webSecurity: true, backgroundThrottling: false, offscreen: false },
    });
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    window.webContents.setAudioMuted(true);
    // A web page may not navigate into local files.
    window.webContents.on('will-navigate', (event, next) => {
      if (!target.file && !/^https?:/i.test(next)) event.preventDefault();
    });
    window.webContents.on('will-redirect', (event, next) => {
      if (!target.file && !/^https?:/i.test(next)) event.preventDefault();
    });
    try {
      await Promise.race([
        window.loadURL(address, { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1' }),
        new Promise((_, reject) => setTimeout(() => reject(fault('PAGE_TIMEOUT', '页面加载超时')), LOAD_TIMEOUT_MS)),
      ]);
    } catch (error) {
      // Pages that keep loading subresources still have usable content.
      if (error?.code !== 'PAGE_TIMEOUT' && !window.webContents.getURL()) { window.destroy(); throw fault('PAGE_FAILED', '页面打不开'); }
    }
    await new Promise(resolve => setTimeout(resolve, SETTLE_MS));
    return window;
  }

  async function read(target) {
    const window = await open(target, 1280);
    try {
      const page = await window.webContents.executeJavaScript(extract, true);
      const text = page.text.length > MAX_TEXT ? page.text.slice(0, MAX_TEXT) : page.text;
      return { title: page.title, description: page.description, url: target.file ? undefined : page.url,
        text, truncated: page.text.length > MAX_TEXT, images: page.images };
    } finally { window.destroy(); }
  }

  /** Captures a page at phone width: the first screen, the whole page, or the whole page cut into pages of `ratio`. */
  async function render(target, { mode = 'full', width = 430, ratio = [3, 4] } = {}) {
    const window = await open(target, width);
    try {
      let height = Math.round(width * 16 / 9);
      if (mode !== 'screen') {
        const page = await window.webContents.executeJavaScript(extract, true);
        height = Math.min(Math.max(page.height, 200), MAX_CAPTURE_HEIGHT);
        window.setContentSize(width, height);
        await new Promise(resolve => setTimeout(resolve, 700));
      }
      const captured = await window.webContents.capturePage();
      if (captured.isEmpty()) throw fault('PAGE_FAILED', '截图失败');
      if (mode !== 'pages') return [captured];
      const size = captured.getSize();
      const pageHeight = Math.round(size.width * ratio[1] / ratio[0]);
      const pages = [];
      for (let top = 0; top < size.height && pages.length < 20; top += pageHeight) {
        const slice = captured.crop({ x: 0, y: top, width: size.width, height: Math.min(pageHeight, size.height - top) });
        // Pad the last page so every page keeps the same ratio.
        if (slice.getSize().height < pageHeight && pages.length) {
          if (slice.getSize().height < pageHeight * 0.15) break;
          const canvas = Buffer.alloc(size.width * pageHeight * 4, 255);
          const bitmap = slice.toBitmap();
          bitmap.copy(canvas, 0, 0, bitmap.length);
          pages.push(nativeImage.createFromBitmap(canvas, { width: size.width, height: pageHeight, scaleFactor: slice.getScaleFactors?.()[0] ?? 1 }));
        } else pages.push(slice);
      }
      return pages;
    } finally { window.destroy(); }
  }

  return { read, render };
}
