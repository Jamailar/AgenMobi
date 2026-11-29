import { getXhsComposeFields, isXhsComposeForeground, hasXhsComposeControl, matchesXhsComposeControl, xhsComposePage } from './xhs-compose-page.mjs';

/** Narrow, pure UI plans for optional 小红书 compose controls. Never emits a post or save action. */
const XHS = 'com.xingin.xhs';
export const DECLARATIONS = Object.freeze([
  '内容为自行拍摄', '内容为转载', '含虚构演绎内容', '含 AI 合成内容',
  '内容含营销信息', '个人观点，仅供参考', '无需声明',
]);

const clean = value => String(value ?? '').trim();
const labels = node => [clean(node.text), clean(node.description)].filter(Boolean);
const has = (nodes, label) => nodes.some(node => labels(node).includes(label));
const declarationAliases = new Map([
  ['我的内容无需声明', '无需声明'], ['我的内容无需任何声明', '无需声明'],
]);
const declarationChoices = node => [...new Set(labels(node).map(label => declarationAliases.get(label) ?? label)
  .filter(label => DECLARATIONS.includes(label)))];
function declarationChoice(node) {
  const choices = declarationChoices(node);
  return choices.length === 1 ? choices[0] : undefined;
}
const live = (node, view) => {
  const b = node.bounds;
  return node.enabled !== false && b && [b.left, b.top, b.right, b.bottom].every(Number.isFinite) &&
    b.left >= 0 && b.top >= 0 && b.right > b.left && b.bottom > b.top &&
    b.right <= view.width && b.bottom <= view.height;
};
const center = b => ({ x: Math.floor((b.left + b.right) / 2), y: Math.floor((b.top + b.bottom) / 2) });
const actionFor = (view, predicate, label, { semantic = false } = {}) => {
  const matches = (view.nodes ?? []).filter(node => live(node, view) &&
    (node.clickable === true || semantic) && predicate(node));
  return matches.length === 1 ? { kind: 'tap', ...center(matches[0].bounds), label } : null;
};
const result = (page, next, action = null, extra = {}) => ({ page, next, action, ...extra });
const compose = view => isXhsComposeForeground(view) && editors(view).length === xhsComposePage.fields.count &&
  xhsComposePage.composeAnchors.every(name => hasXhsComposeControl(view, name));
const declarationActivity = view => view.packageName === XHS &&
  /(?:^|\.)(?:XhsReactTranslucentActivity|CapaPostNotePlatformActivity)$/u.test(view.activity ?? '');
const declaration = view => declarationActivity(view) &&
  (has(view.nodes, '原创声明') || has(view.nodes, '声明内容来源')) &&
  new Set(view.nodes.filter(node => live(node, view)).map(declarationChoice).filter(Boolean)).size >= 4 &&
  view.nodes.some(node => node.clickable === true && live(node, view) && declarationChoice(node));
const contains = (node, { x, y }) => x >= node.bounds.left && x < node.bounds.right && y >= node.bounds.top && y < node.bounds.bottom;
const confirmsPublish = node => labels(node).includes('确认并发布');
const isPublish = node => matchesXhsComposeControl(node, 'publish') || labels(node).includes('发布') || confirmsPublish(node);
const isPublishAt = (view, point) => view.nodes.some(node => live(node, view) && isPublish(node) && contains(node, point));
const isSelected = node => node.checked === true || node.selected === true;
const editors = view => getXhsComposeFields(view, { accept: node => live(node, view), nonOverlapping: false });
const bodyEditor = view => editors(view)[xhsComposePage.fields.roleIndexes.body];
const topicPicker = view => isXhsComposeForeground(view) &&
  editors(view).length === 2 && bodyEditor(view).focused === true &&
  (view.nodes ?? []).some(node => node.description === '话题' && node.clickable === true && live(node, view)) &&
  has(view.nodes, '完成') && (view.nodes ?? []).some(node => /RecyclerView$/.test(node.className ?? '') && live(node, view));
const topicName = value => {
  const name = clean(value).replace(/^#/, '');
  return name && name.length <= 80 && !/[\n\r#]/.test(name) ? name : null;
};
function topicRow(view, name) {
  const list = (view.nodes ?? []).filter(node => /RecyclerView$/.test(node.className ?? '') && live(node, view));
  if (list.length !== 1) return null;
  const area = list[0].bounds;
  const labels = view.nodes.filter(node => /TextView$/.test(node.className ?? '') && clean(node.text) === name && live(node, view) &&
    node.bounds.top >= area.top && node.bounds.bottom <= area.bottom);
  if (labels.length !== 1) return null;
  const b = labels[0].bounds;
  const rows = view.nodes.filter(node => node.clickable === true && live(node, view) &&
    node.bounds.left <= b.left && node.bounds.right >= b.right &&
    node.bounds.top === b.top && node.bounds.bottom === b.bottom &&
    node.bounds.right - node.bounds.left >= view.width * 0.8 &&
    node.bounds.top >= area.top && node.bounds.bottom <= area.bottom);
  return rows.length === 1 ? rows[0] : null;
}

export function recognizeXhsComposePage(view = {}) {
  if (view.treeUnavailable || view.packageName !== XHS || !Array.isArray(view.nodes))
    return result('unknown', '重新读取小红书页面，确认前台应用和控件。');
  if (declaration(view)) return result('declaration', '读取可见声明选项，并按用户明确要求选择。');
  if (topicPicker(view)) return result('topic-picker', '搜索并选择唯一匹配的话题建议。');
  if (compose(view)) return result('compose', '可打开话题、内容声明或高级选项；发布前仍需核对全部内容。');
  return result('unknown', '当前页面缺少已验证的语义锚点，请人工核对。');
}

/** Check sensitive coordinates against the UI tree for this exact screenshot. */
export function xhsDeclarationTapIssue(view = {}, { x, y, value }) {
  if (view.treeUnavailable || view.packageName !== XHS || !Array.isArray(view.nodes)) return;
  const point = { x, y };
  const atPoint = view.nodes.filter(node => live(node, view) && contains(node, point));
  if (!declaration(view)) {
    if (atPoint.some(confirmsPublish)) return '无法从当前声明页面核对已选项，请在手机上确认后再发布。';
    return;
  }
  const rows = atPoint.filter(node => declarationChoices(node).length > 0);
  const publishControls = atPoint.filter(isPublish);
  if (rows.length > 1 || publishControls.length > 1 || (rows.length && publishControls.length)) {
    return '声明选项或发布控件的位置重叠，请在手机上核对。';
  }
  if (!rows.length && !publishControls.length) return;
  if (!DECLARATIONS.includes(value)) return '请先按本次内容来源明确指定声明。';
  if (rows.length && declarationChoice(rows[0]) !== value) return `本次仅授权声明「${value}」，请选中指定选项。`;
  if (rows.length && isSelected(rows[0])) return `「${value}」已选中，请核对当前画面后继续。`;
  if (!publishControls.length) return;
  const checked = planXhsComposeAction(view, { intent: 'declaration', phase: 'verify', value });
  const differentSelected = view.nodes.some(node => live(node, view) && isSelected(node) &&
    declarationChoices(node).some(choice => choice !== value));
  if (!checked.done || differentSelected) return `发布前请在当前声明页面确认已选中「${value}」。`;
}

/** intent: declaration | topic | product. phase: open | select | verify. */
export function planXhsComposeAction(view = {}, { intent, phase = 'open', value, selectionAttempted } = {}) {
  const recognized = recognizeXhsComposePage(view);
  const page = recognized.page;
  if (page === 'unknown') return recognized;
  if (intent === 'declaration') {
    if (phase === 'open' && page === 'compose') {
      const action = actionFor(view, node => matchesXhsComposeControl(node, 'declaration'), '打开笔记内容声明', { semantic: true });
      if (action && isPublishAt(view, action)) return result(page, '声明入口与发布控件的位置重叠，请在手机上核对。');
      return result(page, action ? '打开后重新读取声明选项。' : '找不到唯一的声明入口。', action);
    }
    if (!DECLARATIONS.includes(value)) return result(page, '需要用户明确指定可用的声明选项。');
    if (page !== 'declaration') return result(page, '声明选项尚未打开，请先打开并重新读取。');
    const candidates = view.nodes.filter(node => declarationChoice(node) === value && node.clickable === true && live(node, view));
    if (candidates.length !== 1) return result(page, '没有找到唯一可见的指定声明选项。');
    const [candidate] = candidates;
    const point = center(candidate.bounds);
    if (isPublishAt(view, point)) return result(page, '声明选项与发布控件的位置重叠，请在手机上核对。');
    if (phase === 'verify') {
      const done = isSelected(candidate);
      const optionLabel = labels(candidate).find(label => (declarationAliases.get(label) ?? label) === value);
      return result(page, done ? '指定声明已在页面状态中选中。' : '页面未暴露选中状态，请查看最新截图确认。',
        null, { done, optionLabel });
    }
    if (phase !== 'select') return result(page, '当前阶段不适用于声明选择。');
    return result(page, '点击后重新读屏核对选中状态。',
      { kind: 'tap', ...point, label: `选择声明：${value}` },
      { effects: { declarationAttempted: value } });
  }
  if (intent === 'topic') {
    const name = topicName(value);
    if (!name) return result(page, '需要明确且有效的话题名称。');
    if (phase === 'open' && page === 'compose') {
      const tokens = clean(bodyEditor(view)?.text).match(/#[^\s#]+/gu) ?? [];
      if (tokens.includes(`#${name}`)) {
        return result(page, '正文已经出现同名话题文字，请打开该话题核对关联状态，避免重复添加。');
      }
      const action = actionFor(view, node => matchesXhsComposeControl(node, 'topic'), '打开话题选择', { semantic: true });
      return result(page, action ? '打开后读取话题选择页，再精确选择。' : '找不到唯一的话题入口。', action);
    }
    if (phase === 'select' && page === 'topic-picker') {
      if (view.nodes.some(node => /TextView$/.test(node.className ?? '') && clean(node.text) === name &&
        node.bounds?.top >= (view.nodes.find(item => /RecyclerView$/.test(item.className ?? ''))?.bounds?.top ?? Infinity)) &&
        !topicRow(view, name)) return result(page, '话题名称已出现，但无法确定唯一可点击的建议行。');
      const row = topicRow(view, name);
      if (row) return result(page, '选择后重新读屏确认话题已插入且建议列表关闭。',
        { kind: 'tap', ...center(row.bounds), label: `选择话题：#${name}` }, { effects: { topicSelectionAttempted: name } });
      const body = bodyEditor(view);
      if (clean(body.text).endsWith('#')) return result(page, '输入搜索词后重新读取建议列表，必须再选择精确匹配的行。',
        { kind: 'type_text', ...center(body.bounds), text: name, label: `搜索话题：${name}` },
        { effects: { topicQueryEntered: name } });
      return result(page, '没有唯一匹配的话题建议，且输入框状态不适合安全补入搜索词。');
    }
    if (phase === 'verify' && page === 'compose') {
      const body = bodyEditor(view);
      const tokens = clean(body.text).match(/#[^\s#]+/gu) ?? [];
      const done = selectionAttempted === name && tokens.includes(`#${name}`);
      return result(page, done ? '本次选择后，正文出现精确话题且建议列表已关闭。' : '仅有正文中的 # 文本不足以证明话题已选中。', null,
        { done });
    }
    return result(page, '当前页面或阶段不能安全选择或核对话题。');
  }
  if (intent === 'product' && phase === 'open' && page === 'compose') {
    const action = actionFor(view, node => matchesXhsComposeControl(node, 'component'), '打开添加组件', { semantic: true });
    return result(page, action ? '打开后确认是否有商品入口。' : '找不到唯一的组件入口。', action);
  }
  return result(page, '当前页面或阶段没有已验证的安全动作。');
}
