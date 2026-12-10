'use strict';
const assert = require('assert');
(async () => {
  const {decodeLensOutput, rgbaToCHW, opticalGlints, filterLensBoxes} = await import('../site/ml/lens-core.mjs');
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
    candidates:[{x:50,y:60,evidence:{A:{}}},{x:70,y:70,evidence:{C:{}}}],nativeMicro:[{x:300,y:400}]};
  const glints=opticalGlints(snap,crop); assert.deepStrictEqual(glints,[{x:50.5,y:60.5},{x:200,y:200}]);
  assert.deepStrictEqual(opticalGlints({...snap,phaseOn:false},crop),[]);
  assert.deepStrictEqual(opticalGlints({...snap,ageMs:151},crop),[]);
  assert.deepStrictEqual(opticalGlints({...snap,latencyMs:151},crop),[]);
  assert.deepStrictEqual(opticalGlints({...snap,currentMap:{...map,sx:101}},crop),[]);
  const testBoxes=[{x1:45,y1:55,x2:55,y2:65,score:.30},{x1:90,y1:90,x2:100,y2:100,score:.44},
    {x1:120,y1:120,x2:130,y2:130,score:.45},{x1:195,y1:195,x2:205,y2:205,score:.29}];
  const accepted=filterLensBoxes(testBoxes,glints); assert.strictEqual(accepted.length,1);
  assert(accepted[0].matchedGlint);
  assert.strictEqual(filterLensBoxes([{x1:10,y1:10,x2:20,y2:20,score:.99}],[]).length,0);
  console.log('lens core: preprocessing, shape, threshold, clipping and NMS passed');
})().catch(e=>{console.error(e);process.exit(1)});
