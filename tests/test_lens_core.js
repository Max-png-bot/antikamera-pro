'use strict';
const assert = require('assert');
(async () => {
  const {decodeLensOutput, rgbaToCHW, opticalGlints, filterLensBoxes, centralPeak,
    isEligibleCropReviewGlint} = await import('../site/ml/lens-core.mjs');
  const n=4, data=new Float32Array(5*n);
  const put=(i,x,y,w,h,s)=>[x,y,w,h,s].forEach((v,c)=>data[c*n+i]=v);
  put(0,100,120,40,20,.9); put(1,101,120,40,20,.8); put(2,319,1,20,20,.5); put(3,200,200,10,10,.2);
  const boxes=decodeLensOutput(data,[1,5,n]);
  assert.strictEqual(boxes.length,2); assert.strictEqual(boxes[0].x1,80); assert.strictEqual(boxes[0].y1,110);
  assert.strictEqual(boxes[1].x2,320); assert.strictEqual(boxes[1].y1,0);
  assert.throws(()=>decodeLensOutput(data,[1,6,n]),/shape/);
  const rgba=new Uint8Array(320*320*4); rgba.set([255,128,0,42]);
  const chw=rgbaToCHW(rgba); assert.strictEqual(chw[0],1); assert(Math.abs(chw[320*320]-128/255)<1e-6); assert.strictEqual(chw[2*320*320],0);
  assert.throws(()=>rgbaToCHW(new Uint8Array(4)),/320/);
  const map={sx:100,sy:200,sw:320,sh:320,dx:0,dy:0,dw:320,dh:320}, crop={sx:100,sy:200};
  const snap={phaseOn:true,ageMs:40,latencyMs:40,map,currentMap:{...map},
    candidates:[{x:50,y:60,ringY:72,angularPulse:true,evidence:{A:{}}},{x:70,y:70,evidence:{C:{}}}],
    tracks:[{x:25,y:35,ringY:145,angularPulse:true,seen:true}],nativeMicro:[{x:300,y:400,meanSurround:65}]};
  const glints=opticalGlints(snap,crop); assert.deepStrictEqual(glints,[
    {x:50.5,y:60.5,meanSurround:72,angularPulse:true},
    {x:25.5,y:35.5,meanSurround:145,angularPulse:true},
    {x:200,y:200,meanSurround:65,angularPulse:false}]);
  const roiCrop={sx:0,sy:0,sw:320,sh:320};
  const lensLikeRoi=[{sourceX:50,sourceY:60,roiConfirmed:true}];
  assert(isEligibleCropReviewGlint({x:50,y:60,meanSurround:89},roiCrop,lensLikeRoi),
    'dark glint plus lens-like native ROI can trigger a low-ML review');
  assert(!isEligibleCropReviewGlint({x:50,y:60,meanSurround:89},roiCrop,[]),
    'dark textured surfaces without lens-like ROI do not trigger a low-ML frame');
  assert(!isEligibleCropReviewGlint({x:50,y:60,meanSurround:90},roiCrop,lensLikeRoi),
    'dark-surround review threshold is exclusive at 90');
  assert(isEligibleCropReviewGlint({x:50,y:60,meanSurround:140,angularPulse:true}),
    'phone-motion angular flash remains an independent review path');
  assert(!isEligibleCropReviewGlint({x:50,y:60,meanSurround:140,angularPulse:false},roiCrop,lensLikeRoi),
    'a bright static glint cannot trigger a low-ML frame');
  assert.deepStrictEqual(opticalGlints({...snap,phaseOn:false},crop),[]);
  assert.deepStrictEqual(opticalGlints({...snap,ageMs:201},crop),[]);
  assert.deepStrictEqual(opticalGlints({...snap,latencyMs:251},crop),[]);
  assert.deepStrictEqual(opticalGlints({...snap,currentMap:{...map,sx:101}},crop),[]);
  const testBoxes=[{x1:45,y1:55,x2:55,y2:65,score:.30},{x1:90,y1:90,x2:100,y2:100,score:.44},
    {x1:120,y1:120,x2:130,y2:130,score:.45},{x1:195,y1:195,x2:205,y2:205,score:.29}];
  const accepted=filterLensBoxes(testBoxes,glints); assert.strictEqual(accepted.length,1);
  assert(accepted[0].matchedGlint);
  assert.strictEqual(filterLensBoxes([{x1:10,y1:10,x2:20,y2:20,score:.99}],[]).length,0);
  const peakData=new Float32Array(10); peakData.set([160,250],0); peakData.set([160,160],2); peakData.set([.12,.98],8);
  assert(Math.abs(centralPeak(peakData,[1,5,2])-.12)<1e-6);
  const {confirmsGlint,sourceBox,aggregateLensResults,cropTargetPolicy,FUSION_CONFIG,evaluateCandidatePolicy,
    TILE_ML_STANDALONE_THRESHOLD,TILE_ML_GLINT_THRESHOLD,TILE_ML_CROP_RED_THRESHOLD,TILE_ML_STABLE_HITS,
    TILE_ML_HOLD_MS,TILE_ML_CONFIRMED_HOLD_MS,tileMlDisplayPolicy,createTileMlStability}=require('../site/ml/lens-fusion.js');
  const source=sourceBox({x1:10,y1:20,x2:30,y2:40,score:.55,matchedGlint:true},{sx:640,sy:0});
  assert.deepStrictEqual(source.x1,650); assert.deepStrictEqual(source.y2,40);
  const overviewSource=sourceBox({x1:80,y1:100,x2:160,y2:180,score:.72},{sx:0,sy:0,sw:1280,sh:720});
  assert.deepStrictEqual(overviewSource.x1,320); assert.deepStrictEqual(overviewSource.y2,405);
  const aggregate=aggregateLensResults([
    {at:1000,tileIndex:1,tileZone:'left',crop:{sx:0,sy:0},boxes:[{x1:120,y1:20,x2:140,y2:40,score:.52}]},
    {at:1150,tileIndex:2,tileZone:'right',crop:{sx:0,sy:0},sourceBoxes:[{x1:122,y1:21,x2:141,y2:41,score:.61}]},
    {at:900,tileIndex:3,tileZone:'right',crop:{sx:0,sy:0},sourceBoxes:[{x1:220,y1:20,x2:230,y2:30,score:.75}]},
    {at:100,tileIndex:4,tileZone:'left',crop:{sx:0,sy:0},sourceBoxes:[{x1:20,y1:20,x2:30,y2:30,score:.99}]}
  ],{now:1200,maxAgeMs:400});
  assert.strictEqual(aggregate.rawCount,3); assert.strictEqual(aggregate.boxes.length,2);
  const multi=aggregate.boxes.find(b=>b.x1<130); assert(multi && multi.multiTile && multi.tileConfirmations===2 && multi.tiles.length===2);
  assert(aggregate.boxes.some(b=>b.x1===220 && !b.multiTile));
  const track={id:1,level:'glint',seen:true,stable:true,x:50,y:60,evidence:{A:{}}};
  const obs={epoch:1,mode:'cont',zoom:1,sourceWidth:640,sourceHeight:480,at:1000,crop,boxes:[{x1:45,y1:55,x2:55,y2:65,score:.53,matchedGlint:true}]};
  const confirm=(t=track,o=obs,now=1250,m=map)=>confirmsGlint(t,m,o,now,1,'cont',1,640,480);
  assert(confirm()); assert(!confirm(track,obs,1301)); assert(!confirm({...track,seen:false}));
  assert(!confirm({...track,evidence:{}})); assert(confirm({...track,evidence:{},softMicroGlint:true})); assert(!confirm({...track,x:300}));
  assert(!confirm(track,{...obs,epoch:2})); assert(!confirm(track,{...obs,zoom:2}));
  assert(!confirm(track,{...obs,boxes:[{...obs.boxes[0],score:.35,matchedGlint:false}]}));
  assert(confirm(track,{...obs,boxes:[{...obs.boxes[0],score:.45}]}));
  assert(!confirm(track,{...obs,boxes:[{...obs.boxes[0],score:.45,matchedGlint:false,roiConfirmed:true}]}),
    'ROI halo without an optical glint does not draw or fuse an ML frame');
  assert(!confirm(track,{...obs,boxes:[{...obs.boxes[0],score:.349}]}));
  assert(!confirm(track,{...obs,boxes:[{...obs.boxes[0],x1:200,y1:200,x2:220,y2:220,score:.70}]}));

  assert.strictEqual(FUSION_CONFIG.DEFAULT_GLINT_THRESHOLD,48);
  assert.strictEqual(FUSION_CONFIG.DARK_SURROUND_MAX_LUMA,90);
  assert.strictEqual(evaluateCandidatePolicy({mlScore:.50,hasOpticalGlint:true}).status,'RED');
  assert.strictEqual(evaluateCandidatePolicy({mlScore:.10,hasOpticalGlint:true,opticalReviewEligible:true}).status,'YELLOW');
  assert.strictEqual(evaluateCandidatePolicy({mlScore:.95,hasOpticalGlint:false}).status,'GRAY');
  assert.strictEqual(TILE_ML_STANDALONE_THRESHOLD,.70);
  assert.strictEqual(TILE_ML_GLINT_THRESHOLD,.45);
  assert.strictEqual(TILE_ML_CROP_RED_THRESHOLD,.42);
  assert.strictEqual(TILE_ML_STABLE_HITS,2);
  assert.strictEqual(TILE_ML_HOLD_MS,400);
  assert.strictEqual(TILE_ML_CONFIRMED_HOLD_MS,180);
  assert.strictEqual(cropTargetPolicy({mlScore:.47,opticalGlintCenter:true}).level,'red');
  assert.strictEqual(cropTargetPolicy({mlScore:.41,opticalGlintCenter:true,opticalReviewEligible:true}).level,'yellow');
  assert.strictEqual(cropTargetPolicy({mlScore:0,opticalGlintCenter:true}).level,'gray');
  assert.strictEqual(cropTargetPolicy({mlScore:.86,opticalGlintCenter:false}).level,'gray');
  assert.strictEqual(cropTargetPolicy({mlScore:.69,opticalGlintCenter:false}).level,'gray');
  assert.strictEqual(cropTargetPolicy({mlScore:.45,opticalGlintCenter:false}).level,'gray');
  assert.strictEqual(cropTargetPolicy({mlScore:.45,opticalGlintCenter:false,roiConfirmed:true,stableHits:1}).level,'gray');
  assert.strictEqual(cropTargetPolicy({mlScore:.45,opticalGlintCenter:false,roiConfirmed:true,stableHits:2}).level,'yellow');
  assert.strictEqual(cropTargetPolicy({mlScore:.95,opticalGlintCenter:false,tooWide:true}).level,'gray');
  assert(!tileMlDisplayPolicy({score:.44,matchedGlint:false,tileMlStableHits:2},{tiled:true}).show);
  assert(!tileMlDisplayPolicy({score:.60,matchedGlint:false,tileMlStableHits:1},{tiled:true}).show);
  assert(!tileMlDisplayPolicy({score:.60,matchedGlint:false,tileMlStableHits:2},{tiled:true}).show);
  assert(!tileMlDisplayPolicy({score:.70,matchedGlint:false,tileMlStableHits:1},{tiled:true}).show,
    'ML-only high confidence does not draw a yellow frame');
  assert(!tileMlDisplayPolicy({score:.699,matchedGlint:false,tileMlStableHits:1},{tiled:true}).show);
  const underCropRed=tileMlDisplayPolicy({score:.77,matchedGlint:true,tileMlStableHits:1},{tiled:true});
  assert(!underCropRed.show,
    'the separate general-tile gate keeps its higher threshold; the .42 threshold is native-crop only');
  assert(tileMlDisplayPolicy({score:.78,matchedGlint:true,tileMlStableHits:1},{tiled:true}).show,
    'a .78 crop score plus a glint confirms RED');
  assert(!tileMlDisplayPolicy({score:.45,matchedGlint:false,roiConfirmed:true,tileMlStableHits:1},{tiled:true}).show,
    'ROI alone cannot draw a frame without an optical glint');
  assert(!tileMlDisplayPolicy({score:.44,matchedGlint:true,tileMlStableHits:2},{tiled:true}).show);
  const blinkReview=tileMlDisplayPolicy({score:.78,matchedGlint:false,tileMlStableHits:1},{tiled:true,requireOptical:true});
  assert(!blinkReview.show,
    'high ML without a glint does not produce a yellow review frame');
  assert(tileMlDisplayPolicy({score:.78,matchedGlint:true,tileMlStableHits:1},{tiled:true,requireOptical:true}).confirmed);
  assert(!tileMlDisplayPolicy({score:.77,matchedGlint:true,tileMlStableHits:1},{tiled:true,requireOptical:true}).show);
  assert(tileMlDisplayPolicy({score:.78,matchedGlint:true,tileMlStableHits:1},{tiled:true,requireOptical:true}).confirmed);
  assert(!tileMlDisplayPolicy({score:.60,matchedGlint:false,tileMlStableHits:2},{tiled:true,requireOptical:true}).show);

  const tileGate=createTileMlStability({gapMs:500,holdMs:300,matchRadius:12,glintWindowMs:250});
  tileGate.observe([{x1:100,y1:100,x2:120,y2:120,score:.60,matchedGlint:true}],0,1);
  tileGate.observe([{x1:104,y1:100,x2:124,y2:120,score:.60,matchedGlint:false}],100,2);
  tileGate.observe([{x1:108,y1:100,x2:128,y2:120,score:.60,matchedGlint:false}],200,3);
  const stableTile=tileGate.active(200);
  assert.strictEqual(stableTile.length,1);
  assert.strictEqual(stableTile[0].tileMlStableHits,3);
  assert(!tileMlDisplayPolicy(stableTile[0],{tiled:true}).show,
    'low-ML general-tile concurrence does not bypass native crop context rules');
  assert.strictEqual(tileGate.active(250).length,1);
  assert.strictEqual(tileGate.active(251).length,0);
  tileGate.observe([{x1:100,y1:100,x2:120,y2:120,score:.70}],1000,1);
  assert.strictEqual(tileGate.active(1000).length,0,'a gap restarts stability instead of reviving an old candidate');
  const opticalGate=createTileMlStability({holdMs:1500});
  opticalGate.observe([{x1:100,y1:100,x2:120,y2:120,score:.45,matchedGlint:true}],0,1);
  const opticalTile=opticalGate.active(0);
  const lowOpticalReview = tileMlDisplayPolicy(opticalTile[0],{tiled:true,requireOptical:true});
  assert(opticalTile.length===1 && opticalTile[0].tileMlOpticalFusion &&
    !lowOpticalReview.show,
    'low-ML general tiles without crop-context qualification stay hidden');
  assert.strictEqual(opticalGate.active(TILE_ML_CONFIRMED_HOLD_MS).length,1);
  assert.strictEqual(opticalGate.active(TILE_ML_CONFIRMED_HOLD_MS + 1).length,0,
    'confirmed optical/ROI evidence expires on the short 100–200 ms path, not a 1500 ms hold');
  const roiGate=createTileMlStability({minScore:.15,holdMs:400,confirmedHoldMs:TILE_ML_CONFIRMED_HOLD_MS});
  roiGate.observe([{x1:100,y1:100,x2:120,y2:120,score:.20,roiConfirmed:true}],0,1);
  assert.strictEqual(roiGate.active(0).length,0,'one ROI hit is not enough for a review mark');
  roiGate.observe([{x1:102,y1:100,x2:122,y2:120,score:.20,roiConfirmed:true}],100,2);
  const roiReview=roiGate.active(100);
  assert.strictEqual(roiReview.length,1,'two stable native-ROI hits can raise a yellow review candidate');
  const roiPolicy=tileMlDisplayPolicy(roiReview[0],{tiled:true});
  assert(roiPolicy.show && !roiPolicy.confirmed && roiPolicy.level==='review',
    'ROI-only evidence is review/yellow, never a red camera confirmation');
  assert.strictEqual(roiGate.active(1301).length,0,'ROI review expires rather than sticking on a surface');
  const fastGate=createTileMlStability({holdMs:400});
  fastGate.observe([{x1:100,y1:100,x2:120,y2:120,score:.72}],0,1);
  const fastTile=fastGate.active(0);
  assert.strictEqual(fastTile.length,0,'high-confidence ML-only tile is not visible without a glint');

  console.log('lens core: preprocessing, shape, fast tile thresholds and source scaling passed');
})().catch(e=>{console.error(e);process.exit(1)});
