import { createHmac, randomUUID } from 'node:crypto';

/** Durable, at-least-once delivery. Enqueue in the same store transaction as the run transition. */
export function createWorkflowEventDelivery({ store, fetchImpl = globalThis.fetch, now = Date.now,
  retryBaseMs = 1000, retryMaxMs = 5 * 60_000, timeoutMs = 10_000, signingKey } = {}) {
  let running = false;
  let timer;
  let draining;
  let controller;
  let requested = false;
  const listeners = new Set();
  const records = () => store.read().workflowEvents ?? [];

  function enqueue(draft, run, event) {
    draft.workflowEvents ??= [];
    draft.workflowEventSequences ??= {};
    const seq = (draft.workflowEventSequences[run.id] ?? 0) + 1;
    draft.workflowEventSequences[run.id] = seq;
    // Callers pass the public run summary plus callbackUrl; never persist runtime handles.
    const { callbackUrl, ...summary } = run;
    const createdAt = new Date(now()).toISOString();
    const entry = { eventId: randomUUID(), seq, createdAt, event, run: structuredClone(summary),
      ...(callbackUrl ? { callbackUrl } : {}),
      delivery: { status: callbackUrl ? 'pending' : 'skipped', attempts: 0, nextAttemptAt: createdAt } };
    draft.workflowEvents.push(entry);
    return entry.eventId;
  }

  const publicEvent = ({ callbackUrl: _url, ...event }) => structuredClone(event);
  const events = runId => records().filter(event => event.run.id === runId).map(publicEvent);

  function pendingHeads() {
    const heads = new Map();
    for (const event of records()) {
      if (event.delivery.status !== 'pending' || !event.callbackUrl) continue;
      const previous = heads.get(event.run.id);
      if (!previous || previous.seq > event.seq) heads.set(event.run.id, event);
    }
    return [...heads.values()];
  }

  function schedule(delay) {
    clearTimeout(timer);
    if (!running) return;
    timer = setTimeout(() => { void kick(); }, Math.max(1, delay));
    timer.unref?.();
  }

  async function deliver(entry) {
    const { eventId, seq, createdAt, event, run } = entry;
    controller = new AbortController();
    const timeout = setTimeout(() => controller?.abort(new Error('通知投递超时')), timeoutMs);
    let error;
    try {
      const body = JSON.stringify({ event, run, eventId, seq, createdAt });
      const timestamp = String(Math.floor(now() / 1000));
      const headers = { 'content-type': 'application/json', 'x-agenmobi-event-id': eventId };
      if (signingKey) {
        headers['x-agenmobi-timestamp'] = timestamp;
        headers['x-agenmobi-signature'] = `v1=${createHmac('sha256', signingKey).update(`${timestamp}.${body}`).digest('hex')}`;
      }
      const response = await fetchImpl(entry.callbackUrl, { method: 'POST', redirect: 'manual',
        headers, body, signal: controller.signal });
      if (!response.ok) error = `HTTP ${response.status}`;
      // A callback response has no application data; release its body without buffering it.
      await response.body?.cancel?.();
    } catch (failure) { error = failure?.name === 'AbortError' ? '通知投递已中断或超时' : '通知地址暂时无法连接'; }
    finally { clearTimeout(timeout); controller = undefined; }
    await store.update(draft => {
      const current = draft.workflowEvents?.find(item => item.eventId === eventId);
      if (!current || current.delivery.status !== 'pending') return;
      const attempts = current.delivery.attempts + 1;
      const at = new Date(now()).toISOString();
      current.delivery = error
        ? { status: 'pending', attempts, lastAttemptAt: at, lastError: error,
          nextAttemptAt: new Date(now() + Math.min(retryMaxMs, retryBaseMs * 2 ** Math.min(attempts - 1, 20))).toISOString() }
        : { status: 'delivered', attempts, lastAttemptAt: at, deliveredAt: at };
    });
  }

  function kick() {
    // Wake consumers only after the caller has committed its transaction. Consumers
    // read the durable log, so a missed wakeup during restart cannot lose an event.
    for (const listener of listeners) {
      try { Promise.resolve(listener()).catch(() => {}); } catch { /* Durable consumers retry. */ }
    }
    if (!running) return Promise.resolve();
    requested = true;
    if (draining) return draining;
    clearTimeout(timer);
    draining = Promise.resolve().then(async () => {
      try {
        do {
          requested = false;
          while (running) {
            const entry = pendingHeads().find(item => Date.parse(item.delivery.nextAttemptAt) <= now());
            if (!entry) break;
            await deliver(entry);
          }
        } while (running && requested);
        const pending = pendingHeads();
        if (pending.length) schedule(Math.min(...pending.map(item => Date.parse(item.delivery.nextAttemptAt))) - now());
      } catch {
        // The disk write may fail after the receiver accepted. Keep the durable entry and retry
        // with the same eventId so receivers can deduplicate, including after an app restart.
        schedule(retryBaseMs);
      } finally { draining = undefined; }
    });
    return draining;
  }

  function start() { running = true; return kick(); }
  async function stop() { running = false; clearTimeout(timer); controller?.abort(); await draining; }
  function subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); }
  return { enqueue, events, kick, start, stop, subscribe };
}
