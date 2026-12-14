import * as ort from './vendor/ort.wasm.min.mjs';
import {decodeLensOutput, rgbaToCHW, opticalGlints, centralPeak, sourceBox,
  centralCropOverexposure, cropDarkPupilAroundGlint, cropTargetPolicy} from './lens-core.mjs';
// One thread: no SharedArrayBuffer / cross-origin isolation requirement.
ort.env.wasm.numThreads = 1;
ort.env.wasm.wasmPaths = new URL('./vendor/', import.meta.url).href;
let session;

function pointInBox(point, box, padding = 24) {
  return !!point && !!box && Number.isFinite(Number(point.x)) && Number.isFinite(Number(point.y)) &&
    Number(point.x) >= Number(box.x1) - padding && Number(point.x) <= Number(box.x2) + padding &&
    Number(point.y) >= Number(box.y1) - padding && Number(point.y) <= Number(box.y2) + padding;
}

function cropPointFromTarget(target, crop) {
  if (!target || !crop || !['sourceX','sourceY'].every(k => Number.isFinite(Number(target[k]))) ||
      !['sx','sy','sw','sh'].every(k => Number.isFinite(Number(crop[k]))) ||
      !(Number(crop.sw) > 0) || !(Number(crop.sh) > 0)) return null;
  return {x:(Number(target.sourceX) - Number(crop.sx)) * 320 / Number(crop.sw),
    y:(Number(target.sourceY) - Number(crop.sy)) * 320 / Number(crop.sh)};
}

function syntheticCropBox(point, crop, flags) {
  if (!point || !crop) return null;
  const half = 20;
  const x1 = Math.max(0, Math.min(320, Number(point.x) - half));
  const y1 = Math.max(0, Math.min(320, Number(point.y) - half));
  const x2 = Math.max(0, Math.min(320, Number(point.x) + half));
  const y2 = Math.max(0, Math.min(320, Number(point.y) + half));
  const box = {x1, y1, x2, y2, score:0, opticalOnly:true,
    matchedGlint:true, opticalGlintCenter:true, darkPupilGlint:flags.darkPupilGlint === true,
    darkPupilEvidence:flags.darkPupilEvidence || null, angularPulse:flags.angularPulse === true};
  return {...box, sourceBox:sourceBox(box, crop),
    policy:cropTargetPolicy({mlScore:0, opticalGlintCenter:true,
      darkPupilGlint:flags.darkPupilGlint === true, angularPulse:flags.angularPulse === true,
      staticUnconfirmed:false, overexposedCenter:flags.overexposedCenter === true})};
}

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
        matchedGlint:glints.some(p=>pointInBox(p,b,12))}));
      const sourceBoxes=boxes.map(b=>sourceBox(b,data.crop));
      const angularPulse=!!(data.optical && (data.optical.angularPulse === true ||
        data.optical.cropTarget && data.optical.cropTarget.isAngularPulse === true));
      const targetPoint=cropPointFromTarget(data.optical && data.optical.cropTarget, data.crop);
      const angularPoint=targetPoint || (angularPulse ? {x:160,y:160} : null);
      const darkPupilPoints=data.crop && data.crop.nativeCrop === true
        ? glints.map(point => ({point,evidence:cropDarkPupilAroundGlint(rgba,data.crop,point)}))
          .filter(item => item.evidence.darkPupil === true) : [];
      const cropBoxes=boxes.map((box,index)=>{
        const source=sourceBoxes[index];
        const roiConfirmed=!!(data.roiMetrics || []).find(roi => roi && roi.roiConfirmed === true &&
          source && Math.hypot(Number(roi.sourceX)-((source.x1+source.x2)/2),
            Number(roi.sourceY)-((source.y1+source.y2)/2)) <= 80);
        const opticalGlintCenter=glints.some(point =>
          Math.hypot(Number(point.x)-160,Number(point.y)-160) <= 64 && pointInBox(point,box,24));
        const darkPupil=darkPupilPoints.find(item => pointInBox(item.point,box,24));
        const angularForBox=angularPulse && (!angularPoint || pointInBox(angularPoint,box,24));
        const darkPupilGlint=!!darkPupil;
        const overexposedCenter=centralExposure.overexposed === true;
        const staticUnconfirmed=!darkPupilGlint && !angularForBox;
        return {...box, sourceBox:source, roiConfirmed, opticalGlintCenter,
          darkPupilGlint, darkPupilEvidence:darkPupil ? darkPupil.evidence : null,
          angularPulse:angularForBox, overexposedCenter, centralHotFraction:centralExposure.fraction,
          centralHotThreshold:centralExposure.lumaThreshold,
          centralHotFractionThreshold:centralExposure.fractionThreshold,
          policy:cropTargetPolicy({mlScore:box.score,roiConfirmed,angularPulse:angularForBox,
            opticalGlintCenter,darkPupilGlint,staticUnconfirmed,overexposedCenter})};
      });
      const cropQualifies=data.crop && data.crop.nativeCrop === true && !centralExposure.overexposed &&
        (darkPupilPoints.length > 0 || angularPulse);
      if (cropQualifies && !cropBoxes.some(box => box.policy && box.policy.level === 'red')) {
        const darkPoint=darkPupilPoints[0] && darkPupilPoints[0].point;
        const synthetic=syntheticCropBox(darkPoint || angularPoint || {x:160,y:160}, data.crop, {
          darkPupilGlint:!!darkPoint,
          darkPupilEvidence:darkPupilPoints[0] && darkPupilPoints[0].evidence,
          angularPulse,
          overexposedCenter:centralExposure.overexposed
        });
        if (synthetic) {
          cropBoxes.push(synthetic);
          sourceBoxes.push(synthetic.sourceBox);
        }
      }
      self.postMessage({type:'RESULT', id:data.id, inferenceMs, boxes, cropBoxes, sourceBoxes, glintCount:glints.length,
        centralExposure, centralPeak:centralPeak(output.data,output.dims)});
    }
  } catch (error) { self.postMessage({type:'ERROR', id:data.id, error:String(error && error.message || error).slice(0,200)}); }
};
