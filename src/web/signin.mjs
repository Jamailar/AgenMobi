import { createCipheriv, createDecipheriv, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';
import { domainToASCII } from 'node:url';
import { promisify } from 'node:util';
import { generateAuthenticationOptions, generateRegistrationOptions, verifyAuthenticationResponse,
  verifyRegistrationResponse } from '@simplewebauthn/server';
import { TOTP, Secret } from 'otpauth';
import QRCode from 'qrcode';
import { z } from 'zod';
import { challenges, digest, limiter, secret } from './security-store.mjs';

const derive = promisify(scrypt);
const scryptOptions = { N: 131072, r: 8, p: 1, maxmem: 192 * 1024 * 1024 };
const cap = z.string().min(12).max(256);
const identifier = z.string().trim().min(1).max(64).regex(/^[\p{L}\p{N}_.@+-]+$/u);
const RP = origin => new URL(origin).hostname;
const applicable = origin => !isIP(RP(origin)) && (origin.startsWith('https://') || RP(origin) === 'localhost');

export function domainName(input) {
  const name = z.string().trim().max(512).parse(input);
  if (!name) return '';
  if (!/^[\p{L}\p{N}.-]+$/u.test(name)) throw new Error('Invalid domain');
  const ascii = domainToASCII(name).toLowerCase();
  if (isIP(ascii) || !ascii.includes('.') || ascii.length > 253 || ascii.endsWith('.localhost') ||
      ascii.split('.').some(label => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) throw new Error('Invalid domain');
  return ascii;
}

function seal(key, data) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(data, 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64url');
}
function unseal(key, data) {
  const buffer = Buffer.from(data, 'base64url');
  const cipher = createDecipheriv('aes-256-gcm', key, buffer.subarray(0, 12));
  cipher.setAuthTag(buffer.subarray(12, 28));
  return Buffer.concat([cipher.update(buffer.subarray(28)), cipher.final()]).toString('utf8');
}
function totp(username, encoded) {
  return new TOTP({ issuer: 'AgenMobi', label: username, digits: 6, period: 30, algorithm: 'SHA1',
    secret: encoded ? Secret.fromBase32(encoded) : new Secret({ size: 20 }) });
}
function validate(otp, code, last = -1) {
  if (typeof code !== 'string' || !/^\d{6}$/.test(code)) return;
  const timestamp = Date.now();
  const delta = otp.validate({ token: code, timestamp, window: 1 });
  if (delta === null) return;
  const counter = Math.floor(timestamp / 30000) + delta;
  if (counter > last) return counter;
}

export function createSignIn(store) {
  const { get, set } = store;
  const passwords = challenges(8);
  const registrations = challenges(16);
  const assertions = challenges();
  const bootstrap = challenges(4);
  const loginLimit = limiter(12);
  const challengeLimit = limiter(60);
  let deriving = 0;
  const keys = () => get('keys', []);
  const matches = origin => keys().filter(key => key.rp === RP(origin));
  const keyInfo = key => ({ id: key.id, transports: key.transports });
  const owner = () => {
    if (!get('owner')) set('owner', secret());
    return Buffer.from(get('owner'), 'base64url');
  };
  function loginOptions(origin) {
    return { passkey: applicable(origin) && matches(origin).length > 0, password: Boolean(get('password')) };
  }
  function settings(origin) {
    return { username: get('password')?.username ?? '', canRegister: applicable(origin),
      keys: keys().map(({ id, name, rp, created }) => ({ id, name, rp, created })) };
  }
  async function hash(password, salt) {
    if (deriving >= 2) throw new Error('Busy');
    deriving++;
    try { return await derive(password, salt, 64, scryptOptions); }
    finally { deriving--; }
  }
  async function startPassword(token, body) {
    const username = identifier.parse(body.username);
    const salt = secret();
    const verifier = (await hash(cap.parse(body.password), salt)).toString('base64url');
    const otp = totp(username);
    const seed = otp.secret.base32;
    const id = passwords.add({ username, salt, verifier, seed, session: digest(token) });
    return { id, seed, qr: await QRCode.toDataURL(otp.toString(), { margin: 2, width: 216 }) };
  }
  function finishPassword(token, body) {
    const pending = passwords.peek(body.id);
    if (!pending || pending.session !== digest(token)) return false;
    const { username, salt, verifier, seed } = pending;
    const counter = validate(totp(username, seed), body.code);
    if (counter === undefined) return false;
    passwords.take(body.id);
    set('password', { username, salt, verifier, counter, seed: seal(store.wrappingKey(), seed) });
    return true;
  }
  async function loginPassword(body) {
    if (!loginLimit() || deriving >= 2) return 429;
    const data = get('password');
    if (!data || typeof body.password !== 'string' || body.password.length > 256) return 401;
    const key = await hash(body.password, data.salt);
    const current = get('password');
    if (!current || data.salt !== current.salt || !timingSafeEqual(Buffer.from(data.verifier, 'base64url'), key) ||
        data.username !== body.username) return 401;
    const counter = validate(totp(data.username, unseal(store.wrappingKey(), data.seed)), body.code, current.counter);
    if (counter === undefined) return 401;
    set('password', { ...current, counter });
    return 200;
  }
  function setupLink(origin) {
    if (!applicable(origin) || matches(origin).length) throw new Error('Already configured');
    bootstrap.clear();
    return origin + '/#setup=' + bootstrap.add(origin);
  }
  async function register(origin, token, body) {
    if (!applicable(origin) || keys().length >= 24) throw new Error('Passkey unavailable');
    if (!token && (bootstrap.peek(body.setup) !== origin || matches(origin).length)) throw new Error('Setup link expired');
    const options = await generateRegistrationOptions({
      rpID: RP(origin), rpName: 'AgenMobi', userName: 'AgenMobi', userID: owner(),
      attestationType: 'none', authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
      excludeCredentials: matches(origin).map(keyInfo),
    });
    const id = registrations.add({ origin, challenge: options.challenge, session: token ? digest(token) : null,
      setup: token ? null : body.setup }, 120000);
    return { id, options };
  }
  async function confirm(origin, token, body, valid) {
    const item = registrations.take(body.id);
    if (!item || item.origin !== origin || item.session !== (token ? digest(token) : null)) return false;
    const result = await verifyRegistrationResponse({ response: body.credential, expectedOrigin: origin,
      expectedRPID: RP(origin), expectedChallenge: item.challenge, requireUserVerification: true });
    if (!result.verified || !result.registrationInfo || !valid()) return false;
    const { credential } = result.registrationInfo;
    if (keys().length >= 24 || keys().some(key => key.id === credential.id)) return false;
    if (!token && (matches(origin).length || bootstrap.take(item.setup) !== origin)) return false;
    const name = z.string().trim().min(1).max(60).parse(body.name || 'Passkey');
    set('keys', [...keys(), { ...credential, publicKey: Buffer.from(credential.publicKey).toString('base64url'),
      rp: RP(origin), name, created: Date.now() }]);
    return true;
  }
  async function authenticate(origin) {
    if (!loginOptions(origin).passkey || !challengeLimit()) throw new Error('Passkey unavailable');
    const options = await generateAuthenticationOptions({ rpID: RP(origin), userVerification: 'required' });
    return { id: assertions.add({ origin, challenge: options.challenge }, 120000), options };
  }
  async function verify(origin, body) {
    const item = assertions.take(body.id);
    if (!item || item.origin !== origin) return false;
    const key = matches(origin).find(key => key.id === body.credential?.id);
    if (!key) return false;
    const { verified, authenticationInfo } = await verifyAuthenticationResponse({
      response: body.credential, expectedChallenge: item.challenge, expectedOrigin: origin, expectedRPID: RP(origin),
      credential: { ...key, publicKey: Buffer.from(key.publicKey, 'base64url') }, requireUserVerification: true,
    });
    const current = keys();
    const credential = current.find(item => item.id === key.id && item.rp === key.rp);
    if (!verified || !credential || credential.counter !== key.counter || credential.publicKey !== key.publicKey) return false;
    credential.counter = authenticationInfo.newCounter;
    set('keys', current);
    return true;
  }
  function reset() { bootstrap.clear(); passwords.clear(); assertions.clear(); registrations.clear(); }
  function removeKey(id) { set('keys', keys().filter(key => key.id !== id)); }
  return { settings, options: loginOptions, setupLink, register, confirm, authenticate, verify, removeKey,
    startPassword, finishPassword, loginPassword, removePassword: () => set('password', null), reset };
}
