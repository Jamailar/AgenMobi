import assert from 'node:assert/strict';
import test from 'node:test';
import { X509Certificate } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { createServer } from 'node:net';
import os, { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { MessageChannel } from 'node:worker_threads';
import { desktopIgnore } from '../scripts/desktop-files.mjs';
import { desktopWeb, webCommands } from '../src/main/desktop-web.mjs';
import { createSessions } from '../src/main/sessions.mjs';
import { openStore } from '../src/main/store.mjs';
import { localPeer, privateAddresses, wirelessAddress } from '../src/network/interfaces.mjs';
import { localCertificate } from '../src/network/tls.mjs';
import { parseEndpoint } from '../src/shared/rpc-endpoint.mjs';
import { createHistory } from '../src/web/history.mjs';

async function temporary(t) {
  const directory = await mkdtemp(join(tmpdir(), 'agenmobi-desktop-'));
  t.after(() => rm(directory, { force: true, recursive: true, maxRetries: 3 }));
  return directory;
}

test('the desktop ships only runtime modules, both renderers and required assets', () => {
  for (const name of ['/src/web/server.mjs', '\\src\\network\\tls.mjs', '/dist/web/public/app.js',
    '/src/main/app-pages/xhs-compose.json', '/dist/renderer/index.html', '/src/mcp/index.mjs']) {
    assert.equal(desktopIgnore(name), false, name);
  }
  for (const name of ['/dist/web/server.mjs', '/dist/web/data/state.json', '/.m0/key',
    '/src/web/secret.local.mjs', '/src/main/settings.json', '/docs/images/wall.png', '/scripts/network/open-mac.sh',
    '/.env', '/node_modules/.cache/secrets', '/src/main/ios/__pycache__', '/releases']) {
    assert.equal(desktopIgnore(name), true, name);
  }
});

test('Windows pipes require a local endpoint and a per-launch capability', () => {
  const path = '\\\\.\\pipe\\agenmobi-11111111-2222-4333-8444-555555555555';
  const ticket = 'x'.repeat(43);
  const parse = value => parseEndpoint(JSON.stringify(value), 'win32');
  assert.deepEqual(parse({ path, ticket }), { path, ticket });
  assert.throws(() => parse({ path }));
  assert.throws(() => parse({ path: path.replace('\\\\.', '\\\\remote'), ticket }));
  assert.throws(() => parse({ path: path + '-other', ticket }));
  assert.deepEqual(parseEndpoint('/tmp/sample.sock\n', 'darwin'), { path: '/tmp/sample.sock' });
});

test('unavailable adapters keep loopback usable and fail closed for LAN requests', t => {
  t.mock.method(os, 'networkInterfaces', () => { throw new Error('uv_interface_addresses'); });
  assert.ok(localPeer('127.0.0.1', '127.0.0.1'));
  assert.ok(!localPeer('192.168.1.2', '192.168.1.1'));
  assert.deepEqual(privateAddresses(), []);
  assert.ok(!wirelessAddress('192.168.1.2:5555'));
});

test('LAN addresses support localized adapters without exposing virtual bridges or arbitrary peers', () => {
  const nic = (address, netmask = '255.255.255.0') => [{ address, netmask, internal: false }];
  const address = '192.168.9.4';
  for (const name of ['en0', 'wlp1s0', 'Ethernet 2', 'Wi-Fi', 'WLAN', '以太网 2', '无线局域网']) {
    const adapters = { [name]: nic(address), docker0: nic('172.17.0.1'), vEthernet: nic('10.0.1.1') };
    assert.deepEqual(privateAddresses(adapters), [address], name);
    assert.ok(localPeer('192.168.9.9', address, adapters));
    assert.ok(!localPeer('192.168.8.9', address, adapters));
    assert.ok(!localPeer('203.0.113.1', address, adapters));
  }
  const tailscale = { Tailscale: nic('100.100.1.8', '255.255.255.255') };
  assert.ok(localPeer('100.72.7.4', '100.100.1.8', tailscale));
  assert.ok(!localPeer('100.128.1.1', '100.100.1.8', tailscale));
});

test('the host reuses its own LAN certificate and covers newly assigned addresses', async t => {
  const directory = await temporary(t);
  const first = await localCertificate(directory, ['192.168.2.3']);
  const same = await localCertificate(directory, ['192.168.2.3']);
  const next = await localCertificate(directory, ['192.168.3.8']);
  assert.equal(new X509Certificate(first.cert).fingerprint256, new X509Certificate(same.cert).fingerprint256);
  assert.notEqual(new X509Certificate(next.cert).fingerprint256, new X509Certificate(first.cert).fingerprint256);
  const cert = new X509Certificate(next.cert);
  assert.ok(cert.checkIP('127.0.0.1'));
  assert.ok(cert.checkIP('192.168.3.8'));
  assert.equal(cert.ca, false);
  if (process.platform !== 'win32') assert.equal((await stat(join(directory, 'lan.pem'))).mode & 0o777, 0o600);
});

test('desktop Web is opt-in and separate from local MCP, with no second device database', async t => {
  const directory = await temporary(t);
  const store = await openStore(join(directory, 'state.json'));
  const registry = { devices: new Map() };
  const context = { store, registry, control: {}, accounts: {}, changed() {} };
  const ports = { port: 0, localPort: 0, proxyPort: 0 };
  let target, host;
  const launch = async () => {
    host = await desktopWeb({ context, directory, ports, openBrowser: url => { target = new URL(url); } });
  };
  t.after(async () => host?.stop());
  const manage = (action, body) => host.invoke('webSettings', { action, body });
  const settings = async () => (await manage('settings')).data;
  const toggle = enabled => host.invoke('setWebMode', { enabled });
  await launch();
  assert.equal(host.enabled(), false);
  assert.deepEqual((await settings()).origins, []);
  await assert.rejects(host.invoke('openLocalWeb'));
  assert.ok(!webCommands.webSettings.safeParse({ action: 'security/key' }).success);
  assert.ok(!webCommands.setWebMode.safeParse({ enabled: true, domain: 'other.example.com' }).success);
  await toggle(true);
  await host.invoke('openLocalWeb');
  assert.equal(target.hostname, '127.0.0.1');
  const login = () => fetch(target.origin + '/api/login', {
    method: 'POST', headers: { origin: target.origin }, body: target.hash.slice(1),
  });
  assert.equal((await login()).status, 200);
  assert.equal((await login()).status, 401);
  assert.equal((await fetch(target.origin + '/mcp')).status, 404);
  assert.equal((await manage('security/domain', { domain: 'phones.example.com' })).status, 200);
  assert.equal((await manage('security/domain', { domain: 'https://example.com' })).status, 400);
  const saved = await settings();
  assert.ok(saved.origins.includes('https://phones.example.com'));
  assert.ok(saved.origins.every(url => url.startsWith('https:')));
  assert.ok(saved.fingerprint);
  assert.equal((await manage('agents/issue', { origin: target.origin })).status, 403);
  await host.stop();
  host = undefined;
  await launch();
  assert.ok(host.enabled());
  assert.equal((await settings()).fingerprint, saved.fingerprint);
  assert.equal((await settings()).domain, saved.domain);
  await host.invoke('openLocalWeb');
  await toggle(false);
  await assert.rejects(fetch(target.origin + '/api/session', { method: 'POST' }));
  assert.deepEqual((await settings()).origins, []);
  await assert.rejects(stat(join(directory, 'web', 'state.json')), { code: 'ENOENT' });
});

test('a busy port rolls the desktop listeners back and allows retry without restarting the app', async t => {
  const directory = await temporary(t);
  const occupied = createServer(socket => socket.destroy()).listen(0, '0.0.0.0');
  await once(occupied, 'listening');
  t.after(() => occupied.close());
  const context = { registry: { devices: new Map() }, changed() {} };
  const host = await desktopWeb({ directory, context, ports: { port: occupied.address().port, localPort: 0, proxyPort: 0 } });
  t.after(() => host.stop());
  const enable = () => host.invoke('setWebMode', { enabled: true });
  await assert.rejects(enable(), { code: 'EADDRINUSE' });
  assert.ok(!host.enabled());
  await assert.rejects(host.invoke('openLocalWeb'));
  await new Promise(resolve => occupied.close(resolve));
  await enable();
  assert.ok(host.enabled());
});

test('browser history tracks new desktop runs without exposing provider settings', async t => {
  const directory = await temporary(t);
  const store = await openStore(join(directory, 'state.json'));
  const history = createHistory(directory, store);
  assert.deepEqual((await history.list()).runs, []);
  await store.update(data => { data.deviceAgentRuns = [{ id: 'demo', prompt: 'Check the title', provider: 'private' }]; });
  const [record] = (await history.list()).runs;
  assert.equal(record.prompt, 'Check the title');
  assert.ok(!Object.hasOwn(record, 'provider'));
});

test('two viewers share a capture, acknowledge independently and detach without stopping the other', async t => {
  let starts = 0, source;
  const stream = new ReadableStream({ start(controller) { source = controller; } });
  const session = { videoStream: stream, getSize: () => ({ width: 100, height: 200 }),
    exited: new Promise(() => {}), close: async () => source.close(), resetVideo: async () => {} };
  // Inject a mirror via the existing adapter, without a real USB transport.
  const device = { id: 'demo', platform: 'ios', row: { ios: { async openMirror() { starts++; return session; } } },
    epoch: 1, geometryRevision: 0, status: 'online', mirror: 'idle' };
  const viewer = () => {
    const output = {
      enabled: true, createChannel: () => new MessageChannel(), wantsVideo: () => output.enabled,
      sendVideo(id, generation, port) {
        output.port = port;
        port.on('message', data => {
          output.packets.push(data);
          port.postMessage({ ack: data.id });
        });
        port.postMessage({ ready: true });
        return true;
      },
      packets: [],
    };
    return output;
  };
  const local = viewer(), web = viewer();
  const sessions = createSessions({ ...local, extraOutputs: [web], devices: new Map([[device.id, device]]),
    desiredProfile: () => 'preview', changed() {}, onGeometryChanged() {} });
  t.after(() => sessions.stop());
  const until = async check => {
    for (let i = 0; i < 100 && !check(); i++) await delay(10);
    assert.ok(check());
  };
  const cast = await sessions.waitForCast(device);
  await until(() => cast.subscriptions.size === 2 && [...cast.subscriptions.values()].every(s => s.ready));
  source.enqueue({ type: 'configuration', data: Uint8Array.of(1) });
  await until(() => web.packets.length === 1 && local.packets.length === 1);
  assert.notEqual(web.packets[0].id, local.packets[0].id);
  web.enabled = false;
  sessions.syncAll();
  source.enqueue({ type: 'data', data: Uint8Array.of(2) });
  await until(() => local.packets.length === 2);
  assert.equal(web.packets.length, 1);
  assert.equal(starts, 1);
});
