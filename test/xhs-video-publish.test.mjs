import assert from 'node:assert/strict';
import test from 'node:test';
import { submitXhsVideo, verifyXhsPublishAccount } from '../src/main/xhs-video-publish.mjs';
import { DECLARATIONS } from '../src/main/xhs-compose-actions.mjs';

const node = (text, left, top, right, bottom, extra = {}) => ({ text, className: 'android.widget.TextView',
  bounds: { left, top, right, bottom }, enabled: true, ...extra });
const btn = (label, left, top, right, bottom) => node(label, left, top, right, bottom, { clickable: true });
const view = (activity, nodes) => ({ packageName: 'com.xingin.xhs', activity, nodes, width: 100, height: 200 });
const frame = (snapshotId, observation) => ({ shot: { snapshotId, pngBase64: 'synthetic', deviceId: 'phone', width: 100, height: 200 },
  observation: { deviceId: 'phone', snapshotId, ...observation } });
const profile = () => view('com.xingin.xhs.index.v2.IndexActivityV2', [
  node('示例', 20, 8, 55, 20), node('小红书号：user_001', 20, 23, 65, 30), node('编辑主页', 5, 55, 30, 62),
  btn('首页', 0, 180, 22, 196), { ...btn('我', 76, 180, 100, 196), selected: true }]);
const editor = () => view('com.xingin.capa.CapaPostNotePlatformActivity', [
  node('本次标题', 5, 25, 95, 37, { className: 'android.widget.EditText' }),
  node('完整正文', 5, 40, 95, 57, { className: 'android.widget.EditText' }),
  node('笔记内容声明', 2, 155, 45, 163), node('高级选项', 3, 135, 44, 143), btn('发布笔记', 45, 178, 96, 195)]);
const sheet = (selected = true) => view('com.xingin.capa.CapaPostNotePlatformActivity', [node('声明内容来源', 10, 66, 60, 76),
  ...DECLARATIONS.map((value, i) => ({ ...btn(value === '无需声明' ? '我的内容无需任何声明' : value, 3, 80 + i * 12, 97, 89 + i * 12),
    selected: value === '无需声明' && selected })),
  btn('确认并发布', 6, 176, 94, 193)]);
const postUrl = 'https://www.xiaohongshu.com/explore/00112233445566778899aabb';
const receipt = label => view('com.xingin.capa.PublishResultActivity', [
  node(label, 15, 40, 75, 50), btn(label === '发布失败' ? '返回编辑' : '查看笔记', 25, 110, 75, 125),
  node(postUrl, 5, 130, 90, 140)]);
function fixture() {
  const run = { id: 'run', deviceId: 'phone', videoTask: { operation: 'xhs_publish_video', deviceId: 'phone',
    accountId: 'uuid', xhsAccountId: 'user_001', handle: '示例', account: '示例' }, presetState: {
    content: { account: '示例', title: '本次标题', body: '完整正文' }, accountVerified: true, mediaVerified: true,
    media: { uri: 'content://this-file' }, coverSaved: true, declarationDone: true, declarationValue: '无需声明',
    declaration: { verified: '无需声明' } } };
  run.presetState.publishAccount = verifyXhsPublishAccount(run, frame('profile', profile()));
  return run;
}

function harness(frames, options = {}) {
  const run = fixture();
  const actions = [], evidence = [];
  let reads = 0;
  const args = { run, frame: frame('editor', editor()), signal: new AbortController().signal, wait: async () => {},
    async read() {
      const index = Math.min(reads++, frames.length - 1);
      const value = frames[index];
      return frame('observed-' + reads, value);
    },
    async tap(action, shot) { actions.push(['tap', action.label, shot.snapshotId]); },
    async markPublishAttempt({ phase, snapshotId, accountHandle }) {
      assert.equal(accountHandle, 'user_001');
      actions.push(['durable', phase, snapshotId]);
    },
    async savePublishEvidence(input) { evidence.push(input); },
    ...options };
  return { args, actions, evidence };
}

test('publish binds the registered alias and independent handle to the unique editable profile on the same phone', () => {
  const run = fixture();
  assert.equal(run.presetState.publishAccount.accountHandle, 'user_001');
  const check = v => verifyXhsPublishAccount(run, frame('profile', v));
  let v = profile();
  v.nodes[0].bounds.left += 3;
  v.nodes.push(node('示例', 5, 50, 90, 66));
  assert.equal(check(v), null);
  v = profile();
  v.nodes.push({ ...v.nodes[1] });
  assert.equal(check(v), null);
  assert.equal(check({ ...profile(), deviceId: 'other' }), null);
  run.videoTask.xhsAccountId = 'user_002';
  assert.equal(check(profile()), null);
  run.videoTask.xhsAccountId = 'user_001';
  run.videoTask.handle = '@user_002';
  assert.equal(check(profile()), null);
  run.videoTask.handle = '@user_001';
  v = profile(); v.nodes.shift();
  assert.ok(check(v));
});

test('an ordinary publish can be final, and is recorded once before dispatch followed by a fresh receipt', async () => {
  for (const [label, outcome] of [['发布成功', 'published'], ['已提交审核', 'under_review'], ['笔记已提交', 'submitted'], ['发布失败', 'failed']]) {
    const { args, actions, evidence } = harness([receipt(label)]);
    const response = await submitXhsVideo(args);
    assert.equal(response.status, outcome === 'failed' ? 'failed' : 'succeeded');
    assert.equal(response.publishOutcome, outcome);
    assert.deepEqual(actions, [['durable', 'compose', 'editor'], ['tap', '发布笔记', 'editor']]);
    assert.equal(evidence[0].shot.snapshotId, 'observed-1');
    assert.equal(evidence[0].outcome, outcome);
    assert.equal(evidence[0].postUrl, postUrl);
  }
});

test('pending declaration selects one exact alias, re-reads the check, then persists before confirmation once', async () => {
  const { args, actions, evidence } = harness([sheet(false), sheet(), sheet(), receipt('已提交审核')]);
  assert.equal((await submitXhsVideo(args)).publishOutcome, 'under_review');
  assert.deepEqual(actions.map(([kind, label]) => [kind, label]), [
    ['durable', 'compose'], ['tap', '发布笔记'], ['tap', '选择声明：无需声明'], ['durable', 'confirm'], ['tap', '确认并发布']]);
  assert.equal(evidence.length, 1);
});

test('nested ambiguous declaration and old post status cannot justify a second tap or a successful receipt', async () => {
  const conflicting = sheet();
  conflicting.nodes[2].selected = true;
  const duplicate = sheet();
  duplicate.nodes.push({ ...duplicate.nodes.at(-1) });
  const old = view('com.xingin.xhs.index.v2.IndexActivityV2', [
    node('本次标题', 5, 12, 56, 26), node('发布成功', 15, 29, 83, 40), btn('查看笔记', 8, 48, 60, 56)]);
  for (const page of [conflicting, duplicate, old, editor()]) {
    const { args, actions, evidence } = harness([page]);
    assert.equal((await submitXhsVideo(args)).status, 'unknown');
    assert.equal(actions.length, 2);
    assert.equal(evidence[0].outcome, 'unknown');
  }
});

test('prepare, changed identity, stale snapshots and a mismatched declaration never authorize posting', async () => {
  for (const modify of [
    args => { args.run.videoTask.operation = 'xhs_prepare_video'; },
    args => { args.run.presetState.publishAccount.accountId = 'other'; },
    args => { args.run.presetState.declaration.verified = '内容为转载'; },
    args => { args.run.presetState.media.uri = 'content://other'; },
    args => { args.frame.observation.snapshotId = 'other'; },
    args => { args.frame.observation.nodes.push({ ...args.frame.observation.nodes.at(-1) }); },
    args => {
      args.run.presetState.content.title = '第一部Ⅰ';
      args.frame.observation.nodes[0].text = '第一部I';
    },
  ]) {
    const { args, actions } = harness([]);
    modify(args);
    assert.equal((await submitXhsVideo(args)).status, 'blocked');
    assert.deepEqual(actions, []);
  }
  const { args, actions } = harness([]);
  args.markPublishAttempt = async () => { throw Error('write failed'); };
  await assert.rejects(submitXhsVideo(args), /write failed/);
  assert.deepEqual(actions, []);
});

test('unknown delivery cannot authorize a retry or use the editor as post evidence', async () => {
  const { args, actions, evidence } = harness([]);
  args.tap = async () => { throw Error('connection lost'); };
  args.read = async () => { throw Error('no read'); };
  assert.equal((await submitXhsVideo(args)).status, 'unknown');
  assert.equal(actions.length, 1);
  assert.deepEqual(evidence, []);
  const stale = harness([]);
  stale.args.read = async () => frame('editor', receipt('发布成功'));
  assert.equal((await submitXhsVideo(stale.args)).status, 'unknown');
  assert.equal(stale.evidence.length, 0);
  const readFailed = harness([]);
  let reads = 0;
  readFailed.args.read = async () => {
    if (++reads === 1) throw Error('no read');
    return frame('late', receipt('发布成功'));
  };
  assert.equal((await submitXhsVideo(readFailed.args)).status, 'unknown');
  assert.equal(reads, 1);
});

test('lost tap acknowledgment still permits a fresh read-only receipt lookup', async () => {
  const { args, actions, evidence } = harness([receipt('笔记已提交')]);
  args.tap = async () => { throw Error('acknowledgement lost'); };
  assert.equal((await submitXhsVideo(args)).publishOutcome, 'submitted');
  assert.equal(actions.length, 1);
  assert.equal(evidence[0].outcome, 'submitted');
});
