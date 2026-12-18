import { cacheName, wasmURL } from './pwa-config.js';

const scope = self.registration.scope;
const index = new URL('index.html', scope).href;
const shell = [index, ...[
  'manifest.webmanifest', 'icon-192.png', 'icon-512.png', 'app.js',
  'offline.js', 'offline.css', 'pwa-config.js', 'three.js', 'opencascade.js'
].map(path => new URL(path, scope).href)];
const cachedURLs = new Set([...shell, wasmURL]);

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(cacheName);
    await cache.addAll(shell.map(url => new Request(url, { cache: 'reload' })));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  const key = url.origin + url.pathname === scope ? index : request.url;
  if (!cachedURLs.has(key)) return;

  event.respondWith((async () => {
    const cache = await caches.open(cacheName);
    const saved = await cache.match(key);
    return saved || fetch(request);
  })());
});
