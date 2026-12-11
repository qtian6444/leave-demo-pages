"use strict";
// No offline navigation: never serve a cached copy of the old anonymous application.
self.addEventListener("install",event=>event.waitUntil(self.skipWaiting()));
self.addEventListener("activate",event=>event.waitUntil(caches.keys().then(keys=>Promise.all(keys.filter(key=>key.startsWith("leave-ui-shell-")).map(key=>caches.delete(key)))).then(()=>self.clients.claim())));
