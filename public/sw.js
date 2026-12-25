// Kill-switch service worker.
//
// This origin previously served a different frontend whose service worker
// cached the whole app shell. That worker would keep serving the old UI
// even after the server switched to the new React client, so this worker
// wipes every cache, unregisters itself and reloads open tabs once.

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.map((key) => caches.delete(key))))
      .then(() => self.registration.unregister())
      .then(() => self.clients.matchAll({ type: 'window' }))
      .then((clients) =>
        clients.forEach((client) => client.navigate(client.url))
      )
  );
});
