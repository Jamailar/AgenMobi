import test from 'node:test';
import assert from 'node:assert/strict';
import { fillTemplate, templateVariables } from '../src/shared/agent-template.mjs';
import { createDeviceAgentSchedules, nextDeviceAgentRun } from '../src/main/device-agent-schedules.mjs';
import { createDeviceAgent } from '../src/main/device-agent.mjs';
import { createWorkspace } from '../src/main/workspace.mjs';
import { xhsVideoPreset } from '../src/main/xhs-video-preset.mjs';
import { MockLanguageModelV4 } from 'ai/test';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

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

test('template variables are detected once and filled', () => {
  assert.deepEqual(templateVariables('在{{平台}}搜索{{ 关键词 }}，再回到{{平台}}'), ['平台', '关键词']);
  assert.deepEqual(fillTemplate('搜索{{关键词}}', { 关键词: ' 咖啡 ' }), { prompt: '搜索咖啡', missing: [] });
  assert.deepEqual(fillTemplate('搜索{{关键词}}', {}).missing, ['关键词']);
});

test('weekly schedules run on each chosen day and accept the legacy single day', () => {
  const monday = new Date(2026, 10, 16, 10, 0); // Monday 10:00 local
  const next = new Date(nextDeviceAgentRun({ frequency: 'weekly', time: '09:00', weekdays: [1, 3] }, monday));
  assert.equal(next.getDay(), 3);
  assert.equal(next.getHours(), 9);
  const legacy = new Date(nextDeviceAgentRun({ frequency: 'weekly', time: '09:00', weekday: 5 }, monday));
  assert.equal(legacy.getDay(), 5);
});

test('schedules fill variables, migrate weekday and can run immediately', async () => {
  const store = memoryStore({
    devices: [{ id: 'd1' }], airplaySlots: [],
    deviceAgentTemplates: [{ id: 't1', name: '搜索', prompt: '搜索{{关键词}}' }],
    deviceAgentSchedules: [{ id: 's0', deviceId: 'd1', templateId: 't1', frequency: 'weekly', weekday: 2, time: '08:00', enabled: false, variables: { 关键词: '茶' } }],
  });
  const started = [];
  const schedules = createDeviceAgentSchedules({ store, start: async request => { started.push(request); return { status: 'succeeded', message: 'ok' }; } });
  await schedules.init();
  assert.deepEqual(store.read().deviceAgentSchedules[0].weekdays, [2]);
  assert.equal('weekday' in store.read().deviceAgentSchedules[0], false);

  await assert.rejects(schedules.saveSchedule({ deviceId: 'd1', templateId: 't1', frequency: 'daily', time: '09:00', enabled: true }),
    /关键词/);
  const saved = await schedules.saveSchedule({ deviceId: 'd1', templateId: 't1', frequency: 'weekly', weekdays: [5, 1, 1], time: '09:00',
    enabled: true, variables: { 关键词: '咖啡' } });
  assert.deepEqual(saved.weekdays, [1, 5]);
  assert.ok(saved.nextRunAt);

  await schedules.runNow(saved.id);
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(started[0].prompt, '搜索咖啡');
  assert.equal(started[0].scheduleId, saved.id);
  const after = store.read().deviceAgentSchedules.find(item => item.id === saved.id);
  assert.equal(after.lastStatus, 'succeeded');
  assert.equal(after.nextRunAt, saved.nextRunAt, 'running now keeps the regular occurrence');
  assert.equal(store.read().deviceAgentTemplates[0].useCount, 1);
  await schedules.stop();
});

function harness({ store, reserved = [], script, root }) {
  let step = 0;
  const calls = [];
  const model = script && new MockLanguageModelV4({
    doGenerate: async () => {
      const next = script[step++];
      if (!next) return { content: [{ type: 'text', text: 'done' }], finishReason: { unified: 'stop', raw: 'stop' }, usage, warnings: [] };
      return { content: [{ type: 'tool-call', toolCallId: `c${step}`, toolName: next[0], input: JSON.stringify(next[1] ?? {}) }],
        finishReason: { unified: 'tool-calls', raw: 'tool_calls' }, usage, warnings: [] };
    },
  });
  const agent = createDeviceAgent({
    store, changed: () => {}, image: () => ({ data: 'AAAA', mediaType: 'image/jpeg' }),
    providers: { resolve: () => ({ api: 'responses' }) },
    modelFor: () => model ?? {},
    describe: deviceId => ({ name: deviceId, tools: ['tap', 'send_images', 'get_job'] }),
    workspaceFor: id => createWorkspace({ root: join(root, id), image: { convert: async () => ({ data: Buffer.from('jpg'), width: 10, height: 10 }) } }),
    reserve(deviceId) {
      reserved.push(deviceId);
      return { name: deviceId, tools: ['tap'], check() {}, release() {}, call: async (name, args) => {
        calls.push([name, args]);
        if (name === 'get_screen') return { snapshotId: 's1', width: 100, height: 200, expiresAt: new Date(Date.now() + 30_000).toISOString() };
        if (name === 'send_images') return { jobId: 'j1' };
        if (name === 'get_job') return { status: 'succeeded' };
        return {};
      } };
    },
  });
  return { agent, calls };
}
const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } };

test('继续 resumes the same preset run with its original staged video and stops on unknown UI', async () => {
  const store = memoryStore({ deviceAgentRuns: [] });
  const root = await mkdtemp(join(tmpdir(), 'agenmobi-xhs-resume-'));
  const video = join(root, 'video.mp4');
  await writeFile(video, 'fake video fixture');
  const calls = [];
  const agent = createDeviceAgent({
    store, changed() {}, providers: { resolve: () => ({ api: 'responses' }) }, modelFor: () => ({}),
    describe: () => ({ name: 'Android', tools: ['send_media', 'get_ui_tree', 'tap', 'type_text', 'press_key', 'launch_app', 'get_job'] }),
    workspaceFor: id => createWorkspace({ root: join(root, id) }),
    reserve: () => ({ check() {}, release() {}, async call(name, args) {
      calls.push([name, args]);
      if (name === 'send_media') return { jobId: 'video-job' };
      if (name === 'get_job') return { status: 'succeeded', items: [{ mediaUri: 'content://video/1', filename: 'staged.mp4', durationMs: 5000 }] };
      if (name === 'get_screen') return { snapshotId: 'fresh' };
      if (name === 'get_ui_tree') return { packageName: 'com.xingin.xhs', activity: 'Unknown', nodes: [] };
      throw new Error('Unknown page must not dispatch any input');
    } }),
  });
  const first = await agent.start({ deviceId: 'android', templateId: xhsVideoPreset.id,
    files: [video], variables: { 账号: '测试账号', 标题: '旅行', 正文: '第一行\n第二行', 内容声明: '内容为自行拍摄' },
    prompt: '目标账号：测试账号\n标题：旅行\n正文：第一行\n第二行\n\n操作步骤：这部分不能进入正文' });
  const paused = await first.done;
  assert.equal(paused.status, 'blocked');
  assert.equal(paused.checkpoint.resumable, true);
  const resumed = await agent.start({ deviceId: 'android', prompt: '继续' });
  assert.equal(resumed.accepted.id, first.accepted.id);
  assert.equal((await resumed.done).checkpoint.resumable, true);
  assert.equal(store.read().deviceAgentRuns.length, 1);
  assert.equal(paused.plan.body, '第一行\n第二行');
  assert.equal(calls.filter(([name]) => name === 'send_media').length, 1);
  assert.equal(calls.filter(([name]) => name === 'get_screen').length, 2);
});

test('a supported 小红书 intent forces discovery and hides unrestricted touches before dispatch', async () => {
  const store = memoryStore({ deviceAgentRuns: [] });
  const root = await mkdtemp(join(tmpdir(), 'agenmobi-app-operation-'));
  const sent = [];
  const mock = new MockLanguageModelV4({ doGenerate: async ({ tools }) => {
    sent.push(tools.map(item => item.name));
    const toolName = sent.length === 1 ? 'find_app_operations' : 'xhs_set_declaration';
    return { content: [{ type: 'tool-call', toolCallId: `tool${sent.length}`, toolName,
      input: JSON.stringify(sent.length === 1 ? { query: '声明' } : { declaration: '无需声明' }) }],
    finishReason: { unified: 'tool-calls', raw: 'tool_calls' }, usage, warnings: [] };
  } });
  const calls = [];
  const agent = createDeviceAgent({
    store, changed() {}, providers: { resolve: () => ({ api: 'responses' }) }, modelFor: () => mock,
    describe: () => ({ name: 'Android', tools: ['get_ui_tree', 'tap', 'press_key'] }),
    workspaceFor: id => createWorkspace({ root: join(root, id) }),
    reserve: () => ({ check() {}, release() {}, async call(name) {
      calls.push(name);
      if (name === 'get_screen') return { snapshotId: 'fresh' };
      if (name === 'get_ui_tree') return { packageName: 'unknown.app', nodes: [] };
      throw Error('Unknown UI must never dispatch a touch');
    } }),
  });
  const task = await agent.start({ deviceId: 'android', prompt: '在小红书设置内容声明为无需声明' });
  const result = await task.done;
  assert.deepEqual(sent[0], ['find_app_operations']);
  assert.ok(sent[1].includes('xhs_set_declaration'));
  assert.ok(!sent[1].includes('tap'));
  assert.deepEqual(calls, ['get_screen', 'get_ui_tree']);
  assert.equal(result.status, 'blocked');
  assert.equal(result.checkpoint.resumable, true);
});

test('device agent queues runs per device and beyond concurrency limit, and cancels queued runs', async () => {
  const store = memoryStore({ deviceAgentRuns: [] });
  const reserved = [];
  const root = await mkdtemp(join(tmpdir(), 'agenmobi-test-'));
  const { agent } = harness({ store, reserved, root });
  // Without a real model the run fails quickly; what matters here is the queue bookkeeping.
  const first = await agent.start({ deviceId: 'a', prompt: '1' });
  const second = await agent.start({ deviceId: 'b', prompt: '2' });
  const third = await agent.start({ deviceId: 'c', prompt: '3' });
  assert.equal(first.accepted.status, 'running');
  assert.equal(second.accepted.status, 'running');
  assert.equal(third.accepted.status, 'queued');
  const queuedSameDevice = await agent.start({ deviceId: 'a', prompt: 'again' });
  assert.equal(queuedSameDevice.accepted.status, 'queued');
  assert.equal(queuedSameDevice.accepted.queuePosition, 1);
  const queuedSameDevice2 = await agent.start({ deviceId: 'a', prompt: 'third on a' });
  assert.equal(queuedSameDevice2.accepted.status, 'queued');
  assert.equal(queuedSameDevice2.accepted.queuePosition, 2);
  await agent.cancel(queuedSameDevice2.accepted.id);
  const cancelledSame = await queuedSameDevice2.done;
  assert.equal(cancelledSame.status, 'cancelled');
  await Promise.all([first.done, second.done, third.done, queuedSameDevice.done]);
  assert.deepEqual(reserved, [], 'a run that never touches the phone never reserves it');
  assert.ok(store.read().deviceAgentRuns.every(run => run.finishedAt));

  const fourth = await agent.start({ deviceId: 'd', prompt: '4' });
  const fifth = await agent.start({ deviceId: 'e', prompt: '5' });
  const sixth = await agent.start({ deviceId: 'f', prompt: '6' });
  assert.equal(sixth.accepted.status, 'queued');
  await agent.cancel(sixth.accepted.id);
  const cancelled = await sixth.done;
  assert.equal(cancelled.status, 'cancelled');
  await Promise.all([fourth.done, fifth.done]);
  assert.ok(!reserved.includes('f'));

  await agent.clearHistory('a');
  assert.ok(!store.read().deviceAgentRuns.some(run => run.deviceId === 'a'));
});

test('device agent never overlaps same-device runs and avoids head-of-line blocking for idle devices', async () => {
  const store = memoryStore({ deviceAgentRuns: [] });
  const root = await mkdtemp(join(tmpdir(), 'agenmobi-queue-order-'));
  const events = [];
  let signalA1Started;
  const a1Started = new Promise(resolve => { signalA1Started = resolve; });
  let releaseA1;
  const model = new MockLanguageModelV4({
    doGenerate: async opts => {
      const promptText = JSON.stringify(opts.prompt);
      if (promptText.includes('first-a')) {
        events.push('a1:start');
        signalA1Started();
        await new Promise(resolve => { releaseA1 = resolve; });
        events.push('a1:end');
      } else if (promptText.includes('second-a')) {
        events.push('a2:start');
      } else if (promptText.includes('idle-b')) {
        events.push('b1:start');
      }
      return { content: [{ type: 'text', text: 'ok' }], finishReason: { unified: 'stop', raw: 'stop' }, usage, warnings: [] };
    },
  });
  const agent = createDeviceAgent({
    store, changed: () => {}, providers: { resolve: () => ({ api: 'responses' }) }, modelFor: () => model,
    describe: deviceId => ({ name: deviceId, tools: ['tap'] }),
    workspaceFor: id => createWorkspace({ root: join(root, id) }),
    reserve: () => ({ check() {}, release() {}, call: async () => ({}) }),
  });

  const a1 = await agent.start({ deviceId: 'a', prompt: 'first-a' });
  const a2 = await agent.start({ deviceId: 'a', prompt: 'second-a' });
  const b1 = await agent.start({ deviceId: 'b', prompt: 'idle-b' });
  assert.equal(a1.accepted.status, 'running');
  assert.equal(a2.accepted.status, 'queued');
  assert.equal(a2.accepted.queuePosition, 1);
  assert.equal(b1.accepted.status, 'running', 'idle device starts immediately without waiting behind device a');

  await Promise.all([b1.done, a1Started]);
  assert.equal(events.includes('a2:start'), false, 'second run on device a must wait until first run finishes');
  releaseA1();
  await Promise.all([a1.done, a2.done]);
  assert.ok(events.indexOf('a1:end') < events.indexOf('a2:start'));
});

test('a run reads attachments, waits for plan approval, then takes the phone and sends images', async () => {
  const root = await mkdtemp(join(tmpdir(), 'agenmobi-test-'));
  const source = join(root, 'source');
  await mkdir(source);
  await writeFile(join(source, 'post.md'), '# 周末散步\n沿河走了一圈。');
  await writeFile(join(source, 'a.jpg'), 'jpg');
  const store = memoryStore({ deviceAgentRuns: [] });
  const reserved = [];
  const { agent, calls } = harness({ store, reserved, root, script: [
    ['list_inputs'],
    ['read_file', { path: 'inputs/post.md' }],
    ['tap', { snapshotId: 'x', x: 1, y: 1 }],
    ['submit_plan', { action: '发布小红书图文', title: '周末散步', media: ['inputs/a.jpg'] }],
    ['send_to_phone', { files: ['inputs/a.jpg'] }],
    ['finish_task', { status: 'blocked', message: '演示结束' }],
  ] });
  const { accepted, done } = await agent.start({ deviceId: 'd1', prompt: '发了', approval: 'before_phone',
    files: [join(source, 'post.md'), join(source, 'a.jpg')], urls: ['https://example.com/a'] });
  assert.deepEqual(accepted.attachments.files.map(file => file.path), ['inputs/post.md', 'inputs/a.jpg']);
  assert.deepEqual(accepted.attachments.urls, ['https://example.com/a']);

  let pending;
  for (let i = 0; i < 100 && !(pending = agent.state().find(run => run.id === accepted.id)?.confirmation); i++) await new Promise(r => setTimeout(r, 10));
  assert.equal(pending.kind, 'plan');
  assert.deepEqual(reserved, [], 'phone untouched while preparing and waiting for approval');
  const steps = agent.state().find(run => run.id === accepted.id).steps;
  assert.equal(steps.find(item => item.tool === 'tap').error.includes('submit_plan'), true, 'phone tools refused before approval');
  agent.confirm(accepted.id, pending.id, true);

  const result = await done;
  assert.equal(result.status, 'blocked');
  assert.deepEqual(reserved, ['d1']);
  const sent = calls.find(([name]) => name === 'send_images')[1].files;
  assert.equal(sent.length, 1);
  assert.ok(sent[0].endsWith(join(accepted.id, 'inputs', 'a.jpg')));
  assert.equal(result.plan.approved, true);
  assert.equal(store.read().deviceAgentRuns[0].plan.title, '周末散步');
});

test('a rejected plan stops the run without touching the phone', async () => {
  const root = await mkdtemp(join(tmpdir(), 'agenmobi-test-'));
  const store = memoryStore({ deviceAgentRuns: [] });
  const reserved = [];
  const { agent } = harness({ store, reserved, root, script: [['submit_plan', { action: '发布' }], ['tap', { snapshotId: 'x', x: 1, y: 1 }]] });
  const { accepted, done } = await agent.start({ deviceId: 'd1', prompt: '发了', approval: 'before_phone' });
  let pending;
  for (let i = 0; i < 100 && !(pending = agent.state().find(run => run.id === accepted.id)?.confirmation); i++) await new Promise(r => setTimeout(r, 10));
  agent.confirm(accepted.id, pending.id, false);
  const result = await done;
  assert.equal(result.status, 'blocked');
  assert.deepEqual(reserved, []);
});
