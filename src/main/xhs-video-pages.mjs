import { getXhsComposeFields, matchesXhsComposeControl, xhsComposePage } from './xhs-compose-page.mjs';
export { getXhsComposeFields } from './xhs-compose-page.mjs';

/** Pure, fail-closed UI rules for preparing (never publishing) a 小红书 video.
 * Labels below are semantic contracts, not a claim that every app version exposes them.
 * Callers must bind an action to the fresh observation/screenshot that produced it.
 */
export const XHS_PACKAGE = 'com.xingin.xhs';

const pages = {
  home: ['小红书首页', '打开创作入口，再进入相册。'],
  profile: ['我的主页', '核对当前账号后，打开创作入口。'],
  'creation-menu': ['小红书创作菜单', '点「从相册选择」打开视频相册。'],
  album: ['相册媒体列表', '找到本次导入的视频；预览不等于选中。'],
  'album-filter': ['相册筛选', '选择视频分类或本次视频所在相册。'],
  'video-preview': ['视频预览，尚未确认选中', '核对文件与时长后选中；不匹配时返回相册。'],
  'video-selected': ['视频已选中', '核对仅选中本次视频，再进入编辑。'],
  editor: ['视频编辑', '检查画面后进入笔记编辑。'],
  'cover-preview': ['封面选择入口', '打开选择封面，避开右侧发布按钮。'],
  'cover-picker': ['封面编辑', '核对封面后确认，返回笔记编辑。'],
  'publish-form': ['发布前编辑页', '填写并核对标题、正文和封面，停留在此页，不点击发布。'],
  'permission-dialog': ['权限提示', '请在手机上处理权限提示后继续。'],
  login: ['登录页面', '请先在手机上完成登录。'],
  unknown: ['无法确定当前页面', '重新读取屏幕；确认页面与可见控件后再继续。'],
};
const clean = value => String(value ?? '').trim();
const labels = node => [clean(node.text), clean(node.description)].filter(Boolean);
const matches = (node, expression) => labels(node).some(label => expression.test(label));
const isSelected = node => node.selected === true || node.checked === true;
const titleField = node => /EditText$/.test(node.className ?? '') && matches(node, /^(?:添加标题|填写标题|请输入标题|标题)(?:.*)?$/);
const bodyField = node => /EditText$/.test(node.className ?? '') && matches(node, /^(?:添加正文|添加作品描述|填写正文|输入正文|分享你的|说点什么|正文)(?:.*)?$/);

// Huawei may clip the entire bottom navigation out of the UI tree. These are
// proposals only: the caller must verify the named control in the fresh screenshot.
function clippedNavigation(observation) {
  if (observation.packageName !== XHS_PACKAGE || !/(?:^|\.)IndexActivityV2$/.test(observation.activity ?? '') ||
      !Number.isFinite(observation.width) || !Number.isFinite(observation.height) || observation.width <= 0 || observation.height <= 0) return null;
  const nodes = observation.nodes ?? [];
  const result = {};
  for (const [label, className] of [['首页', 'android.view.ViewGroup'], ['我', 'android.view.ViewGroup'], ['发布', 'android.widget.RelativeLayout']]) {
    const matches = nodes.filter(node => clean(node.description) === label && node.className === className &&
      node.clickable === true && node.enabled === true && (node.packageName ?? node.package) === XHS_PACKAGE);
    if (matches.length !== 1) return null;
    const b = matches[0].bounds;
    if (!b || b.left !== 0 || b.top !== 0 || b.right !== 0 || b.bottom !== 0) return null;
    result[label] = matches[0];
  }
  return result;
}

function proposedNavAction(observation, control) {
  const nav = clippedNavigation(observation);
  if (!nav) return null;
  return { kind: 'tap', label: control === 'profile' ? '查看当前账号' : '打开创作入口',
    x: Math.floor(observation.width * (control === 'profile' ? 0.9 : 0.5)),
    y: Math.floor(observation.height * 0.972), requiresVisual: control };
}

export function revealXhsProfileHeader(view) {
  if (view.packageName !== XHS_PACKAGE || !/(?:^|\.)IndexActivityV2$/u.test(view.activity ?? '')) return null;
  const nodes = view.nodes ?? [];
  const nav = clippedNavigation(view);
  const mine = nodes.filter(node => node.bounds?.top >= view.height * 0.8 && matches(node, /^我$/u) && isSelected(node));
  const hasTab = label => nodes.some(node => node.bounds?.top < view.height * 0.5 && matches(node, label));
  if (!(mine.length === 1 || (nav && isSelected(nav['我']) && !isSelected(nav['首页']))) ||
      !hasTab(/^笔记$/u) || !hasTab(/^(?:评论|收藏|商品)$/u)) return null;
  const x = Math.floor(view.width * 0.5);
  return { kind: 'swipe', x1: x, x2: x, y1: Math.floor(view.height * 0.34), y2: Math.floor(view.height * 0.77),
    durationMs: 450, label: '展开个人资料以核对小红书号' };
}

function durationSeconds(value) {
  const parts = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(value);
  if (!parts) return null;
  if (Number(parts[2]) >= 60 || (parts[3] && Number(parts[3]) >= 60)) return null;
  return parts[3] ? Number(parts[1]) * 3600 + Number(parts[2]) * 60 + Number(parts[3]) : Number(parts[1]) * 60 + Number(parts[2]);
}

function previewMatchesCandidate(observation, options) {
  if (observation.packageName !== XHS_PACKAGE || options.mediaCandidate !== true || observation.activity !== 'com.xingin.capa.material.preview.MaterialPreviewActivity') return false;
  const expected = options.expectedMedia?.durationSeconds;
  if (!Number.isFinite(expected) || expected <= 0) return false;
  const durations = (observation.nodes ?? []).filter(node => node.bounds?.left >= observation.width * 0.75 &&
    node.bounds.top >= observation.height * 0.6).flatMap(node => [...new Set(labels(node))].map(durationSeconds)).filter(value => value !== null);
  return durations.length === 1 && Math.abs(durations[0] - expected) <= 1;
}

export function albumHeader(observation) {
  if (!/(?:^|\.)CapaAlbumActivity$/.test(observation.activity ?? '')) return null;
  const candidates = (observation.nodes ?? []).filter(node => /TextView$/.test(node.className ?? '') &&
    labels(node).length && node.bounds?.top >= observation.height * 0.04 && node.bounds.bottom <= observation.height * 0.13 &&
    node.bounds.left > observation.width * 0.15 && node.bounds.left < observation.width * 0.6);
  return candidates.length === 1 ? candidates[0] : null;
}

export function albumList(observation) {
  if (!/(?:^|\.)CapaAlbumActivity$/.test(observation.activity ?? '')) return null;
  const nodes = observation.nodes ?? [];
  const lists = nodes.filter(node => /ListView$/.test(node.className ?? '') && node.bounds &&
    [node.bounds.left, node.bounds.top, node.bounds.right, node.bounds.bottom].every(Number.isFinite) &&
    node.bounds.left >= 0 && node.bounds.top >= 0 && node.bounds.right <= observation.width && node.bounds.bottom <= observation.height &&
    node.bounds.bottom > node.bounds.top && node.bounds.top < observation.height * 0.2 &&
    node.bounds.right - node.bounds.left > observation.width * 0.8);
  if (lists.length !== 1) return null;
  return lists[0];
}

export function albumRows(observation) {
  const list = albumList(observation)?.bounds;
  if (!list) return [];
  const nodes = observation.nodes ?? [];
  return nodes.filter(node => /TextView$/.test(node.className ?? '') && clean(node.text) && !/^\d+$/.test(clean(node.text)) &&
    node.bounds?.top >= list.top && node.bounds.bottom <= list.bottom).flatMap(node => {
    const b = node.bounds;
    const counts = nodes.filter(count => /^\d+$/.test(clean(count.text)) && count.bounds?.left > b.right &&
      count.bounds.left - b.right <= observation.width * 0.05 && count.bounds.top >= b.top && count.bounds.bottom <= b.bottom);
    const rows = nodes.filter(row => /RelativeLayout$/.test(row.className ?? '') && row.bounds?.left <= b.left &&
      row.bounds.top <= b.top && row.bounds.right >= b.right && row.bounds.bottom >= b.bottom &&
      row.bounds.right - row.bounds.left > observation.width * 0.8 && row.bounds.bottom - row.bounds.top < observation.height * 0.13);
    return counts.length === 1 && rows.length === 1 ? [{ node, count: Number(counts[0].text) }] : [];
  });
}


function context(observation = {}) {
  const nodes = Array.isArray(observation.nodes) ? observation.nodes : [];
  const has = expression => nodes.some(node => matches(node, expression));
  const all = (...expressions) => expressions.every(has);
  const bottom = node => Number.isFinite(observation.height) && node.bounds?.top >= observation.height * 0.8;
  const selectedCount = nodes.flatMap(node => [...new Set(labels(node))]).flatMap(label => {
    const match = /^(?:下一步|完成)\s*[（(](\d+)[）)]$/.exec(label);
    return match ? [Number(match[1])] : [];
  });
  return { nodes, has, all, bottom, selectedCount };
}

export function recognizeXhsVideoPage(observation = {}) {
  const { nodes, has, all, bottom, selectedCount } = context(observation);
  const result = (id, evidence = []) => ({ id, title: pages[id][0], instruction: pages[id][1],
    confidence: id === 'unknown' ? 'low' : 'high', evidence });
  if (has(/^(?:允许|仅在使用该应用时允许|不允许|拒绝)$/) &&
      (has(/(?:访问.*(?:照片|视频|相册)|允许.*小红书|使用.*权限)/) || /permissioncontroller/.test(observation.packageName ?? ''))) {
    return result('permission-dialog', ['系统权限提示']);
  }
  if (observation.packageName !== XHS_PACKAGE) return result('unknown', ['当前前台应用不是小红书']);
  if (/(?:^|\.)IndexActivityV2$/.test(observation.activity ?? '') && all(/^从相册选择$/, /^相机$/, /^写文字$/, /^取消$/)) {
    return result('creation-menu', ['从相册选择', '创作菜单']);
  }
  if (has(/^(?:手机号登录|登录小红书|短信验证码登录|其他登录方式)$/)) return result('login', ['登录控件']);
  if (/(?:^|\.)CapaVideoEditPreviewActivity$/.test(observation.activity ?? '') &&
      all(/^选择封面$/, /^发布笔记$/)) return result('cover-preview', ['视频封面预览页面', '选择封面入口']);
  if ((/(?:^|\.)VideoCoverChooseActivity$/.test(observation.activity ?? '') || has(/^左右滑动，选择最优的封面$/)) &&
      has(/^(?:编辑封面|选择封面|设置封面|选封面)$/) && has(/^(?:完成|确定|确认)$/)) {
    return result('cover-picker', ['封面标题', '确认控件']);
  }
  if (getXhsComposeFields(observation).length === 2 || (has(/^(?:发布|发布笔记)$/) && (nodes.some(titleField) || nodes.some(bodyField)) &&
      has(/^(?:选封面|编辑封面|设置封面|添加话题|添加地点|公开可见|谁可以看|添加标题.*)$/))) {
    return result('publish-form', [getXhsComposeFields(observation).length === 2 ? '笔记编辑页面与标题/正文输入栏' : '发布按钮与笔记输入栏']);
  }
  if (albumRows(observation).length) return result('album-filter', ['相册列表', '文件夹名称与素材数量']);
  if (has(/^(?:选择相册|相册选择)$/) && has(/^(?:全部照片|最近项目|相机胶卷|所有视频|视频)$/)) {
    return result('album-filter', ['相册筛选标题']);
  }
  const next = has(/^(?:下一步|完成)(?:\s*[（(]\d+[）)])?$/);
  const picker = all(/^(?:照片|图片)$/, /^视频$/) || has(/^(?:最近项目|所有照片|相机胶卷)$/);
  const preview = (observation.activity === 'com.xingin.capa.material.preview.MaterialPreviewActivity' &&
    has(/^选择$/) && has(/^返回$/) && has(/^\d{1,2}:\d{2}$/)) || has(/^(?:视频预览|预览视频)$/) ||
    (has(/^(?:播放|暂停)$/) && has(/^(?:选择|选中|未选中|已选中|取消选择)$/));
  if (preview) {
    const selected = selectedCount.some(count => count > 0) ||
      nodes.some(node => isSelected(node) && matches(node, /^(?:选择|选中|已选中|取消选择)$/));
    return result(selected && next ? 'video-selected' : 'video-preview', [selected ? '预览选中标记' : '预览控件']);
  }
  if (picker && (next || (/(?:^|\.)CapaAlbumActivity$/.test(observation.activity ?? '') &&
      all(/^草稿箱$/, /^关闭$/)))) {
    const selected = selectedCount.some(count => count > 0) || nodes.some(node => isSelected(node) &&
      matches(node, /^(?:已选中|取消选择)$/));
    return result(selected ? 'video-selected' : 'album', ['媒体分类', selected ? '已选数量或媒体选中标记' : next ? '下一步控件' : '草稿箱与关闭控件']);
  }
  if (next && ((/(?:^|\.)VideoEditActivityV3$/.test(observation.activity ?? '') &&
      has(/^选择音乐$/)) ||
      has(/^(?:编辑视频|视频编辑|剪辑)$/) ||
      [has(/^配乐$/), has(/^文字$/), has(/^贴纸$/), has(/^滤镜$/)].filter(Boolean).length >= 2)) {
    return result('editor', ['视频编辑工具', '下一步控件']);
  }
  const clippedNav = clippedNavigation(observation);
  const ownProfile = has(/^编辑主页$/) && has(/^小红书号[:：]/) &&
    (nodes.some(node => bottom(node) && matches(node, /^我$/) && isSelected(node)) ||
      (clippedNav && isSelected(clippedNav['我']) && !isSelected(clippedNav['首页'])));
  if (ownProfile) return result('profile', ['编辑主页', '小红书号', '我的标签已选中']);
  if ((nodes.some(node => bottom(node) && matches(node, /^首页$/) && isSelected(node)) &&
      nodes.some(node => bottom(node) && matches(node, /^我$/))) ||
      (clippedNav && isSelected(clippedNav['首页']) && !isSelected(clippedNav['我']))) return result('home', ['首页标签已选中', '底部导航']);
  return result('unknown');
}

function targetAction(observation, predicate, label, kind = 'tap', text, semanticHit = false) {
  const candidates = (observation.nodes ?? []).map((node, nodeIndex) => ({ node, nodeIndex }))
    .filter(({ node }) => node.enabled !== false && (node.clickable === true || semanticHit ||
      (kind === 'type_text' && /EditText$/.test(node.className ?? ''))) && predicate(node))
    .filter(({ node: { bounds: b } }) => b && [b.left, b.top, b.right, b.bottom].every(Number.isFinite) &&
      b.left >= 0 && b.top >= 0 && b.right > b.left && b.bottom > b.top &&
      b.right <= observation.width && b.bottom <= observation.height);
  // Duplicate matching controls are ambiguous; never pick a convenient coordinate.
  if (candidates.length !== 1) return null;
  const { node, nodeIndex } = candidates[0];
  const { left, top, right, bottom } = node.bounds;
  return { kind, nodeIndex, x: Math.floor((left + right) / 2), y: Math.floor((top + bottom) / 2), label,
    ...(kind === 'type_text' ? { text } : {}),
    target: { text: clean(node.text), description: clean(node.description), resourceId: clean(node.resourceId) } };
}

/** Some versions expose the preview strip but omit individual clickable frames. */
export function getXhsCoverStrip(observation = {}) {
  if (observation.packageName !== XHS_PACKAGE || !/(?:^|\.)VideoCoverChooseActivity$/.test(observation.activity ?? '')) return null;
  const nodes = observation.nodes ?? [];
  const instructions = nodes.filter(node => matches(node, /^左右滑动，选择最优的封面$/) && node.bounds);
  const albums = nodes.filter(node => matches(node, /^相册$/) && node.bounds);
  if (instructions.length !== 1 || albums.length !== 1) return null;
  const instruction = instructions[0].bounds;
  const album = albums[0].bounds;
  const strips = nodes.filter(node => /RecyclerView$/.test(node.className ?? '') && node.bounds &&
    node.bounds.top >= instruction.bottom && node.bounds.top > observation.height * 0.7 &&
    node.bounds.left > album.right && node.bounds.top <= album.top && node.bounds.bottom >= album.bottom &&
    node.bounds.bottom <= observation.height && node.bounds.right <= observation.width);
  return strips.length === 1 ? strips[0].bounds : null;
}

/** Visible, equally sized video-frame choices; coordinates come only from the current tree. */
export function getXhsCoverFrames(observation = {}) {
  const b = getXhsCoverStrip(observation);
  if (!b) return [];
  const nodes = observation.nodes;
  const frames = nodes.map((node, nodeIndex) => ({ node, nodeIndex })).filter(({ node }) =>
    /FrameLayout$/.test(node.className ?? '') && labels(node).length === 0 && node.clickable === true && node.enabled !== false &&
    node.bounds?.left >= b.left && node.bounds.right <= b.right && node.bounds.top === b.top && node.bounds.bottom === b.bottom &&
    node.bounds.right > node.bounds.left).sort((a, c) => a.node.bounds.left - c.node.bounds.left);
  if (frames.length < 2 || frames.length > 20) return [];
  const widths = frames.map(({ node }) => node.bounds.right - node.bounds.left);
  if (Math.max(...widths) > Math.min(...widths) * 1.2 || frames.some(({ node }, i) => i &&
    (node.bounds.left < frames[i - 1].node.bounds.right || node.bounds.left - frames[i - 1].node.bounds.right > observation.width * 0.02))) return [];
  return frames.map(({ nodeIndex, node }) => ({ nodeIndex,
    x: Math.floor((node.bounds.left + node.bounds.right) / 2), y: Math.floor((node.bounds.top + node.bounds.bottom) / 2) }));
}

/** No action is emitted for public posting, declarations, permissions, or unknown UI.
 * expectedMedia.durationSeconds is a hint only, never proof of media identity.
 * mediaVerified must come from a fresh observation after selecting the staged file.
 */
export function planXhsVideoAction(observation = {}, options = {}) {
  const page = recognizeXhsVideoPage(observation);
  const phase = options.phase ?? 'prepare';
  const candidateVerified = ['video-preview', 'video-selected'].includes(page.id) && previewMatchesCandidate(observation, options);
  const mediaVerified = options.mediaVerified === true || candidateVerified;
  const { nodes, bottom, selectedCount } = context(observation);
  const finish = (action, reason, extra = {}) => ({ page, action, reason,
    needsHelp: !action && page.id !== 'publish-form',
    allowVisualFallback: page.id === 'unknown' && observation.packageName === XHS_PACKAGE,
    ...(candidateVerified ? { mediaVerified: true } : {}), ...extra });
  const tap = (expression, label, extra = () => true) => targetAction(observation,
    node => matches(node, expression) && extra(node), label);
  const actionResult = (action, reason) => finish(action, action ? reason : '没有找到唯一、可操作的对应控件，请核对当前页面。');
  if (['unknown', 'permission-dialog', 'login'].includes(page.id)) return finish(null, page.instruction);
  if (phase === 'return-to-account') {
    if (!['publish-form', 'cover-preview', 'cover-picker', 'editor', 'video-preview', 'video-selected', 'album', 'album-filter', 'creation-menu'].includes(page.id)) {
      return finish(null, '请保留当前草稿并回到小红书我的主页，重新核对账号与本次素材。');
    }
    if (page.id === 'album-filter' && albumRows(observation).length) {
      return finish({ kind: 'back', label: '关闭相册筛选以重新核对账号' }, '关闭已识别的文件夹列表，再返回核对账号。');
    }
    // A back/close control may reveal a draft decision. Reobserve it; never discard,
    // save, or publish an unrelated draft as part of navigation.
    const action = tap(page.id === 'creation-menu' ? /^取消$/ : /^(?:返回|返回相册|关闭预览|关闭)$/,
      '返回核对账号', node => page.id === 'creation-menu' || node.bounds?.top < observation.height * 0.2);
    return actionResult(action, '返回后重新识别页面；遇到草稿保存提示时请保留草稿。');
  }
  if (phase === 'open-profile') {
    if (page.id !== 'home') return finish(null, '当前不在已识别的首页，不能自动打开我的主页。');
    return actionResult(tap(/^我$/, '查看当前账号', bottom) || proposedNavAction(observation, 'profile'), '打开我的主页核对账号。');
  }
  if (phase === 'back-to-form') {
    if (page.id !== 'cover-preview') return finish(null, '当前不是可返回笔记编辑的封面预览页面。');
    return actionResult(tap(/^返回$/, '返回笔记编辑'), '返回发布前编辑页核对封面。');
  }
  if (phase === 'back-to-album') {
    if (!['video-preview', 'video-selected', 'album-filter'].includes(page.id)) return finish(null, '当前页面不属于可安全返回相册的预览或筛选页面。');
    return actionResult(tap(/^(?:返回|返回相册|关闭预览)$/, '返回相册'), '返回相册重新选择视频。');
  }
  if (page.id === 'publish-form') {
    if (phase === 'open-cover') {
      const direct = targetAction(observation, node => matchesXhsComposeControl(node, 'cover'), '编辑封面');
      const coverLabels = nodes.filter(node => matches(node, /^选封面$/) && node.bounds);
      const b = coverLabels.length === 1 ? coverLabels[0].bounds : null;
      const wrapper = !direct && b && getXhsComposeFields(observation).length === 2 ? targetAction(observation, node =>
        /ViewGroup$/.test(node.className ?? '') && labels(node).length === 0 && node.bounds &&
        node.bounds.left <= b.left && node.bounds.top <= b.top && node.bounds.right >= b.right && node.bounds.bottom >= b.bottom &&
        node.bounds.right - node.bounds.left <= observation.width * 0.25 &&
        node.bounds.bottom - node.bounds.top <= observation.height * 0.06, '编辑封面') : null;
      return actionResult(direct || wrapper, '打开封面编辑。');
    }
    if (phase === 'fill-title' || phase === 'fill-body') {
      const value = phase === 'fill-title' ? options.title : options.body;
      if (typeof value !== 'string' || !value.trim()) return finish(null, '没有提供要填写的文字。');
      const fields = getXhsComposeFields(observation);
      const field = fields[xhsComposePage.fields.roleIndexes[phase === 'fill-title' ? 'title' : 'body']];
      const predicate = field ? node => node === field : phase === 'fill-title' ? titleField : bodyField;
      return actionResult(targetAction(observation, predicate, phase === 'fill-title' ? '填写标题' : '填写正文', 'type_text', value), '填写后重新读取页面核对内容。');
    }
    return finish(null, '已到发布前编辑页；核对内容后停留在这里，不点击发布。', { terminal: true, needsHelp: false });
  }
  if (page.id === 'cover-preview') {
    if (phase !== 'open-cover') return finish(null, '这里包含发布按钮；请仅进入选择封面。');
    const direct = tap(/^选择封面$/, '选择封面');
    const coverLabels = nodes.filter(node => matches(node, /^选择封面$/) && bottom(node));
    const b = coverLabels.length === 1 ? coverLabels[0].bounds : null;
    const wrapper = !direct && b ? targetAction(observation, node =>
      /LinearLayout$/.test(node.className ?? '') && labels(node).length === 0 && bottom(node) &&
      node.bounds.left <= b.left && node.bounds.top <= b.top && node.bounds.right >= b.right && node.bounds.bottom >= b.bottom &&
      node.bounds.right <= observation.width * 0.5 && node.bounds.bottom - node.bounds.top <= observation.height * 0.1, '选择封面') : null;
    return actionResult(direct || wrapper, '打开封面选择，不操作发布按钮。');
  }
  if (page.id === 'cover-picker') {
    if (phase === 'choose-cover-frame') {
      const frames = getXhsCoverFrames(observation);
      const index = options.coverFrame;
      if (!Number.isInteger(index) || index < 1 || index > frames.length) return finish(null, '请选择当前画面中有效的封面帧序号。');
      const frame = frames[index - 1];
      return actionResult(targetAction(observation, node => node === nodes[frame.nodeIndex], '选择封面帧'), '选择画面中的封面帧后重新读屏核对。');
    }
    if (phase !== 'confirm-cover' || options.coverVerified !== true) return finish(null, '请先核对封面，确认后才能完成封面编辑。');
    return actionResult(tap(/^(?:完成|确定|确认)$/, '确认封面'), '保存已核对的封面并返回笔记编辑。');
  }
  if (!['prepare', 'open-album', 'select-video', 'edit-video'].includes(phase)) return finish(null, '当前阶段与页面不匹配，请重新核对。');
  if (page.id === 'creation-menu' && options.accountVerified === true) {
    return actionResult(tap(/^从相册选择$/, '从相册选择', node => node.bounds?.top >= observation.height * 0.55), '从本机相册选择本次视频。');
  }
  if (['home', 'profile'].includes(page.id)) {
    if (options.accountVerified !== true) return finish(null, '请先核对当前账号。');
    return actionResult(tap(/^(?:发布|拍摄|创作|新建笔记|添加笔记)$/, '打开创作入口', bottom) || proposedNavAction(observation, 'creation'), '打开底部创作入口。');
  }
  if (page.id === 'album-filter') {
    const albumName = clean(options.expectedMedia?.albumName);
    const rows = albumRows(observation);
    if (!rows.length) return actionResult(tap(/^(?:所有视频|视频)$/, '筛选视频'), '只查看视频。');
    const matches = rows.filter(row => clean(row.node.text) === albumName);
    if (!/^AgenMobi-[0-9a-f]{12}$/i.test(albumName) || matches.length > 1 || (matches.length === 1 && matches[0].count !== 1)) {
      return finish(null, '相册列表没有唯一且仅含一个素材的本次独立文件夹，请检查导入结果。');
    }
    if (!matches.length) {
      // Android clips offscreen folder labels to zero bounds. Scroll the observed
      // list, never infer a tap from an invisible label or a previous screenshot.
      const list = albumList(observation)?.bounds;
      const signature = JSON.stringify(rows.map(row => [clean(row.node.text), row.count, row.node.bounds.top]));
      const seen = options.albumSearch?.seen ?? [];
      if (list && seen.includes(signature)) {
        // Huawei may truncate the UI window above the actual screen bottom even
        // when the final folder is fully visible in the screenshot. Only propose
        // this exact-name, clipped final row; the runner must verify its count in
        // the SAME screenshot before tapping the bounded visible row container.
        const names = nodes.filter(node => clean(node.text) === albumName && node.bounds?.bottom === list.bottom &&
          node.bounds.top >= list.top && node.bounds.bottom > node.bounds.top &&
          node.bounds.bottom - node.bounds.top < observation.height * 0.015);
        const b = names.length === 1 ? names[0].bounds : null;
        const clippedRows = b ? nodes.filter(node => /RelativeLayout$/.test(node.className ?? '') && node.bounds &&
          node.bounds.left === list.left && node.bounds.right === list.right && node.bounds.bottom === list.bottom &&
          node.bounds.top >= observation.height * 0.8 && node.bounds.top <= b.top &&
          node.bounds.bottom - node.bounds.top < observation.height * 0.13) : [];
        const row = clippedRows.length === 1 ? clippedRows[0] : null;
        const action = row && list.bottom < observation.height ? targetAction(observation, node => node === row,
          '打开本次相册', 'tap', undefined, true) : null;
        if (action) return finish({ ...action, requiresVisual: 'album-folder',
          visualRegion: { ...row.bounds, bottom: observation.height }, albumName },
        '控件树裁剪了底部目录，须先在同一截图中核对该行完整名称和素材数量为 1。');
      }
      if (!list || seen.includes(signature) || seen.length >= 12) {
        return finish(null, '已查找可见相册列表，仍未找到本次独立文件夹，请重新打开相册检查导入结果。');
      }
      const x = Math.floor((list.left + list.right) / 2);
      const height = list.bottom - list.top;
      const action = { kind: 'swipe', x1: x, x2: x, y1: Math.floor(list.top + height * 0.85),
        y2: Math.floor(list.top + height * 0.25), durationMs: 450, label: '向下查找本次相册', searchSignature: signature };
      return finish(action, '向下查看相册文件夹，继续核对完整名称和素材数量。', { albumSearch: { seen: [...seen, signature] } });
    }
    // The observed folder ListView exposes every row and label as non-clickable.
    // Exact isolated folder name + one-item count + row structure authorize this semantic hit.
    return actionResult(targetAction(observation, node => node === matches[0].node, '打开本次相册', 'tap', undefined, true), '打开本次独立相册。');
  }
  if (page.id === 'album') {
    const filename = clean(options.expectedMedia?.filename);
    const byFilename = filename ? targetAction(observation, node => labels(node).some(label => label === filename), '查看本次视频') : null;
    if (byFilename) return finish(byFilename, '打开文件名匹配的视频，继续核对预览和选中状态。', { mediaCandidate: true });
    const albumName = clean(options.expectedMedia?.albumName);
    const header = albumHeader(observation);
    if (!albumName || !header) return finish(null, '相册未显示可匹配的文件名或本次独立相册，请核对导入位置。');
    if (!labels(header).includes(albumName)) {
      const b = header.bounds;
      const dropdown = targetAction(observation, node => /RelativeLayout$/.test(node.className ?? '') && labels(node).length === 0 &&
        node.bounds?.left <= b.left && node.bounds.top <= b.top && node.bounds.right >= b.right && node.bounds.bottom >= b.bottom &&
        node.bounds.top < observation.height * 0.13 && node.bounds.right - node.bounds.left < observation.width * 0.6 &&
        node.bounds.bottom - node.bounds.top < observation.height * 0.08, '切换本次相册');
      return actionResult(dropdown, '打开相册列表，选择本次单独导入的文件夹。');
    }
    if (!/^AgenMobi-[0-9a-f]{12}$/i.test(albumName)) return finish(null, '当前相册不是本次任务的独立文件夹，不能仅凭时长选择。');
    const tiles = nodes.filter(node => /ImageView$/.test(node.className ?? '') && node.clickable === true && node.enabled !== false &&
      labels(node).length === 0 && node.bounds?.top > observation.height * 0.15 && node.bounds.bottom < observation.height * 0.9 &&
      node.bounds.right - node.bounds.left > observation.width * 0.25 && node.bounds.right - node.bounds.left < observation.width * 0.4 &&
      Math.abs((node.bounds.bottom - node.bounds.top) - (node.bounds.right - node.bounds.left)) < observation.width * 0.03);
    if (tiles.length !== 1) return finish(null, '本次独立相册没有唯一视频素材，请检查导入结果。');
    const b = tiles[0].bounds;
    const durations = nodes.filter(node => node.bounds?.left >= b.left && node.bounds.top >= b.top &&
      node.bounds.right <= b.right && node.bounds.bottom <= b.bottom).flatMap(node => [...new Set(labels(node))].map(durationSeconds)).filter(value => value !== null);
    const expected = options.expectedMedia?.durationSeconds;
    if (!Number.isFinite(expected) || expected <= 0 || durations.length !== 1 || Math.abs(durations[0] - expected) > 1) {
      return finish(null, '独立相册中的视频时长与本次素材不匹配，请检查导入结果。');
    }
    const action = targetAction(observation, node => node === tiles[0], '预览本次视频');
    return finish(action, '打开独立相册中唯一匹配的视频，继续核对预览。', { ...(action ? { mediaCandidate: true } : {}) });
  }
  if (page.id === 'video-preview') {
    if (!mediaVerified) return finish(null, '预览不等于选中；先核对本次视频，不匹配时返回相册。');
    const direct = tap(/^(?:选择|选中|未选中)$/, '选中本次视频', node => !isSelected(node));
    // Verified MaterialPreviewActivity exposes the checkbox as an anonymous sibling.
    // Its visible 选择 label, bounds and activity jointly constrain this exception.
    const selectionLabels = nodes.filter(node => matches(node, /^选择$/) && node.bounds?.top < observation.height * 0.15);
    const labelBounds = selectionLabels.length === 1 ? selectionLabels[0].bounds : null;
    const sibling = !direct && labelBounds && observation.activity === 'com.xingin.capa.material.preview.MaterialPreviewActivity'
      ? targetAction(observation, node => /FrameLayout$/.test(node.className ?? '') && labels(node).length === 0 &&
        node.bounds?.top >= 0 && node.bounds.top < observation.height * 0.15 &&
        node.bounds.right <= labelBounds.left && labelBounds.left - node.bounds.right <= observation.width * 0.04 &&
        node.bounds.top <= labelBounds.top && node.bounds.bottom >= labelBounds.bottom &&
        node.bounds.right - node.bounds.left <= observation.width * 0.15 && !isSelected(node), '选中本次视频') : null;
    return actionResult(direct || sibling, '选中已核对的视频后，重新读取选中状态。');
  }
  if (page.id === 'video-selected') {
    if (selectedCount.some(count => count > 1)) return finish(null, '当前选中了多个素材，请只保留本次视频。');
    if (!mediaVerified) return finish(null, '请核对选中的素材确实是本次视频。');
    return actionResult(tap(/^(?:下一步|完成)(?:\s*[（(]1[）)])?$/, '进入视频编辑'), '进入编辑后重新读取页面。');
  }
  if (page.id === 'editor') {
    if (!mediaVerified) return finish(null, '请先核对编辑中的视频。');
    return actionResult(tap(/^下一步$/, '进入笔记编辑'), '进入发布前编辑页，停留并填写笔记。');
  }
  return finish(null, page.instruction);
}
