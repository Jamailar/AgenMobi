/** Pure, fail-closed navigation for an already published 小红书 note. */
const XHS = 'com.xingin.xhs';
const DETAIL = /(?:^|\.)DetailFeedActivity$/;
const EDITOR = /(?:^|\.)CapaPostNotePlatformActivity$/;
const PRODUCT = /(?:^|\.)XhsReactTranslucentActivity$/;
const clean = value => String(value ?? '').trim();
const labels = node => [clean(node.text), clean(node.description)].filter(Boolean);
const has = (nodes, label) => nodes.some(node => labels(node).includes(label));
const result = (page, next, action = null, extra = {}) => ({ page, next, action, ...extra });
const center = b => ({ x: Math.floor((b.left + b.right) / 2), y: Math.floor((b.top + b.bottom) / 2) });
function visible(node, view) {
  const b = node.bounds;
  return node.enabled !== false && b && [b.left, b.top, b.right, b.bottom].every(Number.isFinite) &&
    b.left >= 0 && b.top >= 0 && b.right > b.left && b.bottom > b.top &&
    b.right <= view.width && b.bottom <= view.height;
}
function tap(view, label, actionLabel = label) {
  const nodes = (view.nodes ?? []).filter(node => visible(node, view) &&
    (node.clickable === true || node.longClickable === true) &&
    labels(node).includes(label));
  return nodes.length === 1 ? { kind: 'tap', ...center(nodes[0].bounds), label: actionLabel } : null;
}
function menuEdit(view) {
  const action = tap(view, '编辑', '打开已发布笔记编辑页');
  if (action) return action;
  const items = view.nodes.filter(node => visible(node, view) && /Button$/.test(node.className ?? '') &&
    node.bounds.top >= view.height * 0.83 && labels(node).includes('编辑'));
  return items.length === 1 ? { kind: 'tap', ...center(items[0].bounds), label: '打开已发布笔记编辑页' } : null;
}
function componentEntry(view) {
  const action = tap(view, '添加组件', '打开添加组件');
  if (action) return action;
  const labelsInEditor = view.nodes.filter(node => visible(node, view) && /TextView$/.test(node.className ?? '') &&
    node.bounds.top >= view.height * 0.55 && node.bounds.bottom < view.height * 0.93 && labels(node).includes('添加组件'));
  return labelsInEditor.length === 1 ? { kind: 'tap', ...center(labelsInEditor[0].bounds), label: '打开添加组件' } : null;
}
function ownDetail(view, account, noteTitle) {
  const nodes = view.nodes ?? [];
  return DETAIL.test(view.activity ?? '') &&
    has(nodes, `作者${account}`) && nodes.some(node => {
      const title = labels(node).some(label => label === noteTitle || label.startsWith(`${noteTitle} #`) ||
        label.startsWith(`${noteTitle}\n`));
      return title && visible(node, view);
    }) && !!tap(view, '分享');
}
function editor(view, noteTitle) {
  const fields = (view.nodes ?? []).filter(node => /EditText$/.test(node.className ?? '') && visible(node, view));
  return EDITOR.test(view.activity ?? '') && fields.length === 2 && clean(fields[0].text) === noteTitle &&
    has(view.nodes, '添加组件') && has(view.nodes, '发布笔记');
}
function sheet(view) {
  const nodes = view.nodes ?? [];
  return DETAIL.test(view.activity ?? '') && (has(nodes, '分享至') || has(nodes, '设置')) && !!tap(view, '关闭') &&
    nodes.some(node => visible(node, view) && node.bounds.top >= view.height * 0.85 &&
      ['复制链接', '引用发笔记', '编辑', '删除', '播放设置'].some(label => labels(node).includes(label)));
}
function productPicker(view) {
  return PRODUCT.test(view.activity ?? '') && has(view.nodes ?? [], '商品或门店') &&
    has(view.nodes ?? [], '直播') && has(view.nodes ?? [], '合集');
}
function productSource(view) {
  return PRODUCT.test(view.activity ?? '') && (view.nodes ?? []).some(node =>
    labels(node).some(label => label.startsWith('本店商品, 选择我店铺内的商品'))) &&
    (view.nodes ?? []).some(node => labels(node).some(label => label.startsWith('我的选品, 选择我的选品'))) &&
    (view.nodes ?? []).some(node => labels(node).some(label => label.startsWith('探店合作, 选择本地门店/商品')));
}
function menuSwipe(view) {
  // PGCM10 clips the menu XML at y=2242 of a 2400px screenshot. Swipe inside
  // the observed item bounds, rather than assuming controls meet the screen edge.
  const row = (view.nodes ?? []).filter(node => visible(node, view) && node.clickable === false &&
    node.bounds.top >= view.height * 0.83 && node.bounds.bottom > view.height * 0.90 &&
    ['复制链接', '引用发笔记', '保存', '编辑', '权限设置', '数据分析', '置顶'].some(label => labels(node).includes(label)));
  if (!row.length || has(view.nodes, '播放反馈')) return null;
  const top = Math.max(...row.map(node => node.bounds.top));
  const bottom = Math.min(...row.map(node => node.bounds.bottom));
  if (top >= bottom) return null;
  const y = (top + bottom) >> 1;
  return { kind: 'swipe', x1: Math.floor(view.width * 0.86), y1: y,
    x2: Math.floor(view.width * 0.16), y2: y, durationMs: 400, label: '横向查看笔记管理选项' };
}

/** intent: edit | product | delete | inspect. Caller carries targetVerified only after a fresh ownDetail observation. */
export function planXhsPostAction(observation = {}, { intent, account, noteTitle, targetVerified = false } = {}) {
  const view = observation;
  if (view.treeUnavailable || view.packageName !== XHS || !Array.isArray(view.nodes) ||
    !Number.isFinite(view.width) || !Number.isFinite(view.height))
    return result('unknown', '重新读取小红书页面，确认当前应用和可见控件。');
  if (intent === 'inspect') {
    if (sheet(view)) return result('share-sheet', '可以查看笔记管理选项。', null, { done: true });
    if (DETAIL.test(view.activity ?? '') && tap(view, '分享')) {
      return result('detail', '如需管理自己的笔记，请提供账号和完整标题。', null, { done: true });
    }
    if (productSource(view)) return result('product-source', '可以查看本店商品和其他商品来源。', null, { done: true });
    if (productPicker(view)) return result('component-picker', '可以查看可用组件。', null, { done: true });
    return result('unknown', '请确认小红书显示了笔记详情或编辑页面。');
  }
  if (!['edit', 'product', 'delete', 'inspect'].includes(intent) || !clean(account) || !clean(noteTitle))
    return result('unknown', '需要明确的操作、当前账号和笔记完整标题。');
  if (ownDetail(view, account, noteTitle)) {
    return result('detail', '打开分享面板后重新读取管理选项。', tap(view, '分享', '打开笔记分享面板'),
      { targetVerified: true });
  }
  if (!targetVerified) return result('unknown', '先在本人笔记详情页精确核对作者和标题。');
  if (sheet(view)) {
    if (intent === 'delete' && has(view.nodes, '删除'))
      return result('share-sheet', '已找到「删除」入口，交给用户在手机上核对目标和决定是否删除。', null,
        { done: true, targetVerified: true });
    if ((intent === 'edit' || intent === 'product') && has(view.nodes, '编辑')) {
      const action = menuEdit(view);
      return result('share-sheet', action ? '打开后重新读取标题和编辑控件。' : '编辑入口不唯一或不可见。',
        action, { targetVerified: true });
    }
    const action = menuSwipe(view);
    return result('share-sheet', action ? '横向滑动后重新读取管理选项。' : '没有可安全继续的管理选项。',
      action, { targetVerified: true });
  }
  if (editor(view, noteTitle)) {
    if (intent === 'edit') return result('edit', '已进入指定笔记编辑页；等待具体修改要求。', null,
      { done: true, targetVerified: true });
    if (intent === 'product') return result('edit', '打开添加组件后确认商品入口。',
      componentEntry(view), { targetVerified: true });
  }
  if (intent === 'product' && productPicker(view)) return result('component-picker', '打开商品或门店来源页。',
    tap(view, '商品或门店', '打开商品或门店'), { targetVerified: true });
  if (intent === 'product' && productSource(view)) return result('product-source',
    '已到商品来源页；本店商品、我的选品等资格和可用商品需按当前账号核对，暂不选择或绑定。',
    null, { done: true, targetVerified: true });
  return result('unknown', '当前页面缺少已核实的笔记管理语义锚点。');
}
