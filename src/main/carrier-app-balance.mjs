import { execFile } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { DOMParser } from '@xmldom/xmldom';
import { captureScreen, dumpUiHierarchy, shellAdb } from './adb.mjs';
import { launchApp } from './jobs.mjs';
import { ensureScreenReady } from './screen.mjs';

export const carrierApps = Object.freeze({
  '10010': 'com.sinovatech.unicom.ui',
  '10086': 'com.greenpoint.android.mc10086.activity',
  '10001': 'com.ct.client',
});

const attr = (node, key) => node?.getAttribute?.(key) ?? '';
const label = node => (attr(node, 'text') || attr(node, 'content-desc')).trim();
const id = node => attr(node, 'resource-id').split('/').at(-1);
const children = node => Array.from(node?.childNodes ?? []).filter(child => child.nodeName === 'node');

function box(node) {
  const match = attr(node, 'bounds').match(/^\[(\d+),(\d+)\]\[(\d+),(\d+)\]$/);
  if (!match) return null;
  const [left, top, right, bottom] = match.slice(1).map(Number);
  return right > left && bottom > top ? { left, top, right, bottom } : null;
}

function matchesPhone(text, expected, knownNumbers) {
  const displayed = text.normalize('NFKC').replace(/\s+/g, '').replace(/[〉>›]$/, '').replace(/^\+86/, '');
  if (displayed === expected) return true;
  const masked = displayed.match(/^(1\d{2})\*{4}(\d{4})$/);
  return Boolean(masked && expected.startsWith(masked[1]) && expected.endsWith(masked[2])
    && !knownNumbers.some(number => number !== expected && number.startsWith(masked[1]) && number.endsWith(masked[2])));
}

function parseAmount(text, requireYuan = false) {
  const normalized = text.normalize('NFKC').replace(/\u2212/g, '-').replace(/\s+/g, '');
  const match = normalized.match(/^([+-]?(?:\d{1,9}|\d{1,3}(?:,\d{3}){1,2})(?:\.\d{1,2})?)(元)?$/);
  return match && (!requireYuan || match[2]) ? Math.round(Number(match[1].replaceAll(',', '')) * 100) : null;
}

function inspectPage(output, packageName) {
  const start = output.indexOf('<hierarchy');
  const end = output.lastIndexOf('</hierarchy>');
  if (start < 0 || end < start) return null;
  try {
    const hierarchy = new DOMParser({ onError() {} })
      .parseFromString(output.slice(start, end + '</hierarchy>'.length), 'text/xml').documentElement;
    const [root] = children(hierarchy);
    if (attr(root, 'package') !== packageName || !box(root)) return null;
    const nodes = Array.from(hierarchy.getElementsByTagName('node'))
      .filter(node => attr(node, 'package') === packageName && box(node));
    return { root, nodes, rotation: attr(hierarchy, 'rotation') };
  } catch { return null; }
}

function readHome(page, carrier, number, knownNumbers) {
  if (!page || carrier === '10001') return null;
  const unicom = carrier === '10010';
  const accounts = page.nodes.filter(node => id(node) === (unicom ? 'home_card_member_num' : 'tv_info_account'));
  if (accounts.length !== 1 || !matchesPhone(label(accounts[0]), number, knownNumbers)) return null;
  const labels = page.nodes.filter(node => id(node) === (unicom ? 'home_header_long_remain_tv' : 'new_code_table_item_title')
    && label(node) === (unicom ? '剩余话费' : '话费余额'));
  if (labels.length !== 1) return null;
  const siblings = page.nodes.filter(node => node.parentNode === labels[0].parentNode);
  if (!unicom && !siblings.some(node => id(node) === 'new_code_table_item_unit' && label(node) === '元')) return null;
  const values = siblings.filter(node => id(node) === (unicom ? 'home_header_long_tv' : 'new_code_table_item_value'));
  return values.length === 1 ? parseAmount(label(values[0]), unicom) : null;
}

export function readCarrierBalanceFromXml(output, carrier, number, knownNumbers = []) {
  return readHome(inspectPage(output, carrierApps[carrier]), carrier, number, knownNumbers);
}

export function readCarrierBalanceFromOcr(lines, carrier, number, knownNumbers = []) {
  if (!Array.isArray(lines) || !['10001', '10010'].includes(carrier)) return null;
  const telecom = carrier === '10001';
  const left = lines.filter(line => typeof line?.text === 'string' && line.x >= 0 && line.x + line.width <= 0.32);
  const accounts = (telecom ? left.filter(line => line.y >= 0.03 && line.y <= 0.12)
    : lines.filter(line => typeof line?.text === 'string' && line.x >= 0.57 && line.y >= 0.16 && line.y <= 0.38))
    .filter(line => /^(?:\+86)?1\d{2}(?:\*{4}|\d{4})\d{4}[〉>›]?$/.test(line.text.replace(/\s+/g, '')));
  const labels = left.filter(line => telecom
    ? line.y > 0.11 && /^(?:[¥￥]\s*)?账户余额$/.test(line.text.trim())
    : line.text.trim() === '剩余话费');
  if (accounts.length !== 1 || labels.length !== 1 || !matchesPhone(accounts[0].text, number, knownNumbers)) return null;
  const [account] = accounts;
  const [heading] = labels;
  if (!telecom && !left.some(line => /^截至\s+\d{4}[/-]\d{1,2}[/-]\d{1,2}/.test(line.text)
      && Math.abs(line.y - account.y) < 0.025 && line.y < heading.y)) return null;
  const values = left.filter(line => {
    const gap = telecom ? heading.y - line.y - line.height : line.y - heading.y - heading.height;
    return line.y > account.y && gap >= -0.005 && gap <= 0.025 && Math.abs(line.x - heading.x) <= 0.055;
  })
    .map(line => parseAmount(line.text, true)).filter(value => value !== null);
  return values.length === 1 ? values[0] : null;
}

function recognize(path, png) {
  return new Promise((resolve, reject) => {
    const child = execFile(path, { timeout: 5000, maxBuffer: 128 * 1024 }, (error, stdout) => {
      if (error) return reject(new Error('Carrier screen recognition failed'));
      try { resolve(JSON.parse(stdout)); }
      catch { reject(new Error('Invalid carrier screen recognition result')); }
    });
    child.stdin.on('error', () => {});
    child.stdin.end(png);
  });
}

function safeNavigation(page, carrier) {
  if (!page) return null;
  if (carrier === '10001') {
    const closes = page.nodes.filter(node => id(node) === 'close' && id(node.parentNode) === 'rlActivity' && label(node) === '关闭');
    return closes.length === 1 && attr(closes[0], 'clickable') === 'true' ? box(closes[0]) : null;
  }
  const frame = box(page.root);
  const home = page.nodes.filter(node => label(node) === '首页' && box(node).top >= frame.top + (frame.bottom - frame.top) * 0.8);
  if (home.length !== 1) return null;
  const [node] = home;
  const parent = node.parentNode;
  if (carrier === '10010' && id(parent) !== 'main_tab_home_layout') return null;
  if (attr(parent, 'package') !== carrierApps[carrier] || attr(parent, 'clickable') !== 'true'
      || attr(parent, 'enabled') !== 'true') return null;
  return box(node);
}

export async function readCarrierAppBalance({ adbPath, transportId, carrier, number, knownNumbers, assertCurrent, ocrPath }) {
  const packageName = carrierApps[carrier];
  if (!packageName) return null;
  const adb = { adbPath, transportId };
  const readDisplay = () => shellAdb({ ...adb, args: ['dumpsys', 'window', 'displays'], timeoutMs: 2500, maxBytes: 256 * 1024 });
  const focused = display => display.match(/^\s*mCurrentFocus=Window\{[^}\n]*?\su\d+\s+([\w.]+)\//m)?.[1];
  const readOcr = async () => {
    if (!ocrPath || focused(await readDisplay()) !== packageName) return null;
    const { png } = await captureScreen({ ...adb, timeoutMs: 5000 });
    const lines = await recognize(ocrPath, png).catch(() => []);
    assertCurrent();
    const amountFen = readCarrierBalanceFromOcr(lines, carrier, number, knownNumbers);
    if (amountFen === null || focused(await readDisplay()) !== packageName) return null;
    return { amountFen, balanceType: carrier === '10001' ? 'account' : 'remaining' };
  };
  assertCurrent();
  await ensureScreenReady({ ...adb, check: assertCurrent });
  if (focused(await readDisplay()) !== packageName) {
    await launchApp({ ...adb, packageName, assertCurrent });
    await delay(700);
  }
  let navigated = false;
  for (let attempt = 0; attempt < 3; attempt++) {
    assertCurrent();
    if (carrier === '10001') {
      const observed = await readOcr();
      if (observed) return observed;
    }
    const output = await dumpUiHierarchy({ ...adb, timeoutMs: 5000 }).catch(() => '');
    assertCurrent();
    const page = inspectPage(output, packageName);
    const amountFen = readHome(page, carrier, number, knownNumbers);
    if (amountFen !== null) return { amountFen, balanceType: 'remaining' };
    if (carrier === '10010') {
      const observed = await readOcr();
      if (observed) return observed;
    }
    const destination = !navigated && safeNavigation(page, carrier);
    if (destination) {
      const display = await readDisplay();
      const match = display.match(/^\s*mRotation=(ROTATION_)?(\d+)\b/m);
      const rotation = match && (match[1] ? String(Number(match[2]) / 90) : match[2]);
      if (focused(display) !== packageName || rotation !== page.rotation) return null;
      assertCurrent();
      const { left, top, right, bottom } = destination;
      await shellAdb({ ...adb, args: ['input', 'tap', String(Math.floor((left + right) / 2)), String(Math.floor((top + bottom) / 2))], timeoutMs: 2500 });
      navigated = true;
    }
    if (attempt < 2) await delay(450);
  }
  return null;
}
