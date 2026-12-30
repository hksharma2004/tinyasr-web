const FILES = __FILES__;
const CACHE = "site-__VERSION__";

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll(FILES.map((file) => new Request(file, { cache: "reload" }))))
      .then(() => self.skipWaiting()),
  );
});

async function removeOld() {
  for (const name of await caches.keys()) {
    if (name.startsWith("site-") && name !== CACHE) await caches.delete(name);
  }
  await self.clients.claim();
}
self.addEventListener("activate", (event) => event.waitUntil(removeOld()));

const saved = (request) => caches.match(request, { cacheName: CACHE, ignoreSearch: true, ignoreVary: true });

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const { origin, pathname } = new URL(request.url);
  if (request.method !== "GET" || origin !== location.origin) return;
  if (request.mode === "navigate") {
    event.respondWith(fetch(request).catch(async () => (await saved(request)) ?? Response.error()));
  } else if (FILES.includes(pathname)) {
    event.respondWith(saved(request).then((hit) => hit ?? fetch(request)));
  }
});
