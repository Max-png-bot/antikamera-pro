#!/usr/bin/env node
'use strict';
/* Tariff regression tests use an isolated data directory and mocked TRON/AML APIs. */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'akp-plans-'));
process.env.AUTOSALE_DIR = dir;
process.env.HOTEL24_PRICE = '1.99';
process.env.LIFETIME_PRICE = '5.99';
process.env.PRICE = '9.9';
process.env.WALLET = 'TBA8d1eLJhLVKGjQfeDcxvEJTmrq7Nzrc9';
process.env.ADMIN_KEY = 'test-plan-' + crypto.randomBytes(8).toString('hex');
process.env.AML_STRICT = '0';
process.env.ALERT_TELEGRAM_TOKEN = '';
process.env.ALERT_TELEGRAM_CHAT_ID = '';
process.env.ALERT_WEBHOOK_URL = '';

const server = require('../autosale/server.js');
const transfers = new Map();
const amlRisks = new Map();
let pass = 0, fail = 0;
function check(name, condition, detail) {
  if (condition) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (detail ? ' — ' + detail : '')); }
}
function payment(hash, value, from, overrides = {}) {
  transfers.set(hash, Object.assign({
    transaction_id: hash,
    to: process.env.WALLET,
    from,
    value: String(Math.round(value * 1e6)),
    token_info: { address: 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t' },
  }, overrides));
}
async function mockFetch(url, opts = {}) {
  if (String(url).includes('api.trongrid.io')) {
    return { ok: true, status: 200, json: async () => ({ data: [...transfers.values()], meta: {} }) };
  }
  if (String(url).includes('intelapi.publicaml.org')) {
    const body = JSON.parse(opts.body || '{}');
    const address = body.addresses && body.addresses[0] && body.addresses[0].wallet_address;
    const risk = amlRisks.get(address) || { level: 'LOW', score: 1 };
    return { ok: true, status: 200, json: async () => ({ entities: [{
      wallet_address: address,
      risk: Object.assign({ scored: true, breakdown: {} }, risk),
    }] }) };
  }
  throw new Error('Unexpected mocked URL: ' + url);
}

(async () => {
  console.log('\n— тарифы и пороги оплаты —');
  const hHotel = '1'.repeat(64);
  payment(hHotel, 1.99, 'T-test-hotel');
  const hotel = await server.verifyPayment(hHotel, mockFetch, '', 'hotel24');
  check('1.99 USDT с plan=hotel24 выдаёт 24-часовой тариф', hotel.ok && hotel.plan === 'hotel24' && hotel.amount === 1.99);
  const hotelState = hotel.ok && server.getLicense(hotel.code);
  check('Hotel 24 до первого запуска действителен и ещё не начал срок', !!hotelState && hotelState.valid && hotelState.plan === 'hotel24' && hotelState.startedAt === 0 && hotelState.active);

  const start = Date.now() + 2000;
  const started = server.startLicense(hotel.code, start);
  check('первый реальный запуск фиксирует начало и срок ровно 24 часа', started.valid && started.startedAt === start && started.expiresAt === start + 86400000 && started.active);
  const repeatedStart = server.startLicense(hotel.code, start + 5000);
  check('повторный запуск не продлевает срок', repeatedStart.startedAt === start && repeatedStart.expiresAt === start + 86400000);
  const expired = server.getLicense(hotel.code, start + 86400000);
  check('hotel24 истекает ровно через 24 часа', expired.valid && expired.plan === 'hotel24' && expired.active === false);

  const hLow = '2'.repeat(64);
  payment(hLow, 1.98, 'T-test-low');
  const low = await server.verifyPayment(hLow, mockFetch, '', 'hotel24');
  check('недоплата hotel24 отклоняется с требуемой суммой', !low.ok && low.reason === 'below_price' && low.required === 1.99);

  const hLife = '3'.repeat(64);
  payment(hLife, 5.99, 'T-test-life');
  const life = await server.verifyPayment(hLife, mockFetch, '', 'lifetime');
  const lifeState = life.ok && server.getLicense(life.code);
  check('5.99 USDT с plan=lifetime выдаёт бессрочный PRO', life.ok && life.plan === 'lifetime' && lifeState.valid && lifeState.plan === 'lifetime' && lifeState.expiresAt === null);

  const hUpgrade = '4'.repeat(64);
  payment(hUpgrade, 5.99, 'T-test-upgrade');
  const upgraded = await server.verifyPayment(hUpgrade, mockFetch, '', 'hotel24');
  check('оплата hotel24 на сумму lifetime повышается до бессрочного PRO', upgraded.ok && upgraded.plan === 'lifetime');

  const hLegacy = '5'.repeat(64);
  payment(hLegacy, 9.9, 'T-test-legacy');
  const legacy = await server.verifyPayment(hLegacy, mockFetch, '', undefined);
  check('старый запрос без plan и платёж 9.9 USDT остаются бессрочными', legacy.ok && legacy.plan === 'lifetime');
  const replay = await server.verifyPayment(hLegacy, mockFetch, '', 'lifetime');
  check('повторная выдача по уже использованному хэшу блокируется', !replay.ok && replay.reason === 'already_used');
  const badPlan = await server.verifyPayment('6'.repeat(64), mockFetch, '', 'not-a-plan');
  check('неизвестный план отклоняется до проверки блокчейна', !badPlan.ok && badPlan.reason === 'bad_plan');

  console.log('\n— совместимость кодов и AML release —');
  const oldCode = server.mintCode(n => crypto.randomInt(n));
  const oldSales = fs.existsSync(server.F.sales) ? JSON.parse(fs.readFileSync(server.F.sales, 'utf8')) : [];
  oldSales.push({ ts: Date.now(), code: oldCode, amount: 9.9 }); // прежняя запись без plan
  fs.writeFileSync(server.F.sales, JSON.stringify(oldSales));
  const oldState = server.getLicense(oldCode);
  check('ранее проданный код без метаданных тарифа считается lifetime', oldState.valid && oldState.plan === 'lifetime' && oldState.active);

  const hAml = '7'.repeat(64), amlFrom = 'T-test-aml-hold';
  payment(hAml, 1.99, amlFrom);
  amlRisks.set(amlFrom, { level: 'MEDIUM', score: 40 });
  const held = await server.verifyPayment(hAml, mockFetch, '', 'hotel24');
  check('AML medium помещает оплату в ручную проверку, не выдавая доступ', !held.ok && held.reason === 'aml_review');
  const holdRows = JSON.parse(fs.readFileSync(server.AML.holds, 'utf8'));
  check('AML hold сохраняет тариф hotel24', holdRows.some(x => x.hash === hAml && x.plan === 'hotel24' && !x.released));
  const released = server.releaseAmlHold(hAml);
  const releasedState = released && server.getLicense(released.code);
  check('ручной AML release сохраняет 24-часовой тариф', released && released.plan === 'hotel24' && releasedState.valid && releasedState.plan === 'hotel24' && releasedState.startedAt === 0);
  check('повторный AML release невозможен', server.releaseAmlHold(hAml) === null);

  const hReject = '8'.repeat(64), rejectFrom = 'T-test-aml-reject';
  payment(hReject, 5.99, rejectFrom);
  amlRisks.set(rejectFrom, { level: 'HIGH', score: 90 });
  const rejected = await server.verifyPayment(hReject, mockFetch, '', 'lifetime');
  check('AML high требует ручного решения до выдачи бессрочной лицензии', !rejected.ok && rejected.reason === 'aml_risk');
  const releasedLife = server.releaseAmlHold(hReject);
  check('ручной release сохраняет тариф lifetime', releasedLife && releasedLife.plan === 'lifetime' && server.getLicense(releasedLife.code).plan === 'lifetime');

  console.log('\n' + (fail ? '❌' : '✅') + ' итог: ' + pass + ' ок, ' + fail + ' провалено');
  fs.rmSync(dir, { recursive: true, force: true });
  process.exit(fail ? 1 : 0);
})().catch(err => {
  console.error('тест упал:', err);
  fs.rmSync(dir, { recursive: true, force: true });
  process.exit(1);
});
