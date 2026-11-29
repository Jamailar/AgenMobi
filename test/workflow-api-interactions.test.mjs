import test from 'node:test';
import assert from 'node:assert/strict';
import { createWorkflowApi, hashToken } from '../src/main/workflow-api.mjs';
import { workflowTools } from '../src/shared/contracts.mjs';
import { deviceAgentCommands } from '../src/shared/device-agent.mjs';

const runId = '3cf7aafc-0000-4000-8000-000000000003';
const interactionId = '3cf7aafc-0000-4000-8000-000000000004';
const replyId = '3cf7aafc-0000-4000-8000-000000000005';

test('interaction contract accepts legacy answers and requires complete versioned reply identity', () => {
  const schema = workflowTools.respond_workflow_run.params;
  assert.ok(schema.safeParse({ runId, answer: '早餐' }).success);
  assert.ok(schema.safeParse({ runId, approved: false }).success);
  assert.ok(schema.safeParse({ runId, interactionId, revision: 1, replyId, answer: { topic: '早餐' } }).success);
  assert.ok(schema.safeParse({ runId, answer: { contentSource: '转载' } }).success);
  assert.ok(deviceAgentCommands.confirmDeviceAgent.safeParse({ id: runId, confirmationId: interactionId,
    approved: true, fields: { declaration: '内容为自行拍摄' } }).success);
  assert.ok(!schema.safeParse({ runId, interactionId, answer: '早餐' }).success);
  assert.ok(!schema.safeParse({ runId, interactionId, revision: 0, replyId, approved: true }).success);
  assert.ok(!schema.safeParse({ runId, answer: {} }).success);
  assert.ok(!schema.safeParse({ runId, answer: { content: 'unsupported' } }).success);
});

test('HTTP exposes versioned replies, event history and same-run resume with conflict errors', async t => {
  const calls = [];
  const token = 'test-interaction-token';
  const port = 49_000 + Math.floor(Math.random() * 1000);
  const api = createWorkflowApi({ port, tokenHash: () => hashToken(token), handlers: {
    respond: args => { calls.push(args); if (args.revision === 2) throw Object.assign(new Error('过期'), { code: 'INTERACTION_STALE' }); return { responded: true }; },
    resume: id => ({ id, status: 'running' }),
    events: (id, afterSeq) => ({ runId: id, events: [{ seq: (afterSeq ?? 0) + 1 }] }),
  } });
  await api.start();
  t.after(() => api.stop());
  const base = `http://127.0.0.1:${port}/v1/runs/${runId}`;
  const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
  const body = { interactionId, revision: 1, replyId, answer: { topic: '早餐', declaration: '内容为转载' } };
  assert.equal((await fetch(`${base}/respond`, { method: 'POST', headers, body: JSON.stringify(body) })).status, 200);
  assert.deepEqual(calls[0], { runId, ...body });
  const wrongId = '3cf7aafc-0000-4000-8000-000000000006';
  await fetch(`${base}/respond`, { method: 'POST', headers, body: JSON.stringify({ ...body, runId: wrongId }) });
  assert.equal(calls[1].runId, runId, 'path selects the run even if the body attempts to override it');
  assert.equal((await fetch(`${base}/respond`, { method: 'POST', headers, body: JSON.stringify({ ...body, revision: 2 }) })).status, 409);
  assert.equal((await fetch(`${base}/respond`, { method: 'POST', headers, body: JSON.stringify({ interactionId, answer: '早餐' }) })).status, 400);
  assert.deepEqual(await (await fetch(`${base}/resume`, { method: 'POST', headers })).json(), { id: runId, status: 'running' });
  assert.equal((await fetch(`${base}/resume`, { method: 'POST', headers, body: '{"newTask":true}' })).status, 400);
  assert.deepEqual(await (await fetch(`${base}/events?afterSeq=3`, { headers })).json(), { runId, events: [{ seq: 4 }] });
  assert.equal((await fetch(`${base}/events?afterSeq=-1`, { headers })).status, 400);
});
