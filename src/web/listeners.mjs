import { X509Certificate } from 'node:crypto';
import { createServer as http } from 'node:http';
import { createServer as https } from 'node:https';
import { allowedRequest, privateAddresses } from '../network/interfaces.mjs';
import { localCertificate } from '../network/tls.mjs';
import { domainName } from './signin.mjs';

export function browserOrigin(req, kind, config, requireOrigin) {
  if (kind !== 'local' && !config.enabled) return;
  if (kind === 'domain') {
    if (!config.domain || req.socket.remoteAddress !== '127.0.0.1' || req.socket.localAddress !== '127.0.0.1' ||
        req.headers.host !== config.domain || req.headers['x-forwarded-proto'] !== 'https') return;
    const origin = 'https://' + config.domain;
    if (req.headers.origin !== origin && (requireOrigin || req.headers.origin !== undefined)) return;
    return origin;
  }
  if (!allowedRequest(req, requireOrigin)) return;
  return (kind === 'local' ? 'http://' : 'https://') + req.headers.host;
}

export async function listenWeb({ store, tls, tlsDirectory, port, localPort, proxyPort, handle, upgrade,
  desktop = false, certificateChanged, changed }) {
  let config = store.get('web', { enabled: !desktop, domain: '' });
  const servers = new Map();
  let busy = false;
  const closing = new Set();
  let timer, lastAddresses, lastRefresh = 0, refreshing = false, closed = false;
  async function certificate() {
    const addresses = privateAddresses();
    const pair = tls === 'auto' ? await localCertificate(tlsDirectory, addresses) : tls;
    lastAddresses = addresses.join();
    lastRefresh = Date.now();
    return { ...pair, minVersion: 'TLSv1.2' };
  }
  async function refresh() {
    const server = servers.get('lan');
    if (!server || refreshing || busy || closed || (privateAddresses().join() === lastAddresses &&
        Date.now() - lastRefresh < 86_400_000)) return;
    refreshing = true;
    try {
      const pair = await certificate();
      if (server !== servers.get('lan') || closed) return;
      server.setSecureContext(pair);
      certificateChanged?.(new X509Certificate(pair.cert).fingerprint256);
    } catch {
      lastRefresh = 0;
      console.error('Unable to renew the local HTTPS certificate');
    } finally { refreshing = false; }
  }
  async function start(kind, endpoint, address) {
    const handler = (req, res) => handle(req, res, kind);
    const pair = kind === 'lan' && await certificate();
    const server = pair ? https(pair, handler) : http(handler);
    server.requestTimeout = 180_000;
    server.headersTimeout = 15_000;
    // Let a reverse proxy with a 60s idle pool retire its loopback connection first.
    if (kind === 'domain') server.keepAliveTimeout = 75_000;
    server.on('upgrade', (req, socket, head) => upgrade(req, socket, head, kind));
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(endpoint, address, () => { server.off('error', reject); resolve(); });
    });
    if (closed) { server.close(); throw new Error('Web service closed'); }
    servers.set(kind, server);
    if (pair) certificateChanged?.(new X509Certificate(pair.cert).fingerprint256);
  }
  function stop(kind) {
    const server = servers.get(kind);
    if (!server) return;
    servers.delete(kind);
    const done = new Promise(resolve => {
      server.close(resolve);
      server.closeAllConnections();
    });
    closing.add(done);
    void done.then(() => closing.delete(done));
  }
  async function apply(next, initial = false) {
    if (closed || busy) throw new Error('正在更新访问设置');
    busy = true;
    const original = new Set(servers.keys());
    try {
      if (next.enabled && desktop && !servers.has('local')) await start('local', localPort, '127.0.0.1');
      if (next.enabled && tls && !servers.has('lan')) await start('lan', port, '0.0.0.0');
      if (next.enabled && next.domain && !servers.has('domain')) await start('domain', proxyPort, '127.0.0.1');
      if (!initial || !store.get('web')) store.set('web', next);
    } catch (error) {
      for (const key of servers.keys()) if (!original.has(key)) stop(key);
      throw error;
    } finally { busy = false; }
    const before = config;
    config = next;
    changed(next, before, initial);
    if (!next.enabled && desktop) stop('local');
    if (!next.enabled) stop('lan');
    if (!next.enabled || !next.domain) stop('domain');
    return next;
  }
  async function close() {
    closed = true;
    clearInterval(timer);
    for (const key of servers.keys()) stop(key);
    await Promise.all([...closing]);
  }
  try {
    if (!desktop) await start('local', localPort, '127.0.0.1');
    try { await apply(config, true); }
    catch (error) {
      // Retain the administrative SSH endpoint even if a port is occupied at boot.
      if (error.code !== 'EADDRINUSE' && error.code !== 'EACCES') throw error;
      console.error('External listener unavailable. Check the configured ports and retry from the local console.');
      await apply({ ...config, enabled: false }, true);
    }
  } catch (error) { await close(); throw error; }
  if (tls === 'auto') timer = setInterval(() => void refresh(), 30_000).unref();
  return {
    close, desktop, proxyPort, config: () => config, port: kind => servers.get(kind)?.address().port,
    setEnabled(enabled) {
      if (typeof enabled !== 'boolean') throw new Error('无效的访问设置');
      return apply({ ...config, enabled });
    },
    setDomain(input) { return apply({ ...config, domain: domainName(input) }); },
  };
}
