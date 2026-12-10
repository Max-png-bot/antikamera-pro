'use strict';
const assert = require('assert');
(async () => {
  const {decodeLensOutput, rgbaToCHW} = await import('../site/ml/lens-core.mjs');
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
  console.log('lens core: preprocessing, shape, threshold, clipping and NMS passed');
})().catch(e=>{console.error(e);process.exit(1)});
