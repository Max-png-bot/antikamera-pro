#!/usr/bin/env node
'use strict';
/* Frame enrichment must retain the production candidate/features for tracked
   blobs while the Worker prunes expensive ROI analysis only after an exact
   top-12 upper-bound check. */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ROOT = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(ROOT, 'site/index.html'), 'utf8');
const frameCoreSource = fs.readFileSync(path.join(ROOT, 'site/detector-frame-core.js'), 'utf8');
let pass = 0, fail = 0;
const check = (name, ok, detail = '') => {
  if (ok) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (detail ? ' — ' + detail : '')); }
};
function extract(source, startMarker, endMarker, label) {
  const start = source.indexOf(startMarker), end = source.indexOf(endMarker, start);
  if (start < 0 || end < 0) throw new Error('Could not extract ' + label);
  return source.slice(start, end);
}

class FakeContext2D {
  constructor(canvas) { this.canvas = canvas; }
  get buffer() { return this.canvas._pixels; }
  fillRect(x, y, w, h) { this.clearRect(x, y, w, h); }
  clearRect(x, y, w, h) {
    const x0 = Math.max(0, Math.floor(x)), y0 = Math.max(0, Math.floor(y));
    const x1 = Math.min(this.canvas.width, Math.ceil(x + w)), y1 = Math.min(this.canvas.height, Math.ceil(y + h));
    for (let yy = y0; yy < y1; yy++) this.buffer.fill(0, (yy * this.canvas.width + x0) * 4, (yy * this.canvas.width + x1) * 4);
  }
  getImageData(x, y, w, h) {
    const out = new Uint8ClampedArray(w * h * 4), a = this.buffer, cw = this.canvas.width;
    for (let yy = 0; yy < h; yy++) {
      const sy = y + yy;
      if (sy < 0 || sy >= this.canvas.height) continue;
      const x0 = Math.max(0, x), x1 = Math.min(cw, x + w);
      if (x1 <= x0) continue;
      const dstX = x0 - x, src = (sy * cw + x0) * 4, dst = (yy * w + dstX) * 4;
      out.set(a.subarray(src, src + (x1 - x0) * 4), dst);
    }
    return { data: out, width: w, height: h };
  }
  drawImage(source, ...args) {
    const srcW = source.width, srcH = source.height, srcData = source._pixels || source.pixels;
    if (!srcData || !srcW || !srcH) throw new Error('mock drawImage source missing pixels');
    let sx = 0, sy = 0, sw = srcW, sh = srcH, dx = 0, dy = 0, dw = this.canvas.width, dh = this.canvas.height;
    if (args.length === 4) [dx, dy, dw, dh] = args;
    else if (args.length === 8) [sx, sy, sw, sh, dx, dy, dw, dh] = args;
    else throw new Error('unsupported drawImage argument count: ' + args.length);
    const x0 = Math.max(0, Math.floor(dx)), y0 = Math.max(0, Math.floor(dy));
    const x1 = Math.min(this.canvas.width, Math.ceil(dx + dw)), y1 = Math.min(this.canvas.height, Math.ceil(dy + dh));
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
  constructor(width = 1, height = 1) { this._width = width; this._height = height; this.reset(); }
  reset() { this._pixels = new Uint8ClampedArray(this._width * this._height * 4); this._ctx = new FakeContext2D(this); }
  get width() { return this._width; }
  set width(v) { if (v !== this._width) { this._width = v; this.reset(); } }
  get height() { return this._height; }
  set height(v) { if (v !== this._height) { this._height = v; this.reset(); } }
  getContext(kind) { return kind === '2d' ? this._ctx : null; }
}
class FakeBitmap {
  constructor(width, height, pixels) { this.width = width; this.height = height; this.pixels = pixels; this.closed = false; }
  close() { this.closed = true; }
}
function makePixels(width, height, fill) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const p = (y * width + x) * 4, v = typeof fill === 'function' ? fill(x, y) : fill;
    data[p] = data[p + 1] = data[p + 2] = v; data[p + 3] = 255;
  }
  return data;
}
function paint(data, width, x, y, value) {
  const p = (y * width + x) * 4;
  data[p] = data[p + 1] = data[p + 2] = value; data[p + 3] = 255;
}

const nativeCores = extract(html, '  function nativeCores(', '\n  /* v26: тёмный остров', 'production nativeCores');
const nativeBrightCores = extract(html, '  function nativeBrightCores(', '\n  function detectDarkIslands', 'production nativeBrightCores');
const darkIslands = extract(html, '  function detectDarkIslands(', '\n  function scanStep', 'production detectDarkIslands');
const enrichFrame = extract(html, '  function enrichFrameOnMain(', '\n  function finishFrame', 'production enrichFrameOnMain');
const productionFactory = new Function('FakeOffscreenCanvas', `
  const PROC_W = 192, PROC_H = 144;
  const document = { createElement: () => new FakeOffscreenCanvas() };
  const video = null;
  let S = {}, ncv = null, nctx = null, nLast = null, nLastW = 0, nLastH = 0;
  const hctx = new FakeOffscreenCanvas(48, 48).getContext('2d');
  const edgeOK = (cx, cy) => cx >= 12 && cx <= PROC_W - 12 && cy >= 10 && cy <= PROC_H - 10;
  function ensureCanvas(current, width, height) {
    if (!current || current.width !== width || current.height !== height) current = new FakeOffscreenCanvas(width, height);
    const ctx = current.getContext('2d'); if (!ctx) throw new Error('canvas unavailable');
    return { canvas: current, ctx };
  }
  ${nativeCores}
  ${nativeBrightCores}
  ${darkIslands}
  ${enrichFrame}
  return function runProduction(source, blobs, phaseOn, settings, pos) {
    S = Object.assign({ threshold: 225, zoom: 1, scanOn: false, demo: false, evDim: false,
      n1: null, n1ph: undefined, dm: null, pos: pos || null }, settings || {});
    enrichFrameOnMain(source, blobs, phaseOn);
    return blobs;
  };
`);
const runProduction = productionFactory(FakeOffscreenCanvas);
function makeWorkerRunner(baseBlobs) {
  let clock = 0;
  const context = vm.createContext({ self: {}, OffscreenCanvas: FakeOffscreenCanvas,
    performance: { now: () => ++clock } });
  vm.runInContext(frameCoreSource, context);
  return context.self.AKPFrameCore.createFrameRunner({ run: () => ({
    blobs: baseBlobs.map(blob => ({ ...blob })), bigSurface: 0
  }) });
}
const normalize = blobs => blobs.map(({ nativePeak, ...blob }) => blob);
function stable(value) {
  if (Array.isArray(value)) return '[' + value.map(stable).join(',') + ']';
  if (value && typeof value === 'object') return '{' + Object.keys(value).sort()
    .map(key => JSON.stringify(key) + ':' + stable(value[key])).join(',') + '}';
  return JSON.stringify(value);
}
const score = b => (((b.hisat || 0) >= 0.4 && (b.contr || 0) >= 1.8 ? 2000 : 0) +
  (b.sharp ? 1000 : 0) + b.pk - 40 * Math.max(0, b.area - 6));
function rankedTop12(blobs) {
  return blobs.map((blob, index) => ({ blob, index, score: score(blob) }))
    .sort((a, b) => b.score - a.score || a.index - b.index).slice(0, 12).map(item => item.blob);
}
function runWorker(source, blobs, phaseOn, settings, pos = { dx: 0, dy: 0 }) {
  const runner = makeWorkerRunner(blobs), bitmap = new FakeBitmap(source.width, source.height, source.pixels);
  const map = { sx: 0, sy: 0, sw: source.width, sh: source.height,
    dx: 0, dy: 0, dw: 192, dh: 144 };
  const mergedSettings = Object.assign({ threshold: 225, mode: 'blink', zoom: 1, scanOn: false, evDim: false }, settings || {});
  runner.beginFrame(bitmap, { id: 1, map, phaseOn, settings: mergedSettings, epoch: 1 });
  const result = runner.augmentFrame({ id: 1, pos, roiTargets: [], settings: mergedSettings });
  if (!bitmap.closed) throw new Error('worker did not close ImageBitmap');
  return result.blobs;
}
function compareExact(name, source, phaseOn, settings = {}) {
  const pos = { dx: 0, dy: 0 };
  const expected = normalize(runProduction(new FakeBitmap(source.width, source.height, source.pixels), [], phaseOn, settings, pos));
  const actual = normalize(runWorker(source, [], phaseOn, settings, pos));
  const same = stable(expected) === stable(actual);
  check(name, same, same ? '' : 'production=' + JSON.stringify(expected) + ', Worker=' + JSON.stringify(actual));
}

const W = 160, H = 120;
const spots = makePixels(W, H, 22);
for (const [x, y, w, h, value] of [
  [30, 30, 3, 3, 252], [74, 40, 7, 5, 238], [112, 78, 2, 4, 250],
  [45, 88, 1, 1, 255], [135, 28, 12, 3, 246]
]) for (let yy = y; yy < y + h; yy++) for (let xx = x; xx < x + w; xx++) paint(spots, W, xx, yy, value);
compareExact('native component scanline preserves small/large bright-island features',
  { width: W, height: H, pixels: spots }, true);

const dim = makePixels(W, H, 32);
for (const [x, y] of [[33, 27], [80, 57], [124, 91]]) paint(dim, W, x, y, 202);
compareExact('single-pixel native persistence and dim-threshold output remain identical',
  { width: W, height: H, pixels: dim }, true);

const cw = 160, ch = 120;
const checker = makePixels(cw, ch, (x, y) => (((x >> 3) + (y >> 3)) & 1) ? 24 : 232);
const checkerSource = { width: cw, height: ch, pixels: checker };
const checkerSettings = { threshold: 225, mode: 'blink', scanOn: false, evDim: false, zoom: 1 };
const checkerExpectedAll = normalize(runProduction(new FakeBitmap(cw, ch, checker), [], true, checkerSettings, { dx: 0, dy: 0 }));
const checkerWorkerAll = normalize(runWorker(checkerSource, [], true, checkerSettings));
const expectedTop = rankedTop12(checkerExpectedAll), workerTop = rankedTop12(checkerWorkerAll);
const sameTop = stable(expectedTop) === stable(workerTop);
const boundedCount = checkerWorkerAll.filter(blob => blob.rad !== undefined).length;
check('dense checker keeps the exact production top-12 candidates/features after bounded analysis', sameTop,
  sameTop ? '' : 'production=' + JSON.stringify(expectedTop) + ', Worker=' + JSON.stringify(workerTop));
check('dense checker enriches only the exact tracked-candidate budget, not every discarded blob',
  boundedCount > 0 && boundedCount <= 20, 'analyzed=' + boundedCount + ', total=' + checkerWorkerAll.length);
const checkerWorkerScan = normalize(runWorker(checkerSource, [], true,
  { ...checkerSettings, scanOn: true }));
check('wall-scan mode keeps full enrichment for every candidate',
  checkerWorkerScan.length > 25 && checkerWorkerScan.every(blob => blob.rad !== undefined));

console.log('\n' + (fail ? '❌' : '✅') + ' итог: ' + pass + ' ок, ' + fail + ' провалено');
process.exit(fail ? 1 : 0);
