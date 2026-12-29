import { timingSafeEqual } from 'node:crypto';
import OAuth2Server from '@node-oauth/oauth2-server';
import { buildOAuthProtectedResourceMetadata } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { challenges, day, digest, limiter, secret } from './security-store.mjs';
import { agentName } from './grants.mjs';
import { jsonBody, readBody, uniqueParams } from './http.mjs';

const methods = ['none', 'client_secret_post', 'client_secret_basic'];
const grantTypes = ['authorization_code', 'refresh_token'];
const resourcePath = '/.well-known/oauth-protected-resource/mcp';
const metadataPath = '/.well-known/oauth-authorization-server';
const scope = ['mcp'];
const loopback = ['localhost', '127.0.0.1', '[::1]'];

function safeRedirect(value) {
  if (typeof value !== 'string' || !/^https?:\/\/[^\s\\#]+$/.test(value) || value.length > 2048) return false;
  try {
    const url = new URL(value);
    if (url.username || url.password || url.host.includes('%') || url.origin === 'null') return false;
    if (['code', 'error', 'state', 'iss'].some(name => url.searchParams.has(name))) return false;
    return url.protocol === 'https:' || loopback.includes(url.hostname);
  } catch { return false; }
}

function redirectAllowed(registered, value) {
  if (!safeRedirect(value)) return false;
  if (registered.includes(value)) return true;
  // RFC 8252 native clients may choose a fresh loopback port on each login.
  const target = new URL(value);
  if (target.protocol !== 'http:' || !loopback.includes(target.hostname)) return false;
  const stripPort = uri => uri.replace(/^(http:\/\/(?:127\.0\.0\.1|localhost|\[::1\])):\d+(?=\/|$)/, '$1');
  return registered.some(uri => stripPort(uri) === stripPort(value));
}

const registration = z.object({
  redirect_uris: z.array(z.string().refine(safeRedirect)).min(1).max(12),
  client_name: agentName.optional().default('MCP Client'),
  token_endpoint_auth_method: z.enum(methods).optional().default('none'),
  grant_types: z.array(z.enum(grantTypes)).optional(),
  response_types: z.array(z.literal('code')).optional(),
});

function metadata(origin) {
  return {
    issuer: origin, authorization_endpoint: origin + '/oauth/authorize', token_endpoint: origin + '/oauth/token',
    registration_endpoint: origin + '/oauth/register', revocation_endpoint: origin + '/oauth/revoke',
    response_types_supported: ['code'], grant_types_supported: grantTypes, code_challenge_methods_supported: ['S256'],
    scopes_supported: scope, token_endpoint_auth_methods_supported: methods, revocation_endpoint_auth_methods_supported: methods,
    authorization_response_iss_parameter_supported: true,
  };
}

function validScope(value) {
  return !value || value.split(' ').every(s => s === 'mcp');
}

export function challenge(origin, invalid) {
  return 'Bearer ' + (invalid ? 'error="invalid_token", ' : '') +
    'resource_metadata="' + origin + resourcePath + '", scope="mcp"';
}

export function createOAuth({ store, grants, devices }) {
  const { db } = store;
  db.exec('CREATE TABLE IF NOT EXISTS clients (id TEXT PRIMARY KEY, origin TEXT NOT NULL, data TEXT NOT NULL, hash TEXT, created INTEGER NOT NULL)');
  const requests = challenges();
  const codes = challenges();
  const registerLimit = limiter(30);
  const attemptLimit = limiter(120);

  function register(origin, body) {
    const data = registration.parse(body);
    const now = Date.now();
    // Unused, anonymous registrations expire. A live grant always retains its client.
    db.prepare('DELETE FROM clients WHERE created<? AND id NOT IN (SELECT client FROM grants WHERE client IS NOT NULL)').run(now - 30 * day);
    if (db.prepare('SELECT count(*) n FROM clients').get().n >= 4096) throw new Error('Registration limit');
    const key = data.token_endpoint_auth_method === 'none' ? null : secret();
    const id = 'am_' + secret();
    db.prepare('INSERT INTO clients VALUES(?,?,?,?,?)').run(id, origin, JSON.stringify(data), key && digest(key), now);
    return { ...data, client_id: id, client_id_issued_at: Math.floor(now / 1000), grant_types: grantTypes,
      response_types: ['code'], scope: 'mcp', ...(key ? { client_secret: key, client_secret_expires_at: 0 } : {}) };
  }
  function find(origin, id) {
    if (typeof id !== 'string') return;
    const row = db.prepare('SELECT data,hash FROM clients WHERE id=? AND origin=?').get(id, origin);
    if (row) return { ...JSON.parse(row.data), hash: row.hash, id };
  }
  function begin(origin, args) {
    const client = find(origin, args.client_id);
    if (!client || !redirectAllowed(client.redirect_uris, args.redirect_uri) || args.response_type !== 'code' ||
        args.code_challenge_method !== 'S256' || !/^[\w-]{43}$/.test(args.code_challenge || '') ||
        !validScope(args.scope) || (args.resource !== undefined && args.resource !== origin + '/mcp') ||
        (args.state?.length ?? 0) > 2048) throw new Error('Invalid OAuth request');
    return requests.add({ origin, client: client.id, name: client.client_name, redirect: args.redirect_uri,
      challenge: args.code_challenge, state: args.state });
  }
  function consent(origin, token, path, body) {
    const pending = requests.peek(body.id);
    if (!pending || pending.origin !== origin || (pending.owner && pending.owner !== digest(token))) return;
    if (path === '/api/oauth/pending') {
      pending.owner = digest(token);
      return { devices: devices(), name: pending.name, redirect: pending.redirect, clientId: pending.client };
    }
    if (path !== '/api/oauth/decision' || pending.owner !== digest(token) || typeof body.allow !== 'boolean') return;
    const target = new URL(pending.redirect);
    if (body.allow) {
      const approval = grants.authorize(body.policy);
      const id = codes.add({
        client: { id: pending.client }, codeChallenge: pending.challenge, codeChallengeMethod: 'S256',
        user: { ...approval, name: pending.name, client: pending.client, origin },
        redirectUri: pending.redirect, expiresAt: new Date(Date.now() + 60_000), scope,
      }, 60_000);
      target.searchParams.set('code', id);
    } else {
      target.searchParams.set('error', 'access_denied');
    }
    requests.take(body.id);
    if (pending.state !== undefined) target.searchParams.set('state', pending.state);
    target.searchParams.set('iss', origin);
    return { redirect: target.href };
  }
  function authenticateClient(origin, body, authorization) {
    let id = body.client_id;
    let password = body.client_secret;
    if (authorization) {
      if (id || password || !authorization.startsWith('Basic ')) return;
      [id, password] = Buffer.from(authorization.slice(6), 'base64').toString().split(':');
    }
    const client = find(origin, id);
    if (!client) return;
    if (client.hash) {
      const method = authorization ? 'client_secret_basic' : 'client_secret_post';
      if (client.token_endpoint_auth_method !== method || !password ||
          !timingSafeEqual(Buffer.from(client.hash), Buffer.from(digest(password)))) return;
    } else if (authorization || password) return;
    return { id, grants: grantTypes, redirectUris: client.redirect_uris };
  }

  // The OAuth library validates PKCE, redirect binding, grants and rotation. The model supplies
  // the consented phone policy and persists only token digests. This endpoint has one audience.
  async function exchange(origin, form, client, respond) {
    if (!grantTypes.includes(form.grant_type)) return respond(400, { error: 'unsupported_grant_type' });
    if (!validScope(form.scope)) return respond(400, { error: 'invalid_scope' });
    if (form.resource !== undefined && form.resource !== origin + '/mcp') return respond(400, { error: 'invalid_target' });
    const model = {
      getClient: id => id === client.id ? client : null,
      getAuthorizationCode(code) {
        const item = codes.peek(code);
        return item?.user.origin === origin ? { ...item, authorizationCode: code } : null;
      },
      revokeAuthorizationCode: code => Boolean(codes.take(code.authorizationCode)),
      getRefreshToken(token) {
        const user = grants.forRefresh(origin, client.id, token);
        return user && { client, user, scope, refreshToken: token, refreshTokenExpiresAt: new Date(user.expires) };
      },
      // Actual rotation is an atomic compare-and-swap in saveToken, after generation succeeds.
      revokeToken: () => true,
      generateAccessToken: () => 'am_at_' + secret(),
      generateRefreshToken: () => 'am_rt_' + secret(),
      saveToken(token, owner, user) {
        const until = Math.min(token.accessTokenExpiresAt.getTime(), user.expires);
        const args = [token.accessToken, until, token.refreshToken];
        if (user.hash) grants.rotate(user, ...args);
        else grants.issue(user, ...args);
        return { ...token, accessTokenExpiresAt: new Date(until), client: owner, user };
      },
    };
    const server = new OAuth2Server({ model, accessTokenLifetime: 3600, refreshTokenLifetime: 365 * 86400,
      requirePKCE: true, enablePlainPKCE: false, requireClientAuthentication: { authorization_code: false, refresh_token: false } });
    const request = new OAuth2Server.Request({ method: 'POST', query: {}, body: { ...form, client_id: client.id },
      headers: { 'content-type': 'application/x-www-form-urlencoded', 'content-length': String(new URLSearchParams(form).toString().length) } });
    const result = new OAuth2Server.Response();
    try { await server.token(request, result); }
    catch { return respond(400, { error: result.body?.error || 'invalid_grant' }); }
    return respond(200, result.body);
  }
  async function handle(req, res, origin, respond) {
    const url = new URL(req.url, origin);
    const path = url.pathname;
    if (url.origin !== origin) return respond(400);
    if (req.method === 'GET') {
      if ([resourcePath, '/.well-known/oauth-protected-resource'].includes(path)) {
        return respond(200, { ...buildOAuthProtectedResourceMetadata({
          oauthMetadata: metadata(origin), resourceServerUrl: new URL(origin + '/mcp'),
          scopesSupported: scope, resourceName: 'AgenMobi',
        }), bearer_methods_supported: ['header'] });
      }
      if (path === metadataPath) return respond(200, metadata(origin));
      if (path === '/oauth/authorize') {
        try {
          const id = begin(origin, uniqueParams(url.searchParams));
          res.setHeader('Location', '/#authorize=' + id);
          return respond(303);
        } catch { return respond(400, { error: 'invalid_request' }); }
      }
    }
    if (req.method !== 'POST' || url.search) return respond(404);
    if (path === '/oauth/register') {
      if (!registerLimit()) return respond(429, { error: 'temporarily_unavailable' });
      if (!req.headers['content-type']?.startsWith('application/json')) return respond(415);
      try { return respond(201, register(origin, await jsonBody(req))); }
      catch { return respond(400, { error: 'invalid_client_metadata' }); }
    }
    if (path === '/oauth/token' || path === '/oauth/revoke') {
      if (!attemptLimit()) return respond(429, { error: 'temporarily_unavailable' });
      if (!req.headers['content-type']?.startsWith('application/x-www-form-urlencoded')) return respond(415);
      const form = uniqueParams(new URLSearchParams(await readBody(req)));
      const client = authenticateClient(origin, form, req.headers.authorization);
      if (!client) return respond(401, { error: 'invalid_client' });
      if (path === '/oauth/token') return exchange(origin, form, client, respond);
      if (form.token) grants.revokeToken(origin, client.id, form.token);
      return respond(200);
    }
    return respond(404);
  }
  return { handle, consent, reset() { requests.clear(); codes.clear(); } };
}
