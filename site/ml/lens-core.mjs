// YOLOv8 single-class output: [1, 5, 2100], xywh in input pixels, class confidence.
export function decodeLensOutput(data, shape, threshold = 0.45, iouThreshold = 0.45) {
  if (!shape || shape.length !== 3 || shape[0] !== 1 || shape[1] !== 5 || data.length !== 5 * shape[2]) throw new Error('Unexpected model output shape');
  const n = shape[2], boxes = [];
  for (let i = 0; i < n; i++) {
    const score = data[4*n+i], x = data[i], y = data[n+i], w = data[2*n+i], h = data[3*n+i];
    if (![score,x,y,w,h].every(Number.isFinite) || score < threshold || w <= 0 || h <= 0) continue;
    const x1 = Math.max(0, Math.min(320, x-w/2)), y1 = Math.max(0, Math.min(320, y-h/2));
    const x2 = Math.max(0, Math.min(320, x+w/2)), y2 = Math.max(0, Math.min(320, y+h/2));
    if (x2 > x1 && y2 > y1) boxes.push({x1,y1,x2,y2,score});
  }
  boxes.sort((a,b) => b.score-a.score);
  const kept = [];
  for (const a of boxes) {
    if (kept.some(b => {
      const intersection = Math.max(0,Math.min(a.x2,b.x2)-Math.max(a.x1,b.x1))*Math.max(0,Math.min(a.y2,b.y2)-Math.max(a.y1,b.y1));
      return intersection / ((a.x2-a.x1)*(a.y2-a.y1)+(b.x2-b.x1)*(b.y2-b.y1)-intersection) > iouThreshold;
    })) continue;
    kept.push(a); if (kept.length >= 50) break;
  }
  return kept;
}
export function rgbaToCHW(rgba) {
  if (!rgba || rgba.length !== 320*320*4) throw new Error('Expected native 320×320 RGBA');
  const n=320*320, out=new Float32Array(n*3);
  for(let i=0;i<n;i++){ out[i]=rgba[i*4]/255; out[n+i]=rgba[i*4+1]/255; out[2*n+i]=rgba[i*4+2]/255; }
  return out;
}

// Optical candidates are sampled immediately before the ML crop. A stale,
// differently mapped, or phase-off observation must never lower the threshold.
export function opticalGlints(snapshot, crop) {
  if (!snapshot || !crop || !snapshot.phaseOn || !Number.isFinite(snapshot.ageMs) ||
      snapshot.ageMs < 0 || snapshot.ageMs > 200 || !Number.isFinite(snapshot.latencyMs) || snapshot.latencyMs < 0 || snapshot.latencyMs > 250 || snapshot.ageMs + snapshot.latencyMs > 300) return [];
  const m=snapshot.map, current=snapshot.currentMap;
  if (!m || !current || !(m.sw>0 && m.sh>0 && m.dw>0 && m.dh>0) ||
      ['sx','sy','sw','sh','dx','dy','dw','dh'].some(k=>!Number.isFinite(m[k]) || Math.abs(m[k]-current[k])>0.01)) return [];
  const cropScaleX = Number(crop.sw) > 0 ? 320 / Number(crop.sw) : 1;
  const cropScaleY = Number(crop.sh) > 0 ? 320 / Number(crop.sh) : 1;
  const overview = (snapshot.candidates || []).filter(c=>c && c.evidence && c.evidence.A && Number.isFinite(c.x) && Number.isFinite(c.y)).map(c=>({
    x:(m.sx+(c.x-m.dx+0.5)*m.sw/m.dw-crop.sx) * cropScaleX,
    y:(m.sy+(c.y-m.dy+0.5)*m.sh/m.dh-crop.sy) * cropScaleY
  }));
  const native = (snapshot.nativeMicro || []).filter(p=>p && Number.isFinite(p.x) && Number.isFinite(p.y))
    .map(p=>({x:(p.x-crop.sx) * cropScaleX,y:(p.y-crop.sy) * cropScaleY}));
  return overview.concat(native).filter(p=>p.x>=0 && p.x<320 && p.y>=0 && p.y<320);
}
export function filterLensBoxes(boxes, glints) {
  return boxes.map(b=>({...b, matchedGlint:(glints || []).some(p=>
    p.x>=b.x1-12 && p.x<=b.x2+12 && p.y>=b.y1-12 && p.y<=b.y2+12)}))
    .filter(b=>b.score>=0.30 && b.matchedGlint);
}

/* Measure the optical point in native-crop units. The worker receives a
   320×320 resize of a native 128×128 crop, so a 3–14 px native annulus is
   converted back before sampling. A bright compact centre over a dark annulus
   is an optical pupil cue and does not depend on the ML score. */
export function cropDarkPupilAroundGlint(rgba, crop = {}, point, width = 320, height = 320) {
  const w=Math.floor(Number(width) || 0), h=Math.floor(Number(height) || 0);
  if (!rgba || w < 1 || h < 1 || rgba.length < w*h*4 || !point ||
      !Number.isFinite(Number(point.x)) || !Number.isFinite(Number(point.y)))
    return {centerLuma:0, ringLuma:255, centerCount:0, ringCount:0,
      darkPupil:false, ringInner:3, ringOuter:14, ringMaxLuma:85, minContrast:35};
  const cropW=Number(crop.sw) > 0 ? Number(crop.sw) : 128;
  const cropH=Number(crop.sh) > 0 ? Number(crop.sh) : 128;
  const scaleX=w/cropW, scaleY=h/cropH;
  const px=Number(point.x), py=Number(point.y);
  const inner=3, outer=14, centerRadius=2;
  let centerPeak=0, centerCount=0, ringSum=0, ringCount=0;
  const x0=Math.max(0,Math.floor(px-outer*scaleX-1)), x1=Math.min(w-1,Math.ceil(px+outer*scaleX+1));
  const y0=Math.max(0,Math.floor(py-outer*scaleY-1)), y1=Math.min(h-1,Math.ceil(py+outer*scaleY+1));
  for (let y=y0; y<=y1; y++) for (let x=x0; x<=x1; x++) {
    const dx=(x-px)/scaleX, dy=(y-py)/scaleY, radius=Math.hypot(dx,dy);
    const p=(y*w+x)*4;
    const luma=0.299*Number(rgba[p] || 0)+0.587*Number(rgba[p+1] || 0)+0.114*Number(rgba[p+2] || 0);
    if (radius <= centerRadius) { centerPeak=Math.max(centerPeak,luma); centerCount++; }
    else if (radius >= inner && radius <= outer) { ringSum+=luma; ringCount++; }
  }
  const centerLuma=centerCount ? centerPeak : 0;
  const ringLuma=ringCount ? ringSum/ringCount : 255;
  return {centerLuma, ringLuma, centerCount, ringCount, ringInner:inner, ringOuter:outer,
    ringMaxLuma:85, minContrast:35,
    darkPupil:ringCount > 0 && centerCount > 0 && ringLuma < 85 && centerLuma-ringLuma >= 35};
}

export function sourceBox(box, crop) {
  if (!box || !crop || !['x1','y1','x2','y2'].every(k=>Number.isFinite(Number(box[k]))) ||
      !['sx','sy'].every(k=>Number.isFinite(Number(crop[k])))) return null;
  const scaleX = Number(crop.sw) > 0 ? Number(crop.sw) / 320 : 1;
  const scaleY = Number(crop.sh) > 0 ? Number(crop.sh) / 320 : 1;
  return {...box, x1:box.x1*scaleX+crop.sx, y1:box.y1*scaleY+crop.sy,
    x2:box.x2*scaleX+crop.sx, y2:box.y2*scaleY+crop.sy};
}

/* The ML input is a 320×320 resize of the native 128×128 focus crop. Count
   overexposure in the equivalent native 32×32 centre, not in the whole crop:
   a ceiling lamp can be bright and round, but a real lens pupil remains mostly
   dark with only a 1–4 px optical return. The thresholds are intentionally
   strict and independent of digital zoom. */
const CENTRAL_HOT_LUMA = 190;
const CENTRAL_HOT_FRACTION = 0.15;
export function centralCropOverexposure(rgba, crop = {}, width = 320, height = 320) {
  const w = Math.floor(Number(width) || 0), h = Math.floor(Number(height) || 0);
  if (!rgba || w < 1 || h < 1 || rgba.length < w * h * 4) return {
    hotPixels:0, totalPixels:0, fraction:0, lumaThreshold:CENTRAL_HOT_LUMA,
    fractionThreshold:CENTRAL_HOT_FRACTION, overexposed:false
  };
  const cropW = Number(crop.sw) > 0 ? Number(crop.sw) : 128;
  const cropH = Number(crop.sh) > 0 ? Number(crop.sh) : 128;
  const regionW = Math.max(1, Math.min(w, Math.round(w * Math.min(1, 32 / cropW))));
  const regionH = Math.max(1, Math.min(h, Math.round(h * Math.min(1, 32 / cropH))));
  const left = Math.floor((w - regionW) / 2), top = Math.floor((h - regionH) / 2);
  let hotPixels = 0, totalPixels = 0;
  for (let y=top; y<top+regionH; y++) for (let x=left; x<left+regionW; x++) {
    const p=(y*w+x)*4;
    const luma=0.299*Number(rgba[p] || 0)+0.587*Number(rgba[p+1] || 0)+0.114*Number(rgba[p+2] || 0);
    if (luma > CENTRAL_HOT_LUMA) hotPixels++;
    totalPixels++;
  }
  const fraction=totalPixels ? hotPixels/totalPixels : 0;
  return {hotPixels,totalPixels,fraction,lumaThreshold:CENTRAL_HOT_LUMA,
    fractionThreshold:CENTRAL_HOT_FRACTION,overexposed:fraction > CENTRAL_HOT_FRACTION};
}

/* Crop-target policy is optical-first. A native ML score is diagnostic only:
   a compact bright point over a dark 3–14 px pupil annulus, or an angular
   impulse from the optical radar, can produce RED even when the macro crop
   model returns 0%. ROI morphology alone and ML-only boxes remain gray. */
export function cropTargetPolicy({mlScore = 0, roiConfirmed = false, angularPulse = false,
  opticalGlintCenter = false, darkPupilGlint = false, staticUnconfirmed = false,
  overexposedCenter = false} = {}) {
  if (overexposedCenter === true)
    return {level:'gray', color:'gray', lockMs:0, show:false, reason:'crop-overexposed-center'};
  if (staticUnconfirmed === true)
    return {level:'gray', color:'gray', lockMs:0, show:false, reason:'crop-unconfirmed-static'};
  if (darkPupilGlint === true)
    return {level:'red', color:'red', lockMs:2800, show:true, reason:'crop-dark-pupil-optical'};
  if (angularPulse === true)
    return {level:'red', color:'red', lockMs:2800, show:true, reason:'crop-angular-pulse'};
  return {level:'gray', color:'gray', lockMs:0, show:false, reason:'crop-unconfirmed-static'};
}

export function iou(a, b) {
  if (!a || !b) return 0;
  const x1=Math.max(a.x1,b.x1), y1=Math.max(a.y1,b.y1);
  const x2=Math.min(a.x2,b.x2), y2=Math.min(a.y2,b.y2);
  const inter=Math.max(0,x2-x1)*Math.max(0,y2-y1);
  const areaA=Math.max(0,a.x2-a.x1)*Math.max(0,a.y2-a.y1);
  const areaB=Math.max(0,b.x2-b.x1)*Math.max(0,b.y2-b.y1);
  return inter / Math.max(1e-9, areaA+areaB-inter);
}

export function dedupeLensResults(results, options = {}) {
  const clusters = [];
  const iouThreshold = Number.isFinite(Number(options.iouThreshold)) ? Number(options.iouThreshold) : 0.35;
  for (const item of (results || []).filter(r => r && r.box && Number.isFinite(Number(r.box.score))).sort((a,b)=>b.box.score-a.box.score)) {
    const hit=clusters.find(c=>iou(c.box,item.box)>=iouThreshold ||
      (item.box.x1<=c.box.x2 && item.box.x2>=c.box.x1 && item.box.y1<=c.box.y2 && item.box.y2>=c.box.y1));
    if (hit) {
      hit.members.push(item); hit.box={...hit.box,
        x1:Math.min(hit.box.x1,item.box.x1), y1:Math.min(hit.box.y1,item.box.y1),
        x2:Math.max(hit.box.x2,item.box.x2), y2:Math.max(hit.box.y2,item.box.y2),
        score:Math.max(hit.box.score,item.box.score)};
    } else clusters.push({box:{...item.box}, members:[item]});
  }
  return clusters.map(c => ({...c.box, confirmations:c.members.length,
    tiles:[...new Set(c.members.map(m=>m.tileIndex).filter(Number.isFinite))],
    zones:[...new Set(c.members.map(m=>m.tileZone).filter(Boolean))],
    latestAt:Math.max(...c.members.map(m=>m.at).filter(Number.isFinite))}));
}

export function fuseLensResults(results, options = {}) {
  const now = Number.isFinite(Number(options.now)) ? Number(options.now) : Infinity;
  const maxAgeMs = Number.isFinite(Number(options.maxAgeMs)) ? Number(options.maxAgeMs) : 1500;
  const iouThreshold = Number.isFinite(Number(options.iouThreshold)) ? Number(options.iouThreshold) : 0.35;
  const eligible = (results || []).filter(r => r && r.box && Number.isFinite(Number(r.at)) &&
    now-r.at >= 0 && now-r.at <= maxAgeMs && Number.isFinite(Number(r.box.score)));
  return dedupeLensResults(eligible, {iouThreshold});
}

// Raw score in the centre, diagnostic only, independent of NMS and glint gate.
export function centralPeak(data, shape) {
  if (!shape || shape.length !== 3 || shape[0] !== 1 || shape[1] !== 5 || data.length !== shape[2]*5) throw new Error('Unexpected model output shape');
  const n=shape[2]; let best=0;
  for(let i=0;i<n;i++) if (Number.isFinite(data[i]) && Number.isFinite(data[n+i]) && Number.isFinite(data[4*n+i]) &&
    Math.abs(data[i]-160)<=32 && Math.abs(data[n+i]-160)<=32) best=Math.max(best,data[4*n+i]);
  return Math.max(0,Math.min(1,best));
}
