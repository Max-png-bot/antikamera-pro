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

  /* Legacy diagnostic fixture only. The live pilot does not call this helper:
   * production uses one full-frame crop so a detection never waits for a
   * six-slot overview/detail cycle. */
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

  /* Native square sweep over the visible source area. Center-first ordering
     gives a quick first probe, then overlapping windows cover top/bottom edges
     where webcam and TV lenses commonly sit. */
  function buildLensProbeTiles(sourceWidth, sourceHeight, map, size = DEFAULT_SIZE, overlap = .25) {
    const sw=Math.floor(Number(sourceWidth)||0), sh=Math.floor(Number(sourceHeight)||0), m=map||{};
    if(sw<1||sh<1||!(Number(m.sw)>0)||!(Number(m.sh)>0)||
       !Number.isFinite(Number(m.sx))||!Number.isFinite(Number(m.sy))) return [];
    const x0=Math.max(0,Math.min(sw-1,Math.floor(Number(m.sx))));
    const y0=Math.max(0,Math.min(sh-1,Math.floor(Number(m.sy))));
    const vw=Math.max(1,Math.min(sw-x0,Math.floor(Number(m.sw))));
    const vh=Math.max(1,Math.min(sh-y0,Math.floor(Number(m.sh))));
    const side=Math.min(Math.floor(Number(size)||DEFAULT_SIZE,vw,vh));
    if(side<64) return [];
    const stride=Math.max(1,Math.floor(side*(1-Math.max(0,Math.min(.6,Number(overlap)||.25)))));
    const positions=(start,length)=>{const max=start+length-side,out=[];
      for(let p=start;p<max;p+=stride) out.push(p);
      if(!out.length||out[out.length-1]!==max) out.push(max); return [...new Set(out)];};
    const xs=positions(x0,vw),ys=positions(y0,vh),cx=x0+(vw-side)/2,cy=y0+(vh-side)/2;
    const points=[];
    for(let j=0;j<ys.length;j++) for(let i=0;i<xs.length;i++) points.push({sx:xs[i],sy:ys[j],i,j});
    points.sort((a,b)=>Math.hypot(a.sx-cx,a.sy-cy)-Math.hypot(b.sx-cx,b.sy-cy));
    return points.map((p,index)=>({sx:p.sx,sy:p.sy,sw:side,sh:side,kind:'probe',
      zone:`probe-${p.i}-${p.j}`,scaleToModel:true,probe:true,index,total:points.length}));
  }

  /* Return a clamped native-resolution square around a source-space point.
     normX/normY are relative to the complete camera frame, not the object-fit
     viewfinder. The caller may upscale this square to the model's 320 input,
     while the crop metadata keeps the source association exact. */
  function buildNativeGlintCrop(sourceWidth, sourceHeight, normX, normY, cropSize = 128) {
    const sw = Math.floor(Number(sourceWidth) || 0), sh = Math.floor(Number(sourceHeight) || 0);
    const requested = Math.max(1, Math.floor(Number(cropSize) || 128));
    if (sw < 1 || sh < 1 || !Number.isFinite(Number(normX)) || !Number.isFinite(Number(normY))) return null;
    const w = Math.min(requested, sw), h = Math.min(requested, sh);
    const centerX = Math.round(clamp(Number(normX), 0, 1) * sw);
    const centerY = Math.round(clamp(Number(normY), 0, 1) * sh);
    const sx = Math.max(0, Math.min(sw - w, centerX - Math.floor(w / 2)));
    const sy = Math.max(0, Math.min(sh - h, centerY - Math.floor(h / 2)));
    return {sx, sy, sw:w, sh:h, kind:'glint-focus', zone:'glint-128', scaleToModel:true,
      focus:true, cropSize:requested, normX:sw ? (sx + w / 2) / sw : 0,
      normY:sh ? (sy + h / 2) / sh : 0, index:0, total:1,
      cropRect:{x:sx / sw, y:sy / sh, w:w / sw, h:h / sh}};
  }

  function pickPriorityGlintTarget(glintCandidates, timestamp = Infinity, maxAgeMs = 500) {
    const now = Number(timestamp), age = Math.max(0, Number(maxAgeMs) || 500);
    const fresh = (Array.isArray(glintCandidates) ? glintCandidates : []).filter(item =>
      item && Number.isFinite(Number(item.timestamp)) && Number.isFinite(Number(item.x)) &&
      Number.isFinite(Number(item.y)) && Number.isFinite(Number(item.dog)) &&
      (!Number.isFinite(now) || Number(item.timestamp) <= now) &&
      (!Number.isFinite(now) || now - Number(item.timestamp) <= age));
    fresh.sort((a,b) => (Number(b.dog) + (b.isAngularPulse ? 25 : 0)) -
      (Number(a.dog) + (a.isAngularPulse ? 25 : 0)));
    const kept = [];
    for (const item of fresh) {
      if (kept.some(other => Math.hypot(Number(other.x) - Number(item.x), Number(other.y) - Number(item.y)) < 40)) continue;
      kept.push(item);
    }
    return kept[0] || null;
  }

  /* Pure coordinate helper used by tests and by consumers that draw a crop
     result outside the main overlay. localBox uses normalized 0..1 crop units. */
  function mapCropBoxToScreen(localBox, cropRect) {
    if (!localBox || !cropRect || !['x','y','w','h'].every(k => Number.isFinite(Number(localBox[k]))) ||
        !['x','y','w','h'].every(k => Number.isFinite(Number(cropRect[k])))) return null;
    return {x:Number(cropRect.x) + Number(localBox.x) * Number(cropRect.w),
      y:Number(cropRect.y) + Number(localBox.y) * Number(cropRect.h),
      w:Number(localBox.w) * Number(cropRect.w), h:Number(localBox.h) * Number(cropRect.h)};
  }

  /* Map an absolute source-video box through the same CSS object-fit:cover
     transform used by the preview. This is deliberately source-space: a crop
     box must never be projected as if its local 320×320 coordinates were screen
     coordinates. */
  function sourceBoxToScreen(box, sourceWidth, sourceHeight, viewWidth, viewHeight) {
    const valid = value => Number.isFinite(Number(value));
    if (!box || ![sourceWidth,sourceHeight,viewWidth,viewHeight].every(valid) ||
        !['x1','y1','x2','y2'].every(key => valid(box[key])) ||
        !(sourceWidth > 0) || !(sourceHeight > 0) || !(viewWidth > 0) || !(viewHeight > 0)) return null;
    const scale = Math.max(Number(viewWidth) / Number(sourceWidth), Number(viewHeight) / Number(sourceHeight));
    const offsetX = (Number(viewWidth) - Number(sourceWidth) * scale) / 2;
    const offsetY = (Number(viewHeight) - Number(sourceHeight) * scale) / 2;
    return {x:offsetX + Number(box.x1) * scale, y:offsetY + Number(box.y1) * scale,
      width:(Number(box.x2) - Number(box.x1)) * scale,
      height:(Number(box.y2) - Number(box.y1)) * scale,
      centerX:offsetX + (Number(box.x1) + Number(box.x2)) * 0.5 * scale,
      centerY:offsetY + (Number(box.y1) + Number(box.y2)) * 0.5 * scale};
  }

  function tileContainsSourcePoint(tile, x, y, margin = 0) {
    return !!tile && Number.isFinite(Number(x)) && Number.isFinite(Number(y)) &&
      x >= tile.sx - margin && y >= tile.sy - margin &&
      x <= tile.sx + tile.sw + margin && y <= tile.sy + tile.sh + margin;
  }

  return { DEFAULT_SIZE, DEFAULT_OVERLAP, FAST_SCHEDULE_SLOTS, buildLensTiles,
    buildSinglePassLensTile, buildLensProbeTiles, buildNativeGlintCrop, pickPriorityGlintTarget,
    mapCropBoxToScreen, sourceBoxToScreen, tileContainsSourcePoint };
});
