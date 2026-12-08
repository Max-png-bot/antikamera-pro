#!/usr/bin/env node
'use strict';
/* Production detector contract: fixed-grid A/B/C signals, crowd isolation,
   scene tracks, Worker protocol, ROI-only degradation and default app wiring. */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { performance } = require('perf_hooks');
const ROOT = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(ROOT, 'site/index.html'), 'utf8');
const coreSource = fs.readFileSync(path.join(ROOT, 'site/detector-v2-core.js'), 'utf8');
const workerSource = fs.readFileSync(path.join(ROOT, 'site/detector.worker.js'), 'utf8');
const sw = fs.readFileSync(path.join(ROOT, 'site/sw.js'), 'utf8');
const packageJson = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const core = require(path.join(ROOT, 'site/detector-v2-core.js'));
const W = 192, H = 144, PIXELS = W * H;
let pass = 0, fail = 0;
const check = (name, condition, detail = '') => {
  if (condition) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (detail ? ' — ' + detail : '')); }
};
function frame(fill = 0) {
  const data = new Uint8ClampedArray(PIXELS * 4);
  for (let i = 0; i < PIXELS; i++) {
    const p = i * 4;
    data[p] = data[p + 1] = data[p + 2] = fill;
    data[p + 3] = 255;
  }
  return data;
}
function rect(data, x, y, width, height, rgb) {
  for (let yy = y; yy < y + height; yy++) for (let xx = x; xx < x + width; xx++) {
    const p = (yy * W + xx) * 4;
    data[p] = rgb[0]; data[p + 1] = rgb[1]; data[p + 2] = rgb[2]; data[p + 3] = 255;
  }
  return data;
}
function brightScene(value = 155, x = 95, y = 70, size = 3) {
  return rect(frame(10), x, y, size, size, [value, value, value]);
}
function coloredScene(rgb, x = 95, y = 70, background = 35) {
  return rect(frame(background), x, y, 3, 3, rgb);
}
function pupilScene(size = 3, background = 130) {
  return rect(frame(background), 95, 70, size, size, [15, 15, 15]);
}
function darkCoreScene(coreY, ringY, size = 3) {
  return rect(frame(ringY), 95, 70, size, size, [coreY, coreY, coreY]);
}
function onePixelPupilScene(asymmetric = false, background = 40, ringY = 40, coreY = 15) {
  const data = rect(frame(background), 95, 70, 1, 1, [coreY, coreY, coreY]);
  for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
    if (!dx && !dy) continue;
    const p = ((70 + dy) * W + 95 + dx) * 4;
    data[p] = data[p + 1] = data[p + 2] = ringY;
  }
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const dx = x - 95, dy = y - 70, d2 = dx * dx + dy * dy;
    if (d2 >= 6.25 && d2 <= 20.25) {
      const p = (y * W + x) * 4;
      const value = asymmetric && dx > 0 && dy >= 0 ? Math.min(ringY, 20) : ringY;
      data[p] = data[p + 1] = data[p + 2] = value;
    }
  }
  return data;
}
function coatedPupilScene() {
  const data = pupilScene(3, 60);
  const p = (71 * W + 98) * 4;
  data[p] = 100; data[p + 1] = 100; data[p + 2] = 114;
  return data;
}

console.log('\n— каналы и трекер —');
check('core contract is the fixed 192×144 RGBA grid', core.WIDTH === W && core.HEIGHT === H);

const dimBright = core.createDetector().processFrame({ pixels: brightScene(155), mode: 'cont', phaseOn: true });
check('channel A keeps a dim 155-level local maximum against a dark ring',
  dimBright.candidates.some(c => c.channels.includes('A')) && dimBright.diagnostics.thresholdA <= 155,
  JSON.stringify({ threshold: dimBright.diagnostics.thresholdA, rawA: dimBright.diagnostics.rawA }));

const colors = [
  { name: 'blue', rgb: [100, 75, 160] },
  { name: 'violet', rgb: [150, 70, 155] },
  { name: 'green', rgb: [70, 100, 65] }
];
for (const item of colors) {
  const result = core.createDetector().processFrame({ pixels: coloredScene(item.rgb), mode: 'cont', phaseOn: true });
  const hasHue = result.candidates.some(c => c.evidence.B && c.evidence.B.hue === item.name);
  check('channel B recognizes ' + item.name + ' coating signal at Y 50–200 over a dark ring', hasHue,
    JSON.stringify({ rawB: result.diagnostics.rawB, candidates: result.candidates.map(c => c.channels) }));
}
const lowChroma = core.createDetector().processFrame({
  pixels: coloredScene([100, 100, 114]), mode: 'cont', phaseOn: true
});
const minChromaColor = core.classifyCoolColor(100, 100, 114);
check('channel B accepts the inclusive 14-point chroma floor',
  !!minChromaColor && minChromaColor.chroma === 14 &&
    lowChroma.candidates.some(c => c.evidence.B && c.evidence.B.chroma === 14));
check('channel B accepts the lower Y boundary at 50',
  core.createDetector().processFrame({ pixels: coloredScene([48, 48, 62], 95, 70, 20),
    mode: 'cont', phaseOn: true }).candidates.some(c => c.evidence.B && c.evidence.B.peakY === 50));
check('channel B accepts the upper Y boundary at 200',
  core.createDetector().processFrame({ pixels: coloredScene([198, 198, 212]),
    mode: 'cont', phaseOn: true }).candidates.some(c => c.evidence.B && c.evidence.B.peakY === 200));
check('channel B rejects chroma below 14', !core.classifyCoolColor(100, 100, 113));

check('Channel C accepts the inclusive boundaries: difference = 15 and ring/core = 2.2',
  core.passesChannelCPupilContrast(12.5, 27.5) && core.passesChannelCPupilContrast(15, 33));
check('Channel C rejects just below the absolute-difference floor while ratio still passes',
  !core.passesChannelCPupilContrast(10, 22.49));
check('Channel C rejects just below the 2.2× ratio while absolute contrast still passes',
  !core.passesChannelCPupilContrast(15, 32.99));
const cRatioBoundary = core.createDetector().processFrame({
  pixels: darkCoreScene(17, 38), mode: 'cont', phaseOn: true
});
const cRatioCandidate = cRatioBoundary.candidates.find(c => c.evidence.C);
check('Channel C applies the adaptive contrast gate to a real 3×3 component on the 192×144 grid',
  !!cRatioCandidate && cRatioCandidate.evidence.C.coreY === 17 &&
    cRatioCandidate.evidence.C.ringY === 38 && cRatioCandidate.evidence.C.contrast === 21 &&
    cRatioCandidate.evidence.C.ringRatio > 2.2);
const cLowRatio = core.createDetector().processFrame({
  pixels: darkCoreScene(17, 37), mode: 'cont', phaseOn: true
});
check('Channel C rejects a grid candidate below 2.2× even though its absolute contrast is 20',
  !cLowRatio.candidates.some(c => c.evidence.C) && cLowRatio.diagnostics.contrastRejected > 0);
const onePixelSymmetric = core.createDetector().processFrame({
  pixels: onePixelPupilScene(false), mode: 'cont', phaseOn: true
});
const onePixelCandidate = onePixelSymmetric.candidates.find(c => c.evidence.C && c.evidence.C.area === 1);
check('Channel C permits a 1×1 core on the 192×144 grid when all four surrounding ring quadrants are symmetric',
  !!onePixelCandidate && onePixelCandidate.evidence.C.ringSymmetric &&
    onePixelCandidate.evidence.C.width === 1 && onePixelCandidate.evidence.C.height === 1);
const dimOnePixel = core.createDetector().processFrame({
  pixels: onePixelPupilScene(false, 20, 40, 15), mode: 'cont', phaseOn: true
});
check('Channel C keeps the symmetric 1×1 pupil at meanBg <35 when its local ring is clearly brighter',
  dimOnePixel.diagnostics.meanBg < 35 &&
    dimOnePixel.candidates.some(c => c.evidence.C && c.evidence.C.area === 1));
const onePixelAsymmetric = core.createDetector().processFrame({
  pixels: onePixelPupilScene(true), mode: 'cont', phaseOn: true
});
check('Channel C rejects a 1×1 core whose ring is bright on only one side',
  !onePixelAsymmetric.candidates.some(c => c.evidence.C && c.evidence.C.area === 1));

console.log('\n— dark-pupil track confidence —');
const pupilTrack = core.createDetector();
let pupilAtThree;
for (let i = 0; i < 3; i++) pupilAtThree = pupilTrack.processFrame({
  pixels: pupilScene(3), mode: 'cont', phaseOn: true
});
const pupilTrack3 = pupilAtThree.tracks.find(t => t.seen);
check('a stable Channel C track remains unconfirmed for its first 3 hits',
  !!pupilTrack3 && pupilTrack3.darkPupilConfirmed && pupilTrack3.level === '?');
const pupilAtFour = pupilTrack.processFrame({ pixels: pupilScene(3), mode: 'cont', phaseOn: true });
const pupilTrack4 = pupilAtFour.tracks.find(t => t.seen);
check('a dark-pupil-only track becomes orange ОБЪЕКТИВ? after 4 stable hits',
  !!pupilTrack4 && pupilTrack4.level === 'orange' && pupilTrack4.stableForPupil &&
    pupilTrack4.darkPupilConfirmed && !pupilTrack4.pupilPulseConfirmed && !pupilTrack4.pupilCoatingConfirmed);

function pupilPulseResult(delta) {
  const detector = core.createDetector();
  let result;
  for (let cycle = 1; cycle <= 4; cycle++) {
    detector.processFrame({ pixels: pupilScene(3, 80), mode: 'blink', phaseOn: false,
      flashAvailable: true, cycleId: cycle });
    result = detector.processFrame({ pixels: pupilScene(3, 80 + delta), mode: 'blink', phaseOn: true,
      flashAvailable: true, cycleId: cycle });
  }
  return result;
}
const pulse10Result = pupilPulseResult(10);
const pulse10Track = pulse10Result.tracks.find(t => t.seen);
check('a weak 10-level pupil-ring ON−OFF response plus 4 stable hits raises red КАМЕРА?',
  !!pulse10Track && pulse10Track.level === 'red' && pulse10Track.pupilPulseConfirmed &&
    pulse10Track.redReasons.includes('dark-pupil+weak-flash'));
const pulse9Result = pupilPulseResult(9);
const pulse9Track = pulse9Result.tracks.find(t => t.seen);
check('a 9-level pupil-ring response stays orange below the weak-flash threshold',
  !!pulse9Track && pulse9Track.level === 'orange' && !pulse9Track.pupilPulseConfirmed);

const coatedPupil4 = core.createDetector();
let coatedResult4;
for (let i = 0; i < 4; i++) coatedResult4 = coatedPupil4.processFrame({
  pixels: coatedPupilScene(), mode: 'cont', phaseOn: true
});
const coatedTrack4 = coatedResult4.tracks.find(t => t.seen);
check('same-place C+B corroboration becomes orange ОБЪЕКТИВ? after 4 stable frames, without Channel A',
  !!coatedTrack4 && coatedTrack4.level === 'orange' && coatedTrack4.pupilBHits >= 1 &&
    coatedTrack4.darkPupilConfirmed && !coatedTrack4.pupilPulseConfirmed &&
    !coatedTrack4.channels.includes('A'));
const coatedPupil8 = core.createDetector();
let coatedResult8;
for (let i = 0; i < 8; i++) coatedResult8 = coatedPupil8.processFrame({
  pixels: coatedPupilScene(), mode: 'cont', phaseOn: true
});
const coatedTrack8 = coatedResult8.tracks.find(t => t.seen);
check('same-place C+B corroboration rises to red КАМЕРА? at 8 stable frames without strong A or flash',
  !!coatedTrack8 && coatedTrack8.level === 'red' && coatedTrack8.consecutiveHits >= 8 &&
    coatedTrack8.pupilBHits >= 1 && !coatedTrack8.pupilPulseConfirmed &&
    coatedTrack8.redReasons.includes('dark-pupil+coating+8hits'),
  JSON.stringify(coatedTrack8 && { channels: coatedTrack8.channels, bHits: coatedTrack8.channelBHits,
    cHits: coatedTrack8.channelCHits, pairedB: coatedTrack8.pupilBHits, level: coatedTrack8.level }));

const pupilTooLarge = core.createDetector().processFrame({ pixels: pupilScene(9), mode: 'cont', phaseOn: true });
check('channel C excludes a dark connected core larger than 8 px before tracking',
  !pupilTooLarge.candidates.some(c => c.evidence.C) && pupilTooLarge.diagnostics.sizeRejected > 0);

const brightTooLarge = core.createDetector().processFrame({
  pixels: rect(frame(10), 90, 65, 9, 9, [210, 210, 210]), mode: 'cont', phaseOn: true
});
check('channel A also excludes an over-8-px bright component before tracking',
  !brightTooLarge.candidates.some(c => c.evidence.A) && brightTooLarge.diagnostics.sizeRejected > 0);

const noPulse = core.createDetector();
noPulse.processFrame({ pixels: brightScene(155), mode: 'blink', phaseOn: false, flashAvailable: true, cycleId: 1 });
const unchangedFlash = noPulse.processFrame({ pixels: brightScene(155), mode: 'blink', phaseOn: true,
  flashAvailable: true, cycleId: 1 });
check('channel A rejects a bright point already present in the OFF frame',
  unchangedFlash.candidates.length === 0 && unchangedFlash.diagnostics.flashRejected > 0);
const flashAdded = core.createDetector();
flashAdded.processFrame({ pixels: frame(10), mode: 'blink', phaseOn: false, flashAvailable: true, cycleId: 1 });
const flashResult = flashAdded.processFrame({ pixels: brightScene(155), mode: 'blink', phaseOn: true,
  flashAvailable: true, cycleId: 1 });
check('channel A accepts a compact ON−OFF flash response',
  flashResult.candidates.some(c => c.evidence.A && c.evidence.A.pulseDelta >= 45));

const crowdedFrame = frame(10);
rect(crowdedFrame, 48, 70, 3, 3, [210, 210, 210]);
rect(crowdedFrame, 73, 70, 3, 3, [210, 210, 210]);
rect(crowdedFrame, 98, 70, 3, 3, [210, 210, 210]);
const crowded = core.createDetector().processFrame({ pixels: crowdedFrame, mode: 'cont', phaseOn: true });
check('the complete radius-50 cluster is removed when it contains more than two candidates',
  crowded.candidates.length === 0 && crowded.diagnostics.crowdSuppressed === 3,
  JSON.stringify({ before: crowded.diagnostics.beforeCrowd, suppressed: crowded.diagnostics.crowdSuppressed }));
const pairFrame = frame(10);
rect(pairFrame, 48, 70, 3, 3, [210, 210, 210]); rect(pairFrame, 78, 70, 3, 3, [210, 210, 210]);
const pair = core.createDetector().processFrame({ pixels: pairFrame, mode: 'cont', phaseOn: true });
check('two nearby points are retained; crowd suppression starts only above two',
  pair.candidates.length === 2 && pair.diagnostics.crowdSuppressed === 0);

console.log('\n— пороги устойчивости и gyro —');
const tracked = core.createDetector();
let redAt = null, redReasons = [];
for (let cycle = 1; cycle <= 5; cycle++) {
  tracked.processFrame({ pixels: frame(10), mode: 'blink', phaseOn: false,
    flashAvailable: true, cycleId: cycle });
  const result = tracked.processFrame({ pixels: brightScene(155), mode: 'blink', phaseOn: true,
    flashAvailable: true, cycleId: cycle });
  const item = result.tracks.find(t => t.seen);
  if (item && item.level === 'red') { redAt = cycle; redReasons = item.redReasons; }
  if (cycle < 5) check('red classification remains off before five stable hit frames (cycle ' + cycle + ')',
    !result.tracks.some(t => t.level === 'red'));
}
check('red “КАМЕРА?” candidate appears only after ≥5 stable hits and at least two evidence cues',
  redAt === 5 && redReasons.length > 0 && redReasons.every(reason => reason.includes('+')),
  JSON.stringify({ redAt, redReasons }));

const movingGyro = core.createDetector();
let gyroTrack;
for (let i = 0; i < 4; i++) {
  const result = movingGyro.processFrame({ pixels: coloredScene([100, 75, 160], 95 + i, 70),
    mode: 'cont', phaseOn: true, cameraShiftX: -i, cameraShiftY: 0, gyroMagnitude: 4 });
  gyroTrack = result.tracks.find(t => t.seen) || gyroTrack;
}
check('continuous-light tracks stay orange while gyro angular response raises their priority',
  !!gyroTrack && gyroTrack.level === 'orange' && gyroTrack.gyroPriority > 0 &&
    gyroTrack.redReasons.length === 0 && gyroTrack.stableForRed === false,
  JSON.stringify(gyroTrack && { level: gyroTrack.level, gyroPriority: gyroTrack.gyroPriority,
    redReasons: gyroTrack.redReasons, stableForRed: gyroTrack.stableForRed }));

console.log('\n— ROI budget and performance —');
const fullRoi = core.createDetector(), reducedRoi = core.createDetector();
let fullResult, reducedResult;
for (let i = 0; i < 3; i++) {
  const pixels = brightScene(180);
  fullResult = fullRoi.processFrame({ pixels, mode: 'cont', phaseOn: true, roiEnabled: true });
  reducedResult = reducedRoi.processFrame({ pixels, mode: 'cont', phaseOn: true, roiEnabled: false });
}
const normalize = r => ({
  candidates: r.candidates.map(c => ({ x: c.x, y: c.y, channels: c.channels, evidence: c.evidence })),
  tracks: r.tracks.map(t => ({ id: t.id, x: t.x, y: t.y, level: t.level, consecutiveHits: t.consecutiveHits })),
  beforeCrowd: r.diagnostics.beforeCrowd, afterCrowd: r.diagnostics.afterCrowd
});
check('ROI budget reduction leaves base candidates and tracks unchanged and skips only ROI diagnostics',
  JSON.stringify(normalize(fullResult)) === JSON.stringify(normalize(reducedResult)) &&
    fullResult.roiDiagnostics.length > 0 && reducedResult.roiDiagnostics.length === 0 &&
    reducedResult.diagnostics.roiSkipped === true);

const benchmark = core.createDetector(), times = [];
for (let i = 0; i < 12; i++) benchmark.processFrame({ pixels: brightScene(180), mode: 'cont', phaseOn: true });
for (let i = 0; i < 60; i++) {
  const start = performance.now();
  benchmark.processFrame({ pixels: brightScene(180), mode: 'cont', phaseOn: true });
  times.push(performance.now() - start);
}
times.sort((a, b) => a - b);
const p95 = times[Math.floor((times.length - 1) * 0.95)];
check('synthetic 192×144 base+ROI frame processing stays below the 50 ms p95 budget', p95 < 50,
  'Node fixture p95=' + p95.toFixed(2) + ' ms (not a substitute for device testing)');
const lowLightPixels = onePixelPupilScene(false, 20, 40, 15);
const lowLightBenchmark = core.createDetector(), lowLightTimes = [];
for (let i = 0; i < 12; i++) lowLightBenchmark.processFrame({ pixels: lowLightPixels, mode: 'cont', phaseOn: true });
for (let i = 0; i < 60; i++) {
  const started = performance.now();
  lowLightBenchmark.processFrame({ pixels: lowLightPixels, mode: 'cont', phaseOn: true });
  lowLightTimes.push(performance.now() - started);
}
lowLightTimes.sort((a, b) => a - b);
const lowLightP95 = lowLightTimes[Math.floor((lowLightTimes.length - 1) * 0.95)];
check('low-light 192×144 processing with a symmetric 1×1 C core stays below 50 ms p95',
  lowLightP95 < 50, 'Node fixture p95=' + lowLightP95.toFixed(2) + ' ms (device FPS still needs field validation)');

console.log('\n— Worker и production wiring —');
class FakeContext2D {
  constructor(canvas) { this.canvas = canvas; }
  clearRect(x, y, w, h) {
    const cw = this.canvas.width, ch = this.canvas.height;
    const x0 = Math.max(0, Math.floor(x)), x1 = Math.min(cw, Math.ceil(x + w));
    const y0 = Math.max(0, Math.floor(y)), y1 = Math.min(ch, Math.ceil(y + h));
    for (let yy = y0; yy < y1; yy++) this.canvas.pixels.fill(0, (yy * cw + x0) * 4, (yy * cw + x1) * 4);
  }
  fillRect(x, y, w, h) { this.clearRect(x, y, w, h); }
  getImageData(x, y, w, h) {
    const data = new Uint8ClampedArray(w * h * 4), source = this.canvas.pixels;
    for (let yy = 0; yy < h; yy++) for (let xx = 0; xx < w; xx++) {
      const sx = x + xx, sy = y + yy;
      if (sx < 0 || sy < 0 || sx >= this.canvas.width || sy >= this.canvas.height) continue;
      const si = (sy * this.canvas.width + sx) * 4, di = (yy * w + xx) * 4;
      data.set(source.subarray(si, si + 4), di);
    }
    return { data, width: w, height: h };
  }
  drawImage(source, ...args) {
    const src = source.pixels || source._pixels;
    if (!src) throw new Error('mock ImageBitmap has no pixel data');
    let sx = 0, sy = 0, sw = source.width, sh = source.height;
    let dx = 0, dy = 0, dw = this.canvas.width, dh = this.canvas.height;
    if (args.length === 8) [sx, sy, sw, sh, dx, dy, dw, dh] = args;
    else if (args.length === 4) [dx, dy, dw, dh] = args;
    else throw new Error('unsupported drawImage call');
    for (let yy = 0; yy < dh; yy++) for (let xx = 0; xx < dw; xx++) {
      const rx = Math.max(0, Math.min(source.width - 1, Math.floor(sx + (xx / dw) * sw)));
      const ry = Math.max(0, Math.min(source.height - 1, Math.floor(sy + (yy / dh) * sh)));
      const si = (ry * source.width + rx) * 4, di = ((dy + yy) * this.canvas.width + dx + xx) * 4;
      this.canvas.pixels.set(src.subarray(si, si + 4), di);
    }
  }
}
class FakeOffscreenCanvas {
  constructor(width, height) { this.width = width; this.height = height; this.pixels = new Uint8ClampedArray(width * height * 4); this.context = new FakeContext2D(this); }
  getContext(type) { return type === '2d' ? this.context : null; }
}
class FakeBitmap {
  constructor(width, height, pixels) { this.width = width; this.height = height; this.pixels = pixels; this.closed = false; }
  close() { this.closed = true; }
}
function makeWorkerHarness(withCanvas = false) {
  const replies = [], workerSelf = { postMessage: message => replies.push(message) };
  const sandbox = { self: workerSelf, performance,
    importScripts: url => {
      if (url !== './detector-v2-core.js') throw new Error('unexpected importScripts path: ' + url);
      workerSelf.AKPDetectorV2Core = core;
    } };
  if (withCanvas) sandbox.OffscreenCanvas = FakeOffscreenCanvas;
  const context = vm.createContext(sandbox);
  vm.runInContext(workerSource, context, { filename: 'site/detector.worker.js' });
  return { workerSelf, replies };
}
const worker = makeWorkerHarness();
const workerPixels = brightScene(180);
worker.workerSelf.onmessage({ data: { type: 'PROCESS_FRAME', id: 11, epoch: 1,
  pixels: workerPixels.buffer, phaseOn: true,
  settings: { mode: 'cont', flashAvailable: false, gyroMagnitude: 0, roiEnabled: true } } });
const workerReply = worker.replies[0];
check('Worker accepts transferable RGBA ArrayBuffer and replies once with RESULT',
  !!workerReply && workerReply.type === 'RESULT' && workerReply.id === 11 &&
    workerReply.result && workerReply.result.diagnostics.rawA > 0 && !worker.replies.some(r => r.type === 'BASE_RESULT'));
check('Worker returns compact candidates/tracks, stage timings, and no frame pixels',
  !!workerReply && workerReply.result.candidates.length > 0 &&
    Number.isFinite(workerReply.workerMs) && !('pixels' in workerReply) && !('bitmap' in workerReply));
worker.workerSelf.onmessage({ data: { type: 'PROCESS_FRAME', id: 12, epoch: 1,
  pixels: new ArrayBuffer(8), phaseOn: true, settings: { mode: 'cont' } } });
check('Worker turns invalid grid size into an ERROR response rather than stalling',
  worker.replies[1] && worker.replies[1].type === 'ERROR' && worker.replies[1].id === 12);

const bitmapWorker = makeWorkerHarness(true);
const bitmap = new FakeBitmap(W, H, brightScene(180));
bitmapWorker.workerSelf.onmessage({ data: { type: 'PROCESS_FRAME', id: 21, epoch: 1,
  bitmap, phaseOn: true, map: { sx: 0, sy: 0, sw: W, sh: H, dx: 0, dy: 0, dw: W, dh: H },
  settings: { mode: 'cont', roiEnabled: false } } });
check('Worker converts a transferred ImageBitmap on its own 192×144 OffscreenCanvas and closes it',
  bitmapWorker.replies[0] && bitmapWorker.replies[0].type === 'RESULT' &&
    bitmapWorker.replies[0].result.diagnostics.rawA > 0 && bitmap.closed);

const beforeReset = worker.replies.length;
worker.workerSelf.onmessage({ data: { type: 'RESET' } });
worker.workerSelf.onmessage({ data: { type: 'PROCESS_FRAME', id: 13, epoch: 2,
  pixels: brightScene(180).buffer, phaseOn: true, settings: { mode: 'cont' } } });
check('Worker RESET clears frame/track state for the next scan epoch',
  worker.replies.length === beforeReset + 1 && worker.replies.at(-1).result.frame === 1);

check('main app loads the v2 core and runs the one-stage Worker path by default',
  html.includes('<script src="./detector-v2-core.js"></script>') &&
    html.includes("new Worker('./detector.worker.js')") && html.includes('const useV2Core = !!(workerPilot && workerPilot.isV2Mode(S.mode));') &&
    html.includes('(useV2Core ? 50 : 90)'));
check('Channel A uses the main slider as a real lower bound while keeping its dark-scene floor',
  html.includes('cycleId: S.__detectorCycleId || 0, threshold: S.threshold') &&
    coreSource.includes('Number.isFinite(configuredThreshold) ? configuredThreshold : 120') &&
    workerSource.includes('threshold: settings.threshold'));
check('Channel B uses chroma ≥14 and Y 50–200; a co-located B+C hit confirms pupil coating',
  coreSource.includes('if (chroma < 14) return null') &&
    coreSource.includes('value < 50 || value > 200') &&
    coreSource.includes('pupilCoatingConfirmed = track.pupilBHits >= 1'));
const nightPolicyMatch = html.match(/function nightPreviewPlan\([\s\S]*?\n\}/);
let nightPolicy = null;
try { if (nightPolicyMatch) nightPolicy = vm.runInNewContext('(' + nightPolicyMatch[0] + ')'); } catch (_) {}
const nightCaps = { min: 0.001, max: 0.08, step: 0.001 };
const darkBlinkPlan = nightPolicy && nightPolicy(20, 'blink', true, nightCaps, 0.01, 0.01, false);
const darkNoExposurePlan = nightPolicy && nightPolicy(20, 'blink', true, null, null, null, false);
const darkContinuousPlan = nightPolicy && nightPolicy(20, 'cont', true, nightCaps, 0.01, 0.01, false);
const brightNightPlan = nightPolicy && nightPolicy(45, 'blink', true, nightCaps, 0.033, 0.01, true);
check('low-light policy boosts the preview and requests ≤1/30 s exposure without forcing torch during blink',
  !!darkBlinkPlan && darkBlinkPlan.lowLight && darkBlinkPlan.brightness > 1 &&
    !darkBlinkPlan.continuousTorch && darkBlinkPlan.exposureTarget > 0.01 &&
    darkBlinkPlan.exposureTarget <= 1 / 30);
check('low-light preview still brightens when manual exposure is unavailable, without forcing torch during blink',
  !!darkNoExposurePlan && darkNoExposurePlan.lowLight && darkNoExposurePlan.brightness > 1 &&
    darkNoExposurePlan.exposureTarget === null && !darkNoExposurePlan.continuousTorch);
check('low-light continuous mode requests torch, while bright recovery restores the original exposure',
  !!darkContinuousPlan && darkContinuousPlan.continuousTorch && darkContinuousPlan.exposureTarget === null &&
    !!brightNightPlan && !brightNightPlan.lowLight && brightNightPlan.brightness === 1 &&
    brightNightPlan.exposureRestore === 0.01);
check('night preview starts strictly below meanBg 35, holds between 35 and 42, then releases at 42',
  !!nightPolicy && !nightPolicy(35, 'blink', true, nightCaps, 0.01, 0.01, false).lowLight &&
    nightPolicy(40, 'blink', true, nightCaps, 0.033, 0.01, true).lowLight &&
    !nightPolicy(42, 'blink', true, nightCaps, 0.033, 0.01, true).lowLight);
check('Channel C uses adaptive 2.2×/15 ring gates, permits symmetric 1×1 cores, and escalates weak pulse at delta ≥10 or C+B at 8 frames',
  coreSource.includes('ringY - coreY >= 15 - epsilon && ringY + epsilon >= coreY * 2.2') &&
    coreSource.includes('!passesChannelCPupilContrast(component.meanY, ringY)') &&
    coreSource.includes('component.area === 1 && !ringStats.symmetric') &&
    coreSource.includes('const stable4 = track.consecutiveHits >= 4') &&
    coreSource.includes('const stable8 = track.consecutiveHits >= 8') &&
    coreSource.includes('c.pulseDelta >= 10') &&
    coreSource.includes('stablePupilForRed = stable8 && darkPupilConfirmed && track.pupilBHits >= 1'));
check('worker diagnostics are reduced to a single compact, non-wrapping camera line',
  html.includes('white-space:nowrap') && html.includes('const compact = status +') &&
    html.includes('panel.textContent = compact;') && html.includes('panel.title = full;'));
check('new lens-candidate overlay label is translated and separate from the red camera label',
  html.includes("t.darkPupilConfirmed ? tr('ОБЪЕКТИВ?')") &&
    html.includes("level === 'red' ? tr('КАМЕРА?')") && html.includes('"ОБЪЕКТИВ?":"LENS?"'));
check('production integration has no URL opt-in and no abandoned two-stage message protocol',
  !html.includes('akpWorkerPilot=') && !html.includes("params.get('akpWorkerPilot')") &&
    !html.includes('BASE_RESULT') && !html.includes('AUGMENT_FRAME') &&
    !workerSource.includes('BASE_RESULT') && !workerSource.includes('AUGMENT_FRAME'));
check('bounded exposure adjustment is queued separately from blink torch toggles and guarded against stale sessions',
  html.includes("advanced: [{ exposureMode: 'manual' }]") && html.includes('await requestManualExposureLock()') &&
    html.includes("exposureTime: targetTime") && html.includes("const adv = [{ torch: on }]") &&
    html.includes('generation !== startGeneration') && html.includes('torchQ = torchQ.then(job, job)'));
check('meanBg drives a preview-only brightness filter; detector input remains raw and stop clears the lift safely',
  html.includes('updateNightPreview(state.lastResult)') && html.includes("video.style.filter = plan.lowLight ? 'brightness('") &&
    html.includes('S.exposureLocked && plan.exposureTarget != null') && html.includes('drawProcessingFrame(src, map)') &&
    html.includes("video.style.filter = ''") && html.includes("stream.getTracks().forEach(t => t.stop())"));
check('processing above 80 ms reduces only ROI diagnostics while preserving the 192×144 base pass',
  html.includes('WORKER_ENRICHMENT_LIMIT_P95_MS = 80') &&
    html.includes('state.roiReduced = true') && html.includes('roiEnabled: !state.roiReduced') &&
    coreSource.includes('input.roiEnabled === false ? [] : analyzeROIs'));
check('red overlay says “КАМЕРА?”, the orange optical-candidate label says “ОБЪЕКТИВ?”, and gyro only ranks non-C orange tracks',
  html.includes("level === 'red' ? tr('КАМЕРА?')") &&
    html.includes("t.darkPupilConfirmed ? tr('ОБЪЕКТИВ?')") &&
    html.includes('gyroPriority > 0 ?') &&
    coreSource.includes('stablePupil && (pupilPulseConfirmed || stablePupilForRed)'));
check('the obsolete “Много бликов” banner handler is removed from the active detector path',
  !html.includes("banner('Много бликов:") && !html.includes("addLog(now2(), 'ИИ: шторм бликов"));
check('PWA precache includes the production v2 core next to its Worker',
  sw.includes("'./detector-v2-core.js'") && sw.includes("'./detector.worker.js'"));
check('package test command runs the production detector contract, not obsolete two-stage Worker tests',
  packageJson.scripts.test.includes('tests/test_detector_worker_pilot.js') &&
    !packageJson.scripts.test.includes('tests/test_worker_frame_enrichment_parity.js') &&
    !packageJson.scripts.test.includes('tests/test_worker_native_bright_cores.js') &&
    !packageJson.scripts.test.includes('tests/test_worker_texture_prioritization.js'));

console.log('\n' + (fail ? '❌' : '✅') + ' итого: ' + pass + ' пройдено, ' + fail + ' провалено');
process.exit(fail ? 1 : 0);
