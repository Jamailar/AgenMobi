import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { WebSocketServer } from 'ws';
import { sessionToken } from './access.mjs';
import { headlessPorts } from '../network/ports.mjs';
import { createAdmin } from './admin.mjs';
import { browserOrigin, listenWeb } from './listeners.mjs';
import { createRemote } from './remote.mjs';
import { openSecurity } from './security-store.mjs';
import { readBody } from './http.mjs';
import { videoBridge } from './video.mjs';

const assets = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/app.css', ['app.css', 'text/css; charset=utf-8']],
  ['/icon.png', ['icon.png', 'image/png']],
]);

export async function serve({ manager, webRoot, codes, tls, desktop = false, port = headlessPorts.port,
  localPort = headlessPorts.localPort, proxyPort = headlessPorts.proxyPort }) {
  const store = await openSecurity(join(codes, '..', 'security'));
  const remote = createRemote(store, manager.agent);
  let listeners, active;
  const admin = createAdmin({ codes, store, manager, remote, listeners: () => listeners, active: () => active, drop, desktop });
  const { access } = admin;
  const ws = new WebSocketServer({ noServer: true, perMessageDeflate: false, maxPayload: 256 * 1024, clientTracking: false });
  function drop(client, code = 1001) {
    if (!client || client !== active) return;
    active = undefined;
    manager.detach(client);
    client.socket.close(code);
    setTimeout(() => client.socket.terminate(), 1500).unref();
  }
  function socketOpened(socket, token, origin, replace) {
    socket.on('error', () => socket.terminate());
    if (active && !replace) return socket.close(4009);
    if (active) drop(active, 4010);
    const client = {
      token, origin, socket, video: videoBridge(socket), alive: true,
      send(message) {
        if (client !== active || socket.readyState !== 1) return;
        if (socket.bufferedAmount > 8 * 1024 * 1024) return socket.terminate();
        socket.send(JSON.stringify(message));
      },
    };
    active = client;
    manager.attach(client);
    socket.on('close', () => drop(client));
    socket.on('pong', () => { client.alive = true; });
    let pending = 0;
    socket.on('message', async (bytes, binary) => {
      if (binary || active !== client || !access.valid(client.token, origin)) return drop(client, 4001);
      let message;
      try { message = JSON.parse(bytes.toString()); } catch { return drop(client, 1008); }
      if (message?.type === 'ready' && Number.isSafeInteger(message.stream)) return client.video.ready(message.stream);
      if (!Number.isSafeInteger(message?.id)) return drop(client, 1008);
      // Measure the authenticated video connection without dispatching a device command.
      if (message.name === 'ping') return client.send({ type: 'reply', id: message.id, result: 'pong' });
      if (pending >= 48) return drop(client, 1008);
      pending++;
      try {
        const result = message.name === 'setWebMode'
          ? await listeners.setEnabled(message.payload?.enabled)
          : await manager.invoke(client, message.name, message.payload);
        client.send({ type: 'reply', id: message.id, result });
      } catch (error) {
        client.send({ type: 'reply', id: message.id, error: String(error.message || '操作失败').slice(0, 500) });
      } finally { pending--; }
    });
    client.send({ type: 'connected', ping: true });
  }
  function upgrade(req, socket, head, kind) {
    const origin = listeners && browserOrigin(req, kind, listeners.config(), true);
    const token = origin && sessionToken(req, origin);
    if (!origin || !['/api/ws', '/api/takeover'].includes(req.url) ||
        req.headers['sec-websocket-protocol'] !== 'agenmobi' || !access.valid(token, origin)) {
      return socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
    }
    ws.handleUpgrade(req, socket, head, connection => socketOpened(connection, token, origin, req.url === '/api/takeover'));
  }
  const ping = setInterval(() => {
    if (!active) return;
    if (!access.valid(active.token, active.origin)) return drop(active, 4001);
    if (!active.alive) return active.socket.terminate();
    active.alive = false;
    active.socket.ping();
  }, 12_000);

  async function request(req, res, kind) {
    const respond = (status, data = {}, mime = 'application/json') => {
      res.writeHead(status, { 'Content-Type': mime });
      res.end(Buffer.isBuffer(data) ? data : JSON.stringify(data));
    };
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
    const machine = req.url === '/mcp' || req.url === '/mcp/media' || req.url.startsWith('/.well-known/') || req.url.startsWith('/oauth/');
    const origin = listeners && browserOrigin(req, kind, listeners.config(), !machine && req.method !== 'GET');
    if (!origin) return respond(403);
    if (kind === 'domain') res.setHeader('Strict-Transport-Security', 'max-age=31536000');
    if (machine) {
      // A desktop's local MCP uses stdio. The HTTP listener on its loopback
      // address exists solely to open the browser from the desktop app.
      if ((desktop && kind === 'local') || !listeners.config().enabled || !manager.agent) return respond(404);
      if (req.url === '/mcp/media') return remote.upload(req, origin, respond);
      return req.url === '/mcp' ? remote.mcp(req, res, origin, respond) : remote.oauth.handle(req, res, origin, respond);
    }
    if (req.method === 'GET' && assets.has(req.url)) {
      const [file, mime] = assets.get(req.url);
      return respond(200, await readFile(join(webRoot, file)), mime);
    }
    if (req.method !== 'POST' || !req.url.startsWith('/api/')) return respond(404);
    if (await admin.route(req, res, respond, origin, kind) !== false) return;
    const viewer = active;
    if (!viewer || viewer.token !== sessionToken(req, origin)) return respond(409);
    const target = async () => {
      const body = await readBody(req, 1024);
      if (active !== viewer || !access.valid(viewer.token, origin)) throw new Error('Disconnected');
      return body;
    };
    if (req.url === '/api/attachment') {
      const { stream, size } = await manager.openFile(await target());
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Disposition': 'attachment', 'Content-Length': size });
      return pipeline(stream, res);
    }
    if (req.url === '/api/screenshot') {
      const deviceId = await target();
      return respond(200, await manager.screenshot(deviceId), 'image/png');
    }
    if (req.url === '/api/upload') {
      const name = decodeURIComponent(req.headers['x-file-name'] ?? '');
      return respond(200, await manager.uploads.save(req, name, Number(req.headers['content-length']), viewer));
    }
    return respond(404);
  }
  function handle(req, res, kind) {
    request(req, res, kind).catch(() => {
      if (!res.headersSent) res.writeHead(400);
      res.end();
    });
  }
  try {
    listeners = await listenWeb({ store, tls, tlsDirectory: join(codes, '..', 'security'), port, localPort, proxyPort,
      handle, upgrade, desktop, certificateChanged: manager.setCertificate, changed: admin.changed });
  } catch (error) {
    clearInterval(ping);
    remote.close();
    store.close();
    throw error;
  }
  return {
    get localPort() { return listeners.port('local'); }, port: listeners.port,
    ...(desktop && { setEnabled: listeners.setEnabled, manage: admin.manageNative, config: listeners.config }),
    async close() {
      clearInterval(ping);
      drop(active);
      ws.close();
      remote.close();
      await listeners.close();
      store.close();
    },
  };
}
