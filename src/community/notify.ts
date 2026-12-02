// Push notifications on this device: "🐾 You've got a new cat letter" (and "your letter found a CatPal"), sent by the
// notify-letters function (supabase/fix-2026-12-02-push.sql). For anyone — a visitor without an email too.
//
// On only when it really is: the browser has granted permission, this device has a push subscription, and the server
// has it for this account. Where it can't be (no VAPID key built in, a browser without push, an iPhone outside the
// home-screen app) nothing is asked: the state says why.

export type NotifyState = 'off' | 'on' | 'unavailable' | 'ios' | 'denied' | 'failed';
export type SavePush = (sub: { endpoint: string; p256dh: string; auth: string }) => Promise<void>;

const KEY = 'cp-reply-notify';
const VAPID = (import.meta.env.VITE_VAPID_PUBLIC_KEY as string | undefined)?.trim() || '';

const supported = () => typeof window !== 'undefined' && 'Notification' in window && 'serviceWorker' in navigator && 'PushManager' in window;
/** an iPhone / iPad in Safari (not the home-screen app): push only comes once CatPal is added to the Home Screen */
const iosOutsideApp = () => {
  if (typeof navigator === 'undefined') return false;
  const ios = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const standalone = (navigator as any).standalone === true || matchMedia?.('(display-mode: standalone)').matches;
  return ios && !standalone;
};

/** whether this build can offer notifications at all (a VAPID key built in) */
export const REPLY_NOTIFY_OFFERED = !!VAPID;

const flag = (on: boolean) => { try { on ? localStorage.setItem(KEY, 'on') : localStorage.removeItem(KEY); } catch { /* storage off */ } };

/** what's known on this device, at once (no waiting): on only if it was turned on here and is still allowed */
export function replyNotifyState(): NotifyState {
  if (!VAPID) return 'unavailable';
  if (!supported()) return iosOutsideApp() ? 'ios' : 'unavailable';
  if (Notification.permission === 'denied') return 'denied';
  try { return localStorage.getItem(KEY) === 'on' && Notification.permission === 'granted' ? 'on' : 'off'; } catch { return 'off'; }
}

/** the service worker that shows them (registered once the app has loaded; it caches nothing) */
export function registerPushWorker() {
  if (!supported() || !VAPID) return;
  const go = () => navigator.serviceWorker.register('/sw.js').catch(() => { /* no notifications on this device */ });
  if (document.readyState === 'complete') go(); else addEventListener('load', go, { once: true });
}

const keyBytes = (b64u: string) => {
  const s = atob(b64u.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((b64u.length + 3) % 4));
  return Uint8Array.from(s, (c) => c.charCodeAt(0));
};
const b64u = (buf: ArrayBuffer | null) => {
  if (!buf) return '';
  let s = ''; new Uint8Array(buf).forEach((c) => { s += String.fromCharCode(c); });
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};
const keysOf = (sub: PushSubscription) => ({ endpoint: sub.endpoint, p256dh: b64u(sub.getKey('p256dh')), auth: b64u(sub.getKey('auth')) });

async function subscription(create: boolean): Promise<PushSubscription | null> {
  const reg = (await navigator.serviceWorker.getRegistration('/')) || (await navigator.serviceWorker.register('/sw.js'));
  await navigator.serviceWorker.ready;
  const had = await reg.pushManager.getSubscription();
  if (had || !create) return had;
  return reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(VAPID) });
}

/** turn them on: the browser asks (only here, after a tap), then this device is kept for this account */
export async function enableReplyNotifications(save?: SavePush): Promise<NotifyState> {
  const now = replyNotifyState();
  if (now === 'unavailable' || now === 'ios') return now;
  if (!save) return 'unavailable';
  if (Notification.permission === 'denied') return 'denied';
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') return perm === 'denied' ? 'denied' : 'off';
  try {
    const sub = await subscription(true);
    if (!sub) return 'failed';
    await save(keysOf(sub));
    flag(true);
    return 'on';
  } catch {
    return 'failed';
  }
}

/** turn them off on this device: no more pushes here (from the server's side too) */
export async function disableReplyNotifications(remove?: (endpoint: string) => Promise<void>): Promise<NotifyState> {
  flag(false);
  if (!supported()) return replyNotifyState();
  try {
    const sub = await subscription(false);
    if (sub) { await remove?.(sub.endpoint).catch(() => {}); await sub.unsubscribe(); }
  } catch { /* gone already */ }
  return replyNotifyState();
}

/** on each start (and after signing in as someone else): this device's subscription told to the server again — for
 *  whoever is signed in now, in today's language. A subscription the browser renewed is picked up; one it dropped
 *  while permission stayed granted is made again (no prompt). Turned off here, or never on: nothing. */
export async function syncReplyNotifications(save: SavePush): Promise<NotifyState> {
  const st = replyNotifyState();
  if (st !== 'on') return st;
  try {
    const sub = await subscription(true);
    if (sub) await save(keysOf(sub));
    return 'on';
  } catch {
    return 'failed';
  }
}
