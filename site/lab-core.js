/* Standalone 192×144 detector lab core. Kept separate from the v150 detector. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.AKPLabDetectorCore = api;
})(typeof self !== 'undefined' ? self : globalThis, function () {
  'use strict';
  const WIDTH = 192, HEIGHT = 144, PIXELS = WIDTH * HEIGHT;
  const CROWD_RADIUS = 50, MAX_TRACK_INPUT = 5, MAX_COMPONENT_SIDE = 8;
  const now = () => (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now());
  const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

  function classifyCoolColor(r, g, b) {
    const min = Math.min(r, g, b), max = Math.max(r, g, b), chroma = max - min;
    if (chroma < 24) return null;
    const warm = r >= g && g >= b && r - b >= 18;
    if (warm) return null;
    if (b >= g + 8 && b >= r + 8) return { hue: 'blue', chroma };
    if (r >= g + 8 && b >= g + 8) return { hue: 'violet', chroma };
    if (g >= r + 8 && g >= b + 4) return { hue: 'green', chroma };
    return null;
  }

  function createDetector() {
    const luma = new Uint8Array(PIXELS);
    const offLuma = new Uint8Array(PIXELS);
    const regionSeen = new Uint32Array(PIXELS);
    const regionQueue = new Int32Array(PIXELS);
    let regionStamp = 0, frameNo = 0, offReady = false, nextTrackId = 1;
    let tracks = new Map(), activeMode = null;

    function reset() {
      offLuma.fill(0); regionSeen.fill(0);
      regionStamp = 0; frameNo = 0; offReady = false; nextTrackId = 1;
      tracks = new Map(); activeMode = null;
    }

    function pixelsView(input) {
      if (input instanceof Uint8Array || input instanceof Uint8ClampedArray) return input;
      if (input instanceof ArrayBuffer || Object.prototype.toString.call(input) === '[object ArrayBuffer]')
        return new Uint8ClampedArray(input);
      if (ArrayBuffer.isView(input))
        return new Uint8ClampedArray(input.buffer, input.byteOffset, input.byteLength);
      throw new TypeError('pixels must be an ArrayBuffer or an 8-bit view');
    }

    function fillLuma(pixels) {
      let total = 0;
      for (let i = 0, p = 0; i < PIXELS; i++, p += 4) {
        const y = Math.round(0.299 * pixels[p] + 0.587 * pixels[p + 1] + 0.114 * pixels[p + 2]);
        luma[i] = y; total += y;
      }
      return total / PIXELS;
    }

    function equalNeighborCount(index) {
      const x = index % WIDTH, y = (index / WIDTH) | 0, value = luma[index];
      let count = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        if (!dx && !dy) continue;
        const xx = x + dx, yy = y + dy;
        if (xx < 0 || xx >= WIDTH || yy < 0 || yy >= HEIGHT) continue;
        if (luma[yy * WIDTH + xx] === value) count++;
      }
      return count;
    }

    function localMaximum(index, fastTieBreak = false) {
      const x = index % WIDTH, y = (index / WIDTH) | 0, value = luma[index];
      const equalCount = fastTieBreak ? 0 : equalNeighborCount(index);
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        if (!dx && !dy) continue;
        const xx = x + dx, yy = y + dy;
        if (xx < 0 || xx >= WIDTH || yy < 0 || yy >= HEIGHT) continue;
        const ni = yy * WIDTH + xx, other = luma[ni];
        if (other > value) return false;
        if (other !== value) continue;
        if (fastTieBreak) {
          if (ni < index) return false;
          continue;
        }
        if (xx < 3 || xx >= WIDTH - 3 || yy < 3 || yy >= HEIGHT - 3) continue;
        const neighborEqualCount = equalNeighborCount(ni);
        if (neighborEqualCount > equalCount || (neighborEqualCount === equalCount && ni < index)) return false;
      }
      return true;
    }

    function offMaximum3x3(index) {
      const x = index % WIDTH, y = (index / WIDTH) | 0;
      let max = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const xx = x + dx, yy = y + dy;
        if (xx < 0 || xx >= WIDTH || yy < 0 || yy >= HEIGHT) continue;
        const value = offLuma[yy * WIDTH + xx];
        if (value > max) max = value;
      }
      return max;
    }

    function ringMean(index) {
      const x = index % WIDTH, y = (index / WIDTH) | 0;
      let sum = 0, count = 0;
      for (let dy = -3; dy <= 3; dy++) for (let dx = -3; dx <= 3; dx++) {
        const d2 = dx * dx + dy * dy;
        if (d2 < 6 || d2 > 12) continue;
        const xx = x + dx, yy = y + dy;
        if (xx < 0 || xx >= WIDTH || yy < 0 || yy >= HEIGHT) continue;
        sum += luma[yy * WIDTH + xx]; count++;
      }
      return count >= 8 ? sum / count : null;
    }

    function componentAt(seed, peak) {
      regionStamp++;
      if (regionStamp === 0) { regionSeen.fill(0); regionStamp = 1; }
      const stamp = regionStamp, threshold = Math.max(1, Math.ceil(peak * 0.75));
      let head = 0, tail = 0, minX = WIDTH, maxX = -1, minY = HEIGHT, maxY = -1;
      regionQueue[tail++] = seed; regionSeen[seed] = stamp;
      while (head < tail) {
        const index = regionQueue[head++], x = index % WIDTH, y = (index / WIDTH) | 0;
        if (x < minX) minX = x; if (x > maxX) maxX = x;
        if (y < minY) minY = y; if (y > maxY) maxY = y;
        if (maxX - minX + 1 > MAX_COMPONENT_SIDE || maxY - minY + 1 > MAX_COMPONENT_SIDE)
          return { tooLarge: true, width: maxX - minX + 1, height: maxY - minY + 1 };
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
          if (!dx && !dy) continue;
          const xx = x + dx, yy = y + dy;
          if (xx < 0 || xx >= WIDTH || yy < 0 || yy >= HEIGHT) continue;
          const ni = yy * WIDTH + xx;
          if (regionSeen[ni] !== stamp && luma[ni] >= threshold) {
            regionSeen[ni] = stamp;
            if (tail >= regionQueue.length) return { tooLarge: true, width: WIDTH, height: HEIGHT };
            regionQueue[tail++] = ni;
          }
        }
      }
      return { tooLarge: false, width: maxX - minX + 1, height: maxY - minY + 1,
        area: tail, minX, maxX, minY, maxY };
    }

    function addCandidate(candidates, buckets, candidate) {
      const bucketSize = 3, bx = Math.floor(candidate.x / bucketSize), by = Math.floor(candidate.y / bucketSize);
      for (let yy = by - 1; yy <= by + 1; yy++) for (let xx = bx - 1; xx <= bx + 1; xx++) {
        const bucket = buckets.get(xx + ',' + yy);
        if (!bucket) continue;
        for (const existing of bucket) {
          const dx = existing.x - candidate.x, dy = existing.y - candidate.y;
          if (dx * dx + dy * dy > 4) continue;
          const replaceGeometry = candidate.contrast > existing.contrast;
          for (const channel of Object.keys(candidate.evidence)) {
            const incoming = candidate.evidence[channel], previous = existing.evidence[channel];
            if (!previous || (Number(incoming.contrast) || 0) > (Number(previous.contrast) || 0))
              existing.evidence[channel] = incoming;
          }
          existing.channels = Object.keys(existing.evidence);
          existing.contrast = Math.max(existing.contrast, candidate.contrast);
          existing.score = Math.max(existing.score, candidate.score);
          if (replaceGeometry) {
            existing.x = candidate.x; existing.y = candidate.y;
            existing.w = candidate.w; existing.h = candidate.h;
            existing.centerY = candidate.centerY; existing.peakY = candidate.peakY;
            existing.ringY = candidate.ringY;
          }
          return;
        }
      }
      candidates.push(candidate);
      const key = bx + ',' + by;
      if (!buckets.has(key)) buckets.set(key, []);
      buckets.get(key).push(candidate);
    }

    function makeCandidate(x, y, peakY, ringY, contrast, component, channel, detail) {
      const evidence = {}; evidence[channel] = detail;
      return { x, y, centerY: peakY, peakY, ringY, contrast,
        w: component.width, h: component.height, area: component.area,
        channels: [channel], evidence, score: contrast + peakY * 0.01 };
    }

    function generateCandidates(pixels, meanBg, input, diagnostics) {
      const candidates = [], buckets = new Map(), fastTieBreak = !!input.reducedChecks;
      const mode = input.mode === 'blink' ? 'blink' : 'cont';
      const phaseOn = mode === 'cont' || !!input.phaseOn;
      if (!phaseOn) return candidates;
      const thresholdA = Math.max(160, meanBg + 70);
      diagnostics.thresholdA = Math.round(thresholdA * 10) / 10;
      const flashDiffReady = mode === 'blink' && !!input.flashAvailable && offReady;

      for (let y = 3; y < HEIGHT - 3; y++) for (let x = 3; x < WIDTH - 3; x++) {
        const index = y * WIDTH + x, value = luma[index];
        if (value < thresholdA || !localMaximum(index, fastTieBreak)) continue;
        diagnostics.rawA++;
        let pulseDelta = null;
        if (flashDiffReady) {
          pulseDelta = value - offMaximum3x3(index);
          if (pulseDelta < 45) { diagnostics.flashRejected++; continue; }
        }
        const component = componentAt(index, value);
        if (component.tooLarge || component.width > MAX_COMPONENT_SIDE || component.height > MAX_COMPONENT_SIDE) {
          diagnostics.sizeRejected++; continue;
        }
        const ringY = ringMean(index);
        if (ringY == null) { diagnostics.ringRejected++; continue; }
        const contrast = value - ringY;
        if (contrast < 40) { diagnostics.contrastRejected++; continue; }
        const detail = { peakY: value, thresholdY: diagnostics.thresholdA,
          pulseDelta, ringY, contrast, width: component.width, height: component.height };
        addCandidate(candidates, buckets,
          makeCandidate(x, y, value, ringY, contrast, component, 'A', detail));
      }

      for (let y = 3; y < HEIGHT - 3; y++) for (let x = 3; x < WIDTH - 3; x++) {
        const index = y * WIDTH + x, value = luma[index];
        if (value < 75 || value > 180 || !localMaximum(index, fastTieBreak)) continue;
        const p = index * 4, color = classifyCoolColor(pixels[p], pixels[p + 1], pixels[p + 2]);
        if (!color) continue;
        diagnostics.rawB++;
        const ringY = ringMean(index);
        if (ringY == null || ringY >= 90) { diagnostics.ringRejected++; continue; }
        const contrast = value - ringY;
        if (contrast < 25) { diagnostics.contrastRejected++; continue; }
        const component = componentAt(index, value);
        if (component.tooLarge || component.width > MAX_COMPONENT_SIDE || component.height > MAX_COMPONENT_SIDE) {
          diagnostics.sizeRejected++; continue;
        }
        const detail = { peakY: value, chroma: color.chroma, hue: color.hue,
          ringY, contrast, width: component.width, height: component.height };
        addCandidate(candidates, buckets,
          makeCandidate(x, y, value, ringY, contrast, component, 'B', detail));
      }
      return candidates;
    }

    function suppressCrowds(candidates, diagnostics) {
      const suppress = new Uint8Array(candidates.length), radius2 = CROWD_RADIUS * CROWD_RADIUS;
      for (let i = 0; i < candidates.length; i++) {
        const near = [];
        for (let j = 0; j < candidates.length; j++) {
          const dx = candidates[i].x - candidates[j].x, dy = candidates[i].y - candidates[j].y;
          if (dx * dx + dy * dy <= radius2) near.push(j);
        }
        if (near.length > 2) for (const j of near) suppress[j] = 1;
      }
      const kept = [];
      for (let i = 0; i < candidates.length; i++) {
        if (suppress[i]) diagnostics.crowdSuppressed++;
        else kept.push(candidates[i]);
      }
      return kept;
    }

    function applyTop5(candidates) {
      return candidates.sort((a, b) => b.contrast - a.contrast || b.score - a.score || a.y - b.y || a.x - b.x)
        .slice(0, MAX_TRACK_INPUT);
    }

    function hasChannel(candidate, channel) { return !!(candidate.evidence && candidate.evidence[channel]); }

    function updateTracks(candidates, input, mode, phaseOn) {
      const reducedChecks = !!input.reducedChecks;
      const gyroShiftX = !reducedChecks && Number.isFinite(input.cameraShiftX) ? input.cameraShiftX : 0;
      const gyroShiftY = !reducedChecks && Number.isFinite(input.cameraShiftY) ? input.cameraShiftY : 0;
      const gyroMagnitude = reducedChecks ? 0 : Number(input.gyroMagnitude) || 0;
      const used = new Set(), updated = new Set(), linked = [];
      const crowd8 = candidates.map((c, i) => candidates.reduce((n, o, j) => {
        const dx = c.x - o.x, dy = c.y - o.y;
        return n + (dx * dx + dy * dy <= 64 ? 1 : 0);
      }, 0));

      for (const candidate of candidates) {
        const sceneX = candidate.x + gyroShiftX, sceneY = candidate.y + gyroShiftY;
        let best = null, bestDistance = 16 * 16;
        for (const track of tracks.values()) {
          if (used.has(track.id)) continue;
          const dx = sceneX - track.sceneX, dy = sceneY - track.sceneY, d2 = dx * dx + dy * dy;
          if (d2 <= bestDistance) { best = track; bestDistance = d2; }
        }
        if (!best) {
          best = { id: nextTrackId++, hits: 0, consecutiveHits: 0, misses: 0, flashCycles: 0, lastPulseCycle: null,
            channelBHits: 0, bChromaSum: 0, bRingSum: 0, angularResponse: 0,
            sceneCount: 0, sceneSumX: 0, sceneSumY: 0, sceneRadius: 0, splitFrames: 0,
            firstFrame: frameNo, lastFrame: frameNo, seen: false };
          tracks.set(best.id, best);
        }
        used.add(best.id); updated.add(best.id);
        best.hits++;
        best.consecutiveHits = best.misses > 0 ? 1 : best.consecutiveHits + 1;
        best.misses = 0; best.lastFrame = frameNo; best.seen = true;
        best.x = candidate.x; best.y = candidate.y; best.w = candidate.w; best.h = candidate.h;
        best.centerY = candidate.centerY; best.ringY = candidate.ringY;
        best.contrast = candidate.contrast; best.channels = candidate.channels.slice();
        best.evidence = candidate.evidence; best.lastCandidate = candidate;
        best.sceneX = sceneX; best.sceneY = sceneY;
        best.sceneCount++; best.sceneSumX += sceneX; best.sceneSumY += sceneY;
        const meanX = best.sceneSumX / best.sceneCount, meanY = best.sceneSumY / best.sceneCount;
        best.sceneRadius = Math.max(best.sceneRadius, Math.hypot(sceneX - meanX, sceneY - meanY));
        best.splitFrames = crowd8[candidates.indexOf(candidate)] > 1 ? best.splitFrames + 1 : Math.max(0, best.splitFrames - 1);
        const a = candidate.evidence.A;
        if (a && mode === 'blink' && phaseOn && a.pulseDelta != null && a.pulseDelta >= 45) {
          const cycle = Number.isFinite(input.cycleId) ? input.cycleId : frameNo;
          if (cycle !== best.lastPulseCycle) { best.flashCycles++; best.lastPulseCycle = cycle; }
        }
        const b = candidate.evidence.B;
        if (b) { best.channelBHits++; best.bChromaSum += b.chroma; best.bRingSum += b.ringY; }
        const chromaValue = b ? b.chroma : 0;
        if (gyroMagnitude >= 1.5 && best.previousFeature !== undefined &&
            (Math.abs(candidate.centerY - best.previousCenterY) >= 12 ||
             Math.abs(chromaValue - best.previousChroma) >= 10)) best.angularResponse++;
        best.priority = Math.min(3, best.angularResponse);
        best.previousFeature = candidate.centerY + chromaValue;
        best.previousCenterY = candidate.centerY; best.previousChroma = chromaValue;
        linked.push({ ...candidate, trackId: best.id });
      }

      for (const [id, track] of tracks) {
        if (updated.has(id)) continue;
        track.seen = false;
        if (mode === 'blink' && !phaseOn) continue;
        track.consecutiveHits = 0;
        track.misses++;
        if (track.misses > 4) tracks.delete(id);
      }

      const output = [];
      for (const track of tracks.values()) {
        const stable3 = track.consecutiveHits >= 3 && track.sceneRadius <= 8 && track.splitFrames < 2;
        const stable5 = track.consecutiveHits >= 5 && track.sceneRadius <= 8 && track.splitFrames < 2;
        const averageChroma = track.channelBHits ? track.bChromaSum / track.channelBHits : 0;
        const averageRing = track.channelBHits ? track.bRingSum / track.channelBHits : 255;
        const haloConfirmed = track.channelBHits >= 3 && averageChroma >= 24 && averageRing < 90;
        const pulseConfirmed = track.flashCycles >= 3;
        const red = stable5 && (pulseConfirmed || haloConfirmed);
        output.push({ id: track.id, x: track.x, y: track.y, w: track.w, h: track.h,
          hits: track.hits, consecutiveHits: track.consecutiveHits, misses: track.misses, sceneRadius: track.sceneRadius,
          splitFrames: track.splitFrames, channels: track.channels || [], evidence: track.evidence || {},
          centerY: track.centerY, ringY: track.ringY, contrast: track.contrast,
          flashCycles: track.flashCycles, channelBHits: track.channelBHits,
          averageChroma, averageRing, haloConfirmed, pulseConfirmed,
          gyroPriority: track.priority || 0, angularResponse: track.angularResponse || 0,
          stable: stable3, stableForRed: stable5,
          level: red ? 'red' : stable3 ? 'orange' : '?', seen: track.seen,
          lastFrame: track.lastFrame });
      }
      output.sort((a, b) => (b.level === 'red') - (a.level === 'red') ||
        b.gyroPriority - a.gyroPriority || b.hits - a.hits || b.contrast - a.contrast);
      return { tracks: output.slice(0, 12), candidates: linked };
    }

    function processFrame(message) {
      const started = now();
      const input = message || {};
      const pixels = pixelsView(input.pixels);
      if (pixels.byteLength !== PIXELS * 4) throw new RangeError('expected a 192×144 RGBA frame');
      const mode = input.mode === 'blink' ? 'blink' : 'cont';
      const phaseOn = mode === 'cont' || !!input.phaseOn;
      if (activeMode !== null && activeMode !== mode) {
        tracks.clear(); offLuma.fill(0); offReady = false;
      }
      activeMode = mode; frameNo++;
      const meanBg = fillLuma(pixels);
      const diagnostics = { frame: frameNo, mode, phaseOn, reducedChecks: !!input.reducedChecks,
        meanBg: Math.round(meanBg * 10) / 10, thresholdA: null, rawA: 0, rawB: 0, sizeRejected: 0, contrastRejected: 0,
        ringRejected: 0, flashRejected: 0, crowdSuppressed: 0, beforeTop5: 0,
        afterTop5: 0, offReady: !!offReady };

      if (mode === 'blink' && !phaseOn) {
        offLuma.set(luma); offReady = true; diagnostics.offReady = true;
        const snapshot = updateTracks([], input, mode, false);
        diagnostics.afterTop5 = 0;
        diagnostics.processMs = Math.round((now() - started) * 100) / 100;
        return { frame: frameNo, candidates: [], tracks: snapshot.tracks, diagnostics };
      }
      if (mode === 'cont') { offLuma.fill(0); offReady = false; }
      const candidates = generateCandidates(pixels, meanBg, { ...input, mode, phaseOn }, diagnostics);
      diagnostics.beforeTop5 = candidates.length;
      const isolated = suppressCrowds(candidates, diagnostics);
      const selected = applyTop5(isolated);
      diagnostics.afterTop5 = selected.length;
      const snapshot = updateTracks(selected, input, mode, phaseOn);
      diagnostics.processMs = Math.round((now() - started) * 100) / 100;
      return { frame: frameNo, candidates: snapshot.candidates, tracks: snapshot.tracks, diagnostics };
    }

    return { processFrame, reset, get width() { return WIDTH; }, get height() { return HEIGHT; } };
  }

  return { WIDTH, HEIGHT, createDetector, classifyCoolColor };
});
