import assert from 'node:assert/strict';
import test from 'node:test';
import { MockLanguageModelV4 } from 'ai/test';
import { createPublishAgent } from '../src/main/publish-agent.mjs';

test('publishing to 小红书 without a named declaration proceeds straight to reservation', async () => {
  const reservation = new Error('reservation marker');
  const agent = createPublishAgent({ store: { read: () => ({}) }, providers: { resolve: () => ({}) },
    modelFor: () => ({}), control: { reserveAgent() { throw reservation; } } });
  const request = { requestId: '1', deviceId: 'android', platform: '小红书', account: '作者', packageName: 'com.xingin.xhs',
    content: '声明：内容为转载' };
  await assert.rejects(agent.submit({ ...request, instructions: '按本次要求发布' }), reservation);
  await assert.rejects(agent.submit({ ...request, requestId: '2', instructions: '声明：无需声明。素材是转载。' }), reservation);
});

test('an authorized nondefault declaration and a different platform reach ordinary reservation', async () => {
  const reservation = new Error('reservation marker');
  const agent = createPublishAgent({ store: { read: () => ({}) }, providers: { resolve: () => ({}) },
    modelFor: () => ({}), control: { reserveAgent() { throw reservation; } } });
  const request = { requestId: '1', deviceId: 'android', platform: '小红书', account: '作者', packageName: 'com.xingin.xhs', content: '文案' };
  await assert.rejects(agent.submit({ ...request, instructions: '内容声明：内容为转载' }), reservation);
  await assert.rejects(agent.submit({ ...request, platform: '微博', packageName: 'com.sina.weibo', instructions: '按本次要求发布' }), reservation);
});

for (const combined of [true, false]) {
  test(`dedicated publishing ${combined ? 'cannot finish in the readback batch' : 'can finish after seeing the readback'}`, async () => {
    const store = { publishTasks: [] };
    const read = ['get_screen', {}];
    const finish = ['finish_task', { status: 'published', message: '已看到成功结果', screenshotId: 'shot-2' }];
    const script = [[['launch_app', {}]], [read],
      [['verify_account', { snapshotId: 'shot-1', visibleAccount: '测试号' }]],
      [['publish', { snapshotId: 'shot-1', x: 12, y: 24 }]],
      ...(combined ? [[read, finish]] : [[read], [finish]])];
    const usage = { inputTokens: { total: 1, noCache: 1 }, outputTokens: { total: 1, text: 1 } };
    let turn = 0;
    let shots = 0;
    let touches = 0;
    const model = new MockLanguageModelV4({ doGenerate: async () => ({
      content: script[turn++].map(([toolName, args], index) => ({ type: 'tool-call',
        toolCallId: `tool-${turn}-${index}`, toolName, input: JSON.stringify(args) })),
      warnings: [], usage, finishReason: { unified: 'tool-calls', raw: 'tool_calls' },
    }) });
    const agent = createPublishAgent({
      store: { read: () => store, update: async change => change(store) },
      changed() {}, providers: { resolve: () => ({ api: 'responses' }) }, modelFor: () => model,
      image: () => ({ width: 100, height: 100, mediaType: 'image/jpeg', data: 'AAAA' }),
      control: { reserveAgent: () => () => {}, disconnect() {}, async mcp(_client, name) {
        if (name === 'get_screen') return { snapshotId: `shot-${++shots}`, width: 100, height: 100,
          capturedAt: new Date().toISOString() };
        if (name === 'tap') touches++;
        return { dispatched: true };
      } },
    });
    const request = { requestId: 'audit', deviceId: 'offline', platform: '微博', account: '测试号',
      packageName: 'com.sina.weibo', content: '测试文案', instructions: '发布一条测试文案' };
    await agent.submit(request);
    for (let attempt = 0; attempt < 100 && agent.get('audit').status === 'running'; attempt++) {
      await new Promise(resolve => setImmediate(resolve));
    }
    assert.equal(touches, 1);
    assert.equal(agent.get('audit').status, combined ? 'unknown' : 'published');
  });
}
