/* rivspotter.com is now the landing page; the explorer moved to app.rivspotter.com.
   This replaces the explorer's old offline worker: it clears its caches, removes itself and
   reloads open pages so returning visitors get the current page from the network. */
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) await caches.delete(key);
    await self.registration.unregister();
    for (const client of await self.clients.matchAll({ type: 'window' })) client.navigate(client.url);
  })());
});
