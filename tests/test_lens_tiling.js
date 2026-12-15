'use strict';
const assert = require('assert');
const { buildLensTiles, buildSinglePassLensTile, buildLensProbeTiles, tileContainsSourcePoint, FAST_SCHEDULE_SLOTS } = require('../site/ml/lens-tiling.js');
const { confirmsGlint } = require('../site/ml/lens-fusion.js');

const map = { sx: 0, sy: 0, sw: 1280, sh: 720, dx: 0, dy: 0, dw: 192, dh: 108 };
const singlePass = buildSinglePassLensTile(1280, 720, map, 320);
assert.strictEqual(singlePass.length, 1, 'production ML uses one full-frame inference crop');
assert.strictEqual(singlePass[0].total, 1);
assert.strictEqual(singlePass[0].zone, 'full-frame');
assert.strictEqual(singlePass[0].sx, 0);
assert.strictEqual(singlePass[0].sy, 0);
assert.strictEqual(singlePass[0].sw, 1280);
assert.strictEqual(singlePass[0].sh, 720);
assert(tileContainsSourcePoint(singlePass[0], 1100, 600), 'single pass associates every visible source point');

const probes=buildLensProbeTiles(1280,720,map,320,.25);
assert(probes.length>1,'native-resolution probe sweep covers large source frames');
assert.strictEqual(probes[0].kind,'probe');
assert(probes[0].sw===320 && probes[0].sh===320,'probe crops preserve square native pixels');
assert(probes.every((tile,index)=>tile.index===index && tile.total===probes.length));
assert(probes.some(tile=>tileContainsSourcePoint(tile,640,20)),
  'sweep includes webcam positions along the top edge');
assert(probes.some(tile=>tileContainsSourcePoint(tile,640,360)),
  'center-first sweep includes the central GoPro position');
assert(probes.some(tile=>tileContainsSourcePoint(tile,1180,700)),
  'overlapping sweep includes far corners');

const tiles = buildLensTiles(1280, 720, map, 320, .25);
assert.strictEqual(tiles.length, FAST_SCHEDULE_SLOTS, 'legacy diagnostic tile fixture stays available but is not production');
assert.deepStrictEqual(tiles.map(tile => tile.kind), ['overview','tile','overview','tile','overview','tile']);
assert.strictEqual(tiles[0].zone, 'overview');
assert.strictEqual(tiles[0].sx, 0);
assert.strictEqual(tiles[0].sw, 1280);
assert.strictEqual(tiles[0].sh, 720);
assert.strictEqual(tiles[1].zone, 'center');
assert(tiles[3].zone === 'left' && tiles[5].zone === 'right');
assert(tiles.slice(1).filter(tile => tile.kind === 'tile').every(tile => tile.sw === 320 && tile.sh === 320));
assert(tiles.every((tile, index) => tile.index === index && tile.total === tiles.length));
assert(tileContainsSourcePoint(tiles[0], 640, 360), 'overview contains the centred GoPro');
assert(tileContainsSourcePoint(tiles[1], 640, 360), 'center detail contains the centred GoPro');
assert(tileContainsSourcePoint(tiles[3], 100, 360), 'left detail covers the left side');
assert(tileContainsSourcePoint(tiles[5], 1180, 360), 'right detail covers the right side');
assert(!tileContainsSourcePoint(tiles[3], 1180, 360));

const zoomed = buildLensTiles(1280, 720, { ...map, sx: 320, sy: 100, sw: 640, sh: 520 }, 320, .25);
assert.strictEqual(zoomed.length, FAST_SCHEDULE_SLOTS);
assert(zoomed.every(tile => tile.sx >= 320 && tile.sy >= 100));
assert.strictEqual(zoomed[0].sw, 640);
assert.strictEqual(zoomed[0].sh, 520);
assert.deepStrictEqual(buildLensTiles(240, 240, { sx: 0, sy: 0, sw: 240, sh: 240 }), []);

/* A glint in a non-central detail tile must still fuse in source-space coordinates. */
const sourceMap = { sx: 0, sy: 0, sw: 1280, sh: 720, dx: 0, dy: 0, dw: 192, dh: 144 };
const tile = { sx: 640, sy: 0, sw: 320, sh: 320 };
const track = { level: 'glint', seen: true, stable: true, x: 97, y: 40, evidence: { A: {} } };
const observation = { epoch: 1, mode: 'cont', zoom: 1, sourceWidth: 1280, sourceHeight: 720,
  at: 1000, crop: tile, boxes: [{ x1: 0, y1: 190, x2: 28, y2: 245, score: .65, matchedGlint: true }] };
assert(confirmsGlint(track, sourceMap, observation, 1250, 1, 'cont', 1, 1280, 720));
assert(!confirmsGlint(track, sourceMap, {...observation,
  boxes: [{ ...observation.boxes[0], matchedGlint: false }]}, 1250, 1, 'cont', 1, 1280, 720));
console.log('lens tiling: six-slot overview/detail alternation, centre/side coverage and source coordinates passed');
