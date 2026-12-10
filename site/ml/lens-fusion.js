/* Visual-only fusion and tile aggregation. No detector evidence, alerts, or tracking state are changed here. */
(function(root){
  'use strict';

  function sourceBox(box, crop) {
    if (!box || !crop || !['x1','y1','x2','y2'].every(k => Number.isFinite(Number(box[k]))) ||
        !['sx','sy'].every(k => Number.isFinite(Number(crop[k])))) return null;
    return {...box, x1:Number(box.x1) + Number(crop.sx), y1:Number(box.y1) + Number(crop.sy),
      x2:Number(box.x2) + Number(crop.sx), y2:Number(box.y2) + Number(crop.sy)};
  }

  function iou(a, b) {
    if (!a || !b) return 0;
    const x1=Math.max(a.x1,b.x1), y1=Math.max(a.y1,b.y1);
    const x2=Math.min(a.x2,b.x2), y2=Math.min(a.y2,b.y2);
    const inter=Math.max(0,x2-x1)*Math.max(0,y2-y1);
    const areaA=Math.max(0,a.x2-a.x1)*Math.max(0,a.y2-a.y1);
    const areaB=Math.max(0,b.x2-b.x1)*Math.max(0,b.y2-b.y1);
    return inter / Math.max(1e-9, areaA+areaB-inter);
  }

  function sameDetection(a, b, iouThreshold) {
    if (iou(a,b) >= iouThreshold) return true;
    const acx=(a.x1+a.x2)/2, acy=(a.y1+a.y2)/2;
    const bcx=(b.x1+b.x2)/2, bcy=(b.y1+b.y2)/2;
    const aw=Math.max(1,a.x2-a.x1), ah=Math.max(1,a.y2-a.y1);
    const bw=Math.max(1,b.x2-b.x1), bh=Math.max(1,b.y2-b.y1);
    const radius=Math.min(18,Math.max(8,0.5*Math.max(aw,ah,bw,bh)));
    return Math.hypot(acx-bcx,acy-bcy) <= radius;
  }

  function dedupeLensResults(results, options) {
    const opts=options || {}, clusters=[];
    const iouThreshold=Number.isFinite(Number(opts.iouThreshold)) ? Number(opts.iouThreshold) : 0.35;
    const items=(results || []).filter(item => item && item.box &&
      ['x1','y1','x2','y2'].every(k => Number.isFinite(Number(item.box[k]))) &&
      Number.isFinite(Number(item.box.score)))
      .sort((a,b)=>Number(b.box.score)-Number(a.box.score));
    for (const item of items) {
      const hit=clusters.find(c => sameDetection(c.box,item.box,iouThreshold));
      if (hit) {
        hit.members.push(item);
        hit.box={...hit.box,
          x1:Math.min(hit.box.x1,item.box.x1), y1:Math.min(hit.box.y1,item.box.y1),
          x2:Math.max(hit.box.x2,item.box.x2), y2:Math.max(hit.box.y2,item.box.y2),
          score:Math.max(hit.box.score,item.box.score),
          matchedGlint:!!(hit.box.matchedGlint || item.box.matchedGlint)};
      } else clusters.push({box:{...item.box},members:[item]});
    }
    return clusters.map(c => {
      const tiles=[...new Set(c.members.map(m=>m.tileIndex).filter(Number.isFinite))];
      const zones=[...new Set(c.members.map(m=>m.tileZone).filter(Boolean))];
      return {...c.box, confirmations:c.members.length, tileConfirmations:tiles.length,
        multiTile:tiles.length >= 2, tiles, zones,
        latestAt:Math.max(...c.members.map(m=>m.at).filter(Number.isFinite)),
        firstAt:Math.min(...c.members.map(m=>m.at).filter(Number.isFinite))};
    });
  }

  /*
   * Convert one-result-per-tile observations to source-space detections. The
   * caller may keep this window longer than optical fusion; the returned age
   * is diagnostic and the visual overlay can still choose its own freshness.
   */
  function aggregateLensResults(observations, options) {
    const opts=options || {};
    const now=Number.isFinite(Number(opts.now)) ? Number(opts.now) : Infinity;
    const maxAgeMs=Number.isFinite(Number(opts.maxAgeMs)) ? Number(opts.maxAgeMs) : 1500;
    const minScore=Number.isFinite(Number(opts.minScore)) ? Number(opts.minScore) : 0.30;
    const valid=(observations || []).filter(o => o && Number.isFinite(Number(o.at)) &&
      now-o.at >= 0 && now-o.at <= maxAgeMs);
    const raw=[];
    for (const observation of valid) {
      let boxes=Array.isArray(observation.sourceBoxes) ? observation.sourceBoxes : null;
      if (!boxes && Array.isArray(observation.boxes)) boxes=observation.boxes.map(b=>sourceBox(b,observation.crop));
      for (const box of boxes || []) if (box && Number(box.score) >= minScore) raw.push({
        box, at:Number(observation.at), tileIndex:Number.isFinite(Number(observation.tileIndex)) ? Number(observation.tileIndex) : null,
        tileZone:observation.tileZone || '', epoch:observation.epoch, mode:observation.mode, zoom:observation.zoom
      });
    }
    const boxes=dedupeLensResults(raw, opts);
    const tileIndices=[...new Set(valid.map(o=>Number(o.tileIndex)).filter(Number.isFinite))];
    return { boxes, rawCount:raw.length, observationCount:valid.length,
      tileCount:tileIndices.length, tileIndices,
      lastAt:valid.length ? Math.max(...valid.map(o=>Number(o.at))) : null,
      maxAgeMs, minScore };
  }

  function confirmsGlint(track, map, observation, now, epoch, mode, zoom, sw, sh) {
    if (!track || track.level !== 'glint' || track.seen !== true || track.stable !== true ||
        !(track.softMicroGlint === true || track.evidence && track.evidence.A) || !observation || !observation.crop || !Array.isArray(observation.boxes) || !map ||
        observation.epoch !== epoch || observation.mode !== mode || observation.zoom !== zoom ||
        observation.sourceWidth !== sw || observation.sourceHeight !== sh ||
        !Number.isFinite(now) || !Number.isFinite(observation.at) || now-observation.at < 0 || now-observation.at > 300 ||
        !(map.dw>0 && map.dh>0 && map.sw>0 && map.sh>0) ||
        !['sx','sy','dx','dy'].every(k=>Number.isFinite(map[k])) ||
        !Number.isFinite(observation.crop.sx) || !Number.isFinite(observation.crop.sy) || !Number.isFinite(track.x) || !Number.isFinite(track.y)) return false;
    const x=map.sx+(track.x-map.dx+0.5)*map.sw/map.dw-observation.crop.sx;
    const y=map.sy+(track.y-map.dy+0.5)*map.sh/map.dh-observation.crop.sy;
    return observation.boxes.some(b => b.score>=0.35 &&
      x>=b.x1-12 && x<=b.x2+12 && y>=b.y1-12 && y<=b.y2+12);
  }

  root.AKPLensFusion={confirmsGlint,sourceBox,iou,dedupeLensResults,aggregateLensResults};
  if(typeof module!=='undefined' && module.exports) module.exports=root.AKPLensFusion;
})(typeof self!=='undefined'?self:globalThis);
