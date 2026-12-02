// All CatPal reads/writes against Supabase (schema: supabase/schema.sql).
// Row Level Security does the access control; these helpers just shape the data.
import { supabase } from './supabase';

export type Profile = { id: string; nickname: string; country: string; /** a line or two about their cat (once supabase/fix-2026-10-28-profile-intro.sql has run) */ intro?: string | null; /** where they're from (their country of origin), chosen by them — the postmark their letters carry. Not where they are: that's `country`, the map's. Null: the same as `country` (once supabase/fix-2026-11-14-origin-country.sql has run) */ origin_country?: string | null; show_as_recipient?: boolean; /** not in the database yet: the passport number, once issued */ passport_no?: string | null };
export type Category = 'my_cat' | 'met_cat';
export type MomentCard = {
  id: string; user_id: string; category: Category; photo_path: string; caption: string;
  cat_name: string | null; country: string; created_at: string;
  nickname: string; author_country: string; like_count: number; liked_by_me: boolean;
};
export type Thread = {
  id: string; moment_id: string | null; starter_id: string; owner_id: string; created_at: string;
  moment: { id: string; photo_path: string; caption: string; cat_name: string | null } | null;
  starter: Profile; owner: Profile;
};
export type Letter = {
  id: string; thread_id: string; sender_id: string; body: string | null; photo_path: string | null;
  stamp: number; read_at: string | null; created_at: string;
  /** (once supabase/fix-2026-11-04-plus.sql has run) carried by a fast bird; the stamp its sender picked */
  fast?: boolean; chosen_stamp?: number | null;
  /** (fix-2026-11-14-nomad-market.sql) 'welcome': the automatic one from the operator (Sophie & Tori); when it lands, as
   *  the server says (the same for both of them) */
  kind?: 'letter' | 'welcome'; deliver_at?: string | null;
};

/** Turns a Supabase/PostgREST/Storage error into a short user-facing message. */
export function errorText(e: any): string {
  const m = String(e?.message || e || '');
  if (/anonymous sign-ins are disabled/i.test(m)) return 'Sign-in is not enabled for CatPal yet (anonymous sign-ins are off).';
  if (/schema cache|PGRST20/i.test(m) || e?.code === 'PGRST202') return 'CatPal’s database is not set up yet.';
  if (/Failed to fetch|NetworkError|network/i.test(m)) return 'No connection. Check your internet and try again.';
  if (/rate limit|too many/i.test(m)) return 'Too many tries. Please wait a moment and try again.';
  if (/payload too large|exceeded the maximum/i.test(m)) return 'That photo is too large.';
  return m || 'Something went wrong. Please try again.';
}

const must = <T,>({ data, error }: { data: T; error: any }): T => {
  if (error) throw error;
  return data;
};

// ---------------------------------------------------------------- auth & profile

export async function currentUserId(): Promise<string | null> {
  const { data } = await supabase.auth.getSession();
  return data.session?.user.id ?? null;
}

// ---------------------------------------------------------------- account: email sign-in (fix-2026-11-14-nomad-market.sql)
// Everyone starts signed in anonymously (no form). Adding an email keeps that same account — its letters and photos —
// and makes it one to sign back into from any device: a link is emailed, and only once it's been opened does the
// address count (alerts go to confirmed addresses only). The address is the sign-in's own; no table holds it, and
// nobody else ever sees it.

export type Account = { id: string; email: string | null; pendingEmail: string | null; anonymous: boolean; confirmed: boolean };
export async function myAccount(): Promise<Account | null> {
  const { data } = await supabase.auth.getUser();
  const u = data.user; if (!u) return null;
  const confirmed = !!u.email && !!(u.email_confirmed_at || (u as any).confirmed_at) && !(u as any).is_anonymous;
  return { id: u.id, email: u.email || null, pendingEmail: (u as any).new_email || null, anonymous: !!(u as any).is_anonymous, confirmed };
}
/** this (anonymous) account, with this email: a link to confirm it is emailed; it's the same account afterwards */
export async function linkEmail(email: string, redirectTo: string) {
  const { error } = await supabase.auth.updateUser({ email }, { emailRedirectTo: redirectTo });
  if (error) throw error;
}
/** an account I made before (on another device): a sign-in link, emailed. Never makes a new account. */
export async function sendSignInLink(email: string, redirectTo: string) {
  const { error } = await supabase.auth.signInWithOtp({ email, options: { shouldCreateUser: false, emailRedirectTo: redirectTo } });
  if (error) throw error;
}
export async function signOut() { await supabase.auth.signOut(); }
export const onAuthChange = (fn: (event: string, uid: string | null) => void) => supabase.auth.onAuthStateChange((ev, s) => fn(ev, s?.user?.id ?? null)).data.subscription;

// ---------------------------------------------------------------- settings, the welcome, matching, blocks

export type AppConfig = { operator_id: string | null; welcome_ready: boolean; donation_url: string | null; operator_nickname?: string | null; operator_country?: string | null };
/** who the operator is, and the donation link (null: the migration hasn't run) */
export async function publicConfig(): Promise<AppConfig | null> {
  const { data, error } = await supabase.rpc('public_config');
  if (error) return null;
  return ((data as any[]) || [])[0] || null;
}
export type Settings = { notify_letters: boolean; match_opt_in: boolean };
export async function mySettings(uid: string): Promise<Settings | null> {
  const { data, error } = await supabase.from('member_settings').select('notify_letters, match_opt_in').eq('user_id', uid).maybeSingle();
  if (error) return null;
  return (data as any) || { notify_letters: false, match_opt_in: false };
}
export async function saveMySettings(p: { notify?: boolean; match?: boolean }): Promise<Settings> {
  return must(await supabase.rpc('save_my_settings', { p_notify: p.notify ?? null, p_match: p.match ?? null })) as any;
}
/** here now (and letters waiting for a CatPal looked at again) */
/** this device's push notifications, kept for me (supabase/fix-2026-12-02-push.sql) — or forgotten */
export async function savePushDevice(d: { endpoint: string; p256dh: string; auth: string }, lang: string) {
  must(await supabase.rpc('save_push_subscription', { p_endpoint: d.endpoint, p_p256dh: d.p256dh, p_auth: d.auth, p_lang: lang }));
}
export async function removePushDevice(endpoint: string) { must(await supabase.rpc('remove_push_subscription', { p_endpoint: endpoint })); }
export async function touchMe() { await supabase.rpc('touch_me'); }
/** a first letter: the operator's thread (Sophie & Tori). Null: no operator set, or I've had my welcome already */
export async function welcomeThread(): Promise<string | null> {
  const { data, error } = await supabase.rpc('welcome_thread');
  if (error) { if (isMissingFeature(error)) return null; throw error; }
  return (data as string) || null;
}
/** a letter's photo before it has a thread: letters/outbox/<me>/<the letter's own id>.jpg (the same letter, the same file) */
export async function uploadOutboxPhoto(uid: string, clientId: string, photo: Blob): Promise<string> {
  const path = `outbox/${uid}/${clientId}.jpg`;
  // (no upsert — it needs more of Storage than an upload does; the same letter sent again finds its photo already there)
  const { error } = await supabase.storage.from('letters').upload(path, photo, { contentType: 'image/jpeg', upsert: false });
  if (error && !/exists|duplicate|409/i.test(`${(error as any).statusCode || ''} ${error.message || ''}`)) throw error;
  return path;
}
export type MatchResult = { status: 'matched' | 'waiting' | 'already_waiting' | 'ask_same_country' | 'cancelled' | 'none_in_country'; request_id?: string; thread_id?: string | null;
  letter_id?: string | null; matched_with?: string | null; nickname?: string | null; country?: string | null; origin_country?: string | null };
/** "Meet a new CatPal": this letter to a real member who said yes to matching — or kept till there is one. The same
 *  `clientId` again (a retry) gets back what happened the first time. */
export async function sendToNewCatpal(clientId: string, body: string | null, photoPath: string | null, stamp: number, allowSameCountry: boolean): Promise<MatchResult> {
  return must(await supabase.rpc('send_to_new_catpal', { p_client_id: clientId, p_body: body, p_photo_path: photoPath, p_stamp: stamp, p_allow_same: allowSameCountry })) as any;
}
/** (CatPal Plus) a letter to a new CatPal from the country picked (only there — none there now: "none_in_country", nothing
 *  sent) and/or whose cat is like mine (`traits`: the most in common first). supabase/fix-2026-11-17-plus-pick-country.sql */
export async function sendToChosenCatpal(clientId: string, body: string | null, photoPath: string | null, stamp: number, country: string | null, traits: string[] | null): Promise<MatchResult> {
  return must(await supabase.rpc('send_to_chosen_catpal', { p_client_id: clientId, p_body: body, p_photo_path: photoPath, p_stamp: stamp, p_country: country, p_traits: traits && traits.length ? traits : null })) as any;
}
export type WaitingLetter = { id: string; body: string | null; photo_path: string | null; stamp: number; allow_same_country: boolean; created_at: string };
export async function myWaitingLetter(): Promise<WaitingLetter | null> {
  const { data, error } = await supabase.from('match_requests').select('id, body, photo_path, stamp, allow_same_country, created_at').eq('status', 'waiting').maybeSingle();
  return error ? null : (data as any) || null;
}
export async function setWaitingSameCountry(allow: boolean) { must(await supabase.rpc('set_waiting_same_country', { p_allow: allow })); }
export async function cancelWaitingLetter() { must(await supabase.rpc('cancel_waiting_letter')); }
export async function myBlocks(): Promise<string[]> {
  const { data, error } = await supabase.from('blocks').select('blocked_id');
  return error ? [] : ((data as any[]) || []).map((r) => r.blocked_id);
}
export async function blockUser(uid: string, other: string) {
  const { error } = await supabase.from('blocks').insert({ blocker_id: uid, blocked_id: other });
  if (error && error.code !== '23505') throw error;
}

export async function signInAnonymously(): Promise<string> {
  const { data, error } = await supabase.auth.signInAnonymously();
  if (error) throw error;
  return data.user!.id;
}

/** the profile's intro column: there once fix-2026-10-28-profile-intro.sql has run; till then (or if it isn't),
 *  profiles are read and saved without it, as before */
let introCol: boolean | null = null;
const noIntroCol = (e: any) => /\bintro\b/.test(String(e?.message || '')) && /column|schema cache/i.test(String(e?.message || ''));
/** likewise the origin_country column (fix-2026-11-14-origin-country.sql): without it, everyone's origin is where they are */
let originCol: boolean | null = null;
const noOriginCol = (e: any) => /origin_country/.test(String(e?.message || '')) && /column|schema cache/i.test(String(e?.message || ''));
const PROFILE_COLS = () => ['id, nickname, country', introCol === false ? '' : 'intro', originCol === false ? '' : 'origin_country'].filter(Boolean).join(', ');

export async function getProfile(id: string): Promise<Profile | null> {
  const { data, error } = await supabase.from('profiles').select(PROFILE_COLS()).eq('id', id).maybeSingle();
  if (error && introCol !== false && noIntroCol(error)) { introCol = false; return getProfile(id); }
  if (error && originCol !== false && noOriginCol(error)) { originCol = false; return getProfile(id); }
  if (error) throw error;
  if (introCol === null) introCol = true;
  if (originCol === null) originCol = true;
  return data as any;
}

/** `intro` or `origin` left out: kept as it is. `country`: where you are; `origin`: where you're from (null: the same) */
export async function saveProfile(id: string, nickname: string, country: string, intro?: string | null, origin?: string | null): Promise<Profile> {
  const row: Record<string, unknown> = { id, nickname, country };
  if (intro !== undefined && introCol !== false) row.intro = intro || null;
  if (origin !== undefined && originCol !== false) row.origin_country = origin && origin !== country ? origin : null;
  const { data, error } = await supabase.from('profiles').upsert(row).select(PROFILE_COLS()).single();
  if (error && introCol !== false && noIntroCol(error)) { introCol = false; return saveProfile(id, nickname, country, undefined, origin); }
  if (error && originCol !== false && noOriginCol(error)) { originCol = false; return saveProfile(id, nickname, country, intro); }
  if (error) throw error;
  return data as any;
}

// ---------------------------------------------------------------- moments & likes

export const momentPhotoUrl = (path: string) => supabase.storage.from('moments').getPublicUrl(path).data.publicUrl;

export async function discoverFeed(limit = 30): Promise<MomentCard[]> {
  return must(await supabase.rpc('discover_feed', { p_limit: limit })) || [];
}

/** Most-liked moments over the last 7 days (counted from real likes). */
export async function topThisWeek(n = 6): Promise<MomentCard[]> {
  const since = new Date(Date.now() - 7 * 864e5).toISOString();
  const likes = must(await supabase.from('likes').select('moment_id').gte('created_at', since).limit(5000)) || [];
  const count: Record<string, number> = {};
  for (const l of likes) count[l.moment_id] = (count[l.moment_id] || 0) + 1;
  const ids = Object.keys(count).sort((a, b) => count[b] - count[a]).slice(0, n);
  if (!ids.length) return [];
  const rows: MomentCard[] = must(await supabase.from('moment_cards').select('*').in('id', ids)) || [];
  return rows.map((r) => ({ ...r, week_likes: count[r.id] })).sort((a: any, b: any) => b.week_likes - a.week_likes);
}

/** Recent moments from everyone (incl. you) for the Cat Map, newest first. Country level only. */
export async function mapMoments(limit = 300): Promise<MomentCard[]> {
  return must(await supabase.from('moment_cards').select('*').order('created_at', { ascending: false }).limit(limit)) || [];
}

/** where the real CatPals are, for the World globe: how many in each country (and one here lately) — no names or photos.
 *  supabase/fix-2026-11-19-world-catpals.sql; not set up yet: none. */
export type WorldCatpals = { cc: string; n: number; active: boolean }[];
export async function worldCatpals(): Promise<WorldCatpals> {
  const { data, error } = await supabase.rpc('world_catpals');
  return error ? [] : ((data as any[]) || []).filter((r) => /^[A-Z]{2}$/.test(r?.cc || '') && r.n > 0);
}

export async function myMoments(uid: string): Promise<MomentCard[]> {
  return must(await supabase.from('moment_cards').select('*').eq('user_id', uid).order('created_at', { ascending: false }).limit(60)) || [];
}

export async function momentCards(ids: string[]): Promise<MomentCard[]> {
  if (!ids.length) return [];
  return must(await supabase.from('moment_cards').select('*').in('id', ids)) || [];
}

export async function createMoment(uid: string, input: { category: Category; caption: string; cat_name: string | null; country: string }, photo: Blob) {
  const path = `${uid}/${crypto.randomUUID()}.jpg`;
  must(await supabase.storage.from('moments').upload(path, photo, { contentType: 'image/jpeg', upsert: false }));
  try {
    return must(await supabase.from('moments').insert({ user_id: uid, photo_path: path, ...input }).select('id').single());
  } catch (e) {
    await supabase.storage.from('moments').remove([path]); // don't leave an orphan photo behind
    throw e;
  }
}

export async function deleteMoment(m: { id: string; photo_path: string }) {
  must(await supabase.from('moments').delete().eq('id', m.id));
  await supabase.storage.from('moments').remove([m.photo_path]);
}

export async function setLike(momentId: string, uid: string, on: boolean) {
  if (on) {
    const { error } = await supabase.from('likes').insert({ moment_id: momentId, user_id: uid });
    if (error && error.code !== '23505') throw error; // already liked: fine
  } else {
    must(await supabase.from('likes').delete().eq('moment_id', momentId).eq('user_id', uid));
  }
}

// ---------------------------------------------------------------- threads & letters

const THREAD_COLS = (origin: boolean) => {
  const who = origin ? 'id, nickname, country, origin_country' : 'id, nickname, country';
  return `id, moment_id, starter_id, owner_id, created_at, moment:moments(id, photo_path, caption, cat_name), starter:profiles!threads_starter_id_fkey(${who}), owner:profiles!threads_owner_id_fkey(${who})`;
};

export async function listThreads(): Promise<Thread[]> {
  const q = () => supabase.from('threads').select(THREAD_COLS(originCol !== false)).order('created_at', { ascending: false }).limit(200);
  let res = await q();
  if (res.error && originCol !== false && noOriginCol(res.error)) { originCol = false; res = await q(); }
  return must(res) as any || [];
}

export async function listLetters(): Promise<Letter[]> {
  return must(await supabase.from('letters').select('*').order('created_at', { ascending: true }).limit(2000)) || [];
}

/** The thread between me and a moment's owner about that moment (created if needed). */
export async function openThread(uid: string, moment: { id: string; user_id: string }): Promise<string> {
  const found = must(await supabase.from('threads').select('id').eq('moment_id', moment.id).eq('starter_id', uid).maybeSingle());
  if (found) return found.id;
  const { data, error } = await supabase.from('threads').insert({ moment_id: moment.id, starter_id: uid, owner_id: moment.user_id }).select('id').single();
  if (error?.code === '23505') return openThread(uid, moment); // created meanwhile (another tab)
  if (error) throw error;
  return data.id;
}

/** Everyone who can get a letter: anyone with a profile (made with their first letter), newest first. Their nickname,
 *  country and when they joined only — profiles are readable to signed-in people already. */
export async function listPeople(limit = 500): Promise<(Profile & { created_at?: string })[]> {
  const query = (cols: string) => supabase.from('profiles').select(cols).order('created_at', { ascending: false }).limit(limit);
  const withTraits = await query('id, nickname, country, created_at, cat_traits');
  // (before supabase/fix-2026-11-04-plus.sql has run: without what the cats are like)
  if (withTraits.error && /cat_traits/.test(withTraits.error.message || '')) return must(await query('id, nickname, country, created_at')) as any || [];
  return must(withTraits) as any || [];
}

/** what my cat is like, as kept (null: nothing kept, or not set up yet) */
export async function getCatTraits(uid: string): Promise<string[] | null> {
  const { data, error } = await supabase.from('profiles').select('cat_traits').eq('id', uid).maybeSingle();
  return error ? null : ((data as any)?.cat_traits ?? null);
}
export async function saveCatTraits(uid: string, traits: string[]) {
  const { error } = await supabase.from('profiles').update({ cat_traits: traits }).eq('id', uid);
  if (error) throw error;
}

/** A thread with someone, not about any moment (a cat pal found among everyone who writes). */
export async function openDirectThread(uid: string, other: string): Promise<string> {
  return must(await supabase.from('threads').insert({ moment_id: null, starter_id: uid, owner_id: other }).select('id').single()).id;
}

/** (false: supabase/fix-2026-11-04-plus.sql hasn't run: letters go out without their fast bird or picked stamp) */
let plusCols = true;
export async function sendLetter(uid: string, threadId: string, body: string | null, photo: Blob | null, stamp: number, extras?: { fast?: boolean; chosen_stamp?: number | null } | null) {
  let photo_path: string | null = null;
  if (photo) {
    photo_path = `${threadId}/${crypto.randomUUID()}.jpg`;
    must(await supabase.storage.from('letters').upload(photo_path, photo, { contentType: 'image/jpeg', upsert: false }));
  }
  const row = { thread_id: threadId, sender_id: uid, body, photo_path, stamp };
  const plus = plusCols && extras ? { ...(extras.fast ? { fast: true } : {}), ...(extras.chosen_stamp != null ? { chosen_stamp: extras.chosen_stamp } : {}) } : {};
  const sent = await supabase.from('letters').insert({ ...row, ...plus }).select('*').single();
  if (sent.error && Object.keys(plus).length && /fast|chosen_stamp/.test(sent.error.message || '')) {
    plusCols = false;
    return must(await supabase.from('letters').insert(row).select('*').single()) as Letter;
  }
  return must(sent) as Letter;
}

/** a thread's letters to me not read yet (to see whether any is still on its way before marking the thread read) */
export async function unreadInThread(threadId: string, uid: string): Promise<Letter[]> {
  // (deliver_at: when the server says it lands — without it the app could only guess, and a guess too late kept a
  // letter read here from being saved)
  return must(await supabase.from('letters').select('id, thread_id, sender_id, created_at, read_at, deliver_at').eq('thread_id', threadId).neq('sender_id', uid).is('read_at', null)) as any || [];
}

/** a thread's landed letters to me, marked read (the ones still on their way stay new). false: not in the database
 *  yet (supabase/fix-2026-11-16-master-controls.sql hasn't run) — then the older way */
const noFn = (e: any) => e && (e.code === 'PGRST202' || e.code === '42883' || /could not find the function|does not exist/i.test(e.message || ''));
export async function markReadLanded(threadId: string): Promise<boolean> {
  const { error } = await supabase.rpc('mark_read_landed', { t: threadId });
  if (error) { if (noFn(error)) return false; throw error; }
  return true;
}

// ---- master controls (for testing; supabase/fix-2026-11-16-master-controls.sql). Only an account unlocked with the
// master code can use them — the server checks every call.
export type MasterTester = { id: string; name: string; country: string; origin: string; active: string | null; stamps: string[] };
export type MasterState = { me: string; instant: boolean; travel_scale: number | null; fallback: boolean | null; operator: string | null; testers: MasterTester[];
  flying_to_me: number; flying_from_me: number; waiting: number; threads: number; letters: number;
  /** (once supabase/fix-2026-11-17-…sql has run) the latest letter emails to me: how each went, and why not */
  emails?: { kind: string; status: string; last_error: string | null; created_at: string; sent_at: string | null; from_name: string | null }[] | null };
const rpcOf = async <T,>(fn: string, args: Record<string, unknown> = {}): Promise<T> => must(await supabase.rpc(fn, args)) as T;
export const masterState = () => rpcOf<MasterState | null>('master_state');
export const masterUnlock = (code: string) => rpcOf<boolean>('master_unlock', { p_code: code });
export const masterLock = () => rpcOf<void>('master_lock');
export const masterSetInstant = (on: boolean) => rpcOf<void>('master_set_instant', { p_on: on });
export const masterLandNow = () => rpcOf<number>('master_land_now');
export const masterGiveStamp = (uid: string, cc: string) => rpcOf<void>('master_give_stamp', { p_user: uid, p_cc: cc });
export const masterClearStamps = (uid: string) => rpcOf<number>('master_clear_stamps', { p_user: uid });
export const masterMarkUnread = () => rpcOf<number>('master_mark_unread');
export const masterRunMatch = () => rpcOf<number>('master_run_match');
/** my test stamps (given from the master controls): none before the update is in the database */
export async function myTestStamps(): Promise<{ cc: string; created_at: string }[]> {
  const { data, error } = await supabase.from('test_stamps').select('cc, created_at');
  return error ? [] : ((data as any) || []);
}

export async function markThreadRead(threadId: string) {
  must(await supabase.rpc('mark_thread_read', { t: threadId }));
}

/** Signed URLs (1 h) for private letter photos. A letter that came by an invite link keeps its invite's photo
 *  ('invites:<path>', a public file at a random path). */
export async function letterPhotoUrls(paths: string[]): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const p of paths) if (p.startsWith(INVITE_PREFIX)) out[p] = invitePhotoUrl(p.slice(INVITE_PREFIX.length));
  const own = paths.filter((p) => !p.startsWith(INVITE_PREFIX));
  if (!own.length) return out;
  const rows = must(await supabase.storage.from('letters').createSignedUrls(own, 3600)) || [];
  for (const r of rows as any[]) if (r.signedUrl && r.path) out[r.path] = r.signedUrl;
  return out;
}

// ---------------------------------------------------------------- invites (a letter to a friend, by link)
// supabase/fix-2026-10-22-letter-invites.sql. A link is only a link until the friend writes back (claim_invite): then
// it becomes a real thread with the letter in it — the only point at which anything counts as delivered.

const INVITE_PREFIX = 'invites:';
export const invitePhotoUrl = (path: string) => supabase.storage.from('invites').getPublicUrl(path).data.publicUrl;
export type Invite = {
  id: string; token: string; body: string | null; photo_path: string | null; stamp: number; sign: string | null; cat_kind: Category;
  created_at: string; expires_at: string; opened_at: string | null; revoked_at: string | null; claimed_at: string | null; thread_id: string | null;
};
export type InviteRead = {
  status: 'ok' | 'claimed' | 'revoked' | 'expired' | 'missing'; sender_nickname: string | null; sender_country: string | null; body: string | null;
  photo_path: string | null; stamp: number | null; sign: string | null; cat_kind: Category | null; created_at: string | null;
  mine: boolean; claimed_by_me: boolean; thread_id: string | null;
};

/** One invite per draft (`clientId`): a second call for the same draft returns the same link. */
export async function createInvite(uid: string, clientId: string, input: { body: string | null; stamp: number; sign: string; kind: Category }, photo: Blob | null) {
  let path: string | null = null;
  if (photo) {
    path = `${uid}/${crypto.randomUUID()}.jpg`;
    must(await supabase.storage.from('invites').upload(path, photo, { contentType: 'image/jpeg', upsert: false }));
  }
  const { data, error } = await supabase.rpc('create_invite', { p_client_id: clientId, p_body: input.body, p_photo_path: path, p_stamp: input.stamp, p_sign: input.sign, p_kind: input.kind });
  const row = Array.isArray(data) ? data[0] : data;
  if (error || !row) { if (path) await supabase.storage.from('invites').remove([path]); throw error || new Error('Could not make the link.'); }
  // the same draft sent before: its first photo is the one kept
  if (path && row.photo_path && row.photo_path !== path) await supabase.storage.from('invites').remove([path]);
  return row as { id: string; token: string; expires_at: string; photo_path: string | null };
}

/** Anyone with the link can read it (no sign-in needed). */
export async function readInvite(token: string): Promise<InviteRead> {
  const data = must(await supabase.rpc('read_invite', { p_token: token }));
  return (Array.isArray(data) ? data[0] : data) as InviteRead;
}

/** Writing back to an invite: the thread with the letter in it (made once; the same one again after that). */
export async function claimInvite(token: string): Promise<string> {
  return must(await supabase.rpc('claim_invite', { p_token: token })) as string;
}

export async function myInvites(uid: string): Promise<Invite[]> {
  return must(await supabase.from('letter_invites').select('id, token, body, photo_path, stamp, sign, cat_kind, created_at, expires_at, opened_at, revoked_at, claimed_at, thread_id')
    .eq('sender_id', uid).order('created_at', { ascending: false }).limit(50)) as any || [];
}

export async function revokeInvite(inv: { id: string; photo_path: string | null }) {
  must(await supabase.rpc('revoke_invite', { p_id: inv.id }));
  if (inv.photo_path) await supabase.storage.from('invites').remove([inv.photo_path]);
}

// ---------------------------------------------------------------- explore (public feed)
// Served only by the explore_feed() function: no letter/thread/recipient ids ever reach the client,
// and the recipient is named only if they opted in (profiles.show_as_recipient).

export type FeedItem = {
  kind: 'moment' | 'letter'; id: string; bucket: 'moments' | 'posts'; photo_path: string; message: string | null; cat_name: string | null; created_at: string;
  author_id: string; author_nickname: string; author_country: string; recipient_nickname: string | null; recipient_country: string | null;
  like_count: number; week_likes: number; liked_by_me: boolean;
};
export type FeedSort = 'recent' | 'popular' | 'ranking';

/** true when the Explore migration hasn't been applied yet (function missing). */
export const isMissingFeature = (e: any) => e?.code === 'PGRST202' || /Could not find the function/i.test(String(e?.message || ''));

export async function exploreFeed(sort: FeedSort, limit = 50, mine = false): Promise<FeedItem[]> {
  return must(await supabase.rpc('explore_feed', { p_sort: sort, p_limit: limit, p_mine: mine })) || [];
}

export const feedPhotoUrl = (it: { bucket: string; photo_path: string }) => supabase.storage.from(it.bucket).getPublicUrl(it.photo_path).data.publicUrl;

/** Share one of my letters to Explore: a public photo COPY + the letter text (copied server-side). */
export async function publishLetter(uid: string, letterId: string, photo: Blob) {
  const path = `${uid}/${crypto.randomUUID()}.jpg`;
  must(await supabase.storage.from('posts').upload(path, photo, { contentType: 'image/jpeg', upsert: false }));
  const { data, error } = await supabase.rpc('publish_letter', { p_letter: letterId, p_photo_path: path });
  if (error) { await supabase.storage.from('posts').remove([path]); throw error; }
  return data as string;
}

export async function unpublishPost(post: { id: string; photo_path: string }) {
  must(await supabase.from('letter_posts').delete().eq('id', post.id));
  await supabase.storage.from('posts').remove([post.photo_path]);
}

export async function setPostLike(postId: string, uid: string, on: boolean) {
  if (on) {
    const { error } = await supabase.from('post_likes').insert({ post_id: postId, user_id: uid });
    if (error && error.code !== '23505') throw error;
  } else {
    must(await supabase.from('post_likes').delete().eq('post_id', postId).eq('user_id', uid));
  }
}

/** Recipient-name consent (Explore migration). null when the column doesn't exist yet — never blocks sign-up. */
export async function getShowAsRecipient(uid: string): Promise<boolean | null> {
  const { data, error } = await supabase.from('profiles').select('show_as_recipient').eq('id', uid).maybeSingle();
  return error || !data ? null : !!(data as any).show_as_recipient;
}

export async function setShowAsRecipient(uid: string, on: boolean) {
  must(await supabase.from('profiles').update({ show_as_recipient: on }).eq('id', uid));
}

// ---------------------------------------------------------------- pal invites (a personal link: "be my cat pal")
// supabase/fix-2026-10-24-pal-invites.sql. Sharing the link connects nobody; accepting does (once), and the two get a
// thread (no letters yet) — in each other's CatPals — as soon as both have a profile.

export type PalInviteRead = { status: 'ok' | 'mine' | 'missing'; inviter_id: string | null; ready: boolean; nickname: string | null; country: string | null; photo_path: string | null; linked: boolean };

export async function myPalInvite(): Promise<string> {
  return must(await supabase.rpc('my_pal_invite')) as string;
}
export async function readPalInvite(token: string): Promise<PalInviteRead> {
  const data = must(await supabase.rpc('read_pal_invite', { p_token: token }));
  return (Array.isArray(data) ? data[0] : data) as PalInviteRead;
}
/** the thread made with them, if both have a profile already (else null: it's made later, by linkMyPals) */
export async function acceptPalInvite(token: string): Promise<string | null> {
  return (must(await supabase.rpc('accept_pal_invite', { p_token: token })) as string | null) || null;
}
export async function linkMyPals(): Promise<number> {
  return (must(await supabase.rpc('link_my_pals')) as number) || 0;
}
/** the threads that are cat pal links (so an empty one still shows in CatPals) */
export async function myPalThreads(): Promise<string[]> {
  const rows = must(await supabase.from('pal_links').select('thread_id').not('thread_id', 'is', null)) || [];
  return (rows as any[]).map((r) => r.thread_id);
}

// ---------------------------------------------------------------- who's here right now (the Map's red dots)

/** Who has CatPal open right now — Realtime presence, nothing stored: you're in it while signed in and the app is in
 *  front (it leaves when the tab is hidden or closed); signed out, you only see others. `onChange` gets their ids. */
export function watchOnline(uid: string | null, onChange: (ids: string[]) => void) {
  const ch = supabase.channel('cp-online', { config: { presence: { key: uid || '' } } });
  const here = () => { if (uid && document.visibilityState === 'visible') ch.track({ at: Date.now() }); else if (uid) ch.untrack(); };
  ch.on('presence', { event: 'sync' }, () => onChange(Object.keys(ch.presenceState()).filter(Boolean)));
  ch.subscribe((status) => { if (status === 'SUBSCRIBED') here(); });
  if (uid) document.addEventListener('visibilitychange', here);
  // (left for good before the next one joins: the same topic would otherwise come back as this channel, still leaving)
  return async () => { document.removeEventListener('visibilitychange', here); await supabase.removeChannel(ch); };
}

// ---------------------------------------------------------------- my cat's passport photo

/** The passport's photo, when one has been picked: a file of my own in the moments bucket (moments/<me>/profile-…jpg —
 *  the newest; there's no profile column for it). '' when none (the passport shows the first photo I saved instead). */
export async function myProfilePhoto(uid: string): Promise<string> {
  const { data, error } = await supabase.storage.from('moments').list(uid, { search: 'profile-', limit: 20 });
  if (error) throw error;
  const f = (data || []).filter((x) => x.name.startsWith('profile-')).sort((a, b) => (a.name < b.name ? 1 : -1))[0];
  return f ? momentPhotoUrl(uid + '/' + f.name) : '';
}

/** A new passport photo: uploaded, then the old ones removed. Returns its URL. */
export async function saveProfilePhoto(uid: string, photo: Blob): Promise<string> {
  const name = `profile-${Date.now()}.jpg`;
  must(await supabase.storage.from('moments').upload(uid + '/' + name, photo, { contentType: 'image/jpeg', upsert: false }));
  const { data } = await supabase.storage.from('moments').list(uid, { search: 'profile-', limit: 50 });
  const old = (data || []).filter((x) => x.name.startsWith('profile-') && x.name !== name).map((x) => uid + '/' + x.name);
  if (old.length) await supabase.storage.from('moments').remove(old);
  return momentPhotoUrl(uid + '/' + name);
}
