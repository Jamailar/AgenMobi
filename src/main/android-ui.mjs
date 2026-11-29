import { DOMParser } from '@xmldom/xmldom';
import { createHash } from 'node:crypto';
import { fault } from '../shared/contracts.mjs';
import { dumpUiHierarchy, shellAdb } from './adb.mjs';

const component = /\b([A-Za-z][\w]*(?:\.[\w]+)+)\/([A-Za-z_$][\w.$]*|\.[\w.$]+)\b/;
const boundsPattern = /^\[(\d+),(\d+)\]\[(\d+),(\d+)\]$/;

function foregroundFrom(output, marker) {
  const line = output.split(/\r?\n/).find(value => value.includes(marker));
  const match = line?.match(component);
  return match ? { packageName: match[1], activity: match[2].startsWith('.') ? match[1] + match[2] : match[2] } : null;
}

export function parseUiHierarchy(output, width, height, sourceWidth, sourceHeight) {
  const start = output.indexOf('<hierarchy');
  const end = output.lastIndexOf('</hierarchy>');
  if (start < 0 || end < start) throw fault('SCREEN_UNAVAILABLE', '无法读取 Android 页面结构');
  let document;
  try {
    document = new DOMParser({ onError: () => {} }).parseFromString(
      output.slice(start, end + '</hierarchy>'.length), 'text/xml');
  } catch { throw fault('SCREEN_UNAVAILABLE', 'Android 页面结构无效'); }
  if (document.documentElement?.nodeName !== 'hierarchy' ||
      document.getElementsByTagName('parsererror').length) throw fault('SCREEN_UNAVAILABLE', 'Android 页面结构无效');
  const nodes = [];
  for (const node of Array.from(document.getElementsByTagName('node'))) {
    const match = node.getAttribute('bounds')?.match(boundsPattern);
    if (!match) continue;
    const [left, top, right, bottom] = match.slice(1).map(Number);
    // Some Android builds clip the entire XHS bottom navigation out of the UI tree's
    // window bounds. Keep only its semantic markers for a separate visual check.
    const navMarker = left === 0 && top === 0 && right === 0 && bottom === 0 &&
      node.getAttribute('package') === 'com.xingin.xhs' && node.getAttribute('clickable') === 'true' &&
      /^(首页|我|发布)$/u.test(node.getAttribute('content-desc') ?? '');
    if (!navMarker && (right <= left || bottom <= top)) continue;
    const scaleX = value => Math.max(0, Math.min(width, Math.round(value * width / sourceWidth)));
    const scaleY = value => Math.max(0, Math.min(height, Math.round(value * height / sourceHeight)));
    const bounds = { left: scaleX(left), top: scaleY(top), right: scaleX(right), bottom: scaleY(bottom) };
    if (!navMarker && (bounds.right <= bounds.left || bounds.bottom <= bounds.top)) continue;
    nodes.push({
      text: node.getAttribute('text') ?? '',
      description: node.getAttribute('content-desc') ?? '',
      resourceId: node.getAttribute('resource-id') ?? '',
      className: node.getAttribute('class') ?? '',
      bounds,
      ...(navMarker ? { packageName: 'com.xingin.xhs' } : {}),
      clickable: node.getAttribute('clickable') === 'true',
      enabled: node.getAttribute('enabled') === 'true',
      focused: node.getAttribute('focused') === 'true',
      selected: node.getAttribute('selected') === 'true',
      checked: node.getAttribute('checked') === 'true',
    });
  }
  const rotationIndex = Number(document.documentElement.getAttribute('rotation'));
  const firstPackage = document.getElementsByTagName('node').item(0)?.getAttribute('package') || null;
  return { rotation: Number.isInteger(rotationIndex) && rotationIndex >= 0 && rotationIndex <= 3
    ? rotationIndex * 90 : null, firstPackage, nodes };
}

export async function readAndroidUiTree({ adbPath, transportId, width, height, sourceWidth, sourceHeight,
  rotation, check = () => {}, dump = dumpUiHierarchy, shell = shellAdb }) {
  check();
  let xml;
  try { xml = await dump({ adbPath, transportId, timeoutMs: 12_000 }); }
  catch (error) {
    if (error.code !== 'ADB_TIMEOUT') throw error;
    xml = null;
  }
  check();
  const busy = xml === null || (!xml.includes('<hierarchy') && /could not get idle state/iu.test(xml));
  const parsed = busy ? null : parseUiHierarchy(xml, width, height, sourceWidth, sourceHeight);
  if (parsed && parsed.rotation !== null && parsed.rotation !== rotation) {
    throw fault('SNAPSHOT_STALE', '画面方向已变化，请重新读屏');
  }
  const [windows, activities] = await Promise.all([
    shell({ adbPath, transportId, args: ['dumpsys', 'window', 'displays'], timeoutMs: 3500, maxBytes: 512 * 1024 }),
    shell({ adbPath, transportId, args: ['dumpsys', 'activity', 'activities'], timeoutMs: 3500, maxBytes: 512 * 1024 }),
  ]);
  check();
  // The focused window wins over the resumed activity when a system dialog covers the app.
  const focusLine = windows.split(/\r?\n/).find(value => value.includes('mCurrentFocus=')) || '';
  const focused = foregroundFrom(windows, 'mCurrentFocus=') ||
    ((!parsed || parsed.firstPackage === 'com.android.systemui') && /\b(?:NotificationShade|StatusBar|Keyguard)\b/i.test(focusLine)
      ? { packageName: 'com.android.systemui', activity: focusLine.match(/\b(?:NotificationShade|StatusBar|Keyguard)\b/i)[0] }
      : null);
  const activityLines = activities.split(/\r?\n/);
  const resumedLine = ['topResumedActivity=', 'mResumedActivity:', 'ResumedActivity:', 'mResumedActivity=']
    .map(marker => activityLines.find(line => line.includes(marker) && component.test(line))).find(Boolean) ?? '';
  const resumed = foregroundFrom(resumedLine, 'Activity') || foregroundFrom(activities, 'mLastResumedActivity=');
  const foreground = focused || resumed || foregroundFrom(windows, 'mFocusedApp=');
  if (!foreground) throw fault('SCREEN_UNAVAILABLE', '无法确定当前前台应用');
  const windowToken = focusLine.match(/\bWindow\{([0-9a-f]+)\s+u(\d+)\s/i);
  const activityToken = resumedLine.match(/\bActivityRecord\{([0-9a-f]+)\s+u(\d+)\s/i);
  const windowInstance = focused && resumed && windowToken && activityToken && windowToken[2] === activityToken[2] &&
    (!parsed || focused.packageName === parsed.firstPackage) && focused.activity === resumed.activity &&
    focused.packageName === resumed.packageName
    ? createHash('sha256').update([focused.packageName, focused.activity, windowToken[2], windowToken[1], activityToken[1]].join('|')).digest('hex')
    : undefined;
  return { activity: foreground.activity, packageName: foreground.packageName, width, height, nodes: parsed?.nodes ?? [],
    ...(windowInstance ? { windowInstance } : {}),
    ...(xml === null ? { treeReadError: 'ADB_TIMEOUT' } : {}),
    ...(busy ? { treeUnavailable: true } : {}) };
}
