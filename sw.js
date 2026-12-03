"use strict";

const cacheName = "health-card-static-v17";
const assets = ["./", "index.html", "styles.css", "ui.css", "storage.js", "app.js", "manifest.webmanifest", "nav-icons.png", "icon-192.png", "icon-512.png"];
const urls = new Set(assets.map(path => new URL(path, self.registration.scope).href));
const root = new URL("./", self.registration.scope).href;

self.addEventListener("install", event => {
  event.waitUntil(caches.open(cacheName).then(cache => cache.addAll(assets)));
});

self.addEventListener("activate", event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(keys
    .filter(key => key.startsWith("health-card-static-") && key !== cacheName)
    .map(key => caches.delete(key)))));
});

self.addEventListener("fetch", event => {
  const { request } = event;
  if (request.method !== "GET" || !urls.has(request.url)) return;
  if (request.mode === "navigate") {
    event.respondWith(fetch(request).catch(async () => (await caches.match(root)) ?? Response.error()));
    return;
  }
  event.respondWith(caches.match(request).then(response => response ?? fetch(request)));
});
