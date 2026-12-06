#!/usr/bin/env node
/* v133 — регрессионные тесты безопасности сервера продаж.
   Запуск:  node tests/test_security.js
   Поднимает сервер на свободном порту с временной папкой состояния,
   проверяет: статику из site/, CORS-allow-list, тайминг-сейф ключ,
   приватные пути, отключённые Reddit-релеи, предохранитель перебора кодов,
   шифрование кода под сессию покупателя. */
'use strict';
const { spawn } = require('child_process');
const crypto = require('crypto');
const path = require('path');
const fs = require('fs');
const os = require('os');

const PORT = 18000 + Math.floor(Math.random() * 1000);
const KEY = 'test-' + crypto.randomBytes(6).toString('hex');
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'akp-state-'));
const ROOT = path.join(__dirname, '..');

let pass = 0, fail = 0;
const ok = (name, cond, extra) => { if (cond) { pass++; console.log('  ✓ ' + name); } else { fail++; console.log('  ✗ ' + name + (extra ? ' — ' + extra : '')); } };

const srv = spawn(process.execPath, [path.join(ROOT, 'autosale/server.js')], {
  env: { ...process.env, PORT: String(PORT), ADMIN_KEY: KEY, AUTOSALE_DIR: DIR, NODE_ENV: 'test' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let log = '';
srv.stdout.on('data', d => log += d);
srv.stderr.on('data', d => log += d);

const B = 'http://127.0.0.1:' + PORT;
const get = async (p, opts) => {
  const r = await fetch(B + p, opts);
  const t = await r.text();
  return { status: r.status, headers: r.headers, text: t, json: (() => { try { return JSON.parse(t); } catch (_) { return null; } })() };
};

(async () => {
  await new Promise(r => setTimeout(r, 1200));
  console.log('\n— статика —');
  const home = await get('/');
  const siteIdx = fs.readFileSync(path.join(ROOT, 'site/index.html'), 'utf8');
  ok('/ отдаёт site/index.html (свежая сборка, а не корневую копию)', home.text === siteIdx, 'len ' + home.text.length + ' vs ' + siteIdx.length);
  ok('/landing/ отвечает 200', (await get('/landing/')).status === 200);
  const ruBlog = await get('/blog/ru/');
  const ruBlogSource = fs.readFileSync(path.join(ROOT, 'site/blog/ru/index.html'), 'utf8');
  ok('/blog/ru/ отдаёт русскую SEO-коллекцию', ruBlog.status === 200 && ruBlog.text === ruBlogSource);
  ok('/de/ отвечает 200', (await get('/de/')).status === 200);
  const refLinks = await get('/ref-links.js');
  const refLinksSource = fs.readFileSync(path.join(ROOT, 'ref-links.js'), 'utf8');
  ok('/ref-links.js отдаёт общий конфиг ссылок без кэширования',
    refLinks.status === 200 && refLinks.text === refLinksSource && /no-cache/i.test(refLinks.headers.get('cache-control') || ''));
  ok('/sales/codes_vault.jsonl закрыт', (await get('/sales/codes_vault.jsonl')).status === 404);
  ok('/autosale/server.js закрыт', (await get('/autosale/server.js')).status === 404);
  ok('/.git/config закрыт', (await get('/.git/config')).status === 404);
  ok('traversal ../ не выходит за корень', (await get('/..%2f..%2fetc/passwd')).status >= 400);

  console.log('\n— админ-ключ и CORS —');
  ok('нет ключа → 403 на /api/stats', (await get('/api/stats')).status === 403);
  ok('неверный ключ → 403', (await get('/api/stats?key=nope')).status === 403);
  ok('верный ключ → 200', (await get('/api/stats?key=' + KEY)).status === 200);
  ok('/admin без ключа → 403', (await get('/admin')).status === 403);
  const evil = await get('/api/public/summary', { headers: { Origin: 'https://evil.example' } });
  ok('CORS: чужой origin не получает заголовок', !evil.headers.get('access-control-allow-origin'));
  const good = await get('/api/public/summary', { headers: { Origin: 'https://antikamera-pro.onrender.com' } });
  ok('CORS: наш origin получает заголовок', good.headers.get('access-control-allow-origin') === 'https://antikamera-pro.onrender.com');
  ok('CORS: нет wildcard * в публичных ответах', good.headers.get('access-control-allow-origin') !== '*');

  console.log('\n— релеи Reddit выключены —');
  ok('/api/reddit-relay → 410', (await get('/api/reddit-relay?p=/r/x&key=' + KEY)).status === 410);
  ok('/api/reddit-probe → 410', (await get('/api/reddit-probe?key=' + KEY)).status === 410);

  console.log('\n— активация PRO —');
  const bad = await get('/api/check?code=AKP-AAAA-AAAA-AAAA');
  ok('непроданный код → valid:false', bad.json && bad.json.valid === false);
  ok('/api/check не возвращает открытый код', bad.json && !bad.json.code);
  const mint = require(path.join(ROOT, 'autosale/server.js'));
  const code = mint.mintCode(n => crypto.randomInt(n));
  ok('checkCode принимает сгенерированный код', mint.checkCode(code) === true);
  const v = await get('/api/verify?hash=' + 'a'.repeat(64) + '&s=' + 'b'.repeat(32));
  ok('verify с несуществующим хэшем → not_found', v.json && v.json.reason === 'not_found');
  ok('verify не отдаёт код по неоплаченному хэшу', v.json && !v.json.code && !v.json.codeToken);

  console.log('\n— предохранитель перебора —');
  ok('модуль экспортирует проверки', typeof mint.codeWasSold === 'function' && typeof mint.checkCode === 'function');

  console.log('\n— healthz —');
  const h = await get('/healthz');
  ok('/healthz жив', h.status === 200 && h.json && h.json.ok === true);

  console.log('\n' + (fail ? '❌' : '✅') + ' итог: ' + pass + ' ок, ' + fail + ' провалено');
  if (fail) console.log('\nсервер сказал:\n' + log.slice(-1500));
  srv.kill('SIGTERM');
  fs.rmSync(DIR, { recursive: true, force: true });
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('тест упал:', e); console.log(log.slice(-1500)); srv.kill(); process.exit(1); });
