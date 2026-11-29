import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDeviceAgent } from '../src/main/device-agent.mjs';
import { createA2aAgent } from '../src/main/a2a-agent.mjs';
import { openStore } from '../src/main/store.mjs';
import { createWorkspace } from '../src/main/workspace.mjs';
import { PNG } from 'pngjs';
import { parseUiHierarchy } from '../src/main/android-ui.mjs';
import { MockLanguageModelV4 } from 'ai/test';
import { runXhsVideoPreset } from '../src/main/xhs-video-preset.mjs';
import { appOperations } from '../src/main/app-operations.mjs';
import { applyXhsRecoveryEffect, inspectXhsVideoCopy, invalidateXhsVideoVerification, runXhsVideoSkill, xhsVideoSkillNames } from '../src/main/xhs-video-skills.mjs';
import { DECLARATIONS } from '../src/main/xhs-compose-actions.mjs';
import { prepareXhsPublication } from '../src/main/xhs-publication-request.mjs';

const b = (left = 50, top = 100, right = 300, bottom = 180) => ({ left, top, right, bottom });
const node = (text, extra = {}) => ({ text, description: '', className: 'android.widget.TextView', bounds: b(), clickable: true, enabled: true, ...extra });
const view = (nodes, activity = 'test.SyntheticActivity') => ({ packageName: 'com.xingin.xhs', width: 1080, height: 2400, nodes, activity });
const content = { account: 'demo', title: '旅行', body: '第一行\n第二行' };
const media = { filename: 'clip.mp4', uri: 'content://video/1', durationSeconds: 39, albumName: 'AgenMobi-abcdef123456' };
const form = (title = '添加标题', body = '添加作品描述') => view([
  node(title, { className: 'android.widget.EditText', bounds: b(45, 771, 1080, 921) }),
  node(body, { className: 'android.widget.EditText', bounds: b(0, 921, 1080, 1251) }),
  node('编辑封面'), node('发布笔记', { bounds: b(400, 2200, 1000, 2290) }),
  node('高级选项', { bounds: b(48, 2150, 300, 2190) }), node('笔记内容声明', { bounds: b(48, 2075, 282, 2120) }),
], 'com.xingin.capa.CapaPostNotePlatformActivity');
const bottom = (text, selected = false) => node(text, { selected, bounds: b(50, 2200, 300, 2300) });
const profile = () => view([node('编辑主页'), node('小红书号：demo'), bottom('首页'), bottom('我', true), bottom('发布')]);
const signal = () => new AbortController().signal;
const declarationValue = '内容为转载';

test('recovery keeps original video and transfer but invalidates all UI verification', () => {
  const state = { content, media, transfer: { jobId: 'job' }, accountVerified: true, mediaVerified: true, mediaCandidate: true,
    coverSaved: true, coverPending: true, coverFrame: 3, manualCover: true, declaration: { verified: true }, declarationDone: true, declarationValue,
    expectedPages: ['publish-form'], albumSearch: { seen: ['old-screen'] }, phase: 'complete' };
  invalidateXhsVideoVerification(state);
  assert.equal(state.media, media);
  assert.deepEqual(state.transfer, { jobId: 'job' });
  assert.equal(state.declarationValue, declarationValue);
  for (const key of ['accountVerified', 'mediaVerified', 'mediaCandidate', 'coverSaved', 'coverPending', 'manualCover', 'declarationDone']) assert.equal(state[key], false);
  assert.equal(state.declaration, null);
  assert.equal(state.expectedPages, undefined);
  assert.equal(state.albumSearch, undefined);
});

test('copy skill refuses swapped fields, foreign drafts, and whitespace-collapsed false matches', async () => {
  for (const observation of [form(content.body, content.title), form('别的草稿', ''), form(content.title, '第一行第二行')]) {
    const result = await runXhsVideoSkill('prepare_copy', { observation, content, mediaVerified: true, phase: 'fill-title' });
    assert.equal(result.copy.conflict, true);
    assert.equal(result.action, null);
    assert.equal(inspectXhsVideoCopy(observation, content).ready, false);
  }
  assert.equal(inspectXhsVideoCopy(form(content.title, content.body), content).ready, true);
});

test('stage media reuses completed transfer and never resends it after recovery', async () => {
  const calls = [];
  const state = { transfer: { jobId: 'original' } };
  const input = { files: [{ name: 'clip.mp4', path: '/workspace/clip.mp4' }], runId: 'original-run' };
  const context = { state, signal: signal(), checkpoint: async () => {}, workspace: { validatePhoneMediaPath: async path => ({ path }) },
    call: async (name, args) => { calls.push([name, args]); assert.equal(name, 'get_job'); return { status: 'succeeded', items: [
      { filename: media.filename, mediaUri: media.uri, durationMs: 39000, albumName: media.albumName },
    ] }; } };
  assert.equal((await runXhsVideoSkill('stage_media', input, context)).ready, true);
  invalidateXhsVideoVerification(state);
  assert.equal((await runXhsVideoSkill('stage_media', input, context)).ready, true);
  assert.deepEqual(calls.map(([name]) => name), ['get_job']);
});

function runner(current, initial = {}) {
  let page = current;
  const calls = [], skills = new Set();
  const run = { id: 'video-run', api: 'responses', presetState: { content, media, declarationValue, ...initial },
    attachments: { files: [{ name: 'clip.mp4', path: '/workspace/clip.mp4' }] }, workspace: {} };
  const args = { run, signal: signal(), savePlan: async () => {}, checkpoint: async () => { if (run.presetState.skill) skills.add(run.presetState.skill.name); },
    call: async (name, args, label) => {
      calls.push({ name, args, label });
      if (name === 'get_screen') return { snapshotId: 'fresh', pngBase64: '', width: 1080, height: 2400 };
      if (name === 'get_ui_tree') return page;
      throw new Error(`Unexpected mutation ${name}: ${label}`);
    } };
  return { run, args, calls, skills, setPage: value => { page = value; } };
}

test('an old completed form cannot pass recovery and cannot be overwritten', async () => {
  const harness = runner(form(content.title, content.body), { accountVerified: true, mediaVerified: true, coverSaved: true, declarationDone: true });
  const result = await runXhsVideoPreset(harness.args);
  assert.equal(result.status, 'blocked');
  assert.match(result.message, /保留当前草稿/);
  assert.equal(harness.calls.some(call => ['tap', 'type_text', 'send_media'].includes(call.name)), false);
});

test('return navigation stops at a draft decision without discarding or saving the unrelated draft', async () => {
  const oldForm = form('旧草稿', '旧正文');
  oldForm.nodes.push(node('返回', { bounds: b(0, 60, 100, 140) }));
  const harness = runner(oldForm, { accountVerified: true, mediaVerified: true });
  const baseCall = harness.args.call;
  harness.args.call = async (name, args, label) => {
    if (name !== 'tap') return baseCall(name, args, label);
    assert.equal(label, '返回核对账号');
    harness.calls.push({ name, args, label });
    harness.setPage(view([node('保存草稿'), node('不保存'), node('继续编辑')]));
    return {};
  };
  assert.equal((await runXhsVideoPreset(harness.args)).status, 'blocked');
  assert.equal(harness.calls.filter(call => call.name === 'tap').length, 1);
  assert.equal(harness.run.presetState.media, media);
});

test('recognized old declaration only closes and uniquely saves the unchanged existing draft', async () => {
  const declaration = view([node('原创声明'), ...DECLARATIONS.map(value => node('', { description: value }))],
    'com.xingin.reactnative.XhsReactTranslucentActivity');
  const oldForm = form('旧视频标题', '旧视频正文');
  oldForm.nodes.push(node('存草稿', { bounds: b(48, 2199, 363, 2265) }));
  const harness = runner(declaration);
  const baseCall = harness.args.call;
  harness.args.call = async (name, args, label) => {
    if (['get_screen', 'get_ui_tree'].includes(name)) return baseCall(name, args, label);
    harness.calls.push({ name, args, label });
    if (name === 'press_key') { assert.equal(args.key, 'BACK'); harness.setPage(oldForm); return {}; }
    assert.equal(label, '保留已有草稿并退出');
    // Save returns to an unknown prompt: the runner must stop, never guess a dismissal.
    harness.setPage(view([node('草稿已保存')])); return {};
  };
  assert.equal((await runXhsVideoPreset(harness.args)).status, 'blocked');
  assert.deepEqual(harness.calls.filter(call => !call.name.startsWith('get_')).map(call => call.name), ['press_key', 'tap']);
  assert.equal(oldForm.nodes[0].text, '旧视频标题');
});

test('draft preservation rejects changed text, ambiguous save controls, and arbitrary dialogs', async () => {
  const state = {};
  const oldForm = form('旧视频标题', '旧视频正文');
  const save = node('存草稿', { bounds: b(48, 2199, 363, 2265) });
  oldForm.nodes.push(save);
  const inspect = observation => runXhsVideoSkill('recover_editor', { observation }, { state });
  assert.equal((await inspect(oldForm)).action.label, '保留已有草稿并退出');
  oldForm.nodes[0].text = '突然切换的草稿';
  assert.equal((await inspect(oldForm)).action, null);
  const ambiguous = { ...oldForm, nodes: [...oldForm.nodes, save] };
  assert.equal((await runXhsVideoSkill('recover_editor', { observation: ambiguous }, { state: {} })).action, null);
  const dialog = view([node('保存草稿并退出'), node('取消')], 'com.xingin.capa.CapaPostNotePlatformActivity');
  assert.equal((await runXhsVideoSkill('recover_editor', { observation: dialog }, { state: {} })).action, null);
  assert.equal((await inspect(view([node('放弃修改'), node('不保存')]))).action, null);
});

const saveDialog = () => view([
  node('确认保存笔记至草稿箱吗?', { clickable: false, bounds: b(135, 1183, 945, 1238) }),
  node('取消', { bounds: b(135, 1286, 540, 1412) }), node('确定', { bounds: b(540, 1286, 945, 1412) }),
], 'com.xingin.capa.post.platform.activity.CapaPostNotePlatformActivity');

test('resumed save dialog is cancelled, old draft reread, then exact save confirmation accepted', async () => {
  const harness = runner(saveDialog()); // Legacy checkpoint has no recoveryDraft.
  const oldForm = form('旧稿标题', '旧稿正文');
  oldForm.nodes.push(node('存草稿', { bounds: b(48, 2199, 363, 2265) }));
  const baseCall = harness.args.call;
  harness.args.call = async (name, args, label) => {
    if (['get_screen', 'get_ui_tree'].includes(name)) return baseCall(name, args, label);
    harness.calls.push({ name, args, label });
    const next = { '取消旧草稿保存确认以重新核对': oldForm, '保留已有草稿并退出': saveDialog(),
      '确认保留已有草稿': view([node('草稿已保存')]) }[label];
    assert.ok(next, label); harness.setPage(next); return {};
  };
  assert.equal((await runXhsVideoPreset(harness.args)).status, 'blocked');
  assert.deepEqual(harness.calls.filter(call => call.name === 'tap').map(call => call.label), [
    '取消旧草稿保存确认以重新核对', '保留已有草稿并退出', '确认保留已有草稿',
  ]);
});

test('saved intent survives recovery but cannot confirm until same old draft is reread', async () => {
  const state = {};
  const oldForm = form('旧稿标题', '旧稿正文');
  oldForm.nodes.push(node('存草稿', { bounds: b(48, 2199, 363, 2265) }));
  const skill = observation => runXhsVideoSkill('recover_editor', { observation }, { state });
  let planned = await skill(oldForm); applyXhsRecoveryEffect(state, planned.effect);
  const fingerprint = state.recoveryDraft.fingerprint;
  invalidateXhsVideoVerification(state);
  assert.equal(state.recoveryDraft.fingerprint, fingerprint);
  planned = await skill(saveDialog());
  assert.equal(planned.effect, 'cancelForRevalidation'); applyXhsRecoveryEffect(state, planned.effect);
  oldForm.nodes[0].text = '切换后的另一草稿';
  assert.equal((await skill(oldForm)).action, null);
  for (const invalid of [view([node('确定')]), { ...saveDialog(), packageName: 'other.app' },
    { ...saveDialog(), nodes: [...saveDialog().nodes, saveDialog().nodes[2]] },
    { ...saveDialog(), nodes: saveDialog().nodes.map(node => node.text === '确定' ? { ...node, bounds: b(50, 50, 100, 100) } : node) }]) {
    assert.equal((await skill(invalid)).action, null);
  }
  invalidateXhsVideoVerification(state);
  assert.equal((await skill(saveDialog())).action, null); // No endless cancellation on repeated resumes.
});

function prepareScenario({ manual = false, requestedDeclaration = declarationValue, withCover = true } = {}) {
  const harness = runner(profile(), { declarationValue: requestedDeclaration, ...(withCover ? { coverRequired: true } : {}) });
  const usage = { inputTokens: { total: 1 }, outputTokens: { total: 1 } };
  harness.run.model = new MockLanguageModelV4({ doGenerate: async () => ({ content: [
    { type: 'tool-call', toolCallId: 'cover', toolName: 'choose_frame', input: '{"index":1}' },
  ], finishReason: { unified: 'tool-calls', raw: 'tool_calls' }, usage, warnings: [] }) });
  const menu = view([node('从相册选择', { bounds: b(0, 1577, 1080, 1787) }), node('相机'), node('写文字'), node('取消')], 'com.xingin.xhs.index.v2.IndexActivityV2');
  const album = view([node('照片'), node('视频'), node('下一步'), node(media.filename)]);
  const preview = selected => view([node('返回'), node('选择'), node('00:00'),
    node('00:39', { bounds: b(960, 2144, 1044, 2188) }), node(selected ? '下一步(1)' : '下一步')], 'com.xingin.capa.material.preview.MaterialPreviewActivity');
  const editor = view([node('视频编辑'), node('下一步')]);
  const cover = view([node('编辑封面'), node('完成'),
    node('左右滑动，选择最优的封面', { bounds: b(45, 1926, 513, 1971) }), node('相册', { bounds: b(81, 2082, 141, 2117) }),
    node('', { className: 'androidx.recyclerview.widget.RecyclerView', bounds: b(201, 2007, 401, 2139) }),
    node('', { className: 'android.widget.FrameLayout', bounds: b(201, 2007, 301, 2139) }),
    node('', { className: 'android.widget.FrameLayout', bounds: b(301, 2007, 401, 2139) }),
  ], 'com.xingin.capa.VideoCoverChooseActivity');
  if (manual) {
    // This XHS layout exposes the video strip but no clickable frame children.
    cover.nodes = cover.nodes.filter(item => !item.className.endsWith('FrameLayout'));
    cover.windowInstance = '1'.repeat(64);
  }
  let title = '添加标题', body = '添加作品描述', focused = -1, declared = false;
  const compose = () => { const result = form(title, body); if (focused >= 0) result.nodes[focused].focused = true; return result; };
  const declaration = () => view([node('原创声明'), ...DECLARATIONS.map((value, i) => node('', {
    description: value, checked: value === requestedDeclaration && declared, bounds: b(50, 300 + i * 100, 1000, 380 + i * 100),
  }))], 'com.xingin.reactnative.XhsReactTranslucentActivity');
  const baseCall = harness.args.call;
  harness.args.call = async (name, args, label) => {
    if (['get_screen', 'get_ui_tree'].includes(name)) return baseCall(name, args, label);
    harness.calls.push({ name, args, label });
    if (name === 'type_text') {
      if (focused === 0) title = args.text; else if (focused === 1) body = args.text; else assert.fail('No field focus');
      harness.setPage(compose()); return {};
    }
    const next = { '打开创作入口': () => menu, '从相册选择': () => album, '查看本次视频': () => preview(false),
      '选中本次视频': () => preview(true), '进入视频编辑': () => editor, '进入笔记编辑': compose,
      '编辑封面': () => cover, '选择封面帧': () => cover, '确认封面': compose,
      '填写标题': () => { focused = 0; return compose(); }, '填写正文': () => { focused = 1; return compose(); },
      '打开笔记内容声明': declaration,
      [`选择声明：${requestedDeclaration}`]: () => { declared = true; return compose(); }, '关闭已核对的声明面板': compose,
    }[label];
    assert.ok(next, `Unexpected action: ${name} ${label}`);
    harness.setPage(next()); return {};
  };
  return { ...harness, cover, reset() {
    harness.setPage(profile());
    title = '添加标题'; body = '添加作品描述'; focused = -1;
  } };
}

test('normal runner selects the requested repost declaration and verifies the result without publishing', async () => {
  const harness = prepareScenario();
  let evidence;
  harness.args.saveEvidence = async value => { evidence = value; assert.notEqual(harness.run.presetState.phase, 'complete'); };
  const result = await runXhsVideoPreset(harness.args);
  assert.equal(result.status, 'succeeded', result.message);
  assert.match(result.message, /「内容为转载」已核对/);
  assert.equal(harness.calls.filter(call => call.label === `选择声明：${declarationValue}`).length, 1);
  assert.equal(evidence.shot.snapshotId, 'fresh');
  assert.ok(Object.values(evidence.checks).every(value => value === true));
  assert.deepEqual([...harness.skills].sort(), [...xhsVideoSkillNames].sort());
  assert.deepEqual(appOperations.xhs_prepare_video.skills, xhsVideoSkillNames);
  assert.equal(harness.calls.some(call => /^(?:发布|发布笔记)$/u.test(call.label ?? '')), false);
  assert.equal(harness.calls.filter(call => call.name === 'type_text').length, 2);
  harness.reset();
  await assert.rejects(runXhsVideoPreset({ ...harness.args, saveEvidence: async () => { throw new Error('XHS_EVIDENCE_REQUIRED'); } }), /XHS_EVIDENCE_REQUIRED/);
  assert.notEqual(harness.run.presetState.phase, 'complete');
});

test('offline replay checks two fresh editor frames before a single preview pause', { concurrency: true }, async t => {
  // Redacted replay of run steps 31–35: enter editor, screenshot, dump timeout,
  // screenshot, dump timeout. The replay uses synthetic UI and no device transport.
  await Promise.all(['recovers', 'wrong-window', 'stale-frame', 'visual-rejected', 'stays-busy'].map(variant => t.test(variant, async () => {
    const harness = prepareScenario();
    const PREVIEW_ACTIVITY = 'com.xingin.capa.videotool.VideoEditActivityV3';
    const editor = view([node('选择音乐'), node('下一步')], PREVIEW_ACTIVITY);
    harness.run.deviceId = 'synthetic-android-1';
    let entered = false, paused = false, sequence = 0, editorReads = 0, verified = 0;
    let snapshotId;
    const trace = [];
    const model = harness.run.model;
    harness.run.model = new MockLanguageModelV4({ doGenerate: async args => {
      if (!JSON.stringify(args.prompt).includes('可暂停播放的视频预览')) return model.doGenerate(args);
      verified++;
      assert.match(JSON.stringify(args.prompt), /540, 1104/u);
      trace.push('verify-on-fresh-frame');
      return { content: [{ type: 'tool-call', toolCallId: 'verify', toolName: 'verify_control',
        input: JSON.stringify({ present: variant !== 'visual-rejected' }) }],
      finishReason: { unified: 'tool-calls', raw: 'tool_calls' },
      usage: { inputTokens: { total: 1 }, outputTokens: { total: 1 } }, warnings: [] };
    } });
    const baseCall = harness.args.call;
    harness.args.call = async (name, args, label) => {
      if (name === 'get_screen') {
        if (entered) trace.push('screenshot');
        if (!(variant === 'stale-frame' && entered && editorReads === 1)) snapshotId = `shot-${++sequence}`;
        return { snapshotId, deviceId: harness.run.deviceId, width: 1080, height: 2400, pngBase64: 'AA==' };
      }
      assert.equal(args.snapshotId, snapshotId);
      const binding = { snapshotId, deviceId: harness.run.deviceId };
      if (entered && name === 'get_ui_tree') {
        editorReads++;
        const windowInstance = (variant === 'wrong-window' && editorReads > 1 ? 'b' : 'a').repeat(64);
        if (paused && variant !== 'stays-busy') {
          trace.push('fresh-tree');
          return { ...editor, ...binding, windowInstance };
        }
        trace.push('ADB_TIMEOUT');
        return { ...editor, ...binding, windowInstance, nodes: [], treeUnavailable: true, treeReadError: 'ADB_TIMEOUT' };
      }
      if (label === '进入视频编辑') { entered = true; trace.push('enter-editor'); }
      if (label === '暂停视频预览') {
        assert.equal(verified, 1);
        assert.equal(paused, false);
        paused = true;
        trace.push('pause');
        harness.calls.push({ name, args, label });
        return { dispatched: true };
      }
      if (label === '进入笔记编辑') { entered = false; trace.push('enter-compose'); }
      const result = await baseCall(name, args, label);
      return name === 'get_ui_tree' ? { ...result, ...binding } : result;
    };
    const result = await runXhsVideoPreset(harness.args);
    assert.deepEqual(trace.slice(0, 5), ['enter-editor', 'screenshot', 'ADB_TIMEOUT', 'screenshot', 'ADB_TIMEOUT']);
    assert.equal(harness.calls.some(call => /^(?:发布|发布笔记)$/u.test(call.label ?? '')), false);
    if (variant === 'recovers') {
      assert.equal(result.status, 'succeeded', result.message);
      assert.deepEqual(trace.slice(5), ['verify-on-fresh-frame', 'pause', 'screenshot', 'fresh-tree', 'enter-compose']);
    } else {
      assert.equal(result.status, 'blocked', result.message);
      assert.match(result.message, /视频编辑/u);
      assert.equal(paused, variant === 'stays-busy');
      assert.equal(editorReads, paused ? 3 : 2);
      assert.equal(verified, ['stays-busy', 'visual-rejected'].includes(variant) ? 1 : 0);
    }
  })));
});

test('tree timeouts on resume, without a verified editor transition, stop after bounded reads', async () => {
  const harness = runner({ ...view([], 'com.xingin.capa.videotool.VideoEditActivityV3'), treeUnavailable: true,
    treeReadError: 'ADB_TIMEOUT', windowInstance: 'a'.repeat(64) }, { accountVerified: true, mediaVerified: true });
  const result = await runXhsVideoPreset(harness.args);
  assert.equal(result.status, 'blocked');
  assert.match(result.message, /手机暂时无法读取页面控件/u);
  assert.deepEqual(harness.calls.map(call => call.name), Array(3).fill(['get_screen', 'get_ui_tree']).flat());
});

// Synthetic cover picker pixels: a moving preview, a moving outline, and
// recognizably different thumbnails. No real account or video is used.
function coverScreenshot({ selection = 0, clip = 0, blank = false } = {}) {
  const image = new PNG({ width: 1080, height: 2400 });
  image.data.fill(255);
  image.data.fill(selection * 30, 1080 * 4 * 400, 1080 * 4 * 410);
  if (!blank) {
    for (let y = 2007; y < 2139; y++) {
      for (let x = 201; x < 401; x++) {
        const offset = (image.width * y + x) * 4;
        image.data[offset] = (x * 11 + clip * 73) % 256;
        image.data[offset + 1] = (y * 13) % 256;
        image.data[offset + 2] = (x + y * 5) % 256;
        if (x === 201 + selection * 22) image.data.fill(255, offset, offset + 3);
      }
    }
  }
  return PNG.sync.write(image).toString('base64');
}

test('without a requested cover or declaration the runner keeps defaults and skips both steps', async () => {
  const harness = prepareScenario({ withCover: false, requestedDeclaration: null });
  let evidence;
  harness.args.saveEvidence = async value => { evidence = value; };
  const result = await runXhsVideoPreset(harness.args);
  assert.equal(result.status, 'succeeded', result.message);
  assert.equal(harness.skills.has('prepare_cover'), false, JSON.stringify([...harness.skills, harness.run.presetState.declarationValue]));
  assert.equal(harness.skills.has('set_declaration'), false, JSON.stringify([...harness.skills, harness.calls.map(c => c.label)]));
  assert.equal(harness.calls.some(call => /^选择声明/u.test(call.label ?? '')), false);
  assert.equal(evidence.checks.declaration, false);
  assert.equal(harness.calls.some(call => /^(?:发布|发布笔记)$/u.test(call.label ?? '')), false);
});

test('manual cover handoff binds a fresh picker to the original account, media, window and frame strip', async () => {
  const harness = prepareScenario({ manual: true });
  const deviceId = 'synthetic-device';
  harness.run.deviceId = deviceId;
  let pngBase64 = coverScreenshot();
  let sequence = 0, snapshotId, reusedSnapshot;
  const baseCall = harness.args.call;
  harness.args.call = async (name, args, label) => {
    if (name === 'get_screen') {
      snapshotId = reusedSnapshot ?? `screen-${++sequence}`;
      return { snapshotId, deviceId, pngBase64, width: 1080, height: 2400 };
    }
    if (name === 'get_ui_tree') {
      assert.equal(args.snapshotId, snapshotId);
      return { ...await baseCall(name, args, label), snapshotId, deviceId };
    }
    assert.equal(args.snapshotId, snapshotId);
    return baseCall(name, args, label);
  };
  const first = await runXhsVideoPreset(harness.args);
  assert.equal(first.status, 'blocked');
  assert.match(first.message, /选好封面/);
  const saved = structuredClone(harness.run.presetState);
  assert.match(saved.coverHandoff.identity, /^[a-f0-9]{64}$/u);
  const sameClip = coverScreenshot({ selection: 4 });
  const mutations = () => harness.calls.filter(call => !call.name.startsWith('get_'));
  const before = mutations().length;
  for (const variant of ['other-video', 'other-window', 'legacy', 'lost-checkpoint', 'stale-shot', 'blank', 'unrelated-form', 'other-account', 'other-uri']) {
    harness.run.presetState = structuredClone(saved);
    let page = harness.cover;
    pngBase64 = sameClip;
    reusedSnapshot = undefined;
    if (variant === 'other-video') pngBase64 = coverScreenshot({ clip: 1 });
    if (variant === 'other-window') page = { ...page, windowInstance: '2'.repeat(64) };
    if (variant === 'legacy') { delete harness.run.presetState.coverHandoff; harness.run.presetState.manualCover = true; }
    if (variant === 'lost-checkpoint') delete harness.run.presetState.coverHandoff;
    if (variant === 'stale-shot') reusedSnapshot = saved.coverHandoff.snapshotId;
    if (variant === 'blank') pngBase64 = coverScreenshot({ blank: true });
    if (variant === 'unrelated-form') page = form('旧草稿');
    if (variant === 'other-account') harness.run.presetState.content.account = 'other';
    if (variant === 'other-uri') harness.run.presetState.media.uri = 'content://video/2';
    harness.setPage(page);
    invalidateXhsVideoVerification(harness.run.presetState); // device-agent.resume, before the preset's own invalidation.
    const result = await runXhsVideoPreset(harness.args);
    assert.equal(result.status, 'blocked', variant);
    assert.match(result.message, /保留当前草稿/, variant);
    assert.equal(mutations().length, before, variant);
  }
  harness.run.presetState = saved;
  invalidateXhsVideoVerification(saved);
  harness.setPage(harness.cover);
  pngBase64 = sameClip;
  reusedSnapshot = undefined;
  let evidence;
  harness.args.saveEvidence = async value => { evidence = value; };
  const result = await runXhsVideoPreset(harness.args);
  assert.equal(result.status, 'succeeded', result.message);
  assert.equal(mutations()[before].label, '确认封面');
  assert.equal(mutations().filter(call => call.label === '确认封面').length, 1);
  assert.equal(mutations().some(call => ['发布', '发布笔记', '选择封面帧'].includes(call.label)), false);
  assert.equal(harness.run.presetState.coverHandoff, undefined);
  assert.ok(evidence.checks.cover && evidence.checks.publishNotInvoked);
});

test('runner recovers from real folder popup, reuses media, and searches more than two pages with fresh snapshots', async () => {
  const xml = readFileSync(new URL('./fixtures/xhs-album-clipped.xml', import.meta.url), 'utf8');
  const nodes = parseUiHierarchy(xml, 1080, 2265, 1080, 2265).nodes;
  const folders = index => ({ ...view(nodes.map(node => ({ ...node,
    text: node.text === '全部' ? `全部-${index}` : index === 3 && node.text === 'AgenMobi-e928d5e06d94' ? media.albumName : node.text,
  })), 'com.xingin.capa.album.CapaAlbumActivity'), height: 2265 });
  const album = view([node('照片'), node('视频'), node('草稿箱'), node('关闭'),
    node('Movies', { clickable: false, bounds: b(210, 170, 354, 231) }),
    node('', { className: 'android.widget.RelativeLayout', bounds: b(210, 135, 426, 267) }),
  ], 'com.xingin.capa.album.CapaAlbumActivity');
  const menu = view([node('从相册选择', { bounds: b(0, 1577, 1080, 1787) }), node('相机'), node('写文字'), node('取消')], 'com.xingin.xhs.index.v2.IndexActivityV2');
  const harness = runner(folders(0), { albumSearch: { seen: ['stale-session'] } });
  const baseCall = harness.args.call;
  let swipes = 0, sequence = 0, snapshotId;
  harness.args.call = async (name, args, label) => {
    if (name === 'get_screen') { snapshotId = `fresh-${++sequence}`; return { snapshotId, width: 1080, height: 2265 }; }
    if (name === 'get_ui_tree') { assert.equal(args.snapshotId, snapshotId); return baseCall(name, args, label); }
    harness.calls.push({ name, args, label });
    assert.equal(args.snapshotId, snapshotId);
    if (name === 'swipe') {
      assert.equal(label, '向下查找本次相册');
      assert.ok(args.fromY > args.toY && args.toY > 267 && args.fromY < 2265);
      harness.setPage(folders(++swipes)); return {};
    }
    const next = { '关闭相册筛选以重新核对账号': album, '返回核对账号': profile(), '打开创作入口': menu,
      '从相册选择': album, '切换本次相册': folders(0), '打开本次相册': view([]),
    }[label];
    assert.ok(next, `Unexpected action: ${name} ${label}`);
    harness.setPage(next); return {};
  };
  const result = await runXhsVideoPreset(harness.args);
  assert.equal(result.status, 'blocked'); // Fixture deliberately ends after opening the exact folder.
  assert.equal(swipes, 3);
  assert.equal(harness.run.presetState.albumSearch, undefined); // Unexpected terminal page invalidates the search session.
  assert.ok(harness.calls.some(call => call.name === 'tap' && call.label === '打开本次相册'));
  assert.equal(harness.calls.some(call => call.name === 'send_media'), false);
});

test('clipped final folder cannot be tapped unless the same screenshot confirms its exact name and count', async () => {
  const xml = readFileSync(new URL('./fixtures/xhs-album-bottom-clipped.xml', import.meta.url), 'utf8');
  const folders = view(parseUiHierarchy(xml, 1080, 2400, 1080, 2400).nodes, 'com.xingin.capa.album.CapaAlbumActivity');
  const album = view([node('照片'), node('视频'), node('草稿箱'), node('关闭'),
    node('Movies', { clickable: false, bounds: b(210, 170, 354, 231) }),
    node('', { className: 'android.widget.RelativeLayout', bounds: b(210, 135, 426, 267) }),
  ], 'com.xingin.capa.album.CapaAlbumActivity');
  const menu = view([node('从相册选择', { bounds: b(0, 1577, 1080, 1787) }), node('相机'), node('写文字'), node('取消')], 'com.xingin.xhs.index.v2.IndexActivityV2');
  for (const present of [false, true]) {
    const harness = runner(profile(), { media: { ...media, albumName: 'AgenMobi-bf64443a1f14' } });
    let verifications = 0;
    harness.run.model = new MockLanguageModelV4({ doGenerate: async ({ prompt }) => {
      verifications++;
      const text = JSON.stringify(prompt);
      assert.match(text, /AgenMobi-bf64443a1f14/);
      assert.match(text, /数量明确为数字 1/);
      assert.match(text, /2184/);
      return { content: [{ type: 'tool-call', toolCallId: 'verify', toolName: 'verify_control', input: JSON.stringify({ present }) }],
        finishReason: { unified: 'tool-calls', raw: 'tool_calls' },
        usage: { inputTokens: { total: 1 }, outputTokens: { total: 1 } }, warnings: [] };
    } });
    const baseCall = harness.args.call;
    harness.args.call = async (name, args, label) => {
      if (['get_screen', 'get_ui_tree'].includes(name)) return baseCall(name, args, label);
      harness.calls.push({ name, args, label });
      assert.equal(args.snapshotId, 'fresh');
      const next = { '打开创作入口': menu, '从相册选择': album, '切换本次相册': folders,
        '向下查找本次相册': folders, '打开本次相册': view([]),
      }[label];
      assert.ok(next, `Unexpected action: ${name} ${label}`);
      harness.setPage(next); return {};
    };
    await runXhsVideoPreset(harness.args);
    assert.equal(verifications, 1);
    assert.equal(harness.calls.some(call => call.name === 'tap' && call.label === '打开本次相册'), present);
  }
});

test('A2A dispatches a structured publication, persists each attempt before dispatch, and returns the verified receipt', async t => {
  const h = prepareScenario({ requestedDeclaration: '无需声明' });
  const root = await mkdtemp(join(tmpdir(), 'agenmobi-publish-replay-'));
  t.after(() => rm(root, { force: true, recursive: true }));
  const storePath = join(root, 'state.json');
  const store = await openStore(storePath);
  const file = join(root, 'clip.mp4');
  const baseCall = h.args.call, deviceId = 'fixture-phone';
  let serial = 0;
  const order = [];
  const bitmap = new PNG({ width: 1080, height: 2400 });
  bitmap.data.fill(255);
  const editorPng = PNG.sync.write(bitmap).toString('base64');
  bitmap.data[0] = 0;
  const receiptPng = PNG.sync.write(bitmap).toString('base64');
  const sourceSheet = checked => view([
    node('声明内容来源', { bounds: b(48, 800, 450, 890) }),
    ...DECLARATIONS.map((label, i) => node(label === '无需声明' ? '我的内容无需任何声明' : label, {
      bounds: b(48, 950 + i * 150, 1032, 1060 + i * 150), checked: checked && label === '无需声明',
    })),
    node('确认并发布', { bounds: b(48, 2200, 1032, 2340) }),
  ], 'com.xingin.capa.CapaPostNotePlatformActivity');
  let submittedFromCompose = false, submittedFromSheet = false;
  const call = async (name, args) => {
    const active = agent.state()[0];
    const label = active.message;
    if (name === 'send_media') {
      assert.equal(args.transferKey, active.id);
      assert.equal(args.files.length, 1);
      assert.equal(await readFile(args.files[0], 'utf8'), 'fixture media bytes');
      order.push({ kind: 'send' });
      return { jobId: 'mp4-job' };
    }
    if (name === 'get_job') {
      assert.deepEqual(args, { jobId: 'mp4-job' });
      order.push({ kind: 'indexed' });
      return { status: 'succeeded', items: [{ filename: media.filename, mediaUri: media.uri, albumName: media.albumName, durationMs: 39000 }] };
    }
    if (name === 'tap' && ['发布笔记', '确认并发布'].includes(label)) {
      const disk = JSON.parse(await readFile(storePath, 'utf8')).deviceAgentRuns[0];
      const phase = label === '发布笔记' ? 'compose' : 'confirm';
      assert.equal(disk.publishAttempt.phase, phase);
      assert.equal(disk.publishAttempt.snapshotId, args.snapshotId);
      assert.equal(disk.presetState.publishAccount.accountHandle, 'demo');
      assert.equal(disk.presetState.media.uri, media.uri);
      assert.equal(disk.presetState.declaration.verified, '无需声明');
      assert.ok((await readdir(join(root, active.id, 'work'))).some(value => value.startsWith('video-ready-')));
      order.push({ kind: 'durable-' + phase, snapshotId: disk.publishAttempt.snapshotId });
    }
    if (name === 'tap' && label === '发布笔记') {
      order.push({ kind: 'tap-compose', snapshotId: args.snapshotId });
      submittedFromCompose = true;
      h.setPage(sourceSheet(false));
      return { dispatched: true };
    }
    if (name === 'tap' && submittedFromCompose && label === '选择声明：无需声明') {
      order.push({ kind: 'select-exact-declaration', snapshotId: args.snapshotId });
      h.setPage(sourceSheet(true));
      return { dispatched: true };
    }
    if (name === 'tap' && label === '确认并发布') {
      order.push({ kind: 'tap-confirm', snapshotId: args.snapshotId });
      submittedFromSheet = true;
      h.setPage(view([node('发布成功'), node('查看笔记')], 'com.xingin.capa.PublishResultActivity'));
      return { dispatched: true };
    }
    const result = await baseCall(name, args, label);
    if (name === 'get_screen') return { ...result, deviceId, pngBase64: submittedFromSheet ? receiptPng : editorPng,
      snapshotId: String(++serial), capturedAt: new Date().toISOString() };
    if (name === 'get_ui_tree') return { ...result, deviceId, snapshotId: String(serial) };
    return result;
  };
  const agent = createDeviceAgent({ store, changed() {}, providers: { resolve: () => ({ api: 'responses' }) },
    modelFor: () => h.run.model, describe: () => ({ tools: ['send_media'] }), workspaceFor: id => createWorkspace({ root: join(root, id) }),
    reserve: () => ({ check() {}, release() {}, call }) });
  const template = { id: 'fixture-flow', name: '小红书发布笔记', approval: 'auto',
    prompt: '发布时内容声明固定选择「无需声明」。', steps: [{ title: '发布笔记' }] };
  const accounts = [{ deviceId, accountId: 'test-account', handle: 'demo', platform: 'xiaohongshu' }];
  let task;
  const a2a = createA2aAgent({ store, handlers: {
    get: id => agent.get(id),
    publishVideo: async request => {
      assert.equal(request.workflow, template.id);
      const { publication, variables, target } = prepareXhsPublication({ request, template, accounts });
      await writeFile(file, Buffer.from(request.attachments[0].base64, 'base64'));
      task = await agent.start({ deviceId, requestId: request.requestId, source: 'external', files: [file],
        videoTask: { ...target, ...publication }, variables });
      return { runs: [{ runId: task.accepted.id }] };
    },
  } });
  const rpc = (method, params) => a2a.handle({ jsonrpc: '2.0', id: 1, method, params });
  const parts = [{ data: { skillId: 'xhs_publish_video', publicationId: 'note-1', workflowId: template.id, deviceId,
    accountId: 'test-account', xhsAccountId: 'demo', title: content.title, body: content.body, contentSource: '符合无需声明条件' } },
  { raw: Buffer.from('fixture media bytes').toString('base64'), filename: 'clip.mp4', mediaType: 'video/mp4' }];
  const send = () => rpc('SendMessage', { message: { messageId: randomUUID(), role: 'ROLE_USER', parts } });
  const dispatched = await send();
  assert.equal(dispatched.error, undefined);
  const taskId = dispatched.result.task.id;
  const result = await task.done;
  assert.equal(result.status, 'succeeded', result.message);
  assert.equal(result.result.stage, 'published');
  assert.equal(result.result.published, true);
  assert.equal(result.result.verifiedDeclaration, '无需声明');
  assert.equal(result.confirmation, undefined);
  assert.match(result.result.evidence.path, /^work\/video-publish-/u);
  assert.equal((await readFile(join(root, result.id, result.result.evidence.path))).toString('base64'), receiptPng);
  const disk = (await openStore(storePath)).read().deviceAgentRuns[0];
  assert.deepEqual(disk.result, result.result);
  const { result: receipt } = await rpc('GetTask', { id: taskId });
  assert.equal(receipt.status.state, 'TASK_STATE_COMPLETED');
  assert.equal(receipt.artifacts[0].parts[0].data.stage, 'published');
  assert.equal(receipt.artifacts[0].parts[0].data.verifiedDeclaration, '无需声明');
  assert.equal((await send()).result.task.id, taskId);
  assert.deepEqual(order.map(item => item.kind), ['send', 'indexed', 'durable-compose', 'tap-compose',
    'select-exact-declaration', 'durable-confirm', 'tap-confirm']);
  const ids = order.slice(2).map(item => Number(item.snapshotId));
  assert.deepEqual(ids, [serial - 3, serial - 3, serial - 2, serial - 1, serial - 1]);
});
