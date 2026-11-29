import assert from 'node:assert/strict';
import test from 'node:test';
import { inspectProfilePage } from '../src/main/account-profile.mjs';

const pkg = 'com.xingin.xhs';
const node = (bounds, attrs = '', children = '') =>
  `<node package="${pkg}" bounds="${bounds}" ${attrs}>${children}</node>`;
const header = node('[0,200][1080,558]', '', [
  node('[342,299][582,385]', 'class="android.widget.TextView" text="示例 &amp; 昵称"'),
  node('[342,397][1035,439]', '', node('[342,397][759,439]', '',
    node('[342,397][711,439]', 'text="小红书号：Example_01"'))),
].join(''));
const tabBar = selected => node('[0,2217][1080,2237]', '', [
  node('[0,2217][216,2237]', 'content-desc="首页"'),
  node('[864,2217][1080,2237]', `content-desc="我" clickable="true" enabled="true" selected="${selected}"`),
].join(''));
const hierarchy = children => `<hierarchy rotation="0">${node('[0,0][1080,2237]', '', children)}</hierarchy>`;

test('account reader picks the bottom My tab over a feed label with the same text', () => {
  const feed = node('[80,300][160,350]', 'text="我" clickable="true" enabled="true"');
  assert.deepEqual(inspectProfilePage(hierarchy(feed + tabBar(false)), pkg, 'xiaohongshu'), {
    tab: { x: 972, y: 2227 }, rotation: '0',
  });
});

test('a visible account ID is accepted only on the editable own profile', () => {
  const edit = node('[627,150][783,212]', 'text="编辑主页"');
  const view = content => inspectProfilePage(hierarchy(content), pkg, 'xiaohongshu');
  assert.equal(view(header + tabBar(true)), null);
  assert.equal(view(edit + header + tabBar(false)).account, undefined);
  assert.deepEqual(view(edit + header + tabBar(true)), {
    account: { handle: 'Example_01', name: '示例 & 昵称' },
  });
});
