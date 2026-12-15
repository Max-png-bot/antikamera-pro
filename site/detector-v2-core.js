/* Production optical detector: 192×144 tracked channels plus a 256×192
   continuous-torch DoG radar, worker-safe. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.AKPDetectorV2Core = api;
})(typeof self !== 'undefined' ? self : globalThis, function () {
  'use strict';
  const WIDTH = 192, HEIGHT = 144, PIXELS = WIDTH * HEIGHT;
  const DETAIL_WIDTH = 240, DETAIL_HEIGHT = 240, DETAIL_PIXELS = DETAIL_WIDTH * DETAIL_HEIGHT;
  const DETAIL_FLASH_DELTA = 35, DETAIL_MATCH_RADIUS2 = 2, MAX_DETAIL_RESPONSES = 8;
  const MAX_NATIVE_PUPIL_TRACKS = 8, NATIVE_PUPIL_MATCH_RADIUS2 = 36;
  const MIN_NATIVE_PUPIL_SIDE = 15, MAX_NATIVE_PUPIL_SIDE = 90;
  const CROWD_RADIUS = 40, MAX_TRACK_INPUT = 12, MAX_COMPONENT_SIDE = 8;
  // Continuous-light glints may be dim; geometry, ring darkness, contrast and
  // the optical/ML gates remain the safeguards below this default luma floor.
  const CONTINUOUS_GLINT_Y_THRESHOLD = 48;
  /* Overview pupil side bounds are 2–15 pixels at 1×; zoom scales the cap.
     Bright A/B component limits are independent. */
  const PUPIL_SIDE_PER_ZOOM = 15;
  const PUPIL_GLINT_CENTER_FRACTION = 0.5;
  const LOCAL_RING_OFFSETS = [];
  for (let dy = -15; dy <= 15; dy++) for (let dx = -15; dx <= 15; dx++) {
    const d2 = dx * dx + dy * dy;
    if (d2 >= 12 * 12 && d2 <= 15 * 15) LOCAL_RING_OFFSETS.push([dx, dy]);
  }
  const now = () => (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now());
  const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
  const WINDOW_MS = 1200;
  const RED_HOLD_MS = 2800;
  const GLINT_AREA_MAX_GRID = 6;       /* 192×144 overview */
  const GLINT_AREA_MAX_NATIVE = 15;   /* 320×240/native source grid */
  const GLINT_SHARPNESS_MIN = 35;
  const temporalApi = typeof globalThis !== 'undefined' ? globalThis.AKPAllFrameTemporal : null;

  function glintAreaLimit(gridWidth = WIDTH, gridHeight = HEIGHT) {
    if (Number(gridWidth) >= 300 || Number(gridHeight) >= 220) return GLINT_AREA_MAX_NATIVE;
    if (Number(gridWidth) >= 256 || Number(gridHeight) >= 192) return 10;
    return GLINT_AREA_MAX_GRID;
  }

  function validateGlintGeometry(event, gridWidth = WIDTH, gridHeight = HEIGHT) {
    if (!event) return false;
    const area = Number(event.area), sharpness = Number(event.sharpness ?? event.deltaLuma ?? event.contrast);
    const maxArea = Number.isFinite(Number(event.maxArea)) ? Math.max(glintAreaLimit(gridWidth, gridHeight), Number(event.maxArea)) : glintAreaLimit(gridWidth, gridHeight);
    return Number.isFinite(area) && area >= 1 && area <= maxArea &&
      Number.isFinite(sharpness) && sharpness >= GLINT_SHARPNESS_MIN;
  }

  function roiConfirmationFromEvidence(evidence) {
    if (!evidence || Number(evidence.score) < 0.45) return false;
    const core = Number(evidence.coreLuma ?? evidence.lumaCore ?? evidence.Luma_core);
    const edge = Number(evidence.edgeContrast ?? evidence.edgeGradient ?? evidence.boundarySharpness);
    const chroma = Number(evidence.haloChroma ?? evidence.haloChromaMean ?? evidence.chromaMean);
    const colored = evidence.chromaticHalo === true || Number.isFinite(chroma) && chroma >= 14;
    const concentric = evidence.concentricRing === true || evidence.concentricHalo === true;
    return Number.isFinite(core) && core < 65 && Number.isFinite(edge) && edge >= 35 && (colored || concentric);
  }

  /* Spatial center-surround detector for continuous torch. It deliberately has
     no ON/OFF dependency: a compact local peak can enter the optical tracker on
     the first continuous-light frame. The default public result uses normalized
     coordinates; the production tracker requests pixel coordinates. */
  function detectPointGlintsDoG(luma, width = WIDTH, height = HEIGHT, options = {}) {
    const w = Math.floor(Number(width) || 0), h = Math.floor(Number(height) || 0);
    if (!luma || w < 13 || h < 13 || luma.length < w * h) return [];
    const iw = w + 1, integral = new Uint32Array(iw * (h + 1));
    for (let y = 0; y < h; y++) {
      let rowSum = 0;
      for (let x = 0; x < w; x++) {
        rowSum += Number(luma[y * w + x]) || 0;
        integral[(y + 1) * iw + x + 1] = integral[y * iw + x + 1] + rowSum;
      }
    }
    const getSum = (x1, y1, x2, y2) =>
      integral[(y2 + 1) * iw + x2 + 1] - integral[y1 * iw + x2 + 1] -
      integral[(y2 + 1) * iw + x1] + integral[y1 * iw + x1];
    const minDog = Number.isFinite(Number(options.minDog)) ? Number(options.minDog) : 22;
    const minPeak = Number.isFinite(Number(options.minPeak)) ? Number(options.minPeak) : 95;
    /* DoG is a physical point-return gate, not a zoom-scaled object gate.
       Keep the connected component hard-capped at six pixels at every input
       resolution and digital zoom so lamp rings and broad reflections never
       become optical queue candidates. */
    const maxArea = Math.min(6, Math.max(1,
      Number.isFinite(Number(options.maxArea)) ? Number(options.maxArea) : 6));
    const maxSurround = Number.isFinite(Number(options.maxSurround)) ? Number(options.maxSurround) : Infinity;
    const componentRadius = Math.min(15, Math.max(3, Math.ceil(Math.sqrt(maxArea))));
    const componentSide = componentRadius * 2 + 1;
    const previous = Array.isArray(options.previous) ? options.previous : [];
    const motion = Number(options.motion) || 0;
    const normalized = options.normalized !== false;
    const candidates = [];
    for (let y = 6; y < h - 6; y++) for (let x = 6; x < w - 6; x++) {
      const centerVal = Number(luma[y * w + x]) || 0;
      if (centerVal < minPeak) continue;
      let localMax = true;
      for (let dy = -1; dy <= 1 && localMax; dy++) for (let dx = -1; dx <= 1; dx++) {
        if (!dx && !dy) continue;
        const neighbor = Number(luma[(y + dy) * w + x + dx]) || 0;
        /* Deterministically keep the first pixel of a flat peak. This lets a
           saturated 2–3 px pinhole return one compact component instead of
           producing zero candidates or one candidate per tied pixel. */
        if (neighbor > centerVal || neighbor === centerVal &&
            (dy < 0 || dy === 0 && dx < 0)) { localMax = false; break; }
      }
      if (!localMax) continue;
      const sumCenter = getSum(x - 1, y - 1, x + 1, y + 1);
      const meanCenter = sumCenter / 9;
      const sumOuter = getSum(x - 5, y - 5, x + 5, y + 5);
      const meanSurround = (sumOuter - sumCenter) / 112;
      if (meanSurround >= maxSurround) continue;
      const dog = meanCenter - meanSurround;
      /* Dark surrounds are the compact laptop-frame/pupil regime. Allow the
         requested 15-point DoG there for bright compact returns; in the darker
         <80 surround regime lower that dark floor by 20% to catch a weak laptop
         lens. The configured/far-mode threshold remains for mid-tone surfaces,
         and maxSurround still rejects broad bright reflections first. */
      const darkZone = meanSurround < 90;
      /* Preserve the existing low-peak rejection (for example a flat 189-luma
         one-pixel noise point) while lowering only the contrast floor for a
         genuinely bright compact return in a dark surround. */
      const effectiveMinDog = darkZone && centerVal >= 190
        ? (meanSurround < 80 ? Math.min(minDog, 15) * 0.8 : Math.min(minDog, 15))
        : minDog;
      if (dog < effectiveMinDog) continue;
      const halfThreshold = meanSurround + dog * 0.5;
      /* The component window follows the fixed six-pixel gate only; digital
         zoom must not turn a broad lamp highlight into a point return. */
      const visited = new Uint8Array(componentSide * componentSide), queue = new Int16Array(componentSide * componentSide);
      let head = 0, tail = 0, area = 0, sumX = 0, sumY = 0,
        minX = x, maxX = x, minY = y, maxY = y;
      queue[tail++] = componentRadius * componentSide + componentRadius; visited[queue[0]] = 1;
      while (head < tail) {
        const q = queue[head++], qx = q % componentSide - componentRadius,
          qy = (q / componentSide | 0) - componentRadius;
        const px = x + qx, py = y + qy, value = Number(luma[py * w + px]) || 0;
        if (value < halfThreshold) continue;
        area++; sumX += px; sumY += py;
        minX = Math.min(minX, px); maxX = Math.max(maxX, px);
        minY = Math.min(minY, py); maxY = Math.max(maxY, py);
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
          if (!dx && !dy) continue;
          const nx = qx + dx + componentRadius, ny = qy + dy + componentRadius;
          if (nx < 0 || nx >= componentSide || ny < 0 || ny >= componentSide) continue;
          const ni = ny * componentSide + nx;
          if (!visited[ni]) { visited[ni] = 1; queue[tail++] = ni; }
        }
      }
      if (area < 1 || area > maxArea) continue;
      const aspect = (maxX - minX + 1) / Math.max(1, maxY - minY + 1);
      if (aspect < 0.5 || aspect > 2) continue;
      const centerX = sumX / Math.max(1, area), centerY = sumY / Math.max(1, area);
      let bestDistance = Infinity, previousDogMin = Infinity;
      for (const item of previous) {
        const px = Number(item && (item.pixelX ?? item.x)), py = Number(item && (item.pixelY ?? item.y));
        if (!Number.isFinite(px) || !Number.isFinite(py)) continue;
        const distance = Math.hypot(px - centerX, py - centerY);
        if (distance <= 12) {
          bestDistance = Math.min(bestDistance, distance);
          previousDogMin = Math.min(previousDogMin, Number(item.dog) || 0);
        }
      }
      const hasPrevious = Number.isFinite(previousDogMin);
      const deltaDog = hasPrevious ? dog - previousDogMin : 0;
      const screenMoved = Number.isFinite(bestDistance) && bestDistance >= 3;
      const isAngularPulse = deltaDog >= 15 && (motion >= 1.5 || screenMoved);
      candidates.push({
        x: normalized ? centerX / w : centerX, y: normalized ? centerY / h : centerY,
        pixelX: centerX, pixelY: centerY,
        dog, peak: centerVal, surround: meanSurround, area,
        bboxW: maxX - minX + 1, bboxH: maxY - minY + 1, aspectRatio: aspect,
        sharpness: dog, minDog: effectiveMinDog, deltaDog, isAngularPulse, baseLuma: meanSurround
      });
    }
    return candidates;
  }

  function pruneTrackEvidence(track, timestamp) {
    const t = Number(timestamp);
    if (!Number.isFinite(t)) return;
    if (Array.isArray(track.glintEvents))
      track.glintEvents = track.glintEvents.filter(event => t - Number(event.timestamp) >= 0 &&
        t - Number(event.timestamp) <= WINDOW_MS);
    if (Array.isArray(track.mlHistory))
      track.mlHistory = track.mlHistory.filter(event => t - Number(event.timestamp) >= 0 &&
        t - Number(event.timestamp) <= WINDOW_MS);
    if (Array.isArray(track.roiHistory))
      track.roiHistory = track.roiHistory.filter(event => t - Number(event.timestamp) >= 0 &&
        t - Number(event.timestamp) <= WINDOW_MS);
    if (Array.isArray(track.angularSamples))
      track.angularSamples = track.angularSamples.filter(event => t - Number(event.timestamp) >= 0 &&
        t - Number(event.timestamp) <= Math.max(WINDOW_MS, 1600));
    if (Array.isArray(track.mlHistory)) {
      const latestMl = track.mlHistory.length
        ? track.mlHistory.reduce((latest, event) => Number(event.timestamp) >= Number(latest.timestamp) ? event : latest,
          track.mlHistory[0]) : null;
      if (latestMl) track.mlScore = clamp(Number(latestMl.score) || 0, 0, 1);
      if (Number.isFinite(Number(track.mlScoreAt)) && t - Number(track.mlScoreAt) > WINDOW_MS)
        track.mlScore = 0;
    } else if (Number.isFinite(Number(track.mlScoreAt)) && t - Number(track.mlScoreAt) > WINDOW_MS) {
      track.mlScore = 0;
    }
  }

  /* Detect a point that brightened, moved with the phone, and then disappeared
     again. The optional samples array is the fast-loop luma history; keeping it
     separate from glintEvents means a missing/faded frame can prove the fall
     without being counted as a second optical event. */
  function checkAngularRetroReflection(glintEvents, timestamp = now(), samples = glintEvents) {
    const t = Number(timestamp);
    const peaks = (Array.isArray(glintEvents) ? glintEvents : []).filter(event =>
      validateGlintGeometry(event, event && event.gridWidth, event && event.gridHeight));
    const history = Array.isArray(samples) ? samples : peaks;
    for (const event of peaks) {
      const peakAt = Number(event && event.timestamp), peak = Number(event && (event.peakLuma ?? event.intensity));
      if (!Number.isFinite(peakAt) || !Number.isFinite(peak)) continue;
      const before = history.filter(sample => Number(sample.timestamp) < peakAt &&
        peakAt - Number(sample.timestamp) <= WINDOW_MS)
        .sort((a, b) => Number(b.timestamp) - Number(a.timestamp))[0];
      const explicitBase = event.baseLuma != null && Number.isFinite(Number(event.baseLuma))
        ? Number(event.baseLuma) : null;
      const base = explicitBase != null ? explicitBase :
        before && Number.isFinite(Number(before.intensity)) ? Number(before.intensity) : null;
      if (base == null || peak - base < 55) continue;
      const after = history.filter(sample => Number(sample.timestamp) > peakAt &&
        Number(sample.timestamp) - peakAt >= 150 && Number(sample.timestamp) - peakAt <= 800 &&
        Number(sample.intensity) <= peak - 40)
        .sort((a, b) => Number(a.timestamp) - Number(b.timestamp))[0];
      if (!after) continue;
      const angleDelta = Number.isFinite(Number(event.gyroAngleAtPeak)) && Number.isFinite(Number(after.gyroAngle))
        ? (() => { const raw = Math.abs(Number(after.gyroAngle) - Number(event.gyroAngleAtPeak)) % 360; return Math.min(raw, 360 - raw); })() : 0;
      const dx = Number(after.x) - Number(event.x), dy = Number(after.y) - Number(event.y);
      const moved = angleDelta >= 3 || Number.isFinite(dx) && Number.isFinite(dy) && Math.hypot(dx, dy) >= 3;
      if (moved && (!Number.isFinite(t) || t - peakAt <= WINDOW_MS)) return true;
    }
    return false;
  }

  /* Three-state decision layer shared by the optical Worker and tests. Legacy
     optical pupil evidence may be supplied as legacyOpticalRed; it is still an
     optical signal and never permits an ML-only red frame. */
  function evaluateTrackStatus(track, timestamp = now()) {
    if (!track) return 'GRAY';
    const t = Number(timestamp);
    if (!Array.isArray(track.mlHistory) && Number(track.mlScore) > 0 &&
        !Number.isFinite(Number(track.mlScoreAt))) track.mlScoreAt = t;
    if (track.roiConfirmed === true && !Number.isFinite(Number(track.roiConfirmedAt))) track.roiConfirmedAt = t;
    pruneTrackEvidence(track, t);
    if (Array.isArray(track.glintEvents)) track.glintEvents = track.glintEvents.filter(event =>
      validateGlintGeometry(event, event && event.gridWidth, event && event.gridHeight));
    const hasGlint = Array.isArray(track.glintEvents) && track.glintEvents.length > 0;
    const hasAngularFlash = checkAngularRetroReflection(track.glintEvents, t, track.angularSamples);
    const directRoi = track.roiConfirmed === true &&
      (!Number.isFinite(Number(track.roiConfirmedAt)) || t - Number(track.roiConfirmedAt) <= WINDOW_MS);
    const roiConfirmed = directRoi || Array.isArray(track.roiHistory) &&
      track.roiHistory.some(event => event.confirmed === true);
    const ml = Number(track.mlScore) || 0;
    track.hasAngularFlash = hasAngularFlash;
    track.roiConfirmed = roiConfirmed;
    const ruleR1 = ml >= 0.45 && hasGlint;
    const ruleR2 = ml >= 0.45 && roiConfirmed;
    const ruleR3 = hasAngularFlash || track.legacyOpticalRed === true;
    if (ruleR1 || ruleR2 || ruleR3) {
      /* Extend a lock only on new evidence. Re-evaluating the same event on
         every 20-FPS optical frame must not turn a 2.8 s hold into an
         unbounded hold. */
      const latestGlint = hasGlint ? Math.max(...track.glintEvents.map(event => Number(event.timestamp) || 0)) : -Infinity;
      const latestMl = Array.isArray(track.mlHistory) && track.mlHistory.length
        ? Math.max(...track.mlHistory.map(event => Number(event.timestamp) || 0)) : -Infinity;
      const latestRoi = Array.isArray(track.roiHistory) && track.roiHistory.length
        ? Math.max(...track.roiHistory.map(event => Number(event.timestamp) || 0)) :
          Number.isFinite(Number(track.roiConfirmedAt)) ? Number(track.roiConfirmedAt) : -Infinity;
      const angularToken = hasAngularFlash ? latestGlint : -Infinity;
      const token = ruleR3 && !ruleR1 && !ruleR2 ? angularToken : Math.max(
        ruleR1 ? latestGlint : -Infinity, ruleR2 ? latestRoi : -Infinity, latestMl);
      const freshConfirmation = track.lastRedConfirmationToken == null ||
        token > Number(track.lastRedConfirmationToken);
      if (freshConfirmation) {
        track.redLockedUntil = t + RED_HOLD_MS;
        track.lastRedConfirmationToken = token;
        track.status = 'RED';
        track.reason = ruleR1 ? 'ML+BLINK' : ruleR2 ? 'ML+HALO' : 'PINHOLE_FLASH';
        track.hint = '';
        return track.status;
      }
      if (Number(track.redLockedUntil) > t) {
        track.status = 'RED';
        return track.status;
      }
      /* The rule is now stale and its lock has expired; continue through the
         yellow/gray rules below instead of resurrecting an old RED. */
    }
    if (track.status === 'RED' && Number(track.redLockedUntil) > t) return 'RED';
    const ruleY1 = ml >= 0.65 && !hasGlint && !roiConfirmed;
    const ruleY2 = ml < 0.45 && hasGlint;
    if (ruleY1 || ruleY2) {
      track.status = 'YELLOW';
      track.reason = ruleY1 ? 'ML_ONLY_REVIEW' : 'GLINT_NO_ANGULAR_CYCLE';
      track.hint = ruleY1 ? 'SWEEP_PHONE' : 'HOLD_AND_SWEEP';
      return track.status;
    }
    track.status = 'GRAY';
    track.reason = '';
    track.hint = '';
    return track.status;
  }

  function passesChannelCPupilContrast(coreY, ringY, nearContinuous = false, far = false) {
    const epsilon = 1e-9;  /* preserve inclusive thresholds across fractional luma averages */
    return Number.isFinite(coreY) && Number.isFinite(ringY) &&
      ringY - coreY >= (ringY < 50 ? 12 : far ? 20 : nearContinuous ? 10 : 15) - epsilon &&
      (ringY < 50 || far || ringY + epsilon >= coreY * (nearContinuous ? 1.5 : 2.2));
  }

  function passesChannelCPupilOrangeContrast(coreY, ringY, darkScene = false) {
    return Number.isFinite(coreY) && Number.isFinite(ringY) &&
      coreY <= 45 + 1e-9 && ringY - coreY >= (darkScene ? 12 : 25) - 1e-9;
  }

  function maxPupilComponentSide(zoom) {
    const factor = Number.isFinite(Number(zoom)) && Number(zoom) > 0 ? Number(zoom) : 1;
    return Math.max(1, Math.min(Math.max(WIDTH, HEIGHT),
      Math.max(factor > 1 ? 35 : 0, Math.round(PUPIL_SIDE_PER_ZOOM * factor))));
  }

  function octantFor(dx, dy) {
    const ax = Math.abs(dx), ay = Math.abs(dy), tan22_5 = 0.41421356237309503;
    if (ay <= ax * tan22_5) return dx >= 0 ? 0 : 4;
    if (ax <= ay * tan22_5) return dy >= 0 ? 2 : 6;
    if (dx >= 0) return dy >= 0 ? 1 : 7;
    return dy >= 0 ? 3 : 5;
  }

  function classifyCoolColor(r, g, b) {
    const min = Math.min(r, g, b), max = Math.max(r, g, b), chroma = max - min;
    if (chroma < 14) return null;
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
    const darkProcessed = new Uint8Array(PIXELS);
    const detailLuma = new Uint8Array(DETAIL_PIXELS);
    const detailOffLuma = new Uint8Array(DETAIL_PIXELS);
    const nativePupilSeen = new Uint32Array(DETAIL_PIXELS);
    const nativePupilQueue = new Int32Array(DETAIL_PIXELS);
    const nativePupilProcessed = new Uint8Array(DETAIL_PIXELS);
    const nativeGlintSeen = new Uint32Array(DETAIL_PIXELS);
    const nativeGlintQueue = new Int32Array(DETAIL_PIXELS);
    const nativeGlintMask = new Uint8Array(DETAIL_PIXELS);
    let regionStamp = 0, frameNo = 0, offReady = false, nextTrackId = 1;
    let tracks = new Map(), activeMode = null, doGHistory = [], radarDoGHistory = [];
    let detailOffReady = false, detailLastCycleId = null, nextDetailTrackId = 1;
    let detailPointTracks = new Map(), detailResponseSnapshot = [];
    let nativePupilStamp = 0, nativePupilFrameNo = 0, nextNativePupilTrackId = 1, nativeGlintStamp = 0;
    let nativePupilTrackState = new Map(), nativePupilSnapshot = [];
    const MICRO_SIDE = 320, microLuma = new Uint8Array(320 * 320);
    let microTracks = [], nextMicroId = 1, softMicroTracks = [], nextSoftId = 1;
    const temporalFilter = temporalApi && typeof temporalApi.createTemporalFilter === 'function'
      ? temporalApi.createTemporalFilter() : null;
    let offCycleId = null, offFrameTimestamp = null;

    function resetNativePupilState() {
      if (nativePupilStamp || nativePupilFrameNo || nativePupilTrackState.size) {
        nativePupilSeen.fill(0); nativePupilProcessed.fill(0);
      }
      nativePupilStamp = 0; nativePupilFrameNo = 0; nextNativePupilTrackId = 1; nativeGlintStamp = 0;
      nativeGlintSeen.fill(0); nativeGlintMask.fill(0);
      nativePupilTrackState = new Map(); nativePupilSnapshot = [];
    }

    function resetDetailOpticalState() {
      detailOffReady = false; detailLastCycleId = null; nextDetailTrackId = 1;
      detailPointTracks = new Map(); detailResponseSnapshot = [];
    }

    function resetDetailState() {
      if (detailOffReady || detailLastCycleId !== null || detailPointTracks.size || detailResponseSnapshot.length)
        resetDetailOpticalState();
      if (nativePupilStamp || nativePupilFrameNo || nativePupilTrackState.size) resetNativePupilState();
    }

    function reset() {
      offLuma.fill(0); regionSeen.fill(0); darkProcessed.fill(0);
      regionStamp = 0; frameNo = 0; offReady = false; nextTrackId = 1;
      offCycleId = null; offFrameTimestamp = null;
      tracks = new Map(); activeMode = null; doGHistory = []; radarDoGHistory = [];
      microTracks = []; nextMicroId = 1; softMicroTracks = []; nextSoftId = 1;
      if (temporalFilter) temporalFilter.reset();
      resetDetailState();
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

    function localLumaMean(x, y) {
      let sum = 0, count = 0;
      for (const [dx, dy] of LOCAL_RING_OFFSETS) {
        const xx = x + dx, yy = y + dy;
        if (xx < 0 || xx >= WIDTH || yy < 0 || yy >= HEIGHT) continue;
        sum += luma[yy * WIDTH + xx]; count++;
      }
      return count ? sum / count : 0;
    }

    function insideDetectionBounds(x, y, bounds) {
      if (!bounds) return true;
      return Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(bounds.minX) &&
        Number.isFinite(bounds.maxX) && Number.isFinite(bounds.minY) && Number.isFinite(bounds.maxY) &&
        x >= bounds.minX && x <= bounds.maxX && y >= bounds.minY && y <= bounds.maxY;
    }
    function nativeInsideDetectionBounds(x, y, input) {
      if (!input.detectionBounds) return true;
      const map = input.detailGridTransform;
      if (!map || !Number.isFinite(map.originX) || !Number.isFinite(map.originY) ||
          !(map.scaleX > 0) || !(map.scaleY > 0)) return false;
      return insideDetectionBounds(map.originX + x * map.scaleX, map.originY + y * map.scaleY, input.detectionBounds);
    }

    function fillDetailLuma(pixels) {
      let potentialSurroundPixels = 0, pixelsAbovePupil = 0, sumY = 0, opaquePixels = 0;
      for (let i = 0, p = 0; i < DETAIL_PIXELS; i++, p += 4) {
        if (pixels[p + 3] === 0) { detailLuma[i] = 255; continue; }
        opaquePixels++;
        const value = Math.round(0.299 * pixels[p] + 0.587 * pixels[p + 1] + 0.114 * pixels[p + 2]);
        detailLuma[i] = value; sumY += value;
        if (value >= 25) potentialSurroundPixels++;
        if (value > 45) pixelsAbovePupil++;
      }
      return { potentialSurroundPixels, pixelsAbovePupil, opaquePixels,
        meanY: opaquePixels ? sumY / opaquePixels : 0 };
    }

    function isNativeGlintPixel(pixels, index, darkScene) {
      const p = index * 4, r = pixels[p], g = pixels[p + 1], b = pixels[p + 2];
      const min = Math.min(r, g, b), max = Math.max(r, g, b), chroma = max - min;
      return (detailLuma[index] >= (darkScene ? 90 : 175) && chroma <= 58) || (max >= 145 && chroma >= 36);
    }

    function prepareNativeGlintMask(pixels, diagnostics, darkScene) {
      nativeGlintMask.fill(0);
      nativeGlintStamp = (nativeGlintStamp + 1) >>> 0;
      if (nativeGlintStamp === 0) { nativeGlintSeen.fill(0); nativeGlintStamp = 1; }
      const stamp = nativeGlintStamp;
      let spotCount = 0;
      for (let index = 0; index < DETAIL_PIXELS; index++) {
        if (nativeGlintSeen[index] === stamp || !isNativeGlintPixel(pixels, index, darkScene)) continue;
        let head = 0, tail = 0, minX = DETAIL_WIDTH, maxX = -1, minY = DETAIL_HEIGHT, maxY = -1;
        nativeGlintQueue[tail++] = index; nativeGlintSeen[index] = stamp;
        while (head < tail) {
          const current = nativeGlintQueue[head++], x = current % DETAIL_WIDTH,
            y = (current / DETAIL_WIDTH) | 0;
          if (x < minX) minX = x; if (x > maxX) maxX = x;
          if (y < minY) minY = y; if (y > maxY) maxY = y;
          for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
            if (!dx && !dy) continue;
            const xx = x + dx, yy = y + dy;
            if (xx < 0 || xx >= DETAIL_WIDTH || yy < 0 || yy >= DETAIL_HEIGHT) continue;
            const next = yy * DETAIL_WIDTH + xx;
            if (nativeGlintSeen[next] !== stamp && isNativeGlintPixel(pixels, next, darkScene)) {
              nativeGlintSeen[next] = stamp;
              nativeGlintQueue[tail++] = next;
            }
          }
        }
        const width = maxX - minX + 1, height = maxY - minY + 1;
        const compact = tail >= 1 && tail <= 25 && width <= 5 && height <= 5 &&
          tail / (width * height) >= 0.25 && width / height >= 0.4 && width / height <= 2.5;
        if (!compact) continue;
        spotCount++;
        for (let i = 0; i < tail; i++) nativeGlintMask[nativeGlintQueue[i]] = 1;
      }
      diagnostics.detailInnerGlintSpots = spotCount;
    }

    function nativePupilComponentAt(seed, maxSide) {
      nativePupilStamp = (nativePupilStamp + 1) >>> 0;
      if (nativePupilStamp === 0) { nativePupilSeen.fill(0); nativePupilStamp = 1; }
      const stamp = nativePupilStamp;
      let head = 0, tail = 0, minX = DETAIL_WIDTH, maxX = -1, minY = DETAIL_HEIGHT, maxY = -1;
      let sumY = 0, darkCount = 0, sumX = 0, sumCoordY = 0;
      nativePupilQueue[tail++] = seed; nativePupilSeen[seed] = stamp;
      while (head < tail) {
        const index = nativePupilQueue[head++], x = index % DETAIL_WIDTH, y = (index / DETAIL_WIDTH) | 0;
        if (x < minX) minX = x; if (x > maxX) maxX = x;
        if (y < minY) minY = y; if (y > maxY) maxY = y;
        if (detailLuma[index] <= 45) { sumY += detailLuma[index]; darkCount++; }
        sumX += x; sumCoordY += y;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
          if (!dx && !dy) continue;
          const xx = x + dx, yy = y + dy;
          if (xx < 0 || xx >= DETAIL_WIDTH || yy < 0 || yy >= DETAIL_HEIGHT) continue;
          const ni = yy * DETAIL_WIDTH + xx;
          if (nativePupilSeen[ni] !== stamp && (detailLuma[ni] <= 45 || nativeGlintMask[ni])) {
            nativePupilSeen[ni] = stamp;
            nativePupilQueue[tail++] = ni;
          }
        }
      }
      let perimeter = 0;
      const radialCounts = new Uint16Array(8);
      for (let i = 0; i < tail; i++) {
        const index = nativePupilQueue[i], x = index % DETAIL_WIDTH, y = (index / DETAIL_WIDTH) | 0;
        if (x === 0 || nativePupilSeen[index - 1] !== stamp) perimeter++;
        if (x === DETAIL_WIDTH - 1 || nativePupilSeen[index + 1] !== stamp) perimeter++;
        if (y === 0 || nativePupilSeen[index - DETAIL_WIDTH] !== stamp) perimeter++;
        if (y === DETAIL_HEIGHT - 1 || nativePupilSeen[index + DETAIL_WIDTH] !== stamp) perimeter++;
        nativePupilProcessed[index] = 1;
        const sector = octantFor(x - sumX / tail, y - sumCoordY / tail);
        radialCounts[sector]++;
      }
      let radialCoverage = 0;
      for (const count of radialCounts) if (count) radialCoverage++;
      const width = maxX - minX + 1, height = maxY - minY + 1, area = tail;
      return { tooLarge: width > maxSide || height > maxSide,
        width, height, area, darkArea: darkCount, minX, maxX, minY, maxY,
        meanY: darkCount ? sumY / darkCount : 255,
        circularity: perimeter ? 4 * Math.PI * area / (perimeter * perimeter) : 0,
        radialCoverage, cx: area ? sumX / area : 0, cy: area ? sumCoordY / area : 0 };
    }

    function nativePupilAnnulusStats(cx, cy, minR, maxR, coreY, darkScene) {
      const min2 = minR * minR, max2 = maxR * maxR;
      const sums = new Float64Array(8), counts = new Uint16Array(8);
      let sum = 0, count = 0;
      const x0 = Math.max(0, Math.floor(cx - maxR)), x1 = Math.min(DETAIL_WIDTH - 1, Math.ceil(cx + maxR));
      const y0 = Math.max(0, Math.floor(cy - maxR)), y1 = Math.min(DETAIL_HEIGHT - 1, Math.ceil(cy + maxR));
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
        const dx = x - cx, dy = y - cy, d2 = dx * dx + dy * dy;
        if (d2 < min2 || d2 > max2) continue;
        const value = detailLuma[y * DETAIL_WIDTH + x], sector = octantFor(dx, dy);
        sums[sector] += value; counts[sector]++;
        sum += value; count++;
      }
      const mean = count >= 8 ? sum / count : null;
      const sectors = Array.from(sums, (value, i) => counts[i] ? value / counts[i] : null);
      const contrasts = sectors.map(value => value == null ? null : value - coreY);
      const enough = mean != null && counts.every(n => n >= 2) &&
        contrasts.every(value => value != null && value >= (darkScene ? 5 : 15) - 1e-9);
      let spread = Infinity;
      if (enough) {
        let low = Infinity, high = -Infinity;
        for (const value of contrasts) { low = Math.min(low, value); high = Math.max(high, value); }
        spread = high - low;
      }
      const meanContrast = mean == null ? null : mean - coreY;
      const balanced = enough && spread <= Math.max(16, meanContrast * (darkScene ? 2 : 0.6));
      return { mean, balanced, spread, meanContrast };
    }

    function detectNativePupilCandidates(potentialSurroundPixels, diagnostics, pixels, zoom = 1, input = {}, pixelsAbovePupil = DETAIL_PIXELS) {
      nativePupilProcessed.fill(0);
      const factor = Number.isFinite(Number(zoom)) && Number(zoom) > 0 ? Math.max(1, Number(zoom)) : 1;
      const minSide = Math.min(DETAIL_WIDTH, MIN_NATIVE_PUPIL_SIDE);
      const maxSide = Math.min(DETAIL_WIDTH, Math.max(minSide, Math.round(MAX_NATIVE_PUPIL_SIDE * factor)));
      diagnostics.detailPupilSizeMin = minSide;
      diagnostics.detailPupilSizeMax = maxSide;
      diagnostics.detailInnerGlintCandidates = 0;
      /* Pixels are already zoomed: retain the 15 px floor even at high zoom.
         The upper bound scales to accommodate larger magnified pupils. */
      // A bounded 15px pupil needs a bright boundary; fewer than 16 pixels
      // above the component threshold cannot enclose it anywhere in the frame.
      if (pixelsAbovePupil < 16) { diagnostics.detailPupilCandidates = 0; return []; }
      // A global bright/dark classification must not change the local pupil test.
      // Build the compact-glint mask at the lower luminance floor; pupil geometry
      // and centrality remain mandatory before it can support a red candidate.
      prepareNativeGlintMask(pixels, diagnostics, true);
      const hasInnerGlint = component => {
        const rx = Math.max(1, component.width / 2), ry = Math.max(1, component.height / 2);
        let foundCentral = false;
        for (let y = component.minY; y <= component.maxY; y++) for (let x = component.minX; x <= component.maxX; x++) {
          const index = y * DETAIL_WIDTH + x;
          if (!nativeGlintMask[index]) continue;
          const nx = (x - component.cx) / rx, ny = (y - component.cy) / ry;
          const r2 = nx * nx + ny * ny;
          if (r2 <= 1 && r2 > PUPIL_GLINT_CENTER_FRACTION * PUPIL_GLINT_CENTER_FRACTION) return false;
          if (r2 <= PUPIL_GLINT_CENTER_FRACTION * PUPIL_GLINT_CENTER_FRACTION) foundCentral = true;
        }
        return foundCentral;
      };
      const candidates = [];
      for (let y = 2; y < DETAIL_HEIGHT - 2; y++) for (let x = 2; x < DETAIL_WIDTH - 2; x++) {
        const index = y * DETAIL_WIDTH + x;
        if (nativePupilProcessed[index] || detailLuma[index] > 45) continue;
        const component = nativePupilComponentAt(index, maxSide);
        const maxSideNow = Math.max(component.width, component.height);
        if (!nativeInsideDetectionBounds(component.cx, component.cy, input)) continue;
        if (component.tooLarge || maxSideNow < minSide || maxSideNow > maxSide ||
            component.area < 4 || component.darkArea < 4 ||
            component.width < 2 || component.height < 2) continue;
        const aspect = component.width / component.height;
        const fill = component.area / (component.width * component.height);
        const maxFill = maxSideNow >= 6 ? 0.92 : 1.01;
        if (aspect < 0.55 - 1e-9 || aspect > 1.8 + 1e-9 || fill < 0.45 || fill > maxFill ||
            component.circularity < 0.40 || component.radialCoverage < 6) continue;
        const coreRadius = maxSideNow / 2;
        const minRing = Math.max(1.5, coreRadius + 0.5), maxRing = coreRadius + 4;
        const localRing = nativePupilAnnulusStats(component.cx, component.cy, minRing, maxRing, component.meanY, false);
        const darkScene = localRing.mean != null && localRing.mean < 50;
        const ring = darkScene ? nativePupilAnnulusStats(component.cx, component.cy,
          minRing, maxRing, component.meanY, true) : localRing;
        if (ring.mean == null || !ring.balanced ||
            !passesChannelCPupilOrangeContrast(component.meanY, ring.mean, darkScene)) continue;
        const innerGlint = hasInnerGlint(component);
        if (innerGlint) diagnostics.detailInnerGlintCandidates++;
        candidates.push({ x: component.cx, y: component.cy, width: component.width, height: component.height,
          coreY: component.meanY, ringY: ring.mean, contrast: ring.mean - component.meanY,
          aspect, area: component.area, circularity: component.circularity, innerGlint, darkScene });
      }
      candidates.sort((a, b) => b.contrast - a.contrast || b.area - a.area || a.y - b.y || a.x - b.x);
      diagnostics.detailPupilCandidates = candidates.length;
      return candidates.slice(0, MAX_NATIVE_PUPIL_TRACKS);
    }

    function updateNativePupilTracks(candidates, diagnostics, observeGlintsOnly = false, continuous = false, far = false) {
      if (observeGlintsOnly) {
        const used = new Set();
        for (const candidate of candidates) {
          if (!candidate.innerGlint) continue;
          let best = null, bestDistance = NATIVE_PUPIL_MATCH_RADIUS2 + 1;
          for (const previous of nativePupilTrackState.values()) {
            if (used.has(previous.id)) continue;
            const dx = candidate.x - previous.anchorX, dy = candidate.y - previous.anchorY;
            const d2 = dx * dx + dy * dy;
            if (d2 <= NATIVE_PUPIL_MATCH_RADIUS2 && d2 < bestDistance) {
              best = previous; bestDistance = d2;
            }
          }
          if (best) { best.innerGlintHits = (best.innerGlintHits || 0) + 1; used.add(best.id); }
        }
      } else {
        nativePupilFrameNo++;
        const next = new Map(), used = new Set();
        for (const candidate of candidates) {
          const matchRadius2 = continuous ? 20 * 20 : NATIVE_PUPIL_MATCH_RADIUS2;
          let best = null, bestDistance = matchRadius2 + 1;
          for (const previous of nativePupilTrackState.values()) {
            if (used.has(previous.id)) continue;
            const dx = candidate.x - (continuous ? previous.lastX : previous.anchorX);
            const dy = candidate.y - (continuous ? previous.lastY : previous.anchorY);
            const d2 = dx * dx + dy * dy;
            if (d2 <= matchRadius2 && d2 < bestDistance) {
              best = previous; bestDistance = d2;
            }
          }
          const track = best ? { ...best,
            consecutiveHits: best.consecutiveHits + 1, lastX: candidate.x, lastY: candidate.y,
            innerGlintHits: (best.innerGlintHits || 0) + (candidate.innerGlint ? 1 : 0),
            sumX: best.sumX + candidate.x, sumY: best.sumY + candidate.y,
            sumWidth: best.sumWidth + candidate.width, sumHeight: best.sumHeight + candidate.height,
            sumCoreY: best.sumCoreY + candidate.coreY, sumRingY: best.sumRingY + candidate.ringY,
            sumContrast: best.sumContrast + candidate.contrast, sumRequiredContrast: best.sumRequiredContrast + (candidate.darkScene ? 12 : 25), sumArea: best.sumArea + candidate.area,
            sumCircularity: best.sumCircularity + candidate.circularity,
            maxDeviation: Math.max(best.maxDeviation, Math.sqrt(bestDistance)) }
            : { id: nextNativePupilTrackId++, anchorX: candidate.x, anchorY: candidate.y,
              lastX: candidate.x, lastY: candidate.y, consecutiveHits: 1, innerGlintHits: candidate.innerGlint ? 1 : 0,
              sumX: candidate.x, sumY: candidate.y,
              sumWidth: candidate.width, sumHeight: candidate.height,
              sumCoreY: candidate.coreY, sumRingY: candidate.ringY,
              sumContrast: candidate.contrast, sumRequiredContrast: candidate.darkScene ? 12 : 25, sumArea: candidate.area,
              sumCircularity: candidate.circularity, maxDeviation: 0 };
          used.add(track.id); next.set(track.id, track);
        }
        nativePupilTrackState = next;
      }
      const output = [];
      for (const track of nativePupilTrackState.values()) {
        if (track.consecutiveHits < 2) continue;
        const hits = track.consecutiveHits;
        const averageCoreY = track.sumCoreY / hits, averageRingY = track.sumRingY / hits;
        const averageContrast = track.sumContrast / hits;
        const darkPupilConfirmed = hits >= (continuous ? 3 : 4) && averageCoreY <= 45 + 1e-9 &&
          averageContrast >= track.sumRequiredContrast / hits - 1e-9 && track.maxDeviation <= (continuous ? 20 : 6);
        const innerGlintInPupil = darkPupilConfirmed && hits >= (continuous && far ? 3 : 4) && (track.innerGlintHits || 0) >= 2;
        const red = innerGlintInPupil;
        output.push({ id: track.id, x: continuous ? track.lastX : track.sumX / hits, y: continuous ? track.lastY : track.sumY / hits,
          w: track.sumWidth / hits, h: track.sumHeight / hits, hits, consecutiveHits: hits,
          coreY: averageCoreY, ringY: averageRingY, contrast: averageContrast,
          area: track.sumArea / hits, circularity: track.sumCircularity / hits,
          maxDeviation: track.maxDeviation, stable: darkPupilConfirmed, darkPupilConfirmed,
          innerGlintHits: track.innerGlintHits || 0, innerGlintInPupil,
          cameraPresenceConfirmed: false, red,
          level: red ? 'red' : darkPupilConfirmed ? 'orange' : '?', seen: true });
      }
      output.sort((a, b) => (b.level === 'red') - (a.level === 'red') ||
        (b.level === 'orange') - (a.level === 'orange') ||
        b.consecutiveHits - a.consecutiveHits || b.contrast - a.contrast);
      nativePupilSnapshot = output;
      diagnostics.detailPupilTracks = output.length;
      return output;
    }

    /* The native 240×240 crop is analyzed independently of flash phase. Four
       consecutive qualified dark-pupil observations are orange; repeated compact
       white/colored points inside that same pupil can make it red, never proof. */
    function compactNativePoint(index, peak) {
      const cx = index % DETAIL_WIDTH, cy = (index / DETAIL_WIDTH) | 0;
      const side = 11, seen = new Uint8Array(side * side), queue = new Int16Array(side * side);
      const threshold = Math.max(1, Math.ceil(peak * 0.75));
      let head = 0, tail = 0, minX = 11, maxX = -1, minY = 11, maxY = -1;
      queue[tail++] = 5 * side + 5; seen[5 * side + 5] = 1;
      while (head < tail) {
        const p = queue[head++], x = p % side, y = (p / side) | 0;
        minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y);
        if (x === 0 || x === 10 || y === 0 || y === 10 || maxX - minX + 1 > 5 || maxY - minY + 1 > 5) return false;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
          if (!dx && !dy) continue;
          const xx = cx + x + dx - 5, yy = cy + y + dy - 5;
          if (xx < 0 || yy < 0 || xx >= DETAIL_WIDTH || yy >= DETAIL_HEIGHT) continue;
          const q = (y + dy) * side + x + dx;
          if (!seen[q] && detailLuma[yy * DETAIL_WIDTH + xx] >= threshold) {
            seen[q] = 1; queue[tail++] = q;
          }
        }
      }
      return true;
    }

    function processNativeDetail(input, mode, phaseOn, diagnostics) {
      const started = now();
      const finish = (responses, candidateCount = 0, pupilTracks = []) => {
        diagnostics.detailCandidates = candidateCount;
        diagnostics.detailConfirmed = responses.length;
        diagnostics.detailPupilTracks = pupilTracks.length;
        diagnostics.detailMs = Math.round((now() - started) * 100) / 100;
        return { responses, pupilTracks };
      };
      if (input.detailScanEnabled === false || !input.detailPixels) {
        resetDetailState();
        diagnostics.detailPixelState = input.detailScanEnabled === false ? 'disabled' : 'missing';
        diagnostics.detailRejected = input.detailScanEnabled === false ? 'scan-disabled' :
          (typeof input.detailCaptureStatus === 'string' && input.detailCaptureStatus
            ? input.detailCaptureStatus : 'missing-pixels');
        return finish([], 0, []);
      }
      let pixels;
      try { pixels = pixelsView(input.detailPixels); }
      catch (_) {
        resetDetailState(); diagnostics.detailPixelState = 'invalid';
        diagnostics.detailRejected = 'invalid-pixels'; return finish([], 0, []);
      }
      if (pixels.byteLength !== DETAIL_PIXELS * 4) {
        resetDetailState(); diagnostics.detailPixelState = 'invalid';
        diagnostics.detailRejected = 'expected-240x240-rgba'; return finish([], 0, []);
      }
      diagnostics.detailAvailable = true;
      const detailStats = fillDetailLuma(pixels);
      diagnostics.detailMeanY = Math.round(detailStats.meanY * 10) / 10;
      diagnostics.detailSupportPercent = Math.round(detailStats.potentialSurroundPixels * 100 / DETAIL_PIXELS);
      if (detailStats.opaquePixels < DETAIL_PIXELS * 0.9) {
        resetDetailState(); diagnostics.detailPixelState = 'transparent';
        diagnostics.detailRejected = 'transparent-pixels'; return finish([], 0, []);
      }
      diagnostics.detailPixelState = detailStats.potentialSurroundPixels >= 16 ? 'usable' : 'low-signal';
      const pupilCandidates = detectNativePupilCandidates(detailStats.potentialSurroundPixels, diagnostics,
        pixels, input.nativeDetailZoom, input, detailStats.pixelsAbovePupil);
      /* Keep morphology streaks on OFF frames when a flash is available: the
         pulse can enlarge the glint and must not create/break a pupil track.
         ON frames may add only an inner-glint observation to an existing track. */
      const holdPupilTrack = mode === 'blink' && input.flashAvailable && phaseOn;
      const pupilTracks = updateNativePupilTracks(pupilCandidates, diagnostics, holdPupilTrack, mode === 'cont', input.distanceMode === 'ceiling');
      if (mode !== 'blink' || !input.flashAvailable) {
        resetDetailOpticalState();
        return finish([], 0, pupilTracks);
      }
      if (!Number.isFinite(input.cycleId)) {
        resetDetailOpticalState(); diagnostics.detailRejected = 'flash-cycle-id-required';
        return finish([], 0, pupilTracks);
      }
      const cycleId = Number(input.cycleId);
      if (!phaseOn) {
        detailOffLuma.set(detailLuma);
        detailOffReady = true;
        return finish(detailResponseSnapshot, 0, pupilTracks);
      }
      if (!detailOffReady) return finish(detailResponseSnapshot, 0, pupilTracks);
      /* The app may submit several frames while the flash is ON. Count a point
         only once per cycle; this also prevents a long ON phase from faking 3 hits. */
      if (detailLastCycleId !== null && cycleId <= detailLastCycleId) {
        if (cycleId < detailLastCycleId) diagnostics.detailRejected = 'stale-cycle-id';
        return finish(detailResponseSnapshot, 0, pupilTracks);
      }
      const detections = [];
      for (let y = 1; y < DETAIL_HEIGHT - 1; y++) for (let x = 1; x < DETAIL_WIDTH - 1; x++) {
        const index = y * DETAIL_WIDTH + x, onY = detailLuma[index];
        const delta = onY - detailOffLuma[index];
        if (delta < DETAIL_FLASH_DELTA || !nativeInsideDetectionBounds(x, y, input)) continue;
        let localPeak = true;
        for (let dy = -1; dy <= 1 && localPeak; dy++) for (let dx = -1; dx <= 1; dx++) {
          if (!dx && !dy) continue;
          if (detailLuma[index + dy * DETAIL_WIDTH + dx] >= onY) { localPeak = false; break; }
        }
        if (localPeak && compactNativePoint(index, onY)) detections.push({ x, y, delta, onY, offY: detailOffLuma[index] });
      }
      detections.sort((a, b) => b.delta - a.delta || a.y - b.y || a.x - b.x);
      const limited = detections.slice(0, MAX_DETAIL_RESPONSES);
      const isConsecutive = detailLastCycleId !== null && cycleId === detailLastCycleId + 1;
      const nextTracks = new Map(), usedTracks = new Set();
      for (const point of limited) {
        let best = null, bestD2 = DETAIL_MATCH_RADIUS2 + 1;
        for (const previous of detailPointTracks.values()) {
          if (usedTracks.has(previous.id)) continue;
          const dx = point.x - previous.x, dy = point.y - previous.y, d2 = dx * dx + dy * dy;
          if (d2 <= DETAIL_MATCH_RADIUS2 && d2 < bestD2) { best = previous; bestD2 = d2; }
        }
        const cycles = best && isConsecutive && best.lastCycleId === detailLastCycleId
          ? best.consecutiveCycles + 1 : 1;
        const id = best ? best.id : nextDetailTrackId++;
        if (best) usedTracks.add(best.id);
        nextTracks.set(id, { id, x: point.x, y: point.y, delta: point.delta,
          onY: point.onY, offY: point.offY, consecutiveCycles: cycles, lastCycleId: cycleId });
      }
      detailPointTracks = nextTracks;
      detailLastCycleId = cycleId;
      detailResponseSnapshot = [...nextTracks.values()]
        .filter(point => point.consecutiveCycles >= 3)
        .map(point => ({ id: point.id, x: point.x, y: point.y, delta: point.delta,
          onY: point.onY, offY: point.offY, consecutiveCycles: point.consecutiveCycles,
          opticalResponseConfirmed: true, cameraPresenceConfirmed: false }));
      return finish(detailResponseSnapshot, detections.length, pupilTracks);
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

    function localMinimum(index, fastTieBreak = false) {
      const x = index % WIDTH, y = (index / WIDTH) | 0, value = luma[index];
      const equalCount = fastTieBreak ? 0 : equalNeighborCount(index);
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        if (!dx && !dy) continue;
        const xx = x + dx, yy = y + dy;
        if (xx < 0 || xx >= WIDTH || yy < 0 || yy >= HEIGHT) continue;
        const ni = yy * WIDTH + xx, other = luma[ni];
        if (other < value) return false;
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

    function microGlintRingMean(index) {
      const x = index % WIDTH, y = (index / WIDTH) | 0;
      let sum = 0, count = 0;
      for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) {
        const d2 = dx * dx + dy * dy;
        if (d2 < 9 || d2 > 16) continue;
        const xx = x + dx, yy = y + dy;
        if (xx < 0 || xx >= WIDTH || yy < 0 || yy >= HEIGHT) continue;
        sum += luma[yy * WIDTH + xx]; count++;
      }
      return count >= 8 ? sum / count : null;
    }

    // A dark ring alone cannot distinguish a lens from a reflection or an LED.
    // Require a compact point, dark support in all eight directions and a faint
    // enclosing rim, then require temporal stability before elevating it.
    function darkGlintPupilAt(index) {
      const cx = index % WIDTH, cy = (index / WIDTH) | 0;
      if (cx < 6 || cy < 6 || cx >= WIDTH - 6 || cy >= HEIGHT - 6) return false;
      const inner = new Float64Array(8), outer = new Float64Array(8);
      const ni = new Uint16Array(8), no = new Uint16Array(8);
      let innerSum = 0, innerCount = 0;
      for (let dy = -6; dy <= 6; dy++) for (let dx = -6; dx <= 6; dx++) {
        const d2 = dx * dx + dy * dy, sector = octantFor(dx, dy);
        const value = luma[(cy + dy) * WIDTH + cx + dx];
        if (d2 >= 6 && d2 <= 12) { inner[sector] += value; ni[sector]++; innerSum += value; innerCount++; }
        else if (d2 >= 20 && d2 <= 36) { outer[sector] += value; no[sector]++; }
      }
      if (!innerCount || innerSum / innerCount > 35) return false;
      let rimSectors = 0;
      for (let i = 0; i < 8; i++) {
        if (!ni[i] || !no[i] || inner[i] / ni[i] > 45) return false;
        if (outer[i] / no[i] - inner[i] / ni[i] >= 4) rimSectors++;
      }
      if (rimSectors < 6) return false;
      // Find the independently bounded dark component near the point. A ring
      // sampled around the point itself has no independent geometric centre.
      const side = 15, visited = new Uint8Array(side * side), queue = new Int16Array(side * side);
      let seed = -1;
      for (let r = 1; r <= 3 && seed < 0; r++) for (let dy = -r; dy <= r && seed < 0; dy++)
        for (let dx = -r; dx <= r; dx++) {
          if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
          if (luma[(cy + dy) * WIDTH + cx + dx] <= 35) { seed = (dy + 7) * side + dx + 7; break; }
        }
      if (seed < 0) return false;
      const darkSeedIndex = (cy + ((seed / side) | 0) - 7) * WIDTH + cx + (seed % side) - 7;
      const componentThreshold = Math.min(35, luma[darkSeedIndex] + 6);
      let head = 0, tail = 0, sx = 0, sy = 0, minX = 15, maxX = -1, minY = 15, maxY = -1;
      queue[tail++] = seed; visited[seed] = 1;
      while (head < tail) {
        const p = queue[head++], x = p % side, y = (p / side) | 0;
        if (x === 0 || x === 14 || y === 0 || y === 14) return false;
        sx += x; sy += y; minX = Math.min(minX, x); maxX = Math.max(maxX, x);
        minY = Math.min(minY, y); maxY = Math.max(maxY, y);
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
          if (!dx && !dy) continue;
          const nx = x + dx, ny = y + dy, np = ny * side + nx;
          if (!visited[np] && luma[(cy + ny - 7) * WIDTH + cx + nx - 7] <= componentThreshold) {
            visited[np] = 1; queue[tail++] = np;
          }
        }
      }
      const w = maxX - minX + 1, h = maxY - minY + 1, ratio = w / h;
      // Treat the central reflection as a hole in the pupil, not an outer edge.
      visited[7 * side + 7] = 1;
      let perimeter = 0;
      for (let i = 0; i < tail; i++) {
        const p = queue[i], x = p % side, y = (p / side) | 0;
        if (x === 0 || !visited[p - 1]) perimeter++;
        if (x === side - 1 || !visited[p + 1]) perimeter++;
        if (y === 0 || !visited[p - side]) perimeter++;
        if (y === side - 1 || !visited[p + side]) perimeter++;
      }
      const circularity = perimeter ? 4 * Math.PI * tail / (perimeter * perimeter) : 0;
      if (tail < 8 || ratio < 0.75 || ratio > 1.35 || circularity < 0.40) return false;
      const radius = Math.min(w, h) / 2;
      return Math.hypot(sx / tail - 7, sy / tail - 7) <= PUPIL_GLINT_CENTER_FRACTION * radius;
    }

    function annulusMean(values, cx, cy, minR, maxR) {
      const min2 = minR * minR, max2 = maxR * maxR;
      let sum = 0, count = 0;
      const x0 = Math.max(0, Math.floor(cx - maxR)), x1 = Math.min(WIDTH - 1, Math.ceil(cx + maxR));
      const y0 = Math.max(0, Math.floor(cy - maxR)), y1 = Math.min(HEIGHT - 1, Math.ceil(cy + maxR));
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
        const rx = x - cx, ry = y - cy, d2 = rx * rx + ry * ry;
        if (d2 < min2 || d2 > max2) continue;
        sum += values[y * WIDTH + x]; count++;
      }
      return count >= 8 ? sum / count : null;
    }

    function annulusStats(values, cx, cy, minR, maxR, coreY, nearContinuous = false) {
      const min2 = minR * minR, max2 = maxR * maxR;
      const sums = new Float64Array(8), counts = new Uint16Array(8);
      let sum = 0, count = 0;
      const x0 = Math.max(0, Math.floor(cx - maxR)), x1 = Math.min(WIDTH - 1, Math.ceil(cx + maxR));
      const y0 = Math.max(0, Math.floor(cy - maxR)), y1 = Math.min(HEIGHT - 1, Math.ceil(cy + maxR));
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
        const rx = x - cx, ry = y - cy, d2 = rx * rx + ry * ry;
        if (d2 < min2 || d2 > max2) continue;
        const value = values[y * WIDTH + x], sector = octantFor(rx, ry);
        sums[sector] += value; counts[sector]++;
        sum += value; count++;
      }
      const mean = count >= 8 ? sum / count : null;
      const sectors = Array.from(sums, (value, i) => counts[i] ? value / counts[i] : null);
      const contrasts = sectors.map(value => value == null ? null : value - coreY);
      const valid = mean != null && counts.every(n => n >= 2) && contrasts.every((value, i) =>
        value != null && value >= 15 - 1e-9 && sectors[i] + 1e-9 >= coreY * 2.2);
      let spread = Infinity;
      if (valid) {
        let low = Infinity, high = -Infinity;
        for (const value of contrasts) { low = Math.min(low, value); high = Math.max(high, value); }
        spread = high - low;
      }
      const meanContrast = mean == null ? null : mean - coreY;
      /* All four diagonals and all four cardinal directions must have a bright,
         reasonably balanced surround; a two-sided line/letter is not a pupil. */
      const symmetric = valid && spread <= Math.max(16, meanContrast * 0.6);
      // Uneven illumination is common around a real lens. Keep strict symmetry for
      // single-pixel seeds; larger compact pupils may use a weaker all-sided rim.
      const supported = mean != null && counts.every(n => n >= 2) &&
        contrasts.every(value => value != null && value >= (nearContinuous ? 5 : 8) - 1e-9);
      return { mean, sectors, counts: Array.from(counts), symmetric, supported, spread, meanContrast };
    }

    function componentAt(seed, peak, ratio = 0.75) {
      regionStamp++;
      if (regionStamp === 0) { regionSeen.fill(0); regionStamp = 1; }
      const stamp = regionStamp, threshold = Math.max(1, Math.ceil(peak * ratio));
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

    function darkComponentAt(seed, maxSide = MAX_COMPONENT_SIDE, darkThreshold = 35) {
      regionStamp = (regionStamp + 1) >>> 0;
      if (regionStamp === 0) { regionSeen.fill(0); regionStamp = 1; }
      const stamp = regionStamp;
      let head = 0, tail = 0, minX = WIDTH, maxX = -1, minY = HEIGHT, maxY = -1;
      let sumY = 0, sumX = 0, sumCoordY = 0;
      regionQueue[tail++] = seed; regionSeen[seed] = stamp;
      while (head < tail) {
        const index = regionQueue[head++], x = index % WIDTH, y = (index / WIDTH) | 0;
        if (x < minX) minX = x; if (x > maxX) maxX = x;
        if (y < minY) minY = y; if (y > maxY) maxY = y;
        sumY += luma[index]; sumX += x; sumCoordY += y;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
          if (!dx && !dy) continue;
          const xx = x + dx, yy = y + dy;
          if (xx < 0 || xx >= WIDTH || yy < 0 || yy >= HEIGHT) continue;
          const ni = yy * WIDTH + xx;
          if (regionSeen[ni] !== stamp && luma[ni] <= darkThreshold) {
            regionSeen[ni] = stamp;
            if (tail < regionQueue.length) regionQueue[tail++] = ni;
          }
        }
      }
      let perimeter = 0;
      for (let i = 0; i < tail; i++) {
        const index = regionQueue[i], x = index % WIDTH, y = (index / WIDTH) | 0;
        if (x === 0 || regionSeen[index - 1] !== stamp) perimeter++;
        if (x === WIDTH - 1 || regionSeen[index + 1] !== stamp) perimeter++;
        if (y === 0 || regionSeen[index - WIDTH] !== stamp) perimeter++;
        if (y === HEIGHT - 1 || regionSeen[index + WIDTH] !== stamp) perimeter++;
        darkProcessed[index] = 1;
      }
      const width = maxX - minX + 1, height = maxY - minY + 1;
      const area = tail, circularity = perimeter ? 4 * Math.PI * area / (perimeter * perimeter) : 0;
      const cx = area ? sumX / area : 0, cy = area ? sumCoordY / area : 0;
      const radialMax = new Float64Array(8), radialCounts = new Uint16Array(8);
      for (let i = 0; i < tail; i++) {
        const index = regionQueue[i], x = index % WIDTH, y = (index / WIDTH) | 0;
        const dx = x - cx, dy = y - cy, sector = octantFor(dx, dy);
        radialMax[sector] = Math.max(radialMax[sector], Math.hypot(dx, dy));
        radialCounts[sector]++;
      }
      let radialCoverage = 0, minRadius = Infinity, maxRadius = 0;
      for (let i = 0; i < 8; i++) {
        if (!radialCounts[i]) continue;
        radialCoverage++;
        minRadius = Math.min(minRadius, radialMax[i]);
        maxRadius = Math.max(maxRadius, radialMax[i]);
      }
      const radialRatio = minRadius > 0 && Number.isFinite(minRadius) ? maxRadius / minRadius : Infinity;
      return { tooLarge: width > maxSide || height > maxSide,
        width, height, area, minX, maxX, minY, maxY, meanY: area ? sumY / area : 255,
        perimeter, circularity, cx, cy, radialCoverage, radialRatio };
    }

    function addCandidate(candidates, buckets, candidate) {
      const bucketSize = 5, bx = Math.floor(candidate.x / bucketSize), by = Math.floor(candidate.y / bucketSize);
      for (let yy = by - 1; yy <= by + 1; yy++) for (let xx = bx - 1; xx <= bx + 1; xx++) {
        const bucket = buckets.get(xx + ',' + yy);
        if (!bucket) continue;
        for (const existing of bucket) {
          const dx = existing.x - candidate.x, dy = existing.y - candidate.y;
          const hasPupil = !!(existing.evidence.C || candidate.evidence.C);
          const hasCoating = !!(existing.evidence.B || candidate.evidence.B);
          const mergeRadius2 = hasPupil && hasCoating ? 25 : 4;
          if (dx * dx + dy * dy > mergeRadius2) continue;
          /* Keep the dark-core centroid when a nearby coating pixel is fused in. */
          const replaceGeometry = !!candidate.evidence.C && !existing.evidence.C ||
            (!existing.evidence.C && !candidate.evidence.C && candidate.contrast > existing.contrast);
          for (const channel of Object.keys(candidate.evidence)) {
            const incoming = candidate.evidence[channel], previous = existing.evidence[channel];
            if (!previous || (Number(incoming.contrast) || 0) > (Number(previous.contrast) || 0))
              existing.evidence[channel] = incoming;
            else if (previous && incoming) {
              /* Preserve DoG/temporal flags when the same optical point was
                 already emitted by Channel A with a stronger raw contrast. */
              for (const key of ['doGPoint', 'isAngularPulse', 'weakMicroGlint', 'radarDoG'])
                if (incoming[key] === true) previous[key] = true;
              for (const key of ['radarX', 'radarY', 'radarWidth', 'radarHeight'])
                if (Number.isFinite(Number(incoming[key]))) previous[key] = Number(incoming[key]);
              if (Number.isFinite(Number(incoming.deltaDog))) previous.deltaDog = Math.max(
                Number(previous.deltaDog) || 0, Number(incoming.deltaDog));
            }
          }
          existing.channels = Object.keys(existing.evidence);
          existing.contrast = Math.max(existing.contrast, candidate.contrast);
          existing.score = Math.max(existing.score, candidate.score);
          if (replaceGeometry) {
            existing.x = candidate.x; existing.y = candidate.y;
            existing.w = candidate.w; existing.h = candidate.h; existing.area = candidate.area;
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
        gridWidth: WIDTH, gridHeight: HEIGHT,
        channels: [channel], evidence, score: contrast + peakY * 0.01 };
    }

    function flashPairFresh(input) {
      if (!offReady) return false;
      const currentCycle = Number(input && input.cycleId);
      const cycleKnown = Number.isFinite(currentCycle) && Number.isFinite(offCycleId);
      /* Some older callers label the OFF and ON images with the same cycle;
         the live app uses adjacent IDs when it crosses OFF→ON. Accept both
         conventions, but never accept a stale pair several cycles later. */
      if (cycleKnown && currentCycle !== offCycleId && currentCycle !== offCycleId + 1) return false;
      const currentTime = Number(input && input.frameTimestamp);
      if (Number.isFinite(currentTime) && Number.isFinite(offFrameTimestamp)) {
        const age = currentTime - offFrameTimestamp;
        if (age < 0 || age > 320) return false;
      }
      return true;
    }

    function generateCandidates(pixels, input, diagnostics) {
      const candidates = [], buckets = new Map(), fastTieBreak = !!input.reducedChecks;
      const mode = input.mode === 'blink' ? 'blink' : 'cont';
      const queueOnly = input.queueOnly === true;
      const phaseOn = mode === 'cont' || !!input.phaseOn;
      const nearContinuous = mode === 'cont' && input.distanceMode === 'near';
      const farDistance = input.distanceMode === 'ceiling';
      const zoom = Number.isFinite(Number(input.zoom)) && Number(input.zoom) > 0 ? Number(input.zoom) : 1;
      const pupilSizeLimit = maxPupilComponentSide(zoom);
      const detailResponses = Array.isArray(input.detailResponses) ? input.detailResponses : [];
      diagnostics.pupilSizeLimit = pupilSizeLimit;
      if (!phaseOn) return candidates;
      /* Keep channel A sensitive under dark auto-exposure. The user threshold
         is a lower bound; ambient adaptation, ring contrast and ON−OFF response
         supply additional selectivity without discarding dim local maxima. */
      const configuredThreshold = Number(input.threshold);
      const configuredGlint = Number(input.glintThreshold);
      const glintThreshold = Number.isFinite(configuredGlint)
        ? Math.max(30,Math.min(120,configuredGlint)) : CONTINUOUS_GLINT_Y_THRESHOLD;
      /* At 3–5 m a lens return often occupies only 1–3 overview pixels. Far
         mode lowers only the compact-point path; temporal motion/gain and the
         existing tracker stability gates remain in force. */
      const thresholdA = queueOnly ? glintThreshold : (farDistance
        ? Math.max(70, (Number.isFinite(configuredThreshold) ? configuredThreshold : 120) - 35)
        : Math.max(100, Number.isFinite(configuredThreshold) ? configuredThreshold : 120));
      diagnostics.thresholdA = Math.round(thresholdA * 10) / 10;
      diagnostics.farSensitivity = farDistance;
      const flashDiffReady = mode === 'blink' && !!input.flashAvailable && flashPairFresh(input);
      diagnostics.flashPairFresh = flashDiffReady;

      /* Channel A — compact bright local maximum, with an ON−OFF pulse gate. */
      for (let y = 3; y < HEIGHT - 3; y++) for (let x = 3; x < WIDTH - 3; x++) {
        const index = y * WIDTH + x, value = luma[index];
        if (!insideDetectionBounds(x, y, input.detectionBounds)) continue;
        const lowGlintPath=mode==='blink' && flashDiffReady && value>=glintThreshold && value<thresholdA;
        if ((value < Math.min(thresholdA, queueOnly ? glintThreshold :
          mode === 'cont' ? (farDistance ? 55 : 65) : thresholdA) && !lowGlintPath) ||
            !localMaximum(index, fastTieBreak)) continue;
        if (value < (farDistance ? 90 : 110) && !lowGlintPath) {
          const closeRing = microGlintRingMean(index);
          if (mode !== 'cont' || closeRing == null || closeRing > 45 || value + 1e-9 < 2 * closeRing) continue;
        }
        const localThreshold = Math.max(thresholdA, localLumaMean(x, y) + (farDistance ? 28 : 40));
        if (value < localThreshold && !lowGlintPath && !(mode === 'cont' && value >= (queueOnly ? glintThreshold :
          (farDistance ? 55 : 65)))) continue;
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
        const microRingY = microGlintRingMean(index);
        let weakMicroGlint = mode === 'cont' && value >= (queueOnly ? glintThreshold : 65) && microRingY != null && microRingY <= 45 &&
          value + 1e-9 >= 2 * microRingY && component.width <= 3 && component.height <= 3 && component.area <= 9;
        let microGlint = weakMicroGlint && darkGlintPupilAt(index);
        if (contrast < (farDistance ? 30 : 40) && !weakMicroGlint) { diagnostics.contrastRejected++; continue; }
        let continuousPoint = mode === 'cont' && value >= (farDistance ? 150 : 190) && ringY <= 70 &&
          component.width <= 5 && component.height <= 5 && component.area <= 25;
        let darkBlockPoint = mode === 'cont' && value >= (farDistance ? 80 : 110) && ringY <= 30 &&
          component.width <= 5 && component.height <= 5 && component.area <= 25;
        let darkWellPoint = mode === 'cont' && value >= (farDistance ? 90 : 120) && ringY <= 45 &&
          component.width <= 5 && component.height <= 5 && component.area <= 25;
        // Reject a tiny saturated core surrounded by a wide reflection. The
        // half-peak connected halo must fit 5×5 on the overview grid; the core
        // remains limited to 4×4. This is not proof of a lens or an LED veto.
        if (continuousPoint || darkBlockPoint || darkWellPoint || weakMicroGlint) {
          const haloRatio = weakMicroGlint ? Math.max(0.5, (microRingY + 1) / value) : 0.5;
          const halo = componentAt(index, value, haloRatio);
          if (halo.tooLarge || halo.width > 5 || halo.height > 5) {
            continuousPoint = false; darkBlockPoint = false; darkWellPoint = false; microGlint = false; weakMicroGlint = false;
          }
        }
        // The lower floor is a separate narrow low-light path, not a global
        // override of the user's ordinary A threshold.
        if (value < localThreshold && !lowGlintPath && !darkBlockPoint && !darkWellPoint && !weakMicroGlint) continue;
        if (component.area === 1 && !continuousPoint && !darkBlockPoint && !darkWellPoint && !weakMicroGlint) { diagnostics.singlePixelDeferred++; continue; }
        const detail = { peakY: value, thresholdY: localThreshold,
          pulseDelta, ringY, contrast, continuousPoint, darkBlockPoint, darkWellPoint, microGlint, weakMicroGlint, microRingY,
          darkWellPupil: darkWellPoint && darkGlintPupilAt(index), width: component.width, height: component.height };
        addCandidate(candidates, buckets,
          makeCandidate(x, y, value, ringY, contrast, component, 'A', detail));
      }
      if (queueOnly) return candidates.filter(candidate => candidate.peakY < 65 &&
        candidate.evidence && candidate.evidence.A && candidate.evidence.A.weakMicroGlint)
        .map(candidate => ({...candidate, queueOnlyWeakGlint:true}));

      /* Channel B — moderate Y plus cool anti-reflective coating in a dark ring. */
      for (let y = 3; y < HEIGHT - 3; y++) for (let x = 3; x < WIDTH - 3; x++) {
        const index = y * WIDTH + x, value = luma[index];
        if (!insideDetectionBounds(x, y, input.detectionBounds) ||
            value < 50 || value > 200 || !localMaximum(index, fastTieBreak)) continue;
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
        if (component.area === 1) { diagnostics.singlePixelDeferred++; continue; }
        const detail = { peakY: value, chroma: color.chroma, hue: color.hue,
          ringY, contrast, width: component.width, height: component.height };
        addCandidate(candidates, buckets,
          makeCandidate(x, y, value, ringY, contrast, component, 'B', detail));
      }

      /* Channel C — a dark, compact, round pupil bounded by a bright annulus. */
      const cRejectionStart = { size: diagnostics.sizeRejected, shape: diagnostics.shapeRejected,
        contrast: diagnostics.contrastRejected, ring: diagnostics.ringRejected,
        single: diagnostics.singlePixelDeferred };
      darkProcessed.fill(0);
      for (let y = 4; y < HEIGHT - 4; y++) for (let x = 4; x < WIDTH - 4; x++) {
        const index = y * WIDTH + x, value = luma[index];
        if (!insideDetectionBounds(x, y, input.detectionBounds) ||
            darkProcessed[index] || value > 35 || !localMinimum(index, fastTieBreak)) continue;
        /* rawC counts dark local-minimum seeds only; shape/ring gates below decide
           whether a seed becomes a candidate. Keep both stages visible in telemetry. */
        diagnostics.rawC++;
        const seedRing = ringMean(index);
        const localDarkThreshold = seedRing != null && seedRing < 50 && seedRing - value >= 12
          ? Math.min(35, value + 6) : 35;
        const component = darkComponentAt(index, pupilSizeLimit, localDarkThreshold);
        if (component.tooLarge || component.width > pupilSizeLimit ||
            component.height > pupilSizeLimit || component.area < 1) {
          diagnostics.sizeRejected++; continue;
        }
        if (!insideDetectionBounds(component.cx, component.cy, input.detectionBounds)) continue;
        const maxSide = Math.max(component.width, component.height);
        const aspect = Math.min(component.width, component.height) / Math.max(component.width, component.height);
        const fill = component.area / (component.width * component.height);
        if (component.width / component.height < 0.75 - 1e-9 ||
            component.width / component.height > 1.35 + 1e-9 || component.meanY > 25 + 1e-9 ||
            fill < 0.45 || component.circularity < 0.40) {
          diagnostics.shapeRejected++; continue;
        }
        const coreRadius = maxSide / 2;
        const minRing = Math.max(2.5, coreRadius + 1), maxRing = coreRadius + 4;
        const ringStats = annulusStats(luma, component.cx, component.cy, minRing, maxRing, component.meanY, nearContinuous);
        const ringY = ringStats.mean;
        if (ringY == null) { diagnostics.ringRejected++; continue; }
        const contrast = ringY - component.meanY;
        const ringRatio = ringY / Math.max(1, component.meanY);
        if (!passesChannelCPupilContrast(component.meanY, ringY, nearContinuous, input.distanceMode === 'ceiling')) { diagnostics.contrastRejected++; continue; }
        if (component.area === 1 && !ringStats.symmetric) { diagnostics.shapeRejected++; continue; }
        /* A one-pixel overview core stays deferred; larger pupil candidates need
           a compact, balanced silhouette plus bright support on all eight sides. */
        if (component.area === 1) { diagnostics.singlePixelDeferred++; continue; }
        const radialLimit = maxSide >= 8 ? 1.35 : 1.62;
        const maxFill = maxSide >= 6 ? 0.92 : 1.01;
        const minAspect = 1 / 1.35;
        if (!ringStats.supported || component.radialCoverage < (maxSide <= 2 ? 4 : 8) ||
            component.radialRatio > radialLimit || fill > maxFill || aspect < minAspect) {
          diagnostics.shapeRejected++; continue;
        }
        let pulseDelta = null, innerResponse = null;
        /* Match the projected response to an actual dark component pixel, not its
           bounding box: a glint just outside a round pupil must not satisfy C. */
        for (const response of detailResponses) {
          if (!response || response.opticalResponseConfirmed !== true ||
              !Number.isFinite(response.gridX) || !Number.isFinite(response.gridY)) continue;
          const responseX = Math.round(response.gridX), responseY = Math.round(response.gridY);
          if (responseX < component.minX || responseX > component.maxX ||
              responseY < component.minY || responseY > component.maxY) continue;
          const responseIndex = responseY * WIDTH + responseX;
          const radius = Math.min(component.width, component.height) / 2;
          if (regionSeen[responseIndex] === regionStamp &&
              Math.hypot(response.gridX - component.cx, response.gridY - component.cy) <= radius * PUPIL_GLINT_CENTER_FRACTION) {
            innerResponse = response; break;
          }
        }
        if (flashDiffReady) {
          const offRingY = annulusMean(offLuma, component.cx, component.cy, minRing, maxRing);
          pulseDelta = offRingY == null ? null : ringY - offRingY;
        }
        diagnostics.qualifiedC++;
        const detail = { coreY: component.meanY, ringY, contrast, ringRatio,
          ringSymmetric: ringStats.symmetric, ringSpread: ringStats.spread,
          radialCoverage: component.radialCoverage, radialRatio: component.radialRatio,
          innerOpticalResponse: !!innerResponse,
          innerOpticalDelta: innerResponse ? innerResponse.delta : null,
          pulseDelta, width: component.width, height: component.height, area: component.area,
          circularity: component.circularity };
        const candidate = makeCandidate(Math.round(component.cx), Math.round(component.cy),
          component.meanY, ringY, contrast, component, 'C', detail);
        candidate.score = contrast + (35 - component.meanY) * 0.1;
        addCandidate(candidates, buckets, candidate);
      }
      diagnostics.cSizeRejected = diagnostics.sizeRejected - cRejectionStart.size;
      diagnostics.cShapeRejected = diagnostics.shapeRejected - cRejectionStart.shape;
      diagnostics.cContrastRejected = diagnostics.contrastRejected - cRejectionStart.contrast;
      diagnostics.cRingRejected = diagnostics.ringRejected - cRejectionStart.ring;
      diagnostics.cSingleDeferred = diagnostics.singlePixelDeferred - cRejectionStart.single;
      return candidates;
    }

    function rgbaRadarLuma(rgba, width, height) {
      const w = Math.floor(Number(width) || 0), h = Math.floor(Number(height) || 0);
      if (!rgba || w < 13 || h < 13) return null;
      let view;
      try { view = pixelsView(rgba); } catch (_) { return null; }
      if (view.byteLength < w * h * 4) return null;
      const output = new Uint8Array(w * h);
      for (let i = 0, p = 0; i < output.length; i++, p += 4)
        output[i] = Math.round(0.299 * view[p] + 0.587 * view[p + 1] + 0.114 * view[p + 2]);
      return output;
    }

    function continuousDoGCandidates(input, diagnostics) {
      if (input.mode !== 'cont' || input.phaseOn === false) {
        doGHistory = []; radarDoGHistory = []; return [];
      }
      const radarWidth = Math.floor(Number(input.radarWidth) || 0);
      const radarHeight = Math.floor(Number(input.radarHeight) || 0);
      const radarLuma = rgbaRadarLuma(input.radarPixels, radarWidth, radarHeight);
      const useRadar = !!radarLuma;
      const dogWidth = useRadar ? radarWidth : WIDTH;
      const dogHeight = useRadar ? radarHeight : HEIGHT;
      const history = useRadar ? radarDoGHistory : doGHistory;
      const configuredDog = Number(input.radarDogThreshold);
      const defaultDogThreshold = input.distanceMode === 'ceiling' ? 17 : 30;
      const dogThreshold = Number.isFinite(configuredDog) ? Math.max(16, Math.min(35, configuredDog)) : defaultDogThreshold;
      const radarZoom = Math.max(1, Number(input.radarZoom || input.zoom) || 1);
      /* Keep the physical optical return microscopic at every digital zoom:
         zoom enlarges the view, not the allowed radar component. */
      const maxRadarArea = 6;
      const maxSurround = useRadar ? 110 : Infinity;
      /* Production radar runs on the larger 256×192 continuous-light frame.
         The explicit 30 threshold is inside the supported 25–35 tuning band;
         maxArea=6 is the hard compact-point gate that rejects lamp rings,
         curtains and broad furniture reflections before queueing. */
      const points = detectPointGlintsDoG(useRadar ? radarLuma : luma, dogWidth, dogHeight, {
        normalized: false, previous: history, minDog: dogThreshold, maxArea: maxRadarArea,
        maxSurround,
        motion: Math.max(Number(input.motionMagnitude) || 0, Number(input.gyroMagnitude) || 0)
      });
      const older = history.map(point => ({...point, age:(Number(point.age) || 1) + 1}))
        .filter(point => point.age <= 4);
      if (useRadar) radarDoGHistory = points.map(point => ({...point, age:0})).concat(older);
      else doGHistory = points.map(point => ({...point, age:0})).concat(older);
      diagnostics.radarWidth = dogWidth; diagnostics.radarHeight = dogHeight;
      diagnostics.radarUsed = useRadar; diagnostics.dogThreshold = dogThreshold;
      diagnostics.dogDarkThreshold = 15;
      diagnostics.dogVeryDarkThreshold = 12;
      diagnostics.dogMaxArea = maxRadarArea; diagnostics.dogMaxSurround = maxSurround;
      diagnostics.rawDoG = points.length;
      diagnostics.dogCandidates = points.length;
      const output = [];
      const scaleX = WIDTH / dogWidth, scaleY = HEIGHT / dogHeight;
      for (const point of points) {
        const gridX = useRadar ? point.pixelX * scaleX : point.pixelX;
        const gridY = useRadar ? point.pixelY * scaleY : point.pixelY;
        if (!insideDetectionBounds(gridX, gridY, input.detectionBounds)) continue;
        const component = {width:point.bboxW * scaleX, height:point.bboxH * scaleY, area:point.area};
        const detail = {peakY:point.peak, ringY:point.surround, contrast:point.dog,
          minDog:point.minDog, width:point.bboxW, height:point.bboxH, area:point.area,
          continuousPoint:false, darkBlockPoint:false, darkWellPoint:false,
          microGlint:false, weakMicroGlint:true, microRingY:point.surround,
          doGPoint:true, doGDelta:point.deltaDog, isAngularPulse:point.isAngularPulse,
          angularPulse:point.isAngularPulse, radarDoG:useRadar, radarX:point.pixelX, radarY:point.pixelY,
          radarWidth:dogWidth, radarHeight:dogHeight, radarZoom, maxArea:maxRadarArea,
          maxSurround: Number.isFinite(maxSurround) ? maxSurround : null};
        const candidate = makeCandidate(Math.round(gridX), Math.round(gridY), point.peak, point.surround,
          point.dog, component, 'A', detail);
        candidate.isDoG = true; candidate.gridWidth = dogWidth; candidate.gridHeight = dogHeight;
        candidate.radarX = point.pixelX; candidate.radarY = point.pixelY;
        candidate.score = point.dog + point.peak * 0.01;
        output.push(candidate);
      }
      diagnostics.dogKept = output.length;
      return output;
    }

    function suppressCrowds(candidates, diagnostics) {
      const bucketSize = 25, radiusBuckets = Math.ceil(CROWD_RADIUS / bucketSize);
      const radius2 = CROWD_RADIUS * CROWD_RADIUS, buckets = new Map();
      const keys = new Array(candidates.length), suppress = new Uint8Array(candidates.length);
      const pupilLike = candidate => !!(candidate.evidence &&
        (candidate.evidence.C || candidate.evidence.A && candidate.evidence.A.darkWellPupil));
      for (let i = 0; i < candidates.length; i++) {
        const bx = Math.floor(candidates[i].x / bucketSize), by = Math.floor(candidates[i].y / bucketSize);
        const key = bx + ',' + by;
        keys[i] = [bx, by];
        if (!buckets.has(key)) buckets.set(key, []);
        buckets.get(key).push(i);
      }
      function forNearby(index, visit) {
        const [bx, by] = keys[index], cx = candidates[index].x, cy = candidates[index].y;
        for (let yy = by - radiusBuckets; yy <= by + radiusBuckets; yy++)
          for (let xx = bx - radiusBuckets; xx <= bx + radiusBuckets; xx++) {
            const bucket = buckets.get(xx + ',' + yy);
            if (!bucket) continue;
            for (const other of bucket) {
              const dx = cx - candidates[other].x, dy = cy - candidates[other].y;
              if (dx * dx + dy * dy <= radius2) visit(other);
            }
          }
      }
      for (let i = 0; i < candidates.length; i++) {
        let nearCount = 0;
        const isC = pupilLike(candidates[i]);
        // Do not let unrelated bright-texture hits erase an otherwise qualified
        // dark pupil. Crowded C pupils and crowded A/B points remain suppressed.
        forNearby(i, j => {
          if (pupilLike(candidates[j]) === isC) nearCount++;
        });
        candidates[i].nearCount = nearCount;
        candidates[i].isolated = nearCount === 1;
        if (nearCount > 4) forNearby(i, j => {
          if (pupilLike(candidates[j]) === isC) suppress[j] = 1;
        });
      }
      const kept = [];
      for (let i = 0; i < candidates.length; i++) {
        if (suppress[i]) diagnostics.crowdSuppressed++;
        else kept.push(candidates[i]);
      }
      return kept;
    }

    function applyTrackCap(candidates) {
      const ranked = candidates.sort((a, b) => b.contrast - a.contrast || b.score - a.score || a.y - b.y || a.x - b.x);
      /* A fully qualified dark-pupil C hit must not be crowded out of the
         temporal tracker by a frame full of brighter A/B noise. */
      const channelC = ranked.filter(candidate => candidate.evidence && candidate.evidence.C);
      const other = ranked.filter(candidate => !candidate.evidence || !candidate.evidence.C);
      return channelC.slice(0, MAX_TRACK_INPUT)
        .concat(other.slice(0, Math.max(0, MAX_TRACK_INPUT - Math.min(channelC.length, MAX_TRACK_INPUT))));
    }

    function updateTracks(candidates, input, mode, phaseOn) {
      const shiftX = Number.isFinite(input.cameraShiftX) ? input.cameraShiftX : 0;
      const shiftY = Number.isFinite(input.cameraShiftY) ? input.cameraShiftY : 0;
      const gyroMagnitude = Number(input.gyroMagnitude) || 0;
      const used = new Set(), updated = new Set(), linked = [];
      const crowd8 = candidates.map(c => candidates.reduce((n, o) => {
        const dx = c.x - o.x, dy = c.y - o.y;
        return n + (dx * dx + dy * dy <= 64 ? 1 : 0);
      }, 0));
      const decisionTimestamp = Number.isFinite(Number(input.frameTimestamp)) ? Number(input.frameTimestamp) : now();
      const mlEvidence = Array.isArray(input.mlEvidence) ? input.mlEvidence.filter(item => item &&
        Number.isFinite(Number(item.timestamp)) && Number.isFinite(Number(item.score))) : [];
      const mlUsed = new Set();
      const mlMatch = (track, allowUsed = false) => {
        let best = null, bestDistance = Infinity, bestIndex = -1;
        for (let index = 0; index < mlEvidence.length; index++) {
          if (!allowUsed && mlUsed.has(index)) continue;
          const item = mlEvidence[index];
          const cx = Number.isFinite(Number(item.cx)) ? Number(item.cx) : (Number(item.x1) + Number(item.x2)) * 0.5;
          const cy = Number.isFinite(Number(item.cy)) ? Number(item.cy) : (Number(item.y1) + Number(item.y2)) * 0.5;
          const w = Math.max(1, Number(item.x2) - Number(item.x1) || Number(item.w) || 1);
          const h = Math.max(1, Number(item.y2) - Number(item.y1) || Number(item.h) || 1);
          const radius = Math.max(12, 0.75 * Math.max(w, h));
          const distance = Math.hypot(Number(track.x) - cx, Number(track.y) - cy);
          if (Number.isFinite(distance) && distance <= radius && distance < bestDistance) {
            best = item; bestDistance = distance; bestIndex = index;
          }
        }
        if (best && !allowUsed) mlUsed.add(bestIndex);
        return best;
      };
      const appendAngularSample = (track, intensity, x, y, inputAngle) => {
        if (!Array.isArray(track.angularSamples)) track.angularSamples = [];
        track.angularSamples.push({timestamp:decisionTimestamp, intensity:Number.isFinite(Number(intensity)) ? Number(intensity) : 0,
          x:Number.isFinite(Number(x)) ? Number(x) : track.x, y:Number.isFinite(Number(y)) ? Number(y) : track.y,
          gyroAngle:Number.isFinite(Number(inputAngle)) ? Number(inputAngle) : null});
        pruneTrackEvidence(track, decisionTimestamp);
      };
      const appendGlintEvent = (track, candidate, a, c) => {
        const area = Number(candidate && candidate.area);
        const sharpness = Number(candidate && candidate.contrast);
        const gridWidth = Number(candidate && candidate.gridWidth) || Number(input.gridWidth) || WIDTH;
        const gridHeight = Number(candidate && candidate.gridHeight) || Number(input.gridHeight) || HEIGHT;
        const pulse = Number(a && a.pulseDelta) >= 45 || Number(c && c.pulseDelta) >= 10 ||
          Number(a && a.doGDelta) >= 15;
        const opticalShape = !!(a && (a.continuousPoint || a.darkBlockPoint || a.darkWellPoint ||
          a.weakMicroGlint || a.doGPoint)) ||
          !!(c && (c.innerOpticalResponse || Number(c.pulseDelta) >= 10));
        const dogMaxArea = Number.isFinite(Number(a && a.maxArea)) ? Math.min(6, Math.max(1, Number(a.maxArea))) : 6;
        const dogGeometry = !!(a && a.doGPoint) && area >= 1 && area <= dogMaxArea &&
          Number.isFinite(sharpness) && sharpness >= GLINT_SHARPNESS_MIN &&
          Number(a.width) / Math.max(1, Number(a.height)) >= 0.5 &&
          Number(a.width) / Math.max(1, Number(a.height)) <= 2;
        const geometryValid = a && a.doGPoint ? dogGeometry :
          validateGlintGeometry({area, sharpness}, gridWidth, gridHeight);
        if (!geometryValid || !(pulse || opticalShape)) return;
        const previous = Array.isArray(track.angularSamples) ? track.angularSamples
          .filter(sample => Number(sample.timestamp) < decisionTimestamp)
          .sort((x, y) => Number(y.timestamp) - Number(x.timestamp))[0] : null;
        const peakLuma = Number(candidate.peakY);
        const pulseBase = Number.isFinite(Number(a && a.pulseDelta)) && Number(a.pulseDelta) >= 35
          ? peakLuma - Number(a.pulseDelta) : null;
        const localBase = Number.isFinite(Number(candidate.ringY)) ? Number(candidate.ringY) : null;
        const baseLuma = previous && Number.isFinite(Number(previous.intensity)) ? Number(previous.intensity) :
          pulseBase != null ? pulseBase : localBase;
        if (!Array.isArray(track.glintEvents)) track.glintEvents = [];
        const duplicate = track.glintEvents.some(event => Math.abs(Number(event.timestamp) - decisionTimestamp) < 35 &&
          Math.hypot(Number(event.x) - Number(candidate.x), Number(event.y) - Number(candidate.y)) <= 2);
        if (duplicate) return;
        track.glintEvents.push({timestamp:decisionTimestamp, intensity:Number.isFinite(peakLuma) ? peakLuma : 0,
          peakLuma:Number.isFinite(peakLuma) ? peakLuma : 0, gyroAngleAtPeak:Number(input.gyroAngle),
          baseLuma:Number.isFinite(Number(baseLuma)) ? Number(baseLuma) : null,
          x:Number(candidate.x), y:Number(candidate.y), area, sharpness,
          maxArea:Number(a && a.maxArea) || undefined, gridWidth, gridHeight});
      };
      const createTrack = () => ({
        id: nextTrackId++, hits: 0, consecutiveHits: 0, misses: 0, flashCycles: 0, lastPulseCycle: null,
        pupilPulseCycles: 0, lastPupilPulseCycle: null, pupilInnerGlintCycles: 0,
        lastPupilInnerGlintCycle: null, pupilBHits: 0,
        channelAHits: 0, consecutiveGlintHits: 0, consecutiveDarkBlockHits: 0, consecutiveDarkWellHits: 0,
        consecutiveDarkWellPupilHits: 0, consecutiveMicroGlintHits: 0, consecutiveWeakMicroHits: 0,
        channelBHits: 0, bChromaSum: 0, bRingSum: 0,
        channelCHits: 0, consecutiveCHits: 0, cCoreSum: 0,
        cRingSum: 0, cContrastSum: 0, cRatioSum: 0, cCircularitySum: 0, isolatedHits: 0, angularResponse: 0,
        sceneCount: 0, sceneSumX: 0, sceneSumY: 0, sceneRadius: 0, splitFrames: 0,
        mlScore: 0, mlScoreAt: 0, mlHistory: [], roiHistory: [], roiConfirmed: false, roiConfirmedAt: 0,
        glintEvents: [], angularSamples: [], hasAngularFlash: false, angularPulseAt: 0, angularPulseCount: 0,
        status: 'GRAY', redLockedUntil: 0, lastRedConfirmationToken: null,
        reason: '', hint: '', legacyOpticalRed: false
      });
      const applyMlEvidence = track => {
        pruneTrackEvidence(track, decisionTimestamp);
        const item = mlMatch(track);
        if (item && Number(decisionTimestamp) - Number(item.timestamp) >= 0 &&
            Number(decisionTimestamp) - Number(item.timestamp) <= WINDOW_MS) {
          if (track.lastMlEvidenceAt !== Number(item.timestamp) || track.lastMlEvidenceScore !== Number(item.score)) {
            track.mlHistory.push({timestamp:Number(item.timestamp), score:clamp(Number(item.score), 0, 1)});
            track.lastMlEvidenceAt = Number(item.timestamp); track.lastMlEvidenceScore = Number(item.score);
          }
          const roiConfirmed = Number(item.score) >= 0.45 &&
            (item.roiConfirmed === true || roiConfirmationFromEvidence(item.roiMetrics || item.roi));
          if (roiConfirmed) {
            track.roiHistory.push({timestamp:Number(item.timestamp), confirmed:true});
            track.roiConfirmedAt = Number(item.timestamp);
          }
        }
        const latestMl = track.mlHistory.length
          ? track.mlHistory.reduce((latest, event) => Number(event.timestamp) >= Number(latest.timestamp) ? event : latest,
            track.mlHistory[0]) : null;
        track.mlScore = latestMl ? clamp(Number(latestMl.score) || 0, 0, 1) : 0;
        track.mlScoreAt = latestMl ? Number(latestMl.timestamp) : 0;
        track.roiConfirmed = track.roiHistory.some(event => event.confirmed === true);
      };

      for (let candidateIndex = 0; candidateIndex < candidates.length; candidateIndex++) {
        const candidate = candidates[candidateIndex], sceneX = candidate.x + shiftX, sceneY = candidate.y + shiftY;
        const microPoint = candidate.evidence && candidate.evidence.A && candidate.evidence.A.weakMicroGlint;
        let best = null, bestDistance = (microPoint ? 15 : mode === 'cont' ? 20 : 16) ** 2;
        for (const track of tracks.values()) {
          if (used.has(track.id)) continue;
          const dx = sceneX - track.sceneX, dy = sceneY - track.sceneY, d2 = dx * dx + dy * dy;
          if (d2 <= bestDistance) { best = track; bestDistance = d2; }
        }
        if (!best) {
          best = createTrack();
          best.firstFrame = frameNo; best.lastFrame = frameNo; best.seen = false;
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
        const compactNeighbours = candidates.filter(other => {
          const dx = candidate.x - other.x, dy = candidate.y - other.y;
          return dx * dx + dy * dy <= 64;
        });
        const qualifiedGroup = compactNeighbours.length >= 2 && compactNeighbours.length <= 4 &&
          compactNeighbours.every(other => other.evidence &&
            (other.evidence.A && other.evidence.A.darkWellPupil ||
             other.evidence.C && other.evidence.C.innerOpticalResponse));
        best.splitFrames = crowd8[candidateIndex] > 1 && !qualifiedGroup
          ? best.splitFrames + 1 : Math.max(0, best.splitFrames - 1);
        if (candidate.isolated) best.isolatedHits++;

        const evidence = candidate.evidence || {}, a = evidence.A, b = evidence.B, c = evidence.C;
        const pulseA = !!(a && mode === 'blink' && phaseOn && a.pulseDelta != null && a.pulseDelta >= 45);
        const pulseC = !!(c && mode === 'blink' && phaseOn && c.pulseDelta != null && c.pulseDelta >= 10);
        const cycle = Number.isFinite(input.cycleId) ? input.cycleId : frameNo;
        if (pulseA || pulseC) {
          if (cycle !== best.lastPulseCycle) { best.flashCycles++; best.lastPulseCycle = cycle; }
        }
        if (pulseC && cycle !== best.lastPupilPulseCycle) {
          best.pupilPulseCycles++; best.lastPupilPulseCycle = cycle;
        }
        if (c && c.innerOpticalResponse && cycle !== best.lastPupilInnerGlintCycle) {
          best.pupilInnerGlintCycles++; best.lastPupilInnerGlintCycle = cycle;
        }
        if (a) best.channelAHits++;
        if (a && (a.isAngularPulse === true || a.angularPulse === true)) {
          best.angularPulseAt = decisionTimestamp;
          best.angularPulseCount = (best.angularPulseCount || 0) + 1;
        }
        best.consecutiveGlintHits = a && a.continuousPoint ? best.consecutiveGlintHits + 1 : 0;
        best.consecutiveDarkBlockHits = a && a.darkBlockPoint ? best.consecutiveDarkBlockHits + 1 : 0;
        best.consecutiveDarkWellHits = a && a.darkWellPoint ? best.consecutiveDarkWellHits + 1 : 0;
        best.consecutiveDarkWellPupilHits = a && a.darkWellPupil ? best.consecutiveDarkWellPupilHits + 1 : 0;
        best.consecutiveMicroGlintHits = a && a.microGlint ? best.consecutiveMicroGlintHits + 1 : 0;
        best.consecutiveWeakMicroHits = a && a.weakMicroGlint ? best.consecutiveWeakMicroHits + 1 : 0;
        if (b) { best.channelBHits++; best.bChromaSum += b.chroma; best.bRingSum += b.ringY; }
        if (b && c) best.pupilBHits++;
        if (c) {
          best.channelCHits++; best.consecutiveCHits++;
          best.cCoreSum += c.coreY; best.cRingSum += c.ringY;
          best.cContrastSum += c.contrast; best.cRatioSum += c.ringRatio; best.cCircularitySum += c.circularity;
        } else best.consecutiveCHits = 0;
        const chromaValue = b ? b.chroma : 0;
        if (gyroMagnitude >= 1.5 && best.previousFeature !== undefined &&
            (Math.abs(candidate.x - best.previousX) >= 1 || Math.abs(candidate.y - best.previousY) >= 1 ||
             Math.abs(candidate.centerY - best.previousCenterY) >= 12 ||
             Math.abs(chromaValue - best.previousChroma) >= 10)) best.angularResponse++;
        best.priority = Math.min(3, best.angularResponse);
        best.previousFeature = candidate.centerY + chromaValue;
        best.previousX = candidate.x; best.previousY = candidate.y;
        best.previousCenterY = candidate.centerY; best.previousChroma = chromaValue;
        appendAngularSample(best, candidate.peakY, candidate.x, candidate.y, input.gyroAngle);
        appendGlintEvent(best, candidate, a, c);
        linked.push({ ...candidate, trackId: best.id });
      }

      for (const [id, track] of tracks) {
        if (updated.has(id)) continue;
        track.seen = false;
        appendAngularSample(track, 0, track.x, track.y, input.gyroAngle);
        if (mode === 'blink' && !phaseOn) continue;
        track.consecutiveHits = 0; track.consecutiveCHits = 0; track.consecutiveGlintHits = 0; track.consecutiveDarkBlockHits = 0; track.consecutiveDarkWellHits = 0; track.consecutiveDarkWellPupilHits = 0; track.consecutiveMicroGlintHits = 0; track.consecutiveWeakMicroHits = 0;
        track.misses++;
        const pendingAngularPeak = Array.isArray(track.glintEvents) && track.glintEvents.some(event =>
          decisionTimestamp - Number(event.timestamp) >= 0 && decisionTimestamp - Number(event.timestamp) <= 800);
        const keepForDecisionTransition = track.status === 'RED' &&
          decisionTimestamp - Number(track.redLockedUntil) <= WINDOW_MS;
        if (track.misses > 4 && !pendingAngularPeak && !keepForDecisionTransition) tracks.delete(id);
      }
      /* R2/Y1 need a decision track even when the optical candidate is below
         threshold. Create only for a strong ML review or for a native ROI
         morphology result, never for a middling ML score by itself. */
      for (const item of mlEvidence) {
        const score = clamp(Number(item.score) || 0, 0, 1);
        const roiEvidence = item.roiConfirmed === true || roiConfirmationFromEvidence(item.roiMetrics || item.roi);
        if (!(score >= 0.65 || score >= 0.45 && roiEvidence)) continue;
        const cx = Number.isFinite(Number(item.cx)) ? Number(item.cx) :
          (Number.isFinite(Number(item.x1)) && Number.isFinite(Number(item.x2)) ? (Number(item.x1) + Number(item.x2)) * 0.5 : NaN);
        const cy = Number.isFinite(Number(item.cy)) ? Number(item.cy) :
          (Number.isFinite(Number(item.y1)) && Number.isFinite(Number(item.y2)) ? (Number(item.y1) + Number(item.y2)) * 0.5 : NaN);
        if (!Number.isFinite(cx) || !Number.isFinite(cy)) continue;
        const existing = [...tracks.values()].find(track => Math.hypot(Number(track.x) - cx, Number(track.y) - cy) <= 24);
        if (existing) continue;
        const mlTrack = createTrack();
        mlTrack.mlOnly = true; mlTrack.firstFrame = frameNo; mlTrack.lastFrame = frameNo; mlTrack.seen = true;
        mlTrack.hits = 1; mlTrack.consecutiveHits = 1; mlTrack.x = cx; mlTrack.y = cy;
        mlTrack.w = Math.max(1, Number(item.x2) - Number(item.x1) || Number(item.w) || 1);
        mlTrack.h = Math.max(1, Number(item.y2) - Number(item.y1) || Number(item.h) || 1);
        mlTrack.channels = []; mlTrack.evidence = {}; mlTrack.lastCandidate = null;
        mlTrack.sceneX = cx + shiftX; mlTrack.sceneY = cy + shiftY;
        mlTrack.sceneCount = 1; mlTrack.sceneSumX = mlTrack.sceneX; mlTrack.sceneSumY = mlTrack.sceneY;
        tracks.set(mlTrack.id, mlTrack); updated.add(mlTrack.id);
      }
      for (const track of tracks.values()) {
        applyMlEvidence(track);
        track.hasAngularFlash = checkAngularRetroReflection(track.glintEvents, decisionTimestamp, track.angularSamples);
      }

      const output = [];
      for (const track of tracks.values()) {
        const motionStable = mode === 'cont' || track.sceneRadius <= 8;
        const stable2 = track.consecutiveHits >= 2 && motionStable && track.splitFrames < 2;
        const stable3 = track.consecutiveHits >= 3 && motionStable && track.splitFrames < 2;
        const stable4 = track.consecutiveHits >= 4 && motionStable && track.splitFrames < 2;
        const stable5 = track.consecutiveHits >= 5 && motionStable && track.splitFrames < 2;
        const stable8 = track.consecutiveHits >= 8 && motionStable && track.splitFrames < 2;
        const stableForRed = mode === 'blink' && stable5;
        const averageChroma = track.channelBHits ? track.bChromaSum / track.channelBHits : 0;
        const averageBRing = track.channelBHits ? track.bRingSum / track.channelBHits : 255;
        const haloConfirmed = track.channelBHits >= 3 && averageChroma >= 24 && averageBRing < 90;
        const averageDarkY = track.channelCHits ? track.cCoreSum / track.channelCHits : 255;
        const averageCRing = track.channelCHits ? track.cRingSum / track.channelCHits : 0;
        const averageCContrast = track.channelCHits ? track.cContrastSum / track.channelCHits : 0;
        const averageCRatio = track.channelCHits ? track.cRatioSum / track.channelCHits : 0;
        const averageCircularity = track.channelCHits ? track.cCircularitySum / track.channelCHits : 0;
        const nearContinuous = mode === 'cont' && input.distanceMode === 'near';
        const farContinuous = mode === 'cont' && input.distanceMode === 'ceiling';
        const darkWellConfirmed = mode === 'cont' &&
          (farContinuous ? stable3 && track.consecutiveDarkWellPupilHits >= 3 : stable4 && track.consecutiveDarkWellPupilHits >= 4);
        const singlePixelMicro = track.evidence && track.evidence.A &&
          track.evidence.A.width * track.evidence.A.height === 1;
        const microPupilRequiredHits = singlePixelMicro ? 3 : (farContinuous ? 2 : 1);
        const microPupilObserved = mode === 'cont' && track.seen &&
          track.consecutiveMicroGlintHits >= microPupilRequiredHits;
        const microPupilRed = microPupilObserved && stable3 && track.consecutiveMicroGlintHits >= 3;
        const darkPupilConfirmed = microPupilObserved || darkWellConfirmed || track.channelCHits >= 3 && averageDarkY <= 25 &&
          averageCContrast >= (averageCRing < 50 ? 12 : input.distanceMode === 'ceiling' ? 20 : nearContinuous ? 10 : 15) - 1e-9 &&
          (averageCRing < 50 || input.distanceMode === 'ceiling' || averageCRatio + 1e-9 >= (nearContinuous ? 1.5 : 2.2)) && averageCircularity >= 0.40;
        const stablePupil = (track.consecutiveCHits >= (mode === 'cont' ? 3 : 4) || darkWellConfirmed) && motionStable &&
          track.splitFrames < 2 && darkPupilConfirmed;
        const pupilPulseConfirmed = track.pupilPulseCycles >= 1;
        const pupilInnerGlintConfirmed = track.pupilInnerGlintCycles >= 1 || darkWellConfirmed || microPupilRed;
        const pupilCoatingConfirmed = track.pupilBHits >= 1;
        const pulseConfirmed = track.flashCycles >= 3;
        const isolated = track.isolatedHits >= 3 && track.isolatedHits / Math.max(1, track.hits) >= 0.6;
        const reasons = [];
        const immediateCOrange = stablePupil;
        const pupilRed = microPupilRed || stablePupil && (track.consecutiveCHits >= 4 || darkWellConfirmed) && pupilInnerGlintConfirmed;
        if (pupilRed) reasons.push('dark-pupil+native-inner-glint');
        /* Red is reserved for optical concurrence or the explicit ML/ROI rules;
           a high ML score without a glint/ROI can only produce YELLOW. */
        track.legacyOpticalRed = !!pupilRed;
        const status = evaluateTrackStatus(track, decisionTimestamp);
        const red = pupilRed || status === 'RED';
        const hasGlint = Array.isArray(track.glintEvents) && track.glintEvents.length > 0;
        const roiConfirmed = track.roiConfirmed === true;
        const orange = immediateCOrange || microPupilObserved ||
          status === 'YELLOW' && !hasGlint && !roiConfirmed;
        // A bright point alone can be an LED, reflection or pixel defect: label it
        // as a glint, never as a confirmed pupil or a camera. In Blink mode a
        // repeated ON−OFF pulse is an independent optical candidate even when
        // the asynchronous ML worker is between tiles or scores it low. It is
        // deliberately yellow/glint-level, not a red camera verdict.
        const standalonePulseGlint = mode === 'blink' && track.consecutiveHits >= 2 && track.splitFrames < 2 &&
          track.flashCycles >= 2 && track.channelAHits >= 2 && track.isolatedHits >= 1 &&
          track.lastCandidate && track.lastCandidate.evidence && track.lastCandidate.evidence.A &&
          Number(track.lastCandidate.evidence.A.pulseDelta) >= 45;
        const hasDoGPoint = !!(track.evidence && track.evidence.A && track.evidence.A.radarDoG === true);
        const freshAngularPulse = Number.isFinite(Number(track.angularPulseAt)) &&
          decisionTimestamp - Number(track.angularPulseAt) >= 0 && decisionTimestamp - Number(track.angularPulseAt) <= 500;
        /* A radar point is a yellow candidate only while its compact return has
           an angular impulse. A static DoG peak may remain tracked internally,
           but it is deliberately gray and never draws a yellow frame. */
        const dogGlintAllowed = !hasDoGPoint || freshAngularPulse || track.hasAngularFlash === true;
        const stableGlint = dogGlintAllowed && (standalonePulseGlint || mode === 'cont' &&
          (farContinuous
            ? stable2 && (track.consecutiveGlintHits >= 2 || track.consecutiveDarkBlockHits >= 2 ||
              track.consecutiveDarkWellHits >= 2 || track.consecutiveWeakMicroHits >= 2)
            : (stable4 && track.consecutiveGlintHits >= 4 || stable3 &&
              (track.consecutiveDarkBlockHits >= 3 || track.consecutiveDarkWellHits >= 3 || track.consecutiveWeakMicroHits >= 3))));
        output.push({ id: track.id, x: track.x, y: track.y, w: track.w, h: track.h,
          hits: track.hits, consecutiveHits: track.consecutiveHits, consecutiveCHits: track.consecutiveCHits,
          mlOnly: track.mlOnly === true, misses: track.misses, sceneRadius: track.sceneRadius,
          splitFrames: track.splitFrames, channels: track.channels || [], evidence: track.evidence || {},
          centerY: track.centerY, ringY: track.ringY, contrast: track.contrast,
          flashCycles: track.flashCycles, pupilPulseCycles: track.pupilPulseCycles,
          pupilPulseConfirmed, pupilInnerGlintConfirmed,
          pupilInnerGlintCycles: track.pupilInnerGlintCycles, darkWellConfirmed, cameraPresenceConfirmed: false,
          pupilBHits: track.pupilBHits, pupilCoatingConfirmed,
          channelAHits: track.channelAHits, channelBHits: track.channelBHits, channelCHits: track.channelCHits,
          averageChroma, averageBRing, averageDarkY, averageCRing, averageCContrast, averageCRatio, averageCircularity,
          haloConfirmed, darkPupilConfirmed, pulseConfirmed, isolated, isolatedHits: track.isolatedHits,
          redReasons: reasons, evidencePairs: reasons.length,
          status, mlScore: track.mlScore || 0, mlObservations: track.mlHistory.length,
          glintEvents: track.glintEvents.slice(), hasAngularFlash: !!track.hasAngularFlash,
          angularPulse: freshAngularPulse, angularPulseCount: track.angularPulseCount || 0,
          roiConfirmed: !!track.roiConfirmed, redLockedUntil: Number(track.redLockedUntil) || 0,
          reason: track.reason || '', hint: track.hint || '',
          gyroPriority: track.priority || 0, angularResponse: track.angularResponse || 0,
          stable: stable3, glintStable: stableGlint,
          stableForPupil: stablePupil, stableForRed,
          level: red ? 'red' : orange ? 'orange' : stableGlint ? 'glint' : '?', seen: track.seen,
          lastFrame: track.lastFrame });
      }
      const levelRank = track => track.level === 'red' ? 2 : track.level === 'orange' ? 1 : 0;
      output.sort((a, b) => levelRank(b) - levelRank(a) ||
        b.gyroPriority - a.gyroPriority || b.hits - a.hits || b.contrast - a.contrast);
      const visible = output.slice(0, MAX_TRACK_INPUT);
      const visibleIds = new Set(visible.map(track => track.id));
      /* Keep every four-frame qualified C pupil in the result even when the
         general 12-track UI cap is full; it must not degrade to an unqualified ?. */
      for (const track of output) {
        if (track.consecutiveCHits < 4 || (track.level !== 'orange' && track.level !== 'red') ||
            visibleIds.has(track.id)) continue;
        visible.push(track); visibleIds.add(track.id);
      }
      return { tracks: visible, candidates: linked };
    }

    function analyzeROIs(pixels, targets) {
      const output = [];
      for (const target of targets.filter(t => t.seen && t.consecutiveHits >= 2).slice(0, 3)) {
        const radius = Math.max(5, Math.min(10, Math.ceil(Math.max(target.w || 1, target.h || 1) / 2 + 4)));
        let sumY = 0, sumY2 = 0, chromaSum = 0, edgeSum = 0, count = 0, edgeCount = 0;
        const x0 = Math.max(1, Math.floor(target.x - radius)), x1 = Math.min(WIDTH - 2, Math.ceil(target.x + radius));
        const y0 = Math.max(1, Math.floor(target.y - radius)), y1 = Math.min(HEIGHT - 2, Math.ceil(target.y + radius));
        const lum = (x, y) => {
          const p = (y * WIDTH + x) * 4;
          return 0.299 * pixels[p] + 0.587 * pixels[p + 1] + 0.114 * pixels[p + 2];
        };
        for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
          const p = (y * WIDTH + x) * 4, value = lum(x, y);
          sumY += value; sumY2 += value * value;
          chromaSum += Math.max(pixels[p], pixels[p + 1], pixels[p + 2]) -
            Math.min(pixels[p], pixels[p + 1], pixels[p + 2]);
          edgeSum += Math.hypot(lum(x + 1, y) - lum(x - 1, y), lum(x, y + 1) - lum(x, y - 1));
          count++; edgeCount++;
        }
        const meanY = count ? sumY / count : 0;
        output.push({ trackId: target.id, x: target.x, y: target.y, radius,
          meanY, lumaVariance: count ? Math.max(0, sumY2 / count - meanY * meanY) : 0,
          chromaMean: count ? chromaSum / count : 0, edgeGradientMean: edgeCount ? edgeSum / edgeCount : 0,
          diagnosticOnly: true });
      }
      return output;
    }

    function mapDetailResponsesToGrid(responses, transform) {
      if (!Array.isArray(responses)) return [];
      const map = transform || {};
      const valid = Number.isFinite(map.originX) && Number.isFinite(map.originY) &&
        Number.isFinite(map.scaleX) && map.scaleX > 0 && Number.isFinite(map.scaleY) && map.scaleY > 0;
      return valid ? responses.map(response => ({ ...response,
        gridX: map.originX + response.x * map.scaleX,
        gridY: map.originY + response.y * map.scaleY })) : responses;
    }

    // Find an independently bounded dark disk around the peak. A uniform black
    // field is intentionally rejected: a dark surround alone is not a contour.
    function microPupilContour(cx, cy) {
      const radius = 14, side = radius * 2 + 1;
      if (cx < radius || cy < radius || cx >= MICRO_SIDE - radius || cy >= MICRO_SIDE - radius) return null;
      let seed = -1, seedValue = 256;
      for (let dy = -5; dy <= 5; dy++) for (let dx = -5; dx <= 5; dx++) {
        const d2 = dx*dx + dy*dy;
        if (d2 < 4 || d2 > 25) continue;
        const value = microLuma[(cy+dy)*MICRO_SIDE+cx+dx];
        if (value < seedValue) { seedValue = value; seed = (dy+radius)*side+dx+radius; }
      }
      if (seed < 0 || seedValue > 35) return null;
      const cutoff = Math.min(35, seedValue + 6), visited = new Uint8Array(side*side);
      const queue = new Int16Array(side*side); let head=0, tail=0;
      queue[tail++] = seed; visited[seed] = 1;
      let minX=side, maxX=-1, minY=side, maxY=-1, sumX=0, sumY=0;
      while (head < tail) {
        const p = queue[head++], x=p%side, y=(p/side)|0;
        if (x===0 || y===0 || x===side-1 || y===side-1) return null;
        minX=Math.min(minX,x); maxX=Math.max(maxX,x); minY=Math.min(minY,y); maxY=Math.max(maxY,y);
        sumX+=x; sumY+=y;
        if (maxX-minX+1>25 || maxY-minY+1>25) return null;
        for (let dy=-1;dy<=1;dy++) for (let dx=-1;dx<=1;dx++) {
          if (!dx && !dy) continue;
          const np=(y+dy)*side+x+dx;
          if (!visited[np] && microLuma[(cy+y+dy-radius)*MICRO_SIDE+cx+x+dx-radius] <= cutoff) {
            visited[np]=1; queue[tail++]=np;
          }
        }
      }
      const w=maxX-minX+1, h=maxY-minY+1, aspect=w/h;
      if (w<5 || h<5 || w>25 || h>25 || aspect<0.7 || aspect>1/0.7 || tail<12) return null;
      const mx=sumX/tail, my=sumY/tail;
      if (Math.hypot(mx-radius,my-radius) > 0.5*Math.min(w,h)/2) return null;
      // The bright glint is an inner hole, not part of the outer perimeter.
      for (let yy=radius-2;yy<=radius+2;yy++) for (let xx=radius-2;xx<=radius+2;xx++) {
        const p=yy*side+xx;
        if (microLuma[(cy+yy-radius)*MICRO_SIDE+cx+xx-radius] > cutoff) visited[p]=1;
      }
      let perimeter=0;
      for (let i=0;i<tail;i++) {
        const p=queue[i];
        if (!visited[p-1]) perimeter++; if (!visited[p+1]) perimeter++;
        if (!visited[p-side]) perimeter++; if (!visited[p+side]) perimeter++;
      }
      const circularity = perimeter ? 4*Math.PI*tail/(perimeter*perimeter) : 0;
      if (circularity < .40) return null;
      const outerR = Math.max(w,h)/2 + 2, sums = new Float32Array(8), counts = new Uint16Array(8);
      for (let dy=-Math.ceil(outerR+2);dy<=Math.ceil(outerR+2);dy++) for (let dx=-Math.ceil(outerR+2);dx<=Math.ceil(outerR+2);dx++) {
        const d=Math.hypot(dx,dy); if (d<outerR || d>outerR+2) continue;
        const xx=cx+dx, yy=cy+dy;
        if (xx<0 || yy<0 || xx>=MICRO_SIDE || yy>=MICRO_SIDE) continue;
        const sec=octantFor(dx,dy); sums[sec]+=microLuma[yy*MICRO_SIDE+xx]; counts[sec]++;
      }
      let supported=0;
      for (let j=0;j<8;j++) if (counts[j] && sums[j]/counts[j] >= seedValue+8) supported++;
      if (supported < 6) return null;
      return { w, h, circularity };
    }

    // Supplemental central point-glint channel. Brightness variation and image
    // displacement are only visual cues, not proof of motion or a lens. It
    // emits a glint, never a camera confirmation, and is isolated from ML.
    function softCentralGlints(mode, transform, detailMap, input, diagnostics) {
      if (mode !== 'cont') { softMicroTracks=[]; return []; }
      const points=[];
      for (let y=112;y<208;y++) for (let x=112;x<208;x++) {
        const index=y*MICRO_SIDE+x, peak=microLuma[index];
        if (peak<75) continue;
        const gx=transform.originX+x*transform.scaleX, gy=transform.originY+y*transform.scaleY;
        if (!insideDetectionBounds(gx,gy,input.detectionBounds)) continue;
        let maximal=true;
        for(let dy=-1;dy<=1 && maximal;dy++) for(let dx=-1;dx<=1;dx++) {
          if(!dx && !dy) continue;
          const j=index+dy*MICRO_SIDE+dx, v=microLuma[j];
          if(v>peak || v===peak && j<index) {maximal=false; break;}
        }
        if(!maximal) continue;
        let sum=0,n=0,high=0,sectorSum=new Float32Array(8),sectorCount=new Uint8Array(8);
        for(let dy=-4;dy<=4;dy++) for(let dx=-4;dx<=4;dx++) {
          const r=dx*dx+dy*dy, v=microLuma[index+dy*MICRO_SIDE+dx];
          if(Math.abs(dx)<=2 && Math.abs(dy)<=2 && v>=peak*.75) high++;
          if(r>=9 && r<=16){const k=octantFor(dx,dy);sum+=v;n++;sectorSum[k]+=v;sectorCount[k]++;}
        }
        const ring=sum/n;
        if(high>5 || ring>80 || peak-ring<35 || peak<ring*1.5 ||
           sectorCount.some(n=>!n) || sectorSum.some((v,k)=>v/sectorCount[k]>95)) continue;
        points.push({x,y,gx,gy,peak,ring});
        if(points.length>2){softMicroTracks=[];diagnostics.softMicroStatus='crowded';return [];}
      }
      const used=new Set(), next=[];
      for(const p of points){
        let best=null, d2best=144;
        for(const old of softMicroTracks){ if(used.has(old.id))continue;
          const d2=(p.x-old.x)**2+(p.y-old.y)**2;
          if(d2<=d2best){best=old;d2best=d2;}}
        if(best)used.add(best.id);
        const history=(best ? best.history : []).concat([{x:p.x,y:p.y,peak:p.peak}]).slice(-6);
        const peaks=history.map(v=>v.peak), anchor=history[0];
        const t={...p,id:best?best.id:nextSoftId++,hits:best?best.hits+1:1,history,
          minPeak:Math.min(...peaks),maxPeak:Math.max(...peaks),
          travel:Math.max(...history.map(v=>Math.hypot(v.x-anchor.x,v.y-anchor.y)))};
        next.push(t);
      }
      softMicroTracks=next;diagnostics.softMicroStatus='usable';diagnostics.softMicroCandidates=points.length;
      return next.filter(t=>t.hits>=4 && t.travel>=2 && t.maxPeak-t.minPeak>=12).map(t=>({
        id:'soft-micro-'+t.id,x:(t.gx-detailMap.originX)/detailMap.scaleX,
        y:(t.gy-detailMap.originY)/detailMap.scaleY,w:5,h:5,seen:true,stable:true,
        level:'glint',darkPupilConfirmed:false,innerGlintInPupil:false,
        consecutiveHits:t.hits,peakY:t.peak,ringY:t.ring,softMicroGlint:true,cameraPresenceConfirmed:false
      }));
    }

    // Independent native 1:1 microglint pass. A dark ring and small peak are
    // optical cues, not proof that the object is a camera or a lens.
    function processMicro320(input, mode, phaseOn, diagnostics) {
      if (input.detailScanEnabled === false || !input.microPixels) {
        microTracks = []; softMicroTracks = []; diagnostics.microStatus = 'unavailable'; return [];
      }
      // Do not count dark OFF frames as missing observations or as hits.
      if (mode === 'blink' && !phaseOn) { diagnostics.microStatus = 'flash-off'; return []; }
      let pixels;
      try { pixels = pixelsView(input.microPixels); } catch (_) { pixels = null; }
      const transform = input.microGridTransform, detailMap = input.detailGridTransform;
      const validMap = m => m && Number.isFinite(m.originX) && Number.isFinite(m.originY) && m.scaleX > 0 && m.scaleY > 0;
      if (!pixels || pixels.byteLength !== MICRO_SIDE * MICRO_SIDE * 4 || !validMap(transform) || !validMap(detailMap)) {
        microTracks = []; softMicroTracks = []; diagnostics.microStatus = 'invalid-pixels-or-map'; return [];
      }
      const started = now(); let opaque = 0;
      for (let i = 0, p = 0; i < microLuma.length; i++, p += 4) {
        if (pixels[p + 3] === 0) { microLuma[i] = 255; continue; }
        opaque++; microLuma[i] = Math.round(.299 * pixels[p] + .587 * pixels[p+1] + .114 * pixels[p+2]);
      }
      if (opaque < microLuma.length * .9) { microTracks = []; softMicroTracks = []; diagnostics.microStatus = 'transparent'; return []; }
      const detections = []; let rawMicroCandidates = 0;
      for (let y = 5; y < MICRO_SIDE - 5; y++) for (let x = 5; x < MICRO_SIDE - 5; x++) {
        const index = y * MICRO_SIDE + x, peak = microLuma[index];
        if (peak < 65) continue;
        const gx = transform.originX + x * transform.scaleX, gy = transform.originY + y * transform.scaleY;
        if (!insideDetectionBounds(gx, gy, input.detectionBounds)) continue;
        let maximum = true;
        for (let dy = -1; dy <= 1 && maximum; dy++) for (let dx = -1; dx <= 1; dx++) {
          if (!dx && !dy) continue;
          const neighbor = index + dy * MICRO_SIDE + dx, value = microLuma[neighbor];
          if (value > peak || value === peak && neighbor < index) { maximum = false; break; }
        }
        if (!maximum) continue;
        let sum = 0, n = 0; const sectorSum = new Float32Array(8), sectorN = new Uint8Array(8);
        for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) {
          const r2 = dx * dx + dy * dy;
          if (r2 < 4 || r2 > 16) continue;
          const value = microLuma[(y + dy) * MICRO_SIDE + x + dx];
          const sector = octantFor(dx, dy); sum += value; n++; sectorSum[sector] += value; sectorN[sector]++;
        }
        const ring = sum / n;
        const threshold = Math.max(Math.ceil(peak * .75), Math.floor(ring) + 1);
        const patchSide = 11, patchCenter = 5;
        const visited = new Uint8Array(patchSide * patchSide), queue = new Int8Array(patchSide * patchSide);
        let head = 0, tail = 1, minX = patchCenter, maxX = patchCenter, minY = patchCenter, maxY = patchCenter;
        queue[0] = patchCenter * patchSide + patchCenter; visited[queue[0]] = 1;
        while (head < tail) {
          const p = queue[head++], px = p % patchSide, py = (p / patchSide) | 0;
          minX = Math.min(minX, px); maxX = Math.max(maxX, px);
          minY = Math.min(minY, py); maxY = Math.max(maxY, py);
          for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
            if (!dx && !dy) continue;
            const xx = px + dx, yy = py + dy;
            if (xx < 0 || xx >= patchSide || yy < 0 || yy >= patchSide) continue;
            const ni = yy * patchSide + xx;
            const yySource = y + yy - patchCenter, xxSource = x + xx - patchCenter;
            if (yySource < 0 || yySource >= MICRO_SIDE || xxSource < 0 || xxSource >= MICRO_SIDE) continue;
            if (!visited[ni] && microLuma[yySource * MICRO_SIDE + xxSource] >= threshold) {
              visited[ni] = 1; queue[tail++] = ni;
            }
          }
        }
        const peakMax = Number(input.zoom) > 1 || Number(input.nativeDetailZoom) > 1 ? 5 : 3;
        const peakWidth = maxX - minX + 1, peakHeight = maxY - minY + 1;
        if (peakWidth > peakMax || peakHeight > peakMax || tail > peakMax * peakMax) continue;
        const centerX = x + (minX + maxX) / 2 - patchCenter, centerY = y + (minY + maxY) / 2 - patchCenter;
        const centeredSectorSum = new Float32Array(8), centeredSectorN = new Uint8Array(8);
        let centeredSum = 0, centeredCount = 0;
        const cx = Math.round(centerX), cy = Math.round(centerY);
        const ringMin = Math.max(2, Math.ceil(Math.max(peakWidth, peakHeight) / 2));
        const ringMax = ringMin + 2;
        if (cx < ringMax || cy < ringMax || cx >= MICRO_SIDE-ringMax || cy >= MICRO_SIDE-ringMax) continue;
        for (let dy = -ringMax; dy <= ringMax; dy++) for (let dx = -ringMax; dx <= ringMax; dx++) {
          const r2 = dx * dx + dy * dy;
          if (r2 < ringMin * ringMin || r2 > ringMax * ringMax) continue;
          const v = microLuma[(cy + dy) * MICRO_SIDE + cx + dx], sec = octantFor(dx, dy);
          centeredSum += v; centeredCount++; centeredSectorSum[sec] += v; centeredSectorN[sec]++;
        }
        const centeredRing = centeredSum / centeredCount;
        if (centeredRing > 35 || peak < 2 * centeredRing || peak - centeredRing < 40 || centeredSectorN.some(v => !v) ||
            centeredSectorSum.some((v,j) => v / centeredSectorN[j] > 45)) continue;
        rawMicroCandidates++;
        if (rawMicroCandidates > 2) {
          microTracks = []; softMicroTracks = []; diagnostics.microStatus = 'crowded';
          diagnostics.microCandidates = rawMicroCandidates;
          diagnostics.microMs = Math.round((now() - started) * 100) / 100;
          return [];
        }
        const contour = microPupilContour(cx, cy);
        if (!contour) continue;
        const gridX = transform.originX + centerX * transform.scaleX;
        const gridY = transform.originY + centerY * transform.scaleY;
        if (!insideDetectionBounds(gridX, gridY, input.detectionBounds)) continue;
        detections.push({x: centerX, y: centerY, gx: gridX, gy: gridY, peak, ring: centeredRing, contour});
      }
      detections.sort((a,b) => (b.peak - 2*b.ring) - (a.peak - 2*a.ring));
      const next = [], used = new Set();
      for (const point of detections.slice(0, 16)) {
        let best = null, bestD2 = 15 * 15;
        for (const old of microTracks) {
          if (used.has(old.id)) continue;
          const dx = point.x - old.x, dy = point.y - old.y, d2 = dx*dx + dy*dy;
          if (d2 <= bestD2) { best = old; bestD2 = d2; }
        }
        const id = best ? best.id : nextMicroId++;
        if (best) used.add(id);
        next.push({...point, id, hits: best ? best.hits + 1 : 1});
      }
      microTracks = next;
      diagnostics.microStatus = 'usable'; diagnostics.microCandidates = detections.length;
      diagnostics.microMs = Math.round((now() - started) * 100) / 100;
      const regular = next.filter(t => t.hits >= 3).map(t => ({
        id: 'micro-' + t.id,
        x: (t.gx - detailMap.originX) / detailMap.scaleX,
        y: (t.gy - detailMap.originY) / detailMap.scaleY,
        w: t.contour.w, h: t.contour.h, level: 'red', seen: true, stable: true,
        darkPupilConfirmed: true, innerGlintInPupil: true, consecutiveHits: t.hits,
        peakY: t.peak, ringY: t.ring, cameraPresenceConfirmed: false, microOpticalCandidate: true
      }));
      return regular.concat(softCentralGlints(mode, transform, detailMap, input, diagnostics));
    }

    function processFrame(message) {
      const started = now();
      const input = message || {};
      const pixels = pixelsView(input.pixels);
      if (pixels.byteLength !== PIXELS * 4) throw new RangeError('expected a 192×144 RGBA frame');
      const mode = input.mode === 'blink' ? 'blink' : 'cont';
      const phaseOn = mode === 'cont' || !!input.phaseOn;
      if (activeMode !== null && activeMode !== mode) {
        tracks.clear(); offLuma.fill(0); offReady = false; offCycleId = null; offFrameTimestamp = null;
        if (temporalFilter) temporalFilter.reset();
        resetDetailState(); microTracks = []; softMicroTracks = []; doGHistory = []; radarDoGHistory = [];
      }
      activeMode = mode; frameNo++;
      const frameTimestamp = Number.isFinite(Number(input.frameTimestamp))
        ? Number(input.frameTimestamp) : now();
      const meanBg = fillLuma(pixels);
      const diagnostics = { frame: frameNo, mode, phaseOn, meanBg: Math.round(meanBg * 10) / 10,
        thresholdA: null, rawA: 0, rawB: 0, rawC: 0, rawDoG: 0, dogCandidates: 0, dogKept: 0,
        radarWidth: 192, radarHeight: 144, radarUsed: false, dogThreshold: 30,
        dogMaxArea: 6, dogMaxSurround: 110,
        qualifiedC: 0, sizeRejected: 0, shapeRejected: 0,
        singlePixelDeferred: 0, contrastRejected: 0, ringRejected: 0, flashRejected: 0, crowdSuppressed: 0,
        beforeCrowd: 0, afterCrowd: 0, afterTrackCap: 0,
        beforeCrowdC: 0, afterCrowdC: 0, afterTrackCapC: 0,
        channelCTracks4: 0, channelCOrangeTracks: 0, channelCRedTracks: 0, offReady: !!offReady,
        flashPairFresh: false, flashPairAgeMs: null,
        temporalEnabled: false, temporalRaw: 0, temporalKept: 0, temporalRejected: 0,
        temporalMotion: Number(input.motionMagnitude) || 0, temporalMaxGain: 0,
        detailAvailable: false, detailRejected: null, detailPixelState: 'unavailable',
        detailMeanY: null, detailSupportPercent: null,
        detailCandidates: 0, detailConfirmed: 0, detailInnerGlintSpots: 0, detailInnerGlintCandidates: 0,
        detailPupilSizeMin: MIN_NATIVE_PUPIL_SIDE, detailPupilSizeMax: MAX_NATIVE_PUPIL_SIDE,
        detailPupilCandidates: 0, detailPupilTracks: 0, detailMs: 0,
        detailCaptureMs: Number(input.detailCaptureMs) || 0,
        roiSkipped: input.roiEnabled === false };
      const nativeDetail = processNativeDetail(input, mode, phaseOn, diagnostics);
      const detailResponses = mapDetailResponsesToGrid(nativeDetail.responses, input.detailGridTransform)
        .filter(point => nativeInsideDetectionBounds(point.x, point.y, input));
      const detailPupilTracks = nativeDetail.pupilTracks
        .filter(point => nativeInsideDetectionBounds(point.x, point.y, input))
        .concat(processMicro320(input, mode, phaseOn, diagnostics));
      const recordChannelCTrackCounts = snapshot => {
        const cTracks = (snapshot && snapshot.tracks || []).filter(track =>
          Number(track.consecutiveCHits) >= 4 && track.darkPupilConfirmed);
        diagnostics.channelCTracks4 = cTracks.length;
        diagnostics.channelCOrangeTracks = cTracks.filter(track => track.level === 'orange').length;
        diagnostics.channelCRedTracks = cTracks.filter(track => track.level === 'red').length;
      };

      if (mode === 'blink' && !phaseOn) {
        offLuma.set(luma); offReady = true;
        offCycleId = Number.isFinite(Number(input.cycleId)) ? Number(input.cycleId) : null;
        offFrameTimestamp = Number.isFinite(Number(input.frameTimestamp)) ? Number(input.frameTimestamp) : null;
        diagnostics.offReady = true;
        if (temporalFilter) temporalFilter.filter([], luma, frameTimestamp, input.motionMagnitude, false, {});
        const snapshot = updateTracks([], input, mode, false);
        recordChannelCTrackCounts(snapshot);
        diagnostics.afterCrowd = 0; diagnostics.afterTrackCap = 0;
        diagnostics.baseMs = Math.round((now() - started) * 100) / 100;
        diagnostics.roiMs = 0; diagnostics.processMs = Math.round((now() - started) * 100) / 100;
        return { frame: frameNo, candidates: [], tracks: snapshot.tracks, roiDiagnostics: [],
          detailResponses, detailPupilTracks, diagnostics };
      }
      if (mode === 'cont') { offLuma.fill(0); offReady = false; offCycleId = null; offFrameTimestamp = null; }
      const queueCandidates = mode === 'cont'
        ? generateCandidates(pixels, { ...input, mode, phaseOn, detailResponses, queueOnly:true }, {}) : [];
      const rawCandidates = generateCandidates(pixels,
        { ...input, mode, phaseOn, detailResponses }, diagnostics);
      const doGCandidates = mode === 'cont' ? continuousDoGCandidates(
        { ...input, mode, phaseOn }, diagnostics) : [];
      const temporalEnabled = mode === 'cont' && !!temporalFilter &&
        (input.temporalFilter === true || Number.isFinite(Number(input.motionMagnitude)));
      let candidates = rawCandidates;
      if (temporalFilter) {
        const temporalDiagnostics = {};
        candidates = temporalFilter.filter(rawCandidates, luma, frameTimestamp,
          input.motionMagnitude, temporalEnabled, temporalDiagnostics,
          { distanceMode: input.distanceMode });
        diagnostics.temporalEnabled = temporalEnabled;
        diagnostics.temporalRaw = temporalDiagnostics.raw || 0;
        diagnostics.temporalKept = temporalDiagnostics.kept || 0;
        diagnostics.temporalRejected = temporalDiagnostics.rejected || 0;
        diagnostics.temporalMotion = temporalDiagnostics.motion || 0;
        diagnostics.temporalMaxGain = temporalDiagnostics.maxGain || 0;
      }
      /* DoG is an independent continuous-light candidate. Merge it into an
         already-kept A point when coordinates coincide, but do not let the
         temporal ON/OFF filter erase a weak spatial peak. */
      for (const dog of doGCandidates) {
        const existing = candidates.find(candidate => Math.hypot(candidate.x - dog.x, candidate.y - dog.y) <= 2);
        if (!existing) { candidates.push(dog); continue; }
        const incoming = dog.evidence && dog.evidence.A, previous = existing.evidence && existing.evidence.A;
        if (incoming && previous) {
          previous.doGPoint = true; previous.weakMicroGlint = true;
          previous.isAngularPulse = previous.isAngularPulse || incoming.isAngularPulse;
          previous.angularPulse = previous.angularPulse || incoming.angularPulse;
          previous.doGDelta = Math.max(Number(previous.doGDelta) || 0, Number(incoming.doGDelta) || 0);
        }
        existing.isDoG = true; existing.contrast = Math.max(existing.contrast, dog.contrast);
      }
      diagnostics.beforeCrowd = candidates.length;
      diagnostics.beforeCrowdC = candidates.filter(candidate => candidate.evidence && candidate.evidence.C).length;
      const isolated = suppressCrowds(candidates, diagnostics);
      diagnostics.afterCrowd = isolated.length;
      diagnostics.afterCrowdC = isolated.filter(candidate => candidate.evidence && candidate.evidence.C).length;
      const selected = applyTrackCap(isolated);
      diagnostics.afterTrackCap = selected.length;
      diagnostics.afterTrackCapC = selected.filter(candidate => candidate.evidence && candidate.evidence.C).length;
      const snapshot = updateTracks(selected, input, mode, phaseOn);
      recordChannelCTrackCounts(snapshot);
      diagnostics.baseMs = Math.round((now() - started) * 100) / 100;
      const roiStarted = now();
      const roiDiagnostics = input.roiEnabled === false ? [] : analyzeROIs(pixels, snapshot.tracks);
      diagnostics.roiMs = Math.round((now() - roiStarted) * 100) / 100;
      diagnostics.roiSkipped = input.roiEnabled === false;
      diagnostics.processMs = Math.round((now() - started) * 100) / 100;
      return { frame: frameNo, candidates: snapshot.candidates, queueCandidates, tracks: snapshot.tracks,
        roiDiagnostics, detailResponses, detailPupilTracks, diagnostics };
    }

    return { processFrame, reset, get width() { return WIDTH; }, get height() { return HEIGHT; } };
  }

  return { WIDTH, HEIGHT, DETAIL_WIDTH, DETAIL_HEIGHT, DETAIL_FLASH_DELTA,
    WINDOW_MS, RED_HOLD_MS, GLINT_AREA_MAX_GRID, GLINT_AREA_MAX_NATIVE, GLINT_SHARPNESS_MIN,
    glintAreaLimit, validateGlintGeometry, roiConfirmationFromEvidence, detectPointGlintsDoG,
    createDetector, classifyCoolColor, passesChannelCPupilContrast,
    passesChannelCPupilOrangeContrast, maxPupilComponentSide,
    checkAngularRetroReflection, evaluateTrackStatus };
});
