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
const temporalFilterApi = require(path.join(ROOT, 'site/optical-temporal-filter.js'));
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
function rgbaFrame(width, height, fill = 0) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const p = i * 4;
    data[p] = data[p + 1] = data[p + 2] = fill; data[p + 3] = 255;
  }
  return data;
}
function nativeDetailFrame(fill = 20, point = null) {
  const size = core.DETAIL_WIDTH;
  const data = rgbaFrame(size, size, fill);
  if (point) {
    const p = (point.y * size + point.x) * 4;
    data[p] = data[p + 1] = data[p + 2] = point.value; data[p + 3] = 255;
  }
  return data;
}
function nativeOvalPupilScene(width = 15, height = 9, background = 80, coreY = 40, dx = 0, dy = 0) {
  const data = nativeDetailFrame(background);
  const cx = 120 + dx + (width % 2 === 0 ? 0.5 : 0);
  const cy = 120 + dy + (height % 2 === 0 ? 0.5 : 0);
  const rx = width / 2, ry = height / 2;
  for (let y = Math.floor(cy - ry); y <= Math.ceil(cy + ry); y++)
    for (let x = Math.floor(cx - rx); x <= Math.ceil(cx + rx); x++)
      if (((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 <= 1) {
        const p = (y * core.DETAIL_WIDTH + x) * 4;
        data[p] = data[p + 1] = data[p + 2] = coreY;
      }
  return data;
}
function nativeOvalPupilWithGlintScene(value = 255) {
  const data = nativeOvalPupilScene(15, 9, 70, 40);
  const p = (120 * core.DETAIL_WIDTH + 120) * 4;
  data[p] = data[p + 1] = data[p + 2] = value;
  return data;
}
function nativeLetterHScene(coreY = 40, background = 80) {
  const data = nativeDetailFrame(background), x0 = 116, y0 = 115;
  for (let y = 0; y < 10; y++) for (let x = 0; x < 8; x++)
    if (x < 3 || x >= 5 || (y >= 4 && y < 7)) {
      const p = ((y0 + y) * core.DETAIL_WIDTH + x0 + x) * 4;
      data[p] = data[p + 1] = data[p + 2] = coreY;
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
function centeredPupilScene(size = 5, background = 80, coreY = 15) {
  const data = frame(background), startX = 96 - Math.floor(size / 2), startY = 72 - Math.floor(size / 2);
  return rect(data, startX, startY, size, size, [coreY, coreY, coreY]);
}
function pupilDiskScene(diameter = 15, background = 130, coreY = 15) {
  const data = frame(background), cx = 96, cy = 72, radius = (diameter - 1) / 2;
  for (let y = cy - radius; y <= cy + radius; y++) for (let x = cx - radius; x <= cx + radius; x++)
    if ((x - cx) ** 2 + (y - cy) ** 2 <= radius ** 2) {
      const p = (y * W + x) * 4; data[p] = data[p + 1] = data[p + 2] = coreY;
    }
  return data;
}
function pupilClusterScene(centers, diameter = 5, background = 80, coreY = 15) {
  const data = frame(background), radius = (diameter - 1) / 2;
  for (const [cx, cy] of centers) for (let y = cy - radius; y <= cy + radius; y++)
    for (let x = cx - radius; x <= cx + radius; x++)
      if ((x - cx) ** 2 + (y - cy) ** 2 <= radius ** 2) {
        const p = (y * W + x) * 4; data[p] = data[p + 1] = data[p + 2] = coreY;
      }
  return data;
}
function cCandidateUnderAStormScene() {
  const data = frame(20);
  for (const y of [10, 60, 110]) for (const x of [10, 60, 110, 160])
    rect(data, x - 1, y - 1, 3, 3, [220, 220, 220]);
  rect(data, 21, 61, 19, 19, [80, 80, 80]);
  for (let y = 68; y <= 72; y++) for (let x = 28; x <= 32; x++)
    if ((x - 30) ** 2 + (y - 70) ** 2 <= 2.5 ** 2) {
      const p = (y * W + x) * 4; data[p] = data[p + 1] = data[p + 2] = 15;
    }
  return data;
}
const canUsePulsedMatch = html.match(/function canUsePulsedLight\([\s\S]*?\n\}/);
const autoModeTrackMatch = html.match(/function autoModeForTrack\(\) \{[\s\S]*?\n  \}/);
const fallbackFpsMatch = html.match(/function shouldFallbackAutoFlashForFps\([\s\S]*?\n\}/);
let canUsePulsedLight = null, autoModeForTrack = null, shouldFallbackAutoFlashForFps = null;
try {
  if (canUsePulsedMatch) canUsePulsedLight = vm.runInNewContext('(' + canUsePulsedMatch[0] + ')');
  if (fallbackFpsMatch) shouldFallbackAutoFlashForFps = vm.runInNewContext('(' + fallbackFpsMatch[0] + ')');
  if (autoModeTrackMatch) autoModeForTrack = new Function('canUsePulsedLight', 'S',
    autoModeTrackMatch[0] + '; return autoModeForTrack;')(canUsePulsedLight, { torchOK: true, cameraFrameRate: null });
} catch (_) {}

console.log('\n— GRAY/YELLOW/RED decision state —');
check('decision constants and grid-specific glint geometry are explicit',
  core.WINDOW_MS === 1200 && core.RED_HOLD_MS === 2800 &&
  core.glintAreaLimit(192, 144) === 6 && core.glintAreaLimit(320, 240) === 15 &&
  core.validateGlintGeometry({area:6, sharpness:35}, 192, 144) &&
  !core.validateGlintGeometry({area:7, sharpness:35}, 192, 144) &&
  core.validateGlintGeometry({area:15, sharpness:35}, 320, 240) &&
  !core.validateGlintGeometry({area:15, sharpness:34}, 320, 240));
function dogLuma(fill = 40) { return new Uint8Array(W * H).fill(fill); }
function dogRect(data, x0, y0, width, height, value) {
  for (let y = y0; y < y0 + height; y++) for (let x = x0; x < x0 + width; x++) data[y * W + x] = value;
  return data;
}
const dogFirst = core.detectPointGlintsDoG(dogRect(dogLuma(), 96, 72, 2, 2, 120), W, H,
  {normalized:false});
const dogSecond = core.detectPointGlintsDoG(dogRect(dogLuma(), 96, 72, 2, 2, 160), W, H,
  {normalized:false, previous:dogFirst, motion:2});
check('Continuous Torch uses Rec.601 spatial DoG with compactness and angular-pulse gates',
  dogFirst.length === 1 && dogFirst[0].dog >= 22 && dogFirst[0].peak >= 95 &&
  dogFirst[0].area <= 12 && dogFirst[0].aspectRatio >= 0.5 && dogFirst[0].aspectRatio <= 2 &&
  dogSecond.length === 1 &&
  dogSecond[0].deltaDog >= 15 && dogSecond[0].isAngularPulse === true);
check('Continuous DoG rejects wide household highlights and non-compact shapes',
  core.detectPointGlintsDoG(dogRect(dogLuma(), 96, 72, 5, 5, 220), W, H, {normalized:false}).length === 0 &&
  core.detectPointGlintsDoG(dogRect(dogLuma(), 96, 72, 1, 3, 220), W, H, {normalized:false}).length === 0);
const continuousPointFrame = frame(40);
rect(continuousPointFrame, 96, 72, 2, 2, [160, 160, 160]);
const continuousPointResult = core.createDetector().processFrame({pixels:continuousPointFrame, mode:'cont',
  phaseOn:true, frameTimestamp:100, motionMagnitude:0, roiEnabled:false});
check('DoG runs on the full continuous frame without Flash ON/OFF pairing',
  continuousPointResult.diagnostics.rawDoG === 1 &&
  continuousPointResult.candidates.some(candidate => candidate.evidence && candidate.evidence.A &&
    candidate.evidence.A.doGPoint === true));
const broadHighlight = core.createDetector().processFrame({pixels:rect(frame(40), 90, 68, 7, 7,
  [220, 220, 220]), mode:'cont', phaseOn:true, frameTimestamp:100, motionMagnitude:0,
  roiEnabled:false, mlEvidence:[{score:0.95, x1:88, y1:66, x2:104, y2:82, timestamp:100}]});
check('a broad furniture or lamp highlight cannot become RED through ML-only association',
  !broadHighlight.tracks.some(track => track.status === 'RED'));
const y1State = {mlScore:0.70, glintEvents:[], roiConfirmed:false, status:'GRAY'};
check('Y1 high ML without optical or ROI stays YELLOW with sweep hint',
  core.evaluateTrackStatus(y1State, 100) === 'YELLOW' && y1State.hint === 'SWEEP_PHONE' &&
  y1State.reason === 'ML_ONLY_REVIEW');
const y2State = {mlScore:0.40, glintEvents:[{timestamp:100, area:1, sharpness:40, peakLuma:100,
  intensity:100, baseLuma:40, x:20, y:20}], angularSamples:[], status:'GRAY'};
check('Y2 low ML plus a non-angular glint stays YELLOW',
  core.evaluateTrackStatus(y2State, 100) === 'YELLOW' && y2State.reason === 'GLINT_NO_ANGULAR_CYCLE');
const r1State = {mlScore:0.45, glintEvents:[{timestamp:100, area:1, sharpness:40, peakLuma:100,
  intensity:100, baseLuma:40, x:20, y:20}], angularSamples:[], status:'GRAY'};
check('R1 ML 0.45 plus one valid glint becomes RED and starts a 2800 ms lock',
  core.evaluateTrackStatus(r1State, 100) === 'RED' && r1State.redLockedUntil === 2900);
const mlOnlyState = {mlScore:0.90, glintEvents:[], roiConfirmed:false, status:'GRAY'};
check('ML-only never creates RED', core.evaluateTrackStatus(mlOnlyState, 100) === 'YELLOW');
const blankFrame = frame(20);
const mlOnlyTrack = core.createDetector().processFrame({pixels:blankFrame, mode:'cont', frameTimestamp:100,
  mlEvidence:[{score:0.50, x1:90, y1:65, x2:102, y2:79, timestamp:100, roiConfirmed:true}]});
check('ML plus native ROI can create R2 without making a bare ML hit red',
  mlOnlyTrack.tracks.some(track => track.status === 'RED' && track.reason === 'ML+HALO') &&
  !core.createDetector().processFrame({pixels:blankFrame, mode:'cont', frameTimestamp:100,
    mlEvidence:[{score:0.90, x1:90, y1:65, x2:102, y2:79, timestamp:100}]}).tracks.some(track => track.status === 'RED'));
const r2State = {mlScore:0.45, roiConfirmed:true, roiConfirmedAt:100, status:'GRAY'};
check('R2 ML 0.45 plus ROI confirmation becomes RED without a 1500 ms hold',
  core.evaluateTrackStatus(r2State, 100) === 'RED' && r2State.reason === 'ML+HALO' &&
    r2State.redLockedUntil === 2900);
const r3State = {mlScore:0, glintEvents:[{timestamp:100, area:1, sharpness:40, peakLuma:120,
  intensity:120, baseLuma:60, gyroAngleAtPeak:0, x:20, y:20}],
  angularSamples:[{timestamp:50, intensity:60, x:20, y:20, gyroAngle:0},
    {timestamp:250, intensity:70, x:24, y:20, gyroAngle:0}], status:'GRAY'};
check('R3 baseline to peak to fall plus 3 px motion becomes RED at any ML score',
  core.checkAngularRetroReflection(r3State.glintEvents, 250, r3State.angularSamples) &&
  core.evaluateTrackStatus(r3State, 250) === 'RED' && r3State.reason === 'PINHOLE_FLASH');
check('an angular cycle needs the 150 ms delay and 3 px/degree movement',
  !core.checkAngularRetroReflection(r3State.glintEvents, 200,
    [{timestamp:50, intensity:60, x:20, y:20, gyroAngle:0},
      {timestamp:200, intensity:70, x:21, y:20, gyroAngle:0}]) &&
  !core.checkAngularRetroReflection(r3State.glintEvents, 250,
    [{timestamp:50, intensity:60, x:20, y:20, gyroAngle:0},
      {timestamp:250, intensity:70, x:21, y:20, gyroAngle:0}]));
const staleRedState = {mlScore:0.45, glintEvents:[{timestamp:0, area:1, sharpness:40, peakLuma:120,
  intensity:120, baseLuma:60, x:20, y:20}], angularSamples:[], status:'GRAY'};
core.evaluateTrackStatus(staleRedState, 0);
check('stale RED evidence expires instead of extending the lock forever',
  core.evaluateTrackStatus(staleRedState, 3000) === 'GRAY' && staleRedState.redLockedUntil === 2800);
const postLockMlState = {mlScore:0.70, mlScoreAt:2000, glintEvents:[{timestamp:0, area:1, sharpness:40,
  peakLuma:100, intensity:100, baseLuma:40, x:20, y:20}], angularSamples:[], status:'RED', redLockedUntil:2800,
  lastRedConfirmationToken:0};
check('after RED lock expiry the remaining high ML becomes YELLOW, not RED',
  core.evaluateTrackStatus(postLockMlState, 3000) === 'YELLOW' && postLockMlState.reason === 'ML_ONLY_REVIEW');

check('pulsed light requires torch and ≥12 reported fps; null/unknown rate defers to live frame checks',
  !!canUsePulsedLight && canUsePulsedLight(true, null) && canUsePulsedLight(true, undefined) &&
    canUsePulsedLight(true, 12) && !canUsePulsedLight(true, 11.9) &&
    !canUsePulsedLight(false, 30) && !!autoModeForTrack && autoModeForTrack() === 'blink');
check('measured auto fallback waits for six frames over 400 ms and switches only below 12 fps',
  !!shouldFallbackAutoFlashForFps && shouldFallbackAutoFlashForFps(11.9, 6, 400) &&
    !shouldFallbackAutoFlashForFps(12, 6, 500) &&
    !shouldFallbackAutoFlashForFps(10, 5, 500) &&
    !shouldFallbackAutoFlashForFps(10, 6, 399));
function letterHScene() {
  const data = frame(130), x0 = 92, y0 = 67;
  for (let y = 0; y < 10; y++) for (let x = 0; x < 8; x++)
    if (x < 3 || x >= 5 || (y >= 4 && y < 7)) {
      const p = ((y0 + y) * W + x0 + x) * 4;
      data[p] = data[p + 1] = data[p + 2] = 15;
    }
  return data;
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
  for (let y = 71; y < 73; y++) for (let x = 98; x < 100; x++) {
    const p = (y * W + x) * 4;
    data[p] = 100; data[p + 1] = 100; data[p + 2] = 114;
  }
  return data;
}

console.log('\n— каналы и трекер —');
check('the 48 slider controls optical glint only; general channel-A threshold stays independent',
  html.includes('id="gThresh" min="30" max="120" value="48"') &&
  html.includes('threshold: 120, glintThreshold:48') &&
  html.includes('S.glintThreshold = +e.target.value') &&
  html.includes('glintThreshold:S.glintThreshold || 48') &&
  coreSource.includes("const lowGlintPath=mode==='blink' && flashDiffReady") &&
  coreSource.includes('value>=glintThreshold && value<thresholdA'));
check('core contract is the fixed 192×144 RGBA grid', core.WIDTH === W && core.HEIGHT === H);

const dimBright = core.createDetector().processFrame({ pixels: brightScene(155), mode: 'cont', phaseOn: true });
check('channel A keeps a dim 155-level local maximum against a dark ring',
  dimBright.candidates.some(c => c.channels.includes('A')) && dimBright.diagnostics.thresholdA <= 155,
  JSON.stringify({ threshold: dimBright.diagnostics.thresholdA, rawA: dimBright.diagnostics.rawA }));
const weakContinuous = core.createDetector().processFrame({
  pixels: rect(frame(0), 94, 69, 3, 3, [50, 50, 50]), mode: 'cont', phaseOn: true
});
const weakContinuousA = weakContinuous.queueCandidates.find(c => c.evidence.A && c.evidence.A.weakMicroGlint && c.queueOnlyWeakGlint);
check('continuous crop queue admits a compact Y=50 glint at its 50-luma floor without lowering the tracker threshold',
  weakContinuous.diagnostics.thresholdA === 120 && !!weakContinuousA && weakContinuousA.area <= 9);
const belowWeakFloor = core.createDetector().processFrame({
  pixels: rect(frame(0), 94, 69, 3, 3, [49, 49, 49]), mode: 'cont', phaseOn: true
});
check('continuous channel A keeps Y=49 below the configured 50-luma floor',
  belowWeakFloor.diagnostics.rawA === 0);
const blinkDefault = core.createDetector().processFrame({
  pixels: rect(frame(0), 94, 69, 3, 3, [50, 50, 50]), mode: 'blink', phaseOn: true
});
check('the lower continuous threshold does not alter blink-mode thresholding',
  blinkDefault.diagnostics.thresholdA === 120);
check('compact weakMicroGlint Channel A candidates are admitted to the optical crop queue',
  html.includes('a.weakMicroGlint === true') && html.includes('Number(a.peakY) >= (S.glintThreshold || 48)'));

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
check('Channel C rejects just below the dark-ring 12-unit floor',
  !core.passesChannelCPupilContrast(10, 21.99));
check('Channel C accepts a dark ring with contrast at least 12 even below 2.2×',
  core.passesChannelCPupilContrast(15, 32.99));
check('Channel C orange gate accepts inclusive Y=45 and Δ=25 without relaxing the strict red gate',
  core.passesChannelCPupilOrangeContrast(45, 70) &&
    !core.passesChannelCPupilOrangeContrast(45, 69.99) &&
    !core.passesChannelCPupilOrangeContrast(45.01, 71));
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
check('Channel C accepts a dark grid ring below 2.2× with sufficient absolute contrast',
  cLowRatio.candidates.some(c => c.evidence.C));
const roundPupilFixture = core.createDetector().processFrame({
  pixels: pupilDiskScene(5), mode: 'cont', zoom: 1
});
check('an evenly rounded dark pupil has dark support along all 8 radial directions',
  roundPupilFixture.candidates.some(c => c.evidence.C && c.evidence.C.radialCoverage === 8 &&
    c.evidence.C.ringSymmetric));
const textHFixture = core.createDetector().processFrame({
  pixels: letterHScene(), mode: 'cont', zoom: 2.8
});
check('an H-shaped dark text mark is rejected by the 8-direction pupil silhouette gate',
  !textHFixture.candidates.some(c => c.evidence.C) && textHFixture.diagnostics.shapeRejected > 0);
check('Channel C raw telemetry counts local minima before shape/ring qualification',
  textHFixture.diagnostics.rawC > 0 && textHFixture.diagnostics.qualifiedC === 0 &&
    textHFixture.diagnostics.beforeCrowdC === 0 && textHFixture.diagnostics.afterTrackCapC === 0);
const onePixelSymmetric = core.createDetector().processFrame({
  pixels: onePixelPupilScene(false), mode: 'cont', phaseOn: true
});
check('coarse-grid Channel C defers symmetric 1×1 cores to the strict native flash-cycle path',
  !onePixelSymmetric.candidates.some(c => c.evidence.C && c.evidence.C.area === 1) &&
    onePixelSymmetric.diagnostics.singlePixelDeferred > 0);
const dimOnePixel = core.createDetector().processFrame({
  pixels: onePixelPupilScene(false, 20, 40, 15), mode: 'cont', phaseOn: true
});
check('the coarse-grid 1×1 rule is not bypassed in a dim scene',
  dimOnePixel.diagnostics.meanBg < 35 && dimOnePixel.diagnostics.singlePixelDeferred > 0 &&
    !dimOnePixel.candidates.some(c => c.evidence.C && c.evidence.C.area === 1));
const onePixelAsymmetric = core.createDetector().processFrame({
  pixels: onePixelPupilScene(true), mode: 'cont', phaseOn: true
});
check('Channel C rejects a 1×1 core whose 8-direction ring is bright on only one side',
  !onePixelAsymmetric.candidates.some(c => c.evidence.C) &&
    onePixelAsymmetric.diagnostics.shapeRejected > 0 && onePixelAsymmetric.diagnostics.singlePixelDeferred === 0);

console.log('\n— native 240×240 point-response confirmation —');
check('the secondary detail contract is 240×240 while the overview stays fixed at 192×144',
  core.WIDTH === 192 && core.HEIGHT === 144 && core.DETAIL_WIDTH === 240 && core.DETAIL_HEIGHT === 240);
function runNativePointCycles(deltas, positions = [], cycleIds = []) {
  const detector = core.createDetector(), byCycle = [];
  for (let i = 0; i < deltas.length; i++) {
    const cycleId = cycleIds[i] == null ? i + 1 : cycleIds[i];
    const pos = positions[i] || { x: 120, y: 120 };
    detector.processFrame({ pixels: frame(20), detailPixels: nativeDetailFrame(20),
      mode: 'blink', phaseOn: false, flashAvailable: true, cycleId });
    const result = detector.processFrame({ pixels: frame(20),
      detailPixels: nativeDetailFrame(20, { x: pos.x, y: pos.y, value: 20 + deltas[i] }),
      mode: 'blink', phaseOn: true, flashAvailable: true, cycleId });
    byCycle.push(result);
  }
  return byCycle;
}
const nativeBelowThreshold = runNativePointCycles([34, 34, 34]);
check('native 1×1 response below Δ35 is never emitted',
  nativeBelowThreshold.every(result => result.detailResponses.length === 0));
const nativeAtThreshold = runNativePointCycles([35, 35, 35]);
check('same native pixel at inclusive Y_on−Y_off = 35 is confirmed on its third consecutive cycle',
  nativeAtThreshold[0].detailResponses.length === 0 && nativeAtThreshold[1].detailResponses.length === 0 &&
    nativeAtThreshold[2].detailResponses.length === 1 &&
    nativeAtThreshold[2].detailResponses[0].consecutiveCycles === 3 &&
    nativeAtThreshold[2].detailResponses[0].opticalResponseConfirmed &&
    !nativeAtThreshold[2].detailResponses[0].cameraPresenceConfirmed);
const duplicateCycleDetector = core.createDetector();
let duplicateCycleResult;
for (let cycleId = 1; cycleId <= 3; cycleId++) {
  duplicateCycleDetector.processFrame({ pixels: frame(20), detailPixels: nativeDetailFrame(20),
    mode: 'blink', phaseOn: false, flashAvailable: true, cycleId });
  duplicateCycleResult = duplicateCycleDetector.processFrame({ pixels: frame(20),
    detailPixels: nativeDetailFrame(20, { x: 80, y: 80, value: 80 }),
    mode: 'blink', phaseOn: true, flashAvailable: true, cycleId });
  if (cycleId === 1) {
    duplicateCycleResult = duplicateCycleDetector.processFrame({ pixels: frame(20),
      detailPixels: nativeDetailFrame(20, { x: 80, y: 80, value: 80 }),
      mode: 'blink', phaseOn: true, flashAvailable: true, cycleId });
  }
}
check('repeated ON frames with the same cycleId cannot count as additional confirmations',
  duplicateCycleResult.detailResponses.length === 1 && duplicateCycleResult.detailResponses[0].consecutiveCycles === 3);
const nativeMoved = runNativePointCycles([50, 50, 50], [{ x: 80, y: 80 }, { x: 82, y: 80 }, { x: 80, y: 80 }]);
check('a point shifted by more than one native pixel does not carry its consecutive-cycle count',
  nativeMoved.every(result => result.detailResponses.length === 0));
const nativeJitter = runNativePointCycles([50, 50, 50], [{ x: 80, y: 80 }, { x: 81, y: 80 }, { x: 80, y: 80 }]);
check('one-pixel native-coordinate jitter still matches the same point across three consecutive cycles',
  nativeJitter[2].detailResponses.length === 1 && nativeJitter[2].detailResponses[0].consecutiveCycles === 3);
const nativeCycleGap = runNativePointCycles([50, 50, 50], [], [1, 2, 4]);
check('a missed flash-cycle ID resets the 1×1 confirmation streak',
  nativeCycleGap.every(result => result.detailResponses.length === 0));
const nativeStaleCycle = runNativePointCycles([50, 50, 50, 50], [], [1, 2, 1, 3]);
check('an out-of-order stale cycle cannot roll back or poison the native response streak',
  nativeStaleCycle[3].detailResponses.length === 1 &&
    nativeStaleCycle[3].detailResponses[0].consecutiveCycles === 3);
const noFlashDetail = core.createDetector().processFrame({ pixels: frame(20),
  detailPixels: nativeDetailFrame(20, { x: 80, y: 80, value: 100 }), mode: 'blink', phaseOn: true,
  flashAvailable: false, cycleId: 1 });
check('native point responses are not confirmed when flash control is unavailable',
  noFlashDetail.detailResponses.length === 0);

console.log('\n— native240 dark-pupil candidate —');
const nativePupilInput = (detailPixels, options = {}) => Object.assign({
  pixels: frame(20), detailPixels, mode: 'blink', detailScanEnabled: true,
  phaseOn: true, flashAvailable: false, cycleId: 1
}, options);
const nativePupilTracker = core.createDetector();
let nativePupilAt2;
for (let i = 0; i < 2; i++) nativePupilAt2 = nativePupilTracker.processFrame(
  nativePupilInput(nativeOvalPupilScene(15, 9, 70, 45)));
const nativePupilTrack2 = nativePupilAt2.detailPupilTracks[0];
check('native240 dark oval is visible as ? after 2 stable observations at the inclusive Y=45/Δ=25 limits',
  !!nativePupilTrack2 && nativePupilTrack2.level === '?' && nativePupilTrack2.consecutiveHits === 2 &&
    nativePupilAt2.diagnostics.detailPupilCandidates === 1 && nativePupilTrack2.w / nativePupilTrack2.h >= 0.55 &&
    nativePupilTrack2.w / nativePupilTrack2.h <= 1.8);
let nativePupilAt4;
for (let i = 2; i < 4; i++) nativePupilAt4 = nativePupilTracker.processFrame(
  nativePupilInput(nativeOvalPupilScene(15, 9, 70, 45)));
const nativePupilTrack4 = nativePupilAt4.detailPupilTracks[0];
check('native240 oval becomes orange ОБЪЕКТИВ? after 4 observations without any flash-glint response',
  !!nativePupilTrack4 && nativePupilTrack4.level === 'orange' && nativePupilTrack4.darkPupilConfirmed &&
    nativePupilTrack4.consecutiveHits === 4 && nativePupilTrack4.coreY <= 45 &&
    nativePupilTrack4.contrast >= 25 && nativePupilAt4.detailResponses.length === 0 &&
    nativePupilAt4.tracks.every(track => track.level !== 'red'));
const nativeBlinkPupilTracker = core.createDetector();
let nativeBlinkPupilResult;
for (let i = 0; i < 3; i++) nativeBlinkPupilResult = nativeBlinkPupilTracker.processFrame(
  nativePupilInput(nativeOvalPupilScene(15, 9, 70, 45), { phaseOn: false, flashAvailable: true, cycleId: 1 }));
const nativePupilDuringFlash = nativeBlinkPupilTracker.processFrame(
  nativePupilInput(nativeOvalPupilScene(15, 9, 70, 46), { phaseOn: true, flashAvailable: true, cycleId: 1 }));
nativeBlinkPupilResult = nativeBlinkPupilTracker.processFrame(
  nativePupilInput(nativeOvalPupilScene(15, 9, 70, 45), { phaseOn: false, flashAvailable: true, cycleId: 2 }));
check('flash-available mode counts four stable OFF observations and holds the pupil track through an unrelated ON frame',
  nativePupilDuringFlash.detailPupilTracks[0].consecutiveHits === 3 &&
    nativeBlinkPupilResult.detailPupilTracks[0].level === 'orange' &&
    nativeBlinkPupilResult.detailPupilTracks[0].consecutiveHits === 4 &&
    nativeBlinkPupilResult.detailResponses.length === 0);
const nativePupilGlintDetector = core.createDetector();
let nativePupilGlintOff;
for (let i = 0; i < 4; i++) nativePupilGlintOff = nativePupilGlintDetector.processFrame(
  nativePupilInput(nativeOvalPupilScene(15, 9, 70, 40), { phaseOn: false, flashAvailable: true, cycleId: i + 1 }));
const nativePupilGlintOnce = nativePupilGlintDetector.processFrame(
  nativePupilInput(nativeOvalPupilWithGlintScene(), { phaseOn: true, flashAvailable: true, cycleId: 5 }));
const nativePupilGlintTwice = nativePupilGlintDetector.processFrame(
  nativePupilInput(nativeOvalPupilWithGlintScene(), { phaseOn: true, flashAvailable: true, cycleId: 6 }));
check('native pupil stays orange after one transient inner glint and turns red after two ON-frame observations, never as proof',
  nativePupilGlintOff.detailPupilTracks[0].level === 'orange' &&
    nativePupilGlintOnce.detailPupilTracks[0].level === 'orange' &&
    nativePupilGlintOnce.detailPupilTracks[0].innerGlintHits === 1 &&
    nativePupilGlintTwice.detailPupilTracks[0].level === 'red' &&
    nativePupilGlintTwice.detailPupilTracks[0].innerGlintInPupil &&
    nativePupilGlintTwice.detailPupilTracks[0].innerGlintHits === 2 &&
    nativePupilGlintTwice.detailPupilTracks[0].cameraPresenceConfirmed === false);
const partlyTransparentPupil = nativeOvalPupilScene(15, 9, 70, 40);
for (let y = 0; y < 40; y++) for (let x = 0; x < 40; x++) partlyTransparentPupil[(y * 240 + x) * 4 + 3] = 0;
const partlyTransparentResult = core.createDetector().processFrame(nativePupilInput(partlyTransparentPupil));
const fullyTransparentPupil = nativeDetailFrame(0);
for (let i = 3; i < fullyTransparentPupil.length; i += 4) fullyTransparentPupil[i] = 0;
const fullyTransparentResult = core.createDetector().processFrame(nativePupilInput(fullyTransparentPupil));
check('native alpha handling ignores transparent black pixels and rejects nearly empty RGBA detail frames',
  partlyTransparentResult.diagnostics.detailPixelState === 'usable' &&
    partlyTransparentResult.diagnostics.detailPupilCandidates === 1 &&
    fullyTransparentResult.diagnostics.detailPixelState === 'transparent' &&
    fullyTransparentResult.diagnostics.detailRejected === 'transparent-pixels' &&
    fullyTransparentResult.detailPupilTracks.length === 0);
const nativeRatioHigh = core.createDetector().processFrame(nativePupilInput(nativeOvalPupilScene(18, 10, 80, 40)));
const nativeRatioLow = core.createDetector().processFrame(nativePupilInput(nativeOvalPupilScene(11, 20, 80, 40)));
check('native240 accepts inclusive 1.8:1 and 0.55:1 pupil aspect-ratio boundaries within its 15–90 px size range',
  nativeRatioHigh.diagnostics.detailPupilCandidates === 1 && nativeRatioLow.diagnostics.detailPupilCandidates === 1);
const nativeBelowMinSize = core.createDetector().processFrame(nativePupilInput(nativeOvalPupilScene(14, 9, 80, 40)));
const nativeAtMinSize = core.createDetector().processFrame(nativePupilInput(nativeOvalPupilScene(15, 9, 80, 40)));
const nativeAtMaxSize = core.createDetector().processFrame(nativePupilInput(nativeOvalPupilScene(90, 50, 80, 40)));
const nativeAboveMaxSize = core.createDetector().processFrame(nativePupilInput(nativeOvalPupilScene(92, 52, 80, 40)));
check('native240 accepts pupils from 15 through 90 px and rejects sizes below 15 or above 90',
  nativeBelowMinSize.diagnostics.detailPupilCandidates === 0 &&
    nativeAtMinSize.diagnostics.detailPupilCandidates === 1 &&
    nativeAtMaxSize.diagnostics.detailPupilCandidates === 1 &&
    nativeAboveMaxSize.diagnostics.detailPupilCandidates === 0 &&
    nativeAtMaxSize.diagnostics.detailPupilSizeMin === 15 &&
    nativeAtMaxSize.diagnostics.detailPupilSizeMax === 90);
const nativeTooBright = core.createDetector().processFrame(nativePupilInput(nativeOvalPupilScene(15, 9, 90, 46)));
const nativeLowContrast = core.createDetector().processFrame(nativePupilInput(nativeOvalPupilScene(15, 9, 69, 45)));
const nativeOutOfAspect = core.createDetector().processFrame(nativePupilInput(nativeOvalPupilScene(19, 10, 80, 40)));
check('native240 rejects core Y>45, surrounding contrast <25, and pupil aspect >1.8',
  nativeTooBright.diagnostics.detailPupilCandidates === 0 &&
    nativeLowContrast.diagnostics.detailPupilCandidates === 0 &&
    nativeOutOfAspect.diagnostics.detailPupilCandidates === 0);
const nativeH = core.createDetector().processFrame(nativePupilInput(nativeLetterHScene()));
check('native240 rejects a stable dark H-shaped mark instead of calling it an oval pupil',
  nativeH.diagnostics.detailPupilCandidates === 0 && nativeH.detailPupilTracks.length === 0);
const nativeMoving = core.createDetector();
let nativeMoveResult;
for (const shift of [0, 0, 8]) nativeMoveResult = nativeMoving.processFrame(
  nativePupilInput(nativeOvalPupilScene(15, 9, 80, 40, shift, 0)));
check('a native candidate shifted beyond the stability radius must restart its four-frame streak',
  nativeMoveResult.detailPupilTracks.length === 0 && nativeMoveResult.diagnostics.detailPupilCandidates === 1);

console.log('\n— dark-pupil track confidence —');
const pupilTrack = core.createDetector();
let pupilAtThree;
for (let i = 0; i < 3; i++) pupilAtThree = pupilTrack.processFrame({
  pixels: pupilScene(3), mode: 'cont', phaseOn: true
});
const pupilTrack3 = pupilAtThree.tracks.find(t => t.seen);
check('a qualified Channel C track becomes orange after 3 continuous frames without a glint',
  !!pupilTrack3 && pupilTrack3.darkPupilConfirmed && pupilTrack3.channelCHits === 3 &&
    pupilTrack3.consecutiveCHits === 3 && pupilTrack3.level === 'orange' &&
    !pupilTrack3.pupilInnerGlintConfirmed);
const cPriorityDetector = core.createDetector();
let cPriorityResult;
for (let i = 0; i < 4; i++) cPriorityResult = cPriorityDetector.processFrame({
  pixels: cCandidateUnderAStormScene(), mode: 'cont', phaseOn: true
});
const cPriorityTrack = cPriorityResult.tracks.find(track => track.channelCHits >= 4);
check('a qualified C pupil survives 12 higher-contrast A points and reaches orange after 4 consecutive hits',
  cPriorityResult.diagnostics.rawA === 12 && cPriorityResult.diagnostics.beforeCrowd === 13 &&
    cPriorityResult.diagnostics.afterTrackCap === 12 && cPriorityResult.diagnostics.afterTrackCapC === 1 &&
    !!cPriorityTrack && cPriorityTrack.level === 'orange' &&
    cPriorityResult.diagnostics.channelCTracks4 === 1 &&
    cPriorityResult.diagnostics.channelCOrangeTracks === 1);
const pupilAtFour = pupilTrack.processFrame({ pixels: pupilScene(3), mode: 'cont', phaseOn: true });
const pupilTrack4 = pupilAtFour.tracks.find(t => t.seen);
check('a dark-pupil-only track remains orange ОБЪЕКТИВ? after 4 stable hits',
  !!pupilTrack4 && pupilTrack4.level === 'orange' && pupilTrack4.stableForPupil &&
    pupilTrack4.darkPupilConfirmed && !pupilTrack4.pupilPulseConfirmed && !pupilTrack4.pupilCoatingConfirmed);
function channelComboResult(otherChannelFrame) {
  const detector = core.createDetector(); let result;
  for (let i = 0; i < 4; i++) result = detector.processFrame({
    pixels: pupilDiskScene(5, 80, 15), mode: 'cont', phaseOn: true
  });
  return detector.processFrame({ pixels: otherChannelFrame, mode: 'cont', phaseOn: true });
}
const cPlusA = channelComboResult(brightScene(155, 95, 70, 3));
const cPlusATrack = cPlusA.tracks.find(t => t.seen);
const cPlusB = channelComboResult(coloredScene([100, 75, 160], 95, 70, 35));
const cPlusBTrack = cPlusB.tracks.find(t => t.seen);
check('same-track C+A coincidence does not promote a dark pupil to red without an in-pupil optical response',
  !!cPlusATrack && cPlusATrack.level !== 'red' && cPlusATrack.channelAHits > 0 &&
    !cPlusATrack.redReasons.some(reason => reason.includes('channel-C+channel-A')));
check('same-track C+B coating corroboration cannot turn an otherwise unconfirmed point red',
  !!cPlusBTrack && cPlusBTrack.level !== 'red' && cPlusBTrack.channelBHits > 0 &&
    !cPlusBTrack.redReasons.some(reason => reason.includes('channel-C+channel-B')));
const firstHitCandidateDetector = core.createDetector();
const firstHitCandidateResult = firstHitCandidateDetector.processFrame({
  pixels: brightScene(155), mode: 'cont', phaseOn: true
});
const firstCHitResult = core.createDetector().processFrame({
  pixels: pupilDiskScene(5, 80, 15), mode: 'cont', phaseOn: true
});
check('accepted A and C candidates reach the overlay result on their first frame',
  firstHitCandidateResult.candidates.some(candidate => candidate.channels.includes('A')) &&
    firstCHitResult.candidates.some(candidate => candidate.channels.includes('C')) &&
    firstHitCandidateResult.tracks.some(track => track.consecutiveHits === 1));
const twoHitCandidateDetector = core.createDetector();
twoHitCandidateDetector.processFrame({ pixels: brightScene(155), mode: 'cont', phaseOn: true });
const twoHitCandidateResult = twoHitCandidateDetector.processFrame({ pixels: brightScene(155), mode: 'cont', phaseOn: true });
const twoHitCandidateTrack = twoHitCandidateResult.tracks.find(t => t.seen);
check('a tracked question-mark candidate is available for UI highlighting after 2 hits',
  !!twoHitCandidateTrack && twoHitCandidateTrack.level === '?' && twoHitCandidateTrack.consecutiveHits === 2);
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
check('a weak ring-only ON−OFF response is not enough for red without an in-pupil native glint',
  !!pulse10Track && pulse10Track.level === 'orange' && pulse10Track.pupilPulseConfirmed &&
    !pulse10Track.pupilInnerGlintConfirmed);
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
check('same-place C+B coating corroboration stays orange without a confirmed in-pupil response',
  !!coatedTrack4 && coatedTrack4.level === 'orange' && coatedTrack4.channelCHits >= 4 &&
    coatedTrack4.channelBHits >= 1 && coatedTrack4.channelAHits === 0 &&
    !coatedTrack4.redReasons.some(reason => reason.includes('channel-C+channel-B')));
const coatedPupil8 = core.createDetector();
let coatedResult8;
for (let i = 0; i < 8; i++) coatedResult8 = coatedPupil8.processFrame({
  pixels: coatedPupilScene(), mode: 'cont', phaseOn: true
});
const coatedTrack8 = coatedResult8.tracks.find(t => t.seen);
check('same-place C+B stays orange after 8 hits and never substitutes coating for an in-pupil glint',
  !!coatedTrack8 && coatedTrack8.level === 'orange' && coatedTrack8.consecutiveHits >= 8 &&
    coatedTrack8.channelCHits >= 4 && coatedTrack8.channelBHits >= 1 &&
    !coatedTrack8.pupilInnerGlintConfirmed &&
    !coatedTrack8.redReasons.some(reason => reason.includes('native-inner-glint') ||
      reason.includes('channel-C+channel-B')),
  JSON.stringify(coatedTrack8 && { channels: coatedTrack8.channels, bHits: coatedTrack8.channelBHits,
    cHits: coatedTrack8.channelCHits, pairedB: coatedTrack8.pupilBHits, level: coatedTrack8.level }));

const nativeToOverviewTest = { originX: 23.8, originY: -0.2, scaleX: 0.6, scaleY: 0.6 };
function pupilWithNativeGlint(point = { x: 120, y: 120, value: 80 }) {
  const detector = core.createDetector(); let result;
  for (let cycleId = 1; cycleId <= 5; cycleId++) {
    const base = { mode: 'blink', flashAvailable: true, detailScanEnabled: true,
      detailGridTransform: nativeToOverviewTest, zoom: 2.8, cycleId };
    detector.processFrame({ ...base, pixels: pupilDiskScene(5, 80, 15), detailPixels: nativeDetailFrame(20), phaseOn: false });
    result = detector.processFrame({ ...base, pixels: pupilDiskScene(5, 80, 15),
      detailPixels: nativeDetailFrame(20, point), phaseOn: true });
  }
  return result;
}
const pupilWithGlintResult = pupilWithNativeGlint();
const pupilWithGlintTrack = pupilWithGlintResult.tracks.find(t => t.seen);
check('a 3-cycle native flash glint mapped inside a round pupil can support red, without asserting camera presence',
  !!pupilWithGlintTrack && pupilWithGlintTrack.level === 'red' &&
    pupilWithGlintTrack.pupilInnerGlintConfirmed && pupilWithGlintTrack.pupilInnerGlintCycles >= 1 &&
    pupilWithGlintResult.detailResponses.some(point => point.opticalResponseConfirmed &&
      Math.abs(point.gridX - 96) < 0.5 && Math.abs(point.gridY - 72) < 0.5 &&
      point.cameraPresenceConfirmed === false));
const pupilMidGlint = pupilWithNativeGlint({ x: 122, y: 120, value: 80 });
const pupilEdgeGlint = pupilWithNativeGlint({ x: 123, y: 120, value: 80 });
check('overview flash response inside central 50 percent may turn red but an edge response cannot',
  pupilMidGlint.tracks.some(t => t.seen && t.level === 'red' && t.pupilInnerGlintConfirmed) &&
  pupilEdgeGlint.tracks.some(t => t.seen && t.level === 'orange' && !t.pupilInnerGlintConfirmed));
const pupilWithOutsideGlint = pupilWithNativeGlint({ x: 170, y: 120, value: 80 });
const pupilOutsideGlintTrack = pupilWithOutsideGlint.tracks.find(t => t.seen);
check('a repeated native glint outside the dark pupil cannot promote its track above orange',
  !!pupilOutsideGlintTrack && pupilOutsideGlintTrack.level === 'orange' &&
    !pupilOutsideGlintTrack.pupilInnerGlintConfirmed);
const pupilNearOutsideGlint = pupilWithNativeGlint({ x: 123, y: 123, value: 80 });
const pupilNearOutsideGlintTrack = pupilNearOutsideGlint.tracks.find(t => t.seen);
check('a native glint in the pupil bounding-box corner but outside its dark pixels stays orange',
  !!pupilNearOutsideGlintTrack && pupilNearOutsideGlintTrack.level === 'orange' &&
    !pupilNearOutsideGlintTrack.pupilInnerGlintConfirmed);

const pupilTooLarge = core.createDetector().processFrame({ pixels: pupilScene(17), mode: 'cont', phaseOn: true });
check('the black-pupil path rejects components beyond its 15 px baseline cap',
  !pupilTooLarge.candidates.some(c => c.evidence.C) && pupilTooLarge.diagnostics.sizeRejected > 0 &&
    pupilTooLarge.diagnostics.pupilSizeLimit === 15);
const scaledPupilBase = core.createDetector().processFrame({
  pixels: pupilDiskScene(19), mode: 'cont', zoom: 1
});
const scaledPupilZoom = core.createDetector().processFrame({
  pixels: pupilDiskScene(19), mode: 'cont', zoom: 2.8
});
check('the dark-pupil size cap scales as round(15×zoom): 15 px at 1× and 42 px at 2.8×',
  core.maxPupilComponentSide(1) === 15 && core.maxPupilComponentSide(2.8) === 42 &&
    !scaledPupilBase.candidates.some(c => c.evidence.C) &&
    scaledPupilZoom.candidates.some(c => c.evidence.C && c.evidence.C.width === 19) &&
    scaledPupilZoom.diagnostics.pupilSizeLimit === 42);
const largeZoomedPupil = core.createDetector().processFrame({
  pixels: pupilDiskScene(35), mode: 'cont', zoom: 1.5
});
check('continuous zoom permits a 35 px pupil even at 1.5×',
  largeZoomedPupil.diagnostics.pupilSizeLimit === 35 &&
  largeZoomedPupil.candidates.some(c => c.evidence.C && c.evidence.C.width === 35));
const largeGlintScene = pupilDiskScene(35);
rect(largeGlintScene, 96, 72, 1, 1, [255, 255, 255]);
const largeGlintDetector = core.createDetector();
let largeGlintResult;
for (let i = 0; i < 8; i++) largeGlintResult = largeGlintDetector.processFrame({
  pixels: largeGlintScene, mode: 'cont', zoom: 1.5, phaseOn: true, flashAvailable: false
});
check('35 px pupil with central glint can become a candidate in continuous mode',
  largeGlintResult.tracks.some(t => t.level === 'orange' || t.level === 'red'));
const scaledPupilOver = core.createDetector().processFrame({
  pixels: pupilDiskScene(43), mode: 'cont', zoom: 2.8
});
check('a circular pupil still exceeds the zoom-scaled cap when its diameter is 43 px',
  !scaledPupilOver.candidates.some(c => c.evidence.C) && scaledPupilOver.diagnostics.sizeRejected > 0);

// Unevenly lit 29px pupil like the measured 2.798× screenshot. Bright
// texture nearby must not suppress the independently qualified C pupil.
const unevenLens = pupilDiskScene(29, 100, 12);
for (let y = 52; y < 93; y++) for (let x = 76; x < 96; x++) {
  const p = (y * W + x) * 4;
  if (unevenLens[p] > 12) unevenLens[p] = unevenLens[p+1] = unevenLens[p+2] = 37;
}
const unevenDetector = core.createDetector(); let unevenResult;
for (let i = 0; i < 4; i++) unevenResult = unevenDetector.processFrame({pixels: unevenLens, mode: 'cont', zoom: 2.798});
check('29 px pupil in uneven light passes C to an orange box without a flash pulse',
  unevenResult.diagnostics.qualifiedC > 0 && unevenResult.diagnostics.afterTrackCapC > 0 &&
    unevenResult.tracks.some(t => t.level === 'orange' && t.darkPupilConfirmed));
check('dark native contrast threshold is conditional, not applied to bright scenes',
  core.passesChannelCPupilOrangeContrast(10, 22, true) &&
    !core.passesChannelCPupilOrangeContrast(10, 22, false) &&
    !core.passesChannelCPupilOrangeContrast(10, 21, true));
const darkNative = nativeOvalPupilScene(19, 19, 46, 30);
for (let y = 0; y < 240; y++) for (let x = 0; x < 240; x++) {
  if (Math.abs(x - 120) > 24 || Math.abs(y - 120) > 24) {
    const p = (y * 240 + x) * 4;
    darkNative[p] = darkNative[p+1] = darkNative[p+2] = 10;
  }
}
const darkNativeDetector = core.createDetector(); let darkNativeResult;
for (let i = 0; i < 4; i++) darkNativeResult = darkNativeDetector.processFrame(nativePupilInput(darkNative));
check('low support native crop tracks a 16-level contrast pupil to orange without a pulse',
  darkNativeResult.diagnostics.detailSupportPercent < 50 &&
    darkNativeResult.detailPupilTracks.some(t => t.level === 'orange' && t.contrast < 25));


// Pixel sizes in the crop are already magnified; high camera zoom must not
// raise the 15 px minimum and reject a small but visible 19 px pupil.
const darkNativeGlint = darkNative.slice();
const darkGlintPixel = (120 * 240 + 120) * 4;
darkNativeGlint[darkGlintPixel] = darkNativeGlint[darkGlintPixel + 1] = darkNativeGlint[darkGlintPixel + 2] = 100;
const zoomNativeDetector = core.createDetector(); let zoomNativeResult;
for (let i = 0; i < 4; i++) zoomNativeResult = zoomNativeDetector.processFrame(
  nativePupilInput(darkNativeGlint, { nativeDetailZoom: 2.798 }));
check('a dim repeated glint inside a small dark pupil survives 2.798× native zoom',
  zoomNativeResult.diagnostics.detailPupilSizeMin === 15 &&
  zoomNativeResult.diagnostics.detailInnerGlintSpots > 0 &&
  zoomNativeResult.detailPupilTracks.some(t => t.level === 'red' && t.cameraPresenceConfirmed === false));
check('C-specific rejection diagnostics account for each raw minimum independently of A/B',
  unevenResult.diagnostics.rawC === unevenResult.diagnostics.qualifiedC +
    unevenResult.diagnostics.cSizeRejected + unevenResult.diagnostics.cShapeRejected +
    unevenResult.diagnostics.cContrastRejected + unevenResult.diagnostics.cRingRejected +
    unevenResult.diagnostics.cSingleDeferred);

const nearLowContrast = core.createDetector(), farLowContrast = core.createDetector();
let nearLowResult, farLowResult;
for (let i = 0; i < 4; i++) {
  nearLowResult = nearLowContrast.processFrame({pixels: darkCoreScene(22, 38), mode: 'cont', distanceMode: 'near'});
  farLowResult = farLowContrast.processFrame({pixels: darkCoreScene(22, 38), mode: 'cont', distanceMode: 'ceiling'});
}
check('both distance modes accept stable pupils with 12+ contrast on dark rings',
  nearLowResult.tracks.some(t => t.level === 'orange' && t.darkPupilConfirmed) &&
    farLowResult.tracks.some(t => t.level === 'orange' && t.darkPupilConfirmed));
for (const size of [1, 2, 3, 4]) {
  const detector = core.createDetector(); let result;
  for (let i = 1; i <= 4; i++) {
    result = detector.processFrame({pixels: rect(frame(50), 95, 70, size, size, [200, 200, 200]), mode: 'cont', distanceMode: 'near'});
    if (i < 4) check('a bright '+size+'px point is not RED before four frames ('+i+')',
      !result.tracks.some(t => t.level === 'red'));
  }
  check('a stable '+size+'px bright point on dark surround is only labeled as a glint',
    result.tracks.some(t => t.level === 'glint' && !t.darkPupilConfirmed && !t.pupilInnerGlintConfirmed) &&
      !result.tracks.some(t => t.level === 'red'));
}
const weakPoint = core.createDetector(); let weakResult;
for (let i = 0; i < 4; i++) weakResult = weakPoint.processFrame({ pixels: rect(frame(50), 95, 70, 1, 1, [189, 189, 189]), mode: 'cont' });
check('one-pixel point below Y=190 is not promoted to a glint', !weakResult.tracks.some(t => t.level === 'glint'));
for (const size of [1, 2, 3, 4]) {
  const detector = core.createDetector(); let result;
  for (let i = 1; i <= 3; i++) {
    result = detector.processFrame({ pixels: rect(frame(10), 95, 70, size, size, [110, 110, 110]),
      mode: 'cont', threshold: 200 });
    if (i < 3) check('moderate dark-block '+size+'px glint remains provisional at '+i+' frames',
      !result.tracks.some(t => t.level === 'glint'));
  }
  check('moderate dark-block '+size+'px glint is marked after 3 frames without claiming a pupil',
    result.tracks.some(t => t.level === 'glint' && !t.darkPupilConfirmed) &&
      !result.tracks.some(t => t.level === 'red' || t.level === 'orange'));
}
const belowDark = core.createDetector(); let belowDarkResult;
for (let i = 0; i < 4; i++) belowDarkResult = belowDark.processFrame({pixels: brightScene(109, 95, 70, 1), mode: 'cont'});
check('a repeated compact point below Y=110 may be labeled a glint without implying a pupil',
  belowDarkResult.tracks.some(t => t.level === 'glint' && !t.darkPupilConfirmed));
const edgeDark = core.createDetector(); let edgeDarkResult;
for (let i = 0; i < 3; i++) edgeDarkResult = edgeDark.processFrame({
  pixels: rect(frame(30), 95, 70, 1, 1, [110, 110, 110]), mode: 'cont' });
check('dark-block glint boundaries Y=110 and ring=30 are inclusive',
  edgeDarkResult.tracks.some(t => t.level === 'glint'));
const pulsedDark = core.createDetector(); let pulsedDarkResult;
for (let cycleId = 1; cycleId <= 4; cycleId++) {
  pulsedDark.processFrame({ pixels: frame(10), mode: 'blink', phaseOn: false, flashAvailable: true, cycleId });
  pulsedDarkResult = pulsedDark.processFrame({ pixels: brightScene(155,95,70,3), mode: 'blink',
    phaseOn: true, flashAvailable: true, cycleId });
}
check('repeated ON−OFF optical glint can be a standalone Blink candidate without ML',
  pulsedDarkResult.tracks.some(t => t.level === 'glint' && t.glintStable === true &&
    !t.darkPupilConfirmed && t.cameraPresenceConfirmed === false));
const notDark = core.createDetector(); let notDarkResult;
for (let i = 0; i < 4; i++) notDarkResult = notDark.processFrame({
  pixels: rect(frame(31), 95, 70, 1, 1, [110, 110, 110]), mode: 'cont'});
check('a repeated compact point with dark Y_ring above 30 may be labeled a glint',
  notDarkResult.tracks.some(t => t.level === 'glint' && !t.darkPupilConfirmed));
const streak = frame(10);
rect(streak, 95, 70, 7, 1, [60, 60, 60]); rect(streak, 95, 70, 1, 1, [110, 110, 110]);
const streakDetector = core.createDetector(); let streakResult;
for (let i = 0; i < 4; i++) streakResult = streakDetector.processFrame({pixels: streak, mode: 'cont'});
check('a compact bright core inside a connected halo wider than 5 pixels is not labeled a glint',
  !streakResult.tracks.some(t => t.level === 'glint'));
const tooLightCore = core.createDetector(), darkCore = core.createDetector();
const lightResult = tooLightCore.processFrame({pixels: darkCoreScene(26,80,3), mode: 'cont'});
const darkResult = darkCore.processFrame({pixels: darkCoreScene(25,80,3), mode: 'cont'});
check('overview pupil gate accepts Y=25 but rejects a lighter Y=26 core',
  darkResult.candidates.some(c => c.evidence.C) && !lightResult.candidates.some(c => c.evidence.C));
const elongated = rect(frame(100), 94, 69, 3, 7, [15,15,15]);
check('elongated dark component cannot become a qualified C pupil',
  !core.createDetector().processFrame({pixels: elongated, mode:'cont'}).candidates.some(c => c.evidence.C));
// Faint circular rim around an illuminated dark well is additional evidence;
// a point on uniform black or a partial edge alone must never turn red.
function glintDiskScene(partial = false) {
  const f = frame(40), cx = 96, cy = 72;
  for (let y = cy - 7; y <= cy + 7; y++) for (let x = cx - 7; x <= cx + 7; x++) {
    const d = (x-cx)**2 + (y-cy)**2;
    if (d <= 16 || (partial && x < cx && d <= 36)) {
      const p = (y*W+x)*4; f[p]=f[p+1]=f[p+2]=10;
    }
  }
  rect(f,cx,cy,1,1,[120,120,120]); return f;
}
const wellTracker = core.createDetector(); let wellResult;
for (let i = 1; i <= 4; i++) {
  wellResult = wellTracker.processFrame({pixels: glintDiskScene(),mode:'cont',distanceMode:'near'});
  if (i < 3) check('dark rim with inner glint does not turn red before three frames ('+i+')',
    !wellResult.tracks.some(t=>t.level==='red'));
}
check('stable dark circular well plus compact inner glint may be marked red, not proof',
  wellResult.tracks.some(t=>t.level==='red' && t.darkPupilConfirmed &&
    t.pupilInnerGlintConfirmed && t.cameraPresenceConfirmed === false));
const flatTracker = core.createDetector(), partialTracker = core.createDetector(); let flatResult, partialResult;
for (let i=0;i<5;i++) {
  flatResult=flatTracker.processFrame({pixels:brightScene(120,95,70,1),mode:'cont'});
  partialResult=partialTracker.processFrame({pixels:glintDiskScene(true),mode:'cont'});
}
const subThresholdWell = glintDiskScene(); rect(subThresholdWell,96,72,1,1,[119,119,119]);
const subThresholdTracker=core.createDetector(); let subThresholdResult;
for (let i=0;i<5;i++) subThresholdResult=subThresholdTracker.processFrame({pixels:subThresholdWell,mode:'cont'});
check('well point below Y=120 can use the repeatable microglint pupil path',
  subThresholdResult.tracks.some(t=>t.level==='red' && t.pupilInnerGlintConfirmed));
check('isolated point on uniform black stays a glint rather than red',
  flatResult.tracks.some(t=>t.level==='glint') && !flatResult.tracks.some(t=>t.level==='red'));
check('partial non-circular boundary with a glint does not become red',
  !partialResult.tracks.some(t=>t.level==='red'));
const nearDimDetector=core.createDetector(), farDimDetector=core.createDetector(); let nearDim, farDim;
for (let i=0;i<4;i++) {
  nearDim=nearDimDetector.processFrame({pixels:darkCoreScene(24,36,3), mode:'cont', distanceMode:'near'});
  farDim=farDimDetector.processFrame({pixels:darkCoreScene(24,36,3), mode:'cont', distanceMode:'ceiling'});
}
check('a dim 12-unit pupil can be orange in either distance mode',
  nearDim.tracks.some(t=>t.level==='orange') && farDim.tracks.some(t=>t.level==='orange'));
const localBrightWall = frame(200);
rect(localBrightWall, 75, 50, 41, 41, [12, 12, 12]);
rect(localBrightWall, 95, 70, 2, 2, [155, 155, 155]);
const wallDetector = core.createDetector(); let wallResult;
for (let i = 0; i < 4; i++) wallResult = wallDetector.processFrame({pixels:localBrightWall,mode:'cont'});
check('bright background does not suppress a local compact bright point in a dark module',
  wallResult.diagnostics.meanBg > 150 && wallResult.candidates.some(c => c.evidence.A && c.evidence.A.peakY === 155));
const plasticRing = frame(80), rcx=96, rcy=72;
for (let y=rcy-10;y<=rcy+10;y++) for (let x=rcx-10;x<=rcx+10;x++) {
  const d=(x-rcx)**2+(y-rcy)**2;
  if (d>=25 && d<=64) { const p=(y*W+x)*4; plasticRing[p]=plasticRing[p+1]=plasticRing[p+2]=10; }
}
rect(plasticRing,rcx+6,rcy,1,1,[160,160,160]);
const plasticDetector=core.createDetector(); let plasticResult;
for (let i=0;i<5;i++) plasticResult=plasticDetector.processFrame({pixels:plasticRing,mode:'cont'});
check('glint on an external dark ring cannot produce red from an invented centre',
  !plasticResult.tracks.some(t=>t.level==='red'));
const offsetNative = nativeOvalPupilScene(31,31,70,15);
const offsetPixel=(120*240+128)*4;
offsetNative[offsetPixel]=offsetNative[offsetPixel+1]=offsetNative[offsetPixel+2]=255;
const offsetNativeTracker=core.createDetector(); let offsetNativeResult;
for(let i=0;i<5;i++) offsetNativeResult=offsetNativeTracker.processFrame(nativePupilInput(offsetNative));
check('off-centre native pupil glint remains orange instead of red',
  offsetNativeResult.detailPupilTracks.some(t=>t.level==='orange') &&
    !offsetNativeResult.detailPupilTracks.some(t=>t.level==='red'));
const distanceExposureMatch=html.match(/function distanceExposurePlan\([\s\S]*?\n  \}/);
let distanceExposure=null;
try { if(distanceExposureMatch) distanceExposure=vm.runInNewContext('('+distanceExposureMatch[0]+')'); } catch(_) {}
check('continuous exposure requests +0.5 EV in both modes, clamped to capability step',
  !!distanceExposure && distanceExposure({min:-2,max:2,step:0.5},'cont','ceiling')===0.5 &&
  distanceExposure({min:-2,max:0.3,step:0.1},'cont','ceiling')===0.3 &&
  distanceExposure({min:-2,max:2,step:0.5},'cont','near')===0.5 &&
  distanceExposure(null,'cont','ceiling')===null &&
  distanceExposure({min:-2,max:2,step:0.5},'blink','near')===0 && html.includes('applyDistanceExposure();'));
const twoPixelDetector=core.createDetector(); let twoPixelResult;
for (let i=0;i<4;i++) twoPixelResult=twoPixelDetector.processFrame({pixels:darkCoreScene(10,100,2),mode:'cont'});
check('compact 2×2 dark pupil can reach an orange mark after stable observations',
  twoPixelResult.tracks.some(t=>t.level==='orange' && t.darkPupilConfirmed));
const nativeBoundary = offset => {
  const data=nativeOvalPupilScene(41,41,70,15), p=(120*240+120+offset)*4;
  data[p]=data[p+1]=data[p+2]=255;
  const detector=core.createDetector(); let result;
  for(let i=0;i<5;i++) result=detector.processFrame(nativePupilInput(data));
  return result;
};
const central50=nativeBoundary(10), outside50=nativeBoundary(11);
check('native glint within central 50 percent can become red; outside stays orange',
  central50.detailPupilTracks.some(t=>t.level==='red') &&
  outside50.detailPupilTracks.some(t=>t.level==='orange') && !outside50.detailPupilTracks.some(t=>t.level==='red'));
const widePulse = nativeDetailFrame(20);
for(let y=117;y<123;y++) for(let x=117;x<123;x++) {
  const p=(y*240+x)*4; widePulse[p]=widePulse[p+1]=widePulse[p+2]=90;
}
const widePeak=(120*240+120)*4;widePulse[widePeak]=widePulse[widePeak+1]=widePulse[widePeak+2]=100;
const widePulseTracker=core.createDetector();let widePulseResult;
for(let cycleId=1;cycleId<=3;cycleId++) {
  widePulseTracker.processFrame({pixels:frame(20),detailPixels:nativeDetailFrame(20), mode:'blink',phaseOn:false,flashAvailable:true,cycleId});
  widePulseResult=widePulseTracker.processFrame({pixels:frame(20),detailPixels:widePulse,mode:'blink',phaseOn:true,flashAvailable:true,cycleId});
}
check('broad 6×6 pulse cannot become a compact native response',
  widePulseResult.diagnostics.detailCandidates===0 && widePulseResult.detailResponses.length===0);
const brightRim = core.createDetector(); let brightRimResult;
for (let i = 0; i < 4; i++) brightRimResult = brightRim.processFrame({
  pixels: rect(frame(100), 95, 70, 1, 1, [220, 220, 220]), mode: 'cont' });
check('bright surrounding background disqualifies an isolated high-Y point',
  !brightRimResult.tracks.some(t => t.level === 'glint'));
check('stable glint has its own neutral label instead of claiming a camera',
  html.includes("? tr('Подозрительный объект') : level === 'glint' ? tr('Блик · проверьте') : '?';"));
check('near distance is passed through both worker and main fallback settings',
  html.includes('mode: S.mode, distanceMode: S.distanceMode') && workerSource.includes('distanceMode: settings.distanceMode'));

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
const lowGlintFlash = core.createDetector();
lowGlintFlash.processFrame({pixels:frame(0),mode:'blink',phaseOn:false,flashAvailable:true,cycleId:1,frameTimestamp:100});
const lowGlintResult = lowGlintFlash.processFrame({pixels:rect(frame(0),94,69,3,3,[60,60,60]),
  mode:'blink',phaseOn:true,flashAvailable:true,cycleId:1,frameTimestamp:150,glintThreshold:48});
check('48 glint floor admits a compact low-luma point only with a fresh flash pair; general threshold remains 120',
  lowGlintResult.diagnostics.thresholdA===120 && lowGlintResult.diagnostics.flashPairFresh===true &&
  lowGlintResult.candidates.some(c=>c.evidence.A && c.evidence.A.pulseDelta>=45));

const triplePupils = core.createDetector().processFrame({
  pixels: pupilClusterScene([[60, 72], [96, 72], [132, 72]]), mode: 'cont', phaseOn: true
});
check('three nearby Channel C camera-module points survive anti-crowd suppression at 40 px',
  triplePupils.candidates.filter(candidate => candidate.evidence.C).length === 3 &&
    triplePupils.diagnostics.crowdSuppressed === 0 && triplePupils.diagnostics.afterCrowd === 3,
  JSON.stringify({ before: triplePupils.diagnostics.beforeCrowd, after: triplePupils.diagnostics.afterCrowd,
    suppressed: triplePupils.diagnostics.crowdSuppressed }));
const fourPointFrame = frame(10);
for (const x of [48, 61, 74, 87]) rect(fourPointFrame, x, 70, 3, 3, [210, 210, 210]);
const fourNearby = core.createDetector().processFrame({ pixels: fourPointFrame, mode: 'cont', phaseOn: true });
check('four points within a 40 px radius are retained at the inclusive anti-crowd limit',
  fourNearby.candidates.length === 4 && fourNearby.diagnostics.crowdSuppressed === 0);
const fivePointFrame = frame(10);
for (const x of [48, 58, 68, 78, 88]) rect(fivePointFrame, x, 70, 3, 3, [210, 210, 210]);
const fiveNearby = core.createDetector().processFrame({ pixels: fivePointFrame, mode: 'cont', phaseOn: true });
check('the complete 40 px cluster is removed only when it contains more than four candidates',
  fiveNearby.candidates.length === 0 && fiveNearby.diagnostics.crowdSuppressed === 5 &&
    fiveNearby.diagnostics.beforeCrowd === 5,
  JSON.stringify({ before: fiveNearby.diagnostics.beforeCrowd, suppressed: fiveNearby.diagnostics.crowdSuppressed }));
const pairFrame = frame(10);
rect(pairFrame, 48, 70, 3, 3, [210, 210, 210]); rect(pairFrame, 78, 70, 3, 3, [210, 210, 210]);
const pair = core.createDetector().processFrame({ pixels: pairFrame, mode: 'cont', phaseOn: true });
check('two nearby points are retained with the 40 px / >4 anti-crowd rule',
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
check('an A-only reflective point never turns red, regardless of track duration or gyro-level stability',
  redAt === null && redReasons.length === 0);

const movingGyro = core.createDetector();
let gyroTrack;
for (let i = 0; i < 4; i++) {
  const result = movingGyro.processFrame({ pixels: coloredScene([100, 75, 160], 95 + i, 70),
    mode: 'cont', phaseOn: true, cameraShiftX: -i, cameraShiftY: 0, gyroMagnitude: 4 });
  gyroTrack = result.tracks.find(t => t.seen) || gyroTrack;
}
check('a B point that also meets the repeated microglint test stays a glint, not red',
  !!gyroTrack && gyroTrack.level === 'glint' && gyroTrack.gyroPriority > 0 &&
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
check('low-light 192×144 processing with a deferred symmetric 1×1 C core stays below 50 ms p95',
  lowLightP95 < 50, 'Node fixture p95=' + lowLightP95.toFixed(2) + ' ms (device FPS still needs field validation)');
const nativeDetailBenchmark = core.createDetector(), nativeDetailTimes = [];
for (let cycleId = 1; cycleId <= 8; cycleId++) {
  nativeDetailBenchmark.processFrame({ pixels: frame(20), detailPixels: nativeDetailFrame(20),
    mode: 'blink', phaseOn: false, flashAvailable: true, cycleId });
  nativeDetailBenchmark.processFrame({ pixels: frame(20),
    detailPixels: nativeDetailFrame(20, { x: 80, y: 80, value: 80 }),
    mode: 'blink', phaseOn: true, flashAvailable: true, cycleId });
}
for (let cycleId = 9; cycleId < 69; cycleId++) {
  nativeDetailBenchmark.processFrame({ pixels: frame(20), detailPixels: nativeDetailFrame(20),
    mode: 'blink', phaseOn: false, flashAvailable: true, cycleId });
  const result = nativeDetailBenchmark.processFrame({ pixels: frame(20),
    detailPixels: nativeDetailFrame(20, { x: 80, y: 80, value: 80 }),
    mode: 'blink', phaseOn: true, flashAvailable: true, cycleId });
  nativeDetailTimes.push(result.diagnostics.detailMs + result.diagnostics.detailCaptureMs);
}
nativeDetailTimes.sort((a, b) => a - b);
const nativeDetailP95 = nativeDetailTimes[Math.floor((nativeDetailTimes.length - 1) * 0.95)];
check('supplementary native 240×240 scan stays within the +5 ms p95 processing target in Node fixtures (p95=' + nativeDetailP95.toFixed(2) + ' ms)',
  nativeDetailP95 <= 5, 'device FPS still requires live-camera validation');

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
function cameraOvalFrame(width = 320, height = 240, background = 70, ovalWidth = 15, ovalHeight = 9, coreY = 40) {
  const data = rgbaFrame(width, height, background);
  const cx = width / 2 + (ovalWidth % 2 === 0 ? 0.5 : 0);
  const cy = height / 2 + (ovalHeight % 2 === 0 ? 0.5 : 0);
  const rx = ovalWidth / 2, ry = ovalHeight / 2;
  for (let y = Math.floor(cy - ry); y <= Math.ceil(cy + ry); y++)
    for (let x = Math.floor(cx - rx); x <= Math.ceil(cx + rx); x++)
      if (((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 <= 1) {
        const p = (y * width + x) * 4;
        data[p] = data[p + 1] = data[p + 2] = coreY;
      }
  return data;
}
const captureNativeMatch = html.match(/function captureNativeDetail\(src, status, map\) \{[\s\S]*?\n  \}/);
const cropPlanMatch = html.match(/function nativeDetailCropPlan\([\s\S]*?\n\}/);
let nativeDetailCropPlanFn = null;
try { if (cropPlanMatch) nativeDetailCropPlanFn = vm.runInNewContext('(' + cropPlanMatch[0] + ')'); } catch (_) {}
const cameraCaptureMap = { sx: 0, sy: 0, sw: 320, sh: 240, dx: 0, dy: 0, dw: 192, dh: 144 };
const cameraPixels = cameraOvalFrame();
const cameraVideo = { width: 320, height: 240, videoWidth: 320, videoHeight: 240, pixels: cameraPixels };
let capturedNativePixels = null, capturedNativeResult = null, nativeCaptureStatus = null;
try {
  if (captureNativeMatch) {
    const captureCtx = new FakeOffscreenCanvas(core.DETAIL_WIDTH, core.DETAIL_HEIGHT).getContext('2d');
    const captureFn = vm.runInNewContext('(' + captureNativeMatch[0] + ')', {
      NATIVE_DETAIL_SIZE: core.DETAIL_WIDTH, nativeDetailContext: captureCtx,
      nativeDetailCropPlan: nativeDetailCropPlanFn,
      video: cameraVideo, S: { demo: false }
    });
    nativeCaptureStatus = { reason: '' };
    capturedNativePixels = captureFn(cameraVideo, nativeCaptureStatus, cameraCaptureMap);
    const detector = core.createDetector();
    for (let i = 0; i < 4; i++) capturedNativeResult = detector.processFrame({
      pixels: frame(20), detailPixels: capturedNativePixels, detailScanEnabled: true,
      detailCaptureStatus: nativeCaptureStatus.reason,
      mode: 'blink', phaseOn: true, flashAvailable: false, cycleId: i + 1
    });
  }
} catch (_) {}
const smallCameraVideo = { width: 200, height: 239, videoWidth: 200, videoHeight: 239,
  pixels: rgbaFrame(200, 239, 20) };
let smallNativePixels = null, smallNativeCaptureStatus = null;
try {
  if (captureNativeMatch) {
    const smallCtx = new FakeOffscreenCanvas(core.DETAIL_WIDTH, core.DETAIL_HEIGHT).getContext('2d');
    const smallCaptureFn = vm.runInNewContext('(' + captureNativeMatch[0] + ')', {
      NATIVE_DETAIL_SIZE: core.DETAIL_WIDTH, nativeDetailContext: smallCtx,
      nativeDetailCropPlan: nativeDetailCropPlanFn,
      video: smallCameraVideo, S: { demo: false }
    });
    smallNativeCaptureStatus = { reason: '' };
    smallNativePixels = smallCaptureFn(smallCameraVideo, smallNativeCaptureStatus, cameraCaptureMap);
  }
} catch (_) {}
check('main-thread native240 capture copies the map-centered, nonempty 240×240 crop into pupil detection',
  !!capturedNativePixels && capturedNativePixels.byteLength === core.DETAIL_WIDTH * core.DETAIL_HEIGHT * 4 &&
    capturedNativePixels[(120 * core.DETAIL_WIDTH + 120) * 4] === 40 &&
    nativeCaptureStatus && nativeCaptureStatus.reason === 'captured' &&
    capturedNativeResult && capturedNativeResult.diagnostics.detailAvailable &&
    capturedNativeResult.diagnostics.detailPupilCandidates === 1 &&
    capturedNativeResult.detailPupilTracks[0] && capturedNativeResult.detailPupilTracks[0].level === 'orange');
check('main-thread native240 capture explicitly rejects source video below 240×240',
  !smallNativePixels && smallNativeCaptureStatus && smallNativeCaptureStatus.reason === 'source-too-small');
function makeWorkerHarness(withCanvas = false, failDetailRead = false) {
  const replies = [], workerSelf = { postMessage: message => replies.push(message) };
  const sandbox = { self: workerSelf, performance,
    importScripts: (...urls) => {
      for (const url of urls) {
        if (url === './optical-temporal-filter.js') { workerSelf.AKPAllFrameTemporal = temporalFilterApi; continue; }
        if (url !== './detector-v2-core.js') throw new Error('unexpected importScripts path: ' + url);
        workerSelf.AKPDetectorV2Core = core;
      }
    } };
  if (withCanvas && failDetailRead) {
    sandbox.OffscreenCanvas = class extends FakeOffscreenCanvas {
      getContext(type) {
        const context = super.getContext(type);
        if (this.width === core.DETAIL_WIDTH && context) context.getImageData = () => { throw new Error('native detail read failed'); };
        return context;
      }
    };
  } else if (withCanvas) sandbox.OffscreenCanvas = FakeOffscreenCanvas;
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

const nativeWorker = makeWorkerHarness(true);
const nativeMap = { sx: 0, sy: 0, sw: 320, sh: 240, dx: 0, dy: 0, dw: 192, dh: 144 };
function fullCameraFrame(pointValue = null) {
  const pixels = rgbaFrame(320, 240, 20);
  if (pointValue != null) {
    const p = (120 * 320 + 160) * 4;
    pixels[p] = pixels[p + 1] = pixels[p + 2] = pointValue;
  }
  return pixels;
}
let nativeResult, nativeId = 30;
for (let cycleId = 1; cycleId <= 3; cycleId++) {
  for (const phaseOn of [false, true]) {
    const bitmapFrame = new FakeBitmap(320, 240, fullCameraFrame(phaseOn ? 80 : null));
    nativeWorker.workerSelf.onmessage({ data: { type: 'PROCESS_FRAME', id: nativeId++, epoch: 1,
      bitmap: bitmapFrame, phaseOn, map: nativeMap, settings: { mode: 'blink', flashAvailable: true,
        detailScanEnabled: true, cycleId, zoom: 2.8,
        detailGridTransform: { originX: 23.8, originY: -0.2, scaleX: 0.6, scaleY: 0.6 }, roiEnabled: false } } });
    nativeResult = nativeWorker.replies.at(-1).result;
    if (phaseOn && cycleId < 3) {
      check('Worker keeps native point provisional before 3 cycles (' + cycleId + '/3)',
        nativeResult.detailResponses.length === 0);
    }
    if (cycleId === 3 && phaseOn) {
      check('Worker extracts the central full-resolution 240×240 crop from a 320×240 ImageBitmap',
        nativeResult.detailResponses.length === 1 && nativeResult.detailResponses[0].x === 120 &&
          nativeResult.detailResponses[0].y === 120 && nativeResult.detailResponses[0].delta === 60 &&
          Math.abs(nativeResult.detailResponses[0].gridX - 95.8) < 0.01 &&
          Math.abs(nativeResult.detailResponses[0].gridY - 71.8) < 0.01 &&
          nativeResult.diagnostics.pupilSizeLimit === 42 && nativeResult.diagnostics.detailAvailable &&
          Number.isFinite(nativeResult.diagnostics.detailMs));
    }
  }
}
const shiftedDetailCrop = nativeDetailCropPlanFn && nativeDetailCropPlanFn(320, 240,
  { sx: 80, sy: 0, sw: 240, sh: 240, dx: 0, dy: 0, dw: 192, dh: 144 }, 240);
check('native240 crop planning follows an offset processing map rather than forcing the source-frame center',
  !!shiftedDetailCrop && shiftedDetailCrop.sx === 80 && shiftedDetailCrop.sy === 0 &&
    shiftedDetailCrop.centerX === 200 && shiftedDetailCrop.withinMap);
const shiftedCropWorker = makeWorkerHarness(true);
let shiftedCropResult, shiftedCropId = 40;
for (let cycleId = 1; cycleId <= 3; cycleId++) for (const phaseOn of [false, true]) {
  const bitmap = new FakeBitmap(320, 240, fullCameraFrame(phaseOn ? 80 : null));
  shiftedCropWorker.workerSelf.onmessage({ data: { type: 'PROCESS_FRAME', id: shiftedCropId++, epoch: 1,
    bitmap, phaseOn, map: nativeMap, settings: { mode: 'blink', flashAvailable: true,
      detailScanEnabled: true, cycleId,
      detailCrop: { sx: 80, sy: 0, sw: 240, sh: 240 },
      detailGridTransform: { originX: 47.8, originY: -0.2, scaleX: 0.6, scaleY: 0.6 }, roiEnabled: false } } });
  shiftedCropResult = shiftedCropWorker.replies.at(-1).result;
}
check('Worker uses the submitted off-center native crop and maps its glint back to the correct overview coordinate',
  shiftedCropResult.detailResponses.length === 1 && shiftedCropResult.detailResponses[0].x === 80 &&
    shiftedCropResult.detailResponses[0].y === 120 && Math.abs(shiftedCropResult.detailResponses[0].gridX - 95.8) < 0.01 &&
    Math.abs(shiftedCropResult.detailResponses[0].gridY - 71.8) < 0.01);
const invalidCropWorker = makeWorkerHarness(true);
const invalidCropBitmap = new FakeBitmap(320, 240, fullCameraFrame(180));
invalidCropWorker.workerSelf.onmessage({ data: { type: 'PROCESS_FRAME', id: 44, epoch: 1,
  bitmap: invalidCropBitmap, phaseOn: true, map: nativeMap,
  settings: { mode: 'blink', flashAvailable: true, detailScanEnabled: true, cycleId: 1,
    detailCrop: { sx: 300, sy: 0, sw: 240, sh: 240 }, roiEnabled: false } } });
const invalidCropReply = invalidCropWorker.replies[0];
check('invalid native detail crops are reported without disabling the 192×144 overview',
  invalidCropReply && invalidCropReply.type === 'RESULT' && invalidCropReply.result.diagnostics.rawA > 0 &&
    invalidCropReply.result.diagnostics.detailRejected === 'invalid-crop' && invalidCropBitmap.closed);
const detailFailureWorker = makeWorkerHarness(true, true);
const detailFailureBitmap = new FakeBitmap(320, 240, fullCameraFrame(180));
detailFailureWorker.workerSelf.onmessage({ data: { type: 'PROCESS_FRAME', id: 45, epoch: 1,
  bitmap: detailFailureBitmap, phaseOn: true,
  map: nativeMap,
  settings: { mode: 'blink', flashAvailable: true, detailScanEnabled: true, cycleId: 1, roiEnabled: false } } });
const detailFailureReply = detailFailureWorker.replies[0];
check('native-detail OffscreenCanvas read failure leaves the overview available and reports read-failed',
  detailFailureReply && detailFailureReply.type === 'RESULT' &&
    detailFailureReply.result.diagnostics.rawA > 0 && detailFailureReply.result.detailResponses.length === 0 &&
    detailFailureReply.result.diagnostics.detailRejected === 'read-failed' && detailFailureBitmap.closed);
const smallBitmapWorker = makeWorkerHarness(true);
const smallBitmap = new FakeBitmap(200, 239, rgbaFrame(200, 239, 20));
smallBitmapWorker.workerSelf.onmessage({ data: { type: 'PROCESS_FRAME', id: 46, epoch: 1,
  bitmap: smallBitmap, phaseOn: true,
  map: { sx: 0, sy: 0, sw: 200, sh: 239, dx: 0, dy: 0, dw: 192, dh: 144 },
  settings: { mode: 'blink', flashAvailable: true, detailScanEnabled: true, cycleId: 1, roiEnabled: false } } });
const smallBitmapReply = smallBitmapWorker.replies[0];
check('Worker skips native240 for a source below 240×240 and exposes the exact capture reason',
  smallBitmapReply && smallBitmapReply.type === 'RESULT' &&
    !smallBitmapReply.result.diagnostics.detailAvailable &&
    smallBitmapReply.result.diagnostics.detailRejected === 'source-too-small' && smallBitmap.closed);
const disabledDetailWorker = makeWorkerHarness();
disabledDetailWorker.workerSelf.onmessage({ data: { type: 'PROCESS_FRAME', id: 47, epoch: 1,
  pixels: frame(20).buffer, phaseOn: true,
  settings: { mode: 'cont', detailScanEnabled: false, roiEnabled: false } } });
check('disabled native240 scans are distinguished from a failed or empty pixel capture',
  disabledDetailWorker.replies[0].result.diagnostics.detailRejected === 'scan-disabled');

const detailArrayWorker = makeWorkerHarness();
let detailArrayResult, detailArrayId = 50;
for (let cycleId = 1; cycleId <= 3; cycleId++) for (const phaseOn of [false, true]) {
  const overview = frame(20);
  const detailPixels = nativeDetailFrame(20, phaseOn ? { x: 80, y: 80, value: 80 } : null);
  detailArrayWorker.workerSelf.onmessage({ data: { type: 'PROCESS_FRAME', id: detailArrayId++, epoch: 1,
    pixels: overview.buffer, detailPixels: detailPixels.buffer, phaseOn,
    settings: { mode: 'blink', flashAvailable: true, detailScanEnabled: true, cycleId, roiEnabled: false } } });
  detailArrayResult = detailArrayWorker.replies.at(-1).result;
}
check('Worker accepts the optional native-detail RGBA buffer in its non-ImageBitmap fallback protocol',
  detailArrayResult.detailResponses.length === 1 && detailArrayResult.detailResponses[0].delta === 60);

const nativePupilWorker = makeWorkerHarness();
let nativePupilWorkerResult, nativePupilWorkerId = 60;
for (let i = 0; i < 4; i++) {
  const overview = frame(20), detailPixels = nativeOvalPupilScene(15, 9, 70, 45);
  nativePupilWorker.workerSelf.onmessage({ data: { type: 'PROCESS_FRAME', id: nativePupilWorkerId++, epoch: 1,
    pixels: overview.buffer, detailPixels: detailPixels.buffer, phaseOn: true,
    settings: { mode: 'blink', flashAvailable: false, detailScanEnabled: true, cycleId: 1, roiEnabled: false } } });
  nativePupilWorkerResult = nativePupilWorker.replies.at(-1).result;
}
check('Worker returns a native240 orange pupil track after 4 frames without flash response confirmation',
  nativePupilWorkerResult.detailPupilTracks.length === 1 &&
    nativePupilWorkerResult.detailPupilTracks[0].level === 'orange' &&
    nativePupilWorkerResult.detailResponses.length === 0 &&
    nativePupilWorkerResult.diagnostics.detailPupilCandidates === 1);
const nativePupilBitmapWorker = makeWorkerHarness(true);
let nativePupilBitmapResult;
for (let i = 0; i < 4; i++) {
  const bitmap = new FakeBitmap(320, 240, cameraPixels);
  nativePupilBitmapWorker.workerSelf.onmessage({ data: { type: 'PROCESS_FRAME', id: 70 + i, epoch: 1,
    bitmap, phaseOn: true, map: nativeMap,
    settings: { mode: 'blink', flashAvailable: false, detailScanEnabled: true,
      cycleId: i + 1, zoom: 1, roiEnabled: false } } });
  nativePupilBitmapResult = nativePupilBitmapWorker.replies.at(-1).result;
}
check('ImageBitmap transfer delivers nonempty central native240 video pixels to the 15–90 px pupil detector',
  nativePupilBitmapResult && nativePupilBitmapResult.diagnostics.detailAvailable &&
    nativePupilBitmapResult.diagnostics.detailPupilSizeMin === 15 &&
    nativePupilBitmapResult.diagnostics.detailPupilSizeMax === 90 &&
    nativePupilBitmapResult.diagnostics.detailPupilCandidates === 1 &&
    nativePupilBitmapResult.detailPupilTracks[0] &&
    nativePupilBitmapResult.detailPupilTracks[0].level === 'orange');

const beforeReset = worker.replies.length;
worker.workerSelf.onmessage({ data: { type: 'RESET' } });
worker.workerSelf.onmessage({ data: { type: 'PROCESS_FRAME', id: 13, epoch: 2,
  pixels: brightScene(180).buffer, phaseOn: true, settings: { mode: 'cont' } } });
check('Worker RESET clears frame/track state for the next scan epoch',
  worker.replies.length === beforeReset + 1 && worker.replies.at(-1).result.frame === 1);

check('main app loads the v2 core and runs the one-stage Worker path by default',
  html.includes('<script src="./detector-v2-core.js"></script>') &&
    html.includes("new Worker('./detector.worker.js')") && html.includes('const useV2Core = !!(workerPilot && workerPilot.isV2Mode(S.mode));') &&
    html.includes('const OPTICAL_FRAME_INTERVAL_MS = 50') &&
    html.includes('(useV2Core ? OPTICAL_FRAME_INTERVAL_MS : 90)'));
check('overview stays 192×144 while native240 detail pixels use the same visible processing-map crop in main and Worker paths',
  html.includes('const PROC_W = 192, PROC_H = 144') && html.includes('const NATIVE_DETAIL_SIZE = 240') &&
    html.includes('function nativeDetailCropPlan(sourceWidth, sourceHeight, map, size = 240)') &&
    html.includes('nativeDetailContext.drawImage(src, crop.sx, crop.sy, crop.sw, crop.sh,') &&
    html.includes('const detailScanEnabled = !S.demo && S.mode !== \'ir\' && !S.scanOn') &&
    html.includes('if (detailPixels) transfer.push(detailPixels.buffer)') &&
    html.includes('detailPixels: detailPixels ? detailPixels.buffer : null') &&
    workerSource.includes('const DETAIL_W = 240, DETAIL_H = 240') &&
    workerSource.includes('drawImage(bitmap, sx, sy, DETAIL_W, DETAIL_H, 0, 0, DETAIL_W, DETAIL_H)') &&
    workerSource.includes('detailPixelsFromBitmap(message.bitmap, settings.detailCrop)'));
check('native detail response coordinates reuse the exact crop plan and map transform sent to the Worker',
  html.includes('function nativeDetailGridTransform(sourceWidth, sourceHeight, map, cropPlan, size = 240)') &&
    html.includes('nativeDetailGridTransform(sourceWidth, sourceHeight, map, detailCrop, NATIVE_DETAIL_SIZE)') &&
    workerSource.includes('detailGridTransform: settings.detailGridTransform') &&
    coreSource.includes('gridX: map.originX + response.x * map.scaleX'));
check('the 240px detail zone has a labeled, bright bracket reticle rather than a faint dashed-only box',
  html.includes("const reticleLabel = tr('ДЕТАЛЬНАЯ ЗОНА')") &&
    html.includes('octx.lineWidth = 7; octx.stroke()') &&
    html.includes('octx.lineWidth = 3; octx.stroke()') &&
    html.includes('NATIVE_DETAIL_SIZE - 0.5'));
check('dark-pupil cap scales with combined camera/software zoom while Channel A/B limits stay independent',
  coreSource.includes('Math.round(PUPIL_SIDE_PER_ZOOM * factor)') &&
    html.includes('const digitalZoom = Number.isFinite(S.zoom) && S.zoom > 0 ? S.zoom : 1') &&
    html.includes('const detectorZoom = hardwareZoom * digitalZoom') &&
    html.includes('zoom: detectorZoom') && workerSource.includes('zoom: settings.zoom') &&
    coreSource.includes('value < 50 || value > 200') && coreSource.includes('if (chroma < 14) return null'));
check('black-pupil shape uses radial coverage and an eight-way annulus with a 2px exception',
  coreSource.includes('const sums = new Float64Array(8), counts = new Uint16Array(8)') &&
    coreSource.includes('component.radialCoverage < (maxSide <= 2 ? 4 : 8)') && coreSource.includes('!ringStats.symmetric'));
check('red requires a stable Channel C pupil plus a response inside its dark pixels; A/B coincidence cannot replace that evidence',
  coreSource.includes('innerOpticalResponse: !!innerResponse') &&
    coreSource.includes('regionSeen[responseIndex] === regionStamp') &&
    coreSource.includes("const pupilRed = microPupilRed || stablePupil && (track.consecutiveCHits >= 4 || darkWellConfirmed) && pupilInnerGlintConfirmed") &&
    coreSource.includes('const red = pupilRed') &&
    coreSource.includes("stablePupil = (track.consecutiveCHits >= (mode === 'cont' ? 3 : 4) || darkWellConfirmed)") &&
    !coreSource.includes('channelComboRed'));
check('Worker returns native point responses separately and UI draws them without relabeling as a camera',
  workerSource.includes('detailPixels,') && html.includes('result.detailResponses') &&
    html.includes("tr('ОТКЛИК ×3')") && coreSource.includes('cameraPresenceConfirmed: false') &&
    !html.includes('nC += detailResponses.length'));
check('native response is labeled as an optical observation and its no-proof copy is localized',
  html.includes("tr('ОТКЛИК ×3')") &&
    html.includes('"ОТКЛИК ×3 · НЕ ДОКАЗАТЕЛЬСТВО":"RESPONSE ×3 · NOT PROOF"') &&
    coreSource.includes('cameraPresenceConfirmed: false'));
check('device UI records native-detail pixel delivery plus scan cost next to FPS/p95',
  html.includes('detailP95Ms') && html.includes("' · native240 '") &&
    html.includes('nativePixels') && html.includes('detailCaptureStatus') &&
    html.includes('detailCaptureMs') && coreSource.includes('diagnostics.detailMs'));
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
const distancePlanMatch = html.match(/function distanceZoomPlan\([\s\S]*?\n\}/);
let distancePlan = null;
try { if (distancePlanMatch) distancePlan = vm.runInNewContext('(' + distancePlanMatch[0] + ')'); } catch (_) {}
const ceilingZoom = distancePlan && distancePlan({ zoom: { min: 1, max: 5, step: 0.1 } }, 'ceiling');
const limitedZoom = distancePlan && distancePlan({ zoom: { min: 1, max: 3, step: 0.2 } }, 'ceiling');
const insufficientZoom = distancePlan && distancePlan({ zoom: { min: 1, max: 2.1, step: 0.2 } }, 'ceiling');
const nearZoom = distancePlan && distancePlan({ zoom: { min: 0.5, max: 4, step: 0.1 } }, 'near');
check('far distance requests 3×–4× and quantizes to the camera step',
  !!ceilingZoom && ceilingZoom.supported && ceilingZoom.value >= 3 && ceilingZoom.value <= 4 &&
    ceilingZoom.farCapable &&
    Math.abs(ceilingZoom.value * 10 - Math.round(ceilingZoom.value * 10)) < 1e-6);
check('far zoom below 3× is rejected while a 3× camera is accepted at its capability limit',
  !!limitedZoom && limitedZoom.supported && limitedZoom.value === 3 && limitedZoom.limited &&
    !!insufficientZoom && !insufficientZoom.supported && !insufficientZoom.farCapable &&
    !!distancePlan && !distancePlan({}, 'ceiling').supported);
const resolutionPlanMatch = html.match(/function distanceResolutionPlan\([\s\S]*?\n\}/);
let resolutionPlan = null;
try { if (resolutionPlanMatch) resolutionPlan = vm.runInNewContext('(' + resolutionPlanMatch[0] + ')'); } catch (_) {}
const farResolution = resolutionPlan && resolutionPlan({width:1280,height:720}, 'ceiling');
const goodResolution = resolutionPlan && resolutionPlan({width:1920,height:1080}, 'ceiling');
check('far mode requests a 1920×1080-class stream and detects when an existing 720p stream needs an upgrade',
  !!farResolution && farResolution.needsUpgrade && farResolution.targetWidth === 1920 && farResolution.targetHeight === 1080 &&
    !!goodResolution && !goodResolution.needsUpgrade);
check('near mode requests the camera baseline and the UI exposes both distance choices',
  !!nearZoom && nearZoom.supported && nearZoom.value === 1 &&
    html.includes('data-distance="near"') && html.includes('data-distance="ceiling"') &&
    html.includes('0.5–1 м') && html.includes('Потолок 1.5–3 м'));
check('hardware zoom uses advanced constraints and ceiling mode avoids compounding digital auto-zoom',
  html.includes('applyConstraints({ advanced: [{ zoom: plan.value }] })') &&
    html.includes("S.distanceMode !== 'ceiling'") &&
    html.includes('await applyDistanceHardwareZoom(true)'));
check('rapid distance changes invalidate stale zoom jobs and pause frame processing until the latest request settles',
  html.includes('let distanceZoomRequestId = 0') &&
    html.includes('requestId === distanceZoomRequestId && requestedMode === S.distanceMode') &&
    html.includes('requestId === distanceZoomRequestId) {') && html.includes('S.distanceChanging = false; applyDistanceExposure();') &&
    html.includes('if (S.distanceChanging) { S.lastProc = ts; S.prvTs = ts; return; }') &&
    html.includes('await queuedConstraints;'));
check('zoom status checks the reported camera setting and a recovered track reapplies the selected distance',
  html.includes('const setting = safeTrackSettings(targetTrack).zoom') &&
    html.includes('Math.abs(setting - plan.value) > tolerance') &&
    html.includes('const recoveryPlan = distanceZoomPlan(safeTrackCapabilities(nt), recoveryMode)') &&
    html.includes('await applyZoomPlanToTrack(nt, recoveryPlan)') &&
    html.includes('const recoveryRequestToken = distanceZoomRequestId, priorDistanceChanging = S.distanceChanging;') &&
    html.includes('recoveryRequestToken === distanceZoomRequestId'));
check('manual exposure and distance constraints share the camera queue during startup',
  html.includes('async function requestManualExposureLock()') &&
    html.includes('const queued = torchQ.then(job, job);') &&
    html.includes('const distanceRequest = distanceZoomRequestId, queuedConstraints = torchQ;'));
check('distance selector accessibility label is translated with the active locale',
  html.includes("var distanceLabel = trText('Дистанция сканирования')") &&
    html.includes('distanceGroup.setAttribute(\'aria-label\', distanceLabel)') &&
    html.includes('"Дистанция сканирования":"Scan distance"') &&
    html.includes('"Не удалось применить выбранный аппаратный зум; сканирование продолжится с текущим охватом.":"Could not apply the selected hardware zoom; scanning will continue with the current view."'));
const appDictMatch = html.match(/var DICT = (\{.*?\});\s*var PREFIXES/s);
let appDict = {};
try { if (appDictMatch) appDict = JSON.parse(appDictMatch[1]); } catch (_) {}
check('the 240×240 distance copy and detail-reticle label are translated in every app locale',
  ['en','zh','ja','ko'].every(lang => appDict[lang] &&
    appDict[lang]['Ближняя дистанция: базовый зум; центральный скан 240×240.'] &&
    appDict[lang]['ДЕТАЛЬНАЯ ЗОНА']));
check('Channel C keeps its adaptive ring gates and coarse 1×1 deferral and continuous mode needs three consecutive pupil hits',
  coreSource.includes('ringY - coreY >= (ringY < 50 ? 12 : far ? 20 : nearContinuous ? 10 : 15) - epsilon') &&
    coreSource.includes("!passesChannelCPupilContrast(component.meanY, ringY, nearContinuous, input.distanceMode === 'ceiling')") &&
    coreSource.includes('if (component.area === 1) { diagnostics.singlePixelDeferred++; continue; }') &&
    coreSource.includes('component.area === 1 && !ringStats.symmetric') &&
    coreSource.includes('const stable4 = track.consecutiveHits >= 4') &&
    coreSource.includes('const stable8 = track.consecutiveHits >= 8') &&
    coreSource.includes('c.pulseDelta >= 10') &&
    coreSource.includes("stablePupil = (track.consecutiveCHits >= (mode === 'cont' ? 3 : 4) || darkWellConfirmed)") &&
    coreSource.includes('const red = pupilRed'));
check('native240 retains 15 px floor at zoom, scales the upper bound and red needs repeated inner glints',
  coreSource.includes('const MIN_NATIVE_PUPIL_SIDE = 15, MAX_NATIVE_PUPIL_SIDE = 90') &&
    coreSource.includes('maxSideNow < minSide') &&
    coreSource.includes('nativePupilComponentAt(index, maxSide)') &&
    coreSource.includes('const minSide = Math.min(DETAIL_WIDTH, MIN_NATIVE_PUPIL_SIDE)') &&
    coreSource.includes('function passesChannelCPupilOrangeContrast(coreY, ringY, darkScene = false)') &&
    coreSource.includes('detailLuma[ni] <= 45') &&
    coreSource.includes('aspect < 0.55 - 1e-9 || aspect > 1.8 + 1e-9') &&
    coreSource.includes("hits >= (continuous ? 3 : 4) && averageCoreY <= 45 + 1e-9") &&
    coreSource.includes('averageContrast >= track.sumRequiredContrast / hits - 1e-9') &&
    coreSource.includes('(track.innerGlintHits || 0) >= 2') &&
    coreSource.includes("level: red ? 'red' : darkPupilConfirmed ? 'orange' : '?'"));
const telemetryMatch = html.match(/function formatWorkerTelemetry\([\s\S]*?\n  \}/);
let formatTelemetry = null;
try { if (telemetryMatch) formatTelemetry = vm.runInNewContext('(' + telemetryMatch[0] + ')'); } catch (_) {}
const telemetrySample = formatTelemetry && formatTelemetry(
  { rawA: 3, rawB: 2, rawC: 68, qualifiedC: 2, afterCrowdC: 1, afterTrackCapC: 1,
    channelCTracks4: 1, overlayCBoxes: 1, afterTrackCap: 3, detailAvailable: true,
    detailSupportPercent: 76, detailCandidates: 5, detailConfirmed: 1,
    detailPupilCandidates: 2, detailPupilTracks: 1 },
  12.4, 35.8, 17.6, 'Worker');
const telemetryMissingPixels = formatTelemetry && formatTelemetry(
  { rawA: 0, rawB: 0, rawC: 68, detailRejected: 'source-too-small' }, 0, null, null, 'main');
const telemetryDisabled = formatTelemetry && formatTelemetry(
  { detailRejected: 'scan-disabled' }, 0, null, null, 'main');
check('mobile telemetry wraps and separates raw C minima from qualified, tracked, visible C boxes',
  html.includes('white-space:normal') && html.includes('overflow-wrap:anywhere') &&
    html.includes('panel.textContent = compact;') && html.includes('panel.title = full;') &&
    !!telemetrySample && telemetrySample.startsWith('A/B/C raw 3/2/68') &&
    telemetrySample.includes('C pass/crowd/input/≥4/box 2/1/1/1/1') &&
    telemetrySample.includes('cand 3') && telemetrySample.includes('native240 px✓ Y≥25 76% glint 5/1') &&
    telemetrySample.includes('pupil 2/1') && telemetrySample.includes('12.4fps') &&
    telemetrySample.includes('35.8ms') && !telemetrySample.includes('…') &&
    !!telemetryMissingPixels && telemetryMissingPixels.startsWith('A/B/C raw 0/0/68') &&
    telemetryMissingPixels.includes('C pass/crowd/input/≥4/box 0/0/0/0/0') &&
    telemetryMissingPixels.includes('native240 px—(source<240)') &&
    !!telemetryDisabled && telemetryDisabled.includes('native240 off') &&
    html.includes('capture status: ') && html.includes('valid centered 240×240 RGBA crop') &&
    html.includes('pupil component bounds 15–90 native pixels'));
check('dark-pupil overlays use the localized orange/red labels and red is separate from an ordinary suspicion',
  html.includes("level === 'red' ? tr('Возможна камера!')") &&
    html.includes("level === 'orange' ? tr('Подозрительный объект')") &&
    html.includes('"Подозрительный объект":"Suspicious object"') &&
    html.includes('"Возможна камера!":"Possible camera!"'));
const shouldDrawMatch = html.match(/function shouldDrawV2Track\(track, includeCandidates = false\)[\s\S]*?\n  \}/);
let shouldDrawV2Track = null;
try { if (shouldDrawMatch) shouldDrawV2Track = vm.runInNewContext('(' + shouldDrawMatch[0] + ')'); } catch (_) {}
check('unconfirmed ? tracks stay hidden by default and appear only when the debug-candidate switch is enabled',
  !!shouldDrawV2Track && !shouldDrawV2Track({ level: '?', consecutiveHits: 2 }) &&
    shouldDrawV2Track({ level: '?', consecutiveHits: 2 }, true) &&
    html.includes('if (!shouldDrawV2Track(t, S.showCand)) continue;') &&
    html.includes('if (S.showCand) for (const candidate of candidates)') &&
    html.includes('detectorBoxToScreen(candidate, map'));
const mapFactoryMatch = html.match(/function makeProcessingMap\([\s\S]*?\n  \}/);
const boxProjectionMatch = html.match(/function detectorBoxToScreen\([\s\S]*?\n  \}/);
const clipOverlayMatch = html.match(/function clipOverlayBox\([\s\S]*?\n  \}/);
let makeProcessingMap = null, detectorBoxToScreen = null, clipOverlayBox = null;
try {
  if (mapFactoryMatch) makeProcessingMap = vm.runInNewContext('(' + mapFactoryMatch[0] + ')', { PROC_W: W, PROC_H: H });
  if (boxProjectionMatch) detectorBoxToScreen = vm.runInNewContext('(' + boxProjectionMatch[0] + ')');
  if (clipOverlayMatch) clipOverlayBox = vm.runInNewContext('(' + clipOverlayMatch[0] + ')');
} catch (_) {}
const coverMap = makeProcessingMap && makeProcessingMap(1280, 720, 320, 240, 1);
const coverCenter = coverMap && detectorBoxToScreen && detectorBoxToScreen(
  { x: 96, y: 72, w: 10, h: 8 }, coverMap, 1280, 720, 320, 240);
const zoomMap = makeProcessingMap && makeProcessingMap(1280, 720, 320, 240, 2);
const zoomCenter = zoomMap && detectorBoxToScreen && detectorBoxToScreen(
  { x: 96, y: 72, w: 20, h: 16 }, zoomMap, 1280, 720, 320, 240);
const squareMap = makeProcessingMap && makeProcessingMap(1280, 720, 320, 320, 1);
const squareCenter = squareMap && detectorBoxToScreen && detectorBoxToScreen(
  { x: 96, y: 72, w: 10, h: 8 }, squareMap, 1280, 720, 320, 320);
const edgeBounds = clipOverlayBox && clipOverlayBox({ x: 2, y: 3, width: 22, height: 22 }, 320, 240, 5);
check('192×144 processing map matches visible object-fit:cover crop and overlays land on the same visible center',
  !!coverMap && Math.abs(coverMap.sx - 160) < 1e-6 && Math.abs(coverMap.sw - 960) < 1e-6 &&
    Math.abs(coverMap.dw - 192) < 1e-6 && Math.abs(coverMap.dh - 144) < 1e-6 &&
    !!coverCenter && Math.abs(coverCenter.x - 160) < 1 && Math.abs(coverCenter.y - 120) < 1);
check('active digital zoom maps detector points and box sizes back onto the unzoomed visible video',
  !!zoomMap && Math.abs(zoomMap.sx - 400) < 1e-6 && !!zoomCenter &&
    Math.abs(zoomCenter.x - coverCenter.x) < 1 && Math.abs(zoomCenter.y - coverCenter.y) < 1 &&
    Math.abs(zoomCenter.width - coverCenter.width) < 1 && Math.abs(zoomCenter.height - coverCenter.height) < 1);
const cOrangeCover = pupilTrack4 && detectorBoxToScreen(pupilTrack4, coverMap, 1280, 720, 320, 240);
const cOrangeZoom = pupilTrack4 && detectorBoxToScreen(pupilTrack4, zoomMap, 1280, 720, 320, 240);
check('a 4-hit C track is drawable as orange and stays aligned through cover plus active zoom',
  !!pupilTrack4 && pupilTrack4.level === 'orange' && !!shouldDrawV2Track(pupilTrack4) &&
    !!cOrangeCover && !!cOrangeZoom && Math.abs(cOrangeCover.x - 160) < 2 &&
    Math.abs(cOrangeZoom.x - 160) < 2 && Math.abs(cOrangeZoom.y - 120) < 2 &&
    !!clipOverlayBox({ x: cOrangeZoom.x, y: cOrangeZoom.y,
      width: Math.max(24, cOrangeZoom.width), height: Math.max(24, cOrangeZoom.height) }, 320, 240, 5));
const offCenterProjection = zoomMap && detectorBoxToScreen({ x: 130, y: 50, w: 1, h: 1 },
  zoomMap, 1280, 720, 320, 240);
const offCenterSourceX = zoomMap && zoomMap.sx + (130.5 - zoomMap.dx) * zoomMap.sw / zoomMap.dw;
const offCenterSourceY = zoomMap && zoomMap.sy + (50.5 - zoomMap.dy) * zoomMap.sh / zoomMap.dh;
check('off-center digital-zoom projection matches source-to-cover coordinates',
  !!offCenterProjection && Math.abs(offCenterProjection.x - (offCenterSourceX - 160) / 3) < 1e-8 &&
  Math.abs(offCenterProjection.y - offCenterSourceY / 3) < 1e-8);
check('square mobile viewfinder uses its actual cover crop without stretching detector coordinates',
  !!squareMap && Math.abs(squareMap.sx - 280) < 1e-6 && Math.abs(squareMap.dx - 24) < 1e-6 &&
    !!squareCenter && Math.abs(squareCenter.x - 160) < 2 && Math.abs(squareCenter.y - 160) < 2);
check('overlay rectangles are clipped to the viewfinder so edge boxes cannot render outside it',
  !!edgeBounds && edgeBounds.left === 0 && edgeBounds.top === 0 && edgeBounds.width <= 320 &&
    edgeBounds.height <= 240 && !clipOverlayBox({ x: -300, y: 30, width: 20, height: 20 }, 320, 240, 4));
check('Worker results retain their submitted coordinate map so asynchronous zoom changes cannot shift boxes',
  html.includes('state.lastResultMap = resultMap || S.procMap || null') &&
    html.includes('window.__akpV2LastMap = state.lastResultMap') &&
    html.includes('performance.now() - sent.startedAt, true, sent.map)'));
check('viewfinder height adapts to available viewport and technical telemetry is gated by nested details',
  html.includes('.scan-page #gStage{aspect-ratio:auto;height:min(60vh,max(300px,calc(100vh - 365px)))') &&
    html.includes('height:min(60dvh,max(300px,calc(100dvh - 365px)))') &&
    html.includes('.scan-page #gStage .topbar{display:none}') &&
    !html.includes('id="gWorkerPilot"') &&
    html.includes('window.__akpWorkerDiagnostics') &&
    html.includes('showCand: false') && html.includes('<input type="checkbox" id="gShowCand">'));
check('native pupil tracks map through the 240×240 processing-map crop with the same localized orange/red labels',
  html.includes('result.detailPupilTracks') && html.includes('nativeDetailToScreen(pupil.x, pupil.y, pupil.__heldMap)') &&
    html.includes('const cropMap = savedMap || window.__akpV2LastMap || S.procMap') &&
    html.includes("level === 'orange' ? tr('Подозрительный объект')"));
const labelLayoutMatch=html.match(/function createLabelLayout\(\) \{[\s\S]*?\n  \}/);
let layout=null; try {layout=vm.runInNewContext('('+labelLayoutMatch[0]+')')();} catch(_) {}
if(layout){layout.begin('optical',100);layout.begin('ml',100);}
const l1=layout && layout.place('optical',10,30,100,17,320,240,100);
const l2=layout && layout.place('ml',12,30,100,17,320,240,100);
check('optical and ML labels avoid overlap while leaving detection boxes untouched',
  l1 && l2 && (l1.y+l1.h<=l2.y || l2.y+l2.h<=l1.y));
if(layout)layout.begin('ml',300);
const expiredLabel=layout && layout.place('ml',10,30,100,17,320,240,300);
check('stale labels expire and cannot block a new frame', expiredLabel && expiredLabel.y===30);
if(layout){layout.begin('optical',400);layout.begin('ml',400);}
const firstLabel=layout && layout.place('optical',40,40,110,17,320,240,400,'Подозрительный объект');
const duplicateLabel=layout && layout.place('ml',45,45,110,17,320,240,400,'Подозрительный объект');
const separateLabel=layout && layout.place('ml',150,40,110,17,320,240,400,'Подозрительный объект');
check('same-object duplicate label is suppressed; separate objects keep their labels',
  !!firstLabel && duplicateLabel===null && !!separateLabel);

const holdMatch = html.match(/function createRedBoxHold\([\s\S]*?\n  \}/);
let makeHold = null;
try { if (holdMatch) makeHold = vm.runInNewContext('(' + holdMatch[0] + ')'); } catch (_) {}
const visualHold = makeHold && makeHold();
const redOverview = { id: 7, level: 'red', seen: true, darkPupilConfirmed: true,
  pupilInnerGlintConfirmed: true, x: 80, y: 70 };
const redNative = { id: 7, level: 'red', seen: true, darkPupilConfirmed: true,
  innerGlintInPupil: true, x: 100, y: 100 };
const testMap = { sx: 24, sy: 1, sw: 240, sh: 240, dw: 192, dh: 144 };
if (visualHold) visualHold.update({ tracks: [redOverview], detailPupilTracks: [redNative] }, testMap, 1000);
testMap.sx = 0;
check('confirmed overview and native red boxes persist for 1200 ms with their original mapping',
  !!visualHold && visualHold.active(2199).length === 2 &&
    visualHold.active(2199).every(entry => entry.map.sx === 24) && visualHold.active(2200).length === 0);
if (visualHold) {
  visualHold.update({ tracks: [redOverview] }, testMap, 2000);
  visualHold.update({ tracks: [{ ...redOverview, seen: false }] }, testMap, 2600);
}
check('missing and unseen tracks do not renew the red hold; reset clears it',
  !!visualHold && visualHold.active(3200).length === 0 &&
    (visualHold.update({ tracks: [redOverview] }, testMap, 2800), visualHold.reset(), visualHold.active(2801).length === 0));
const orangeOverview = { ...redOverview, level: 'orange', pupilInnerGlintConfirmed: false };
if (visualHold) {
  visualHold.reset();
  visualHold.update({ tracks: [redOverview] }, testMap, 5000);
  visualHold.update({ tracks: [orangeOverview] }, testMap, 5500);
}
check('orange pupil survives frame loss and cannot overwrite an unexpired red hold',
  !!visualHold && visualHold.active(6199)[0].item.level === 'red' &&
    visualHold.active(6200)[0].item.level === 'orange' && visualHold.active(6699).length === 1 &&
    visualHold.active(6700).length === 0);
const orangeNative = { ...redNative, level: 'orange', innerGlintInPupil: false };
if (visualHold) { visualHold.reset(); visualHold.update({ detailPupilTracks: [orangeNative] }, testMap, 7000); }
check('native orange pupil is held for 1200 ms and reset clears it',
  !!visualHold && visualHold.active(8199).length === 1 &&
    (visualHold.reset(), visualHold.active(8200).length === 0));
const heldGlint = { id: 11, level: 'glint', seen: true, stable: true, darkPupilConfirmed: false, x: 80, y: 70 };
if (visualHold) { visualHold.reset(); visualHold.update({ tracks: [heldGlint] }, testMap, 9000); }
check('stable glint is visually held for 1200 ms but is not reclassified as a pupil',
  !!visualHold && visualHold.active(10199).length === 1 &&
    visualHold.active(10199)[0].item.level === 'glint' && visualHold.active(10200).length === 0);
check('detection banner follows the visible hold and clears when all marks expire',
  html.includes("detectionBanner.dataset.opticalDetection === '1'") &&
    html.includes("steadyGlint ? 'Блик · проверьте' : null") && html.includes('else banner(null)'));
check('red hint uses short translated text and red hold is visual only',
  html.includes("tr('Возможна камера! Проверьте эту точку')") &&
    ['en', 'zh', 'ja', 'ko'].every(lang => appDict[lang] && appDict[lang]['Возможна камера! Проверьте эту точку']) &&
    html.includes('redBoxHold.update(state.lastResult, state.lastResultMap, now, S.mode)') &&
    html.includes('redBoxHold.reset()'));
const instruction = 'Медленно ведите телефон вдоль подозрительных зон, слегка покачивая его из стороны в сторону, чтобы поймать отблеск линзы. При появлении рамки — осмотрите точку вблизи с фонариком.';
check('the scan screen and guide both show the user-requested instructions in all app locales',
  html.split(instruction).length >= 3 && html.includes('id="gScanGuidance"') &&
    ['en','zh','ja','ko'].every(lang=>appDict[lang] && appDict[lang][instruction]));
check('overview point threshold uses a 12–15 px local annulus instead of frame mean',
  coreSource.includes('d2 >= 12 * 12 && d2 <= 15 * 15') &&
  coreSource.includes('localLumaMean(x, y)') && coreSource.includes('farDistance ? 28 : 40') &&
  !coreSource.includes('meanBg + 40'));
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
check('red says “Possible camera!”, orange says “Suspicious object”, and gyro priority never upgrades a candidate',
  html.includes("level === 'red' ? tr('Возможна камера!')") &&
    html.includes("tr('Подозрительный объект')") &&
    coreSource.includes('gyroPriority: track.priority || 0') &&
    coreSource.includes('const red = pupilRed') &&
    coreSource.includes('const orange = immediateCOrange') &&
    !coreSource.includes('channelComboRed'));
check('the obsolete “Много бликов” banner handler is removed from the active detector path',
  !html.includes("banner('Много бликов:") && !html.includes("addLog(now2(), 'ИИ: шторм бликов"));
check('PWA precache includes the production v2 core next to its Worker',
  sw.includes("'./detector-v2-core.js'") && sw.includes("'./detector.worker.js'"));
check('package test command runs the production detector contract, not obsolete two-stage Worker tests',
  packageJson.scripts.test.includes('tests/test_detector_worker_pilot.js') &&
    !packageJson.scripts.test.includes('tests/test_worker_frame_enrichment_parity.js') &&
    !packageJson.scripts.test.includes('tests/test_worker_native_bright_cores.js') &&
    !packageJson.scripts.test.includes('tests/test_worker_texture_prioritization.js'));

// Viewfinder bounds are applied in detector space after the exact crop mapping.
const boundScene = brightScene(230);
const rejectedBound = core.createDetector().processFrame({ pixels: boundScene, mode: 'cont', phaseOn: true,
  detectionBounds: { minX: 0, maxX: 20, minY: 0, maxY: 20 } });
check('overview candidate outside transformed visible bounds is rejected', rejectedBound.candidates.length === 0);
const nativeBoundDetector = core.createDetector();
const mapBounds = { originX: 0, originY: 0, scaleX: 0.5, scaleY: 0.5 };
let nativeBoundResult;
for (let i = 0; i < 5; i++) nativeBoundResult = nativeBoundDetector.processFrame(nativePupilInput(
  nativeOvalPupilWithGlintScene(), { mode: 'cont', detailGridTransform: mapBounds,
  detectionBounds: { minX: 0, maxX: 40, minY: 0, maxY: 40 } }));
check('native candidates outside mapped visible bounds never become tracks', nativeBoundResult.detailPupilTracks.length === 0);
const nativeContDetector = core.createDetector();
let nativeContResult;
for (let i = 0; i < 8; i++) nativeContResult = nativeContDetector.processFrame(nativePupilInput(
  nativeOvalPupilWithGlintScene(), { mode: 'cont', flashAvailable: false }));
check('continuous native pupil with stable glint reaches red without flash cycles',
  nativeContResult.detailPupilTracks.some(t => t.level === 'red') && nativeContResult.detailResponses.length === 0);
check('viewfinder bounds flow through worker and apply to held native and overview boxes',
  workerSource.includes('detectionBounds: settings.detectionBounds') &&
  html.includes('detectorVisibleBounds(map, sourceWidth, sourceHeight,') &&
  html.includes('insideViewfinderMargin(projection.x, projection.y, viewWidth, viewHeight)') &&
  html.includes('insideViewfinderMargin(sx, sy, viewWidth, viewHeight)'));

// A fixed local target must not depend on the rest of the image brightness.
const localDark = pupilDiskScene(15, 80, 15), localBright = new Uint8ClampedArray(localDark);
for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
  if (Math.abs(x - 96) < 24 && Math.abs(y - 72) < 24) continue;
  const p = (y * W + x) * 4; localBright[p] = localBright[p + 1] = localBright[p + 2] = 240;
}
const localResult = image => core.createDetector().processFrame({ pixels: image, mode: 'cont' });
const ld = localResult(localDark), lb = localResult(localBright);
check('overview local pupil detection is unchanged by distant bright background',
  ld.diagnostics.meanBg !== lb.diagnostics.meanBg &&
  ld.candidates.some(c => c.evidence.C) && lb.candidates.some(c => c.evidence.C));
const nativeDarkBg = nativeOvalPupilScene(15, 9, 48, 30);
const nativeBrightBg = new Uint8ClampedArray(nativeDarkBg);
for (let y = 0; y < 240; y++) for (let x = 0; x < 240; x++) {
  if (Math.abs(x - 120) < 24 && Math.abs(y - 120) < 24) continue;
  const p = (y * 240 + x) * 4; nativeBrightBg[p] = nativeBrightBg[p + 1] = nativeBrightBg[p + 2] = 220;
}
const nd = core.createDetector().processFrame(nativePupilInput(nativeDarkBg, {mode: 'cont'}));
const nb = core.createDetector().processFrame(nativePupilInput(nativeBrightBg, {mode: 'cont'}));
check('native pupil local contrast is unchanged by distant bright background',
  nd.diagnostics.detailPupilCandidates === 1 && nb.diagnostics.detailPupilCandidates === 1);
const movingNativeDetector = core.createDetector();
let movingNative;
for (const dx of [0, 5, 10, 15, 20]) movingNative = movingNativeDetector.processFrame(
  nativePupilInput(nativeOvalPupilScene(15, 9, 80, 40, dx), {mode: 'cont'}));
check('continuous native association follows moving pupil with current, not historical mean, coordinates',
  movingNative.detailPupilTracks.some(t => t.level === 'orange' && Math.abs(t.x - 140) < 1 && t.consecutiveHits === 5));
const movingOverviewDetector = core.createDetector();
let movingOverview;
for (const dx of [0, 5, 10, 15, 20]) {
  const image = frame(80); rect(image, 96 + dx - 1, 71, 3, 3, [15, 15, 15]);
  movingOverview = movingOverviewDetector.processFrame({pixels: image, mode: 'cont'});
}
check('continuous overview association keeps tracking across cumulative motion beyond eight pixels',
  movingOverview.tracks.some(t => t.level === 'orange' && Math.abs(t.x - 116) <= 1 && t.consecutiveCHits === 5));

const safeMotionHold = makeHold();
safeMotionHold.update({tracks: [redOverview]}, testMap, 0, 'cont');
safeMotionHold.update({tracks: [{...orangeOverview, x: 99, y: 77, w: 9, h: 8}]}, testMap, 100, 'cont');
check('unexpired red visual hold follows the newest same-ID observation without extending red expiry',
  safeMotionHold.active(200)[0].item.level === 'red' && safeMotionHold.active(200)[0].item.x === 99 &&
  safeMotionHold.active(1200)[0].item.level === 'orange');
safeMotionHold.update({tracks: []}, testMap, 1300, 'cont');
check('continuous hold disappears when its track is lost instead of lingering on the wall',
  safeMotionHold.active(1301).length === 0);
const farPupilDetector = core.createDetector(), nearPupilDetector = core.createDetector();
let farPupil, nearPupil;
for (let i = 0; i < 3; i++) {
  farPupil = farPupilDetector.processFrame(nativePupilInput(nativeOvalPupilWithGlintScene(),
    { mode: 'cont', distanceMode: 'ceiling' }));
  nearPupil = nearPupilDetector.processFrame(nativePupilInput(nativeOvalPupilWithGlintScene(),
    { mode: 'cont', distanceMode: 'near' }));
}
check('far continuous native pupil with repeated central glint becomes red on third frame, near remains orange',
  farPupil.detailPupilTracks.some(t => t.level === 'red' && t.innerGlintInPupil) &&
  nearPupil.detailPupilTracks.some(t => t.level === 'orange'));
const farNoGlint = core.createDetector(); let farNoGlintResult;
for (let i = 0; i < 3; i++) farNoGlintResult = farNoGlint.processFrame(nativePupilInput(
  nativeOvalPupilScene(), {mode: 'cont', distanceMode: 'ceiling'}));
check('far dark pupil without glint is not red',
  farNoGlintResult.detailPupilTracks.some(t => t.level === 'orange') &&
  farNoGlintResult.detailPupilTracks.every(t => t.level !== 'red'));
const widerWindow = core.createDetector(); let widerResult;
for (const dx of [0, 18, 36]) widerResult = widerWindow.processFrame(
  nativePupilInput(nativeOvalPupilScene(15, 9, 80, 40, dx), {mode: 'cont'}));
check('native continuous nearest-neighbour window keeps the same track over 18 px steps',
  widerResult.detailPupilTracks.some(t => t.level === 'orange' && t.consecutiveHits === 3 && Math.abs(t.x - 156) < 1));

const farContrastSequence = (coreY, ringY, mode = 'cont') => {
  const detector = core.createDetector(); let result;
  for (let i = 0; i < 5; i++) result = detector.processFrame({
    pixels: darkCoreScene(coreY, ringY, 2), mode, phaseOn: true,
    flashAvailable: false, distanceMode: 'ceiling'
  });
  return result;
};
const farDelta20 = farContrastSequence(25, 45), farDelta19 = farContrastSequence(25, 36);
check('far 2×2 pupil at inclusive 20 luma contrast reaches orange without glint',
  farDelta20.tracks.some(t => t.level === 'orange' && t.darkPupilConfirmed && !t.pupilInnerGlintConfirmed));
check('far 2×2 pupil below 12 luma contrast on a dark ring stays unqualified',
  !farDelta19.candidates.some(c => c.evidence.C) && !farDelta19.tracks.some(t => t.level === 'orange' || t.level === 'red'));
const farBlinkDelta20 = farContrastSequence(25, 45, 'blink');
check('far contrast rule applies in blink mode without manufacturing flash evidence',
  farBlinkDelta20.tracks.some(t => t.level === 'orange' && !t.pupilInnerGlintConfirmed));
const farHintText = 'Для осмотра дальних стен и потолка переключитесь в режим «Вдали».';
check('near mode displays a localized hint to switch to far mode for distant walls and ceilings',
  html.includes('id="gFarHint"') && html.includes("hint.hidden = S.distanceMode !== 'near'") &&
  ['en','zh','ja','ko'].every(lang => appDict[lang] && appDict[lang][farHintText]));
const distanceChangeSnippet = html.slice(html.indexOf("document.querySelectorAll('#gDistanceMode button').forEach(button => button.onclick"),
  html.indexOf("  updateDistancePicker();\n\n  $('btnGStart')"));
check('distance switch immediately clears overlays, cancels worker/fallback and increments epoch before zoom',
  distanceChangeSnippet.includes('S.workerEpoch = (S.workerEpoch || 0) + 1; workerPilot.cancelPending()') &&
  distanceChangeSnippet.includes('octx.clearRect(0, 0, overlay.width, overlay.height)') &&
  distanceChangeSnippet.includes('setZoom(1)') && html.includes("worker.postMessage({ type: 'RESET' })") &&
  html.includes('if (fallbackDetector) fallbackDetector.reset()') &&
  html.includes('sent.epoch !== (S.workerEpoch || 0)'));

const dimDisk = pupilDiskScene(9, 25, 10);
rect(dimDisk, 96, 72, 1, 1, [80,80,80]);
const dimGlintTracker = core.createDetector();
const dimOne = dimGlintTracker.processFrame({pixels: dimDisk, mode:'cont', distanceMode:'ceiling'});
dimGlintTracker.processFrame({pixels: dimDisk, mode:'cont', distanceMode:'ceiling'});
const dimThree = dimGlintTracker.processFrame({pixels: dimDisk, mode:'cont', distanceMode:'ceiling'});
check('1px glint in dark bounded round pupil remains provisional initially and becomes red after 3 frames',
  dimOne.tracks.every(t => t.level === '?') && dimThree.tracks.some(t => t.level === 'red'));
const darkRingDetector = core.createDetector(); let darkRingResult;
for (let i=0; i<4; i++) darkRingResult = darkRingDetector.processFrame({pixels: pupilDiskScene(5, 25, 10), mode:'cont', distanceMode:'ceiling'});
check('round pupil on dark 25 luma plastic with 15-unit contrast reaches orange',
  darkRingResult.tracks.some(t => t.level === 'orange'));
const flatDim = frame(25); rect(flatDim,96,72,1,1,[80,80,80]);
const flatDimDetector = core.createDetector(); let flatDimResult;
for (let i=0; i<4; i++) flatDimResult = flatDimDetector.processFrame({pixels:flatDim, mode:'cont'});
check('dim bright point without a bounded round dark pupil is not promoted',
  flatDimResult.tracks.every(t => t.level !== 'orange' && t.level !== 'red'));

function dimGlintResultAt(value, coreY = 10, plasticY = 25) {
  const image = pupilDiskScene(9, plasticY, coreY);
  rect(image, 96, 72, 1, 1, [value,value,value]);
  const detector = core.createDetector(); let result;
  for (let i = 0; i < 3; i++) result = detector.processFrame({pixels:image, mode:'cont', distanceMode:'ceiling'});
  return result;
}
check('relative glint Y=70 and Y=110 boundaries both permit red after three frames',
  dimGlintResultAt(70).tracks.some(t => t.level === 'red') &&
  dimGlintResultAt(110).tracks.some(t => t.level === 'red'));
check('Y=64 or a ratio below 2.0 does not trigger the microglint red path',
  dimGlintResultAt(64).tracks.every(t => t.level !== 'red') &&
  dimGlintResultAt(65, 34, 49).tracks.every(t => t.level !== 'red'));
check('dark ring contrast boundary is inclusive at 12 and excludes 11',
  core.passesChannelCPupilContrast(10,22,false,true) && !core.passesChannelCPupilContrast(10,21,false,true));

function weakPointSequence(positions, value = 80, bg = 40, distance = 'near') {
  const detector = core.createDetector(), results = [];
  for (const x of positions) {
    const f = frame(bg); rect(f, x, 70, 1, 1, [value,value,value]);
    results.push(detector.processFrame({pixels:f, mode:'cont', distanceMode:distance}));
  }
  return results;
}
for (const distance of ['near', 'ceiling']) {
  const sample = weakPointSequence([80,80,80], 80, 40, distance);
  const farFast = distance === 'ceiling';
  check(distance + ' 1×1 point with exact 2× ring ratio is provisional for 2–3 frames, then glint only',
    sample[0].tracks.every(t => t.level === '?') &&
    (farFast || sample[1].tracks.every(t => t.level === '?')) &&
    sample[2].tracks.some(t => t.level === 'glint' && !t.darkPupilConfirmed) &&
    sample[2].tracks.every(t => t.level !== 'red'));
}
const shiftedWeak = weakPointSequence([70,85,100], 65, 25);
check('weak 1×1 glint remains associated at inclusive 15 px steps',
  shiftedWeak[2].tracks.some(t => t.level === 'glint' && t.consecutiveHits === 3 && t.x === 100));
const jumpedWeak = weakPointSequence([70,86,102], 65, 25);
check('a weak 1×1 glint moving by 16 px does not build a false 3-frame streak',
  jumpedWeak[2].tracks.every(t => t.level !== 'glint' && t.level !== 'red'));
const weakThreshold = weakPointSequence([80,80,80], 64, 25);
check('a 1×1 point below Y=65 does not trigger the microglint path',
  weakThreshold[2].tracks.every(t => t.level !== 'glint' && t.level !== 'red'));
const ring45 = weakPointSequence([80,80,80], 90, 45);
const ring46 = weakPointSequence([80,80,80], 92, 46);
check('microglint ring upper boundary is inclusive at 45 and rejects 46',
  ring45[2].tracks.some(t => t.level === 'glint') && ring46[2].tracks.every(t => t.level !== 'glint'));

function microFrame(peak = 80, background = 20, x = 160, y = 160, size = 1, coreY = Math.max(0, background-12)) {
  const data = rgbaFrame(320, 320, background);
  // A locally bounded dark pupil, surrounded by a slightly brighter dark housing.
  for (let dy=-5;dy<=5;dy++) for (let dx=-5;dx<=5;dx++) if (dx*dx+dy*dy<=25) {
    const p = ((y+dy)*320+x+dx)*4, core = coreY;
    data[p]=data[p+1]=data[p+2]=core;
  }
  for (let dy=0;dy<size;dy++) for (let dx=0;dx<size;dx++) {
    const p = ((y+dy)*320+x+dx)*4; data[p]=data[p+1]=data[p+2]=peak;
  }
  return data;
}
const microMap = {originX: 10, originY: 5, scaleX: .5, scaleY: .5};
const oldDetailMap = {originX: 30, originY: 25, scaleX: .5, scaleY: .5};
const microInput = (p, overrides = {}) => ({pixels:frame(20), mode:'cont', detailScanEnabled:true,
  microPixels:p, microGridTransform:microMap, detailGridTransform:oldDetailMap, ...overrides});
const microDetector = core.createDetector();
const microOne = microDetector.processFrame(microInput(microFrame(65)));
microDetector.processFrame(microInput(microFrame(65)));
const microThree = microDetector.processFrame(microInput(microFrame(65)));
const microRed = microThree.detailPupilTracks.find(t => t.microOpticalCandidate);
check('native 320×320 microglint remains provisional until three continuous observations',
  !microOne.detailPupilTracks.some(t => t.microOpticalCandidate) && microRed && microRed.level === 'red' &&
  microRed.cameraPresenceConfirmed === false && microRed.consecutiveHits === 3);
check('320 crop coordinates map into the existing 240 crop without offset errors',
  microRed && Math.abs(microRed.x - 120) < 1e-9 && Math.abs(microRed.y - 120) < 1e-9);
const testMicro = (pixel, overrides = {}) => {
  const detector = core.createDetector(); let result;
  for (let j=0; j<3; j++) result = detector.processFrame(microInput(pixel, overrides));
  return result;
};
check('native microglint enforces brightness, contrast, ring and peak-size limits',
  !testMicro(microFrame(64,20)).detailPupilTracks.some(t=>t.microOpticalCandidate) &&
  !testMicro(microFrame(69,47,160,160,1,35)).detailPupilTracks.some(t=>t.microOpticalCandidate) &&
  !testMicro(microFrame(90,48,160,160,1,36)).detailPupilTracks.some(t=>t.microOpticalCandidate) &&
  !testMicro(microFrame(100,20,160,160,4)).detailPupilTracks.some(t=>t.microOpticalCandidate) &&
  testMicro(microFrame(75,47,160,160,1,35)).detailPupilTracks.some(t=>t.microOpticalCandidate));
check('native 320×320 pixel outside the visible-margin transform is ignored',
  !testMicro(microFrame(), {detectionBounds:{minX:0,maxX:50,minY:0,maxY:50}}).detailPupilTracks.some(t=>t.microOpticalCandidate));
const nativeMicroMotion = core.createDetector(); let microMotion;
for (const x of [145,155,165]) microMotion = nativeMicroMotion.processFrame(microInput(microFrame(80,20,x)));
check('native microglint follows a moving point using its latest position',
  microMotion.detailPupilTracks.some(t=>t.microOpticalCandidate && t.level==='red' && t.x===125));
const nativeMicroGap = core.createDetector();
nativeMicroGap.processFrame(microInput(microFrame()));
nativeMicroGap.processFrame(microInput(microFrame()));
nativeMicroGap.processFrame(microInput(rgbaFrame(320,320,20)));
const microAfterGap = nativeMicroGap.processFrame(microInput(microFrame()));
check('a missing observation resets the microglint streak', !microAfterGap.detailPupilTracks.some(t=>t.microOpticalCandidate));
const microWorker = makeWorkerHarness(); let microWorkerResult;
for (let j=0;j<3;j++) microWorker.workerSelf.onmessage({data:{type:'PROCESS_FRAME', id:200+j,epoch:9,
  pixels:frame(20).buffer, microPixels:microFrame().buffer, phaseOn:true,
  settings:{mode:'cont',detailScanEnabled:true,microGridTransform:microMap,detailGridTransform:oldDetailMap}}});
microWorkerResult = microWorker.replies.at(-1).result;
check('Worker receives uncompressed 320 buffer and returns the same mapped candidate',
  microWorkerResult.detailPupilTracks.some(t=>t.microOpticalCandidate && t.x===120 && t.y===120));
check('native micro path is wired for bitmap worker and main-thread fallback, without interpolation',
  workerSource.includes('microPixelsFromBitmap(message.bitmap, settings.microCrop)') &&
  html.includes('captureNativeMicro(src, settings.microCrop)') &&
  html.includes('microNativeContext.drawImage(src, crop.sx, crop.sy, MICRO_NATIVE_SIZE, MICRO_NATIVE_SIZE,') &&
  html.includes('microGridTransform: microCrop ? nativeDetailGridTransform'));

const blinkMicroDetector = core.createDetector(); let blinkMicroResult;
for (let i=1;i<=3;i++) {
  blinkMicroDetector.processFrame(microInput(microFrame(), {mode:'blink',phaseOn:false,flashAvailable:true,cycleId:i}));
  blinkMicroResult = blinkMicroDetector.processFrame(microInput(microFrame(), {mode:'blink',phaseOn:true,flashAvailable:true,cycleId:i}));
}
check('native microglint counts ON observations and preserves streak over OFF phases',
  blinkMicroResult.detailPupilTracks.some(t => t.microOpticalCandidate && t.level === 'red' && t.consecutiveHits === 3));
const bitmapMicroWorker = makeWorkerHarness(true); let bitmapMicroResult;
for (let j=0;j<3;j++) {
  const bitmap = new FakeBitmap(320,320,microFrame());
  bitmapMicroWorker.workerSelf.onmessage({data:{type:'PROCESS_FRAME',id:300+j,epoch:11,bitmap,phaseOn:true,
    map:{sx:0,sy:0,sw:320,sh:320,dx:24,dy:0,dw:144,dh:144},
    settings:{mode:'cont',detailScanEnabled:true,microCrop:{sx:0,sy:0,sw:320,sh:320},
      detailCrop:{sx:40,sy:40,sw:240,sh:240},microGridTransform:microMap,detailGridTransform:oldDetailMap}}});
  bitmapMicroResult = bitmapMicroWorker.replies.at(-1).result;
}
check('bitmap Worker captures native 320 crop 1:1 and returns micro track',
  bitmapMicroResult.detailPupilTracks.some(t=>t.microOpticalCandidate && t.x===120 && t.y===120));
const projection320Map = makeProcessingMap(1280,720,320,240,2);
const nativeDetailGridTransform = vm.runInNewContext('(' + html.match(/function nativeDetailGridTransform\([\s\S]*?\n\}/)[0] + ')', {nativeDetailCropPlan:nativeDetailCropPlanFn});
const nativeDetailPointToScreen = vm.runInNewContext('(' + html.match(/function nativeDetailPointToScreen\([\s\S]*?\n\}/)[0] + ')');
const microCrop320 = nativeDetailCropPlanFn(1280,720,projection320Map,320);
const detailCrop240 = nativeDetailCropPlanFn(1280,720,projection320Map,240);
const mt320 = nativeDetailGridTransform(1280,720,projection320Map,microCrop320,320);
const mt240 = nativeDetailGridTransform(1280,720,projection320Map,detailCrop240,240);
const testX = 190, testY = 145;
const mappedX = (mt320.originX + testX * mt320.scaleX - mt240.originX) / mt240.scaleX;
const mappedY = (mt320.originY + testY * mt320.scaleY - mt240.originY) / mt240.scaleY;
const screenA = nativeDetailPointToScreen(microCrop320,testX,testY,1280,720,320,240);
const screenB = nativeDetailPointToScreen(detailCrop240,mappedX,mappedY,1280,720,320,240);
check('off-center 320 native point projects identically through 240 mapping under zoom and cover',
  Math.hypot(screenA[0]-screenB[0], screenA[1]-screenB[1]) < 1e-8);

const micro3 = testMicro(microFrame(80,20,160,160,3));
check('3×3 native compact peak is centered within one source pixel',
  micro3.detailPupilTracks.some(t=>t.microOpticalCandidate && Math.abs(t.x-121)<=.6 && Math.abs(t.y-121)<=.6));

const microCaptureMatch = html.match(/function captureNativeMicro\(src, crop\) \{[\s\S]*?\n  \}/);
let fallbackMicroPixels;
if (microCaptureMatch) {
  const v = {width:320,height:320,videoWidth:320,videoHeight:320,pixels:microFrame()};
  const captureFn = vm.runInNewContext('(' + microCaptureMatch[0] + ')', {
    microNativeContext:new FakeOffscreenCanvas(320,320).getContext('2d'), MICRO_NATIVE_SIZE:320,
    video:v, S:{demo:false}
  });
  fallbackMicroPixels = captureFn(v,{sx:0,sy:0,sw:320,sh:320});
}
check('main-thread fallback captures all 320×320 source pixels 1:1',
  fallbackMicroPixels && fallbackMicroPixels.length===320*320*4 && fallbackMicroPixels[(160*320+160)*4]===80);
const microReset = core.createDetector();
microReset.processFrame(microInput(microFrame())); microReset.processFrame(microInput(microFrame()));
microReset.reset();
check('detector reset clears the native microglint observation streak',
  !microReset.processFrame(microInput(microFrame())).detailPupilTracks.some(t=>t.microOpticalCandidate));
check('new native micro candidates do not request vibration',
  html.includes('if (!item.micro) vibrateDouble();') && html.includes('micro: item.microOpticalCandidate === true'));

function microSceneWithPoints(points, background = 25, coreY = 10, pupilRadius = 5, peakSize = 1) {
  const img = rgbaFrame(320,320,background);
  for (const [cx,cy] of points) {
    for (let dy=-pupilRadius;dy<=pupilRadius;dy++) for (let dx=-pupilRadius;dx<=pupilRadius;dx++) {
      if (dx*dx+dy*dy>pupilRadius*pupilRadius) continue;
      const p=((cy+dy)*320+cx+dx)*4; img[p]=img[p+1]=img[p+2]=coreY;
    }
    const off=Math.floor(peakSize/2);
    for (let dy=0;dy<peakSize;dy++) for (let dx=0;dx<peakSize;dx++) {
      const p=((cy+dy-off)*320+cx+dx-off)*4; img[p]=img[p+1]=img[p+2]=100;
    }
  }
  return img;
}
const uniformDark = rgbaFrame(320,320,20);
{ const p=(160*320+160)*4; uniformDark[p]=uniformDark[p+1]=uniformDark[p+2]=100; }
check('an isolated peak on uniform dark glass never becomes a native micro red mark',
  !testMicro(uniformDark).detailPupilTracks.some(t=>t.microOpticalCandidate));
const crowdFixture = microSceneWithPoints([[80,80],[160,160],[240,240]]);
const crowdTracker = core.createDetector(); let crowded;
for (let i=0;i<4;i++) crowded = crowdTracker.processFrame(microInput(crowdFixture));
check('three native micro peaks reject the whole frame and reset the streak',
  crowded.diagnostics.microStatus === 'crowded' && !crowded.detailPupilTracks.some(t=>t.microOpticalCandidate));
const crowdRecovery = crowdTracker.processFrame(microInput(microSceneWithPoints([[160,160]])));
check('after a crowded frame an isolated point must start a new streak',
  !crowdRecovery.detailPupilTracks.some(t=>t.microOpticalCandidate));
const twoFixture = microSceneWithPoints([[100,120],[210,200]]);
check('up to two distinct bounded pupils may produce at most two native micro marks',
  testMicro(twoFixture).detailPupilTracks.filter(t=>t.microOpticalCandidate).length === 2);
const enlargedFixture = microSceneWithPoints([[160,160]],25,10,10,5);
check('a centered 5×5 glint within a bounded pupil is allowed only when zoomed',
  testMicro(enlargedFixture,{zoom:2}).detailPupilTracks.some(t=>t.microOpticalCandidate) &&
  !testMicro(enlargedFixture,{zoom:1}).detailPupilTracks.some(t=>t.microOpticalCandidate));
check('technical crop diagnostics are removed from the visible interface',
  !html.includes('id="gWorkerPilot"') && !html.includes('<details class="diagnostic-details">'));

check('native microglint requires 40 luma units of contrast as well as 2× ratio',
  !testMicro(microFrame(72,46,160,160,1,34)).detailPupilTracks.some(t=>t.microOpticalCandidate) &&
  testMicro(microFrame(74,46,160,160,1,34)).detailPupilTracks.some(t=>t.microOpticalCandidate));

// A separate weak optical cue must never require ML or claim a camera.
function softFrame(points, background=55, side=1) {
  const a=rgbaFrame(320,320,background);
  for(const [x,y,v] of points) for(let dy=0;dy<side;dy++) for(let dx=0;dx<side;dx++) {
    const p=((y+dy)*320+x+dx)*4;a[p]=a[p+1]=a[p+2]=v;
  }
  return a;
}
function softSequence(xs, peaks, extras={}) {
  const d=core.createDetector();let result;
  for(let i=0;i<xs.length;i++) result=d.processFrame(microInput(softFrame([[xs[i],160,peaks[i]]]),extras));
  return result;
}
const softMoving=softSequence([160,161,162,163],[100,120,100,120]);
check('central local peak with temporal change is a glint without ML or camera confirmation',
  softMoving.detailPupilTracks.some(t=>t.softMicroGlint && t.level==='glint' && !t.cameraPresenceConfirmed));
check('soft point requires both movement and changing brightness',
  !softSequence([160,160,160,160],[100,120,100,120]).detailPupilTracks.some(t=>t.softMicroGlint) &&
  !softSequence([160,161,162,163],[100,100,100,100]).detailPupilTracks.some(t=>t.softMicroGlint));
check('soft point is constrained to the central crop and continuous mode',
  !softSequence([90,91,92,93],[100,120,100,120]).detailPupilTracks.some(t=>t.softMicroGlint) &&
  !softSequence([160,161,162,163],[100,120,100,120],{mode:'blink',phaseOn:true}).detailPupilTracks.some(t=>t.softMicroGlint));
const softCrowd=core.createDetector();let softCrowdResult;
for(let i=0;i<4;i++)softCrowdResult=softCrowd.processFrame(microInput(softFrame([[130+i,140,100+i*6],[160+i,150,100+i*6],[190+i,170,100+i*6]])));
check('three soft peaks suppress rather than produce glints',
  softCrowdResult.diagnostics.softMicroStatus==='crowded' && !softCrowdResult.detailPupilTracks.some(t=>t.softMicroGlint));
const darkMicro=core.createDetector(); let darkMicroResult;
for(let i=0;i<4;i++)darkMicroResult=darkMicro.processFrame(microInput(softFrame([[160+i,160,i%2?110:90]],20,2)));
check('moving 2x2 point on a dark background is an independent optical glint',
  darkMicroResult.detailPupilTracks.some(t=>t.softMicroGlint && t.level==='glint'));
const darkStatic=core.createDetector();let darkStaticResult;
for(let i=0;i<4;i++)darkStaticResult=darkStatic.processFrame(microInput(softFrame([[160,160,i%2?110:90]],20,2)));
check('stationary dark-background point is not a soft glint',
  !darkStaticResult.detailPupilTracks.some(t=>t.softMicroGlint));
const broadDetector=core.createDetector();let broadResult;
for(let i=0;i<4;i++)broadResult=broadDetector.processFrame(microInput(softFrame([[160+i,160,100+i*6]],55,4)));
check('broad highlights cannot trigger the soft point-glint branch', !broadResult.detailPupilTracks.some(t=>t.softMicroGlint));
const softWorker = makeWorkerHarness();
for(let i=0;i<4;i++)softWorker.workerSelf.onmessage({data:{type:'PROCESS_FRAME',id:600+i,epoch:7,
  pixels:frame(20).buffer,microPixels:softFrame([[160+i,160,i%2?120:100]]).buffer,phaseOn:true,
  settings:{mode:'cont',detailScanEnabled:true,microGridTransform:microMap,detailGridTransform:oldDetailMap}}});
check('Worker returns soft native glint without consulting ML',
  softWorker.replies.at(-1).result.detailPupilTracks.some(t=>t.softMicroGlint && t.level==='glint'));
const gapSoft = core.createDetector();let afterSoftGap;
for(let i=0;i<3;i++)gapSoft.processFrame(microInput(softFrame([[160+i,160,i%2?120:100]])));
gapSoft.processFrame(microInput(softFrame([])));
afterSoftGap=gapSoft.processFrame(microInput(softFrame([[163,160,120]])));
check('soft optical cue resets after a missing observation', !afterSoftGap.detailPupilTracks.some(t=>t.softMicroGlint));

console.log('\n' + (fail ? '❌' : '✅') + ' итого: ' + pass + ' пройдено, ' + fail + ' провалено');
process.exit(fail ? 1 : 0);
