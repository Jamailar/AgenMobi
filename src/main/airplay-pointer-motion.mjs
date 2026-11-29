// Locate a visible iOS pointer from two equally sized BGRA bitmap samples.
// Coordinates in the result are sample pixels (not normalized HID coordinates).
// `movement` is the relative HID report sent between frames. A failed or
// ambiguous observation returns undefined; callers should move and verify again.
const radius = 6;
const changeThreshold = 13;

function components(mask, width, height) {
  const seen = new Uint8Array(mask.length);
  const result = [];
  for (let start = 0; start < mask.length; start++) {
    if (!mask[start] || seen[start]) continue;
    const queue = [start];
    seen[start] = 1;
    let minX = width, minY = height, maxX = 0, maxY = 0, sx = 0, sy = 0;
    for (let head = 0; head < queue.length; head++) {
      const index = queue[head], x = index % width, y = (index / width) | 0;
      minX = Math.min(minX, x); maxX = Math.max(maxX, x);
      minY = Math.min(minY, y); maxY = Math.max(maxY, y);
      sx += x; sy += y;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const nx = x + dx, ny = y + dy;
        if ((dx || dy) && nx >= 0 && nx < width && ny >= 0 && ny < height) {
          const next = ny * width + nx;
          if (mask[next] && !seen[next]) { seen[next] = 1; queue.push(next); }
        }
      }
    }
    if (queue.length >= 4) result.push({ pixels: queue, count: queue.length, width,
      minX, minY, maxX, maxY, x: sx / queue.length, y: sy / queue.length });
  }
  return result;
}

function near(point, center, distance) {
  return Math.hypot(point.x - center.x, point.y - center.y) <= distance;
}

function compact(component) {
  const w = component.maxX - component.minX + 1;
  const h = component.maxY - component.minY + 1;
  const corners = component.pixels.reduce((n, index) => {
    const x = index % component.width, y = (index / component.width) | 0;
    return n + ((x <= component.minX + 1 || x >= component.maxX - 1) &&
      (y <= component.minY + 1 || y >= component.maxY - 1) ? 1 : 0);
  }, 0);
  return component.count >= 10 && component.count <= 160 &&
    w <= 16 && h <= 16 && Math.min(w, h) / Math.max(w, h) >= 0.5 &&
    component.count / (w * h) >= 0.23 && corners <= 5;
}

function direction(from, to, movement) {
  const dx = to.x - from.x, dy = to.y - from.y;
  const travel = Math.hypot(dx, dy), report = Math.hypot(movement.x, movement.y);
  if (travel < 0.8 || travel > 130 || !report) return false;
  const forward = (dx * movement.x + dy * movement.y) / (travel * report);
  return forward >= 0.78;
}

function clipped(point, width, height) {
  return { x: Math.max(0, Math.min(width - 1, Math.round(point.x))),
    y: Math.max(0, Math.min(height - 1, Math.round(point.y))) };
}

function fit(mask, width, height, component, from, to) {
  const oldOnly = [], newOnly = [];
  const minX = Math.max(0, Math.floor(Math.min(from.x, to.x) - radius - 1));
  const maxX = Math.min(width - 1, Math.ceil(Math.max(from.x, to.x) + radius + 1));
  const minY = Math.max(0, Math.floor(Math.min(from.y, to.y) - radius - 1));
  const maxY = Math.min(height - 1, Math.ceil(Math.max(from.y, to.y) + radius + 1));
  for (let y = minY; y <= maxY; y++) for (let x = minX; x <= maxX; x++) {
    const old = (x - from.x) ** 2 + (y - from.y) ** 2 <= radius ** 2;
    const next = (x - to.x) ** 2 + (y - to.y) ** 2 <= radius ** 2;
    if (old && !next) oldOnly.push(y * width + x);
    if (next && !old) newOnly.push(y * width + x);
  }
  const oldHits = oldOnly.reduce((n, index) => n + mask[index], 0);
  const newHits = newOnly.reduce((n, index) => n + mask[index], 0);
  if (oldHits < 3 || newHits < 3) return undefined;
  const missed = component.pixels.reduce((n, index) => {
    const x = index % width, y = (index / width) | 0;
    const old = (x - from.x) ** 2 + (y - from.y) ** 2 <= (radius + 1) ** 2;
    const next = (x - to.x) ** 2 + (y - to.y) ** 2 <= (radius + 1) ** 2;
    return n + (old || next ? 0 : 1);
  }, 0);
  const hits = oldHits + newHits;
  const expected = oldOnly.length + newOnly.length;
  if (missed > Math.max(5, component.count * 0.22) ||
      hits < Math.max(7, component.count * 0.45, expected * 0.38)) return undefined;
  return hits - missed * 3 - (expected - hits) * 0.45 - Math.abs(oldHits - newHits) * 0.3;
}

/**
 * @param {{width:number,height:number,pixels:Uint8Array}} before
 * @param {{width:number,height:number,pixels:Uint8Array}} after
 * @param {{x:number,y:number}} movement Nonzero relative HID movement.
 * @param {{x:number,y:number}} [previousPoint] Previously verified sample pixel.
 * @returns {{from?:{x:number,y:number},to:{x:number,y:number}}|undefined}
 */
export function locatePointerMovement(before, after, movement, previousPoint) {
  const width = before?.width, height = before?.height;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 24 || height < 24 ||
      after?.width !== width || after?.height !== height ||
      before.pixels?.length !== width * height * 4 || after.pixels?.length !== width * height * 4 ||
      !Number.isFinite(movement?.x) || !Number.isFinite(movement?.y) ||
      !Math.hypot(movement.x, movement.y)) return undefined;
  if (previousPoint && (!Number.isFinite(previousPoint.x) || !Number.isFinite(previousPoint.y) ||
      previousPoint.x < 0 || previousPoint.x >= width || previousPoint.y < 0 || previousPoint.y >= height)) return undefined;

  return locateAtThreshold(before, after, movement, previousPoint, changeThreshold) ??
    locateAtThreshold(before, after, movement, previousPoint, 7);
}

function locateAtThreshold(before, after, movement, previousPoint, threshold) {
  const { width, height } = before;
  const mask = new Uint8Array(width * height);
  let changes = 0;
  for (let i = 0; i < mask.length; i++) {
    const offset = i * 4;
    const delta = Math.max(
      Math.abs(before.pixels[offset] - after.pixels[offset]),
      Math.abs(before.pixels[offset + 1] - after.pixels[offset + 1]),
      Math.abs(before.pixels[offset + 2] - after.pixels[offset + 2]));
    if (delta >= threshold) { mask[i] = 1; changes++; }
  }
  if (changes < 8 || changes > width * height * 0.035) return undefined;
  const all = components(mask, width, height);
  if (!all.length || all.some(c => c.count > 350)) return undefined;
  const spots = all.filter(compact);
  const rounded = point => clipped(point, width, height);

  // Two separated circles identify both ends without prior knowledge.
  const pairs = [];
  for (const old of spots) for (const next of spots) {
    if (old === next || !direction(old, next, movement) || near(old, next, radius * 2)) continue;
    if (previousPoint && !near(previousPoint, old, 5)) continue;
    if (old.count + next.count < 18 || Math.min(old.count, next.count) / Math.max(old.count, next.count) < 0.32) continue;
    pairs.push({ from: rounded(old), to: rounded(next), score: old.count + next.count });
  }
  pairs.sort((a, b) => b.score - a.score);
  if (pairs.length && (!pairs[1] || pairs[0].score > pairs[1].score * 1.35) &&
      all.filter(c => c.count >= 8).length === 2 && changes <= pairs[0].score + 16)
    return { from: pairs[0].from, to: pairs[0].to };
  if (pairs.length) return undefined;

  if (!previousPoint) {
    // Initial frame may have hidden the pointer. The caller must verify by
    // another movement before treating this single circle as a position.
    if (spots.length !== 1 || all.length !== 1) return undefined;
    return { from: undefined, to: rounded(spots[0]) };
  }

  // A pointer over text can split the new disk into irregular pieces, so the
  // compact-circle pairing above may fail. With a verified old position, fit
  // the whole small change mask to two cursor disks instead of requiring both
  // connected components to look circular. Unrelated changes must still fit
  // neither disk and are rejected by fit().
  if (changes <= 260 && all.reduce((n, c) => n + c.count, 0) >= changes - 16 &&
      all.every(c => c.count <= 220)) {
    const combined = { pixels: all.flatMap(c => c.pixels),
      count: all.reduce((n, c) => n + c.count, 0) };
    const anchored = [];
    const visited = new Set();
    for (const c of all) {
      if (c.maxX - c.minX > 35 || c.maxY - c.minY > 35 ||
          near(previousPoint, c, radius + 2)) continue;
      for (let y = Math.max(0, c.minY - 3); y <= Math.min(height - 1, c.maxY + 3); y++) {
        for (let x = Math.max(0, c.minX - 3); x <= Math.min(width - 1, c.maxX + 3); x++) {
          const index = y * width + x;
          if (visited.has(index)) continue;
          visited.add(index);
          const to = { x, y };
          if (!direction(previousPoint, to, movement)) continue;
          const score = fit(mask, width, height, combined, previousPoint, to);
          if (score !== undefined) anchored.push({ to, score });
        }
      }
    }
    anchored.sort((a, b) => b.score - a.score);
    if (anchored.length && !anchored.some(c => c.score >= anchored[0].score - 2 &&
        !near(c.to, anchored[0].to, 2.5))) {
      return { from: rounded(previousPoint), to: anchored[0].to };
    }
  }

  // Overlapping old/new disks form one connected crescent pair. Fit both
  // circles against that local difference, anchored at the verified old point.
  const local = all.filter(c => c.count >= 4 && c.count <= 220 &&
    c.maxX - c.minX <= 35 && c.maxY - c.minY <= 35 &&
    near(previousPoint, { x: Math.max(c.minX, Math.min(previousPoint.x, c.maxX)),
      y: Math.max(c.minY, Math.min(previousPoint.y, c.maxY)) }, radius + 2));
  if (!local.length || all.some(c => !local.includes(c) && c.count >= 10)) return undefined;
  const component = { pixels: local.flatMap(c => c.pixels), count: local.reduce((n, c) => n + c.count, 0),
    minX: Math.min(...local.map(c => c.minX)), minY: Math.min(...local.map(c => c.minY)),
    maxX: Math.max(...local.map(c => c.maxX)), maxY: Math.max(...local.map(c => c.maxY)) };
  if (component.count > 220 || component.maxX - component.minX > 35 || component.maxY - component.minY > 35) return undefined;
  const candidates = [];
  for (let y = Math.max(0, component.minY - radius); y <= Math.min(height - 1, component.maxY + radius); y++) {
    for (let x = Math.max(0, component.minX - radius); x <= Math.min(width - 1, component.maxX + radius); x++) {
      const to = { x, y };
      if (!direction(previousPoint, to, movement)) continue;
      const score = fit(mask, width, height, component, previousPoint, to);
      if (score !== undefined) candidates.push({ to, score });
    }
  }
  candidates.sort((a, b) => b.score - a.score);
  if (!candidates.length) return undefined;
  // A plateau of adjacent pixel fits is normal; separate distant fits are not.
  if (candidates.some(c => c.score >= candidates[0].score - 2 && !near(c.to, candidates[0].to, 2.5))) return undefined;
  return { from: rounded(previousPoint), to: candidates[0].to };
}
