import { randomBytes, randomInt } from 'node:crypto';
import { mkdir, readdir, stat, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { day, digest, secret } from './security-store.mjs';

const codeLifetime = 5 * 60_000;
const sessionLifetime = 7 * day;
const trustedLifetime = 365 * day;

// Code issuance is local to the service account. Never provide an anonymous HTTP issuer.
export async function issueCode(directory, launcher = false) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  for (const file of await readdir(directory)) {
    if (!/^[a-f0-9]{64}$/.test(file)) continue;
    const path = join(directory, file);
    const info = await stat(path).catch(() => null);
    if (info && Date.now() - info.mtimeMs >= codeLifetime) await unlink(path).catch(() => {});
  }
  const code = launcher ? randomBytes(24).toString('hex') : String(randomInt(10 ** 10)).padStart(10, '0');
  await writeFile(join(directory, digest(code)), '', { flag: 'wx', mode: 0o600 });
  return code;
}

export function createAccess(directory, { db, atomic }) {
  // A browser keeps its opaque cookie. Only its digest and original validity window
  // survive a restart. In-flight challenges and one-use login codes stay separate.
  atomic(() => {
    db.exec(`CREATE TABLE IF NOT EXISTS web_sessions (
      hash TEXT PRIMARY KEY NOT NULL, origin TEXT NOT NULL,
      created INTEGER NOT NULL, expires INTEGER NOT NULL
    ) STRICT`);
    db.prepare('DELETE FROM web_sessions WHERE expires <= ?').run(Date.now());
  });
  const lookup = db.prepare('SELECT created, expires FROM web_sessions WHERE hash = ? AND origin = ?');
  const remove = db.prepare('DELETE FROM web_sessions WHERE hash = ?');
  const redeeming = new Set();
  let attempts = [];
  async function login(code, peer, origin = '') {
    const now = Date.now();
    attempts = attempts.filter(at => now - at.time < 60_000);
    if (attempts.length >= 60 || attempts.filter(at => at.peer === peer).length >= 8) return { status: 429 };
    attempts.push({ peer, time: now });
    if (typeof code !== 'string' || !/^(?:[0-9]{10}|[a-f0-9]{48})$/.test(code)) return { status: 401 };
    const file = join(directory, digest(code));
    // Reserve synchronously before any filesystem work; duplicate submissions must
    // not both see a valid code when file deletion is delayed by the host.
    if (redeeming.has(file)) return { status: 401 };
    redeeming.add(file);
    try {
      const info = await stat(file);
      await unlink(file);
      if (now - info.mtimeMs >= codeLifetime) return { status: 401 };
    } catch { return { status: 401 }; }
    finally { redeeming.delete(file); }
    attempts = attempts.filter(at => at.peer !== peer);
    return issue(origin);
  }
  function issue(origin, trusted = false) {
    const token = secret();
    const now = Date.now();
    const lifetime = trusted ? trustedLifetime : sessionLifetime;
    atomic(() => {
      db.prepare('DELETE FROM web_sessions WHERE expires <= ?').run(now);
      // Reserve a slot first, even if all 32 existing sessions outlive the new one.
      db.exec('DELETE FROM web_sessions WHERE rowid NOT IN (SELECT rowid FROM web_sessions ORDER BY expires DESC, rowid DESC LIMIT 31)');
      db.prepare('INSERT INTO web_sessions (hash,origin,created,expires) VALUES (?,?,?,?)')
        .run(digest(token), origin, now, now + lifetime);
    });
    return { status: 200, token, lifetime };
  }
  function current(token, origin, maxAge = Infinity) {
    if (typeof token !== 'string' || token.length !== 43) return;
    const session = lookup.get(digest(token), origin);
    const now = Date.now();
    if (session && session.created <= now && now < session.expires && now - session.created < maxAge) return session;
  }
  function valid(token, origin = '', maxAge) {
    return Boolean(current(token, origin, maxAge));
  }
  function trustedUntil(token, origin) {
    const session = current(token, origin);
    if (session && session.expires - session.created === trustedLifetime) return session.expires;
  }
  function clearExcept(token, filter = () => true) {
    const keep = token && digest(token);
    atomic(() => {
      for (const row of db.prepare('SELECT hash,origin FROM web_sessions').all()) {
        if (row.hash !== keep && filter(row.origin)) remove.run(row.hash);
      }
    });
  }
  return { login, issue, valid, trustedUntil, clearExcept, revoke(token) { if (token) remove.run(digest(token)); } };
}

export function sessionCookie(origin, token, lifetime = sessionLifetime) {
  const url = new URL(origin);
  const https = url.protocol === 'https:';
  const name = https ? '__Host-agenmobi' : 'agenmobi_' + url.port;
  return name + '=' + (token || '') + '; HttpOnly; SameSite=Strict; ' + (https ? 'Secure; Path=/' : 'Path=/api') +
    '; Max-Age=' + (token ? Math.floor(lifetime / 1000) : 0);
}

export function sessionToken(req, origin) {
  const prefix = sessionCookie(origin).split('=')[0] + '=';
  return req.headers.cookie?.split(/;\s*/).find(item => item.startsWith(prefix))?.slice(prefix.length);
}
