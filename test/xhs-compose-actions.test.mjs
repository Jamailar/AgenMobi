import assert from 'node:assert/strict';
import test from 'node:test';
import { DECLARATIONS, planXhsComposeAction, recognizeXhsComposePage, xhsDeclarationTapIssue } from '../src/main/xhs-compose-actions.mjs';
import { prepareXhsDeclaration } from '../src/main/xhs-compose-skills.mjs';

const XHS = 'com.xingin.xhs';
const box = (left, top, right, bottom) => ({ left, top, right, bottom });
const node = (text, bounds, extra = {}) => ({ text, description: '', className: 'android.widget.TextView',
  clickable: false, enabled: true, selected: false, checked: false, bounds, ...extra });
const compose = () => ({ packageName: XHS, activity: 'com.xingin.capa.CapaPostNotePlatformActivity', width: 1080, height: 2400,
  nodes: [node('标题', box(40, 500, 1040, 600), { className: 'android.widget.EditText' }),
    node('正文 #词', box(40, 620, 1040, 900), { className: 'android.widget.EditText' }),
    node('话题', box(130, 1383, 244, 1431)), node('添加组件', box(120, 1807, 288, 1856)),
    node('高级选项', box(120, 1939, 288, 1988)), node('笔记内容声明', box(48, 2075, 282, 2120)),
    node('存草稿', box(48, 2199, 363, 2265), { clickable: true }),
    node('发布笔记', box(399, 2199, 1032, 2265), { clickable: true })] });
const declaration = () => ({ packageName: XHS, activity: 'com.xingin.capa.CapaPostNotePlatformActivity', width: 1080, height: 2400,
  nodes: [node('原创声明', box(108, 1125, 276, 1185)), ...DECLARATIONS.map((label, index) =>
    node('', box(48, 1266 + index * 130, 1032, 1380 + index * 130), { description: label, clickable: true }))] });

test('compose recognizes only the exact XHS editor and never chooses publish or draft', () => {
  const view = compose();
  assert.equal(recognizeXhsComposePage(view).page, 'compose');
  assert.deepEqual(planXhsComposeAction(view, { intent: 'declaration' }).action,
    { kind: 'tap', x: 165, y: 2097, label: '打开笔记内容声明' });
  assert.equal(planXhsComposeAction(view, { intent: 'topic', value: '摄影' }).action.label, '打开话题选择');
  assert.equal(planXhsComposeAction(view, { intent: 'topic', value: '词' }).action, null);
  assert.equal(planXhsComposeAction(view, { intent: 'product' }).action.label, '打开添加组件');
  assert.equal(recognizeXhsComposePage({ ...view, packageName: 'other.app' }).page, 'unknown');
  assert.equal(recognizeXhsComposePage({ ...view, activity: 'OtherActivity' }).page, 'unknown');
  assert.equal(recognizeXhsComposePage({ ...view, nodes: view.nodes.filter(item => item.text !== '发布笔记') }).page, 'unknown');
});

test('declaration requires explicit exact choice and a unique live row', () => {
  const view = declaration();
  assert.equal(recognizeXhsComposePage(view).page, 'declaration');
  assert.equal(planXhsComposeAction(view, { intent: 'declaration', phase: 'select' }).action, null);
  assert.equal(planXhsComposeAction(view, { intent: 'declaration', phase: 'select', value: '无须声明' }).action, null);
  const choice = planXhsComposeAction(view, { intent: 'declaration', phase: 'select', value: '含 AI 合成内容' });
  assert.equal(choice.action.label, '选择声明：含 AI 合成内容');
  assert.equal(choice.effects.declarationAttempted, '含 AI 合成内容');
  assert.equal(planXhsComposeAction(view, { intent: 'declaration', phase: 'verify', value: '含 AI 合成内容' }).done, false);
  const selected = { ...view, nodes: view.nodes.map(item => item.description === '含 AI 合成内容' ? { ...item, selected: true } : item) };
  assert.equal(planXhsComposeAction(selected, { intent: 'declaration', phase: 'verify', value: '含 AI 合成内容' }).done, true);
  assert.equal(planXhsComposeAction({ ...view, nodes: [...view.nodes, view.nodes[4]] },
    { intent: 'declaration', phase: 'select', value: '含 AI 合成内容' }).action, null);
});

test('only exact declaration aliases map to the same option, and never trigger a publish control', () => {
  const view = declaration();
  const row = view.nodes.at(-1);
  const select = current => planXhsComposeAction(current, { intent: 'declaration', phase: 'select', value: '无需声明' });
  for (const label of ['我的内容无需声明', '我的内容无需任何声明']) {
    row.text = label;
    row.description = '';
    assert.equal(select(view).action.label, '选择声明：无需声明');
  }
  const ambiguous = { ...view, nodes: [...view.nodes, { ...row, description: '无需声明' }] };
  assert.equal(select(ambiguous).action, null);
  const overlap = { ...view, nodes: [...view.nodes, node('发布', row.bounds, { clickable: true })] };
  assert.equal(select(overlap).action, null);
  row.text = '未经确认无需声明的条件';
  assert.equal(select(view).action, null);
});

test('declaration tap guard requires the authorized checked option before confirming publication', () => {
  const view = declaration();
  view.nodes[0].text = '声明内容来源';
  view.nodes.at(-1).description = '我的内容无需任何声明';
  const value = '内容为转载';
  const correct = view.nodes.find(item => item.description === value);
  const wrong = view.nodes.at(-1);
  const publish = node('确认并发布', box(48, 2250, 1032, 2360), { clickable: true });
  view.nodes.push(publish);
  const issue = ({ bounds: b }) => xhsDeclarationTapIssue(view, { x: b.left + 1, y: b.top + 1, value });
  assert.equal(recognizeXhsComposePage(view).page, 'declaration');
  assert.equal(issue(correct), undefined);
  assert.match(issue(wrong), /本次仅授权声明「内容为转载」/u);
  assert.match(issue(publish), /发布前/u);
  wrong.checked = true;
  assert.match(issue(publish), /发布前/u);
  correct.selected = true;
  assert.match(issue(publish), /发布前/u);
  wrong.checked = false;
  assert.equal(issue(publish), undefined);
  assert.match(issue(correct), /已选中/u);
  view.nodes.push({ ...wrong, bounds: correct.bounds });
  assert.match(issue(correct), /位置重叠/u);
  view.nodes.push({ ...publish, bounds: correct.bounds });
  assert.match(issue(correct), /位置重叠/u);
});

test('declaration tap guard permits opening the ordinary publish form and stops an unverified final confirmation', () => {
  const value = '内容为转载';
  const tap = { x: 600, y: 2220, value };
  const view = compose();
  assert.equal(xhsDeclarationTapIssue(view, tap), undefined);
  const publish = node('确认并发布', box(399, 2199, 1032, 2265), { clickable: true });
  const unknown = { ...view, nodes: [node('声明内容来源', box(100, 100, 300, 150)), publish] };
  assert.notEqual(recognizeXhsComposePage(unknown).page, 'declaration');
  assert.match(xhsDeclarationTapIssue(unknown, tap), /无法从当前声明页面核对/u);
  assert.equal(xhsDeclarationTapIssue({ ...unknown, packageName: 'other.app' }, tap), undefined);
  assert.match(xhsDeclarationTapIssue({ ...unknown, activity: 'OtherActivity' }, tap), /无法从当前声明页面核对/u);
  assert.equal(xhsDeclarationTapIssue(unknown, { x: 5, y: 5, value }), undefined);
});

test('declaration rereads the requested nondefault option instead of accepting an old verification', async () => {
  const value = '内容为转载';
  const state = { declaration: { attempted: '无需声明', verified: '无需声明' } };
  let current = compose();
  let selected = false;
  const actions = [];
  const panel = () => {
    const view = declaration();
    const row = view.nodes.find(item => item.description === value);
    row.checked = selected;
    return view;
  };
  const ready = await prepareXhsDeclaration({ state, value, checkpoint: async () => {}, signal: new AbortController().signal,
    async call(name, _, label) {
      if (name === 'get_screen') return { snapshotId: 'fresh' };
      if (name === 'get_ui_tree') return current;
      actions.push(label);
      if (label === '打开笔记内容声明') current = panel();
      else if (label === `选择声明：${value}`) { selected = true; current = compose(); }
      else if (label === '关闭已核对的声明面板') current = compose();
      else assert.fail(`Unexpected interaction ${name}: ${label}`);
    } });
  assert.equal(ready, true);
  assert.equal(state.declaration.verified, value);
  assert.deepEqual(actions, ['打开笔记内容声明', `选择声明：${value}`, '打开笔记内容声明', '关闭已核对的声明面板']);
});

test('typed hashtags are not treated as selected topics', () => {
  const view = compose();
  assert.equal(planXhsComposeAction(view, { intent: 'topic', phase: 'verify', value: '#摄影' }).done, false);
  assert.equal(planXhsComposeAction(view, { intent: 'topic', phase: 'verify', value: '#摄影' }).action, null);
});

test('topic suggestions require exact unique row and prior selection for verification', () => {
  const view = compose();
  view.nodes = [view.nodes[0], { ...view.nodes[1], text: '正文 #', focused: true },
    node('', box(0, 962, 1080, 1418), { className: 'androidx.recyclerview.widget.RecyclerView' }),
    node('', box(312, 1469, 372, 1529), { className: 'android.widget.ImageView', description: '话题', clickable: true }),
    node('完成', box(951, 1445, 1065, 1553), { clickable: true }),
    node('摄影', box(102, 962, 339, 1069)), node('9万浏览', box(879, 995, 1032, 1036)),
    node('', box(0, 962, 1080, 1069), { className: 'android.view.ViewGroup', clickable: true })];
  assert.equal(recognizeXhsComposePage(view).page, 'topic-picker');
  assert.equal(planXhsComposeAction(view, { intent: 'topic', phase: 'select', value: '#摄影' }).action.label,
    '选择话题：#摄影');
  assert.equal(planXhsComposeAction(view, { intent: 'topic', phase: 'select', value: '#旅行' }).action.kind,
    'type_text');
  const ambiguous = { ...view, nodes: [...view.nodes, { ...view.nodes[5] }] };
  assert.equal(planXhsComposeAction(ambiguous, { intent: 'topic', phase: 'select', value: '#摄影' }).action, null);
  const after = compose();
  after.nodes[1].text = '正文 #摄影';
  assert.equal(planXhsComposeAction(after, { intent: 'topic', phase: 'verify', value: '#摄影' }).done, false);
  assert.equal(planXhsComposeAction(after, { intent: 'topic', phase: 'verify', value: '#摄影',
    selectionAttempted: '摄影' }).done, true);
});
