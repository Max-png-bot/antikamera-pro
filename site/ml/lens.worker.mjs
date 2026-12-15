import * as ort from './vendor/ort.all.min.mjs';
import './lens-fusion.js';
import {decodeLensOutput, rgbaToCHW, opticalGlints, centralPeak, sourceBox,
  isEligibleCropReviewGlint} from './lens-core.mjs';
const {cropTargetPolicy}=globalThis.AKPLensFusion || {};
// WASM SIMD is selected by the runtime build automatically. Multi-threaded
// WASM is only safe when the page is cross-origin isolated; otherwise keep the
// single-thread path (the app currently does not set COOP/COEP headers).
const canUseWasmThreads = globalThis.crossOriginIsolated === true &&
  typeof SharedArrayBuffer !== 'undefined';
const hardwareThreads = Number(globalThis.navigator?.hardwareConcurrency) || 2;
ort.env.wasm.simd = true;
ort.env.wasm.numThreads = canUseWasmThreads ? Math.max(1, Math.min(4, hardwareThreads)) : 1;
ort.env.wasm.wasmPaths = new URL('./vendor/', import.meta.url).href;
let session;

function canUseWorkerWebGL() {
  if (typeof OffscreenCanvas === 'undefined') return false;
  try {
    const canvas = new OffscreenCanvas(1, 1);
    const gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
    if (!gl) return false;
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return true;
  } catch { return false; }
}

async function preferredExecutionProviders() {
  const available = new Set(['wasm']);
  try {
    if (globalThis.navigator?.gpu && await globalThis.navigator.gpu.requestAdapter()) {
      available.add('webgpu');
    }
  } catch { /* use the next available backend */ }
  if (canUseWorkerWebGL()) available.add('webgl');
  return ['webgpu', 'webgl', 'wasm'].filter(provider => available.has(provider));
}

async function createSession() {
  const model = new URL('./best.onnx', import.meta.url).href;
  const requested = await preferredExecutionProviders();
  const providers = [requested, ['wasm']].filter((list, i, all) =>
    list.length && all.findIndex(other => other.join(',') === list.join(',')) === i);
  let lastError;
  for (const executionProviders of providers) {
    try {
      return await ort.InferenceSession.create(model, {
        executionProviders, graphOptimizationLevel: 'all'
      });
    } catch (error) {
      lastError = error;
      console.warn(`ONNX Runtime provider fallback (${executionProviders.join(', ')}):`, error);
    }
  }
  throw lastError || new Error('No ONNX Runtime execution provider could initialize.');
}

function pointInBox(point, box, padding = 24) {
  return !!point && !!box && Number.isFinite(Number(point.x)) && Number.isFinite(Number(point.y)) &&
    Number(point.x) >= Number(box.x1) - padding && Number(point.x) <= Number(box.x2) + padding &&
    Number(point.y) >= Number(box.y1) - padding && Number(point.y) <= Number(box.y2) + padding;
}

function syntheticCropBox(point, crop) {
  if (!point || !crop) return null;
  const half = 20;
  const x1 = Math.max(0, Math.min(320, Number(point.x) - half));
  const y1 = Math.max(0, Math.min(320, Number(point.y) - half));
  const x2 = Math.max(0, Math.min(320, Number(point.x) + half));
  const y2 = Math.max(0, Math.min(320, Number(point.y) + half));
  const box = {x1, y1, x2, y2, score:0, opticalOnly:true,
    matchedGlint:true, opticalGlintCenter:true};
  return {...box, sourceBox:sourceBox(box, crop),
    opticalReviewEligible:true,
    policy:cropTargetPolicy({mlScore:0, opticalGlintCenter:true, opticalReviewEligible:true})};
}

self.onmessage = async ({data}) => {
  try {
    if (data.type === 'INIT') {
      session = await createSession();
      self.postMessage({type:'READY'});
    } else if (data.type === 'FRAME' && session) {
      const rgba = new Uint8Array(data.pixels);
      const input = rgbaToCHW(rgba);
      const start = performance.now();
      const outputs = await session.run({[session.inputNames[0]]:new ort.Tensor('float32', input, [1,3,320,320])});
      const inferenceMs = performance.now()-start;
      const output = outputs[session.outputNames[0]];
      const glints=opticalGlints(data.optical, data.crop);
      const boxes=decodeLensOutput(output.data, output.dims, 0.30).map(b=>({...b,
        matchedGlint:glints.some(p=>pointInBox(p,b,12))}));
      const sourceBoxes=boxes.map(b=>sourceBox(b,data.crop));
      const cropBoxes=boxes.map((box,index)=>{
        const source=sourceBoxes[index];
        const roiConfirmed=!!(data.roiMetrics || []).find(roi => roi && roi.roiConfirmed === true &&
          source && Math.hypot(Number(roi.sourceX)-((source.x1+source.x2)/2),
            Number(roi.sourceY)-((source.y1+source.y2)/2)) <= 80);
        const opticalGlintCenter=glints.some(point => pointInBox(point,box,24));
        const opticalReviewEligible=glints.some(point => pointInBox(point,box,24) &&
          isEligibleCropReviewGlint(point,data.crop,data.roiMetrics));
        return {...box, sourceBox:source, roiConfirmed, opticalGlintCenter, opticalReviewEligible,
          policy:cropTargetPolicy({mlScore:box.score, opticalGlintCenter, opticalReviewEligible})};
      });
      const reviewGlints=glints.filter(point=>isEligibleCropReviewGlint(point,data.crop,data.roiMetrics));
      const cropQualifies=data.crop && data.crop.nativeCrop === true && reviewGlints.length > 0;
      if (cropQualifies && !cropBoxes.some(box => box.opticalReviewEligible === true)) {
        const synthetic=syntheticCropBox(reviewGlints[0] || {x:160,y:160}, data.crop);
        if (synthetic) {
          cropBoxes.push(synthetic);
          sourceBoxes.push(synthetic.sourceBox);
        }
      }
      self.postMessage({type:'RESULT', id:data.id, inferenceMs, boxes, cropBoxes, sourceBoxes, glintCount:glints.length,
        centralPeak:centralPeak(output.data,output.dims)});
    }
  } catch (error) { self.postMessage({type:'ERROR', id:data.id, error:String(error && error.message || error).slice(0,200)}); }
};
