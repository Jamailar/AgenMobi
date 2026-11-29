import assert from 'node:assert/strict';
import test from 'node:test';
import description from '../src/main/app-pages/xhs-compose.json' with { type: 'json' };
import { getXhsComposeFields, isXhsComposeForeground } from '../src/main/xhs-compose-page.mjs';
import { planXhsVideoAction } from '../src/main/xhs-video-pages.mjs';
import { planXhsComposeAction } from '../src/main/xhs-compose-actions.mjs';
import { xhsVideoSkills } from '../src/main/xhs-video-skills.mjs';

const node = (text, top, extra = {}) => ({ text, description: '', className: 'android.widget.TextView',
  clickable: true, enabled: true, bounds: { left: 50, top, right: 900, bottom: top + 80 }, ...extra });
const compose = () => ({ packageName: description.foreground.packageName,
  activity: `com.xingin.capa.post.platform.activity.${description.foreground.activityClass}`, width: 1080, height: 2400,
  nodes: [node('标题', 500, { className: 'android.widget.EditText' }), node('正文', 620, { className: 'android.widget.EditText' }),
    ...['advanced', 'declaration', 'publish', 'cover'].map((name, index) => node(description.controls[name].labels[0], 1400 + index * 120))] });

test('the JSON page describes fields and named controls used by both existing planners', () => {
  const view = compose();
  assert.equal(description.id, 'xhs.compose');
  assert.equal(isXhsComposeForeground(view), true);
  assert.equal(getXhsComposeFields(view)[description.fields.roleIndexes.body].text, '正文');
  assert.equal(planXhsVideoAction(view, { phase: 'fill-body', body: '新正文' }).action.nodeIndex, 1);
  assert.equal(planXhsVideoAction(view, { phase: 'open-cover' }).action.label, '编辑封面');
  assert.equal(planXhsComposeAction(view, { intent: 'declaration' }).action.label, '打开笔记内容声明');
  for (const name of ['recover_editor', 'prepare_cover', 'prepare_copy', 'set_declaration', 'verify_ready']) {
    assert.deepEqual(xhsVideoSkills[name].pages, [description.id]);
  }
});

test('shared field uniqueness and foreground checks retain fail-closed behavior', () => {
  const view = compose();
  assert.deepEqual(getXhsComposeFields({ ...view, nodes: [...view.nodes, view.nodes[0]] }), []);
  assert.deepEqual(getXhsComposeFields({ ...view, activity: 'OtherActivity' }), []);
  assert.equal(isXhsComposeForeground({ ...view, packageName: 'other.app' }), false);
  const duplicate = { ...view, nodes: [...view.nodes, view.nodes.find(node => node.text === description.controls.declaration.labels[0])] };
  assert.equal(planXhsComposeAction(duplicate, { intent: 'declaration' }).action, null);
  assert.equal(description.controls.publish.action, 'forbidden');
});
