import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHmac } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { openStore } from '../src/main/store.mjs';
import { createWorkflowEventDelivery } from '../src/main/workflow-events.mjs';

test('a committed callback survives restart, retries non-2xx and delivers signed events in run order', async t => {
  const root = await mkdtemp(join(tmpdir(), 'agenmobi-events-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = join(root, 'state.json');
  let store = await openStore(path);
  const received = [];
  const server = http.createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += chunk;
    received.push({ body, headers: request.headers });
    response.writeHead(received.length === 1 ? 503 : 204);
    response.end();
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const callbackUrl = `http://127.0.0.1:${server.address().port}/hook`;
  let delivery = createWorkflowEventDelivery({ store });
  const run = { id: 'run-1', status: 'blocked', callbackUrl, confirmation: { id: 'question-1', kind: 'question' } };
  await store.update(draft => {
    draft.deviceAgentRuns = [run];
    delivery.enqueue(draft, run, 'run.needs_input');
    delivery.enqueue(draft, { ...run, status: 'succeeded', confirmation: undefined }, 'run.finished');
  });
  assert.equal(received.length, 0, 'committing an event never sends before the transaction completes');
  store = await openStore(path);
  delivery = createWorkflowEventDelivery({ store, retryBaseMs: 60_000, signingKey: 'test-only-secret' });
  await delivery.start();
  assert.equal(received.length, 1);
  assert.equal(delivery.events(run.id)[0].delivery.status, 'pending');
  assert.equal(delivery.events(run.id)[0].delivery.lastError, 'HTTP 503');
  await delivery.stop();

  // Model an app restart after the retry deadline without slowing the test.
  await store.update(draft => { draft.workflowEvents[0].delivery.nextAttemptAt = new Date(0).toISOString(); });
  store = await openStore(path);
  delivery = createWorkflowEventDelivery({ store, signingKey: 'test-only-secret' });
  t.after(() => delivery.stop());
  await delivery.start();
  assert.equal(received.length, 3);
  const payloads = received.map(item => JSON.parse(item.body));
  assert.deepEqual(payloads.map(item => item.seq), [1, 1, 2]);
  assert.equal(payloads[0].eventId, payloads[1].eventId);
  assert.deepEqual(payloads.map(item => item.event), ['run.needs_input', 'run.needs_input', 'run.finished']);
  assert.equal(payloads[1].run.confirmation.kind, 'question');
  assert.ok(!('callbackUrl' in payloads[1].run));
  for (const { body, headers } of received) {
    assert.equal(headers['x-agenmobi-signature'], 'v1=' + createHmac('sha256', 'test-only-secret')
      .update(`${headers['x-agenmobi-timestamp']}.${body}`).digest('hex'));
    assert.equal(headers['x-agenmobi-event-id'], JSON.parse(body).eventId);
  }
  assert.deepEqual(delivery.events(run.id).map(item => [item.delivery.status, item.delivery.attempts]), [['delivered', 2], ['delivered', 1]]);
  assert.ok(!JSON.stringify(store.read()).includes('test-only-secret'));
  const copy = delivery.events(run.id);
  copy[0].run.status = 'changed';
  assert.equal(delivery.events(run.id)[0].run.status, 'blocked');
});

test('idle delivery wakes for a new committed event and keeps events without a callback inspectable', async t => {
  const root = await mkdtemp(join(tmpdir(), 'agenmobi-events-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = await openStore(join(root, 'state.json'));
  const received = [];
  const delivery = createWorkflowEventDelivery({ store, fetchImpl: async (_url, options) => {
    received.push(JSON.parse(options.body));
    return { ok: true, status: 204 };
  } });
  t.after(() => delivery.stop());
  await delivery.start();
  await store.update(draft => {
    delivery.enqueue(draft, { id: 'a', status: 'blocked' }, 'run.needs_input');
    delivery.enqueue(draft, { id: 'b', status: 'succeeded', callbackUrl: 'http://127.0.0.1/hook' }, 'run.finished');
  });
  await delivery.kick();
  assert.equal(received.length, 1);
  assert.equal(delivery.events('a')[0].delivery.status, 'skipped');
  assert.equal(delivery.events('b')[0].delivery.status, 'delivered');
});
