import assert from 'node:assert/strict';
import test from 'node:test';
import { MockLanguageModelV4 } from 'ai/test';
import { createDeviceAgent } from '../src/main/device-agent.mjs';
import { prepareWorkflowPrompt, resolveXhsDeclaration } from '../src/main/xhs-declaration.mjs';

const legacy = {
  name: '小红书发布笔记',
  prompt: '核对封面与标题，发布时内容声明固定选择"无需声明"。',
  steps: [
    { title: '设置内容声明', detail: '点击「笔记内容声明」，选择「我的内容无需任何声明」，关闭弹窗' },
    { title: '发布笔记', detail: '点击「发布笔记」按钮，等待上传完成' },
  ],
};
const incidentRule = '内容声明依据实际来源选择准确项，已知为 AI 生成则如实选 AI 声明，不凭空声称原创拍摄。';

test('this run\'s explicit choice overrides the saved workflow, and none is ever required', () => {
  const kept = prepareWorkflowPrompt(legacy, { message: incidentRule });
  assert.equal(kept.declaration, '无需声明');
  const overridden = prepareWorkflowPrompt(legacy, { variables: { 内容来源: 'AI 生成' } });
  assert.equal(overridden.declaration, '含 AI 合成内容');
  assert.match(overridden.prompt, /选择「含 AI 合成内容」/u);
  assert.match(overridden.prompt, /本次内容声明：「含 AI 合成内容」/u);
  const result = prepareWorkflowPrompt(legacy, { variables: { 内容来源: '符合无需声明条件' } });
  assert.equal(result.declaration, '无需声明');
  assert.match(result.prompt, /我的内容无需任何声明/u);
  assert.match(result.prompt, /点击「发布笔记」按钮，等待上传完成/u);
});

test('a request names an option or source; explicit variables win and later instructions override earlier ones', () => {
  assert.equal(resolveXhsDeclaration({ message: '素材来源：从网上转载' }), '内容为转载');
  assert.equal(resolveXhsDeclaration({ message: '这次设置声明为「含虚构演绎内容」' }), '含虚构演绎内容');
  assert.equal(resolveXhsDeclaration({ message: '我的内容无需任何声明' }), '无需声明');
  assert.equal(resolveXhsDeclaration({ message: '声明：无需声明。这个视频是用 AI 生成的。' }), '含 AI 合成内容');
  assert.equal(resolveXhsDeclaration({ variables: { 内容声明: '无需声明', declaration: '内容为转载' } }), '无需声明');
  assert.equal(resolveXhsDeclaration({ message: '声明：内容为转载', variables: { 内容声明: '无需声明' } }), '无需声明');
  assert.throws(() => resolveXhsDeclaration({ variables: { 内容声明: '随便写的选项' } }), /无法识别/u);
});

test('conditional instructions, prohibitions and captions never supply a declaration', () => {
  for (const message of [
    '如果素材是 AI 生成，就选 AI 声明。',
    '不可以选择内容为转载。',
    '标题用「选择无需声明」；正文：第一行\n选择无需声明\n最后一行',
  ]) assert.equal(resolveXhsDeclaration({ message }), undefined);
  assert.equal(resolveXhsDeclaration({ message: '不要选无需声明。声明：无需声明。' }), '无需声明');
});

test('xiaohongshu workflows run without a declaration and adopt one when this run names it', () => {
  const neutral = { name: '发布', prompt: '打开发布页；点「无需声明」。' };
  assert.equal(prepareWorkflowPrompt(neutral, { xiaohongshu: true }).declaration, '无需声明');
  const result = prepareWorkflowPrompt(neutral, { xiaohongshu: true, message: '内容声明：内容为转载' });
  assert.match(result.prompt, /点「内容为转载」/u);
  assert.equal(prepareWorkflowPrompt(neutral).prompt, neutral.prompt);
  assert.equal(prepareWorkflowPrompt({ name: '发布图文', prompt: '点击发布笔记' }, { xiaohongshu: true }).declaration, undefined);
  assert.throws(() => prepareWorkflowPrompt({ name: '发布', prompt: '点击「{{选项}}」。' }), /请填写变量：选项/u);
});

test('a regular workflow checks its authorized option on screen before sending a publish confirmation tap', async () => {
  const prepared = prepareWorkflowPrompt(legacy, { variables: { 内容来源: '符合无需声明条件' } });
  const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } };
  const memory = { deviceAgentRuns: [] };
  let selected = false;
  let index = 0;
  let shots = 0;
  const calls = [];
  const tap = (shot, y) => ['tap', { snapshotId: `shot-${shot}`, x: 20, y }];
  const script = [['get_screen'], tap(1, 35), ['get_screen'], tap(2, 135), ['get_screen'], tap(3, 75),
    ['get_screen'], tap(4, 135), ['get_screen'], ['finish_task', { status: 'succeeded', message: 'offline verified', evidenceSnapshotId: 'shot-5' }]];
  const node = (text, top, checked = false) => ({ text, checked, enabled: true, clickable: true,
    bounds: { left: 0, right: 100, top, bottom: top + 12 } });
  const model = new MockLanguageModelV4({ doGenerate: async () => {
    const [toolName, args] = script[index++];
    return { content: [{ type: 'tool-call', toolCallId: `step-${index}`, toolName, input: JSON.stringify(args ?? {}) }],
      finishReason: { unified: 'tool-calls', raw: 'tool_calls' }, usage, warnings: [] };
  } });
  const agent = createDeviceAgent({
    store: { read: () => memory, update: async update => update(memory) }, changed() {},
    providers: { resolve: () => ({ api: 'responses' }) }, modelFor: () => model,
    describe: () => ({ name: 'Android fixture', tools: ['get_ui_tree', 'tap'] }),
    workspaceFor: () => ({ attached: () => [], urls: () => [], listing: () => ({ files: [], urls: [] }) }),
    image: () => ({ data: 'AAAA', mediaType: 'image/jpeg' }),
    reserve: () => ({ check() {}, release() {}, async call(name, args) {
      if (name === 'get_screen') return { snapshotId: `shot-${++shots}`, width: 100, height: 160 };
      assert.equal(args.snapshotId, `shot-${shots}`);
      if (name === 'get_ui_tree') return { packageName: 'com.xingin.xhs', activity: 'com.xingin.CapaPostNotePlatformActivity',
        width: 100, height: 160, nodes: [node('声明内容来源', 1), node('含 AI 合成内容', 30, !selected), node('含虚构演绎内容', 50),
          node('我的内容无需声明', 70, selected), node('内容为转载', 90), node('确认并发布', 130)] };
      assert.equal(name, 'tap');
      calls.push(args.y);
      if (args.y === 75) selected = true;
      return { dispatched: true };
    } }),
  });
  const { done } = await agent.start({ deviceId: 'offline', templateId: 'legacy-workflow', source: 'external', ...prepared });
  const result = await done;
  assert.equal(result.status, 'succeeded');
  assert.deepEqual(calls, [75, 135]);
  assert.match(result.steps[1].error, /本次仅授权声明「无需声明」/u);
  assert.match(result.steps[3].error, /发布前请在当前声明页面确认/u);
});
