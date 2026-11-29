import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { AgentCard, Role, Task, TaskState } from '@a2a-js/sdk';
import { createA2aAgent, projectA2aTask } from '../src/main/a2a-agent.mjs';

function fixture() {
  let data = {};
  const runs = new Map();
  const calls = { run: [], respond: [], cancel: [] };
  const store = { read: () => structuredClone(data), update: async fn => { const draft = structuredClone(data); fn(draft); data = draft; } };
  const interactionId = randomUUID();
  const agent = createA2aAgent({ store, pollMs: 5, handlers: {
    run: async args => { calls.run.push(args); const id = randomUUID(); runs.set(id, { id, status: 'blocked',
      confirmation: { id: interactionId, kind: 'question', summary: '请说明实际视频内容', revision: 1 }, message: '等待回答' }); return { runs: [{ runId: id }] }; },
    get: async id => { if (!runs.has(id)) throw Object.assign(new Error('not found'), { code: 'NOT_FOUND' }); return structuredClone(runs.get(id)); },
    respond: async args => { calls.respond.push(args); const run = runs.get(args.runId);
      if (args.interactionId !== interactionId || args.revision !== 1) throw Object.assign(new Error('stale'), { code: 'INTERACTION_STALE' });
      run.status = 'succeeded'; delete run.confirmation; run.result = { operation: 'xhs_prepare_video', published: false, content: { title: '测试' } }; },
    cancel: async id => { calls.cancel.push(id); runs.get(id).status = 'cancelled'; delete runs.get(id).confirmation; },
  } });
  const rpc = (method, params, headers) => agent.handle({ jsonrpc: '2.0', id: 1, method, params }, headers);
  const initial = (id = randomUUID()) => ({ message: { messageId: id, role: 'ROLE_USER', parts: [
    { data: { skillId: 'xhs_prepare_video', deviceId: 'phone-1', accountId: 'account-1' } },
    { raw: Buffer.from('test-video').toString('base64'), filename: 'video.mp4', mediaType: 'video/mp4' },
  ] } });
  return { agent, rpc, initial, calls, runs, store, interactionId };
}

function publication(initial, messageId = randomUUID()) {
  const input = initial(messageId);
  input.message.parts[0].data = { skillId: 'xhs_publish_video', publicationId: 'editorial-42', workflowId: 'saved-workflow',
    deviceId: 'phone-1', accountId: 'account-1', xhsAccountId: 'target.XHS-1', title: '最终标题', body: '第一段\n第二段',
    contentSource: '符合无需声明条件' };
  return input;
}

test('publish order dispatches exact bindings once across new messages and recovers a committed run after restart', async () => {
  const { initial, store, runs } = fixture();
  const args = [];
  const handlers = { get: id => runs.get(id), publishVideo: async order => {
    args.push(order);
    const run = { id: randomUUID(), status: 'succeeded', result: { operation: 'xhs_publish_video', stage: 'under_review', published: false } };
    runs.set(run.id, run);
    await store.update(draft => { draft.videoTaskRequests = { [order.requestId]: { runId: run.id } }; });
    return { runs: [{ runId: run.id }] };
  } };
  const first = createA2aAgent({ handlers, store });
  assert.deepEqual(first.card.skills.map(item => item.id), ['xhs_prepare_video', 'xhs_publish_video', 'xhs_publish_images', 'agent_chat']);
  const send = (agent, params) => agent.handle({ jsonrpc: '2.0', id: 1, method: 'SendMessage', params });
  const original = publication(initial);
  const alias = publication(initial);
  alias.message.parts.push({ text: '查询相同派单的回执' });
  const [a, b, c] = await Promise.all([send(first, original), send(first, original), send(first, alias)]);
  assert.equal(a.error, undefined);
  const task = a.result.task;
  assert.equal(task.status.state, 'TASK_STATE_COMPLETED');
  assert.equal(task.status.message.parts[1].data.stage, 'under_review');
  assert.equal(task.artifacts[0].parts[0].data.published, false);
  assert.equal(task.metadata.publicationId, 'editorial-42');
  assert.equal(b.result.task.id, task.id);
  assert.equal(c.result.task.id, task.id);
  assert.equal(args.length, 1);
  const reply = { message: { role: 'ROLE_USER', messageId: randomUUID(), taskId: task.id, contextId: task.contextId,
    parts: [{ data: { resume: true } }] } };
  assert.equal((await send(first, reply)).error.code, -32004);
  const order = args[0];
  assert.deepEqual(order, { workflow: 'saved-workflow', requestId: store.read().a2aTasks[0].requestId, publicationId: 'editorial-42',
    xhsAccountId: 'target.XHS-1', deviceIds: ['phone-1'], accountIds: ['account-1'], files: [],
    variables: { 标题: '最终标题', 正文: '第一段\n第二段', 内容来源: '符合无需声明条件' }, attachments: [{ name: 'video.mp4', base64: original.message.parts[1].raw }] });
  const reuseAlias = structuredClone(alias); reuseAlias.message.parts[0].data.body = '另一个正文';
  assert.equal((await send(first, reuseAlias)).error.code, -32602);
  for (const mutate of [
    message => { message.parts[0].data.workflowId = 'other'; },
    message => { message.parts[0].data.xhsAccountId = 'other'; },
    message => { message.parts[1].raw = Buffer.from('changed video').toString('base64'); },
  ]) {
    const changed = publication(initial); mutate(changed.message);
    assert.equal((await send(first, changed)).error.code, -32602);
  }
  await store.update(draft => { delete draft.a2aTasks[0].runId; draft.a2aMessages = []; });
  const recovered = await send(createA2aAgent({ handlers, store }), publication(initial));
  assert.equal(recovered.result.task.id, task.id);
  assert.equal(recovered.result.task.status.state, 'TASK_STATE_COMPLETED');
  assert.equal(args.length, 1);
});

test('publication requires complete business input before a run can start and keeps a failed order terminal', async () => {
  const { initial, store } = fixture();
  let attempts = 0;
  const agent = createA2aAgent({ store, handlers: { publishVideo: () => { attempts++; throw Object.assign(new Error('来源与工作流声明冲突'), { code: 'INVALID_ARGUMENT' }); } } });
  const send = params => agent.handle({ jsonrpc: '2.0', id: 1, method: 'SendMessage', params });
  // Only what the phone needs to act is required; workflowId, declaration and contentSource are optional instructions.
  for (const key of ['publicationId', 'xhsAccountId', 'deviceId', 'accountId', 'title', 'body']) {
    const input = publication(initial); delete input.message.parts[0].data[key];
    assert.equal((await send(input)).error.code, -32602, key);
  }
  const oversizedTitle = publication(initial); oversizedTitle.message.parts[0].data.title = '字'.repeat(21);
  assert.equal((await send(oversizedTitle)).error.code, -32602);
  const badAccount = publication(initial); badAccount.message.parts[0].data.xhsAccountId = '某个昵称';
  assert.equal((await send(badAccount)).error.code, -32602);
  assert.equal(attempts, 0);
  const result = (await send(publication(initial))).result.task;
  assert.equal(result.status.state, 'TASK_STATE_FAILED');
  assert.equal(result.status.message.parts[1].data.stage, 'failed');
  assert.equal(result.artifacts[0].parts[0].data.published, false);
  assert.equal((await send(publication(initial))).result.task.id, result.id);
  assert.equal(attempts, 1);
});

test('image preflight recovery is routed to its original owned task and is idempotent', async () => {
  const { store, initial } = fixture();
  const runId = randomUUID();
  let calls = 0;
  const agent = createA2aAgent({ store, handlers: {
    publishImages: async () => ({ runs: [{ runId }] }),
    get: () => ({ id: runId, status: 'failed', result: { operation: 'xhs_publish_images', stage: 'failed' } }),
    retryImagePreflight: async id => { assert.equal(id, runId); calls++; },
  } });
  const order = publication(initial);
  order.message.parts[0].data.skillId = 'xhs_publish_images';
  Object.assign(order.message.parts[1], { filename: 'cover.png', mediaType: 'image/png' });
  const send = (params, owner) => agent.handle({ jsonrpc: '2.0', id: 1, method: 'SendMessage', params }, {}, undefined, owner);
  const { task } = (await send(order, 'client:alice')).result;
  const resume = { message: { messageId: randomUUID(), role: 'ROLE_USER', contextId: task.contextId, taskId: task.id, parts: [{ data: { resume: true } }] } };
  assert.ok((await send(resume, 'client:bob')).error);
  assert.equal((await send(resume, 'client:alice')).result.task.id, task.id);
  assert.equal((await send(resume, 'client:alice')).result.task.id, task.id);
  assert.equal(calls, 1);
});

test('publish projection distinguishes posted, review, submission, preparation and uncertain outcomes', () => {
  const record = { id: randomUUID(), contextId: randomUUID(), operation: 'xhs_publish_video', publicationId: 'order-42' };
  const publish = { operation: 'xhs_publish_video' };
  for (const [run, state, stage, published] of [
    [{ status: 'succeeded', result: { ...publish, stage: 'published', published: true } }, 'TASK_STATE_COMPLETED', 'published', true],
    [{ status: 'succeeded', result: { ...publish, stage: 'under_review' } }, 'TASK_STATE_COMPLETED', 'under_review', false],
    [{ status: 'succeeded', result: { ...publish, stage: 'submitted' } }, 'TASK_STATE_COMPLETED', 'submitted', false],
    [{ status: 'succeeded', result: { operation: 'xhs_prepare_video', stage: 'ready_before_publish', published: false } }, 'TASK_STATE_FAILED', 'unknown', null],
    [{ status: 'succeeded', result: { ...publish, stage: 'published', published: false } }, 'TASK_STATE_FAILED', 'unknown', null],
    [{ status: 'unknown', result: { ...publish, stage: 'unknown' } }, 'TASK_STATE_FAILED', 'unknown', null],
    [{ status: 'failed', result: { ...publish, stage: 'failed' } }, 'TASK_STATE_FAILED', 'failed', false],
  ]) {
    const task = Task.toJSON(projectA2aTask(record, run));
    assert.equal(task.status.state, state);
    for (const detail of [task.status.message.parts[1].data, task.artifacts[0].parts[0].data]) {
      assert.equal(detail.operation, record.operation);
      assert.equal(detail.stage, stage);
      assert.equal(detail.published, published);
    }
  }
});

test('SDK 1.0 card and JSON-RPC task lifecycle keeps task/context, artifacts and durable idempotency', async () => {
  const f = fixture();
  const card = AgentCard.fromJSON(f.agent.card);
  assert.equal(card.supportedInterfaces[0].protocolVersion, '1.0');
  assert.equal(card.supportedInterfaces[0].protocolBinding, 'JSONRPC');
  assert.equal(card.securitySchemes.bearer.scheme.$case, 'httpAuthSecurityScheme');
  const firstMessage = f.initial();
  firstMessage.message.parts[0].data.contentSource = '转载';
  const [first, repeated] = await Promise.all([f.rpc('SendMessage', firstMessage), f.rpc('SendMessage', firstMessage)]);
  assert.equal(first.error, undefined);
  const task = first.result.task;
  assert.equal(task.status.state, 'TASK_STATE_INPUT_REQUIRED');
  assert.equal(repeated.result.task.id, task.id);
  assert.equal(f.calls.run.length, 1);
  assert.deepEqual(f.calls.run[0].deviceIds, ['phone-1']);
  assert.deepEqual(f.calls.run[0].accountIds, ['account-1']);
  assert.deepEqual(f.calls.run[0].variables, { 内容来源: '转载' });
  assert.equal(f.calls.run[0].workflow, 'builtin-xhs-video-prepare');
  assert.equal(f.calls.run[0].callbackUrl, undefined);
  const reply = { message: { messageId: randomUUID(), role: 'ROLE_USER', taskId: task.id, contextId: task.contextId,
    parts: [{ data: { answer: { topic: '视频中的真实场景', declaration: '内容为转载' }, interactionId: f.interactionId, revision: 1 } }] } };
  const completed = await f.rpc('SendMessage', reply);
  assert.equal(completed.result.task.id, task.id);
  assert.equal(completed.result.task.contextId, task.contextId);
  assert.equal(completed.result.task.status.state, 'TASK_STATE_COMPLETED');
  assert.equal(completed.result.task.artifacts[0].parts[0].data.published, false);
  assert.equal(completed.result.task.history.filter(message => message.role === 'ROLE_USER').length, 2);
  const duplicate = await f.rpc('SendMessage', reply);
  assert.equal(duplicate.result.task.id, task.id);
  assert.equal(f.calls.respond.length, 1);
  assert.deepEqual(f.calls.respond[0].answer, { topic: '视频中的真实场景', declaration: '内容为转载' });
  const stored = f.store.read();
  assert.equal(stored.a2aMessages.length, 2);
  assert.equal(stored.a2aTasks[0].messages.some(message => message.parts.some(part => part.content?.$case === 'raw')), false);
});

test('rejects wrong context, duplicate conflicting message, wrong bindings, multi-target and unsupported methods', async () => {
  const f = fixture(); const input = f.initial(); const first = await f.rpc('SendMessage', input); const task = first.result.task;
  const changed = structuredClone(input); changed.message.parts[0].data.accountId = 'other';
  assert.equal((await f.rpc('SendMessage', changed)).error.code, -32602);
  const wrongContext = { message: { messageId: randomUUID(), role: 'ROLE_USER', taskId: task.id, contextId: 'other',
    parts: [{ data: { answer: 'answer', interactionId: f.interactionId, revision: 1 } }] } };
  assert.equal((await f.rpc('SendMessage', wrongContext)).error.code, -32602);
  assert.equal((await f.rpc('GetTask', { id: task.id }, { 'a2a-version': '0.3' })).error.code, -32009);
  assert.equal((await f.rpc('message/send', input)).error.code, -32601);
  assert.equal((await f.rpc('GetTask', { id: task.id, tenant: 'other' })).error.code, -32602);
  const extra = f.initial(); extra.message.parts[0].data.deviceIds = ['phone-1', 'phone-2'];
  assert.equal((await f.rpc('SendMessage', extra)).error.code, -32602);
  assert.equal(f.calls.run.length, 1);
});

test('Get/List/Cancel only expose owned task mappings and ListTasks implements filters and history limits', async () => {
  const f = fixture(); const first = await f.rpc('SendMessage', f.initial()); const task = first.result.task;
  const unrelatedRunId = randomUUID(); f.runs.set(unrelatedRunId, { id: unrelatedRunId, status: 'succeeded', secret: 'not for A2A' });
  assert.equal((await f.rpc('GetTask', { id: unrelatedRunId })).error.code, -32001);
  assert.equal((await f.rpc('CancelTask', { id: unrelatedRunId })).error.code, -32001);
  const listed = await f.rpc('ListTasks', { contextId: task.contextId, historyLength: 0, pageSize: 1 });
  assert.equal(listed.result.totalSize, 1);
  assert.equal(listed.result.tasks[0].history, undefined);
  assert.equal((await f.rpc('ListTasks', { contextId: 'other' })).result.totalSize, 0);
  assert.equal((await f.rpc('ListTasks', { status: 'invalid' })).error.code, -32602);
  assert.equal((await f.rpc('ListTasks', { historyLength: -1 })).error.code, -32602);
  assert.equal((await f.rpc('CancelTask', { id: task.id })).result.status.state, 'TASK_STATE_CANCELED');
  assert.equal((await f.rpc('CancelTask', { id: task.id })).error.code, -32002);
  assert.equal(f.calls.cancel.length, 1);
});

test('standard SendStreamingMessage and SubscribeToTask yield protobuf StreamResponse payloads', async () => {
  const f = fixture(); const stream = await f.rpc('SendStreamingMessage', f.initial());
  const events = []; for await (const event of stream) events.push(event);
  assert.equal(events.length, 1);
  const task = events[0].result.task;
  assert.equal(task.status.state, 'TASK_STATE_INPUT_REQUIRED');
  const subscription = await f.rpc('SubscribeToTask', { id: task.id });
  const again = []; for await (const event of subscription) again.push(event);
  assert.equal(again[0].result.task.id, task.id);
  const missing = await f.rpc('SubscribeToTask', { id: randomUUID() });
  const errors = []; for await (const event of missing) errors.push(event);
  assert.equal(errors[0].error.code, -32001);
});

test('official SDK client round-trips v1.0 messages, task query and cancellation through SDK transport', async () => {
  const { ClientFactory, JsonRpcTransportFactory } = await import('@a2a-js/sdk/client');
  const { SendMessageRequest, GetTaskRequest, CancelTaskRequest } = await import('@a2a-js/sdk');
  const f = fixture();
  const fetchImpl = async (_url, init) => {
    const response = await f.agent.handle(JSON.parse(init.body), Object.fromEntries(new Headers(init.headers)));
    return new Response(JSON.stringify(response), { status: 200, headers: { 'content-type': 'application/json', 'a2a-version': '1.0' } });
  };
  const client = await new ClientFactory({ transports: [new JsonRpcTransportFactory({ fetchImpl })] }).createFromAgentCard(AgentCard.fromJSON(f.agent.card));
  const task = await client.sendMessage(SendMessageRequest.fromJSON(f.initial()));
  assert.equal(task.status.state, TaskState.TASK_STATE_INPUT_REQUIRED);
  const loaded = await client.getTask(GetTaskRequest.fromJSON({ id: task.id }));
  assert.equal(loaded.id, task.id);
  assert.equal(loaded.status.message.role, Role.ROLE_AGENT);
  const canceled = await client.cancelTask(CancelTaskRequest.fromJSON({ id: task.id }));
  assert.equal(canceled.status.state, TaskState.TASK_STATE_CANCELED);
});

test('working stream emits status/artifact updates and abort stops observation without canceling task', async () => {
  const f = fixture(); const first = await f.rpc('SendMessage', f.initial()); const task = first.result.task;
  const run = f.runs.values().next().value; run.status = 'running'; delete run.confirmation;
  const stream = await f.rpc('SubscribeToTask', { id: task.id });
  assert.equal((await stream.next()).value.result.task.status.state, 'TASK_STATE_WORKING');
  run.status = 'succeeded'; run.result = { published: false };
  const artifact = await stream.next(); assert.equal(artifact.value.result.artifactUpdate.artifact.parts[0].data.published, false);
  const status = await stream.next(); assert.equal(status.value.result.statusUpdate.status.state, 'TASK_STATE_COMPLETED');
  assert.equal((await stream.next()).done, true);
  run.status = 'running'; delete run.result;
  const abort = new AbortController();
  const watching = await f.agent.handle({ jsonrpc: '2.0', id: 2, method: 'SubscribeToTask', params: { id: task.id } }, {}, abort.signal);
  await watching.next(); abort.abort();
  assert.equal((await watching.next()).done, true);
  assert.equal(f.calls.cancel.length, 0);
});

test('durable message receipts survive adapter restart without another workflow or response', async () => {
  const f = fixture(); const input = f.initial(); const first = await f.rpc('SendMessage', input);
  const second = createA2aAgent({ store: f.store, handlers: { get: id => f.runs.get(id),
    run: () => { throw new Error('duplicate run'); }, respond: () => { throw new Error('duplicate response'); } } });
  const repeated = await second.handle({ jsonrpc: '2.0', id: 3, method: 'SendMessage', params: input });
  assert.equal(repeated.result.task.id, first.result.task.id);
  assert.equal(f.calls.run.length, 1);
});

test('a failed submission stays terminal and archived workflow events retain the final task', async () => {
  const f = fixture(); let attempts = 0;
  const failedAgent = createA2aAgent({ store: f.store, handlers: { run: () => { attempts++; throw Object.assign(new Error('device unavailable'), { code: 'DEVICE_OFFLINE' }); } } });
  const input = f.initial(); const request = { jsonrpc: '2.0', id: 1, method: 'SendMessage', params: input };
  const first = await failedAgent.handle(request);
  assert.equal(first.result.task.status.state, 'TASK_STATE_FAILED');
  const repeated = await failedAgent.handle(request);
  assert.equal(repeated.result.task.id, first.result.task.id);
  assert.equal(attempts, 1);
  const started = await f.rpc('SendMessage', f.initial());
  const record = f.store.read().a2aTasks.find(item => item.id === started.result.task.id);
  await f.store.update(draft => { draft.workflowEvents = [{ createdAt: '2026-11-18T12:00:00Z', run: {
    id: record.runId, requestId: record.requestId, status: 'succeeded', result: { published: false, content: { title: 'saved' } },
  } }]; });
  f.runs.delete(record.runId);
  const archived = await f.rpc('GetTask', { id: record.id });
  assert.equal(archived.result.status.state, 'TASK_STATE_COMPLETED');
  assert.equal(archived.result.artifacts[0].parts[0].data.content.title, 'saved');
});

test('retry after push registration committed but acknowledgement failed reuses the same configuration', async () => {
  const f = fixture(); const configs = new Map(); let creates = 0; let starts = 0;
  const push = {
    get: ({ id }) => { if (!configs.has(id)) throw Object.assign(new Error('not found'), { code: 'TASK_NOT_FOUND' }); return configs.get(id); },
    create: config => { configs.set(config.id, config); creates++; if (creates === 1) throw new Error('interrupted after persistence'); return config; },
  };
  const runId = randomUUID(); const agent = createA2aAgent({ store: f.store, pushNotifications: push, handlers: {
    run: () => { starts++; return { runs: [{ runId }] }; }, get: () => ({ id: runId, status: 'blocked', message: 'input needed' }),
  } });
  const input = f.initial(); input.configuration = { taskPushNotificationConfig: { url: 'https://example.com/events', token: 'private' } };
  const request = { jsonrpc: '2.0', id: 1, method: 'SendMessage', params: input };
  assert.equal((await agent.handle(request)).error.code, -32603);
  assert.equal((await agent.handle(request)).result.task.status.state, 'TASK_STATE_INPUT_REQUIRED');
  assert.equal(creates, 1); assert.equal(starts, 1);
});

test('trusted principals isolate tasks, receipts, continuations, streams and push CRUD', async () => {
  const f = fixture();
  const rpc = (owner, method, params) => f.agent.handle({ jsonrpc: '2.0', id: 1, method, params }, {}, undefined, owner);
  const input = f.initial('same-client-generated-message-id');
  const a = (await rpc('client:alice', 'SendMessage', input)).result.task;
  const b = (await rpc('client:bob', 'SendMessage', input)).result.task;
  assert.notEqual(a.id, b.id);
  assert.equal(f.calls.run.length, 2);
  assert.equal((await rpc('client:alice', 'SendMessage', input)).result.task.id, a.id);
  assert.equal((await rpc('client:bob', 'SendMessage', input)).result.task.id, b.id);
  assert.deepEqual(f.store.read().a2aTasks.map(task => task.owner).sort(), ['client:alice', 'client:bob']);
  assert.deepEqual(f.store.read().a2aMessages.map(message => message.owner).sort(), ['client:alice', 'client:bob']);
  assert.deepEqual((await rpc('client:alice', 'ListTasks', {})).result.tasks.map(task => task.id), [a.id]);
  assert.deepEqual((await rpc('client:bob', 'ListTasks', {})).result.tasks.map(task => task.id), [b.id]);
  assert.equal((await rpc('local-bearer', 'ListTasks', {})).result.totalSize, 0);
  for (const method of ['GetTask', 'CancelTask']) {
    const foreign = await rpc('client:bob', method, { id: a.id });
    const absent = await rpc('client:bob', method, { id: randomUUID() });
    assert.deepEqual(foreign.error, absent.error);
    assert.equal(foreign.error.code, -32001);
  }
  const reply = { message: { messageId: 'reply-id', role: 'ROLE_USER', taskId: a.id, contextId: a.contextId,
    metadata: { owner: 'client:alice' }, parts: [{ data: { answer: '真实内容', interactionId: f.interactionId, revision: 1 } }] }, metadata: { principal: 'client:alice' } };
  assert.equal((await rpc('client:bob', 'SendMessage', reply)).error.code, -32001);
  assert.equal(f.calls.respond.length, 0);
  const stream = await rpc('client:bob', 'SubscribeToTask', { id: a.id });
  assert.equal((await stream.next()).value.error.code, -32001);
  for (const method of ['CreateTaskPushNotificationConfig', 'GetTaskPushNotificationConfig', 'ListTaskPushNotificationConfigs', 'DeleteTaskPushNotificationConfig']) {
    assert.equal((await rpc('client:bob', method, { taskId: a.id, id: 'known-config', url: 'https://example.com/hook' })).error.code, -32001);
  }
  assert.equal((await rpc('client:alice', 'SendMessage', reply)).result.task.status.state, 'TASK_STATE_COMPLETED');
  assert.equal((await rpc('client:bob', 'GetTask', { id: b.id })).result.status.state, 'TASK_STATE_INPUT_REQUIRED');
});

test('legacy ownerless task and message receipt belong only to the stable local bearer identity', async () => {
  const f = fixture(); const input = f.initial(); const first = await f.rpc('SendMessage', input);
  await f.store.update(draft => {
    for (const task of draft.a2aTasks) delete task.owner;
    for (const receipt of draft.a2aMessages) delete receipt.owner;
  });
  const local = await f.agent.handle({ jsonrpc: '2.0', id: 1, method: 'SendMessage', params: input }, {}, undefined, 'local-bearer');
  assert.equal(local.result.task.id, first.result.task.id);
  assert.equal(f.calls.run.length, 1);
  const foreign = await f.agent.handle({ jsonrpc: '2.0', id: 1, method: 'GetTask', params: { id: first.result.task.id } }, { 'x-owner': 'local-bearer' }, undefined, 'client:other');
  assert.equal(foreign.error.code, -32001);
  const list = await f.agent.handle({ jsonrpc: '2.0', id: 1, method: 'ListTasks', params: {} }, {}, undefined, 'client:other');
  assert.equal(list.result.totalSize, 0);
});

test('general conversation routes text, typed references and named raw files; isolates turns and binds plain replies to live questions', async () => {
  const { store, runs } = fixture();
  const calls = [];
  const replies = [];
  const questionId = randomUUID();
  const handlers = { get: id => runs.get(id),
    chat: async args => {
      calls.push(args);
      const run = { id: randomUUID(), requestId: args.requestId, status: 'blocked', confirmation: { kind: 'question', id: questionId, summary: '需要哪一列？' } };
      runs.set(run.id, run);
      await store.update(draft => { (draft.deviceAgentRuns ??= []).push(run); });
      return { runs: [{ runId: run.id }] };
    },
    respond: ({ runId, ...reply }) => {
      replies.push(reply);
      Object.assign(runs.get(runId), { status: 'succeeded', confirmation: null, message: '第一列是日期。' });
    },
  };
  const start = (parts, rest = {}) => ({ message: { role: 'ROLE_USER', messageId: randomUUID(), parts, ...rest } });
  const agent = createA2aAgent({ store, handlers });
  const rpc = (agent, params, owner = 'client:alice') => agent.handle({ jsonrpc: '2.0', method: 'SendMessage', id: 1, params }, {}, undefined, owner);
  const file = Buffer.from('sample').toString('base64');
  const route = { deviceId: 'phone-1' };
  const first = start([{ data: route }, { text: '阅读 {{原文}}' }, { text: '请回答。' },
    { filename: '材料.csv', raw: file, mediaType: 'text/csv' }, { filename: '自定义.data', raw: file }, { url: 'https://example.org/source' }]);
  const task = (await rpc(agent, first)).result.task;
  assert.equal(task.status.state, 'TASK_STATE_INPUT_REQUIRED');
  assert.deepEqual(calls[0], { deviceId: 'phone-1', owner: 'client:alice', contextId: task.contextId,
    requestId: store.read().a2aTasks[0].requestId, prompt: '阅读 {{原文}}\n请回答。', urls: ['https://example.org/source'],
    attachments: [{ name: '材料.csv', base64: file }, { name: '自定义.data', base64: file }] });
  assert.equal(task.history.some(message => message.parts.some(part => part.raw)), false);
  const reply = start([{ text: '第一列' }], { taskId: task.id, contextId: task.contextId });
  assert.equal((await rpc(agent, reply, 'client:bob')).error.code, -32001);
  const completed = (await rpc(agent, reply)).result.task;
  assert.equal(completed.artifacts[0].parts[0].text, '第一列是日期。');
  assert.deepEqual(completed.status.message.parts[1].data, { operation: 'agent_chat', status: 'succeeded' });
  assert.equal((await rpc(agent, reply)).result.task.id, task.id);
  assert.equal(replies.length, 1);
  assert.equal(replies[0].answer, '第一列');
  assert.equal(replies[0].interactionId, questionId);
  const next = start([{ data: { skillId: 'agent_chat', ...route } }, { text: '第二列呢？' }], { contextId: task.contextId });
  assert.notEqual((await rpc(agent, next)).result.task.id, task.id);
  assert.equal(calls[1].contextId, task.contextId);
  const changedRoute = start([{ data: { deviceId: 'other' } }, { text: '继续' }], { contextId: task.contextId });
  assert.equal((await rpc(agent, changedRoute)).error.code, -32602);
  const foreign = (await rpc(agent, changedRoute, 'client:bob')).error;
  assert.equal(foreign.code, -32602);
  const unknownRoute = structuredClone(changedRoute); unknownRoute.message.contextId = randomUUID();
  assert.deepEqual((await rpc(agent, unknownRoute, 'client:bob')).error, foreign);
  const independent = await rpc(agent, first, 'client:bob');
  assert.notEqual(independent.result.task.contextId, task.contextId);
  assert.equal(calls[2].owner, 'client:bob');
  await store.update(draft => { delete draft.a2aTasks[0].runId; draft.a2aMessages[0].applied = false; });
  const recovered = await rpc(createA2aAgent({ store, handlers }), first);
  assert.equal(recovered.result.task.id, task.id);
  assert.equal(calls.length, 3);
  for (const parts of [[{ text: '无目标' }], [{ data: { accountId: 'unused' } }, { text: '无设备' }], [{ data: route }],
    [{ data: route }, { raw: file }], [{ data: route }, { raw: file, filename: '../evil' }], [{ data: route }, { url: 'ftp://example.com/a' }]]) {
    assert.equal((await rpc(agent, start(parts))).error.code, -32602);
  }
});

test('ordered six-image dispatch binds content source, target, bytes, media order and publication ID across operations', async () => {
  const { initial, store, runs } = fixture();
  const calls = [];
  const handlers = { get: id => runs.get(id), publishImages: async args => {
    calls.push(args);
    const id = randomUUID();
    runs.set(id, { status: 'succeeded', result: { operation: 'xhs_publish_images', stage: 'under_review', published: false } });
    return { runs: [{ runId: id }] };
  } };
  const agent = createA2aAgent({ store, handlers });
  const rpc = params => agent.handle({ jsonrpc: '2.0', method: 'SendMessage', id: 1, params });
  const order = () => {
    const base = publication(initial);
    delete base.message.parts[0].data.workflowId;
    Object.assign(base.message.parts[0].data, { skillId: 'xhs_publish_images', contentSource: 'AI 生成', declaration: '内容由AI生成' });
    base.message.parts.splice(1, 1, ...Array.from({ length: 6 }, (_, index) => ({ filename: `slide-${index + 1}.png`,
      raw: Buffer.from(`image-${index}`).toString('base64'), mediaType: 'image/png' })));
    return base;
  };
  const [first, repeat] = await Promise.all([rpc(order()), rpc(order())]);
  const task = first.result.task;
  assert.equal(repeat.result.task.id, task.id);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].attachments, order().message.parts.slice(1).map(part => ({ name: part.filename, base64: part.raw })));
  assert.deepEqual(calls[0].variables, { 标题: '最终标题', 正文: '第一段\n第二段', 内容来源: 'AI 生成', 内容声明: '内容由AI生成' });
  assert.equal(calls[0].xhsAccountId, 'target.XHS-1');
  assert.equal(calls[0].workflow, undefined);
  assert.equal(task.artifacts[0].name, '图文发布回执');
  assert.equal(task.artifacts[0].parts[0].data.stage, 'under_review');
  assert.equal(task.artifacts[0].parts[0].data.published, false);
  for (const mutate of [
    parts => { [parts[1], parts[2]] = [parts[2], parts[1]]; },
    parts => { parts[1].raw = Buffer.from('another image').toString('base64'); },
    parts => { parts[1].mediaType = 'image/jpeg'; },
    parts => { parts[1] = { url: 'https://example.org/image.png' }; },
    parts => { parts.splice(1); }, parts => { delete parts[0].data.xhsAccountId; },
  ]) {
    const changed = order(); mutate(changed.message.parts);
    assert.equal((await rpc(changed)).error.code, -32602);
  }
  assert.equal((await rpc(publication(initial))).error.code, -32602);
  assert.equal(calls.length, 1);
  const run = runs.values().next().value;
  run.result = { operation: 'xhs_publish_video', stage: 'published', published: true };
  const contradictory = (await rpc(order())).result.task;
  assert.equal(contradictory.status.state, 'TASK_STATE_FAILED');
  assert.equal(contradictory.artifacts[0].parts[0].data.published, null);
  const direct = order();
  direct.message.parts[0].data.publicationId = 'editorial-43';
  delete direct.message.parts[0].data.contentSource;
  delete direct.message.parts[0].data.declaration;
  assert.equal((await rpc(direct)).result.task.status.state, 'TASK_STATE_COMPLETED');
  assert.deepEqual(calls[1].variables, { 标题: '最终标题', 正文: '第一段\n第二段' });
});

test('chat accepts local file:// and LAN links, and publications fetch linked media without declaration or workflow', async () => {
  const { store, runs } = fixture();
  const chats = [], published = [], fetched = [];
  const handlers = { get: id => runs.get(id),
    chat: async args => { chats.push(args); const id = randomUUID(); runs.set(id, { id, status: 'running' }); return { runs: [{ runId: id }] }; },
    publishVideo: async args => { published.push(args); const id = randomUUID(); runs.set(id, { id, status: 'running' }); return { runs: [{ runId: id }] }; },
    fetchLink: async url => { fetched.push(url); return { filename: 'clip', mediaType: 'video/mp4', data: Buffer.from(`bytes:${url}`) }; },
  };
  const agent = createA2aAgent({ store, handlers });
  const send = parts => agent.handle({ jsonrpc: '2.0', id: 1, method: 'SendMessage',
    params: { message: { role: 'ROLE_USER', messageId: randomUUID(), parts }, configuration: { returnImmediately: true } } });

  const chat = await send([{ data: { deviceId: 'phone-1' } }, { text: '读这两个材料，按要求操作' },
    { url: 'file:///Users/me/Desktop/brief.docx' }, { url: 'http://192.168.1.8/page.html' }]);
  assert.equal(chat.error, undefined);
  assert.deepEqual(chats[0].urls, ['file:///Users/me/Desktop/brief.docx', 'http://192.168.1.8/page.html']);
  assert.deepEqual(fetched, []);

  const video = await send([{ data: { skillId: 'xhs_publish_video', publicationId: 'p-1', deviceId: 'phone-1', accountId: 'account-1',
    xhsAccountId: 'target.XHS-1', title: '标题', body: '正文' } }, { url: 'file:///Users/me/Movies/clip' }]);
  assert.equal(video.error, undefined, JSON.stringify(video.error));
  assert.deepEqual(fetched, ['file:///Users/me/Movies/clip']);
  assert.equal(published[0].workflow, undefined);
  assert.equal(published[0].attachments[0].name, 'clip.mp4');
  assert.equal(Buffer.from(published[0].attachments[0].base64, 'base64').toString(), 'bytes:file:///Users/me/Movies/clip');
  assert.deepEqual(published[0].variables, { 标题: '标题', 正文: '正文' });

  const twoVideos = await send([{ data: { skillId: 'xhs_publish_video', publicationId: 'p-2', deviceId: 'phone-1', accountId: 'account-1',
    xhsAccountId: 'target.XHS-1', title: '标题', body: '正文' } }, { url: 'https://example.com/a.mp4' }, { url: 'https://example.com/b.mp4' }]);
  assert.equal(twoVideos.error.code, -32602);
});
