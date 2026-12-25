/* Nova Home CRM service worker: push notifications (tap opens the chat) and a «no connection» page. Nothing else is cached. */
const OFFLINE = "/crm/offline.html";
self.addEventListener("install", (e) => { self.skipWaiting(); e.waitUntil(caches.open("nh-offline-1").then((c) => c.add(new Request(OFFLINE, { cache: "reload" }))).catch(() => {})); });
self.addEventListener("fetch", (e) => {
  if (e.request.mode !== "navigate") return;
  e.respondWith(fetch(e.request).catch(async () => (await caches.match(OFFLINE)) || Response.error()));
});
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
self.addEventListener("push", (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch (err) { d = { title: "Nova Home CRM", body: e.data ? e.data.text() : "" }; }
  e.waitUntil(self.registration.showNotification(d.title || "Nova Home CRM", {
    body: d.body || "", icon: "/crm/icon-192.png", badge: "/crm/badge-96.png", tag: d.tag || "nh", renotify: true,
    data: { url: d.url || "/crm/" }, vibrate: [120, 60, 120],
  }));
});
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  let url = "/crm/";  // only our own pages
  try { const u = new URL((e.notification.data && e.notification.data.url) || url, self.location.origin); if (u.origin === self.location.origin) url = u.href; } catch (err) { /* stays /crm/ */ }
  e.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((list) => {
    for (const c of list) { if (c.url.includes("/crm/") && "focus" in c) { c.navigate(url); return c.focus(); } }
    return self.clients.openWindow(url);
  }));
});
