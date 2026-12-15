'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const queue = require('../site/optical-glint-queue.js');
const tiling = require('../site/ml/lens-tiling.js');
const core = require('../site/detector-v2-core.js');
const fusion = require('../site/ml/lens-fusion.js');

(async () => {
  const {sourceBox} = await import('../site/ml/lens-core.mjs');
  const {cropTargetPolicy}=fusion;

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
  assert(queue.normalizeCandidate({x:1,y:1,dog:30,surround:140,timestamp:1,area:2,aspectRatio:1,
    hasFlashEvidence:true,pulseDelta:45}), 'a compact, fresh ON-OFF flash return can queue on a bright screen');
  assert.strictEqual(queue.normalizeCandidate({x:1,y:1,dog:30,surround:140,timestamp:1,area:2,aspectRatio:1,
    hasFlashEvidence:true,pulseDelta:44}),null, 'weak flash differences cannot bypass the bright-surround gate');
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
    'a compact native ML box stays below the twelve-percent width cap');
  assert(fusion.mlBoxTooWide({x1:0,y1:0,x2:172.8,y2:100},1920,1080,320,240,1) === false,
    'a box exactly at twelve percent is retained');
  assert(fusion.mlBoxTooWide({x1:0,y1:0,x2:173,y2:100},1920,1080,320,240,1) === true,
    'a box above twelve percent is rejected');
  assert(fusion.mlBoxTooWide({x1:0,y1:0,x2:180,y2:100},1920,1080,320,240,1) === true,
    'a wide native ML box is rejected at zoom one');
  assert(fusion.mlBoxTooWide({x1:0,y1:0,x2:800,y2:100},1920,1080,320,240,4) === true,
    'digital zoom cannot make an overwide household-object box pass after zoom-one normalization');
  assert(fusion.mlBoxTooWide({x1:0,y1:0,x2:120,y2:100},1920,1080,320,240,4) === false,
    'a small pinhole box remains eligible at digital zoom');
  assert.strictEqual(cropTargetPolicy({mlScore:.54,opticalGlintCenter:true}).level,'red');
  assert.strictEqual(cropTargetPolicy({mlScore:.47,opticalGlintCenter:true}).level,'red');
  assert.strictEqual(cropTargetPolicy({mlScore:.42,opticalGlintCenter:true}).level,'red');
  assert.strictEqual(cropTargetPolicy({mlScore:.419,opticalGlintCenter:true}).level,'gray');
  assert.strictEqual(cropTargetPolicy({mlScore:0,opticalGlintCenter:true,opticalReviewEligible:true}).level,'yellow');
  assert.strictEqual(cropTargetPolicy({mlScore:0,opticalGlintCenter:true}).level,'gray');
  assert.strictEqual(cropTargetPolicy({mlScore:.70,opticalGlintCenter:false}).level,'gray');
  assert.strictEqual(cropTargetPolicy({mlScore:.86,opticalGlintCenter:false}).level,'gray');
  assert.strictEqual(cropTargetPolicy({mlScore:.45,opticalGlintCenter:false}).level,'gray');
  assert.strictEqual(cropTargetPolicy({mlScore:.95,opticalGlintCenter:true,tooWide:true}).level,'gray');
  assert.strictEqual(cropTargetPolicy({mlScore:.95,opticalGlintCenter:false,tooWide:true}).reason,'crop-box-too-wide');
  assert.strictEqual(cropTargetPolicy({mlScore:.45,roiConfirmed:true}).level,'gray');
  assert.strictEqual(fusion.cropTargetPolicy({mlScore:.47,opticalGlintCenter:true}).level,'red');
  assert.strictEqual(fusion.cropTargetPolicy({mlScore:.41,opticalGlintCenter:true,opticalReviewEligible:true}).level,'yellow');
  assert.strictEqual(fusion.cropTargetPolicy({mlScore:0,opticalGlintCenter:true}).level,'gray');
  assert.strictEqual(fusion.cropTargetPolicy({mlScore:.86,opticalGlintCenter:false}).level,'gray');
  assert.strictEqual(fusion.cropTargetPolicy({mlScore:.69,opticalGlintCenter:false}).level,'gray');
  assert.strictEqual(fusion.cropTargetPolicy({mlScore:.95,opticalGlintCenter:false,tooWide:true}).level,'gray');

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
  assert(html.includes("!['cont','blink'].includes(S.mode)") &&
    html.includes("result.diagnostics.phaseOn===true && result.diagnostics.flashPairFresh===true") &&
    html.includes('Number(a.pulseDelta)>=45') && html.includes('hasFlashEvidence:blinkFlashReady'),
    'fresh blink-mode ON/OFF glints reach native crop queue without relaxing ordinary brightness threshold');
  assert(html.includes('sourceBoxToScreen') && html.includes('same 192×144 grid transform as the yellow optical overlay'));
  assert(html.includes('focusTile || tilePlanFor'));
  assert(!html.includes("tile.target && tile.target.isAngularPulse"));
  assert(html.includes('focusBoxes.length === 0') &&
    html.includes('if (staticCrop || !redBoxes.length) {') && html.includes('cropRedHold=null'));
  assert(html.includes('mlBoxTooWide') && html.includes('allowedLocalBoxes') && html.includes('candidateSourceBoxes') &&
    fusion.cropTargetPolicy({mlScore:.70}).reason === 'crop-below-policy' &&
    fusion.cropTargetPolicy({mlScore:0,opticalGlintCenter:true}).reason === 'crop-below-policy' &&
    html.includes('crop-box-too-wide') &&
    html.includes('maxArea:Number(evidence.maxArea ?? candidate.maxArea ?? 6)'),
    'wide ML boxes are filtered before display while compact ML/optical crop paths remain available');
  const workerSource=fs.readFileSync(path.join(__dirname,'../site/ml/lens.worker.mjs'),'utf8');
  assert(workerSource.includes('syntheticCropBox') && workerSource.includes('opticalGlintCenter') &&
    workerSource.includes('cropTargetPolicy') && workerSource.includes('isEligibleCropReviewGlint') &&
    workerSource.includes('glints.filter(point=>isEligibleCropReviewGlint(point,data.crop,data.roiMetrics))') &&
    workerSource.includes('isEligibleCropReviewGlint(point,data.crop,data.roiMetrics)') &&
    !workerSource.includes('glints.filter(opticalReviewEligible)') &&
    workerSource.includes('opticalReviewEligible') &&
    workerSource.includes("import './lens-fusion.js'") &&
    html.includes('optical:focusOptical,roiMetrics') &&
    !workerSource.includes('centralCropOverexposure'),
    'worker requires dark-surround or angular-pulse optical context for low-ML yellow crop review');
  assert(html.includes('clearHeldRedBoxes') && html.includes('cropRedHold={boxes:redBoxes.map') &&
    html.includes('if (nativeCropPolicyState.static) redBoxHold.reset()') &&
    html.includes('if (!nativeCropPolicyState.static) maybeAlert(state.lastResult)'));
  assert(html.includes("cropPolicyLevel === 'red'"));
  assert(html.includes('Подозрительная точка — поднесите ближе'));
  console.log('optical radar queue, native 128 crop and crop policy regressions passed');
})();
