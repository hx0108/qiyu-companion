'use strict';

// Only the public HTML and the content-addressed script it references are cached.
const page = new URL('./', self.location.href).href;
const cacheName = 'qiyu-email-public-home-v1';
const scriptName = /^home-([a-f0-9]{16})\.js$/;

async function cacheHomeScript(cache, response) {
  const html = await response.clone().text();
  const name = html.match(/<script\b[^>]*\bsrc="(home-[a-f0-9]{16}\.js)"/i)?.[1];
  if (!name) return;
  const url = new URL(name, page).href;
  if (!await cache.match(url)) {
    const script = await fetch(url, {credentials:'omit', redirect:'error'});
    if (!script.ok || !script.headers.get('Content-Type')?.includes('javascript')) return;
    const digest = await crypto.subtle.digest('SHA-256', await script.clone().arrayBuffer());
    const prefix = Array.from(new Uint8Array(digest, 0, 8), byte => byte.toString(16).padStart(2, '0')).join('');
    if (name !== 'home-' + prefix + '.js') return;
    await cache.put(url, script);
  }
  for (const key of await cache.keys()) {
    if (key.url !== url && key.url.startsWith(page) && scriptName.test(key.url.slice(page.length))) await cache.delete(key);
  }
}

function fetchHome() {
  return fetch(page, {credentials:'omit', cache:'no-store', redirect:'error'});
}

async function updateHome(cache, response) {
  if (response.ok && response.headers.get('X-Qiyu-Public-Shell') === '1') {
    await cache.put(page, response.clone());
    await cacheHomeScript(cache, response);
  } else {
    await cache.delete(page);
  }
}

self.addEventListener('install', event => {
  event.waitUntil(Promise.all([caches.open(cacheName), fetchHome()]).then(([cache, response]) => updateHome(cache, response)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));
self.addEventListener('fetch', event => {
  if (event.request.method === 'GET' && event.request.url.startsWith(page) && scriptName.test(event.request.url.slice(page.length))) {
    event.respondWith(caches.open(cacheName).then(cache => cache.match(event.request)).then(hit => hit || fetch(event.request)));
    return;
  }
  if (event.request.mode !== 'navigate' || event.request.method !== 'GET' || event.request.url !== page) return;
  const cache = caches.open(cacheName);
  const cached = cache.then(store => store.match(page));
  const fresh = fetchHome();
  event.waitUntil(Promise.all([cache, fresh.then(response => response.clone())]).then(([store, response]) => updateHome(store, response)).catch(() => {}));
  event.respondWith(cached.then(response => response || fresh).catch(() => fetch(event.request)));
});
