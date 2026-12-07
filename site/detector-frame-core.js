/* High-resolution optical-frame worker. The native helpers below are copied
   from the production Glare pipeline; diagnostic ROI fields never affect
   tracker/classifier decisions. */
(function (root) {
  const PROC_W = 192, PROC_H = 144;
  function createFrameRunner(detectorRunner) {
    if (!detectorRunner || typeof detectorRunner.run !== 'function') throw new Error('detector core required');
    let procCanvas = null, procCtx = null, roi48Canvas = null, roi48Ctx = null;
    let roiFullCanvas = null, roiFullCtx = null, roi48Pixels = new Uint8ClampedArray(48 * 48 * 4);
    let roi64Canvas = null, roi64Ctx = null;
    let S = {};
    let ncv = null, nctx = null, nLast = null, nLastW = 0, nLastH = 0;
    let nativeMask = null, nativeSeen = null, nativeStack = null, nativePoints = null, nativeScratchLength = 0;
    let darkSeenScratch = null, darkStackScratch = null, darkScratchLength = 0;
    const nativeCoreMeta = new WeakMap();
    let pending = null, epoch = null;
    let nativePersist = { n1: null, n1ph: undefined, dm: null };

    function ensureNativeScratch(length) {
      if (nativeScratchLength < length) {
        nativeMask = new Uint8Array(length);
        nativeSeen = new Uint8Array(length);
        nativeStack = new Int32Array(length);
        nativePoints = new Int32Array(length);
        nativeScratchLength = length;
      } else {
        nativeMask.fill(0, 0, length);
        nativeSeen.fill(0, 0, length);
      }
    }

    function ensureDarkScratch(length) {
      if (darkScratchLength < length) {
        darkSeenScratch = new Uint8Array(length);
        darkStackScratch = new Int32Array(length);
        darkScratchLength = length;
      } else darkSeenScratch.fill(0, 0, length);
    }

    function ensureCanvas(current, width, height, willReadFrequently) {
      if (!current || current.width !== width || current.height !== height) current = new OffscreenCanvas(width, height);
      const ctx = current.getContext('2d', willReadFrequently ? { willReadFrequently: true } : undefined);
      if (!ctx) throw new Error('OffscreenCanvas 2D context unavailable');
      return { canvas: current, ctx };
    }
    function edgeOK(cx, cy) { return cx >= 12 && cx <= PROC_W - 12 && cy >= 10 && cy <= PROC_H - 10; }
    function natPeak(cx, cy, radPx) {
      if (!nLast || !nLastW || !nLastH) return 0;
      const sx = nLastW / PROC_W, sy = nLastH / PROC_H;
      const r = Math.max(3, Math.round((radPx || 0) * 1.2));
      const x0 = Math.max(0, Math.round(cx * sx) - r), x1 = Math.min(nLastW - 1, Math.round(cx * sx) + r);
      const y0 = Math.max(0, Math.round(cy * sy) - r), y1 = Math.min(nLastH - 1, Math.round(cy * sy) + r);
      let mx = 0;
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
        const p = (y * nLastW + x) * 4;
        const v = Math.max(nLast[p], nLast[p + 1], nLast[p + 2]);
        if (v > mx) mx = v;
      }
      return mx;
    }
function nativeCores(srcv, blobs, pos, phaseOn) {
  const W = srcv.videoWidth || srcv.width, H = srcv.videoHeight || srcv.height;
  if (!W || !H || W > 2200) return;
  if (!ncv) { ncv = new OffscreenCanvas(W, H); nctx = ncv.getContext('2d', { willReadFrequently: true }); }
  if (ncv.width !== W || ncv.height !== H) { ncv.width = W; ncv.height = H; }
  try {
    { const z = (!S.demo && srcv.width) ? (S.zoom || 1) : 1;  /* v41: ncv в координатах кропа */
      if (z > 1) nctx.drawImage(srcv, (W - W / z) / 2, (H - H / z) / 2, W / z, H / z, 0, 0, W, H);
      else nctx.drawImage(srcv, 0, 0, W, H); }
    const d = nctx.getImageData(0, 0, W, H).data;
    nLast = d; nLastW = W; nLastH = H;   /* v102b: кадр для natPeak (признак ретрорефлектора) */
    const TH = 224;  /* v25: AR-покрытия линз */
    /* v78: НАТИВНЫЙ ПОИСК ЛИНЗЫ — ДО всех возвратов и ветвлений ниже.
       Он не зависит от пересвета и от тёмных островов: ищет мелкие яркие
       точки в полном кадре там, где сжатие в 192×144 их ещё не убило
       (замер: линза пик 255 на 1080×1920 доходит до конвейера как max 18). */
    /* v80: НАТИВНЫЙ ПОИСК — ТОЛЬКО КАК ДОПОЛНЕНИЕ, когда конвейер слеп.
       Замер на реальных фото владельца (фольга + глянцевая картина):
       675 ярких пятен, из них 533 маленьких — то есть «мелкий блик» НЕ
       отличает линзу от фольги. Значит нативный путь нельзя пускать на
       каждую яркую точку: он забивает трекер шумом (проверено: 10 ложных
       «камер» на синтетической стене). Он включается ТОЛЬКО когда обычный
       конвейер 192×144 не нашёл вообще ничего — это ровно случай далёкой
       слабой линзы, которую сжатие убивает (пик 255 → 18 в конвейере). */
    /* v93: НАТИВНЫЙ ПОИСК ВКЛЮЧАЕТСЯ ВСЕГДА, А НЕ ТОЛЬКО ПРИ СЛЕПОТЕ.
       Матрица поверхностей × диаметров объектива (6 поверхностей × 4
       диаметра) показала провал на 5 из 6 поверхностей: камера не
       находилась вообще. Причина в масштабе — конвейер 192×144 сжимает
       кадр 1080×1920 в 13 раз, и объектив диаметром 4–14 px превращается
       в 0.3–1 px, то есть исчезает. А обычный конвейер при этом видит
       крупные блики поверхности, поэтому флаг «слепоты» не срабатывал и
       нативный поиск не включался НИКОГДА на глянце, плитке, полу,
       окне и потолке.
       Нативный поиск сохраняет очень мелкие ядра, которые теряются при
       уменьшении кадра. Это только извлечение кандидатов: подтверждение
       всё равно требует повторяемого отклика вспышки и устойчивого трека;
       размер ядра не даёт красный статус сам по себе. */
    if (phaseOn && !S.scanOn) nativeBrightCores(d, W, H, blobs);
    const total = W * H;
    ensureNativeScratch(total);
    let ptsN = 0;
    for (let q = 0, i = 0; i < total; i++, q += 4) {
      if (d[q] >= TH || d[q + 1] >= TH || d[q + 2] >= TH) {
        nativeMask[i] = Math.max(d[q], d[q + 1], d[q + 2]);
        nativePoints[ptsN++] = i;
      }
    }
    /* v78: НАЙДЕНА СТРУКТУРНАЯ ОШИБКА. detectDarkIslands вызывался ДВАЖДЫ
       подряд (в ветке пересвета и после неё) — второй вызов дублировал все
       тёмные острова, и трекер получал по два блоба на объект. Оставлен
       один вызов. */
    detectDarkIslands(d, W, H, blobs, phaseOn);  /* v26: тёмные barrel-острова (работают и в пересвете) */
    /* ---- v75: ГЛАВНЫЙ ФИКС «камеру не находит» ----
       КОНВЕЙЕР 192×144 УБИВАЕТ МАЛЕНЬКУЮ ЛИНЗУ. Замер на чистой сцене:
         телефон 1080×1920, линза r=6 пик 255 → в 192×144 max = 18 (!)
         телефон 1080×1920, линза r=10 пик 255 → max = 32
         телефон 1280×720,  линза r=6            → max = 36
         телефон 640×480,   линза r=6            → max = 102
       Точечный блик при сжатии смешивается с чёрным фоном и теряет 85–95%
       яркости. Приложение искало точки ярче 225 там, где настоящая линза
       даёт 18–100, — ОНА БЫЛА НЕВИДИМА при любом пороге. Отсюда все жалобы
       «камеру не находит»: находились только КРУПНЫЕ пятна (стена, лампа),
       которые сжатие переживают.
       Решение: искать мелкие яркие точки в НАТИВНОМ разрешении, до сжатия.
       Дополнительно это отлично согласуется с признаком владельца «блик
       камеры маленький»: здесь размер честный, в нативных пикселях. */
    /* вызов перенесён ВЫШЕ (см. v78) — здесь оставлено пояснение */
    /* if (phaseOn && !S.scanOn) nativeBrightCores(d, W, H, blobs); */
    if (S.n1ph !== phaseOn) {  /* смена фазы — сброс карты персистентности микро-ядер */
      S.n1ph = phaseOn; if (!S.n1) S.n1 = new Map(); else S.n1.clear();
    }
    const dupCells = new Map();
    const indexBlob = blob => {
      const gx = Math.floor(blob.cx / 2), gy = Math.floor(blob.cy / 2), key = gx + ',' + gy;
      let bucket = dupCells.get(key);
      if (!bucket) { bucket = []; dupCells.set(key, bucket); }
      bucket.push(blob);
    };
    const hasNearbyBlob = (cx, cy) => {
      const gx = Math.floor(cx / 2), gy = Math.floor(cy / 2);
      for (let by = gy - 1; by <= gy + 1; by++) for (let bx = gx - 1; bx <= gx + 1; bx++) {
        const bucket = dupCells.get(bx + ',' + by);
        if (bucket) for (const blob of bucket)
          if (Math.abs(blob.cx - cx) <= 2 && Math.abs(blob.cy - cy) <= 2) return true;
      }
      return false;
    };
    for (const blob of blobs) indexBlob(blob);
    for (let pi = 0; pi < ptsN; pi++) {
      const i = nativePoints[pi];
      if (nativeSeen[i]) continue;
      let stackN = 0;
      const enqueueRun = (rowBase, x) => {
        let left = x, right = x;
        while (left > 0 && nativeMask[rowBase + left - 1]) left--;
        while (right + 1 < W && nativeMask[rowBase + right + 1]) right++;
        let fresh = false;
        for (let xx = left; xx <= right; xx++) if (!nativeSeen[rowBase + xx]) { fresh = true; break; }
        if (!fresh) return;
        for (let xx = left; xx <= right; xx++) if (!nativeSeen[rowBase + xx]) nativeSeen[rowBase + xx] = 1;
        nativeStack[stackN++] = rowBase + left;
      };
      enqueueRun(((i / W) | 0) * W, i % W);
      let minX = W, maxX = 0, minY = H, maxY = 0, area = 0, sb = 0, pk = 0;
      while (stackN) {
        const seed = nativeStack[--stackN], y = (seed / W) | 0, rowBase = y * W;
        let left = seed - rowBase, right = left;
        while (left > 0 && nativeMask[rowBase + left - 1]) left--;
        while (right + 1 < W && nativeMask[rowBase + right + 1]) right++;
        for (let x = left; x <= right; x++) {
          const j = rowBase + x;
          if (nativeSeen[j] === 2) continue;
          nativeSeen[j] = 2;
          area++;
          const v = nativeMask[j];
          sb += v; if (v > pk) pk = v;
          if (x < minX) minX = x; if (x > maxX) maxX = x;
          if (y < minY) minY = y; if (y > maxY) maxY = y;
        }
        for (const ny of [y - 1, y + 1]) if (ny >= 0 && ny < H) {
          const neighborBase = ny * W;
          for (let x = left; x <= right;) {
            const j = neighborBase + x;
            if (nativeMask[j] && !nativeSeen[j]) {
              enqueueRun(neighborBase, x);
              while (x <= right && nativeMask[neighborBase + x]) x++;
            } else x++;
          }
        }
        if (left === 0 && y > 0) enqueueRun((y - 1) * W, W - 1);
        if (right === W - 1 && y + 1 < H) enqueueRun((y + 1) * W, 0);
      }
      const bw = maxX - minX + 1, bh = maxY - minY + 1;
      /* v95: тот же принцип — близкая камера крупнее 12 px ядра.
         Блик поверхности в конвейере 192×144 много больше (десятки px
         ширины), так что 30 остаётся безопасным. */
      if (area !== 1 && (area < 2 || area > 400 || bw > 30 || bh > 30)) continue;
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
      const pcx = cx * PROC_W / W, pcy = cy * PROC_H / H;
      if (hasNearbyBlob(pcx, pcy)) continue;
      if (!edgeOK(pcx, pcy)) continue;  /* v48: край — не кандидат (нат-ядра) */
      const blob = { cx: pcx, cy: pcy, w: Math.max(1, bw * PROC_W / W), h: Math.max(1, bh * PROC_H / H),
        mean: 240, area: area, pk: pk, nat: true };
      nativeCoreMeta.set(blob, { minX, maxX, minY, maxY, sum: sb });
      blobs.push(blob); indexBlob(blob);
    }
  } catch (e) { /* демо/ограничение браузера — тихо пропускаем */ }
}

/* v26: тёмный остров (barrel) с ярким ядром. Фото-исследование: камера =
   ТЁМНАЯ компактная зона (корпус-баррель) с ярчайшим микроядром внутри
   ОСВЕЩЁННОГО пятна. Работает и в пересвете (близкая дистанция), где блик
   линзы растворяется в залитом пятне. Отверстия/тени/сучки БЕЗ яркого ядра
   не проходят вообще (ноль шума), LED отсекается тёмной фазой (нет пятна). */
/* v75: поиск МЕЛКИХ ЯРКИХ ТОЧЕК в нативном разрешении — до сжатия в 192×144.
   Сжатие смешивает точечный блик с фоном и гасит его на 85–95% (замер:
   линза r=6 пик 255 на 1080×1920 → max 18 в конвейере). Поэтому линза
   искалась там, где её физически нет. Здесь работаем с полным кадром.
   Признаки настоящей линзы, все три:
     1) компактное ядро: яркая область 2–40 нативных px (линза 2–20);
        крупное пятно стены/лампы даёт десятки-сотни px и отсеивается;
     2) яркость выше порога вспышки (линза ретрорефлекторна, возвращает
        луч обратно — 190+ даже в полутёмной комнате);
     3) резкая граница: ядро много ярче кольца вокруг (тёмный баррель).
   Блобы кладутся в общий массив в КООРДИНАТАХ конвейера 192×144, чтобы
   трекер, overlay и classify работали с ними как обычно. */
function nativeBrightCores(d, W, H, blobs) {
  const sw = W / PROC_W, sh = H / PROC_H;   /* масштаб натив → конвейер */
  let bestNat = null;   /* v80: единственный победитель кадра */
  /* порог: вспышка даёт линзе заметный прирост. База ниже конвейерной
     (225 в 192×144), потому что здесь яркость НЕ размыта даунскейлом. */
  const TH = S.evDim ? 110 : Math.max(120, (S.threshold || 165) - 30);   /* v81: под пик 171 у реального объектива */

  const step = Math.max(1, Math.round(sw / 4));  /* прореживание по масштабу: 1080 → шаг 2 */
  const cs = Math.max(4, Math.round(sw * 1.5));  /* размер клетки в нативных px */
  const gridW = Math.ceil(W / cs), gridH = Math.ceil(H / cs), gridN = gridW * gridH;
  const counts = new Uint16Array(gridN), sumX = new Int32Array(gridN), sumY = new Int32Array(gridN);
  const cellOrder = new Int32Array(gridN);
  let cellCount = 0;
  const peaks = new Uint8Array(gridN), minXs = new Int16Array(gridN), maxXs = new Int16Array(gridN);
  const minYs = new Int16Array(gridN), maxYs = new Int16Array(gridN);
  minXs.fill(32767); minYs.fill(32767); maxXs.fill(-1); maxYs.fill(-1);
  for (let y = 0; y < H; y += step) {
    const row = y * W, gy = (y / cs) | 0, gridRow = gy * gridW;
    for (let x = 0; x < W; x += step) {
      const q = (row + x) * 4;
      const v = d[q] > d[q + 1] ? (d[q] > d[q + 2] ? d[q] : d[q + 2]) : (d[q + 1] > d[q + 2] ? d[q + 1] : d[q + 2]);
      if (v < TH) continue;
      const index = gridRow + ((x / cs) | 0);
      if (!counts[index]) cellOrder[cellCount++] = index;
      counts[index]++; sumX[index] += x; sumY[index] += y;
      if (v > peaks[index]) peaks[index] = v;
      if (x < minXs[index]) minXs[index] = x; if (x > maxXs[index]) maxXs[index] = x;
      if (y < minYs[index]) minYs[index] = y; if (y > maxYs[index]) maxYs[index] = y;
    }
  }
  /* склейка соседних клеток: одна линза может лечь на границу */
  const cells = [], cellIndexByGrid = new Int32Array(gridN); cellIndexByGrid.fill(-1);
  for (let order = 0; order < cellCount; order++) {
    const index = cellOrder[order];
    cellIndexByGrid[index] = cells.length;
    const n = counts[index], sx = sumX[index], sy = sumY[index];
    cells.push({ n, sx, sy, cx: sx / n, cy: sy / n, pk: peaks[index],
      minX: minXs[index], maxX: maxXs[index], minY: minYs[index], maxY: maxYs[index] });
  }
  const used = new Uint8Array(cells.length);
  /* Preserve the original insertion order and centroid-based neighbor merge. */
  for (let i = 0; i < cells.length; i++) {
    if (used[i]) continue;
    const c0 = cells[i]; used[i] = 1;
    let n = c0.n, sx = c0.sx, sy = c0.sy, pk = c0.pk;
    let minX = c0.minX, maxX = c0.maxX, minY = c0.minY, maxY = c0.maxY;
    let cursor = i + 1;
    for (;;) {
      const cx = sx / n, cy = sy / n, radius = cs * 1.8;
      const minGX = Math.max(0, Math.floor((cx - radius) / cs)), maxGX = Math.min(gridW - 1, Math.floor((cx + radius) / cs));
      const minGY = Math.max(0, Math.floor((cy - radius) / cs)), maxGY = Math.min(gridH - 1, Math.floor((cy + radius) / cs));
      let next = -1;
      for (let gy = minGY; gy <= maxGY; gy++) for (let gx = minGX; gx <= maxGX; gx++) {
        const j = cellIndexByGrid[gy * gridW + gx];
        if (j < cursor || used[j] || (next >= 0 && j >= next)) continue;
        const c1 = cells[j];
        if (Math.abs(c1.cx - cx) <= radius && Math.abs(c1.cy - cy) <= radius) next = j;
      }
      if (next < 0) break;
      cursor = next + 1;
      const c1 = cells[next];
      used[next] = 1;
      n += c1.n; sx += c1.sx; sy += c1.sy;
      if (c1.pk > pk) pk = c1.pk;
      if (c1.minX < minX) minX = c1.minX; if (c1.maxX > maxX) maxX = c1.maxX;
      if (c1.minY < minY) minY = c1.minY; if (c1.maxY > maxY) maxY = c1.maxY;
    }
    const nx = sx / n, ny = sy / n;
    const bw = ((maxX - minX) / step | 0) + 1, bh = ((maxY - minY) / step | 0) + 1;  /* размер в пробованных px */
    /* 1) компактность: линза — точка. Крупные пятна (стена/лампа/зеркало) шире. */
    /* v95: ЛИМИТ 14 ОТСЕКАЛ БЛИЗКУЮ КАМЕРУ.
       Объектив вблизи даёт ядро 18.5 нативных px, и он вычёркивался как
       «крупное». При этом блик поверхности на тех же кадрах — 90–110 px,
       то есть разница пятикратная, и запас есть. Порог поднят до 40:
       камера любой дистанции проходит, а блики стены/окна (90+) по-прежнему
       отсеиваются. Правило владельца работает не «до 14 пикселей», а как
       ОТНОШЕНИЕ: ядро камеры в разы меньше блика поверхности. */
    if (bw > 40 || bh > 40) continue;
    /* 2) плотность: у линзы ядро сплошное */
    if (n / (bw * bh) < 0.4) continue;
    /* Score is a strict upper bound once a qualifying candidate exists. Skip
       ring sampling for candidates that cannot replace the current winner. */
    const score = pk - bw * bh * 0.5;
    if (bestNat && score <= bestNat.score) continue;
    /* 3) резкость: ядро ярко, кольцо вокруг темнее — тёмный баррель объектива */
    let ring = 0, rn = 0;
    const ro = Math.max(6, (bw + bh));
    for (let yy = Math.max(0, (ny - ro) | 0); yy < Math.min(H, ny + ro); yy += step * 2) {
      for (let xx = Math.max(0, (nx - ro) | 0); xx < Math.min(W, nx + ro); xx += step * 2) {
        const dd = Math.max(Math.abs(xx - nx), Math.abs(yy - ny));
        if (dd < Math.max(bw, bh) * 0.75) continue;
        ring += d[(yy * W + xx) * 4 + 0] | 0; rn++;
      }
    }
    const ringAvg = rn ? ring / rn : 0;
    /* v79: ПРИЗНАК РЕЗКОСТИ КРАЯ ОТКЛОНЁН. На синтетике он разделял (линза
       0.89 против мягкого пятна 0.25), но на НАСТОЯЩИХ фото владельца
       (photo_*_16-45-19.jpg) блеск фольги даёт резкость 0.90–0.95 — ВЫШЕ,
       чем у линзы: фольга отдаёт зеркальный блик с такой же ступенькой, а
       JPEG добавляет резкую кайму. На реальных данных признак не разделяет
       и работать не может. Отклонён, а не «подкручен»: подгонять порог под
       опровергнутую гипотезу — значит получить ложную уверенность. */
    const hardness = 1;
    const ringRel = ringAvg > 4 ? pk / ringAvg : (pk >= 150 ? 6 : 1);
    /* v94: ПРАВИЛО ВЛАДЕЛЬЦА ВМЕСТО «ЯРЧЕ ОКРУЖЕНИЯ».
       Матрица 6 поверхностей × 4 диаметра объектива показала провал на
       5 из 6 поверхностей, и причина вот здесь. Требование «ядро ярче
       кольца на 28» отбрасывало НАСТОЯЩИЙ объектив, если рядом бликует
       поверхность: замер — pk=212 при ring=201, разница 11 против
       требуемых 28. На глянце, плитке, ламинате, окне и потолке вокруг
       камеры всегда есть яркие разлитые блики, и проверка кольца
       вычёркивала её ВСЕГДА.
       Физика, на которую указал владелец: блик поверхности БОЛЬШОЙ, блик
       камеры МАЛЕНЬКИЙ. Значит сравнивать надо не яркость с окружением,
       а РАЗМЕР ядра. Крупное кольцо ярких пикселей уже отсортировано выше
       (bw/bh > 14 отсеивается), а здесь остаётся именно точечное ядро.
       Требование яркости оставляем мягким: ядро должно быть не темнее
       окружения (>= ring - 8), потому что объектив в тёмном барреле
       бывает ТУСКЛЕЕ соседних бликов, но никогда не «провалом» яркости. */
    if (pk + 8 < ringAvg) continue;   /* ядро темнее окружения — это тень/край, не линза */
    const cx = nx / sw, cy = ny / sh;   /* координаты конвейера 192×144 */
    if (!edgeOK(cx, cy)) continue;
    /* v80: ОДИН кандидат на кадр — самый яркий и компактный. На реальном
       фото владельца фольга даёт 533 мелких пятна; пускать их все в трекер
       значит получить 10 ложных «камер». Линзе хватает одного трека: она
       подтверждается миганием во времени, а не числом точек. */
    bestNat = { cx, cy, w: Math.max(1, bw * step / sw), h: Math.max(1, bh * step / sh), mean: pk, pk, score,
      area: Math.max(2, Math.round(2)), hisat: Math.min(1, (bw * bh) / 12),
      contr: Math.min(24, ringRel), circ: 1, sharp: 0, cellsLit: 0, nat: true, npx: bw * bh, hard: hardness };
  }
/* v80: единственный победитель кадра — в общий массив блобов */
  if (bestNat) blobs.push(bestNat);
}

function detectDarkIslands(d, W, H, blobs, phaseOn) {
  if (!phaseOn) return;
  const st = 2, GW = Math.ceil(W / st), GH = Math.ceil(H / st);
  if (!S.dm || S.dm.length !== GW * GH) S.dm = new Uint8Array(GW * GH);
  let nd = 0;
  for (let gy = 0; gy < GH; gy++) {
    const gridRow = gy * GW, pixelRow = gy * st * W * 4;
    for (let gx = 0; gx < GW; gx++) {
      const q = pixelRow + gx * st * 4;
      let v = d[q]; if (d[q + 1] > v) v = d[q + 1]; if (d[q + 2] > v) v = d[q + 2];
      const m = v < 80 ? 1 : 0;
      S.dm[gridRow + gx] = m; if (m) nd++;
    }
  }
  if (nd < 4) return;  /* v26b: тёмная комната с пятном — НЕ пропуск (острова именно там); фильтруют ядро+кольцо */
  ensureDarkScratch(GW * GH);
  const seen = darkSeenScratch, stack = darkStackScratch;
  for (let gi = 0; gi < GW * GH; gi++) {
    if (!S.dm[gi] || seen[gi]) continue;
    let stackN = 0; stack[stackN++] = gi; seen[gi] = 1;
    let minX = GW, maxX = 0, minY = GH, maxY = 0, area = 0, sb = 0;
    while (stackN) {
      const j = stack[--stackN], x = j % GW, y = (j / GW) | 0;
      area++;
      if (area <= 400) {
        const q = ((y * st) * W + x * st) * 4;
        sb += Math.max(d[q], d[q + 1], d[q + 2]);
        if (x < minX) minX = x; if (x > maxX) maxX = x;
        if (y < minY) minY = y; if (y > maxY) maxY = y;
      }
      /* Drain the whole component after crossing the cap so the remaining
         pixels are marked once, not re-flooded as hundreds of fake fragments. */
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        if (!dx && !dy) continue;
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || nx >= GW || ny < 0 || ny >= GH) continue;
        const nj = ny * GW + nx;
        if (S.dm[nj] && !seen[nj]) { seen[nj] = 1; stack[stackN++] = nj; }
      }
    }
    const cw = maxX - minX + 1, ch = maxY - minY + 1;
    if (area > 400 || area < 2 || area > 200 || cw > 28 || ch > 28) continue;  /* ≤56 нативных px */
    if (area / (cw * ch) < 0.35) continue;
    const nx0 = minX * st, nx1 = (maxX + 1) * st, ny0 = minY * st, ny1 = (maxY + 1) * st;
    let cx = 0, cy = 0, pk = 0;  /* ядро СТРОГО внутри острова, только пробованные пиксели
       (чётные координаты сетки — иначе (maxX+1)*st захватывает соседний яркий пиксель) */
    for (let y = ny0; y < ny1; y += st) {
      for (let x = nx0; x < nx1; x += st) {
        const q = (y * W + x) * 4;
        const v = Math.max(d[q], d[q + 1], d[q + 2]);
        if (v >= 224 && v > pk) { pk = v; cx = x; cy = y; }
      }
    }
    if (!pk) continue;  /* тёмное без ядра = отверстие/тень/сучок — не кандидат */
    let ring = 0, rn = 0;  /* окружение освещено (внутри пятна вспышки) */
    for (let y = Math.max(0, ny0 - 9); y <= Math.min(H - 1, ny1 + 9); y += 2) {
      for (let x = Math.max(0, nx0 - 9); x <= Math.min(W - 1, nx1 + 9); x += 2) {
        const ddx = Math.max(nx0 - x, x - nx1), ddy = Math.max(ny0 - y, y - ny1);
        const cd = Math.max(ddx, ddy);
        if (cd < 3 || cd > 9) continue;
        const q = (y * W + x) * 4;
        ring += Math.max(d[q], d[q + 1], d[q + 2]); rn++;
      }
    }
    if (rn < 6 || ring / rn < 130) continue;
    const contr = (ring / rn) / (sb / area + 12);
    const pcx = cx * PROC_W / W, pcy = cy * PROC_H / H;
    let dup = false;
    for (const b of blobs) if (Math.abs(b.cx - pcx) <= 2 && Math.abs(b.cy - pcy) <= 2) { dup = true; break; }
    if (dup) continue;
    if (!edgeOK(pcx, pcy)) return;  /* v48: край — не кандидат (тёмные острова) */
    blobs.push({ cx: pcx, cy: pcy, w: Math.max(1, (nx1 - nx0) * PROC_W / W), h: Math.max(1, (ny1 - ny0) * PROC_H / H),
      mean: 240, area: area, pk: 255, contr: Math.max(contr, 2.5), nat: true, isl: true });
  }
}
function analyzeBlobs48(src, blobs, S) {
  const srcW = src.width, srcH = src.height;
  const zz = (!S.demo && src.width) ? (S.zoom || 1) : 1;
  const holder = ensureCanvas(roi48Canvas, 48, 48, true); roi48Canvas = holder.canvas; roi48Ctx = holder.ctx;
  let fullPixels = zz === 1 && nLast && nLastW === srcW && nLastH === srcH ? nLast : null;
  if (!fullPixels && srcW && srcH && blobs.length >= 8) {
    try {
      const full = ensureCanvas(roiFullCanvas, srcW, srcH, true); roiFullCanvas = full.canvas; roiFullCtx = full.ctx;
      roiFullCtx.drawImage(src, 0, 0, srcW, srcH);
      fullPixels = roiFullCtx.getImageData(0, 0, srcW, srcH).data;
    } catch (e) { fullPixels = null; }
  }
  const cellSums = new Uint16Array(36), cellBright = new Uint8Array(36);
  const analyzeOne = b => {
    if (!srcW || !srcH) return;
    const coreMeta = nativeCoreMeta.get(b);
    if (coreMeta && nLast) {
      let nativeRing = 0, nativeRn = 0;
      for (let yy = Math.max(0, coreMeta.minY - 5); yy <= Math.min(nLastH - 1, coreMeta.maxY + 5); yy += 2) {
        for (let xx = Math.max(0, coreMeta.minX - 5); xx <= Math.min(nLastW - 1, coreMeta.maxX + 5); xx += 2) {
          const ddx = Math.max(coreMeta.minX - xx, xx - coreMeta.maxX);
          const ddy = Math.max(coreMeta.minY - yy, yy - coreMeta.maxY);
          const cd = Math.max(ddx, ddy);
          if (cd < 2 || cd > 5) continue;
          const q = (yy * nLastW + xx) * 4;
          nativeRing += Math.max(nLast[q], nLast[q + 1], nLast[q + 2]); nativeRn++;
        }
      }
      const nativeContr = nativeRn ? (coreMeta.sum / b.area) / (nativeRing / nativeRn + 12) : 0;
      if (nativeContr > (b.contr || 0)) b.contr = nativeContr;
    }
    const bvx = (srcW - srcW / zz) / 2 + b.cx * (srcW / zz) / PROC_W;
    const bvy = (srcH - srcH / zz) / 2 + b.cy * (srcH / zz) / PROC_H;
    const rx = Math.max(0, Math.min(srcW - 48, Math.round(bvx - 24)));
    const ry = Math.max(0, Math.min(srcH - 48, Math.round(bvy - 24)));
    try {
      let hd, patchOffset = 0, patchStride = 48 * 4;
      if (fullPixels) {
        hd = fullPixels;
        patchOffset = (ry * srcW + rx) * 4;
        patchStride = srcW * 4;
      } else {
        roi48Ctx.drawImage(src, rx, ry, 48, 48, 0, 0, 48, 48);
        roi48Pixels.set(roi48Ctx.getImageData(0, 0, 48, 48).data);
        hd = roi48Pixels;
      }
      cellSums.fill(0); cellBright.fill(0);
      let nb = 0, nc = 0, rs = 0, bs = 0, cn2 = 0;
      const rNat = Math.max(b.w, b.h) * srcW / PROC_W / zz / 2;  /* v41: радиус ядра в нативных px (кроп) */
      /* v32: уровни насыщенности по ЖИВЫМ фото людей (не сток): реальный блик
         на ручном видео мягкий — 230–238 расплывом; малые AR-ядра 224+,
         средние (мягкий фокус/близкая дистанция) 232+, большие зеркала — 250 */
      const sat = rNat <= 8 ? 224 : (rNat <= 16 ? 232 : 250);
      /* v76: ПОРОГИ ОТНОСИТЕЛЬНО ПИКА САМОГО БЛИКА.
         Абсолютный порог 225 означал, что тусклый блик (пик 190–220 —
         обычное дело на расстоянии в полутёмной комнате) не давал НИ
         ОДНОГО пикселя в «ядре», hisat = 0, coreOK всегда false —
         подтверждение не срабатывало никогда, сколько ни держи.
         Для ярких бликов (пик ≥ порога) поведение НЕ меняется: там
         условия остаются ровно прежними. Меняется только тусклый
         случай, где раньше получался бесполезный ноль. */
      let pk48 = 0;
      for (let yy = 0; yy < 48; yy++) {
        let q = patchOffset + yy * patchStride;
        for (let xx = 0; xx < 48; xx++, q += 4) {
          const v0 = Math.max(hd[q], hd[q + 1], hd[q + 2]); if (v0 > pk48) pk48 = v0;
        }
      }
      const dimBlob = pk48 < S.threshold;
      const coreTh = dimBlob ? Math.max(165, pk48 - 35) : S.threshold;
      const satTh = dimBlob ? Math.max(180, pk48 - 15) : sat;
      const hasPeak = (b.pk || 0) > 0, halfPeak = hasPeak ? b.pk * 0.5 : Infinity;
      for (let yy = 0; yy < 48; yy++) {
        let q = patchOffset + yy * patchStride;
        for (let xx = 0; xx < 48; xx++, q += 4) {
        const v = Math.max(hd[q], hd[q + 1], hd[q + 2]);
        if (v >= coreTh) nb++; if (v >= satTh) nc++;
        const cellIndex = (yy >> 3) * 6 + (xx >> 3);
        cellSums[cellIndex] += v;
        if (hasPeak && v >= halfPeak) cellBright[cellIndex]++;
        /* v31: хрома AR-покрытия (живые фото: блик линзы под холодной вспышкой
           синее на B-R ~ +9..+17; нейтральный блеск глянца — R≈B). Только
           ненасыщенные пиксели — в клиппинге цвета нет. */
        if (v > 170 && v < 251) { rs += hd[q]; bs += hd[q + 2]; cn2++; }
        }
      }
      b.blu = cn2 >= 4 ? (bs - rs) / cn2 : 0;
      b.hisat = nb >= 8 ? nc / nb : (nb >= 2 ? Math.min(1, nc / 6) : 0);  /* v24: малые ядра (дальняя линза 2–8 px) */
      /* v74 (владелец): ГЛАВНЫЙ РАЗМЕРНЫЙ ПРИЗНАК. Скрытая камера даёт
         КРОШЕЧНЫЙ блик: линза 2–8 px в НАТИВНОМ разрешении. Стена, картина,
         зеркало, лампа, люстра дают пятна в 5–10 раз крупнее. Раньше размер
         мерили в 192×144 — там и линза, и стена сжимались до 4 px и были
         неотличимы (калибровка: стена w=4 area=16 проходила как «камера»).
         Здесь считаем долю ЯРКИХ клеток сетки 8×8 в окне 48×48 нативных px:
         у линзы ядро точечное (≤3 клетки), у крупного пятна ярко всё (≥20).
         Сетка, а не пиксели: одиночный порог 224 обманывается юбкой
         градиента, клетка усредняет и меряет реальную ПЛОЩАДЬ свечения. */
      let cellsLit = 0;
      for (let ci = 0; ci < 36; ci++) if (cellSums[ci] / 64 >= S.threshold) cellsLit++;
      b.cellsLit = cellsLit;
      /* v100: ядро оценивается по числу ярких клеток относительно собственного пика,
         а cellsLit — по средней яркости окна. Сохраняем прежние меры без повторных проходов. */
      let rcells = 0;
      if (hasPeak) for (let ci = 0; ci < 36; ci++) if (cellBright[ci] >= 40) rcells++;
      b.rcells = rcells;
      /* v75: размер в НАТИВНЫХ пикселях. cellsLit насыщается, когда ядро
         крупнее ~32 натив (всё окно горит) — тогда судим по радиусу.
         Линза скрытой камеры и с 0.5 м остаётся крошечной:
         детекция телефона берёт её как 2–20 натив (2–5 px в 192×144).
         Стена/лампа/зеркало при том же масштабе ×5: 50–150 натив. */
      b.rad = Math.max(b.w || 0, b.h || 0) * srcW / PROC_W / zz / 2;
      /* v25: контраст ядро/окружение — линза в тёмном barrel'е, диффузная точка
         на светлом. Ядро = максимум в окне cd≤8 (малое ядро не разбавляется
         фоном); кольцо — адаптивно к оценке радиуса блоба в нативных px. */
      let mx = 0, ring = 0, rn = 0;
      const rC = Math.max(2, Math.min(12, Math.ceil(Math.max(b.w, b.h) * srcW / PROC_W / 2)));
      for (let yy = 0; yy < 48; yy += 2) {
        let q = patchOffset + yy * patchStride;
        for (let xx = 0; xx < 48; xx += 2, q += 8) {
          const v = Math.max(hd[q], hd[q + 1], hd[q + 2]);
          const cd = Math.max(Math.abs(xx - 24), Math.abs(yy - 24));
          if (cd <= 8) { if (v > mx) mx = v; }
          else if (cd >= rC + 2 && cd <= rC + 9) { ring += v; rn++; }
        }
      }
      const cc = rn ? mx / (ring / rn + 12) : 0;
      if (cc > (b.contr || 0)) b.contr = cc;  /* не затираем контраст nativeCores */
    } catch (e) { b.hisat = 0; }
  };
  const scoreBlob = b => (((b.hisat || 0) >= 0.4 && (b.contr || 0) >= 1.8 ? 2000 : 0) +
    (b.sharp ? 1000 : 0) + b.pk - 40 * Math.max(0, b.area - 6));
  const scoreInputsValid = !S.scanOn && blobs.length > 25 && blobs.every(b =>
    Number.isFinite(b.pk) && Number.isFinite(b.area));
  let analyzed;
  if (scoreInputsValid) {
    const ordered = blobs.map((blob, index) => ({ blob, index,
      upper: (blob.sharp ? 1000 : 0) + blob.pk - 40 * Math.max(0, blob.area - 6) + 2000 }));
    if (ordered.every(item => Number.isFinite(item.upper))) {
      ordered.sort((a, b) => b.upper - a.upper || a.index - b.index);
      const top = [];
      analyzed = [];
      for (let ci = 0; ci < ordered.length; ci++) {
        const item = ordered[ci];
        analyzeOne(item.blob); analyzed.push(item.blob);
        const candidate = { index: item.index, score: scoreBlob(item.blob) };
        let at = top.findIndex(current => candidate.score > current.score ||
          (candidate.score === current.score && candidate.index < current.index));
        if (at < 0) at = top.length;
        if (at < 12) { top.splice(at, 0, candidate); if (top.length > 12) top.length = 12; }
        if (top.length === 12) {
          const floor = top[11].score, boundaryIndex = top[11].index, next = ordered[ci + 1];
          if (!next || next.upper < floor || (next.upper === floor && next.index > boundaryIndex)) break;
        }
      }
    }
  }
  if (!analyzed) {
    analyzed = blobs.slice();
    for (const blob of analyzed) analyzeOne(blob);
  }
  return analyzed;
}

    function topEnrichmentBlobs(input, limit) {
      const top = [];
      for (let index = 0; index < input.length; index++) {
        const blob = input[index];
        const score = (((blob.hisat || 0) >= 0.4 && (blob.contr || 0) >= 1.8 ? 2000 : 0) +
          (blob.sharp ? 1000 : 0) + (Number(blob.pk) || Number(blob.mean) || 0) -
          40 * Math.max(0, (Number(blob.area) || 0) - 6));
        let at = top.findIndex(item => score > item.score || (score === item.score && index < item.index));
        if (at < 0) at = top.length;
        if (at < limit) { top.splice(at, 0, { blob, index, score }); if (top.length > limit) top.length = limit; }
      }
      return top.map(item => item.blob);
    }

    function measureROI(bitmap, map, targets) {
      if (!targets || !targets.length) return [];
      const width = bitmap.width, height = bitmap.height;
      const W = Math.min(64, width), H = Math.min(64, height);
      const holder = ensureCanvas(roi64Canvas, 64, 64, true); roi64Canvas = holder.canvas; roi64Ctx = holder.ctx;
      const results = [];
      for (const target of targets.slice(0, 3)) {
        const sx0 = map.sx + ((target.cx - map.dx) / map.dw) * map.sw;
        const sy0 = map.sy + ((target.cy - map.dy) / map.dh) * map.sh;
        const sx = Math.max(0, Math.min(width - W, Math.round(sx0 - W / 2)));
        const sy = Math.max(0, Math.min(height - H, Math.round(sy0 - H / 2)));
        roi64Ctx.clearRect(0, 0, 64, 64);
        roi64Ctx.drawImage(bitmap, sx, sy, W, H, 0, 0, 64, 64);
        const pixels = roi64Ctx.getImageData(0, 0, 64, 64).data;
        const coreScale = Math.max(map.sw / map.dw, map.sh / map.dh);
        const coreR = Math.max(1, Math.min(9, Math.round(Math.max(target.w || 1, target.h || 1) * coreScale * 0.5)));
        let corePeak = 0, chromaSum = 0, blueRed = 0, greenRed = 0, colorN = 0;
        let edgeSum = 0, edgeN = 0, lapSum = 0, lapSq = 0, lapN = 0;
        const lumAt = (x, y) => {
          const p = (y * 64 + x) * 4;
          return pixels[p] * 0.299 + pixels[p + 1] * 0.587 + pixels[p + 2] * 0.114;
        };
        for (let y = 0; y < 64; y++) for (let x = 0; x < 64; x++) {
          const p = (y * 64 + x) * 4;
          const r = pixels[p], g = pixels[p + 1], b = pixels[p + 2];
          const value = Math.max(r, g, b), dx = x - 32, dy = y - 32, radius = Math.hypot(dx, dy);
          if (radius <= coreR + 1 && value > corePeak) corePeak = value;
          if (radius >= coreR + 3 && radius <= 22 && value > 20 && value < 250) {
            chromaSum += value - Math.min(r, g, b); blueRed += b - r; greenRed += g - r; colorN++;
          }
          if (x > 0 && x < 63 && y > 0 && y < 63 && radius >= Math.max(1, coreR - 2) && radius <= coreR + 8) {
            const gx = (lumAt(x + 1, y) - lumAt(x - 1, y)) * 0.5;
            const gy = (lumAt(x, y + 1) - lumAt(x, y - 1)) * 0.5;
            edgeSum += Math.hypot(gx, gy); edgeN++;
            const lap = lumAt(x - 1, y) + lumAt(x + 1, y) + lumAt(x, y - 1) + lumAt(x, y + 1) - 4 * lumAt(x, y);
            lapSum += lap; lapSq += lap * lap; lapN++;
          }
        }
        const lapMean = lapN ? lapSum / lapN : 0;
        results.push({ trackId: target.id, cropX: sx, cropY: sy, cropWidth: W, cropHeight: H,
          corePeak, annulusChromaMean: colorN ? chromaSum / colorN : null,
          annulusBlueMinusRed: colorN ? blueRed / colorN : null,
          annulusGreenMinusRed: colorN ? greenRed / colorN : null,
          edgeGradientMean: edgeN ? edgeSum / edgeN : null,
          edgeLaplacianVariance: lapN ? Math.max(0, lapSq / lapN - lapMean * lapMean) : null,
          diagnosticOnly: true });
      }
      return results;
    }

    function beginFrame(bitmap, options) {
      if (pending) throw new Error('frame already in flight');
      if (!bitmap || !bitmap.width || !bitmap.height) throw new Error('invalid ImageBitmap');
      if (options.epoch !== epoch) { epoch = options.epoch; nativePersist = { n1: null, n1ph: undefined, dm: null }; }
      const map = options.map;
      if (!map || !map.dw || !map.dh) throw new Error('invalid processing map');
      const baseStartedAt = performance.now();
      const holder = ensureCanvas(procCanvas, PROC_W, PROC_H, true); procCanvas = holder.canvas; procCtx = holder.ctx;
      procCtx.fillStyle = '#000'; procCtx.fillRect(0, 0, PROC_W, PROC_H);
      procCtx.drawImage(bitmap, map.sx, map.sy, map.sw, map.sh, map.dx, map.dy, map.dw, map.dh);
      const image = procCtx.getImageData(0, 0, PROC_W, PROC_H);
      const settings = options.settings || {};
      const detectorResult = detectorRunner.run(image.data, !!options.phaseOn, settings, options.surfaceBefore || 0);
      const baseMs = performance.now() - baseStartedAt;
      pending = { id: options.id, bitmap, blobs: detectorResult.blobs, bigSurface: detectorResult.bigSurface,
        phaseOn: !!options.phaseOn, settings, map, baseMs };
      return { type: 'BASE_RESULT', id: options.id, pixels: image.data.buffer,
        blobs: detectorResult.blobs, bigSurface: detectorResult.bigSurface, baseMs };
    }
    function augmentFrame(options) {
      const job = pending;
      if (!job || job.id !== options.id) throw new Error('no matching frame to augment');
      const started = performance.now();
      try {
        if (options.settings && options.settings.resetNative) nativePersist = { n1: null, n1ph: undefined, dm: null };
        const frameSettings = Object.assign({}, job.settings, options.settings || {});
        const enrichmentMode = frameSettings.enrichmentMode === 'reduced' ? 'reduced' : 'full';
        const reduced = enrichmentMode === 'reduced';
        S = Object.assign({}, frameSettings, nativePersist, { demo: false, zoom: frameSettings.zoom || 1, pos: options.pos || null });
        let nativeMs = 0, hasCurrentNativeFrame = false;
        if (!reduced) {
          const previousNativeFrame = nLast;
          let stageAt = performance.now();
          nativeCores(job.bitmap, job.blobs, options.pos || null, job.phaseOn);
          nativeMs = performance.now() - stageAt;
          hasCurrentNativeFrame = !!nLast && nLast !== previousNativeFrame;
        } else {
          /* Keep the 192×144 detector result intact; shed only full-frame native scanning. */
          nLast = null; nLastW = 0; nLastH = 0;
        }
        let stageAt = performance.now();
        const analysisInput = reduced ? topEnrichmentBlobs(job.blobs, 4) : job.blobs;
        const analyzedBlobs = analyzeBlobs48(job.bitmap, analysisInput, S);
        for (const blob of analyzedBlobs) blob.nativePeak = hasCurrentNativeFrame
          ? natPeak(blob.cx, blob.cy, Math.max(blob.w || 0, blob.h || 0)) : null;
        const analyzeMs = performance.now() - stageAt;
        nativePersist = { n1: S.n1, n1ph: S.n1ph, dm: S.dm };
        let roi = [], roiMs = 0;
        if (!reduced) {
          stageAt = performance.now();
          roi = measureROI(job.bitmap, job.map, options.roiTargets || []);
          roiMs = performance.now() - stageAt;
        }
        const augmentMs = performance.now() - started;
        return { type: 'RESULT', id: job.id, blobs: job.blobs, bigSurface: job.bigSurface,
          roiDiagnostics: roi, baseMs: job.baseMs, nativeMs, analyzeMs, roiMs,
          enrichmentMode, blobCount: job.blobs.length, analyzedCount: analyzedBlobs.length,
          workerMs: job.baseMs + augmentMs, augmentMs };
      } finally {
        try { if (job.bitmap && job.bitmap.close) job.bitmap.close(); } catch (e) {}
        nLast = null; nLastW = 0; nLastH = 0;
        pending = null;
      }
    }
    function abortFrame(id) {
      if (!pending || pending.id !== id) return;
      try { if (pending.bitmap && pending.bitmap.close) pending.bitmap.close(); } catch (e) {}
      pending = null;
    }
    return { beginFrame, augmentFrame, abortFrame, measureROI };
  }

  root.AKPFrameCore = { createFrameRunner };
})(typeof self !== 'undefined' ? self : globalThis);
