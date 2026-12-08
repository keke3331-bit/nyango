// アプリ本体は先に保存、AIモデルとライブラリは初回に取得したものを保存してオフラインでも動かす
const VERSION = 'nyango-v3';
const SHELL = ['./', './index.html', './analysis.js', './learn.js', './manifest.json', './icons/icon-192.png', './icons/icon-512.png',
  './models/yamnet.tflite', './data/model_stats.json'];
const RUNTIME_HOSTS = ['cdn.jsdelivr.net'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET') return;
  if (RUNTIME_HOSTS.includes(url.hostname)) {
    // ライブラリ・モデル：キャッシュ優先
    e.respondWith(caches.match(e.request).then((hit) => hit || fetch(e.request).then((res) => {
      if (res.ok) { const copy = res.clone(); caches.open(VERSION).then((c) => c.put(e.request, copy)); }
      return res;
    })));
  } else if (url.origin === location.origin) {
    // アプリ本体：ネット優先（更新をすぐ反映）、だめならキャッシュ
    e.respondWith(fetch(e.request).then((res) => {
      if (res.ok) { const copy = res.clone(); caches.open(VERSION).then((c) => c.put(e.request, copy)); }
      return res;
    }).catch(() => caches.match(e.request).then((hit) => hit || caches.match('./index.html'))));
  }
});
