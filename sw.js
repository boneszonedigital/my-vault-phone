// Keeps the app itself available offline. It never stores your diary or talks to OneDrive.
const CACHE = "my-vault-v18";
const SHELL = ["./", "index.html", "style.css", "app.js", "collection.js", "planner.js", "config.js", "redirect.html", "redirect.js",
  "vendor/msal-browser.min.js", "vendor/msal-redirect-bridge.min.js", "manifest.webmanifest",
  "icons/icon-192.png", "icons/icon-512.png", "icons/maskable-512.png", "icons/apple-touch-icon.png"];
self.addEventListener("install", e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL.map(u => new Request(u, { cache: "reload" }))))); self.skipWaiting(); });
self.addEventListener("activate", e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))));
  self.clients.claim();
});
self.addEventListener("fetch", e => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== location.origin) return; // Microsoft traffic goes straight to the network
  if (url.pathname.endsWith("/redirect.html")) return;                     // sign-in responses must never be cached
  // Network first (so updates arrive), cached copy when offline.
  e.respondWith(fetch(e.request, { cache: "no-cache" }).then(r => {   // always check for a newer version
    if (r.ok) { const copy = r.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); }
    return r;
  }).catch(() => caches.match(e.request, { ignoreSearch: true }).then(r => r || caches.match("index.html"))));
});
