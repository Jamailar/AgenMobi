import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Task, StreamResponse, TaskPushNotificationConfig, ListTaskPushNotificationConfigsRequest } from '@a2a-js/sdk';
import { openStore } from '../src/main/store.mjs';
import { createWorkflowEventDelivery } from '../src/main/workflow-events.mjs';
import { createA2aPushNotifications } from '../src/main/a2a-push.mjs';

const projectTask = (record, run) => Task.fromJSON({ id: record.id, contextId: record.contextId,
  status: { state: record.error ? 'TASK_STATE_FAILED' : !run ? 'TASK_STATE_SUBMITTED' : run.status === 'blocked' ? 'TASK_STATE_INPUT_REQUIRED' : 'TASK_STATE_COMPLETED' },
  metadata: { ...(run?.confirmation ? { confirmation: run.confirmation } : {}) } });
async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'agenmobi-a2a-push-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = join(root, 'state.json');
  const store = await openStore(path);
  await store.update(draft => { draft.a2aTasks = [{ id: 'task-1', contextId: 'context-1', requestId: 'request-1', messages: [] }]; });
  return { store, path };
}

test('A2A push preserves dispatch origin, input and completion across restart using standard authenticated payloads', async t => {
  let { store, path } = await fixture(t);
  const received = [];
  let rejectNext = true;
  const server = http.createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += chunk;
    received.push({ headers: request.headers, body: JSON.parse(body) });
    response.writeHead(rejectNext ? 503 : 204);
    rejectNext = false;
    response.end();
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const origin = `http://127.0.0.1:${server.address().port}`;
  let events = createWorkflowEventDelivery({ store });
  let push = createA2aPushNotifications({ store, workflowEvents: events, projectTask, allowedOrigins: [origin], retryBaseMs: 60_000 });
  const config = await push.create({ taskId: 'task-1', url: `${origin}/originating-client`, token: 'task-secret',
    authentication: { scheme: 'Bearer', credentials: 'client-token' } });
  assert.ok(!JSON.stringify(config).includes('client-token'));
  assert.equal(config.token, undefined);
  // An early event is joined by requestId even before the service can save runId.
  await store.update(draft => {
    const run = { id: 'run-1', requestId: 'request-1', status: 'blocked', confirmation: { id: 'question-1', kind: 'question' } };
    draft.deviceAgentRuns = [run];
    events.enqueue(draft, run, 'run.needs_input');
  });
  assert.equal(received.length, 0);
  await push.start();
  assert.equal(received.length, 1);
  assert.equal(store.read().a2aPushEvents.length, 2);
  assert.equal(store.read().a2aPushEvents[0].delivery.lastError, 'HTTP 503');
  await push.stop();
  // The task finishes while delivery is stopped. Restart must consume the durable log.
  await store.update(draft => {
    draft.a2aPushEvents[0].delivery.nextAttemptAt = new Date(0).toISOString();
    const run = { ...draft.deviceAgentRuns[0], status: 'succeeded', confirmation: undefined };
    draft.deviceAgentRuns = [run];
    draft.a2aTasks[0].runId = run.id;
    events.enqueue(draft, run, 'run.finished');
  });
  store = await openStore(path);
  events = createWorkflowEventDelivery({ store });
  push = createA2aPushNotifications({ store, workflowEvents: events, projectTask, allowedOrigins: [origin] });
  t.after(() => push.stop());
  await push.start();
  assert.equal(received.length, 4);
  assert.equal(received[0].headers['x-agenmobi-event-id'], received[1].headers['x-agenmobi-event-id']);
  assert.deepEqual(received.map(item => item.body.task.status.state), ['TASK_STATE_SUBMITTED', 'TASK_STATE_SUBMITTED', 'TASK_STATE_INPUT_REQUIRED', 'TASK_STATE_COMPLETED']);
  assert.equal(received[2].body.task.metadata.confirmation.id, 'question-1');
  for (const { headers, body } of received) {
    assert.equal(headers['content-type'], 'application/a2a+json');
    assert.equal(headers.authorization, 'Bearer client-token');
    assert.equal(headers['x-a2a-notification-token'], 'task-secret');
    assert.deepEqual(Object.keys(body), ['task']);
    assert.equal(StreamResponse.fromJSON(body).payload.value.id, 'task-1');
    assert.ok(!JSON.stringify(body).includes('client-token'));
  }
  assert.equal(push.get({ taskId: 'task-1', id: config.id }).url, `${origin}/originating-client`);
  assert.deepEqual(push.get({ taskId: 'task-1', id: config.id }).authentication, { scheme: 'Bearer' });
  assert.ok(!JSON.stringify(push.list({ taskId: 'task-1' })).includes('task-secret'));
  assert.ok(!JSON.stringify(events.events('run-1')).includes('client-token'));
  assert.deepEqual(store.read().a2aPushEvents.map(item => item.delivery.status), ['delivered', 'delivered', 'delivered']);
});

test('committed workflow events wake push delivery and deletion prevents further delivery', async t => {
  const { store } = await fixture(t);
  const events = createWorkflowEventDelivery({ store });
  const received = [];
  const push = createA2aPushNotifications({ store, workflowEvents: events, projectTask,
    fetchImpl: async (_url, options) => { received.push(JSON.parse(options.body)); return { ok: true }; } });
  t.after(() => push.stop());
  await push.create({ id: 'first', taskId: 'task-1', url: 'https://receiver.example/hook' });
  await push.create({ id: 'second', taskId: 'task-1', url: 'https://receiver.example/hook-2' });
  assert.equal(push.list({ taskId: 'task-1', pageSize: 1 }).nextPageToken, 'first');
  assert.equal(push.list({ taskId: 'task-1', pageSize: 1, pageToken: 'first' }).configs[0].id, 'second');
  await push.start();
  assert.equal(received.length, 2);
  await push.delete({ taskId: 'task-1', id: 'first' });
  await push.delete({ taskId: 'task-1', id: 'first' });
  await store.update(draft => events.enqueue(draft, { id: 'run-1', requestId: 'request-1', status: 'succeeded' }, 'run.finished'));
  await events.kick();
  await push.kick();
  assert.equal(received.length, 3);
  assert.equal(received[2].task.status.state, 'TASK_STATE_COMPLETED');
  assert.throws(() => push.get({ taskId: 'other-task', id: 'second' }), { code: 'TASK_NOT_FOUND' });
});

test('push validates destinations and authentication without leaking credentials into errors', async t => {
  const { store } = await fixture(t);
  const push = createA2aPushNotifications({ store, projectTask });
  for (const url of ['http://receiver.example/hook', 'https://127.0.0.1/hook', 'https://[::1]/hook', 'https://169.254.169.254/meta', 'https://user:secret@example.com/hook']) {
    await assert.rejects(push.create({ taskId: 'task-1', url }), { code: 'INVALID_ARGUMENT' });
  }
  for (const authentication of [{ scheme: 'Digest', credentials: 'secret' }, { scheme: 'Bearer', credentials: 'secret\r\nheader' }]) {
    await assert.rejects(push.create({ taskId: 'task-1', url: 'https://receiver.example/hook', authentication }), error => error.code === 'INVALID_ARGUMENT' && !error.message.includes('secret'));
  }
  assert.equal(store.read().a2aPushConfigs, undefined);
  const created = await push.create(TaskPushNotificationConfig.fromJSON({ taskId: 'task-1', url: 'https://receiver.example/hook' }));
  assert.ok(created.id);
  assert.equal(push.list(ListTaskPushNotificationConfigsRequest.fromJSON({ taskId: 'task-1' })).configs.length, 1);
});

test('a failure before a device run exists is durably delivered to its original callback', async t => {
  const { store } = await fixture(t);
  const received = [];
  const push = createA2aPushNotifications({ store, projectTask,
    fetchImpl: async (_url, options) => { received.push(JSON.parse(options.body)); return { ok: true }; } });
  t.after(() => push.stop());
  await push.create({ taskId: 'task-1', url: 'https://receiver.example/hook' });
  await store.update(draft => {
    draft.a2aTasks[0].error = 'Device unavailable';
    push.enqueueTask(draft, 'task-1');
  });
  assert.equal(received.length, 0);
  await push.start();
  assert.deepEqual(received.map(item => item.task.status.state), ['TASK_STATE_SUBMITTED', 'TASK_STATE_FAILED']);
});

test('configuration ids are task-scoped, with independent delivery order and deletion', async t => {
  const { store } = await fixture(t);
  await store.update(draft => draft.a2aTasks.push({ id: 'task-2', contextId: 'context-2', requestId: 'request-2', messages: [] }));
  const events = createWorkflowEventDelivery({ store });
  const received = [];
  const push = createA2aPushNotifications({ store, workflowEvents: events, projectTask, retryBaseMs: 60_000,
    fetchImpl: async (url, options) => {
      const task = JSON.parse(options.body).task;
      received.push({ url, id: task.id, state: task.status.state });
      return { ok: task.id !== 'task-1', status: task.id === 'task-1' ? 503 : 204 };
    } });
  t.after(() => push.stop());
  for (const taskId of ['task-1', 'task-2']) {
    await push.create({ id: 'default', taskId, url: `https://receiver.example/${taskId}` });
  }
  await assert.rejects(push.create({ id: 'default', taskId: 'task-1', url: 'https://receiver.example/duplicate' }), { code: 'INVALID_ARGUMENT' });
  await store.update(draft => {
    for (const suffix of ['1', '2']) events.enqueue(draft, { id: `run-${suffix}`, requestId: `request-${suffix}`, status: 'blocked' }, 'run.needs_input');
  });
  await push.start();
  assert.deepEqual(received.map(({ id, state }) => [id, state]), [
    ['task-1', 'TASK_STATE_SUBMITTED'], ['task-2', 'TASK_STATE_SUBMITTED'], ['task-2', 'TASK_STATE_INPUT_REQUIRED'],
  ], 'one task retry must not block another task using the same configuration id');
  assert.deepEqual(store.read().a2aPushEvents.filter(item => item.taskId === 'task-1').map(item => item.delivery.attempts), [1, 0]);
  await push.delete({ taskId: 'task-1', id: 'default' });
  assert.equal(push.get({ taskId: 'task-2', id: 'default' }).url, 'https://receiver.example/task-2');
  await store.update(draft => {
    for (const suffix of ['1', '2']) events.enqueue(draft, { id: `run-${suffix}`, requestId: `request-${suffix}`, status: 'succeeded' }, 'run.finished');
  });
  await push.kick();
  assert.deepEqual(received.filter(item => item.id === 'task-2').map(item => item.state), [
    'TASK_STATE_SUBMITTED', 'TASK_STATE_INPUT_REQUIRED', 'TASK_STATE_COMPLETED',
  ]);
  assert.equal(received.filter(item => item.id === 'task-1').length, 1);
  assert.ok(received.every(item => item.url === `https://receiver.example/${item.id}`));
  assert.ok(store.read().a2aPushEvents.every(item => item.taskId === 'task-2'));
});
