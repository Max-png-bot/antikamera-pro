#!/usr/bin/env node
/* v134 — регрессия «видимой версии» и механизма обновления.
   Проверяет: бейдж в подвале, сверку с version.json, офлайн-ветку,
   принудительное обновление по клику и — главное — что sw.js НЕ кэширует
   version.json (иначе приложение проверяет версию по своей старой копии). */
'use strict';
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
let pass = 0, fail = 0;
const ok = (n, c, x) => { c ? (pass++, console.log('  ✓ ' + n)) : (fail++, console.log('  ✗ ' + n + (x ? ' — ' + x : ''))); };

const html = fs.readFileSync(path.join(ROOT, 'site/index.html'), 'utf8');
const sw = fs.readFileSync(path.join(ROOT, 'site/sw.js'), 'utf8');
const ver = JSON.parse(fs.readFileSync(path.join(ROOT, 'site/version.json'), 'utf8'));

const build = (html.match(/const APP_BUILD = '(\d+)'/) || [])[1];
const cache = (sw.match(/const CACHE = 'antikamera-pro-v(\d+)'/) || [])[1];

console.log('\n— версии синхронны —');
ok('APP_BUILD в приложении = version.json', build === ver.v, build + ' vs ' + ver.v);
ok('CACHE воркера = version.json', cache === ver.v, cache + ' vs ' + ver.v);

console.log('\n— бейдж в разметке (виден без JS) —');
ok('в подвале есть #verBadge с номером', /id="verBadge"[\s\S]{0,200}?>v\d{3}</.test(html));
ok('есть строка состояния #verInfo', html.includes('id="verInfo"'));

console.log('\n— кэширование —');
ok('sw.js не кэширует version.json', /u\.pathname === '\/version\.json'/.test(sw));
ok('sw.js не кэширует сам себя', /u\.pathname === '\/sw\.js'/.test(sw));
ok('PWA precaches all opt-in Worker pilot assets',
  sw.includes("'./detector-core.js'") && sw.includes("'./detector-frame-core.js'") &&
    sw.includes("'./detector.worker.js'"));

console.log('\n— механизм проверки —');
ok('есть ручная проверка window.__akpCheckVersion', html.includes('window.__akpCheckVersion'));
ok('клик по бейджу чистит кэши', /caches\.delete\(k\)/.test(html) && html.includes("badge.addEventListener('click'"));
ok('воркер отвечает на WHOAMI', sw.includes("type === 'WHOAMI'"));

console.log('\n' + (fail ? '❌' : '✅') + ' итог: ' + pass + ' ок, ' + fail + ' провалено');
process.exit(fail ? 1 : 0);
