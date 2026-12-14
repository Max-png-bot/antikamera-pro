/* Lens coverage helpers. Production uses buildSinglePassLensTile below: one
   320×320 input is a downscaled overview of the complete visible source area.
   buildLensTiles remains a compatibility/diagnostic fixture for older callers,
   but it is not part of the live schedule. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.AKPLensTiling = api;
})(typeof self !== 'undefined' ? self : globalThis, function () {
  'use strict';
  const DEFAULT_SIZE = 320;
  const DEFAULT_OVERLAP = 0.25;
  const FAST_SCHEDULE_SLOTS = 6;

  function clamp(value, min, max) { return Math.max(min, Math.min(max, value)); }

  function addUnique(out, tile) {
    const key = [tile.kind || 'tile', tile.sx, tile.sy, tile.sw, tile.sh].join(':');
    if (!out.some(item => [item.kind || 'tile', item.sx, item.sy, item.sw, item.sh].join(':') === key)) out.push(tile);
  }

  /*
   * The returned order deliberately alternates overview/detail:
   *   overview, center, overview, left, overview, right
   * At 4–5 completed inferences per second a full schedule is about 1.2–1.5 s,
   * while the overview catches a large centred camera before the detail sweep
   * reaches its neighbouring window.
   */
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

    /* Keep the argument part of the public contract even though the fast
       schedule uses fixed anchor positions rather than a dense sliding stride. */
    const overlapRatio = Math.max(0, Math.min(.75, Number(overlap)));
    const detailShift = Math.max(1, Math.round(side * (1 - overlapRatio)));
    const maxX = Math.max(visibleX, visibleX + visibleW - side);
    const maxY = Math.max(visibleY, visibleY + visibleH - side);
    const centerX = clamp(visibleX + Math.round((visibleW - side) / 2), visibleX, maxX);
    const centerY = clamp(visibleY + Math.round((visibleH - side) / 2), visibleY, maxY);
    const leftX = clamp(visibleX, 0, sw - side);
    const rightX = clamp(maxX, 0, sw - side);
    const centerDetailY = clamp(centerY, 0, sh - side);

    const overview = { sx: visibleX, sy: visibleY, sw: visibleW, sh: visibleH,
      kind: 'overview', zone: 'overview', scaleToModel: true };
    const details = [
      { sx: centerX, sy: centerDetailY, sw: side, sh: side, kind: 'tile', zone: 'center' },
      { sx: leftX, sy: centerDetailY, sw: side, sh: side, kind: 'tile', zone: 'left' },
      { sx: rightX, sy: centerDetailY, sw: side, sh: side, kind: 'tile', zone: 'right' }
    ];
    /* If a narrow visible crop collapses left/centre/right onto one position,
       add the two vertical anchors so coverage still has distinct windows. */
    if (new Set(details.map(tile => tile.sx + ':' + tile.sy)).size < 3) {
      addUnique(details, { sx: centerX, sy: clamp(visibleY, 0, sh - side), sw: side, sh: side, kind: 'tile', zone: 'top' });
      addUnique(details, { sx: centerX, sy: clamp(maxY, 0, sh - side), sw: side, sh: side, kind: 'tile', zone: 'bottom' });
    }

    const ordered = [];
    ordered.push({ ...overview, pass: 0 });
    for (let i = 0; i < Math.min(details.length, FAST_SCHEDULE_SLOTS / 2); i++) {
      addUnique(ordered, details[i]);
      if (i + 1 < Math.min(details.length, FAST_SCHEDULE_SLOTS / 2))
        ordered.push({ ...overview, pass: i + 1 });
    }
    return ordered.map((tile, index) => ({ ...tile, index, total: ordered.length,
      /* Diagnostic only: a dense-grid consumer can still see the approximate
         source stride used to choose detail anchors. */
      detailShift }));
  }

  /* Low-latency production path: one overview inference covers the complete
     visible source crop. Keep buildLensTiles exported for diagnostics and
     regression fixtures, but do not make the user wait for its six-slot sweep. */
  function buildSinglePassLensTile(sourceWidth, sourceHeight, map, size = DEFAULT_SIZE) {
    const sw = Math.floor(Number(sourceWidth) || 0), sh = Math.floor(Number(sourceHeight) || 0);
    const m = map || {};
    if (sw < 1 || sh < 1 || !(Number(m.sw) > 0) || !(Number(m.sh) > 0) ||
        !Number.isFinite(Number(m.sx)) || !Number.isFinite(Number(m.sy))) return [];
    const sx = Math.max(0, Math.min(Math.max(0, sw - 1), Number(m.sx)));
    const sy = Math.max(0, Math.min(Math.max(0, sh - 1), Number(m.sy)));
    const cropW = Math.max(1, Math.min(Number(m.sw), sw - sx));
    const cropH = Math.max(1, Math.min(Number(m.sh), sh - sy));
    return [{sx, sy, sw:cropW, sh:cropH, kind:'overview', zone:'full-frame', scaleToModel:true,
      index:0, total:1, detailShift:Math.max(1, Math.round(Number(size) || DEFAULT_SIZE))}];
  }

  function tileContainsSourcePoint(tile, x, y, margin = 0) {
    return !!tile && Number.isFinite(Number(x)) && Number.isFinite(Number(y)) &&
      x >= tile.sx - margin && y >= tile.sy - margin &&
      x <= tile.sx + tile.sw + margin && y <= tile.sy + tile.sh + margin;
  }

  return { DEFAULT_SIZE, DEFAULT_OVERLAP, FAST_SCHEDULE_SLOTS, buildLensTiles,
    buildSinglePassLensTile, tileContainsSourcePoint };
});
