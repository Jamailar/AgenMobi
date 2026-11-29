import assert from 'node:assert/strict';
import test from 'node:test';
import { PNG } from 'pngjs';
import { runXhsImagePreset } from '../src/main/xhs-image-preset.mjs';
import { planXhsImagePicker, referenceFromSquarePng } from '../src/main/xhs-image-picker.mjs';
import { DECLARATIONS } from '../src/main/xhs-compose-actions.mjs';

const runId = '7e21a65c-7cca-4fca-89aa-d432c2a48436', deviceId = 'demo-phone';
const albumName = 'AgenMobi-7e21a65c7cca', activity = 'com.xingin.capa.CapaAlbumActivity';
const node = (text, left, top, right, bottom, extra = {}) => ({ text, enabled: true, className: 'android.widget.TextView',
  bounds: { left, top, right, bottom }, ...extra });
const btn = (text, left, top, right, bottom, extra) => node(text, left, top, right, bottom, { clickable: true, ...extra });
const view = (activity, nodes) => ({ packageName: 'com.xingin.xhs', activity, nodes, width: 300, height: 600,
  windowInstance: (activity.includes('Album') ? 'a' : 'b').repeat(64) });
const items = ['01', '02'].map((ordinal, i) => ({ label: 'file-' + ordinal + '.png', filename: 'agenmobi-' + ordinal + '-' + runId + '.png',
  uri: 'content://media/external/images/media/' + (101 + i) }));
const media = { albumName, items };
const next = count => btn('下一步' + (count ? '(' + count + ')' : ''), 200, 530, 290, 565, { enabled: count > 0 });
const header = name => [node(name, 76, 30, 174, 56), btn('', 66, 24, 190, 66, { className: 'android.widget.RelativeLayout' })];
const folder = count => view(activity, [node('', 0, 62, 300, 550, { className: 'android.widget.ListView' }),
  node('', 0, 65, 300, 124, { className: 'android.widget.RelativeLayout' }),
  node(albumName, 18, 75, 152, 113), node(String(count), 157, 77, 175, 107)]);
const tile = (index, left, selected, named = true) => [
  node(named ? items[index].filename : '', left, 115, left + 96, 211, { className: 'android.widget.ImageView', clickable: true }),
  btn(selected ? String(selected) : '未选中', left + 66, 116, left + 94, 144, { className: 'android.widget.CheckBox', checked: Boolean(selected) }),
];
const grid = (count, order = [1, 0], name = albumName) => view(activity, [...header(name), next(count),
  ...order.flatMap((index, slot) => tile(index, slot * 100 + 2, index < count ? index + 1 : 0))]);
const profile = () => view('com.xingin.xhs.IndexActivityV2', [node('示例', 30, 15, 90, 30),
  node('小红书号：user_001', 30, 35, 120, 50), node('编辑主页', 15, 60, 75, 80),
  btn('我', 222, 560, 292, 596, { selected: true }), btn('发布', 121, 560, 180, 596)]);
const collapsed = () => view('com.xingin.xhs.IndexActivityV2', [node('笔记', 10, 70, 65, 102), node('收藏', 70, 70, 130, 102),
  btn('我', 222, 560, 292, 596, { selected: true })]);
const editor = () => view('com.xingin.capa.CapaPostNotePlatformActivity', [
  node('图片标题', 5, 95, 290, 120, { className: 'android.widget.EditText' }),
  node('图片正文', 5, 130, 290, 180, { className: 'android.widget.EditText' }),
  node('高级选项', 10, 300, 140, 330), node('笔记内容声明', 10, 380, 140, 410), btn('发布笔记', 152, 533, 290, 567)]);
const declaration = () => view('com.xingin.capa.CapaPostNotePlatformActivity', [node('原创声明', 10, 115, 130, 145),
  ...DECLARATIONS.map((label, i) => btn(label, 20, 160 + i * 45, 280, 200 + i * 45, { selected: label === '含 AI 合成内容' }))]);
const receipt = () => view('com.xingin.capa.PublishResultActivity', [node('发布成功', 40, 150, 140, 200), btn('查看笔记', 40, 300, 180, 350)]);

function harness({ beforeRead, changeJob, initial = 'profile', explicitDeclaration = true, fillCopy = false } = {}) {
  let screen = initial, count = 0, screenshot = 0;
  const calls = [], events = [];
  const textFields = ['添加标题', '添加正文'];
  let focused = -1;
  const files = items.map(i => ({ name: i.label, path: 'inputs/' + i.label }));
  const run = { id: runId, deviceId, videoTask: { operation: 'xhs_publish_images', deviceId,
    imageCount: 2, xhsAccountId: 'user_001', accountId: 'uuid', account: '示例', handle: '示例',
    ...(explicitDeclaration ? { requiredDeclaration: '含 AI 合成内容' } : {}) },
    attachments: { files }, workspace: { validatePhoneMediaPath: async path => ({ path: '/temp/' + path, name: path.slice(7), kind: 'image' }) },
    presetState: { declarationValue: explicitDeclaration ? '含 AI 合成内容' : undefined,
      content: { title: '图片标题', body: '图片正文', account: '示例' } } };
  function currentView() {
    const result = ({ profile, collapsed, recent: () => grid(0, [1, 0], '最近项目'), folder: () => folder(2),
      album: () => grid(count), editor, declaration, receipt })[screen]();
    if (screen === 'editor' && fillCopy) {
      for (const [i, value] of textFields.entries()) Object.assign(result.nodes[i], { text: value, focused: i === focused });
    }
    beforeRead?.(screen, result, count);
    return result;
  }
  const args = { run, signal: new AbortController().signal, wait: async () => {}, checkpoint: async () => {},
    savePlan: async () => {}, saveEvidence: async evidence => events.push(evidence.checks),
    markPublishAttempt: async mark => events.push(mark.phase), savePublishEvidence: async ({ outcome }) => events.push(outcome),
    call: async (name, args, label) => {
      calls.push({ name, args, label });
      if (name === 'send_image_set') return { jobId: 'job1' };
      if (name === 'get_job') {
        const result = { deviceId, status: 'succeeded', items: items.map(i => ({ ...i, mediaUri: i.uri, albumName, status: 'succeeded' })) };
        changeJob?.(result);
        return result;
      }
      if (name === 'get_screen') return { deviceId, snapshotId: String(++screenshot), pngBase64: 'fixture', width: 300, height: 600 };
      if (name === 'get_ui_tree') return { deviceId, snapshotId: String(screenshot), ...currentView() };
      if (name === 'swipe') {
        assert.equal(screen, 'collapsed');
        assert.equal(args.snapshotId, String(screenshot));
        assert.ok(args.toY > args.fromY);
        screen = 'profile';
        return {};
      }
      if (name === 'press_key') { assert.equal(screen, 'declaration'); screen = 'editor'; return {}; }
      if (name === 'type_text') { assert.ok(focused >= 0); textFields[focused] = args.text; return {}; }
      if (name === 'tap') {
        assert.equal(args.snapshotId, String(screenshot));
        if (screen === 'profile') screen = 'recent';
        else if (screen === 'recent') screen = 'folder';
        else if (screen === 'folder') screen = 'album';
        else if (screen === 'album' && count < 2) {
          assert.equal(args.x, count === 0 ? 182 : 82);
          count++;
        } else if (screen === 'album') screen = 'editor';
        else if (screen === 'editor' && ['填写标题', '填写正文'].includes(label)) focused = label === '填写标题' ? 0 : 1;
        else if (screen === 'editor') screen = label === '打开笔记内容声明' ? 'declaration' : 'receipt';
        else throw Error('unexpected tap ' + label);
        return {};
      }
      throw Error(name);
    } };
  return { args, calls, events };
}

test('publishes through the ordered picker and bound form, even when the grid has the reverse order', async () => {
  const { args, calls, events } = harness();
  const result = await runXhsImagePreset(args);
  assert.equal(result.publishOutcome, 'published', result.message);
  assert.deepEqual(calls.find(c => c.name === 'send_image_set').args.files, items.map(i => '/temp/inputs/' + i.label));
  assert.deepEqual(calls.filter(c => c.label?.startsWith('选择第')).map(c => c.label), ['选择第1张图片', '选择第2张图片']);
  assert.deepEqual(events[0].orderedMediaUris, items.map(i => i.uri));
  assert.equal(events[0].declaration, true);
  assert.deepEqual(events.slice(1), ['compose', 'published']);
});

test('the optional declaration leaves the current choice alone', async () => {
  const { args, calls, events } = harness({ explicitDeclaration: false, fillCopy: true });
  const result = await runXhsImagePreset(args);
  assert.equal(result.publishOutcome, 'published', result.message);
  assert.equal(calls.some(c => c.label === '打开笔记内容声明'), false);
  assert.equal(events[0].declaration, false);
  assert.deepEqual(calls.filter(c => c.name === 'type_text').map(c => c.args.text), ['图片标题', '图片正文']);
});

test('a collapsed own-profile header is restored once before identity can be verified', async () => {
  const { args, calls } = harness({ initial: 'collapsed' });
  assert.equal((await runXhsImagePreset(args)).publishOutcome, 'published');
  assert.equal(calls.filter(c => c.name === 'swipe').length, 1);
  const unrelated = harness({ initial: 'collapsed', beforeRead(screen, view) {
    if (screen === 'collapsed') view.nodes[2].selected = false;
  } });
  assert.equal((await runXhsImagePreset(unrelated.args)).status, 'blocked');
  assert.equal(unrelated.calls.some(c => c.name === 'swipe'), false);
});

test('the album dropdown may be a separate overlay while the grid must stay in its original window', async () => {
  const overlay = harness({ beforeRead(screen, view) {
    if (screen === 'folder') view.windowInstance = undefined;
  } });
  assert.equal((await runXhsImagePreset(overlay.args)).publishOutcome, 'published');
});

test('staging rejects swapped order, partial indexing, and duplicate MediaStore rows before touching the app', async () => {
  for (const changeJob of [j => j.items.reverse(), j => j.items.pop(), j => { j.items[1].mediaUri = j.items[0].mediaUri; }]) {
    const { args, calls } = harness({ changeJob });
    assert.equal((await runXhsImagePreset(args)).status, 'blocked');
    assert.equal(calls.some(c => c.name === 'get_screen'), false);
  }
});

test('an unrelated form, wrong account, unrelated folder or changed selection never progresses to publishing', async () => {
  for (const options of [{ initial: 'editor' }, { beforeRead(screen, view) {
    if (screen === 'profile') view.nodes[1].text = '小红书号：other_1';
  } }, { beforeRead(screen, v) { if (screen === 'folder') v.nodes.at(-1).text = '3'; } },
  { beforeRead(screen, v, count) { if (screen === 'album' && count === 1) v.nodes[2] = next(2); } },
  { beforeRead(screen, v, count) { if (screen === 'album' && count === 1) v.nodes.at(-1).text = '2'; } },
  { beforeRead(screen, v, count) { if (screen === 'album' && count === 1) v.windowInstance = 'f'.repeat(64); } }]) {
    const { args, calls, events } = harness(options);
    const result = await runXhsImagePreset(args);
    assert.equal(result.status, 'blocked', result.message);
    assert.equal(calls.some(c => c.label === '发布笔记'), false);
    assert.deepEqual(events, []);
  }
});

test('anonymous image tiles require comparison to originals, rejecting opaque and ambiguous thumbnails', () => {
  const cursor = { count: 0, folderOpened: true, folderSeen: [], gridSeen: [] };
  const v = grid(0);
  for (const n of v.nodes.filter(n => n.className.endsWith('ImageView'))) n.text = '';
  const frame = { observation: v, shot: { pngBase64: 'invalid' } };
  assert.equal(planXhsImagePicker(frame, media, cursor).needReferences, true);
  const src = new PNG({ width: v.width, height: v.height });
  frame.shot.pngBase64 = PNG.sync.write(src).toString('base64');
  assert.equal(planXhsImagePicker(frame, media, cursor, [new Array(165).fill(0), new Array(165).fill(0)]).action, undefined);
});

test('the visual picker matches an anonymous tile by its original pixels despite reversed positions; similar images stop', () => {
  const v = grid(0);
  for (const n of v.nodes.filter(n => n.className.endsWith('ImageView'))) n.text = '';
  const shot = new PNG({ width: v.width, height: v.height });
  const references = [1, 2].map(seed => {
    const image = new PNG({ width: 96, height: 96 });
    for (let y = 0; y < 96; y++) for (let x = 0; x < 96; x++) {
      const offset = (y * 96 + x) * 4;
      image.data.set([(x * 2 * seed + y) % 256, (x + y * 2) % 256, (y * 2 + seed * 100) % 256, 255], offset);
    }
    PNG.bitblt(image, shot, 0, 0, 96, 96, seed === 1 ? 102 : 2, 115);
    return referenceFromSquarePng(image);
  });
  const frame = { observation: v, shot: { pngBase64: PNG.sync.write(shot).toString('base64') } };
  const cursor = { count: 0, folderOpened: true, folderSeen: [], gridSeen: [] };
  assert.equal(planXhsImagePicker(frame, media, cursor, references).action?.x, 182);
  assert.equal(planXhsImagePicker(frame, media, cursor, [references[0], references[0]]).action, undefined);
});

test('an observed empty picker without Next is gated by all four album anchors, and contradictory explicit counts stop', () => {
  const v = grid(0);
  v.nodes.splice(2, 1, ...['照片', '视频', '草稿箱', '关闭'].map((name, i) => node(name, i * 20, 60, 19 + i * 20, 79)));
  const cursor = { count: 0, folderOpened: true, folderSeen: [], gridSeen: [] };
  const plan = () => planXhsImagePicker({ observation: v, shot: {} }, media, cursor);
  assert.equal(plan().action?.label, '选择第1张图片');
  v.nodes.splice(2, 1);
  assert.equal(plan().action, undefined);
  const selected = grid(1);
  const nextNode = selected.nodes[2];
  nextNode.description = '下一步';
  const pending = { ...cursor, pending: true };
  assert.equal(planXhsImagePicker({ observation: selected, shot: {} }, media, pending).action?.label, '选择第2张图片');
  nextNode.description = '下一步(2)';
  assert.equal(planXhsImagePicker({ observation: selected, shot: {} }, media, pending).action, undefined);
});
