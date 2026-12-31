'use strict';

importScripts('./home-worker.js');
const origin = self.location.origin;
const appURL = origin + '/api/email-pilot/app/';
const welcomeURL = origin + '/api/email-pilot/';

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.mode !== 'navigate' || request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== origin || (url.pathname !== '/' && url.pathname !== '/index.html')) return;
  for (const key of url.searchParams.keys()) {
    if (key !== 'from' && key !== 'isappinstalled') return;
  }
  const shell = (async () => {
    if (self.cookieStore) {
      const marker = await self.cookieStore.get('qiyu_returning');
      if (marker?.value !== '1') return {response:Response.redirect(welcomeURL, 302)};
    }
    // Registered only on a returning device. The app checks credentials on
    // every open, including after logout on browsers without Cookie Store.
    const store = await caches.open(cacheName);
    const cached = await store.match(appURL);
    if (cached?.headers.get('X-Qiyu-Root-Ready') !== '1') return {response:Response.redirect(appURL, 302)};
    return {response:cached, store};
  })();
  event.respondWith(shell.then(result => result.response).catch(() => fetch(request)));
  event.waitUntil(shell.then(async result => { if (result.store) await updateHome(result.store, await fetchHome()); }).catch(() => {}));
});
