import test from 'node:test';
import assert from 'node:assert/strict';
import { createPhoneOutcome, hasDeliveryIntent } from '../src/main/phone-outcome.mjs';

const success = evidenceSnapshotId => ({ status: 'succeeded', message: '已核对任务结果。', evidenceSnapshotId });
const blocked = { status: 'blocked', message: '未能确认提交结果。' };

test('recognizes publish and send actions while allowing explicit preparation and local transfers', () => {
  for (const prompt of ['把这条内容发布到指定账号', '向张三发送消息', '把这条发到群里', '幫我發一則訊息給同事', 'Send the message to Alice',
    '操作步骤\n1. 检查文案\n2. 点击发布\n3. 确认发布结果', '先不要发布，确认后再点击发布']) {
    assert.equal(hasDeliveryIntent(prompt), true, prompt);
  }
  for (const prompt of ['停在发布前，不要点击发布', '看看已发布的那条笔记', '发送到手机相册', '把附件发到手机相册',
    '打开发布页面检查文案，发布按钮先不要点', 'Prepare a draft without publishing. Do not post.', '打开相机看看']) {
    assert.equal(hasDeliveryIntent(prompt), false, prompt);
  }
});

test('normal read-screen and finish in one model response do not prove a write', () => {
  const outcome = createPhoneOutcome('打开应用');
  outcome.beginModelStep();
  outcome.markWrite('launch_app');
  outcome.beginModelStep();
  outcome.observeScreen('after-write');
  assert.equal(outcome.finish(success('after-write')).status, 'unknown');
  outcome.beginModelStep();
  assert.equal(outcome.finish(success()).status, 'succeeded');
});

test('possible delivery requires next-step evidence and cannot be reported as blocked', () => {
  const outcome = createPhoneOutcome('发送消息给张三');
  outcome.beginModelStep();
  outcome.observeScreen('before-write');
  outcome.beginModelStep();
  outcome.markWrite('tap');
  assert.equal(outcome.finish(blocked).status, 'unknown');
  assert.equal(outcome.uncertainOutcome().status, 'unknown');
  outcome.beginModelStep();
  outcome.observeScreen('after-write');
  assert.equal(outcome.finish(success('after-write')).status, 'unknown');
  outcome.beginModelStep();
  assert.equal(outcome.finish(success()).status, 'unknown');
  assert.equal(outcome.finish(success('before-write')).status, 'unknown');
  assert.equal(outcome.finish(success('after-write')).status, 'succeeded');
  assert.equal(outcome.finish(blocked).status, 'unknown');
  outcome.invalidateScreen();
  assert.equal(outcome.finish(success('after-write')).status, 'unknown');
});

test('a known preparation write does not count as external delivery', () => {
  const outcome = createPhoneOutcome('发布一条笔记');
  outcome.beginModelStep();
  outcome.markWrite('launch_app');
  outcome.markWrite('tap', { deliveryAttempt: false });
  outcome.observeScreen('form');
  outcome.beginModelStep();
  assert.equal(outcome.uncertainOutcome(), null);
  assert.equal(outcome.finish(success('form')).status, 'blocked');
  assert.deepEqual(outcome.finish(blocked), blocked);
});
