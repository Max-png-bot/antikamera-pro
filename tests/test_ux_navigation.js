#!/usr/bin/env node
'use strict';
/* UX contract for the Scan / Guide / PRO tabs and active plan purchase links. */
const fs = require('fs');
const path = require('path');
const html = fs.readFileSync(path.join(__dirname, '..', 'site/index.html'), 'utf8');
const fusion = fs.readFileSync(path.join(__dirname, '..', 'site/ml/lens-fusion.js'), 'utf8');
const detectorCore = fs.readFileSync(path.join(__dirname, '..', 'site/detector-v2-core.js'), 'utf8');
let pass = 0, fail = 0;
const check = (name, condition) => {
  if (condition) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name); }
};
const section = id => {
  const match = html.match(new RegExp(`<section\\b[^>]*id="${id}"[^>]*>[\\s\\S]*?<\\/section>`));
  return match ? match[0] : '';
};
const scan = section('tabScan');
const guide = section('tabGuide');
const pro = section('tabPro');
const dictMatch = html.match(/var DICT = (\{[\s\S]*?\});\s*var PREFIXES/);
let dict = null;
try { if (dictMatch) dict = JSON.parse(dictMatch[1]); } catch (e) {}

console.log('\n— навигация и главный экран —');
check('нижнее меню содержит Scan и Guide, PRO остаётся отдельной вкладкой',
  ['navScan','navGuide'].every(id => html.includes(`id="${id}"`)) &&
  !html.includes('id="navPro"') &&
  ['tabScan','tabGuide','tabPro'].every(id => section(id).length > 0));
check('по умолчанию открыт сканер, Guide и PRO скрыты',
  /<section id="tabScan"[^>]*class="app-tab scan-page"[^>]*>/.test(html) &&
  /<section class="app-tab guide-page" id="tabGuide" hidden>/.test(html) &&
  /<section id="tabPro"[^>]*hidden>/.test(html));
check('в сканере есть видоискатель, режимы и основная кнопка',
  scan.includes('id="gStage"') && scan.includes('id="modeSeg"') &&
  scan.includes('id="btnGStart"') && scan.includes('id="btnTVideo"'));
check('single-pass ML is asynchronous, optical sampling stays independent, and glint/ROI fusion is conservative',
  html.includes('const ML_GLINT_THRESHOLD = 0.45') &&
  html.includes('const ML_ASYNC_INTERVAL_MS = 250') &&
  html.includes('buildLensProbeTiles') &&
  html.includes('native-resolution-sweep') &&
  html.includes('const ML_PROBE_THRESHOLD = 0.15') &&
  !/tiling\.buildLensTiles\s*\(/.test(html) &&
  detectorCore.includes('const WINDOW_MS = 1200') &&
  detectorCore.includes('const RED_HOLD_MS = 2800') &&
  detectorCore.includes('detectPointGlintsDoG') &&
  html.includes('roiCapture.width = roiCapture.height = 64') &&
  html.includes('const OPTICAL_FRAME_INTERVAL_MS = 50') &&
  html.includes('runScheduledMl()') &&
  html.includes('scheduleMlAfterResult()') &&
  html.includes('const remaining = ML_ASYNC_INTERVAL_MS - (performance.now() - lastSubmit)') &&
  html.includes('latestRequest') &&
  html.includes('optical Worker continues') &&
  html.includes('holdMs:400') && html.includes('confirmedHoldMs:180') &&
  html.includes('captureTile(request.src, tile)') &&
  fusion.includes('TILE_ML_STANDALONE_THRESHOLD = 0.70') &&
  fusion.includes('TILE_ML_GLINT_THRESHOLD = 0.45') &&
  fusion.includes('CROP_RED_WITH_GLINT:0.42') &&
  fusion.includes('function evaluateCandidatePolicy') &&
  fusion.includes('DEFAULT_GLINT_THRESHOLD:48') &&
  fusion.includes('TILE_ML_STABLE_HITS = 2') &&
  fusion.includes('TILE_ML_HOLD_MS = 400') &&
  fusion.includes('TILE_ML_CONFIRMED_HOLD_MS = 180') &&
  fusion.includes('ml-optical-glint') &&
  fusion.includes('crop-optical-context-review') &&
  fusion.includes('crop-below-policy') &&
  !fusion.includes('blink-ml-only-review') &&
  !fusion.includes('ml-roi-halo') &&
  fusion.includes('opticalFusion') &&
  fusion.includes('recentRoi') &&
  html.includes('captureTile(src, tile)') &&
  fusion.includes('observation.boxes.some(b => {'));
check('technical Render/ML text and tile telemetry are hidden in normal mode but available in debug',
  html.includes('id="gLensTechnical"') &&
  html.includes('.scan-page #gLensTechnical') &&
  html.includes('html[data-akp-lens-debug] .scan-page #gLensTechnical') &&
  html.includes('if (debug) badge.textContent') &&
  !html.includes('html:not([data-akp-lens-debug]) .scan-page #gDistancePicker'));
check('the exact Android debug URL exposes camera permission, distance, mode, result, tile policy, reset and torch-recovery statuses',
  html.includes('https://antikamera-pro.onrender.com/?akpLensPilot=1') &&
  html.includes('id="gAndroidCheck"') &&
  ['gAndroidCameraStatus','gAndroidPermissionStatus','gAndroidDistanceStatus','gAndroidModeStatus',
    'gAndroidResultStatus','gAndroidTorchStatus','gAndroidMlStatus','gAndroidResetStatus'].every(id => html.includes(`id="${id}"`)) &&
  html.includes('cameraRequest()') && html.includes('cameraFailed(e)') &&
  html.includes("resetScan('смена дистанции:") &&
  html.includes('restoreTorchAfterDistanceConstraint') &&
  html.includes('torchRestoreStatus') &&
  html.includes('glint-128 + ML ≥0,42 даёт RED') &&
  html.includes('ML alone рамку не рисует') &&
  !fusion.includes('blink-ml-only-review') &&
  html.includes('Оптический блик: повторяемый отклик вспышки обнаружен независимо от ML'));
check('PRO-карточка, журнал и обучающий чек-лист не лежат на главном экране',
  !scan.includes('id="proCard"') && !scan.includes('id="log"') && !scan.includes('id="guideWrap"'));
check('compact four-step guide separates glint, IR, heat, and advanced notes',
  guide.includes('Быстрый старт: проверка за 4 шага') &&
  guide.includes('Правило поиска: куда смотреть в первую очередь') &&
  guide.includes('Что означают рамки и режимы') &&
  guide.includes('Поиск ИК-подсветки (в полной темноте)') &&
  guide.includes('Режим «Тепло» (для внешних тепловизоров)') &&
  guide.includes('Подробнее: физика, настройки и сложные случаи') &&
  !guide.includes('Инструкция: полный протокол проверки помещения') &&
  guide.includes('id="guideWrap"'));
check('диагностические кнопки не сжимаются на узком экране, а «Почему?» доступно скринридеру',
  html.includes('class="row tool-actions"') &&
  html.includes('grid-template-columns:repeat(2,minmax(0,1fr))') &&
  html.includes('aria-controls="whyBox" aria-expanded="false"'));
check('PRO-иконка в шапке открывает отдельную PRO-вкладку',
  html.includes('id="btnProShortcut"') && /showTab\('pro'\)/.test(html));

console.log('\n— планы и прозрачность текущей оплаты —');
check('карточки содержат заданные названия и цены',
  pro.includes('Проверка отеля / 24 часа') && pro.includes('$1.99') && pro.includes('199 ₽') &&
  pro.includes('PRO Навсегда') && pro.includes('$5.99') && pro.includes('590 ₽'));
check('состав PRO Навсегда перечислен',
  ['PDF-отчёт','Анализ стены (ИИ)','ИК-ночь','Безлимитный журнал'].every(x => pro.includes(x)));
check('оба тарифа доступны, цены и назначение соответствуют серверным планам',
  pro.includes('Проверка отеля / 24 часа') && pro.includes('1.99 USDT') &&
  pro.includes('PRO Навсегда') && pro.includes('5.99 USDT') &&
  pro.includes('Анализ стены (ИИ)') && pro.includes('ИК-ночь') &&
  /href="landing\/\?plan=hotel24#buy"/.test(pro) &&
  /href="landing\/\?plan=lifetime#buy"/.test(pro) &&
  !pro.includes('24-часовой доступ пока не подключены') &&
  !pro.includes('разовая покупка за 9.9 USDT (TRC20)'));
check('устаревшие сообщения о недоступных тарифах и текущей покупке удалены',
  !html.includes('Пока недоступно') && !html.includes('Перейти к текущей покупке') &&
  !html.includes('Оплата новых тарифов и 24-часовой доступ пока не подключены'));
check('проверка кода и хэша сохранена в PRO-вкладке',
  pro.includes('id="proCode"') && pro.includes('id="btnActivate"') &&
  pro.includes('id="txHash"') && pro.includes('id="btnAutoCode"'));

console.log('\n— языки —');
check('выбор языка остался RU/EN/ZH/JA/KO',
  /var opts = \['ru', 'en', 'zh', 'ja', 'ko'\]/.test(html) &&
  ['ru','en','zh','ja','ko'].every(lang => html.includes(`saved === '${lang}'`)));
const newKeys = ['Гайд','Планы PRO','Проверка отеля / 24 часа','PRO Навсегда',
  'Все режимы на сутки','PDF-отчёт','Анализ стены (ИИ)','ИК-ночь','Безлимитный журнал',
  'Выбрать тепловое видео','Скан'];
check('новые вкладки и названия тарифов локализованы на EN/ZH/JA/KO', !!dict &&
  ['en','zh','ja','ko'].every(lang => newKeys.every(key => typeof dict[lang]?.[key] === 'string' && dict[lang][key].trim())));

console.log('\n' + (fail ? '❌' : '✅') + ' итог: ' + pass + ' ок, ' + fail + ' провалено');
process.exit(fail ? 1 : 0);
