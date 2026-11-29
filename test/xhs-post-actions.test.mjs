import assert from 'node:assert/strict';
import test from 'node:test';
import { planXhsPostAction as plan } from '../src/main/xhs-post-actions.mjs';

const XHS = 'com.xingin.xhs';
const account = '示例账号';
const noteTitle = '周末探店｜咖啡馆笔记';
const options = (intent, targetVerified = false) => ({ intent, account, noteTitle, targetVerified });
const bounds = (left, top, right, bottom) => ({ left, top, right, bottom });
const node = (label, box, extra = {}) => ({ text: label, description: '', className: 'android.widget.TextView',
  clickable: false, enabled: true, bounds: box, ...extra });
const detail = () => ({ packageName: XHS, activity: 'com.xingin.matrix.detail.activity.DetailFeedActivity',
  width: 1080, height: 2242, nodes: [
    node('', bounds(12, 1902, 426, 2046), { description: `作者${account}`, clickable: true }),
    node(`${noteTitle} #周末探店... 展开`, bounds(48, 2052, 1032, 2118)),
    node('', bounds(914, 152, 998, 236), { description: '分享', clickable: true }),
  ] });
const sheet = labels => ({ packageName: XHS, activity: 'com.xingin.matrix.detail.activity.DetailFeedActivity',
  width: 1080, height: 2242, nodes: [node('分享至', bounds(468, 1291, 612, 1423)),
    node('', bounds(948, 1291, 1080, 1423), { description: '关闭', clickable: true }),
    ...labels.map((label, i) => node('', bounds(45 + i * 216, 2052, Math.min(231 + i * 216, 1080), 2242),
      { description: label, longClickable: true }))] });
const edit = () => ({ packageName: XHS, activity: 'com.xingin.capa.post.platform.activity.CapaPostNotePlatformActivity',
  width: 1080, height: 2242, nodes: [
    node(noteTitle, bounds(45, 824, 1080, 974), { className: 'android.widget.EditText', clickable: true }),
    node('#周末探店 #咖啡馆', bounds(0, 974, 1080, 1317), { className: 'android.widget.EditText', clickable: true }),
    node('添加组件', bounds(120, 1759, 288, 1808), { clickable: true }),
    node('发布笔记', bounds(399, 2151, 1032, 2242), { clickable: true })] });
const picker = () => ({ packageName: XHS, activity: 'com.xingin.reactnative.ui.XhsReactTranslucentActivity',
  width: 1080, height: 2242, nodes: ['商品或门店', '直播', '合集'].map((label, i) =>
    node('', bounds(96, 1227 + i * 146, 984, 1373 + i * 146), { description: label, clickable: true })) });

test('exact account and published title are required before management navigation', () => {
  const view = detail();
  assert.equal(plan(view, options('inspect')).done, true);
  assert.equal(plan(view, options('edit')).targetVerified, true);
  assert.deepEqual(plan(view, options('edit')).action,
    { kind: 'tap', x: 956, y: 194, label: '打开笔记分享面板' });
  assert.equal(plan(view, { ...options('edit'), account: 'other' }).action, null);
  assert.equal(plan(view, { ...options('edit'), noteTitle: '周末探店' }).action, null);
  assert.equal(plan({ ...view, packageName: 'other.app' }, options('edit')).action, null);
  assert.equal(plan(view, { intent: 'edit' }).action, null);
});

test('share row can be swiped, edit opens, and deletion never clicks', () => {
  const initial = sheet(['复制链接', '生成分享图', '稍后再看', '引用发笔记']);
  assert.equal(plan(initial, options('edit')).action, null);
  assert.equal(plan(initial, options('edit', true)).action.kind, 'swipe');
  const middle = sheet(['保存', '编辑', '权限设置', '数据分析']);
  assert.deepEqual(plan(middle, options('edit', true)).action,
    { kind: 'tap', x: 354, y: 2147, label: '打开已发布笔记编辑页' });
  const end = sheet(['置顶', '删除', '投屏', '播放设置', '播放反馈']);
  assert.equal(plan(end, options('delete', true)).action, null);
  assert.equal(plan(end, options('delete', true)).done, true);
  assert.equal(plan(end, options('edit', true)).action, null);
});

test('editing and product route stop at verified page boundaries', () => {
  assert.equal(plan(edit(), options('edit', true)).done, true);
  assert.equal(plan(edit(), options('product', true)).action.label, '打开添加组件');
  assert.equal(plan(picker(), options('product', true)).action.label, '打开商品或门店');
  const source = { packageName: XHS, activity: 'com.xingin.reactnative.ui.XhsReactTranslucentActivity',
    width: 1080, height: 2242, nodes: [
      node('', bounds(96, 1635, 984, 1857), { description: '本店商品, 选择我店铺内的商品', clickable: true }),
      node('', bounds(96, 1859, 984, 2081), { description: '我的选品, 选择我的选品，售出将获得佣金', clickable: true }),
      node('', bounds(96, 2082, 984, 2242), { description: '探店合作, 选择本地门店/商品，可获得佣金和流量激励', clickable: true })] };
  assert.equal(plan(source, options('product', true)).done, true);
  assert.equal(plan(source, options('product', true)).action, null);
  assert.equal(plan({ ...source, nodes: source.nodes.slice(0, 1) }, options('product', true)).done, undefined);
  assert.equal(plan(edit(), options('product')).action, null);
});
