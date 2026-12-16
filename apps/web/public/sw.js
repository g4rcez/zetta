// Zetta's service worker. It caches nothing on purpose: the app talks to /api all the time, and a cached answer from /api or /api/auth
// could show one account's data to another. It exists so the app can be installed on a phone and so notifications work there
// (`new Notification()` throws on Android Chrome and in an installed iOS app; `registration.showNotification()` does not).
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

// Web Push from this server (apps/server/src/modules/push): `{ title, body, url, tag }`, already short. A push always shows a
// notification (browsers require it), and a newer one with the same tag replaces the older.
self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = {};
  }
  const title = typeof data.title === "string" && data.title ? data.title : "Zetta";
  event.waitUntil(
    self.registration.showNotification(title, {
      body: typeof data.body === "string" ? data.body : "",
      tag: typeof data.tag === "string" ? data.tag : undefined,
      icon: "/icons/icon-192.png",
      data: { url: typeof data.url === "string" ? data.url : "/catch-up" },
    }),
  );
});

// The browser renewed the subscription: hand the new one to the server (the session cookie goes with it), and forget the old one.
self.addEventListener("pushsubscriptionchange", (event) => {
  const key = event.oldSubscription?.options?.applicationServerKey;
  if (!key) return;
  event.waitUntil(
    self.registration.pushManager
      .subscribe({ userVisibleOnly: true, applicationServerKey: key })
      .then((sub) => {
        const json = sub.toJSON();
        return fetch("/api/push/subscriptions", {
          method: "POST",
          credentials: "include",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            endpoint: json.endpoint,
            p256dh: json.keys?.p256dh,
            auth: json.keys?.auth,
            userAgent: navigator.userAgent,
          }),
        });
      })
      .catch(() => {}),
  );
});

// A notification opens an in-app path from `data.url`; anything that leaves this origin opens the app's home instead.
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const asked = new URL(event.notification.data?.url ?? "/", self.location.origin);
  const url = asked.origin === self.location.origin ? asked.href : self.location.origin + "/";
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then(async (windows) => {
      const open = windows.find((w) => new URL(w.url).origin === self.location.origin);
      if (!open) return self.clients.openWindow(url);
      await open.focus();
      if (open.url !== url) await open.navigate(url);
    }),
  );
});
