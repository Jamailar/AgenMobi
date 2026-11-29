import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { MockLanguageModelV4 } from 'ai/test';
import { createDeviceAgent } from '../src/main/device-agent.mjs';
import { createDeviceAgentSchedules } from '../src/main/device-agent-schedules.mjs';

const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } };
const launch = ['launch_app', { packageName: 'app.test' }];
const read = ['get_screen', {}];
const preview = ['submit_plan', { action: '发送消息', account: '模拟账号', body: '模拟消息' }];
const tap = ['tap', { snapshotId: 'shot-1', x: 2, y: 2 }];
const finish = (status, evidenceSnapshotId) => ['finish_task', {
  status, message: status === 'succeeded' ? '已看到消息发送成功。' : '无法确认提交结果。',
  ...(evidenceSnapshotId ? { evidenceSnapshotId } : {}),
}];
const delivery = '在测试应用中用模拟账号向测试联系人发送消息。';

function replay(steps) {
  const data = { deviceAgentRuns: [], deviceAgentTemplates: [{ id: 'template', name: '测试发送', prompt: delivery }],
    deviceAgentSchedules: [{ id: 'schedule', deviceId: 'test', templateId: 'template', frequency: 'daily', time: '20:00', enabled: true }] };
  const store = { read: () => data, update: async mutate => mutate(data) };
  const calls = [];
  let shots = 0;
  let modelTurns = 0;
  const agent = createDeviceAgent({
    store, providers: { resolve: () => ({ api: 'responses' }) },
    describe: () => ({ name: '离线手机', tools: ['launch_app', 'tap'] }),
    modelFor: () => new MockLanguageModelV4({ doGenerate: async () => {
      const turn = modelTurns++;
      const step = steps[turn];
      assert.ok(step, `未预期的模型轮次 ${turn + 1}`);
      const content = typeof step === 'string' ? [{ type: 'text', text: step }] : step.map(([toolName, args], index) => ({
        type: 'tool-call', toolCallId: `${turn}-${index}`, toolName, input: JSON.stringify(args),
      }));
      const finishReason = typeof step === 'string' ? { unified: 'stop', raw: 'stop' } : { unified: 'tool-calls', raw: 'tool_calls' };
      return { content, finishReason, usage, warnings: [] };
    } }),
    workspaceFor: () => ({ attached: () => [], urls: () => [], listing: async () => ({ files: [], urls: [] }) }),
    image: () => ({ data: 'aA==', mediaType: 'image/png' }),
    changed() {},
    reserve: () => ({ check() {}, release() {}, async call(name) {
      calls.push(name);
      return name === 'get_screen' ? { snapshotId: `shot-${++shots}`, width: 100, height: 100 } : { dispatched: true };
    } }),
  });
  return { store, agent, calls, modelTurns: () => modelTurns };
}

test('one tool batch cannot read the screen and finish an earlier write', async () => {
  const { agent, calls, modelTurns } = replay([[launch], [read, finish('succeeded')]]);
  const run = await agent.start({ deviceId: 'test', prompt: '打开测试应用。' });
  assert.equal((await run.done).status, 'unknown');
  assert.deepEqual(calls, ['launch_app', 'get_screen']);
  assert.equal(modelTurns(), 2);
});

test('a separate generation can finish a delivery with evidence from the last write', async () => {
  const { agent, calls } = replay([[preview], [read], [tap], [read], [finish('succeeded', 'shot-2')]]);
  const run = await agent.start({ deviceId: 'test', prompt: delivery });
  assert.equal((await run.done).status, 'succeeded');
  assert.deepEqual(calls, ['get_screen', 'tap', 'get_screen']);
});

test('freeform model output cannot claim a successful delivery after an unconfirmed tap', async () => {
  const { agent, calls } = replay([[preview], [read], [tap], '模拟模型声称已发送。']);
  const run = await agent.start({ deviceId: 'test', prompt: delivery });
  assert.equal((await run.done).status, 'unknown');
  assert.deepEqual(calls, ['get_screen', 'tap']);
});

test('freeform model output cannot claim delivery without attempting a phone write', async () => {
  const { agent, calls } = replay(['模拟模型声称已发送。']);
  const run = await agent.start({ deviceId: 'test', prompt: delivery });
  assert.equal((await run.done).status, 'blocked');
  assert.deepEqual(calls, []);
});

test('a scheduled delivery reported as blocked after dispatch becomes unknown and stops recurring', async () => {
  const { agent, store, calls } = replay([[preview], [read], [tap], [finish('blocked')]]);
  const schedules = createDeviceAgentSchedules({
    store, start: async request => (await agent.start({ ...request, approval: schedules.template(request.templateId).approval })).done,
  });
  await schedules.init();
  try {
    assert.ok(schedules.state().schedules[0].nextRunAt);
    await schedules.runNow('schedule');
    for (let i = 0; i < 50 && schedules.state().schedules[0].lastStatus === 'running'; i++) await delay(10);
    const [schedule] = schedules.state().schedules;
    assert.equal(schedule.lastStatus, 'unknown');
    assert.equal(schedule.enabled, false);
    assert.equal(schedule.nextRunAt, undefined);
    assert.deepEqual(calls, ['get_screen', 'tap']);
  } finally {
    await schedules.stop();
  }
});
