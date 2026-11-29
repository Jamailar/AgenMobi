import { setTimeout as delay } from 'node:timers/promises';
import { DOMParser } from '@xmldom/xmldom';
import { fault } from '../shared/contracts.mjs';
import { platformOf } from '../shared/platforms.mjs';
import { dumpUiHierarchy, shellAdb } from './adb.mjs';
import { launchApp } from './jobs.mjs';
import { ensureScreenReady } from './screen.mjs';

const profiles = {
  xiaohongshu: {
    idLabel: /^小红书号\s*[:：]\s*([a-z0-9_.-]{3,40})$/i,
    editLabels: ['编辑主页', '编辑资料', '编辑个人资料'],
  },
};

function rect(node) {
  const match = node.getAttribute('bounds')?.match(/^\[(\d+),(\d+)\]\[(\d+),(\d+)\]$/);
  if (!match) return null;
  const [left, top, right, bottom] = match.slice(1).map(Number);
  return right > left && bottom > top ? { left, top, right, bottom } : null;
}

const labels = node => [node.getAttribute('text'), node.getAttribute('content-desc')].map(value => (value ?? '').trim());
const named = (node, names) => labels(node).some(label => names.includes(label));

function readNickname(idNode, idBox) {
  // The nickname is the text directly above the ID, in the same profile header.
  let ancestor = idNode.parentNode;
  for (let depth = 0; depth < 3 && ancestor?.nodeName === 'node'; depth++, ancestor = ancestor.parentNode) {
    const candidates = Array.from(ancestor.childNodes).filter(node => node.nodeName === 'node' &&
      node.getAttribute('package') === idNode.getAttribute('package') &&
      node.getAttribute('class') === 'android.widget.TextView').flatMap(node => {
      const box = rect(node);
      const text = node.getAttribute('text')?.trim();
      return box && text && text.length <= 60 && box.left === idBox.left && box.bottom <= idBox.top &&
        idBox.top - box.bottom <= idBox.bottom - idBox.top ? [text] : [];
    });
    if (candidates.length === 1) return candidates[0];
  }
  return '';
}

export function inspectProfilePage(output, packageName, platformId) {
  const profile = profiles[platformId];
  if (!profile) return null;
  const start = output.indexOf('<hierarchy');
  const end = output.lastIndexOf('</hierarchy>');
  if (start < 0 || end < start) return null;
  let hierarchy;
  try {
    hierarchy = new DOMParser({ onError() {} }).parseFromString(output.slice(start, end + '</hierarchy>'.length), 'text/xml').documentElement;
  } catch { return null; }
  const root = hierarchy && Array.from(hierarchy.childNodes).find(node => node.nodeName === 'node');
  if (root?.nodeName !== 'node' || root.getAttribute('package') !== packageName) return null;
  const frame = rect(root);
  if (!frame) return null;
  const midY = (frame.top + frame.bottom) / 2;
  const lowerEdge = frame.top + (frame.bottom - frame.top) * 0.8;
  const nodes = Array.from(hierarchy.getElementsByTagName('node')).filter(node => node.getAttribute('package') === packageName);
  const tabs = nodes.filter(node => {
    if (node.getAttribute('clickable') !== 'true' || node.getAttribute('enabled') !== 'true' || !named(node, ['我', '我的'])) return false;
    const box = rect(node);
    if (!box || box.top < lowerEdge) return false;
    return Array.from(node.parentNode.childNodes).some(sibling => sibling.nodeName === 'node' &&
      sibling.getAttribute('package') === packageName && named(sibling, ['首页']) && (rect(sibling)?.right ?? Infinity) <= box.left);
  });
  if (tabs.length !== 1) return null;
  const tab = tabs[0];
  if (tab.getAttribute('selected') !== 'true') {
    const box = rect(tab);
    return { tab: { x: Math.floor((box.left + box.right) / 2), y: Math.floor((box.top + box.bottom) / 2) },
      rotation: hierarchy.getAttribute('rotation') };
  }
  if (!nodes.some(node => named(node, profile.editLabels) && (rect(node)?.bottom ?? Infinity) < midY)) return null;
  const ids = nodes.flatMap(node => {
    const box = rect(node);
    if (!box || box.bottom >= midY) return [];
    const handle = labels(node).map(label => label.match(profile.idLabel)?.[1]).find(Boolean);
    return handle ? [{ handle, name: readNickname(node, box) }] : [];
  });
  if (ids.length !== 1) return null;
  return { account: ids[0] };
}

export async function readAppAccount({ adbPath, transportId, platformId, assertCurrent }) {
  const platform = platformOf(platformId);
  const packageName = platform.packageName;
  if (!Object.hasOwn(profiles, platformId) || !packageName) throw fault('UNSUPPORTED', '这个平台还不支持从主页读取');
  const checkScreen = recover => ensureScreenReady({ adbPath, transportId, check: assertCurrent, recover });
  await checkScreen(true);
  try {
    await launchApp({ adbPath, transportId, packageName, assertCurrent, beforeLaunch: () => checkScreen(false) });
  } catch (error) {
    if (error.code === 'NO_ACTIVITY') throw fault('NO_ACTIVITY', `这台手机上无法打开${platform.name}，请确认应用已安装并可打开`);
    throw error;
  }

  const deadline = Date.now() + 24_000;
  let tapped = false;
  while (Date.now() < deadline) {
    assertCurrent();
    const output = await dumpUiHierarchy({ adbPath, transportId, timeoutMs: Math.min(12_000, deadline - Date.now()) }).catch(() => '');
    assertCurrent();
    const page = inspectProfilePage(output, packageName, platformId);
    if (page?.account) return page.account;
    if (page?.tab && !tapped) {
      await checkScreen(false);
      const display = await shellAdb({ adbPath, transportId, args: ['dumpsys', 'window', 'displays'], timeoutMs: 2500 });
      const focused = display.match(/^\s*mCurrentFocus=Window\{[^}\n]*?\su\d+\s+([\w.]+)\//m)?.[1];
      const match = display.match(/^\s*mRotation=(ROTATION_)?(\d+)\b/m);
      const rotation = match && (match[1] ? String(Number(match[2]) / 90) : match[2]);
      if (focused !== packageName || rotation !== page.rotation) throw fault('PROFILE_CHANGED', '手机页面已变化，请重新读取');
      assertCurrent();
      await shellAdb({ adbPath, transportId, args: ['input', 'tap', String(page.tab.x), String(page.tab.y)], timeoutMs: 2500 });
      tapped = true;
      await delay(700);
    } else {
      await delay(250);
    }
  }
  throw fault('PROFILE_UNAVAILABLE', `没有识别到${platform.name}的个人主页账号。请确认已登录、关闭弹窗后重试`);
}
