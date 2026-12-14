import * as ort from './vendor/ort.wasm.min.mjs';
import {decodeLensOutput, rgbaToCHW, opticalGlints, centralPeak, sourceBox,
  centralCropOverexposure, cropTargetPolicy} from './lens-core.mjs';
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
      const rgba = new Uint8Array(data.pixels);
      const input = rgbaToCHW(rgba);
      const centralExposure = data.crop && data.crop.nativeCrop === true
        ? centralCropOverexposure(rgba, data.crop) : {hotPixels:0,totalPixels:0,fraction:0,overexposed:false};
      const start = performance.now();
      const outputs = await session.run({[session.inputNames[0]]:new ort.Tensor('float32', input, [1,3,320,320])});
      const inferenceMs = performance.now()-start;
      const output = outputs[session.outputNames[0]];
      const glints=opticalGlints(data.optical, data.crop);
      const boxes=decodeLensOutput(output.data, output.dims, 0.30).map(b=>({...b,
        matchedGlint:glints.some(p=>p.x>=b.x1-12 && p.x<=b.x2+12 && p.y>=b.y1-12 && p.y<=b.y2+12)}));
      const sourceBoxes=boxes.map(b=>sourceBox(b,data.crop));
      const cropBoxes=boxes.map((box,index)=>{
        const source=sourceBoxes[index];
        const roiConfirmed=!!(data.roiMetrics || []).find(roi => roi && roi.roiConfirmed === true &&
          source && Math.hypot(Number(roi.sourceX)-((source.x1+source.x2)/2),
            Number(roi.sourceY)-((source.y1+source.y2)/2)) <= 80);
        const angularPulse=!!(data.optical && (data.optical.angularPulse === true ||
          (data.optical.candidates || []).some(c=>c && c.isAngularPulse === true)));
        const opticalGlintCenter=glints.some(point =>
          Math.hypot(Number(point.x)-160,Number(point.y)-160) <= 64 &&
          Number(point.x) >= Number(box.x1)-24 && Number(point.x) <= Number(box.x2)+24 &&
          Number(point.y) >= Number(box.y1)-24 && Number(point.y) <= Number(box.y2)+24);
        const overexposedCenter=centralExposure.overexposed === true;
        const staticUnconfirmed=Number(box.score) < 0.65 && !opticalGlintCenter && !roiConfirmed && !angularPulse;
        return {...box, sourceBox:source, roiConfirmed, opticalGlintCenter,
          overexposedCenter, centralHotFraction:centralExposure.fraction,
          centralHotThreshold:centralExposure.lumaThreshold,
          centralHotFractionThreshold:centralExposure.fractionThreshold,
          policy:cropTargetPolicy({mlScore:box.score,roiConfirmed,angularPulse,
            opticalGlintCenter,staticUnconfirmed,overexposedCenter})};
      });
      self.postMessage({type:'RESULT', id:data.id, inferenceMs, boxes, cropBoxes, sourceBoxes, glintCount:glints.length,
        centralExposure, centralPeak:centralPeak(output.data,output.dims)});
    }
  } catch (error) { self.postMessage({type:'ERROR', id:data.id, error:String(error && error.message || error).slice(0,200)}); }
};
