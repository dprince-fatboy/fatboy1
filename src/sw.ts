/** Runs on each phone in the background, only to show notifications. Its scope is the link it came from. */
export const SERVICE_WORKER = `
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
self.addEventListener("push", (e) => {
  let m = {};
  try { m = e.data.json(); } catch {}
  const icon = self.registration.scope + "/icon-192.png";
  e.waitUntil(self.registration.showNotification(m.title || "Dynasty", { body: m.body || "Open the league page for the latest.", tag: m.tag, icon }));
});
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: "window" }).then((open) => {
    const page = open.find((c) => c.url.startsWith(self.registration.scope));
    return page ? page.focus() : self.clients.openWindow(self.registration.scope);
  }));
});
`;
