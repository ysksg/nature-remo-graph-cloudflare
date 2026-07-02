// Nature Remo Graph - Service Worker (PWA)
const CACHE_NAME = 'remo-graph-v2';
const ASSETS_TO_CACHE = [
  '/',
  '/index.html',
  '/style.css',
  '/app.js',
  '/manifest.json',
  '/icon-192.png',
  '/icon-512.png',
  'https://unpkg.com/lucide@latest',
  'https://cdn.jsdelivr.net/npm/chart.js'
];

// インストール時にアセットをキャッシュ
self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(cache => {
      console.log('Caching app shell assets...');
      return cache.addAll(ASSETS_TO_CACHE);
    })
  );
  self.skipWaiting();
});

// アクティベート時に古いキャッシュをクリーンアップ
self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys().then(keys => {
      return Promise.all(
        keys.map(key => {
          if (key !== CACHE_NAME) {
            console.log('Clearing old cache:', key);
            return caches.delete(key);
          }
        })
      );
    })
  );
  self.clients.claim();
});

// リクエストのフェッチ時のキャッシュ戦略（キャッシュ優先、ネットワークフォールバック）
self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);

  // ローカル開発環境 (localhost / 127.0.0.1 / 192.168.x.x / 10.x.x.x / 172.x.x.x / 8787ポート) はキャッシュしない
  const isLocal = url.hostname === 'localhost' || 
                  url.hostname === '127.0.0.1' || 
                  url.hostname.startsWith('192.168.') || 
                  url.hostname.startsWith('10.') || 
                  url.hostname.startsWith('172.') || 
                  url.port === '8787';

  if (isLocal) {
    // キャッシュを一切介さず直接ネットワークから取得
    return;
  }

  // APIへのリクエストはキャッシュしない（常に最新データを取得）
  if (url.pathname.startsWith('/api/')) {
    return;
  }

  event.respondWith(
    caches.match(event.request).then(cachedResponse => {
      if (cachedResponse) {
        return cachedResponse;
      }
      return fetch(event.request).then(response => {
        // レスポンスが正常かつ静的ファイルである場合はキャッシュに追加
        if (response.ok && event.request.method === 'GET') {
          return caches.open(CACHE_NAME).then(cache => {
            cache.put(event.request, response.clone());
            return response;
          });
        }
        return response;
      });
    })
  );
});
