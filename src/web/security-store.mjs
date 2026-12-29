import { randomBytes, createHash } from 'node:crypto';
import { mkdirSync, chmodSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export const secret = () => randomBytes(32).toString('base64url');
export const digest = value => createHash('sha256').update(value).digest('hex');
export const day = 86_400_000;

// Runtime settings and credentials are deliberately separate from the portable device database.
export async function openSecurity(directory) {
  const { DatabaseSync } = await import('node:sqlite');
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  chmodSync(directory, 0o700);
  const path = join(directory, 'access.sqlite');
  const db = new DatabaseSync(path);
  chmodSync(path, 0o600);
  db.exec('PRAGMA foreign_keys=ON; PRAGMA secure_delete=ON;');
  function atomic(operation) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = operation();
      db.exec('COMMIT');
      return result;
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  }
  atomic(() => db.exec('CREATE TABLE IF NOT EXISTS settings (name TEXT PRIMARY KEY, data TEXT NOT NULL)'));
  function get(name, fallback = null) {
    const row = db.prepare('SELECT data FROM settings WHERE name=?').get(name);
    return row ? JSON.parse(row.data) : fallback;
  }
  function set(name, value) {
    db.prepare('INSERT INTO settings VALUES (?,?) ON CONFLICT(name) DO UPDATE SET data=excluded.data')
      .run(name, JSON.stringify(value));
  }
  function wrappingKey() {
    const file = join(directory, 'mfa.key');
    if (!get('password')) {
      try { writeFileSync(file, randomBytes(32), { flag: 'wx', mode: 0o600 }); }
      catch (error) { if (error.code !== 'EEXIST') throw error; }
    }
    return readFileSync(file);
  }
  return { db, get, set, atomic, wrappingKey, close: () => db.close() };
}

// Expiring, one-use challenges. Never drop a live challenge to admit a new request.
export function challenges(maximum = 128) {
  const pending = new Map();
  function peek(id) {
    const item = pending.get(id);
    return item && item.until > Date.now() ? item.data : undefined;
  }
  return {
    add(data, ttl = 300_000) {
      for (const [id, item] of pending) if (item.until <= Date.now()) pending.delete(id);
      if (pending.size >= maximum) throw new Error('Too many pending requests');
      const id = secret();
      pending.set(id, { data, until: Date.now() + ttl });
      return id;
    },
    peek,
    take(id) { const data = peek(id); pending.delete(id); return data; },
    clear() { pending.clear(); },
  };
}

export function limiter(maximum, interval = 60_000) {
  let attempts = [];
  return () => {
    const now = Date.now();
    attempts = attempts.filter(time => time > now - interval);
    if (attempts.length >= maximum) return false;
    attempts.push(now);
    return true;
  };
}
