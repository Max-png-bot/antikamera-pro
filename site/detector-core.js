/* Shadow port of the v147 pixel detector for an opt-in Worker pilot.
   Keep detectBlobs in sync with site/index.html. The live detector remains
   authoritative; this port never contributes to the UI. */
(function (root) {
  const PROC_W = 192, PROC_H = 144;
  function createRunner() {
    const mask = new Uint8Array(PROC_W * PROC_H);
    const visited = new Uint8Array(PROC_W * PROC_H);
    const stack = new Int32Array(PROC_W * PROC_H);
    function edgeOK(cx, cy) {  /* v48: мёртвая зона краёв матрицы (руководство владельца:
       краевые засветы/виньетирование у x≈0 давали красную рамку, прилипшую к левому
       краю). X: 12..180, Y: 10..134 (≈6–7%). */
      return cx >= 12 && cx <= PROC_W - 12 && cy >= 10 && cy <= PROC_H - 10;
    }
    function detectBlobs(img, phaseOn, S, window) {
      const d = img.data, W = PROC_W, H = PROC_H,
            th = S.evDim ? 150 : ((S.boost || 0) >= 4 ? 150 : Math.max(130, S.threshold - (S.boost || 0) * 12));
            /* v75: дно авто-чувствительности 205 -> 178, шаг 8 -> 12. Замер на
               живой сцене: блик линзы на расстоянии в полутёмной комнате даёт
               пик 190-220, а порог 225 его не видел ВООБЩЕ (0 бликов, ноль
               подтверждений при пике 220). Теперь: 225 (старт) → 213 → 201 →
               189 → 178 (четыре шага за ~12 с вместо 25 c у прежнего дна 205). */
            /* v38: авто-чувствительность; v45: при затемнённой экспозиции (evDim) блик
               155–190 на фоне 15–35 (руководство владельца) — порог 205 его душил;
               глубокий буст 4 = тёмная комната, тоже 150 */
      mask.fill(0);
      /* v40: temporal diff (руководство владельца, п.1): блик должен ПРИБАВИТЬ яркости
         к OFF-кадру — LED/окно/ноочник не зависят от вспышки и вычитаются в ноль.
         3×3 min по OFF-карте = допуск на микро-дрожание рук; сцена уехала >60px —
         ссылка устарела, diff отключается (безопасный фолбэк). */
      const diffOn = S.mode === 'blink' && phaseOn && S.offReady;
      const offL = S.offL;
      for (let i = 0, p = 0; i < W * H; i++, p += 4) {
        if (d[p] < th && d[p + 1] < th && d[p + 2] < th) continue;
        if (diffOn) {
          /* v40b: MAX по 3×3 OFF-карты — «что уже было ярким рядом, вспышкой не
             добавлено». Статичный LED/окно вычитаются в ноль; дрожание рук 1px
             tolerated; линза на тёмной OFF-стене проходит с большим diff. */
          const x = i % W, y = (i / W) | 0;
          let m = 0;
          for (let yy = Math.max(0, y - 1); yy <= Math.min(H - 1, y + 1); yy++)
            for (let xx = Math.max(0, x - 1); xx <= Math.min(W - 1, x + 1); xx++) {
              const v = offL[yy * W + xx]; if (v > m) m = v;
            }
          if (Math.max(d[p], d[p + 1], d[p + 2]) - m < 20) continue;
        }
        mask[i] = 1;
      }
      visited.fill(0);
      const blobs = [], giants = [], maxA = W * H * 0.02;
      const surfaceAreaMin = W * H * 0.0022; /* доля процесс-кадра, не raw-pixel size threshold */
      /* v51 (адаптация юзер-патча: радиальный профиль ядра): кольцо r=7 вокруг
         центра. Сигнатура линзы — ТЁМНЫЙ barrel-обод (LENS_RESEARCH: контраст
         ядро/корпус) или тёмный фон. Оригинальные пороги патча (innerDrop≥22,
         outerContr≥65) на тёмном фоне неразделимы (любой мелкий блик «резкий»),
         а плоские блики светлых поверхностей ≥6×6 уже отсечены капом area>30.
         Флаг sharp даёт блобу приоритет 1000+pk в топ-12 шторма — линза больше
         НЕ вытесняется шумовыми точками (баг v49: штраф area душил линзу с юбкой). */
      const coreSharp = (ix, iy) => {
        if (ix < 7 || ix >= W - 7 || iy < 7 || iy >= H - 7) return 0;
        const at = (x, y) => Math.max(d[(y * W + x) * 4], d[(y * W + x) * 4 + 1], d[(y * W + x) * 4 + 2]);
        const r7 = [[-7, 0], [7, 0], [0, -7], [0, 7], [-5, -5], [5, -5], [-5, 5], [5, 5]];
        let mn = 255;
        for (let k = 0; k < 8; k++) { const v = at(ix + r7[k][0], iy + r7[k][1]); if (v < mn) mn = v; }
        return mn <= 100 ? 1 : 0;  /* тёмный обод/фон = оптически изолированное ядро */
      };
      for (let i = 0; i < W * H; i++) {
        if (!mask[i] || visited[i]) continue;
        let sp = 0; stack[sp++] = i; visited[i] = 1;
        let minX = W, maxX = 0, minY = H, maxY = 0, area = 0, sx = 0, sy = 0, sb = 0, pk = 0, per = 0;
        while (sp > 0) {
          const j = stack[--sp], x = j % W, y = (j / W) | 0;
          const br = Math.max(d[j * 4], d[j * 4 + 1], d[j * 4 + 2]);
          area++; sx += x; sy += y; sb += br; if (br > pk) pk = br;
          if (x < minX) minX = x; if (x > maxX) maxX = x;
          if (y < minY) minY = y; if (y > maxY) maxY = y;
          /* v39: периметр = число граничных сторон пикселя (для circularity) */
          per += 4 - ((x > 0 && mask[j - 1]) + (x < W - 1 && mask[j + 1]) + (y > 0 && mask[j - W]) + (y < H - 1 && mask[j + W]));
          if (x > 0 && mask[j - 1] && !visited[j - 1]) { visited[j - 1] = 1; stack[sp++] = j - 1; }
          if (x < W - 1 && mask[j + 1] && !visited[j + 1]) { visited[j + 1] = 1; stack[sp++] = j + 1; }
          if (y > 0 && mask[j - W] && !visited[j - W]) { visited[j - W] = 1; stack[sp++] = j - W; }
          if (y < H - 1 && mask[j + W] && !visited[j + W]) { visited[j + W] = 1; stack[sp++] = j + W; }
        }
        if (area > maxA) {
          giants.push({ minX, maxX, minY, maxY });
          { const gd = Math.max(maxX - minX + 1, maxY - minY + 1); if (gd > (window.__bigSurface || 0)) window.__bigSurface = gd; }  /* широкая область пересвета — surface reference */
          continue;
        }  /* v19: пересвет при близком сканировании */
        const dimMode = S.evDim || (S.boost || 0) >= 4;  /* v45: яркости сдвинуты вниз */
        if (area < 2 || pk < (dimMode ? (area >= 3 ? 155 : 162) : (area >= 3 ? 236 : 242))) continue;  /* v19: 3+px — pk≥236 (просветные покрытия линз тусклее), 1–2px — ≥242 (шум матрицы); v45 dim: 155/162 */
        /* v75: кап area>30 УБРАН. Он мерил площадь в 192×144, где масштаб зависит
           от разрешения телефона: юбка настоящей линзы на 1080p давала area 35–44
           и блик отбрасывался ДО трекера — линза исчезала тем вернее, чем лучше
           камера (проверено: при юбке 10–15 натив трек не рождался вообще).
           Крупные пятна отсекает нативный размер (lensSizeOK по b.rad), там
           масштаб честный. */
        const bw = maxX - minX + 1, bh = maxY - minY + 1;
        if (!S.scanOn && area > surfaceAreaMin) {
          /* Широкие яркие области не становятся кандидатами, но их размер
             сохраняется отдельно: относительное правило может сравнить с ними
             другой блик в той же сцене. Порог обнаружения задан долей кадра,
             а не абсолютным размером в пикселях телефона. */
          const surfaceSize = Math.max(bw, bh);
          if (surfaceSize > (window.__bigSurface || 0)) window.__bigSurface = surfaceSize;
          continue;
        }
        const fill = area / (bw * bh), asp = bw / bh;
        if (fill < 0.45 || asp < 0.3 || asp > 3.4) continue;
        if (!edgeOK(sx / area, sy / area)) continue;  /* v48: край — не кандидат */
        const shp = coreSharp(Math.round(sx / area), Math.round(sy / area));  /* v51: barrel-приоритет */
        blobs.push({ cx: sx / area, cy: sy / area, w: bw, h: bh, mean: sb / area / 3, area, pk, sharp: shp,
          circ: area >= 16 ? 4 * Math.PI * area / (per * per) : 1 });  /* v39: округлённость, C=4πA/P²; линза ≈0.75–1, вытянутый блик <0.65 */
      }
      /* v19: гигантский блоб (вспышка залила кадр при близком сканировании) —
         внутри ищем насыщенные ядра (≥248) как псевдо-блобы: так находится блик
         линзы, растворённый в пересвете. Большой зеркальный блик (>35% кадра) —
         пропускаем целиком. */
      visited.fill(0);  /* основной цикл уже замаркировал гигантов — сброс для прохода по ядрам */
      for (const g of giants) {
        if (!S.scanOn) continue;  /* v50 (юзер №2): псевдо-ядра пересвета — только в «Анализе стены» (близкий скан). В «Мерцании» гигант 2–8% = дисплей ноутбука/монитора — оранжевых «блик» на нём быть не должно (5-й скриншот) */
        if ((g.maxX - g.minX + 1) * (g.maxY - g.minY + 1) > W * H * 0.08) continue;  /* v47: >8% кадра — зеркало/экран: псевдо-ядра не кандидаты (баг «блик на экране ноутбука»); 2–8% — пересвет близкого скана, ядра ищем */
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
          if (edgeOK(sx2 / area2, sy2 / area2)) blobs.push({ cx: sx2 / area2, cy: sy2 / area2, w: bw2, h: bh2, mean: 250, area: area2, pk: 255 });  /* v48 */
        }
      }
      return blobs;
    }
    function run(data, phaseOn, settings, surfaceBefore) {
      const img = { data };
      const S = settings || {};
      const window = { __bigSurface: Number.isFinite(surfaceBefore) ? surfaceBefore : 0 };
      const blobs = detectBlobs(img, phaseOn, S, window);
      return { blobs, bigSurface: window.__bigSurface || 0 };
    }
    return { run };
  }
  root.AKPDetectorCore = { createRunner };
})(typeof self !== 'undefined' ? self : globalThis);
