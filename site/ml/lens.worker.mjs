import * as ort from './vendor/ort.wasm.min.mjs';
import {decodeLensOutput, rgbaToCHW, opticalGlints, centralPeak, sourceBox} from './lens-core.mjs';
// One thread: no SharedArrayBuffer / cross-origin isolation requirement.
ort.env.wasm.numThreads = 1;
ort.env.wasm.wasmPaths = new URL('./vendor/', import.meta.url).href;
let session;
self.onmessage = async ({data}) => {
  try {
    if (data.type === 'INIT') {
      session = await ort.InferenceSession.create(new URL('./best.onnx', import.meta.url).href, {executionProviders:['wasm']});
      self.postMessage({type:'READY'});
    } else if (data.type === 'FRAME' && session) {
      const input = rgbaToCHW(new Uint8Array(data.pixels));
      const start = performance.now();
      const outputs = await session.run({[session.inputNames[0]]:new ort.Tensor('float32', input, [1,3,320,320])});
      const inferenceMs = performance.now()-start;
      const output = outputs[session.outputNames[0]];
      const glints=opticalGlints(data.optical, data.crop);
      const boxes=decodeLensOutput(output.data, output.dims, 0.30).map(b=>({...b, matchedGlint:glints.some(p=>p.x>=b.x1-12 && p.x<=b.x2+12 && p.y>=b.y1-12 && p.y<=b.y2+12)}));
      self.postMessage({type:'RESULT', id:data.id, inferenceMs, boxes, sourceBoxes:boxes.map(b=>sourceBox(b,data.crop)), glintCount:glints.length, centralPeak:centralPeak(output.data,output.dims)});
    }
  } catch (error) { self.postMessage({type:'ERROR', id:data.id, error:String(error && error.message || error).slice(0,200)}); }
};
