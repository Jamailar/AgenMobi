import { ScrcpyVideoCodecId } from '@yume-chan/scrcpy';
import { BitmapVideoFrameRenderer, WebCodecsVideoDecoder } from '@yume-chan/scrcpy-decoder-webcodecs';

const canvas = document.querySelector('#screen');
const status = document.querySelector('#status');
const device = document.querySelector('#device');
const grant = document.querySelector('#grant');
const takeover = document.querySelector('#takeover');
let port;
let decoder;
let writer;
let frame;
let firstFrame = true;

function show(message) {
  status.textContent = message;
}

function applyStatus(state) {
  device.textContent = [state.model || 'AgenMobi M0', state.rotation === null ? '方向待确认' : state.rotation + '°',
    state.control === 'human' ? '人工' : state.control === 'ready' ? 'AI 已授权' : 'AI 控制中'].join(' · ');
  grant.disabled = state.control !== 'human' || !state.online;
  takeover.disabled = state.control === 'human';
}

async function command(action, describe) {
  try {
    const result = await action();
    if (describe) show(describe(result));
    applyStatus(await window.m0.status());
  } catch (error) {
    show(error.message);
  }
}

function resetDecoder() {
  writer?.releaseLock();
  decoder?.dispose();
  frame = undefined;
  decoder = new WebCodecsVideoDecoder({
    codec: ScrcpyVideoCodecId.H264,
    renderer: new BitmapVideoFrameRenderer(canvas),
  });
  writer = decoder.writable.getWriter();
}

window.addEventListener('message', event => {
  if (event.source !== window || event.data?.type !== 'agenmobi-video') return;
  port?.close();
  port = event.ports[0];
  resetDecoder();
  port.onmessage = async ({ data }) => {
    try {
      await writer.write(data.packet);
      const size = { width: decoder.width, height: decoder.height };
      if (size.width && size.height && data.rotation !== null) {
        frame = { ...size, rotation: data.rotation, revision: data.revision };
      }
    } catch (error) {
      frame = undefined;
      show('视频解码失败：' + error.message);
    } finally {
      if (data.id !== undefined) port.postMessage({ ack: data.id });
    }
  };
  port.start();
  port.postMessage({ ready: true });
});

canvas.addEventListener('click', event => {
  if (!frame || !decoder?.framesRendered) return;
  const rect = canvas.getBoundingClientRect();
  const scale = Math.min(rect.width / frame.width, rect.height / frame.height);
  const x = Math.floor((event.clientX - rect.left - (rect.width - frame.width * scale) / 2) / scale);
  const y = Math.floor((event.clientY - rect.top - (rect.height - frame.height * scale) / 2) / scale);
  if (x < 0 || y < 0 || x >= frame.width || y >= frame.height) return;
  void command(() => window.m0.tap({ ...frame, x, y }), () => '触控已发送');
});

grant.addEventListener('click', () => void command(window.m0.grant, () => '已允许一个 MCP 会话'));
takeover.addEventListener('click', () => void command(window.m0.takeover, () => 'AI 授权已撤销'));
document.querySelector('#screenshot').addEventListener('click', () => void command(window.m0.screenshot, result => result.path));
document.querySelector('#push').addEventListener('click', () => void command(window.m0.push, result => {
  if (result.push.status === 'unknown') return '传输结果未知：' + result.remotePath;
  if (!result.push.succeeded) return '发送失败：' + result.push.error;
  return result.remotePath + (result.index.confirmed ? ' · 已入媒体索引' : ' · 媒体索引未确认');
}));
document.querySelector('#paste').addEventListener('click', () => void command(
  () => window.m0.paste(document.querySelector('#text').value), () => '剪贴板写入已确认，请查看手机输入框',
));
document.querySelector('#resync').addEventListener('click', () => void command(window.m0.resync, () => '已请求新画面'));

const avc = typeof VideoDecoder !== 'undefined' && (await VideoDecoder.isConfigSupported({
  codec: 'avc1.42001F', codedWidth: 640, codedHeight: 480,
})).supported;
const initial = await window.m0.ready();
if (initial.checkRuntime) {
  await window.m0.check({ webCodecsH264: avc, secureContext: isSecureContext });
} else {
  applyStatus(initial);
  show(avc ? '等待设备画面' : '此环境无法解码 H.264');
  let checking = false;
  setInterval(async () => {
    if (checking) return;
    checking = true;
    try {
      const state = await window.m0.status();
      applyStatus(state);
      if (!state.online) show('投屏已断开，请重新运行 M0');
      else if (firstFrame && decoder?.framesRendered) {
        firstFrame = false;
        if (status.textContent === '等待设备画面') show('投屏已就绪');
      }
    }
    catch (error) { show(error.message); }
    finally { checking = false; }
  }, 700);
}
