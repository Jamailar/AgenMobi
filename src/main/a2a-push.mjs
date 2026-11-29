import { randomUUID } from 'node:crypto';
import { lookup } from 'node:dns';
import { isIP } from 'node:net';
import http from 'node:http';
import https from 'node:https';
import { StreamResponse } from '@a2a-js/sdk';

const invalid = message => Object.assign(new Error(message), { code: 'INVALID_ARGUMENT' });
const missing = () => Object.assign(new Error('A2A task or push configuration not found'), { code: 'TASK_NOT_FOUND' });
const configs = state => state.a2aPushConfigs ?? [];
const queued = state => state.a2aPushEvents ?? [];
const taskFor = (state, id) => state.a2aTasks?.find(task => task.id === id);
const matches = (task, run) => run && (task.runId === run.id || (task.requestId && task.requestId === run.requestId));

function publicAddress(address) {
  if (isIP(address) === 6) return /^[23]/i.test(address) && !/^2001:db8:/i.test(address);
  if (isIP(address) !== 4) return false;
  const [a, b, c] = address.split('.').map(Number);
  return !(a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) || (a === 192 && (b === 168 || b === 0 || (b === 88 && c === 99))) ||
    (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) || (a === 203 && b === 0 && c === 113));
}

function validateUrl(value, allowedOrigins) {
  let url;
  try { url = new URL(value); } catch { throw invalid('Push URL must be an absolute HTTPS URL'); }
  if (url.username || url.password || url.hash) throw invalid('Push URL cannot contain credentials or a fragment');
  const allowed = allowedOrigins.has(url.origin);
  if (!['https:', ...(allowed ? ['http:'] : [])].includes(url.protocol)) throw invalid('Push URL must use HTTPS');
  const hostname = url.hostname.replace(/^\[|\]$/g, '');
  if (!allowed && (hostname === 'localhost' || hostname.endsWith('.localhost') || (isIP(hostname) && !publicAddress(hostname)))) {
    throw invalid('Push URL must use a public address or an explicitly allowed origin');
  }
  return url;
}

// Resolve and pin an approved address in the actual connection, including retries.
// A separate DNS preflight followed by fetch would permit DNS rebinding.
function postWebhook(url, options, allowedOrigins) {
  return new Promise((resolve, reject) => {
    const target = validateUrl(url, allowedOrigins);
    const allowed = allowedOrigins.has(target.origin);
    const request = (target.protocol === 'https:' ? https : http).request(target, {
      method: 'POST', headers: options.headers, signal: options.signal,
      lookup(hostname, lookupOptions, callback) {
        lookup(hostname, { all: true, verbatim: true }, (error, addresses) => {
          if (error) return callback(error);
          if (!addresses.length || (!allowed && addresses.some(item => !publicAddress(item.address)))) {
            return callback(invalid('Push hostname resolved to a non-public address'));
          }
          if (lookupOptions.all) callback(null, addresses);
          else callback(null, addresses[0].address, addresses[0].family);
        });
      },
    }, response => {
      // Only acknowledgement status matters; do not retain a streaming response body.
      response.destroy();
      resolve({ ok: response.statusCode >= 200 && response.statusCode < 300, status: response.statusCode });
    });
    request.on('error', reject);
    request.end(options.body);
  });
}

/** A2A 1.0 StreamResponse webhooks backed by the existing durable workflow log.
 * The API layer checks task ownership before CRUD. Secrets stay in the 0600 store;
 * workflowEvents.events() never exposes push configuration or authentication.
 */
export function createA2aPushNotifications({ store, workflowEvents, projectTask, fetchImpl,
  allowedOrigins = [], now = Date.now, timeoutMs = 10_000, retryBaseMs = 1000, retryMaxMs = 300_000 } = {}) {
  const origins = new Set(allowedOrigins.map(value => new URL(value).origin));
  const send = fetchImpl ?? ((url, options) => postWebhook(url, options, origins));
  let running = false;
  let draining;
  let timer;
  let requested = false;
  let active;
  let unsubscribe;

  function payload(task, run) {
    return StreamResponse.toJSON({ payload: { $case: 'task', value: projectTask(task, run) } });
  }
  function add(draft, config, body, sourceEventId) {
    draft.a2aPushEvents ??= [];
    draft.a2aPushEvents.push({ id: randomUUID(), configId: config.id, taskId: config.taskId,
      payload: body, ...(sourceEventId ? { sourceEventId } : {}),
      delivery: { status: 'pending', attempts: 0, nextAttemptAt: new Date(now()).toISOString() } });
  }
  function normalize(input) {
    if (!input || typeof input.taskId !== 'string' || !input.taskId) throw invalid('taskId is required');
    if (typeof input.url !== 'string' || input.url.length > 4096) throw invalid('Push URL is required');
    const url = validateUrl(input.url, origins).href;
    // Proto3 SDKs represent omitted scalar fields as empty strings / zero.
    if (input.id != null && (typeof input.id !== 'string' || input.id.length > 200)) throw invalid('Invalid push configuration id');
    if (input.token != null && (typeof input.token !== 'string' || /[^\x20-\x7e]/.test(input.token) || input.token.length > 4096)) throw invalid('Invalid push token');
    let authentication;
    if (input.authentication) {
      const { scheme, credentials } = input.authentication;
      if (typeof scheme !== 'string' || !['bearer', 'basic'].includes(scheme.toLowerCase())) throw invalid('Push authentication supports Bearer and Basic');
      if (typeof credentials !== 'string' || !credentials || /[^\x20-\x7e]/.test(credentials) || credentials.length > 8192) throw invalid('Push authentication credentials are required');
      authentication = { scheme, credentials };
    }
    return { id: input.id || randomUUID(), taskId: input.taskId, url,
      ...(input.token ? { token: input.token } : {}), ...(authentication ? { authentication } : {}) };
  }
  function expose(config) {
    const { cursor: _cursor, token: _token, authentication, ...result } = config;
    if (authentication) result.authentication = { scheme: authentication.scheme };
    return structuredClone(result);
  }
  async function create(input) {
    const config = normalize(input);
    const result = await store.update(draft => {
      const task = taskFor(draft, config.taskId);
      if (!task) throw missing();
      draft.a2aPushConfigs ??= [];
      if (configs(draft).some(item => item.taskId === config.taskId && item.id === config.id)) throw invalid('Push configuration id already exists for this task');
      // Current snapshot covers history before creation, even when completion raced registration.
      const run = draft.deviceAgentRuns?.find(item => matches(task, item));
      const cursor = (draft.workflowEvents ?? []).length;
      draft.a2aPushConfigs.push({ ...config, cursor });
      add(draft, config, payload(task, run));
      return expose(config);
    });
    void kick();
    return result;
  }
  function get({ taskId, id }) {
    const config = configs(store.read()).find(item => item.taskId === taskId && item.id === id);
    if (!config) throw missing();
    return expose(config);
  }
  function list({ taskId, pageSize = 50, pageToken = '' }) {
    if (!taskFor(store.read(), taskId)) throw missing();
    if (pageSize === 0) pageSize = 50;
    if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) throw invalid('pageSize must be between 1 and 100');
    const all = configs(store.read()).filter(item => item.taskId === taskId);
    const offset = pageToken ? all.findIndex(item => item.id === pageToken) + 1 : 0;
    if (pageToken && !offset) throw invalid('Invalid page token');
    const page = all.slice(offset, offset + pageSize);
    return { configs: page.map(expose), nextPageToken: offset + page.length < all.length ? page.at(-1).id : '' };
  }
  async function remove({ taskId, id }) {
    if (!taskFor(store.read(), taskId)) throw missing();
    await store.update(draft => {
      draft.a2aPushConfigs = configs(draft).filter(item => item.taskId !== taskId || item.id !== id);
      draft.a2aPushEvents = queued(draft).filter(item => item.taskId !== taskId || item.configId !== id);
    });
    if (active?.configId === id && active?.taskId === taskId) active.controller.abort();
    return {};
  }
  function appendEvents(draft) {
    const events = draft.workflowEvents ?? [];
    for (const config of configs(draft)) {
      const task = taskFor(draft, config.taskId);
      if (!task) continue;
      for (const event of events.slice(config.cursor)) {
        if (matches(task, event.run)) add(draft, config, payload(task, { ...event.run, updatedAt: event.createdAt }), event.eventId);
      }
      // Advance with the outbox insert atomically. Restart cannot skip or duplicate inserts.
      config.cursor = events.length;
    }
  }
  async function materialize() {
    const state = store.read();
    if (!configs(state).some(config => config.cursor < (state.workflowEvents ?? []).length)) return;
    await store.update(appendEvents);
  }
  // API-level failures can happen before a device run exists and therefore have no
  // workflow event. Persist their final snapshot through the same delivery queue.
  function enqueueTask(draft, taskId) {
    const task = taskFor(draft, taskId);
    if (!task) throw missing();
    appendEvents(draft);
    const run = draft.deviceAgentRuns?.find(item => matches(task, item));
    for (const config of configs(draft).filter(item => item.taskId === taskId)) add(draft, config, payload(task, run));
  }
  async function notify(taskId) {
    await store.update(draft => enqueueTask(draft, taskId));
    void kick();
  }
  function heads() {
    const result = new Map();
    for (const entry of queued(store.read())) {
      const key = JSON.stringify([entry.taskId, entry.configId]);
      if (entry.delivery.status === 'pending' && !result.has(key)) result.set(key, entry);
    }
    return [...result.values()];
  }
  async function deliver(entry) {
    const config = configs(store.read()).find(item => item.id === entry.configId && item.taskId === entry.taskId);
    if (!config) return;
    const controller = new AbortController();
    active = { configId: config.id, taskId: config.taskId, controller };
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    let error;
    try {
      const headers = { 'content-type': 'application/a2a+json', 'x-agenmobi-event-id': entry.id };
      if (config.authentication) headers.authorization = `${config.authentication.scheme} ${config.authentication.credentials}`;
      if (config.token) headers['x-a2a-notification-token'] = config.token;
      const response = await send(config.url, { method: 'POST', redirect: 'manual', headers,
        body: JSON.stringify(entry.payload), signal: controller.signal });
      if (!response.ok) error = `HTTP ${response.status}`;
      await response.body?.cancel?.();
    } catch { error = 'Push endpoint unavailable or request interrupted'; }
    finally { clearTimeout(timeout); active = undefined; }
    await store.update(draft => {
      const current = queued(draft).find(item => item.id === entry.id);
      if (!current) return;
      const attempts = current.delivery.attempts + 1;
      const at = new Date(now()).toISOString();
      current.delivery = error
        ? { status: 'pending', attempts, lastAttemptAt: at, lastError: error,
          nextAttemptAt: new Date(now() + Math.min(retryMaxMs, retryBaseMs * 2 ** Math.min(attempts - 1, 20))).toISOString() }
        : { status: 'delivered', attempts, deliveredAt: at };
    });
  }
  function schedule(delay) {
    clearTimeout(timer);
    if (!running) return;
    timer = setTimeout(() => void kick(), Math.max(1, delay));
    timer.unref?.();
  }
  function kick() {
    if (!running) return Promise.resolve();
    requested = true;
    if (draining) return draining;
    clearTimeout(timer);
    draining = Promise.resolve().then(async () => {
      try {
        do {
          requested = false;
          await materialize();
          while (running) {
            const entry = heads().find(item => Date.parse(item.delivery.nextAttemptAt) <= now());
            if (!entry) break;
            await deliver(entry);
          }
        } while (running && requested);
        const pending = heads();
        if (pending.length) schedule(Math.min(...pending.map(item => Date.parse(item.delivery.nextAttemptAt))) - now());
      } catch { schedule(retryBaseMs); }
      finally { draining = undefined; }
    });
    return draining;
  }
  function start() {
    running = true;
    unsubscribe ??= workflowEvents?.subscribe(kick);
    return kick();
  }
  async function stop() {
    running = false;
    clearTimeout(timer);
    unsubscribe?.();
    unsubscribe = undefined;
    active?.controller.abort();
    await draining;
  }
  return { create, get, list, delete: remove, enqueueTask, notify, start, stop, kick };
}
