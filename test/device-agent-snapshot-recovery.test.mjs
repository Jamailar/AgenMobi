import test from 'node:test';
import assert from 'node:assert/strict';
import { MockLanguageModelV4 } from 'ai/test';
import { createDeviceAgent } from '../src/main/device-agent.mjs';
import { fault } from '../src/shared/contracts.mjs';

const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } };
const oldImage = 'iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAIAAAAlC+aJAAAAeUlEQVR4nO3PQQkAMAzAwEqpf20TMRF7HINABFzm7H7dcEEDWtCAFjSgBQ1oQQNa0IAWNKAFDWhBA1rQgBY0oAUNaEEDWtCAFjSgBQ1oQQNa0IAWNKAFDWhBA1rQgBY0oAUNaEEDWtCAFjSgBQ1oQQNa0IAWNKAFj11zscEPSAIgfAAAAABJRU5ErkJggg==';
const newImage = 'iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAIAAAAlC+aJAAAAe0lEQVR4nO3PUQkAIBTAwBfFOPbPYQhD+HEIgwW4zdrn64YLGtCCBrSgAS1oQAsa0IIGtKABLWhACxrQgga0oAEtaEALGtCCBrSgAS1oQAsa0IIGtKABLWhACxrQgga0oAEtaEALGtCCBrSgAS1oQAsa0IIGtKABLXjsAnsXQTyAq1edAAAAAElFTkSuQmCC';

const launch = ['launch_app', { packageName: 'com.xingin.xhs' }];
const screen = ['get_screen', {}];
const tap = (number, x = 670, y = 1005) => ['tap', { snapshotId: `shot-${number}`, x, y }];
const finished = ['finish_task', { status: 'succeeded', message: '画面已核对。' }];

// The 42 recorded tool requests. Snapshot IDs are synthetic, with requests 23–42 using an already consumed ID.
const incident = [
  launch,
  ...Array.from({ length: 6 }, () => screen),
  tap(6, 648, 1490),
  ...Array.from({ length: 7 }, (_, index) => [screen, tap(index + 7)]).flat(),
  ...Array.from({ length: 20 }, () => tap(13)),
];

function resultOf(call, id) {
  const parts = call?.prompt.flatMap(message => Array.isArray(message.content) ? message.content : []) ?? [];
  return parts.find(part => part.type === 'tool-result' && part.toolCallId === id)?.output;
}

function seesRecovery(call, id, snapshotId, api) {
  const output = resultOf(call, id);
  if (output?.type !== 'content') return false;
  const text = output.value.find(part => part.type === 'text');
  const metadata = text && JSON.parse(text.text);
  if (metadata?.code !== 'SNAPSHOT_STALE' || metadata.snapshotId !== snapshotId || metadata.width !== 1080 || metadata.height !== 1920) return false;
  const files = api === 'chat'
    ? call.prompt.filter(message => message.role === 'user').flatMap(message => message.content)
    : output.value;
  return files.some(part => part.type === 'file' && part.mediaType === 'image/png' && part.data.type === 'data' && part.data.data === newImage);
}

async function replay({ script, api = 'responses', newImageAt = 14, screenErrorAt, deviceRejectsTap = false }) {
  const data = { deviceAgentRuns: [] };
  const device = [];
  let shots = 0;
  let turns = 0;
  const model = new MockLanguageModelV4({ doGenerate: async options => {
    const turn = ++turns;
    const take = script[turn - 1];
    const calls = typeof take === 'function' ? take(options) : take ? [take] : [];
    const content = calls.length ? calls.map(([toolName, args], index) => ({
      type: 'tool-call', toolCallId: `${turn}-${index}`, toolName, input: JSON.stringify(args),
    })) : [{ type: 'text', text: '回放结束。' }];
    return { content, finishReason: calls.length ? { unified: 'tool-calls', raw: 'tool_calls' } : { unified: 'stop', raw: 'stop' }, usage, warnings: [] };
  } });
  const agent = createDeviceAgent({
    store: { read: () => data, update: async mutate => mutate(data) },
    providers: { resolve: () => ({ api }) },
    modelFor: () => model,
    describe: () => ({ name: '离线回放手机', tools: ['get_screen', 'launch_app', 'tap'] }),
    workspaceFor: () => ({ attached: () => [], urls: () => [], listing: async () => ({ files: [], urls: [] }) }),
    image: shot => ({ data: shot.data, mediaType: 'image/png' }),
    changed() {},
    reserve: () => ({ check() {}, release() {}, async call(name, args) {
      device.push([name, args]);
      if (name === 'get_screen') {
        shots++;
        if (shots === screenErrorAt) throw fault('SCREEN_UNAVAILABLE', '无法获得新手机画面');
        return { snapshotId: `shot-${shots}`, width: 1080, height: 1920, data: shots >= newImageAt ? newImage : oldImage };
      }
      if (name === 'tap' && deviceRejectsTap) throw fault('SNAPSHOT_STALE', '画面已变化，请重新读屏');
      return {};
    } }),
  });
  const run = await agent.start({ deviceId: 'offline-test', prompt: '打开测试应用后查看当前画面。' });
  const result = await run.done;
  return { device, requests: model.doGenerateCalls, result };
}

test('the recorded 42-call replay stops repeated stale input and recovers the screen once', async () => {
  assert.equal(incident.length, 42);
  const { device, requests, result } = await replay({ script: incident });

  assert.deepEqual(device, [...incident.slice(0, 22), screen]);
  assert.equal(seesRecovery(requests[23], '23-0', 'shot-14', 'responses'), true);
  assert.equal(requests.length, 24);
  assert.equal(result.status, 'unknown');
});

for (const api of ['responses', 'chat']) {
  test(`the ${api} model can re-evaluate a stale tap using the recovered image and choose a new coordinate`, async () => {
    const freshTap = tap(14, 120, 300);
    const { device, result } = await replay({ api, script: [
      ...incident.slice(0, 23),
      call => [seesRecovery(call, '23-0', 'shot-14', api) ? freshTap : tap(13)],
      screen,
      finished,
    ] });

    assert.deepEqual(device, [...incident.slice(0, 22), screen, freshTap, screen]);
    assert.equal(result.status, 'succeeded');
  });
}

test('a failed refresh after device-side SNAPSHOT_STALE ends without another model turn or touch', async () => {
  const { device, requests, result } = await replay({
    script: [screen, tap(1), tap(1), launch], screenErrorAt: 2, deviceRejectsTap: true,
  });

  assert.deepEqual(device, [screen, tap(1), screen]);
  assert.equal(requests.length, 2);
  assert.equal(result.status, 'unknown');
  assert.match(result.message, /画面/);
});

test('a failed refresh with no input dispatched reports a blocked run', async () => {
  const { device, requests, result } = await replay({ script: [tap(1), launch], screenErrorAt: 1 });

  assert.deepEqual(device, [screen]);
  assert.equal(requests.length, 1);
  assert.equal(result.status, 'blocked');
});

test('parallel model requests cannot use the recovered screenshot within the same response', async () => {
  const freshTap = tap(2, 120, 300);
  const { device, result } = await replay({ newImageAt: 2, script: [
    screen,
    () => [tap(1), tap(1), freshTap, launch, finished],
    call => [seesRecovery(call, '2-1', 'shot-2', 'responses') ? freshTap : tap(1)],
    screen,
    finished,
  ] });

  assert.deepEqual(device, [screen, tap(1), screen, freshTap, screen]);
  assert.equal(result.status, 'succeeded');
});
