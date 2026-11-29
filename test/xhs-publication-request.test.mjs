import assert from 'node:assert/strict';
import test from 'node:test';
import { prepareXhsPublication } from '../src/main/xhs-publication-request.mjs';
import { videoTaskResult } from '../src/main/video-task.mjs';

const template = { id: 'legacy', name: '小红书发布笔记', approval: 'auto',
  prompt: '按步骤执行小红书发布流程。发布时内容声明固定选择「无需声明」。',
  steps: [{ title: '发布笔记', detail: '点击发布笔记，等待上传完成' }] };
const accounts = [{ accountId: 'demo-account', deviceId: 'phone-1', platform: 'xiaohongshu', handle: '示例账号' }];
const request = { publicationId: 'publish-1', deviceIds: ['phone-1'], accountIds: ['demo-account'], xhsAccountId: 'demo_user_01',
  attachments: [{ name: 'test.mp4', base64: Buffer.from('offline video').toString('base64') }],
  variables: { 标题: '测试标题', 正文: '测试正文', 内容来源: '符合无需声明条件' } };
const prepare = (patch = {}, workflow = template) => prepareXhsPublication({ request: { ...request, ...patch }, template: workflow, accounts });

test('a publication follows the dispatch, falls back to the workflow, and needs no declaration', () => {
  assert.equal(prepare({ variables: { ...request.variables, 内容来源: 'AI生成' } }).publication.requiredDeclaration, '含 AI 合成内容');
  assert.equal(prepare({ variables: { 标题: '测试', 正文: '测试' } }, null).publication.requiredDeclaration, undefined);
  assert.equal(prepare({ variables: { 标题: '测试', 正文: '测试' } }).publication.requiredDeclaration, '无需声明');
  assert.throws(() => prepare({}, { ...template, approval: 'before_phone' }), { code: 'CONTROL_DENIED' });
  assert.throws(() => prepare({}, { ...template, prompt: `${template.prompt}必须设置仅自己可见。` }), /无法核对/u);
  assert.throws(() => prepare({ deviceIds: ['another'] }), /绑定的手机不一致/u);
  const bound = prepare();
  assert.equal(bound.target.account, '示例账号');
  assert.equal(bound.publication.requiredDeclaration, '无需声明');
  const pretendedRetry = prepare({ publicationId: 'new-id', attachments: [{ ...request.attachments[0], name: 'renamed.mp4' }] });
  assert.equal(pretendedRetry.publication.mediaKey, bound.publication.mediaKey);
});

test('the planned declaration is distinct from readback and a pre-submit screenshot cannot imply publication', () => {
  const run = { status: 'unknown', publishOutcome: 'unknown', videoTask: { ...prepare().publication, account: '示例账号' },
    presetState: { declarationValue: '无需声明', declarationDone: false }, evidence: { filename: 'video-ready.png' } };
  const result = videoTaskResult(run);
  assert.equal(result.requestedDeclaration, '无需声明');
  assert.equal(result.verifiedDeclaration, undefined);
  assert.equal(result.published, null);
  assert.equal(result.evidence, undefined);
  run.presetState.declarationDone = true;
  run.presetState.declaration = { verified: '无需声明' };
  run.publishOutcome = 'under_review';
  run.status = 'succeeded';
  run.publishReceipt = { outcome: 'under_review', evidence: { filename: 'video-publish.png' } };
  const received = videoTaskResult(run);
  assert.equal(received.verifiedDeclaration, '无需声明');
  assert.equal(received.stage, 'under_review');
  assert.equal(received.published, false);
  assert.equal(received.evidence.filename, 'video-publish.png');
});

test('image orders use the dispatched source independently of a saved workflow and preserve original order', () => {
  const attachments = Array.from({ length: 6 }, (_, index) => ({ name: `0${index + 1}.png`, base64: Buffer.from(`fixture${index}`).toString('base64') }));
  const order = { ...request, attachments, variables: { 标题: '周末城市漫步｜三条实用路线', 正文: '一段正文\n\n#周末漫步', 内容来源: 'AI生成' } };
  const prepareImages = (req, workflow) => prepareXhsPublication({ request: req, template: workflow, accounts, operation: 'xhs_publish_images' });
  const accepted = prepareImages(order);
  assert.equal(accepted.publication.operation, 'xhs_publish_images');
  assert.equal(accepted.publication.imageCount, 6);
  assert.equal(accepted.publication.workflowId, undefined);
  assert.equal(accepted.publication.requiredDeclaration, '含 AI 合成内容');
  assert.equal(prepareImages({ ...order, variables: { 标题: order.variables.标题, 正文: order.variables.正文 } }).publication.requiredDeclaration, undefined);
  assert.equal(accepted.variables.正文, order.variables.正文);
  assert.equal(prepareImages({ ...order, attachments: attachments.toReversed(), publicationId: 'reordered' }).publication.mediaKey, accepted.publication.mediaKey);
  assert.equal(prepareImages(order, template).publication.requiredDeclaration, '含 AI 合成内容');
  assert.equal(prepareImages({ ...order, variables: { ...order.variables, 内容声明: '无需声明' } }).publication.requiredDeclaration, '无需声明');
  assert.throws(() => prepareImages({ ...order, attachments: [attachments[0], attachments[0]] }), /重复图片/u);
});
