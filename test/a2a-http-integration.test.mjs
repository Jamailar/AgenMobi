import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { ClientFactory, JsonRpcTransportFactory } from '@a2a-js/sdk/client';
import { GetTaskRequest, SendMessageRequest, SubscribeToTaskRequest, TaskState } from '@a2a-js/sdk';
import { createA2aAgent } from '../src/main/a2a-agent.mjs';
import { createWorkflowApi, hashToken, parseA2aClients } from '../src/main/workflow-api.mjs';

test('real HTTP discovery, named credentials, SDK task isolation and SSE preserve administrator v1 access', { timeout: 10_000 }, async t => {
  const tokens = { admin: 'integration-admin', alice: 'integration-alice', bob: 'integration-bob' };
  const runs = new Map(); const calls = []; const responseTypes = [];
  let data = {};
  const store = { read: () => structuredClone(data), update: async mutate => {
    const draft = structuredClone(data); const result = mutate(draft); data = draft; return result;
  } };
  const interactionId = randomUUID();
  const png = Buffer.from('89504e470d0a1a0a0000000d494844520000000100000001', 'hex');
  const handlers = {
    evidence: id => { assert.ok(runs.has(id)); return { data: png, mediaType: 'image/png' }; },
    listDevices: () => ({ devices: [{ deviceId: 'phone-1' }] }),
    run: args => {
      calls.push({ method: 'run', args }); const id = randomUUID();
      runs.set(id, { id, status: 'blocked', message: '需要说明素材内容',
        confirmation: { id: interactionId, kind: 'question', revision: 1, summary: '请提供视频实际主题' } });
      return { runs: [{ runId: id }] };
    },
    get: id => { const run = runs.get(id); if (!run) throw Object.assign(new Error('not found'), { code: 'NOT_FOUND' }); return structuredClone(run); },
    respond: args => {
      calls.push({ method: 'respond', args });
      assert.equal(args.interactionId, interactionId); assert.equal(args.revision, 1);
      const run = runs.get(args.runId); delete run.confirmation; run.status = 'succeeded';
      run.result = { operation: 'xhs_prepare_video', published: false, content: { title: args.answer.topic }, evidence: { mimeType: 'image/png' } };
    },
  };
  const api = createWorkflowApi({ port: 0, tokenHash: () => hashToken(tokens.admin), handlers,
    a2aClients: parseA2aClients(JSON.stringify({ alice: hashToken(tokens.alice), bob: hashToken(tokens.bob) })),
    createAgent: options => createA2aAgent({ ...options, store, pollMs: 5 }),
  });
  await api.start(); t.after(() => api.stop());
  const discovery = await fetch(`${api.url}/.well-known/agent-card.json`);
  assert.equal(discovery.status, 200, 'discovery is public');
  const card = await discovery.json();
  assert.equal(card.supportedInterfaces[0].protocolVersion, '1.0');
  assert.equal(card.supportedInterfaces[0].url, `${api.url}/a2a`);
  assert.equal(JSON.stringify(card).includes('phone-1'), false);
  const makeClient = token => new ClientFactory({ transports: [new JsonRpcTransportFactory({
    fetchImpl: async (url, init = {}) => {
      const headers = new Headers(init.headers); headers.set('authorization', `Bearer ${token}`);
      const response = await fetch(url, { ...init, headers });
      responseTypes.push(response.headers.get('content-type'));
      return response;
    },
  })] }).createFromUrl(api.url);
  const alice = await makeClient(tokens.alice); const bob = await makeClient(tokens.bob);
  const task = await alice.sendMessage(SendMessageRequest.fromJSON({ message: {
    messageId: randomUUID(), role: 'ROLE_USER', parts: [
      { data: { skillId: 'xhs_prepare_video', deviceId: 'phone-1', accountId: 'account-1' } },
      { raw: Buffer.from('synthetic MP4; no phone operations').toString('base64'), filename: 'video.mp4', mediaType: 'video/mp4' },
    ],
  } }));
  assert.equal(task.status.state, TaskState.TASK_STATE_INPUT_REQUIRED);
  assert.equal((await alice.getTask(GetTaskRequest.fromJSON({ id: task.id }))).id, task.id);
  await assert.rejects(bob.getTask(GetTaskRequest.fromJSON({ id: task.id })), error => error.reason === 'TASK_NOT_FOUND');
  const reply = SendMessageRequest.fromJSON({ message: { messageId: randomUUID(), role: 'ROLE_USER',
    taskId: task.id, contextId: task.contextId,
    parts: [{ data: { interactionId, revision: 1, answer: { topic: '真实的早餐制作过程' } } }],
  } });
  await assert.rejects(bob.sendMessage(reply), error => error.reason === 'TASK_NOT_FOUND');
  assert.equal(calls.filter(call => call.method === 'respond').length, 0);
  const waiting = [];
  for await (const event of alice.resubscribeTask(SubscribeToTaskRequest.fromJSON({ id: task.id }))) waiting.push(event);
  assert.equal(waiting[0].payload.$case, 'task');
  assert.equal(waiting[0].payload.value.id, task.id);
  const completion = [];
  for await (const event of alice.sendMessageStream(reply)) completion.push(event);
  const completedTask = completion.find(event => event.payload.$case === 'task').payload.value;
  assert.equal(completedTask.id, task.id); assert.equal(completedTask.contextId, task.contextId);
  assert.equal(completedTask.status.state, TaskState.TASK_STATE_COMPLETED);
  assert.equal(completedTask.artifacts[0].parts[0].content.value.published, false);
  assert.equal(responseTypes.filter(type => type === 'text/event-stream').length, 2, 'SDK decoded SSE over a real HTTP socket');
  const evidenceArtifact = completedTask.artifacts.find(artifact => artifact.parts[0].mediaType === 'image/png');
  assert.equal(evidenceArtifact.parts[0].content.$case, 'url');
  const evidenceUrl = evidenceArtifact.parts[0].content.value;
  assert.equal(evidenceUrl, `${api.url}/a2a/tasks/${task.id}/evidence.png`);
  const image = await fetch(evidenceUrl, { headers: { authorization: `Bearer ${tokens.alice}` } });
  assert.equal(image.status, 200); assert.equal(image.headers.get('content-type'), 'image/png');
  assert.deepEqual(Buffer.from(await image.arrayBuffer()), png);
  const foreignImage = await fetch(evidenceUrl, { headers: { authorization: `Bearer ${tokens.bob}` } });
  assert.equal(foreignImage.status, 404);
  const absentImage = await fetch(`${api.url}/a2a/tasks/${randomUUID()}/evidence.png`, { headers: { authorization: `Bearer ${tokens.bob}` } });
  assert.equal(absentImage.status, 404); assert.deepEqual(await foreignImage.json(), await absentImage.json());
  const unauthenticatedImage = await fetch(evidenceUrl); assert.equal(unauthenticatedImage.status, 401); await unauthenticatedImage.arrayBuffer();
  assert.equal(store.read().a2aTasks[0].baseUrl, api.url);
  await store.update(draft => { delete draft.a2aTasks[0].baseUrl; });
  const legacyTask = await alice.getTask(GetTaskRequest.fromJSON({ id: task.id }));
  assert.equal(legacyTask.artifacts.find(artifact => artifact.parts[0].mediaType === 'image/png').parts[0].content.value, evidenceUrl);
  const namedV1 = await fetch(`${api.url}/v1/devices`, { headers: { authorization: `Bearer ${tokens.alice}` } });
  assert.equal(namedV1.status, 401); await namedV1.arrayBuffer();
  const adminV1 = await fetch(`${api.url}/v1/devices`, { headers: { authorization: `Bearer ${tokens.admin}` } });
  assert.equal(adminV1.status, 200); assert.deepEqual(await adminV1.json(), { devices: [{ deviceId: 'phone-1' }] });
  assert.equal(calls.filter(call => call.method === 'run').length, 1);
  assert.equal(calls.filter(call => call.method === 'respond').length, 1);
  assert.equal(store.read().a2aTasks[0].owner, 'client:alice');
});
