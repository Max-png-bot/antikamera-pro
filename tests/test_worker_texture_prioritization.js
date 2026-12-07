#!/usr/bin/env node
'use strict';
/* Tracker-only candidate gates: 8 px maximum side, robust local contrast, and
   full suppression of qualifying >3-glint texture clusters. */
const fs = require('fs');
const path = require('path');
const html = fs.readFileSync(path.join(__dirname, '..', 'site/index.html'), 'utf8');
let pass = 0, fail = 0;
const check = (name, condition, detail = '') => {
  if (condition) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (detail ? ' — ' + detail : '')); }
};
const start = html.indexOf('  function medianValue(values) {');
const end = html.indexOf('\n  function finishFrame(', start);
if (start < 0 || end < 0) throw new Error('Could not extract tracker candidate helpers');
const helpers = new Function('PROC_W', 'PROC_H', 'MAX_TRACKER_CANDIDATE_SIDE', 'LOCAL_CONTRAST_MIN_Z',
  html.slice(start, end) + '\nreturn { measureLocalContrast, textureClusterFlags, prioritizeTrackerBlobs, filterTrackerCandidates };')
  (192, 144, 8, 3);
const makeBlob = (cx, cy, extra = {}) => ({ cx, cy, w: 2, h: 2, area: 4, pk: 240, mean: 230, ...extra });

const texture = Array.from({ length: 8 }, (_, i) => makeBlob(24 + i * 4, 40));
const flags = helpers.textureClusterFlags(texture);
check('four or more similar glints within a 50 px radius qualifies the entire cluster',
  flags.every(Boolean));
const textureOnly = helpers.prioritizeTrackerBlobs(texture, true);
check('all members of a qualifying cluster are excluded; none are retained as representatives',
  textureOnly.length === 0, 'kept=' + textureOnly.length);
const textureStats = {};
helpers.prioritizeTrackerBlobs(texture, true, textureStats);
check('diagnostics report complete cluster suppression, not priority demotion',
  textureStats.clusterCandidates === 8 && textureStats.clusterSuppressed === 8 &&
    textureStats.clusterKept === 0 && textureStats.tracked === 0 && textureStats.skipped === 8);
check('the texture-cluster guard stays opt-in by default for a sub-storm group',
  helpers.prioritizeTrackerBlobs(texture) === texture && helpers.prioritizeTrackerBlobs(texture, false) === texture);

const exactlyThree = Array.from({ length: 3 }, (_, i) => makeBlob(24 + i * 4, 40));
check('three similar points do not qualify as more than three',
  helpers.prioritizeTrackerBlobs(exactlyThree, true) === exactlyThree);
const overlappingClusters = [
  makeBlob(50, 50), makeBlob(10, 50), makeBlob(50, 10), makeBlob(90, 50),
  makeBlob(135, 50), makeBlob(90, 95), makeBlob(90, 5)
];
check('overlapping qualifying neighborhoods are both fully suppressed even when they share a previously flagged point',
  helpers.textureClusterFlags(overlappingClusters).every(Boolean));
const fourAtRadius = [makeBlob(20, 40), makeBlob(30, 40), makeBlob(40, 40), makeBlob(70, 40)];
check('the 50 px Euclidean radius boundary is inclusive',
  helpers.textureClusterFlags(fourAtRadius).every(Boolean));
const spread = [makeBlob(20, 40), makeBlob(60, 40), makeBlob(100, 40), makeBlob(141, 40)];
check('a spread-out set with no 50 px neighborhood containing four similar glints is retained',
  helpers.prioritizeTrackerBlobs(spread, true) === spread);
const dissimilar = [
  makeBlob(24, 40), makeBlob(28, 40), makeBlob(32, 40), makeBlob(36, 40, { pk: 180 })
];
check('nearby but dissimilar brightness points do not trigger cluster suppression',
  helpers.prioritizeTrackerBlobs(dissimilar, true) === dissimilar);

const isolated = makeBlob(165, 112, { pk: 252 });
const mixed = [...texture.slice(0, 4), isolated];
const mixedSelected = helpers.prioritizeTrackerBlobs(mixed, true);
check('an isolated candidate survives while every member of the separate dense cluster is removed',
  mixedSelected.length === 1 && mixedSelected[0] === isolated);
const storm = [
  ...Array.from({ length: 30 }, (_, i) => makeBlob(20 + (i % 6) * 5, 30 + Math.floor(i / 6) * 4)),
  makeBlob(170, 110, { pk: 252, hisat: 1, contr: 4 })
];
const stormSelected = helpers.prioritizeTrackerBlobs(storm, true);
check('a blob storm keeps the existing top-12 cap but suppresses the entire qualifying texture patch',
  stormSelected.length === 1 && stormSelected[0] === storm[30], 'kept=' + stormSelected.length);

function grayImage(fill, noisy = false) {
  const data = new Uint8ClampedArray(192 * 144 * 4);
  for (let y = 0; y < 144; y++) for (let x = 0; x < 192; x++) {
    const value = noisy ? (Math.floor(x / 2) + Math.floor(y / 2)) % 2 ? fill - 20 : fill + 20 : fill;
    const p = (y * 192 + x) * 4;
    data[p] = data[p + 1] = data[p + 2] = value; data[p + 3] = 255;
  }
  return { data };
}
function paintBox(img, cx, cy, width, height, value) {
  const x0 = Math.floor(cx - (width - 1) / 2), y0 = Math.floor(cy - (height - 1) / 2);
  for (let y = y0; y < y0 + height; y++) for (let x = x0; x < x0 + width; x++) {
    const p = (y * 192 + x) * 4;
    img.data[p] = img.data[p + 1] = img.data[p + 2] = value;
  }
}
const lowNoise = grayImage(40);
const lowLevelBlob = makeBlob(50, 50, { w: 3, h: 3, area: 9 });
paintBox(lowNoise, 50, 50, 3, 3, 55);
const lowNoiseContrast = helpers.measureLocalContrast(lowNoise, lowLevelBlob);
const highNoise = grayImage(40, true);
paintBox(highNoise, 50, 50, 3, 3, 55);
const highNoiseContrast = helpers.measureLocalContrast(highNoise, lowLevelBlob);
check('local contrast is center-versus-ring and accepts a low absolute luma when it is above local noise',
  lowNoiseContrast.valid && lowNoiseContrast.centerMedian < 60 && lowNoiseContrast.contrast > 10 &&
    lowNoiseContrast.contrastZ >= 3);
check('the same center-to-ring contrast is rejected when surrounding noise is higher',
  highNoiseContrast.valid && highNoiseContrast.noiseSigma > lowNoiseContrast.noiseSigma &&
    highNoiseContrast.contrastZ < 3);
const flat = grayImage(240);
const flatContrast = helpers.measureLocalContrast(flat, makeBlob(50, 50));
check('a globally bright but locally flat patch has no relative-contrast evidence',
  flatContrast.valid && flatContrast.contrastZ === 0);

const candidateImage = grayImage(100);
const sizeEight = makeBlob(48, 50, { w: 8, h: 8, area: 64 });
const sizeNine = makeBlob(90, 50, { w: 8.01, h: 2, area: 16 });
const lowLocalContrast = makeBlob(130, 50, { w: 2, h: 2, area: 4 });
paintBox(candidateImage, 48, 50, 8, 8, 160);
const candidateStats = {};
const trackerCandidates = helpers.filterTrackerCandidates(
  [sizeEight, sizeNine, lowLocalContrast], candidateImage, undefined, candidateStats);
check('default size and 3σ contrast gates still filter tracker input while the opt-in texture guard is off',
  trackerCandidates.length === 1 && trackerCandidates[0] === sizeEight &&
    candidateStats.sizeRejected === 1 && candidateStats.contrastRejected === 1 &&
    candidateStats.contrastAccepted === 1 && candidateStats.requested === false);
check('the local-contrast score is carried with the accepted candidate for classifier use',
  sizeEight.localContrastValid === true && sizeEight.localContrastZ >= 3 &&
    sizeEight.localNoiseSigma >= 1);

const finishAt = html.indexOf('  function finishFrame(');
const finishEnd = html.indexOf('\n  function processingMap(', finishAt);
const finishSource = html.slice(finishAt, finishEnd);
check('candidate gates feed only tracker input; scan analysis still receives the full detector list',
  finishSource.includes('filterTrackerCandidates(blobs, img, textureGuardEnabled, texturePriority)') &&
    finishSource.includes('updateTracker(tblobs, phaseOn') && finishSource.includes('scanStep(blobs, phaseOn'));
check('the texture opt-in remains separate and the heuristic does not produce a global camera-absence verdict',
  finishSource.includes('workerPilot.textureGuardEnabled') &&
    !finishSource.includes('tracker.clear') && !finishSource.includes('camera absent') &&
    finishSource.includes('clusterSuppressed'));

console.log('\n' + (fail ? '❌' : '✅') + ' итог: ' + pass + ' ок, ' + fail + ' провалено');
process.exit(fail ? 1 : 0);
