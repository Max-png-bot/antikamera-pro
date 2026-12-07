#!/usr/bin/env node
'use strict';
/* Synthetic regression suite and a small local timing sample for the isolated lab core. */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { performance } = require('perf_hooks');
const core = require('../site/lab-core.js');
const ROOT = path.join(__dirname, '..');
const site = path.join(ROOT, 'site');
const workerSource = fs.readFileSync(path.join(site, 'lab.worker.js'), 'utf8');
const coreSource = fs.readFileSync(path.join(site, 'lab-core.js'), 'utf8');
const labHtml = fs.readFileSync(path.join(site, 'lab.html'), 'utf8');
const W = core.WIDTH, H = core.HEIGHT;
let pass = 0, fail = 0;
function check(name, ok, detail) {
  if (ok) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (detail ? ' — ' + detail : '')); }
}
function frame(rgb = [0, 0, 0]) {
  const data = new Uint8ClampedArray(W * H * 4);
  for (let p = 0; p < data.length; p += 4) {
    data[p] = rgb[0]; data[p + 1] = rgb[1]; data[p + 2] = rgb[2]; data[p + 3] = 255;
  }
  return data;
}
function paintRect(data, cx, cy, size, rgb) {
  const left = cx - Math.floor(size / 2), top = cy - Math.floor(size / 2);
  for (let y = top; y < top + size; y++) for (let x = left; x < left + size; x++) {
    if (x < 0 || x >= W || y < 0 || y >= H) continue;
    const p = (y * W + x) * 4;
    data[p] = rgb[0]; data[p + 1] = rgb[1]; data[p + 2] = rgb[2]; data[p + 3] = 255;
  }
  return data;
}
function paintAnnulus(data, cx, cy, rgb, minD2 = 6, maxD2 = 12) {
  for (let dy = -3; dy <= 3; dy++) for (let dx = -3; dx <= 3; dx++) {
    const d2 = dx * dx + dy * dy;
    if (d2 < minD2 || d2 > maxD2) continue;
    const x = cx + dx, y = cy + dy;
    if (x < 0 || x >= W || y < 0 || y >= H) continue;
    const p = (y * W + x) * 4;
    data[p] = rgb[0]; data[p + 1] = rgb[1]; data[p + 2] = rgb[2]; data[p + 3] = 255;
  }
  return data;
}
function run(data, settings = {}) {
  const detector = core.createDetector();
  return detector.processFrame({ pixels: data, mode: 'cont', phaseOn: true, ...settings });
}
function candidateOn(result, channel) {
  return result.candidates.find(c => c.channels.includes(channel));
}

console.log('\n— лабораторное ядро 192×144 —');
check('fixed grid is exactly 192×144', W === 192 && H === 144);

const bright = run(paintRect(frame(), 96, 72, 3, [255, 255, 255]));
const brightCandidate = candidateOn(bright, 'A');
check('Channel A accepts a compact bright 3×3 flash-like point', !!brightCandidate &&
  brightCandidate.w <= 8 && brightCandidate.h <= 8 && brightCandidate.contrast >= 40);
check('Channel A reports the adaptive max(160, meanBg+70) threshold',
  bright.diagnostics.thresholdA === 160 && brightCandidate && brightCandidate.evidence.A.thresholdY === 160);
const thresholdReject = run(paintRect(frame([100, 100, 100]), 96, 72, 3, [160, 160, 160]));
check('Channel A raises its threshold with frame background mean',
  thresholdReject.diagnostics.thresholdA >= 170 && thresholdReject.candidates.length === 0);
const saturatedBackground = run(paintRect(frame([200, 200, 200]), 96, 72, 3, [255, 255, 255]));
check('Channel A does not clamp meanBg+70 to 255 on a globally bright frame',
  saturatedBackground.diagnostics.thresholdA > 255 && saturatedBackground.candidates.length === 0);
const thresholdFloor = run(paintRect(frame([30, 30, 30]), 96, 72, 3, [160, 160, 160]));
check('Channel A floor admits Y=160 when the adaptive background term is low',
  !!candidateOn(thresholdFloor, 'A'));

const tooWide = run(paintRect(frame(), 96, 72, 9, [255, 255, 255]));
check('connected-component size gate rejects a 9 px wide bright patch',
  tooWide.candidates.length === 0 && tooWide.diagnostics.sizeRejected > 0);
const lowContrastFrame = paintRect(frame(), 96, 72, 3, [160, 160, 160]);
paintAnnulus(lowContrastFrame, 96, 72, [140, 140, 140]);
const lowContrast = run(lowContrastFrame);
check('Channel A rejects a sharpness/contrast drop below 40 Y',
  lowContrast.candidates.length === 0 && lowContrast.diagnostics.contrastRejected > 0);

const offDetector = core.createDetector();
const offPixels = frame();
offDetector.processFrame({ pixels: offPixels, mode: 'blink', phaseOn: false, flashAvailable: true });
const onPixels = paintRect(frame(), 96, 72, 3, [255, 255, 255]);
const pulseResult = offDetector.processFrame({ pixels: onPixels, mode: 'blink', phaseOn: true,
  flashAvailable: true, cycleId: 1 });
const pulseCandidate = candidateOn(pulseResult, 'A');
check('blink Channel A reports a valid ON−OFF delta when an OFF frame is available',
  !!pulseCandidate && pulseCandidate.evidence.A.pulseDelta >= 45);
const offBright = paintRect(frame(), 96, 72, 3, [220, 220, 220]);
const onAlmostSame = paintRect(frame(), 96, 72, 3, [255, 255, 255]);
const diffDetector = core.createDetector();
diffDetector.processFrame({ pixels: offBright, mode: 'blink', phaseOn: false, flashAvailable: true });
const diffReject = diffDetector.processFrame({ pixels: onAlmostSame, mode: 'blink', phaseOn: true,
  flashAvailable: true, cycleId: 1 });
check('blink Channel A rejects a flash delta below 45 Y', diffReject.candidates.length === 0 &&
  diffReject.diagnostics.flashRejected > 0);

const colorFixtures = [
  { hue: 'blue', rgb: [70, 95, 145] },
  { hue: 'violet', rgb: [135, 70, 140] },
  { hue: 'green', rgb: [70, 135, 95] }
];
for (const fixture of colorFixtures) {
  const result = run(paintRect(frame(), 96, 72, 3, fixture.rgb));
  const candidate = candidateOn(result, 'B');
  check('Channel B accepts a dark-ring ' + fixture.hue + ' coating-like point',
    !!candidate && candidate.evidence.B.hue === fixture.hue && candidate.evidence.B.chroma >= 24 &&
      candidate.evidence.B.ringY < 90 && candidate.contrast >= 25);
}
const warm = run(paintRect(frame(), 96, 72, 3, [145, 100, 55]));
check('Channel B rejects warm orange/brown fabric-like color', warm.candidates.length === 0);
const neutral = run(paintRect(frame(), 96, 72, 3, [110, 110, 110]));
check('Channel B rejects neutral gray below the bright-channel threshold', neutral.candidates.length === 0);
const brightRingFrame = paintRect(frame([100, 100, 100]), 96, 72, 3, [70, 135, 180]);
const brightRing = run(brightRingFrame);
check('Channel B rejects chroma without a dark local ring (avgRingY must be <90)',
  brightRing.candidates.length === 0 && brightRing.diagnostics.ringRejected > 0);
const softFrame = paintRect(frame([70, 70, 70]), 96, 72, 3, [60, 85, 140]);
const soft = run(softFrame);
check('Channel B rejects a dark-ring point whose local contrast is below 25 Y',
  soft.candidates.length === 0 && soft.diagnostics.contrastRejected > 0);
const wideBlue = run(paintRect(frame(), 96, 72, 9, [70, 95, 145]));
check('Channel B applies the same 8 px connected-size cap',
  wideBlue.candidates.length === 0 && wideBlue.diagnostics.sizeRejected > 0);

const crowdedFrame = frame();
for (const x of [50, 70, 90]) paintRect(crowdedFrame, x, 72, 3, [255, 255, 255]);
const crowded = run(crowdedFrame);
check('anti-crowd removes every member when more than 2 candidates lie within 50 px',
  crowded.candidates.length === 0 && crowded.diagnostics.crowdSuppressed === 3);
const pairFrame = frame();
for (const x of [60, 80]) paintRect(pairFrame, x, 72, 3, [255, 255, 255]);
const pair = run(pairFrame);
check('anti-crowd keeps an isolated pair (the cutoff is strictly greater than 2)',
  pair.candidates.length === 2 && pair.diagnostics.crowdSuppressed === 0);
const sixPoints = frame();
for (const [x, y] of [[20, 20], [96, 20], [172, 20], [20, 100], [96, 100], [172, 100]])
  paintRect(sixPoints, x, y, 3, [255, 255, 255]);
const topFive = run(sixPoints);
check('at most the five highest-contrast isolated candidates reach tracking',
  topFive.candidates.length === 5 && topFive.diagnostics.afterTop5 === 5);

const haloDetector = core.createDetector();
const haloLevels = [];
for (let i = 0; i < 5; i++) {
  const result = haloDetector.processFrame({ pixels: paintRect(frame(), 96, 72, 3, [70, 95, 145]), mode: 'cont' });
  haloLevels.push(result.tracks[0] && result.tracks[0].level);
}
check('tracking shows ? for early hits, orange after 3 stable hits, red only after 5 plus B halo',
  haloLevels[0] === '?' && haloLevels[1] === '?' && haloLevels[2] === 'orange' &&
  haloLevels[3] === 'orange' && haloLevels[4] === 'red');
const gapDetector = core.createDetector(), blueSpot = paintRect(frame(), 96, 72, 3, [70, 95, 145]);
gapDetector.processFrame({ pixels: blueSpot, mode: 'cont' });
gapDetector.processFrame({ pixels: blueSpot, mode: 'cont' });
gapDetector.processFrame({ pixels: frame(), mode: 'cont' });
gapDetector.processFrame({ pixels: blueSpot, mode: 'cont' });
const afterGapTwo = gapDetector.processFrame({ pixels: blueSpot, mode: 'cont' });
const afterGapThree = gapDetector.processFrame({ pixels: blueSpot, mode: 'cont' });
let afterGapFive = null;
for (let i = 0; i < 2; i++) afterGapFive = gapDetector.processFrame({ pixels: blueSpot, mode: 'cont' });
check('orange/red stability requires 3/5 consecutive observed frames, not lifetime hits',
  afterGapTwo.tracks[0] && afterGapTwo.tracks[0].hits === 4 && afterGapTwo.tracks[0].consecutiveHits === 2 &&
    afterGapTwo.tracks[0].level === '?' && afterGapThree.tracks[0].level === 'orange' &&
    afterGapFive.tracks[0].consecutiveHits === 5 && afterGapFive.tracks[0].level === 'red');

const pulseTrackDetector = core.createDetector();
let pulseTrackResult = null;
for (let cycle = 1; cycle <= 5; cycle++) {
  pulseTrackDetector.processFrame({ pixels: frame(), mode: 'blink', phaseOn: false,
    flashAvailable: true, cycleId: cycle });
  pulseTrackResult = pulseTrackDetector.processFrame({ pixels: paintRect(frame(), 96, 72, 3, [255, 255, 255]),
    mode: 'blink', phaseOn: true, flashAvailable: true, cycleId: cycle });
}
check('red requires a stable 5-hit track plus at least 3 distinct flash-response cycles',
  pulseTrackResult && pulseTrackResult.tracks[0] && pulseTrackResult.tracks[0].level === 'red' &&
    pulseTrackResult.tracks[0].flashCycles >= 3 && pulseTrackResult.tracks[0].stableForRed);

const gyroDetector = core.createDetector();
let gyroOnly = null;
for (const value of [180, 230, 185, 235, 190, 240])
  gyroOnly = gyroDetector.processFrame({ pixels: paintRect(frame(), 96, 72, 3, [value, value, value]),
    mode: 'cont', gyroMagnitude: 20 });
check('continuous gyro/intensity response raises orange priority but cannot satisfy the red gate',
  gyroOnly.tracks[0] && gyroOnly.tracks[0].gyroPriority > 0 &&
    gyroOnly.tracks[0].level !== 'red' && !gyroOnly.tracks[0].pulseConfirmed && !gyroOnly.tracks[0].haloConfirmed);

const movedDetector = core.createDetector();
let movedResult = null;
for (let step = 0; step < 5; step++) {
  const cx = 50 + step * 5;
  movedResult = movedDetector.processFrame({ pixels: paintRect(frame(), cx, 72, 3, [70, 95, 145]),
    mode: 'cont', cameraShiftX: -step * 5, cameraShiftY: 0 });
}
check('gyro scene-shift compensation keeps a slightly moving candidate in one stable track',
  movedResult.tracks.length === 1 && movedResult.tracks[0].hits === 5 &&
    movedResult.tracks[0].sceneRadius === 0 && movedResult.tracks[0].level === 'red');

const splitFrame = frame();
paintRect(splitFrame, 80, 72, 3, [70, 95, 145]);
paintRect(splitFrame, 86, 72, 3, [70, 95, 145]);
const splitDetector = core.createDetector();
let splitResult = null;
for (let i = 0; i < 5; i++) splitResult = splitDetector.processFrame({ pixels: splitFrame, mode: 'cont' });
check('nearby splitting points can never become a stable red track',
  splitResult.tracks.length === 2 && splitResult.tracks.every(t => t.level !== 'red' && t.splitFrames >= 2));

const reducedDetector = core.createDetector();
let reducedResult = null;
for (let i = 0; i < 3; i++) reducedResult = reducedDetector.processFrame({
  pixels: paintRect(frame(), 96, 72, 3, [70, 95, 145]), mode: 'cont', reducedChecks: true,
  gyroMagnitude: 20, cameraShiftX: i * 3, cameraShiftY: 0
});
check('reduced-load mode keeps Channel B detection but disables gyro compensation and priority',
  reducedResult.diagnostics.reducedChecks && reducedResult.candidates.some(c => c.channels.includes('B')) &&
    reducedResult.tracks[0].gyroPriority === 0 && reducedResult.tracks[0].level === 'orange');

function makeWorkerHarness() {
  const replies = [];
  const workerSelf = { postMessage: message => replies.push(message) };
  const context = vm.createContext({ self: workerSelf, performance, console, Uint8Array, Uint8ClampedArray,
    Uint32Array, Int32Array, Map, Math, Number, Array, Object, String, TypeError, RangeError });
  context.importScripts = (...scripts) => {
    for (const script of scripts) {
      if (script === './lab-core.js') vm.runInContext(coreSource, context);
      else throw new Error('unexpected import ' + script);
    }
  };
  vm.runInContext(workerSource, context);
  return { self: workerSelf, replies };
}
const workerHarness = makeWorkerHarness();
const workerFrame = paintRect(frame(), 96, 72, 3, [70, 95, 145]);
workerHarness.self.onmessage({ data: { type: 'FRAME', id: 41, pixels: workerFrame.buffer,
  mode: 'cont', phaseOn: true, reducedChecks: true } });
const workerReply = workerHarness.replies[0];
check('new lab Worker accepts a transferable ArrayBuffer and executes Channel B',
  workerReply && workerReply.type === 'FRAME_RESULT' && workerReply.id === 41 &&
    workerReply.result.diagnostics.reducedChecks === true &&
    workerReply.result.candidates.some(c => c.channels.includes('B')));
check('lab page transfers the reduced RGBA ArrayBuffer, and the lab worker imports only the lab core',
  labHtml.includes('worker.postMessage(payload, [buffer])') &&
    workerSource.includes("importScripts('./lab-core.js')") && !workerSource.includes('detector-core.js'));
check('lab reports send-to-reply p95 separately from Worker compute and throttles overload',
  labHtml.includes('pushRolling(workerTimes, roundTrip)') && labHtml.includes('computeP95El') &&
    labHtml.includes('reducedChecks') && labHtml.includes('1000 / 12'));
const productionHtml = fs.readFileSync(path.join(site, 'index.html'), 'utf8');
const productionVersion = JSON.parse(fs.readFileSync(path.join(site, 'version.json'), 'utf8')).v;
check('lab remains noindex and the production app does not depend on its standalone assets',
  /name="robots" content="noindex,nofollow,noarchive"/.test(labHtml) &&
    productionHtml.includes("const APP_BUILD = '" + productionVersion + "'") &&
    !productionHtml.includes('lab-core.js') && !productionHtml.includes('lab.worker.js'));

function checkerFrame() {
  const data = frame();
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const value = ((Math.floor(x / 4) + Math.floor(y / 4)) & 1) ? 105 : 35;
    const p = (y * W + x) * 4;
    data[p] = value; data[p + 1] = value; data[p + 2] = value;
  }
  return data;
}
function bench(name, pixels, iterations = 100) {
  const detector = core.createDetector(), times = [];
  for (let i = 0; i < 10; i++) detector.processFrame({ pixels, mode: 'cont' });
  for (let i = 0; i < iterations; i++) {
    const t = performance.now(); detector.processFrame({ pixels, mode: 'cont' }); times.push(performance.now() - t);
  }
  times.sort((a, b) => a - b);
  const p50 = times[Math.floor((times.length - 1) * 0.50)];
  const p95 = times[Math.floor((times.length - 1) * 0.95)];
  console.log('  · benchmark ' + name + ': p50=' + p50.toFixed(2) + ' ms, p95=' + p95.toFixed(2) + ' ms (' + iterations + ' кадров, Node)');
}
bench('шахматная ткань/текстура', checkerFrame());
bench('точечные кандидаты', sixPoints);
console.log('\n' + (fail ? '❌' : '✅') + ' лабораторное ядро: ' + pass + ' ок, ' + fail + ' провалено');
process.exitCode = fail ? 1 : 0;
