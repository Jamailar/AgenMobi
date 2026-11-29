import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MockLanguageModelV4 } from 'ai/test';
import { createA2aAgent } from '../src/main/a2a-agent.mjs';
import { createDeviceAgent } from '../src/main/device-agent.mjs';
import { createWorkflowApi, hashToken } from '../src/main/workflow-api.mjs';
import { createWorkspace } from '../src/main/workspace.mjs';

test('loopback chat reads uploaded bytes and a URL through Agent tools, accepts a live answer, and routes a text-only next turn', { timeout: 10_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'agenmobi-a2a-chat-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const data = { deviceAgentRuns: [] };
  const store = { read: () => data, update: async callback => callback(data) };
  const page = 'https://example.org/material';
  const upload = '材料里的数字是 12。';
  const webText = '网页里的数字是 30。';
  const answer = '相加';
  const result = '12 + 30 = 42';
  const reason = '材料不足，无法继续。';
  const toolCalls = [
    ['read_file', { path: 'inputs/材料.md' }],
    ['read_web', { url: page }],
    ['ask_user', { question: '两个数字如何处理？' }],
    ['finish_task', { status: 'succeeded', message: result }],
    ['finish_task', { status: 'blocked', message: reason }],
  ];
  const modelPrompts = [];
  const webReads = [];
  const device = createDeviceAgent({ store, changed() {}, providers: { resolve: () => ({ api: 'responses' }) },
    workspaceFor: id => createWorkspace({ root: join(root, id) }),
    web: { read: async ({ url }) => { webReads.push(url); assert.equal(url, page); return { title: '参考', text: webText }; } },
    describe: id => ({ name: id, tools: [] }), reserve: () => assert.fail('此次对话不应占用手机'),
    modelFor: () => new MockLanguageModelV4({ doGenerate: async ({ prompt }) => {
      modelPrompts.push(JSON.stringify(prompt));
      const [toolName, args] = toolCalls[modelPrompts.length - 1];
      return { content: [{ type: 'tool-call', toolCallId: `call-${modelPrompts.length}`, toolName, input: JSON.stringify(args) }],
        finishReason: { unified: 'tool-calls', raw: 'tool_calls' }, warnings: [],
        usage: { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } } };
    } }),
  });
  const token = 'test-only';
  const api = createWorkflowApi({ port: 0, tokenHash: () => hashToken(token),
    createAgent: config => createA2aAgent({ ...config, store, pollMs: 5 }),
    handlers: { get: id => device.get(id),
      respond: args => device.confirm(args.runId, args.interactionId, args.approved ?? true, { external: true, answer: args.answer, responseId: args.replyId }),
      chat: async ({ deviceId, prompt, attachments, urls, requestId }) => {
        const files = [];
        for (const file of attachments) {
          const path = join(root, file.name);
          await writeFile(path, Buffer.from(file.base64, 'base64'));
          files.push(path);
        }
        const { accepted } = await device.start({ deviceId, prompt, files, urls, requestId, source: 'external' });
        return { runs: [{ runId: accepted.id }] };
      } },
  });
  await api.start();
  t.after(() => api.stop());
  const send = async (parts, route = {}) => {
    const params = { message: { messageId: randomUUID(), role: 'ROLE_USER', parts, ...route } };
    const response = await fetch(`${api.url}/a2a`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'SendMessage', params }) });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.error, undefined, JSON.stringify(body.error));
    return body.result.task;
  };
  const waiting = await send([{ data: { deviceId: 'test-device' } }, { text: '读取 {{这份材料}} 和链接。' },
    { filename: '材料.md', raw: Buffer.from(upload).toString('base64'), mediaType: 'text/markdown' }, { url: page }]);
  assert.equal(waiting.status.state, 'TASK_STATE_INPUT_REQUIRED');
  assert.equal(waiting.status.message.parts[1].data.confirmation.kind, 'question');
  assert.deepEqual(webReads, [page]);
  assert.ok(modelPrompts[0].includes('{{这份材料}}'));
  assert.ok(modelPrompts[2].includes(upload) && modelPrompts[2].includes(webText));
  const completed = await send([{ text: answer }], { taskId: waiting.id, contextId: waiting.contextId });
  assert.equal(completed.id, waiting.id);
  assert.equal(completed.status.state, 'TASK_STATE_COMPLETED');
  assert.equal(completed.artifacts[0].parts[0].text, result);
  assert.ok(modelPrompts[3].includes(answer));
  const blocked = await send([{ text: '再试一次' }], { contextId: waiting.contextId });
  assert.notEqual(blocked.id, waiting.id);
  assert.equal(blocked.contextId, waiting.contextId);
  assert.equal(blocked.status.state, 'TASK_STATE_FAILED');
  assert.equal(blocked.status.message.parts[1].data.status, 'blocked');
  assert.equal(blocked.artifacts[0].parts[0].text, reason);
  assert.equal(data.deviceAgentRuns.length, 2);
  assert.ok(data.deviceAgentRuns.every(run => run.deviceId === 'test-device'));
});
