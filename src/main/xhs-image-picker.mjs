import { PNG } from 'pngjs';
import { albumHeader, albumList, albumRows, planXhsVideoAction, XHS_PACKAGE } from './xhs-video-pages.mjs';

const labels = node => [node.text, node.description].map(value => String(value ?? '').trim()).filter(Boolean);
const inside = (inner, outer) => inner.left >= outer.left && inner.right <= outer.right &&
  inner.top >= outer.top && inner.bottom <= outer.bottom;
const single = values => values.length === 1 ? values[0] : null;
const live = (node, view) => {
  const b = node.bounds;
  return b && Object.values(b).every(Number.isFinite) && b.right > b.left && b.bottom > b.top &&
    inside(b, { left: 0, top: 0, right: view.width, bottom: view.height });
};
const tap = (node, label) => ({ kind: 'tap', label, x: Math.floor((node.bounds.left + node.bounds.right) / 2),
  y: Math.floor((node.bounds.top + node.bounds.bottom) / 2) });
const stop = reason => ({ reason });
const albumIssue = '未能核对本次独立相册的完整名称、图片数量或入口。';

function scroll(list, upward, label) {
  const x = Math.floor((list.left + list.right) / 2);
  const y = ratio => Math.floor(list.top + (list.bottom - list.top) * ratio);
  return { kind: 'swipe', x1: x, x2: x, y1: y(upward ? 0.25 : 0.8), y2: y(upward ? 0.8 : 0.25), durationMs: 400, label };
}

// Compare interior color patches of the square center crop. The corner selection badge is excluded.
// A match must be detailed, close to the source AND clearly separated from every other original.
function patches(png, b) {
  const result = [];
  const width = b.right - b.left, height = b.bottom - b.top;
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) {
      if (x >= 5 && y <= 2) continue;
      const rgb = [0, 0, 0];
      for (const dy of [0.25, 0.5, 0.75]) for (const dx of [0.25, 0.5, 0.75]) {
        const row = b.top + Math.floor(height * (0.08 + 0.84 * (y + dy) / 8));
        const col = b.left + Math.floor(width * (0.08 + 0.84 * (x + dx) / 8));
        const offset = 4 * (png.width * row + col);
        for (let c = 0; c < 3; c++) rgb[c] += png.data[offset + c];
      }
      result.push(...rgb.map(v => v / 9));
    }
  }
  return result;
}

export const referenceFromSquarePng = png => patches(png, { left: 0, top: 0, right: png.width, bottom: png.height });

export async function referencePatches(path) {
  const { nativeImage } = await import('electron');
  const source = nativeImage.createFromPath(path);
  if (source.isEmpty()) return null;
  const { width, height } = source.getSize(), size = Math.min(width, height);
  const crop = source.crop({ x: Math.floor((width - size) / 2), y: Math.floor((height - size) / 2), width: size, height: size });
  const png = PNG.sync.read(crop.resize({ width: 144, height: 144 }).toPNG());
  return referenceFromSquarePng(png);
}

function thumbnailIndex(png, bounds, references) {
  if (!png || !references?.length || references.some(value => !value)) return -1;
  const samples = patches(png, bounds);
  const differences = references.map((reference, index) => {
    // Fit only a neutral dimming overlay, never hue changes, offsets or separate RGB gains.
    const norm = reference.reduce((s, v) => s + v * v, 0);
    const gain = norm && samples.reduce((s, v, i) => s + v * reference[i], 0) / norm;
    const texture = reference.reduce((s, v, i) => s + Math.abs(v - reference[i % 3]), 0) / reference.length;
    const error = samples.reduce((s, v, i) => s + Math.abs(v - gain * reference[i]), 0) / reference.length;
    return { index, error, valid: gain >= 0.60 && gain <= 1.06 && texture >= 12 };
  }).sort((a, b) => a.error - b.error);
  const [first, second] = differences;
  return first.valid && first.error <= 6 && (!second || second.error >= first.error + 8) ? first.index : -1;
}

function inspectTiles(frame, media, references) {
  const { shot, observation: view } = frame;
  const nodes = view.nodes.filter(node => live(node, view));
  const tiles = nodes.filter(node => /ImageView$/u.test(node.className ?? '') && node.bounds.top > view.height * 0.13 &&
    node.bounds.bottom < view.height * 0.91 && node.bounds.right - node.bounds.left > view.width * 0.2 &&
    node.bounds.right - node.bounds.left < view.width * 0.52 &&
    Math.abs((node.bounds.right - node.bounds.left) - (node.bounds.bottom - node.bounds.top)) < view.width * 0.025);
  let png;
  if (references) {
    try {
      const decoded = PNG.sync.read(Buffer.from(shot.pngBase64, 'base64'));
      if (decoded.width === view.width && decoded.height === view.height) png = decoded;
    } catch { /* Only exact semantic filenames can match without pixels. */ }
  }
  return tiles.map(tile => {
    const children = nodes.filter(node => inside(node.bounds, tile.bounds));
    const names = new Set(children.flatMap(labels));
    const named = media.items.map((item, index) => names.has(item.filename) ? index : -1).filter(i => i >= 0);
    const index = named.length ? single(named) ?? -1 : thumbnailIndex(png, tile.bounds, references);
    const b = tile.bounds;
    const corner = children.filter(node => node.bounds.left >= b.left + (b.right - b.left) * 0.5 &&
      node.bounds.bottom <= b.top + (b.bottom - b.top) * 0.5 && node.enabled !== false);
    const selector = single(corner.filter(node => node.clickable === true &&
      (/CheckBox$/u.test(node.className ?? '') || labels(node).some(label => /^(?:选择|未选中|选中|已选中|取消选择|\d+)$/u.test(label)) ||
        (!labels(node).length && /FrameLayout$/u.test(node.className ?? '')))));
    const ordinals = new Set(corner.flatMap(labels).filter(v => /^[1-9]\d*$/u.test(v)).map(Number));
    const ordinal = ordinals.size === 1 ? [...ordinals][0] : ordinals.size ? -1 : 0;
    const selected = corner.some(n => n.selected || n.checked || labels(n).includes('取消选择')) || ordinal !== 0;
    return { index, selector, ordinal, selected, bounds: b };
  });
}

export function planXhsImagePicker(frame, media, cursor, references) {
  const view = frame.observation;
  if (view.packageName !== XHS_PACKAGE || !/(?:^|\.)CapaAlbumActivity$/u.test(view.activity)) return stop(albumIssue);
  const nodes = view.nodes.filter(node => live(node, view));
  const rows = albumRows(view), list = albumList(view);
  if (list) {
    if (cursor.folderOpened || cursor.entered || cursor.count || cursor.pending) return stop(albumIssue);
    const matches = rows.filter(row => row.node.text === media.albumName);
    if (matches.length === 1 && matches[0].count === media.items.length) {
      return { action: tap(matches[0].node, '打开本次图片相册'), patch: { folderOpened: true } };
    }
    const key = JSON.stringify(rows.map(r => [r.node.text, r.count, r.node.bounds.top]));
    if (!matches.length && cursor.folderSeen.includes(key)) {
      // A known Huawei build clips the final row above the bottom of its screenshot.
      // Its existing bounded proposal still requires an independent check of THIS set's count.
      const candidate = planXhsVideoAction(view, { expectedMedia: media, albumSearch: { seen: cursor.folderSeen } }).action;
      if (candidate?.requiresVisual === 'album-folder') return { action: candidate, patch: { folderOpened: true } };
    }
    if (matches.length || !rows.length || cursor.folderSeen.includes(key) || cursor.folderSeen.length >= 12) return stop(albumIssue);
    return { action: scroll(list.bounds, false, '查找本次图片相册'), patch: { folderSeen: [...cursor.folderSeen, key] } };
  }
  const header = albumHeader(view);
  if (!header) return stop(albumIssue);
  if (!labels(header).includes(media.albumName) || !cursor.folderOpened) {
    if (cursor.entered || cursor.count || cursor.pending || cursor.folderOpened) return stop(albumIssue);
    const dropdown = single(nodes.filter(n => n.clickable === true && n.enabled !== false && /RelativeLayout$/u.test(n.className ?? '') &&
      inside(header.bounds, n.bounds) && n.bounds.top < view.height * 0.13 &&
      n.bounds.right - n.bounds.left < view.width * 0.6 && n.bounds.bottom - n.bounds.top < view.height * 0.08));
    return dropdown ? { action: tap(dropdown, '切换到本次图片相册') } : stop(albumIssue);
  }
  const nextButtons = nodes.filter(n => n.bounds.top > view.height * 0.75 && labels(n).some(label =>
    /^下一步(?:\s*[（(]\d+[）)])?$/u.test(label)));
  const next = single(nextButtons);
  const emptyPicker = !nextButtons.length && !cursor.count && !cursor.pending &&
    ['照片', '视频', '草稿箱', '关闭'].every(label => nodes.some(n => labels(n).includes(label)));
  if (!next && !emptyPicker) return stop('相册未显示唯一的下一步及选中数量。');
  // The same button can report text 下一步(2) and content-description 下一步.
  const counts = next ? [...new Set(labels(next).filter(v => v.startsWith('下一步')).map(v => v.match(/\d+/u)?.[0])
    .filter(Boolean).map(Number))] : [];
  const displayed = counts.length ? single(counts) : 0;
  const count = cursor.count + (cursor.pending ? 1 : 0);
  if (displayed !== count) return stop('相册已选数量与本次逐张选择记录不同，未进入编辑页。');
  const tiles = inspectTiles(frame, media, references);
  if (!references && tiles.some(t => t.selected && t.index < 0)) return { needReferences: true };
  const visible = tiles.filter(t => t.index >= 0).map(t => t.index);
  if (new Set(visible).size !== visible.length || tiles.some(t => t.selected &&
      (t.index < 0 || t.index >= count || (t.ordinal !== 0 && t.ordinal !== t.index + 1)))) {
    return stop('当前图片的身份或选中顺序有歧义，无法确认该组图片。');
  }
  if (cursor.pending) {
    const previous = single(tiles.filter(t => t.index === cursor.count));
    if (!previous?.selected) return stop('无法回读刚选图片的选中标记，已停止选图。');
  }
  const patch = { entered: true, count, pending: false };
  if (count === media.items.length) {
    if (!next?.clickable || next.enabled === false) return stop('选中的图片已核对，下一步按钮暂不可用。');
    return { action: tap(next, '用已核对顺序进入图文编辑'), patch: { ...patch, forwarded: true } };
  }
  const wanted = single(tiles.filter(t => t.index === count));
  if (wanted) {
    if (!wanted.selector && !wanted.selected && !cursor.multiOpened && !count) {
      const multi = single(nodes.filter(n => n.clickable === true && n.enabled !== false && labels(n).includes('多选') &&
        (n.bounds.top > view.height * 0.75 || n.bounds.bottom < view.height * 0.15)));
      if (multi) return { action: tap(multi, '打开图片多选'), patch: { ...patch, multiOpened: true } };
    }
    if (!wanted.selector || wanted.selected) return stop('无法唯一识别这张图片的未选勾选框，已停止选图。');
    return { action: tap(wanted.selector, '选择第' + (count + 1) + '张图片'), patch: { ...patch, pending: true, gridSeen: [], upward: false } };
  }
  if (!references && tiles.some(t => t.index < 0)) return { needReferences: true };
  const grid = single(nodes.filter(node => /(?:RecyclerView|GridView)$/u.test(node.className ?? '') &&
    node.bounds.right - node.bounds.left >= view.width * 0.85 && node.bounds.bottom - node.bounds.top >= view.height * 0.3));
  const key = JSON.stringify(tiles.map(t => [t.index, t.bounds]));
  const seen = cursor.gridSeen;
  if (!grid || !visible.length || seen.filter(s => s === key).length >= 2 || seen.length >= 12) {
    return stop('无法唯一识别第' + (count + 1) + '张原图，相册文件名和缩略图均不足以确认。');
  }
  const upward = seen.includes(key) || cursor.upward;
  return { action: scroll(grid.bounds, upward, '查找第' + (count + 1) + '张图片'),
    patch: { ...patch, gridSeen: [...seen, key], upward } };
}
