import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MockLanguageModelV4 } from 'ai/test';
import { createDeviceAgent } from '../src/main/device-agent.mjs';
import { createWorkspace } from '../src/main/workspace.mjs';

const template = { id: 'legacy', name: '小红书发布笔记',
  prompt: '按步骤执行。发布前确认内容与封面，发布时声明固定选择「无需声明」。',
  steps: [{ title: '打开小红书' }, { title: '上传内容素材' }, { title: '填写正文内容' }, { title: '发布笔记' }],
};
const usage = { inputTokens: { total: 1, noCache: 1 }, outputTokens: { total: 1, text: 1 } };

async function fixture(t, replay = []) {
  const root = await mkdtemp(join(tmpdir(), 'agenmobi-legacy-video-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const video = join(root, 'clip.mp4');
  const second = join(root, 'other.MP4');
  const image = join(root, 'cover.png');
  const empty = join(root, 'empty.mp4');
  await Promise.all([writeFile(video, 'video fixture'), writeFile(second, 'other fixture'),
    writeFile(image, 'image fixture'), writeFile(empty, '')]);
  const calls = [];
  let data = { deviceAgentRuns: [] };
  let describes = 0;
  let reserves = 0;
  const model = new MockLanguageModelV4({ doGenerate: replay.map(([toolName, input], index) => ({
    content: [{ type: 'tool-call', toolName, toolCallId: `replay-${index}`, input: JSON.stringify(input) }],
    finishReason: { unified: 'tool-calls' }, usage, warnings: [],
  })) });
  const agent = createDeviceAgent({
    store: { read: () => data, update: async update => { const draft = structuredClone(data); update(draft); data = draft; } },
    changed() {}, providers: { resolve: () => ({ api: 'responses' }) }, modelFor: () => model,
    describe: () => {
      describes++;
      return { name: 'Offline fixture', tools: ['send_images', 'send_media', 'get_job', 'get_screen', 'get_ui_tree', 'launch_app'] };
    },
    workspaceFor: id => createWorkspace({ root: join(root, id) }),
    reserve: () => {
      reserves++;
      return { check() {}, release() {}, async call(name, args) {
        calls.push([name, args]);
        if (name === 'send_media') return { jobId: 'video-job' };
        if (name === 'get_job') return { status: 'succeeded', items: [{ mediaUri: 'content://video/1', filename: 'clip.mp4', durationMs: 5000 }] };
        if (name === 'get_screen') return { snapshotId: 'fresh' };
        if (name === 'get_ui_tree') return { packageName: 'com.xingin.xhs', activity: 'Unknown', nodes: [] };
        assert.fail(`unexpected phone call: ${name}`);
      } };
    },
  });
  return { agent, video, second, image, empty, calls, model, counts: () => [describes, reserves, data.deviceAgentRuns.length] };
}

test('fd5696f6 replay cannot fall through from failed video actions to an empty plan and launch_app', async t => {
  const media = 'inputs/clip.mp4';
  const replay = [
    ['send_to_phone', { files: [media] }],
    ['convert_image', { path: media }],
    ['submit_plan', { action: '发布小红书视频', media: [media] }],
    ['submit_plan', { action: '发布小红书视频', media: [] }],
    ['launch_app', { packageName: 'com.xingin.xhs' }],
  ];
  const f = await fixture(t, replay);
  await assert.rejects(f.agent.start({ deviceId: 'phone', source: 'external', templateId: template.id, workflowTemplate: template,
    files: [f.video], message: '用户已明确授权实际发布一篇小红书。先核对账号并使用附件。核对后点击发布一次。' }),
  /先用本次 MP4 运行.*手动发布/);
  assert.equal(f.model.doGenerateCalls.length, 0);
  assert.deepEqual(f.counts(), [0, 0, 0]);
  assert.deepEqual(f.calls, []);
});

test('33129994 replay with two videos cannot submit an empty plan or launch the app', async t => {
  const f = await fixture(t, [['submit_plan', { action: '发布小红书视频', media: [] }], ['launch_app', { packageName: 'com.xingin.xhs' }]]);
  await assert.rejects(f.agent.start({ deviceId: 'phone', source: 'external', templateId: template.id,
    workflowTemplate: template, files: [f.video, f.second], message: '已授权实际发布一条小红书视频笔记。' }), /多个视频.*一个 MP4/);
  assert.equal(f.model.doGenerateCalls.length, 0);
  assert.deepEqual(f.counts(), [0, 0, 0]);
});

test('missing, image-only, URL-only and empty video input stop before phone access', async t => {
  const f = await fixture(t);
  const request = { deviceId: 'phone', source: 'external', templateId: template.id, workflowTemplate: template,
    message: '请准备小红书视频并停在发布前。' };
  for (const files of [[], [f.image]]) {
    await assert.rejects(f.agent.start({ ...request, files, urls: ['https://example.com/clip.mp4'] }), /附上.*一个 MP4/);
  }
  await assert.rejects(f.agent.start({ ...request, files: [f.empty] }), /可用的本次 MP4/);
  await assert.rejects(f.agent.start({ ...request, message: '请发布工作流要求的内容。' }), /缺少本次发布要使用的素材/);
  assert.deepEqual(f.counts(), [0, 0, 0]);
});

test('explicitly preparing via a saved workflow uses send_media, its selected account, and no generic model', async t => {
  const f = await fixture(t);
  const task = await f.agent.start({ deviceId: 'phone', source: 'external', templateId: template.id, workflowTemplate: template,
    message: '本次只准备小红书视频。停在点击「发布」前，不实际发布。\n标题：周末散步记录\n正文：记录一次轻松的周末散步。\n内容声明：内容为自行拍摄',
    files: [f.video], xiaohongshu: true, xhsAccounts: [{ name: '测试账号', handle: 'example' }] });
  const run = await task.done;
  assert.equal(run.status, 'blocked');
  assert.deepEqual(f.calls.map(([name]) => name), ['send_media', 'get_job', 'get_screen', 'get_ui_tree']);
  assert.match(f.calls[0][1].files[0], /inputs\/clip\.mp4$/);
  assert.equal(f.calls[0][1].transferKey, run.id);
  assert.equal(run.plan.action, '准备小红书视频笔记，停在发布前');
  assert.equal(run.plan.account, '测试账号');
  assert.equal(run.plan.title, '周末散步记录');
  assert.equal(run.plan.body, '记录一次轻松的周末散步。');
  assert.equal(f.model.doGenerateCalls.length, 0);
});

test('a request to publish an already prepared draft cannot assume the current draft is the right one', async t => {
  const f = await fixture(t);
  await assert.rejects(f.agent.start({ deviceId: 'phone', prompt: '小红书只发布手机上已经核对的草稿。' }),
    /核对登录账号、已备草稿及其中的视频，再手动发布/);
  assert.deepEqual(f.counts(), [0, 0, 0]);
});

test('a request to prepare and then publish cannot end as preparation success', async t => {
  const f = await fixture(t);
  await assert.rejects(f.agent.start({ deviceId: 'phone', files: [f.video],
    prompt: '请先准备小红书视频，核对后发布并截图确认。' }), /先用本次 MP4 运行.*手动发布/);
  assert.deepEqual(f.counts(), [0, 0, 0]);
});

test('a read-only request can inspect a video attachment without entering the device preset', async t => {
  const f = await fixture(t, [
    ['list_inputs', {}],
    ['finish_task', { status: 'succeeded', message: '已列出视频附件。' }],
  ]);
  const { done } = await f.agent.start({ deviceId: 'phone', files: [f.video], prompt: '请查看这段小红书视频附件的文件名。' });
  const run = await done;
  assert.equal(run.status, 'succeeded');
  assert.deepEqual(run.steps.map(step => step.tool), ['list_inputs']);
  assert.equal(run.message, '已列出视频附件。');
  assert.equal(run.checkpoint, undefined);
  assert.deepEqual(f.calls, []);
});
