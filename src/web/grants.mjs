import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { ids } from '../shared/contracts.mjs';
import { day, digest, secret } from './security-store.mjs';

export const agentName = z.string().trim().min(1).max(80).regex(/^[^\p{Cc}\p{Cf}]+$/u);
const scope = z.object({
  deviceIds: ids.min(1), level: z.enum(['devices', 'screen', 'control']),
  media: z.boolean().default(false), accounts: z.boolean(), edit: z.boolean().default(false), days: z.union([z.literal(1), z.literal(30), z.literal(90), z.literal(365)]),
}).strict();

export function openGrants(store, devices, disconnect) {
  const { db, atomic } = store;
  atomic(() => db.exec([
    'CREATE TABLE IF NOT EXISTS grants (id TEXT PRIMARY KEY, origin TEXT NOT NULL, client TEXT, name TEXT NOT NULL,',
    'policy TEXT NOT NULL, created INTEGER NOT NULL, expires INTEGER NOT NULL, lastUsed INTEGER,',
    'access TEXT NOT NULL UNIQUE, accessUntil INTEGER NOT NULL, refresh TEXT UNIQUE);',
    'CREATE TABLE IF NOT EXISTS spent (hash TEXT PRIMARY KEY, grantId TEXT NOT NULL REFERENCES grants(id) ON DELETE CASCADE);',
    'CREATE TABLE IF NOT EXISTS events (id INTEGER PRIMARY KEY, time INTEGER NOT NULL, name TEXT NOT NULL,',
    'action TEXT NOT NULL, deviceId TEXT, success INTEGER NOT NULL);',
  ].join(' ')));
  function event(name, action, deviceId = null, success = true) {
    // Only operation metadata. Never persist tool arguments, screenshots or credentials in the log.
    db.prepare('INSERT INTO events (time,name,action,deviceId,success) VALUES(?,?,?,?,?)')
      .run(Date.now(), name, action, deviceId, Number(success));
    db.exec('DELETE FROM events WHERE id <= (SELECT MAX(id) - 500 FROM events)');
  }
  function authorize(input) {
    const { deviceIds, level, accounts, edit, media, days } = scope.parse(input);
    const known = new Set(devices().map(d => d.id));
    if ((edit && !accounts) || (media && level !== 'control') || deviceIds.some(id => !known.has(id))) throw new Error('Invalid device');
    return { policy: { deviceIds: [...new Set(deviceIds)], level, accounts, edit, media }, expires: Date.now() + days * day };
  }
  function remove(record, reason = 'revoked') {
    if (!record) return;
    db.prepare('DELETE FROM grants WHERE id=?').run(record.id);
    disconnect(record.id);
    event(record.name, reason);
  }
  function clean() {
    for (const row of db.prepare('SELECT id,name FROM grants WHERE expires<=?').all(Date.now())) remove(row, 'expired');
  }
  function issue({ origin, client = null, name, policy, expires }, access, accessUntil, refresh = null) {
    clean();
    if (expires <= Date.now() || db.prepare('SELECT count(*) n FROM grants').get().n >= 128) throw new Error('Grant limit');
    const id = randomUUID();
    atomic(() => {
      db.prepare('INSERT INTO grants VALUES(?,?,?,?,?,?,?,NULL,?,?,?)')
        .run(id, origin, client, agentName.parse(name), JSON.stringify(policy), Date.now(), expires, digest(access),
          Math.min(accessUntil, expires), refresh ? digest(refresh) : null);
      event(name, client ? 'authorized' : 'issued');
    });
    return id;
  }
  function personal(origin, name, parameters) {
    const token = 'am_pat_' + secret();
    const approval = authorize(parameters);
    const id = issue({ origin, name: agentName.parse(name), ...approval }, token, approval.expires);
    return { token, id };
  }
  function authenticate(origin, token) {
    if (!token || !/^am_(?:pat|at)_[\w-]{43}$/.test(token)) return;
    const row = db.prepare('SELECT id,origin,name,policy,accessUntil FROM grants WHERE origin=? AND access=? AND accessUntil>?')
      .get(origin, digest(token), Date.now());
    if (!row) return;
    db.prepare('UPDATE grants SET lastUsed=? WHERE id=? AND (lastUsed IS NULL OR lastUsed<?)')
      .run(Date.now(), row.id, Date.now() - 10_000);
    return { ...row, policy: JSON.parse(row.policy) };
  }
  function forRefresh(origin, client, token) {
    if (!/^am_rt_[\w-]{43}$/.test(token)) return;
    const hash = digest(token);
    const row = db.prepare('SELECT id,expires FROM grants WHERE origin=? AND client=? AND refresh=? AND expires>?')
      .get(origin, client, hash, Date.now());
    if (row) return { ...row, hash };
    // A spent refresh token makes the entire family unusable (including any live phone lease).
    remove(db.prepare('SELECT id,name FROM grants JOIN spent ON grantId=id WHERE origin=? AND client=? AND hash=?')
      .get(origin, client, hash), 'reused');
  }
  function rotate({ id, hash }, access, until, refresh) {
    atomic(() => {
      const { changes } = db.prepare('UPDATE grants SET access=?, accessUntil=min(expires,?), refresh=? WHERE id=? AND refresh=? AND expires>?')
        .run(digest(access), until, digest(refresh), id, hash, Date.now());
      if (!changes) throw new Error('Grant no longer active');
      db.prepare('INSERT INTO spent VALUES(?,?)').run(hash, id);
    });
  }
  function revokeToken(origin, client, token) {
    const hash = digest(token);
    remove(db.prepare('SELECT id,name FROM grants WHERE origin=? AND client=? AND (access=? OR refresh=?)')
      .get(origin, client, hash, hash));
  }
  function mediaGrant(id, origin, deviceId) {
    const grant = db.prepare('SELECT policy,name FROM grants WHERE id=? AND origin=? AND expires>?')
      .get(id, origin, Date.now());
    if (!grant) return;
    const policy = JSON.parse(grant.policy);
    if (policy.media && policy.level === 'control' && policy.deviceIds.includes(deviceId)) return grant.name;
  }
  function setMedia(id, enabled) {
    const row = db.prepare('SELECT name,policy FROM grants WHERE id=? AND expires>?').get(z.uuid().parse(id), Date.now());
    if (!row || typeof enabled !== 'boolean') throw new Error('Invalid grant');
    const policy = JSON.parse(row.policy);
    if (policy.level !== 'control') throw new Error('Control permission required');
    if (Boolean(policy.media) === enabled) return;
    atomic(() => {
      db.prepare('UPDATE grants SET policy=? WHERE id=?').run(JSON.stringify({ ...policy, media: enabled }), id);
      event(row.name, enabled ? 'media_enabled' : 'media_disabled');
    });
    // Sessions snapshot their available tools. Close these sessions on a scope
    // change. The OAuth tokens, original phone selection and expiry stay intact.
    disconnect(id);
  }
  function list() {
    clean();
    const rows = db.prepare('SELECT id,origin,name,client,policy,created,expires,lastUsed FROM grants ORDER BY created DESC').all();
    const events = db.prepare('SELECT time,name,action,deviceId,success FROM events ORDER BY id DESC LIMIT 50').all();
    return { grants: rows.map(({ client, policy, ...rest }) => ({ ...rest, ...JSON.parse(policy), oauth: Boolean(client) })), events };
  }
  return {
    authorize, issue, personal, authenticate, forRefresh, rotate, revokeToken, list, clean, event, setMedia, mediaGrant,
    revoke(id) { remove(db.prepare('SELECT id,name FROM grants WHERE id=?').get(z.uuid().parse(id))); },
    retireOrigin(origin) {
      for (const row of db.prepare('SELECT id,name FROM grants WHERE origin=?').all(origin)) remove(row);
    },
  };
}
