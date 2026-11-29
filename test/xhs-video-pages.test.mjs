import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { parseUiHierarchy } from '../src/main/android-ui.mjs';
import { planXhsVideoAction as plan, recognizeXhsVideoPage as recognize, getXhsCoverFrames, XHS_PACKAGE } from '../src/main/xhs-video-pages.mjs';

// Synthetic contract fixtures except the explicitly marked MaterialPreviewActivity sample.
const node = (text, extra = {}) => ({ text, description: '', resourceId: '', className: 'android.widget.TextView',
  bounds: { left: 50, top: 100, right: 300, bottom: 180 }, enabled: true, clickable: true, selected: false, checked: false, ...extra });
const view = (nodes, extra = {}) => ({ packageName: XHS_PACKAGE, activity: 'test.SyntheticActivity', width: 1080, height: 2400, nodes, ...extra });
const input = text => node(text, { className: 'android.widget.EditText' });
const bottom = (text, selected = false) => node(text, { selected, bounds: { left: 50, top: 2200, right: 300, bottom: 2300 } });
const form = () => view([input('添加标题'), input('添加正文'), node('编辑封面'), node('发布')]);
const album = (...extra) => view([node('照片'), node('视频'), node('下一步'), ...extra]);
const preview = (...extra) => view([node('视频预览'), node('返回'), node('选择'), node('下一步'), ...extra]);

test('foreign apps and unknown UI cannot produce taps, even if they contain familiar labels', () => {
  for (const observation of [form(), preview(), album(node('clip.mp4'))]) {
    const foreign = { ...observation, packageName: 'other.app' };
    const result = plan(foreign, { mediaVerified: true, expectedMedia: { filename: 'clip.mp4' } });
    assert.equal(result.page.id, 'unknown');
    assert.equal(result.action, null);
    assert.equal(result.allowVisualFallback, false);
  }
  const unknown = plan(view([node('下一步'), node('发布')]));
  assert.equal(unknown.action, null);
  assert.equal(unknown.allowVisualFallback, true); // Read-only recognition assistance, not permission to tap.
});

test('home/profile require own-page evidence and verified account before opening creation', () => {
  const home = view([bottom('首页', true), bottom('我'), bottom('发布')]);
  assert.equal(recognize(home).id, 'home');
  assert.equal(plan(home).action, null);
  assert.equal(plan(home, { accountVerified: true }).action.label, '打开创作入口');
  const profile = view([bottom('首页'), bottom('我', true), node('编辑主页'), node('小红书号：example'), bottom('发布')]);
  assert.equal(recognize(profile).id, 'profile');
  assert.equal(recognize(view([node('编辑主页'), node('小红书号：example')])).id, 'unknown');
});

test('the observed creation sheet only opens the album after account verification', () => {
  const entry = node('从相册选择', { bounds: { left: 0, top: 1577, right: 1080, bottom: 1787 } });
  const menu = view([entry, node('相机'), node('写文字'), node('取消')], { activity: 'com.xingin.xhs.index.v2.IndexActivityV2' });
  assert.equal(recognize(menu).id, 'creation-menu');
  assert.equal(plan(menu).action, null);
  assert.equal(plan(menu, { accountVerified: true }).action.label, '从相册选择');
});

test('media filenames must be unique; matching duration alone never selects a media item', () => {
  assert.equal(plan(album(node('00:39')), { expectedMedia: { durationSeconds: 39 } }).action, null);
  const expectedMedia = { filename: 'clip.mp4', durationSeconds: 39 };
  assert.equal(plan(album(node('other.mp4')), { expectedMedia }).action, null);
  assert.equal(plan(album(node('clip.mp4'), node('clip.mp4')), { expectedMedia }).action, null);
  assert.equal(plan(album(node('clip.mp4')), { expectedMedia }).action.label, '查看本次视频');
});

test('preview is distinct from selection; next is never tapped from an unselected preview', () => {
  const observation = preview();
  assert.equal(recognize(observation).id, 'video-preview');
  assert.equal(plan(observation).action, null);
  assert.equal(plan(observation, { mediaVerified: true }).action.label, '选中本次视频');
  const selected = preview(node('已选中', { selected: true }));
  assert.equal(recognize(selected).id, 'video-selected');
  assert.equal(plan(selected).action, null);
  assert.equal(plan(selected, { mediaVerified: true }).action.label, '进入视频编辑');
});

test('selected media requires verification and rejects multiple selected items', () => {
  const selected = view([node('照片'), node('视频'), node('下一步(1)')]);
  assert.equal(recognize(selected).id, 'video-selected');
  assert.equal(plan(selected).action, null);
  assert.ok(plan(selected, { mediaVerified: true }).action);
  const multiple = view([node('照片'), node('视频'), node('下一步(2)')]);
  assert.equal(plan(multiple, { mediaVerified: true }).action, null);
});

test('return from preview uses an identified back control only', () => {
  assert.equal(plan(preview(), { phase: 'back-to-album' }).action.label, '返回相册');
  assert.equal(plan(view([node('视频预览'), node('选择'), node('下一步')]), { phase: 'back-to-album' }).action, null);
  assert.equal(plan(form(), { phase: 'back-to-album' }).action, null);
});

test('publishing form is terminal and no phase can target its publish button', () => {
  for (const phase of ['prepare', 'publish', 'select-video', 'edit-video', 'confirm-cover']) {
    const result = plan(form(), { phase, mediaVerified: true, coverVerified: true });
    assert.equal(result.page.id, 'publish-form');
    assert.equal(result.action, null);
  }
  assert.equal(plan(form()).terminal, true);
  assert.equal(plan(form(), { phase: 'fill-title', title: '测试标题' }).action.text, '测试标题');
  assert.equal(plan(form(), { phase: 'fill-body', body: '测试正文' }).action.text, '测试正文');
  assert.equal(plan(form(), { phase: 'open-cover' }).action.label, '编辑封面');
});

test('cover confirmation requires both dedicated phase and verified cover', () => {
  const cover = view([node('编辑封面'), node('完成'), node('从相册选择')], { activity: 'com.xingin.capa.VideoCoverChooseActivity' });
  assert.equal(recognize(cover).id, 'cover-picker');
  assert.equal(plan(cover, { coverVerified: true }).action, null);
  assert.equal(plan(cover, { phase: 'confirm-cover' }).action, null);
  assert.equal(plan(cover, { phase: 'confirm-cover', coverVerified: true }).action.label, '确认封面');
});

test('disabled, offscreen, malformed and duplicate controls never produce an action', () => {
  for (const extra of [{ enabled: false }, { clickable: false }, { bounds: { left: -1, top: 1, right: 20, bottom: 20 } },
    { bounds: { left: 1, top: 1, right: 5000, bottom: 20 } }, { bounds: { left: 1, top: 1, right: 1, bottom: 20 } }]) {
    const observation = view([node('视频编辑'), node('下一步', extra)]);
    assert.equal(plan(observation, { mediaVerified: true }).action, null);
  }
  assert.equal(plan(view([node('视频编辑'), node('下一步'), node('下一步')]), { mediaVerified: true }).action, null);
});

test('permissions and login are help states with no visual fallback or actions', () => {
  const permission = view([node('允许小红书访问照片和视频吗'), node('允许'), node('不允许')], { packageName: 'com.android.permissioncontroller' });
  for (const observation of [permission, view([node('手机号登录'), node('下一步')])]) {
    const result = plan(observation, { mediaVerified: true, accountVerified: true });
    assert.equal(result.action, null);
    assert.equal(result.needsHelp, true);
    assert.equal(result.allowVisualFallback, false);
  }
});

test('observed Android preview selection uses only the label-adjacent anonymous checkbox', () => {
  // Observed 1080x2400 Android preview UI hierarchy.
  const label = node('选择', { clickable: false, bounds: { left: 933, top: 139, right: 1017, bottom: 196 } });
  const checkbox = node('', { className: 'android.widget.FrameLayout', bounds: { left: 804, top: 97, right: 918, bottom: 241 } });
  const actual = view([node('返回'), label, checkbox, node('00:00'), node('00:39'),
    node('下一步', { bounds: { left: 558, top: 2256, right: 1032, bottom: 2265 } })],
  { activity: 'com.xingin.capa.material.preview.MaterialPreviewActivity' });
  assert.equal(recognize(actual).id, 'video-preview');
  assert.equal(plan(actual).action, null);
  const action = plan(actual, { mediaVerified: true }).action;
  assert.equal(action.nodeIndex, 2);
  assert.equal(action.x, 861);
  assert.equal(action.y, 169);
  assert.equal(plan({ ...actual, activity: 'test.UnknownActivity' }, { mediaVerified: true }).action, null);
  assert.equal(plan({ ...actual, nodes: [...actual.nodes, checkbox] }, { mediaVerified: true }).action, null);
  assert.equal(plan({ ...actual, nodes: actual.nodes.filter(item => item !== label) }, { mediaVerified: true }).action, null);
});


test('observed selected preview count confirms selection when checked flags remain false', () => {
  // Post-selection preview UI hierarchy.
  const selected = view([node('返回'), node('选择', { clickable: false }), node('00:00'), node('00:39'),
    node('1', { clickable: false, bounds: { left: 846, top: 133, right: 918, bottom: 205 } }),
    node('下一步(1)', { description: '下一步', bounds: { left: 558, top: 2256, right: 1032, bottom: 2265 } })],
  { activity: 'com.xingin.capa.material.preview.MaterialPreviewActivity' });
  assert.equal(recognize(selected).id, 'video-selected');
  assert.equal(plan(selected).action, null);
  assert.equal(plan(selected, { mediaVerified: true }).action.label, '进入视频编辑');
  // Identical text/description must not hide the selected count.
  selected.nodes.at(-1).description = '下一步(1)';
  assert.equal(recognize(selected).id, 'video-selected');
});

test('observed editor is recognized even when zero-area tool labels are omitted', () => {
  const editor = view([node('', { description: '返回' }), node('', { description: '选择音乐', clickable: false }),
    node('下一步', { bounds: { left: 792, top: 2256, right: 1032, bottom: 2265 } })],
  { activity: 'com.xingin.capa.videotool.VideoEditActivityV3' });
  assert.equal(recognize(editor).id, 'editor');
  assert.equal(plan(editor).action, null);
  assert.equal(plan(editor, { mediaVerified: true }).action.label, '进入笔记编辑');
});

test('opening account verification requires the actual bottom profile tab', () => {
  const home = view([node('我'), bottom('首页', true), bottom('我'), bottom('发布')]);
  assert.equal(plan(home, { phase: 'open-profile' }).action.nodeIndex, 2);
  assert.equal(plan(preview(), { phase: 'open-profile' }).action, null);
});

test('observed compose fields remain identifiable after placeholders disappear and keyboard opens', () => {
  const title = node('添加标题', { className: 'android.widget.EditText', bounds: { left: 45, top: 771, right: 1080, bottom: 921 } });
  const body = node('添加作品描述', { className: 'android.widget.EditText', bounds: { left: 0, top: 921, right: 1080, bottom: 1251 } });
  const cover = node('选封面', { clickable: false, bounds: { left: 161, top: 661, right: 269, bottom: 702 } });
  const wrapper = node('', { className: 'android.view.ViewGroup', bounds: { left: 113, top: 639, right: 305, bottom: 723 } });
  const compose = view([cover, wrapper, title, body, node('发布笔记')], { activity: 'com.xingin.capa.CapaPostNotePlatformActivity' });
  assert.equal(plan(compose, { phase: 'open-cover' }).action.nodeIndex, 1);
  assert.equal(plan(compose, { phase: 'fill-body', body: '正文' }).action.nodeIndex, 3);
  title.text = '本次视频标题';
  body.text = '本次视频正文';
  compose.nodes.pop(); // Keyboard may cover the publish button.
  compose.nodes.push(node('完成')); // Keyboard's done key is not a cover confirmation.
  assert.equal(recognize(compose).id, 'publish-form');
  assert.equal(plan(compose, { phase: 'fill-title', title: '新标题' }).action.nodeIndex, 2);
  assert.equal(plan(compose).action, null);
  assert.equal(plan({ ...compose, nodes: [...compose.nodes, wrapper] }, { phase: 'open-cover' }).action, null);
});

test('observed cover preview exposes only the left cover selector, never adjacent publish', () => {
  const selector = node('选择封面', { clickable: false, bounds: { left: 170, top: 2256, right: 399, bottom: 2265 } });
  const wrapper = node('', { className: 'android.widget.LinearLayout', bounds: { left: 48, top: 2256, right: 522, bottom: 2265 } });
  const coverPreview = view([selector, wrapper, node('发布笔记', { bounds: { left: 558, top: 2256, right: 1032, bottom: 2265 } })],
  { activity: 'com.xingin.capa.CapaVideoEditPreviewActivity' });
  assert.equal(recognize(coverPreview).id, 'cover-preview');
  assert.equal(plan(coverPreview).action, null);
  assert.equal(plan(coverPreview, { phase: 'open-cover' }).action.nodeIndex, 1);
  assert.equal(plan(coverPreview, { phase: 'confirm-cover', coverVerified: true }).action, null);
  wrapper.bounds.right = 1080; // An enclosing full footer can also contain the publish control.
  assert.equal(plan(coverPreview, { phase: 'open-cover' }).action, null);
});


test('cover frame choices are bounded by the observed film strip and validated index', () => {
  const bounds = (left, top, right, bottom) => ({ left, top, right, bottom });
  const nodes = [node('编辑封面'), node('完成'),
    node('左右滑动，选择最优的封面', { clickable: false, bounds: bounds(45, 1926, 513, 1971) }),
    node('相册', { clickable: false, bounds: bounds(81, 2082, 141, 2117) }),
    node('', { className: 'androidx.recyclerview.widget.RecyclerView', clickable: false, bounds: bounds(201, 2007, 1035, 2139) }),
    ...[201, 294, 386, 479, 572, 664, 757, 850, 942].map((left, index, starts) => node('', {
      className: 'android.widget.FrameLayout', bounds: bounds(left, 2007, starts[index + 1] ?? 1035, 2139),
    }))];
  const picker = view(nodes, { activity: 'com.xingin.capa.VideoCoverChooseActivity' });
  assert.equal(getXhsCoverFrames(picker).length, 9);
  assert.equal(plan(picker, { phase: 'choose-cover-frame', coverFrame: 4 }).action.x, 525);
  for (const index of [0, 10, 1.5, '4']) assert.equal(plan(picker, { phase: 'choose-cover-frame', coverFrame: index }).action, null);
  assert.deepEqual(getXhsCoverFrames({ ...picker, activity: 'test.UnknownActivity' }), []);
  assert.deepEqual(getXhsCoverFrames({ ...picker, nodes: [...nodes, nodes[5]] }), []);
  assert.deepEqual(getXhsCoverFrames({ ...picker, nodes: nodes.filter(item => item.text !== '相册') }), []);
});

test('a staged candidate is verified only by the fresh preview total duration', () => {
  const observation = view([node('返回'), node('选择'),
    node('00:00', { bounds: { left: 36, top: 2144, right: 120, bottom: 2188 } }),
    node('00:39', { bounds: { left: 960, top: 2144, right: 1044, bottom: 2188 } }), node('下一步')],
  { activity: 'com.xingin.capa.material.preview.MaterialPreviewActivity' });
  const options = { mediaCandidate: true, expectedMedia: { durationSeconds: 39.6 } };
  const verified = plan(observation, options);
  assert.equal(verified.mediaVerified, true);
  assert.equal(verified.action.label, '选中本次视频');
  for (const bad of [{ ...options, mediaCandidate: false }, { ...options, expectedMedia: { durationSeconds: 20 } },
    { ...options, expectedMedia: {} }]) {
    assert.equal(plan(observation, bad).mediaVerified, undefined);
    assert.equal(plan(observation, bad).action, null);
  }
  const ambiguous = { ...observation, nodes: [...observation.nodes, observation.nodes[3]] };
  assert.equal(plan(ambiguous, options).action, null);
});

test('isolated album folder requires exact name, one-item count and observed list-row structure', () => {
  // Structure from the observed folder popup; per-run folder name is a synthetic variant.
  const albumName = 'AgenMobi-abcdef123456';
  const bounds = (left, top, right, bottom) => ({ left, top, right, bottom });
  const name = node(albumName, { clickable: false, bounds: bounds(216, 346, 750, 403) });
  const count = node('1', { clickable: false, bounds: bounds(771, 350, 792, 399) });
  const folder = view([node('', { className: 'android.widget.ListView', clickable: false, bounds: bounds(0, 267, 1080, 2265) }),
    node('', { className: 'android.widget.RelativeLayout', clickable: false, bounds: bounds(0, 267, 1080, 483) }), name, count],
  { activity: 'com.xingin.capa.album.CapaAlbumActivity' });
  assert.equal(recognize(folder).id, 'album-filter');
  assert.equal(plan(folder, { expectedMedia: { albumName } }).action.nodeIndex, 2);
  assert.equal(plan(folder, { expectedMedia: { albumName: 'Movies' } }).action, null);
  count.text = '2';
  assert.equal(plan(folder, { expectedMedia: { albumName } }).action, null);
  count.text = '1';
  assert.equal(plan({ ...folder, nodes: [...folder.nodes, name] }, { expectedMedia: { albumName } }).action, null);
});

test('isolated video album opens a sole matching tile as a candidate, not verified media', () => {
  const albumName = 'AgenMobi-abcdef123456';
  const bounds = (left, top, right, bottom) => ({ left, top, right, bottom });
  const header = node(albumName, { clickable: false, bounds: bounds(210, 170, 700, 231) });
  const tile = node('', { className: 'android.widget.ImageView', bounds: bounds(0, 402, 354, 756) });
  const duration = node('0:39', { clickable: false, bounds: bounds(222, 689, 342, 744) });
  const selectedCategory = node('', { className: 'androidx.appcompat.app.ActionBar$Tab', selected: true });
  const observation = album(header, tile, duration, selectedCategory);
  observation.activity = 'com.xingin.capa.album.CapaAlbumActivity';
  const options = { expectedMedia: { albumName, durationSeconds: 39.6 } };
  assert.equal(recognize(observation).id, 'album'); // Selected category is not a selected media item.
  const result = plan(observation, options);
  assert.equal(result.mediaCandidate, true);
  assert.equal(result.mediaVerified, undefined);
  assert.equal(result.action.label, '预览本次视频');
  assert.equal(plan({ ...observation, nodes: [...observation.nodes, tile] }, options).action, null);
  assert.equal(plan(observation, { expectedMedia: { albumName, durationSeconds: 60 } }).action, null);
  header.text = 'AgenMobi';
  assert.equal(plan(observation, { expectedMedia: { albumName: 'AgenMobi', durationSeconds: 39 } }).action, null);
});

test('observed unselected album has no Next button and opens only its header folder selector', () => {
  const observation = view([node('照片'), node('视频'), node('草稿箱', { bounds: { left: 780, top: 155, right: 1032, bottom: 246 } }),
    node('', { description: '关闭' }), node('Movies', { clickable: false, bounds: { left: 210, top: 170, right: 354, bottom: 231 } }),
    node('', { className: 'android.widget.RelativeLayout', bounds: { left: 210, top: 135, right: 426, bottom: 267 } })],
  { activity: 'com.xingin.capa.album.CapaAlbumActivity' });
  assert.equal(recognize(observation).id, 'album');
  const result = plan(observation, { expectedMedia: { albumName: 'AgenMobi-abcdef123456', durationSeconds: 39 } });
  assert.equal(result.action.nodeIndex, 5);
  assert.equal(result.action.label, '切换本次相册');
  assert.equal(result.mediaCandidate, undefined);
});

test('observed Huawei clipped navigation only proposes taps requiring screenshot confirmation', () => {
  const nav = (description, selected = false) => node('', { description, selected, packageName: XHS_PACKAGE,
    className: description === '发布' ? 'android.widget.RelativeLayout' : 'android.view.ViewGroup',
    bounds: { left: 0, top: 0, right: 0, bottom: 0 } });
  const markers = [nav('首页'), nav('发布'), nav('我', true)];
  const profile = view([node('编辑主页'), node('小红书号：example'), ...markers], { activity: 'com.xingin.xhs.index.v2.IndexActivityV2' });
  assert.equal(recognize(profile).id, 'profile');
  assert.equal(plan(profile).action, null);
  assert.deepEqual(plan(profile, { accountVerified: true }).action, {
    kind: 'tap', label: '打开创作入口', x: 540, y: 2332, requiresVisual: 'creation',
  });
  markers[0].selected = true;
  markers[2].selected = false;
  const home = { ...profile, nodes: markers };
  assert.equal(recognize(home).id, 'home');
  assert.equal(plan(home, { phase: 'open-profile' }).action.requiresVisual, 'profile');
  assert.equal(plan(home, { phase: 'open-profile' }).action.x, 972);
  for (const invalid of [
    { ...home, activity: 'test.UnknownActivity' },
    { ...home, packageName: 'another.app' },
    { ...home, nodes: markers.slice(1) },
    { ...home, nodes: [...markers, markers[0]] },
    { ...home, nodes: markers.map(item => ({ ...item, packageName: 'another.app' })) },
  ]) assert.equal(plan(invalid, { phase: 'open-profile' }).action, null);
  // Positive-bounds targets still use the tree and need no visual coordinate fallback.
  const ordinary = view([bottom('首页', true), bottom('我'), bottom('发布')]);
  assert.equal(plan(ordinary, { phase: 'open-profile' }).action.requiresVisual, undefined);
});

// Captured album popup where the tenth folder is clipped at the viewport edge.
test('real album popup searches past its clipped tenth folder and never taps invisible labels', () => {
  const xml = readFileSync(new URL('./fixtures/xhs-album-clipped.xml', import.meta.url), 'utf8');
  const parsed = parseUiHierarchy(xml, 1080, 2265, 1080, 2265);
  const observation = view(parsed.nodes, { height: 2265, activity: 'com.xingin.capa.album.CapaAlbumActivity' });
  const expectedMedia = { albumName: 'AgenMobi-bf64443a1f14' };
  assert.equal(observation.nodes.some(node => node.text === expectedMedia.albumName), false);
  const first = plan(observation, { expectedMedia });
  assert.equal(first.action.kind, 'swipe');
  assert.ok(first.action.y1 < 2265 && first.action.y2 > 267 && first.action.y1 > first.action.y2);
  assert.equal(plan(observation, { expectedMedia, albumSearch: first.albumSearch }).action, null);
  const visible = { ...observation, nodes: observation.nodes.map(node => node.text === 'AgenMobi-e928d5e06d94'
    ? { ...node, text: expectedMedia.albumName } : node) };
  assert.equal(plan(visible, { expectedMedia, albumSearch: first.albumSearch }).action.label, '打开本次相册');
  const exhausted = { seen: Array.from({ length: 12 }, (_, i) => `page-${i}`) };
  assert.equal(plan(observation, { expectedMedia, albumSearch: exhausted }).action, null);
  const recovery = plan(observation, { phase: 'return-to-account' });
  assert.equal(recovery.action.kind, 'back');
  assert.equal(plan({ ...observation, packageName: 'com.android.systemui' }, { expectedMedia }).action, null);
});

test('real bottom clipping only proposes the exact final folder after scrolling stalls and requires visual count verification', () => {
  const xml = readFileSync(new URL('./fixtures/xhs-album-bottom-clipped.xml', import.meta.url), 'utf8');
  const observation = view(parseUiHierarchy(xml, 1080, 2400, 1080, 2400).nodes,
    { activity: 'com.xingin.capa.album.CapaAlbumActivity' });
  const expectedMedia = { albumName: 'AgenMobi-bf64443a1f14' };
  const first = plan(observation, { expectedMedia });
  assert.equal(first.action.kind, 'swipe');
  const options = { expectedMedia, albumSearch: first.albumSearch };
  const proposed = plan(observation, options);
  assert.equal(proposed.action.requiresVisual, 'album-folder');
  assert.equal(proposed.action.albumName, expectedMedia.albumName);
  assert.deepEqual(proposed.action.visualRegion, { left: 0, top: 2184, right: 1080, bottom: 2400 });
  assert.ok(proposed.action.y >= 2184 && proposed.action.y < 2265);
  assert.equal(proposed.mediaVerified, undefined);
  const withoutName = { ...observation, nodes: observation.nodes.filter(node => node.text !== expectedMedia.albumName) };
  assert.equal(plan(withoutName, options).action, null);
  const duplicate = { ...observation, nodes: [...observation.nodes, observation.nodes.find(node => node.text === expectedMedia.albumName)] };
  assert.equal(plan(duplicate, options).action, null);
});
