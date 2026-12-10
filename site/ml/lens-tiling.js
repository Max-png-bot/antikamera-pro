/* Full-room sliding windows for the lens model. The model still receives
   exactly one native 320×320 crop per inference; this helper only chooses
   source-space windows and never changes the model or fusion thresholds. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.AKPLensTiling = api;
})(typeof self !== 'undefined' ? self : globalThis, function () {
  'use strict';
  const DEFAULT_SIZE = 320;
  const DEFAULT_OVERLAP = 0.25;

  function axisPositions(start, span, size, stride) {
    const first = Math.max(0, Math.floor(start));
    const end = Math.max(first, Math.ceil(start + span));
    if (end - first <= size) return [first];
    const last = end - size;
    const out = [];
    for (let p = first; p < last; p += stride) out.push(p);
    if (!out.length || out[out.length - 1] !== last) out.push(last);
    return [...new Set(out)];
  }

  function alternatingRow(xs) {
    const out = [], left = xs.slice(0, Math.ceil(xs.length / 2));
    const right = xs.slice(Math.floor(xs.length / 2)).reverse();
    const count = Math.max(left.length, right.length);
    for (let i = 0; i < count; i++) {
      if (left[i] !== undefined) out.push(left[i]);
      if (right[i] !== undefined && right[i] !== left[i]) out.push(right[i]);
    }
    return out;
  }

  function buildLensTiles(sourceWidth, sourceHeight, map, size = DEFAULT_SIZE, overlap = DEFAULT_OVERLAP) {
    const sw = Math.floor(Number(sourceWidth) || 0), sh = Math.floor(Number(sourceHeight) || 0);
    const side = Math.floor(Number(size) || DEFAULT_SIZE);
    const m = map || {};
    if (sw < side || sh < side || !(Number(m.sw) > 0) || !(Number(m.sh) > 0) ||
        !Number.isFinite(Number(m.sx)) || !Number.isFinite(Number(m.sy))) return [];
    const visibleX = Math.max(0, Math.min(sw - side, Number(m.sx)));
    const visibleY = Math.max(0, Math.min(sh - side, Number(m.sy)));
    const visibleW = Math.min(Number(m.sw), sw - visibleX);
    const visibleH = Math.min(Number(m.sh), sh - visibleY);
    if (visibleW < side || visibleH < side) return [];
    const overlapRatio = Math.max(0, Math.min(.75, Number(overlap)));
    const stride = Math.max(Math.floor(side * .25), Math.round(side * (1 - overlapRatio)));
    const xs = axisPositions(visibleX, visibleW, side, stride);
    const ys = axisPositions(visibleY, visibleH, side, stride);
    const tiles = [];
    /* Each row alternates the left and right halves first. This prevents a
       slow model from spending an entire sweep on the centre before either
       edge of the room has been inspected. */
    for (let yi = 0; yi < ys.length; yi++) {
      for (const x of alternatingRow(xs))
        tiles.push({ sx: x, sy: ys[yi], sw: side, sh: side });
    }
    return tiles.map((tile, index) => ({ ...tile, index, total: tiles.length,
      zone: tile.sx + side / 2 < visibleX + visibleW / 2 ? 'left' : 'right' }));
  }

  function tileContainsSourcePoint(tile, x, y, margin = 0) {
    return !!tile && Number.isFinite(Number(x)) && Number.isFinite(Number(y)) &&
      x >= tile.sx - margin && y >= tile.sy - margin &&
      x <= tile.sx + tile.sw + margin && y <= tile.sy + tile.sh + margin;
  }

  return { DEFAULT_SIZE, DEFAULT_OVERLAP, buildLensTiles, tileContainsSourcePoint };
});
