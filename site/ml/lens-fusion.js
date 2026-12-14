/* Visual-only fusion and tile aggregation. No detector evidence, alerts, or tracking state are changed here. */
(function(root){
  'use strict';

  function sourceBox(box, crop) {
    if (!box || !crop || !['x1','y1','x2','y2'].every(k => Number.isFinite(Number(box[k]))) ||
        !['sx','sy'].every(k => Number.isFinite(Number(crop[k])))) return null;
    const scaleX = Number(crop.sw) > 0 ? Number(crop.sw) / 320 : 1;
    const scaleY = Number(crop.sh) > 0 ? Number(crop.sh) / 320 : 1;
    return {...box, x1:Number(box.x1) * scaleX + Number(crop.sx), y1:Number(box.y1) * scaleY + Number(crop.sy),
      x2:Number(box.x2) * scaleX + Number(crop.sx), y2:Number(box.y2) * scaleY + Number(crop.sy)};
  }

  /* Normalize projected ML width back to zoom=1 before applying the 10% screen
     cap. This rejects a full ceiling lamp while not punishing a genuinely tiny
     pinhole that is enlarged by the selected digital zoom. */
  function mlBoxTooWide(box, sourceWidth, sourceHeight, viewWidth, viewHeight, zoom = 1, maxFraction = 0.10) {
    if (!box || !['x1','x2'].every(k => Number.isFinite(Number(box[k]))) ||
        !(sourceWidth > 0) || !(sourceHeight > 0) || !(viewWidth > 0) || !(viewHeight > 0)) return false;
    const scale = Math.max(Number(viewWidth) / Number(sourceWidth), Number(viewHeight) / Number(sourceHeight));
    const projectedWidth = Math.max(0, Number(box.x2) - Number(box.x1)) * scale;
    const normalizedFraction = projectedWidth / Number(viewWidth) /
      Math.max(1, Number(zoom) || 1);
    return normalizedFraction > Number(maxFraction);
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
          matchedGlint:!!(hit.box.matchedGlint || item.box.matchedGlint),
          roiConfirmed:!!(hit.box.roiConfirmed || item.box.roiConfirmed),
          roiMetrics:hit.box.roiMetrics || item.box.roiMetrics || null};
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
    const cropScaleX = Number(observation.crop.sw) > 0 ? 320 / Number(observation.crop.sw) : 1;
    const cropScaleY = Number(observation.crop.sh) > 0 ? 320 / Number(observation.crop.sh) : 1;
    const x=(map.sx+(track.x-map.dx+0.5)*map.sw/map.dw-observation.crop.sx) * cropScaleX;
    const y=(map.sy+(track.y-map.dy+0.5)*map.sh/map.dh-observation.crop.sy) * cropScaleY;
    return observation.boxes.some(b => {
      const score = Number(b && b.score);
      const optical = b.matchedGlint === true || b.tileMatchedGlint === true || b.tileMlMatchedGlint === true ||
        b.roiConfirmed === true;
      return score >= TILE_ML_GLINT_THRESHOLD && (score >= TILE_ML_STANDALONE_THRESHOLD || optical) &&
        x>=b.x1-12 && x<=b.x2+12 && y>=b.y1-12 && y<=b.y2+12;
    });
  }

  /* Fast tile gate. Optical evidence has its own path: when a tile and a
     source-space optical glint overlap, even a modest ML score can confirm the
     candidate. ML-only Blink hits remain review-only and never become a red
     alarm; this is the guard against printed lenses, eyes and buttons. */
  const TILE_ML_STANDALONE_THRESHOLD = 0.72;
  const TILE_ML_GLINT_THRESHOLD = 0.45;
  const TILE_ML_STABLE_THRESHOLD = 0.60;
  const TILE_ML_STABLE_HITS = 2;
  const TILE_ML_MATCH_RADIUS = 48;
  /* Confirmed optical/ROI concurrence is a fast path. Unconfirmed yellow
     evidence gets only a short freshness window; it never waits 1500 ms before
     an independent confirmation can be used. */
  const TILE_ML_HOLD_MS = 400;
  const TILE_ML_CONFIRMED_HOLD_MS = 180;

  function cropTargetPolicy(options) {
    const opts=options || {}, score=Number(opts.mlScore) || 0;
    /* ROI morphology alone cannot satisfy the native-crop red contract. */
    if (opts.overexposedCenter === true)
      return {show:false,confirmed:false,level:'gray',color:'gray',lockMs:0,reason:'crop-overexposed-center'};
    if (opts.staticUnconfirmed === true)
      return {show:false,confirmed:false,level:'gray',color:'gray',lockMs:0,reason:'crop-unconfirmed-static'};
    if (score >= 0.65 && opts.opticalGlintCenter === true)
      return {show:true,confirmed:true,level:'red',color:'red',lockMs:2800,reason:'crop-ml-optical-center'};
    if (opts.angularPulse === true)
      return {show:true,confirmed:false,level:'yellow',color:'yellow',lockMs:0,reason:'crop-angular-pulse'};
    return {show:false,confirmed:false,level:'gray',color:'gray',lockMs:0,reason:'crop-unconfirmed-static'};
  }

  function tileMlDisplayPolicy(box, options) {
    const opts = options || {};
    const score = Number(box && box.score);
    const tiled = opts.tiled !== false;
    const stableHits = Number(opts.stableHits != null ? opts.stableHits : box && box.tileMlStableHits) || 0;
    const matchedGlint = !!(box && (box.matchedGlint || box.tileMatchedGlint || box.tileMlMatchedGlint));
    const roiConfirmed = !!(box && box.roiConfirmed === true);
    const independentConfirmation = matchedGlint || roiConfirmed;
    const requireOptical = opts.requireOptical === true;
    if (!Number.isFinite(score)) return { show: false, reason: 'invalid-score' };

    /* A weak optical return is enough to lower the ML confirmation floor. The
       returned metadata deliberately distinguishes this from ML-only review so
       the UI can reserve red for ML + optical concurrence. */
    if (independentConfirmation && score >= TILE_ML_GLINT_THRESHOLD)
      return { show: true, confirmed: true, level: 'confirmed',
        reason: matchedGlint ? 'ml-optical-glint' : 'ml-roi-halo' };

    if (!tiled) return { show: score >= TILE_ML_GLINT_THRESHOLD,
      confirmed: false, level: 'review',
      reason: score >= TILE_ML_GLINT_THRESHOLD ? 'frame-threshold' : 'below-frame-threshold' };

    /* In «Блик» mode a strong ML-only hit is useful as a yellow instruction,
       not as a red alarm. The lower stable threshold still needs two source-
       space observations, preserving the prior anti-noise gate. */
    if (requireOptical) {
      if (score >= TILE_ML_STANDALONE_THRESHOLD && stableHits >= 1)
        return { show: true, confirmed: false, level: 'review', reason: 'blink-ml-only-review' };
      if (score >= TILE_ML_STABLE_THRESHOLD && stableHits >= TILE_ML_STABLE_HITS)
        return { show: true, confirmed: false, level: 'review', reason: 'blink-ml-stable-review' };
      if (stableHits < TILE_ML_STABLE_HITS) return { show: false, reason: 'blink-needs-optical-or-stability' };
      return { show: false, reason: 'tile-below-confidence' };
    }

    /* Outside Blink, retain the fast one-hit/high-score and two-hit/stable
       policy. A .45 tile by itself is never enough without optical evidence. */
    if (score >= TILE_ML_STANDALONE_THRESHOLD && stableHits >= 1)
      return { show: true, confirmed: false, level: 'review', reason: 'fast-high-confidence-tile' };
    if (score >= TILE_ML_STABLE_THRESHOLD && stableHits >= TILE_ML_STABLE_HITS)
      return { show: true, confirmed: false, level: 'review',
        reason: 'stable-tile-ml' };
    if (stableHits < TILE_ML_STABLE_HITS) return { show: false, reason: 'unstable-tile' };
    return { show: false, reason: 'tile-below-confidence' };
  }

  function sameSourceBox(a, b, radius = TILE_ML_MATCH_RADIUS) {
    if (!a || !b) return false;
    if (iou(a, b) >= 0.08) return true;
    const acx=(Number(a.x1)+Number(a.x2))/2, acy=(Number(a.y1)+Number(a.y2))/2;
    const bcx=(Number(b.x1)+Number(b.x2))/2, bcy=(Number(b.y1)+Number(b.y2))/2;
    const aw=Math.max(1,Number(a.x2)-Number(a.x1)), ah=Math.max(1,Number(a.y2)-Number(a.y1));
    const bw=Math.max(1,Number(b.x2)-Number(b.x1)), bh=Math.max(1,Number(b.y2)-Number(b.y1));
    const allowed=Math.max(radius, 0.75*Math.max(aw,ah,bw,bh));
    return Number.isFinite(acx) && Number.isFinite(acy) && Number.isFinite(bcx) && Number.isFinite(bcy) &&
      Math.hypot(acx-bcx, acy-bcy) <= allowed;
  }

  /* Count observations of the same source-space candidate. A medium-confidence
     candidate needs two observations; a ≥.72 candidate can draw after one.
     The longer hold keeps a qualified mark visible while the hand moves and
     neighbouring overview/detail slots are stitched together. */
  function createTileMlStability(options) {
    const opts = options || {};
    const minScore = Number.isFinite(Number(opts.minScore)) ? Number(opts.minScore) : TILE_ML_GLINT_THRESHOLD;
    const gapMs = Number.isFinite(Number(opts.gapMs)) ? Number(opts.gapMs) : 2600;
    const holdMs = Number.isFinite(Number(opts.holdMs)) ? Number(opts.holdMs) : TILE_ML_HOLD_MS;
    const requiredHits = Number.isFinite(Number(opts.requiredHits)) ? Number(opts.requiredHits) : TILE_ML_STABLE_HITS;
    const matchRadius = Number.isFinite(Number(opts.matchRadius)) ? Number(opts.matchRadius) : TILE_ML_MATCH_RADIUS;
    const glintWindowMs = Number.isFinite(Number(opts.glintWindowMs)) ? Number(opts.glintWindowMs) : gapMs;
    const confirmedHoldMs = Number.isFinite(Number(opts.confirmedHoldMs)) ? Number(opts.confirmedHoldMs) : TILE_ML_CONFIRMED_HOLD_MS;
    let tracks = [], nextId = 1;
    function reset() { tracks = []; nextId = 1; }
    function prune(now) {
      tracks = tracks.filter(t => Number(now) - t.lastAt <= Math.max(gapMs * 1.5, holdMs));
    }
    function decorated(track, now) {
      const recentGlint = Number.isFinite(track.lastGlintAt) && Number(now) - track.lastGlintAt <= glintWindowMs;
      const fastHighConfidence = Number(track.box && track.box.score) >= TILE_ML_STANDALONE_THRESHOLD && track.hits >= 1;
      const recentRoi = Number.isFinite(track.lastRoiAt) && Number(now) - track.lastRoiAt <= glintWindowMs;
      const opticalFusion = (recentGlint || recentRoi) && Number(track.box && track.box.score) >= TILE_ML_GLINT_THRESHOLD;
      return {...track.box, tileMlTrackId: track.id, tileMlStableHits: track.hits,
        tileMlStable: track.hits >= requiredHits || fastHighConfidence || opticalFusion,
        tileMlFast: fastHighConfidence, tileMlOpticalFusion: opticalFusion, tileMlLastAt: track.lastAt,
        tileMlMatchedGlint: recentGlint, tileMlRoiConfirmed: recentRoi, tileConfirmations: track.tiles.size,
        tiles: Array.from(track.tiles)};
    }
    function observe(boxes, now, tileIndex) {
      const timestamp = Number(now);
      const out = [], used = new Set();
      if (!Number.isFinite(timestamp)) return out;
      prune(timestamp);
      for (const box of Array.isArray(boxes) ? boxes : []) {
        if (!box || !Number.isFinite(Number(box.score)) || Number(box.score) < minScore) continue;
        let found = null, foundDistance = Infinity;
        for (const track of tracks) {
          if (used.has(track.id) || !sameSourceBox(track.box, box, matchRadius)) continue;
          const dx=((Number(track.box.x1)+Number(track.box.x2)) - (Number(box.x1)+Number(box.x2))) / 2;
          const dy=((Number(track.box.y1)+Number(track.box.y2)) - (Number(box.y1)+Number(box.y2))) / 2;
          const distance = Math.hypot(dx, dy);
          if (distance < foundDistance) { found = track; foundDistance = distance; }
        }
        if (!found) {
          found = {id:nextId++, box:{...box}, hits:0, lastAt:timestamp,
            lastGlintAt:null, lastRoiAt:null, tiles:new Set()};
          tracks.push(found);
        }
        const gap = timestamp - found.lastAt;
        found.hits = gap >= 0 && gap <= gapMs ? found.hits + 1 : 1;
        found.box = {...found.box, ...box};
        found.lastAt = timestamp;
        if (Number.isFinite(Number(tileIndex))) found.tiles.add(Number(tileIndex));
        if (box.matchedGlint === true || box.tileMatchedGlint === true || box.tileMlMatchedGlint === true)
          found.lastGlintAt = timestamp;
        if (box.roiConfirmed === true) found.lastRoiAt = timestamp;
        used.add(found.id);
        out.push(decorated(found, timestamp));
      }
      return out;
    }
    function active(now) {
      const timestamp = Number(now);
      if (!Number.isFinite(timestamp)) return [];
      prune(timestamp);
      return tracks.filter(track => {
        const score = Number(track.box && track.box.score);
        const fastHighConfidence = score >= TILE_ML_STANDALONE_THRESHOLD;
        const recentGlint = Number.isFinite(track.lastGlintAt) && timestamp - track.lastGlintAt <= glintWindowMs;
        const recentRoi = Number.isFinite(track.lastRoiAt) && timestamp - track.lastRoiAt <= glintWindowMs;
        const opticalFusion = (recentGlint || recentRoi) && score >= TILE_ML_GLINT_THRESHOLD;
        const enoughEvidence = opticalFusion || (fastHighConfidence ? track.hits >= 1 : track.hits >= requiredHits);
        const freshnessHold = opticalFusion ? confirmedHoldMs : holdMs;
        return enoughEvidence && timestamp - track.lastAt <= freshnessHold;
      }).map(track => decorated(track, timestamp));
    }
    function describe(box, now) {
      const timestamp = Number(now);
      prune(timestamp);
      const track = tracks.find(t => sameSourceBox(t.box, box, matchRadius));
      return track ? decorated(track, timestamp) : {tileMlStableHits:0, tileMlStable:false};
    }
    return {reset, observe, active, describe, requiredHits, minScore, gapMs, holdMs,
      confirmedHoldMs, matchRadius};
  }

  root.AKPLensFusion={confirmsGlint,sourceBox,mlBoxTooWide,iou,dedupeLensResults,aggregateLensResults,
    TILE_ML_STANDALONE_THRESHOLD,TILE_ML_GLINT_THRESHOLD,TILE_ML_STABLE_THRESHOLD,TILE_ML_STABLE_HITS,
    TILE_ML_HOLD_MS,TILE_ML_CONFIRMED_HOLD_MS,
    cropTargetPolicy,tileMlDisplayPolicy,createTileMlStability};
  if(typeof module!=='undefined' && module.exports) module.exports=root.AKPLensFusion;
})(typeof self!=='undefined'?self:globalThis);
