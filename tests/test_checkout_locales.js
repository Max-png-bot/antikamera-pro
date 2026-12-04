#!/usr/bin/env node
'use strict';
/* Public landing contract: every published locale uses the same two tariffs and safe claims. */
const fs = require('fs');
const path = require('path');
const langs = ['ar','de','en','es','fr','hi','id','it','ja','ko','pt','th','tr','vi','zh'];
const root = path.join(__dirname, '..', 'site');
const ru = fs.readFileSync(path.join(root, 'landing/index.html'), 'utf8');
const checkout = fs.readFileSync(path.join(root, 'checkout.js'), 'utf8');
let pass = 0, fail = 0;
function check(name, condition) {
  if (condition) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name); }
}
function planContract(html) {
  return html.includes('data-plan="hotel24"') && html.includes('data-plan="lifetime"') &&
    html.includes('$1.99') && html.includes('199 ₽') && html.includes('$5.99') && html.includes('590 ₽') &&
    /id="price">5\.99\s*<small>USDT<\/small>/.test(html) &&
    /id="payAmount">5\.99 USDT/.test(html) &&
    html.includes('id="planSummary"') && html.includes('id="txHash"') && html.includes('id="btnVerify"');
}
function safeCopy(html) {
  const head = html.slice(html.indexOf('<div class="hero">'), html.indexOf('<div class="grid">'));
  return /not proof|not a proof|no marks? do not guarantee|does not guarantee|no guarantee|не является доказательством|не доказательство|не гарантирует|并非.*证据|不保证|証拠ではありません|保証.*ありません|증거가 아니|보장하지 않|لا.*دليل|لا يضمن|kein.*Beweis|garantiert nicht|no es una prueba|no garantiza|ne.*pas une preuve|ne garantit pas|प्रमाण नहीं|गारंटी नहीं|bukan bukti|tidak menjamin|non è (?:una|la) prova|non ne garantisce|non garantisce|não.*prova|não garante|ไม่ใช่หลักฐาน|ไม่รับประกัน|kanıt değildir|garanti etmez|không phải bằng chứng|không bảo đảm/i.test(head);
}

console.log('\n— русскоязычный лендинг —');
check('RU offers both active tariffs and starts the hotel timer at first real scan',
  planContract(ru) && ru.includes('window.AKP_SID') && ru.includes('&plan=') && ru.includes('первом реальном сканировании'));
check('RU first-screen disclaimer is cautious', safeCopy(ru));

console.log('\n— локализованные страницы —');
for (const lang of langs) {
  const html = fs.readFileSync(path.join(root, lang, 'index.html'), 'utf8');
  check(lang + ': both plans, amounts, hash form and safe first-screen copy', planContract(html) && safeCopy(html));
  check(lang + ': session ID and shared checkout are wired',
    html.includes('window.AKP_SID') && html.includes('<script src="../checkout.js"></script>') &&
    !html.includes('promoPrice') && !html.includes('promoLeft') &&
    !html.includes('Поддержка / Support:') && !html.includes('все вычисления на устройстве · данные не отправляются'));
}
console.log('\n— общий проверочный поток —');
check('checkout sends selected plan and browser session to /api/verify',
  checkout.includes("'/api/verify' + query") && checkout.includes("'X-AKP-Session': window.AKP_SID || ''") &&
  checkout.includes("u.searchParams.set('plan', selected)"));
check('checkout keeps all locale messages and forwards the encrypted token to the app',
  langs.every(lang => checkout.includes('"' + lang + '"') || new RegExp('\\b' + lang + ':').test(checkout)) && checkout.includes('result.codeToken') &&
  checkout.includes("'../?code=' + encodeURIComponent(result.codeToken)"));
check('obsolete public promo/referral checkout flow is absent',
  !langs.some(lang => {
    const h = fs.readFileSync(path.join(root, lang, 'index.html'), 'utf8');
    return /7\.9.{0,20}9[.,]9|9[.,]9.{0,20}7\.9|refCode|promoPrice|promoLeft/.test(h);
  }));

console.log('\n' + (fail ? '❌' : '✅') + ' итог: ' + pass + ' ок, ' + fail + ' провалено');
process.exit(fail ? 1 : 0);
