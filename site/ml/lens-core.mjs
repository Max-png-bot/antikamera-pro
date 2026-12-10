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
  const overview = (snapshot.candidates || []).filter(c=>c && c.evidence && c.evidence.A && Number.isFinite(c.x) && Number.isFinite(c.y)).map(c=>({
    x:m.sx+(c.x-m.dx+0.5)*m.sw/m.dw-crop.sx,
    y:m.sy+(c.y-m.dy+0.5)*m.sh/m.dh-crop.sy
  }));
  const native = (snapshot.nativeMicro || []).filter(p=>p && Number.isFinite(p.x) && Number.isFinite(p.y))
    .map(p=>({x:p.x-crop.sx,y:p.y-crop.sy}));
  return overview.concat(native).filter(p=>p.x>=0 && p.x<320 && p.y>=0 && p.y<320);
}
export function filterLensBoxes(boxes, glints) {
  return boxes.map(b=>({...b, matchedGlint:(glints || []).some(p=>
    p.x>=b.x1-12 && p.x<=b.x2+12 && p.y>=b.y1-12 && p.y<=b.y2+12)}))
    .filter(b=>b.score>=0.30 && b.matchedGlint);
}

// Raw score in the centre, diagnostic only, independent of NMS and glint gate.
export function centralPeak(data, shape) {
  if (!shape || shape.length !== 3 || shape[0] !== 1 || shape[1] !== 5 || data.length !== shape[2]*5) throw new Error('Unexpected model output shape');
  const n=shape[2]; let best=0;
  for(let i=0;i<n;i++) if (Number.isFinite(data[i]) && Number.isFinite(data[n+i]) && Number.isFinite(data[4*n+i]) &&
    Math.abs(data[i]-160)<=32 && Math.abs(data[n+i]-160)<=32) best=Math.max(best,data[4*n+i]);
  return Math.max(0,Math.min(1,best));
}
