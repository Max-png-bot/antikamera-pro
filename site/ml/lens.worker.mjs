import * as ort from './vendor/ort.wasm.min.mjs';
import {decodeLensOutput, rgbaToCHW} from './lens-core.mjs';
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
      self.postMessage({type:'RESULT', id:data.id, inferenceMs, boxes:decodeLensOutput(output.data, output.dims)});
    }
  } catch (error) { self.postMessage({type:'ERROR', id:data.id, error:String(error && error.message || error).slice(0,200)}); }
};
