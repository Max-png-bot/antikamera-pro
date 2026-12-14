'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const queue = require('../site/optical-glint-queue.js');
const tiling = require('../site/ml/lens-tiling.js');
const core = require('../site/detector-v2-core.js');
const fusion = require('../site/ml/lens-fusion.js');

(async () => {
  const {cropTargetPolicy, sourceBox, centralCropOverexposure, cropDarkPupilAroundGlint} = await import('../site/ml/lens-core.mjs');

  assert.strictEqual(queue.RADAR_WIDTH, 256);
  assert.strictEqual(queue.RADAR_HEIGHT, 192);
  assert.strictEqual(queue.MAX_AREA, 6);
  assert.strictEqual(queue.MIN_DOG_THRESHOLD, 16);
  assert.strictEqual(queue.DARK_SURROUND_THRESHOLD, 90);
  assert.strictEqual(queue.VERY_DARK_SURROUND_THRESHOLD, 80);
  assert.strictEqual(queue.DARK_MIN_DOG_THRESHOLD, 15);
  assert.strictEqual(queue.VERY_DARK_MIN_DOG_THRESHOLD, 12);
  assert(queue.normalizeCandidate({x:1,y:1,dog:15,surround:40,timestamp:1,area:1,aspectRatio:1}));
  assert(queue.normalizeCandidate({x:1,y:1,dog:12,surround:70,timestamp:1,area:1,aspectRatio:1}));
  assert.strictEqual(queue.normalizeCandidate({x:1,y:1,dog:11,surround:70,timestamp:1,area:1,aspectRatio:1}),null);
  assert.strictEqual(queue.normalizeCandidate({x:1,y:1,dog:15,surround:110,timestamp:1,area:1,aspectRatio:1}),null);
  assert.strictEqual(queue.normalizeCandidate({x:1,y:1,dog:30,surround:40,timestamp:1,area:7,maxArea:123,aspectRatio:1}),null);
  assert.strictEqual(queue.FRESHNESS_MS, 500);
  assert.strictEqual(queue.NMS_RADIUS, 40);

  const glintQueue = queue.createGlintQueue({limit:3});
  glintQueue.enqueue({x:100,y:80,dog:34,timestamp:100,isAngularPulse:false,area:2,aspectRatio:1},100);
  glintQueue.enqueue({x:150,y:80,dog:26,timestamp:110,isAngularPulse:true,area:2,aspectRatio:1},110);
  glintQueue.enqueue({x:103,y:82,dog:40,timestamp:120,isAngularPulse:false,area:2,aspectRatio:1},120);
  const ranked = glintQueue.snapshot(120);
  assert.strictEqual(ranked.length,2, 'nearby radar points are NMS merged');
  assert.strictEqual(ranked[0].x,150, 'angular pulse adds 25 priority points');
  assert.strictEqual(ranked[1].x,103);
  assert.strictEqual(glintQueue.snapshot(621).length,0, 'targets older than 500 ms expire');

  const cropCenter = tiling.buildNativeGlintCrop(1920,1080,.5,.5,128);
  assert.deepStrictEqual({sx:896,sy:476,sw:128,sh:128},
    {sx:cropCenter.sx,sy:cropCenter.sy,sw:cropCenter.sw,sh:cropCenter.sh});
  const cropEdge = tiling.buildNativeGlintCrop(1920,1080,1,1,128);
  assert.deepStrictEqual({sx:1792,sy:952,sw:128,sh:128},
    {sx:cropEdge.sx,sy:cropEdge.sy,sw:cropEdge.sw,sh:cropEdge.sh});
  const tinyCrop = tiling.buildNativeGlintCrop(96,80,0,0,128);
  assert.deepStrictEqual({sx:0,sy:0,sw:96,sh:80},
    {sx:tinyCrop.sx,sy:tinyCrop.sy,sw:tinyCrop.sw,sh:tinyCrop.sh});
  const mappedCropBox = sourceBox({x1:0,y1:0,x2:320,y2:320,score:.45}, cropCenter);
  assert.deepStrictEqual({x1:896,y1:476,x2:1024,y2:604},
    {x1:mappedCropBox.x1,y1:mappedCropBox.y1,x2:mappedCropBox.x2,y2:mappedCropBox.y2});
  const mapped = tiling.mapCropBoxToScreen({x:.25,y:.25,w:.5,h:.5}, {x:.4,y:.2,w:.1,h:.2});
  assert(Math.abs(mapped.x-.425)<1e-9 && Math.abs(mapped.y-.25)<1e-9 &&
    Math.abs(mapped.w-.05)<1e-9 && Math.abs(mapped.h-.1)<1e-9);
  const screenBox = tiling.sourceBoxToScreen({x1:960,y1:480,x2:1088,y2:608},1920,1080,320,240);
  assert(screenBox && Math.abs(screenBox.centerX-174.2222222222)<1e-6 &&
    Math.abs(screenBox.centerY-120.8888888889)<1e-6, 'source crop box uses the preview cover transform');
  assert(fusion.mlBoxTooWide({x1:0,y1:0,x2:120,y2:100},1920,1080,320,240,1) === false,
    'a compact native ML box stays below the ten-percent width cap');
  assert(fusion.mlBoxTooWide({x1:0,y1:0,x2:180,y2:100},1920,1080,320,240,1) === true,
    'a wide native ML box is rejected at zoom one');
  assert(fusion.mlBoxTooWide({x1:0,y1:0,x2:800,y2:100},1920,1080,320,240,4) === true,
    'digital zoom cannot make an overwide household-object box pass after zoom-one normalization');
  assert(fusion.mlBoxTooWide({x1:0,y1:0,x2:120,y2:100},1920,1080,320,240,4) === false,
    'a small pinhole box remains eligible at digital zoom');
  const hotCrop = new Uint8Array(320*320*4);
  for (let i=0;i<320*320;i++) hotCrop[i*4]=hotCrop[i*4+1]=hotCrop[i*4+2]=40;
  for (let y=140;y<181;y++) for (let x=140;x<181;x++) {
    const p=(y*320+x)*4; hotCrop[p]=hotCrop[p+1]=hotCrop[p+2]=200;
  }
  const hotExposure=centralCropOverexposure(hotCrop,cropCenter);
  assert(hotExposure.overexposed && hotExposure.lumaThreshold===190 &&
    hotExposure.fractionThreshold===0.15 && hotExposure.fraction > 0.15,
    'more than 15% of the central native zone above luma 190 is rejected');
  const thresholdCrop = hotCrop.slice();
  for (let y=140;y<181;y++) for (let x=140;x<181;x++) {
    const p=(y*320+x)*4; thresholdCrop[p]=thresholdCrop[p+1]=thresholdCrop[p+2]=190;
  }
  assert(!centralCropOverexposure(thresholdCrop,cropCenter).overexposed,
    'luma 190 itself is not counted because the rule is strictly greater than 190');
  const pinholeCrop = new Uint8Array(320*320*4);
  for (let i=0;i<320*320;i++) pinholeCrop[i*4]=pinholeCrop[i*4+1]=pinholeCrop[i*4+2]=40;
  for (let i=0;i<4;i++) {
    const p=((160 + (i & 1)) * 320 + 160 + (i >> 1))*4;
    pinholeCrop[p]=pinholeCrop[p+1]=pinholeCrop[p+2]=255;
  }
  assert(!centralCropOverexposure(pinholeCrop,cropCenter).overexposed,
    'a 1–4 pixel pupil glint remains below the 15% central exposure fraction');
  const edgeHotCrop = hotCrop.slice();
  for (let y=140;y<181;y++) for (let x=140;x<181;x++) {
    const p=(y*320+x)*4; edgeHotCrop[p]=edgeHotCrop[p+1]=edgeHotCrop[p+2]=40;
  }
  for (let y=0;y<41;y++) for (let x=0;x<41;x++) {
    const p=(y*320+x)*4; edgeHotCrop[p]=edgeHotCrop[p+1]=edgeHotCrop[p+2]=240;
  }
  assert(!centralCropOverexposure(edgeHotCrop,cropCenter).overexposed,
    'bright pixels outside the central crop zone do not trigger the lamp gate');

  const pupilGlintCrop = new Uint8Array(320*320*4);
  for (let i=0;i<320*320;i++) pupilGlintCrop[i*4]=pupilGlintCrop[i*4+1]=pupilGlintCrop[i*4+2]=40;
  for (let y=158;y<163;y++) for (let x=158;x<163;x++) {
    const p=(y*320+x)*4; pupilGlintCrop[p]=pupilGlintCrop[p+1]=pupilGlintCrop[p+2]=220;
  }
  const darkPupil=cropDarkPupilAroundGlint(pupilGlintCrop,cropCenter,{x:160,y:160});
  assert(darkPupil.darkPupil && darkPupil.ringLuma < 85 && darkPupil.centerLuma-darkPupil.ringLuma >= 35,
    'native 3–14 px dark pupil annulus confirms a bright point without ML');
  const lampRingCrop=pupilGlintCrop.slice();
  for (let y=120;y<201;y++) for (let x=120;x<201;x++) {
    const p=(y*320+x)*4; lampRingCrop[p]=lampRingCrop[p+1]=lampRingCrop[p+2]=120;
  }
  assert(!cropDarkPupilAroundGlint(lampRingCrop,cropCenter,{x:160,y:160}).darkPupil,
    'a bright lamp-like annulus cannot satisfy the dark-pupil optical gate');

  assert.strictEqual(cropTargetPolicy({mlScore:0,darkPupilGlint:true}).level,'red');
  assert.strictEqual(cropTargetPolicy({mlScore:0,angularPulse:true}).level,'red');
  assert.strictEqual(cropTargetPolicy({mlScore:.95,opticalGlintCenter:true}).level,'gray');
  assert.strictEqual(cropTargetPolicy({mlScore:.64,opticalGlintCenter:true}).level,'gray');
  assert.strictEqual(cropTargetPolicy({mlScore:.95,opticalGlintCenter:true,overexposedCenter:true}).level,'gray');
  assert.strictEqual(cropTargetPolicy({mlScore:.95,opticalGlintCenter:true,overexposedCenter:true}).lockMs,0);
  assert.strictEqual(cropTargetPolicy({mlScore:.12,roiConfirmed:true}).level,'gray');
  assert.strictEqual(cropTargetPolicy({mlScore:.45,opticalGlintCenter:true,staticUnconfirmed:true}).level,'gray');
  assert.strictEqual(cropTargetPolicy({mlScore:.44,angularPulse:false}).level,'gray');
  assert.strictEqual(cropTargetPolicy({mlScore:0,roiConfirmed:false,angularPulse:false}).show,false);
  assert.strictEqual(fusion.cropTargetPolicy({mlScore:0,darkPupilGlint:true}).level,'red');
  assert.strictEqual(fusion.cropTargetPolicy({mlScore:0,angularPulse:true}).level,'red');
  assert.strictEqual(fusion.cropTargetPolicy({mlScore:.95,opticalGlintCenter:true}).level,'gray');
  assert.strictEqual(fusion.cropTargetPolicy({mlScore:.95,opticalGlintCenter:true,overexposedCenter:true}).level,'gray');
  assert.strictEqual(fusion.cropTargetPolicy({mlScore:.12,roiConfirmed:true}).level,'gray');

  function radarLuma(background = 40) { return new Uint8Array(queue.RADAR_WIDTH * queue.RADAR_HEIGHT).fill(background); }
  function paint(data,x,y,w,h,value) {
    for (let yy=y; yy<y+h; yy++) for (let xx=x; xx<x+w; xx++) data[yy*queue.RADAR_WIDTH+xx]=value;
  }
  const compact = core.detectPointGlintsDoG((() => { const a=radarLuma(); paint(a,127,95,2,2,180); return a; })(),
    queue.RADAR_WIDTH, queue.RADAR_HEIGHT, {normalized:false,minDog:30,maxArea:6});
  assert.strictEqual(compact.length,1, '256×192 radar sees a compact point glint');
  assert(compact[0].dog >= 30 && compact[0].area <= 6);
  const darkLowDog = core.detectPointGlintsDoG((() => { const a=radarLuma(); paint(a,127,95,1,1,200); return a; })(),
    queue.RADAR_WIDTH, queue.RADAR_HEIGHT, {normalized:false,minDog:30,maxArea:6});
  assert(darkLowDog.length === 1 && darkLowDog[0].surround < 90 &&
    darkLowDog[0].dog >= 15 && darkLowDog[0].dog < 30,
    'dark surround admits the 15-point DoG floor');
  const veryDarkLowDog = core.detectPointGlintsDoG((() => { const a=radarLuma(70); paint(a,127,95,1,1,190); return a; })(),
    queue.RADAR_WIDTH, queue.RADAR_HEIGHT, {normalized:false,minDog:30,maxArea:6});
  assert(veryDarkLowDog.length === 1 && veryDarkLowDog[0].surround < 80 &&
    veryDarkLowDog[0].dog >= 12 && veryDarkLowDog[0].dog < 15,
    'very dark surround lowers the 15-point floor by 20%');
  assert.strictEqual(core.detectPointGlintsDoG((() => { const a=radarLuma(); paint(a,125,93,5,5,220); return a; })(),
    queue.RADAR_WIDTH, queue.RADAR_HEIGHT, {normalized:false,minDog:30,maxArea:6}).length,0,
    'broad flat highlight fails the area gate');
  assert.strictEqual(core.detectPointGlintsDoG((() => { const a=radarLuma(); paint(a,127,94,1,3,220); return a; })(),
    queue.RADAR_WIDTH, queue.RADAR_HEIGHT, {normalized:false,minDog:30,maxArea:6}).length,0,
    'elongated reflection fails the aspect gate');
  const zoomedPoint = (() => { const a=radarLuma(); paint(a,125,93,5,5,180); return a; })();
  const zoomedDog = core.detectPointGlintsDoG(zoomedPoint, queue.RADAR_WIDTH, queue.RADAR_HEIGHT,
    {normalized:false,minDog:17,maxArea:49,maxSurround:110});
  assert.strictEqual(zoomedDog.length,0, 'far zoom does not expand the physical area gate beyond six pixels');
  const farPoint = (() => { const a=radarLuma(); paint(a,127,95,2,2,180); return a; })();
  const lightSurface = (() => { const a=new Uint8Array(queue.RADAR_WIDTH*queue.RADAR_HEIGHT).fill(140); paint(a,127,95,2,2,220); return a; })();
  assert.strictEqual(core.detectPointGlintsDoG(lightSurface, queue.RADAR_WIDTH, queue.RADAR_HEIGHT,
    {normalized:false,minDog:17,maxArea:49,maxSurround:110}).length,0,
    'bright fabric/wall background is rejected by the surround-luma gate');

  const rgba = (luma, width, height) => {
    const out = new Uint8ClampedArray(width*height*4);
    for (let i=0;i<luma.length;i++) out[i*4]=out[i*4+1]=out[i*4+2]=luma[i];
    return out;
  };
  const base = rgba(new Uint8Array(192*144).fill(40),192,144);
  const detector = core.createDetector();
  const radar = radarLuma(); paint(radar,127,95,2,2,180);
  const result = detector.processFrame({pixels:base,radarPixels:rgba(radar,queue.RADAR_WIDTH,queue.RADAR_HEIGHT),
    radarWidth:queue.RADAR_WIDTH,radarHeight:queue.RADAR_HEIGHT,mode:'cont',phaseOn:true,frameTimestamp:1000,
    motionMagnitude:0});
  assert(result.diagnostics.radarUsed && result.diagnostics.radarWidth===256 && result.diagnostics.radarHeight===192);
  assert(result.candidates.some(item => item.isDoG === true), 'radar candidate enters the normal optical result');
  const staticResults=[];
  for (let i=1;i<4;i++) staticResults.push(detector.processFrame({pixels:base,
    radarPixels:rgba(radar,queue.RADAR_WIDTH,queue.RADAR_HEIGHT),radarWidth:256,radarHeight:192,
    mode:'cont',phaseOn:true,frameTimestamp:1000+i*100,motionMagnitude:0}));
  assert(staticResults.every(item => !item.tracks.some(track => track.level==='glint')),
    'a static radar glint stays gray without angular impulse');
  const farDetector = core.createDetector();
  const farResult = farDetector.processFrame({pixels:base,
    radarPixels:rgba(farPoint,queue.RADAR_WIDTH,queue.RADAR_HEIGHT),radarWidth:256,radarHeight:192,
    mode:'cont',phaseOn:true,distanceMode:'ceiling',zoom:3.5,frameTimestamp:2000});
  assert(farResult.diagnostics.dogThreshold===17 && farResult.diagnostics.dogDarkThreshold===15 &&
    farResult.diagnostics.dogVeryDarkThreshold===12 && farResult.diagnostics.dogMaxArea===6 &&
    farResult.candidates.some(item => item.isDoG===true),
    'far zoom keeps DoG 17/15/12 tiers without expanding the six-pixel area gate');

  const html=fs.readFileSync(path.join(__dirname,'../site/index.html'),'utf8');
  assert(html.includes('const RADAR_W = 256, RADAR_H = 192'));
  assert(html.includes('createGlintQueue({limit:12, freshnessMs:500, nmsRadius:40})'));
  assert(html.includes('buildNativeGlintCrop'));
  assert(html.includes('sourceBoxToScreen') && html.includes('same 192×144 grid transform as the yellow optical overlay'));
  assert(html.includes('focusTile || tilePlanFor'));
  assert(html.includes("tile.target && tile.target.isAngularPulse"));
  assert(html.includes("crop-unconfirmed-static") && html.includes('focusBoxes.length === 0') &&
    html.includes('if (staticCrop || !redBoxes.length) {') && html.includes('cropRedHold=null'));
  assert(html.includes('mlBoxTooWide') && html.includes('allowedLocalBoxes') && html.includes('opticalSourceBoxes') &&
    html.includes('ml-only-no-optical-glint') && html.includes('crop-box-too-wide') &&
    html.includes('maxArea:Number(evidence.maxArea ?? candidate.maxArea ?? 6)'),
    'wide ML boxes and ML-only frames are filtered before display/fusion while the optical queue keeps area six');
  const workerSource=fs.readFileSync(path.join(__dirname,'../site/ml/lens.worker.mjs'),'utf8');
  assert(workerSource.includes('cropDarkPupilAroundGlint') && workerSource.includes('syntheticCropBox') &&
    workerSource.includes('opticalGlintCenter') && workerSource.includes('centralCropOverexposure') &&
    workerSource.includes('overexposedCenter'));
  assert(workerSource.includes('centralExposure') && workerSource.includes('centralHotFraction') &&
    workerSource.includes('centralHotThreshold') && workerSource.includes('centralHotFractionThreshold'),
    'worker returns the updated central exposure metadata');
  assert(html.includes('clearHeldRedBoxes') && html.includes('crop lock 2,8 s only after RED policy') &&
    html.includes('if (nativeCropPolicyState.static) redBoxHold.reset()') &&
    html.includes('if (!nativeCropPolicyState.static) maybeAlert(state.lastResult)'));
  assert(html.includes("cropPolicyLevel === 'red'"));
  assert(html.includes('Подозрительная точка — поднесите ближе'));
  console.log('optical radar queue, native 128 crop and crop policy regressions passed');
})();
