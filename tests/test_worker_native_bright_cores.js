#!/usr/bin/env node
'use strict';
/* Worker-only spatial lookup must preserve nativeBrightCores output exactly
   while avoiding the legacy all-pairs scan on dense high-resolution frames. */
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const production = fs.readFileSync(path.join(ROOT, 'site/index.html'), 'utf8');
const worker = fs.readFileSync(path.join(ROOT, 'site/detector-frame-core.js'), 'utf8');
let pass = 0, fail = 0;
const check = (name, condition, detail) => {
  if (condition) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (detail ? ' — ' + detail : '')); }
};
function extract(source, label) {
  const start = source.indexOf('function nativeBrightCores(');
  const tail = source.slice(start);
  const endMatch = /\n\s*function detectDarkIslands/.exec(tail);
  if (start < 0 || !endMatch) throw new Error('nativeBrightCores boundaries missing in ' + label);
  const body = tail.slice(0, endMatch.index).replace(/^  /gm, '');
  return new Function('S', 'PROC_W', 'PROC_H', 'edgeOK', body + '\nreturn nativeBrightCores;');
}
const edgeOK = (x, y) => x >= 12 && x <= 180 && y >= 10 && y <= 134;
const legacy = extract(production, 'production index.html');
const optimized = extract(worker, 'Worker frame core');
function makePixels(width, height, pixelAt) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const v = pixelAt(x, y), p = (y * width + x) * 4;
    data[p] = data[p + 1] = data[p + 2] = v; data[p + 3] = 255;
  }
  return data;
}
function compare(name, width, height, data, settings = {}) {
  const state = { evDim: !!settings.evDim, threshold: settings.threshold || 225 };
  const before = [], after = [];
  legacy(state, 192, 144, edgeOK)(data, width, height, before);
  optimized(state, 192, 144, edgeOK)(data, width, height, after);
  const same = JSON.stringify(before) === JSON.stringify(after);
  check(name, same, same ? '' : 'legacy=' + JSON.stringify(before) + ', worker=' + JSON.stringify(after));
}

compare('empty frame parity', 96, 72, makePixels(96, 72, () => 12));
compare('compact lens-like highlight parity', 160, 240, makePixels(160, 240, (x, y) =>
  x >= 78 && x <= 84 && y >= 116 && y <= 122 ? 252 : 18));
compare('checker-textile bright-region parity', 320, 480, makePixels(320, 480, (x, y) =>
  ((x >> 2) + (y >> 2)) % 2 ? 230 : 20));
compare('broad saturated surface parity', 160, 240, makePixels(160, 240, () => 255), { threshold: 165 });
compare('dim exposure threshold parity', 160, 240, makePixels(160, 240, (x, y) =>
  ((x + 2 * y) % 19 < 4) ? 150 : 35), { evDim: true, threshold: 175 });

let seed = 0x51f15e;
function random() { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 0x100000000; }
for (let fixture = 0; fixture < 24; fixture++) {
  const width = 96, height = 72;
  const data = makePixels(width, height, (x, y) => {
    const r = random();
    if (r < 0.04) return 200 + Math.floor(random() * 56);
    if (((x >> 3) + (y >> 3) + fixture) % 11 === 0 && r < 0.58) return 205 + Math.floor(random() * 51);
    return Math.floor(random() * 120);
  });
  compare('deterministic randomized parity ' + (fixture + 1), width, height, data,
    { evDim: fixture % 3 === 0, threshold: fixture % 2 ? 225 : 175 });
}

console.log('\n' + (fail ? '❌' : '✅') + ' итог: ' + pass + ' ок, ' + fail + ' провалено');
process.exit(fail ? 1 : 0);
