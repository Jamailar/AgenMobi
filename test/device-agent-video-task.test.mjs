import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { MockLanguageModelV4 } from 'ai/test';
import { createDeviceAgent } from '../src/main/device-agent.mjs';
import { saveVideoTaskEvidence, videoTaskResult } from '../src/main/video-task.mjs';
import { createHash } from 'node:crypto';
import { createWorkspace } from '../src/main/workspace.mjs';

function memoryStore() {
  let data = { deviceAgentRuns: [], events: [] };
  let pending = Promise.resolve();
  return { read: () => data, update(fn) {
    const next = pending.then(() => { const draft = structuredClone(data); fn(draft); data = draft; });
    pending = next.catch(() => {}); return next;
  } };
}
const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } };
async function fixture(t, { filename = '0123456789abcdef.mp4', model } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'agenmobi-durable-video-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = join(root, filename);
  await writeFile(file, 'fake MP4');
  const store = memoryStore();
  const calls = [];
  let releases = 0;
  let offline = false;
  const options = { store, changed() {}, providers: { resolve: () => ({ api: 'responses' }) }, modelFor: () => model ?? {},
    describe: () => {
      if (offline) throw Object.assign(new Error('手机离线'), { code: 'DEVICE_OFFLINE' });
      return { name: 'Phone', tools: ['send_media', 'get_ui_tree', 'tap', 'type_text', 'press_key', 'launch_app', 'get_job'] };
    },
    workspaceFor: id => createWorkspace({ root: join(root, id) }),
    queueEvent(draft, run, event) {
      assert.equal(draft.deviceAgentRuns.find(item => item.id === run.id)?.status, run.status, 'event shares committed transition');
      draft.events.push(structuredClone({ run, event }));
    },
    onEventsReady() { assert.ok(store.read().events.length, 'delivery only after commit'); },
    reserve: () => ({ check() {}, release() { releases++; }, async call(name) {
      calls.push(name);
      if (name === 'send_media') return { jobId: 'j1' };
      if (name === 'get_job') return { status: 'succeeded', items: [{ mediaUri: 'content://video/1', filename: 'video.mp4', durationMs: 5000 }] };
      if (name === 'get_screen') return { snapshotId: 'fresh' };
      if (name === 'get_ui_tree') return { packageName: 'com.xingin.xhs', activity: 'Unknown', nodes: [] };
      throw Error('No input allowed on unknown UI');
    } }),
  };
  const create = () => createDeviceAgent(options);
  const request = { deviceId: 'phone', source: 'mcp', files: [file], callbackUrl: 'https://example.com/events',
    variables: { 内容声明: '内容为自行拍摄' }, requestId: 'request-1',
    videoTask: { account: '示例账号', accountId: 'account-1', requestFingerprint: 'fingerprint' } };
  return { agent: create(), create, store, calls, request, releases: () => releases, setOffline: value => { offline = value; } };
}
async function paused(agent, id) {
  for (let attempt = 0; attempt < 100; attempt++) {
    const run = agent.get(id);
    if (run.status === 'blocked' && run.confirmation) return run;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  assert.fail('task did not pause');
}

test('first clarification survives restart, releases execution and keeps callback and atomic events', async t => {
  const f = await fixture(t);
  const task = await f.agent.start(f.request);
  const first = await task.done;
  assert.equal(first.result.stage, 'needs_input');
  assert.equal(first.result.published, false);
  assert.equal(first.confirmation.kind, 'question');
  assert.equal(first.confirmation.revision, 1);
  assert.equal(first.finishedAt, undefined);
  assert.deepEqual(f.calls, []);
  assert.equal(f.store.read().deviceAgentRuns[0].callbackUrl, f.request.callbackUrl);
  assert.equal(f.store.read().videoTaskRequests['request-1'].runId, first.id);
  await f.agent.clearHistory('phone');
  assert.equal(f.agent.get(first.id).confirmation.id, first.confirmation.id);
  // A waiting task does not occupy the phone or either execution slot.
  const another = await f.agent.start({ ...f.request, requestId: 'request-2' });
  assert.equal(another.accepted.status, 'running');
  await another.done;
  await f.agent.stop();
  f.agent = f.create();
  await f.agent.init();
  assert.equal(f.agent.get(first.id).confirmation.id, first.confirmation.id);
  const options = { external: true, replyId: 'reply-1', revision: first.confirmation.revision, fields: { title: '周末露营日常', body: '记录一次轻松的周末露营体验。' } };
  const responses = await Promise.all([
    f.agent.confirm(first.id, first.confirmation.id, true, options),
    f.agent.confirm(first.id, first.confirmation.id, true, options),
  ]);
  assert.equal(responses[0].id, first.id);
  assert.equal(responses[1].id, first.id);
  const next = await paused(f.agent, first.id);
  assert.equal(next.confirmation.kind, 'action');
  assert.equal(next.confirmation.revision, 2);
  assert.equal(next.plan.title, '周末露营日常');
  assert.equal(next.plan.body, '记录一次轻松的周末露营体验。');
  assert.equal(next.result.published, false);
  assert.ok(f.releases() > 0);
  assert.equal(f.calls.filter(name => name === 'send_media').length, 1);
  assert.ok(f.store.read().events.every(item => item.run.callbackUrl === f.request.callbackUrl));
  assert.deepEqual(f.store.read().events.filter(item => item.run.id === first.id).map(item => item.event),
    ['run.started', 'run.needs_input', 'run.started', 'run.needs_input']);
  await assert.rejects(f.agent.confirm(first.id, first.confirmation.id, true, { ...options, replyId: 'reply-2' }), { code: 'INTERACTION_STALE' });
  await assert.rejects(f.agent.confirm(first.id, first.confirmation.id, true, { ...options, fields: { title: '不同标题' } }), { code: 'REPLY_CONFLICT' });
  assert.equal((await f.agent.confirm(first.id, first.confirmation.id, true, options)).confirmation.id, next.confirmation.id);
  await f.agent.cancel(first.id);
  assert.equal(f.agent.get(first.id).status, 'cancelled');
});

test('semantic filename is used by the internal copy model and never grants publication', async t => {
  let input;
  const model = new MockLanguageModelV4({ doGenerate: async args => {
    input = JSON.stringify(args.prompt);
    assert.deepEqual(args.tools.map(tool => tool.name), ['prepare_video_copy']);
    return { content: [{ type: 'tool-call', toolCallId: 'copy', toolName: 'prepare_video_copy', input: JSON.stringify({ title: '咖啡店记录' }) }],
      finishReason: { unified: 'tool-calls', raw: 'tool_calls' }, usage, warnings: [] };
  } });
  const f = await fixture(t, { filename: '周末咖啡店记录.mp4', model });
  const result = await (await f.agent.start(f.request)).done;
  assert.ok(input.includes('周末咖啡店记录'));
  assert.equal(result.plan.title, '咖啡店记录');
  assert.equal(result.plan.body, '周末咖啡店记录');
  assert.equal(result.result.stage, 'needs_manual_action');
  assert.equal(result.result.published, false);
  assert.ok(!f.calls.includes('tap'));
});

test('crash recovery creates a fresh action card and preserves staged media', async t => {
  const f = await fixture(t);
  const first = await (await f.agent.start(f.request)).done;
  await f.store.update(draft => {
    const run = draft.deviceAgentRuns[0];
    run.status = 'running'; run.confirmation = null;
    run.presetState.media = { uri: 'content://video/1', filename: 'video.mp4' };
  });
  const agent = f.create();
  await agent.init();
  const recovered = agent.get(first.id);
  assert.equal(recovered.status, 'blocked');
  assert.equal(recovered.confirmation.kind, 'action');
  assert.equal(recovered.confirmation.revision, 2);
  assert.equal(f.store.read().deviceAgentRuns[0].presetState.media.uri, 'content://video/1');
  assert.equal(f.store.read().events.at(-1).event, 'run.needs_input');
});

test('a video run without a declaration continues without asking about its source', async t => {
  const f = await fixture(t);
  const first = await (await f.agent.start(f.request)).done;
  await f.store.update(draft => {
    const run = draft.deviceAgentRuns[0];
    delete run.videoTask.variables.内容声明;
    delete run.presetState.declarationValue;
    run.confirmation.kind = 'action';
  });
  const agent = f.create();
  await agent.init();
  const resumed = await (await agent.resume('phone', first.id)).done;
  assert.notEqual(resumed.confirmation?.summary, '如需设置小红书内容声明，请指定一个声明选项；不指定则不设置声明。');
  assert.equal(f.store.read().deviceAgentRuns[0].presetState.declarationValue, undefined);
});

test('a reply naming a source sets the declaration and overrides a fixed workflow value', async t => {
  const f = await fixture(t);
  const bound = await (await f.agent.start({ ...f.request, requestId: 'bound-device', variables: {},
    videoTask: { ...f.request.videoTask, requiredDeclaration: '无需声明' } })).done;
  assert.equal(bound.confirmation.kind, 'question');
  await f.agent.confirm(bound.id, bound.confirmation.id, true,
    { external: true, fields: { topic: '一段视频', contentSource: 'AI生成' }, revision: bound.confirmation.revision });
  const next = await paused(f.agent, bound.id);
  assert.equal(next.result.declaration, '含 AI 合成内容');
});

test('publication already dispatched before a restart stays unknown and cannot re-enter the phone workflow', async t => {
  const f = await fixture(t);
  const task = { ...f.request.videoTask, operation: 'xhs_publish_video', workflowId: 'publisher-policy',
    publicationId: 'dispatch-1', mediaKey: 'media-key', requiredDeclaration: '无需声明', xhsAccountId: 'test123' };
  const options = { ...f.request, videoTask: task, variables: { 内容来源: '符合无需声明条件', 标题: '测试', 正文: '测试发布正文' } };
  const blocked = await (await f.agent.start(options)).done;
  const before = f.calls.length;
  await f.store.update(draft => {
    const run = draft.deviceAgentRuns[0];
    run.status = 'running';
    run.confirmation = null;
    run.publishAttempt = { phase: 'compose', snapshotId: 'pre-submit', at: new Date().toISOString() };
  });
  const restarted = f.create();
  await restarted.init();
  const recovered = restarted.get(blocked.id);
  assert.equal(recovered.status, 'unknown');
  assert.equal(recovered.result.stage, 'unknown');
  assert.equal(recovered.result.published, null);
  assert.equal(recovered.result.evidence, undefined);
  assert.equal(recovered.result.retryable, false);
  assert.equal(recovered.checkpoint.resumable, false);
  assert.equal(f.store.read().events.at(-1).event, 'run.finished');
  await assert.rejects(restarted.resume('phone', blocked.id), { code: 'NOT_FOUND' });
  await assert.rejects(restarted.start({ ...options, requestId: 'new-id', videoTask: { ...task, publicationId: 'second-id' } }),
    { code: 'XHS_DUPLICATE_PUBLICATION' });
  assert.equal(f.calls.length, before);
});

test('durable plan approval is enforced externally and survives restart', async t => {
  const f = await fixture(t);
  const first = await (await f.agent.start({ ...f.request, approval: 'before_phone', variables: { ...f.request.variables, 标题: '日常', 正文: '练习日常表达。' } })).done;
  assert.equal(first.confirmation.kind, 'plan');
  assert.deepEqual(f.calls, []);
  const agent = f.create(); await agent.init();
  await assert.rejects(agent.confirm(first.id, first.confirmation.id, true, { external: true }), { code: 'CONTROL_DENIED' });
  await assert.rejects(agent.resume('phone', first.id), { code: 'INVALID_ARGUMENT' });
  await agent.confirm(first.id, first.confirmation.id, true);
  const next = await paused(agent, first.id);
  assert.equal(next.plan.approved, true);
});

test('crash between accepting a reply and continuation keeps the answer recoverable', async t => {
  const f = await fixture(t);
  const first = await (await f.agent.start(f.request)).done;
  // Use a saved reply gap to model a process crash between accepting a response and continuation.
  await f.store.update(draft => {
    const run = draft.deviceAgentRuns[0];
    run.confirmation = null;
    Object.assign(run.videoTask.variables, { 标题: '已保存标题', 正文: '已保存正文' });
    run.replies = { reply: 'accepted' };
  });
  const restarted = f.create();
  await restarted.init();
  const recovered = restarted.get(first.id);
  assert.equal(recovered.confirmation.kind, 'action');
  const next = await restarted.resume('phone', first.id);
  assert.equal((await next.done).plan.title, '已保存标题');
});

test('stopping during model preparation pauses durably without reserving a phone', async t => {
  let started;
  const entered = new Promise(resolve => { started = resolve; });
  const model = new MockLanguageModelV4({ doGenerate: async ({ abortSignal }) => {
    started();
    await new Promise((resolve, reject) => abortSignal.addEventListener('abort', () => reject(abortSignal.reason), { once: true }));
  } });
  const f = await fixture(t, { filename: '周末咖啡店记录.mp4', model });
  const task = await f.agent.start(f.request);
  await entered;
  await f.agent.stop();
  const result = await task.done;
  assert.equal(result.status, 'blocked');
  assert.equal(result.confirmation.kind, 'action');
  assert.equal(result.finishedAt, undefined);
  assert.deepEqual(f.calls, []);
  const restarted = f.create(); await restarted.init();
  assert.equal(restarted.get(result.id).confirmation.id, result.confirmation.id);
});

test('automatic copy is extractive, title obeys twenty characters, and old copy migrates before phone use', async t => {
  const topic = '周末露营清单：轻量装备整理，适合新手参考。';
  const model = new MockLanguageModelV4({ doGenerate: async () => ({
    content: [{ type: 'tool-call', toolCallId: 'bad-copy', toolName: 'prepare_video_copy', input: JSON.stringify({ title: '超长标题测试周末露营轻量装备整理新手入门完整清单指南' }) }],
    finishReason: { unified: 'tool-calls', raw: 'tool_calls' }, usage, warnings: [],
  }) });
  const f = await fixture(t, { model });
  const first = await (await f.agent.start(f.request)).done;
  await f.store.update(draft => {
    const run = draft.deviceAgentRuns[0];
    run.videoTask.variables.主题 = topic;
    run.confirmation.kind = 'action';
    run.presetState.content = { account: '示例账号', title: '超长标题测试周末露营轻量装备整理新手入门完整清单指南', body: '记录装备入门和选购。' };
    run.plan = { title: run.presetState.content.title, body: run.presetState.content.body };
  });
  const result = await (await f.agent.resume('phone', first.id)).done;
  assert.equal(result.plan.body, topic);
  assert.ok([...result.plan.title].length <= 20);
  assert.ok(topic.includes(result.plan.title));
  assert.ok(!result.plan.body.includes('选购'));
  assert.equal(f.store.read().deviceAgentRuns[0].presetState.copyPolicyVersion, 2);
});

test('explicit overlong title asks for correction without truncating or touching the phone', async t => {
  const f = await fixture(t);
  const title = '一'.repeat(21);
  const first = await (await f.agent.start({ ...f.request, variables: { ...f.request.variables, title, body: '事实原文。' } })).done;
  assert.equal(first.confirmation.kind, 'question');
  assert.ok(first.message.includes('20'));
  assert.equal(f.store.read().deviceAgentRuns[0].videoTask.variables.标题, title);
  assert.deepEqual(f.calls, []);
  await f.agent.confirm(first.id, first.confirmation.id, true, { fields: { title: '修正标题' }, replyId: 'shorter' });
  const next = await paused(f.agent, first.id);
  assert.equal(next.plan.title, '修正标题');
  assert.equal(next.plan.body, '事实原文。');
});

test('accepted reply while offline yields a fresh externally actionable card and can resume later', async t => {
  const f = await fixture(t);
  const first = await (await f.agent.start(f.request)).done;
  f.setOffline(true);
  const options = { external: true, replyId: 'offline-reply', fields: { title: '保存标题', body: '保存正文。' } };
  const offline = await f.agent.confirm(first.id, first.confirmation.id, true, options);
  assert.equal(offline.confirmation.kind, 'action');
  assert.notEqual(offline.confirmation.id, first.confirmation.id);
  assert.ok(offline.message.includes('回答已保存'));
  const restarted = f.create(); await restarted.init();
  assert.equal((await restarted.confirm(first.id, first.confirmation.id, true, options)).confirmation.id, offline.confirmation.id);
  f.setOffline(false);
  await restarted.confirm(first.id, offline.confirmation.id, true, { external: true, replyId: 'online-reply', revision: offline.confirmation.revision });
  const next = await paused(restarted, first.id);
  assert.equal(next.plan.title, '保存标题');
  assert.equal(next.plan.body, '保存正文。');
});

test('ready evidence saves the verified PNG and only exposes its stable metadata', async t => {
  const root = await mkdtemp(join(tmpdir(), 'agenmobi-evidence-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const workspace = createWorkspace({ root });
  const data = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6+Y8AAAAASUVORK5CYII=', 'base64');
  const checks = { account: true, media: true, cover: true, declaration: true, title: true, body: true, publishNotInvoked: true };
  const run = { id: 'run-id', workspace, videoTask: { account: '示例账号', accountId: 'a1' }, status: 'succeeded' };
  const evidence = await saveVideoTaskEvidence(run, { shot: { pngBase64: data.toString('base64'), capturedAt: '2026-11-18T01:02:03.000Z' }, checks });
  assert.equal(evidence.runId, run.id);
  assert.equal(evidence.sha256, createHash('sha256').update(data).digest('hex'));
  assert.equal(evidence.mimeType, 'image/png');
  assert.equal(evidence.capturedAt, '2026-11-18T01:02:03.000Z');
  assert.deepEqual(await readFile(workspace.resolvePath(evidence.path)), data);
  assert.equal(evidence.path, `work/${evidence.filename}`);
  assert.equal(evidence.size, data.length);
  assert.deepEqual(evidence.checks, checks);
  const result = videoTaskResult({ ...run, evidence });
  assert.equal(result.evidence, evidence);
  assert.ok(!JSON.stringify(result).includes(data.toString('base64')));
  assert.equal(videoTaskResult({ ...run, status: 'blocked', evidence }).evidence, undefined);
  await assert.rejects(saveVideoTaskEvidence(run, { shot: {}, checks }), { code: 'XHS_EVIDENCE_REQUIRED' });
  await assert.rejects(saveVideoTaskEvidence(run, { shot: { pngBase64: data.toString('base64') }, checks: { ...checks, media: false } }), { code: 'XHS_EVIDENCE_REQUIRED' });
  await assert.rejects(saveVideoTaskEvidence({ ...run, workspace: { saveBuffer: async () => { throw Error('disk full'); } } },
    { shot: { pngBase64: data.toString('base64') }, checks }), { code: 'XHS_EVIDENCE_REQUIRED' });
});
