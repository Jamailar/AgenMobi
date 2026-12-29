import { zipSync } from 'fflate';
import { t } from '../i18n';
import type { AgenMobiApi, AppState, JobKind } from '../types';

export async function request(path: string, body?: BodyInit, extra: Record<string, string> = {}, signal?: AbortSignal) {
  const res = await fetch('/api/' + path, {
    method: 'POST', body, cache: 'no-store', credentials: 'same-origin', redirect: 'error',
    headers: extra, signal,
  });
  if (!res.ok) throw requestError(path, res.status);
  return res;
}

function requestError(path: string, status: number) {
  const message = status === 429 ? t('web.limit') : status === 401 ?
    t(path === 'login' ? 'web.invalid' : 'web.signinFailed') : status === 428 ? t('web.recent') :
    status === 410 ? t('web.expired') : status === 422 ? t('web.signinFailed') :
    path === 'security/domain' ? t('web.domainInvalid') : t('web.requestFailed');
  return Object.assign(new Error(message), { status });
}

export async function api<T = unknown>(path: string, body?: unknown): Promise<T> {
  if (location.protocol === 'file:') {
    const result = await window.agenmobi.invoke<{ status: number; data: T }>('webSettings', { action: path, body });
    if (result.status !== 200) throw requestError(path, result.status);
    return result.data;
  }
  const res = await request(path, body === undefined ? undefined : JSON.stringify(body), { 'Content-Type': 'application/json' });
  return res.json();
}

function choose(kind: 'pictures' | 'install' | 'videos') {
  return new Promise<File[]>(resolve => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = { install: '.apk', pictures: '.png,.jpeg,.jpg,.webp', videos: '.mp4' }[kind];
    input.multiple = kind === 'pictures';
    input.onchange = () => resolve(Array.from(input.files ?? []));
    input.oncancel = () => resolve([]);
    input.click();
  });
}

async function screenshot(ids: string[], state?: AppState) {
  const frames: Record<string, Uint8Array> = {};
  for (const [i, id] of ids.entries()) {
    const name = state?.devices.find(d => d.id === id)?.name.replace(/[^\p{L}\p{N}_-]/gu, '_') || 'Android';
    const res = await request('screenshot', id);
    frames[(i + 1) + '-' + name + '.png'] = new Uint8Array(await res.arrayBuffer());
  }
  const single = ids.length === 1;
  const bytes = single ? Object.values(frames)[0] : zipSync(frames, { level: 0 });
  download(new Blob([new Uint8Array(bytes)], { type: single ? 'image/png' : 'application/zip' }),
    'AgenMobi-' + Date.now() + (single ? '.png' : '.zip'));
}

function download(blob: Blob, name: string) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30_000);
}

export function connect(takeover: boolean, onConnected: (api: AgenMobiApi) => void, onClose: (code: number) => void) {
  const socket = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host +
    (takeover ? '/api/takeover' : '/api/ws'), ['agenmobi']);
  socket.binaryType = 'arraybuffer';
  const ports = new Map<number, MessagePort>();
  const listeners = new Set<(state: AppState) => void>();
  const pending = new Map<number, { resolve(value: any): void; reject(error: Error): void; timeout: number }>();
  let nextId = 0;
  let state: AppState | undefined;
  function invoke<T>(name: string, payload?: unknown, timeoutMs = 45_000): Promise<T> {
    if (name === 'setLocale') return Promise.resolve(undefined as T);
    if (socket.readyState !== WebSocket.OPEN) return Promise.reject(new Error(t('web.disconnected')));
    const id = ++nextId;
    return new Promise((resolve, reject) => {
      const timeout = window.setTimeout(() => {
        pending.delete(id);
        reject(new Error(t('web.timeout')));
      }, timeoutMs);
      pending.set(id, { resolve, reject, timeout });
      socket.send(JSON.stringify({ id, name, payload }));
    });
  }
  async function transfer(kind: Exclude<JobKind, 'launch'>, deviceIds: string[]) {
    if (kind === 'screenshot') {
      await screenshot(deviceIds, state);
      return true;
    }
    const files = await choose(kind);
    if (!files.length) return false;
    if (files.length > 32 || files.some(f => f.size > (kind === 'pictures' ? 32 : 512) * 1024 ** 2)) {
      throw new Error(t('web.fileLimit'));
    }
    if (kind === 'install' && !window.confirm(t('web.install', { file: files[0].name, count: deviceIds.length }))) return false;
    const uploads = [];
    for (const file of files) {
      const response = await request('upload', file, { 'X-File-Name': encodeURIComponent(file.name) });
      uploads.push((await response.json()).id);
    }
    await invoke('runJob', { kind, deviceIds, uploads });
    return true;
  }

  const visibility = () => void invoke('setActive', { active: !document.hidden }).catch(() => {});
  const decoder = new TextDecoder();
  socket.onmessage = ({ data }) => {
    if (data instanceof ArrayBuffer) {
      const size = new DataView(data).getUint16(0);
      const { stream, rotation, revision, type, keyframe } = JSON.parse(decoder.decode(new Uint8Array(data, 2, size)));
      const packet = { type, keyframe, data: new Uint8Array(data, size + 2) };
      ports.get(stream)?.postMessage({ rotation, revision, packet }, [data]);
      return;
    }
    const msg = JSON.parse(data);
    switch (msg.type) {
      case 'connected':
        document.addEventListener('visibilitychange', visibility);
        if (document.hidden) visibility();
        onConnected({
          invoke, web: {
            async ping() {
              // Static assets can be updated while the old server still has active sessions.
              if (msg.ping) await invoke('ping', undefined, 5_000);
              else await (await request('session', undefined, {}, AbortSignal.timeout(5_000))).json();
            },
            transfer,
            async issueCode() { return (await (await request('code')).json()).code; },
            async download(id, name) {
              const res = await request('attachment', id);
              download(await res.blob(), name);
            },
            async logout() {
              try { await request('logout'); }
              finally {
                socket.close();
                location.reload();
              }
            } },
          onState(fn) { listeners.add(fn); return () => listeners.delete(fn); },
        });
        break;
      case 'state':
        state = msg.state;
        listeners.forEach(fn => fn(msg.state));
        break;
      case 'reply': {
        const entry = pending.get(msg.id);
        if (!entry) return;
        pending.delete(msg.id);
        clearTimeout(entry.timeout);
        if (msg.error) entry.reject(new Error(msg.error));
        else {
          if (msg.result?.devices) state = msg.result;
          entry.resolve(msg.result);
        }
        break;
      }
      case 'video': {
        const { port1, port2 } = new MessageChannel();
        ports.set(msg.stream, port1);
        port1.onmessage = event => {
          if (event.data?.ready && socket.readyState === WebSocket.OPEN) {
            socket.send(JSON.stringify({ type: 'ready', stream: msg.stream }));
          }
        };
        window.postMessage({ type: 'agenmobi-video', deviceId: msg.deviceId, generation: msg.generation }, location.origin, [port2]);
        break;
      }
      case 'end':
        ports.get(msg.stream)?.close();
        ports.delete(msg.stream);
        break;
    }
  };
  socket.onclose = event => {
    document.removeEventListener('visibilitychange', visibility);
    for (const item of pending.values()) {
      clearTimeout(item.timeout);
      item.reject(new Error(t('web.disconnected')));
    }
    pending.clear();
    ports.forEach(port => port.close());
    ports.clear();
    onClose(event.code);
  };
  return socket;
}
