import { execFile as execFileCallback } from 'node:child_process';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { selectDevice } from './adb.mjs';

const execFile = promisify(execFileCallback);
const adbPath = process.env.AGENMOBI_ADB || fileURLToPath(new URL('../.m0/platform-tools/adb', import.meta.url));
const serial = process.argv[2];
const { transportId } = await selectDevice({ serial, adbPath });
const adb = (...args) => execFile(adbPath, ['-t', String(transportId), ...args], { timeout: 12_000 });

const html = `<!doctype html>
<html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>AgenMobi M0 真机测试</title>
<style>
  body { margin:0; padding:16px; font:18px system-ui,sans-serif; background:#fff; color:#142629 }
  h1 { font-size:21px; margin:0 0 12px }
  input,button { display:block; margin:10px 0; font:inherit; padding:8px }
  input[type=text] { width:min(340px, 90%); border:3px solid #16617b }
  #mark { width:min(250px, 75%); min-height:60px; background:#087b68; border:0; color:white }
  #picked { max-width:144px; max-height:94px }
</style>
<h1>AgenMobi M0 真机测试</h1>
<button id="mark">点击坐标验证</button>
<input id="entry" type="text" placeholder="点击这里，再粘贴中文" autocomplete="off">
<label>选择测试图片 <input id="file" type="file"></label>
<p id="result"></p><img id="picked" alt="">
<script>
  const result = document.querySelector('#result');
  const post = (type, data = {}) => fetch('/event', { method:'POST', body: JSON.stringify({ type, ...data }) });
  const viewport = () => ({ width:innerWidth, height:innerHeight, dpr:devicePixelRatio, angle:screen.orientation?.angle });
  document.querySelector('#mark').onclick = () => {
    result.textContent = '点击命中 · ' + innerWidth + ' × ' + innerHeight;
    post('tap', viewport());
  };
  document.querySelector('#entry').oninput = ({ target }) => {
    const matched = target.value === 'AgenMobi 中文粘贴验证';
    result.textContent = matched ? '中文粘贴命中' : '收到输入';
    post('text', { matched });
  };
  document.querySelector('#file').onchange = async ({ target }) => {
    const file = target.files[0];
    if (!file) return;
    const hash = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
    const sha256 = Array.from(new Uint8Array(hash), value => value.toString(16).padStart(2, '0')).join('');
    document.querySelector('#picked').src = URL.createObjectURL(file);
    result.textContent = file.name;
    post('image', { name:file.name, size:file.size, sha256 });
  };
  let touchStart;
  addEventListener('touchstart', event => {
    touchStart = event.changedTouches[0];
  }, { passive: true });
  addEventListener('touchend', event => {
    const end = event.changedTouches[0];
    if (touchStart && Math.hypot(end.clientX - touchStart.clientX, end.clientY - touchStart.clientY) > 35) {
      post('swipe', viewport());
    }
    touchStart = undefined;
  }, { passive: true });
  addEventListener('resize', () => post('viewport', viewport()));
  post('ready', viewport());
</script>`;

const server = createServer((req, res) => {
  if (req.method === 'GET' && req.url === '/') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    res.end(html);
    return;
  }
  if (req.method === 'POST' && req.url === '/event') {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', chunk => {
      body += chunk;
      if (body.length > 4096) req.destroy();
    });
    req.on('end', () => {
      try { console.log(JSON.stringify(JSON.parse(body))); }
      catch { res.writeHead(400).end(); return; }
      res.writeHead(204).end();
    });
    return;
  }
  res.writeHead(404).end();
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
let remote;
let closing = false;
async function stop() {
  if (closing) return;
  closing = true;
  if (remote) await adb('reverse', '--remove', remote).catch(() => {});
  server.close();
}

process.on('SIGINT', () => void stop());
process.on('SIGTERM', () => void stop());
try {
  const { stdout } = await adb('reverse', 'tcp:0', 'tcp:' + server.address().port);
  const port = Number(stdout.trim());
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('ADB reverse did not return a port');
  remote = 'tcp:' + port;
  const url = 'http://127.0.0.1:' + port + '/';
  const result = await adb('shell', 'am', 'start', '-a', 'android.intent.action.VIEW', '-d', url);
  console.log(result.stdout.trim());
  console.log(url);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
  await stop();
}
