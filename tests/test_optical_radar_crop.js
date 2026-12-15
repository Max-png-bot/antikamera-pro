'use strict';
const assert = require('assert');
const fs = require('fs');
const fusion = require('../site/ml/lens-fusion.js');
const tiling = require('../site/ml/lens-tiling.js');
const html = fs.readFileSync(require('path').join(__dirname,'../site/index.html'),'utf8');
const worker = fs.readFileSync(require('path').join(__dirname,'../site/ml/lens.worker.mjs'),'utf8');

// Guard the restored v194 production detector contract while preserving later
// app/business pages and the current cache-busting version independently.
assert.strictEqual(fusion.TILE_ML_STANDALONE_THRESHOLD, 0.72);
assert.strictEqual(fusion.TILE_ML_GLINT_THRESHOLD, 0.45);
assert.strictEqual(fusion.TILE_ML_STABLE_THRESHOLD, 0.60);
assert.strictEqual(fusion.TILE_ML_STABLE_HITS, 2);
assert.strictEqual(fusion.tileMlDisplayPolicy({score:.72,matchedGlint:false,tileMlStableHits:1},{tiled:true}).show, true);
assert.strictEqual(fusion.tileMlDisplayPolicy({score:.60,matchedGlint:false,tileMlStableHits:2},{tiled:true}).show, true);
assert.strictEqual(fusion.tileMlDisplayPolicy({score:.45,matchedGlint:true,tileMlStableHits:1},{tiled:true}).confirmed, true);
assert.strictEqual(typeof tiling.buildSinglePassLensTile, 'function');
assert.strictEqual(typeof tiling.buildLensProbeTiles, 'undefined');
assert(html.includes('const ML_ONLY_THRESHOLD = 0.72;'));
assert(html.includes('const ML_GLINT_THRESHOLD = 0.45;'));
assert(html.includes('const ML_STABLE_THRESHOLD = 0.60;'));
assert(html.includes('id="gThresh" min="120" max="253" value="120"'));
assert(worker.includes('decodeLensOutput(output.data, output.dims, 0.30)'));
assert(!worker.includes('decodeLensOutput(output.data, output.dims, 0.15)'));
assert(html.includes('v213</button>') && html.includes("const APP_BUILD = '213'"));
console.log('v194 lens detector, thresholds, model integration and monotonic cache/version checks passed');
