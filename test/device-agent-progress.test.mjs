import assert from 'node:assert/strict';
import test from 'node:test';
import { MockLanguageModelV4 } from 'ai/test';
import { createDeviceAgent } from '../src/main/device-agent.mjs';

const usage = { inputTokens: { total: 1, noCache: 1 }, outputTokens: { total: 1, text: 1 } };
const read = ['get_screen', {}];
const swipe = id => ['swipe', { snapshotId: `shot-${id}`, fromX: 350, fromY: 1050, toX: 350, toY: 450 }];
const tap = id => ['tap', { snapshotId: `shot-${id}`, x: 110, y: 350 }];
const back = id => ['press_key', { snapshotId: `shot-${id}`, key: 'BACK' }];
const finish = ['finish_task', { status: 'succeeded', message: '已核对当前界面。' }];

async function replay(script, imageBytes) {
  const records = { deviceAgentRuns: [] };
  const commands = [];
  let screenReads = 0;
  let requests = 0;
  let releases = 0;
  const model = new MockLanguageModelV4({ doGenerate: async () => {
    const next = script[requests++];
    const [toolName, args] = next ?? ['finish_task', finish[1]];
    return { content: [{ type: 'tool-call', toolCallId: `turn-${requests}`, toolName, input: JSON.stringify(args) }],
      warnings: [], usage, finishReason: { unified: 'tool-calls', raw: 'tool_calls' } };
  } });
  const agent = createDeviceAgent({
    store: { read: () => records, update: async update => update(records) },
    changed() {}, providers: { resolve: () => ({ api: 'responses' }) }, modelFor: () => model,
    describe: () => ({ name: 'Offline', tools: ['get_screen', 'tap', 'swipe', 'press_key'] }),
    workspaceFor: () => ({ attached: () => [], urls: () => [], listing: () => ({ files: [], urls: [] }) }),
    image: ({ progressPixels }) => ({ mediaType: 'image/jpeg', data: 'AAAA', progressPixels }),
    reserve: () => ({ check() {}, release() { releases++; }, async call(name) {
      commands.push(name);
      if (name !== 'get_screen') return { dispatched: true };
      const id = ++screenReads;
      return { width: 706, height: 1568, snapshotId: `shot-${id}`, progressPixels: imageBytes(id) };
    } }),
  });
  const { done } = await agent.start({ deviceId: 'offline-repeat', prompt: '在手机上查看素材列表。' });
  const result = await done;
  return { result, commands, requests, releases };
}

// The 16-call tail of 33129994 (#45–60) repeated swipe and get_screen eight times.
// The logs contain no swipe coordinates or screenshots, so use equivalent synthetic ones.
const carouselTail = [read, ...Array.from({ length: 8 }, (_, i) => [swipe(i + 1), read]).flat()];
const shade = value => Buffer.alloc(32 * 48 * 4, value);

test('same-page replay stops before a fourth no-progress swipe despite a fresh screenshot ID', async () => {
  const { result, commands, requests, releases } = await replay(carouselTail, id => {
    const bitmap = shade(180);
    bitmap.fill(id % 2 ? 255 : 0, 0, 8);
    return bitmap;
  });
  assert.equal(result.status, 'unknown');
  assert.equal(commands.filter(tool => tool === 'swipe').length, 3);
  assert.equal(requests, 8);
  assert.equal(releases, 1);
  assert.match(result.steps.at(-1).error, /同一页面.*没有进展/u);
});

test('the same swipe sequence can proceed when the list actually changes', async () => {
  const { result, commands } = await replay([...carouselTail, finish], id => shade(id * 24));
  assert.equal(commands.filter(tool => tool === 'swipe').length, 8);
  assert.equal(result.status, 'succeeded');
});

test('same-position tap and back cycle reaches a stop even with two alternating pages', async () => {
  // Coordinates and Back sequence like 41677caf #49–59, followed by another attempted repeat.
  const actions = [tap, back, tap, back, tap, back, tap, back];
  const { result, commands } = await replay(actions.flatMap((action, i) => [read, action(i + 1)]),
    id => shade(id % 2 ? 25 : 200));
  assert.deepEqual(commands.filter(name => name !== 'get_screen'), ['tap', 'press_key', 'tap', 'press_key', 'tap', 'press_key']);
  assert.equal(result.status, 'unknown');
});
