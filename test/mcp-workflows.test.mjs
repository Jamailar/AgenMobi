import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { workflowTools } from '../src/shared/contracts.mjs';
import { startLocalRpc } from '../src/main/local-rpc.mjs';
import { createDeviceAgentSchedules } from '../src/main/device-agent-schedules.mjs';
import { xhsVideoPreset } from '../src/main/xhs-video-preset.mjs';
import { prepareWorkflowPrompt } from '../src/main/xhs-declaration.mjs';
import { resolveWorkflowTargets } from '../src/main/workflow-targets.mjs';

const bridge = fileURLToPath(new URL('../src/mcp/index.mjs', import.meta.url));

function memoryStore(data) {
  let current = structuredClone(data);
  return { read: () => current, async update(mutate) { const draft = structuredClone(current); const result = mutate(draft); current = draft; return result; } };
}

/** A minimal MCP client over the bridge's stdio. */
function mcpClient(env) {
  const child = spawn(process.execPath, [bridge], { env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'inherit'] });
  const pending = new Map();
  let buffer = '';
  let nextId = 1;
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', chunk => {
    buffer += chunk;
    for (let end; (end = buffer.indexOf('\n')) !== -1;) {
      const message = JSON.parse(buffer.slice(0, end));
      buffer = buffer.slice(end + 1);
      pending.get(message.id)?.(message);
      pending.delete(message.id);
    }
  });
  const request = (method, params) => new Promise(resolve => {
    const id = nextId++;
    pending.set(id, resolve);
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
  const call = async (name, args) => {
    const response = await request('tools/call', { name, arguments: args });
    const result = response.result;
    return { isError: Boolean(result.isError), body: JSON.parse(result.content[0].text) };
  };
  return { request, call, notify: (method, params) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n'), close: () => child.kill() };
}

for (const protocolVersion of ['2024-11-05', '2025-06-18']) {
  test(`MCP ${protocolVersion} discovers live A2A capabilities without adding tools or inventing an offline card`, { timeout: 15_000 }, async () => {
    const dir = await mkdtemp(join(tmpdir(), 'agenmobi-mcp-card-'));
    const rendezvous = join(dir, 'rendezvous');
    const requests = [];
    let card = { name: 'AgenMobi', version: '1', supportedInterfaces: [{ url: 'http://127.0.0.1:49111/a2a', protocolBinding: 'JSONRPC', protocolVersion: '1.0' }], skills: [{ id: 'video', name: 'Video task' }] };
    let a2aRunning = true;
    const stop = await startLocalRpc({ rendezvous, onDisconnect: () => {}, request: async (_client, method, params) => {
      requests.push({ method, params });
      assert.equal(method, 'get_a2a_agent_card');
      assert.deepEqual(params, {});
      if (!a2aRunning) throw Object.assign(new Error('A2A 服务未运行'), { code: 'A2A_NOT_RUNNING' });
      return card;
    } });
    const client = mcpClient({ AGENMOBI_SOCKET: '', AGENMOBI_RENDEZVOUS: rendezvous });
    try {
      const init = await client.request('initialize', { protocolVersion, capabilities: {}, clientInfo: { name: 'test', version: '1' } });
      assert.equal(init.result.protocolVersion, protocolVersion);
      assert.ok(init.result.capabilities.resources);
      assert.match(init.result.instructions, /^目标级任务优先交给 AgenMobi A2A Agent/);
      assert.match(init.result.instructions, /agenmobi:\/\/agent-card/);
      assert.match(init.result.instructions, /已声明的 skill.*A2A SendMessage/);
      assert.match(init.result.instructions, /http:\/\/127\.0\.0\.1:47380\/\.well-known\/agent-card\.json/);
      assert.ok(init.result.instructions.indexOf('A2A SendMessage') < init.result.instructions.indexOf('run_workflow'));
      assert.ok(init.result.instructions.indexOf('run_workflow') < init.result.instructions.indexOf('get_screen'));
      client.notify('notifications/initialized');

      const tools = (await client.request('tools/list')).result.tools;
      assert.equal(tools.length, 24);
      assert.equal(tools.some(tool => tool.name === 'get_a2a_agent_card'), false);
      for (const name of ['list_devices', 'list_workflows']) {
        const description = tools.find(tool => tool.name === name).description;
        assert.match(description, /agenmobi:\/\/agent-card/);
        assert.match(description, /已声明 skill.*A2A SendMessage/);
        assert.match(description, /run_workflow.*精细操作/);
      }
      const resources = (await client.request('resources/list')).result.resources;
      assert.equal(resources.length, 1);
      assert.equal(resources[0].uri, 'agenmobi://agent-card');
      assert.equal(resources[0].mimeType, 'application/json');
      assert.equal(requests.length, 0, 'discovery does not contact or control the phone');

      const read = () => client.request('resources/read', { uri: 'agenmobi://agent-card' });
      const first = (await read()).result.contents[0];
      assert.equal(first.uri, 'agenmobi://agent-card');
      assert.equal(first.mimeType, 'application/json');
      assert.deepEqual(JSON.parse(first.text), card);
      card = { ...card, version: '2', skills: [{ id: 'workflow', name: 'Saved workflow' }] };
      assert.deepEqual(JSON.parse((await read()).result.contents[0].text), card, 'reads reflect the running host instead of a cached card');
      assert.equal(requests.length, 2);

      a2aRunning = false;
      const disabled = await read();
      assert.equal(disabled.result, undefined);
      assert.equal(disabled.error.data.code, 'A2A_NOT_RUNNING');
      await stop();
      const offline = await read();
      assert.equal(offline.result, undefined);
      assert.ok(['APP_NOT_RUNNING', 'CONNECTION_LOST'].includes(offline.error.data.code));
      assert.equal((await read()).error.data.code, 'APP_NOT_RUNNING');
    } finally {
      client.close();
      await stop();
      await rm(dir, { recursive: true, force: true });
    }
  });
}

test('an outside MCP client lists saved workflows and triggers one on chosen devices or accounts', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'agenmobi-mcp-'));
  const store = memoryStore({ devices: [{ id: 'd1' }, { id: 'd2' }], deviceAgentTemplates: [] });
  const workflows = createDeviceAgentSchedules({ store, start: async () => ({ status: 'succeeded' }) });
  const saved = await workflows.saveTemplate({ name: '发小红书图文', prompt: '发到{{账号}}', steps: [{ title: '打开小红书' }, { title: '发布' }], deviceIds: ['d1'] });
  const accounts = [{ accountId: 'a1', platform: 'xiaohongshu', platformName: '小红书', handle: 'walker', deviceId: 'd2' }];
  const started = [];

  // Stands in for the desktop app's coordinator: same validation and target rules as src/main/index.mjs.
  const stop = await startLocalRpc({
    rendezvous: join(dir, 'rendezvous'), onDisconnect: () => {},
    request: async (_client, name, input) => {
      const parsed = workflowTools[name].params.safeParse(input);
      if (!parsed.success) throw Object.assign(new Error('参数无效'), { code: 'INVALID_ARGUMENT' });
      const args = parsed.data;
      if (name === 'list_workflows') return { workflows: workflows.state().templates.map(({ id, name: title, steps, variables, deviceIds }) => ({ id, name: title, steps, variables, deviceIds })) };
      if (name === 'respond_workflow_run') return { received: args };
      if (name === 'resume_workflow_run') return { id: args.runId, status: 'running' };
      if (name === 'list_workflow_run_events') return { events: [{ seq: (args.afterSeq ?? 0) + 1, event: 'run.finished' }] };
      if (name === 'run_workflow') {
        const template = workflows.findTemplate(args.workflow);
        const targets = resolveWorkflowTargets(template, args, { accounts });
        const xiaohongshu = accounts.some(account => account.platform === 'xiaohongshu' && args.accountIds?.includes(account.accountId));
        const { declaration } = prepareWorkflowPrompt(template, { ...args, xiaohongshu });
        started.push({ workflowId: template.id, ...targets, message: args.message, variables: args.variables, declaration });
        return { workflow: { id: template.id, name: template.name }, runs: targets.deviceIds.map((deviceId, index) => ({ runId: `r${index}`, deviceId, status: 'queued' })), failed: [] };
      }
      throw Object.assign(new Error('unexpected'), { code: 'INVALID_ARGUMENT' });
    },
  });
  const client = mcpClient({ AGENMOBI_RENDEZVOUS: join(dir, 'rendezvous') });
  try {
    const init = await client.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
    assert.match(init.result.instructions, /run_workflow 定向/);
    client.notify('notifications/initialized');
    const names = (await client.request('tools/list')).result.tools.map(tool => tool.name);
    for (const name of Object.keys(workflowTools)) assert.ok(names.includes(name), `${name} is exposed`);

    const listed = await client.call('list_workflows', {});
    assert.equal(listed.isError, false);
    assert.deepEqual(listed.body.workflows.map(item => [item.id, item.name, item.steps.length, item.variables]), [
      [xhsVideoPreset.id, xhsVideoPreset.name, xhsVideoPreset.steps.length, ['账号', '标题', '正文', '内容声明']],
      [saved.id, '发小红书图文', 2, ['账号']],
    ]);

    // Named workflow, default devices.
    const byDefault = await client.call('run_workflow', { workflow: '发小红书图文', message: '今天的内容', variables: { 账号: '主号', 内容来源: '自行拍摄' } });
    assert.deepEqual(byDefault.body.runs.map(run => run.deviceId), ['d1']);
    // By id, targeted at an account's phone.
    const byAccount = await client.call('run_workflow', { workflow: saved.id, accountIds: ['a1'], variables: { 账号: 'walker', 内容声明: '内容为转载' } });
    assert.deepEqual(byAccount.body.runs.map(run => run.deviceId), ['d2']);
    assert.match(started[1].notes.d2, /walker/);
    assert.equal(started[0].message, '今天的内容');
    assert.deepEqual(started.map(run => run.declaration), ['内容为自行拍摄', '内容为转载']);
    // No declaration named: the workflow still starts and simply leaves the declaration unset.
    const undeclared = await client.call('run_workflow', { workflow: '发小红书图文', variables: { 账号: '主号' } });
    assert.equal(undeclared.isError, false);
    assert.equal(started.at(-1).declaration, undefined);

    const unknown = await client.call('run_workflow', { workflow: '不存在的', deviceIds: ['d1'] });
    assert.equal(unknown.isError, true);
    assert.match(unknown.body.message, /找不到工作流/);
    assert.match(unknown.body.hint, /list_workflows/);

    const runId = '3cf7aafc-0000-4000-8000-000000000003';
    const response = { runId, interactionId: '3cf7aafc-0000-4000-8000-000000000004', revision: 1,
      replyId: '3cf7aafc-0000-4000-8000-000000000005', answer: { topic: '早餐', title: '今天的早餐', body: '热粥和面包' } };
    const replied = await client.call('respond_workflow_run', response);
    assert.equal(replied.isError, false);
    assert.deepEqual(replied.body.received, response);
    assert.equal((await client.call('resume_workflow_run', { runId })).body.status, 'running');
    assert.deepEqual((await client.call('list_workflow_run_events', { runId, afterSeq: 2 })).body.events, [{ seq: 3, event: 'run.finished' }]);
  } finally {
    client.close();
    await stop();
  }
});
