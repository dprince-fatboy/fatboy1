/** Runs on each phone in the background: shows notifications, and keeps them for web/news.ts to put on the page. Its scope is the link it came from. */
export const SERVICE_WORKER = `
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
// One at a time, so two arriving together can't overwrite each other.
let last = Promise.resolve();
const keep = (item) => (last = last.then(async () => {
  const cache = await caches.open("news"), address = self.registration.scope + "/news";
  const kept = await cache.match(address);
  const list = kept ? await kept.json() : [];
  await cache.put(address, new Response(JSON.stringify([...list.filter((n) => n.tag !== item.tag), item].slice(-10))));
  for (const c of await self.clients.matchAll({ type: "window" })) c.postMessage("news");
}).catch(() => {}));
self.addEventListener("push", (e) => {
  let m = {};
  try { m = e.data.json(); } catch {}
  const icon = self.registration.scope + "/icon-192.png";
  const title = m.title || "Dynasty", body = m.body || "Open the league page for the latest.", tag = m.tag || "news";
  e.waitUntil(Promise.all([self.registration.showNotification(title, { body, tag, icon }), keep({ title, body, tag, at: Date.now() })]));
});
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: "window" }).then((open) => {
    const page = open.find((c) => c.url.startsWith(self.registration.scope));
    return page ? page.focus() : self.clients.openWindow(self.registration.scope);
  }));
});
`;
