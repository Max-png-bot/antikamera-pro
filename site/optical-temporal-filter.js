/* Dynamic filter for the continuous-light path. It is deliberately separate
   from the ON/OFF optical detector: blink evidence and ML never depend on this
   filter. A point must be small, newly brighter while the phone is moving,
   and belong to a short 0.2–0.5 s burst. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.AKPAllFrameTemporal = api;
})(typeof self !== 'undefined' ? self : globalThis, function () {
  'use strict';
  const WIDTH = 192, HEIGHT = 144, PIXELS = WIDTH * HEIGHT;
  const MIN_SIDE = 2, MAX_SIDE = 6;
  const MIN_GAIN = 12, MIN_MOTION = 1.5;
  const BURST_MS = 500, COOLDOWN_MS = 180, MATCH_RADIUS = 6;

  function lumaBuffer(pixels) {
    if (!pixels) throw new TypeError('pixels required');
    if (pixels.length === PIXELS) return new Uint8Array(pixels);
    if (pixels.length !== PIXELS * 4) throw new RangeError('expected 192×144 luma or RGBA');
    const out = new Uint8Array(PIXELS);
    for (let i = 0, p = 0; i < PIXELS; i++, p += 4)
      out[i] = Math.round(0.299 * pixels[p] + 0.587 * pixels[p + 1] + 0.114 * pixels[p + 2]);
    return out;
  }

  function samplePeak(buffer, x, y, radius = 1) {
    const cx = Math.round(Number(x)), cy = Math.round(Number(y));
    let peak = 0;
    for (let yy = Math.max(0, cy - radius); yy <= Math.min(HEIGHT - 1, cy + radius); yy++)
      for (let xx = Math.max(0, cx - radius); xx <= Math.min(WIDTH - 1, cx + radius); xx++)
        if (buffer[yy * WIDTH + xx] > peak) peak = buffer[yy * WIDTH + xx];
    return peak;
  }

  function createTemporalFilter() {
    let previous = null, previousAt = 0;
    let events = [];

    function reset() { previous = null; previousAt = 0; events = []; }

    function findEvent(x, y, now) {
      let best = null, bestD2 = MATCH_RADIUS * MATCH_RADIUS + 1;
      for (const event of events) {
        if (now - event.lastGainAt > BURST_MS + COOLDOWN_MS) continue;
        const d2 = (event.x - x) ** 2 + (event.y - y) ** 2;
        if (d2 <= bestD2) { best = event; bestD2 = d2; }
      }
      return best;
    }

    function filter(candidates, pixels, now, motion, enabled = true, diagnostics = null, options = null) {
      const list = Array.isArray(candidates) ? candidates : [];
      const current = lumaBuffer(pixels);
      const time = Number.isFinite(Number(now)) ? Number(now) : Date.now();
      const far = !!(options && options.distanceMode === 'ceiling');
      const minSide = far ? 1 : MIN_SIDE;
      const maxSide = far ? 4 : MAX_SIDE;
      const minGain = far ? 8 : MIN_GAIN;
      const moving = Number(motion) >= MIN_MOTION;
      const diag = diagnostics || {};
      Object.assign(diag, { enabled: !!enabled, far, moving, motion: Number(motion) || 0,
        raw: list.length, kept: 0, rejected: 0, sizeRejected: 0,
        staticRejected: 0, gainRejected: 0, maxGain: 0, minGain, burstMs: BURST_MS });

      if (!enabled) {
        previous = current; previousAt = time; events = [];
        diag.kept = list.length;
        return list;
      }
      if (previous && time - previousAt > 900) events = [];
      const out = [];
      for (const candidate of list) {
        const x = Number(candidate && (candidate.x !== undefined ? candidate.x : candidate.cx));
        const y = Number(candidate && (candidate.y !== undefined ? candidate.y : candidate.cy));
        const w = Math.max(0, Number(candidate && candidate.w) || 0);
        const h = Math.max(0, Number(candidate && candidate.h) || 0);
        const side = Math.max(w, h);
        if (!Number.isFinite(x) || !Number.isFinite(y) || side < minSide || side > maxSide) {
          diag.sizeRejected++; continue;
        }
        if (!previous) { diag.gainRejected++; continue; }
        const currentPeak = samplePeak(current, x, y, 1);
        const previousPeak = samplePeak(previous, x, y, 1);
        const gain = currentPeak - previousPeak;
        if (gain > diag.maxGain) diag.maxGain = gain;
        if (!moving) { diag.staticRejected++; continue; }
        if (gain < minGain) { diag.gainRejected++; continue; }
        let event = findEvent(x, y, time);
        if (event && time - event.startAt > BURST_MS) {
          event.cooldownUntil = event.lastGainAt + COOLDOWN_MS;
          if (time < event.cooldownUntil) { diag.gainRejected++; continue; }
          event = null;
        }
        if (!event) {
          event = { x, y, startAt: time, lastGainAt: time, cooldownUntil: 0, count: 0 };
          events.push(event);
        }
        event.x = x; event.y = y; event.lastGainAt = time; event.count++;
        if (time - event.startAt > BURST_MS) { diag.gainRejected++; continue; }
        out.push({ ...candidate, temporalGain: gain, temporalBurstMs: time - event.startAt });
      }
      events = events.filter(event => time - event.lastGainAt <= BURST_MS + COOLDOWN_MS);
      previous = current; previousAt = time;
      diag.kept = out.length; diag.rejected = list.length - out.length;
      return out;
    }

    return { reset, filter, constants: { WIDTH, HEIGHT, MIN_SIDE, MAX_SIDE,
      MIN_GAIN, MIN_MOTION, BURST_MS, COOLDOWN_MS } };
  }

  return { WIDTH, HEIGHT, MIN_SIDE, MAX_SIDE, MIN_GAIN, MIN_MOTION, BURST_MS,
    COOLDOWN_MS, lumaBuffer, samplePeak, createTemporalFilter };
});
