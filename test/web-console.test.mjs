import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, readdir, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Readable } from 'node:stream';
import { WebSocket } from 'ws';
import { createAccess, issueCode, sessionCookie } from '../src/web/access.mjs';
import { allowedRequest, localPeer, wirelessAddress } from '../src/network/interfaces.mjs';
import { avahiServices } from '../src/web/discovery.mjs';
import { createHistory } from '../src/web/history.mjs';
import { parseCommand } from '../src/web/console.mjs';
import { serve } from '../src/web/server.mjs';
import { day, digest, openSecurity } from '../src/web/security-store.mjs';
import { encodeFrame } from '../src/web/video.mjs';
import { createUploads } from '../src/web/uploads.mjs';

async function temporary(t) {
  const path = await mkdtemp(join(tmpdir(), 'agenmobi-web-'));
  t.after(() => rm(path, { force: true, recursive: true }));
  return path;
}

test('only same-network private peers, loopback and actual tailnet interfaces are reachable', () => {
  const nics = {
    docker0: [{ address: '10.1.0.1', netmask: '255.255.255.0' }],
    wlan0: [{ address: '192.168.1.20', netmask: '255.255.255.0' }],
    tailscale0: [{ address: '100.73.1.9', netmask: '255.255.255.255' }],
    eth0: [{ address: '100.80.0.1', netmask: '255.0.0.0' }],
  };
  assert.equal(localPeer('10.1.0.9', '10.1.0.1', nics), false);
  assert.equal(localPeer('192.168.1.10', '192.168.1.20', nics), true);
  assert.equal(localPeer('192.168.2.10', '192.168.1.20', nics), false);
  assert.equal(localPeer('203.0.113.1', '192.168.1.20', nics), false);
  assert.equal(localPeer('100.100.12.23', '100.73.1.9', nics), true);
  assert.equal(localPeer('100.100.12.23', '100.80.0.1', nics), false);
  assert.equal(wirelessAddress('192.168.1.2:32201', nics), true);
  for (const bad of ['127.0.0.1:5037', '192.168.1.20:5037', '192.168.2.10:5555', '8.8.8.8:5555', 'example.org:5555', '192.168.1.2:22']) {
    assert.equal(wirelessAddress(bad, nics), false);
  }
  const socket = { remoteAddress: '127.0.0.1', localAddress: '127.0.0.1', localPort: 8888 };
  const headers = { host: '127.0.0.1:8888', origin: 'http://127.0.0.1:8888' };
  assert.equal(allowedRequest({ socket, headers }, true), true);
  assert.equal(allowedRequest({ socket, headers: { ...headers, origin: 'null' } }, true), false);
  assert.equal(allowedRequest({ socket, headers: { host: 'rebind.invalid:8888', origin: 'http://rebind.invalid:8888' } }, true), false);
});

test('one-use codes are atomic, expire, rate limit and can be revoked', async t => {
  const root = await temporary(t);
  const dir = join(root, 'login');
  const store = await openSecurity(join(root, 'security'));
  t.after(() => store.close());
  const access = createAccess(dir, store);
  const key = await issueCode(dir);
  const logins = await Promise.all([access.login(key, 'a'), access.login(key, 'b')]);
  assert.deepEqual(logins.map(r => r.status).sort(), [200, 401]);
  assert.equal((await access.login(key, 'a')).status, 401);
  const { token } = logins.find(r => r.token);
  assert.ok(access.valid(token));
  access.revoke(token);
  assert.equal(access.valid(token), false);
  const expired = await issueCode(dir, true);
  await utimes(join(dir, (await readdir(dir))[0]), new Date(0), new Date(0));
  assert.equal((await access.login(expired, 'c')).status, 401);
  for (let i = 0; i < 8; i++) await access.login('invalid', 'd');
  assert.equal((await access.login('invalid', 'd')).status, 429);
});

test('browser trust survives restart without refreshing the security window or extending expiry', async t => {
  const root = await temporary(t);
  const origin = 'https://phones.example.test';
  const start = Date.UTC(2026, 0, 1);
  t.mock.timers.enable({ apis: ['Date'], now: start });
  let store = await openSecurity(join(root, 'security'));
  let access = createAccess(join(root, 'login'), store);
  const trusted = access.issue(origin, true);
  const ordinary = access.issue(origin);
  const cookie = sessionCookie(origin, trusted.token, trusted.lifetime);
  assert.match(cookie, /^__Host-agenmobi=/);
  assert.match(cookie, /HttpOnly; SameSite=Strict; Secure; Path=\/; Max-Age=31536000$/);
  assert.match(sessionCookie(origin, ordinary.token, ordinary.lifetime), /Max-Age=604800$/);
  const row = store.db.prepare('SELECT * FROM web_sessions WHERE hash=?').get(digest(trusted.token));
  assert.deepEqual({ ...row }, { hash: digest(trusted.token), origin, created: start, expires: start + 365 * day });
  assert.ok(access.valid(trusted.token, origin, 900_000));
  assert.equal(access.trustedUntil(trusted.token, origin), start + 365 * day);
  assert.equal(access.trustedUntil(ordinary.token, origin), undefined);
  assert.equal(access.trustedUntil(trusted.token, 'https://other.example.test'), undefined);
  assert.equal(access.valid(trusted.token, 'https://other.example.test'), false);
  store.close();
  t.mock.timers.tick(900_000);
  store = await openSecurity(join(root, 'security'));
  t.after(() => store.close());
  access = createAccess(join(root, 'login'), store);
  assert.ok(access.valid(trusted.token, origin));
  assert.equal(access.valid(trusted.token, origin, 900_000), false);
  t.mock.timers.tick(7 * day - 900_000);
  assert.equal(access.valid(ordinary.token, origin), false);
  t.mock.timers.tick(358 * day - 1);
  assert.ok(access.valid(trusted.token, origin));
  t.mock.timers.tick(1);
  assert.equal(access.valid(trusted.token, origin), false);
  assert.equal(access.trustedUntil(trusted.token, origin), undefined);
});

test('a new short session has a slot even when all 32 existing browsers have long trust', async t => {
  const root = await temporary(t);
  const store = await openSecurity(join(root, 'security'));
  t.after(() => store.close());
  const access = createAccess(join(root, 'login'), store);
  const origin = 'https://phones.example.test';
  const trusted = Array.from({ length: 32 }, () => access.issue(origin, true));
  const local = access.issue('http://127.0.0.1:17866');
  assert.ok(access.valid(local.token, 'http://127.0.0.1:17866'));
  assert.equal(trusted.filter(item => access.valid(item.token, origin)).length, 31);
  access.clearExcept(null, value => value === origin);
  assert.ok(access.valid(local.token, 'http://127.0.0.1:17866'));
  assert.equal(trusted.some(item => access.valid(item.token, origin)), false);
});

test('web bridge accepts device commands without exposing host paths, shell or settings', () => {
  assert.deepEqual(parseCommand('pressKey', { deviceId: 'phone', key: 'BACK' }), { deviceId: 'phone', key: 'BACK' });
  assert.throws(() => parseCommand('pressKey', { deviceId: 'phone', key: 'HOME', command: 'bad' }));
  for (const name of ['__proto__', 'toString', 'chooseFiles', 'setAdbPath', 'setWorkflowApi', 'saveAgentProvider', 'exec', 'shell']) {
    assert.throws(() => parseCommand(name, {}));
  }
  assert.throws(() => parseCommand('runJob', { kind: 'install', deviceIds: ['x'], files: ['/tmp/local.apk'] }));
  assert.throws(() => parseCommand('connect', { address: 'localhost:5037' }));
  assert.throws(() => parseCommand('pointer', { deviceId: 'one', action: 'down', x: 20, y: 1 }));
});

test('video envelope preserves binary data including packet offsets, rotation and geometry revision', () => {
  const frame = encodeFrame(11, { packet: { type: 'data', data: Uint8Array.of(8, 1, 0, 255).subarray(1), keyframe: false, pts: 42n }, revision: 3, rotation: 90 });
  const offset = 2 + frame.readUInt16BE();
  assert.deepEqual(JSON.parse(frame.subarray(2, offset).toString()), { stream: 11, type: 'data', keyframe: false, rotation: 90, revision: 3 });
  assert.deepEqual([...frame.subarray(offset)], [1, 0, 255]);
});

test('upload ids are single use, scoped to a connection and never accept client paths', async t => {
  const root = await temporary(t);
  const uploads = await createUploads(root);
  const owner = {};
  const data = Buffer.from('89504e470d0a1a0aff', 'hex');
  const input = () => Readable.from(data);
  await assert.rejects(uploads.save(input(), 'bad.apk', data.length, owner));
  await assert.rejects(uploads.save(input(), 'bad.png', 1000, owner));
  const { id } = await uploads.save(input(), '../../sample.png', data.length, owner);
  await assert.rejects(uploads.run([id], 'pictures', {}, () => {}));
  await assert.rejects(uploads.run([id], 'install', owner, () => {}));
  let saved;
  await uploads.run([id], 'pictures', owner, ([path]) => {
    saved = path;
    assert.ok(path.startsWith(root + '/batch-'));
    assert.equal(path.includes('/../'), false);
    return 'job';
  });
  await assert.rejects(uploads.run([id], 'pictures', owner, () => {}));
  await uploads.sweep([{ id: 'job', targets: [{ status: 'running' }] }]);
  assert.ok((await stat(saved)).isFile());
  await uploads.sweep([{ id: 'job', targets: [{ status: 'succeeded' }] }]);
  assert.deepEqual(await readdir(root), []);
});

test('HTTP and WebSocket enforce authorization, a single active controller and explicit handoff', async t => {
  const root = await temporary(t);
  await writeFile(join(root, 'index.html'), '<title>AgenMobi</title>');
  let owner = null;
  const manager = {
    attach(c) { assert.equal(owner, null); owner = c; },
    detach(c) { assert.equal(owner, c); owner = null; },
    invoke(c, name) { assert.equal(owner, c); return name; },
  };
  const service = await serve({ manager, webRoot: root, codes: join(root, 'codes'), localPort: 0 });
  t.after(() => service.close());
  const origin = 'http://127.0.0.1:' + service.localPort;
  const post = (url, body, token, from = origin) => fetch(origin + '/api/' + url, {
    method: 'POST', body, headers: { origin: from, cookie: token || '' },
  });
  assert.equal((await fetch(origin)).status, 200);
  assert.equal((await fetch(origin + '/server.mjs')).status, 404);
  assert.equal((await post('screenshot', 'phone')).status, 401);
  assert.equal((await post('attachment', 'file')).status, 401);
  assert.equal((await post('login', '0000000000', '', 'http://foreign.invalid')).status, 403);
  const key = await issueCode(join(root, 'codes'));
  const login = await post('login', key);
  assert.deepEqual(await login.json(), {});
  assert.match(login.headers.get('set-cookie'), /HttpOnly; SameSite=Strict/);
  const token = login.headers.get('set-cookie').split(';')[0];
  assert.ok(token);
  const start = (path, auth = token, from = origin) =>
    new WebSocket(origin.replace('http:', 'ws:') + '/api/' + path, ['agenmobi'], { origin: from, headers: { cookie: auth } });
  for (const socketOf of [() => start('ws', 'bad'), () => start('ws', token, 'https://foreign.invalid')]) {
    const socket = socketOf();
    const [error] = await new Promise(resolve => socket.on('error', e => resolve([e])));
    assert.match(error.message, /403/);
  }
  const first = start('ws');
  const hello = JSON.parse((await once(first, 'message'))[0]);
  assert.equal(hello.type, 'connected');
  assert.equal(hello.ping, true);
  first.send(JSON.stringify({ id: 4, name: 'ping' }));
  assert.deepEqual(JSON.parse((await once(first, 'message'))[0]), { type: 'reply', id: 4, result: 'pong' });
  first.send(JSON.stringify({ id: 5, name: 'state' }));
  assert.equal(JSON.parse((await once(first, 'message'))[0]).result, 'state');
  assert.equal((await once(start('ws'), 'close'))[0], 4009);
  const lost = once(first, 'close');
  const second = start('takeover');
  await once(second, 'message');
  assert.equal((await lost)[0], 4010);
  const end = once(second, 'close');
  assert.equal((await post('logout', '', token)).status, 200);
  assert.equal((await end)[0], 4001);
  assert.equal((await post('session', '', token)).status, 401);
});

test('workflow history only projects fields for display and permits scoped attachment reads', async t => {
  const root = await temporary(t);
  const id = '12345678-1234-4321-9876-0123456789ab';
  const input = join(root, 'runs', id, 'inputs');
  const work = join(root, 'runs', id, 'work');
  await mkdir(input, { recursive: true });
  await mkdir(work);
  await writeFile(join(input, 'sample.txt'), 'notes');
  await writeFile(join(work, 'screen.png'), 'png');
  await writeFile(join(root, 'private.txt'), 'private');
  await symlink(join(root, 'private.txt'), join(input, 'outside.txt'));
  await symlink(join(root, 'private.txt'), join(work, 'outside.txt'));
  const data = {
    agentSettings: { encryptedKey: 'secret' }, a2aPushConfigs: [{ authentication: 'secret' }],
    deviceAgentRuns: [{ id, prompt: 'inspect', presetState: 'secret',
      steps: [{ detail: 'step', token: 'secret' }],
      attachments: { files: ['sample.txt', 'outside.txt', '../../../private.txt'].map(name => ({ name, path: 'inputs/' + name })) },
    }],
    deviceAgentTemplates: [{ id, prompt: 'do', token: 'secret' }],
  };
  const history = createHistory(root, { read: () => data });
  const view = await history.list();
  assert.equal(JSON.stringify(view).includes('secret'), false);
  assert.equal(JSON.stringify(view).includes(root), false);
  assert.deepEqual(view.runs[0].files.map(f => f.name), ['sample.txt', 'screen.png']);
  assert.equal(view.runs[0].steps[0].detail, 'step');
  const key = view.runs[0].files[0].id;
  const file = await history.openFile(key);
  let bytes = '';
  for await (const chunk of file.stream) bytes += chunk;
  assert.equal(bytes, 'notes');
  await assert.rejects(history.openFile('private.txt'));
  await rm(join(input, 'sample.txt'));
  await symlink(join(root, 'private.txt'), join(input, 'sample.txt'));
  await assert.rejects(history.openFile(key));
});

test('Avahi pairing and reconnect discovery accepts only local Android services on the LAN', () => {
  const nics = { wlp3s0: [{ address: '192.168.40.6', netmask: '255.255.255.0' }] };
  const type = '_adb-tls-pairing._tcp';
  const row = '=;wlp3s0;IPv4;studio-123;' + type + ';local;Phone.local;192.168.40.9;34290;';
  const output = [row, row.replace('IPv4', 'IPv6'), row.replace('wlp3s0','docker0'), row.replace('pairing','connect'),
    row.replace('192.168.40.9', '192.168.41.9'), row.replace('192.168.40.9', '203.0.113.2'),
    row.replace('34290','22'), row.replace('studio-123', '../invalid')].join('\n');
  assert.deepEqual(avahiServices(output, type, nics), [{ name: 'studio-123', type, address: '192.168.40.9:34290' }]);
  assert.deepEqual(avahiServices(row, '_adb-tls-connect._tcp', nics), []);
});

test('MCP reservations expire, releases restore quota, and a revoked grant cannot finish a live upload', async t => {
  const root = await temporary(t);
  const uploads = await createUploads(root);
  const client = { grantId: 'permitted', origin: 'https://phones.example.com' };
  const video = { deviceId: 'phone', filename: 'clip.mp4', bytes: 512 * 1024 ** 2 };
  let clock = Date.now();
  t.mock.method(Date, 'now', () => clock);
  uploads.prepare(client, video);
  uploads.prepare(client, video);
  assert.throws(() => uploads.prepare(client, video), { code: 'UPLOAD_LIMIT' });
  clock += 600_001;
  await uploads.sweep([]);
  for (let i = 0; i < 64; i++) uploads.prepare(client, { ...video, bytes: 1024 });
  assert.throws(() => uploads.prepare(client, video), { code: 'UPLOAD_LIMIT' });
  uploads.revoke(client.grantId);
  const ticket = uploads.prepare(client, video);
  const req = new Readable({ read() {} });
  req.headers = { authorization: ticket.headers.Authorization, 'content-length': String(video.bytes) };
  const rejected = assert.rejects(uploads.receive(req, client.origin, () => true));
  req.push(Buffer.alloc(1024));
  await new Promise(resolve => setImmediate(resolve));
  uploads.revoke(client.grantId);
  await rejected;
  assert.deepEqual(await readdir(root), []);
  assert.ok(uploads.prepare(client, video).uploadId);
});

test('a busy phone does not consume staged media and failed jobs only retain files during the retry window', async t => {
  const root = await temporary(t);
  const uploads = await createUploads(root);
  const client = { grantId: 'permitted', origin: 'https://phones.example.com' };
  const data = Buffer.from('89504e470d0a1a0aff', 'hex');
  const deviceId = 'phone';
  const parameters = { deviceId, filename: 'card.png', bytes: data.length };
  const { uploadId } = uploads.prepare(client, parameters);
  const chunk = { deviceId, uploadId, offset: 0, base64: data.toString('base64') };
  assert.throws(() => uploads.chunk({ ...client, origin: 'https://elsewhere.example.com' }, chunk), { code: 'UPLOAD_UNAVAILABLE' });
  await uploads.chunk(client, chunk);
  const send = { deviceId, uploads: [uploadId] };
  await assert.rejects(uploads.send(client, send, async () => { throw new Error('busy'); }), /busy/);
  await uploads.send(client, send, async () => 'job');
  assert.equal(uploads.available('job'), true);
  const failed = [{ id: 'job', targets: [{ status: 'failed' }] }];
  let clock = Date.now();
  t.mock.method(Date, 'now', () => clock);
  await uploads.sweep(failed);
  clock += 29 * 60_000;
  assert.equal(uploads.available('job'), true);
  clock += 60_001;
  await uploads.sweep(failed);
  assert.equal(uploads.available('job'), false);
  assert.deepEqual(await readdir(root), []);
});
