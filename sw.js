const CACHE_NAME = "drmcq-static-v14";
const APP_SHELL = [
  "/",
  "/index.html",
  "/offline.html",
  "/privacy.html",
  "/terms.html",
  "/manifest.webmanifest",
  "/styles.css",
  "/app.css",
  "/payments.css",
  "/app-enhancements.css",
  "/curriculum.json",
  "/app.js",
  "/runtime.js",
  "/exam-mode.js",
  "/admin-tools.js",
  "/firebase-auth.js?v=single-active-session-20261113-2",
  "/question-upload-batches.js",
  "/payments-loader.js",
  "/payments.js",
  "/service-worker-register.js",
  "/json-import-worker.js",
  "/assets/logos/app-icon.svg",
  "/assets/logos/programmes.svg",
  "/assets/icons/premium-crown.svg",
  "/payment-qr/esewa.png",
  "/payment-qr/khalti.png"
];

self.addEventListener("install", event => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then(cache => cache.addAll(APP_SHELL))
  );
});

self.addEventListener("activate", event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(key => key.startsWith("drmcq-static-") && key !== CACHE_NAME).map(key => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener("message", event => {
  if (event.data?.type === "SKIP_WAITING") self.skipWaiting();
});

self.addEventListener("fetch", event => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || url.pathname.startsWith("/api/") || url.pathname === "/sw.js") return;

  if (request.mode === "navigate") {
    event.respondWith((async () => {
      try {
        const response = await fetch(request);
        if (response.ok) {
          const cache = await caches.open(CACHE_NAME);
          cache.put(request, response.clone());
        }
        return response;
      } catch {
        return (await caches.match(request)) || (await caches.match("/index.html")) || (await caches.match("/offline.html"));
      }
    })());
    return;
  }

  const isStatic = ["script", "style", "image", "font"].includes(request.destination) ||
    /\.(?:js|css|svg|png|jpe?g|webp|avif|woff2?)$/i.test(url.pathname);
  if (!isStatic) return;

  const cachedResponse = caches.match(request);
  const networkResponse = fetch(request).then(response => {
    if (response.ok) {
      return caches.open(CACHE_NAME).then(cache => cache.put(request, response.clone())).then(() => response);
    }
    return response;
  });
  event.respondWith((async () => {
    const cached = await cachedResponse;
    if (cached) return cached;
    return networkResponse;
  })());
  event.waitUntil(networkResponse.then(() => undefined).catch(() => undefined));
});
