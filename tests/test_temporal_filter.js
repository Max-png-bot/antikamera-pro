'use strict';
const assert = require('assert');
const temporal = require('../site/optical-temporal-filter.js');
const { createTemporalFilter, WIDTH, HEIGHT } = temporal;
const rgba = (spots = []) => {
  const out = new Uint8ClampedArray(WIDTH * HEIGHT * 4);
  for (let i = 0; i < WIDTH * HEIGHT; i++) out[i * 4 + 3] = 255;
  for (const spot of spots) {
    const { x, y, value = 220, side = 3 } = spot;
    for (let yy = y; yy < y + side; yy++) for (let xx = x; xx < x + side; xx++) {
      const p = (yy * WIDTH + xx) * 4;
      out[p] = out[p + 1] = out[p + 2] = value;
    }
  }
  return out;
};
const point = (x = 40, y = 30, side = 3) => ({ x, y, w: side, h: side, pk: 220 });

const filter = createTemporalFilter();
const led = point();
assert.deepStrictEqual(filter.filter([led], rgba([led]), 0, 0, true), []);
assert.deepStrictEqual(filter.filter([led], rgba([led]), 100, 0, true), [], 'static LED is rejected without motion');
assert.deepStrictEqual(filter.filter([led], rgba([led]), 200, 4, true), [], 'unchanged LED has no brightness gain');

const transient = createTemporalFilter();
transient.filter([], rgba(), 0, 0, true);
const rising = point(80, 50, 3);
const kept = transient.filter([rising], rgba([rising]), 240, 4, true);
assert.strictEqual(kept.length, 1);
assert(kept[0].temporalGain >= 12);
assert(transient.filter([rising], rgba([rising]), 800, 4, true).length === 0,
  'a burst older than half a second is not kept indefinitely');

const oversized = createTemporalFilter();
oversized.filter([], rgba(), 0, 0, true);
assert.strictEqual(oversized.filter([point(20, 20, 8)], rgba([{ x: 20, y: 20, side: 8 }]), 200, 5, true).length, 0);
assert.strictEqual(oversized.filter([point()], rgba([point()]), 300, 5, false).length, 1,
  'disabled filter does not alter the optical detector path');

/* The production 192×144 core must actually use the same gate when the app
   opts into continuous-light filtering. Existing callers without the flag
   retain their established detector contract. */
globalThis.AKPAllFrameTemporal = temporal;
delete require.cache[require.resolve('../site/detector-v2-core.js')];
const core = require('../site/detector-v2-core.js');
const detector = core.createDetector();
const coreFrame = (spot = false) => {
  const out = new Uint8ClampedArray(WIDTH * HEIGHT * 4);
  for (let i = 0; i < WIDTH * HEIGHT; i++) out[i * 4 + 3] = 255;
  if (spot) for (let yy = 60; yy < 63; yy++) for (let xx = 90; xx < 93; xx++) {
    const p = (yy * WIDTH + xx) * 4;
    out[p] = out[p + 1] = out[p + 2] = 220;
  }
  return out;
};
const first = detector.processFrame({ pixels: coreFrame(false), mode: 'cont', phaseOn: true,
  threshold: 100, temporalFilter: true, motionMagnitude: 0, frameTimestamp: 0 });
const transientCore = detector.processFrame({ pixels: coreFrame(true), mode: 'cont', phaseOn: true,
  threshold: 100, temporalFilter: true, motionMagnitude: 4, frameTimestamp: 240 });
assert.strictEqual(first.diagnostics.temporalEnabled, true);
assert(transientCore.diagnostics.temporalRaw > 0 && transientCore.diagnostics.temporalKept > 0,
  'production continuous detector keeps a small transient gain during motion');
const staticCore = detector.processFrame({ pixels: coreFrame(true), mode: 'cont', phaseOn: true,
  threshold: 100, temporalFilter: true, motionMagnitude: 4, frameTimestamp: 300 });
assert(staticCore.diagnostics.temporalRejected > 0,
  'production continuous detector rejects the now-static point');
console.log('all-frame temporal filter: static rejection, transient gain window and size gate passed');
