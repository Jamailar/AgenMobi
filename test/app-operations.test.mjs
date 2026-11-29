import assert from 'node:assert/strict';
import test from 'node:test';
import { appOperations, availableAppOperations, describeAppOperations } from '../src/main/app-operations.mjs';
import { DECLARATIONS } from '../src/main/xhs-compose-actions.mjs';
import { runXhsAppOperation, startXhsAppOperation } from '../src/main/xhs-app-operation.mjs';

const android = { tools: ['get_ui_tree', 'tap', 'swipe', 'press_key', 'type_text', 'launch_app', 'send_media', 'get_job'] };

test('catalog filters unsupported devices and operations before discovery', () => {
  assert.deepEqual(availableAppOperations({ tools: ['tap', 'type_text', 'launch_app'] }), []);
  assert.deepEqual(availableAppOperations(undefined), []);
  assert.deepEqual(availableAppOperations({ tools: ['get_ui_tree'] }), ['xhs_inspect_page']);
  const partial = availableAppOperations({ tools: ['get_ui_tree', 'tap', 'type_text'] });
  assert.ok(partial.includes('xhs_add_topic'));
  assert.ok(!partial.includes('xhs_prepare_video'));
  assert.equal(availableAppOperations(android).length, 8);
});

test('discovery supports app aliases and specific intents without exposing another app', () => {
  assert.deepEqual(availableAppOperations(android, { app: '微信' }), []);
  assert.deepEqual(availableAppOperations(android, { app: ' XHS ', query: '视频' }), ['xhs_prepare_video']);
  assert.deepEqual(availableAppOperations(android, { app: '小红书', query: '话题' }), ['xhs_add_topic']);
  assert.deepEqual(availableAppOperations(android, { app: 'com.xingin.xhs', query: '未知功能' }), []);
});

test('schemas reject invented declarations, arbitrary parameters, and missing note identity', () => {
  const declaration = appOperations.xhs_set_declaration.inputSchema;
  for (const value of DECLARATIONS) assert.equal(declaration.safeParse({ declaration: value }).success, true);
  for (const value of ['转载', '原创', '无', '随便', '我的内容无需声明']) {
    assert.equal(declaration.safeParse({ declaration: value }).success, false);
  }
  for (const name of ['xhs_prepare_edit', 'xhs_prepare_product', 'xhs_prepare_delete']) {
    const schema = appOperations[name].inputSchema;
    assert.equal(schema.safeParse({ noteTitle: '测试笔记' }).success, false);
    assert.equal(schema.safeParse({ account: '作者', noteTitle: ' ' }).success, false);
    assert.equal(schema.safeParse({ account: '作者', noteTitle: '测试笔记', confirmed: true }).success, false);
    assert.deepEqual(schema.parse({ account: ' 作者 ', noteTitle: ' 测试笔记 ' }), { account: '作者', noteTitle: '测试笔记' });
  }
  assert.equal(appOperations.xhs_prepare_video.inputSchema.safeParse({ account: '作者', title: '标题', body: '正文', video: '/arbitrary.mp4' }).success, false);
  assert.equal(appOperations.xhs_add_topic.inputSchema.safeParse({ topic: ' ' }).success, false);
  assert.equal(appOperations.xhs_open_cover.inputSchema.safeParse({ x: 100, y: 100 }).success, false);
});

test('declaration tool only authorizes the exact current choice and rejects old unbound checkpoints', async () => {
  const operation = 'xhs_set_declaration';
  const input = { declaration: '内容为转载' };
  assert.throws(() => startXhsAppOperation({}, operation, input), { code: 'XHS_DECLARATION' });
  assert.throws(() => startXhsAppOperation({ declaration: '无需声明' }, operation, input), { code: 'XHS_DECLARATION' });
  assert.equal(startXhsAppOperation({ declaration: input.declaration }, operation, input).authorizedDeclaration, input.declaration);
  await assert.rejects(runXhsAppOperation({ run: { presetState: { operation, input } },
    call() { assert.fail('Unbound checkpoints must not interact with the phone'); } }), { code: 'XHS_DECLARATION' });
});

test('direct video uses an optional declaration written outside the note copy', () => {
  const operation = 'xhs_prepare_video';
  const input = { account: '作者', title: '标题', body: '正文' };
  const run = { prompt: '内容声明：内容为转载\n目标账号：作者\n标题：标题\n正文：正文', declaration: '内容为转载',
    attachments: { files: [{ name: 'clip.mp4' }] } };
  assert.equal(startXhsAppOperation(run, operation, input).declarationValue, run.declaration);
  assert.throws(() => startXhsAppOperation({ ...run, declaration: '无需声明' }, operation, input), { code: 'XHS_DECLARATION' });
  // Without a declaration the operation prepares the note and leaves the declaration untouched.
  const plain = startXhsAppOperation({ ...run, prompt: '目标账号：作者\n标题：标题\n正文：正文', declaration: undefined }, operation, input);
  assert.equal(plain.declarationValue, undefined);
  assert.throws(() => startXhsAppOperation({ ...run, prompt: '目标账号：作者\n标题：标题' }, operation, input), { code: 'XHS_INPUT_REQUIRED' });
});

test('compact catalog exposes only supported preparation or read operations with stable ordering', () => {
  const names = availableAppOperations(android);
  const briefs = describeAppOperations([...names, 'missing_operation', 'toString']);
  assert.deepEqual(briefs.map(item => item.name), names);
  for (const item of briefs) {
    assert.ok(['read', 'prepare'].includes(item.effect));
    assert.equal(Object.hasOwn(item, 'inputSchema'), false);
    assert.equal(Object.hasOwn(item, 'execute'), false);
  }
  assert.equal(briefs.find(item => item.name === 'xhs_inspect_page').effect, 'read');
});
