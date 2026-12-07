#!/usr/bin/env node
'use strict';
/* Зафиксированные инварианты детектора: размер не даёт красный сам по себе,
   непрерывный фонарь остаётся кандидатом, scene-space drift проверяется
   без знака и после реального движения. Симулятор должен хранить те же правила. */
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const app = fs.readFileSync(path.join(ROOT, 'site/index.html'), 'utf8');
const sim = fs.readFileSync(path.join(ROOT, 'tools/sim25.js'), 'utf8');
let pass = 0, fail = 0;
const check = (name, condition, detail) => {
  if (condition) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (detail ? ' — ' + detail : '')); }
};

const classifyAt = app.indexOf('function classify(t) {');
const classifyEnd = app.indexOf('/* ---- v18: АНАЛИЗ СТЕНЫ ----', classifyAt);
const classify = app.slice(classifyAt, classifyEnd);
const moveAt = app.indexOf('const MOVE_UNIT = PROC_W / 12;');
const moveEnd = app.indexOf('function updateTracker(blobs, phaseOn, now, frameTrusted) {', moveAt);
const moveSource = app.slice(moveAt, moveEnd);
const syncAt = app.indexOf('function syncOK(t) {');
const syncEnd = app.indexOf('const LENS_MAX =', syncAt);
const syncSource = app.slice(syncAt, syncEnd);
const lensAt = syncEnd;
const motionAt = app.indexOf('function motionOK(t) {', lensAt);
const lensSource = app.slice(lensAt, motionAt);
const motionEnd = app.indexOf('/* Размер сверяется с отдельной крупной областью', motionAt);
const motionSource = app.slice(motionAt, motionEnd);
const sizeRuleAt = app.indexOf('function sizeRuleOK(t) {');
const sizeRuleEnd = app.indexOf('\n  }', sizeRuleAt) + 4;
const sizeRuleSource = app.slice(sizeRuleAt, sizeRuleEnd);
const sceneAt = app.indexOf('function sceneStableOK(t) {');
const sceneEnd = app.indexOf('\n  }', sceneAt) + 4;
const sceneSource = app.slice(sceneAt, sceneEnd);
const trackerAt = app.indexOf('function updateTracker(blobs, phaseOn, now, frameTrusted) {');
const trackerEnd = app.indexOf('function syncOK(t)', trackerAt);
const trackerSource = app.slice(trackerAt, trackerEnd);
const smearGateAt = app.indexOf('const trackerFrameSmeared = !S.demo && ts - (S.smearTs || 0) < 400;');
const smearGateEnd = app.indexOf('    updateTracker(tblobs, phaseOn, performance.now(), trackerFrameTrusted);', smearGateAt);
const smearGateSource = app.slice(smearGateAt, smearGateEnd);
const blurAt = app.indexOf('/* v32: живые фото —');
const blurEnd = app.indexOf('let potF = 0, potQ', blurAt);
const blurSource = app.slice(blurAt, blurEnd);
const focusPlanAt = app.indexOf('function focusAssistPlan(modes) {');
const focusPlanEnd = app.indexOf('\n  function torchAdv', focusPlanAt);
const focusPlanSource = app.slice(focusPlanAt, focusPlanEnd);
const focusAssistAt = app.indexOf('function applyFocusMode(mode, targetTrack, generation) {');
const focusAssistEnd = app.indexOf('\n  function startBlink()', focusAssistAt);
const focusAssistSource = app.slice(focusAssistAt, focusAssistEnd);
const whyAt = app.indexOf('(function debugPanel() {');
const whyEnd = app.indexOf('\n  function syncModeUI()', whyAt);
const whySource = app.slice(whyAt, whyEnd);
const rowsAt = whySource.indexOf('function rows() {');
const renderAt = whySource.indexOf('function render()', rowsAt);
const rowsSource = whySource.slice(rowsAt, renderAt);
const renderSource = whySource.slice(renderAt);
const sessionAt = app.indexOf('function sessionDiag() {');
const sessionEnd = app.indexOf('\n  const scanCells = new Map();', sessionAt);
const sessionSource = app.slice(sessionAt, sessionEnd);
const autoModeAt = app.indexOf('function autoMode() {');
const autoModeEnd = app.indexOf('\n  window.__akpAutoMode', autoModeAt);
const autoModeSource = app.slice(autoModeAt, autoModeEnd);
const safeCapsAt = app.indexOf('function safeTrackCapabilities(videoTrack) {');
const safeCapsEnd = app.indexOf('\n  function torchAdv', safeCapsAt);
const safeCapsSource = app.slice(safeCapsAt, safeCapsEnd);
const groupAt = app.indexOf('function sameGlintGroup(a, b) {');
const groupEnd = app.indexOf('\n  function drawOverlay(now) {', groupAt);
const groupSource = app.slice(groupAt, groupEnd);
const overlayAt = app.indexOf('function drawOverlay(now) {');
const overlayEnd = app.indexOf('\n  function alertFound(t)', overlayAt);
const overlaySource = app.slice(overlayAt, overlayEnd);

console.log('\n— контракт детектора —');
check('размерная подсказка не имеет самостоятельного раннего return 2',
  !/if\s*\(\s*sizeRuleOK\s*\(t\)\s*\)\s*\{?\s*[^}]*return\s+2/.test(classify));
let productionSizeRule = null;
try {
  productionSizeRule = new Function('window', 'SURFACE_SMALL_RATIO', sizeRuleSource + '\nreturn sizeRuleOK;')
    ({ __bigSurface: 20, __medBlob: 1, __blobCount: 10, __maxFrame: 999 }, 0.55);
} catch (e) {}
const smallVsSurface = { w: 8, h: 6 };
const tooLargeVsSurface = { w: 14, h: 9 };
check('relative size helper compares to explicit broad-surface reference, not random-glint median',
  !!productionSizeRule && productionSizeRule(smallVsSurface) &&
  smallVsSurface.sizeReference === 20 && Math.abs(smallVsSurface.sizeRatio - 0.4) < 1e-9 &&
  !sizeRuleSource.includes('__medBlob') && !sizeRuleSource.includes('__spreadOK'));
check('relative comparison is scale-invariant and only a smaller-than-surface hint',
  !!productionSizeRule && !productionSizeRule(tooLargeVsSurface) &&
  tooLargeVsSurface.sizeReference === 20 &&
  (function () {
    const scaledWindow = { __bigSurface: 200 };
    const scaledRule = new Function('window', 'SURFACE_SMALL_RATIO', sizeRuleSource + '\nreturn sizeRuleOK;')(scaledWindow, 0.55);
    const scaledTrack = { w: 80, h: 60 };
    return scaledRule(scaledTrack) && Math.abs(scaledTrack.sizeRatio - smallVsSurface.sizeRatio) < 1e-9;
  })());
check('without an explicit surface reference the size filter has no veto evidence',
  !!productionSizeRule && (function () {
    const noSurfaceRule = new Function('window', 'SURFACE_SMALL_RATIO', sizeRuleSource + '\nreturn sizeRuleOK;')
      ({ __bigSurface: 0, __medBlob: 1, __blobCount: 50, __maxFrame: 1000 }, 0.55);
    const t = { w: 40, h: 35 };
    return !noSurfaceRule(t) && t.sizeReference === 0 && t.sizeRatio === null;
  })());
const detectorAt = app.indexOf('function detectBlobs(');
const detectorEnd = app.indexOf('function updateTracker(', detectorAt);
const detectorSource = app.slice(detectorAt, detectorEnd);
check('surface reference comes from a broad scene region using frame-relative area and both dimensions',
  detectorSource.includes('const surfaceAreaMin = W * H * 0.0022') &&
  detectorSource.includes('area > surfaceAreaMin') &&
  detectorSource.includes('Math.max(bw, bh)') &&
  detectorSource.includes('Math.max(maxX - minX + 1, maxY - minY + 1)'));
check('blink surface reference survives OFF-pulse gaps but resets on ON frames, mode changes and new runs',
  app.includes("if (S.mode !== 'blink' || phaseOn || S.__surfaceMode !== S.mode)") &&
  app.includes('window.__bigSurface = 0; S.__surfaceMode = null;'));
check('Why diagnostics show the actual surface reference and relative ratio when available',
  rowsSource.includes('const surfaceRef = t.sizeReference || 0') &&
  rowsSource.includes('(me / surfaceRef).toFixed(2)') &&
  rowsSource.includes('if (t.sizeVeto || !size)'));
check('size veto requires a measured track plus a separate surface reference and guards all classifier paths',
  /t\.sizeVeto = t\.sizeReference > 0 && measuredSize > 0 && !t\.sizeHint/.test(classify) &&
  classify.includes("return t.hits >= 4 && !sizeVeto ? 1 : 0") &&
  classify.includes('!sizeVeto && syncOK(t)') &&
  (classify.match(/!sizeVeto/g) || []).length >= 5);
let makeAutoMode = null, makeAutoModeForTrack = null, getSafeTrackCapabilities = null;
try {
  makeAutoMode = new Function('navigator', autoModeSource + '\nreturn autoMode;');
  makeAutoModeForTrack = new Function('navigator', 'S', autoModeSource + '\nreturn autoModeForTrack;');
  getSafeTrackCapabilities = new Function(safeCapsSource + '\nreturn safeTrackCapabilities;')();
} catch (e) {}
const autoProfiles = [
  { name: 'Android with torch control', nav: { userAgent: 'Android Chrome', platform: 'Linux armv8l', maxTouchPoints: 5, mediaDevices: { getSupportedConstraints: () => ({ torch: true }) } }, want: 'blink' },
  { name: 'Android without torch control', nav: { userAgent: 'Android browser', platform: 'Linux armv8l', maxTouchPoints: 5, mediaDevices: { getSupportedConstraints: () => ({ torch: false }) } }, want: 'cont' },
  { name: 'iPhone even if the browser advertises torch', nav: { userAgent: 'iPhone Safari', platform: 'iPhone', maxTouchPoints: 5, mediaDevices: { getSupportedConstraints: () => ({ torch: true }) } }, want: 'cont' },
  { name: 'iPad desktop user-agent with touch', nav: { userAgent: 'Macintosh', platform: 'MacIntel', maxTouchPoints: 5, mediaDevices: { getSupportedConstraints: () => ({ torch: true }) } }, want: 'cont' },
  { name: 'browser throws while reading supported constraints', nav: { userAgent: 'Android WebView', platform: 'Linux', maxTouchPoints: 0, mediaDevices: { getSupportedConstraints: () => { throw new Error('unsupported'); } } }, want: 'blink' }
];
check('auto mode handles mocked Android/iOS capabilities and iPad desktop identification',
  !!makeAutoMode && autoProfiles.every(p => makeAutoMode(p.nav)() === p.want));
check('active track capability overrides a stale browser-level torch claim',
  !!makeAutoModeForTrack &&
  makeAutoModeForTrack(autoProfiles[0].nav, { torchOK: false })() === 'cont' &&
  makeAutoModeForTrack(autoProfiles[0].nav, { torchOK: true })() === 'blink' &&
  makeAutoModeForTrack(autoProfiles[2].nav, { torchOK: true })() === 'cont');
check('track capability probing is exception-safe and falls back to no optional capabilities',
  !!getSafeTrackCapabilities &&
  Object.keys(getSafeTrackCapabilities({})).length === 0 &&
  Object.keys(getSafeTrackCapabilities({ getCapabilities: () => { throw new Error('unsupported'); } })).length === 0 &&
  getSafeTrackCapabilities({ getCapabilities: () => null }).torch === undefined &&
  getSafeTrackCapabilities({ getCapabilities: () => ({ torch: true }) }).torch === true);
let productionFocusAssistPlan = null;
try { productionFocusAssistPlan = new Function(focusPlanSource + '\nreturn focusAssistPlan;')(); } catch (e) {}
check('tap-focus prefers one-shot AF and restores continuous mode only when supported',
  !!productionFocusAssistPlan &&
  JSON.stringify(productionFocusAssistPlan(['continuous', 'single-shot'])) === JSON.stringify({ request: 'single-shot', restore: 'continuous' }) &&
  JSON.stringify(productionFocusAssistPlan(['single-shot'])) === JSON.stringify({ request: 'single-shot', restore: null }) &&
  JSON.stringify(productionFocusAssistPlan(['continuous'])) === JSON.stringify({ request: 'continuous', restore: null }));
check('tap-focus safely declines when focus capabilities are missing or not enumerable',
  !!productionFocusAssistPlan && productionFocusAssistPlan([]) === null &&
  productionFocusAssistPlan(null) === null && productionFocusAssistPlan('continuous') === null);
check('preview tap serializes autofocus with torch changes and guards stale camera sessions',
  focusAssistSource.includes('targetTrack.applyConstraints({ advanced: [{ focusMode: mode }] })') &&
  focusAssistSource.includes('torchQ = torchQ.then(job, job)') &&
  focusAssistSource.includes('startGeneration !== generation') &&
  app.includes("stage.addEventListener('click', requestFocusAssist)") &&
  app.includes('!S.focusAssistActive && S.capsFocus') &&
  focusAssistSource.includes('if (now - (S.focusTapAt || 0) < 1300)'));
const stopAt = app.indexOf('function stopAll() {');
const stopEnd = app.indexOf('/* v135: ПОЧЕМУ НЕ КРАСНЕЕТ', stopAt);
const stopSource = app.slice(stopAt, stopEnd);
check('focus-assist timer is cancelled when scanning stops',
  stopSource.includes('clearTimeout(S.focusAssistTimer)') &&
  stopSource.includes('S.focusAssistActive = false; S.focusTapAt = 0;'));
const torchRetryAt = app.indexOf('if (torchRetried < 1) {');
const torchRetryEnd = app.indexOf('S.torchOK = false; stopBlink();', torchRetryAt);
const torchRetrySource = app.slice(torchRetryAt, torchRetryEnd);
check('reacquiring a camera track refreshes autofocus capabilities instead of reusing stale ones',
  torchRetrySource.includes('const capsNext = safeTrackCapabilities(nt)') &&
  torchRetrySource.includes('S.capsFocus = capsNext.focusMode || null'));
check('blur warning is advisory only; it does not delete tracks or alter classifier class',
  blurSource.includes('mxH < 0.2 && mxC < 2.5') &&
  blurSource.includes('banner(window.akpT ? window.akpT(focusHint) : focusHint)') &&
  !blurSource.includes('tracker.delete') && !blurSource.includes('classify(') &&
  !classify.includes('softChk') && !classify.includes('focusHint'));
check('per-track sharpness and contrast evidence accumulate by lifetime maxima, so a later blurry frame cannot erase a sharp observation',
  trackerSource.includes('if ((b.hisat || 0) > t.hisat) t.hisat = b.hisat') &&
  trackerSource.includes('if ((b.contr || 0) > (t.contr || 0)) t.contr = b.contr'));
const startAt = app.indexOf('async function start(camera) {');
const startEnd = app.indexOf('function stopAll()', startAt);
const startSource = app.slice(startAt, startEnd);
check('camera uses ideal constraints, guards missing caps and chooses auto mode from the active track',
  startSource.includes('facingMode: { ideal: \'environment\' }') &&
  startSource.includes('width: { ideal: 1280 }') &&
  startSource.includes('safeTrackCapabilities(track)') &&
  startSource.includes("if (!S.torchOK && S.mode !== 'ir')") &&
  startSource.includes("S.mode = 'cont'; syncModeUI();") &&
  startSource.includes('const auto = autoModeForTrack();') &&
  app.includes('S.mode = autoModeForTrack(); syncModeUI();'));
check('непрерывная подсветка заканчивает classify до путей красного',
  classify.indexOf("if (S.mode === 'cont')") >= 0 &&
  classify.indexOf("if (S.mode === 'cont')") < classify.indexOf("if (S.mode === 'ir')") &&
  /if\s*\(S\.mode === 'cont'\)[\s\S]{0,900}return t\.hits >= 4 && !sizeVeto \? 1 : 0/.test(classify));
const candidateGateAt = app.indexOf('function measureLocalContrast(img, blob) {');
const candidateGateEnd = app.indexOf('  function finishFrame(', candidateGateAt);
const candidateGateSource = app.slice(candidateGateAt, candidateGateEnd);
check('tracker candidate side cap is 8 px on the fixed 192×144 grid',
  app.includes('const PROC_W = 192, PROC_H = 144;') &&
    app.includes('const MAX_TRACKER_CANDIDATE_SIDE = 8') &&
    candidateGateSource.includes('Math.max(w, h) > MAX_TRACKER_CANDIDATE_SIDE'));
check('contrast uses center median versus a surrounding-ring median and adapts with ring MAD noise',
  candidateGateSource.includes('centerMedian - ringMedian') &&
    candidateGateSource.includes('medianValue(absDev)') && candidateGateSource.includes('1.4826') &&
    candidateGateSource.includes('LOCAL_CONTRAST_MIN_Z'));
const finishFilterAt = app.indexOf('  function finishFrame(');
const finishFilterEnd = app.indexOf('  function processingMap(', finishFilterAt);
const finishFilterSource = app.slice(finishFilterAt, finishFilterEnd);
check('relative contrast gates tracker input without removing the raw scanStep detector list',
  candidateGateSource.includes('function filterTrackerCandidates(blobs, img, textureGuard') &&
    finishFilterSource.includes('filterTrackerCandidates(blobs, img, textureGuardEnabled') &&
    finishFilterSource.includes('updateTracker(tblobs') && finishFilterSource.includes('scanStep(blobs'));
const stillCueAt = app.indexOf("banner('Есть блик-кандидат, реагирующий на вспышку.");
const stillBlinkGuardAt = app.lastIndexOf("if (S.mode === 'blink' && !S.demo && !S.scanOn", stillCueAt);
check('подсказка об отклике на импульсы доступна только в режиме blink',
  stillCueAt >= 0 && stillBlinkGuardAt >= 0 && stillBlinkGuardAt < stillCueAt &&
  app.slice(stillBlinkGuardAt, stillCueAt).includes('syncOK(t)'));
const clusterPulseGuardAt = overlaySource.indexOf('if (S.mode !== \'blink\') continue;');
const clusterSyncAt = overlaySource.indexOf('if (syncOK(t) && t.frames >= 10');
check('кластерные и глянцевые pulse-гейты не используют непрерывные/ИК кадры',
  clusterPulseGuardAt >= 0 && clusterPulseGuardAt < clusterSyncAt &&
  overlaySource.includes("S.mode === 'blink' && t.arcMin > 4 && syncOK(t)") &&
  overlaySource.includes("S.mode === 'blink' && syncOK(t) && (t.on || 0) >= 3") &&
  overlaySource.includes("S.mode === 'blink' && cls === 1 && syncOK(t)"));
let productionSameGlintGroup = null;
try { productionSameGlintGroup = new Function(groupSource + '\nreturn sameGlintGroup;')(); } catch (e) {}
const duplicateGlintA = { cx: 90, cy: 70, w: 2.6, h: 2.4 };
const duplicateGlintB = { cx: 95, cy: 73, w: 2.5, h: 2.5 };
const nearbyTvLens = { cx: 100, cy: 70, w: 3, h: 3 };
const adjacentTvReflection = { cx: 118, cy: 70, w: 3, h: 3 };
check('TV/webcam-sized nearby points are not collapsed into one broad ×N group',
  !!productionSameGlintGroup &&
  productionSameGlintGroup(duplicateGlintA, duplicateGlintB) &&
  !productionSameGlintGroup(nearbyTvLens, adjacentTvReflection));
check('overlay and camera-module clustering share the compact, size-aware grouping rule',
  groupSource.includes('Math.min(14, Math.max(8,') &&
  overlaySource.includes('if (sameGlintGroup(a, b))') &&
  overlaySource.includes('if (!sameGlintGroup(o, t)) continue;') &&
  overlaySource.includes('sameGlintGroup(o, t)) stN++') &&
  !overlaySource.includes('Math.abs(o.cx - t.cx) > 40'));
check('tracker never credits two detections in one frame to the same track',
  app.includes('if (used.has(id)) continue;  /* один трек — максимум один блоб на кадр */') &&
  app.includes('pairs.push([bestId, b]); used.add(bestId);'));
let makeProductionTrackerUpdate = null;
try {
  makeProductionTrackerUpdate = new Function('S', 'tracker', 'shapeOK', 'now2', 'addLog', 'beep',
    trackerSource + '\nreturn updateTracker;');
} catch (e) {}
const skippedFrameState = { mode: 'blink', demo: false, scanOn: false, pcur: 0, pcurY: 0,
  pcdx: null, pcdy: 0, sok: false, sdx: 0, sdy: 0, gmag: 0, netMo: 0, sweepT: 0 };
const skippedFrameTracker = new Map();
const skippedFrameTrack = { cx: 40, cy: 50, pcx: 40, pcy: 50, w: 2, h: 2, mean: 240, pk: 250,
  pmin: 0, pmax: 0, pymin: 0, pymax: 0, on: 8, off: 0, hits: 8, miss: 0, last: 1000,
  alerted: false, rel: 0, frames: 8, mframes: 0, gpk: 0, hisat: 0.5, contr: 4, bmiss: 2 };
skippedFrameTracker.set(1, skippedFrameTrack);
let productionTrackerUpdate = null;
try {
  productionTrackerUpdate = makeProductionTrackerUpdate && makeProductionTrackerUpdate(
    skippedFrameState, skippedFrameTracker, () => true, () => '', () => {}, () => {});
} catch (e) {}
if (productionTrackerUpdate) {
  productionTrackerUpdate([], true, 1100, false);
  const ignoredUntrustedFrame = skippedFrameTrack.miss === 0 && skippedFrameTrack.bmiss === 2 && skippedFrameTrack.frames === 8;
  productionTrackerUpdate([], true, 1200, true);
  check('smear-rejected frame is unobserved, while a trusted ON miss still counts',
    ignoredUntrustedFrame && skippedFrameTrack.miss === 1 && skippedFrameTrack.bmiss === 3 &&
    skippedFrameTrack.frames === 8 && skippedFrameTracker.has(1));
} else check('smear-frame tracker test can load production updateTracker', false);
check('smear gate passes its trust state into tracker and invalidates empty blurred frames too',
  app.includes('const trackerFrameSmeared = !S.demo && ts - (S.smearTs || 0) < 400;') &&
  app.includes('let trackerFrameTrusted = !trackerFrameSmeared') &&
  app.includes('if (trackerFrameSmeared && tblobs.length)') &&
  app.includes('updateTracker(tblobs, phaseOn, performance.now(), trackerFrameTrusted)'));
let productionSmearGate = null;
try {
  const makeProductionSmearGate = new Function('S', 'ts', 'tblobs', 'banner',
    smearGateSource + '\nreturn { tblobs, trackerFrameTrusted };');
  productionSmearGate = (S, ts, tblobs) => makeProductionSmearGate(S, ts, tblobs, () => {});
} catch (e) {}
if (productionSmearGate) {
  const emptyDuringSmear = productionSmearGate({ demo: false, smearTs: 1000, smearChk: 0 }, 1100, []);
  const detectionsDuringSmear = productionSmearGate({ demo: false, smearTs: 1000, smearChk: 0 }, 1100, [{ cx: 1 }]);
  const afterSmear = productionSmearGate({ demo: false, smearTs: 1000, smearChk: 0 }, 1400, [{ cx: 1 }]);
  const demoFrame = productionSmearGate({ demo: true, smearTs: 1000, smearChk: 0 }, 1100, [{ cx: 1 }]);
  check('empty smeared frame is unobserved; nonempty one is dropped; clean/demo frames stay trusted',
    emptyDuringSmear.trackerFrameTrusted === false && emptyDuringSmear.tblobs.length === 0 &&
    detectionsDuringSmear.trackerFrameTrusted === false && detectionsDuringSmear.tblobs.length === 0 &&
    afterSmear.trackerFrameTrusted === true && afterSmear.tblobs.length === 1 &&
    demoFrame.trackerFrameTrusted === true && demoFrame.tblobs.length === 1);
} else check('smear gate runtime test can load production gate', false);
const contSessionAt = sessionSource.indexOf("if (S.mode === 'cont')");
const sessionSyncAt = sessionSource.indexOf('if (!syncOK(t))');
check('итог непрерывного режима объясняет отсутствие pulse-сравнения без ложного sync-диагноза',
  contSessionAt >= 0 && contSessionAt < sessionSyncAt &&
  sessionSource.includes('S.mode !== \'cont\' && t.alerted') &&
  sessionSource.includes('Непрерывный фонарь: нет сравнения импульсов ВКЛ/ВЫКЛ; это только кандидат, не подтверждение камеры.') &&
  /if \(S\.mode === 'cont'\)[\s\S]{0,350}return;/.test(sessionSource));
const contWhyAt = rowsSource.indexOf("if (S.mode === 'cont')");
const whySyncAt = rowsSource.indexOf('const sync =');
check('панель Почему? показывает frame counts and scene drift instead of calling frame share pulse sync',
  contWhyAt >= 0 && contWhyAt < whySyncAt && rowsSource.includes('pct: null') &&
  rowsSource.includes('Непрерывный фонарь: нет сравнения импульсов ВКЛ/ВЫКЛ; это только кандидат, не подтверждение камеры.') &&
  rowsSource.includes("'ON/OFF='") && rowsSource.includes("' missON='") &&
  rowsSource.includes("'scene drift Δx/Δy='") &&
  renderSource.includes('const statsText = c.stats ?') && renderSource.includes('+ statsText'));
check('верхний индикатор не обещает проверку вспышки в continuous/IR',
  app.includes("S.mode === 'cont' ? '· непрерывный режим — без импульсной проверки'") &&
  app.includes("S.mode === 'ir' ? '· ИК-режим — ищем яркие точки'"));
check('статичный синхронный блик отмечается кандидатом, не подтверждается сразу',
  /t\.staticCand = 1;\s*\}/.test(classify) &&
  !/t\.staticCand = 1;\s*return 2/.test(classify));
check('scene-space confirmation requires measured phone arc and stable scene point',
  /arcHave\(t\)\s*>=\s*arcNeed\(t\)\s*&&\s*sceneStableOK\(t\)/.test(classify));
check('scene stability uses absolute deltas and rejects missing endpoints',
  sceneSource.includes('Number.isFinite') &&
  sceneSource.includes('Math.abs(t.sx1 - t.sx0)') &&
  sceneSource.includes('Math.abs(t.sy1 - t.sy0)'));

let sceneStableOK = null;
try {
  const body = sceneSource.match(/function sceneStableOK\(t\)\s*\{([\s\S]*)\n  \}/);
  if (body) sceneStableOK = new Function('t', body[1]); // pure helper copied from the production source
} catch (e) {}
check('положительный разброс до 14 проходит', !!sceneStableOK &&
  sceneStableOK({ sx0: 10, sx1: 18, sy0: 20, sy1: 32 }));
check('большой отрицательный signed-дрейф не выглядит малым', !!sceneStableOK &&
  !sceneStableOK({ sx0: 100, sx1: 60, sy0: 20, sy1: 22 }));
check('без измеренных координат сцены подтверждения нет', !!sceneStableOK &&
  !sceneStableOK({ sx0: 10, sy0: 20 }));

let makeProductionClassifier = null;
try {
  const productionClassifierSource = [moveSource, syncSource, lensSource, motionSource,
    sizeRuleSource, sceneSource, classify].join('\n');
  makeProductionClassifier = new Function('S', 'window', 'PROC_W', 'LOCAL_CONTRAST_MIN_Z',
    productionClassifierSource + '\nreturn { classify, arcHave, arcNeed, sceneStableOK, coreOK, lensSizeOK, relativeContrastOK, continuousAnglePriority };');
} catch (e) {}
const classifierState = { mode: 'blink', demo: false, scanOn: false, netMo: 24 };
const classifierWindow = { __bigSurface: 40, __maxBlob: 40 };
let productionClassifier = null;
try { productionClassifier = makeProductionClassifier && makeProductionClassifier(classifierState, classifierWindow, 192, 3); } catch (e) {}
const commonSceneTrack = { cx: 90, cy: 60, pk: 230, area: 6, frames: 24, on: 12, off: 0,
  hits: 25, miss: 0, bmiss: 0, gpk: 0, mframes: 12, rel: 0,
  pmin: 0, pmax: 20, pymin: 0, pymax: 0, sx0: 60, sx1: 62, sy0: 30, sy1: 31,
  circ: 0.8, cells: 12, rcells: 12, ratio: 0, pkOn: 0, pkOff: 0 };
const intermediateTarget = Object.assign({}, commonSceneTrack,
  { w: 10, h: 8, hisat: 0.2, contr: 2.2 });
const smallOrdinaryGlint = Object.assign({}, commonSceneTrack,
  { w: 2, h: 2, hisat: 0.1, contr: 1.2, circ: 0.9, cells: 1, rcells: 1 });
const broadSurfaceGlint = Object.assign({}, commonSceneTrack,
  { w: 40, h: 25, hisat: 0.9, contr: 6, circ: 0.9, cells: 30, rcells: 20 });
if (productionClassifier) {
  const targetClass = productionClassifier.classify(intermediateTarget);
  const smallClass = productionClassifier.classify(smallOrdinaryGlint);
  const broadClass = productionClassifier.classify(broadSurfaceGlint);
  check('production classifier accepts a medium track between small object glints and a broad surface only with motion/scene/optical evidence',
    targetClass === 2 && intermediateTarget.sizeHint === 1 && intermediateTarget.sizeVeto === 0 &&
    productionClassifier.sceneStableOK(intermediateTarget) && productionClassifier.arcHave(intermediateTarget) >= productionClassifier.arcNeed(intermediateTarget) &&
    smallClass !== 2 && broadClass !== 2 && broadSurfaceGlint.sizeVeto === 1,
    'target=' + targetClass + ', small=' + smallClass + ', broad=' + broadClass);
} else check('production classifier harness can load the actual classification helpers', false);
if (makeProductionClassifier) {
  const contrastClassifier = makeProductionClassifier({ mode: 'blink', demo: false, scanOn: false, netMo: 24 },
    { __bigSurface: 0, __maxBlob: 0 }, 192, 3);
  const relativeOnlyTrack = { w: 2, h: 2, ratio: 0, pkOn: 0, pkOff: 0, hisat: 0, contr: 0,
    cells: 5, rcells: 20, localContrastValid: true, localContrastZ: 3 };
  const relativePass = contrastClassifier.coreOK(relativeOnlyTrack);
  relativeOnlyTrack.localContrastZ = 2.9;
  const belowNoiseGate = contrastClassifier.coreOK(relativeOnlyTrack);
  check('noise-normalized local contrast can supply center/ring evidence at 3σ without a fixed luma ratio',
    relativePass && !belowNoiseGate && contrastClassifier.relativeContrastOK(relativeOnlyTrack) === false);
} else check('relative-contrast classifier harness can load production helpers', false);
if (productionClassifier) {
  classifierState.mode = 'cont'; classifierState.netMo = 0; classifierState.gyroRate = 4;
  const angleTrack = Object.assign({}, commonSceneTrack, { w: 2, h: 2, hisat: 0.8, contr: 6,
    localContrastValid: true, localContrastZ: 4, pmin: 0, pmax: 20, rel: 0, mframes: 12 });
  const angleClass = productionClassifier.classify(angleTrack);
  classifierState.gyroRate = 0;
  const stillTrack = Object.assign({}, angleTrack, { pmin: 0, pmax: 0, pymin: 0, pymax: 0 });
  const stillClass = productionClassifier.classify(stillTrack);
  check('continuous angular response raises orange-candidate priority only; it never returns red',
    angleClass === 1 && angleTrack.contCand === 1 && angleTrack.contAnglePriority === 1 &&
      stillClass === 1 && stillTrack.contAnglePriority === 0 &&
      angleTrack.sceneCand === 0 && angleTrack.staticCand === 0);
} else check('continuous-mode candidate-only harness can load production classifier', false);
check('continuous angular priority affects only overlapping orange-track display ranking',
  overlaySource.includes("const oAngle = S.mode === 'cont'") &&
    overlaySource.includes("const tAngle = S.mode === 'cont'") &&
    classify.includes('return t.hits >= 4 && !sizeVeto ? 1 : 0'));

let prioritizeWhyRows = null;
try {
  const rankStart = whySource.indexOf('function prioritizeWhyRows(rows) {');
  const rankBodyStart = whySource.indexOf('\n', rankStart) + 1;
  const rankEnd = whySource.indexOf('\n    }', rankBodyStart);
  if (rankStart >= 0 && rankEnd >= 0) prioritizeWhyRows = new Function('rows', whySource.slice(rankBodyStart, rankEnd));
} catch (e) {}
const diagnosticRanking = prioritizeWhyRows && prioritizeWhyRows([
  { id: 'early-noise', conf: 0, pct: 30, fr: 8, on: 2 },
  { id: 'later-camera-like', conf: 2, pct: 74, fr: 12, on: 8 },
  { id: 'old-surface', conf: 1, pct: 45, fr: 22, on: 7 },
  { id: 'short-noise', conf: 0, pct: 98, fr: 4, on: 1 },
  { id: 'second-strong', conf: 2, pct: 62, fr: 16, on: 9 },
  { id: 'third-strong', conf: 2, pct: 58, fr: 10, on: 6 }
]);
check('Почему? ranks all active tracks before showing its four most informative rows',
  !!diagnosticRanking && diagnosticRanking.length === 4 &&
  diagnosticRanking[0].id === 'later-camera-like' &&
  diagnosticRanking.some(x => x.id === 'early-noise') === false);
check('Why diagnostics no longer stop at the first four tracker-map entries',
  !whySource.includes('if (i++ >= 4) break;') &&
  whySource.includes('if ((t.frames || 0) < 4) continue;') &&
  whySource.includes('return prioritizeWhyRows(out)'));

check('sim25 повторяет absolute scene stability predicate',
  sim.includes('function sceneStableOK(t)') &&
  sim.includes('Math.abs(t.sx1 - t.sx0)') && sim.includes('Math.abs(t.sy1 - t.sy0)'));
check('sim25 содержит контроль ложного блика, TV-камеры и signed-дрейфа',
  sim.includes('FP1 отражатель') && sim.includes('TV1b камера') && sim.includes('NEG1 большой отрицательный'));
check('sim25 регрессирует ложный flash-response сигнал в continuous',
  sim.includes("S.mode === 'blink' && !S.demo && !S.scanOn && S.running && tracker.size > 0") &&
  sim.includes('CONT continuous glint remains candidate without false flash-response cue'));
check('sim25 mirrors the explicit surface-relative veto and tests blink/cont/IR',
  sim.includes('const SURFACE_SMALL_RATIO = 0.55') &&
  sim.includes('const surface = Number(window.__bigSurface) || 0') &&
  sim.includes('SIZE1b кандидат не мал относительно крупной поверхности') &&
  sim.includes('SIZE2a continuous') && sim.includes('SIZE2b IR'));

console.log('\n— пользовательские формулировки и локализация —');
const dictMatch = app.match(/var DICT = ([^\n]+);/);
let dict = null;
try { if (dictMatch) dict = JSON.parse(dictMatch[1]); } catch (e) {}
check('устаревшее утверждение о самом маленьком блике удалено',
  !/САМЫЙ МАЛЕНЬКИЙ|самый маленький блик|самый мелкий блик|12 самых мелких/i.test(app));
check('метаданные обещают проверку кандидатов, а не гарантированный поиск камеры',
  app.includes('Проверьте комнату на возможные признаки скрытых камер.') &&
  app.includes('не доказательство и не гарантия отсутствия камеры.') &&
  !app.includes('Найти скрытую камеру телефоном за 2 минуты'));
check('подсказки описывают размер как вспомогательный признак и говорят об отклике/устойчивости',
  app.includes('размер блика — только вспомогательная подсказка') &&
  app.includes('повторяемый отклик вспышки') && app.includes('устойчивость трека'));
const requiredCopy = [
  'В режиме «Мерцание» приложение проверяет, повторяется ли отклик блика на импульсы вспышки. Это помогает оценить кандидата, но не доказывает наличие камеры. Слегка сдвиньте телефон и проверьте, остаётся ли точка устойчивой в координатах сцены; размер блика — только вспомогательная подсказка.',
  'Объектив может дать яркий блик от вспышки, но его видимый размер меняется с расстоянием, фокусом, углом и поверхностью. Маленькая точка сама по себе не доказывает камеру: хром, стекло и экран тоже дают точечные блики. Детектор ищет повторяемый отклик на импульсы вспышки и дополнительные оптические признаки; устойчивость трека при небольшом сдвиге телефона помогает оценить кандидата, но не доказывает наличие камеры.',
  'Ищем повторяемый отклик вспышки и устойчивость трека при небольшом движении телефона; размер — только подсказка.',
  'Включится камера и вспышка. Наведите на предмет и задержитесь на несколько секунд: размер блика — только подсказка; оценивайте повторяемый отклик на импульсы вспышки и устойчивость точки при небольшом сдвиге телефона.',
  'Размер блика меняется с расстоянием, фокусом и поверхностью: маленькая точка сама по себе не доказывает камеру. Смотрите на повторяемый отклик вспышки и устойчивость трека при сдвиге телефона; «Почему?» покажет измерения и недостающие признаки.',
  'КРАСНАЯ «КАМЕРА?» — сильный кандидат: повторяемый отклик вспышки и дополнительные оптические признаки; устойчивость трека при небольшом сдвиге телефона помогает оценить точку. Это не доказательство — осмотрите устройство напрямую. Оранжевая «блик» — точечный/яркий отражатель, который не удалось надёжно отличить от линзы. Размер блика — справочная величина, а не решающий критерий. В «ТЕПЛЕ» «ЭЛЕКТРОНИКА?» — стабильно яркая точка: ИК-подсветка или светодиод.',
  'ДЕМО: синтетическая сцена иллюстрирует принцип работы; результат не является проверкой реальной камеры или доказательством обнаружения.',
  'Сильный кандидат',
  'Алгоритмическая отметка не доказывает наличие камеры; размер — только вспомогательный признак.',
  'справочная подсказка: дистанция, фокус и поверхность меняют видимый размер',
  'ИИ-итог (кандидатов/сильных совпадений/размах сцены px):',
  'Непрерывный фонарь: нет сравнения импульсов ВКЛ/ВЫКЛ; это только кандидат, не подтверждение камеры.',
  'БЛИК: сильный оптический кандидат — есть повторяемый отклик вспышки и дополнительные признаки; проверьте область (это не доказательство камеры). Яркость ~',
  'ИИ-анализ стены: сильный кандидат — повторяемый отклик вспышки и устойчивая точка в координатах сцены. Осмотрите место напрямую; отметка не доказывает наличие камеры.',
  'ИИ-анализ стены: медленно проведите телефон вдоль стены 30–50 см (можно волной), не поворачивая. Держитесь в 0.3–1.5 м от стены; с большего расстояния ведите участок длиннее. Система отслеживает повторяемый отклик вспышки и стабильность треков; глянец может давать ложные кандидаты, поэтому проверяйте отметки вручную.',
  'Анализ стены: точка светится и без вспышки — возможен LED-индикатор или горячий пиксель. Это само по себе не подтверждает и не исключает камеру.',
  'Участок проверен: устойчивых оптических кандидатов не отмечено. Это не гарантирует отсутствия камеры.',
  'синхронных бликов распределены по широкому участку — возможна отражающая поверхность. Это не подтверждает и не исключает камеру; проверьте отдельные треки вручную.',
  'Тест «на отключение»: если это безопасно, выключите питание проверяемого устройства и повторите запись. Если тёплая точка исчезнет, это может указывать на связь с работающей электроникой, но не определяет тип устройства; осмотрите его напрямую.',
  'Изображение блика размыто — автофокус мог не сработать. Коснитесь превью, чтобы запросить перефокусировку (если поддерживается); держите телефон неподвижно в 30–50 см от предмета.',
  'Запрос автофокусировки принят браузером. Подержите телефон неподвижно 1–2 с; камера может не использовать точку касания.',
  'Браузер не предоставляет управление фокусом. Подержите телефон неподвижно и немного измените расстояние; касание не выбирает точку фокуса.',
  'Камера не приняла запрос автофокуса. Сделайте паузу или немного измените расстояние; сканирование продолжится.',
  'ИИ: телефон движется быстро; треки бликов не успевают накопить данные для оценки. Ведите плавнее.',
  'ИИ-анализ: несколько близких бликов могут быть отражениями от стекла или глянца (например, бутылки или посуды). Фильтр не определяет источник; при необходимости осмотрите предмет напрямую.',
  'ИК: устойчивая яркая точка в темноте — возможен ИК-светодиод или другой источник. Одна точка не подтверждает наличие камеры; осмотрите устройство напрямую.',
  'ИК-ночь: выключите свет. Камера телефона может видеть некоторые ИК-источники как белые или фиолетовые точки. Такие точки могут исходить от светодиодов разных устройств; сами по себе они не подтверждают наличие камеры. Пустой результат тоже ничего не гарантирует; осмотрите устройство напрямую и используйте режим «Блик».',
  'ИК: старт — ищем яркие точки в темноте; возможная ИК-подсветка — повод осмотреть устройство, но не признак камеры сама по себе.',
  'ДЕМО (тепло): синтетическая сцена — две условные тёплые точки: возле датчика дыма (справа, Δ≈3.4°) и зарядки (слева сверху, Δ≈6.5°). Это иллюстрация анализа тепла, а не обнаружение или подтверждение реальной камеры.',
  'Детектор «Блик»: сильных оптических кандидатов — ',
  'Проверка веб-камеры ноутбука: приложение не распознаёт тип устройства. Если есть физическая шторка, откройте её. Наведите телефон на видимую линзу с 30–50 см и слегка сдвигайте телефон, не теряя линзу из кадра. Ищите повторяемый отклик на вспышку; оранжевая рамка — лишь кандидат. Отсутствие отметки не доказывает отсутствие камеры: шторка, покрытие линзы и фокус могут скрыть блик. Осмотрите объектив и настройки ноутбука напрямую.',
  'Камера телевизора / веб-камера',
  'Приложение не распознаёт тип устройства и не может подтвердить, что в телевизоре есть камера: у одних моделей её нет, у других это отдельный модуль или шторка. Сначала проверьте модель ТВ и осмотрите объектив напрямую. Если линза видна, наведите телефон с 30–50 см, коснитесь её области в превью для фокусировки, задержитесь на нескольких импульсах вспышки и слегка сдвиньте телефон, не теряя линзу из кадра. Оранжевая рамка — только кандидат; «блик ×N» означает несколько тесно сгруппированных отметок, а не столько камер. Блик на экране или корпусе может быть рядом с объективом. Нет рамки — это не доказательство отсутствия камеры; шторка, покрытие линзы, фокус и угол могут скрыть отражение.'
];
check('ключевые подсказки и диагнозы переведены для EN/ZH/JA/KO', !!dict &&
  ['en','zh','ja','ko'].every(lang => requiredCopy.every(key =>
    typeof dict[lang]?.[key] === 'string' && dict[lang][key].trim().length > 0)));
const obsoleteCopyKeys = [
  'Детектор «Блик»: подтверждённых отметок — ',
  'Телефон неподвижен? Сдвиньте его вбок на 10–20 см, не поворачивая, — ИИ-фильтр отличит блик линзы от блеска краски и глянца.',
  'Анализ стены: стабильный мягкий блик — глянец точки (шуруп/лак), вряд ли камера.',
  'Тест «на отключение»: выключите розетки/свет и повторите запись — точка, погаснувшая вместе с питанием, была сетевой электроникой.',
  'Изображение блика размыто — возможно, автофокус телефона не навёлся. Коснитесь предмета для фокусировки и держите телефон в 30–50 см от него.',
  'Блики размыты — камера не в фокусе: коснитесь экрана для фокуса и держите 30–50 см от предмета.',
  'ИК: устойчивая яркая точка в темноте — возможно, ИК-подсветка ночной камеры. Проверьте предмет!',
  'ИИ-анализ: несколько бликов рядом — стекло/глянец (бутылка, посуда), исключено из подсказки.',
  'ДЕМО (тепло): ищем скрытую камеру в «датчике дыма» (справа, Δ≈3.4°) и зарядку (слева сверху, Δ≈6.5°). Отсекаем: телефон в руке, остывающую чашку, радиатор, человека.',
  'ИИ-фильтр поверхностей: блик не держится на месте при сдвиге — блеск краски/глянец/хрусталь, не подтверждён.',
  'ИИ-анализ стены: медленно проведите телефон вдоль стены 30–50 см (можно волной), не поворачивая. Держитесь в 0.3–1.5 м от стены; с большего расстояния ведите участок длиннее (до метра). Глянец и бликующие предметы ИИ исключит сам — ищутся только признаки скрытой камеры.',
  'Смотрим на отклик блика на импульсы вспышки. Размер меняется с расстоянием и поверхностью, поэтому маленькая точка — только кандидат, не подтверждение камеры.',
  'ДЕМО (блик): «линза» вспыхивает в такт вспышке — подтвердится красным; «светодиод» горит всегда — останется кандидатом.',
  'КРАСНАЯ «КАМЕРА?» — точка реагирует на вспышку и прошла оптические проверки; осмотрите это место. Оранжевая «блик» — точечный/яркий отражатель, который не удалось надёжно отличить от линзы. Размер блика — справочная величина, а не решающий критерий. В «ТЕПЛЕ» «ЭЛЕКТРОНИКА?» — стабильно яркая точка: ИК-подсветка или светодиод.'
];
check('устаревшие категоричные переводы удалены из словарей', !!dict &&
  ['en','zh','ja','ko'].every(lang => obsoleteCopyKeys.every(key => !Object.hasOwn(dict[lang] || {}, key))));

console.log('\n' + (fail ? '❌' : '✅') + ' итог: ' + pass + ' ок, ' + fail + ' провалено');
process.exit(fail ? 1 : 0);
