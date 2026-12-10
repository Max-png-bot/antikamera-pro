#!/usr/bin/env node
/* ================================================================
   АнтиКамера PRO — АВТОНОМНЫЙ СЕРВЕР ПРОДАЖ (уровень 3 автоматизации).
   Без участия продавца: покупатель платит USDT TRC20 на кошелёк,
   вставляет хэш транзакции → сервер проверяет платёж в блокчейне TRON
   (TronGrid API) и мгновенно выдаёт код активации PRO.

   Возможности:
     GET  /                    — PWA-приложение (index.html)
     GET  /landing/            — продающая страница
     GET  /api/verify?hash=    — проверка оплаты + выдача кода (публично)
     POST /api/feedback        — приём отзывов из приложения
     GET  /api/stats?key=      — статистика (только с ключом админа)
     GET  /api/feedback/list?key= — все отзывы (только с ключом админа)
     GET  /admin?key=          — панель продавца: продажи, выручка,
                                 остаток кодов, отзывы, приоритеты улучшений

   Запуск:  PORT=8083 ADMIN_KEY=секрет node autosale/server.js
   Экономия квот: укажите TRONGRID_KEY (бесплатный, tronscan.org → API).
   Состояние — JSON-файлы в sales/ (переживают перезапуск).

   Зависимости: НЕТ (чистый Node.js ≥ 18, встроенный fetch).
   ================================================================ */
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

/* ---------- конфигурация ---------- */
const ROOT = path.join(__dirname, '..');        // папка antikamera-pro
/* v133: КРИТИЧНЫЙ ФИКС. Монолит отдавал статику из корня репозитория, а там
   лежит КОПИЯ index.html от старой сборки (434 КБ против 543 КБ в site/).
   Пользователи на antikamera-pro.onrender.com получали устаревшее приложение,
   хотя в site/ версия v132. Теперь корень сайта — site/ (можно переопределить
   через WEBROOT). Корневые копии перенесены в _legacy/ — править надо site/. */
const WEBROOT = process.env.WEBROOT || (() => {
  const cand = path.join(ROOT, 'site');
  try { if (fs.existsSync(path.join(cand, 'index.html'))) return cand; } catch (_) {}
  return ROOT;
})();
const DIR = process.env.AUTOSALE_DIR || path.join(ROOT, 'sales');
const PORT = +(process.env.PORT || 8083);
const ADMIN_KEY = process.env.ADMIN_KEY || crypto.randomBytes(9).toString('base64url');
const WALLET = process.env.WALLET || 'TBA8d1eLJhLVKGjQfeDcxvEJTmrq7Nzrc9';
const PRICE = +(process.env.PRICE || 9.9); // совместимость со старыми платежами/клиентами
const HOTEL24_PRICE = +(process.env.HOTEL24_PRICE || 1.99);
const LIFETIME_PRICE = +(process.env.LIFETIME_PRICE || 5.99);
const LEGACY_MIN_PRICE = 6.9; // прежняя промо-цена: старые чеки остаются принимаемыми
const HOTEL24_MS = 24 * 60 * 60 * 1000;
const PLAN_PRICES = Object.freeze({ hotel24: HOTEL24_PRICE, lifetime: LIFETIME_PRICE });
function parsePaymentPlan(raw) {
  if (raw == null || raw === '') return { id: 'legacy', price: LEGACY_MIN_PRICE };
  const id = String(raw).trim().toLowerCase();
  if (id === 'hotel24') return { id, price: HOTEL24_PRICE };
  if (id === 'lifetime') return { id, price: LIFETIME_PRICE };
  if (id === 'legacy') return { id, price: LEGACY_MIN_PRICE };
  return null;
}
const TRONGRID_KEY = process.env.TRONGRID_KEY || '';
const USDT_TRC20 = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t'; // контракт USDT в TRON

const F = {
  vault: path.join(DIR, 'codes_vault.jsonl'),   /* v56: склад-хеши (sha256) — в открытом репо бесполезен */
  stock: path.join(DIR, 'codes_batch1.txt'),    /* legacy-склад (миграция при старте) */
  sales: path.join(DIR, 'sales_log.json'),
  redeemed: path.join(DIR, 'redemptions.json'),
  feedback: path.join(DIR, 'feedback.json'),
  alerts: path.join(DIR, 'alerts.json'),
  visits: path.join(DIR, 'visits.json'),
  inbox: path.join(DIR, 'tg_inbox.json'),
  refs: path.join(DIR, 'referrals.json'),
  sealed: path.join(DIR, 'sealed_codes.json'),  /* v133: sid → зашифрованный код (для /api/check) */
};
fs.mkdirSync(DIR, { recursive: true });
/* v56: склад-хеши загружаем после определения путей */

/* ---------- коды активации (единый алгоритм с приложениями) ---------- */
const LALPH = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
function checkCode(raw) {
  const c = String(raw).toUpperCase().replace(/[^A-Z2-9]/g, '');
  if (!c.startsWith('AKP') || c.length !== 15) return false;
  let s = 0;
  for (let i = 3; i < 15; i++) {
    const idx = LALPH.indexOf(c[i]);
    if (idx < 0) return false;
    s = (s * 33 + idx) % 97;
  }
  return s === 42;
}
function mintCode(rng) {
  for (;;) {
    let c = 'AKP';
    for (let i = 0; i < 12; i++) c += LALPH[rng(32)];
    if (checkCode(c)) return formatCode(c);
  }
}
function formatCode(c) {
  c = String(c).toUpperCase().replace(/[^A-Z2-9]/g, '');
  return `${c.slice(0, 3)}-${c.slice(3, 7)}-${c.slice(7, 11)}-${c.slice(11, 15)}`;
}
/* ---------- реферальные коды (v13): друг платит меньше, пригласивший — подарок ---------- */
function mintReferralCode() {
  for (;;) {
    let c = 'AKR';
    for (let i = 0; i < 8; i++) c += LALPH[crypto.randomInt(32)];
    if (!loadJson(F.refs, []).some(r => r.code === c)) {
      const refs = loadJson(F.refs, []);
      refs.push({ code: c, ts: Date.now(), gifts: [] });
      saveJson(F.refs, refs.slice(-2000));
      return c;
    }
  }
}
function findReferral(raw) {
  const c = String(raw || '').toUpperCase().replace(/[^A-Z2-9]/g, '');
  if (!c.startsWith('AKR') || c.length !== 11) return null;
  return loadJson(F.refs, []).find(r => r.code === c) || null;
}
function addGiftToReferral(refCode, giftCode) {
  const refs = loadJson(F.refs, []);
  const r = refs.find(x => x.code === refCode);
  if (!r) return;
  r.gifts.push({ code: giftCode, ts: Date.now() });
  saveJson(F.refs, refs);
}

/* ---------- хранилище (JSON-файлы) ---------- */
function loadJson(file, def) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { return def; }
}
function saveJson(file, data) {
  fs.writeFileSync(file, JSON.stringify(data, null, 1));
}

/* ---------- v61: ПЕРСИСТЕНТНОСТЬ СОСТОЯНИЯ ----------
   Проблема: Render free не имеет постоянного диска. При spin-down
   (15 мин без трафика) или рестарте теряются redemptions.json и
   sales_log.json → один и тот же хеш транзакции можно предъявить
   повторно и получить второй код бесплатно. Плюс теряется статистика.

   Решение: состояние коммитится в ветку `gh-state` того же репозитория
   через GitHub Contents API. Ветка не входит в сборку сайта (publishPath
   = ./site), поэтому публично не отдаётся.

   Что храним:
     · redeemed  — массив {hash, ts} БЕЗ кодов (хеши и так видны в блокчейне)
     · vault     — флаг sold по индексу + tx (сами коды не хранятся никогда)
     · sales     — только агрегаты {ts, amount}, без кодов
   Секреты (коды) в git не попадают: они существуют только в памяти.

   Нужны env: STATE_REPO (owner/repo), STATE_TOKEN (GitHub PAT с contents:rw),
              опционально STATE_BRANCH (по умолчанию gh-state).
------------------------------------------------------------ */
const STATE_REPO = process.env.STATE_REPO || '';
const STATE_TOKEN = process.env.STATE_TOKEN || '';
const STATE_BRANCH = process.env.STATE_BRANCH || 'gh-state';
const STATE_FILE = 'state/antikamera.json';
let STATE_SHA = null;
let stateSyncInFlight = false;
let stateDirty = false;

function stateEnabled() { return !!(STATE_REPO && STATE_TOKEN); }

async function ghApi(method, path, body) {
  const r = await fetch('https://api.github.com' + path, {
    method,
    headers: {
      'Authorization': 'Bearer ' + STATE_TOKEN,
      'Accept': 'application/vnd.github+json',
      'Content-Type': 'application/json',
      'User-Agent': 'antikamera-state',
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await r.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch (_) {}
  if (!r.ok) throw new Error('gh ' + r.status + ' ' + text.slice(0, 200));
  return json;
}

/* загрузка состояния при старте: восстановить redeemed/vault/sales */
let OWNER_CHAT = process.env.ALERT_TELEGRAM_CHAT_ID || '';
let STATE_LAST_ERROR = null;
let STATE_INIT_PROMISE = Promise.resolve();

async function loadState() {
  if (!stateEnabled()) return { ok: false, reason: 'disabled' };
  try {
    const d = await ghApi('GET', `/repos/${STATE_REPO}/contents/${STATE_FILE}?ref=${STATE_BRANCH}`);
    STATE_SHA = d.sha;
    const buf = Buffer.from(d.content, 'base64').toString('utf8');
    const st = JSON.parse(buf);

    /* 1) redeemed: восстановить отметки «хеш уже использован» */
    if (Array.isArray(st.redeemed) && st.redeemed.length) {
      const cur = loadJson(F.redeemed, []);
      const seen = new Set(cur.map(x => x.hash));
      let added = 0;
      for (const r of st.redeemed) {
        if (r && r.hash && !seen.has(r.hash)) { cur.push({ hash: r.hash, ts: r.ts || Date.now(), restored: true }); seen.add(r.hash); added++; }
      }
      if (added) saveJson(F.redeemed, cur.slice(-2000));
    }

    /* 1b) владелец: chat_id, пойманный из /start, если env пуст */
    if (!OWNER_CHAT && st.ownerChat) {
      OWNER_CHAT = String(st.ownerChat);
      console.log('Алерты: chat_id восстановлен из состояния (' + OWNER_CHAT + ')');
    }

    /* 2) vault: восстановить флаги sold (по индексу) */
    if (Array.isArray(st.vaultSold)) {
      let changed = 0;
      for (const it of st.vaultSold) {
        const v = VAULT[it.i];
        if (v) {
          if (!v.sold) { v.sold = true; changed++; }
          if (it.tx && v.tx !== it.tx) { v.tx = it.tx; changed++; }
          if (it.ts && v.ts !== it.ts) { v.ts = it.ts; changed++; }
          if (it.plan && v.plan !== it.plan) { v.plan = it.plan; changed++; }
          if (it.startedAt && v.startedAt !== it.startedAt) { v.startedAt = it.startedAt; changed++; }
        }
      }
      if (changed) saveVault();
    }

    /* 3) sales: агрегаты и только хеши кодов (сами коды в gh-state не попадают) */
    if (Array.isArray(st.sales) && st.sales.length) {
      const cur = loadJson(F.sales, []);
      if (cur.length < st.sales.length) saveJson(F.sales, st.sales.slice(-2000));
    }

    console.log('STATE: восстановлено — redeemed ' + (st.redeemed || []).length +
                ', продано кодов ' + (st.vaultSold || []).length +
                ', продаж ' + (st.sales || []).length);
    return { ok: true, redeemed: (st.redeemed || []).length, sold: (st.vaultSold || []).length };
  } catch (e) {
    if (String(e).includes('404')) { console.log('STATE: файла ещё нет — создам при первой продаже'); return { ok: true, fresh: true }; }
    console.log('STATE: ошибка загрузки —', String(e).slice(0, 120));
    return { ok: false, reason: String(e) };
  }
}

/* сборка payload без секретов */
function buildStatePayload() {
  const redeemed = loadJson(F.redeemed, []).map(r => ({ hash: r.hash, ts: r.ts }));
  const vaultSold = [];
  VAULT.forEach((v, i) => { if (v.sold) vaultSold.push({
    i, tx: v.tx || '', ts: v.ts || 0,
    plan: v.plan || 'lifetime', startedAt: +v.startedAt || 0,
  }); });
  const sales = loadJson(F.sales, []).map(s => {
    const codeHash = s.codeHash || (s.code ? sha256(s.code) : '');
    return {
      ts: s.ts, amount: s.amount, plan: s.plan || 'lifetime',
      ...(codeHash ? { codeHash } : {}), startedAt: +s.startedAt || 0,
    };
  });
  return {
    updatedAt: new Date().toISOString(),
    redeemed: redeemed.slice(-2000),
    vaultSold,
    sales: sales.slice(-2000),
    ownerChat: OWNER_CHAT || '',
  };
}

/* сохранение состояния (дебаунс: не чаще раза в 20 с) */
let stateTimer = null;
function scheduleStateSync() {
  if (!stateEnabled()) return;
  stateDirty = true;
  if (stateTimer) return;
  stateTimer = setTimeout(async () => {
    stateTimer = null;
    if (stateSyncInFlight || !stateDirty) return;
    stateSyncInFlight = true; stateDirty = false;
    try {
      const payload = buildStatePayload();
      const content = Buffer.from(JSON.stringify(payload, null, 1)).toString('base64');
      const body = {
        message: 'state: ' + new Date().toISOString(),
        content,
        branch: STATE_BRANCH,
      };
      if (STATE_SHA) body.sha = STATE_SHA;
      const res = await ghApi('PUT', `/repos/${STATE_REPO}/contents/${STATE_FILE}`, body);
      STATE_SHA = res && res.content ? res.content.sha : STATE_SHA;
      console.log('STATE: сохранено (' + payload.redeemed.length + ' redeemed, ' + payload.vaultSold.length + ' sold)');
    } catch (e) {
      STATE_LAST_ERROR = String(e).slice(0, 300);
      console.log('STATE: ошибка сохранения —', STATE_LAST_ERROR);
      stateDirty = true;
    } finally {
      stateSyncInFlight = false;
      /* если во время записи появились новые данные — повторить */
      if (stateDirty) setTimeout(scheduleStateSync, 5000);
    }
  }, 20000);
  stateTimer.unref && stateTimer.unref();
}

/* ---------- склад кодов v56: ХЕШИ, а не сами коды ----------
   Проблема: sales/codes_batch1.txt лежал в публичном GitHub и отдавался статикой —
   все 10 кодов были видны. Решение: на «складе» хранятся только sha256-хеши
   непроданных кодов (codes_vault.jsonl), сам код живёт в памяти до первой продажи.
   Если репо утечёт снова — хеши ничего не дают (подобрать 12+ символов нельзя).
   Совместимость: при старте старый txt мигрирует в vault (а сами коды
   показываются владельцу в /admin ОДИН раз при миграции). */
function sha256(code) {
  return crypto.createHash('sha256').update(String(code).toUpperCase().trim()).digest('hex');
}
let VAULT = []; /* [{h, sold:bool, tx, ts}] */
function loadVault() {
  VAULT = [];
  try {
    const lines = fs.readFileSync(F.vault, 'utf8').split('\n').filter(Boolean);
    for (const l of lines) { try { VAULT.push(JSON.parse(l)); } catch (_) {} }
  } catch (_) {}
  /* миграция из старого текстового склада, если vault ещё нет */
  if (!VAULT.length) {
    let legacyCodes = [];
    try {
      const lines = fs.readFileSync(F.stock, 'utf8').split('\n').filter(Boolean);
      legacyCodes = lines.filter(l => l.includes('| не продан')).map(l => l.split('|')[0].trim());
    } catch (_) {}
    if (legacyCodes.length) {
      for (const c of legacyCodes) VAULT.push({ h: sha256(c), sold: false, tx: '', ts: Date.now(), _tmp_plain: c });
      saveVault();
      /* старый файл обезвреживаем: коды уже только под хешами */
      try { fs.renameSync(F.stock, F.stock + '.migrated-' + Date.now()); } catch (_) {}
    }
  }
}
function saveVault() {
  /* ВАЖНО: открытые коды (_tmp_plain после миграции) НА ДИСК НЕ ПИШЕМ —
     только в памяти, иначе опять утечка при публичном репо */
  const disk = VAULT.map(v => {
    const o = Object.assign({}, v);
    delete o._tmp_plain;
    return JSON.stringify(o);
  });
  fs.writeFileSync(F.vault, disk.join('\n') + '\n');
}
function stockLeft() { return VAULT.filter(v => !v.sold).length; }
loadVault();
function takeCodeFromStock(txHash, amount, plan = 'lifetime') {
  const i = VAULT.findIndex(v => !v.sold);
  if (i >= 0) {
    VAULT[i].sold = true; VAULT[i].tx = txHash; VAULT[i].ts = Date.now();
    VAULT[i].plan = plan; VAULT[i].startedAt = 0;
    const plain = VAULT[i]._tmp_plain; /* если пришёл из миграции — отдадим его; иначе код неизвестен */
    delete VAULT[i]._tmp_plain;
    saveVault();
    if (plain) return { code: plain, source: 'stock' };
    /* хеш есть, а код неизвестен (перезапуск до продажи) — чеканим новый и обновляем хеш */
    const code = mintCode(n => crypto.randomInt(n));
    VAULT[i].h = sha256(code);
    saveVault();
    return { code, source: 'stock-recast' };
  }
  const code = mintCode(n => crypto.randomInt(n));
  VAULT.push({ h: sha256(code), sold: true, tx: txHash, ts: Date.now(), plan, startedAt: 0 });
  saveVault();
  return { code, source: 'minted' };
}
/* коды, пережившие миграцию и ожидающие продажи (только для показа владельцу) */
function unsoldPlainCodes() { return VAULT.filter(v => !v.sold && v._tmp_plain).map(v => v._tmp_plain); }

/* ---------- проверка платежа в блокчейне ---------- */
async function fetchTransfers(fetchImpl, maxPages = 3) {
  const fetchFn = fetchImpl || (globalThis.fetch ? globalThis.fetch.bind(globalThis) : null);
  if (!fetchFn) throw new Error('no fetch');
  const out = [];
  let fingerprint = '';
  for (let page = 0; page < maxPages; page++) {
    const url =
      `https://api.trongrid.io/v1/accounts/${WALLET}/transactions/trc20` +
      `?limit=200&only_to=true&contract_type=trc20transfer` +
      (fingerprint ? `&fingerprint=${fingerprint}` : '');
    const headers = TRONGRID_KEY ? { 'TRON-PRO-API-KEY': TRONGRID_KEY } : {};
    const res = await fetchFn(url, { headers });
    if (!res.ok) {
      const err = new Error('HTTP ' + res.status);
      err.apiBusy = res.status === 429 || res.status >= 500;
      throw err;
    }
    const j = await res.json();
    out.push(...(j.data || []));
    fingerprint = (j.meta && j.meta.fingerprint) || '';
    if (!fingerprint) break;
  }
  return out;
}

/**
 * Проверяет транзакцию и (если всё сошлось) выдаёт код.
 * Возвращает {ok:true, code} или {ok:false, reason}.
 * Причины: bad_hash, not_found, below_price, wrong_recipient,
 *           wrong_token, already_used, api_busy.
 */
const VERIFY_INFLIGHT = new Set();
async function verifyPayment(hash, fetchImpl, ref, planRaw) {
  if (!/^[0-9a-f]{64}$/i.test(String(hash || ''))) return { ok: false, reason: 'bad_hash' };
  const requested = parsePaymentPlan(planRaw);
  if (!requested) return { ok: false, reason: 'bad_plan' };
  const h = String(hash).toLowerCase();
  const redeemed = loadJson(F.redeemed, []);
  if (redeemed.some(r => r.hash === h)) return { ok: false, reason: 'already_used' };
  if (VERIFY_INFLIGHT.has(h)) return { ok: false, reason: 'processing' };
  VERIFY_INFLIGHT.add(h);
  try {
    return await verifyPaymentLocked(h, fetchImpl, requested);
  } finally {
    VERIFY_INFLIGHT.delete(h);
  }
}

async function verifyPaymentLocked(h, fetchImpl, requested) {
  let txs;
  try {
    txs = await fetchTransfers(fetchImpl);
  } catch (e) {
    return { ok: false, reason: e.apiBusy ? 'api_busy' : 'api_error' };
  }
  const tx = txs.find(t => String(t.transaction_id || '').toLowerCase() === h);
  if (!tx) return { ok: false, reason: 'not_found' };
  if (String(tx.to || '') !== WALLET) return { ok: false, reason: 'wrong_recipient' };
  const tokenAddr = String((tx.token_info && tx.token_info.address) || '');
  if (tokenAddr !== USDT_TRC20) return { ok: false, reason: 'wrong_token' };
  const amount = parseInt(tx.value || '0', 10) / 1e6;
  if (!Number.isFinite(amount)) return { ok: false, reason: 'bad_amount' };
  const need = requested.price;
  if (!(amount >= need - 0.001)) {
    return { ok: false, reason: 'below_price', amount, required: need, plan: requested.id };
  }

  /* Старые страницы без параметра тарифа и прежние платежи принимаются как
     постоянный доступ. При оплате Hotel 24 на сумму lifetime выдаём lifetime. */
  const paidPlan = requested.id === 'legacy' ||
    (requested.id === 'hotel24' && amount >= LIFETIME_PRICE - 0.001)
    ? 'lifetime' : requested.id;

  // AML-скрининг отправителя ДО выдачи кода (v4)
  const scr = await screenAddress(tx.from, fetchImpl);
  if (scr.action === 'reject') {
    recordAmlHold(h, tx.from, amount, scr, paidPlan);
    alertSales(`AML: платёж ${amount} USDT ОТКЛОНЁН (${scr.level}: ${scr.detail}). Отправитель ${tx.from}. Код НЕ выдан — вернуть средства вручную; отпустить платёж: /api/aml/release?hash=${h}`);
    return { ok: false, reason: 'aml_risk' };
  }
  if (scr.action === 'hold') {
    recordAmlHold(h, tx.from, amount, scr, paidPlan);
    alertSales(`AML: платёж ${amount} USDT на ручной проверке (${scr.level}: ${scr.detail}). Отправитель ${tx.from}. Решение: /api/aml/release?hash=${h}`);
    return { ok: false, reason: 'aml_review' };
  }

  // Повторно читаем после сетевых вызовов: параллельная проверка того же хэша
  // могла завершиться, пока мы ждали TRON/AML. Не расходуем код и не выдаём лицензию повторно.
  const redeemed = loadJson(F.redeemed, []);
  if (redeemed.some(row => row.hash === h)) return { ok: false, reason: 'already_used' };
  // Платёж подтверждён: выдаём лицензию выбранного тарифа и фиксируем транзакцию.
  const { code, source } = takeCodeFromStock(h, amount, paidPlan);
  const ts = Date.now();
  redeemed.push({ hash: h, code, codeHash: sha256(code), amount, from: tx.from || '', ts, plan: paidPlan });
  saveJson(F.redeemed, redeemed.slice(-2000));
  const sales = loadJson(F.sales, []);
  sales.push({ ts, hash: h, from: tx.from || '', amount, code, codeHash: sha256(code), source, plan: paidPlan, startedAt: 0 });
  saveJson(F.sales, sales.slice(-2000));
  scheduleStateSync();   /* plan и срок хранятся в gh-state вместе с код-хешем */
  alertSales(`ПРОДАЖА! ${amount} USDT — тариф ${paidPlan === 'hotel24' ? 'Проверка отеля / 24 часа' : 'PRO Навсегда'}; tx ${h.slice(0, 10)}… — код выдан автоматически. Продаж: ${sales.length}`);
  return { ok: true, code, amount, plan: paidPlan, startedAt: 0 };
}
/* ---------- отзывы ---------- */
const STOP = new Set(['который','чтобы','приложение','приложения','программа',
  'только','потому','когда','телефон','телефона','телефоне','очень','нужно',
  'также','будто','всего','этого','этой','если','было','быть','моей','мого',
  'есть','ещё','еще','какие','какой','мне','меня','него','него','них','мной']);
function feedbackStats() {
  const fb = loadJson(F.feedback, []);
  const n = fb.length;
  const avg = n ? fb.reduce((s, x) => s + (+x.rating || 0), 0) / n : 0;
  const bad = fb.filter(x => +x.rating <= 3);
  const freq = {};
  for (const x of bad) {
    const words = String(x.text || '').toLowerCase().split(/[^а-яёa-z]+/);
    for (const w of words) {
      if (w.length < 5 || STOP.has(w)) continue;
      freq[w] = (freq[w] || 0) + 1;
    }
  }
  const topIssues = Object.entries(freq)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 7)
    .map(([word, count]) => ({ word, count }));
  return { count: n, avg: +avg.toFixed(2), topIssues };
}

/* ---------- статика ---------- */
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.wasm': 'application/wasm', '.onnx': 'application/octet-stream',
  '.json': 'application/json; charset=utf-8', '.png': 'image/png', '.gif': 'image/gif',
  '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml',
};
/* v55-b (security): защита приватных файлов. Сервер отдаёт статику из корня
   репо — а там лежит склад кодов (sales/), серверная логика (autosale/),
   роадмапы/маркетинг с токенами (marketing/), тесты (tools/). Раньше всё
   это отдавалось публично (включая codes_batch1.txt с непроданными кодами!). */
const PRIVATE_DIRS = ['/sales/', '/autosale/', '/marketing/', '/tools/', '/uploads/'];
const PRIVATE_FILES = ['/telegraph_token.txt', '/deployed.md', '/monetization.md', '/readme.md'];
function isPrivatePath(p) {
  const low = decodeURIComponent(p).toLowerCase();
  if (PRIVATE_DIRS.some(d => low.startsWith(d))) return true;
  if (PRIVATE_FILES.includes(low)) return true;
  if (low.startsWith('/.') || low.includes('/.')) return true; // скрытые файлы (.git, .env, .EasyOCR)
  return false;
}
function serveStatic(req, res, pathname) {
  let rel = pathname;
  if (isPrivatePath(rel)) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('not found');
    return;
  }
  if (rel === '/') rel = '/index.html';
  if (rel === '/blog') {
    res.writeHead(301, { 'Location': '/blog/' });
    res.end();
    return;
  }
  if (rel === '/blog/') rel = '/blog/index.html';
  if (rel === '/landing' || rel === '/landing/') rel = '/landing/index.html';
  if (rel === '/en' || rel === '/en/') rel = '/en/index.html';
  if (rel === '/zh' || rel === '/zh/') rel = '/zh/index.html';
  if (rel === '/ja' || rel === '/ja/') rel = '/ja/index.html';
  if (rel === '/ko' || rel === '/ko/') rel = '/ko/index.html';
  if (rel === '/es' || rel === '/es/') rel = '/es/index.html';
  if (rel === '/pt' || rel === '/pt/') rel = '/pt/index.html';
  /* v59: 10 новых языков (рынки: Европа, Латам, ЮВА, MENA, Индия) */
  for (const L of ['de','fr','it','tr','ar','hi','id','th','vi']) {
    if (rel === '/' + L || rel === '/' + L + '/') rel = '/' + L + '/index.html';
  }
  // Serve static directory index pages (for example /blog/ru/ -> /blog/ru/index.html).
  if (rel.endsWith('/')) rel += 'index.html';
  // This shared config intentionally lives at the repository root; WEBROOT is site/.
  // Serve only this exact public file outside WEBROOT so the blog's data-ref links work.
  const refLinksFile = path.join(ROOT, 'ref-links.js');
  const isRefLinks = rel === '/ref-links.js';
  const full = isRefLinks ? refLinksFile : path.normalize(path.join(WEBROOT, rel));
  if ((!isRefLinks && !full.startsWith(WEBROOT + path.sep)) || (isRefLinks && full !== refLinksFile)) {
    res.writeHead(403); res.end('forbidden'); return;
  }
  fs.readFile(full, (err, data) => {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('not found'); return; }
    if (path.extname(full).toLowerCase() === '.html') trackVisit(rel);
    /* v55-c: gzip для текстовых страниц (index.html 420 КБ → ~130 КБ; лендинги ×3).
       Сжимаем на лету + кэш-карта: TTL 60 с, чистка при переполнении. */
    const ext = path.extname(full).toLowerCase();
    const TEXT = ['.html', '.js', '.json', '.css', '.svg', '.xml', '.txt', '.md'];
    const headers = {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': (rel === '/sw.js' || rel === '/ref-links.js' || ext === '.html') ? 'no-cache' : 'public, max-age=3600',
      'Vary': 'Accept-Encoding',
    };
    const aceptGzip = /gzip/i.test(String(req.headers['accept-encoding'] || ''));
    if (aceptGzip && TEXT.includes(ext) && data.length > 1024) {
      const key = full;
      const c = gzCache.get(key);
      const now = Date.now();
      if (c && now - c.ts < GZ_TTL) {
        headers['Content-Encoding'] = 'gzip';
        res.writeHead(200, headers);
        return res.end(c.buf);
      }
      require('zlib').gzip(data, (e2, buf) => {
        if (e2) { res.writeHead(200, headers); return res.end(data); }
        if (gzCache.size > 200) gzCache.clear();
        gzCache.set(key, { ts: now, buf });
        headers['Content-Encoding'] = 'gzip';
        res.writeHead(200, headers);
        res.end(buf);
      });
      return;
    }
    res.writeHead(200, headers);
    res.end(data);
  });
}
const gzCache = new Map();
const GZ_TTL = 60e3; /* vite: кэш 60 с — правки на лету подхватываются без рестарта */

/* ---------- лимит запросов (v55: сегменты по эндпоинтам, чистка карты) ---------- */
const hits = new Map();
function rateLimited(ip, max = 30, tag = '') {
  const now = Date.now();
  if (hits.size > 5000) for (const [k, v] of hits) if (!v.some(t => now - t < 3600e3)) hits.delete(k);
  const k = ip + '|' + tag;
  const arr = (hits.get(k) || []).filter(t => now - t < 3600e3);
  arr.push(now);
  hits.set(k, arr);
  return arr.length > max;
}

/* ---------- серверная валидация кода (защита от самоделок) ---------- */
function normalizeLicenseCode(raw) {
  const c = String(raw || '').toUpperCase().replace(/[^A-Z2-9]/g, '');
  if (!c.startsWith('AKP') || c.length !== 15) return '';
  return formatCode(c);
}
function codeWasSold(raw) {
  const c = normalizeLicenseCode(raw);
  if (!c || !checkCode(c)) return false;
  const h = sha256(c);
  if (loadJson(F.redeemed, []).some(r =>
    String(r.codeHash || '').toLowerCase() === h || (r.code && normalizeLicenseCode(r.code) === c))) return true;
  if (loadJson(F.sales, []).some(s =>
    String(s.codeHash || '').toLowerCase() === h || (s.code && normalizeLicenseCode(s.code) === c))) return true;
  return VAULT.some(v => v.h === h && v.sold);
}
function getLicense(raw, now = Date.now()) {
  const code = normalizeLicenseCode(raw);
  if (!code || !checkCode(code)) return { valid: false };
  const codeHash = sha256(code);
  const sales = loadJson(F.sales, []);
  const sale = sales.find(s => String(s.codeHash || '').toLowerCase() === codeHash ||
    (s.code && normalizeLicenseCode(s.code) === code));
  const vault = VAULT.find(v => v.h === codeHash && v.sold);
  const redemption = loadJson(F.redeemed, []).find(r =>
    String(r.codeHash || '').toLowerCase() === codeHash || (r.code && normalizeLicenseCode(r.code) === code));
  if (!codeWasSold(code)) return { valid: false };
  const rawPlan = (sale && sale.plan) || (vault && vault.plan) || (redemption && redemption.plan) || 'lifetime';
  const plan = rawPlan === 'hotel24' ? 'hotel24' : 'lifetime'; // коды прежней покупки остаются бессрочными
  const startedAt = plan === 'hotel24'
    ? (+((sale && sale.startedAt) || 0) || +((vault && vault.startedAt) || 0) || +((redemption && redemption.startedAt) || 0))
    : 0;
  const expiresAt = plan === 'hotel24' && startedAt ? startedAt + HOTEL24_MS : null;
  return {
    valid: true, plan, startedAt,
    expiresAt,
    active: plan === 'lifetime' || !startedAt || now < expiresAt,
  };
}
function startLicense(raw, now = Date.now()) {
  const code = normalizeLicenseCode(raw);
  const current = getLicense(code, now);
  if (!current.valid || current.plan !== 'hotel24' || current.startedAt) return current;
  const codeHash = sha256(code);
  const vault = VAULT.find(v => v.h === codeHash && v.sold);
  if (vault) { vault.startedAt = now; saveVault(); }
  const sales = loadJson(F.sales, []);
  for (const sale of sales) {
    if (String(sale.codeHash || '').toLowerCase() === codeHash || (sale.code && normalizeLicenseCode(sale.code) === code)) {
      sale.plan = 'hotel24'; sale.startedAt = now;
    }
  }
  if (sales.length) saveJson(F.sales, sales.slice(-2000));
  const redeemed = loadJson(F.redeemed, []);
  for (const row of redeemed) {
    if (String(row.codeHash || '').toLowerCase() === codeHash || (row.code && normalizeLicenseCode(row.code) === code)) {
      row.plan = 'hotel24'; row.startedAt = now;
    }
  }
  if (redeemed.length) saveJson(F.redeemed, redeemed.slice(-2000));
  scheduleStateSync();
  return getLicense(code, now);
}

/* ---------- круглосуточный мониторинг: алерты и дайджесты ---------- */
/* Куда бить тревогу (любой из каналов, переменными окружения):
   ALERT_TELEGRAM_TOKEN + ALERT_TELEGRAM_CHAT_ID — бот в Telegram;
   ALERT_WEBHOOK_URL — любой вебхук (Slack/Discord/свой). Пусто → копятся
   в alerts.json и видны в панели /admin. */
async function notify(text) {
  try {
    const token = process.env.ALERT_TELEGRAM_TOKEN;
    const chat = OWNER_CHAT || process.env.ALERT_TELEGRAM_CHAT_ID;
    if (token && chat) {
      await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: chat, text }),
      });
    }
    const hook = process.env.ALERT_WEBHOOK_URL;
    if (hook) {
      await fetch(hook, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text, ts: Date.now() }),
      });
    }
  } catch (_) { /* каналы оповещения не должны ронять продажи */ }
}

function alertSales(text) {
  const list = loadJson(F.alerts, []);
  list.push({ ts: Date.now(), text });
  saveJson(F.alerts, list.slice(-500));
  notify('🔔 АнтиКамера PRO: ' + text);
}

/* ---------- счётчик визитов страниц ---------- */
function trackVisit(rel) {
  try {
    const page = rel === '/index.html' ? 'app'
      : rel.startsWith('/blog') ? 'blog'
      : rel.startsWith('/en') ? 'en'
      : rel.startsWith('/zh') ? 'zh'
      : rel.startsWith('/ja') ? 'ja'
      : rel.startsWith('/ko') ? 'ko'
      : rel.startsWith('/es') ? 'es'
      : rel.startsWith('/pt') ? 'pt' : 'ru';
    const day = new Date().toISOString().slice(0, 10);
    const v = loadJson(F.visits, {});
    v[day] = v[day] || {};
    v[day][page] = (v[day][page] || 0) + 1;
    saveJson(F.visits, v);
  } catch (_) {}
}
function visits24() {
  const v = loadJson(F.visits, {});
  const out = { app: 0, ru: 0, en: 0, zh: 0, ja: 0, ko: 0, es: 0, pt: 0, blog: 0 };
  const now = Date.now();
  for (let i = 0; i < 2; i++) {
    const d = new Date(now - i * 86400e3).toISOString().slice(0, 10);
    const day = v[d] || {};
    for (const k of Object.keys(out)) out[k] += day[k] || 0;
  }
  return out;
}

/* ---------- статистика Reddit-поста (для дайджеста) ---------- */
async function redditStatsText() {
  let url = (loadJson(path.join(DIR, 'reddit_post.json'), {}) || {}).url
    || (loadJson(path.join(__dirname, 'reddit_post.json'), {}) || {}).url
    || process.env.REDDIT_POST_URL;
  if (!url) return '';
  try {
    const r = await fetch(url.replace(/\/$/, '') + '.json',
      { headers: { 'User-Agent': 'antikamera-monitor/1.0' } });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const j = await r.json();
    const post = (j[0] && j[0].data && j[0].data.children
      && j[0].data.children[0] && j[0].data.children[0].data) || {};
    return `Reddit-пост: ${post.score ?? '?'} апвоутов · ${post.num_comments ?? '?'} комментариев\n`;
  } catch (e) {
    return 'Reddit-пост: статистика недоступна\n';
  }
}

/* ---------- ночное наблюдение за Reddit-постом (каждые 30 мин) ----------
   Новые комментарии → мгновенное сообщение владельцу в Telegram
   (первые 200 символов, автор), чтобы утром можно было ответить. */
async function redditWatchTick() {
  const stateF = path.join(DIR, 'reddit_state.json');
  const st = loadJson(stateF, {});
  const conf = loadJson(path.join(__dirname, 'reddit_post.json'), {}) || {};
  const url = conf.url || process.env.REDDIT_POST_URL;
  if (!url) return;
  try {
    const r = await fetch(url.replace(/\/$/, '') + '.json',
      { headers: { 'User-Agent': 'antikamera-monitor/1.0' } });
    if (!r.ok) return;
    const j = await r.json();
    const post = (j[0] && j[0].data && j[0].data.children
      && j[0].data.children[0] && j[0].data.children[0].data) || {};
    const seen = new Set(st.seenIds || []);
    const fresh = [];
    const walk = (cs) => {
      for (const c of cs || []) {
        const d = c && c.data;
        if (!d) continue;
        if (d.author && d.author !== 'stablefi' && d.body && d.id && !seen.has(d.id)) {
          fresh.push({ id: d.id, author: d.author, body: String(d.body) });
        }
        if (d.replies && d.replies.data && d.replies.data.children) walk(d.replies.data.children);
      }
    };
    walk((j[1] && j[1].data && j[1].data.children) || []);
    for (const f of fresh) seen.add(f.id);
    // старые значения — ДО обновления
    const prevRemoved = st.removed;
    const prevScore = st.score;
    // новые значения
    const removed = !!(post.banned_by || (post.removed_by_category && post.removed_by_category !== 'moderator_ignored' && post.removed_by_category !== 'author'));
    st.seenIds = [...seen].slice(-300);
    st.num_comments = post.num_comments;
    st.score = post.score;
    st.removed = removed;
    st.ts = Date.now();
    saveJson(stateF, st);   // сохраняем ПОСЛЕ всех изменений
    if (prevRemoved !== undefined && prevRemoved !== removed) {
      notify(removed
        ? '🔔 АнтиКамера PRO: ⚠️ Reddit-пост снова скрыт/удалён — план в marketing/reddit_recovery.md'
        : '🔔 АнтиКамера PRO: ✅ Reddit-пост ВИДЕН в ленте (фильтр снят) — трафик пошёл!');
    }
    if (prevScore !== undefined && post.score > prevScore) {
      notify('🔔 АнтиКамера PRO: 🔺 Reddit-пост: ' + post.score + ' апвоутов (+' + (post.score - prevScore) + ')');
    }
    if (fresh.length) {
      let txt = `💬 Reddit-пост: ${fresh.length} новых комментариев (апвоутов: ${post.score})\n`;
      for (const f of fresh.slice(0, 8)) {
        txt += `\n— u/${f.author}: ${f.body.slice(0, 200)}${f.body.length > 200 ? '…' : ''}\n`;
      }
      if (txt.length > 3500) txt = txt.slice(0, 3500) + '\n…';
      notify('🔔 АнтиКамера PRO: ' + txt);
    }
  } catch (_) { /* наблюдение не должно ронять сервер */ }
}

/* ---------- ежедневный дайджест владельцу (09:00 UTC) ---------- */
async function dailyDigestText() {
  const reddit = await redditStatsText();
  const vis = visits24();
  const sales = loadJson(F.sales, []);
  const dayAgo = Date.now() - 24 * 3600e3;
  const last24 = sales.filter(s => s.ts >= dayAgo);
  const total = sales.reduce((s, x) => s + (+x.amount || 0), 0);
  const fb = feedbackStats();
  let stock = 0;
  try {
    stock = stockLeft();
  } catch (_) {}
  const holds = loadJson(AML.holds, []).filter(h => !h.released);
  const issues = (fb.topIssues || []).map(i => i.word).join(', ');
  return [
    '📊 АнтиКамера PRO — ежедневный итог',
    `Продаж за 24 ч: ${last24.length} на ${last24.reduce((s, x) => s + (+x.amount || 0), 0).toFixed(1)} USDT · всего: ${sales.length} на ${total.toFixed(1)} USDT`,
    `Отзывы: ${fb.count} (средняя ${fb.avg || '—'})${issues ? ' · топ проблем: ' + issues : ''}`,
    `AML-холды в ожидании: ${holds.length} · кодов на складе: ${stock}`,
    `Визиты (за 48 ч): приложение ${vis.app} · RU ${vis.ru} · EN ${vis.en} · ZH ${vis.zh} · JA ${vis.ja} · KO ${vis.ko} · ES ${vis.es} · PT ${vis.pt} · блог ${vis.blog}`,
    `Тарифы: отель 24 ч — ${HOTEL24_PRICE} USDT · PRO навсегда — ${LIFETIME_PRICE} USDT`,
    `Сервер жив: uptime ${Math.round(process.uptime() / 60)} мин · antikamera-pro.onrender.com`,
    reddit,
  ].join('\n');
}
function scheduleDigest() {
  if (!(process.env.ALERT_TELEGRAM_TOKEN && process.env.ALERT_TELEGRAM_CHAT_ID)) return;
  const next = new Date();
  next.setUTCHours(9, 0, 0, 0);
  if (next.getTime() < Date.now()) next.setUTCDate(next.getUTCDate() + 1);
  setTimeout(async () => { await notify(await dailyDigestText()); scheduleDigest(); },
    next.getTime() - Date.now()).unref();
  console.log('Дайджест владельцу запланирован на ' + next.toISOString());
}

/* ---------- AML-скрининг входящих платежей (v4) ----------
   Прежде чем выдать код за оплату, проверяем АДРЕС ОТПРАВИТЕЛЯ:
   1) локальный запрет-лист (сид OFAC + ручные добавления);
   2) PublicAML Intelligence (реальное время): санкции OFAC/EU/иные,
      хакерские адреса, даркнет, воры, миксеры, заморозки Tether/Circle.
   Политика: LOW → выдать код; MEDIUM → hold на ручное решение владельца;
   HIGH/CRITICAL/санкции/заморозка → ОТКАЗ (код не выдаётся, владелец
   уведомляется для ручного возврата средств). API недоступен → код выдаётся
   (fail-open), если AML_STRICT=1 — тогда hold. */
const AML = {
  seed: path.join(__dirname, 'aml_blocklist.seed.txt'),
  blocklist: path.join(DIR, 'aml_blocklist.txt'),
  cache: path.join(DIR, 'aml_cache.json'),
  holds: path.join(DIR, 'aml_rejects.json'),
};
const AML_BAD_CATS = new Set(['sanction', 'hacker', 'ransomware', 'darknet',
  'theft', 'stolen', 'launder', 'laundering', 'fraud', 'scam', 'phishing',
  'terror', 'terrorist', 'mixer', 'gambling', 'csam']);

function loadBlocklist() {
  // base58 РЕГИСТРО-ЗАВИСИМ: валидируем запись как записана, сравнение — без учёта
  const out = new Set();
  for (const f of [AML.seed, AML.blocklist]) {
    try {
      for (const line of fs.readFileSync(f, 'utf8').split('\n')) {
        const a = line.split('|')[0].trim();
        if (/^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(a)) out.add(a.toUpperCase());
      }
    } catch (_) {}
  }
  return out;
}

async function screenAddress(addr, fetchImpl) {
  const A = String(addr || '');
  if (loadBlocklist().has(A.toUpperCase())) {
    return { level: 'BLOCKLIST', action: 'reject', reason: 'aml_risk',
      detail: 'адрес в запрет-листе (OFAC/владелец)' };
  }
  const cache = loadJson(AML.cache, {});
  const hit = cache[A.toUpperCase()];
  if (hit && Date.now() - hit.ts < 24 * 3600e3) return hit.result;
  const fetchFn = fetchImpl || globalThis.fetch;
  let result;
  try {
    const res = await fetchFn('https://intelapi.publicaml.org/v2/enrich', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ addresses: [{ wallet_address: A, chain: 'tron' }], top_n: 1 }),
    });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const j = await res.json();
    const ent = (j.entities || []).find(e => String(e.wallet_address || '').toUpperCase() === A.toUpperCase());
    if (!ent || !ent.risk || !ent.risk.scored) {
      result = { level: 'NO_DATA', action: process.env.AML_STRICT === '1' ? 'hold' : 'issue',
        reason: 'no_data', detail: 'кошелёк без истории — не оценён (новый)' };
    } else {
      const r = ent.risk;
      const level = String(r.level || '').toUpperCase();
      const score = +r.score || 0;
      const br = r.breakdown || {};
      const cats = new Set();
      if (br.direct_attribution && br.direct_attribution.category) cats.add(String(br.direct_attribution.category).toLowerCase());
      if (br.outbound_direct && br.outbound_direct.category) cats.add(String(br.outbound_direct.category).toLowerCase());
      const frozen = br.frozen_direct && (br.frozen_direct.issuers || []).length > 0;
      if (frozen) cats.add('заморожен эмитентом USDT/USDC');
      const directBad = [frozen, ...[...cats]].some(c => c === true || AML_BAD_CATS.has(String(c)));
      const label = ent.label ? String(ent.label).slice(0, 80) : '';
      if (directBad || level === 'CRITICAL' || level === 'HIGH') {
        result = { level: level || 'HIGH', action: 'reject', reason: 'aml_risk',
          detail: `score ${score}; категории: ${[...cats].join(', ') || 'уровень ' + level}; label: ${label}` };
      } else if (level === 'MEDIUM' || score >= 30) {
        result = { level: 'MEDIUM', action: 'hold', reason: 'aml_review',
          detail: `score ${score}; label: ${label}` };
      } else {
        result = { level: level || 'LOW', action: 'issue', reason: 'clean', detail: `score ${score}` };
      }
    }
  } catch (e) {
    result = { level: 'ERR', action: process.env.AML_STRICT === '1' ? 'hold' : 'issue',
      reason: 'api_unavailable', detail: String(e.message || e).slice(0, 120) };
  }
  const c2 = loadJson(AML.cache, {});
  c2[A.toUpperCase()] = { ts: Date.now(), result };
  saveJson(AML.cache, c2);
  return result;
}

function recordAmlHold(h, from, amount, verdict, plan = 'lifetime') {
  const holds = loadJson(AML.holds, []);
  if (holds.some(x => x.hash === h)) return;
  holds.push({ ts: Date.now(), hash: h, from, amount, verdict, plan, released: false });
  saveJson(AML.holds, holds.slice(-500));
}

function releaseAmlHold(hash) {
  const holds = loadJson(AML.holds, []);
  const h = holds.find(x => x.hash === hash && !x.released);
  if (!h) return null;
  h.released = true;
  saveJson(AML.holds, holds);
  const plan = h.plan === 'hotel24' ? 'hotel24' : 'lifetime';
  const { code, source } = takeCodeFromStock(h.hash, h.amount, plan);
  const ts = Date.now();
  const sales = loadJson(F.sales, []);
  sales.push({ ts, hash: h.hash, from: h.from, amount: h.amount,
    code, codeHash: sha256(code), source, plan, startedAt: 0, amlManualRelease: true });
  saveJson(F.sales, sales.slice(-2000));
  const redeemed = loadJson(F.redeemed, []);
  redeemed.push({ hash: h.hash, code, codeHash: sha256(code), amount: h.amount,
    from: h.from || '', ts, plan, amlManualRelease: true });
  saveJson(F.redeemed, redeemed.slice(-2000));
  scheduleStateSync();
  return { code, amount: h.amount, plan };
}

/* ---------- Telegram-интерфейс владельца (v11): команды 24/7 + входящие ---------- */
const TG_HOOK_SECRET = process.env.ALERT_TELEGRAM_TOKEN || '';

/* v64: регистрируем вебхук сами — владельцу достаточно нажать /start.
   Без этого бот не узнает о входящих сообщениях и chat_id не поймать. */
async function registerTelegramWebhook() {
  const token = process.env.ALERT_TELEGRAM_TOKEN;
  /* v67: PUBLIC_URL — это адрес СТАТИКИ (antikamera-pro.onrender.com),
     там нет /api. Вебхук обязан идти на собственный адрес сервиса API.
     Приоритет: SELF_URL → RENDER_EXTERNAL_URL (даётся Render автоматически)
     → только потом PUBLIC_URL как запасной вариант. */
  const base = process.env.SELF_URL
    || process.env.RENDER_EXTERNAL_URL
    || process.env.PUBLIC_URL;
  if (!token || !base) return { ok: false, reason: 'no token or base url' };
  const url = base.replace(/\/$/, '') + '/api/telegram/hook/' + token;
  try {
    const r = await fetch(`https://api.telegram.org/bot${token}/setWebhook`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        url,
        secret_token: token.replace(/:/g, ''),
        allowed_updates: ['message'],
        drop_pending_updates: false,
      }),
    });
    const j = await r.json().catch(() => ({}));
    console.log('Алерты: setWebhook →', j.ok ? 'ok' : JSON.stringify(j).slice(0, 200));
    return j;
  } catch (e) {
    console.log('Алерты: setWebhook ошибка:', String(e).slice(0, 120));
    return { ok: false, reason: String(e) };
  }
}

function tgSend(text, chatOverride) {
  const token = process.env.ALERT_TELEGRAM_TOKEN;
  const chat = chatOverride || OWNER_CHAT || process.env.ALERT_TELEGRAM_CHAT_ID;
  if (!token || !chat) return Promise.resolve(false);
  return fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: chat, text: String(text).slice(0, 4000) }),
  }).then(r => r.ok).catch(() => false);
}

async function telegramCommandReply(raw) {
  const t = String(raw || '').trim();
  const low = t.toLowerCase();
  const sales = loadJson(F.sales, []);
  const revenue = sales.reduce((s, x) => s + (+x.amount || 0), 0).toFixed(1);
  const vis = visits24();
  if (low === '/help' || low === 'help' || low === 'помощь') {
    return ['🤖 АнтиКамера PRO — команды (работают 24/7):',
      '/status — продажи, выручка, визиты',
      '/stats — детали: склад кодов, отзывы, AML',
      '/digest — полный ежедневный отчёт прямо сейчас',
      '/price — тарифы · /visits — визиты по языкам',
      '/tasks — задачи, записанные для агента',
      '/feedback — последние отзывы',
      '/aml T… — проверить адрес отправителя (AML)',
      '/release хэш — выдать код по AML-холду вручную',
      '/block T… — добавить адрес в блок-лист',
      '/ping — проверить, что бот жив',
      '',
      'Любой другой текст — записываю как ЗАДАЧУ для агента:',
      'агент увидит её при следующем сеансе и ответит сюда же.'].join('\n');
  }
  if (low === '/ping' || low === 'тест' || low === '/test') {
    return '🏓 pong — бот на связи · сервер жив (uptime ' + Math.round(process.uptime() / 60) + ' мин)';
  }
  if (low === '/status' || low === 'статус' || low.startsWith('продажи')) {
    return ['📊 Статус · ' + new Date().toISOString().slice(0, 16).replace('T', ' ') + ' UTC',
      'Продаж: ' + sales.length + ' · выручка: ' + revenue + ' USDT',
      'Визиты (48 ч): app ' + vis.app + ' · RU ' + vis.ru + ' · EN ' + vis.en + ' · ZH ' + vis.zh +
        ' · JA ' + vis.ja + ' · KO ' + vis.ko + ' · ES ' + vis.es + ' · PT ' + vis.pt + ' · блог ' + vis.blog,
      'Сервер: uptime ' + Math.round(process.uptime() / 60) + ' мин'].join('\n');
  }
  if (low === '/stats' || low === 'статистика') {
    let stock = 0;
    try { stock = stockLeft(); } catch (_) {}
    const fb = feedbackStats();
    const holds = loadJson(AML.holds, []).filter(h => !h.released).length;
    return ['📈 Детали:',
      'Кодов на складе: ' + stock,
      'Отзывы: ' + fb.count + ' (средняя ' + (fb.avg || '—') + ')' +
        (fb.topIssues.length ? ' · топ проблем: ' + fb.topIssues.map(i => i.word).join(', ') : ''),
      'AML: холдов в ожидании ' + holds + ' · всего отклонено ' + loadJson(AML.holds, []).length,
      'Всего продаж: ' + sales.length + ' на ' + revenue + ' USDT'].join('\n');
  }
  if (low === '/digest' || low === 'отчёт' || low === 'отчет') {
    return await dailyDigestText();
  }
  if (low === '/price' || low === 'цена') {
    return '💰 Проверка отеля / 24 часа: ' + HOTEL24_PRICE + ' USDT · PRO Навсегда: ' + LIFETIME_PRICE + ' USDT (TRC20)';
  }
  if (low === '/visits' || low === 'визиты') {
    return '👁 Визиты за 48 ч:\napp ' + vis.app + ' · RU ' + vis.ru + ' · EN ' + vis.en + ' · ZH ' + vis.zh +
      ' · JA ' + vis.ja + ' · KO ' + vis.ko + ' · ES ' + vis.es + ' · PT ' + vis.pt + ' · блог ' + vis.blog;
  }
  if (low === '/tasks' || low === 'задачи') {
    const list = loadJson(F.inbox, []);
    if (!list.length) return '📭 Задач для агента нет. Напишите любой текст — запишу.';
    return '📥 Задач для агента: ' + list.length + '\n' + list.slice(-10).map((x, i) =>
      (i + 1) + '. ' + new Date(x.ts).toISOString().slice(5, 16).replace('T', ' ') + ' — ' + String(x.text).slice(0, 120)).join('\n');
  }
  if (low === '/feedback' || low.startsWith('отзыв')) {
    const fb = loadJson(F.feedback, []).slice(-5).reverse();
    if (!fb.length) return 'Отзывов пока нет.';
    return '💬 Последние отзывы:\n' + fb.map(x => '★' + x.rating + ' — ' + String(x.text || '').slice(0, 120)).join('\n');
  }
  if (low.startsWith('/aml ')) {
    const addr = t.slice(5).trim();
    if (!/^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(addr)) return 'Формат адреса неверный (нужен TRON-адрес вида T…).';
    const v = await screenAddress(addr);
    return '🔎 AML ' + addr + ':\nуровень ' + v.level + ' · решение ' + v.action + '\n' + v.detail;
  }
  if (low.startsWith('/release ')) {
    const h = t.slice(9).trim().toLowerCase();
    const r = releaseAmlHold(h);
    if (!r) return 'Холд не найден или уже закрыт.';
    alertSales('AML: код выдан по команде из Telegram');
    return '✅ Код выдан: ' + r.code + ' (оплата ' + r.amount + ' USDT)';
  }
  if (low.startsWith('/block ')) {
    const addr = t.slice(7).trim();
    if (!/^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(addr)) return 'Формат адреса неверный.';
    fs.appendFileSync(AML.blocklist, addr + ' | командой из Telegram | ' + new Date().toISOString().slice(0, 10) + '\n');
    return '⛔ Адрес добавлен в блок-лист: ' + addr;
  }
  // всё остальное — входящая задача для агента
  const inbox = loadJson(F.inbox, []);
  inbox.push({ ts: Date.now(), text: t.slice(0, 1000) });
  saveJson(F.inbox, inbox.slice(-200));
  return '📩 Записал как задачу (в очереди ' + inbox.length + '). Агент ответит при следующем сеансе — ответ придёт сюда.\nМгновенно: /status, /digest, /help';
}

async function handleTelegramUpdate(upd) {
  try {
    const msg = upd && upd.message;
    if (!msg || !msg.text) return true;
    const chat = msg.chat && String(msg.chat.id);
    const myChat = OWNER_CHAT || process.env.ALERT_TELEGRAM_CHAT_ID;

    /* v66: пока владелец не известен — цепляем chat_id из ЛЮБОГО сообщения
       в личном чате. Не только /start: у людей нет кнопки Start, если они
       когда-то уже открывали бота, а некоторые пишут «старт» без слэша. */
    const isPrivate = (msg.chat && msg.chat.type === 'private');
    console.log('TG: входящее от chat=' + chat + ' type=' + (msg.chat && msg.chat.type) +
      ' text=' + JSON.stringify(String(msg.text || '').slice(0, 40)) +
      ' | owner=' + (OWNER_CHAT || 'нет'));
    const txt = String(msg.text || '').trim();
    const looksLikeStart = /^\/?\s*(start|begin|старт|начать|привет|hi|hello|здравствуйте|connect)\b/i.test(txt);
    if (!myChat && chat && isPrivate && (looksLikeStart || txt.length > 0)) {
      OWNER_CHAT = chat;
      await tgSend('Подключено. Сюда будут приходить уведомления о продажах AntiCamera PRO.\n\nКоманды: /stats — сводка, /help — список.', chat);
      scheduleStateSync();
      console.log('Алерты: владелец подключён, chat_id=' + chat);
      return true;
    }

    if (!myChat || chat !== String(myChat)) {
      /* кто-то посторонний написал боту — вежливо молчим, но пишем в лог */
      if (!myChat && chat) console.log('Алерты: незнакомый чат ' + chat + ' (нет /start) — проигнорирован');
      return true;
    }
    const stF = path.join(DIR, 'tg_state.json');
    const st = loadJson(stF, {});
    if (upd.update_id !== undefined) {
      if (upd.update_id <= (st.lastUpdateId || 0)) return true;  // защита от повторов
      st.lastUpdateId = upd.update_id;
      saveJson(stF, st);
    }
    const reply = await telegramCommandReply(msg.text);
    if (reply) await tgSend(reply);
    return true;
  } catch (_) { return true; }
}

/* ---------- панель админа ---------- */
const ADMIN_HTML = `<!DOCTYPE html><html lang="ru"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>АнтиКамера PRO — панель продавца</title><style>
body{background:#0b0f14;color:#e8eef5;font:15px/1.5 system-ui,sans-serif;margin:0;padding:20px}
.w{max-width:720px;margin:0 auto}.g{display:grid;grid-template-columns:repeat(4,1fr);gap:10px;margin-top:14px}
.c{background:#131a23;border:1px solid #26313f;border-radius:12px;padding:12px;text-align:center}
.c b{display:block;font-size:24px;color:#ff9440}.c span{font-size:11px;color:#93a3b5}
h2{font-size:17px;margin:22px 0 8px}table{width:100%;border-collapse:collapse;font-size:13px}
td,th{padding:7px 8px;border-bottom:1px solid #26313f;text-align:left}
.f{background:#131a23;border-radius:10px;padding:9px 12px;margin-top:8px;font-size:13.5px}
.f .r{color:#ff9440}.f .d{color:#93a3b5;font-size:11.5px}
.err{color:#ff8080;padding:20px}
</style></head><body><div class="w"><h1>АнтиКамера PRO — панель продавца</h1>
<div id="app">Загрузка…</div></div>
<script>
const KEY = new URLSearchParams(location.search).get('key') || '';
async function go() {
  try {
    const st = await (await fetch('/api/stats?key=' + encodeURIComponent(KEY))).json();
    const fb = await (await fetch('/api/feedback/list?key=' + encodeURIComponent(KEY))).json();
    if (st.error) { document.getElementById('app').innerHTML =
      '<div class="err">Неверный ключ администратора.</div>'; return; }
    const fmt = t => new Date(t).toLocaleString('ru-RU');
    /* v133: всё, что пришло извне (хэш транзакции, суммы), экранируем —
       блокчейн-хэш теоретически управляется отправителем, а админка
       исполняет это как HTML (был само-XSS в панели с ключом). */
    const esc = v => String(v == null ? '' : v).replace(/[<>&"']/g, c =>
      ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&#39;' }[c]));
    const rows = (st.sales || []).slice().reverse().slice(0, 30).map(s =>
      '<tr><td>' + fmt(s.ts) + '</td><td>' + esc(s.amount) + ' USDT</td><td><code style="font-size:11px">' +
      esc(String(s.hash || '').slice(0, 10)) + '…</code></td><td>' + esc(s.code) + '</td></tr>').join('');
    const fbs = (fb.list || []).slice().reverse().slice(0, 40).map(x =>
      '<div class="f"><span class="r">' + '★'.repeat(+x.rating || 0) +
      '</span> ' + (x.text ? String(x.text).replace(/[<>&]/g, c =>
      ({'<':'&lt;','>':'&gt;','&':'&amp;'}[c])) : '(без текста)') +
      (x.contact ? ' — <b>' + String(x.contact).replace(/[<>&]/g, '') + '</b>' : '') +
      '<div class="d">' + fmt(x.ts) + '</div></div>').join('');
    const issues = (st.feedback && st.feedback.topIssues || []).map(i =>
      '<b>' + esc(i.word) + '</b> ×' + esc(i.count)).join(' · ') || '—';
    document.getElementById('app').innerHTML =
      '<div class="g"><div class="c"><b>' + (st.revenue || 0).toFixed(1) +
      '</b><span>USDT выручка</span></div><div class="c"><b>' + (st.salesCount || 0) +
      '</b><span>продаж</span></div><div class="c"><b>' + (st.codesLeft | 0) +
      '</b><span>кодов на складе</span></div><div class="c"><b>' +
      (st.feedback ? st.feedback.avg : '—') + '</b><span>средняя оценка</span></div></div>' +
      '<h2>Приоритеты улучшений (из негативных отзывов)</h2><div class="f">' + issues +
      '</div><h2>Последние продажи</h2><table><tr><th>Дата</th><th>Сумма</th><th>tx</th><th>Код</th></tr>' +
      (rows || '<tr><td colspan=4>пока нет продаж</td></tr>') + '</table>' +
      '<h2>Отзывы (' + (st.feedback ? st.feedback.count : 0) + ')</h2>' +
      (fbs || '<div class="f">пока пусто</div>');
  } catch (e) {
    document.getElementById('app').innerHTML = '<div class="err">Ошибка загрузки: ' + e.message + '</div>';
  }
}
go();
</script></body></html>`;

/* ---------- HTTP-сервер ---------- */
/* ---------- v133: безопасность CORS и админ-ключа ---------- */
/* Раньше API отвечал Access-Control-Allow-Origin: * (включая /api/stats?key=…),
   а ключ сравнивался через !== — при любом веб-сервисе, знающем URL, это
   позволяло перебирать/перехватывать. Теперь: origin из белого списка,
   сравнение в постоянном времени, и /api/* не отдаёт wildcard. */
const CORS_OK = [ 
  'https://antikamera-pro.onrender.com',
  'https://antikamera-web.onrender.com',
  'https://antikamera-api.onrender.com',
].concat(String(process.env.CORS_EXTRA || '').split(',').map(x => x.trim()).filter(Boolean));
function corsOrigin(req) {
  const o = String((req && req.headers && req.headers.origin) || '');
  if (!o) return '';                    /* same-origin / curl — заголовок не нужен */
  if (CORS_OK.includes(o)) return o;
  if (/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(o)) return o;  /* локальная разработка */
  return '';
}
function sameKey(a, b) {
  const x = Buffer.from(String(a == null ? '' : a)), y = Buffer.from(String(b == null ? '' : b));
  if (x.length !== y.length) return false;
  try { return crypto.timingSafeEqual(x, y); } catch (_) { return false; }
}
function adminOk(u) { return sameKey(u.searchParams.get('key') || '', ADMIN_KEY); }

/* ---------- v133: привязка выданного кода к сессии покупателя ---------- */
/* Код не хранится на сервере в открытом виде: он шифруется AES-256-GCM ключом,
   выведенным из секрета сервера + идентификатора сессии + хэша транзакции.
   Чужой браузер с тем же хэшем получит «already_used» (проверка выше), а
   подделанный токен не расшифруется. */
/* v133-b: ключ шифрования кодов активации.
   Порядок: SEAL_SECRET (env) → сохранённый на диске .seal_secret → ADMIN_KEY.
   Файл решает проблему «перезапуск = другой ключ = codeToken не расшифровывается»:
   пока SEAL_SECRET не задан в панели, ключ всё равно стабилен между рестартами.
   Сменился SEAL_SECRET → старые codeToken не читаются (сами коды PRO валидны,
   покупатель активирует код заново — он сохранён у него в localStorage как
   akp_code / в истории покупки письма, а /api/verify по хэшу выдаст новый токен). */
let SEAL_SECRET = process.env.SEAL_SECRET || '';
if (!SEAL_SECRET) {
  const sealFile = path.join(DIR, '.seal_secret');
  try {
    if (fs.existsSync(sealFile)) {
      SEAL_SECRET = fs.readFileSync(sealFile, 'utf8').trim();
    }
  } catch (_) {}
  if (!SEAL_SECRET) {
    SEAL_SECRET = crypto.randomBytes(32).toString('base64url');
    try { fs.writeFileSync(sealFile, SEAL_SECRET, { mode: 0o600 }); } catch (_) {}
    console.log('SEAL: ключ сгенерирован и сохранён в ' + sealFile + ' (задайте SEAL_SECRET в панели Render для гарантии)');
  } else {
    console.log('SEAL: ключ восстановлен из файла');
  }
} else {
  console.log('SEAL: ключ из переменной окружения SEAL_SECRET');
}
function sealKey(sid, hash) {
  return crypto.createHash('sha256').update(SEAL_SECRET + '|' + sid + '|' + String(hash).toLowerCase()).digest();
}
function sealCode(code, sid, hash) {
  try {
    const txHash = String(hash || '').toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(txHash)) return '';
    const iv = crypto.randomBytes(12);
    const c = crypto.createCipheriv('aes-256-gcm', sealKey(sid, txHash), iv);
    const enc = Buffer.concat([c.update(String(code), 'utf8'), c.final()]);
    const payload = Buffer.concat([iv, c.getAuthTag(), enc]).toString('base64url');
    // v2 embeds the public tx hash so the encrypted token survives sealed_codes.json loss.
    return 'v2.' + txHash + '.' + payload;
  } catch (_) { return ''; }
}
function unsealCode(token, sid, hashHint) {
  try {
    const value = String(token || '');
    let hash = '', payload = '';
    const v2 = /^v2\.([0-9a-f]{64})\.([A-Za-z0-9_-]+)$/.exec(value);
    if (v2) {
      hash = v2[1]; payload = v2[2];
    } else {
      // Compatibility with tokens issued before v2; they still need their saved lookup row.
      const rec = loadJson(F.sealed, []).find(r => r.sid === sid && r.token === value);
      if (!rec) return '';
      hash = String(rec.hash || '').toLowerCase(); payload = value;
    }
    if (!/^[0-9a-f]{64}$/.test(hash)) return '';
    const raw = Buffer.from(payload, 'base64url');
    if (raw.length < 29) return '';
    const iv = raw.subarray(0, 12), tag = raw.subarray(12, 28), enc = raw.subarray(28);
    const c = crypto.createDecipheriv('aes-256-gcm', sealKey(sid, hash), iv);
    c.setAuthTag(tag);
    return Buffer.concat([c.update(enc), c.final()]).toString('utf8');
  } catch (_) { return ''; }
}
/* «предохранитель»: если кто-то перебирает коды и они «валидны» — эндпоинт
   уходит в локдаун и владелец получает алерт. Нормальный пользователь
   активирует один код один раз. */
const checkBreaker = {
  open: false, hits: [], trippedAt: 0,
  trip(code, ip) {
    const now = Date.now();
    this.hits = this.hits.filter(t => now - t < 10 * 60e3);
    this.hits.push(now);
    if (this.hits.length >= 5 && !this.open) {
      this.open = true; this.trippedAt = now;
      try { alertSales('🚨 Возможный перебор кодов активации: ' + this.hits.length + ' «валидных» проверок за 10 мин с ' + ip + '. /api/check заблокирован на 30 мин. Если это вы — перезапустите сервис.'); } catch (_) {}
      setTimeout(() => { this.open = false; this.hits = []; }, 30 * 60e3).unref();
    }
  },
};

let CURRENT_REQ = null;   /* v133: чтобы json() без аргумента req тоже отдавал CORS-заголовок */
function json(res, code, obj, req) {
  req = req || CURRENT_REQ;
  const h = {
    'Content-Type': 'application/json; charset=utf-8',
    'X-Content-Type-Options': 'nosniff',
  };
  const o = corsOrigin(req);
  if (o) { h['Access-Control-Allow-Origin'] = o; h['Vary'] = 'Origin'; }
  res.writeHead(code, h);
  res.end(JSON.stringify(obj));
}
async function readJsonBody(req, limit = 4096) {
  let body = '';
  for await (const chunk of req) {
    body += chunk;
    if (body.length > limit) throw new Error('body_too_large');
  }
  try { return JSON.parse(body || '{}'); } catch (_) { throw new Error('bad_json'); }
}

function start() {
  const server = http.createServer(async (req, res) => {
    CURRENT_REQ = req;
    const u = new URL(req.url, 'http://x');
    const ip = req.socket.remoteAddress || '?';

    if (req.method === 'OPTIONS') {
      const o = corsOrigin(req);
      const h = { 'Access-Control-Allow-Methods': 'GET,POST,OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type, X-AKP-Session' };
      if (o) { h['Access-Control-Allow-Origin'] = o; h['Vary'] = 'Origin'; }
      res.writeHead(o ? 204 : 403, h);
      return res.end();
    }

    /* API */
    if (u.pathname === '/api/verify') {
      if (rateLimited(ip)) return json(res, 429, { ok: false, reason: 'rate_limited' }, req);
      await STATE_INIT_PROMISE;
      /* Хэш транзакции публичен, поэтому обязательно привязываем результат к
         случайному ID браузера и возвращаем только зашифрованный лиценз-ключ. */
      const hash = u.searchParams.get('hash') || '';
      const sid = String(req.headers['x-akp-session'] || u.searchParams.get('s') || '').slice(0, 64);
      if (!/^[a-f0-9]{32,64}$/i.test(sid)) return json(res, 400, { ok: false, reason: 'session_required' }, req);
      const r = await verifyPayment(hash, null, '', u.searchParams.get('plan'));
      if (r.ok && r.code) {
        r.codeToken = sealCode(r.code, sid, hash);
        if (!r.codeToken) return json(res, 500, { ok: false, reason: 'token_error' }, req);
        const sealed = loadJson(F.sealed, []).filter(x => x.sid !== sid);
        sealed.push({ sid, token: r.codeToken, hash, ts: Date.now() });
        saveJson(F.sealed, sealed.slice(-500));
        delete r.code;
      }
      return json(res, 200, r, req);
    }

    if (u.pathname === '/api/feedback' && req.method === 'POST') {
      if (rateLimited(ip, 12, 'fb')) return json(res, 429, { ok: false, reason: 'rate_limited' });
      let body = '';
      for await (const chunk of req) {
        body += chunk;
        if (body.length > 4096) return json(res, 413, { ok: false });
      }
      try {
        const d = JSON.parse(body);
        const fb = loadJson(F.feedback, []);
        fb.push({
          ts: Date.now(),
          rating: Math.min(5, Math.max(0, +d.rating || 0)),
          text: String(d.text || '').slice(0, 1000),
          contact: String(d.contact || '').slice(0, 100),
        });
        saveJson(F.feedback, fb.slice(-2000));
        if (+d.rating <= 3) {
          alertSales(`НЕГАТИВНЫЙ ОТЗЫВ (${d.rating}★): «${String(d.text || '').slice(0, 200)}» ${d.contact ? '· контакт: ' + d.contact : ''} — приоритет к улучшению!`);
        }
        return json(res, 200, { ok: true });
      } catch (_) {
        return json(res, 400, { ok: false });
      }
    }

    if (u.pathname === '/api/feedback/list') {
      if (!adminOk(u)) return json(res, 403, { error: 'bad key' }, req);
      return json(res, 200, { list: loadJson(F.feedback, []) });
    }

    if (u.pathname === '/api/license/status' || u.pathname === '/api/license/start') {
      if (req.method !== 'POST') return json(res, 405, { ok: false, reason: 'method_not_allowed' }, req);
      if (rateLimited(ip, 30, 'license')) return json(res, 429, { ok: false, reason: 'rate_limited' }, req);
      await STATE_INIT_PROMISE;
      let body;
      try { body = await readJsonBody(req, 4096); }
      catch (e) { return json(res, e.message === 'body_too_large' ? 413 : 400, { ok: false, reason: e.message }, req); }
      const sid = String(req.headers['x-akp-session'] || '').slice(0, 64);
      const token = String(body.token || '').slice(0, 1200);
      let code = token && sid ? unsealCode(token, sid) : '';
      if (!code) code = normalizeLicenseCode(body.code || '');
      if (!code) return json(res, 200, { ok: true, valid: false, reason: token ? 'bad_token' : 'not_found' }, req);
      const license = u.pathname.endsWith('/start') ? startLicense(code) : getLicense(code);
      return json(res, 200, { ok: true, ...license }, req);
    }

    if (u.pathname === '/api/check') {
      if (rateLimited(ip)) return json(res, 429, { ok: false });
      await STATE_INIT_PROMISE;
      /* v133: локдаун — массовый перебор «валидных» кодов блокирует эндпоинт целиком */
      if (checkBreaker.open) return json(res, 503, { valid: false, reason: 'locked' });
      const token = u.searchParams.get('t') || '';
      const sid = String(req.headers['x-akp-session'] || u.searchParams.get('s') || '').slice(0, 64);
      if (token && sid) {
        const code = unsealCode(token, sid);
        if (!code) return json(res, 200, { valid: false, reason: 'bad_token' });
        const license = getLicense(code);
        if (license.valid) checkBreaker.trip(code, ip);
        return json(res, 200, { valid: license.valid, license: license.valid ? license : undefined }, req);
      }
      const c = normalizeLicenseCode(u.searchParams.get('code') || '');
      const license = getLicense(c);
      if (license.valid) checkBreaker.trip(c, ip);
      return json(res, 200, { valid: license.valid, license: license.valid ? license : undefined,
        code_masked: license.valid ? c.slice(0, 7) + '····' : undefined }, req);
    }

    /* AML-админ (ключ обязателен): проверка адреса, hold-лист, возврат решения, пополнение блок-листа */
    if (u.pathname === '/api/digest') {
      if (!adminOk(u)) return json(res, 403, { error: 'bad key' }, req);
      const text = await dailyDigestText();
      await notify(text);
      return json(res, 200, { sent: true, text });
    }
    if (u.pathname === '/api/aml/check') {
      if (!adminOk(u)) return json(res, 403, { error: 'bad key' }, req);
      const addr = (u.searchParams.get('address') || '').trim();
      if (!/^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(addr)) return json(res, 400, { error: 'bad address' });
      const verdict = await screenAddress(addr);
      return json(res, 200, { address: addr, verdict });
    }
    if (u.pathname === '/api/aml/holds') {
      if (!adminOk(u)) return json(res, 403, { error: 'bad key' }, req);
      return json(res, 200, { list: loadJson(AML.holds, []) });
    }
    if (u.pathname === '/api/aml/release') {
      if (!adminOk(u)) return json(res, 403, { error: 'bad key' }, req);
      const h = (u.searchParams.get('hash') || '').toLowerCase();
      const r = releaseAmlHold(h);
      if (!r) return json(res, 404, { error: 'hold not found or already released' });
      alertSales(`AML: владелец подтвердил платёж ${h.slice(0, 10)}… вручную — код ${r.code} выдан`);
      return json(res, 200, r);
    }
    if (u.pathname === '/api/aml/block') {
      if (!adminOk(u)) return json(res, 403, { error: 'bad key' }, req);
      const addr = (u.searchParams.get('address') || '').trim();
      if (!/^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(addr)) return json(res, 400, { error: 'bad address' });
      fs.appendFileSync(AML.blocklist, `${addr} | вручную владельцем | ${new Date().toISOString().slice(0, 10)}\n`);
      return json(res, 200, { ok: true, blocked: addr });
    }

    /* публичная сводка отзывов — для лендинга (контакты не разглашаются) */
    if (u.pathname === '/api/public/summary') {
      const fb = loadJson(F.feedback, []);
      const good = fb.filter(x => +x.rating >= 4 && (x.text || '').trim());
      const strip = s => String(s).replace(/[<>]/g, '').slice(0, 140);
      const sales = loadJson(F.sales, []);
      return json(res, 200, {
        price: PRICE, // legacy compatibility only
        plans: { hotel24: HOTEL24_PRICE, lifetime: LIFETIME_PRICE },
        visits: visits24(),
        count: fb.length,
        avg: fb.length ? +(fb.reduce((s, x) => s + (+x.rating || 0), 0) / fb.length).toFixed(1) : 0,
        quotes: good.slice(-3).reverse().map(x => ({ rating: +x.rating, text: strip(x.text) })),
      });
    }



    /* Reddit-релей (30.11): чтение www.reddit.com с IP Render (в песочнике IP заблокирован).
       GET /api/reddit-relay?p=<путь> — только www.reddit.com, только GET; cookie при необходимости
       передаётся в параметре c и не хранится на сервере. */
    /* v133: релеи Reddit выключены по умолчанию (REDDIT_RELAY=1 включает).
       Публичный прокси на боевом сервере — это чужой трафик под нашим IP. */
    if (/^\/api\/reddit-(relay|post|probe)$/.test(u.pathname) && process.env.REDDIT_RELAY !== '1') {
      return json(res, 410, { error: 'relay disabled' }, req);
    }

    if (u.pathname === '/api/reddit-relay') {
      if (ADMIN_KEY && u.searchParams.get('key') !== ADMIN_KEY) return json(res, 403, { error: 'bad key' }); /* v55-b */
      if (rateLimited(ip, 240, 'rr')) return json(res, 429, { error: 'rate limited' });
      const p = u.searchParams.get('p') || '';
      if (!/^\/[A-Za-z0-9_\-./?&=%]*$/.test(p) || p.includes('..')) return json(res, 400, { error: 'bad path' });
      const c = u.searchParams.get('c') || '';
      const hs = u.searchParams.get('h') || 'www';
      const host = hs === 'old' ? 'old.reddit.com' : (hs === 'mod' ? 'mod.reddit.com' : 'www.reddit.com');
      const lib = require('https');
      const hr = { 'User-Agent': String(u.searchParams.get('ua') || 'antikamera-poster/1.0 (by /u/stablefi)'), 'Accept': String(u.searchParams.get('ac') || 'application/json') };
      if (c) hr.Cookie = c;
      return new Promise(done => {
        const req = lib.request('https://' + host + p, { timeout: 15000, headers: hr }, r => {
          let b = ''; r.on('data', ch => { b += ch; }); r.on('end', () => {
            const hout = { 'Content-Type': r.headers['content-type'] || 'application/json; charset=utf-8' };
            if (r.headers.location) hout['X-Reddit-Location'] = r.headers.location.slice(0, 300);
            res.writeHead(r.statusCode, hout);
            res.end(b); done();
          });
        });
        req.on('error', e => { json(res, 502, { error: String(e).slice(0, 120) }); done(); });
        req.end();
      });
    }


    /* Reddit-релей POST (30.11): только /api/* эндпоинты www.reddit.com, cookie в теле запроса,
       на сервере не хранится. Тело: { p: '/api/...', c: 'cookie', f: 'form-urlencoded', mh: 'modhash' } */
    if (u.pathname === '/api/reddit-post' && req.method === 'POST') {
      if (ADMIN_KEY && u.searchParams.get('key') !== ADMIN_KEY) return json(res, 403, { error: 'bad key' }); /* v55-b */
      if (rateLimited(ip, 40, 'rp')) return json(res, 429, { error: 'rate limited' });
      let body = '', big = false;
      await new Promise(done => {
        req.on('data', ch => { body += ch; if (body.length > 65536) { big = true; body = body.slice(0, 65536); req.destroy(); } });
        req.on('end', done); req.on('error', done); req.on('close', done);
      });
      if (big) return json(res, 413, { error: 'too large' });
      let q = {}; try { q = JSON.parse(body); } catch (_) {}
      const pq = String(q.p || ''), c = String(q.c || ''), f = String(q.f || ''), mh = String(q.mh || ''), bt = String(q.b || ''), st = String(q.st || '');
      const hq = String(q.h || 'www');
      const host = hq === 'old' ? 'old.reddit.com' : (hq === 'mod' ? 'mod.reddit.com' : 'www.reddit.com');
      const qi = pq.indexOf('?');
      const ppath = qi < 0 ? pq : pq.slice(0, qi), pqry = qi < 0 ? '' : pq.slice(qi);
      if (!/^\/(api|svc)\/[A-Za-z0-9_\-./]+$/.test(ppath)) return json(res, 400, { error: 'bad path' });
      const lib = require('https');
      const hr = {
        'User-Agent': String(q.ua || 'antikamera-poster/1.0 (by /u/stablefi)'),
        'Content-Type': 'application/x-www-form-urlencoded',
        'Accept': 'application/json, text/plain, */*'
      };
      if (c) hr.Cookie = c;
      if (mh) hr['X-Modhash'] = mh;
      if (bt) hr['Authorization'] = 'Bearer ' + bt;
      if (st) hr['X-Session-Tracker'] = st;
      if (q.or) hr['Origin'] = String(q.or);
      if (q.ct) hr['Content-Type'] = String(q.ct);
      if (q.rf) hr['Referer'] = String(q.rf);
      if (q.ua && q.or) { hr['Accept-Language'] = 'en-US,en;q=0.9'; hr['sec-fetch-site'] = 'same-origin'; hr['sec-fetch-mode'] = 'cors'; hr['sec-fetch-dest'] = 'empty'; }
      return new Promise(done => {
        const rq = lib.request('https://' + host + ppath + pqry, { method: 'POST', timeout: 15000, headers: hr }, r => {
          let b = ''; r.on('data', ch => { b += ch; }); r.on('end', () => {
            res.writeHead(r.statusCode, { 'Content-Type': r.headers['content-type'] || 'application/json; charset=utf-8' });
            res.end(b); done();
          });
        });
        rq.on('error', e => { json(res, 502, { error: String(e).slice(0, 120) }); done(); });
        rq.end(f);
      });
    }

    /* Reddit-проба (30.11): доступность хостов с IP Render — для релея API */
    if (u.pathname === '/api/reddit-probe') {
      if (ADMIN_KEY && u.searchParams.get('key') !== ADMIN_KEY) return json(res, 403, { error: 'bad key' }); /* v55-b */
      const AUA = 'antikamera-poster/1.0 (by /u/stablefi)';
      const tryUrl = (url, opts) => new Promise(rs => {
        const lib = require('https');
        const req = lib.request(url, { ...opts, timeout: 12000, headers: { 'User-Agent': AUA, ...(opts.headers || {}) } }, r => {
          let b = ''; r.on('data', c => { if (b.length < 300) b += c; });
          r.on('end', () => rs({ status: r.statusCode, body: b.slice(0, 120) }));
        });
        req.on('error', e => rs({ status: 0, body: String(e).slice(0, 120) }));
        req.end(opts.body || undefined);
      });
      const out = {};
      out.token = await tryUrl('https://www.reddit.com/api/v1/access_token', {
        method: 'POST', auth: 'testid:testsecret', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: 'grant_type=password&username=x&password=y'
      });
      out.oauth = await tryUrl('https://oauth.reddit.com/api/v1/me', { headers: { Authorization: 'Bearer garbage' } });
      out.www = await tryUrl('https://www.reddit.com/r/SideProject/new/.json?limit=2', {});
      return json(res, 200, out);
    }

    /* живость для внешних аптайм-мониторов */
    if (u.pathname === '/healthz') {
      return json(res, 200, {
        ok: true,
        uptime: Math.round(process.uptime()),
        sales: loadJson(F.sales, []).length,
        telegramAlerts: !!(process.env.ALERT_TELEGRAM_TOKEN && (OWNER_CHAT || process.env.ALERT_TELEGRAM_CHAT_ID)),
        ownerChat: OWNER_CHAT ? ('…' + String(OWNER_CHAT).slice(-4)) : null,
        state: {
          enabled: stateEnabled(),
          repo: STATE_REPO ? STATE_REPO.split('/')[1] || STATE_REPO : '',
          branch: STATE_BRANCH,
          lastSha: !!STATE_SHA,
          lastError: STATE_LAST_ERROR,
        },
      });
    }

    /* v68: сброс/просмотр владельца Telegram (только с ключом админа).
       Нужен, когда в память попал тестовый chat_id и живые сообщения
       владельца отбрасываются как «чужие». */
    if (u.pathname === '/api/telegram/owner') {
      if (!adminOk(u)) return json(res, 403, { error: 'bad key' }, req);
      if (req.method === 'POST') {
        const newOwner = u.searchParams.get('chat') || '';
        OWNER_CHAT = newOwner;
        scheduleStateSync();
        console.log('Алерты: владелец ' + (newOwner ? 'установлен вручную: ' + newOwner : 'сброшен'));
        return json(res, 200, { ok: true, ownerChat: OWNER_CHAT || null });
      }
      return json(res, 200, {
        ownerChat: OWNER_CHAT || null,
        fromEnv: process.env.ALERT_TELEGRAM_CHAT_ID || null,
        tokenSet: !!process.env.ALERT_TELEGRAM_TOKEN,
      });
    }

    /* v65: диагностика записи в gh-state (только с ключом админа) */
    if (u.pathname === '/api/state/selftest' && req.method === 'POST') {
      if (!adminOk(u)) return json(res, 403, { error: 'bad key' }, req);
      const out = { enabled: stateEnabled(), wrote: false, error: null, readBack: null };
      try {
        stateDirty = true;
        const payload = buildStatePayload();
        const content = Buffer.from(JSON.stringify(payload, null, 1)).toString('base64');
        const body = { message: 'state selftest: ' + new Date().toISOString(), content, branch: STATE_BRANCH };
        if (STATE_SHA) body.sha = STATE_SHA;
        const resPut = await ghApi('PUT', `/repos/${STATE_REPO}/contents/${STATE_FILE}`, body);
        STATE_SHA = resPut && resPut.content ? resPut.content.sha : STATE_SHA;
        out.wrote = true;
        out.newSha = STATE_SHA;
        const back = await ghApi('GET', `/repos/${STATE_REPO}/contents/${STATE_FILE}?ref=${STATE_BRANCH}`);
        out.readBack = back && back.content ? JSON.parse(Buffer.from(back.content, 'base64').toString('utf8')) : null;
        STATE_LAST_ERROR = null;
      } catch (e) {
        out.error = String(e).slice(0, 300);
        STATE_LAST_ERROR = out.error;
      }
      return json(res, 200, out);
    }

    /* v56: показ непроданных кодов владельцу (они живут только в памяти после миграции).
       Без ключа — 403. После выдачи — код уходит из списка. */
    if (u.pathname === '/api/vault/codes') {
      if (!adminOk(u)) return json(res, 403, { error: 'bad key' }, req);
      const codes = unsoldPlainCodes();
      return json(res, 200, {
        left: codes.length,
        codes,
        note: codes.length
          ? 'ЭТИ КОДЫ УЦЕЛЕЛИ ПОСЛЕ МИГРАЦИИ: они ещё не проданы и валидны. Сохраните их СЕЙЧАС (только в этом ответе), замените старый sales/codes_batch1.txt в GitHub на файл с хешами. После продажи код исчезнет из этого списка.'
          : 'Открытых кодов нет (все проданы или склад уже хеширован). Новые коды чеканятся автоматически при оплате.',
      });
    }

    if (u.pathname === '/api/stats') {
      if (!adminOk(u)) return json(res, 403, { error: 'bad key' }, req);
      const sales = loadJson(F.sales, []);
      let stock = 0;
      stock = stockLeft();
      return json(res, 200, {
        salesCount: sales.length,
        revenue: sales.reduce((s, x) => s + (+x.amount || 0), 0),
        codesLeft: stock,
        sales: sales.slice(-50),
        feedback: feedbackStats(),
        alerts: loadJson(F.alerts, []).slice(-10),
        aml: {
          holds: loadJson(AML.holds, []).filter(x => !x.released).length,
          rejected: loadJson(AML.holds, []).length,
          blocklist: loadBlocklist().size,
        },
        wallet: WALLET,
        price: PRICE,
        plans: { hotel24: HOTEL24_PRICE, lifetime: LIFETIME_PRICE },
      });
    }

    /* v133-b: состояние ключа шифрования — только владельцу, без самого ключа */
    if (u.pathname === '/api/seal/status') {
      if (!adminOk(u)) return json(res, 403, { error: 'bad key' }, req);
      const sealFile = path.join(DIR, '.seal_secret');
      let fileExists = false, fileTs = null;
      try { const st = fs.statSync(sealFile); fileExists = true; fileTs = st.mtime.toISOString(); } catch (_) {}
      return json(res, 200, {
        fromEnv: !!process.env.SEAL_SECRET,
        fromFile: !process.env.SEAL_SECRET && fileExists,
        keyLength: SEAL_SECRET.length,
        keyFingerprint: crypto.createHash('sha256').update(SEAL_SECRET).digest('hex').slice(0, 12),
        fileWrittenAt: fileTs,
        advice: process.env.SEAL_SECRET
          ? 'Ключ задан переменной окружения — перезапуски безопасны.'
          : 'Ключ сгенерирован автоматически и лежит в ' + sealFile + '. Чтобы он переживал полное пересоздание инстанса (в т.ч. сброс диска), скопируйте значение в переменную SEAL_SECRET на Render.',
      }, req);
    }

    /* v133-b: бэкап состояния продаж владельцу (коды, продажи, отзывы, рефералы).
       Достаёт секреты из панели Render, файлов на диске и ветки gh-state —
       файл лучше сохранить вне сервиса: при полном сбросе диска он теряется. */
    if (u.pathname === '/api/backup') {
      if (!adminOk(u)) return json(res, 403, { error: 'bad key' }, req);
      const pack = {
        at: new Date().toISOString(),
        note: 'Резервная копия состояния AntiCamera PRO. Хранить приватно: содержит коды PRO и контакты покупателей.',
        files: {},
      };
      for (const k of Object.keys(F)) {
        try { pack.files[k] = loadJson(F[k], null); } catch (_) {}
      }
      let sealFileWritten = null;
      try { sealFileWritten = fs.statSync(path.join(DIR, '.seal_secret')).mtime.toISOString(); } catch (_) {}
      pack.meta = {
        sealFromEnv: !!process.env.SEAL_SECRET,
        sealFileWritten,
        stateEnabled: stateEnabled(),
        stateRepo: STATE_REPO || null,
        stateBranch: STATE_BRANCH,
        stateLastError: STATE_LAST_ERROR,
      };
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Disposition': 'attachment; filename="antikamera-backup-' + new Date().toISOString().slice(0, 10) + '.json"',
        'Cache-Control': 'no-store',
      });
      return res.end(JSON.stringify(pack, null, 1));
    }

    if (u.pathname === '/admin') {
      if (!adminOk(u)) return json(res, 403, { error: 'bad key' }, req);
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(ADMIN_HTML);
    }

    /* Telegram-интерфейс владельца (v11): webhook + входящие для агента */
    if (TG_HOOK_SECRET && u.pathname === '/api/telegram/hook/' + TG_HOOK_SECRET && req.method === 'POST') {
      const goodSecret = req.headers['x-telegram-bot-api-secret-token'] === TG_HOOK_SECRET.replace(/:/g, '');
      let body = '';
      for await (const chunk of req) { body += chunk; if (body.length > 65536) break; }
      if (!goodSecret) { res.writeHead(403); return res.end('forbidden'); }
      try { await handleTelegramUpdate(JSON.parse(body)); } catch (_) {}
      return json(res, 200, { ok: true });
    }
    if (u.pathname === '/api/tg-inbox') {
      if (!sameKey(u.searchParams.get('key') || '', TG_HOOK_SECRET)) return json(res, 403, { error: 'bad key' }, req);
      const list = loadJson(F.inbox, []);
      return json(res, 200, { pending: list.length, list });
    }
    if (u.pathname === '/api/tg-inbox/clear' && req.method === 'POST') {
      if (!sameKey(u.searchParams.get('key') || '', TG_HOOK_SECRET)) return json(res, 403, { error: 'bad key' }, req);
      saveJson(F.inbox, []);
      return json(res, 200, { ok: true, cleared: true });
    }

    /* статика */
    if (req.method === 'GET' || req.method === 'HEAD') {
      return serveStatic(req, res, u.pathname);
    }
    res.writeHead(405);
    res.end();
  });

  server.listen(PORT, '0.0.0.0', () => {
    console.log('=== АнтиКамера PRO: автономный сервер продаж ===');
    console.log('Приложение:  http://localhost:' + PORT + '/');
    console.log('Лендинг:     http://localhost:' + PORT + '/landing/');
    console.log('Панель:      http://localhost:' + PORT + '/admin?key=' + ADMIN_KEY);
    console.log('Кошелёк USDT TRC20: ' + WALLET + ' · тарифы: ' + HOTEL24_PRICE + ' / ' + LIFETIME_PRICE + ' USDT');
    console.log('Состояние: ' + DIR);
    /* v61: восстановить состояние из ветки gh-state (redeemed/vault/sales) */
    STATE_INIT_PROMISE = loadState()
      .then(() => { registerTelegramWebhook().catch(() => {}); })
      .catch(e => { console.log('STATE: init error', String(e).slice(0, 100)); });
    scheduleDigest();
    setTimeout(redditWatchTick, 2 * 60 * 1000);
    setInterval(() => { redditWatchTick(); }, 30 * 60 * 1000).unref();
        console.log('Алерты: Telegram(' + (process.env.ALERT_TELEGRAM_TOKEN ? 'вкл' : 'выкл') +
      ') webhook(' + (process.env.ALERT_WEBHOOK_URL ? 'вкл' : 'выкл') + ') → /admin');
    // анти-усыпление (KEEP_AWAKE=1 + PUBLIC_URL): сам пингует свой публичный
    // адрес каждые 10 минут — бесплатный инстанс Render не засыпает
    if (process.env.KEEP_AWAKE === '1' && process.env.PUBLIC_URL) {
      const self = process.env.PUBLIC_URL.replace(/\/$/, '');
      setInterval(() => {
        fetch(self + '/healthz').catch(() => {});
      }, 10 * 60 * 1000).unref();
      console.log('Анти-усыпление: вкл (' + self + ')');
    }
  });
  return server;
}

if (require.main === module) start();
module.exports = { verifyPayment, mintCode, checkCode, feedbackStats, takeCodeFromStock, codeWasSold, getLicense, startLicense, screenAddress, recordAmlHold, releaseAmlHold, dailyDigestText, redditWatchTick, loadState, scheduleStateSync, buildStatePayload, F, AML, ADMIN_KEY };
