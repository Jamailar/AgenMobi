import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MockLanguageModelV4 } from 'ai/test';
import { fillTemplate, workflowText } from '../src/shared/agent-template.mjs';
import { createDeviceAgentSchedules } from '../src/main/device-agent-schedules.mjs';
import { createDeviceAgent } from '../src/main/device-agent.mjs';
import { createWorkspace } from '../src/main/workspace.mjs';
import { createWorkflowApi, hashToken } from '../src/main/workflow-api.mjs';
import { resolveVideoTask, videoRequestFingerprint } from '../src/main/workflow-targets.mjs';
import { xhsVideoPreset } from '../src/main/xhs-video-preset.mjs';

test('managed video requests reject conflicting targets and identify changed media on retry', async () => {
  const registered = [{ accountId: 'acc', platform: 'xiaohongshu', deviceId: 'phone', name: '显示名', handle: 'handle' }];
  const target = resolveVideoTask({ deviceIds: ['phone'], accountIds: ['acc'] }, registered);
  assert.equal(target.account, '显示名');
  assert.throws(() => resolveVideoTask({ deviceIds: ['other'], accountIds: ['acc'] }, registered), /不一致/);
  assert.throws(() => resolveVideoTask({ accountIds: ['acc'], variables: { 账号: '别的账号' } }, registered), /不一致/);
  assert.throws(() => resolveVideoTask({ accountIds: ['acc', 'second'] }, registered), /一个小红书账号/);
  const media = value => ({ attachments: [{ name: 'clip.mp4', base64: Buffer.from(value).toString('base64') }] });
  const original = await videoRequestFingerprint(media('one'), target);
  assert.equal(await videoRequestFingerprint(media('one'), target), original);
  assert.notEqual(await videoRequestFingerprint(media('two'), target), original);
});

function memoryStore(data) {
  let current = structuredClone(data);
  let writes = Promise.resolve();
  return {
    read: () => current,
    update(mutate) {
      const write = writes.then(() => {
        const draft = structuredClone(current);
        const result = mutate(draft);
        current = draft;
        return result;
      });
      writes = write.catch(() => {});
      return write;
    },
  };
}

const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } };

test('workflow text joins instructions and numbered steps, and steps can hold variables', () => {
  const text = workflowText({ prompt: '发到{{账号}}', steps: [{ title: '打开小红书' }, { title: '点「+」', detail: '选相册里最新的 {{张数}} 张' }, { title: '  ' }] });
  assert.match(text, /^发到\{\{账号\}\}\n\n操作步骤/);
  assert.match(text, /1\. 打开小红书\n2\. 点「\+」\n {3}选相册里最新的/);
  assert.deepEqual(fillTemplate(text, { 账号: '主号' }).missing, ['张数']);
  assert.equal(workflowText({ prompt: '只有说明' }), '只有说明');
});

test('workflows save steps, need instructions or steps, and are found by id or name', async () => {
  const store = memoryStore({ devices: [], deviceAgentTemplates: [{ id: 'old', name: '旧模板', prompt: '搜索{{关键词}}' }] });
  const workflows = createDeviceAgentSchedules({ store, start: async () => ({ status: 'succeeded' }) });
  assert.deepEqual(workflows.template('old').steps, [], 'templates saved before steps existed still load');

  await assert.rejects(workflows.saveTemplate({ name: '空的', prompt: '', steps: [] }), /说明或至少一个步骤/);
  await assert.rejects(workflows.saveTemplate({ name: '坏的', steps: [{ title: '', detail: '没有标题' }] }), /标题/);
  const saved = await workflows.saveTemplate({ name: '发小红书图文', prompt: '', steps: [{ title: '打开小红书' }, { title: '发布到{{账号}}', detail: '' }] });
  assert.deepEqual(saved.steps, [{ title: '打开小红书' }, { title: '发布到{{账号}}' }]);
  assert.deepEqual(saved.variables, ['账号']);

  // Editing only the name keeps the steps.
  const renamed = await workflows.saveTemplate({ id: saved.id, name: '发小红书' });
  assert.equal(renamed.steps.length, 2);

  assert.equal(workflows.findTemplate(saved.id).name, '发小红书');
  assert.equal(workflows.findTemplate('发小红书').id, saved.id);
  assert.equal(workflows.findTemplate('小红').id, saved.id, 'a unique partial name is enough');
  assert.throws(() => workflows.findTemplate('不存在'), /找不到工作流/);
});

test('removing the built-in video workflow persists across reloads and keeps saved workflows', async () => {
  const saved = { id: 'scheduled-note', name: '小红书定时发布', prompt: '回读预约时间' };
  const store = memoryStore({ devices: [], deviceAgentTemplates: [saved] });
  const createWorkflows = () => createDeviceAgentSchedules({ store });
  const workflows = createWorkflows();
  assert.equal(workflows.findTemplate(xhsVideoPreset.name).id, xhsVideoPreset.id);
  await workflows.deleteTemplate(xhsVideoPreset.id);
  const reloaded = createWorkflows();
  assert.deepEqual(reloaded.state().templates.map(item => item.id), [saved.id]);
  assert.throws(() => reloaded.template(xhsVideoPreset.id), { code: 'NOT_FOUND' });
  assert.throws(() => reloaded.findTemplate(xhsVideoPreset.name), { code: 'NOT_FOUND' });
  assert.equal(reloaded.findTemplate(saved.name).prompt, saved.prompt);
});

test('in a chat the device AI can list, read and save workflows', async () => {
  const root = await mkdtemp(join(tmpdir(), 'agenmobi-wf-'));
  const store = memoryStore({ devices: [], deviceAgentRuns: [], deviceAgentTemplates: [] });
  const workflows = createDeviceAgentSchedules({ store, start: async () => ({ status: 'succeeded' }) });
  const script = [
    ['save_workflow', { name: '每日签到', instructions: '在{{应用}}里签到', steps: [{ title: '打开{{应用}}' }, { title: '点「签到」', detail: '看到「已签到」算完成' }] }],
    ['list_workflows'],
    ['get_workflow', { workflow: '每日签到' }],
    ['finish_task', { status: 'succeeded', message: '已保存工作流' }],
  ];
  const results = [];
  const seenTools = [];
  let step = 0;
  const model = new MockLanguageModelV4({
    doGenerate: async options => {
      seenTools.push(options.tools?.map(tool => tool.name) ?? []);
      for (const message of options.prompt) {
        for (const part of message.content ?? []) if (part.type === 'tool-result') results.push(part.output);
      }
      const next = script[step++];
      if (!next) return { content: [{ type: 'text', text: 'done' }], finishReason: { unified: 'stop', raw: 'stop' }, usage, warnings: [] };
      return { content: [{ type: 'tool-call', toolCallId: `c${step}`, toolName: next[0], input: JSON.stringify(next[1] ?? {}) }],
        finishReason: { unified: 'tool-calls', raw: 'tool_calls' }, usage, warnings: [] };
    },
  });
  const agent = createDeviceAgent({
    store, changed: () => {}, image: () => ({ data: 'AAAA', mediaType: 'image/jpeg' }),
    providers: { resolve: () => ({ api: 'responses' }) }, modelFor: () => model,
    describe: deviceId => ({ name: deviceId, tools: ['tap'] }),
    workspaceFor: id => createWorkspace({ root: join(root, id), image: { convert: async () => ({}) } }),
    reserve() { throw new Error('phone not needed'); },
    workflows: { list: () => workflows.state().templates, find: ref => workflows.findTemplate(ref), save: input => workflows.saveTemplate(input) },
  });
  const { done } = await agent.start({ deviceId: 'd1', prompt: '帮我把签到存成工作流', source: 'chat' });
  const result = await done;
  assert.equal(result.status, 'succeeded');
  const saved = store.read().deviceAgentTemplates[0];
  assert.equal(saved.name, '每日签到');
  assert.equal(saved.prompt, '在{{应用}}里签到');
  assert.equal(saved.steps[1].detail, '看到「已签到」算完成');
  assert.ok(seenTools[0].includes('save_workflow'));
  assert.ok(JSON.stringify(results).includes('打开{{应用}}'), 'get_workflow returns the steps');

  // Outside a chat (schedules, batch and external runs) the AI can read workflows but not change them.
  step = script.length;
  seenTools.length = 0;
  await (await agent.start({ deviceId: 'd2', prompt: '按工作流执行', source: 'external', requestId: '3cf7aafc-0000-4000-8000-000000000001' })).done;
  assert.ok(seenTools[0].includes('get_workflow'));
  assert.ok(!seenTools[0].includes('save_workflow'));
  const [run] = agent.byRequest('3cf7aafc-0000-4000-8000-000000000001');
  assert.equal(run.source, 'external');
  assert.equal(agent.get(run.id).id, run.id);
});

test('the local HTTP API needs a token and starts runs with the caller\'s input', async () => {
  const token = 'am_test_token';
  const calls = [];
  const port = 47_000 + Math.floor(Math.random() * 1000);
  const api = createWorkflowApi({ port, tokenHash: () => hashToken(token), handlers: {
    listWorkflows: () => ({ workflows: [{ id: 'w1', name: '发图文' }] }),
    listDevices: () => ({ devices: [] }),
    run: args => { calls.push(args); return { runs: [{ runId: 'r1', deviceId: args.deviceIds[0], status: 'queued' }], failed: [] }; },
    get: runId => ({ id: runId, status: 'running' }),
    cancel: runId => ({ id: runId, status: 'cancelled' }),
  } });
  await api.start();
  try {
    const base = `http://127.0.0.1:${port}`;
    const auth = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
    assert.equal((await fetch(`${base}/v1/workflows`)).status, 401);
    assert.equal((await fetch(`${base}/v1/workflows`, { headers: { authorization: 'Bearer wrong' } })).status, 401);
    assert.deepEqual(await (await fetch(`${base}/v1/workflows`, { headers: auth })).json(), { workflows: [{ id: 'w1', name: '发图文' }] });

    const started = await fetch(`${base}/v1/workflows/${encodeURIComponent('发图文')}/runs`, { method: 'POST', headers: auth,
      body: JSON.stringify({ deviceIds: ['d1'], message: '今天的内容', variables: { 账号: '主号' }, urls: ['https://example.com/a'] }) });
    assert.equal(started.status, 202);
    assert.equal((await started.json()).runs[0].runId, 'r1');
    assert.deepEqual(calls[0], { workflow: '发图文', deviceIds: ['d1'], message: '今天的内容', variables: { 账号: '主号' }, urls: ['https://example.com/a'] });

    const invalid = await fetch(`${base}/v1/workflows/w1/runs`, { method: 'POST', headers: auth, body: JSON.stringify({ deviceIds: [], files: ['relative.jpg'] }) });
    assert.equal(invalid.status, 400);
    assert.equal((await invalid.json()).error.code, 'INVALID_ARGUMENT');

    const runId = '3cf7aafc-0000-4000-8000-000000000002';
    assert.equal((await (await fetch(`${base}/v1/runs/${runId}`, { headers: auth })).json()).status, 'running');
    assert.equal((await (await fetch(`${base}/v1/runs/${runId}/cancel`, { method: 'POST', headers: auth })).json()).status, 'cancelled');
    assert.equal((await fetch(`${base}/v1/nothing`, { headers: auth })).status, 404);
  } finally {
    await api.stop();
  }
});

test('outside runs go to the given devices, the devices of given accounts, or the workflow defaults', async () => {
  const { resolveWorkflowTargets } = await import('../src/main/workflow-targets.mjs');
  const workflow = { name: '发图文', deviceIds: ['d9', 'gone'] };
  const accounts = [
    { accountId: 'a1', platform: 'xiaohongshu', platformName: '小红书', handle: 'walker', deviceId: 'd2' },
    { accountId: 'a2', platform: 'douyin', platformName: '抖音', handle: 'walker_dy', deviceId: 'd2' },
    { accountId: 'a3', platform: 'x', platformName: 'X', handle: 'nobody', deviceId: null },
  ];
  const exists = id => id !== 'gone';
  assert.deepEqual(resolveWorkflowTargets(workflow, {}, { accounts, exists }).deviceIds, ['d9'], 'defaults, skipping removed devices');
  const byAccount = resolveWorkflowTargets(workflow, { deviceIds: ['d1'], accountIds: ['a1', 'a2'] }, { accounts, exists });
  assert.deepEqual(byAccount.deviceIds, ['d1', 'd2']);
  assert.match(byAccount.notes.d2, /小红书 账号「walker」、抖音 账号「walker_dy」。操作前核对/);
  assert.throws(() => resolveWorkflowTargets(workflow, { accountIds: ['a3'] }, { accounts }), /还没有绑定设备/);
  assert.throws(() => resolveWorkflowTargets(workflow, { accountIds: ['zz'] }, { accounts }), /找不到账号/);
  assert.throws(() => resolveWorkflowTargets({ name: '无默认', deviceIds: [] }, {}, { accounts }), /没有默认设备/);
});

function scriptedAgent({ store, root, script, onEvent }) {
  let step = 0;
  const model = new MockLanguageModelV4({
    doGenerate: async () => {
      const next = script[step++];
      if (!next) return { content: [{ type: 'text', text: 'done' }], finishReason: { unified: 'stop', raw: 'stop' }, usage, warnings: [] };
      return { content: [{ type: 'tool-call', toolCallId: `c${step}`, toolName: next[0], input: JSON.stringify(next[1] ?? {}) }],
        finishReason: { unified: 'tool-calls', raw: 'tool_calls' }, usage, warnings: [] };
    },
  });
  return createDeviceAgent({
    store, changed: () => {}, image: () => ({ data: 'AAAA', mediaType: 'image/jpeg' }), onEvent,
    providers: { resolve: () => ({ api: 'responses' }) }, modelFor: () => model,
    describe: deviceId => ({ name: deviceId, tools: ['tap'] }),
    workspaceFor: id => createWorkspace({ root: join(root, id), image: { convert: async () => ({}) } }),
    reserve() { throw new Error('phone not needed'); },
  });
}

async function waitFor(check) {
  for (let i = 0; i < 200; i++) {
    const value = check();
    if (value) return value;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  throw new Error('timed out');
}

test('the AI can ask a question that an outside caller answers, and callbacks report each wait and the end', async () => {
  const root = await mkdtemp(join(tmpdir(), 'agenmobi-wf-'));
  const store = memoryStore({ deviceAgentRuns: [] });
  const events = [];
  const agent = scriptedAgent({ store, root, onEvent: (url, event, run) => events.push([url, event, run.status]), script: [
    ['ask_user', { question: '发到哪个账号？' }],
    ['request_confirmation', { summary: '发布到主号' }],
    ['finish_task', { status: 'succeeded', message: '已发布' }],
  ] });
  const { accepted, done } = await agent.start({ deviceId: 'd1', prompt: '发了', source: 'external', callbackUrl: 'http://127.0.0.1:9/hook' });

  const question = await waitFor(() => agent.get(accepted.id).confirmation);
  assert.equal(question.kind, 'question');
  assert.throws(() => agent.confirm(accepted.id, question.id, true, { answer: ' ', external: true }), /请填写回答/);
  agent.confirm(accepted.id, question.id, true, { answer: '主号', external: true });

  const approval = await waitFor(() => { const pending = agent.get(accepted.id).confirmation; return pending?.id !== question.id && pending; });
  assert.throws(() => agent.confirm(accepted.id, approval.id, true, { external: true }), /不允许外部调用方批准/,
    'outside callers cannot approve unless the workflow allows it');
  agent.confirm(accepted.id, approval.id, true);

  const result = await done;
  assert.equal(result.status, 'succeeded');
  assert.deepEqual(result.answers, [{ question: '发到哪个账号？', answer: '主号' }]);
  assert.deepEqual(events.map(([, event]) => event), ['run.needs_input', 'run.waiting_approval', 'run.finished']);
  assert.equal(events[0][0], 'http://127.0.0.1:9/hook');
});

test('a workflow that allows outside approval can be approved by the caller', async () => {
  const root = await mkdtemp(join(tmpdir(), 'agenmobi-wf-'));
  const store = memoryStore({ deviceAgentRuns: [] });
  const agent = scriptedAgent({ store, root, script: [
    ['request_confirmation', { summary: '发布' }], ['finish_task', { status: 'succeeded', message: 'ok' }],
  ] });
  const { accepted, done } = await agent.start({ deviceId: 'd1', prompt: '发了', source: 'external', externalApproval: true });
  const pending = await waitFor(() => agent.get(accepted.id).confirmation);
  agent.confirm(accepted.id, pending.id, true, { external: true });
  assert.equal((await done).status, 'succeeded');
});

test('the HTTP API accepts uploaded files, answers and run listings', async () => {
  const token = 'am_test_token_2';
  const calls = {};
  const port = 48_000 + Math.floor(Math.random() * 1000);
  const api = createWorkflowApi({ port, tokenHash: () => hashToken(token), handlers: {
    listWorkflows: () => ({ workflows: [] }), listDevices: () => ({ devices: [] }),
    run: args => { calls.run = args; return { runs: [] }; },
    get: runId => ({ id: runId }), cancel: runId => ({ id: runId }),
    respond: args => { calls.respond = args; return { responded: true }; },
    listRuns: args => { calls.listRuns = args; return { runs: [] }; },
  } });
  await api.start();
  try {
    const base = `http://127.0.0.1:${port}`;
    const auth = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
    const body = { accountIds: ['a1'], attachments: [{ name: 'post.md', base64: Buffer.from('# 标题').toString('base64') }], callbackUrl: 'https://example.com/hook' };
    assert.equal((await fetch(`${base}/v1/workflows/w1/runs`, { method: 'POST', headers: auth, body: JSON.stringify(body) })).status, 202);
    assert.deepEqual(calls.run, { workflow: 'w1', ...body });

    const runId = '3cf7aafc-0000-4000-8000-000000000003';
    assert.equal((await fetch(`${base}/v1/runs/${runId}/respond`, { method: 'POST', headers: auth, body: JSON.stringify({ answer: '主号' }) })).status, 200);
    assert.deepEqual(calls.respond, { runId, answer: '主号' });
    assert.equal((await fetch(`${base}/v1/runs/${runId}/respond`, { method: 'POST', headers: auth, body: '{}' })).status, 400);

    await fetch(`${base}/v1/runs?workflow=${encodeURIComponent('发图文')}&limit=5`, { headers: auth });
    assert.deepEqual(calls.listRuns, { workflow: '发图文', limit: 5 });
  } finally {
    await api.stop();
  }
});
