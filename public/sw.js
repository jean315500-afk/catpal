// CatPal's service worker: only for push notifications ("🐾 You've got a new cat letter"). It caches nothing and
// handles no requests, so the app loads exactly as it does without it.
//
// A push (from supabase/functions/notify-letters) is { title, body, url, tag }. Tapped: CatPal comes to the front on
// that letter (?open=<letter id>, as an email's link does) — the tab already open, or a new one.

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

self.addEventListener('push', (e) => {
  let m = {};
  try { m = e.data ? e.data.json() : {}; } catch (_) { m = { body: e.data ? e.data.text() : '' }; }
  e.waitUntil(self.registration.showNotification(m.title || '🐾 CatPal', {
    body: m.body || '',
    icon: '/assets/catpal-icon.png',
    badge: '/assets/catpal-icon.png',
    tag: m.tag || undefined,          // (the same letter twice: one notification)
    data: { url: m.url || '/' },
  }));
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = new URL((e.notification.data && e.notification.data.url) || '/', self.location.origin);
  if (url.origin !== self.location.origin) url.href = self.location.origin + '/';   // (only ever CatPal itself)
  e.waitUntil((async () => {
    const open = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const app = open.find((c) => new URL(c.url).origin === url.origin && !new URL(c.url).pathname.startsWith('/landing-preview'));
    if (app) {
      try { await app.focus(); } catch (_) { /* focus not allowed: navigate still opens the letter */ }
      try { if (await app.navigate(url.href)) return; } catch (_) { /* not ours to navigate: a new window instead */ }
    }
    await self.clients.openWindow(url.href);
  })());
});
