#!/usr/bin/env node
'use strict';
/* Local/staging Worker frame protocol: pixel parity, two-stage execution,
   bounded in-flight work, diagnostics-only ROI/gyro, cancellation and fallback. */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ROOT = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(ROOT, 'site/index.html'), 'utf8');
const coreSource = fs.readFileSync(path.join(ROOT, 'site/detector-core.js'), 'utf8');
const frameCoreSource = fs.readFileSync(path.join(ROOT, 'site/detector-frame-core.js'), 'utf8');
const workerSource = fs.readFileSync(path.join(ROOT, 'site/detector.worker.js'), 'utf8');
const sw = fs.readFileSync(path.join(ROOT, 'site/sw.js'), 'utf8');
let pass = 0, fail = 0;
const check = (name, condition, detail) => {
  if (condition) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (detail ? ' — ' + detail : '')); }
};

const detectAt = html.indexOf('  function detectBlobs(img, phaseOn) {');
const detectEnd = html.indexOf('  /* v43: ИИ-верификатор', detectAt);
const productionDetectSource = html.slice(detectAt, detectEnd).replace(/^  /gm, '');
const prodCoreStart = html.indexOf('  function edgeOK(cx, cy) {');
const prodCoreEnd = html.indexOf('  /* v43: ИИ-верификатор', prodCoreStart);
let productionCore = html.slice(prodCoreStart, prodCoreEnd).replace(/^  /gm, '');
productionCore = productionCore.replace('function detectBlobs(img, phaseOn) {',
  'function detectBlobs(img, phaseOn, S, window) {').trimEnd();
const workerCoreStart = coreSource.indexOf('    function edgeOK(cx, cy) {');
const workerCoreEnd = coreSource.indexOf('    function run(data, phaseOn', workerCoreStart);
const workerCore = coreSource.slice(workerCoreStart, workerCoreEnd).replace(/^    /gm, '').trimEnd();
const W = 192, H = 144;
const edgeOK = (x, y) => x >= 12 && x <= W - 12 && y >= 10 && y <= H - 10;
function runProduction(data, phaseOn, settings, surfaceBefore) {
  const mask = new Uint8Array(W * H), visited = new Uint8Array(W * H), stack = new Int32Array(W * H);
  const surface = { __bigSurface: surfaceBefore || 0 };
  let detect = null;
  try {
    detect = new Function('S', 'window', 'PROC_W', 'PROC_H', 'mask', 'visited', 'stack', 'edgeOK',
      productionDetectSource + '\nreturn detectBlobs;')
      (settings, surface, W, H, mask, visited, stack, edgeOK);
  } catch (e) {}
  if (!detect) throw new Error('Could not load the production detectBlobs function');
  return { blobs: detect({ data }, phaseOn), bigSurface: surface.__bigSurface || 0 };
}
function makeCoreRunner() {
  const context = vm.createContext({ self: {} });
  vm.runInContext(coreSource, context);
  return context.self.AKPDetectorCore.createRunner();
}
function frame(fill = 0) {
  const data = new Uint8ClampedArray(W * H * 4);
  for (let p = 0; p < data.length; p += 4) {
    data[p] = data[p + 1] = data[p + 2] = fill;
    data[p + 3] = 255;
  }
  return data;
}
function brightPoint() {
  const data = frame(0);
  for (let y = 70; y < 73; y++) for (let x = 95; x < 98; x++) {
    const p = (y * W + x) * 4;
    data[p] = data[p + 1] = data[p + 2] = 250;
  }
  return data;
}
const core = makeCoreRunner();
check('Worker detector body is an exact copy of production detectBlobs/edgeOK',
  !!prodCoreStart && !!prodCoreEnd && productionCore === workerCore);
const onSettings = { mode: 'blink', evDim: false, boost: 0, threshold: 225,
  offReady: true, offL: new Uint8Array(W * H), scanOn: false };
const staticOff = { ...onSettings, offL: new Uint8Array(W * H) };
for (let y = 70; y < 73; y++) for (let x = 95; x < 98; x++) staticOff.offL[y * W + x] = 250;
const fixtures = [
  { name: 'flash-added compact point', data: brightPoint(), phase: true, settings: onSettings, surface: 0 },
  { name: 'point already bright in OFF frame', data: brightPoint(), phase: true, settings: staticOff, surface: 0 },
  { name: 'broad saturated surface reference', data: frame(250), phase: true,
    settings: { ...onSettings, offReady: false, offL: null }, surface: 0 }
];
function stable(value) { return JSON.stringify(value); }
let parityOK = true;
for (const fixture of fixtures) {
  const expected = runProduction(fixture.data, fixture.phase, fixture.settings, fixture.surface);
  const actual = core.run(fixture.data, fixture.phase, fixture.settings, fixture.surface);
  const same = stable(expected) === stable(actual);
  parityOK = parityOK && same;
  check('shared core matches production detector on ' + fixture.name, same,
    'main=' + stable(expected) + ', core=' + stable(actual));
}

/* Lightweight pixel-compatible canvas for exercising the actual Worker frame runner. */
class FakeContext2D {
  constructor(canvas) { this.canvas = canvas; }
  get buffer() { return this.canvas._pixels; }
  clearRect(x, y, w, h) {
    const a = this.buffer, cw = this.canvas.width, ch = this.canvas.height;
    const x0 = Math.max(0, Math.floor(x)), y0 = Math.max(0, Math.floor(y));
    const x1 = Math.min(cw, Math.ceil(x + w)), y1 = Math.min(ch, Math.ceil(y + h));
    for (let yy = y0; yy < y1; yy++) a.fill(0, (yy * cw + x0) * 4, (yy * cw + x1) * 4);
  }
  fillRect(x, y, w, h) { this.clearRect(x, y, w, h); }
  getImageData(x, y, w, h) {
    const out = new Uint8ClampedArray(w * h * 4), a = this.buffer, cw = this.canvas.width, ch = this.canvas.height;
    for (let yy = 0; yy < h; yy++) for (let xx = 0; xx < w; xx++) {
      const sx = x + xx, sy = y + yy;
      if (sx < 0 || sy < 0 || sx >= cw || sy >= ch) continue;
      const si = (sy * cw + sx) * 4, di = (yy * w + xx) * 4;
      out[di] = a[si]; out[di + 1] = a[si + 1]; out[di + 2] = a[si + 2]; out[di + 3] = a[si + 3];
    }
    return { data: out, width: w, height: h };
  }
  drawImage(source, ...args) {
    const srcW = source.width, srcH = source.height;
    const srcData = source._pixels || source.pixels;
    if (!srcData || !srcW || !srcH) throw new Error('mock drawImage source missing pixels');
    let sx = 0, sy = 0, sw = srcW, sh = srcH, dx = 0, dy = 0, dw = this.canvas.width, dh = this.canvas.height;
    if (args.length === 4) [dx, dy, dw, dh] = args;
    else if (args.length === 8) [sx, sy, sw, sh, dx, dy, dw, dh] = args;
    else throw new Error('unsupported mock drawImage arguments: ' + args.length);
    const x0 = Math.max(0, Math.floor(dx)), y0 = Math.max(0, Math.floor(dy));
    const x1 = Math.min(this.canvas.width, Math.ceil(dx + dw));
    const y1 = Math.min(this.canvas.height, Math.ceil(dy + dh));
    const dst = this.buffer, dstW = this.canvas.width;
    for (let yy = y0; yy < y1; yy++) for (let xx = x0; xx < x1; xx++) {
      const rx = Math.max(0, Math.min(srcW - 1, Math.floor(sx + ((xx + 0.5 - dx) / dw) * sw)));
      const ry = Math.max(0, Math.min(srcH - 1, Math.floor(sy + ((yy + 0.5 - dy) / dh) * sh)));
      const si = (ry * srcW + rx) * 4, di = (yy * dstW + xx) * 4;
      dst[di] = srcData[si]; dst[di + 1] = srcData[si + 1]; dst[di + 2] = srcData[si + 2]; dst[di + 3] = srcData[si + 3];
    }
  }
}
class FakeOffscreenCanvas {
  constructor(width, height) { this._width = width; this._height = height; this._reset(); }
  _reset() { this._pixels = new Uint8ClampedArray(this._width * this._height * 4); this._ctx = new FakeContext2D(this); }
  get width() { return this._width; }
  set width(v) { if (v !== this._width) { this._width = v; this._reset(); } }
  get height() { return this._height; }
  set height(v) { if (v !== this._height) { this._height = v; this._reset(); } }
  getContext(kind) { return kind === '2d' ? this._ctx : null; }
}
class FakeBitmap {
  constructor(width, height, pixels) { this.width = width; this.height = height; this.pixels = pixels; this.closed = false; }
  close() { this.closed = true; }
}
function makeWorkerHarness() {
  const replies = [];
  let clock = 0;
  const workerSelf = { postMessage: (message, transfer) => replies.push({ message, transfer: transfer || [] }) };
  const context = vm.createContext({ self: workerSelf, OffscreenCanvas: FakeOffscreenCanvas,
    performance: { now: () => ++clock } });
  context.importScripts = (...urls) => {
    for (const url of urls) {
      if (url === './detector-core.js') vm.runInContext(coreSource, context);
      else if (url === './detector-frame-core.js') vm.runInContext(frameCoreSource, context);
      else throw new Error('Unexpected import: ' + url);
    }
  };
  vm.runInContext(workerSource, context);
  return { workerSelf, replies };
}
const actualWorker = makeWorkerHarness();
const bitmap1 = new FakeBitmap(W, H, brightPoint());
const map = { sx: 0, sy: 0, sw: W, sh: H, dx: 0, dy: 0, dw: W, dh: H };
actualWorker.workerSelf.onmessage({ data: { type: 'PROCESS_FRAME', id: 7, bitmap: bitmap1,
  map, phaseOn: true, surfaceBefore: 0, settings: onSettings, epoch: 1 } });
const baseReply = actualWorker.replies[0] && actualWorker.replies[0].message;
const baseIsTwoStage = !!baseReply && baseReply.type === 'BASE_RESULT' &&
  baseReply.pixels instanceof ArrayBuffer && actualWorker.replies.length === 1;
check('actual Worker PROCESS_FRAME returns BASE_RESULT pixels before any final result', baseIsTwoStage,
  baseReply && baseReply.error);
const actualWorkerParity = !!baseReply && stable({ blobs: baseReply.blobs, bigSurface: baseReply.bigSurface }) ===
  stable(runProduction(brightPoint(), true, onSettings, 0));
check('actual Worker base result preserves pixel-detector parity on the transferred ImageBitmap', actualWorkerParity);
actualWorker.workerSelf.onmessage({ data: { type: 'AUGMENT_FRAME', id: 7, pos: { dx: 0, dy: 0 },
  roiTargets: [{ id: 42, cx: 96, cy: 72, w: 2, h: 2 }] } });
const finalReply = actualWorker.replies[1] && actualWorker.replies[1].message;
const roiGood = !!finalReply && finalReply.type === 'RESULT' && finalReply.roiDiagnostics.length === 1 &&
  finalReply.roiDiagnostics[0].trackId === 42 && finalReply.roiDiagnostics[0].cropWidth === 64 &&
  finalReply.roiDiagnostics[0].cropHeight === 64 && finalReply.roiDiagnostics[0].diagnosticOnly === true;
check('AUGMENT_FRAME returns a 64×64 diagnostic ROI for a tracked candidate only', roiGood,
  finalReply && finalReply.error);
check('Worker returns nativePeak for the existing tracker path, separate from diagnostic ROI fields',
  !!finalReply && finalReply.blobs.some(blob => Number.isFinite(blob.nativePeak) && blob.nativePeak === 250));
check('Worker closes the transferred bitmap after augmentation', bitmap1.closed);
const reducedWorker = makeWorkerHarness();
const reducedBitmap = new FakeBitmap(W, H, brightPoint());
reducedWorker.workerSelf.onmessage({ data: { type: 'PROCESS_FRAME', id: 70, bitmap: reducedBitmap,
  map, phaseOn: true, surfaceBefore: 0, settings: onSettings, epoch: 1 } });
reducedWorker.workerSelf.onmessage({ data: { type: 'AUGMENT_FRAME', id: 70, pos: { dx: 0, dy: 0 },
  roiTargets: [{ id: 42, cx: 96, cy: 72, w: 2, h: 2 }],
  settings: { mode: 'blink', threshold: 225, zoom: 1, scanOn: false, enrichmentMode: 'reduced' } } });
const reducedReply = reducedWorker.replies[1] && reducedWorker.replies[1].message;
check('reduced Worker enrichment preserves the base blobs, skips native scan and emits no ROI diagnostics',
  !!reducedReply && reducedReply.type === 'RESULT' && reducedReply.enrichmentMode === 'reduced' &&
    reducedReply.blobs.length > 0 && reducedReply.nativeMs === 0 && reducedReply.roiMs === 0 &&
    reducedReply.roiDiagnostics.length === 0 && reducedReply.analyzedCount <= 4 && reducedBitmap.closed,
  reducedReply ? JSON.stringify({ type: reducedReply.type, mode: reducedReply.enrichmentMode, blobs: reducedReply.blobs && reducedReply.blobs.length,
    nativeMs: reducedReply.nativeMs, roiMs: reducedReply.roiMs, roi: reducedReply.roiDiagnostics && reducedReply.roiDiagnostics.length,
    analyzed: reducedReply.analyzedCount, closed: reducedBitmap.closed, error: reducedReply.error }) : 'no reply');
const bitmap2 = new FakeBitmap(W, H, brightPoint());
actualWorker.workerSelf.onmessage({ data: { type: 'PROCESS_FRAME', id: 8, bitmap: bitmap2,
  map, phaseOn: true, surfaceBefore: 0, settings: onSettings, epoch: 1 } });
actualWorker.workerSelf.onmessage({ data: { type: 'CANCEL_FRAME', id: 8 } });
const bitmap3 = new FakeBitmap(W, H, brightPoint());
actualWorker.workerSelf.onmessage({ data: { type: 'PROCESS_FRAME', id: 9, bitmap: bitmap3,
  map, phaseOn: true, surfaceBefore: 0, settings: onSettings, epoch: 1 } });
check('CANCEL_FRAME aborts the pending bitmap job and the next frame can start',
  bitmap2.closed && actualWorker.replies[2] && actualWorker.replies[2].message.type === 'BASE_RESULT');
actualWorker.workerSelf.onmessage({ data: { type: 'CANCEL_FRAME', id: 9 } });

const pilotStart = html.indexOf('  function createWorkerPilot() {');
const pilotEndAt = html.indexOf('  const workerPilot = createWorkerPilot();', pilotStart);
const pilotProgram = html.slice(pilotStart, pilotEndAt + '  const workerPilot = createWorkerPilot();'.length) + '\nworkerPilot;';
function makePilotHarness(options = {}) {
  const panel = { style: {}, textContent: '' };
  const timers = new Map();
  const calls = { base: [], finished: [], enriched: [], drew: [], bitmap: 0 };
  let nextTimer = 1, clock = 100, workerInstance = null, pilotRef = null;
  function WorkerMock(url) { this.url = url; this.messages = []; this.terminated = false; workerInstance = this; }
  WorkerMock.prototype.postMessage = function (message, transfer) { this.messages.push({ message, transfer: transfer || [] }); };
  WorkerMock.prototype.terminate = function () { this.terminated = true; };
  class PilotOffscreen {
    constructor(width, height) { this.width = width; this.height = height; }
    getContext(type) { return type === '2d' ? {} : null; }
  }
  const context = vm.createContext({
    $: () => panel,
    location: { search: options.search === undefined ? '?akpWorkerPilot=1' : options.search },
    URLSearchParams,
    window: {},
    S: { running: true, workerEpoch: 1, mode: 'blink', gyroDiag: { status: 'active', alpha: 0, beta: 0, gamma: 0, magnitude: 0, samples: 1 } },
    PROC_W: W, PROC_H: H, WORKER_ENRICHMENT_LIMIT_P95_MS: 80,
    pctx: {
      createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }),
      getImageData: (x, y, w, h) => ({ data: new Uint8ClampedArray(w * h * 4) })
    },
    drawProcessingFrame: (...args) => calls.drew.push(args),
    enrichFrameOnMain: (...args) => calls.enriched.push(args),
    finishFrame: (...args) => calls.finished.push(args),
    processFramePixels: (img, src, ts, phaseOn, frameBase) => {
      calls.base.push({ img, src, ts, phaseOn, frameBase });
      if (frameBase && frameBase.workerBase && pilotRef) {
        const frameContext = { img, src, ts, phaseOn, blobs: frameBase.blobs,
          map: frameBase.map, bigSurface: frameBase.bigSurface };
        pilotRef.augment(frameBase.id, frameContext, { dx: 1, dy: -1 }, [
          { id: 10, cx: 40, cy: 50, w: 2, h: 2 }, { id: 11, cx: 70, cy: 80, w: 3, h: 3 },
          { id: 12, cx: 90, cy: 90, w: 1, h: 1 }, { id: 13, cx: 100, cy: 100, w: 1, h: 1 }
        ], { mode: context.S.mode, evDim: false, threshold: 225, zoom: context.S.zoom || 1,
          scanOn: false, resetNative: !!context.S.workerNativeReset });
      }
    },
    performance: { now: () => ++clock },
    setTimeout: (fn, ms) => { const id = nextTimer++; timers.set(id, { fn, ms }); return id; },
    clearTimeout: id => timers.delete(id),
    OffscreenCanvas: Object.prototype.hasOwnProperty.call(options, 'OffscreenCanvas') ? options.OffscreenCanvas : PilotOffscreen,
    createImageBitmap: Object.prototype.hasOwnProperty.call(options, 'createImageBitmap')
      ? options.createImageBitmap : (src => { calls.bitmap++; return Promise.resolve(src.bitmap || src); })
  });
  if (Object.prototype.hasOwnProperty.call(options, 'Worker')) context.Worker = options.Worker;
  else context.Worker = WorkerMock;
  const pilot = vm.runInContext(pilotProgram, context);
  pilotRef = pilot;
  return { pilot, panel, timers, calls, context, get worker() { return workerInstance; } };
}
const tick = () => new Promise(resolve => setImmediate(resolve));
const testMap = { sx: 0, sy: 0, sw: W, sh: H, dx: 0, dy: 0, dw: W, dh: H };
const testSettings = { mode: 'blink', offReady: true, offL: new Uint8Array(W * H), threshold: 225 };
function sendBaseResult(harness, id, bigSurface = 0) {
  const pixels = new ArrayBuffer(W * H * 4);
  harness.worker.onmessage({ data: { type: 'BASE_RESULT', id, pixels, blobs: [{ cx: 96, cy: 72, w: 2, h: 2 }],
    bigSurface, baseMs: 1 } });
}
function sendFinalResult(harness, id, roiDiagnostics = [], workerMs = 2) {
  harness.worker.onmessage({ data: { type: 'RESULT', id, blobs: [{ cx: 96, cy: 72, w: 2, h: 2, nativePeak: 250 }],
    bigSurface: 0, workerMs, augmentMs: 1, baseMs: 0.4, nativeMs: 0.7,
    analyzeMs: 0.6, roiMs: 0.1, blobCount: 1, analyzedCount: 1, roiDiagnostics } });
}
async function runPilotChecks() {
  const notOptedIn = makePilotHarness({ search: '' });
  check('Worker is not constructed unless the opt-in query parameter is present',
    notOptedIn.pilot === null && notOptedIn.worker === null && notOptedIn.panel.style.display === undefined);
  const runtime = makePilotHarness();
  const earlyRoiRuntime = makePilotHarness({ search: '?akpWorkerPilot=1&akpWorkerRoiEarly=1' });
  check('2-hit ROI diagnostics require the additional explicit early-ROI flag',
    !runtime.pilot.earlyRoiEnabled() && earlyRoiRuntime.pilot.earlyRoiEnabled() &&
      earlyRoiRuntime.context.window.__akpWorkerPilot.earlyRoiDiagnostics === true &&
      earlyRoiRuntime.panel.textContent.includes('ROI early'));
  const textureGuardRuntime = makePilotHarness({ search: '?akpWorkerPilot=1&akpWorkerTextureGuard=1' });
  check('texture-priority filtering is separately opt-in and reports its active state',
    !runtime.pilot.textureGuardEnabled() && textureGuardRuntime.pilot.textureGuardEnabled() &&
      textureGuardRuntime.context.window.__akpWorkerPilot.textureGuardEnabled === true &&
      textureGuardRuntime.panel.textContent.includes('texture guard'));
  const source = { width: W, height: H, bitmap: new FakeBitmap(W, H, brightPoint()) };
  const submitted = runtime.pilot.submit(source, 100, true, testMap, 0, testSettings, 1);
  await tick();
  const processItem = runtime.worker.messages[0];
  const processMessage = processItem && processItem.message;
  const sentBitmap = !!processMessage && processMessage.type === 'PROCESS_FRAME' &&
    processMessage.bitmap === source.bitmap && processItem.transfer.includes(source.bitmap);
  check('main thread transfers an ImageBitmap to PROCESS_FRAME', submitted && sentBitmap);
  const firstId = processMessage && processMessage.id;
  runtime.pilot.dropBusyFrame();
  const dropped = runtime.context.window.__akpWorkerPilot.droppedBusy === 1;
  runtime.worker.onmessage({ data: { type: 'BASE_RESULT', id: firstId + 10, pixels: new ArrayBuffer(W * H * 4), blobs: [], bigSurface: 0 } });
  const staleIgnored = runtime.calls.base.length === 0 && runtime.worker.messages.length === 1;
  runtime.context.S.zoom = 2;
  runtime.context.S.workerNativeReset = true;
  sendBaseResult(runtime, firstId, 12);
  const baseWasForwarded = runtime.calls.base.length === 1 && runtime.calls.base[0].frameBase.workerBase &&
    runtime.calls.base[0].frameBase.bigSurface === 12;
  const augmentItem = runtime.worker.messages[1];
  const augmentTargets = augmentItem && augmentItem.message.type === 'AUGMENT_FRAME' &&
    augmentItem.message.roiTargets.length === 3 && augmentItem.message.settings.zoom === 2 &&
    augmentItem.message.settings.resetNative === true;
  check('BASE_RESULT is handed back to existing consumers, then sends current settings and at most 3 ROI targets',
    baseWasForwarded && augmentTargets);
  const roi = [{ trackId: 10, cropWidth: 64, cropHeight: 64, annulusChromaMean: 20.5,
    annulusBlueMinusRed: 4.5, edgeGradientMean: 8, edgeLaplacianVariance: 11, diagnosticOnly: true }];
  sendFinalResult(runtime, firstId, roi);
  const completed = runtime.context.window.__akpWorkerPilot.completed === 1 && runtime.calls.finished.length === 1 &&
    runtime.calls.finished[0][2][0].diagnosticOnly === true && !runtime.pilot.isBusy();
  const panelShowsMetrics = runtime.panel.textContent.includes('ROI track 10') &&
    runtime.panel.textContent.includes('B−R 4.5') && runtime.panel.textContent.includes('gyro 0.0 °/s') &&
    runtime.panel.textContent.includes('Worker p95 2 ms') && runtime.panel.textContent.includes('RTT p95 ') &&
    runtime.panel.textContent.includes('stage B/N/A/R 0/1/1/0 ms') &&
    runtime.panel.textContent.includes('blobs 1/1 · ROI samples 1') &&
    runtime.context.window.__akpWorkerPilot.stageP95Ms.native === 0.7;
  check('RESULT finishes the existing frame and exposes ROI/gyro strictly in diagnostic UI', completed && panelShowsMetrics,
    runtime.panel.textContent);
  check('Worker diagnostic export is explicitly marked diagnostic-only',
    runtime.context.window.__akpWorkerDiagnostics.diagnosticOnly === true);
  check('pilot telemetry states that the base processing grid remains 192×144',
    runtime.context.window.__akpWorkerPilot.baseGrid === '192×144' &&
      runtime.panel.textContent.includes('base 192×144'));

  const adaptive = makePilotHarness();
  adaptive.pilot.submit(source, 250, true, testMap, 0, testSettings, 1);
  await tick();
  const adaptiveId1 = adaptive.worker.messages[0].message.id;
  sendBaseResult(adaptive, adaptiveId1);
  const firstEnrichment = adaptive.worker.messages[1].message.settings.enrichmentMode;
  sendFinalResult(adaptive, adaptiveId1, [], 100);
  const crossedP95 = adaptive.context.window.__akpWorkerPilot.workerP95Ms === 100 &&
    adaptive.context.window.__akpWorkerPilot.enrichmentMode === 'reduced' &&
    adaptive.context.window.__akpWorkerPilot.enrichmentLimitP95Ms === 80;
  adaptive.pilot.submit(source, 300, true, testMap, 0, testSettings, 1);
  await tick();
  const adaptiveId2 = adaptive.worker.messages[2].message.id;
  sendBaseResult(adaptive, adaptiveId2);
  const secondAugment = adaptive.worker.messages[3].message;
  check('Worker p95 above 80 ms reduces only the next enrichment stage and preserves the base grid',
    firstEnrichment === 'full' && crossedP95 && secondAugment.settings.enrichmentMode === 'reduced' &&
      adaptive.worker.messages[2].message.type === 'PROCESS_FRAME' &&
      adaptive.worker.messages[2].message.map.dw === 192 && adaptive.worker.messages[2].message.map.dh === 144 &&
      adaptive.context.window.__akpWorkerPilot.baseGrid === '192×144');
  check('reduced performance mode suppresses ROI sampling and keeps the existing fallback adapter',
    !adaptive.pilot.earlyRoiEnabled() && adaptive.pilot.enrichmentReduced() &&
      adaptive.pilot.activeForFrame('blink', false));
  sendFinalResult(adaptive, adaptiveId2, [], 60);

  check('IR is excluded from the optical Worker pilot', !runtime.pilot.activeForFrame('ir', false));

  const cancelled = makePilotHarness();
  cancelled.pilot.submit(source, 200, true, testMap, 0, testSettings, 1);
  await tick();
  const cancelledId = cancelled.worker.messages[0].message.id;
  cancelled.pilot.cancelPending();
  const cancelMessage = cancelled.worker.messages[1] && cancelled.worker.messages[1].message;
  cancelled.worker.onmessage({ data: { type: 'BASE_RESULT', id: cancelledId, pixels: new ArrayBuffer(W * H * 4), blobs: [], bigSurface: 0 } });
  check('cancelPending sends CANCEL_FRAME and ignores any late response',
    cancelMessage && cancelMessage.type === 'CANCEL_FRAME' && cancelMessage.id === cancelledId &&
      cancelled.calls.base.length === 0 && !cancelled.pilot.isBusy() && cancelled.timers.size === 0);

  const unavailable = makePilotHarness({ Worker: null });
  check('missing Worker capability leaves the legacy main-thread fallback active',
    unavailable.pilot && !unavailable.pilot.activeForFrame('blink', false) &&
      unavailable.pilot.submit(source, 1, true, testMap, 0, testSettings, 1) === false &&
      unavailable.context.window.__akpWorkerPilot.errors === 1);
  const noBitmapApi = makePilotHarness({ createImageBitmap: undefined });
  const noOffscreen = makePilotHarness({ OffscreenCanvas: undefined });
  check('missing createImageBitmap or OffscreenCanvas capability also selects the fallback',
    !noBitmapApi.pilot.activeForFrame('blink', false) && !noOffscreen.pilot.activeForFrame('blink', false) &&
      noBitmapApi.context.window.__akpWorkerPilot.errors === 1 && noOffscreen.context.window.__akpWorkerPilot.errors === 1);

  const bitmapFailure = makePilotHarness({ createImageBitmap: () => Promise.reject(new Error('bitmap rejected')) });
  bitmapFailure.pilot.submit(source, 300, true, testMap, 0, testSettings, 1);
  await tick(); await tick();
  check('createImageBitmap failure disables Worker and processes a fallback frame on the main thread',
    bitmapFailure.worker.terminated && !bitmapFailure.context.window.__akpWorkerPilot.active &&
      bitmapFailure.calls.drew.length === 1 && bitmapFailure.calls.base.length === 1 &&
      bitmapFailure.calls.base[0].frameBase === null);

  const timeout = makePilotHarness();
  timeout.pilot.submit(source, 400, true, testMap, 0, testSettings, 1);
  await tick();
  const timeoutEntry = [...timeout.timers.values()].find(t => t.ms === 4000);
  if (timeoutEntry) timeoutEntry.fn();
  check('Worker timeout terminates the Worker and runs the captured frame via fallback',
    !!timeoutEntry && timeout.worker.terminated && !timeout.context.window.__akpWorkerPilot.active &&
      timeout.calls.drew.length === 1 && timeout.calls.base.length === 1);

  const augmentError = makePilotHarness();
  augmentError.pilot.submit(source, 500, true, testMap, 0, testSettings, 1);
  await tick();
  const errorId = augmentError.worker.messages[0].message.id;
  sendBaseResult(augmentError, errorId);
  augmentError.worker.onmessage({ data: { type: 'ERROR', id: errorId, error: 'synthetic augment failure' } });
  check('Worker augment error falls back to main-thread enrichment and finishes the same base frame',
    augmentError.worker.terminated && augmentError.calls.enriched.length === 1 && augmentError.calls.finished.length === 1 &&
      /synthetic augment failure/.test(augmentError.context.window.__akpWorkerPilot.lastError));

  const adaptiveFailure = makePilotHarness();
  adaptiveFailure.pilot.submit(source, 600, true, testMap, 0, testSettings, 1);
  await tick();
  const fastPathId = adaptiveFailure.worker.messages[0].message.id;
  sendBaseResult(adaptiveFailure, fastPathId);
  sendFinalResult(adaptiveFailure, fastPathId, [], 100);
  adaptiveFailure.pilot.submit(source, 700, true, testMap, 0, testSettings, 1);
  await tick();
  const limitedPathId = adaptiveFailure.worker.messages[2].message.id;
  sendBaseResult(adaptiveFailure, limitedPathId);
  adaptiveFailure.worker.onmessage({ data: { type: 'ERROR', id: limitedPathId, error: 'limited-path failure' } });
  check('legacy main-thread fallback stays active and inherits only the reduced enrichment budget after high Worker p95',
    adaptiveFailure.worker.terminated && adaptiveFailure.calls.enriched.length === 1 &&
      adaptiveFailure.calls.enriched[0][3] === true && adaptiveFailure.calls.finished.length === 2,
    JSON.stringify({ terminated: adaptiveFailure.worker.terminated, enrichedCount: adaptiveFailure.calls.enriched.length,
      reducedArg: adaptiveFailure.calls.enriched[0] && adaptiveFailure.calls.enriched[0][3],
      finished: adaptiveFailure.calls.finished.length, error: adaptiveFailure.context.window.__akpWorkerPilot.lastError }));
}

const glareLoopAt = html.indexOf('  function loop(ts) {', html.indexOf('  function finishFrame('));
const controlAt = html.indexOf('  /* ---- управление ---- */', glareLoopAt);
const glareLoopSource = html.slice(glareLoopAt, controlAt);
const processPixelsAt = html.indexOf('  function processFramePixels(');
const enrichAt = html.indexOf('  function enrichFrameOnMain(', processPixelsAt);
const finishFrameAt = html.indexOf('  function finishFrame(', enrichAt);
const processPixelsSource = html.slice(processPixelsAt, enrichAt);
const finishSource = html.slice(finishFrameAt, glareLoopAt);
const dispatchAt = glareLoopSource.indexOf('workerPilot.submit(src');
const mainReadAt = glareLoopSource.indexOf('pctx.getImageData(0, 0, PROC_W, PROC_H)');
check('Worker dispatch returns before any main-thread canvas draw/read; getImageData stays in fallback only',
  dispatchAt >= 0 && mainReadAt > dispatchAt &&
    glareLoopSource.slice(0, dispatchAt).indexOf('pctx.drawImage') < 0 &&
    glareLoopSource.slice(dispatchAt, mainReadAt).includes('return;') &&
    glareLoopSource.lastIndexOf('drawProcessingFrame(src, map)') > dispatchAt);
check('same-build rolling optical FPS is exposed for baseline-versus-pilot comparison',
  html.includes('window.__akpOpticalDiag') && html.includes('opticalFrameTimes') &&
    html.includes("pipeline: workerPilot && workerPilot.activeForFrame(S.mode, S.demo) ? 'worker' : 'main'") &&
    finishSource.includes('recordOpticalFrame()'));
check('two-stage frame path keeps the detector base separate from main-thread consumers and Worker augmentation',
  processPixelsSource.includes('frameBase.workerBase ? frameBase.blobs : detectBlobs(img, phaseOn)') &&
    processPixelsSource.includes('workerPilot.augment(frameBase.id') &&
    html.includes("result.type === 'BASE_RESULT'") && html.includes("result.type === 'RESULT'"));
check('tracker, scan, and overlay retain their prior order; Worker ROI fields are attached afterwards only as diagnostics',
  finishSource.includes('textureGuardEnabled()') &&
    finishSource.indexOf('updateTracker(tblobs') < finishSource.indexOf('scanStep(blobs') &&
    finishSource.indexOf('scanStep(blobs') < finishSource.indexOf('drawOverlay(performance.now())') &&
    finishSource.indexOf('t.workerRoiDiag = item') > finishSource.indexOf('updateTracker(tblobs') &&
    !/workerRoiDiag/.test(html.slice(html.indexOf('  function classify('), html.indexOf('  function drawOverlay('))));
const targetSourceAt = html.indexOf('  function collectRoiTargets(');
const targetSourceEnd = html.indexOf('  function loop(ts)', targetSourceAt);
const targetSource = html.slice(targetSourceAt, targetSourceEnd);
const panelAt = html.indexOf('<div id="gWorkerPilot"');
const panelEnd = html.indexOf('></div>', panelAt);
const panelMarkup = html.slice(panelAt, panelEnd);
check('telemetry panel is translucent, compact, and capped relative to the viewfinder',
  panelMarkup.includes('max-height:34%') && panelMarkup.includes('overflow:hidden') &&
    panelMarkup.includes('background:rgba(9,15,22,.48)') && panelMarkup.includes('font:9px/1.2'));
check('staging diagnostics expose fully suppressed texture-cluster points and tracker size/contrast rejects',
  html.includes('texturePriority: window.__akpTexturePriority') &&
    html.includes('metrics.texturePriority.clusterCandidates') && html.includes('metrics.texturePriority.clusterSuppressed') &&
    html.includes('sizeRejected') && html.includes('contrastRejected'));
check('ROI selection uses existing tracks, keeps the three-target cap, and gates early sampling behind the pilot flag',
  targetSource.includes('tracker.entries()') && targetSource.includes('t.frames') &&
    targetSource.includes('earlyRoiEnabled') && targetSource.includes('t.hits') &&
    targetSource.includes('targets.length >= 3') && !targetSource.includes('classify('));
const collectRoi = new Function('tracker', 'S', 'performance', 'workerPilot',
  targetSource + '\nreturn collectRoiTargets;');
const roiBlob = { cx: 40, cy: 50, w: 2, h: 3 };
const twoHitTrack = new Map([[7, { cx: 40, cy: 50, frames: 1, hits: 2, miss: 0, last: 900 }]]);
const roiS = { pcur: 0, pcurY: 0 };
const roiClock = { now: () => 1000 };
const regularTwoHit = collectRoi(twoHitTrack, roiS, roiClock, { earlyRoiEnabled: () => false })([roiBlob]);
const earlyTwoHit = collectRoi(twoHitTrack, roiS, roiClock, { earlyRoiEnabled: () => true })([roiBlob]);
const regularThreeHit = collectRoi(new Map([[7, { cx: 40, cy: 50, frames: 2, hits: 3, miss: 0, last: 900 }]]),
  roiS, roiClock, { earlyRoiEnabled: () => false })([roiBlob]);
check('staging early ROI samples after two observations; the normal path still waits for three',
  regularTwoHit.length === 0 && earlyTwoHit.length === 1 && regularThreeHit.length === 1);
const gyroStart = html.indexOf('  function initGyro() {');
const gyroEnd = html.indexOf('  function gyroStatic()', gyroStart);
const gyroSource = html.slice(gyroStart, gyroEnd);
check('gyro angular velocity stays diagnostic-only and remains summarized in the compact pilot panel',
  gyroSource.includes("window.addEventListener('deviceorientation'") && gyroSource.includes('diag.magnitude = Math.hypot') &&
    html.includes(' · gyro \' + gyroShort') && html.includes('gyro: metrics.gyro') &&
    !html.slice(html.indexOf('  function classify('), html.indexOf('  function drawOverlay(')).includes('gyroDiag'));
check('Worker imports and PWA precache include the frame core',
  workerSource.includes("importScripts('./detector-core.js', './detector-frame-core.js')") &&
    sw.includes("'./detector-frame-core.js'") && sw.includes("'./detector.worker.js'"));
check('CANCEL_FRAME is implemented in the Worker and aborts its pending ImageBitmap job',
  workerSource.includes("message.type === 'CANCEL_FRAME'") && workerSource.includes('frames.abortFrame(message.id)'));

runPilotChecks().then(() => {
  console.log('\n' + (fail ? '❌' : '✅') + ' итог: ' + pass + ' ок, ' + fail + ' провалено');
  process.exit(fail ? 1 : 0);
}).catch(error => {
  console.error(error && error.stack || error);
  process.exit(1);
});
