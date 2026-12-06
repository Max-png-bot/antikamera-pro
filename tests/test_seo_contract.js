'use strict';

const fs = require('fs');
const path = require('path');

const SITE = path.join(__dirname, '..', 'site');
const HOST = 'https://antikamera-pro.onrender.com';
let failures = 0;
let passes = 0;

function check(name, ok) {
  if (ok) {
    passes++;
    console.log(`  ✓ ${name}`);
  } else {
    failures++;
    console.error(`  ✗ ${name}`);
  }
}

function read(rel) {
  return fs.readFileSync(path.join(SITE, rel), 'utf8');
}

function urlFor(rel) {
  const normalized = rel.split(path.sep).join('/');
  if (normalized === 'index.html') return `${HOST}/`;
  if (normalized.endsWith('/index.html')) return `${HOST}/${normalized.slice(0, -'index.html'.length)}`;
  return `${HOST}/${normalized}`;
}

function hreflangMap(html) {
  const map = new Map();
  const re = /<link\s+rel=["']alternate["']\s+hreflang=["']([^"']+)["']\s+href=["']([^"']+)["'][^>]*>/gi;
  for (const match of html.matchAll(re)) {
    if (map.has(match[1])) return null;
    map.set(match[1], match[2]);
  }
  return map;
}

function sameMap(actual, expected) {
  if (!actual || actual.size !== Object.keys(expected).length) return false;
  return Object.entries(expected).every(([lang, url]) => actual.get(lang) === url);
}

function plainText(value) {
  return String(value)
    .replace(/<[^>]*>/g, ' ')
    .replace(/&#x([\da-f]+);/gi, (_, code) => String.fromCodePoint(parseInt(code, 16)))
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(parseInt(code, 10)))
    .replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&').replace(/&quot;/gi, '"')
    .replace(/&apos;|&#39;/gi, "'").replace(/&lt;/gi, '<').replace(/&gt;/gi, '>')
    .replace(/\s+/g, ' ').trim();
}

const localeDirs = ['ar', 'de', 'en', 'es', 'fr', 'hi', 'id', 'it', 'ja', 'ko', 'pt', 'th', 'tr', 'vi', 'zh'];
const rels = [
  'index.html',
  'landing/index.html',
  'blog/ru/index.html',
  ...localeDirs.map(lang => `${lang}/index.html`),
  ...fs.readdirSync(path.join(SITE, 'blog'))
    .filter(name => name.endsWith('.html'))
    .sort()
    .map(name => `blog/${name}`)
];
const pages = new Map(rels.map(rel => [urlFor(rel), { rel, html: read(rel) }]));
const sitemap = read('sitemap.xml');
const sitemapUrls = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map(match => match[1]);
const expectedSitemap = [...pages.keys()].sort();

console.log('\n— SEO technical contract —');
check('sitemap lists every indexable HTML URL exactly once, including the Russian landing page',
  sitemapUrls.length === expectedSitemap.length &&
  new Set(sitemapUrls).size === sitemapUrls.length &&
  expectedSitemap.every(url => sitemapUrls.includes(url)) &&
  !sitemapUrls.some(url => !pages.has(url)));
check('robots.txt advertises the canonical sitemap',
  read('robots.txt').includes(`Sitemap: ${HOST}/sitemap.xml`));

const canonicalByUrl = new Map();
const titleOwners = new Map();
let allBasics = true;
let allJsonLdValid = true;
for (const [url, page] of pages) {
  const canonical = page.html.match(/<link\s+rel=["']canonical["']\s+href=["']([^"']+)["']/i)?.[1] || null;
  canonicalByUrl.set(url, canonical);
  if (canonical !== url) allBasics = false;
  const title = page.html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1]?.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  const desc = page.html.match(/<meta\s+name=["']description["']\s+content=["']([^"']*)["']/i)?.[1];
  const h1Count = [...page.html.matchAll(/<h1\b[^>]*>[\s\S]*?<\/h1>/gi)].length;
  if (!title || !desc?.trim() || h1Count !== 1) allBasics = false;
  if (title) {
    if (!titleOwners.has(title)) titleOwners.set(title, []);
    titleOwners.get(title).push(page.rel);
  }
  const blocks = [...page.html.matchAll(/<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)];
  for (const block of blocks) {
    try { JSON.parse(block[1]); } catch (_) { allJsonLdValid = false; }
  }
}
check('all indexable pages have self-referencing canonical, title, description and exactly one H1', allBasics);
check('indexable page titles are unique', [...titleOwners.values()].every(group => group.length === 1));
check('all JSON-LD blocks parse as valid JSON', allJsonLdValid);
const keyEntryPages = ['index.html', 'landing/index.html', 'en/index.html', 'blog/index.html', 'blog/ru/index.html'];
check('primary entry-page descriptions are concise (160 characters or fewer)',
  keyEntryPages.every(rel => {
    const desc = read(rel).match(/<meta\s+name=["']description["']\s+content=["']([^"']*)["']/i)?.[1] || '';
    return desc.length <= 160;
  }));

const blogHtml = read('blog/index.html');
let blogCollection = null;
for (const block of blogHtml.matchAll(/<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
  try {
    const schema = JSON.parse(block[1]);
    if (schema['@type'] === 'CollectionPage') blogCollection = schema;
  } catch (_) {}
}
const blogArticles = fs.readdirSync(path.join(SITE, 'blog'))
  .filter(name => name.endsWith('.html') && name !== 'index.html').sort();
const schemaItems = blogCollection?.mainEntity?.itemListElement || [];
const hubLabels = new Map();
for (const match of blogHtml.matchAll(/<a\b[^>]*href=["'](?:https?:\/\/[^"']+)?\/?blog\/([^"'?#]+\.html)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
  const file = match[1].split('/').pop();
  if (!hubLabels.has(file)) hubLabels.set(file, []);
  hubLabels.get(file).push(plainText(match[2]));
}
let blogTitlesAligned = !!blogCollection && schemaItems.length === blogArticles.length &&
  new Set(schemaItems.map(item => path.basename(new URL(item.url).pathname))).size === blogArticles.length;
for (const file of blogArticles) {
  const article = read(`blog/${file}`);
  const h1 = article.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i)?.[1];
  const item = schemaItems.find(entry => path.basename(new URL(entry.url).pathname) === file);
  const labels = hubLabels.get(file) || [];
  if (!h1 || !item || plainText(item.name) !== plainText(h1) ||
      !labels.length || labels.some(label => label !== plainText(h1))) blogTitlesAligned = false;
}
check('blog hub titles and ItemList names match every article H1', blogTitlesAligned);

const blogHubMap = {
  en: `${HOST}/blog/`,
  ru: `${HOST}/blog/ru/`,
  'x-default': `${HOST}/blog/`
};
check('English and Russian blog hubs have reciprocal hreflang and valid self-canonicals',
  sameMap(hreflangMap(read('blog/index.html')), blogHubMap) &&
  sameMap(hreflangMap(read('blog/ru/index.html')), blogHubMap));
check('Russian product page and English hub link to the Russian guide hub',
  read('landing/index.html').includes('href="/blog/ru/"') &&
  blogHtml.includes('href="/blog/ru/"'));

const ruHubHtml = read('blog/ru/index.html');
let ruCollection = null;
for (const block of ruHubHtml.matchAll(/<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
  try {
    const schema = JSON.parse(block[1]);
    if (schema['@type'] === 'CollectionPage') ruCollection = schema;
  } catch (_) {}
}
const ruArticles = fs.readdirSync(path.join(SITE, 'blog')).filter(name => /^ru-.*\.html$/.test(name)).sort();
const ruSchemaItems = ruCollection?.mainEntity?.itemListElement || [];
const ruHubLinks = new Map();
for (const match of ruHubHtml.matchAll(/<a\b[^>]*href=["'](?:https?:\/\/[^"']+)?\/?blog\/(ru-[^/"'?#]+\.html)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
  ruHubLinks.set(match[1], plainText(match[2]));
}
const ruHubAligned = !!ruCollection && ruCollection.inLanguage === 'ru' &&
  ruSchemaItems.length === ruArticles.length && ruHubLinks.size === ruArticles.length &&
  ruArticles.every(file => {
    const article = read(`blog/${file}`);
    const h1 = article.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i)?.[1];
    const item = ruSchemaItems.find(entry => path.basename(new URL(entry.url).pathname) === file);
    return !!h1 && !!item && plainText(item.name) === plainText(h1) &&
      ruHubLinks.get(file) === plainText(h1);
  });
check('Russian blog hub links to every RU article and matches its H1 in CollectionPage JSON-LD', ruHubAligned);

const rootAlternates = hreflangMap(pages.get(`${HOST}/`).html);
check('standalone Russian PWA root is not mixed into the marketing hreflang cluster',
  !!rootAlternates && rootAlternates.size === 0);

const primaryMap = {
  ru: `${HOST}/landing/`,
  en: `${HOST}/en/`,
  de: `${HOST}/de/`,
  es: `${HOST}/es/`,
  fr: `${HOST}/fr/`,
  it: `${HOST}/it/`,
  pt: `${HOST}/pt/`,
  tr: `${HOST}/tr/`,
  ar: `${HOST}/ar/`,
  hi: `${HOST}/hi/`,
  id: `${HOST}/id/`,
  th: `${HOST}/th/`,
  vi: `${HOST}/vi/`,
  zh: `${HOST}/zh/`,
  ja: `${HOST}/ja/`,
  ko: `${HOST}/ko/`,
  'x-default': `${HOST}/en/`
};
const primaryPages = ['landing/index.html', ...localeDirs.map(lang => `${lang}/index.html`)];
check('all localized marketing pages share one reciprocal hreflang map with self-reference and English fallback',
  primaryPages.every(rel => sameMap(hreflangMap(read(rel)), primaryMap)));

let hreflangTargetsValid = true;
for (const [sourceUrl, page] of pages) {
  const map = hreflangMap(page.html);
  if (!map) { hreflangTargetsValid = false; continue; }
  for (const targetUrl of map.values()) {
    if (!pages.has(targetUrl) || canonicalByUrl.get(targetUrl) !== targetUrl) hreflangTargetsValid = false;
  }
}
check('every hreflang URL resolves to a local page with a self-canonical', hreflangTargetsValid);

const faqMap = {
  ru: `${HOST}/blog/ru-faq.html`,
  en: `${HOST}/blog/en-faq.html`,
  'x-default': `${HOST}/blog/en-faq.html`
};
check('RU/EN FAQ hreflang cluster is reciprocal and points at canonical article URLs',
  sameMap(hreflangMap(read('blog/ru-faq.html')), faqMap) &&
  sameMap(hreflangMap(read('blog/en-faq.html')), faqMap));

const iosMap = {
  ru: `${HOST}/blog/ru-ios.html`,
  en: `${HOST}/blog/en-iphone.html`,
  'x-default': `${HOST}/blog/en-iphone.html`
};
check('RU/EN iPhone article cluster is reciprocal and canonical',
  sameMap(hreflangMap(read('blog/ru-ios.html')), iosMap) &&
  sameMap(hreflangMap(read('blog/en-iphone.html')), iosMap));

const wifiMap = {
  ru: `${HOST}/blog/ru-wifi.html`,
  en: `${HOST}/blog/en-wifi.html`,
  'x-default': `${HOST}/blog/en-wifi.html`
};
check('RU/EN Wi-Fi article cluster has a reciprocal Russian return link',
  sameMap(hreflangMap(read('blog/ru-wifi.html')), wifiMap) &&
  sameMap(hreflangMap(read('blog/en-wifi.html')), wifiMap));

const detectMap = {
  ru: `${HOST}/blog/ru-detektor.html`,
  en: `${HOST}/blog/en-how-detect.html`,
  es: `${HOST}/blog/es-detect.html`,
  pt: `${HOST}/blog/pt-detect.html`,
  ja: `${HOST}/blog/ja-detect.html`,
  ko: `${HOST}/blog/ko-detect.html`,
  zh: `${HOST}/blog/zh-detect.html`,
  'x-default': `${HOST}/blog/en-how-detect.html`
};
const detectPages = ['en-how-detect', 'es-detect', 'ja-detect', 'ko-detect', 'pt-detect', 'ru-detektor', 'zh-detect'];
check('multilingual detector-method article cluster includes an explicit English self hreflang',
  detectPages.every(stem => sameMap(hreflangMap(read(`blog/${stem}.html`)), detectMap)));
check('unrelated Russian hardware comparison is not annotated as an English translation',
  hreflangMap(read('blog/ru-sravnenie.html'))?.size === 0);

console.log(`\n✅ итог: ${passes} ок, ${failures} провалено (${pages.size} indexable HTML pages)`);
if (failures) process.exitCode = 1;
