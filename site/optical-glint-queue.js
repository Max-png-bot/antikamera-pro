/* Bounded priority queue for the continuous-light optical radar.  It is kept
   independent from the flash ON/OFF temporal filter so a steady torch can feed
   the native ML crop path without waiting for a pulse pair. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.AKPOpticalGlintQueue = api;
})(typeof self !== 'undefined' ? self : globalThis, function () {
  'use strict';

  const RADAR_WIDTH = 256;
  const RADAR_HEIGHT = 192;
  const DEFAULT_DOG_THRESHOLD = 30;
  /* Near radar normally starts at 25–35; dark source-space returns may use
     15, and very-dark laptop frames use the additional 20% sensitivity tier. */
  const MIN_DOG_THRESHOLD = 16;
  const DARK_SURROUND_THRESHOLD = 90;
  const VERY_DARK_SURROUND_THRESHOLD = 80;
  const DARK_MIN_DOG_THRESHOLD = 15;
  const VERY_DARK_MIN_DOG_THRESHOLD = 12;
  const MAX_DOG_THRESHOLD = 35;
  const MAX_AREA = 6;
  const FRESHNESS_MS = 500;
  const NMS_RADIUS = 40;
  const DEFAULT_LIMIT = 12;

  function finite(value) { return Number.isFinite(Number(value)); }
  function clampDog(value) {
    const score = Number(value);
    return finite(score) ? Math.max(MIN_DOG_THRESHOLD, Math.min(MAX_DOG_THRESHOLD, score)) : DEFAULT_DOG_THRESHOLD;
  }
  function priority(item) {
    return Number(item && item.dog) + (item && item.isAngularPulse === true ? 25 : 0);
  }
  function distance(a, b) {
    return Math.hypot(Number(a.x) - Number(b.x), Number(a.y) - Number(b.y));
  }
  function normalizeCandidate(candidate, fallbackTimestamp) {
    if (!candidate || !finite(candidate.x) || !finite(candidate.y) || !finite(candidate.dog)) return null;
    const surroundValue = candidate.surround ?? candidate.meanSurround ?? candidate.baseLuma;
    const hasSurround = finite(surroundValue), surround = hasSurround ? Number(surroundValue) : null;
    const veryDarkPoint = hasSurround && surround < VERY_DARK_SURROUND_THRESHOLD;
    const darkPoint = hasSurround && surround < DARK_SURROUND_THRESHOLD;
    const hasFlashEvidence=candidate.hasFlashEvidence===true && Number(candidate.pulseDelta)>=45;
    const minimumDog = veryDarkPoint ? VERY_DARK_MIN_DOG_THRESHOLD :
      darkPoint ? DARK_MIN_DOG_THRESHOLD : MIN_DOG_THRESHOLD;
    if (Number(candidate.dog) < minimumDog || hasSurround && surround >= 110 && !hasFlashEvidence) return null;
    const timestamp = finite(candidate.timestamp) ? Number(candidate.timestamp) : Number(fallbackTimestamp);
    if (!finite(timestamp)) return null;
    const area = finite(candidate.area) ? Number(candidate.area) : null;
    const allowedArea = finite(candidate.maxArea)
      ? Math.min(MAX_AREA, Math.max(1, Number(candidate.maxArea))) : MAX_AREA;
    const aspect = finite(candidate.aspectRatio) ? Number(candidate.aspectRatio) : null;
    if (area != null && (area < 1 || area > allowedArea)) return null;
    if (aspect != null && (aspect < 0.5 || aspect > 2)) return null;
    return {...candidate, x:Number(candidate.x), y:Number(candidate.y), dog:Number(candidate.dog),
      timestamp, surround, darkPoint, veryDarkPoint, area, maxArea:allowedArea, aspectRatio:aspect, isAngularPulse:candidate.isAngularPulse === true,
      priority:priority(candidate)};
  }

  function selectFreshGlints(candidates, now = Infinity, options = {}) {
    const freshnessMs = finite(options.freshnessMs) ? Math.max(0, Number(options.freshnessMs)) : FRESHNESS_MS;
    const radius = finite(options.nmsRadius) ? Math.max(0, Number(options.nmsRadius)) : NMS_RADIUS;
    const limit = finite(options.limit) ? Math.max(1, Math.floor(Number(options.limit))) : DEFAULT_LIMIT;
    const timestamp = Number(now);
    const fresh = (Array.isArray(candidates) ? candidates : [])
      .map(item => normalizeCandidate(item, timestamp))
      .filter(item => item && (!finite(timestamp) || item.timestamp <= timestamp) &&
        (!finite(timestamp) || timestamp - item.timestamp <= freshnessMs));
    fresh.sort((a, b) => priority(b) - priority(a) || Number(b.timestamp) - Number(a.timestamp));
    const selected = [];
    for (const item of fresh) {
      if (selected.some(other => distance(other, item) < radius)) continue;
      selected.push({...item, priority:priority(item)});
      if (selected.length >= limit) break;
    }
    return selected;
  }

  function createGlintQueue(options = {}) {
    const limit = finite(options.limit) ? Math.max(1, Math.floor(Number(options.limit))) : DEFAULT_LIMIT;
    const freshnessMs = finite(options.freshnessMs) ? Math.max(0, Number(options.freshnessMs)) : FRESHNESS_MS;
    const nmsRadius = finite(options.nmsRadius) ? Math.max(0, Number(options.nmsRadius)) : NMS_RADIUS;
    let entries = [];
    let sequence = 0;

    function clear() { entries = []; }
    function prune(now = Infinity) {
      const timestamp = Number(now);
      entries = entries.filter(item => !finite(timestamp) ||
        (item.timestamp <= timestamp && timestamp - item.timestamp <= freshnessMs));
      return entries.length;
    }
    function enqueue(candidate, timestamp) {
      const item = normalizeCandidate(candidate, timestamp);
      if (!item) return false;
      const now = finite(timestamp) ? Number(timestamp) : item.timestamp;
      prune(now);
      item.sequence = ++sequence;
      /* Refresh a near duplicate rather than letting one bright point consume
         the bounded queue on every 20 FPS radar frame. */
      const duplicate = entries.find(existing => distance(existing, item) < Math.min(12, nmsRadius));
      if (duplicate) {
        Object.assign(duplicate, item, {sequence:item.sequence,
          dog:Math.max(Number(duplicate.dog), Number(item.dog)),
          isAngularPulse:duplicate.isAngularPulse === true || item.isAngularPulse === true});
        duplicate.priority = priority(duplicate);
      } else entries.push(item);
      entries = selectFreshGlints(entries, now, {freshnessMs, nmsRadius, limit});
      return true;
    }
    function enqueueMany(candidates, timestamp) {
      let count = 0;
      for (const candidate of Array.isArray(candidates) ? candidates : []) if (enqueue(candidate, timestamp)) count++;
      return count;
    }
    function snapshot(now = Infinity) {
      prune(now);
      return selectFreshGlints(entries, now, {freshnessMs, nmsRadius, limit});
    }
    function take(now = Infinity) {
      const selected = snapshot(now)[0] || null;
      if (!selected) return null;
      entries = entries.filter(item => item.sequence !== selected.sequence);
      return selected;
    }
    function size(now = Infinity) { return snapshot(now).length; }
    return {clear, prune, enqueue, enqueueMany, snapshot, take, size,
      limit, freshnessMs, nmsRadius};
  }

  return {RADAR_WIDTH, RADAR_HEIGHT, DEFAULT_DOG_THRESHOLD, MIN_DOG_THRESHOLD,
    DARK_SURROUND_THRESHOLD, VERY_DARK_SURROUND_THRESHOLD, DARK_MIN_DOG_THRESHOLD,
    VERY_DARK_MIN_DOG_THRESHOLD, MAX_DOG_THRESHOLD, MAX_AREA, FRESHNESS_MS, NMS_RADIUS, DEFAULT_LIMIT,
    priority, normalizeCandidate, selectFreshGlints, createGlintQueue};
});
