import { createAccess, issueCode, sessionCookie, sessionToken } from './access.mjs';
import { secret } from './security-store.mjs';
import { createSignIn } from './signin.mjs';
import { jsonBody, readBody } from './http.mjs';

export function createAdmin({ codes, store, remote, manager, listeners, active, drop, desktop }) {
  const access = createAccess(codes, store);
  const signIn = createSignIn(store);
  const recent = (token, origin) => access.valid(token, origin, 15 * 60_000);
  function clearExcept(token, filter, reason = 4001) {
    access.clearExcept(token, filter);
    const viewer = active();
    if (viewer && !access.valid(viewer.token, viewer.origin)) drop(viewer, reason);
    signIn.reset();
  }
  function changed(next, before, initial) {
    manager.setWebEnabled?.(next.enabled);
    if (before.domain !== next.domain) {
      if (before.domain) {
        const previous = 'https://' + before.domain;
        remote.disconnect(previous);
        remote.grants.retireOrigin(previous);
      }
      clearExcept(null, origin => origin === 'https://' + before.domain, 4011);
    }
    if (!next.enabled && !initial) {
      clearExcept(null, origin => desktop || origin.startsWith('https://'), 4011);
      remote.disconnect();
    }
  }
  function endpoints(origin) {
    const config = listeners().config();
    if (!config.enabled) return [];
    const urls = [origin, ...(manager.addresses?.() ?? [])].filter(url =>
      url && (!desktop || url.startsWith('https://')));
    if (config.domain) urls.push('https://' + config.domain);
    return [...new Set(urls)];
  }

  async function route(req, res, respond, origin, kind) {
    const path = req.url;
    const token = sessionToken(req, origin);
    const acceptsCode = kind !== 'domain';
    const valid = () => access.valid(token, origin) && current();
    const current = () => (!desktop && kind === 'local') || (listeners().config().enabled &&
      (kind !== 'domain' || origin === 'https://' + listeners().config().domain));
    const login = (status, issued, trusted = false) => {
      if (status !== 200 || !current()) {
        if (issued?.token) access.revoke(issued.token);
        return respond(status === 429 ? 429 : 401);
      }
      const { token: session, lifetime } = issued || access.issue(origin, trusted);
      if (access.valid(token, origin)) {
        if (active()?.token === token) {
          if (kind === 'local' && req.headers['x-agenmobi-launch'] === '1') drop(active(), 4010);
          else active().token = session;
        }
        access.revoke(token);
      }
      res.setHeader('Set-Cookie', sessionCookie(origin, session, lifetime));
      return respond(200);
    };
    if (path === '/api/options') return respond(200, { ...signIn.options(origin), code: acceptsCode,
      trustedUntil: access.trustedUntil(token, origin) });
    if (path === '/api/login') {
      if (!acceptsCode) return respond(401);
      const code = await readBody(req, 64);
      if (kind !== 'local' && code.length !== 10) return respond(401);
      const result = await access.login(code, req.socket.remoteAddress, origin);
      return login(result.status, result);
    }
    if (path === '/api/login/password') return login(await signIn.loginPassword(await jsonBody(req, 2048)));
    if (path === '/api/login/key') return respond(200, await signIn.authenticate(origin));
    if (path === '/api/login/verify') {
      const body = await jsonBody(req);
      const verified = await signIn.verify(origin, body).catch(() => false);
      return login(verified ? 200 : 401, undefined, kind === 'domain' && body?.trustBrowser === true);
    }
    if (kind === 'domain' && path === '/api/setup/key') return respond(200, await signIn.register(origin, null, await jsonBody(req)));
    if (kind === 'domain' && path === '/api/setup/verify') {
      const verified = await signIn.confirm(origin, null, await jsonBody(req, 65536), current).catch(() => false);
      if (verified) clearExcept(null, previous => previous === origin);
      return login(verified ? 200 : 401);
    }
    if (!valid()) return respond(401);
    if (path === '/api/session') return respond(200, { recent: recent(token, origin) });
    if (path === '/api/logout') {
      access.revoke(token);
      res.setHeader('Set-Cookie', sessionCookie(origin));
      if (active()?.token === token) drop(active(), 4001);
      return respond(200);
    }
    // A browser consent tab must never take the phone wall away from the active operator.
    if (path.startsWith('/api/oauth/')) {
      const body = await jsonBody(req);
      if (!valid() || !listeners().config().enabled || !recent(token, origin)) return respond(401);
      const approval = remote.oauth.consent(origin, token, path, body);
      return respond(approval ? 200 : 410, approval);
    }
    if (active()?.token !== token) return respond(409);
    const settings = path === '/api/settings';
    if (!settings && !isManagementPath(path)) return false;
    const body = settings ? {} : await jsonBody(req, 65536);
    if (!valid() || active()?.token !== token) return respond(401);
    return manage(path, body, respond, { token, origin, local: kind === 'local', fresh: recent(token, origin), valid });
  }

  function isManagementPath(path) {
    return path.startsWith('/api/security/') || path.startsWith('/api/agents/') || path === '/api/code';
  }

  // This entry point stays in the main process. It is not a request option or
  // a special HTTP header. Browser clients must always pass the checks above.
  const owner = secret();
  async function manageNative(name, body = {}) {
    const path = '/api/' + name;
    if (!desktop || (path !== '/api/settings' && !isManagementPath(path)) ||
        name === 'security/key' || name === 'security/verify') throw new Error('Unsupported settings action');
    const port = listeners().port('local');
    const origin = 'http://127.0.0.1:' + (port || 0);
    const respond = (status, data = {}) => ({ status, data });
    try {
      return await manage(path, body, respond, { token: owner, origin, local: true, fresh: true });
    } catch { return respond(400); }
  }

  async function manage(path, body, respond, { token, origin, local, fresh, valid }) {
    if (path === '/api/settings') {
      const { enabled, domain } = listeners().config();
      const host = listeners().port('local');
      return respond(200, { ...signIn.settings(origin), enabled, domain, origins: endpoints(origin),
        trustedUntil: access.trustedUntil(token, origin),
        hostOrigin: !desktop && host ? (local ? origin : 'http://127.0.0.1:' + host) : undefined,
        proxyPort: listeners().proxyPort, desktop: Boolean(desktop),
        fingerprint: manager.fingerprint,
        ...remote.grants.list(), devices: manager.agent?.devices() ?? [], local, recent: fresh });
    }
    if (isManagementPath(path)) {
      if (path === '/api/agents/revoke') {
        remote.grants.revoke(body.id);
        return respond(200);
      }
      if (path === '/api/security/sessions') {
        clearExcept(token);
        return respond(200);
      }
      if (!fresh) return respond(428);
      const finish = ok => {
        if (!ok) return respond(422);
        clearExcept(token);
        return respond(200);
      };
      switch (path) {
        case '/api/code': return respond(200, { code: await issueCode(codes) });
        case '/api/security/domain':
          if (!local) return respond(403);
          return respond(200, await listeners().setDomain(body.domain));
        case '/api/security/setup': {
          const { domain, enabled } = listeners().config();
          if (!local || !domain || !enabled) return respond(403);
          return respond(200, { url: signIn.setupLink('https://' + domain) });
        }
        case '/api/security/password': return respond(200, await signIn.startPassword(token, body));
        case '/api/security/confirm': return finish(signIn.finishPassword(token, body));
        case '/api/security/remove-password':
          signIn.removePassword();
          return finish(true);
        case '/api/security/key': return respond(200, await signIn.register(origin, token, body));
        case '/api/security/verify': return finish(await signIn.confirm(origin, token, body, valid));
        case '/api/security/remove-key':
          signIn.removeKey(body.id);
          return finish(true);
        case '/api/agents/media':
          remote.grants.setMedia(body.id, body.enabled);
          return respond(200);
        case '/api/agents/issue':
          if (!endpoints(origin).includes(body.origin)) return respond(403);
          return respond(200, remote.grants.personal(body.origin, body.name, body.policy));
      }
    }
    return false;
  }
  return { access, route, changed, recent, manageNative };
}
