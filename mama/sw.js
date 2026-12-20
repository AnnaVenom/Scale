/* Трекер мамы v4 — service worker: офлайн и фоновая отправка */
"use strict";
const CACHE = "mama-v4-6";
const SHELL = ["./", "./index.html", "./manifest.webmanifest", "./icon-192.png", "./icon-512.png", "./row.jpg", "./stretch.jpg"];

self.addEventListener("install", e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

/* Страница: сначала сеть (чтобы обновления приходили сами), без сети — из кэша */
self.addEventListener("fetch", e => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;
  e.respondWith(
    fetch(req).then(res => {
      if (res && res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(req, copy)); }
      return res;
    }).catch(() => caches.match(req, { ignoreSearch: true }).then(r => r || caches.match("./index.html")))
  );
});

/* ---------- очередь в IndexedDB (общая со страницей) ---------- */
function idb() {
  return new Promise((ok, bad) => {
    const r = indexedDB.open("mamaSync", 1);
    r.onupgradeneeded = () => { const d = r.result;
      if (!d.objectStoreNames.contains("queue")) d.createObjectStore("queue", { keyPath: "qid" });
      if (!d.objectStoreNames.contains("meta")) d.createObjectStore("meta"); };
    r.onsuccess = () => ok(r.result); r.onerror = () => bad(r.error);
  });
}
function tx(store, mode, fn) {
  return idb().then(d => new Promise((ok, bad) => {
    const t = d.transaction(store, mode); const s = t.objectStore(store); const out = fn(s);
    t.oncomplete = () => ok(out && out.result !== undefined ? out.result : undefined);
    t.onerror = () => bad(t.error);
  }));
}
const qAll = () => tx("queue", "readonly", s => s.getAll());
const qDel = qid => tx("queue", "readwrite", s => s.delete(qid));
const metaGet = k => tx("meta", "readonly", s => s.get(k));

async function syncQueue() {
  const url = await metaGet("url"); const token = await metaGet("token");
  if (!url) return 0;
  const items = (await qAll()).sort((a, b) => a.qid - b.qid);
  let sent = 0;
  // записи пачкой, фото по одному (они тяжёлые)
  const light = items.filter(i => i.kind !== "photo");
  const photos = items.filter(i => i.kind === "photo");
  if (light.length) {
    const res = await fetch(url, { method: "POST", headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify({ token, items: light }) });
    const j = await res.json();
    if (!j.ok) throw new Error(j.error || "sync failed");
    for (const qid of (j.done || [])) { await qDel(qid); sent++; }
  }
  for (const p of photos) {
    const res = await fetch(url, { method: "POST", headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify({ token, items: [p] }) });
    const j = await res.json();
    if (j.ok) { for (const qid of (j.done || [])) { await qDel(qid); sent++; } }
  }
  return sent;
}

self.addEventListener("sync", e => {
  if (e.tag === "mama-sync") {
    e.waitUntil(syncQueue().then(n => {
      return self.clients.matchAll().then(cs => cs.forEach(c => c.postMessage({ type: "synced", n })));
    }));
  }
});
self.addEventListener("message", e => {
  if (e.data === "sync-now") e.waitUntil(syncQueue().catch(() => 0).then(n =>
    self.clients.matchAll().then(cs => cs.forEach(c => c.postMessage({ type: "synced", n })))));
});
