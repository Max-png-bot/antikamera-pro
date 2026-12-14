/* АнтиКамера PRO — service worker v2: офлайн-кэш + свежие обновления */
/* v88: ВЕРСИЯ КЭША ТЕПЕРЬ МЕНЯЕТСЯ С КАЖДЫМ ДЕПЛОЕМ.
   Раньше здесь стояло 'antikamera-pro-v57' и НЕ МЕНЯЛОСЬ с версии 57, хотя
   приложение ушло до v87. Браузер видит новый sw.js только если меняются
   ЕГО БАЙТЫ — байты не менялись, установки не было, старый кэш жил вечно.
   Владелец на телефоне видел ползунок 225 при коде 165 и был прав, считая,
   что его обманывают. Теперь версия = время сборки, а build.py её вписывает. */
const CACHE = 'antikamera-pro-v207';
const ASSETS = [
  './',
  './index.html',
  './detector-core.js',
  './detector-frame-core.js',
  './optical-temporal-filter.js',
  './torch-pulse.js',
  './detector-v2-core.js',
  './optical-glint-queue.js',
  './detector.worker.js',
  './ml/lens-fusion.js',
  './ml/lens-tiling.js',
  './manifest.json',
  './icon-192.png',
  './icon-512.png',
  './apple-touch-icon.png',
  './pdf-font.js'
];

self.addEventListener('install', e => {
  e.waitUntil(
    caches.open(CACHE)
      .then(c => c.addAll(ASSETS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => caches.open(CACHE))
      .then(c => Promise.all(['./version.json', './sw.js'].map(u => c.delete(u, { ignoreSearch: true }).catch(() => {}))))
      .then(() => self.clients.claim())
      /* v88: новая версия встала — ГОВОРИМ всем открытым вкладкам перезагрузиться.
         Пользователь просто пользуется приложением и не должен ничего знать про
         кэш: приложение само подхватывает свежий код за пару секунд. */
      .then(() => self.clients.matchAll({ type: 'window' }))
      .then(cs => cs.forEach(c => c.postMessage({ type: 'RELOAD_APP', v: CACHE })))
  );
});

/* v88: сообщение от страницы «проверь обновление» — вызывается по таймеру */
self.addEventListener('message', e => {
  if (e.data && e.data.type === 'CHECK_UPDATE') self.skipWaiting();
  /* v133: страница спрашивает «какая версия у тебя в кэше» — для видимого бейджа */
  if (e.data && e.data.type === 'WHOAMI' && e.source) {
    e.source.postMessage({ type: 'SW_VERSION', cache: CACHE });
  }
});

self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return;
  // API (проверка оплаты, отзывы) — всегда напрямую в сеть, не кэшируем
  try {
    const u = new URL(e.request.url);
    if (u.pathname.startsWith('/api/')) return;
    /* v134: version.json и сам sw.js — ВСЕГДА из сети. Раньше они попадали в
       cache-first ветку, и приложение проверяло версию по собственной старой
       копии: самообновление «по version.json» не могло сработать никогда.
       Теперь страница видит реальную версию на сервере. */
    if (u.pathname === '/version.json' || u.pathname === '/sw.js') return;
    if (u.origin !== self.location.origin) return;
  } catch (_) { return; }

  // HTML-страницы: сперва сеть (пользователь всегда получает свежую версию),
  // офлайн — из кэша. Так обновления приложения приходят сразу.
  const isNavigate = e.request.mode === 'navigate' ||
    (e.request.headers.get('accept') || '').includes('text/html');
  if (isNavigate) {
    e.respondWith(
      /* v88: CDN Render отдаёт HTML с s-maxage=300 и ИГНОРИРУЕТ query-параметры
         (проверено: age одинаковый для любых ?...), поэтому обойти его сменой
         адреса нельзя. Окно в 5 минут принимаем и закрываем его иначе: страница
         сама сверяет свою сборку с version.json (см. index.html) и тихо
         перезагружается. Воркеру оставляем честный network-first. */
      fetch((() => { try { const u = new URL(e.request.url); u.searchParams.set('_v', CACHE.replace(/[^a-z0-9]/gi, '')); return u.href; } catch (_) { return e.request; } })()).then(res => {
        if (res && res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then(c => c.put(e.request, copy));
        }
        return res;
      }).catch(() =>
        caches.match(e.request, { ignoreSearch: true })
          .then(c => c || caches.match('./')))
    );
    return;
  }

  // ассеты (иконки и т.п.) — cache-first
  e.respondWith(
    caches.match(e.request, { ignoreSearch: true }).then(cached => {
      if (cached) return cached;
      return fetch(e.request).then(res => {
        if (res && res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then(c => c.put(e.request, copy));
        }
        return res;
      }).catch(() => caches.match('./'));
    })
  );
});
