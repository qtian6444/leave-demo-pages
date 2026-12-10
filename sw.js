"use strict";
const CACHE="leave-ui-shell-v11";
const SHELL=["./","./index.html","./manifest.webmanifest","./icon.svg","./icon-192.png","./icon-512.png","./student.svg","./student-female.svg","./account.js","./approver.png","./teacher.svg"];
self.addEventListener("install",event=>event.waitUntil(caches.open(CACHE).then(cache=>cache.addAll(SHELL)).then(()=>self.skipWaiting())));
self.addEventListener("activate",event=>event.waitUntil(caches.keys().then(keys=>Promise.all(keys.filter(key=>key.startsWith("leave-ui-shell-")&&key!==CACHE).map(key=>caches.delete(key)))).then(()=>self.clients.claim())));
const shellURLs=new Set(SHELL.map(p=>new URL(p,self.registration.scope).href));
self.addEventListener("fetch",event=>{if(event.request.method!=="GET"||!shellURLs.has(event.request.url))return;event.respondWith(fetch(event.request).then(response=>{if(response.ok){const clone=response.clone();caches.open(CACHE).then(cache=>cache.put(event.request,clone))}return response}).catch(()=>caches.match(event.request).then(response=>response||Response.error())))});
