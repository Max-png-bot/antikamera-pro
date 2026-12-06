
let banners = [], logs = [], beeps = [];
function banner(t) { if (t) banners.push(String(t).slice(0, 60)); }
function addLog(ts, t) { logs.push(String(t).slice(0, 160)); }
function now2() { return '12:00:00'; }
function beep(f) { beeps.push(f); }
function vibrate() {}
function setStats() {}
function trText(t) { return null; }
const $ = (id) => ({ textContent: '', style: {} });
const stage = { getBoundingClientRect: () => ({ width: 570, height: 470 }) };
const overlay = { width: 570, height: 470 };
const dpr = 1;
const window = { devicePixelRatio: 2, addEventListener() {}, __bigSurface: 0 };
const octx = new Proxy({}, { get: (t, k) => (k === 'measureText' ? () => ({ width: 30 }) : () => {}), set: () => true });
const requestAnimationFrame = () => {};
  const PROC_W = 192, PROC_H = 144;
  const SURFACE_SMALL_RATIO = 0.55;
const S = { running: true, demo: false, mode: 'blink', torch: false, torchOK: true,
  graceUntil: 0, threshold: 233, showCand: true, lastProc: 0, nextId: 1,
  gmag: 0, stillMs: 0, lastStillTs: 0, pcf: 0, pcfL: 0, gxs: 0, gys: 0,
  scanOn: false, travel: 0, dispX: 0, dispY: 0, scanT0: 0, scanClean: false,
  pcurArr: [], netMo: 0, pd: 0, pdy: 0,
  stillAck: false, stillChk: 0, rtMs: 0, prvTs: 0, restWarned: false };
const tracker = new Map();
let SCENE = { s: 0, glint: 'none', phase: false, gw: 3, gh: 4, gpk: 240, hi: 0.1, gy: 50, natOnly: false, sector: 20, nsz: 3, surr: '' };
const TEX = new Uint8Array(192 * 144);
(function () {
  let seed = 1234567;
  for (let i = 0; i < 192 * 144; i++) {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    TEX[i] = 12 + (seed % 8);
  }
  for (let y = 60; y < 100; y++) for (let x = 40; x < 120; x++) TEX[y * 192 + x] = 55 + ((x + y) % 5);
})();
function tex(x, y) {
  x = ((Math.round(x) % 192) + 192) % 192;
  y = ((Math.round(y) % 144) + 144) % 144;
  return TEX[y * 192 + x];
}
function makeFrame() {
  const d = new Uint8ClampedArray(192 * 144 * 4);
  for (let y = 0; y < 144; y++) for (let x = 0; x < 192; x++) {
    const i = (y * 192 + x) * 4;
    const v = tex(x + Math.round(SCENE.s), y);
    d[i] = d[i+1] = d[i+2] = v; d[i+3] = 255;
  }
  const wallFixed = SCENE.glint === 'lens' || SCENE.glint === 'chrome';
  const gx = 99 - (wallFixed ? SCENE.s : 0);
  let present = true;
  if (SCENE.glint === 'chrome') present = Math.abs(SCENE.s - 60) < (SCENE.sector || 20);
  if (SCENE.glint === 'glosswall') present = true;
  const val = (SCENE.natOnly && (SCENE.glint === 'lens' || SCENE.glint === 'chrome')) ? 90 : (SCENE.gpk || 240);
  if (SCENE.surr === 'light' && SCENE.glint !== 'none') {  /* v25: светлое окружение (диффузная точка) */
    for (let y = Math.max(0, SCENE.gy - 10); y < Math.min(144, SCENE.gy + 10); y++)
      for (let x = Math.max(0, Math.round(gx) - 10); x < Math.min(192, Math.round(gx) + 10); x++) {
        const i = (y * 192 + x) * 4; d[i] = d[i+1] = d[i+2] = 150;
      }
  }
  if (SCENE.phase && present && SCENE.glint !== 'none' && SCENE.glint !== 'led') {
    const sz = SCENE.glint === 'glosswall' ? 12 : (SCENE.gw || 3);
    for (let dy = 0; dy < sz; dy++) for (let dx = 0; dx < sz; dx++) {
      const i = (SCENE.gy * 192 + Math.round(gx) + dx + dy * 192) * 4;
      d[i] = d[i+1] = d[i+2] = val;
    }
  }
  if (SCENE.glint === 'led') {
    const lx = 150 - SCENE.s;
    for (let dy = 0; dy < 2; dy++) for (let dx = 0; dx < 2; dx++) {
      const i = (90 * 192 + Math.round(lx) + dx + dy * 192) * 4; d[i] = d[i+1] = d[i+2] = 250;
    }
  }
  return d;
}
/* нативный кадр 1280×720: нули + микро-ядро (линза на дистанции) */
function makeNative(W, H) {
  const d = new Uint8ClampedArray(W * H * 4);
  const put = (nx, ny, sz, v) => {
    for (let dy = 0; dy < sz; dy++) for (let dx = 0; dx < sz; dx++) {
      const x = Math.round(nx) + dx, y = Math.round(ny) + dy;
      if (x < 0 || x >= W || y < 0 || y >= H) continue;
      const i = (y * W + x) * 4; d[i] = d[i+1] = d[i+2] = v;
    }
  };
  const wallFixed = SCENE.glint === 'lens' || SCENE.glint === 'chrome';
  if (SCENE.phase && SCENE.glint !== 'none' && SCENE.glint !== 'led') {
    let present = true;
    if (SCENE.glint === 'chrome') present = Math.abs(SCENE.s - 60) < (SCENE.sector || 20);
    if (SCENE.glint === 'glosswall') present = false;  /* глянец не микро-ядро */
    if (present) {
      const gx = (99 - (wallFixed ? SCENE.s : 0)) * W / 192;
      const gy = SCENE.gy * H / 144;
      if (SCENE.surr === 'light') {  /* v25: светлая окрестность в нативном кадре */
        for (let dy = -20; dy < 20; dy += 2) for (let dx = -20; dx < 20; dx += 2)
          put(gx + dx, gy + dy, 2, 150);
      }
      put(gx, gy, SCENE.nsz || 3, 255);
    }
  }
  if (SCENE.glint === 'led') put(150 * W / 192, 90 * H / 144, 2, 255);
  return d;
}
let lastCrop = [0, 0];
const pctx = { drawImage() {}, getImageData() { return { data: makeFrame(), width: 192, height: 144 }; } };
const video = { readyState: 2, videoWidth: 1280, videoHeight: 720 };
const nctxStub = { drawImage() {}, getImageData(x, y, W, H) { return { data: makeNative(W, H), width: W, height: H }; } };
const document = { createElement: () => ({ width: 0, height: 0, getContext: () => nctxStub, style: {} }) };
const hctx = {
  drawImage(src, rx, ry) { lastCrop = [rx, ry]; },
  getImageData() {
    const d = new Uint8ClampedArray(48 * 48 * 4);
    const type = SCENE.glint, on = SCENE.phase;
    const gx = (99 - ((type === 'lens' || type === 'chrome') ? SCENE.s : 0)) * 1280 / 192 - lastCrop[0];
    const gy = SCENE.gy * 720 / 144 - lastCrop[1];
    for (let y = 0; y < 48; y++) for (let x = 0; x < 48; x++) {
      const i = (y * 48 + x) * 4;
      let v = tex(Math.round((lastCrop[0] + x) * 192 / 1280 + SCENE.s), Math.round((lastCrop[1] + y) * 144 / 720));
      if (SCENE.surr === 'light') v = Math.max(v, 150);
      const r = Math.hypot(x - gx, y - gy);
      const present = type === 'chrome' ? Math.abs(SCENE.s - 60) < (SCENE.sector || 20) : true;
      if (on && present && (type === 'lens' || type === 'chrome' || type === 'glosswall' || type === 'whitespeck')) {
        const R = type === 'glosswall' ? 16 : Math.max(3, (SCENE.gw || 3) * 1280 / 192 / 2);  /* нативный масштаб ядра */
        if (r < R) v = (r < R * Math.sqrt(SCENE.hi)) ? 255 : 244;
      }
      d[i] = d[i+1] = d[i+2] = v; d[i+3] = 255;
    }
    return { data: d, width: 48, height: 48 };
  }
};
const dctx = { createLinearGradient: () => ({ addColorStop() {} }), createRadialGradient: () => ({ addColorStop() {} }), fillRect() {}, beginPath() {}, arc() {}, fill() {} };
const demoCanvas = {};
const mask = new Uint8Array(PROC_W * PROC_H);
  const visited = new Uint8Array(PROC_W * PROC_H);
  const stack = new Int32Array(PROC_W * PROC_H);
  function detectBlobs(img) {
    const d = img.data, W = PROC_W, H = PROC_H, th = S.threshold;
    mask.fill(0);
    for (let i = 0, p = 0; i < W * H; i++, p += 4) {
      if (d[p] >= th || d[p + 1] >= th || d[p + 2] >= th) mask[i] = 1;
    }
    visited.fill(0);
    const blobs = [], giants = [], maxA = W * H * 0.02;
    for (let i = 0; i < W * H; i++) {
      if (!mask[i] || visited[i]) continue;
      let sp = 0; stack[sp++] = i; visited[i] = 1;
      let minX = W, maxX = 0, minY = H, maxY = 0, area = 0, sx = 0, sy = 0, sb = 0, pk = 0;
      while (sp > 0) {
        const j = stack[--sp], x = j % W, y = (j / W) | 0;
        const br = Math.max(d[j * 4], d[j * 4 + 1], d[j * 4 + 2]);
        area++; sx += x; sy += y; sb += br; if (br > pk) pk = br;
        if (x < minX) minX = x; if (x > maxX) maxX = x;
        if (y < minY) minY = y; if (y > maxY) maxY = y;
        if (x > 0 && mask[j - 1] && !visited[j - 1]) { visited[j - 1] = 1; stack[sp++] = j - 1; }
        if (x < W - 1 && mask[j + 1] && !visited[j + 1]) { visited[j + 1] = 1; stack[sp++] = j + 1; }
        if (y > 0 && mask[j - W] && !visited[j - W]) { visited[j - W] = 1; stack[sp++] = j - W; }
        if (y < H - 1 && mask[j + W] && !visited[j + W]) { visited[j + W] = 1; stack[sp++] = j + W; }
      }
      if (area > maxA) { giants.push({ minX, maxX, minY, maxY }); continue; }  /* v19: пересвет при близком сканировании */
      if (area < 2 || pk < (area >= 3 ? 236 : 242)) continue;  /* v19: 3+px — pk≥236 (просветные покрытия линз тусклее), 1–2px — ≥242 (шум матрицы) */
      const bw = maxX - minX + 1, bh = maxY - minY + 1;
      const fill = area / (bw * bh), asp = bw / bh;
      if (fill < 0.45 || asp < 0.3 || asp > 3.4) continue;
      blobs.push({ cx: sx / area, cy: sy / area, w: bw, h: bh, mean: sb / area / 3, area, pk });
    }
    /* v19: гигантский блоб (вспышка залила кадр при близком сканировании) —
       внутри ищем насыщенные ядра (≥248) как псевдо-блобы: так находится блик
       линзы, растворённый в пересвете. Большой зеркальный блик (>35% кадра) —
       пропускаем целиком. */
    visited.fill(0);  /* основной цикл уже замаркировал гигантов — сброс для прохода по ядрам */
    for (const g of giants) {
      if ((g.maxX - g.minX + 1) * (g.maxY - g.minY + 1) > W * H * 0.35) continue;
      for (let y = g.minY; y <= g.maxY; y++) for (let x = g.minX; x <= g.maxX; x++) {
        const i0 = y * W + x;
        if (!mask[i0] || visited[i0]) continue;
        if (Math.max(d[i0 * 4], d[i0 * 4 + 1], d[i0 * 4 + 2]) < 248) continue;
        let sp = 0; stack[sp++] = i0; visited[i0] = 1;
        let minX2 = W, maxX2 = 0, minY2 = H, maxY2 = 0, area2 = 0, sx2 = 0, sy2 = 0;
        while (sp > 0) {
          const j = stack[--sp], x2 = j % W, y2 = (j / W) | 0;
          area2++; sx2 += x2; sy2 += y2;
          if (x2 < minX2) minX2 = x2; if (x2 > maxX2) maxX2 = x2;
          if (y2 < minY2) minY2 = y2; if (y2 > maxY2) maxY2 = y2;
          const nbs = [x2 > 0 ? j - 1 : -1, x2 < W - 1 ? j + 1 : -1, y2 > 0 ? j - W : -1, y2 < H - 1 ? j + W : -1];
          for (let k = 0; k < 4; k++) { const j2 = nbs[k];
            if (j2 >= 0 && mask[j2] && !visited[j2] &&
                Math.max(d[j2 * 4], d[j2 * 4 + 1], d[j2 * 4 + 2]) >= 248) { visited[j2] = 1; stack[sp++] = j2; } }
        }
        const bw2 = maxX2 - minX2 + 1, bh2 = maxY2 - minY2 + 1;
        if (area2 < 2 || area2 > 40 || bw2 > 6 || bh2 > 6) continue;
        blobs.push({ cx: sx2 / area2, cy: sy2 / area2, w: bw2, h: bh2, mean: 250, area: area2, pk: 255 });
      }
    }
    return blobs;
  }
  function updateTracker(blobs, phaseOn, now) {
    const R = 11, used = new Set();
    const pairs = [];
    for (const b of blobs) {
      let bestId = null, bd = 1e9;
      for (const [id, t] of tracker) {
        if (used.has(id)) continue;  /* один трек — максимум один блоб на кадр */
        const dd = (t.pcx - b.cx) ** 2 + (t.pcy - b.cy) ** 2;  /* по сырой позиции: EMA отстаёт */
        if (dd < bd) { bd = dd; bestId = id; }
      }
      if (bestId !== null && bd <= R * R) { pairs.push([bestId, b]); used.add(bestId); }
      else {
        const id = S.nextId++;
        tracker.set(id, { cx: b.cx, cy: b.cy, pcx: b.cx, pcy: b.cy, w: b.w, h: b.h, mean: b.mean, pk: b.pk || 0,
          pmin: S.pcur, pmax: S.pcur,
          on: phaseOn ? 1 : 0, off: phaseOn ? 0 : 1, hits: 1, miss: 0, last: now, alerted: false,
          rel: 0, frames: 0, mframes: 0, gpk: 0, hisat: b.hisat || 0, contr: b.contr || 0, bmiss: 0, gloss: false });
        used.add(id);
      }
    }
    /* ИИ-фильтр поверхностей (v16): глобальное движение — из центроида сцены
       (см. loop). Медиана треков НЕ используется: если все треки — сама люстра,
       она «обнулит» собственный параллакс. Блик линзы (ретрорефлектор) держится
       на месте относительно сцены; блик глянца/лака/хрусталя «плывёт». */
    const gx = S.sok ? S.sdx : 0, gy = S.sok ? S.sdy : 0;
    for (const [id, b] of pairs) {
      const t = tracker.get(id); used.add(id);
      if (t.miss === 0) t.rel += Math.hypot((b.cx - t.pcx) - gx, (b.cy - t.pcy) - gy);  /* miss>0: за паузу движение неизвестно */
      t.pcx = b.cx; t.pcy = b.cy;
      t.frames++;
      if (S.gmag >= 1.5 || (S.netMo || 0) >= 8 || S.demo) t.mframes++;  /* v24+: кадры с движением; демо — статичная сцена */
      if (phaseOn && S.pcur !== undefined) {
        if (t.pmin === undefined || S.pcur < t.pmin) t.pmin = S.pcur;
        if (t.pmax === undefined || S.pcur > t.pmax) t.pmax = S.pcur;
      }
      t.gpk = Math.max(t.gpk, S.gmag);
      if ((b.hisat || 0) > t.hisat) t.hisat = b.hisat;  /* v17: максимум резкости ядра за жизнь трека */
      if ((b.contr || 0) > (t.contr || 0)) t.contr = b.contr;  /* v25: максимум контраста barrel */
      t.cx = t.cx * .7 + b.cx * .3; t.cy = t.cy * .7 + b.cy * .3;
      t.w = t.w * .7 + b.w * .3; t.h = t.h * .7 + b.h * .3;
      t.mean = t.mean * .7 + b.mean * .3; t.pk = Math.max(t.pk * .95, b.pk || 0);
      t.last = now; t.miss = 0;
      if (phaseOn) t.on++; else t.off++;
      t.hits++;
    }
    for (const [id, t] of tracker) {
      if (!used.has(id)) {
        t.miss++;
        if (phaseOn) t.bmiss = (t.bmiss || 0) + 1;  /* v23: пропуск ON-фазы — блик не линзовый (узкий сектор) */
        if (t.miss > 26 || now - t.last > 3200) tracker.delete(id);
      }
      if (t.alerted && t.miss > 12) t.alerted = false;
    }
  }
  function syncOK(t) {
    /* Синхронность должна повторяться в нескольких управляемых импульсах;
       зеркало тоже гаснет в OFF, поэтому этого признака в одиночку недостаточно. */
    return S.mode === 'blink'
      ? (t.on >= 3 && t.off <= 1 && t.on + t.off >= 4 && (t.bmiss || 0) <= Math.max(3, t.on * 0.5))
      : (t.hits >= 14 && t.miss < 3);
  }
  const MOVE_UNIT = PROC_W / 12;
  function arcNeed(t) { return (t.arcMin === 4 ? 4 : 14) * MOVE_UNIT / 16; }
  function arcHave(t) {
    if (t.pmax === undefined) return 0;
    return Math.hypot((t.pmax || 0) - (t.pmin || 0), (t.pymax || 0) - (t.pymin || 0));
  }
  function shapeOK(t) { return t.w <= Math.round(PROC_W * 0.135) && t.h <= Math.round(PROC_W * 0.135); }
  function lensSizeOK(t) {
    const me = Math.max(t.w || 0, t.h || 0);
    if ((t.ratio || 0) >= 4 && (t.pkOn || 0) >= 45 && (t.pkOn || 0) <= 250) return true;
    const mx = window.__maxBlob || 0;
    if (mx > 0 && me > 0 && me <= mx * 0.55) return true;
    if (t.cells === undefined) return true;
    if (t.cells <= 4) return true;
    if (t.rcells !== undefined && t.rcells <= 8) return true;
    return false;
  }
  function sceneStableOK(t) {
    if (![t.sx0, t.sx1, t.sy0, t.sy1].every(Number.isFinite)) return false;
    return Math.abs(t.sx1 - t.sx0) <= 14 && Math.abs(t.sy1 - t.sy0) <= 14;
  }
  function coreOK(t) {
    /* v17/v20: доля насыщенного ядра (≥250) среди ярших пикселей блоба в
       нативном разрешении. Линза ≥ 0.4; блеск краски/лака размыт (~0.1–0.3).
       Размер ≤ 8×8: большие насыщенные блики — зеркала/стёкла/лампы.
       Путь для вращения телефона; параллакс — отдельный путь (см. classify). */
    /* v138: как в приложении — насыщенное ядро, контраст обода или сильный
       ретрорефлектор. */
    const me = Math.max(t.w || 0, t.h || 0);
    if ((t.ratio || 0) >= 4 && (t.pkOn || 0) >= 45 && (t.pkOn || 0) <= 250) return true;
    if ((t.hisat || 0) >= 0.4 && me <= 8) return true;
    if ((t.contr || 0) >= 2.5 && me <= 8) return true;
    if ((t.ratio || 0) >= 2 && (t.pkOff || 0) > 0 && (t.pkOff || 0) <= 22 && (t.contr || 0) >= 1.6 && me <= 6) return true;
    return false;
  }
  function motionOK(t) {
    if (S.mode === 'cont' || S.mode === 'ir') {
      const mx = window.__maxBlob || 0, me = Math.max(t.w || 0, t.h || 0);
      return !!(mx && me && me <= mx * 0.75);
    }
    if (S.demo) return true;
    if (arcHave(t) < arcNeed(t)) return false;
    if (!t.mframes || t.mframes < 5) return false;
    return (t.rel / t.mframes) <= 0.45 + 0.35 * t.gpk;
  }
  /* Relative-only size check against a separately detected broad surface region. */
  function sizeRuleOK(t) {
    const me = Math.max(t.w || 0, t.h || 0);
    const surface = Number(window.__bigSurface) || 0;
    t.sizeReference = surface > 0 ? surface : 0;
    if (me <= 0 || surface <= 0) { t.sizeRatio = null; return false; }
    t.sizeRatio = me / surface;
    return t.sizeRatio <= SURFACE_SMALL_RATIO;
  }

  function classify(t) {
    const measuredSize = Math.max(t.w || 0, t.h || 0);
    t.sizeHint = sizeRuleOK(t) ? 1 : 0;
    t.sizeVeto = t.sizeReference > 0 && measuredSize > 0 && !t.sizeHint ? 1 : 0;
    const sizeVeto = t.sizeVeto === 1;
    t.sizeRule = 0;
    t.staticCand = 0; t.sceneCand = 0; t.contCand = 0;
    if (S.mode === 'cont') { t.contCand = 1; return t.hits >= 4 && !sizeVeto ? 1 : 0; }
    if (S.mode === 'ir') {
      if (!sizeVeto && syncOK(t) && shapeOK(t) && lensSizeOK(t) &&
          (coreOK(t) || (t.w <= 6 && t.h <= 6 && (t.hisat || 0) >= 0.2))) return 2;
      return t.hits >= 5 && !sizeVeto ? 1 : 0;
    }
    const parThr = 0.45 + 0.35 * t.gpk;
    if (!sizeVeto && S.mode === 'blink' && !S.scanOn && syncOK(t) && t.on >= 3 && t.frames >= 12 &&
        coreOK(t) && lensSizeOK(t) && (t.circ || 1) >= 0.65 &&
        (t.xa || 0) <= 12 && (t.ya || 0) <= 12 && (S.netMo || 0) < 20) {
      /* Отклик без движения остаётся кандидатом: поверхностный блик тоже
         может совпадать с импульсами вспышки. */
      t.staticCand = 1;
    }
    if (!sizeVeto && S.mode === 'blink' && !S.scanOn && syncOK(t) && t.on >= 6 && t.frames >= 16 &&
        coreOK(t) && lensSizeOK(t) && (t.circ || 1) >= 0.65 &&
        arcHave(t) >= arcNeed(t) && sceneStableOK(t)) {
      t.sceneCand = 1;
      return 2;
    }
    const mf2 = t.mframes >= 3 ? t.mframes : t.frames;
    if (!sizeVeto && syncOK(t) && shapeOK(t) && (S.demo || ((t.pmax || 0) - (t.pmin || 0)) >= 8) &&
        (t.mframes >= 5 || t.frames >= 10 || ((t.arcMin || 14) <= 4 && t.frames >= 12)) &&
        arcHave(t) >= arcNeed(t) &&
        (motionOK(t) || (coreOK(t) && lensSizeOK(t) && (t.rel / mf2) <= parThr + 0.35)) &&
        (t.contr || 0) >= 1.8 &&
        ((Math.max(t.w, t.h) < 5) || (t.circ || 1) >= 0.65)) return 2;
    if (S.mode === 'blink') { if (t.hits >= 5 && !sizeVeto) return 1; }
    else if (t.hits >= 4 && !sizeVeto) return 1;
    return 0;
  }
  /* ---- v18: АНАЛИЗ СТЕНЫ ----
     Скрытая камера — маленькая НЕПОДВИЖНАЯ точка: линза-ретрорефлектор
     бликует в одном и том же месте стены, откуда бы ни светил телефон.
     Блеск краски при этом «плывёт» по поверхности. Копим карту ячеек
     в координатах СТЕНЫ (позиция блика минус накопленное смещение сцены):
     ячейка, накопившая >= 8 бликов при >= 18px пути телефона = стабильная
     точка. Насыщенное ядро + мигание только со вспышкой = «возможна
     камера» (красный). Светится и без вспышки = LED/индикатор. */
  const scanCells = new Map();
  function resetScan() {
    scanCells.clear(); S.travel = 0;
    S.pd = S.pdy = 0; S.covLo = S.covHi = undefined;
    S.pOn = S.pOff = null; S.pox = S.poy = 0; S.pcur = S.pcurY = undefined;
    S.pcurArr = []; S.netMo = 0; S.pmiss = 0; S.n1 = null; S.n1ph = undefined;
    S.scanT0 = performance.now(); S.scanClean = false; S.glossTold = false;
  }
  /* v23: столбцовые/строчные профили тёмных полутонов — датчик положения стены.
     1D-корреляция с опорным кадром скана иммунна к выходу контента из FOV
     (у центроида это давало дрейф ±25px при взмахе «волной»). */
  function colProfiles(img) {
    const d = img.data, cw = new Uint16Array(PROC_W), rw = new Uint16Array(PROC_H);
    let tot = 0;
    for (let i = 0, q = 0; i < PROC_W * PROC_H; i++, q += 4) {
      const v = d[q];
      if (v >= 20 && v < 110) { cw[i % PROC_W]++; rw[(i / PROC_W) | 0]++; tot++; }
    }
    if (tot < 40) {  /* тёмных мало (светлая стена) — запасной диапазон */
      cw.fill(0); rw.fill(0); tot = 0;
      for (let i = 0, q = 0; i < PROC_W * PROC_H; i++, q += 4) {
        const v = d[q];
        if (v >= 110 && v < 200) { cw[i % PROC_W]++; rw[(i / PROC_W) | 0]++; tot++; }
      }
    }
    return { cw: cw, rw: rw, tot: tot };
  }
  function profShift(cur, ref, lim) {  /* сдвиг контента = позиция телефона; null = нет текстуры/сдвиг > lim */
    const n = ref.length; let best = 1e9, bd = 0, sum = 0, cnt = 0;
    for (let dd = -lim; dd <= lim; dd++) {
      let e = 0, c = 0;
      for (let x = 0; x < n; x++) { const xr = x + dd; if (xr >= 0 && xr < n) { e += Math.abs(cur[x] - ref[xr]); c++; } }
      if (!c) continue;
      e /= c; sum += e; cnt++;
      if (e < best) { best = e; bd = dd; }
    }
    if (!cnt) return null;
    return best < 0.8 * (sum / cnt) ? bd : null;
  }
  /* v24: позиция телефона из профильной корреляции — на каждом кадре (не только
     в скане). Накопленное смещение за окно (netMo) — гейт «телефон двигался»,
     инвариантный к дистанции: px/кадр центроида на 2–3 м < 1 из-за масштаба,
     и линза не подтверждалась вовсе (жалоба №8: «камеру не находит»). */
  function posUpdate(img, phaseOn) {
    const pr = colProfiles(img);
    if (pr.tot < 60) return null;
    let ref = phaseOn ? S.pOn : S.pOff;
    if (!ref) { if (phaseOn) S.pOn = pr; else S.pOff = pr; return { dx: 0, dy: 0 }; }
    const dx = profShift(pr.cw, ref.cw, 90), dy = profShift(pr.rw, ref.rw, 70);
    if (dx === null || dy === null) {
      S.pmiss = (S.pmiss || 0) + 1;
      if (S.pmiss > 10) {  /* ушли далеко от опорного кадра — перебазировка с переносом origin */
        if (phaseOn) S.pOn = pr; else S.pOff = pr;
        S.pox = S.pcur || 0; S.poy = S.pcurY || 0; S.pmiss = 0;
      }
      return null;
    }
    S.pmiss = 0;
    S.pcur = S.pox + dx; S.pcurY = S.poy + dy;
    if (phaseOn) {
      S.pcurArr.push(S.pcur);
      if (S.pcurArr.length > 24) S.pcurArr.shift();
      let mn = 1e9, mx = -1e9;
      for (const v of S.pcurArr) { if (v < mn) mn = v; if (v > mx) mx = v; }
      let net = mx - mn;
      /* v135: накопленный путь (возврат руки в исходную точку больше не обнуляет движение) */
      const pdd = Math.abs(dx) + Math.abs(dy);
      S.runPath = (S.runPath || 0) * 0.82 + (pdd < 40 ? pdd : 0);
      net = Math.max(net, S.runPath * 0.85);
      S.netMo = net;
    }
    return { dx: dx, dy: dy };
  }

  /* v25: нативные микро-ядра. Фото-исследование (marketing/LENS_RESEARCH.md):
     линза на комнатной дистанции = 1–8 НАТИВНЫХ px; AR-покрытия современных
     линз дают ядро 224–248 (порог v24 ≥250 пропускал их). Даунскейл 1280→192
     усредняет ядро с тёмным barrel'ем — PROC-блоба не было ВООБЩЕ.
     Отсев шума: 1–2px ядра допускаются только в ON-фазе и только ПЕРСИСТЕНТНЫЕ
     в координатах стены (сдвиг из профильной корреляции) — шум не персистентен,
     горячий пиксель светится и в тёмной фазе → отфильтруется syncOK (off).
     Контраст ядро/окружение (кольцо 2–5px): линза — в тёмном barrel'е,
     диффузная белая точка — на светлом фоне (главный источник ложных красных,
     жалоба №9). */
  let ncv = null, nctx = null;
  function nativeCores(srcv, blobs, pos, phaseOn) {
    const W = srcv.videoWidth || srcv.width, H = srcv.videoHeight || srcv.height;
    if (!W || !H || W > 2200) return;
    if (!ncv) { ncv = document.createElement('canvas'); nctx = ncv.getContext('2d', { willReadFrequently: true }); }
    if (ncv.width !== W || ncv.height !== H) { ncv.width = W; ncv.height = H; }
    try {
      nctx.drawImage(srcv, 0, 0, W, H);
      const d = nctx.getImageData(0, 0, W, H).data;
      const TH = 224;  /* v25: AR-покрытия линз */
      const pts = [];
      for (let q = 0, i = 0; i < W * H; i++, q += 4) {
        if (d[q] >= TH || d[q + 1] >= TH || d[q + 2] >= TH) pts.push(i);
      }
      if (pts.length > W * H * 0.25) return;  /* пересвет кадра — PROC-гиганты уже работают */
      if (S.n1ph !== phaseOn) {  /* смена фазы — сброс карты персистентности микро-ядер */
        S.n1ph = phaseOn; if (!S.n1) S.n1 = new Map(); else S.n1.clear();
      }
      const set = new Set(pts), seen = new Set();
      for (const i of pts) {
        if (seen.has(i)) continue;
        const st = [i]; seen.add(i);
        let minX = W, maxX = 0, minY = H, maxY = 0, area = 0, sb = 0, pk = 0;
        while (st.length) {
          const j = st.pop(), x = j % W, y = (j / W) | 0;
          area++;
          const v = Math.max(d[j * 4], d[j * 4 + 1], d[j * 4 + 2]);
          sb += v; if (v > pk) pk = v;
          if (x < minX) minX = x; if (x > maxX) maxX = x;
          if (y < minY) minY = y; if (y > maxY) maxY = y;
          for (const nb of [j + 1, j - 1, j + W, j - W]) if (set.has(nb) && !seen.has(nb)) { seen.add(nb); st.push(nb); }
        }
        const bw = maxX - minX + 1, bh = maxY - minY + 1;
        if (area !== 1 && (area < 2 || area > 64 || bw > 12 || bh > 12)) continue;
        if (area === 1) {
          /* v25: одиночный пиксель — персистентность в координатах стены, только ON */
          if (!phaseOn || !pos) continue;
          const wx = Math.round((minX + pos.dx * W / PROC_W) / 3), wy = Math.round((minY + pos.dy * H / PROC_H) / 3);
          const kk = wx + ',' + wy;
          const n = (S.n1.get(kk) || 0) + 1;
          S.n1.set(kk, n);
          if (n < 2) continue;
        }
        if (area > 1 && area / (bw * bh) < 0.3) continue;
        const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2;
        /* v25: контраст ядро/окружение (кольцо Чебышёва 2–5px от bbox) */
        let ring = 0, rn = 0;
        for (let y = Math.max(0, minY - 5); y <= Math.min(H - 1, maxY + 5); y += 2) {
          for (let x = Math.max(0, minX - 5); x <= Math.min(W - 1, maxX + 5); x += 2) {
            const ddx = Math.max(minX - x, x - maxX), ddy = Math.max(minY - y, y - maxY);
            const cd = Math.max(ddx, ddy);
            if (cd < 2 || cd > 5) continue;
            ring += Math.max(d[(y * W + x) * 4], d[(y * W + x) * 4 + 1], d[(y * W + x) * 4 + 2]); rn++;
          }
        }
        const contr = rn ? (sb / area) / (ring / rn + 12) : 0;
        const pcx = cx * PROC_W / W, pcy = cy * PROC_H / H;
        let dup = false;
        for (const b of blobs) if (Math.abs(b.cx - pcx) <= 2 && Math.abs(b.cy - pcy) <= 2) { dup = true; break; }
        if (dup) continue;
        blobs.push({ cx: pcx, cy: pcy, w: Math.max(1, bw * PROC_W / W), h: Math.max(1, bh * PROC_H / H),
          mean: 240, area: area, pk: pk, contr: contr, nat: true });
      }
    } catch (e) { /* демо/ограничение браузера — тихо пропускаем */ }
  }

  function scanStep(blobs, phaseOn, img) {
    if (!S.scanOn || S.demo || !S.running) return;
    /* v23: карта стены строится ТОЛЬКО по ON-фазам от АБСОЛЮТНОЙ позиции
       центроида (единая база) — без интегрирования дельт (нет дрейфа и
       «размазывания» при колебаниях) и без межфазных скачков освещения.
       Тёмная фаза отдельно: светящаяся точка РЯДОМ с ячейкой в кадре = LED. */
    if (phaseOn) {
      /* v23: карта только по ON-фазам; координаты стены = позиция блика + сдвиг
         контента (профильная корреляция). Сдвиг = «на сколько камера ушла от
         опорного кадра» — rx-диапазон ячейки = сектор позиций телефона. */
      /* v24: сдвиг и путь — из posUpdate (корреляция профилей, вызывается в
         loop на каждом кадре). travel — коррелированный px-путь: центроидный
         gmag на 2–3 м занижал путь в разы, и span/travel-гейты не проходили. */
      if (S.pos) {
        const dx = S.pos.dx, dy = S.pos.dy;
        S.travel += Math.abs(dx - (S.pd || 0)) + Math.abs(dy - (S.pdy || 0));
        S.pd = dx; S.pdy = dy;
        const moving = (S.netMo || 0) >= 8;  /* v24: движение инвариантно дистанции (окно netMo) */
        S.covLo = Math.min(S.covLo === undefined ? dx : S.covLo, dx);
        S.covHi = Math.max(S.covHi === undefined ? dx : S.covHi, dx);
        for (const b of blobs) {
          const sx = b.cx + dx, sy = b.cy + dy;
          const key = Math.round(sx / 6) + ',' + Math.round(sy / 6);
          let c = scanCells.get(key);
          if (!c) { c = { g: 0, o: 0, hi: 0, w: 0, lx: b.cx, ly: b.cy, t0: S.travel, t1: S.travel, kind: '' };
            scanCells.set(key, c); }
          if (moving) c.g++;
          if ((b.hisat || 0) > c.hi) c.hi = b.hisat;
          if (b.w > c.w) c.w = b.w;
          if (b.pk > (c.pk || 0)) c.pk = b.pk;
          if ((b.contr || 0) > (c.contr || 0)) c.contr = b.contr;  /* v25 */
          c.rx0 = Math.min(c.rx0 === undefined ? dx : c.rx0, dx);  /* v23: сектор позиций телефона, откуда блик виден */
          c.rx1 = Math.max(c.rx1 === undefined ? dx : c.rx1, dx);
          c.ry0 = Math.min(c.ry0 === undefined ? dy : c.ry0, dy);
          c.ry1 = Math.max(c.ry1 === undefined ? dy : c.ry1, dy);
          c.lx = b.cx; c.ly = b.cy; c.t1 = S.travel;
        }
      }
    } else {
      /* тёмная фаза: точка, светящаяся БЕЗ вспышки рядом с ячейкой карты — LED/индикатор */
      for (const b of blobs) {
        for (const c of scanCells.values()) {
          if (Math.abs(c.lx - b.cx) <= 15 && Math.abs(c.ly - b.cy) <= 15) { c.o++; break; }
        }
      }
    }
    if (S.pcf % 15 === 0) evaluateScan();
    const covr = (S.covHi || 0) - (S.covLo || 0);
    if (!S.scanClean && covr >= 60 && performance.now() - S.scanT0 > 9000 && !scanHasRed()) {
      S.scanClean = true;
      banner('Участок проверен: устойчивых оптических кандидатов не отмечено. Это не гарантирует отсутствия камеры.');
      addLog(now2(), 'Анализ стены: устойчивых оптических кандидатов не отмечено; отсутствие отметок не гарантирует отсутствия камеры.', 0);
    }
  }
  function scanHasRed() { for (const c of scanCells.values()) if (c.kind === 'red') return true; return false; }
  function evaluateScan() {
    /* v24: регионы-следы. Физический след одного блика по стене пересекает
       НЕСКОЛЬКО 6px-ячеек (на инструктированной скорости 5–10 см/с в ячейке
       успевает лишь одна ON-фаза) — оцениваем 8-связный регион следа:
       sticky = макс. g ячейки («сидел» в 6px всю фазу — мигание в такт на
       одном месте стены), dr = сектор позиций телефона, откуда след виден
       (линза-ретрорефлектор — весь проход; металл/стекло — узкий сектор),
       w/hi/pk — размер и насыщенность ядра. Дистанционно-инвариантно:
       пороги относительные (dr к охвату прохода), путь — коррелированный. */
    if (S.travel < 15) return;
    const covr = (S.covHi || 0) - (S.covLo || 0);
    const drThr = Math.max(12, 0.65 * Math.min(covr, 150));
    const marked = new Set();
    let glossRegions = 0;
    const setKind = (reg, kind) => { for (const k of reg.cells) scanCells.get(k).kind = kind; };
    for (const [key, c0] of scanCells) {
      if (marked.has(key) || c0.g < 2) continue;
      const reg = { g: 0, o: 0, w: 0, hi: 0, pk: 0, contr: 0, t0: c0.t0, t1: c0.t1, sticky: 0,
        rx0: 1e9, rx1: -1e9, ry0: 1e9, ry1: -1e9, cells: [], k0: c0.kind };
      const st = [key];
      marked.add(key);
      while (st.length) {
        const k = st.pop();
        const c = scanCells.get(k);
        reg.g += c.g; reg.o += c.o;
        if (c.g > reg.sticky) reg.sticky = c.g;
        if (c.w > reg.w) reg.w = c.w;
        if ((c.hi || 0) > reg.hi) reg.hi = c.hi;
        if ((c.pk || 0) > reg.pk) reg.pk = c.pk;
        if ((c.contr || 0) > reg.contr) reg.contr = c.contr;
        reg.t0 = Math.min(reg.t0, c.t0); reg.t1 = Math.max(reg.t1, c.t1);
        if (c.rx0 !== undefined) { reg.rx0 = Math.min(reg.rx0, c.rx0); reg.rx1 = Math.max(reg.rx1, c.rx1); }
        if (c.ry0 !== undefined) { reg.ry0 = Math.min(reg.ry0, c.ry0); reg.ry1 = Math.max(reg.ry1, c.ry1); }
        reg.cells.push(k);
        const ij = k.split(','), ci = +ij[0], cj = +ij[1];
        for (let di = -2; di <= 2; di++) for (let dj = -2; dj <= 2; dj++) {  /* v25: зазор ≤2 ячеек — один объект один регион */
          if (!di && !dj) continue;
          const nk = (ci + di) + ',' + (cj + dj);
          const nc = scanCells.get(nk);
          if (nc && !marked.has(nk) && nc.g >= 2) { marked.add(nk); st.push(nk); }
        }
      }
      if (reg.rx1 < reg.rx0) { reg.rx0 = reg.rx1 = 0; }
      if (reg.ry1 < reg.ry0) { reg.ry0 = reg.ry1 = 0; }
      if (reg.cells.some(k => scanCells.get(k).kind === 'red')) continue;  /* v24: вердикт не откатывается */
      const span = reg.t1 - reg.t0;
      const dr = (reg.rx1 - reg.rx0) + (reg.ry1 - reg.ry0);
      const tot = reg.g + reg.o;
      const hard = reg.hi >= 0.4 || reg.pk >= 250 || reg.sticky >= 12;
      if (reg.o >= 3 && reg.o >= 0.25 * tot) {
        if (reg.k0 !== 'led') { setKind(reg, 'led');
          addLog(now2(), 'Анализ стены: точка светится и без вспышки — возможен LED-индикатор или горячий пиксель. Это само по себе не подтверждает и не исключает камеру.', 0); }
        else setKind(reg, 'led');
        continue;
      }
      if (reg.w >= 10 || (reg.sticky <= 5 && reg.g >= 3)) {  /* блик «плывёт»/широкий след — глянец поверхности */
        if (reg.w >= 10) glossRegions++;
        setKind(reg, 'gloss'); continue;
      }
      if (reg.sticky >= 6 && reg.w <= 9 && span >= 18 && dr >= drThr && covr >= 30 && hard && reg.contr >= 1.8) {
        setKind(reg, 'red');
        { let head = null;  /* v25: подпись — только у «головы» региона (одна на объект) */
          for (const kk of reg.cells) { const c = scanCells.get(kk); c.head = false; if (!head || c.t1 > head.t1) head = c; }
          if (head) head.head = true; }
        if (reg.k0 !== 'red') {  /* v24: сигнал один раз, не при каждом пересчёте карты */
          vibrate(); beep(1560);
          banner('ИИ-анализ стены: сильный кандидат — повторяемый отклик вспышки и устойчивая точка в координатах сцены. Осмотрите место напрямую; отметка не доказывает наличие камеры.');
          addLog(now2(), 'ИИ-анализ стены: сильный кандидат — повторяемый отклик и стабильность в координатах сцены; проверьте вручную (это не подтверждение камеры).', 0);
        }
      } else if (hard && dr < drThr && reg.hi >= 0.3 && reg.k0 !== 'chrome') {
        setKind(reg, 'chrome');  /* блик только из узкого сектора — предмет, не камера */
        addLog(now2(), 'ИИ-анализ стены: блик виден только из узкого сектора — возможно отражение от металла, стекла или глянца; это не вывод о наличии камеры.', 0);
      } else if (reg.k0 !== 'chrome') {
        if (reg.g >= 8) { setKind(reg, 'soft');
          addLog(now2(), 'Анализ стены: устойчивый мягкий блик может быть отражением от шурупа или лака; осмотрите источник напрямую.', 0); }
      } else setKind(reg, reg.k0);
    }
    if (glossRegions >= 1 && !S.glossTold) {
      S.glossTold = true;
      addLog(now2(), 'ИИ-анализ стены: трек смещается по поверхности — возможен поверхностный блик; фильтр не является окончательным выводом о камере.', 0);
    }
  }

  /* ---- /PURE ALGO ---- */

  /* ---- демо-сцена ---- */
  const demo = { specks: [] };
  (function () {
    let seed = 1234567;
    const rnd = () => (seed = (1103515245 * seed + 12345) % 2147483648) / 2147483648;
    for (let i = 0; i < 10; i++) demo.specks.push({ x: rnd() * 320, y: rnd() * 240, r: 1 + rnd() * 2, a: .25 + rnd() * .5 });
    demo.lens = { x: 228, y: 96 };
    demo.led = { x: 60, y: 170 };
  })();
  function drawDemo(now) {
    const c = dctx, w = 320, h = 240;
    const g = c.createLinearGradient(0, 0, 0, h);
    g.addColorStop(0, '#0a0d12'); g.addColorStop(1, '#05070a');
    c.fillStyle = g; c.fillRect(0, 0, w, h);
    c.fillStyle = 'rgba(255,255,255,.03)';
    for (let i = 0; i < 40; i++) c.fillRect((i * 61 + (now / 90) % 61) % w, (i * 37) % h, 1, 1);
    for (const s of demo.specks) {
      c.fillStyle = 'rgba(210,225,235,' + (s.a * (S.torch ? 1 : .35)) + ')';
      c.beginPath(); c.arc(s.x, s.y, s.r, 0, 7); c.fill();
    }
    if (S.torch || S.mode === 'cont') {
      const rg = c.createRadialGradient(demo.lens.x, demo.lens.y, 0, demo.lens.x, demo.lens.y, 16);
      rg.addColorStop(0, 'rgba(255,255,255,1)');
      rg.addColorStop(.18, 'rgba(255,255,255,.95)');
      rg.addColorStop(.5, 'rgba(255,240,210,.25)');
      rg.addColorStop(1, 'rgba(255,240,210,0)');
      c.fillStyle = rg; c.beginPath(); c.arc(demo.lens.x, demo.lens.y, 16, 0, 7); c.fill();
      c.fillStyle = 'rgba(255,255,255,1)';  /* v17: насыщенное ядро, как у реального блика линзы */
      c.beginPath(); c.arc(demo.lens.x, demo.lens.y, 4, 0, 7); c.fill();
    }
    const pulse = .7 + .3 * Math.sin(now / 260);
    c.fillStyle = 'rgba(255,60,60,' + pulse + ')';
    c.beginPath(); c.arc(demo.led.x, demo.led.y, 3, 0, 7); c.fill();
    c.fillStyle = 'rgba(120,140,155,.5)';
    c.fillRect(0, 214, w, 26); c.fillRect(0, 0, w, 14);
    c.fillStyle = 'rgba(150,170,185,.35)';
    c.fillRect(120, 40, 80, 70); c.fillRect(250, 130, 55, 60);
    return demoCanvas;
  }

  /* ---- наложение ---- */
  function resizeOverlay() {
    const r = stage.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    if (overlay.width !== Math.round(r.width * dpr)) {
      overlay.width = Math.round(r.width * dpr); overlay.height = Math.round(r.height * dpr);
    }
  }
  function procToScreen(x, y) {
    const src = S.demo ? demoCanvas : video;
    const vw = src.videoWidth || src.width || 320, vh = src.videoHeight || src.height || 240;
    const sw = stage.clientWidth, sh = stage.clientHeight;
    const s = Math.max(sw / vw, sh / vh);
    const dw = vw * s, dh = vh * s, ox = (sw - dw) / 2, oy = (sh - dh) / 2;
    return [ox + (x / PROC_W) * dw, oy + (y / PROC_H) * dh, dw / PROC_W];
  }
  function scanLabel(x, y, txt, bg) {  /* v18: подпись находки анализа стены */
    const L = (typeof trText === 'function' && trText(txt)) || txt;
    octx.font = '700 12px system-ui';
    const tw = octx.measureText(L).width + 10;
    octx.fillStyle = bg; octx.fillRect(x - tw / 2, y - 13, tw, 17);
    octx.fillStyle = '#fff'; octx.fillText(L, x - tw / 2 + 5, y);
  }
  function drawOverlay(now) {
    resizeOverlay();
    const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    octx.setTransform(dpr, 0, 0, dpr, 0, 0);
    octx.clearRect(0, 0, overlay.width / dpr, overlay.height / dpr);
    let nB = 0, nC = 0, nF = 0;
    for (const t of tracker.values()) {
      const cls = classify(t);
      if (S.mode === 'blink' && cls === 1 && syncOK(t) && !motionOK(t) && t.gpk >= 1.2 && !t.gloss && t.frames > 5 && Date.now() - (S.glossLogTs || 0) > 5000) {
        t.gloss = true; S.glossLogTs = Date.now();
        addLog(now2(), 'ИИ-фильтр поверхности: трек смещается вместе с отражением при движении телефона; возможен блик поверхности — проверьте с другого ракурса.', 0);
      }
      if (cls === 2) nF++; else if (cls === 1) nC++;
      if (cls === 0 && !S.showCand) continue;
      if (cls === 1 && !S.showCand) continue;
      nB++;
      const [sx, sy, k] = procToScreen(t.cx, t.cy);
      const w = Math.max(26, t.w * k), h = Math.max(26, t.h * k);
      const col = cls === 2 ? 'rgba(255,77,77,' : cls === 1 ? 'rgba(255,176,32,' : 'rgba(140,160,180,';
      octx.strokeStyle = col + (cls === 2 ? (now % 700 < 350 ? '.95)' : '.4)') : '.85)');
      octx.lineWidth = cls === 2 ? 3 : 2;
      octx.setLineDash(cls === 0 ? [4, 4] : []);
      octx.strokeRect(sx - w / 2 - 4, sy - h / 2 - 4, w + 8, h + 8);
      octx.setLineDash([]);
      const label = cls === 2 ? 'КАМЕРА?' : cls === 1 ? 'блик' : '?';
      octx.font = '700 12px system-ui';
      const tw = octx.measureText(label).width + 10;
      octx.fillStyle = cls === 2 ? 'rgba(170,20,20,.85)' : 'rgba(20,28,40,.85)';
      octx.fillRect(sx - tw / 2, sy - h / 2 - 26, tw, 17);
      octx.fillStyle = '#fff';
      octx.fillText(label, sx - tw / 2 + 5, sy - h / 2 - 14);
      if (cls === 2 && !t.alerted) alertFound(t);
    }
    if (S.scanOn && S.running && !S.demo) {  /* v18: визуал анализа стены */
      const pw = overlay.width - 16;
      octx.fillStyle = 'rgba(255,255,255,.18)'; octx.fillRect(8, 6, pw, 4);
      octx.fillStyle = 'rgba(90,200,120,.95)'; octx.fillRect(8, 6, pw * Math.min(1, S.travel / 120), 4);
      for (const c of scanCells.values()) {
        if (c.g < 4 || c.kind === 'gloss') continue;
        const [sx, sy, k] = procToScreen(c.lx, c.ly);
        const rr = Math.max(20, c.w * k) / 2 + 8;
        if (c.kind === 'red') {
          octx.strokeStyle = 'rgba(255,77,77,' + (now % 700 < 350 ? '.95' : '.5') + ')';
          octx.lineWidth = 3;
          octx.beginPath(); octx.arc(sx, sy, rr, 0, 7); octx.stroke();
          if (c.head) scanLabel(sx, sy - rr - 10, 'ВОЗМОЖНАЯ КАМЕРА', 'rgba(170,20,20,.9)');  /* v25: одна подпись на регион */
        } else if (c.kind === 'chrome') {
          octx.strokeStyle = 'rgba(150,160,175,.65)'; octx.lineWidth = 1.5;
          octx.beginPath(); octx.arc(sx, sy, rr, 0, 7); octx.stroke();
        } else if (c.kind === 'led') {
          octx.strokeStyle = 'rgba(255,176,32,.9)'; octx.lineWidth = 2;
          octx.beginPath(); octx.arc(sx, sy, rr, 0, 7); octx.stroke();
          scanLabel(sx, sy - rr - 10, 'LED?', 'rgba(190,110,10,.9)');
        } else if (c.t1 - c.t0 >= 8) {
          octx.fillStyle = 'rgba(255,176,32,.5)';
          octx.fillRect(sx - 2, sy - 2, 4, 4);
        }
      }
    }
    setStats(nB, nC, nF, S.running ? (nF ? 'alert' : 'run') : '',
      S.running ? (nF ? 'НАХОДКА!' : S.demo ? 'демо · блик' : 'сканирование') : 'ожидание');
    $('gTorchind').textContent = (S.mode === 'blink' && S.running) ? (S.torch ? '⚡ ВСПЫШКА ВКЛ' : '· выкл') : '';
  }
  function alertFound(t) {
    t.alerted = true;
    if (S.scanOn) {  /* v23: в анализе стены звук/вибрацию даёт ТОЛЬКО вердикт карты
                        (глянец/хром в узком секторе дисквалифицируются картой) */
      addLog(now2(), 'Анализ стены: оптический кандидат (отклик вспышки + смещение); карта ещё оценивает устойчивость точки в сцене.', 1);
      return;
    }
    vibrate(); beep(1560);
    addLog(now2(), 'БЛИК: устойчивый отблеск в такт вспышке — проверьте область! (яркость ~' + Math.round(t.mean) + ')', 2);
    $('crossTip').style.display = '';
  }

  /* ---- вспышка ---- */
  async function setTorch(on) {
    if (S.demo) { S.torch = on; return; }
    if (!track) return;
    try { await track.applyConstraints({ advanced: [{ torch: on }] }); S.torch = on; }
    catch (e) { S.torchOK = false; banner('Не удалось управлять вспышкой: ' + e.message); }
  }
  function startBlink() {
    stopBlink();
    S.torch = true; setTorch(true);
    S.blinkTimer = setInterval(async () => {
      await setTorch(!S.torch);
      S.graceUntil = performance.now() + 260;
    }, 850);
  }
  function stopBlink() { if (S.blinkTimer) { clearInterval(S.blinkTimer); S.blinkTimer = null; } }
  function banner(text) {
    const b = $('gBanner');
    if (!text) { b.className = 'banner'; return; }
    b.textContent = text; b.className = 'banner show';
  }

  /* ---- цикл ---- */
  function loop(ts) {
    if (!S.running) return;
    requestAnimationFrame(loop);
    /* v21: бережный режим — после 5 минут непрерывной вспышки (жалоба конкурентов: перегрев/батарея) */
    S.rtMs = (S.rtMs || 0) + (ts - (S.prvTs || ts)); S.prvTs = ts;
    if (S.rtMs > 300000 && !S.restWarned) {
      S.restWarned = true;
      banner('Долгое сканирование: вспышка и камера расходуют батарею и греют телефон. Сделайте короткую паузу — результаты никуда не денутся.');
      addLog(now2(), 'БЛИК: сессия 5 минут — советую перерыв, чтобы не перегревать телефон.', 0);
    }
    if (ts - S.lastProc < 90) return;
    S.lastProc = ts;
    if (S.mode === 'blink' && ts < S.graceUntil) return;
    if (S.mode === 'blink' && !S.demo && !S.scanOn && S.running && tracker.size > 0 && (S.netMo || 0) < 8) {
      S.stillMs += ts - (S.lastStillTs || ts);
      if (S.stillMs > 3000 && !S.stillAck) banner('Телефон неподвижен? Слегка сдвиньте его на 10–20 см, не поворачивая: это помогает оценить устойчивость трека, но не подтверждает наличие камеры.');
      /* v19: пользователь держит телефон на подозрительном предмете (естественно!).
         Если кандидат линзо-подобен (мигает ТОЛЬКО в такт вспышке + насыщенное или
         сверхмалое ядро) — сказать об этом явно и попросить сдвинуть для вердикта,
         вместо молчаливого «неподтверждённого блика». */
      if (S.stillMs > 3500 && !S.stillAck && S.stillMs - (S.stillChk || 0) >= 1000) {
        S.stillChk = S.stillMs;
        let best = null;  /* v22: и сильный sync-кандидат (тусклая линза: on≥8, off=0, малый) */
        for (const t of tracker.values()) {
          if (syncOK(t) && shapeOK(t) && (t.contr || 0) >= 1.8 &&
              (coreOK(t) || (t.w <= 2 && t.h <= 2 && t.pk >= 250) || (t.on >= 8 && t.off === 0 && t.w <= 8))) {
            if (!best || t.on > best.on) best = t;
          }
        }
        if (best) {
          S.stillAck = true; beep(880); vibrate();
          banner('Есть оптический кандидат: блик повторно реагирует на вспышку. Слегка сдвиньте телефон и проверьте устойчивость точки в сцене; это не подтверждение камеры.');
          addLog(now2(), 'ИИ: повторяемый отклик вспышки отмечен как кандидат; одного признака недостаточно. Сдвиньте телефон для оценки устойчивости трека в сцене.', 0);
        }
      }
    } else { S.stillMs = 0; if ((S.netMo || 0) >= 8) { S.stillAck = false; S.stillChk = 0; } }
    S.lastStillTs = ts;
    const src = S.demo ? drawDemo(ts) : (video.readyState >= 2 ? video : null);
    if (!src) return;
    pctx.drawImage(src, 0, 0, PROC_W, PROC_H);
    const img = pctx.getImageData(0, 0, PROC_W, PROC_H);
    S.pcf = (S.pcf || 0) + 1;  /* номер обработанного кадра (защита от пропусков) */
    const phaseOn = (S.mode === 'cont') || S.torch;
    { /* ИИ-фильтр v17: движение камеры = дрейф центроида СРЕДНЕ-ТЁМНЫХ пикселей
         (20–99). Пятно фонарика при трансляции почти НЕПОДВИЖНО в кадре, а в v16
         мерились средне-яркие (120–199) — на светлой стене их доминировало пятно,
         движение занижалось, и блеск краски проходил как «линза». Тёмные полутоны =
         сцена вне пятна. Запасной диапазон 120–199 — если тёмных мало. Дельта —
         только внутри одной фазы фонарика и без пропуска кадров; сглаживание
         гасит шум матрицы. */
      const dd = img.data; let cbx = 0, cby = 0, cn = 0, lo = 20, hi = 100;
      for (let pass = 0; pass < 2; pass++) {
        cbx = 0; cby = 0; cn = 0;
        for (let i = 0, q = 0; i < PROC_W * PROC_H; i++, q += 4) {
          const v = dd[q];
          if (v >= lo && v < hi) { cbx += i % PROC_W; cby += (i / PROC_W) | 0; cn++; }
        }
        if (cn >= 40) break;
        lo = 120; hi = 200;
      }
      S.sdx = 0; S.sdy = 0; S.sok = false;
      if (cn >= 40) {
        const nx = cbx / cn, ny = cby / cn;
        if (S.pcbx !== undefined && S.pcPhase === phaseOn && S.pcf - (S.pcfL || 0) === 1) {
          S.gxs = (S.gxs || 0) * .6 + (nx - S.pcbx) * .4;
          S.gys = (S.gys || 0) * .6 + (ny - S.pcby) * .4;
          S.sdx = S.gxs; S.sdy = S.gys;
          S.gmag = S.gmag * .8 + Math.hypot(S.sdx, S.sdy) * .2;
          S.sok = true;
        }
        S.pcbx = nx; S.pcby = ny; S.pcPhase = phaseOn; S.pcfL = S.pcf;
      } else S.gmag *= .8;  /* текстура сцены не видна — оценка движения затухает */
    }
    const blobs = detectBlobs(img);
    S.pos = posUpdate(img, phaseOn);  /* v24: коррелированная позиция телефона (каждый кадр) */
    nativeCores(src, blobs, S.pos, phaseOn);  /* v25: микро-ядра + контраст barrel + 1px-персистентность */
    { /* v17: резкость ядра в нативном разрешении. Блик линзы — изображение самого
         фонарика, ядро насыщено почти целиком; блеск краски/лака размыт. Считаем
         долю пикселей ≥250 среди ярких (≥порога) в окне 48×48 исходных пикселей
         вокруг центра блоба. На 192×144 ядро убивается даунскейлом — только так. */
      const srcW = src.videoWidth || src.width, srcH = src.videoHeight || src.height;
      if (srcW && srcH) for (const b of blobs) {
        const rx = Math.max(0, Math.min(srcW - 48, Math.round(b.cx * srcW / PROC_W - 24)));
        const ry = Math.max(0, Math.min(srcH - 48, Math.round(b.cy * srcH / PROC_H - 24)));
        try {
          hctx.drawImage(src, rx, ry, 48, 48, 0, 0, 48, 48);
          const hd = hctx.getImageData(0, 0, 48, 48).data;
          let nb = 0, nc = 0;
          for (let q = 0; q < hd.length; q += 4) {
            const v = Math.max(hd[q], hd[q + 1], hd[q + 2]);
            if (v >= S.threshold) nb++; if (v >= 250) nc++;
          }
          b.hisat = nb >= 8 ? nc / nb : (nb >= 2 ? Math.min(1, nc / 6) : 0);  /* v24: малые ядра (дальняя линза 2–8 px) */
          /* v25: контраст ядро/окружение — линза в тёмном barrel'е, диффузная точка
             на светлом. Ядро = максимум в окне cd≤8 (малое ядро не разбавляется
             фоном); кольцо — адаптивно к оценке радиуса блоба в нативных px. */
          let mx = 0, ring = 0, rn = 0;
          const rC = Math.max(2, Math.min(12, Math.ceil(Math.max(b.w, b.h) * srcW / PROC_W / 2)));
          for (let yy = 0; yy < 48; yy += 2) for (let xx = 0; xx < 48; xx += 2) {
            const v = Math.max(hd[(yy * 48 + xx) * 4], hd[(yy * 48 + xx) * 4 + 1], hd[(yy * 48 + xx) * 4 + 2]);
            const cd = Math.max(Math.abs(xx - 24), Math.abs(yy - 24));
            if (cd <= 8) { if (v > mx) mx = v; }
            else if (cd >= rC + 2 && cd <= rC + 9) { ring += v; rn++; }
          }
          const cc = rn ? mx / (ring / rn + 12) : 0;
          if (cc > (b.contr || 0)) b.contr = cc;  /* не затираем контраст nativeCores */
        } catch (e) { b.hisat = 0; }
      }
    }
    /* v136: эталон поверхности кадра для правила «меньше любого блика» */
    { let szs = [];
      for (const b of blobs) { const c = Math.max(b.w || 0, b.h || 0); if (c > 0) szs.push(c); }
      for (const tr of tracker.values()) { const c = Math.max(tr.w || 0, tr.h || 0); if (c > 0) szs.push(c); }
      szs = szs.sort((a, b) => a - b);
      window.__blobCount = szs.length;
      window.__medBlob = szs.length ? szs[(szs.length / 2) | 0] : 0;
      window.__medConf = szs.length >= 3;
    }
    updateTracker(blobs, phaseOn, performance.now());
    scanStep(blobs, phaseOn, img);
    drawOverlay(performance.now());
  }

  
/* v24-харнесс: перекрываем banner/addLog/beep ПОСЛЕ чанка (в чанке есть свой banner) */
banner = function (t) { if (t) banners.push(String(t).slice(0, 60)); };
addLog = function (ts, t, lvl) { logs.push(String(t).slice(0, 160)); };
beep = function (f) { beeps.push(f); };

let TS = 1000;
function runFrames(n, o) {
  Object.assign(SCENE, { s: o.s0 || 0, glint: o.glint, phase: false,
    gw: o.gw || 3, gh: o.gh || 4, gpk: o.gpk || 240, hi: o.hi === undefined ? 0.1 : o.hi,
    gy: o.gy || 50, natOnly: !!o.natOnly, sector: o.sector || 20, nsz: o.nsz || 3, surr: o.surr || '' });
  for (let f = 0; f < n; f++) {
    SCENE.phase = ((f / 7) | 0) % 2 === 0;
    S.torch = SCENE.phase;
    let mv = o.move || 0;
    if (o.osc) mv += ((((f / 15) | 0) % 2) ? -o.osc : o.osc);
    SCENE.s += mv;
    TS += 100;
    loop(TS);
  }
}
function reset4(scan) {
  S.running = true; S.gmag = 0; S.stillMs = 0; S.stillAck = false; S.stillChk = 0;
  S.lastStillTs = 0; tracker.clear(); banners = []; logs = []; beeps = [];
  S.scanOn = !!scan; S.mode = 'blink'; S.pos = null;
  S.pOn = S.pOff = null; S.pox = S.poy = 0; S.pcur = S.pcurY = undefined;
  S.pcurArr = []; S.netMo = 0; S.pmiss = 0; S.pd = S.pdy = 0; S.travel = 0;
  if (scan) resetScan();
}
let fail = 0;
function check(name, cond, extra) { console.log(cond ? 'OK ' : 'FAIL', name, extra || ''); if (!cond) fail++; }

/* ═══ РЕГРЕССЫ v23 ═══ */
/* A: ЛИНЗА PROC-видимая, проход (move 1.2 + осц 0.8) → red + бип */
reset4(true);
S.scanT0 = performance.now() - 10000;
runFrames(140, { glint: 'lens', gpk: 255, hi: 0.6, gw: 4, gh: 4, move: 1.2, osc: 0.8, s0: -60 });
let kinds = [...scanCells.values()].filter(c => c.kind).map(c => c.kind);
check('A линза-проход: карта red', kinds.includes('red'), 'kinds=' + JSON.stringify(kinds.slice(0, 4)));
check('A линза-проход: бип 1560', beeps.includes(1560), 'beeps=' + JSON.stringify(beeps.slice(0, 3)));

/* B: ХРОМ (сектор 40px), длинный проход → НЕ red, НЕТ бипа */
reset4(true);
S.scanT0 = performance.now() - 10000;
runFrames(140, { glint: 'chrome', gpk: 255, hi: 0.7, gw: 4, gh: 4, move: 1.2, osc: 0.8, s0: -60 });
kinds = [...scanCells.values()].filter(c => c.kind).map(c => c.kind);
check('B хром-сектор: НЕ red', !kinds.includes('red'), 'kinds=' + JSON.stringify(kinds.slice(0, 4)));
check('B хром-сектор: бипов НЕТ', beeps.length === 0, 'beeps=' + JSON.stringify(beeps));

/* C: ГЛЯНЦЕВАЯ СТЕНА → НЕ red, gloss-лог стены */
reset4(true);
S.scanT0 = performance.now() - 10000;
runFrames(140, { glint: 'glosswall', gpk: 244, hi: 0.15, gw: 12, gh: 12, move: 1.2, osc: 0.8, s0: -60 });
kinds = [...scanCells.values()].filter(c => c.kind).map(c => c.kind);
check('C глянцевая стена: НЕ red', !kinds.includes('red'), 'kinds=' + JSON.stringify(kinds.slice(0, 4)));
check('C глянцевая стена: осторожный лог отражения', logs.some(l => l.indexOf('возможен поверхностный блик') >= 0), 'logs=' + JSON.stringify(logs.slice(0, 3)));

/* D: LED → led, бипов нет */
reset4(true);
S.scanT0 = performance.now() - 10000;
runFrames(140, { glint: 'led', move: 1.2, osc: 0.8, s0: -60 });
kinds = [...scanCells.values()].filter(c => c.kind).map(c => c.kind);
check('D LED: kind led, бипов нет', kinds.includes('led') && beeps.length === 0, 'kinds=' + JSON.stringify(kinds.slice(0, 4)));

/* E: ЧИСТО → баннер */
reset4(true);
S.scanT0 = performance.now() - 10000;
runFrames(140, { glint: 'none', move: 1.2, osc: 0.8, s0: -60 });
check('E чисто: баннер сообщает, что кандидаты не отмечены', banners.some(b => b.indexOf('устойчивых оптических кандидатов') >= 0), 'banners=' + JSON.stringify(banners));

/* F1: ХРОМ, узкий сектор 16px, проход 168px → chrome, тишина */
reset4(true);
S.scanT0 = performance.now() - 10000;
runFrames(140, { glint: 'chrome', gpk: 255, hi: 0.7, gw: 4, gh: 4, move: 1.2, osc: 0.8, s0: -20 });
kinds = [...scanCells.values()].filter(c => c.kind).map(c => c.kind);
check('F1 хром-узкий-сектор: НЕ red, тишина', !kinds.includes('red') && beeps.length === 0, 'kinds=' + JSON.stringify(kinds.slice(0, 4)));

/* F2: ЛИНЗА, широкий взмах (~90px) → red + бип */
reset4(true);
S.scanT0 = performance.now() - 10000;
runFrames(160, { glint: 'lens', gpk: 255, hi: 0.6, gw: 4, gh: 4, osc: 6 });
kinds = [...scanCells.values()].filter(c => c.kind).map(c => c.kind);
check('F2 линза-широкий-сектор: карта red', kinds.includes('red'), 'kinds=' + JSON.stringify(kinds.slice(0, 4)));
check('F2 линза-широкий-сектор: бип 1560', beeps.includes(1560), 'beeps=' + JSON.stringify(beeps.slice(0, 3)));

/* G: НЕ-скан: линза + осц → мгновенный 1560 (параллакс-гейт net≥8) */
reset4(false);
runFrames(80, { glint: 'lens', gpk: 255, hi: 0.6, gw: 4, gh: 4, osc: 2.5 });
check('G не-скан: мгновенный бип 1560', beeps.includes(1560), 'beeps=' + JSON.stringify(beeps.slice(0, 3)));

/* H: НЕ-скан: статичная тусклая линза → still-ack 880 + подсказка */
reset4(false);
runFrames(80, { glint: 'lens', gpk: 245, hi: 0.05, gw: 3, gh: 3 });
check('H не-скан статика: still-ack 880', beeps.includes(880), 'beeps=' + JSON.stringify(beeps.slice(0, 3)));
check('H не-скан статика: подсказка «сдвиньте»', logs.some(l => l.indexOf('двиньте') >= 0), 'logs=' + JSON.stringify(logs.slice(0, 3)));

/* I: В скане: статичная линза → тишина */
reset4(true);
S.scanT0 = performance.now() - 10000;
runFrames(80, { glint: 'lens', gpk: 245, hi: 0.05, gw: 3, gh: 3 });
check('I в скане статика: полная тишина', beeps.length === 0, 'beeps=' + JSON.stringify(beeps));

/* ═══ НОВОЕ v24: ДИСТАНЦИЯ (нативная линза, PROC-невидима) ═══ */
/* L: СКАН, линза@дистанции (нативное ядро 3×3, PROC=90), медленный проход 0.45 → red + бип */
reset4(true);
S.scanT0 = performance.now() - 10000;
runFrames(160, { glint: 'lens', gpk: 255, hi: 0.6, gw: 4, gh: 4, move: 0.45, s0: -20, natOnly: true });
kinds = [...scanCells.values()].filter(c => c.kind).map(c => c.kind);
check('L линза@дистанции: карта red', kinds.includes('red'), 'kinds=' + JSON.stringify(kinds.slice(0, 4)) + ' covr=' + (((S.covHi||0)-(S.covLo||0))).toFixed(0) + ' travel=' + S.travel.toFixed(0));
check('L линза@дистанции: бип 1560', beeps.includes(1560), 'beeps=' + JSON.stringify(beeps.slice(0, 3)));

/* M: НЕ-скан (blink), линза@дистанции + движение → 1560 (раньше gpk<1.2 навсегда) */
reset4(false);
runFrames(100, { glint: 'lens', gpk: 255, hi: 0.6, gw: 4, gh: 4, move: 0.45, s0: -20, natOnly: true });
check('M blink линза@дистанции: бип 1560', beeps.includes(1560), 'beeps=' + JSON.stringify(beeps.slice(0, 3)));

/* N: НЕ-скан (blink), линза@дистанции СТАТИКА → still-ack 880 */
reset4(false);
runFrames(80, { glint: 'lens', gpk: 255, hi: 0.6, gw: 4, gh: 4, natOnly: true });
check('N blink статика@дистанции: 880', beeps.includes(880), 'beeps=' + JSON.stringify(beeps.slice(0, 3)));

/* O: СКАН, ХРОМ@дистанции (нативное ядро, сектор 24px), проход 60px → chrome, тишина */
reset4(true);
S.scanT0 = performance.now() - 10000;
runFrames(140, { glint: 'chrome', gpk: 255, hi: 0.7, gw: 4, gh: 4, move: 0.45, s0: 30, natOnly: true, sector: 10 });
kinds = [...scanCells.values()].filter(c => c.kind).map(c => c.kind);
check('O хром@дистанции: НЕ red, тишина', !kinds.includes('red') && beeps.length === 0, 'kinds=' + JSON.stringify(kinds.slice(0, 4)));

/* ═══ НОВОЕ v25: КОНТРАСТ BARREL + 1px ═══ */
/* P: СКАН, белая диффузная точка на светлом фоне (мигает+широкий сектор+малая) → НЕ red, тишина */
reset4(true);
S.scanT0 = performance.now() - 10000;
runFrames(160, { glint: 'whitespeck', gpk: 255, hi: 0.05, gw: 3, gh: 3, move: 0.45, s0: -20, surr: 'light' });
kinds = [...scanCells.values()].filter(c => c.kind).map(c => c.kind);
check('P белая-точка: НЕ red, тишина', !kinds.includes('red') && beeps.length === 0, 'kinds=' + JSON.stringify(kinds.slice(0, 4)) + ' beeps=' + JSON.stringify(beeps));

/* P2: blink + движение, белая точка → НЕТ 1560 (только оранж) */
reset4(false);
runFrames(100, { glint: 'whitespeck', gpk: 255, hi: 0.05, gw: 3, gh: 3, osc: 2.5, surr: 'light' });
check('P2 blink белая-точка: нет 1560', !beeps.includes(1560), 'beeps=' + JSON.stringify(beeps.slice(0, 3)));

/* Q: СКАН, линза@дистанции 1px (персистентность) → red + бип */
reset4(true);
S.scanT0 = performance.now() - 10000;
runFrames(160, { glint: 'lens', gpk: 255, hi: 0.6, gw: 4, gh: 4, move: 0.45, s0: -20, natOnly: true, nsz: 1 });
kinds = [...scanCells.values()].filter(c => c.kind).map(c => c.kind);
check('Q линза-1px@дистанции: карта red', kinds.includes('red'), 'kinds=' + JSON.stringify(kinds.slice(0, 4)) + ' covr=' + (((S.covHi||0)-(S.covLo||0))).toFixed(0));
check('Q линза-1px@дистанции: бип 1560', beeps.includes(1560), 'beeps=' + JSON.stringify(beeps.slice(0, 3)));

/* R: blink статика, линза-1px@дистанции → still-ack 880 */
reset4(false);
runFrames(80, { glint: 'lens', gpk: 255, hi: 0.6, gw: 4, gh: 4, natOnly: true, nsz: 1 });
check('R blink статика 1px: 880', beeps.includes(880), 'beeps=' + JSON.stringify(beeps.slice(0, 3)));

/* Continuous mode has no flash pulses: repeated detections must not be described
   as pulse response, though an orange candidate may still be shown. */
reset4(false);
S.mode = 'cont';
runFrames(80, { glint: 'lens', gpk: 255, hi: 0.6, gw: 4, gh: 4 });
const contHasCandidate = [...tracker.values()].some(t => classify(t) === 1);
check('CONT continuous glint remains candidate without false flash-response cue',
  contHasCandidate && !beeps.includes(880) &&
  !banners.some(x => x.indexOf('реагирует на вспышку') >= 0) &&
  !logs.some(x => x.indexOf('повторяемый отклик вспышки отмечен') >= 0),
  'candidate=' + contHasCandidate + ', banners=' + JSON.stringify(banners.slice(-2)) + ', logs=' + JSON.stringify(logs.slice(-2)));

/* ═══ v141: РАЗМЕР — ПОДСКАЗКА, НЕ ПОДТВЕРЖДЕНИЕ ═══ */
/* Статичный маленький блик на глянце и отсутствие импульсов вспышки
   недостаточны для красного статуса: размер меняется с дистанцией/поверхностью. */
S.mode = 'cont'; S.running = true;
const lensT = { cx: 96, cy: 72, w: 2.6, h: 2.4, pk: 252, area: 6, frames: 0, on: 0, off: 0,
  xa: 2, ya: 1, hits: 8, hisat: 0.5, contr: 6.0, cells: 1, rcells: 2, circ: 0.9 };
let lensRes = 0, firstRed = -1;
for (let f = 0; f < 14; f++) {
  lensT.frames++;
  window.__blobCount = 3; window.__medBlob = 13; window.__medConf = true; window.__maxBlob = 16; window.__minBlob = 2.2;
  lensRes = classify(lensT);
  if (lensRes === 2 && firstRed < 0) firstRed = f + 1;
}
check('X статичный маленький блик без импульсной проверки → НЕ красный', lensRes !== 2, 'res=' + lensRes);


/* X2: размер меньше других, но сам по себе не подтверждает камеру. */
const tinyT = { cx: 95, cy: 78, w: 1.2, h: 1.2, pk: 252, area: 3, frames: 0, on: 0, off: 0,
  xa: 1, ya: 1, hits: 7, hisat: 0.5, contr: 5.0, cells: 0, rcells: 1, circ: 0.9 };
let tinyRes = 0;
for (let f = 0; f < 10; f++) {
  tinyT.frames++;
  window.__blobCount = 4; window.__medBlob = 1.7; window.__medConf = true;
  window.__maxFrame = 2.1; window.__minBlob = 1.2;
  tinyRes = classify(tinyT);
  if (tinyRes === 2) break;
}
check('X2 размер 1.2 при медиане 1.7 без импульсной проверки → НЕ красный', tinyRes !== 2, 'res=' + tinyRes);


/* X3: камера + одна поверхность; отношение размеров — только подсказка без отклика вспышки. */
const duo = { cx: 60, cy: 40, w: 1.2, h: 1.2, pk: 250, area: 3, frames: 0, on: 0, off: 0,
  xa: 1, ya: 1, hits: 8, hisat: 0.5, contr: 5, cells: 0, rcells: 1, circ: 0.9 };
let duoRes = 0;
for (let f = 0; f < 10; f++) {
  duo.frames++;
  window.__blobCount = 2; window.__medBlob = 1.7; window.__medConf = false;
  window.__minBlob = 1.2; window.__maxFrame = 6.5;
  duoRes = classify(duo);
  if (duoRes === 2) break;
}
check('X3 камера + поверхность (2 блика), без импульсной проверки → НЕ красный', duoRes !== 2, 'res=' + duoRes);

/* Y2: второй блик того же размера, что и «камера», — это не линза */
const duo2 = { cx: 60, cy: 40, w: 6.0, h: 6.0, pk: 250, area: 12, frames: 0, on: 0, off: 0,
  xa: 1, ya: 1, hits: 8, hisat: 0.5, contr: 5, cells: 2, rcells: 6, circ: 0.9 };
let duo2Res = 0;
for (let f = 0; f < 10; f++) {
  duo2.frames++;
  window.__blobCount = 2; window.__medBlob = 6.0; window.__medConf = false;
  window.__minBlob = 6.0; window.__maxFrame = 6.5;
  duo2Res = classify(duo2);
  if (duo2Res === 2) break;
}
check('Y2 два одинаково крупных блика (нет «мельче») → НЕ красный', duo2Res !== 2, 'res=' + duo2Res);


/* W1: камера с другого масштаба остаётся подтверждаемой при сильном
   отклике вспышки; размер в сравнении кадра не является обязательным. */
const webT = { cx: 110, cy: 52, w: 2.4, h: 2.4, pk: 120, area: 6, frames: 0, on: 0, off: 0,
  xa: 2, ya: 2, hits: 9, hisat: 0.2, contr: 1.9, cells: 0, rcells: 2, circ: 0.85,
  ratio: 4.1, pkOn: 74, pkOff: 18, syncPct: 95, pmin: 0, pmax: 22, pymin: 0, pymax: 0,
  mframes: 5, rel: 100, gpk: 0, sx0: 100, sx1: 106, sy0: 50, sy1: 58 };
S.mode = 'blink'; S.demo = false; S.scanOn = false; S.netMo = 30;
let webRes = 0;
for (let f = 0; f < 20; f++) {
  webT.frames++; webT.on++;
  window.__blobCount = 2; window.__medBlob = 6.5; window.__medConf = false;
  window.__minBlob = 2.4; window.__maxFrame = 6.5; window.__maxBlob = 6.5;
  webRes = classify(webT);
  if (webRes === 2) break;
}
check('W1 веб-камера: синхронный отклик + движение + стабильность сцены → красный', webRes === 2, 'res=' + webRes);
S.mode = 'cont';

/* W2: фольга/хром — вспыхивает, но НЕ гаснет (pkOff 60) и крупная */
const foilT = { cx: 70, cy: 60, w: 9, h: 9, pk: 200, area: 40, frames: 14, on: 12, off: 2,
  xa: 2, ya: 2, hits: 14, hisat: 0.3, contr: 2.0, cells: 6, rcells: 12, circ: 0.5,
  ratio: 1.3, pkOn: 200, pkOff: 60, syncPct: 80 };
window.__blobCount = 3; window.__medBlob = 9; window.__medConf = true;
window.__minBlob = 9; window.__maxFrame = 12;
check('W2 фольга: светится и без вспышки → НЕ красный', classify(foilT) !== 2, 'res=' + classify(foilT));

/* FP1: зеркальный/фольговый блик тоже может быть ярким, маленьким и строго
   синхронным со вспышкой. Без измеримого сдвига телефона он остаётся кандидатом. */
S.mode = 'blink'; S.demo = false; S.scanOn = false; S.netMo = 0;
window.__blobCount = 3; window.__medBlob = 6; window.__minBlob = 2.6;
window.__maxFrame = 16; window.__maxBlob = 16;
const staticMirrorT = { cx: 70, cy: 60, w: 2.6, h: 2.4, pk: 252, area: 6, frames: 20,
  on: 10, off: 0, hits: 12, miss: 0, bmiss: 0, xa: 2, ya: 2,
  hisat: 0.45, contr: 4.0, cells: 2, rcells: 3, circ: 0.9,
  ratio: 1.3, pkOn: 180, pkOff: 0, pmin: 0, pmax: 0, pymin: 0, pymax: 0,
  mframes: 0, rel: 0, gpk: 0, sx0: 100, sx1: 100, sy0: 60, sy1: 60 };
const staticMirrorRes = classify(staticMirrorT);
check('FP1 отражатель: яркий малый блик и 10 импульсов, телефон неподвижен → НЕ красный',
  staticMirrorRes !== 2, 'res=' + staticMirrorRes);

/* TV1: близкий блик без отдельного surface-reference не veto-ится одним
   только размером: медиана или случайный набор мелких бликов не заменяют
   сравнение с крупной областью отражения. */
S.mode = 'blink'; S.demo = false; S.scanOn = false; S.netMo = 30;
window.__blobCount = 2; window.__medBlob = 8; window.__minBlob = 2.4;
window.__maxFrame = 16; window.__maxBlob = 16;
function makeTvCamera(w, h) {
  return { cx: 96, cy: 70, w, h, pk: 180, area: 30, frames: 20, on: 10, off: 0,
    hits: 14, miss: 0, bmiss: 0, xa: 3, ya: 3, hisat: 0.2, contr: 1.9,
    cells: 14, rcells: 18, circ: 0.85, ratio: 4.1, pkOn: 120, pkOff: 18,
    pmin: 0, pmax: 22, pymin: 0, pymax: 0, mframes: 5, rel: 100, gpk: 0,
    sx0: 100, sx1: 108, sy0: 60, sy1: 67 };
}
const tvFar = makeTvCamera(2.6, 2.4);
const tvFarRes = classify(tvFar);
check('TV1a камера на расстоянии: синхронность и стабильность сцены → красный',
  tvFarRes === 2, 'res=' + tvFarRes);
const tvNear = makeTvCamera(10.5, 7.0);
const tvNearRes = classify(tvNear);
check('TV1b камера крупнее из-за дистанции: без отдельной поверхности размер не veto-ит',
  tvNearRes === 2 && tvNear.sizeHint === 0 && tvNear.sizeVeto === 0,
  'res=' + tvNearRes + ', sizeHint=' + tvNear.sizeHint + ', veto=' + tvNear.sizeVeto);

/* SIZE1: сравнение с отдельной большой областью, а не с медианой случайных бликов.
   Коэффициент безразмерный: масштаб сцены можно увеличить, сохранив тот же вывод. */
window.__bigSurface = 24; window.__maxBlob = 24;
window.__medBlob = 1000; window.__blobCount = 1;  /* заведомо нерелевантные диагностические значения */
const tvSmallVsSurface = makeTvCamera(10.5, 7.0);
const tvSmallVsSurfaceRes = classify(tvSmallVsSurface);
check('SIZE1a кандидат существенно меньше отдельной крупной поверхности: остальные гейты могут пройти',
  tvSmallVsSurfaceRes === 2 && tvSmallVsSurface.sizeHint === 1 && tvSmallVsSurface.sizeVeto === 0 &&
  Math.abs(tvSmallVsSurface.sizeRatio - (10.5 / 24)) < 1e-9,
  'res=' + tvSmallVsSurfaceRes + ', ratio=' + tvSmallVsSurface.sizeRatio);
const tvLargeVsSurface = makeTvCamera(15.0, 14.0);
const tvLargeVsSurfaceRes = classify(tvLargeVsSurface);
check('SIZE1b кандидат не мал относительно крупной поверхности: veto блокирует красный путь',
  tvLargeVsSurfaceRes !== 2 && tvLargeVsSurface.sizeVeto === 1 &&
  Math.abs(tvLargeVsSurface.sizeRatio - 0.625) < 1e-9,
  'res=' + tvLargeVsSurfaceRes + ', ratio=' + tvLargeVsSurface.sizeRatio + ', veto=' + tvLargeVsSurface.sizeVeto);
const scaleWindow = { __bigSurface: 240 };
const scaleRule = new Function('window', 'SURFACE_SMALL_RATIO',
  'return function(t) { const me = Math.max(t.w || 0, t.h || 0); const surface = Number(window.__bigSurface) || 0; t.sizeReference = surface > 0 ? surface : 0; if (me <= 0 || surface <= 0) { t.sizeRatio = null; return false; } t.sizeRatio = me / surface; return t.sizeRatio <= SURFACE_SMALL_RATIO; };')(scaleWindow, 0.55);
const scaledSizeTrack = { w: 105, h: 70 };
const scaleInvariant = scaleRule(scaledSizeTrack);
check('SIZE1c одинаковое отношение при увеличении размеров сцены в 10 раз даёт тот же hint',
  scaleInvariant && Math.abs(scaledSizeTrack.sizeRatio - tvSmallVsSurface.sizeRatio) < 1e-9);
window.__bigSurface = 0;

/* SIZE2: размерный veto применяется и к кандидатным веткам cont/IR, не выдавая
   там недоступную синхронизацию со вспышкой. */
const oversizedCont = Object.assign({}, makeTvCamera(20, 18), { hits: 8, frames: 12 });
window.__bigSurface = 24; window.__maxBlob = 24; S.mode = 'cont';
const oversizedContRes = classify(oversizedCont);
check('SIZE2a continuous: крупный относительно поверхности объект не получает candidate-class',
  oversizedContRes === 0 && oversizedCont.sizeVeto === 1 && oversizedCont.contCand === 1);
const oversizedIr = Object.assign({}, makeTvCamera(20, 18), { hits: 14, miss: 0, frames: 20 });
S.mode = 'ir';
const oversizedIrRes = classify(oversizedIr);
check('SIZE2b IR: крупный относительно поверхности объект не получает strong-class',
  oversizedIrRes === 0 && oversizedIr.sizeVeto === 1);
S.mode = 'blink'; window.__bigSurface = 0; window.__maxBlob = 16;

/* NEG1: переставленные границы дают отрицательный signed-дрейф. Он не должен
   пройти проверку стабильности лишь потому, что отрицательное число <= 14. */
const negativeDriftT = Object.assign(makeTvCamera(5.4, 4.0), { sx0: 100, sx1: 60, sy0: 60, sy1: 67 });
const negativeDriftRes = classify(negativeDriftT);
check('NEG1 большой отрицательный signed-дрейф → НЕ стабилен и НЕ красный',
  !sceneStableOK(negativeDriftT) && negativeDriftRes !== 2,
  'stable=' + sceneStableOK(negativeDriftT) + ', res=' + negativeDriftRes);
const positiveDriftT = Object.assign(makeTvCamera(5.4, 4.0), { sx0: 60, sx1: 100, sy0: 30, sy1: 70 });
const positiveDriftRes = classify(positiveDriftT);
check('X5 большой положительный сценовый дрейф → НЕ стабилен и НЕ красный',
  !sceneStableOK(positiveDriftT) && positiveDriftRes !== 2,
  'stable=' + sceneStableOK(positiveDriftT) + ', res=' + positiveDriftRes);

/* X4: движение/стабильность и малый размер без отклика вспышки не дают красный. */
const walkT = { cx: 80, cy: 50, w: 2.2, h: 2.2, pk: 240, area: 5, frames: 12, on: 0, off: 0,
  xa: 5, ya: 3, sx0: 100, sx1: 103, sy0: 60, sy1: 61, hits: 12, hisat: 0.45, contr: 4,
  cells: 0, rcells: 1, circ: 0.9 };
window.__gPathX = 120; window.__gPathY = 15;
window.__blobCount = 3; window.__medBlob = 5; window.__medConf = true;
window.__minBlob = 2.2; window.__maxFrame = 11;
check('X4 стабильная точка при движении без отклика вспышки → НЕ красный', classify(walkT) !== 2, 'res=' + classify(walkT));

/* X5: блик ПЛЫВЁТ вместе со сценой (сценовый разброс 40 px) → не красный */
const driftT = Object.assign({}, walkT, { sx0: 60, sx1: 100, sy0: 30, sy1: 70, w: 0.9, h: 0.9, circ: 0.5, hisat: 0.1, contr: 1.1 });
window.__minBlob = 0.9;
check('X5 блик плывёт вместе с блеском → НЕ красный', classify(driftT) !== 2, 'res=' + classify(driftT));
window.__gPathX = 0; window.__gPathY = 0;

const wallT = { cx: 40, cy: 60, w: 14, h: 12, pk: 250, area: 160, frames: 20, on: 0, off: 0,
  xa: 2, ya: 1, hits: 9, hisat: 0.8, contr: 1.4, cells: 9, rcells: 12, circ: 0.9 };
window.__blobCount = 3; window.__medBlob = 13; window.__medConf = true; window.__maxBlob = 16; window.__minBlob = 1.8;
check('Y блик размером с поверхность → НЕ красный', classify(wallT) !== 2);

window.__blobCount = 1; window.__medBlob = 2.6; window.__medConf = false;
lensT.sizeRule = 0;
check('Z один блик в кадре (не с чем сравнивать) → правило размера молчит', classify(lensT) !== 2 || lensT.sizeRule !== 1);

/* M1: два соседних источника блика в одном кадре не должны удваивать
   счётчик одного трека — иначе синхронность и устойчивость набираются ложно. */
reset4(false);
S.nextId = 2; S.pcur = 0; S.pcurY = 0; S.netMo = 0; S.gmag = 0;
const oneTrack = { cx: 50, cy: 50, pcx: 50, pcy: 50, w: 2, h: 2, mean: 240, pk: 240,
  pmin: 0, pmax: 0, pymin: 0, pymax: 0, on: 1, off: 0, hits: 1, miss: 0, last: TS,
  alerted: false, rel: 0, frames: 0, mframes: 0, gpk: 0, hisat: 0, contr: 0, bmiss: 0, gloss: false };
tracker.set(1, oneTrack);
updateTracker([
  { cx: 50.5, cy: 50, w: 2, h: 2, mean: 240, pk: 240 },
  { cx: 57, cy: 50, w: 2, h: 2, mean: 240, pk: 240 }
], true, TS + 100);
check('M1 два близких блика создают два трека, один кадр не удваивает hits',
  tracker.size === 2 && oneTrack.hits === 2 && oneTrack.on === 2,
  'tracks=' + tracker.size + ', hits=' + oneTrack.hits + ', on=' + oneTrack.on);

console.log(fail === 0 ? '\nВСЕ СЦЕНАРИИ ПРОЙДЕНЫ' : '\nПРОВАЛОВ: ' + fail);
process.exit(fail ? 1 : 0);
