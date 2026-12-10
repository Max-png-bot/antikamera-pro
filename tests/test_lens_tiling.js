'use strict';
const assert = require('assert');
const { buildLensTiles, tileContainsSourcePoint } = require('../site/ml/lens-tiling.js');
const { confirmsGlint } = require('../site/ml/lens-fusion.js');

const map = { sx: 0, sy: 0, sw: 1280, sh: 720, dx: 0, dy: 0, dw: 192, dh: 108 };
const tiles = buildLensTiles(1280, 720, map, 320, .25);
assert(tiles.length > 1, 'full frame must use more than one tile');
assert(tiles.some(tile => tile.zone === 'left'));
assert(tiles.some(tile => tile.zone === 'right'));
assert.strictEqual(tiles[0].sx, 0, 'first tile starts at the left edge');
assert(tiles[1].sx > tiles[0].sx, 'second pass starts on the opposite side of the row');
assert(tiles.every(tile => tile.sw === 320 && tile.sh === 320));
assert(tiles.every((tile, index) => tile.index === index && tile.total === tiles.length));
assert(tileContainsSourcePoint(tiles[0], tiles[0].sx + 10, tiles[0].sy + 10));
assert(!tileContainsSourcePoint(tiles[0], 1279, 719));

const zoomed = buildLensTiles(1280, 720, { ...map, sx: 320, sy: 100, sw: 640, sh: 520 }, 320, .25);
assert(zoomed.length >= 2);
assert(zoomed.every(tile => tile.sx >= 320 && tile.sy >= 100));
assert.deepStrictEqual(buildLensTiles(240, 240, { sx: 0, sy: 0, sw: 240, sh: 240 }), []);

/* A glint in a non-central tile must still fuse in source-space coordinates. */
const sourceMap = { sx: 0, sy: 0, sw: 1280, sh: 720, dx: 0, dy: 0, dw: 192, dh: 144 };
const tile = { sx: 640, sy: 0, sw: 320, sh: 320 };
const track = { level: 'glint', seen: true, stable: true, x: 97, y: 40, evidence: { A: {} } };
const observation = { epoch: 1, mode: 'cont', zoom: 1, sourceWidth: 1280, sourceHeight: 720,
  at: 1000, crop: tile, boxes: [{ x1: 0, y1: 190, x2: 28, y2: 245, score: .55, matchedGlint: true }] };
assert(confirmsGlint(track, sourceMap, observation, 1250, 1, 'cont', 1, 1280, 720));
assert(!confirmsGlint(track, sourceMap, {...observation,
  boxes: [{ ...observation.boxes[0], matchedGlint: false }]}, 1250, 1, 'cont', 1, 1280, 720));
console.log('lens tiling: full-frame coverage, left/right alternation and source coordinates passed');
