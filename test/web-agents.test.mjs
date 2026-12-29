import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, rm, readFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { setImmediate } from 'node:timers/promises';
import { join } from 'node:path';
import { WebSocket } from 'ws';
import { auth, Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { TOTP } from 'otpauth';
import { serve } from '../src/web/server.mjs';
import { issueCode } from '../src/web/access.mjs';
import { createPhoneAgent } from '../src/web/phone-tools.mjs';
import { createUploads, chunkBytes } from '../src/web/uploads.mjs';
import { createJobs } from '../src/main/jobs.mjs';
import { domainName } from '../src/web/signin.mjs';
import { browserOrigin } from '../src/web/listeners.mjs';

const policy = { deviceIds: ['phone-a'], level: 'screen', accounts: false, days: 30 };
const redirect = 'http://127.0.0.1:39873/callback';

async function start(t) {
  const root = await mkdtemp(join(tmpdir(), 'agenmobi-access-'));
  const codes = join(root, 'login');
  let owner;
  let released = 0;
  const calls = [];
  const uploads = await createUploads(join(root, 'uploads'));
  const data = { jobs: [] };
  const busy = async () => { throw Object.assign(new Error('occupied'), { code: 'DEVICE_BUSY' }); };
  const jobs = createJobs({ store: { read: () => data, update: async fn => fn(data) }, withDevice: busy });
  const devices = new Map(['phone-a', 'phone-b'].map(id =>
    [id, { id, status: 'online', platform: 'android', record: { name: id, aliases: [id] } }]));
  const control = {
    disconnect() { released++; },
    mcp(client, name, args, jobs, options) {
      calls.push({ name, args, options });
      if (name === 'list_devices') return { devices: [...devices.keys()].map(deviceId =>
        ({ deviceId, platform: 'android', serial: 'private', capabilities: ['tap', 'get_screen', 'send_images', 'send_media', 'get_job'] })) };
      if (name === 'send_media') return jobs.run({ kind: args.files[0].endsWith('.mp4') ? 'videos' : 'pictures',
        deviceIds: [args.deviceId], files: args.files, transferKey: randomUUID(), grantId: client.grantId,
        mediaIds: options.mediaIds }, busy).then(jobId => ({ jobId }));
      if (name === 'get_job') return jobs.getMcpJob(args.jobId, args.deviceId, client.grantId);
      if (name === 'get_screen') return { snapshotId: 's', pngBase64: 'AQID' };
      return { ok: true };
    },
  };
  const accounts = {
    forMcp: () => [...devices.keys()].map(deviceId => ({ deviceId, handle: deviceId })),
    getForMcp: accountId => ({ deviceId: accountId, packageName: 'com.example.test' }),
  };
  const agent = createPhoneAgent({ registry: { devices }, control, accounts, jobs, uploads });
  const manager = { agent, attach(c) { owner = c; }, detach() { owner = null; }, invoke: () => ({}) };
  const launch = localPort => serve({ manager, webRoot: root, codes, localPort, proxyPort: 0 });
  let service = await launch(0);
  async function restart() {
    const port = service.localPort;
    await service.close();
    // Let the test HTTP client process close callbacks before reusing the same loopback port.
    await setImmediate();
    await setImmediate();
    service = await launch(port);
  }
  t.after(async () => { await service.close(); await rm(root, { recursive: true }); });
  const origin = 'http://127.0.0.1:' + service.localPort;
  const serverUrl = origin + '/mcp';
  const login = await fetch(origin + '/api/login', { method: 'POST', headers: { origin }, body: await issueCode(codes) });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const api = (path, body = {}, headers = {}) => fetch(origin + '/api/' + path,
    { method: 'POST', headers: { origin, cookie, ...headers }, body: JSON.stringify(body) });
  const connect = async () => {
    const socket = new WebSocket(origin + '/api/ws', ['agenmobi'], { origin, headers: { cookie } });
    await once(socket, 'message');
    return socket;
  };
  return { get service() { return service; }, restart, serverUrl, root, origin, api, connect, calls, cookie, owner: () => owner, released: () => released };
}

function oauthClient(method = 'none') {
  const state = {};
  return {
    state,
    provider: {
      redirectUrl: redirect,
      clientMetadata: { client_name: 'Integration client', redirect_uris: [redirect],
        grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: method },
      clientInformation: () => state.client, saveClientInformation: info => { state.client = info; },
      tokens: () => state.tokens, saveTokens: tokens => { state.tokens = tokens; },
      saveCodeVerifier: value => { state.verifier = value; }, codeVerifier: () => state.verifier,
      redirectToAuthorization: url => { state.url = url; },
      state: () => 'original-state',
      discoveryState: () => state.discovery, saveDiscoveryState: value => { state.discovery = value; },
    },
  };
}
async function approval(ctx, url, allow = true) {
  const redirect = await fetch(url, { redirect: 'manual' });
  assert.equal(redirect.status, 303);
  const id = redirect.headers.get('location').split('=')[1];
  assert.equal((await ctx.api('oauth/pending', { id }, { cookie: '' })).status, 401);
  const pending = await (await ctx.api('oauth/pending', { id })).json();
  assert.equal(pending.name, 'Integration client');
  assert.equal(pending.devices.length, 2);
  const accepted = await ctx.api('oauth/decision', { id, allow, policy });
  assert.equal(accepted.status, 200);
  const target = new URL((await accepted.json()).redirect);
  assert.equal(target.searchParams.get('state'), 'original-state');
  assert.equal((await ctx.api('oauth/decision', { id, allow, policy })).status, 410);
  return target.searchParams;
}
async function agentClient(t, ctx, token) {
  const transport = new StreamableHTTPClientTransport(new URL(ctx.serverUrl), {
    requestInit: { headers: { Authorization: 'Bearer ' + token } },
  });
  const client = new Client({ name: 'agent-test', version: '1' });
  await client.connect(transport);
  t.after(async () => client.close());
  return { client, transport };
}
function form(origin, body, path = 'token') {
  return fetch(origin + '/oauth/' + path, { method: 'POST', body: new URLSearchParams(body) });
}

test('official MCP client discovers OAuth, obtains consent, uses a bounded grant and rotates refresh tokens', async t => {
  const ctx = await start(t);
  const { serverUrl, origin } = ctx;
  const unauth = await fetch(serverUrl, { headers: { cookie: ctx.cookie } });
  assert.equal(unauth.status, 401);
  assert.match(unauth.headers.get('www-authenticate'), /oauth-protected-resource\/mcp/);
  const { provider, state } = oauthClient();
  assert.equal(await auth(provider, { serverUrl }), 'REDIRECT');
  assert.equal(state.url.searchParams.get('code_challenge_method'), 'S256');
  const response = await approval(ctx, state.url);
  assert.equal(ctx.owner(), undefined);
  const authorizationCode = response.get('code');
  const iss = response.get('iss');
  assert.equal(await auth(provider, { serverUrl, authorizationCode, iss }), 'AUTHORIZED');
  const old = state.tokens;
  assert.ok(old.refresh_token);
  assert.ok(old.access_token);
  const { client, transport } = await agentClient(t, ctx, old.access_token);
  const names = (await client.listTools()).tools.map(t => t.name);
  assert.ok(names.includes('get_screen') && !names.includes('tap') && !names.includes('get_account'));
  assert.ok(!names.includes('send_images'));
  const result = await client.callTool({ name: 'list_devices', arguments: {} });
  assert.deepEqual(JSON.parse(result.content[0].text), { devices: [{ deviceId: 'phone-a', platform: 'android', capabilities: ['get_screen'] }] });
  const denied = await client.callTool({ name: 'get_screen', arguments: { deviceId: 'phone-b' } });
  assert.ok(denied.isError);
  assert.equal(ctx.calls.length, 1);
  const screen = await client.callTool({ name: 'get_screen', arguments: { deviceId: 'phone-a' } });
  assert.equal(screen.content[1].type, 'image');
  assert.equal(ctx.calls.at(-1).options.allowWake, false);
  assert.equal((await ctx.api('session', {}, { cookie: '', authorization: 'Bearer ' + old.access_token })).status, 401);
  assert.equal((await form(origin, { grant_type: 'authorization_code', client_id: state.client.client_id, code: authorizationCode,
    code_verifier: state.verifier, redirect_uri: redirect })).status, 400);
  const refresh = { client_id: state.client.client_id, grant_type: 'refresh_token', refresh_token: old.refresh_token };
  assert.equal((await form(origin, { ...refresh, resource: origin + '/other' })).status, 400);
  assert.equal(await auth(provider, { serverUrl }), 'AUTHORIZED');
  assert.ok(old.refresh_token !== state.tokens.refresh_token);
  const request = token => fetch(serverUrl, { headers: { authorization: 'Bearer ' + token, 'mcp-session-id': transport.sessionId } });
  assert.equal((await request(old.access_token)).status, 401);
  assert.equal((await request(state.tokens.access_token)).status, 405);
  assert.equal((await form(origin, refresh)).status, 400);
  assert.equal((await request(state.tokens.access_token)).status, 401);
  assert.equal(ctx.released(), 1);
});

test('consent can be denied, and PKCE, origin, redirect and resource are enforced', async t => {
  const ctx = await start(t);
  const { provider, state } = oauthClient();
  await auth(provider, { serverUrl: ctx.serverUrl });
  const bad = async params => {
    const url = new URL(state.url);
    for (const [name, value] of Object.entries(params)) url.searchParams.set(name, value);
    assert.equal((await fetch(url, { redirect: 'manual' })).status, 400);
  };
  await bad({ redirect_uri: 'https://different.invalid/callback' });
  await bad({ code_challenge_method: 'plain' });
  await bad({ resource: ctx.origin + '/other' });
  assert.equal((await approval(ctx, state.url, false)).get('error'), 'access_denied');
  const approved = await approval(ctx, state.url);
  const request = { client_id: state.client.client_id, grant_type: 'authorization_code', redirect_uri: redirect,
    code: approved.get('code'), code_verifier: 'x'.repeat(50) };
  assert.equal((await form(ctx.origin, request)).status, 400);
  assert.equal((await form(ctx.origin, { ...request, code_verifier: state.verifier })).status, 400);
  assert.equal((await fetch(ctx.serverUrl, { headers: { origin: 'https://foreign.invalid' } })).status, 403);
  for (const uri of ['javascript:alert(1)', 'http://example.org/', 'https://x.invalid/a#b', 'https://a@b.invalid/']) {
    const register = await fetch(ctx.origin + '/oauth/register', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ redirect_uris: [uri] }) });
    assert.equal(register.status, 400);
  }
});

test('personal tokens reveal no secrets in settings, isolate MCP sessions, and revoke immediately', async t => {
  const ctx = await start(t);
  await ctx.connect();
  const issue = async (changes = {}) => ctx.api('agents/issue', { origin: ctx.origin, name: 'local test', policy: { ...policy, ...changes } });
  assert.equal((await issue({ deviceIds: ['not-a-device'] })).status, 400);
  const { id, token } = await (await issue({ accounts: true, level: 'control' })).json();
  const other = await (await issue()).json();
  const { client, transport } = await agentClient(t, ctx, token);
  const list = (await client.listTools()).tools.map(t => t.name);
  assert.ok(list.includes('tap') && list.includes('get_account') && list.includes('launch_account'));
  const profiles = await client.callTool({ name: 'list_accounts', arguments: {} });
  assert.deepEqual(JSON.parse(profiles.content[0].text).accounts.map(a => a.deviceId), ['phone-a']);
  const hidden = await client.callTool({ name: 'get_account', arguments: { accountId: 'phone-b' } });
  assert.ok(hidden.isError);
  const result = await client.callTool({ name: 'launch_account', arguments: { deviceId: 'phone-a', accountId: 'phone-a' } });
  assert.equal(result.isError, undefined);
  assert.equal(ctx.calls.at(-1).name, 'launch_app');
  const request = token => fetch(ctx.serverUrl, { method: 'DELETE',
    headers: { authorization: 'Bearer ' + token, 'mcp-session-id': transport.sessionId } });
  assert.equal((await request(other.token)).status, 404);
  const info = await (await ctx.api('settings')).json();
  assert.ok(!JSON.stringify(info).includes(token));
  assert.equal(info.grants.length, 2);
  assert.equal(info.events[0].action, 'launch_account');
  const path = join(ctx.root, 'security', 'access.sqlite');
  assert.equal((await stat(path)).mode & 0o777, 0o600);
  assert.ok(!(await readFile(path)).includes(token));
  await ctx.api('agents/revoke', { id });
  assert.equal(ctx.released(), 1);
  assert.equal((await request(token)).status, 401);
});

test('password sign-in requires a fresh authenticator code and does not expose credentials', async t => {
  const ctx = await start(t);
  await ctx.connect();
  const body = { username: 'admin', password: 'temporary test password' };
  const enrollment = await (await ctx.api('security/password', body)).json();
  const otp = new TOTP({ secret: enrollment.seed });
  assert.equal((await ctx.api('security/confirm', { id: enrollment.id, code: 'invalid' })).status, 422);
  assert.equal((await ctx.api('security/confirm', { id: enrollment.id, code: otp.generate() })).status, 200);
  const login = code => ctx.api('login/password', { ...body, code }, { cookie: '' });
  assert.equal((await login(otp.generate())).status, 401);
  const code = otp.generate({ timestamp: Date.now() + 30000 });
  const concurrent = await Promise.all([login(code), login(code)]);
  assert.deepEqual(concurrent.map(r => r.status).sort(), [200, 401]);
  const text = await (await ctx.api('settings')).text();
  const file = await readFile(join(ctx.root, 'security', 'access.sqlite'));
  for (const sensitive of [body.password, enrollment.seed]) {
    assert.ok(!file.includes(sensitive) && !text.includes(sensitive));
  }
});

test('reverse proxy requires the exact HTTPS host on loopback and the web switch really closes its port', async t => {
  const ctx = await start(t);
  const ws = await ctx.connect();
  const domain = 'phones.example.com';
  assert.equal((await ctx.api('security/domain', { domain })).status, 200);
  assert.ok(ctx.service.port('domain'));
  const options = { enabled: true, domain };
  const req = { socket: { localAddress: '127.0.0.1', remoteAddress: '127.0.0.1' },
    headers: { host: domain, 'x-forwarded-proto': 'https', origin: 'https://' + domain } };
  assert.equal(browserOrigin(req, 'domain', options, true), req.headers.origin);
  for (const headers of [{ host: 'else.invalid' }, { 'x-forwarded-proto': 'http' }, { origin: 'https://else.invalid' }]) {
    assert.equal(browserOrigin({ ...req, headers: { ...req.headers, ...headers } }, 'domain', options, true), undefined);
  }
  for (const value of ['http://fake.org', 'local', 'localhost:17867', '127.0.0.1', 'foo.com/x', '*.example.org']) assert.throws(() => domainName(value));
  const switchMode = async enabled => {
    ws.send(JSON.stringify({ id: 20, name: 'setWebMode', payload: { enabled } }));
    await once(ws, 'message');
  };
  await switchMode(false);
  assert.equal(ctx.service.port('domain'), undefined);
  assert.equal((await fetch(ctx.serverUrl)).status, 404);
  assert.equal((await ctx.api('session')).status, 200);
  await switchMode(true);
  assert.ok(ctx.service.port('domain'));
  assert.equal((await fetch(ctx.serverUrl)).status, 401);
});

test('profile edits are opt-in and recheck existing and destination phone scope in the queued write', async t => {
  const { createAccounts } = await import('../src/main/accounts.mjs');
  const { openStore } = await import('../src/main/store.mjs');
  const root = await mkdtemp(join(tmpdir(), 'agenmobi-accounts-'));
  t.after(() => rm(root, { force: true, recursive: true }));
  const store = await openStore(join(root, 'state.json'));
  await store.update(data => { data.devices = ['phone-a', 'phone-b'].map(id => ({ id, name: id, aliases: [id] })); });
  const devices = new Map(store.read().devices.map(record => [record.id, { record, id: record.id }]));
  const accounts = createAccounts({ store, getDevice: id => devices.get(id), changed() {} });
  const agent = createPhoneAgent({ accounts, registry: { devices }, control: {} });
  const client = { policy: { ...policy, level: 'control', accounts: true } };
  const input = { deviceId: 'phone-a', handle: 'sample', platform: 'other' };
  await assert.rejects(agent.call(client, 'save_account', input));
  client.policy.edit = true;
  const { accountId } = await agent.call(client, 'save_account', input);
  await agent.call(client, 'save_account', { accountId, name: 'registered' });
  assert.equal(accounts.getForMcp(accountId).name, 'registered');
  await assert.rejects(agent.call(client, 'save_account', { accountId, deviceId: 'phone-b' }));
  await agent.call(client, 'save_sims', { deviceId: 'phone-a', sims: [{ slot: 1, number: '', carrier: 'test', note: '' }] });
  assert.equal(accounts.deviceContextForMcp('phone-a').sims.length, 1);
  await agent.call(client, 'update_device_context', { deviceId: 'phone-a', note: 'test' });
  assert.equal(accounts.deviceContextForMcp('phone-a').note, 'test');
  const move = accounts.patch(accountId, { deviceId: 'phone-b' });
  const pending = agent.call(client, 'save_account', { accountId, name: 'must not change' });
  await move;
  await assert.rejects(pending);
  await assert.rejects(agent.call(client, 'delete_account', { accountId }));
  assert.equal(accounts.getForMcp(accountId).name, 'registered');
  const extra = await agent.call(client, 'save_account', input);
  assert.ok((await agent.call(client, 'delete_account', extra)).deleted);
});

test('server restart preserves browser logins and supports independent client refresh and revocation', async t => {
  const ctx = await start(t);
  const { serverUrl, origin } = ctx;
  const { provider, state } = oauthClient('client_secret_post');
  assert.equal(await auth(provider, { serverUrl }), 'REDIRECT');
  const response = await approval(ctx, state.url);
  assert.equal(await auth(provider, { serverUrl, authorizationCode: response.get('code'), iss: origin }), 'AUTHORIZED');
  assert.ok(state.client.client_secret);
  await ctx.restart();
  assert.equal((await ctx.api('session')).status, 200);
  assert.equal((await fetch(ctx.serverUrl, { headers: { cookie: ctx.cookie } })).status, 401);
  const credential = { client_id: state.client.client_id, client_secret: state.client.client_secret };
  const grant = { grant_type: 'refresh_token', refresh_token: state.tokens.refresh_token };
  const check = await form(origin, { ...credential, ...grant, client_secret: 'wrong' });
  assert.equal(check.status, 401);
  assert.equal(await auth(provider, { serverUrl }), 'AUTHORIZED');
  const { client } = await agentClient(t, ctx, state.tokens.access_token);
  assert.ok((await client.listTools()).tools.some(t => t.name === 'get_screen'));
  assert.equal((await form(origin, { ...credential, token: state.tokens.refresh_token }, 'revoke')).status, 200);
  assert.equal(ctx.released(), 1);
  assert.equal((await form(origin, { ...credential, ...grant, refresh_token: state.tokens.refresh_token })).status, 400);
});

test('sign out other browsers and logout cannot be undone by restarting the server', async t => {
  const ctx = await start(t);
  const second = await fetch(ctx.origin + '/api/login', {
    method: 'POST', headers: { origin: ctx.origin }, body: await issueCode(join(ctx.root, 'login')),
  });
  const other = { cookie: second.headers.get('set-cookie').split(';')[0] };
  await ctx.connect();
  assert.equal((await ctx.api('session', {}, other)).status, 200);
  assert.equal((await ctx.api('security/sessions')).status, 200);
  await ctx.restart();
  assert.equal((await ctx.api('session', {}, other)).status, 401);
  assert.equal((await ctx.api('session')).status, 200);
  await ctx.connect();
  const logout = await ctx.api('logout');
  assert.equal(logout.status, 200);
  assert.match(logout.headers.get('set-cookie'), /Max-Age=0$/);
  await ctx.restart();
  assert.equal((await ctx.api('session')).status, 401);
});

test('Web mode remains disabled across restarts and the SSH recovery page still accepts a login', async t => {
  const ctx = await start(t);
  const ws = await ctx.connect();
  ws.send(JSON.stringify({ id: 1, name: 'setWebMode', payload: { enabled: false } }));
  await once(ws, 'message');
  await ctx.restart();
  assert.equal((await fetch(ctx.serverUrl)).status, 404);
  const login = await fetch(ctx.origin + '/api/login', {
    method: 'POST', headers: { origin: ctx.origin }, body: await issueCode(join(ctx.root, 'login'), true),
  });
  assert.equal(login.status, 200);
});

const deviceId = 'phone-a';
const mediaPolicy = { ...policy, level: 'control', media: true };
const png = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(80_000)]);
const uploadArgs = { deviceId, filename: '封面.png', bytes: png.length, sha256: createHash('sha256').update(png).digest('hex') };
const issue = async (ctx, scope) => ctx.api('agents/issue', { name: 'media', origin: ctx.origin, policy: scope });
const put = (info, body = png, headers = info.headers) => fetch(info.url, { method: 'PUT', headers, body });
const call = (client, name, args) => client.callTool({ name, arguments: args });
async function value(client, name, args) {
  const result = await call(client, name, args);
  assert.ok(!result.isError, name + ' failed');
  return JSON.parse(result.content[0].text);
}
async function denied(client, name, args) {
  assert.equal((await call(client, name, args)).isError, true, name);
}

test('grant upgrade retains the credential and phone selection, explicit control and media are required', async t => {
  const ctx = await start(t);
  await ctx.connect();
  assert.equal((await issue(ctx, { ...policy, media: true })).status, 400);
  const screen = await (await issue(ctx, policy)).json();
  const set = (id, enabled, headers) => ctx.api('agents/media', { id, enabled }, headers);
  assert.equal((await set(screen.id, true)).status, 400);
  const { id, token } = await (await issue(ctx, { ...policy, level: 'control' })).json();
  const first = await agentClient(t, ctx, token);
  const list = async client => (await client.listTools()).tools.map(tool => tool.name);
  assert.ok(!(await list(first.client)).includes('send_media'));
  assert.equal((await set(id, true, { cookie: '' })).status, 401);
  assert.equal((await set(id, true)).status, 200);
  assert.equal(ctx.released(), 1);
  const { client } = await agentClient(t, ctx, token);
  const names = await list(client);
  for (const name of ['prepare_media_upload', 'upload_media_chunk', 'send_media', 'get_job', 'retry_job']) {
    assert.ok(names.includes(name));
  }
  for (const name of ['send_images', 'save_account', 'run_workflow']) assert.ok(!names.includes(name));
  const visible = (await value(client, 'list_devices', {})).devices;
  assert.equal(visible.length, 1);
  assert.ok(visible[0].capabilities.includes('prepare_media_upload'));
  await denied(client, 'prepare_media_upload', { ...uploadArgs, deviceId: 'phone-b' });
  await denied(client, 'prepare_media_upload', { ...uploadArgs, filename: '../private.png' });
  await denied(client, 'prepare_media_upload', { ...uploadArgs, filename: 'test.apk' });
  await denied(client, 'prepare_media_upload', { ...uploadArgs, bytes: 32 * 1024 * 1024 + 1 });
  await denied(client, 'send_media', { deviceId, files: ['/tmp/image.png'] });
  const ticket = await value(client, 'prepare_media_upload', uploadArgs);
  assert.equal((await set(id, false)).status, 200);
  assert.equal((await put(ticket)).status, 403);
  const after = (await agentClient(t, ctx, token)).client;
  assert.ok(!(await list(after)).includes('get_job'));
  const scopes = (await (await ctx.api('settings')).json()).grants;
  assert.equal(scopes.find(grant => grant.id === id).media, false);
  assert.deepEqual(scopes.find(grant => grant.id === id).deviceIds, [deviceId]);
});

test('one-use raw PUT bypasses the RPC size limit, binds origin, grant, device and job, and survives a lost send response', async t => {
  const ctx = await start(t);
  await ctx.connect();
  const first = await (await issue(ctx, { ...mediaPolicy, deviceIds: [deviceId, 'phone-b'] })).json();
  const second = await (await issue(ctx, mediaPolicy)).json();
  const { client } = await agentClient(t, ctx, first.token);
  const other = (await agentClient(t, ctx, second.token)).client;
  const ticket = await value(client, 'prepare_media_upload', uploadArgs);
  assert.equal(ticket.url, ctx.serverUrl + '/media');
  assert.equal(ticket.method, 'PUT');
  assert.equal((await put(ticket, png, { cookie: ctx.cookie })).status, 403);
  assert.equal((await put(ticket, png, { authorization: 'Bearer ' + first.token })).status, 403);
  assert.equal((await put(ticket, png, { ...ticket.headers, origin: 'https://foreign.invalid' })).status, 403);
  assert.equal((await put(ticket, png.subarray(0, 50))).status, 422);
  const send = { deviceId, uploads: [ticket.uploadId] };
  await denied(client, 'send_media', send);
  const saved = await put(ticket);
  assert.equal(saved.status, 200);
  const receipt = await saved.json();
  assert.equal(receipt.sha256, uploadArgs.sha256);
  assert.equal(receipt.bytes, png.length);
  assert.equal(receipt.complete, true);
  assert.equal((await put(ticket)).status, 403);
  await denied(other, 'send_media', send);
  await denied(client, 'send_media', { ...send, deviceId: 'phone-b' });
  await denied(client, 'send_media', { deviceId, uploads: [...send.uploads, ...send.uploads] });
  const job = await value(client, 'send_media', send);
  assert.equal(job.kind, 'pictures');
  assert.equal(job.count, 1);
  assert.deepEqual(await value(client, 'send_media', send), job);
  assert.equal(ctx.calls.filter(c => c.name === 'send_media').length, 1);
  const { jobId } = job;
  assert.equal((await value(client, 'get_job', { deviceId, jobId })).jobId, jobId);
  await denied(other, 'get_job', { deviceId, jobId });
  await denied(other, 'retry_job', { deviceId, jobId });
  await denied(client, 'get_job', { deviceId: 'phone-b', jobId });
  const info = await (await ctx.api('settings')).text();
  for (const forbidden of ['am_up_', ticket.uploadId, uploadArgs.filename, uploadArgs.sha256, first.token]) assert.ok(!info.includes(forbidden));
  assert.ok(!(await readFile(join(ctx.root, 'security', 'access.sqlite'))).includes('am_up_'));
  const beforeRevoke = await value(client, 'prepare_media_upload', uploadArgs);
  await ctx.api('agents/revoke', { id: first.id });
  assert.equal((await put(beforeRevoke)).status, 403);
});

test('MCP chunk fallback enforces offsets, signatures, checksums and exclusive upload transport', async t => {
  const ctx = await start(t);
  await ctx.connect();
  const credentials = await (await issue(ctx, mediaPolicy)).json();
  const { client } = await agentClient(t, ctx, credentials.token);
  const prepare = changes => value(client, 'prepare_media_upload', { ...uploadArgs, ...changes });
  assert.equal((await put(await prepare({ sha256: '0'.repeat(64) }))).status, 422);
  assert.equal((await put(await prepare({}), Buffer.alloc(png.length))).status, 422);
  const ticket = await prepare({});
  const chunk = offset => ({ deviceId, uploadId: ticket.uploadId, offset, base64: png.subarray(offset, offset + chunkBytes).toString('base64') });
  await denied(client, 'upload_media_chunk', chunk(1));
  await denied(client, 'upload_media_chunk', { ...chunk(0), base64: 'xxxx.' });
  const first = await value(client, 'upload_media_chunk', chunk(0));
  assert.equal(first.bytes, chunkBytes);
  assert.equal(first.complete, false);
  await denied(client, 'upload_media_chunk', chunk(0));
  assert.equal((await put(ticket)).status, 403);
  const second = await value(client, 'upload_media_chunk', chunk(first.bytes));
  const third = await value(client, 'upload_media_chunk', chunk(second.bytes));
  assert.equal(third.complete, true);
  assert.equal(third.sha256, uploadArgs.sha256);
  const mp4 = Buffer.from('000000106674797069736f6d00000001', 'hex');
  const video = await prepare({ bytes: mp4.length, filename: 'video.mp4', sha256: undefined });
  assert.equal((await put(video, mp4)).status, 200);
  await denied(client, 'send_media', { deviceId, uploads: [video.uploadId, ticket.uploadId] });
  const job = await value(client, 'send_media', { deviceId, uploads: [video.uploadId] });
  assert.equal(job.kind, 'videos');
});

test('ranged PUT rolls back a torn part and returns the final digest after a lost acknowledgement', async t => {
  const ctx = await start(t);
  await ctx.connect();
  const credentials = await (await issue(ctx, mediaPolicy)).json();
  const { client } = await agentClient(t, ctx, credentials.token);
  const prepare = args => value(client, 'prepare_media_upload', args);
  const first = await prepare(uploadArgs);
  const original = { ...uploadArgs, uploadId: first.uploadId };
  const part = (ticket, start, end) => put(ticket, png.subarray(start, end), {
    ...ticket.headers, 'content-range': 'bytes ' + start + '-' + (end - 1) + '/' + png.length,
  });
  assert.equal(first.offset, 0);
  assert.equal(first.maxPartBytes, 4 * 1024 ** 2);
  assert.equal((await part(first, 1, chunkBytes + 1)).status, 422);
  const one = await (await part(first, 0, chunkBytes)).json();
  assert.equal(one.complete, false);
  assert.equal(one.bytes, chunkBytes);
  assert.notEqual(one.headers.Authorization, first.headers.Authorization);
  assert.equal((await part(first, 0, chunkBytes)).status, 403);
  const { request } = await import('node:http');
  const { setTimeout: delay } = await import('node:timers/promises');
  const { readdir } = await import('node:fs/promises');
  const [dir] = await readdir(join(ctx.root, 'uploads'));
  const partial = join(ctx.root, 'uploads', dir, uploadArgs.filename);
  const interrupted = request(one.url, { method: 'PUT', headers: { ...one.headers, 'content-length': chunkBytes,
    'content-range': 'bytes ' + chunkBytes + '-' + (chunkBytes * 2 - 1) + '/' + png.length } });
  interrupted.on('error', () => {});
  interrupted.write(Buffer.alloc(1234, 255));
  async function waitSize(size) {
    for (let i = 0; i < 150; i++) {
      if ((await stat(partial)).size === size) return;
      await delay(10);
    }
    assert.fail('Timed out waiting for partial file');
  }
  try { await waitSize(chunkBytes + 1234); }
  finally { interrupted.destroy(); }
  await waitSize(chunkBytes);
  await denied(client, 'prepare_media_upload', { ...original, sha256: '1'.repeat(64) });
  await denied(client, 'prepare_media_upload', { ...original, filename: 'other.png' });
  const resumed = await prepare(original);
  assert.equal(resumed.offset, chunkBytes);
  assert.equal((await part(one, chunkBytes, png.length)).status, 403);
  const final = await part(resumed, chunkBytes, png.length);
  assert.equal(final.status, 200);
  await final.body.cancel();
  const receipt = await prepare(original);
  assert.equal(receipt.complete, true);
  assert.equal(receipt.offset, png.length);
  assert.equal(receipt.sha256, uploadArgs.sha256);
  assert.ok(!receipt.headers);
  assert.deepEqual(await readFile(partial), png);
  const sent = await value(client, 'send_media', { deviceId, uploads: [first.uploadId] });
  assert.equal(sent.kind, 'pictures');
  await denied(client, 'prepare_media_upload', original);
});

test('Codex uploader and the real MCP server recover a lost response without sending the same segment twice', async t => {
  const { sendMedia } = await import('../scripts/mcp/send-media.mjs');
  const { writeFile } = await import('node:fs/promises');
  const ctx = await start(t);
  await ctx.connect();
  const credentials = await (await issue(ctx, mediaPolicy)).json();
  const { client } = await agentClient(t, ctx, credentials.token);
  const path = join(ctx.root, 'private.png');
  const size = 4 * 1024 * 1024;
  await writeFile(path, Buffer.concat([png, Buffer.alloc(size)]));
  const parts = [];
  const original = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const res = await original(url, options);
    if (url === ctx.serverUrl + '/media') {
      parts.push(options.headers['content-range']);
      if (parts.length === 1) {
        assert.equal(res.status, 200);
        await res.body.cancel();
        throw new Error('Lost first acknowledgement');
      }
    }
    return res;
  });
  const mcp = { endpoint: ctx.serverUrl + '/media', tools: { send_media: {}, prepare_media_upload: {}, get_job: {} },
    call: (name, args) => value(client, name, args || {}) };
  const staged = await sendMedia(mcp, deviceId, [path], { stage: true });
  assert.equal(staged.uploads.length, 1);
  const total = size + png.length;
  assert.deepEqual(parts, ['bytes 0-' + (size - 1) + '/' + total, 'bytes ' + size + '-' + (total - 1) + '/' + total]);
  assert.equal((await value(client, 'send_media', staged)).count, 1);
});
