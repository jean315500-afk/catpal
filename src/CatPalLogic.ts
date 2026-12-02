// App state and behaviour (DCLogic port of the prototype), now backed by Supabase:
// anonymous users with a nickname + country share cat moments, like them, and
// write private Cat Letters. renderVals() returns the flat object every screen
// component renders from. Nothing here is simulated: no seeded pals, letters,
// replies or like counts.
import React from 'react';
import { DCLogic } from './dc/DCLogic';
import { I18N } from './i18n';
import { COMMUNITY_STRINGS } from './community/strings';
import { supabaseConfigured, AUTH_LINK_TYPE } from './community/supabase';
import * as api from './community/api';
import type { FeedItem, Letter, MomentCard, Profile, Thread } from './community/api';
import { nextRenewal, PLAN, PLUS_SAMPLE, readPlan, TRAITS, writePlan, type Plan } from "./community/plan";
import { COUNTRY_COORDS, countryName, countryOptions, detectCountry, distanceKm, travelMs, flagOf, globePoint, guessCountry, POSTMARK_COUNTRIES, ALL_POSTMARKS, postmarkFiles, postmarkOf, stampOf } from './community/countries';
import { dataUrlToBlob, toUploadJpeg } from './community/image';
import { disableReplyNotifications, enableReplyNotifications, REPLY_NOTIFY_OFFERED, replyNotifyState, syncReplyNotifications } from './community/notify';
import { fmtDate, fmtListTime } from './community/dates';
import { initialLang, saveLang } from './community/lang';
import { kakaoConfigured, loadKakao, shareKakao } from './community/kakao';
import type { CatStampInput } from './solana/catStamp';
import { unsplashCrop } from './onboarding/config';

for (const l in COMMUNITY_STRINGS) I18N[l] = { ...(I18N[l] || {}), ...COMMUNITY_STRINGS[l] };

const STAMPS = [1, 2, 3, 4, 5, 6, 7, 8].map((i) => "./assets/stamp-" + i + ".png");
const pad = (n) => String(n).padStart(2, "0");
/** the app's languages (id, name, locale) */
const LANG_LIST = [["en", "English", "en-US"], ["ko", "한국어", "ko-KR"], ["ja", "日本語", "ja-JP"], ["zh", "中文", "zh-CN"], ["es", "Español", "es-ES"], ["fr", "Français", "fr-FR"], ["de", "Deutsch", "de-DE"], ["pt", "Português", "pt-BR"], ["th", "ไทย", "th-TH"], ["id", "Bahasa Indonesia", "id-ID"]];
/** where it opens: the language picked before (on the landing page or here), else the browser's (Korean or English) */
const APP_LANG = initialLang(LANG_LIST.map((x) => x[0]));
try { document.documentElement.lang = APP_LANG; } catch { /* no document */ }
/** a Korean particle after a name: the first form after a final consonant ("구름이"), the second after a vowel ("보리가");
 *  으로/로 takes 로 after ㄹ too. A name not in Hangul (Léa, Tom) goes by its last letter: a vowel or not. */
const josa = (w: string, a: string, b: string) => {
  const c = w.trim().slice(-1), code = c.charCodeAt(0);
  if (code >= 0xac00 && code <= 0xd7a3) { const f = (code - 0xac00) % 28; return f === 0 || (a === "으로" && f === 8) ? b : a; }
  return /[aeiouy]$/i.test(c) ? b : a;
};
const optCache: Record<string, { cc: string; label: string }[]> = {};

// ---- the letter from Home: its draft (kept across reloads), the cat's name
const CP_KEYS = ["cpSealing", "cpS1Title", "cpS1Sub", "cpAddPhoto", "cpPhotoSlot", "cpChangePhoto", "cpMsgPh", "cpMsgPhShort", "cpAddYourPhoto", "cpPhotoFirst", "cpPhotoFirstSub", "cpContinue", "cpS2Title", "cpS2Sub", "cpCatName", "cpCatNamePh", "cpFrom", "cpPickCountry", "cpSearchCountry",
  "cpS3Title", "cpS3Sub", "cpSend", "cdEdit", "cpSending", "cpDear", "cpWaitTitle", "cpWaitSub", "cpTryAgain", "cpBackHome", "cpBack",
  "cpFirstTitle", "cpToDone", "cpPhotoShort", "cpCatIntro", "cpCatIntroPh", "cpTypeSoundOn", "cpTypeSoundOff", "cpUnroll", "cpRollUp", "cpCloseTheirs", "cpBackToMine", "cpS2MetTitle", "cpS2MetSub", "cpPenName", "cpPenNamePh", "cpInviting",
  "ivReadyTitle", "ivReadySub", "ivShare", "ivCopy", "ivCopied", "ivDone", "ivCancel", "ivNotYet", "ivOpened", "ivPublicNote"];
const DRAFT = "cp-letter-draft", CAT_NAME = "cp-cat-name", NICK_IS_CAT = "cp-nick-is-cat", CAT_INTRO = "cp-cat-intro", CAT_TRAITS = "cp-cat-traits";
const readTraits = (): string[] => { try { const t = JSON.parse(localStorage.getItem(CAT_TRAITS) || "[]"); return Array.isArray(t) ? t.filter((x) => TRAITS.includes(x)) : []; } catch { return []; } };
/** my cat's short intro: the profile's (once its column is there), else the one kept on this device */
const myIntro = (me: Profile | null) => { if (me && me.intro != null) return me.intro; try { return localStorage.getItem(CAT_INTRO) || ""; } catch { return ""; } };
/** a reply being written to a letter that came by a link (kept, with the link's token, until it's sent) */
const INV_DRAFT = "cp-invite-reply";
/** "?letter=<token>": a letter sent to you by link (read it without signing in; writing back signs you in) */
const INVITE_TOKEN = (() => { try { const t = new URLSearchParams(location.search).get("letter"); return t && /^[0-9a-f]{64}$/.test(t) ? t : null; } catch { return null; } })();
const dropInviteParam = () => { try { const u = new URL(location.href); if (u.searchParams.has("letter")) { u.searchParams.delete("letter"); history.replaceState(history.state, "", u.pathname + u.search + u.hash); } } catch { /* leave the address */ } };
/** a friend's "be my cat pal" link (?pal=…, kept by main.tsx through a first visit's story), and the way in from the
 *  landing story's Start (?start=home) — where the "start with a friend?" step comes first */
const PAL_KEY = "cp-pal-token";
// the friend whose link I accepted, till our first letter: who they are, so a new letter goes to them from the start
// (and they're in "To" even before our thread exists — it's made with my first letter)
const PAL_PENDING = "cp-pal-pending";
// (testing) the email given for reply alerts, on this device — not asked again once given
const NOTIFY_EMAIL = "cp-notify-email";
/** (CatPal Plus is "coming soon": no one is on it, whatever a device kept from the test-only prototype) */
const FREE_PLAN: Plan = { plus: false, kind: "annual", since: new Date().toISOString(), renews: false, birds: 0 };
/** (master controls, testing) Plus's features turned on on this device — only ever for an account the server says is a tester */
const MASTER_PLUS = "cp-master-plus";
const readMasterPlus = () => { try { return localStorage.getItem(MASTER_PLUS) === "1"; } catch (_) { return false; } };
const writeMasterPlus = (on: boolean) => { try { if (on) localStorage.setItem(MASTER_PLUS, "1"); else localStorage.removeItem(MASTER_PLUS); } catch (_) { /* this visit only */ } };
// Test letters sent by mistake to strangers on the live site (to tunalover, Xinyan and hahaa), kept out of view here
// till they're deleted from the database (see the SQL given for it). Only hides them in this app; the rows are still there.
const HIDDEN_THREADS = new Set(["56166ea3-82d4-47b6-97d6-751c4b161621", "fcdc0553-9785-42d0-b2de-7bd7c0c7d47c", "2d512092-3b1e-4c8d-88f3-6288576ebf4e"]);
// People kept out of this app altogether (asked for, even in testing): not picked for a random letter, and their letters,
// moments and posts not shown. Xinyan (US).
const HIDDEN_PEOPLE = new Set(["0e377fef-d003-4871-aa91-0700b733b2a8"]);
const shownThread = (t: { id: string; starter_id: string; owner_id: string }) => !HIDDEN_THREADS.has(t.id) && !HIDDEN_PEOPLE.has(t.starter_id) && !HIDDEN_PEOPLE.has(t.owner_id);
/** where someone's from: the country they chose as their origin (the postmark and stamp their letters carry), else
 *  where they are. Where they are (`country`) stays the map's: routes, distances, how long a letter takes. */
const originOf = (p: { country?: string; origin_country?: string | null } | null | undefined) => (p && (p.origin_country || p.country)) || "";
const shownBy = <T extends { user_id?: string; author_id?: string }>(l: T[]) => (l || []).filter((x) => !HIDDEN_PEOPLE.has(x.user_id || "") && !HIDDEN_PEOPLE.has(x.author_id || ""));
const readNotifyEmail = () => { try { return localStorage.getItem(NOTIFY_EMAIL) || ""; } catch { return ""; } };
type PendingPal = { id: string; name: string; cc: string; photo: string };
const readPending = (): PendingPal | null => { try { return JSON.parse(localStorage.getItem(PAL_PENDING) || "null"); } catch { return null; } };
const dropPending = () => { try { localStorage.removeItem(PAL_PENDING); } catch { /* fine */ } };
/** a letter of mine has gone from here: Home opens straight on the mailbox, without the first-letter page showing first */
const HAS_MAIL = "cp-has-mail";
const readHasMail = () => { try { return !!localStorage.getItem(HAS_MAIL); } catch { return false; } };
const palToken = () => { try { return localStorage.getItem(PAL_KEY); } catch { return null; } };
const dropPal = () => { try { localStorage.removeItem(PAL_KEY); const u = new URL(location.href); if (u.searchParams.has("pal")) { u.searchParams.delete("pal"); history.replaceState(history.state, "", u.pathname + u.search + u.hash); } } catch { /* fine */ } };
const FROM_STORY = (() => { try { return new URLSearchParams(location.search).get("start") === "home"; } catch { return false; } })();
/** the landing story played to its end: on to Home (a letter left open stays saved, for next time) */
const FROM_STORY_END = (() => { try { return new URLSearchParams(location.search).get("start") === "app"; } catch { return false; } })();
/** the landing's "Send your first letter": straight on to the letter paper */
const FROM_LETTER = (() => { try { return new URLSearchParams(location.search).get("start") === "letter"; } catch { return false; } })();
// (testing, face to face) "?quick=1": letters land at once on this device — kept for the tab (through the story and
// links), carried on the invite link so the friend's side does the same; "?quick=0" ends it. Nothing changes in the database.
// On the dev server it's on unless "?quick=0" (testing face to face, letters shouldn't wait); the live site, only by asking.
const QUICK = (() => { try { const q = new URLSearchParams(location.search).get("quick"); if (q === "1" || q === "0") sessionStorage.setItem("cp-quick", q); const k = sessionStorage.getItem("cp-quick"); return k === "1" || (!!import.meta.env.DEV && k !== "0"); } catch { return false; } })();
const palUrl = (token: string) => { const q = "/?pal=" + token + (QUICK ? "&quick=1" : ""); try { return location.origin + q; } catch { return q; } };
const inviteUrl = (token: string) => { try { return location.origin + "/?letter=" + token; } catch { return "/?letter=" + token; } };
const newId = () => (typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : "10000000-1000-4000-8000-100000000000".replace(/[018]/g, (c: any) => (c ^ (Math.random() * 16) >> (c / 4)).toString(16)));
/** whether a letter is in progress (something on it), known without re-reading the stored photo on every render */
let draftStarted: boolean | null = null;
/** the Map's view (World / My CatPals), as last picked on this device */
const MAP_VIEW = "cp-map-view";
const mapView = () => { try { const v = localStorage.getItem(MAP_VIEW); return v === "mine" || v === "world" ? v : ""; } catch (_) { return ""; } };
const saveMapView = (v: string) => { try { localStorage.setItem(MAP_VIEW, v); } catch (_) { /* private mode */ } };
/** the Map's example cat lovers (only on this device, never in the database, labelled "Example" wherever they show):
 *  a cat's name, its country, a photo (the app's own sample cats, and the landing's) — and the example deliveries
 *  between them (a few birds always about, landing on their profiles): no one's letter */
const EXAMPLE_PROFILES: [string, string, string][] = [
  ["FR", "Pom", "./assets/cats/cat-2.jpg"], ["JP", "Tora", "./assets/cats/cat-3.jpg"], ["US", "Biscuit", "./assets/cats/cat-4.jpg"],
  ["BR", "Feijão", "./assets/cats/cat-6.jpg"], ["AU", "Pip", "./assets/cats/cat-5.jpg"], ["TH", "Mali", unsplashCrop("photo-1764708844823-00d2188dafd8", 120, 120)],
  ["IT", "Luna", unsplashCrop("photo-1574158622682-e40e69881006", 120, 120)], ["CA", "Maple", unsplashCrop("photo-1533738363-b7f9aef128ce", 120, 120)],
  ["DE", "Fritz", unsplashCrop("photo-1592194996308-7b43878e84a6", 120, 120)], ["GB", "Earl", unsplashCrop("photo-1514888286974-6c03e2ca1dba", 120, 120)],
  ["MX", "Churro", "./assets/cats/cat-1.jpg"],
];
/** the example cat lovers shown as here right now (the red dot): examples too, like everything about them */
const EXAMPLE_ACTIVE = ["FR", "JP", "AU"];
const EXAMPLE_WAYS: [string, string][] = [["FR", "JP"], ["US", "BR"], ["AU", "TH"], ["IT", "CA"], ["DE", "MX"], ["GB", "AU"], ["JP", "US"], ["TH", "FR"], ["CA", "GB"], ["BR", "DE"], ["MX", "IT"]];
/** the delivery card's "To" spins through these while a cat pal is being found (then stops on theirs) */
const SPIN_CC = ["JP", "FR", "US", "GB", "IT", "AU", "CA", "TW", "TH", "SG", "ID", "BR", "DE", "ES", "MX", "IN", "NZ", "NL", "SE", "PH", "VN", "KR", "TR", "AR"];
/** "?mapSample=1": the Map as it looks once letters go back and forth — sample pals, labelled as a sample */
/** the letters whose flight the Map has already played (each plays once, then rests where it landed) */
const FLOWN = "cp-map-flown";
const flown = (): string[] => { try { return JSON.parse(localStorage.getItem(FLOWN) || "[]"); } catch { return []; } };
const markFlown = (id: string) => { try { localStorage.setItem(FLOWN, JSON.stringify([...flown().filter((x) => x !== id), id].slice(-20))); } catch { /* private mode */ } };
const MB_SAMPLE = typeof location !== "undefined" && new URLSearchParams(location.search).has("mbSample");
/** "Open your letter" from an email: ?open=<letter id> — that letter, once signed in (kept through the sign-in link) */
const OPEN_LETTER = (() => { try { const v = new URLSearchParams(location.search).get("open") || ""; return /^[0-9a-f-]{36}$/.test(v) ? v : ""; } catch { return ""; } })();
const dropOpenParam = () => { try { const u = new URL(location.href); if (u.searchParams.has("open")) { u.searchParams.delete("open"); history.replaceState(history.state, "", u.pathname + u.search + u.hash); } } catch { /* fine */ } };
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const MAP_SAMPLE = typeof location !== "undefined" && new URLSearchParams(location.search).has("mapSample");
/** "?arrSample=1": the Arrived page after a first reply to France (stamp, postcard to share) — a sample, labelled as such */
const ARR_SAMPLE = typeof location !== "undefined" && new URLSearchParams(location.search).has("arrSample");
/** "?replySample=1": a reply to a sample letter (Léa's, from Paris), already written — its photo and its words on —
 *  to send as if for real: the globe, then the Arrived page (nothing is sent; said so) */
const REPLY_SAMPLE = typeof location !== "undefined" && new URLSearchParams(location.search).has("replySample");
/** "?arriveSample=1": the Mailbox's sample, with one more sample letter flying in that lands ~30 s after the page opens */
const ARRIVE_SAMPLE = typeof location !== "undefined" && new URLSearchParams(location.search).has("arriveSample");
/** when it lands: "?arriveSample=3h" (or 90m, 45s; a bare number is seconds) after the page opens — 30 s by default */
const ARRIVE_FROM = Date.now(), ARRIVE_AT = ARRIVE_FROM + (() => {
  if (PLUS_SAMPLE) return 4000;   // (as a Plus member sees it: letters land at once — this one a few seconds in)
  const m = (typeof location !== "undefined" && new URLSearchParams(location.search).get("arriveSample") || "").match(/^(\d+(?:\.\d+)?)\s*([smh]?)$/i);
  return m ? Number(m[1]) * ({ h: 3600e3, m: 60e3 }[m[2].toLowerCase()] || 1000) : 30e3;
})();
/** (?arriveSample=1) the sample letter on its way: Alex in Canada (the app's own cat photo; said to be a sample) */
const ARRIVE_LETTER = { name: "Alex", cc: "CA", photo: "./assets/cats/cat-4.jpg" };
/** "?ppSample=1" (or the Map's / Mailbox's sample): the Passport with sample stamps, labelled as a sample */
const PP_SAMPLE = typeof location !== "undefined" && ["ppSample", "mapSample", "mbSample"].some((k) => new URLSearchParams(location.search).has(k));
/** the sample pals: country, name, their cat, photo, letters you sent them, letters they sent you */
const SAMPLE_PALS: [string, string, string, number, number, number][] = [
  ["FR", "Léa", "Mochi", 1, 2, 2], ["JP", "Yuki", "Tora", 2, 0, 2], ["US", "Tom", "Biscuit", 3, 0, 1],
  ["AU", "Ava", "Pip", 4, 1, 1], ["TW", "Mei", "Doudou", 5, 1, 0], ["BR", "Rafa", "Feijão", 6, 1, 0],
];
const started = (d: any) => !!d && (!!d.photo || !!(d.text || "").trim());
function readDraft(): any {
  let d = null;
  try { d = JSON.parse(localStorage.getItem(DRAFT) || "null"); } catch (_) { d = null; }
  d = d && typeof d === "object" && d.step ? d : null;
  draftStarted = started(d); return d;
}
const hasDraft = () => (draftStarted === null ? started(readDraft()) : draftStarted);
function writeDraft(c: any) {
  if (c && c.reply && c.reply.invite) { saveJSON(INV_DRAFT, c); return; }   // a reply to a letter by link: kept on its own
  if (c && (c.reply || c.invite)) return;   // a reply is written there and then; a letter gone as a link is no longer a draft
  const { busy, err, ...keep } = c || {};
  draftStarted = started(keep);
  try { localStorage.setItem(DRAFT, JSON.stringify(keep)); }
  catch (_) { try { localStorage.setItem(DRAFT, JSON.stringify({ ...keep, photo: "" })); } catch (__) { /* storage off: it lives only in memory */ } }
}
function clearDraft() { draftStarted = false; try { localStorage.removeItem(DRAFT); } catch (_) {} }
/** kept as JSON (without the busy / error bits), the photo dropped if it doesn't fit */
function saveJSON(key: string, c: any) {
  const { busy, err, ...keep } = c || {};
  try { localStorage.setItem(key, JSON.stringify(keep)); } catch (_) { try { localStorage.setItem(key, JSON.stringify({ ...keep, photo: "" })); } catch (__) { /* storage off */ } }
}
const readJSON = (key: string) => { try { return JSON.parse(localStorage.getItem(key) || "null"); } catch (_) { return null; } };
/** what we know of your cat: its name as last used, else the name on your latest moment, else your profile's name */
function catInfo(me: Profile | null, mine: MomentCard[]) {
  let saved = ""; try { saved = localStorage.getItem(CAT_NAME) || ""; } catch (_) {}
  return { name: saved || (mine.find((m) => m.cat_name)?.cat_name ?? "") || (me ? me.nickname : "") };
}

export default class CatPalLogic extends DCLogic {
  state: Record<string, any> = {
    // the app opens on Home (the red envelope) — with or without "?start=home" from the landing page's Start button;
    // a first letter makes the profile as it's sent, so the old intro (nickname + country first) isn't needed up front
    screen: "home", prev: "home", lang: APP_LANG, langOpen: false, sheet: null, camErr: false, introStep: 0,
    // auth
    plan: FREE_PLAN, plusOpen: false, myTraits: readTraits(), fastTrip: false,
    authReady: false, me: null, onbNick: "", onbCountry: guessCountry(), onbBusy: false, onbErr: "",
    // feed
    feed: [], feedState: "idle", feedErr: "", top: [], likeFx: null, todayIdx: 0, openFx: null, mapMoments: [], worldPals: [], cmSel: null, viewMoment: null, todayMode: false, pal: null, exTab: "latest", exSort: "top", exItems: { top: [], recent: [], ranking: [] }, exState: "idle", exCc: null, myPosts: [], draftPublic: false,
    // share
    photoFor: null, shareCat: "my_cat", shareCaption: "", shareCatName: "", shareCountry: "", sharePhoto: null, shareBusy: false, shareErr: "", sharedFx: false,
    // letters
    threads: [], letters: [], urls: {}, mailReady: false, threadId: null, pendingMoment: null,
    draft: "", draftPhoto: null, stamp: 0, sending: false, sendErr: "", mbTab: "received",
    // delivery animation after a first letter
    dest: null, mapDone: false, sendCount: 0, isNewPal: false, firstTrip: false, homeAsk: null, reading: null, replyReward: null, ppCountry: null,
    // passport
    ppTab: "stamps", mine: [],
    // master controls (testing): the panel (held Passport), whether this account is a tester, my test stamps
    master: null, tester: false, testStamps: [],
    // the letter being written from Home (photo + hello → your cat → preview → off it goes); see openCompose
    cmp: null,
    // no one to send to yet (the Map's globe waits with "Invite a friend" / "Save for later")
    noPal: false,
    // my letters sent as links (Sent: "link shared" / "opened" until a friend writes back), and a letter sent to me by link
    invites: [], inv: INVITE_TOKEN ? { token: INVITE_TOKEN, phase: "loading", d: null } : null,
    // cat pal links: the step after the story ("start with a friend?"), a friend's link to accept, and my links' threads
    palShare: null, palInv: null, palThreads: [],
    // notifications on this device (Arrived, Settings): on only once really registered here (and with the server)
    notify: replyNotifyState(), notifyBusy: false,
    // (testing) "we'll email you when they write back": the address being typed, saved, or put off for this letter
    em: { value: "", busy: false, err: "", saved: readNotifyEmail(), skipped: -1 },
    // the account (email sign-in), its settings (letter emails, matching), the operator & donation link, a letter
    // waiting for a CatPal, who I've blocked; the account sheet (sign up / sign in / settings) when open
    cfg: null as api.AppConfig | null, account: null as api.Account | null, settings: null as api.Settings | null,
    waiting: null as api.WaitingLetter | null, waitingPal: false, blocks: [] as string[], acct: null as any, openErr: "",
    online: [] as string[], onlineKey: "", inbound: [] as { l: Letter; at: number }[],
  };
  timers = [];
  I18N = I18N;

  componentDidMount() {
    // a letter was being written when the page was left: back to it, as it was
    const draft = readDraft();
    if (INVITE_TOKEN) this.setState({ screen: "invite" });
    else if (ARR_SAMPLE) this.setState({ screen: "arrived" });
    else if (ARRIVE_SAMPLE) this.setState({ screen: "home" });
    else if (REPLY_SAMPLE) this.sampleWriteBack({ name: "Léa", cc: "FR", photo: "./assets/cats/cat-1.jpg", dateLong: "",
      body: this.tx("rsSaid") }, { text: this.tx("rsText"), photo: "./assets/cats/cat-3.jpg", catName: this.tx("rsCat") });
    // a friend's link (once the story, if any, is done): who invited you, and "Accept"
    else if (palToken()) this.setState({ screen: "palAccept", palInv: { token: palToken(), phase: "loading", d: null } });
    // just in from the story's Start: "start with a friend?" first (once there), then Home as before
    else if (FROM_STORY && !(draft && draft.open)) { this.setState({ screen: "palStart", palShare: { phase: "idle" } }); loadKakao(); try { const u = new URL(location.href); u.searchParams.delete("start"); history.replaceState(history.state, "", u.pathname + u.search + u.hash); } catch { /* leave the address */ } }
    else if (FROM_LETTER && !(draft && draft.open)) { this.openCompose(); try { const u = new URL(location.href); u.searchParams.delete("start"); history.replaceState(history.state, "", u.pathname + u.search + u.hash); } catch { /* fine */ } }
    else if (draft && draft.open && !FROM_STORY_END && (!this.state.screen || this.state.screen === "home")) { this.setState({ screen: "compose", cmp: { ...draft, busy: false, err: "" } }); this.pushLetterStep(); }
    // the browser's back button steps back through the letter (and out of it to Home)
    this.onPop = () => {
      if (this.state.screen !== "compose") return;
      const c = this.state.cmp;
      if (c && !c.busy && c.step > 1) { this.cmpBack(); this.pushLetterStep(); } else if (!c || !c.busy) this.cmpClose(); else this.pushLetterStep();
    };
    addEventListener("popstate", this.onPop);
    this.boot();
    // Mail refresh: every 5 s while a thread is open, otherwise every 20 s (only when the tab is visible).
    this.poll = setInterval(() => {
      if (!this.state.me || document.visibilityState !== "visible") return;
      const every = QUICK || this.state.tester ? 4000 : this.cur === "letters" ? 5000 : 20000;   // (letters landing at once: looked for every few seconds)
      if (Date.now() - (this.lastMail || 0) >= every) this.refreshMail();
    }, 2500);
    this.syncCam();
    this.syncOnline();
    // signed in elsewhere (a sign-in link opened here) or the email confirmed: everything again, as that account
    this.authSub = api.onAuthChange((ev, uid) => {
      if (ev === "SIGNED_IN" && uid && uid !== this.state.me?.id && uid !== this.state.account?.id) this.boot();
      else if (ev === "USER_UPDATED" || ev === "SIGNED_IN") this.loadAccount();
      else if (ev === "SIGNED_OUT") this.setState({ me: null, account: null, settings: null, waiting: null, letters: [], threads: [], inbound: [] });
    });
    this.loadCfg();
    this.touchT = setInterval(() => { if (this.state.me && document.visibilityState === "visible") { api.touchMe().then(() => this.loadWaiting()).catch(() => {}); } }, 60e3);
    // (?arriveSample=1) the sample letter's clock: a tick a second till it has landed
    if (ARRIVE_SAMPLE) { const t = setInterval(() => { this.setState({ arriveTick: Date.now() }); if (Date.now() > ARRIVE_AT + 5000) clearInterval(t); }, 1000); this.timers.push(t); }
  }
  /** who's here right now (the Map's red dots): watched from the start — signed in, you're in it too (as you change) */
  onlineFor?: string; offOnline?: () => Promise<void>; onlineP?: Promise<void>;
  syncOnline() {
    if (!supabaseConfigured || !this.state.authReady) return;
    const uid = this.state.me ? this.state.me.id : "";
    if (this.onlineFor === uid) return;
    this.onlineFor = uid;
    // the old channel fully left first (signed in or out meanwhile: the one for who it is now joins after)
    const prev = this.offOnline; this.offOnline = undefined;
    this.onlineP = (this.onlineP || Promise.resolve()).then(() => prev?.()).catch(() => {}).then(() => {
      if (this.onlineFor !== uid || this.offOnline) return;
      this.offOnline = api.watchOnline(uid || null, (ids) => { const k = ids.slice().sort().join(","); if (k !== this.state.onlineKey) this.setState({ online: ids, onlineKey: k }); });
    });
  }
  componentDidUpdate() {
    this.syncOnline();
    // (the Arrived page, the letter's receipt, stays until you go on from it: to the Mailbox's Sent tab, or home)
    this.syncCam();
    const el = this.threadRef && this.threadRef.current;
    const n = this.state.letters.length + ":" + this.state.threadId;
    if (el && this.scrolledFor !== n) { this.scrolledFor = n; el.scrollTop = el.scrollHeight; }
  }
  componentWillUnmount() { this.authSub?.unsubscribe?.(); clearInterval(this.touchT); removeEventListener("popstate", this.onPop); clearInterval(this.palSpin); this.stopCam(); clearTimeout(this.arrT); clearInterval(this.poll); this.timers.forEach(clearTimeout); this.offOnline?.(); clearTimeout(this.landT); }

  // ---------------------------------------------------------------- camera / photos (from the prototype)
  stopCam() { if (this.stream) { this.stream.getTracks().forEach((t) => t.stop()); this.stream = null; } }
  syncCam() {
    if (this.cur !== "camera") { this.stopCam(); return; }
    const v = this.videoRef && this.videoRef.current;
    if (this.stream) { if (v && v.srcObject !== this.stream) { v.muted = true; v.srcObject = this.stream; v.play && v.play().catch(() => {}); } return; }
    if (this.camStarting || this.state.camErr) return;
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) { this.setState({ camErr: true }); return; }
    this.camStarting = true;
    navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" }, audio: false }).then((s) => {
      this.camStarting = false; this.stream = s;
      if (this.cur !== "camera") { this.stopCam(); return; }
      const vv = this.videoRef.current; if (vv) { vv.muted = true; vv.srcObject = s; vv.play && vv.play().catch(() => {}); }
    }).catch(() => { this.camStarting = false; this.setState({ camErr: true }); });
  }
  /** A photo was picked (album) or captured (camera). Blob URLs, since data: URLs break inline background:url(). */
  afterPhoto(blob: Blob | null) {
    if (this.state.photoFor === "compose") { this.go("compose", { sheet: null }); if (blob) this.cmpPhoto(blob); return; }
    if (!blob) { this.go(this.state.photoFor === "letter" ? "letters" : "share", { sheet: null }); return; }
    const url = URL.createObjectURL(blob);
    if (this.state.photoFor === "letter") {
      this.draftBlob = blob;
      this.setState({ draftPhoto: url, sheet: null, screen: "letters", sendErr: "" });
    } else {
      this.shareBlob = blob;
      this.setState({ sharePhoto: url, sheet: null, screen: "share", shareErr: "" });
    }
  }
  snap() {
    const v = this.videoRef && this.videoRef.current;
    if (this.stream && v && v.videoWidth) {
      const c = document.createElement("canvas"); c.width = v.videoWidth; c.height = v.videoHeight;
      c.getContext("2d").drawImage(v, 0, 0); this.stopCam(); this.afterPhoto(dataUrlToBlob(c.toDataURL("image/jpeg", .9)));
    } else this.afterPhoto(null);
  }
  go(screen, extra?) { this.setState((p) => ({ screen, prev: this.cur, langOpen: false, ...(extra || {}) })); }

  // ---------------------------------------------------------------- auth
  async boot() {
    if (!supabaseConfigured) { this.setState({ authReady: true, onbErr: "CatPal is missing its Supabase settings." }); return; }
    try {
      const uid = await api.currentUserId();
      const me = uid ? await api.getProfile(uid) : null;
      this.setState({ authReady: true, me });
      if (me) { if (!this.state.screen || this.state.screen === "intro") this.setState({ screen: "home" }); this.loadAll(); }
      this.loadAccount();
      if (me) { this.loadSettings(); this.loadWaiting(); api.myBlocks().then((blocks) => this.setState({ blocks })); api.touchMe().catch(() => {}); }
      // a letter's link from an email, here without its account: sign in first (the link is kept for after)
      if (OPEN_LETTER && !uid) this.openAccount("signin", this.tx("acOpenSignIn"));
    } catch (e) {
      this.setState({ authReady: true, onbErr: api.errorText(e) });
    }
    this.afterConfirmLink();
    if (this.state.inv) this.loadInvite();
    if (this.state.palInv) this.loadPalInvite();
    if (this.state.me) api.linkMyPals().then((n) => { if (n) this.refreshMail(); }).catch(() => { /* not set up yet */ });
  }
  async join() {
    const s = this.state, nick = s.onbNick.trim(), cc = s.onbCountry;
    if (s.onbBusy) return;
    if (!nick) { this.setState({ onbErr: this.tx("onbNick") + " ?" }); return; }
    if (!cc) { this.setState({ onbErr: this.tx("onbPick") }); return; }
    this.setState({ onbBusy: true, onbErr: "" });
    try {
      const uid = (await api.currentUserId()) || (await api.signInAnonymously());
      const me = await api.saveProfile(uid, nick.slice(0, 24), cc, undefined, (await detectCountry().catch(() => "")) || null);
      this.shareBlob = null;
      this.setState({ me, onbBusy: false, screen: "share", prev: "onboard", todayMode: true, photoFor: "moment", shareCat: "my_cat", shareCaption: "", shareCatName: "", shareCountry: me.country, sharePhoto: null, shareErr: "", sharedFx: false });
      this.loadAll();
    } catch (e) {
      this.setState({ onbBusy: false, onbErr: api.errorText(e) });
    }
  }

  // ---------------------------------------------------------------- feed & likes
  /** the plan (test-only for now: kept on this device) */
  setPlan(patch: Partial<Plan>) { const plan = { ...(this.state.plan as Plan), ...patch }; writePlan(plan); this.setState({ plan }); }
  /** what my cat is like: on this device, and on the profile once there is one */
  setMyTraits(myTraits: string[]) {
    try { localStorage.setItem(CAT_TRAITS, JSON.stringify(myTraits)); } catch (_) { /* this visit only */ }
    this.setState({ myTraits });
    if (this.state.me) api.saveCatTraits(this.state.me.id, myTraits).catch(() => { /* not set up yet: kept here */ });
  }
  loadTraits() {
    const me = this.state.me; if (!me) return;
    api.getCatTraits(me.id).then((t) => {
      const kept = (t || []).filter((x) => TRAITS.includes(x)), here = this.state.myTraits as string[];
      if (kept.length) { this.setState({ myTraits: kept }); try { localStorage.setItem(CAT_TRAITS, JSON.stringify(kept)); } catch (_) {} }
      else if (here.length) api.saveCatTraits(me.id, here).catch(() => { /* not set up yet */ });   // (picked before there was a profile)
    });
  }
  // ---------------------------------------------------------------- notifications on this device (push)
  /** this device, kept for me (in the language I'm using) */
  savePush = (d: { endpoint: string; p256dh: string; auth: string }) => api.savePushDevice(d, this.state.lang || APP_LANG);
  /** each start, a new account here, or another language: the server told again (on only if it was turned on here) */
  syncPush() { if (this.state.me) syncReplyNotifications(this.savePush).then((notify) => this.setState({ notify })).catch(() => {}); }
  async pushOn() {
    if (!this.state.me || this.state.notifyBusy) return;
    this.setState({ notifyBusy: true });
    const notify = await enableReplyNotifications(this.savePush).catch(() => "failed" as const);
    this.setState({ notify, notifyBusy: false });
  }
  async pushOff() {
    if (this.state.notifyBusy) return;
    this.setState({ notifyBusy: true });
    const notify = await disableReplyNotifications(api.removePushDevice).catch(() => replyNotifyState());
    this.setState({ notify, notifyBusy: false });
  }
  loadAll() { this.syncPush(); this.loadTraits(); this.loadFeed(); this.loadTop(); this.refreshMail(); this.loadMine(); this.loadMap(); this.loadExplore(); this.loadMyPosts(); this.loadPpPhoto(); }
  /** the passport's photo, if one was picked (else it shows the first photo saved) */
  async loadPpPhoto() { const me = this.state.me; if (!me) return; try { this.setState({ ppPhoto: await api.myProfilePhoto(me.id) }); } catch (_) { /* the first photo, as before */ } }
  /** the passport, edited: its photo (a new one picked) and the name on it */
  async savePassport() {
    const me = this.state.me, e = this.state.ppEdit; if (!me || !e || e.busy) return;
    const name = (e.name || "").trim().slice(0, 24);
    if (!name) { this.setState({ ppEdit: { ...e, err: this.tx("ppNameEmpty") } }); return; }
    this.setState({ ppEdit: { ...e, busy: true, err: "" } });
    try {
      const url = e.blob ? await api.saveProfilePhoto(me.id, await toUploadJpeg(e.blob)) : null;
      if (url) this.setState((p) => ({ ppPhoto: url, ppEdit: p.ppEdit && { ...p.ppEdit, blob: null } }));   // (in, whatever happens to the name)
      const intro = (e.intro || "").trim().slice(0, 120), was = myIntro(me);
      try { localStorage.setItem(CAT_INTRO, intro); } catch (_) {}
      // (where you're from isn't changed here: it's found by itself, once — see ensureMe)
      const saved = name !== me.nickname || intro !== was ? await api.saveProfile(me.id, name, me.country, intro) : null;
      this.setState((p) => ({ ppEdit: null, ...(url ? { ppPhoto: url } : {}), ...(saved ? { me: { ...p.me, ...saved } } : {}) }));
    } catch (err) {
      this.setState((p) => ({ ppEdit: p.ppEdit && { ...p.ppEdit, busy: false, err: api.errorText(err) } }));
    }
  }
  async loadMap() {
    // (the real CatPals, per country: the World's markers — only how many, never who)
    api.worldCatpals().then((worldPals) => this.setState({ worldPals })).catch(() => {});
    try { this.setState({ mapMoments: shownBy(await api.mapMoments(300)) }); } catch (_) { /* map stays as it was */ }
  }
  async loadFeed() {
    this.setState({ feedState: "loading", feedErr: "" });
    try { const feed = shownBy(await api.discoverFeed(30)); this.setState({ feed, feedState: "ready" }); }
    catch (e) { this.setState({ feedState: "error", feedErr: api.errorText(e) }); }
  }
  async loadTop() { try { this.setState({ top: shownBy(await api.topThisWeek(6)) }); } catch (_) { /* secondary: stay hidden */ } }
  async loadMine() { const me = this.state.me; if (!me) return; try { this.setState({ mine: await api.myMoments(me.id) }); } catch (_) {} }
  patchMoment(id, fn) {
    const up = (list) => list.map((m) => (m.id === id ? fn(m) : m));
    this.setState((p) => ({ feed: up(p.feed), top: up(p.top), mine: up(p.mine), mapMoments: up(p.mapMoments), viewMoment: p.viewMoment && p.viewMoment.id === id ? fn(p.viewMoment) : p.viewMoment }));
  }
  async toggleLike(m: MomentCard) {
    const me = this.state.me; if (!me) return;
    const on = !m.liked_by_me;
    this.patchMoment(m.id, (x) => ({ ...x, liked_by_me: on, like_count: Math.max(0, x.like_count + (on ? 1 : -1)) }));
    this.setState((p) => ({ likeFx: on ? { id: m.id, n: ((p.likeFx && p.likeFx.n) || 0) + 1 } : null }));
    clearTimeout(this.likeT); this.likeT = setTimeout(() => this.setState((p) => ({ likeFx: p.likeFx ? { ...p.likeFx, id: null } : null })), 1500);
    try { await api.setLike(m.id, me.id, on); }
    catch (e) { this.patchMoment(m.id, (x) => ({ ...x, liked_by_me: !on, like_count: Math.max(0, x.like_count + (on ? -1 : 1)) })); }
  }

  // ---------------------------------------------------------------- share a moment
  openShare() {
    this.shareBlob = null;
    this.go("share", { sheet: null, todayMode: false, shareCat: "my_cat", shareCaption: "", shareCatName: "", shareCountry: this.state.me?.country || "", sharePhoto: null, shareErr: "", shareBusy: false, sharedFx: false, photoFor: "moment" });
  }
  /** Home's upload polaroid: straight to the album/camera sheet; the picked photo opens the share form. */
  quickShare() {
    this.shareBlob = null;
    this.setState({ sheet: "photo", photoFor: "moment", todayMode: false, shareCat: "my_cat", shareCaption: "", shareCatName: "", shareCountry: this.state.me?.country || "", sharePhoto: null, shareErr: "", shareBusy: false, sharedFx: false, langOpen: false });
  }
  async postMoment() {
    const s = this.state, me = s.me, caption = s.shareCaption.trim(), catName = s.shareCatName.trim();
    if (s.shareBusy || !me) return;
    if (!this.shareBlob) { this.setState({ shareErr: this.tx("needPhoto") }); return; }
    if (!caption) { this.setState({ shareErr: this.tx("needCaption") }); return; }
    this.setState({ shareBusy: true, shareErr: "" });
    try {
      const photo = await toUploadJpeg(this.shareBlob);
      await api.createMoment(me.id, { category: s.shareCat, caption: caption.slice(0, 200), cat_name: catName ? catName.slice(0, 30) : null, country: s.shareCountry || me.country }, photo);
      this.shareBlob = null;
      this.setState({ shareBusy: false, sharedFx: true });
      this.loadMine();
      this.timers.push(setTimeout(() => { if (this.state.screen === "share") this.go("home", { sharedFx: false, todayMode: false }); else this.setState({ sharedFx: false, todayMode: false }); }, 2100));
    } catch (e) {
      this.setState({ shareBusy: false, shareErr: api.errorText(e) });
    }
  }
  async removeMine(m: MomentCard) {
    if (!window.confirm(this.tx("confirmDelete"))) return;
    try { await api.deleteMoment(m); this.setState((p) => ({ mine: p.mine.filter((x) => x.id !== m.id), feed: p.feed.filter((x) => x.id !== m.id), top: p.top.filter((x) => x.id !== m.id) })); }
    catch (e) { window.alert(api.errorText(e)); }
  }

  // ---------------------------------------------------------------- letters
  refreshMail(): Promise<void> {
    if (!this.state.me) return Promise.resolve();
    // one at a time; asking again while one runs waits for it and then looks again (so what was just made is there)
    if (this.mailP) return (this.mailAgain ||= this.mailP.then(() => { this.mailAgain = null; return this.refreshMail(); }));
    this.mailP = this.refreshMailNow().finally(() => { this.mailP = null; });
    return this.mailP;
  }
  async refreshMailNow() {
    this.mailBusy = true; this.lastMail = Date.now();
    this.loadInvites();
    api.myPalThreads().then((palThreads) => this.setState({ palThreads })).catch(() => { /* not set up yet */ });
    api.myTestStamps().then((testStamps) => this.setState({ testStamps })).catch(() => {});
    // (master controls) Plus turned on there, on this device: back on once the server says this account is a tester
    if (!this.masterPlusChecked && this.state.me && readMasterPlus()) {
      this.masterPlusChecked = true;
      api.masterState().then((ms) => { if (ms) this.setState({ tester: true, plan: { ...(this.state.plan as Plan), plus: true, kind: "lifetime", renews: false } }); }).catch(() => {});
    }
    try {
      const [allThreads, allLetters] = await Promise.all([api.listThreads(), api.listLetters()]);
      const blocked = new Set<string>(this.state.blocks || []);
      const threads = allThreads.filter((t) => shownThread(t) && !blocked.has(t.starter_id) && !blocked.has(t.owner_id)), shownIds = new Set(threads.map((t) => t.id)), letters = allLetters.filter((l) => shownIds.has(l.thread_id));
      // (the friend whose link I accepted) a letter between us now: they're a cat pal like any other
      const pend = readPending(), meId = this.state.me?.id;
      if (pend && meId && letters.some((l) => { const t = threads.find((x) => x.id === l.thread_id); return !!t && (t.starter_id === pend.id || t.owner_id === pend.id); })) dropPending();
      // Signed URLs for letter photos (re-signed every 50 min).
      const fresh = this.urlsAt && Date.now() - this.urlsAt < 50 * 60e3;
      const urls = fresh ? this.state.urls : {};
      const need = letters.map((l) => l.photo_path).filter((p) => p && !urls[p]);
      const got = need.length ? await api.letterPhotoUrls(need) : {};
      if (!fresh) this.urlsAt = Date.now();
      // a letter to me is still on its way until its bird gets here (the farther, the longer): held back till then
      const { arrived, inbound } = this.byArrival(threads, letters);
      this.setState({ threads, letters: arrived, inbound, urls: { ...urls, ...got }, mailReady: true });
      try { if (arrived.some((l) => l.sender_id === this.state.me?.id)) localStorage.setItem(HAS_MAIL, "1"); else localStorage.removeItem(HAS_MAIL); } catch (_) { /* found out again next time */ }
      // the next one to land: looked for again just as it does
      clearTimeout(this.landT);
      const next = Math.min(...inbound.map((x) => x.at));
      if (isFinite(next)) this.landT = setTimeout(() => this.refreshMail(), Math.min(6 * 3600e3, Math.max(1000, next - Date.now() + 800)));
      this.markOpenThreadRead();
      this.openFromLink();
    } catch (_) { /* keep what we have; the next tick retries */ }
    finally { this.mailBusy = false; }
  }
  /** when a letter gets there: sent, plus its bird's time between the two countries (the same both ways in a thread) —
   *  at once by Fast Bird (sent by a Plus member, or with a fast bird), and to a Plus member, every letter at once */
  arriveAt(l: Letter, threads = this.state.threads) {
    // (the server's: when it lands for both of them, and when its email goes)
    if (l.deliver_at) return new Date(l.deliver_at).getTime();
    const me = this.state.me, th = threads.find((t) => t.id === l.thread_id);
    const o = th && me ? this.otherOf(th) : null;
    const ms = o && me ? travelMs(o.country, me.country) : 0;
    return new Date(l.created_at).getTime() + (l.fast || (this.state.plan as Plan).plus || QUICK ? 0 : ms);
  }
  /** new letters sent today (the first of a thread; replies don't count) — Plus sends a few a day */
  newLettersToday() {
    const me = this.state.me; if (!me) return 0;
    const day0 = new Date(); day0.setHours(0, 0, 0, 0);
    const first = new Map<string, Letter>();
    for (const l of [...(this.state.letters as Letter[])].sort((a, b) => (a.created_at < b.created_at ? -1 : 1))) if (!first.has(l.thread_id)) first.set(l.thread_id, l);
    return [...first.values()].filter((l) => l.sender_id === me.id && new Date(l.created_at) >= day0).length;
  }
  /** the letters to show (mine, and theirs that have landed), and theirs still on the way (when each lands) */
  byArrival(threads: Thread[], letters: Letter[]) {
    const me = this.state.me, now = Date.now(), arrived: Letter[] = [], inbound: { l: Letter; at: number }[] = [];
    for (const l of letters) {
      // (one already read has landed, whatever the clock says — so none read before this came in goes away again)
      const at = !me || l.sender_id === me.id || l.read_at ? 0 : this.arriveAt(l, threads);
      if (at > now) inbound.push({ l, at }); else arrived.push(this.readHere.has(l.id) && !l.read_at ? { ...l, read_at: new Date().toISOString() } : l);
    }
    return { arrived, inbound };
  }
  /** letters read here while one more in the same thread was still on its way (so the thread wasn't marked read in the
   *  database — that would mark the one on its way too): read all the same */
  readHere = new Set<string>(); landT: any;
  /** mark a thread's landed letters read: in the database only when none of theirs there is still on its way */
  markRead(threadId: string) {
    const me = this.state.me; if (!me) return;
    const now = new Date().toISOString(), flying = (this.state.inbound || []).some((x) => x.l.thread_id === threadId);
    const shown = new Set<string>();
    this.setState((p) => ({ letters: p.letters.map((l) => (l.thread_id === threadId && l.sender_id !== me.id && !l.read_at ? (shown.add(l.id), flying && this.readHere.add(l.id), { ...l, read_at: now }) : l)) }));
    // the server marks only the letters that have landed (one still on its way stays new) — so a letter read is saved,
    // and its stamp kept, even while another one in the thread is in the air
    api.markReadLanded(threadId).then((done) => {
      if (done) return;
      // (the older database: the whole thread is marked, so not while one is on its way)
      if (flying) return;
      // what's here may be a few seconds old: one sent just now could be on its way already — asked again before the
      // thread is marked (if one is, only the ones shown count as read, here)
      return api.unreadInThread(threadId, me.id).then((ls) => {
        if (ls.some((l) => this.arriveAt(l) > Date.now())) { shown.forEach((id) => this.readHere.add(id)); return; }
        return api.markThreadRead(threadId);
      });
    }).catch(() => {});
  }
  /** my letters sent as links (Sent) — quietly nothing before the invites update is in the database */
  async loadInvites() { const me = this.state.me; if (!me) return; try { this.setState({ invites: await api.myInvites(me.id) }); } catch (_) { /* not set up yet */ } }
  markOpenThreadRead() {
    const s = this.state, id = s.threadId, me = s.me;
    if (this.cur !== "letters" || !id || !me) return;
    if (!s.letters.some((l) => l.thread_id === id && l.sender_id !== me.id && !l.read_at)) return;
    this.markRead(id);
  }
  openThread(id) {
    this.draftBlob = null;
    this.go("letters", { threadId: id, pendingMoment: null, draft: "", draftPhoto: null, sendErr: "", sheet: null, photoFor: "letter" });
    this.timers.push(setTimeout(() => this.markOpenThreadRead(), 0));
  }
  /** the country a thread's other cat lover writes from */
  /** where the other one in a thread is from (their origin): whose stamp and postmark a letter brings */
  countryOf(threadId: string) { const th = this.state.threads.find((t) => t.id === threadId); return th ? originOf(this.otherOf(th)) : ""; }
  /** have I written back to anyone in this country (a letter of mine after one of theirs, in the same thread)? */
  wroteBackTo(cc: string) {
    const me = this.state.me, L = this.state.letters as Letter[]; if (!me) return false;
    return L.some((l) => l.sender_id === me.id && this.countryOf(l.thread_id) === cc && L.some((x) => x.thread_id === l.thread_id && x.sender_id !== me.id && x.created_at < l.created_at));
  }
  /** The Mailbox: open a letter (the envelope opens, then the letter to read). Opening it marks it read — and the first
   *  letter ever opened from a country brings that country's stamp (remembered here, to say so while reading). */
  openLetter(l: Letter) {
    const me = this.state.me; if (!me) return;
    const cc = this.countryOf(l.thread_id);
    const firstStamp = l.kind !== "welcome" && !l.read_at && !(this.state.letters as Letter[]).some((x) => x.id !== l.id && x.sender_id !== me.id && x.read_at && x.kind !== "welcome" && this.countryOf(x.thread_id) === cc);
    this.setState({ reading: { id: l.id, firstStamp } });
    if (!l.read_at) this.markRead(l.thread_id);
  }
  /** "Write back to …": a letter in reply, on the same paper as the first — their cat and their letter kept with it.
   *  `mode`: "reply" from their letter (답장 쓰기), "write" from your page with them (편지 쓰기) — the same thread either way. */
  writeBack(l: Letter, mode: "reply" | "write" = "reply") {
    const me = this.state.me, th = this.state.threads.find((t) => t.id === l.thread_id); if (!me || !th) return;
    const o = this.otherOf(th), cat = catInfo(me, this.state.mine);
    const photo = (l.photo_path && this.state.urls[l.photo_path]) || (th.moment && th.owner_id === o.id ? api.momentPhotoUrl(th.moment.photo_path) : "");
    const cmp = { step: 1, text: "", photo: "", catName: cat.name || me.nickname, country: me.country, stamp: Math.floor(Math.random() * STAMPS.length), waiting: false, open: true, busy: false, err: "",
      reply: { threadId: th.id, letterId: l.id, name: o.nickname, cc: o.country, photo, said: (l.body || "").trim(), at: l.created_at, mode } };
    this.setState({ reading: null, replyReward: null });
    this.go("compose", { sheet: null, cmp });
    this.pushLetterStep();
  }
  /** the Mailbox's sample letters (?mbSample=1): the reply paper, to try — sending it only says it's a sample */
  sampleWriteBack(c, written?: { text: string; photo: string; catName?: string }) {
    const me = this.state.me, cat = catInfo(me, this.state.mine);
    const cmp = { step: 1, text: written?.text || "", photo: written?.photo || "", catName: cat.name || me?.nickname || written?.catName || "", country: me?.country || guessCountry() || "", stamp: Math.floor(Math.random() * STAMPS.length), waiting: false, open: true, busy: false, err: "",
      reply: { sample: true, threadId: null, name: c.name, cc: c.cc, photo: c.photo, said: (c.body || "").trim(), at: null, dateText: c.dateLong || "" } };
    this.go("compose", { sheet: null, cmp });
    this.pushLetterStep();
  }
  /** "Write to …" in a thread (or about a moment, before there's a thread): the usual letter paper, in reply — to their
   *  latest letter if there is one, else to them */
  writeIn() {
    const s = this.state, me = s.me; if (!me) return;
    const th: Thread | undefined = s.threadId ? s.threads.find((t) => t.id === s.threadId) : undefined;
    if (th) {
      const theirs = [...(s.letters as Letter[])].reverse().find((l) => l.thread_id === th.id && l.sender_id !== me.id);
      if (theirs) { this.writeBack(theirs, "write"); return; }
    }
    const m: MomentCard | null = th ? null : s.pendingMoment;
    const o = th ? this.otherOf(th) : m ? { id: m.user_id, nickname: m.nickname, country: m.author_country } : null;
    if (!o) return;
    const theirMoment = m || (s.mapMoments as MomentCard[]).find((x) => x.user_id === o.id);
    const cat = catInfo(me, s.mine);
    const cmp = { step: 1, text: "", photo: "", catName: cat.name || me.nickname, country: me.country, stamp: Math.floor(Math.random() * STAMPS.length), waiting: false, open: true, busy: false, err: "",
      reply: { threadId: th ? th.id : null, moment: m ? { id: m.id, user_id: m.user_id } : null, name: o.nickname, cc: o.country, photo: theirMoment ? api.momentPhotoUrl(theirMoment.photo_path) : "", said: m ? (m.caption || "").trim() : "", mode: "write" } };
    this.setState({ reading: null, replyReward: null });
    this.go("compose", { sheet: null, cmp });
    this.pushLetterStep();
  }
  /** (Plus, from the Map) writing to the cat lover a moment is theirs: our letters if we've any, else a new one to them */
  writeToMoment(m: MomentCard) {
    const me = this.state.me; if (!me || m.user_id === me.id) { if (!me) this.openCompose(); return; }
    const t = (this.state.threads as Thread[]).find((x) => this.otherOf(x).id === m.user_id);
    this.setState({ threadId: t ? t.id : null, pendingMoment: t ? null : m }, () => this.writeIn());
  }
  /** "Send a Cat Letter" on a moment: continue our thread about it, or start a new one on first send. */
  letterTo(m: MomentCard) {
    const me = this.state.me; if (!me || m.user_id === me.id) return;
    const t = this.state.threads.find((x) => x.moment_id === m.id && x.starter_id === me.id);
    if (t) { this.openThread(t.id); return; }
    this.draftBlob = null;
    this.go("letters", { threadId: null, pendingMoment: m, draft: "", draftPhoto: null, sendErr: "", sheet: null, photoFor: "letter" });
  }
  async sendLetter() {
    const s = this.state, me = s.me, text = s.draft.trim().slice(0, 500);
    if (!me || s.sending || (!text && !this.draftBlob)) return;
    this.setState({ sending: true, sendErr: "" });
    try {
      const photo = this.draftBlob ? await toUploadJpeg(this.draftBlob) : null;
      const pm = s.pendingMoment;
      const isNew = !s.threadId;
      const threadId = s.threadId || (await api.openThread(me.id, pm));
      const firstOfThread = isNew && !s.letters.some((l) => l.thread_id === threadId);
      const letter = await api.sendLetter(me.id, threadId, text || null, photo, s.stamp, this.sendExtras);
      this.sendExtras = null; this.setState({ fastTrip: !!letter.fast });
      if (letter.fast && !(this.state.plan as Plan).plus) this.setPlan({ birds: Math.max(0, (this.state.plan as Plan).birds - 1) });   // (only once it has really gone by one)
      markFlown(letter.id);   // its flight plays now, on the delivery globe — the Map doesn't show it again
      const urls = letter.photo_path && s.draftPhoto ? { ...this.state.urls, [letter.photo_path]: s.draftPhoto } : this.state.urls;
      this.draftBlob = null;
      let shareErr = "";
      if (s.draftPublic && photo) {
        try { await api.publishLetter(me.id, letter.id, photo); this.loadExplore(); this.loadMyPosts(); }
        catch (_) { shareErr = this.tx("xShareFail"); }
      }
      this.setState((p) => ({ letters: [...p.letters, letter], urls, draft: "", draftPhoto: null, sending: false, threadId, pendingMoment: null, draftPublic: false, sendErr: shareErr }));
      await this.refreshMail();
      // every letter gets the delivery: the running cat + globe flight, then "arrived"
      const th = this.state.threads.find((t) => t.id === threadId);
      const other = pm ? { id: pm.user_id, nickname: pm.nickname, country: pm.author_country } : th ? this.otherOf(th) : null;
      if (other) {
        const theirMoment = (this.state.mapMoments as MomentCard[]).find((m) => m.user_id === other.id);
        const photo = pm ? api.momentPhotoUrl(pm.photo_path) : th && th.moment && th.owner_id === other.id ? api.momentPhotoUrl(th.moment.photo_path) : theirMoment ? api.momentPhotoUrl(theirMoment.photo_path) : "";
        const newPal = firstOfThread && !this.state.threads.some((t) => t.id !== threadId && this.otherOf(t).id === other.id);
        this.playDelivery({ uid: other.id, name: other.nickname, cc: other.country, photo }, newPal);
      }
    } catch (e) {
      this.setState({ sending: false, sendErr: api.errorText(e) });
    }
  }
  /** A reply to a sample letter: nothing is sent (there's no one to send it to) — its trip is shown all the same, over
   *  the globe to the sample cat lover's country, then the Arrived page (both said to be a sample) */
  sampleReply(c) {
    const r = c.reply, from = this.state.me?.country || c.country || guessCountry() || "KR";
    if (!globePoint(from) || !globePoint(r.cc)) { this.setCmp({ err: this.tx("mbSampleReply") }); return; }
    this.setState((p) => ({ cmp: null, sampleSend: { from, text: (c.text || "").trim(), photo: c.photo || "", sign: this.cmpSignName(c) || this.tx("cpYourCat") },
      dest: { uid: "sample", name: r.name, cc: r.cc, photo: r.photo || "" }, dmKnown: { name: r.name, cc: r.cc }, isNewPal: false, replyReward: null, fastTrip: (this.state.plan as Plan).plus || (!!c.fast && (this.state.plan as Plan).birds > 0), firstTrip: false,
      screen: "deliveryMap", prev: "compose", mapDone: false, sendCount: p.sendCount + 1, langOpen: false }));
    this.timers.push(
      setTimeout(() => { if (this.state.screen === "deliveryMap") this.setState({ mapDone: true }); }, 7000),
      setTimeout(() => { if (this.state.screen === "deliveryMap") this.setState({ screen: "arrived", prev: "deliveryMap" }); }, 7600),
    );
  }
  /** The prototype's delivery: the cat runs along the bar while the letter flies over the globe, then "arrived". */
  playDelivery(to: { uid: string; name: string; cc: string; photo: string }, isNew: boolean) {
    const me = this.state.me;
    if (!globePoint(me.country) || !globePoint(to.cc)) return; // no coordinates: just stay in the thread
    const waiting = this.state.screen === "deliveryMap" && !this.state.dest;   // the map is already up (sent from the compose flow)
    this.setState({ dest: to, isNewPal: isNew, screen: "deliveryMap", prev: "letters", mapDone: false, sendCount: this.state.sendCount + (waiting ? 0 : 1), langOpen: false });
    this.timers.push(
      setTimeout(() => { if (this.state.screen === "deliveryMap") this.setState({ mapDone: true }); }, 7000),
      setTimeout(() => { if (this.state.screen === "deliveryMap") this.setState({ screen: "arrived", prev: "deliveryMap" }); }, 7600),
    );
  }
  /** "Open Letter": envelope-opening motion, then the letter (a thread, or a cat moment). */
  openToday() {
    const f = this.featured; if (!f || this.state.openFx) return;
    this.setState({ openFx: { phase: "opening", kind: f.kind, key: Date.now() } });
    this.timers.push(setTimeout(() => {
      if (!this.state.openFx) return;
      if (f.kind === "letter") { this.setState({ openFx: null }); this.openThread(f.threadId); }
      else this.setState((p) => ({ openFx: p.openFx && { ...p.openFx, phase: "open" } }));
    }, 1750));
  }
  // ---------------------------------------------------------------- cat map feed (public letters + moments)
  async loadExplore() {
    if (!this.state.me) return;
    this.setState({ exState: this.state.exItems.recent.length ? "ready" : "loading" });
    try {
      const [top, recent, ranking] = await Promise.all([api.exploreFeed("top" as any, 60), api.exploreFeed("recent", 100), api.exploreFeed("ranking", 10)]);
      this.setState({ exItems: { top: shownBy(top), recent: shownBy(recent), ranking: shownBy(ranking) }, exState: "ready" });
    } catch (e) {
      this.setState({ exState: api.isMissingFeature(e) ? "missing" : "error" });
    }
  }
  async loadMyPosts() {
    const me = this.state.me; if (!me) return;
    api.getShowAsRecipient(me.id).then((on) => { if (on !== null && this.state.me) this.setState({ me: { ...this.state.me, show_as_recipient: on } }); });
    try { this.setState({ myPosts: await api.exploreFeed("recent", 100, true) }); } catch (_) { /* migration not applied yet */ }
  }
  patchFeed(kind, id, fn) {
    const up = (l) => l.map((x) => (x.kind === kind && x.id === id ? fn(x) : x));
    this.setState((p) => ({ exItems: { top: up(p.exItems.top), recent: up(p.exItems.recent), ranking: up(p.exItems.ranking) }, myPosts: up(p.myPosts) }));
  }
  async toggleFeedLike(it) {
    const me = this.state.me; if (!me) return;
    const on = !it.liked_by_me, d = on ? 1 : -1;
    const apply = (k) => (x) => ({ ...x, liked_by_me: k > 0 ? on : !on, like_count: Math.max(0, x.like_count + d * k), week_likes: Math.max(0, x.week_likes + d * k) });
    this.patchFeed(it.kind, it.id, apply(1));
    if (it.kind === "moment") this.patchMoment(it.id, (x) => ({ ...x, liked_by_me: on, like_count: Math.max(0, x.like_count + d) }));
    try { it.kind === "moment" ? await api.setLike(it.id, me.id, on) : await api.setPostLike(it.id, me.id, on); }
    catch (e) { this.patchFeed(it.kind, it.id, apply(-1)); }
  }
  async unshare(it) {
    if (!window.confirm(this.tx("pConfirmUnshare"))) return;
    try { await api.unpublishPost(it); this.setState((p) => ({ myPosts: p.myPosts.filter((x) => !(x.kind === "letter" && x.id === it.id)) })); this.loadExplore(); }
    catch (e) { window.alert(api.errorText(e)); }
  }
  async setShowName(on) {
    const me = this.state.me; if (!me) return;
    this.setState({ me: { ...me, show_as_recipient: on } });
    try { await api.setShowAsRecipient(me.id, on); } catch (e) { this.setState({ me: { ...me, show_as_recipient: !on } }); window.alert(api.errorText(e)); }
  }

  /** "Send a cat mail": the map shuffles through real cat lovers' countries and lands on one
   *  random moment from someone else (another country if possible); you then write to its owner. */
  findPal() {
    const me = this.state.me; if (!me) return;
    const pool = [...this.state.feed, ...this.state.mapMoments].filter((m, i, a) => m.user_id !== me.id && a.findIndex((x) => x.id === m.id) === i);
    if (!pool.length) { this.setState({ pal: { phase: "none", key: Date.now() } }); return; }
    const abroad = pool.filter((m) => m.author_country !== me.country);
    const list = abroad.length ? abroad : pool;
    const m = list[Math.floor(Math.random() * list.length)];
    const ccs = [...new Set(pool.map((x) => x.author_country))];  // only countries that have someone else's pin
    const reduce = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
    clearInterval(this.palSpin);
    if (reduce || !ccs.length) { this.setState({ pal: { phase: "found", m, cc: m.author_country, key: Date.now() } }); return; }
    let n = 0;
    this.setState({ pal: { phase: "spin", cc: ccs[0], key: Date.now() } });
    this.palSpin = setInterval(() => {
      n++;
      if (n >= 20) { clearInterval(this.palSpin); this.setState({ pal: { phase: "found", m, cc: m.author_country, key: Date.now() } }); return; }
      this.setState((p) => ({ pal: p.pal && { ...p.pal, cc: ccs[(ccs.indexOf(p.pal.cc) + 1 + Math.floor(Math.random() * (ccs.length - 1))) % ccs.length] } }));
    }, 120 + n * 8);
  }
  // ---------------------------------------------------------------- the letter from Home
  // One letter, finished step by step: 1 your cat's photo + a hello (on the letter itself) → 2 your cat's name and
  // where it's sent from (first letter only) → 3 the finished letter, into the envelope → 4 off to a random real cat
  // lover abroad (the delivery globe), or, with nobody to match yet, it waits (nothing is sent). The draft is kept in
  // localStorage, so going back, leaving or reloading loses nothing. No account form: a first letter makes the
  // anonymous session and the profile (its name = your cat's name) only when it's sent.
  /** Home's envelope / button: on with the letter in progress, or a new one */
  openCompose() {
    const me = this.state.me, saved = readDraft();
    const cat = catInfo(me, this.state.mine);
    const cmp = saved && !saved.sent ? { kind: "my_cat", penName: "", ...saved, route: undefined, inviting: false, ...(saved.step === 4 ? { step: 3 } : {}), clientId: saved.clientId || newId(), waiting: false, open: true, busy: false, err: "" }
      : { step: 1, text: "", photo: "", catName: cat.name, penName: "", kind: "my_cat", clientId: newId(), to: readPending()?.id || null, country: me?.country || guessCountry() || "", stamp: Math.floor(Math.random() * STAMPS.length), waiting: false, open: true, busy: false, err: "" };
    writeDraft(cmp);
    this.setState({ replyReward: null, noPal: false });
    this.go("compose", { sheet: null, cmp });
    this.pushLetterStep();
  }
  /** a history entry for the letter, so the browser's back goes back a step instead of leaving the page */
  pushLetterStep() { try { if (!history.state || !history.state.cpLetter) history.pushState({ cpLetter: true }, ""); } catch (_) { /* no history API */ } }
  setCmp(patch) {
    const cmp = { ...this.state.cmp, ...patch };
    this.setState({ cmp }); writeDraft(cmp);
  }
  /** the photo goes on the letter (shrunk to a JPEG and kept as a data: URL, so the draft survives a reload) */
  async cmpPhoto(blob: Blob) {
    try {
      const jpeg = await toUploadJpeg(blob, 1080, 0.82);
      const photo = await new Promise<string>((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result)); r.onerror = rej; r.readAsDataURL(jpeg); });
      this.setCmp({ photo, err: "" });
    } catch (e) { this.setCmp({ err: api.errorText(e) }); }
  }
  /** a first letter asks for the cat's name (or, for a cat you met, yours) and the country; after that they're known
   *  (and can still be edited) */
  cmpKnowsCat() { const c = this.state.cmp; return !!this.state.me && (c?.kind === "met_cat" || !!(c?.catName || "").trim()); }
  /** who signs the letter: your cat, or — a cat you met — you */
  /** who signs the letter: your cat's name — or, a cat you met, the nickname you gave it (none: "a cat I met") */
  cmpSignName(c) { return c.kind === "met_cat" ? (c.penName || "").trim() || this.tx("cpACatIMet") : (c.catName || "").trim(); }
  cmpNext() {
    const c = this.state.cmp; if (!c) return;
    if (c.step === 1) {
      if (!c.photo) { this.setCmp({ err: this.tx("cpNeedPhoto") }); return; }
      if (!c.text.trim()) { this.setCmp({ err: this.tx("cpNeedMsg") }); return; }
      this.setCmp({ step: this.cmpKnowsCat() && !c.editCat ? 3 : 2, err: "" });
    } else if (c.step === 2) {
      if (!this.cmpSignName(c)) { this.setCmp({ err: this.tx(c.kind === "met_cat" ? "cpNeedPen" : "cpNeedName") }); return; }
      if (!c.country) { this.setCmp({ err: this.tx("cpNeedCountry") }); return; }
      this.setCmp({ step: 3, err: "", editCat: false });
    }
  }
  cmpBack() {
    const c = this.state.cmp; if (!c || c.busy) return;
    if (c.step === 1) { this.cmpClose(); return; }
    if (c.step === 4) { this.cmpClose(); return; }   // the link is made: back is out (to Sent, where it's kept)
    this.setCmp({ step: c.step === 3 && (this.cmpKnowsCat() && !c.editCat) ? 1 : c.step - 1, err: "" });
  }
  /** back to Home; the draft stays for next time */
  cmpClose() {
    const c = this.state.cmp; if (c) writeDraft({ ...c, open: false });
    if (c && c.reply && c.reply.invite) { this.go("invite", { sheet: null }); return; }   // back to the letter that came by link
    if (c && c.invite) { this.go("mailbox", { sheet: null, mbTab: "sent", cmp: null }); return; }
    this.go(c && c.reply ? "mailbox" : "home", { sheet: null, ...(c && c.reply ? { mbTab: "received", cmp: null } : {}) });
  }
  /** your session and profile, made (or brought up to date) as a letter goes: the profile's name is your cat's. A cat
   *  you met doesn't rename you (it isn't kept as your cat) — only, with no profile yet, it starts with that cat's nickname */
  async ensureMe(c) {
    const met = c.kind === "met_cat", name = (met ? (c.penName || "").trim() : (c.catName || "").trim()).slice(0, 24), cc = c.country;
    let me = this.state.me;
    const uid = me?.id || (await api.currentUserId()) || (await api.signInAnonymously());
    const nameIsCat = !me || localStorage.getItem(NICK_IS_CAT) === uid;
    const nick = met ? me?.nickname || name || this.tx("cpACatIMet") : nameIsCat ? name : me.nickname;
    // (the intro: with your own cat only — a cat you met is signed with your name, and has none)
    const intro = met ? undefined : (c.catIntro ?? myIntro(me)).trim().slice(0, 120);
    const introChanged = intro !== undefined && intro !== myIntro(me);
    if (intro !== undefined) try { localStorage.setItem(CAT_INTRO, intro); } catch (_) {}
    if (!me || me.country !== cc || me.nickname !== nick || introChanged) {
      // where you're from (your letters' postmark, the stamp your CatPals collect): found by itself once, as the profile is
      // made — by where you're on the internet from — and never picked or changed after (the server keeps it)
      const origin = !me ? await detectCountry().catch(() => "") : undefined;
      const saved = await api.saveProfile(uid, nick, cc, intro, origin === undefined ? undefined : origin || null);
      try { if (!this.state.me || (!met && nameIsCat)) localStorage.setItem(NICK_IS_CAT, uid); } catch (_) {}
      const first = !this.state.me;
      // (returned as it is now: this.state.me is set only once React gets to it, which on a slow phone can be after)
      me = { ...(this.state.me || {}), ...(saved || {}), id: (saved as Profile | null)?.id || uid } as Profile;
      this.setState({ me });
      if (first) this.loadAll();
      // a friend's link accepted before (or mine, accepted): with this profile their thread can be made now
      try { if (await api.linkMyPals()) await this.refreshMail(); } catch (_) { /* not set up yet */ }
    }
    if (!met) try { localStorage.setItem(CAT_NAME, name); } catch (_) {}
    return (me || this.state.me) as Profile;
  }
  async cmpSend() {
    const c = this.state.cmp;
    if (!c || c.busy || this.cmpSending) return;          // one letter, however many taps
    if (c.reply && c.reply.sample) { this.sampleReply(c); return; }   // a sample's reply: its trip shown, nothing sent
    this.cmpSending = true;
    // what the plan adds to this letter (if it's still yours when it goes)
    const plan = this.state.plan as Plan;
    // (Plus) a few new letters a day — replies are always open
    if (plan.plus && !this.state.tester && !c.reply && this.newLettersToday() >= PLAN.newPerDay) { this.cmpSending = false; this.setCmp({ err: this.tx("plLeftNone", { of: PLAN.newPerDay }) }); return; }
    // (Plus) every letter goes by Fast Bird; otherwise, a fast bird if one's picked
    this.sendExtras = { fast: plan.plus || (!!c.fast && plan.birds > 0), chosen_stamp: plan.plus && c.stampChosen ? c.stamp || 0 : null };
    // the letter is already sealed in its envelope: off to the map at once, which waits over your country (the cat
    // running) while a cat pal is found and the letter goes out; then it flies (playDelivery)
    // who it's going to, when that's already known (a reply, or a cat pal picked): shown on the map at once, by name
    // (a first letter: to Sophie & Tori — known from the start, so its flight shows where it goes, not a search)
    const opFirst = !c.reply && !c.to && this.firstToOperator();
    const known = c.reply ? { name: c.reply.name, cc: c.reply.cc } : opFirst ? { name: this.tx("opToName"), cc: this.state.cfg?.operator_country || "" } : c.to ? (() => { const t = (this.state.threads as Thread[]).find((x) => this.otherOf(x).id === c.to); return t ? { name: this.otherOf(t).nickname, cc: this.otherOf(t).country } : null; })() : null;
    this.setState((p) => ({ cmp: p.cmp && { ...p.cmp, busy: true, err: "" }, dest: null, mapDone: false, noPal: false, homeAsk: null, firstTrip: false, dmKnown: known && known.name && known.cc ? known : null, sendCount: p.sendCount + 1, screen: "deliveryMap", prev: "compose", langOpen: false }));
    const back = (patch) => { this.setState((p) => ({ screen: "compose", cmp: p.cmp && { ...p.cmp, busy: false, ...patch } })); };
    try {
      // a reply: to the cat lover who wrote, in their thread — no one to find. Its reward (the country's postmark in the
      // passport) only once it has really gone, and only the first time you write back to that country.
      if (c.reply) {
        const r = c.reply;
        let threadId = r.threadId;
        // to someone whose moment you're writing about (no letters yet): the thread on it, made now
        if (r.moment) threadId = await api.openThread(this.state.me.id, r.moment);
        // to the friend whose link you accepted: your profile (made now, if this is your first letter), then your thread
        if (r.pal) {
          await this.ensureMe(c);
          try { await api.linkMyPals(); } catch (_) { /* below says it */ }
          await this.refreshMail();
          const th = (this.state.threads as Thread[]).find((t) => !t.moment_id && this.otherOf(t).id === r.pal);
          if (!th) { back({ err: this.tx("palNotReady", { name: r.name || this.tx("palAFriend") }) }); return; }
          threadId = th.id;
        }
        // a letter that came by link: writing back signs you in (made now) and takes the link — once; that makes the
        // real thread, with their letter in it, which this reply then joins. Until now nothing was delivered.
        if (r.invite) {
          await this.ensureMe(c);
          threadId = await api.claimInvite(r.invite);
          await this.refreshMail();
        }
        const rOrigin = (threadId && this.countryOf(threadId)) || r.cc, firstMark = !this.wroteBackTo(rOrigin);
        this.draftBlob = c.photo ? dataUrlToBlob(c.photo) : null;
        this.setState({ pendingMoment: null, threadId, draft: c.text.trim().slice(0, 500), draftPhoto: c.photo || null, stamp: c.stamp || 0, draftPublic: false, sendErr: "" });
        await this.sendLetter();
        if (this.state.sendErr) { back({ err: this.state.sendErr }); return; }
        if (r.invite) { try { localStorage.removeItem(INV_DRAFT); } catch (_) {} dropInviteParam(); this.setState({ inv: null }); }
        this.setState({ cmp: null, replyReward: { cc: r.cc, pmCC: rOrigin, name: r.name, first: firstMark } });
        if (this.state.screen === "deliveryMap" && !this.state.dest) { this.go("mailbox", { sheet: null, mbTab: "sent" }); this.refreshMail(); }
        return;
      }
      const cc = c.country;
      // the session and the profile, made now if this is the first letter
      const me = await this.ensureMe(c);
      let toId: string | null = c.to || null;
      // to a cat pal you already have (picked on the preview): in your latest thread with them — no one to find
      if (toId) {
        const ths = (this.state.threads as Thread[]).filter((t) => this.otherOf(t).id === toId);
        const lastOf = (t: Thread) => (this.state.letters as Letter[]).filter((l) => l.thread_id === t.id).slice(-1)[0]?.created_at || t.created_at;
        let th = ths.sort((a, b) => (lastOf(a) < lastOf(b) ? 1 : -1))[0];
        // (the friend whose link I accepted) our thread isn't there yet: made now that I have a profile
        if (!th && readPending()?.id === toId) {
          try { await api.linkMyPals(); } catch (_) { /* below says it */ }
          await this.refreshMail();
          th = (this.state.threads as Thread[]).find((t) => !t.moment_id && this.otherOf(t).id === toId);
          if (!th) { back({ step: 3, err: this.tx("palNotReady", { name: readPending()?.name || this.tx("palAFriend") }) }); return; }
        }
        if (!th) { back({ step: 3, err: this.tx("cpToGone") }); return; }
        const o = this.otherOf(th), firstMark = !this.wroteBackTo(originOf(o));
        this.draftBlob = dataUrlToBlob(c.photo);
        this.setState({ pendingMoment: null, threadId: th.id, draft: c.text.trim().slice(0, 500), draftPhoto: c.photo, stamp: c.stamp || 0, draftPublic: false, sendErr: "" });
        await this.sendLetter();
        if (this.state.sendErr) { back({ err: this.state.sendErr }); return; }
        clearDraft();
        this.setState({ cmp: null, replyReward: { cc: o.country, pmCC: originOf(o), name: o.nickname, first: firstMark } });
        if (this.state.screen === "deliveryMap" && !this.state.dest) { this.go("mailbox", { sheet: null, mbTab: "sent" }); this.refreshMail(); }
        return;
      }
      const text = (c.text || "").trim().slice(0, 500);
      // a first letter: to Sophie & Tori (the operator), whose welcome comes back — once, written by the server
      const opThread = !toId ? await api.welcomeThread().catch(() => null) : null;
      if (opThread) {
        await this.refreshMail();
        this.setState({ firstTrip: !(this.state.letters as Letter[]).some((l) => l.sender_id === me.id) });
        this.draftBlob = c.photo ? dataUrlToBlob(c.photo) : null;
        this.setState({ pendingMoment: null, threadId: opThread, draft: text, draftPhoto: c.photo || null, stamp: c.stamp || 0, draftPublic: false, sendErr: "" });
        await this.sendLetter();
        if (this.state.sendErr) { back({ err: this.state.sendErr }); return; }
        clearDraft();
        this.setState({ cmp: null });
        if (this.state.screen === "deliveryMap" && !this.state.dest) { this.go("mailbox", { sheet: null, mbTab: "sent" }); this.refreshMail(); }
        return;
      }
      // "Meet a new CatPal": found on the server — a real member who said yes to matching (from another country first;
      // someone who hasn't had a letter yet, here lately, with the fewest letters waiting on them; then at random) —
      // or, with no one yet, kept there till someone can take it. Sent only now (Send was pressed); the same letter
      // (its clientId) asked again gets back what happened to it, so a retry never sends it twice.
      const clientId = c.clientId || newId();
      if (!c.clientId) this.setCmp({ clientId });
      const photoPath = c.photo ? await api.uploadOutboxPhoto(me.id, clientId, await toUploadJpeg(dataUrlToBlob(c.photo))) : null;
      const allowSame = !!this.homeOk; this.homeOk = false;
      // (Plus) a country picked, or "a cat like mine": the server finds one there (only there — no one: nothing sent)
      const want: { country?: string | null; similar?: boolean } = (plan.plus && c.match) || {};
      let res: api.MatchResult;
      if (want.country || want.similar) {
        try { res = await api.sendToChosenCatpal(clientId, text || null, photoPath, c.stamp || 0, want.country || null, want.similar ? (this.state.myTraits as string[]) : null); }
        catch (e) { if (api.isMissingFeature(e)) { back({ step: 3, err: this.tx("cpToNotReady") }); return; } throw e; }
        if (res.status === "none_in_country") { back({ step: 3, err: this.tx("cpToNoneIn", { place: countryName(want.country || "", (LANG_LIST.find((x) => x[0] === this.L) || LANG_LIST[0])[2]) }) }); return; }
      } else res = await api.sendToNewCatpal(clientId, text || null, photoPath, c.stamp || 0, allowSame);
      // only someone from my own country: asked first (nothing is sent until I say so)
      if (res.status === "ask_same_country") { this.setState((p) => ({ homeAsk: { cc: originOf(me) }, cmp: p.cmp && { ...p.cmp, busy: false, step: 3 } })); return; }
      if (res.status === "already_waiting") { back({ step: 3, err: this.tx("mtAlreadyWaiting"), startOver: true }); return; }
      if (res.status === "waiting") {
        // kept on the server till someone can take it: said so (and how I'll hear of it)
        clearDraft();
        this.setState({ cmp: null, waitingPal: true });
        this.loadWaiting();
        return;
      }
      if (res.status !== "matched" || !res.thread_id) { back({ step: 3, err: this.tx("mtFailed") }); return; }
      clearDraft();
      this.setState({ cmp: null, firstTrip: false });
      await this.refreshMail();
      markFlown(res.letter_id || "");
      const theirMoment = (this.state.mapMoments as MomentCard[]).find((m) => m.user_id === res.matched_with);
      this.playDelivery({ uid: res.matched_with || "", name: res.nickname || "", cc: res.country || "", photo: theirMoment ? api.momentPhotoUrl(theirMoment.photo_path) : "" }, true);
      if (!this.state.dest) { this.go("mailbox", { sheet: null, mbTab: "sent" }); }
    } catch (e) {
      console.error("cmpSend", e);   // (where it went wrong: the stack, in the browser's console)
      back({ err: api.errorText(e) });
    } finally {
      this.sendExtras = null;
      this.cmpSending = false;
    }
  }
  // ---------------------------------------------------------------- a letter to a friend, by link
  // "Invite a friend" (the Map's, when there's no one to match yet): the sealed
  // letter is kept as an invite with a link to share. It is not delivered — no thread, no letter, no stamp or postmark
  // — until the friend opens it and writes back (claim_invite). One link per letter (its clientId), however many taps.
  async cmpInvite() {
    const c = this.state.cmp;
    if (!c || c.reply || this.cmpSending) return;
    this.cmpSending = true;
    this.setState((p) => ({ screen: "compose", noPal: false, cmp: p.cmp && { ...p.cmp, step: 3, busy: true, inviting: true, err: "" } }));
    try {
      const me = await this.ensureMe(c);
      const photo = c.photo ? await toUploadJpeg(dataUrlToBlob(c.photo)) : null;
      const inv = await api.createInvite(me.id, c.clientId || newId(), { body: (c.text || "").trim().slice(0, 500) || null, stamp: c.stamp || 0, sign: this.cmpSignName(c) || me.nickname, kind: c.kind || "my_cat" }, photo);
      clearDraft();   // it's gone as a link now (kept in Sent, as "link shared"), not a draft
      this.setState((p) => ({ cmp: p.cmp && { ...p.cmp, busy: false, inviting: false, err: "", step: 4, invite: { id: inv.id, token: inv.token, photo_path: inv.photo_path, url: inviteUrl(inv.token), copied: false } } }));
      this.loadInvites();
    } catch (e) {
      this.setState((p) => ({ cmp: p.cmp && { ...p.cmp, busy: false, inviting: false, err: api.isMissingFeature(e) ? this.tx("ivMissing") : api.errorText(e) } }));
    } finally { this.cmpSending = false; }
  }
  /** the link, to a friend: the device's share sheet where there is one (WhatsApp, Instagram DM, KakaoTalk…), else copied */
  async shareInvite() {
    const inv = this.state.cmp?.invite; if (!inv) return;
    // (the link alone: nothing else goes with it)
    if (typeof navigator !== "undefined" && (navigator as any).share) {
      try { await (navigator as any).share({ url: inv.url }); return; } catch (e: any) { if (e && e.name === "AbortError") return; }
    }
    this.copyInvite();
  }
  async copyInvite() {
    const inv = this.state.cmp?.invite; if (!inv) return;
    let ok = false;
    try { await navigator.clipboard.writeText(inv.url); ok = true; } catch (_) {
      try { const t = document.createElement("textarea"); t.value = inv.url; t.style.position = "fixed"; t.style.opacity = "0"; document.body.appendChild(t); t.select(); ok = document.execCommand("copy"); t.remove(); } catch (__) { ok = false; }
    }
    this.setState((p) => ({ cmp: p.cmp && p.cmp.invite && { ...p.cmp, err: ok ? "" : this.tx("ivCopyFail"), invite: { ...p.cmp.invite, copied: ok } } }));
  }
  /** Sent › a letter sent as a link: its link again (to share or cancel) */
  openInviteCard(inv: api.Invite) {
    const me = this.state.me; if (!me) return;
    const cmp = { step: 4, text: inv.body || "", photo: inv.photo_path ? api.invitePhotoUrl(inv.photo_path) : "", catName: inv.sign || "", penName: inv.sign || "", kind: inv.cat_kind, country: me.country, stamp: inv.stamp || 0,
      open: true, busy: false, err: "", invite: { id: inv.id, token: inv.token, photo_path: inv.photo_path, url: inviteUrl(inv.token), copied: false, opened: !!inv.opened_at } };
    this.go("compose", { sheet: null, cmp });
  }
  async revokeInvite() {
    const inv = this.state.cmp?.invite; if (!inv || !window.confirm(this.tx("ivConfirmCancel"))) return;
    try { await api.revokeInvite(inv); this.setState((p) => ({ invites: p.invites.filter((x) => x.id !== inv.id) })); this.go("mailbox", { sheet: null, mbTab: "sent", cmp: null }); }
    catch (e) { this.setCmp({ err: api.errorText(e) }); }
  }
  /** no one to match: keep the letter (as it was, sealed and ready) for later — Home has it ("Continue my letter") */
  saveForLater() {
    const c = this.state.cmp; if (c) writeDraft({ ...c, step: 3, open: false, busy: false, err: "" });
    this.homeOk = false;
    this.go("home", { sheet: null, noPal: false, homeAsk: null });
  }
  /** no one to send to just now: look again (the letter as it is) */
  cmpRetry() { this.setState({ noPal: false }); this.cmpSend(); }
  /** only someone in your own country: yes, to them */
  cmpSendHome() { this.homeOk = true; this.setState({ homeAsk: null }); this.cmpSend(); }
  /** a friend, by my personal link (never in the way of a letter: offered after one, and in the Mailbox) */
  openPalInvite() { loadKakao(); this.go("palStart", { sheet: null, palShare: { phase: "idle", later: true, back: this.cur } }); }

  // ---------------------------------------------------------------- a letter that came to you by link
  /** read it (no sign-in needed); then the envelope to open. A reply being written to it before (a reload, signing in) comes back. */
  async loadInvite() {
    const inv = this.state.inv; if (!inv) return;
    this.setState({ inv: { ...inv, phase: "loading" } });
    try {
      const d = await api.readInvite(inv.token);
      this.setState({ inv: { token: inv.token, phase: d && d.status === "ok" ? "ready" : "gone", d } });
      const saved = readJSON(INV_DRAFT);
      if (d && d.status === "ok" && saved && saved.reply && saved.reply.invite === inv.token && saved.open && !d.mine && !d.claimed_by_me) {
        this.go("compose", { sheet: null, cmp: { ...saved, busy: false, err: "" } });
      }
    } catch (e) {
      this.setState({ inv: { ...inv, phase: "error", err: api.isMissingFeature(e) ? this.tx("ivMissing") : api.errorText(e) } });
    }
  }
  /** "Write back": the usual letter (in reply), to the one who sent it; signing in happens as it's sent */
  async inviteWriteBack() {
    const inv = this.state.inv, d = inv && inv.d; if (!d || d.status !== "ok" || d.mine) return;
    // written back before (this same person): on in their thread, as any letter
    if (d.claimed_by_me && d.thread_id) {
      await this.refreshMail();
      const l = [...(this.state.letters as Letter[])].reverse().find((x) => x.thread_id === d.thread_id && x.sender_id !== this.state.me?.id);
      dropInviteParam(); this.setState({ inv: null });
      if (l) this.writeBack(l); else this.go("mailbox", { sheet: null, mbTab: "received" });
      return;
    }
    const saved = readJSON(INV_DRAFT), me = this.state.me, cat = catInfo(me, this.state.mine);
    const cmp = saved && saved.reply && saved.reply.invite === inv.token ? { ...saved, open: true, busy: false, err: "" } : {
      step: 1, text: "", photo: "", catName: me ? cat.name : "", penName: "", kind: "my_cat", country: me?.country || guessCountry() || "", stamp: Math.floor(Math.random() * STAMPS.length), open: true, busy: false, err: "",
      reply: { invite: inv.token, name: d.sender_nickname || "", cc: d.sender_country || "", photo: d.photo_path ? api.invitePhotoUrl(d.photo_path) : "", said: (d.body || "").trim() } };
    writeDraft(cmp);
    this.go("compose", { sheet: null, cmp });
    this.pushLetterStep();
  }
  // ---------------------------------------------------------------- "start with a friend?" (a personal cat pal link)
  /** "Invite a friend": my personal link (a session is made for it if there isn't one — no form), then the device's
   *  share sheet; where there's none (or it can't open now), the link to copy. Sharing connects no one: only the
   *  friend's accepting does, and nothing here waits for it. */
  async palInviteShare() {
    const p = this.state.palShare || {};
    if (p.phase === "making") return;
    let url = p.url;
    if (!url) {
      // no profile yet: your cat's name and country first — made with the link, so a friend who accepts it can write
      // to you at once (a thread needs both of you to have one)
      const needMe = !this.state.me, name = (p.name || "").trim(), cc = p.cc || guessCountry() || "";
      if (needMe && (!name || !cc)) { this.setState({ palShare: { ...p, err: this.tx("palNeedName") } }); return; }
      this.setState({ palShare: { ...p, phase: "making", err: "" } });
      try {
        if (!(await api.currentUserId())) await api.signInAnonymously();
        if (needMe) await this.ensureMe({ kind: "my_cat", catName: name, country: cc });
        url = palUrl(await api.myPalInvite());
      } catch (e) {
        this.setState({ palShare: { ...p, phase: "idle", err: api.isMissingFeature(e) ? this.tx("palMissing") : api.errorText(e) } });
        return;
      }
    }
    // (KakaoTalk's card has a title and a line; everywhere else, the link alone — copied or shared, nothing else with it)
    const title = this.tx("palShareTitle");
    this.setState({ palShare: { ...this.state.palShare, phase: "ready", url } });
    // KakaoTalk, as a card with a button to the link (when the app has a Kakao key); the link stays here to copy too
    if (kakaoConfigured && await shareKakao({ title, description: this.tx("palShareText"), button: this.tx("palShareButton"), url, imageUrl: location.origin + "/og-image.jpg" })) return;
    if (typeof navigator !== "undefined" && (navigator as any).share) {
      try { await (navigator as any).share({ url }); this.setState({ palShare: { ...this.state.palShare, sent: true } }); return; }
      catch (e: any) { if (e && e.name === "AbortError") return; /* couldn't open now (no gesture left): the link shows, with its buttons */ }
    }
    this.setState({ palShare: { ...this.state.palShare, noSheet: !(navigator as any).share } });
  }
  async palCopy() {
    const p = this.state.palShare; if (!p?.url) return;
    let ok = false;
    try { await navigator.clipboard.writeText(p.url); ok = true; } catch (_) {
      try { const t = document.createElement("textarea"); t.value = p.url; t.style.position = "fixed"; t.style.opacity = "0"; document.body.appendChild(t); t.select(); ok = document.execCommand("copy"); t.remove(); } catch (__) { ok = false; }
    }
    this.setState({ palShare: { ...p, copied: ok, sent: p.sent || ok, err: ok ? "" : this.tx("ivCopyFail") } });
  }
  /** on to Home (as from the story before) */
  palStartDone() { const back = this.state.palShare?.back; this.go(back === "compose" && this.state.cmp ? "compose" : back === "mailbox" ? "mailbox" : "home", { sheet: null, palShare: null }); }

  /** a friend's link: who invited you (their cat's name and country, once they have them) */
  async loadPalInvite() {
    const inv = this.state.palInv; if (!inv) return;
    try {
      const d = await api.readPalInvite(inv.token);
      this.setState({ palInv: { ...inv, phase: d && d.status === "ok" ? (d.linked ? "accepted" : "ready") : d && d.status === "mine" ? "mine" : "gone", d } });
    } catch (e) {
      this.setState({ palInv: { ...inv, phase: "error", err: api.isMissingFeature(e) ? this.tx("palMissing") : api.errorText(e) } });
    }
  }
  /** a letter with no one picked goes to Sophie & Tori: the welcome is set up, I'm not the operator, and no letter
   *  of mine has gone to them yet */
  firstToOperator() {
    const cfg = this.state.cfg, me = this.state.me, op = cfg?.operator_id;
    if (!cfg?.welcome_ready || !op) return false;
    if (!me) return true;
    if (me.id === op) return false;
    const mine = [...(this.state.letters as Letter[]), ...(this.state.inbound || []).map((x: { l: Letter }) => x.l)];
    return !(this.state.threads as Thread[]).some((t) => (t.starter_id === op || t.owner_id === op) && mine.some((l) => l.thread_id === t.id && l.sender_id === me.id));
  }
  // ---------------------------------------------------------------- the account: email, settings, the letter link
  authSub: any; touchT: any; openDone = false;
  async loadCfg() { const cfg = await api.publicConfig(); this.setState({ cfg }); }
  /** here from the "confirm your email" link: said so (and whether replies will be emailed), over my letters —
   *  the ones I've had, or (none yet) the ones I sent, the letter waiting for a CatPal among them. Once. */
  confirmNoted = false;
  async afterConfirmLink() {
    if (this.confirmNoted || !["email_change", "signup"].includes(AUTH_LINK_TYPE) || !this.state.me) return;
    this.confirmNoted = true;
    await this.loadAccount();
    if (!this.state.account?.confirmed) return;
    await this.loadSettings().catch(() => {});
    await this.loadWaiting().catch(() => {});
    await this.refreshMail();
    const me = this.state.me, got = (this.state.letters as Letter[]).some((l) => l.sender_id !== me?.id);
    this.go("mailbox", { sheet: null, mbTab: got ? "received" : "sent" });
    this.openAccount("settings", this.tx(this.state.settings?.notify_letters ? "acConfirmedNotify" : "acConfirmed"));
  }
  async loadAccount() { try { this.setState({ account: await api.myAccount() }); } catch (_) { /* as it was */ } }
  async loadSettings() {
    const me = this.state.me; if (!me) return;
    let settings = await api.mySettings(me.id);
    // (matching is what CatPal is for: a saved account that had turned it off, back on — there's no "off" any more)
    if (settings && !settings.match_opt_in && this.state.account?.confirmed) settings = await api.saveMySettings({ match: true }).catch(() => settings);
    this.setState({ settings });
  }
  async loadWaiting() {
    if (!this.state.me) return;
    const waiting = await api.myWaitingLetter();
    // (its own photo, as the letter was written — kept in my outbox till a CatPal takes it)
    const p = waiting?.photo_path;
    const got = p && !this.state.urls[p] ? await api.letterPhotoUrls([p]).catch(() => ({})) : {};
    this.setState((s) => ({ waiting, urls: { ...s.urls, ...got } }));
  }
  /** where a sign-in / confirm link brings you back: here, with the letter you came for (no token in it, ever) */
  authRedirect() { return location.origin + location.pathname + (OPEN_LETTER ? "?open=" + OPEN_LETTER : ""); }
  /** "Open your letter" (an email's link): that letter — read if it's to me and has landed, my letters with them if
   *  it's mine; on its way still: the mailbox, where it's coming. Once. */
  openFromLink() {
    if (!OPEN_LETTER || this.openDone || !this.state.me) return;
    this.openDone = true; dropOpenParam();
    const l = (this.state.letters as Letter[]).find((x) => x.id === OPEN_LETTER), me = this.state.me;
    const coming = (this.state.inbound || []).some((x: { l: Letter }) => x.l.id === OPEN_LETTER);
    if (l && l.sender_id !== me.id) { this.go("mailbox", { sheet: null, mbTab: "received", openReq: l.id }); return; }   // (opened there, as a tap opens it)
    if (l) { this.openThread(l.thread_id); return; }
    if (coming) { this.go("mailbox", { sheet: null, mbTab: "received" }); return; }
    // not in this account's mailbox (another account, or gone): said so — nobody else's letter is ever shown
    this.setState({ openErr: this.tx("acOpenNotHere") });
    this.openAccount(this.state.account?.confirmed ? "settings" : "signin", this.tx("acOpenNotHere"));
  }
  /** the account sheet: sign up (keep these letters, with an email), sign in (an account from before), or settings */
  /** `after`: "mailbox" — (from the wait for a first CatPal) once the email's in, or the sheet's closed, on to the mailbox */
  openAccount(mode?: "register" | "signin" | "settings", note = "", after: "" | "mailbox" = "") {
    const a = this.state.account, st = this.state.settings, me = this.state.me;
    const m = mode || (a?.confirmed ? "settings" : "register");
    this.setState({ acct: { mode: m, note, email: a?.pendingEmail || "", notify: st ? st.notify_letters : false, match: st ? st.match_opt_in : false,
      busy: false, err: "", sent: "", after } });
  }
  /** the letter I sent last (in the last few minutes): its flight as the server set it (deliver_at), or null */
  lastTripMs(): number | null {
    const me = this.state.me; if (!me) return null;
    let last: Letter | null = null;
    for (const l of this.state.letters as Letter[]) if (l.sender_id === me.id && l.deliver_at && (!last || l.created_at > last.created_at)) last = l;
    if (!last || Date.now() - new Date(last.created_at).getTime() > 10 * 60e3) return null;
    return Math.max(0, new Date(last.deliver_at as string).getTime() - new Date(last.created_at).getTime());
  }
  /** off the wait for a first CatPal, to the mailbox (where the letter waits, in Sent) */
  waitToMailbox() { this.setState({ waitingPal: false }); this.go("mailbox", { sheet: null, mbTab: "sent" }); }
  setAcct(patch: any) { this.setState((p) => ({ acct: p.acct && { ...p.acct, ...patch } })); }
  async acctSubmit() {
    const a = this.state.acct; if (!a || a.busy) return;
    const email = (a.email || "").trim().toLowerCase();
    if (!EMAIL_RE.test(email)) { this.setAcct({ err: this.tx("emBad") }); return; }
    this.setAcct({ busy: true, err: "" });
    try {
      if (a.mode === "signin") {
        await api.sendSignInLink(email, this.authRedirect());
        this.setAcct({ busy: false, sent: this.tx("acSentSignIn", { email }) });
        return;
      }
      // signing up: this account, as it is (its letters and photos), with this email. Its choices are kept now; the
      // address counts only once its link is opened (no email goes to an address nobody confirmed)
      if (!(await api.currentUserId())) await api.signInAnonymously();
      const me = this.state.me;
      // (saving my letters = other CatPals can be matched to write to me — what CatPal is for; the sheet says so)
      const settings = await api.saveMySettings({ notify: !!a.notify, match: true }).catch(() => null);
      if (settings) this.setState({ settings });
      await api.linkEmail(email, this.authRedirect());
      await this.loadAccount();
      this.setAcct({ busy: false, sent: this.tx("acSentConfirm", { email }) });
      // (asked for on the wait for a first CatPal: the email's in — on to the mailbox, "check your email" kept over it)
      if (a.after === "mailbox") this.waitToMailbox();
    } catch (e: any) {
      const m = String(e?.message || "");
      // an address with an account already: sign in to that one instead
      if (/already|registered|exists/i.test(m)) { this.setAcct({ busy: false, mode: "signin", err: this.tx("acTaken") }); return; }
      if (/signups not allowed|user not found|not found/i.test(m)) { this.setAcct({ busy: false, err: this.tx("acNoAccount") }); return; }
      this.setAcct({ busy: false, err: api.errorText(e) });
    }
  }
  /** a setting, changed (settings: kept at once) */
  async acctToggle(key: "notify") {
    const a = this.state.acct; if (!a) return;
    const on = !a[key]; this.setAcct({ [key]: on, err: "" });
    if (a.mode !== "settings") return;
    try { const settings = await api.saveMySettings({ notify: on }); this.setState({ settings }); }
    catch (e) { this.setAcct({ [key]: !on, err: api.errorText(e) }); }
  }
  // ---- master controls (for testing): held Passport in the dock opens them. Every action is checked by the server
  // (supabase/fix-2026-11-16-master-controls.sql): only an account unlocked with the master code can use them.
  openMaster() {
    try { (navigator as any).vibrate?.(25); } catch (_) {}
    this.setState({ master: { loading: true, state: null, missing: false, code: "", busy: "", msg: "", err: "", to: this.state.me?.id || "", cc: "" } });
    this.masterLoad();
  }
  setMaster(patch: any) { this.setState((p) => ({ master: p.master && { ...p.master, ...patch } })); }
  async masterLoad() {
    if (!this.state.me || !(await api.currentUserId())) { this.setMaster({ loading: false, state: null, err: "Open CatPal on this device first (write a first letter), then unlock." }); return; }
    try {
      const state = await api.masterState();
      this.setState({ tester: !!state });
      this.setMaster({ loading: false, state, missing: false, to: this.state.master?.to || state?.me || "" });
    } catch (e: any) {
      const missing = /master_state|could not find the function|does not exist/i.test(e?.message || "");
      this.setMaster({ loading: false, state: null, missing, err: missing ? "" : api.errorText(e) });
    }
  }
  /** one master action: busy on its button, what came of it said, everything looked at again */
  async masterDo(key: string, fn: () => Promise<any>, said: (r: any) => string) {
    if (this.state.master?.busy) return;
    this.setMaster({ busy: key, msg: "", err: "" });
    try {
      const r = await fn();
      this.setMaster({ busy: "", msg: said(r) });
      await this.masterLoad(); this.refreshMail();
    } catch (e) { this.setMaster({ busy: "", err: api.errorText(e) }); }
  }
  async masterUnlock() {
    const code = (this.state.master?.code || "").trim(); if (!code) return;
    if (!this.state.me) { this.setMaster({ err: "Open CatPal on this device first (write a first letter), then unlock." }); return; }
    this.masterDo("unlock", () => api.masterUnlock(code), (ok) => (ok ? "Unlocked on this account." : "That isn't the code."));
    this.setMaster({ code: "" });
  }
  /** a sample screen, or the story again: the app opened again with that in its address */
  masterGo(q: string) { location.href = location.pathname + q; }
  /** a new visitor on this device (a kiosk, a shared phone): signed out, and everything this device kept is cleared */
  async startOver() {
    if (!confirm(this.tx("acStartOverQ"))) return;
    await disableReplyNotifications(api.removePushDevice).catch(() => {});   // (no more of that account's letters here)
    try { await api.signOut(); } catch (_) { /* cleared below all the same */ }
    try { localStorage.clear(); sessionStorage.clear(); } catch (_) {}
    location.href = location.pathname;
  }
  async acctSignOut() {
    if (!confirm(this.tx("acSignOutQ"))) return;
    await disableReplyNotifications(api.removePushDevice).catch(() => {});   // (no more of that account's letters here)
    await api.signOut();
    try { ["catpal-auth", "cp-onboarded", "cp-cat-name", "cp-letter-draft", HAS_MAIL, PAL_PENDING].forEach((k) => localStorage.removeItem(k)); } catch (_) {}
    location.href = location.pathname;
  }
  /** after Sophie & Tori's welcome: a letter to a real CatPal — the first letter's photo and words to start from (to
   *  change or keep), sent only when Send is pressed */
  async meetFirstCatPal() {
    const me = this.state.me; if (!me) return;
    const mine = (this.state.letters as Letter[]).filter((l) => l.sender_id === me.id && l.kind !== "welcome").sort((a, b) => (a.created_at < b.created_at ? -1 : 1))[0];
    let photo = "";
    try { const u = mine?.photo_path ? this.state.urls[mine.photo_path] : ""; if (u) { const b = await (await fetch(u)).blob(); photo = await new Promise<string>((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result)); r.onerror = rej; r.readAsDataURL(b); }); } } catch (_) { photo = ""; }
    const cat = catInfo(me, this.state.mine);
    const cmp = { step: 1, text: (mine?.body || "").slice(0, 500), photo, catName: cat.name || me.nickname, penName: "", kind: "my_cat", clientId: newId(), to: null, country: me.country, stamp: Math.floor(Math.random() * STAMPS.length), waiting: false, open: true, busy: false, err: "", meet: true };
    writeDraft(cmp);
    this.setState({ reading: null, replyReward: null, noPal: false, waitingPal: false });
    this.go("compose", { sheet: null, cmp });
    this.pushLetterStep();
  }
  /** no more letters from them (and none from me to them); their letters out of view */
  async blockPal(other: string, name: string) {
    const me = this.state.me; if (!me || !other) return;
    if (!confirm(this.tx("blConfirm", { name }))) return;
    try { await api.blockUser(me.id, other); this.setState((p) => ({ blocks: [...p.blocks, other], reading: null })); await this.refreshMail(); }
    catch (e) { alert(api.errorText(e)); }
  }
  /** "Accept": a session if there isn't one (no form), then the link — you're cat pals; your thread comes as soon as you both have a profile */
  async palAccept() {
    const inv = this.state.palInv; if (!inv || inv.phase !== "ready" || inv.busy) return;
    this.setState({ palInv: { ...inv, busy: true, err: "" } });
    try {
      if (!(await api.currentUserId())) await api.signInAnonymously();
      const thread = await api.acceptPalInvite(inv.token);
      const d = inv.d;
      // (only when they have a profile: else there's no one to write to yet — "still getting ready")
      if (d && d.inviter_id && d.ready) try { localStorage.setItem(PAL_PENDING, JSON.stringify({ id: d.inviter_id, name: d.nickname || "", cc: d.country || "", photo: d.photo_path ? api.momentPhotoUrl(d.photo_path) : "" })); } catch (_) { /* fine */ }
      dropPal();
      this.setState({ palInv: { ...this.state.palInv, busy: false, phase: "accepted", thread } });
      if (this.state.me) await this.refreshMail();
    } catch (e) {
      this.setState({ palInv: { ...this.state.palInv, busy: false, err: api.errorText(e) } });
    }
  }
  /** "Send the first letter": the usual letter paper, to them — in your thread if it's there, else it's made as it's sent */
  palFirstLetter() {
    const inv = this.state.palInv, d = inv?.d; if (!d) return;
    const me = this.state.me;
    const th = me ? (this.state.threads as Thread[]).find((t) => !t.moment_id && this.otherOf(t).id === d.inviter_id) : null;
    this.setState({ palInv: null });
    if (th) { this.setState({ threadId: th.id, pendingMoment: null }); this.writeIn(); return; }
    const cat = catInfo(me, this.state.mine);
    const cmp = { step: 1, text: "", photo: "", catName: me ? cat.name : "", penName: "", kind: "my_cat", country: me?.country || guessCountry() || "", stamp: Math.floor(Math.random() * STAMPS.length), waiting: false, open: true, busy: false, err: "",
      reply: { pal: d.inviter_id, threadId: null, name: d.nickname || "", cc: d.country || "", photo: d.photo_path ? api.momentPhotoUrl(d.photo_path) : "", said: "" } };
    this.go("compose", { sheet: null, cmp });
    this.pushLetterStep();
  }
  /** not now: on into the app (the link can be opened again) */
  palLater() { dropPal(); this.go("home", { sheet: null, palInv: null }); }

  /** out of the letter-by-link page, into the app */
  leaveInvite() { dropInviteParam(); this.setState({ inv: null }); this.go("home", { sheet: null }); }

  /** Cat Map: open one moment as a letter (same envelope-opening motion). */
  openMoment(m: MomentCard) {
    this.setState({ viewMoment: m, openFx: { phase: "opening", kind: "moment", key: Date.now() } });
    this.timers.push(setTimeout(() => this.setState((p) => ({ openFx: p.openFx && { ...p.openFx, phase: "open" } })), 1750));
  }
  nextToday() {
    const n = this.state.feed.length; if (n < 2) return;
    this.setState((p) => ({ todayIdx: (p.todayIdx + 1) % n, openFx: { phase: "opening", kind: "moment", key: Date.now() } }));
    this.timers.push(setTimeout(() => this.setState((p) => ({ openFx: p.openFx && { ...p.openFx, phase: "open" } })), 1750));
  }
  otherOf(t: Thread): Profile { const me = this.state.me; return t.starter_id === me.id ? t.owner : t.starter; }

  tx(k, v?) {
    const L = this.L || "en", D = this.I18N[L] || this.I18N.en, DE = this.I18N.en;
    let s = D[k] ?? DE[k] ?? k;
    if (v) {
      // "{name:이/가}": the name with the particle that fits it ("보리가", "구름이")
      s = s.replace(/\{(\w+):([^/{}]+)\/([^{}]+)\}/g, (all, n, a, b) => (n in v ? String(v[n]) + josa(String(v[n]), a, b) : all));
      for (const n in v) s = s.split("{" + n + "}").join(String(v[n]));
    }
    return s;
  }

  renderVals() {
    const st = this.state;
    const LANGS = LANG_LIST;
    const propLang = (LANGS.find((x) => x[1] === this.props.language) || LANGS[0])[0];
    const L = st.lang ?? propLang;
    this.L = L;
    const LOC = (LANGS.find((x) => x[0] === L) || LANGS[0])[2];
    // dates, one way everywhere (./community/dates): a day for details, "5분 전" in lists for the last 24 hours
    const day = (iso) => fmtDate(iso, L, LOC), when = (iso) => fmtListTime(iso, L, LOC);
    const tx = (k, v?) => this.tx(k, v);
    const cName = (cc) => countryName(cc, LOC);
    const fmt = (n) => n.toLocaleString("en-US");
    const km = (a, b) => { const d = distanceKm(a, b); return d == null ? "" : fmt(d) + " km"; };
    // how long, said simply: "10시간 30분" / "10 h 30 min" (`step`: rounded to that many minutes, for an estimate)
    const eta = (ms: number, step = 1) => { const m = Math.max(step, Math.round(ms / 60000 / step) * step), h = Math.floor(m / 60), mm = m % 60;
      return h ? (mm ? tx("tmHM", { h, m: mm }) : tx("tmH", { h })) : tx("tmM", { m: mm }); };
    const left = (l: Letter) => this.arriveAt(l) - Date.now();
    const cur = st.screen ?? "home";
    this.cur = cur;
    const me: Profile | null = st.me;
    // (a sample's reply, signed out: the country and the name it was written with)
    const myName = me ? me.nickname : st.sampleSend ? st.sampleSend.sign : "";
    const myCC = me ? me.country : st.sampleSend ? st.sampleSend.from : "";
    const myOrigin = me ? originOf(me) : myCC;
    const photoOf = (m) => (m && m.photo_path ? api.momentPhotoUrl(m.photo_path) : "");

    // ---- letters, derived
    const letters: Letter[] = st.letters;
    const byThread: Record<string, Letter[]> = {};
    for (const l of letters) (byThread[l.thread_id] = byThread[l.thread_id] || []).push(l);
    // a cat pal by link (accepted) is a pal from the start, letters or not
    const palSet = new Set<string>(st.palThreads || []);
    const threads: Thread[] = me ? st.threads.filter((t) => byThread[t.id] || t.id === st.threadId || palSet.has(t.id)) : [];
    const otherOf = (t) => (t.starter_id === me.id ? t.owner : t.starter);
    const unreadOf = (t) => (byThread[t.id] || []).filter((l) => l.sender_id !== me.id && !l.read_at).length;
    const unread = me ? letters.filter((l) => l.sender_id !== me.id && !l.read_at) : [];
    const landedSample = ARRIVE_SAMPLE && Date.now() >= ARRIVE_AT;
    // "?mbSample=1": the Mailbox's sample letters, three of them new — so Home's mailbox and the nav say so too
    const unreadN = (MB_SAMPLE || MAP_SAMPLE || ARRIVE_SAMPLE ? Math.max(3, unread.length) : unread.length) + (landedSample ? 1 : 0);   // (the samples: the Mailbox's three new ones)
    const threadById = Object.fromEntries(threads.map((t) => [t.id, t]));
    // the operator (Sophie & Tori): a first letter goes to them — till one of mine has (their welcome comes back once)
    const opId: string | null = st.cfg?.operator_id || null;
    const firstToOp = this.firstToOperator();
    // People I've exchanged letters with, newest activity first.
    const pals: { p: Profile; threads: Thread[]; last: string; first: string; wroteMe: Letter | null; iWrote: boolean; n: number; photo: string }[] = [];
    for (const t of threads) {
      const o = otherOf(t), ls = byThread[t.id] || [];
      if (!ls.length && !palSet.has(t.id)) continue;
      let e = pals.find((x) => x.p.id === o.id);
      if (!e) pals.push((e = { p: o, threads: [], last: "", first: ls[0]?.created_at || t.created_at, wroteMe: null, iWrote: false, n: 0, photo: "" }));
      e.threads.push(t); e.n += ls.filter((l) => l.kind !== "welcome").length;   // (the automatic welcome isn't an exchange)
      if (ls.length && ls[ls.length - 1].created_at > e.last) e.last = ls[ls.length - 1].created_at;
      if (!e.last) e.last = t.created_at;
      if (ls.length && ls[0].created_at < e.first) e.first = ls[0].created_at;
      if (ls.some((l) => l.sender_id === me.id)) e.iWrote = true;
      for (const l of ls) if (l.sender_id !== me.id && l.read_at && l.kind !== "welcome" && (!e.wroteMe || l.created_at < e.wroteMe.created_at)) e.wroteMe = l;
      if (!e.photo && t.moment && t.moment.photo_path && t.owner_id === o.id) e.photo = photoOf(t.moment);
    }
    pals.sort((a, b) => (a.last < b.last ? 1 : -1));
    const latestThreadWith = (uid) => { const e = pals.find((x) => x.p.id === uid); if (!e) return null; return e.threads.slice().sort((a, b) => { const la = (byThread[a.id] || []).slice(-1)[0], lb = (byThread[b.id] || []).slice(-1)[0]; return (la?.created_at || "") < (lb?.created_at || "") ? 1 : -1; })[0]; };
    const palRows = pals.map((e) => ({
      id: e.p.id, slot: "pal-" + e.p.id, img: e.photo, name: e.p.nickname, flag: flagOf(e.p.country), city: cName(e.p.country), dist: km(myCC, e.p.country),
      meta: tx("palMeta", { n: e.n, since: day(e.first) }),
      open: () => { const t = latestThreadWith(e.p.id); t && this.openThread(t.id); },
      letters: (ev) => { ev && ev.stopPropagation && ev.stopPropagation(); const t = latestThreadWith(e.p.id); t && this.openThread(t.id); },
    }));

    // ---- current thread
    const thr = st.threadId ? threadById[st.threadId] || st.threads.find((t) => t.id === st.threadId) : null;
    const pending: MomentCard | null = st.pendingMoment;
    const lOther: Profile | null = thr && me ? otherOf(thr) : pending ? { id: pending.user_id, nickname: pending.nickname, country: pending.author_country } : null;
    const lMoment = thr ? thr.moment : pending;
    const lLetters = thr ? byThread[thr.id] || [] : [];

    // ---- feed cards
    const catLabel = (c) => (c === "met_cat" ? tx("metCat") : tx("myCat"));
    const card = (m: MomentCard, i: number) => {
      const own = !!me && m.user_id === me.id;
      const fx = st.likeFx && st.likeFx.id === m.id ? st.likeFx.n : 0;
      return {
        id: m.id, photo: photoOf(m), caption: m.caption, catName: m.cat_name || "", hasCatName: !!m.cat_name, cat: catLabel(m.category),
        who: m.nickname, whoFlag: flagOf(m.author_country), whoCountry: cName(m.author_country),
        where: m.country !== m.author_country ? flagOf(m.country) + " " + cName(m.country) : "", hasWhere: m.country !== m.author_country,
        pm: postmarkOf(m.author_country), stamp: STAMPS[(m.id.charCodeAt(0) + m.id.charCodeAt(1)) % 8],
        likes: m.like_count, liked: m.liked_by_me, likeLabel: tx("like"),
        heartAnim: fx ? "cp-rpop" + (fx % 2 ? "a" : "b") + " .45s cubic-bezier(.34,1.56,.64,1)" : "none",
        burst: fx && m.liked_by_me ? Array.from({ length: 5 }, (_, j) => ({ key: fx + "-" + j, anim: "cp-b" + j + (fx % 2 ? "a" : "b") + " 1.2s cubic-bezier(.2,.7,.3,1) " + j * 45 + "ms both" })) : [],
        like: () => this.toggleLike(m), canLetter: !!me && !own, letter: () => this.letterTo(m), own,
        rot: [-1.2, 0.8, -0.6, 1.1, -0.9, 0.5][i % 6], date: day(m.created_at),
      };
    };

    // ---- nav
    const backMap = { onboard: st.prev === "home" ? "home" : "intro", share: "home", catmap: st.prev === "explore" ? "explore" : "home", mailbox: st.prev === "passport" ? "passport" : "home", map: "passport", camera: st.photoFor === "compose" ? "compose" : st.photoFor === "letter" ? "letters" : st.sharePhoto ? "share" : "home", letters: st.prev && !["letters", "camera", "arrived", "deliveryMap"].includes(st.prev) ? st.prev : "mailbox" };
    // Home is the first-letter page until a first letter has gone; from then on it's the mailbox (and through it your
    // letters: the Mailbox has no tab of its own). Till the mail is in, as it was last time here (so that page doesn't flash up first)
    const mailKnown = st.authReady && (!me || st.mailReady);
    // (once a letter of mine has really gone — by a cat pal's way or by link; a letter begun, or kept for later, isn't one)
    // (any letter either way — or one on its way to me, or a friend by link: Home is the mailbox; someone who's only
    // been written to, e.g. the friend who invited, isn't asked for their "first letter")
    const hmMail = MB_SAMPLE || MAP_SAMPLE || ARRIVE_SAMPLE || (!!me && (letters.length > 0 || (st.inbound || []).length > 0 || (st.palThreads || []).length > 0)) || !!(st.invites || []).length || !!st.waiting || (!mailKnown && readHasMail());
    // Home (your first letter, then your letters) · Map (the globe, countries, the feed and its Top 10) · Passport (your cat, stamps, records)
    const navActive = { home: "home", catmap: "world", explore: "world", mailbox: "home", passport: "mycat", map: "mycat" }[cur];
    const tabs = [
      { id: "home", label: tx("navMail"), count: unreadN, tap: () => { this.go("home", { sheet: null, mbTab: "received" }); this.refreshMail(); if (cur === "home") { this.loadFeed(); this.loadMap(); } } },
      { id: "world", label: tx("navWorld"), tap: () => { this.go("catmap", { sheet: null, cmSel: null, cmRoute: null, cmList: null, cmJourney: null, cmMineSel: null, cmTrip: null }); this.loadMap(); this.loadExplore(); } },
      { id: "mycat", label: tx("navMyCat"), tap: () => { this.go("passport", { sheet: null }); this.loadMine(); this.refreshMail(); this.loadMyPosts(); },
        hold: () => this.openMaster() },   // (held: the master controls, for testing)
    ].map((n) => ({ ...n, on: navActive === n.id, badge: !!n.count }));
    const navItems = [
      { id: "home", label: tx("navHome"), icon: st.hmAnim ? (st.hmAnim % 2 ? "./assets/home.gif" : "./assets/home-b.gif") : "./assets/icon-home.png", iconH: st.hmAnim ? 62 : 44, iconMt: st.hmAnim ? -18 : 0 },
      { id: "mailbox", label: tx("navMailbox"), icon: st.mbAnim ? (st.mbAnim % 2 ? "./assets/mailbox.gif" : "./assets/mailbox-b.gif") : "./assets/mailbox-still.png", count: unread.length },
      { id: "map", label: tx("navMap"), icon: st.mpAnim ? (st.mpAnim % 2 ? "./assets/map.gif" : "./assets/map-b.gif") : "./assets/icon-map-160.png", iconH: st.mpAnim ? 54 : 44, iconMt: st.mpAnim ? -10 : 0 },
      { id: "passport", label: tx("navPassport"), icon: st.ppAnim ? (st.ppAnim % 2 ? "./assets/passport.gif" : "./assets/passport-b.gif") : "./assets/passport-still.png", iconW: 56, iconH: 50, iconMt: -6 },
    ].map((n) => ({ iconW: 44, iconH: 44, iconMt: 0, ...n, tap: () => {
        const t = Date.now();
        if (n.id === "home") { clearTimeout(this.hmT); this.hmT = setTimeout(() => this.setState({ hmAnim: null }), 3000); this.go(n.id, { sheet: null, hmAnim: t }); if (cur === "home") this.loadFeed(); }
        else if (n.id === "map") { clearTimeout(this.mpT); this.mpT = setTimeout(() => this.setState({ mpAnim: null }), 3000); this.go(n.id, { sheet: null, mpAnim: t }); }
        else if (n.id === "passport") { clearTimeout(this.ppT); this.ppT = setTimeout(() => this.setState({ ppAnim: null }), 3000); this.go(n.id, { sheet: null, ppAnim: t }); this.loadMine(); }
        else if (n.id === "mailbox") { clearTimeout(this.mbT); this.mbT = setTimeout(() => this.setState({ mbAnim: null }), 3000); this.go(n.id, { sheet: null, mbAnim: t, mbTab: "received" }); this.refreshMail(); }
      }, weight: navActive === n.id ? 700 : 500, color: navActive === n.id ? "#22304A" : "#a89f8d", opacity: navActive === n.id || !navActive ? 1 : .55, badge: !!n.count }));

    // ---- mailbox cards
    const received = me ? letters.filter((l) => l.sender_id !== me.id).slice().reverse() : [];
    const sentL = me ? letters.filter((l) => l.sender_id === me.id).slice().reverse() : [];
    const mbCards = !me ? [] : (st.mbTab === "sent" ? sentL : received).filter((l) => threadById[l.thread_id]).map((l) => {
      const o = otherOf(threadById[l.thread_id]);
      return st.mbTab === "sent"
        ? { who: tx("toPrefix", { name: o.nickname }), place: flagOf(o.country) + " " + cName(o.country) + (km(myCC, o.country) ? " · " + km(myCC, o.country) : ""), date: day(l.created_at), stamp: STAMPS[l.stamp] || STAMPS[0], pm: postmarkOf(myOrigin), isNew: false, locked: false, open: () => this.openThread(l.thread_id) }
        : { who: tx("fromPrefix", { name: o.nickname }), place: flagOf(o.country) + " " + cName(o.country), date: day(l.created_at), stamp: STAMPS[l.stamp] || STAMPS[0], pm: postmarkOf(originOf(o)), isNew: !l.read_at, locked: false, open: () => this.openThread(l.thread_id) };
    });
    // ---- the Mailbox (MailboxScreen): received letters as envelopes, sent ones as postcards, CatPals as an address book
    const shortDate = (iso) => when(iso);
    const latestMomentOf = (uid) => photoOf((st.mapMoments as MomentCard[]).find((m) => m.user_id === uid) || st.feed.find((m: MomentCard) => m.user_id === uid));
    // (a letter of mine they've answered: a letter of theirs after it, in the same thread, landed)
    const repliedTo = (l: Letter) => (byThread[l.thread_id] || []).some((x) => x.sender_id !== l.sender_id && x.created_at > l.created_at && x.kind !== "welcome");
    const mailOf = (l: Letter, mine: boolean) => {
      const th = threadById[l.thread_id], o = otherOf(th), lp = l.photo_path ? st.urls[l.photo_path] || "" : "";
      return {
        key: l.id, name: o.nickname, flag: flagOf(o.country), country: cName(o.country), date: shortDate(l.created_at), at: l.created_at,
        photo: lp || (mine ? photoOf(st.mine[0]) : latestMomentOf(o.id)) || (th.moment && th.owner_id === o.id ? photoOf(th.moment) : ""),
        stamp: mine ? STAMPS[l.stamp] || STAMPS[0] : l.chosen_stamp != null ? STAMPS[l.chosen_stamp] || stampOf(originOf(o)) : stampOf(originOf(o)), pm: postmarkOf(mine ? myOrigin : originOf(o)),
        // where they're from (the stamp's country), beside where they are (`country`)
        origin: cName(originOf(o)),
        // mine still on its way: when it lands (then delivered, then read)
        isNew: !mine && !l.read_at, status: mine ? (repliedTo(l) ? "replied" : l.read_at ? "read" : left(l) > 0 ? "flying" : "delivered") : "", leftMs: mine ? left(l) : 0,
        statusLabel: mine ? (repliedTo(l) ? tx("stReplied") : l.read_at ? tx("stRead") : left(l) > 0 ? tx("stFlying", { t: eta(left(l)) }) : tx("stDelivered")) : "",
        // to read it (received): the words, when, where from
        id: l.id, cc: o.country, body: l.body || "", dateLong: day(l.created_at), pal: o.id, palPhoto: latestMomentOf(o.id),
        open: mine ? () => this.openThread(l.thread_id) : () => this.openLetter(l),
      };
    };
    const mbReceived = me ? received.filter((l) => threadById[l.thread_id]).map((l) => mailOf(l, false)) : [];
    // on their way to me (not to be opened till they land): where from, and when — a cat pal's name, a new one's country
    const mbInbound = me ? (st.inbound as { l: Letter; at: number }[]).slice().sort((a, b) => a.at - b.at).map(({ l, at }) => {
      const th = st.threads.find((t: Thread) => t.id === l.thread_id); if (!th) return null;
      const o = otherOf(th), known = !!byThread[th.id];
      return { key: l.id, flag: flagOf(o.country), country: cName(o.country), stamp: stampOf(originOf(o)), pm: postmarkOf(originOf(o)), pal: o.id, name: known ? o.nickname : "", palPhoto: known ? latestMomentOf(o.id) : "",
        text: known ? tx("mbInboundFrom", { name: o.nickname }) : tx("mbInboundNew", { country: cName(o.country) }), eta: tx("mbInboundEta", { t: eta(at - Date.now()) }), soon: tx("mbInboundSoon", { t: eta(at - Date.now()) }), leftMs: at - Date.now() };
    }).filter(Boolean) : [];
    // (?arriveSample=1) the sample letter, on its way till it lands (counted down)
    if (ARRIVE_SAMPLE && !landedSample) {
      const t = ARRIVE_AT - Date.now() < 60e3 ? tx("tmS", { s: Math.max(0, Math.ceil((ARRIVE_AT - Date.now()) / 1000)) }) : eta(ARRIVE_AT - Date.now());
      mbInbound.unshift({ key: "s0", flag: flagOf(ARRIVE_LETTER.cc), country: cName(ARRIVE_LETTER.cc), stamp: stampOf(ARRIVE_LETTER.cc), pm: postmarkOf(ARRIVE_LETTER.cc), pal: "", name: ARRIVE_LETTER.name, palPhoto: "",
        text: tx("mbInboundFrom", { name: ARRIVE_LETTER.name }), eta: tx("mbInboundEta", { t }), soon: tx("mbInboundSoon", { t }), leftMs: ARRIVE_AT - Date.now() });
    }
    const sentLetters = me ? sentL.filter((l) => threadById[l.thread_id]).map((l) => mailOf(l, true)) : [];
    // letters gone as links, not delivered yet (no friend has written back): "link shared", or "opened" once looked at
    const linkCards = (st.invites as api.Invite[]).filter((x) => !x.claimed_at && !x.revoked_at && new Date(x.expires_at).getTime() > Date.now()).map((x) => ({
      key: "inv-" + x.id, invite: true, name: tx("mbAFriend"), flag: "🔗", country: tx("mbByLink"), date: shortDate(x.created_at), at: x.created_at,
      photo: x.photo_path ? api.invitePhotoUrl(x.photo_path) : "", status: x.opened_at ? "opened" : "link", statusLabel: tx(x.opened_at ? "stOpened" : "stLink"), open: () => this.openInviteCard(x),
    }));
    const waitCards = st.waiting ? [{ key: "wait-" + st.waiting.id, invite: true, name: tx("mtWaitName"), flag: "🐾", country: tx("stWaitingFor"), date: shortDate(st.waiting.created_at), at: st.waiting.created_at,
      photo: (st.waiting.photo_path && st.urls[st.waiting.photo_path]) || photoOf(st.mine[0]), status: "link", statusLabel: tx("stWaiting"), open: () => this.go("deliveryMap", { sheet: null, waitingPal: true, dest: null, mapDone: true, noPal: false, homeAsk: null }) }] : [];
    const mbSent = [...waitCards, ...linkCards, ...sentLetters.map((m, i) => ({ ...m, at: sentL.filter((l) => threadById[l.thread_id])[i].created_at }))].sort((a, b) => (a.at < b.at ? 1 : -1));
    const mbPals = pals.map((e, i) => {
      // with this friend: their country's stamp (a letter of theirs opened) and postmark (written back to); whose turn it is
      const ls = e.threads.flatMap((t) => byThread[t.id] || []).sort((x, y) => (x.created_at < y.created_at ? -1 : 1));
      const last = ls[ls.length - 1], theirs = [...ls].reverse().find((l) => l.sender_id !== me.id);
      const marked = ls.some((l) => l.sender_id === me.id && ls.some((x) => x.sender_id !== me.id && x.created_at < l.created_at));
      // a new pal by link: no letters yet — the first one is yours to write
      if (!e.n) return { ...palRows[i], country: cName(e.p.country), n: 0, lettersLabel: tx("mbNewPal"), pm: postmarkOf(originOf(e.p)), photo: e.photo || latestMomentOf(e.p.id),
        stampImg: stampOf(originOf(e.p)), hasStamp: false, hasMark: false, yourTurn: true, turnLabel: tx("mbFirstLetter"),
        open: () => { this.setState({ threadId: e.threads[0].id, pendingMoment: null }); this.writeIn(); }, writeBack: () => { this.setState({ threadId: e.threads[0].id, pendingMoment: null }); this.writeIn(); } };
      return { ...palRows[i], country: cName(e.p.country), n: e.n, lettersLabel: tx("mbLetters", { n: e.n, w: tx(e.n === 1 ? "wLetter" : "wLetters") }), pm: postmarkOf(originOf(e.p)), photo: e.photo || latestMomentOf(e.p.id),
        stampImg: stampOf(originOf(e.p)), hasStamp: !!e.wroteMe, hasMark: marked, yourTurn: !!last && last.sender_id !== me.id,
        writeBack: theirs ? () => this.writeBack(theirs) : null };
    });
    const unreadThreads = threads.filter((t) => unreadOf(t) > 0).length;
    // Home: the latest letter with anyone (theirs: is it read, so it's your turn? yours: reached, or read)
    const homeLast = (() => {
      if (!me) return null;
      let last: Letter | null = null;
      for (const l of letters) if (threadById[l.thread_id] && (!last || l.created_at > last.created_at)) last = l;
      if (!last) return null;
      const o = otherOf(threadById[last.thread_id]);
      return { name: o.nickname, theirs: last.sender_id !== me.id, read: !!last.read_at, letter: last };
    })();
    const homeTurn = homeLast && homeLast.theirs && homeLast.read ? homeLast : null;
    const tabDef = (id, label, extra?) => ({ label, bg: st.mbTab === id ? "#fff" : "transparent", color: st.mbTab === id ? "#22304A" : "#a89f8d", shadow: st.mbTab === id ? "0 1px 3px rgba(0,0,0,.1)" : "none", tap: () => this.setState({ mbTab: id }), badge: false, count: 0, ...(extra || {}) });

    // ---- passport: one stamp per CatPal who has written to me (their first letter I opened)
    // (one per country they're from: a second CatPal from a country already in it adds no second stamp)
    const stampPals = pals.filter((e, i, a) => e.wroteMe && originOf(e.p) !== myOrigin && a.findIndex((x) => x.wroteMe && originOf(x.p) === originOf(e.p)) === i);
    const usedPm = new Set([postmarkOf(myOrigin), ...stampPals.map((e) => postmarkOf(originOf(e.p)))]);
    const placeholders = postmarkFiles().filter((f) => !usedPm.has(f)).slice(0, Math.max(0, 11 - stampPals.length));
    const stampBook = [
      { img: postmarkOf(myOrigin), label: myName, sub: cName(myOrigin) + " " + flagOf(myOrigin), owned: true, open: () => this.go("passport", { ppTab: "mine" }), catStamp: null },
      ...stampPals.map((e) => ({
        img: postmarkOf(originOf(e.p)), label: e.p.nickname, sub: cName(originOf(e.p)) + " " + flagOf(originOf(e.p)), owned: true, open: () => { const t = latestThreadWith(e.p.id); t && this.openThread(t.id); },
        catStamp: { stampId: "catpal-letter-" + e.wroteMe.id, fromCountry: originOf(e.p), toCountry: myOrigin, date: e.wroteMe.created_at.slice(0, 10) } as CatStampInput,
      })),
      ...placeholders.map((img) => ({ img, label: "???", sub: tx("yetToMeet"), owned: false, open: () => this.go("home", { sheet: null }), catStamp: null })),
    ].map((s, i) => ({ ...s, locked: !s.owned, opacity: s.owned ? .9 : .13, filter: s.owned ? "none" : "grayscale(1)", rot: [-9, 6, -4, 11, -7, 3, -12, 8, -5, 10, -2, 7][i % 12], dy: [0, 8, -4, 6, -6, 4, 2, -8, 6, -2, 8, -4][i % 12] }));
    // (countries collected: where the CatPals whose real letters I've opened are from — each once)
    const palCountries = new Set(pals.filter((e) => e.wroteMe).map((e) => originOf(e.p))).size;

    // ---- the passport's stamp page: the countries with a postmark of their own; a country's stamp is yours once a
    // CatPal from there has written to you (the first letter you opened). Your own country is in the folder, not here.
    const ppBook = (() => {
      // the collection, from the real letters only: a country's STAMP comes with the first letter from there that you
      // opened; its POSTMARK with your first letter back to it (a letter of yours after one of theirs, in a thread).
      // One of each per country, however many letters; the letters shared with it are counted.
      const sample = PP_SAMPLE && !received.some((l) => l.read_at);
      type C = { stampIso: string; markIso: string; n: number; test?: boolean; pals: Map<string, { name: string; photo: string; n: number; open: (() => void) | null }> };
      const by = new Map<string, C>();
      const cOf = (cc: string) => by.get(cc) || (by.set(cc, { stampIso: "", markIso: "", n: 0, pals: new Map() }), by.get(cc)!);
      if (sample) SAMPLE_PALS.forEach(([cc, who, , k, s2, r2], i) => {
        if (!r2) return;
        const c = cOf(cc), t = Date.now() - (i * 4 + 2) * 86400000;
        c.stampIso = new Date(t).toISOString(); if (s2) c.markIso = new Date(t + 86400000).toISOString(); c.n = s2 + r2;
        c.pals.set(who, { name: who, photo: "./assets/cats/cat-" + k + ".jpg", n: s2 + r2, open: null });
      });
      else if (me) for (const th of threads) {
        // (by where they're from — their origin, as they chose it — so a country's stamp is one, however many CatPals)
        const ls = (byThread[th.id] || []).filter((l) => l.kind !== "welcome");   // (the automatic welcome stamps nothing)
        if (!ls.length) continue;
        const o = otherOf(th), c = cOf(originOf(o));
        c.n += ls.length;
        const p = c.pals.get(o.id) || { name: o.nickname, photo: "", n: 0, open: () => this.openThread(th.id) };
        p.n += ls.length; c.pals.set(o.id, p);
        for (const l of ls) {
          if (l.sender_id !== me.id && l.read_at && (!c.stampIso || l.read_at < c.stampIso)) c.stampIso = l.read_at;
          if (l.sender_id === me.id && ls.some((x) => x.sender_id !== me.id && x.created_at < l.created_at) && (!c.markIso || l.created_at < c.markIso)) c.markIso = l.created_at;
        }
      }
      // (test stamps, given from the master controls: a stamp like any other, from "Test")
      if (!sample && me) for (const t of (st.testStamps || []) as { cc: string; created_at: string }[]) { const c = cOf(t.cc); if (!c.stampIso) { c.stampIso = t.created_at; c.test = true; } }
      for (const [, c] of by) for (const [uid, p] of c.pals) if (!p.photo) p.photo = latestMomentOf(uid) || "";
      const short = (iso: string) => (iso ? day(iso) : "");
      // the pages: every country you've a stamp from (each has a postmark of its own), then — faint, "still to come" — a
      // few well-known ones you haven't yet. Your own country is in the folder, not here (unless a CatPal from it wrote)
      const home = myOrigin || (sample ? "KR" : "");
      const gotCC = [...by.keys()].filter((cc) => cc && by.get(cc)?.stampIso);
      const all = [...gotCC, ...POSTMARK_COUNTRIES.filter((cc) => cc !== home && !gotCC.includes(cc)).slice(0, 4)];
      // (out of: every country there is, but your own)
      const outOf = ALL_POSTMARKS.filter((cc) => cc !== home).length;
      const stamps = all.map((cc, i) => {
        const c = by.get(cc), got = !!c?.stampIso, mark = !!c?.markIso, pl = c ? [...c.pals.values()] : [];
        return { cc, name: cName(cc), en: countryName(cc).toUpperCase(), img: postmarkOf(cc), stampImg: stampOf(cc), got, mark,
          iso: c?.stampIso || "", from: pl[0]?.name || (c?.test ? "Test" : ""), n: c?.n || 0, stampDate: short(c?.stampIso || ""), markDate: short(c?.markIso || ""),
          open: got ? () => this.setState({ ppCountry: cc }) : null, rot: [-8, 6, -3, 10, -6, 4, -11, 7, -4, 9, -2, 5][i % 12] };
      }).sort((a, b) => Number(b.got) - Number(a.got) || (a.got ? (a.iso < b.iso ? -1 : a.iso > b.iso ? 1 : 0) : 0));   // (collected: in the order they came)
      const n = stamps.filter((x) => x.got).length, marks = stamps.filter((x) => x.mark).length;
      const countries = sample ? SAMPLE_PALS.length : palCountries, palsN = sample ? SAMPLE_PALS.length : pals.length;
      // a country opened from the page: its stamp and postmark, the letters shared, its cat pals
      const open = st.ppCountry ? stamps.find((x) => x.cc === st.ppCountry) : null, oc = open ? by.get(open.cc) : null;
      return {
        ppSample: sample, ppStamps: stamps, ppGot: n, ppMarks: marks, ppTotal: outOf,
        // CatPals in the folder opens them: each cat pal, and a letter to them right there
        ppCounts: [{ n: countries, l: tx("ppCountries"), toPage: true }, { n: palsN, l: tx("ppPals"), open: palsN ? () => this.setState({ ppPals: true }) : null }, { n, l: tx("ppStamps") }],
        ppPalList: !st.ppPals ? null : {
          title: tx("ppPalsTitle"), send: tx("ppSendLetter"), close: () => this.setState({ ppPals: false }), sampleNote: sample ? tx("mbSampleWrite") : "",
          pals: sample
            ? SAMPLE_PALS.map(([cc, name, , ph, s2, r2]) => ({ key: "s-" + cc, name, flag: flagOf(cc), country: cName(cc), photo: "./assets/cats/cat-" + ph + ".jpg", nText: tx((s2 + r2) === 1 ? "ppLetter1" : "ppLetters", { n: s2 + r2 }),
                open: null, write: () => { this.setState({ ppPals: false }); this.sampleWriteBack({ name, cc, photo: "./assets/cats/cat-" + ph + ".jpg", body: "" }); } }))
            : [...pals].sort((a, b) => (a.last < b.last ? 1 : -1)).map((e) => {
                const t = latestThreadWith(e.p.id);
                return { key: e.p.id, name: e.p.nickname, flag: flagOf(e.p.country), country: cName(e.p.country), photo: e.photo || latestMomentOf(e.p.id), nText: tx((e.n) === 1 ? "ppLetter1" : "ppLetters", { n: e.n }),
                  open: t ? () => { this.setState({ ppPals: false }); this.openThread(t.id); } : null,
                  write: () => { if (!t) return; this.setState({ ppPals: false, threadId: t.id, pendingMoment: null }); this.writeIn(); } };
              }),
        },
        ppProgress: tx("ppProgress", { n, total: outOf }), ppCollected: tx("ppCollected", { n: String(n).padStart(2, "0"), total: String(outOf).padStart(2, "0") }),
        ppMarksText: tx("ppMarksText", { n: String(marks).padStart(2, "0") }),
        ppSheet: open ? {
          ...open, flag: flagOf(open.cc), lettersText: tx((open.n) === 1 ? "ppLetter1" : "ppLetters", { n: open.n }),
          stampLine: tx("ppStampGot", { date: open.stampDate }), markLine: open.mark ? tx("ppMarkGot", { date: open.markDate }) : tx("ppMarkYet"),
          pals: oc ? [...oc.pals.values()].map((p) => ({ ...p, lettersText: tx((p.n) === 1 ? "ppLetter1" : "ppLetters", { n: p.n }) })) : [],
          close: () => this.setState({ ppCountry: null }),
        } : null,
      };
    })();

    // ---- journal: this month, real days
    const now = new Date(), Y = now.getFullYear(), M = now.getMonth();
    const inMonth = (iso) => { const d = new Date(iso); return d.getFullYear() === Y && d.getMonth() === M ? d.getDate() : 0; };
    const sentDays = new Set(sentL.map((l) => inMonth(l.created_at)));
    const recvDays = new Set(received.map((l) => inMonth(l.created_at)));
    const lead = new Date(Y, M, 1).getDay(), days = new Date(Y, M + 1, 0).getDate(), today = now.getDate();
    const calCells = [];
    for (let i = 0; i < lead; i++) calCells.push({ n: "", sent: false, recv: false, weight: 500, color: "#746e63" });
    for (let d = 1; d <= days; d++) calCells.push({ n: String(d), sent: sentDays.has(d), recv: recvDays.has(d), weight: d === today ? 800 : 500, color: d === today ? "#FF4800" : "#746e63" });
    while (calCells.length % 7) calCells.push({ n: "", sent: false, recv: false, weight: 500, color: "#746e63" });

    // ---- delivery
    const dest = st.dest;
    const destKm = dest && myCC ? distanceKm(myCC, dest.cc) : null;
    const sharePhoto = st.sharePhoto;
    const opts = optCache[LOC] || (optCache[LOC] = countryOptions(LOC));

    // ---- home: today's cat mail (newest unread letter, else a real moment from someone far away)
    const newestUnread = unread.length ? unread[unread.length - 1] : null;
    let featured = null;
    if (me && newestUnread && threadById[newestUnread.thread_id]) {
      const th = threadById[newestUnread.thread_id], o = otherOf(th), l = newestUnread;
      featured = { kind: "letter", id: l.id, threadId: th.id, who: o.nickname, cc: o.country, photo: (l.photo_path && st.urls[l.photo_path]) || photoOf(th.moment),
        text: l.body || tx("hPhotoOnly"), catName: (th.moment && th.moment.cat_name) || "", stamp: STAMPS[l.stamp] || STAMPS[0], date: l.created_at, isNew: true, label: tx("hNewLetter") };
    } else if (st.feed.length) {
      const m = st.feed[st.todayIdx % st.feed.length], c = card(m, 0);
      featured = { kind: "moment", id: m.id, who: m.nickname, cc: m.author_country, photo: c.photo, text: m.caption, catName: m.cat_name || "", stamp: c.stamp, date: m.created_at, isNew: false, label: c.cat,
        likes: c.likes, liked: c.liked, like: c.like, heartAnim: c.heartAnim, burst: c.burst, likeLabel: c.likeLabel, letter: c.letter, canLetter: c.canLetter, more: st.feed.length > 1 };
    }
    this.featured = featured;
    const fmtDay = (iso) => day(iso);
    const homeFeatured = featured && { ...featured, flag: flagOf(featured.cc), country: cName(featured.cc), pm: postmarkOf(featured.cc), day: fmtDay(featured.date) };
    const jKm = featured && me ? distanceKm(featured.cc, myCC) : null;
    const journey = featured && me && featured.cc !== myCC && jKm ? { from: cName(featured.cc), fromFlag: flagOf(featured.cc), to: cName(myCC), toFlag: flagOf(myCC), km: tx("hAbout", { km: fmt(jKm) + " km" }) } : null;
    // recent letters: the latest letter of each thread
    const lastByThread = threads.map((th) => ({ th, l: (byThread[th.id] || []).slice(-1)[0] })).filter((x) => x.l).sort((a, b) => (a.l.created_at < b.l.created_at ? 1 : -1)).slice(0, 10);
    const STATUS = { flying: ["stOnWay", "#FFF1DC", "#A0682E"], new: ["stNew", "#C9785D", "#fff"], received: ["stReceived", "#E4EADF", "#55684F"], delivered: ["stDelivered", "#E3EAF1", "#4F6A82"], read: ["stRead", "#EFE5DA", "#7A5A43"] };
    const recentLetters = lastByThread.map(({ th, l }, i) => {
      const o = otherOf(th), mine = l.sender_id === me.id;
      const s = STATUS[mine ? (l.read_at ? "read" : left(l) > 0 ? "flying" : "delivered") : (l.read_at ? "received" : "new")];
      return { key: th.id, photo: (l.photo_path && st.urls[l.photo_path]) || photoOf(th.moment), who: (mine ? "To. " : "From. ") + o.nickname, flag: flagOf(o.country), country: cName(o.country),
        status: s[0] === "stOnWay" ? tx("stFlying", { t: eta(left(l)) }) : tx(s[0]), stBg: s[1], stColor: s[2], stDot: { stOnWay: "#D9A05B", stNew: "#C9785D", stReceived: "#9DB09A", stDelivered: "#7D9BB5", stRead: "#7A5A43" }[s[0]], open: () => this.openThread(th.id), delay: i * 60 + "ms" };
    });

    const t = {
      ...Object.fromEntries(["start", "upload", "album", "camera", "cancel", "camErr", "mapTitle", "tapContinue", "letters", "photoShort", "mailbox", "navHome", "received", "sent", "catpals", "stampBook", "journal", "countries", "stamps",
        "cmTitle", "cmHint", "cmYou", "fTitle", "fSub", "fWeekTitle", "xTitle", "xSub", "xTop", "xTopNone", "xFeed", "xEmpty", "xMissing", "xShare", "xShareHint", "pPublic", "pNoPublic", "pUnshare", "pLikesGot", "pCountriesEx", "pLetterLog", "pShowName", "pShowNameSub", "xAll", "obTitle", "obDesc", "obTitle3", "obDesc3", "obDear", "obNote", "obFrom", "obFromAt", "obTo", "obToAt", "tcTitle", "tcSub", "tcSkip", "tcNotePh", "tcSend", "tcPick", "mtTitle", "mtSent", "mtRecv", "mtCta", "mtSpin", "mtFound", "mtWrite", "mtAnother", "mtNone", "gmTitle", "gmMore", "exTitle", "exSub", "exMap", "exEmpty", "pfLettersLink", "pfMapLink", "introS1", "introS2", "introGo", "hOpenShort", "hNewChip", "hUploadToday", "hYourMail", "hViewAll", "hHead", "hSub", "hToday", "hFrom", "hOpen", "hJourney", "hSendHead", "hSendSub", "hSendCta", "hRecent", "hSeeAll", "hNoRecent", "hNoMail", "hNoMailSub", "hWaiting", "oWriteBack", "oAnother", "oClose", "oDear", "onbTitle", "onbSub", "onbNick", "onbNickPh", "onbCountry", "onbPick", "feedTitle", "shareMoment", "topCats", "aroundWorld", "moreCats", "findingCats", "noMoments", "myCat", "metCat", "shareTitle", "addPhoto", "changePhoto",
        "feedOnlyMine", "caption", "captionPh", "catName", "catNamePh", "where", "aboutMoment", "tapStamp", "noLetters", "myMoments", "noMyMoments", "deleteMoment", "retry", "sheetTitle"].map((k) => [k, tx(k)])),
      introTitle: tx("cIntroTitle"), introSub: tx("cIntroSub"),
      newTag: "NEW",
      onbGo: st.onbBusy ? tx("onbBusy") : tx("onbGo"),
      post: st.shareBusy ? tx("posting") : tx("post"), shared: tx("shared"),
      lettersWith: lOther ? tx("lettersWith", { name: lOther.nickname }) : "",
      letterCount: tx("letterCount", { n: lLetters.length, w: tx(lLetters.length === 1 ? "wLetter" : "wLetters") }),
      transit: lOther ? tx("transitSending", { city: cName(lOther.country) }) : "",
      toUpper: lOther ? "TO " + lOther.nickname.toUpperCase() : "",
      draftHint: lOther ? tx("draftHint", { name: lOther.nickname }) : "",
      reply: lLetters.length ? tx("reply") : tx("sendL"),
      sendLetter: tx("sendLetter"),
      mapSub: tx("cMapSub", { name: myName }), legendSent: tx("cLegendSent"), legendMet: tx("cLegendMet"),
      mapStats: tx("cMapStats", { c: palCountries, n: pals.length, l: letters.length, cw: tx(palCountries === 1 ? "wCountry" : "wCountries"), nw: tx(pals.length === 1 ? "wPal" : "wPals"), lw: tx(letters.length === 1 ? "wLetter" : "wLetters") }),
      passportTitle: tx("passportTitle", { name: myName }), passportSub: tx("cPassportSub"),
      month: new Intl.DateTimeFormat(LOC, { year: "numeric", month: "long" }).format(new Date(Y, M, 1)).toLocaleUpperCase(LOC),
      deliveryCard: dest ? (st.mapDone ? (st.fastTrip ? tx("plInstantCard", { city: cName(dest.cc) }) : tx("cDelLands", { city: cName(dest.cc), t: eta(travelMs(myCC, dest.cc), 10) })) : tx("cDelGoing", { city: cName(dest.cc) })) : "",
      toShort: dest ? dest.name : "",
      arr1: dest ? tx("cArr1", { name: myName, country: cName(dest.cc) }) + " " + flagOf(dest.cc) : "",
      newPalTitle: dest ? tx("newPal", { name: dest.name, city: cName(dest.cc) }) : "",
      stampCollected: tx("cStampNote"),
      fromLine: me ? cName(myCC) + " " + flagOf(myCC) + " · " + myName : "",
    };

    // ---- cat map: moments grouped by the country they were shared from
    const cmMap: Record<string, any> = {};
    for (const m of st.mapMoments as MomentCard[]) {
      const xy = COUNTRY_COORDS[m.country]; if (!xy) continue;
      const g = cmMap[m.country] || (cmMap[m.country] = { cc: m.country, lon: xy[0], lat: xy[1], flag: flagOf(m.country), name: cName(m.country), items: [] });
      g.items.push(m);
    }
    const cmGroups = Object.values(cmMap).map((g: any) => ({ ...g, count: g.items.length, photo: photoOf(g.items[0]), countText: tx("cmCount", { n: g.items.length, nw: tx(g.items.length === 1 ? "wMoment" : "wMoments") }) }))
      .sort((a: any, b: any) => b.count - a.count);
    const cmSelGroup: any = st.cmSel ? cmGroups.find((g: any) => g.cc === st.cmSel) : null;
    const momentView = (m: MomentCard) => { const c = card(m, 0); return { kind: "moment", id: m.id, who: m.nickname, cc: m.author_country, photo: c.photo, text: m.caption, catName: m.cat_name || "", stamp: c.stamp, date: m.created_at, isNew: false, label: c.cat,
      likes: c.likes, liked: c.liked, like: c.like, heartAnim: c.heartAnim, burst: c.burst, likeLabel: c.likeLabel, letter: c.letter, canLetter: c.canLetter, more: false,
      flag: flagOf(m.author_country), country: cName(m.author_country), pm: postmarkOf(m.author_country), day: fmtDay(m.created_at) }; };
    const openCard = st.viewMoment ? momentView(st.viewMoment) : homeFeatured;

    // ---- home (redesign): mailbox, meet a new cat pal, global cat moments; explore
    const mini = (m: MomentCard) => ({ id: m.id, photo: photoOf(m), who: m.nickname, whoFlag: flagOf(m.author_country), country: cName(m.author_country), caption: m.caption, likes: m.like_count, liked: m.liked_by_me,
      mine: !!me && m.user_id === me.id, like: () => this.toggleLike(m), open: () => this.openMoment(m) });
    const byPopular = (st.mapMoments as MomentCard[]).slice().sort((a, b) => b.like_count - a.like_count || (a.created_at < b.created_at ? 1 : -1));
    const pal = st.pal, palM: MomentCard | null = pal && pal.m;
    // ---- cat map tab: public letters + moments, filterable by country
    const asMoment = (it): MomentCard => ({ id: it.id, user_id: it.author_id, category: "my_cat", photo_path: it.photo_path, caption: it.message || "", cat_name: it.cat_name, country: it.author_country, created_at: it.created_at,
      nickname: it.author_nickname, author_country: it.author_country, like_count: it.like_count, liked_by_me: it.liked_by_me });
    const fview = (it, i?) => ({
      key: it.kind + it.id, kind: it.kind, isLetter: it.kind === "letter", photo: api.feedPhotoUrl(it), cc: it.author_country,
      from: it.author_nickname, fromFlag: flagOf(it.author_country), fromCountry: cName(it.author_country),
      to: it.kind === "moment" ? tx("xToWorld") : it.recipient_nickname || tx("xToPal"), toFlag: it.kind === "moment" ? "🌍" : it.recipient_country ? flagOf(it.recipient_country) : "✉️",
      toCountry: it.recipient_country ? cName(it.recipient_country) : "", toShort: it.kind === "moment" ? tx("xToAll") : it.recipient_country ? cName(it.recipient_country) : it.recipient_nickname || tx("xToPal"),
      // the profile row: who → who, each with their country above, and how far it flew (letters; a moment goes to everyone)
      fromPlace: flagOf(it.author_country) + " " + cName(it.author_country),
      toPlace: it.kind === "moment" ? "🌍 " + tx("xToAll") : it.recipient_country ? flagOf(it.recipient_country) + " " + cName(it.recipient_country) : "✉️",
      toName: it.kind === "moment" ? tx("xToEveryone") : it.recipient_nickname || tx("xToPal"),
      kmText: it.kind !== "moment" && it.recipient_country && distanceKm(it.author_country, it.recipient_country) ? fmt(distanceKm(it.author_country, it.recipient_country)) + " km" : "",
      message: it.message || "", catName: it.cat_name || "", time: when(it.created_at), likes: it.like_count, week: it.week_likes, weekText: tx("xWeek", { n: it.week_likes }),
      liked: it.liked_by_me, like: it._m ? () => this.toggleLike(it._m) : () => this.toggleFeedLike(it), mine: !!me && it.author_id === me.id, rank: (i ?? 0) + 1,
      open: it._m ? () => this.openMoment(it._m) : it.kind === "moment" ? () => this.openMoment(asMoment(it)) : null, unshare: it.kind === "letter" ? () => this.unshare(it) : null,
    });
    const exAll = st.exItems.recent;
    const exG: Record<string, any> = {};
    for (const it of exAll) { const xy = COUNTRY_COORDS[it.author_country]; if (!xy) continue; const g = exG[it.author_country] || (exG[it.author_country] = { cc: it.author_country, lon: xy[0], lat: xy[1], count: 0, photo: api.feedPhotoUrl(it) }); g.count++; }
    const byCc = (l) => (st.exCc ? l.filter((x) => x.author_country === st.exCc) : l);
    // the feed without the server's explore feed (not deployed yet): the cat moments the app already has, as feed items
    // (no public letters until then); "this week" = moments posted in the last 7 days, by their hearts
    const exFallback = st.exState === "missing" && (st.mapMoments as MomentCard[]).length ? (() => {
      const items = (st.mapMoments as MomentCard[]).map((m) => ({ kind: "moment", id: m.id, bucket: "moments", photo_path: m.photo_path, author_id: m.user_id, author_nickname: m.nickname, author_country: m.author_country,
        message: m.caption, cat_name: m.cat_name, created_at: m.created_at, like_count: m.like_count, liked_by_me: m.liked_by_me, week_likes: m.like_count, recipient_nickname: null, recipient_country: null, _m: m }));
      const newest = (a, b) => (a.created_at < b.created_at ? 1 : -1), weekAgo = new Date(Date.now() - 7 * 864e5).toISOString();
      return { top: items.slice().sort((a, b) => b.like_count - a.like_count || newest(a, b)), recent: items.slice().sort(newest), ranking: items.filter((x) => x.created_at >= weekAgo && x.like_count > 0).sort((a, b) => b.like_count - a.like_count || newest(a, b)).slice(0, 10) };
    })() : null;
    const exList = (exFallback || st.exItems)[st.exSort] || [];
    const exPage = {
      exSorts: [["top", tx("xPopular")], ["recent", tx("xRecent")], ["ranking", tx("fWeek")]].map(([id, label]) => ({ id, label, on: st.exSort === id, tap: () => this.setState({ exSort: id }) })),
      exSort: st.exSort, exState: exFallback ? "ready" : st.exState, exGroups: Object.values(exG), exCc: st.exCc,
      exCcLabel: st.exCc ? flagOf(st.exCc) + " " + cName(st.exCc) : tx("xAll"), exClearCc: () => this.setState({ exCc: null }),
      exSelect: (cc) => this.setState((p) => ({ exCc: p.exCc === cc ? null : cc })),
      exTop: st.exItems.ranking.slice(0, 3).map(fview), exList: byCc(exList).map(fview), exRefresh: () => this.loadExplore(),
      // profile
      myPublic: st.myPosts.filter((x) => x.kind === "letter").map(fview),
      likesGot: st.myPosts.reduce((a, x) => a + x.like_count, 0),
      exchangedCountries: [...new Set(pals.map((e) => e.p.country))].map((cc) => ({ cc, flag: flagOf(cc), name: cName(cc) })),
      showName: !!(me && me.show_as_recipient), toggleShowName: () => this.setShowName(!(me && me.show_as_recipient)),
    };
    // ---- active cat lovers on the home map: one pin per person who shared a moment or a public
    // letter in the last 30 days (latest photo). Pins sit near their country's capital with a
    // small per-person offset so neighbours don't stack — never a real location.
    const actMap: Record<string, any> = {};
    const nowMs = Date.now();
    const touch = (uid, cc, iso, photo) => {
      if (!uid || (me && uid === me.id) || !COUNTRY_COORDS[cc]) return;
      const t = new Date(iso).getTime(); if (nowMs - t > 30 * 864e5) return;
      const a = actMap[uid]; if (!a || t > a.t) actMap[uid] = { uid, cc, t, photo };
    };
    for (const m of st.mapMoments as MomentCard[]) touch(m.user_id, m.author_country, m.created_at, photoOf(m));
    for (const it of st.exItems.recent) touch(it.author_id, it.author_country, it.created_at, api.feedPhotoUrl(it));
    // my CatPals are always on the map (teal ring); other active cat lovers join them (white ring)
    const latestPhotoOf = (uid) => { const m = (st.mapMoments as MomentCard[]).find((x) => x.user_id === uid); return m ? photoOf(m) : ""; };
    // where they are: their country (no finer place is known, so none is made up)
    const pinAt = (_uid, cc) => ({ lon: COUNTRY_COORDS[cc][0], lat: COUNTRY_COORDS[cc][1] });
    const palPins = pals.filter((e) => COUNTRY_COORDS[e.p.country]).map((e) => ({ id: e.p.id, cc: e.p.country, count: 1, kind: "pal", photo: (actMap[e.p.id] && actMap[e.p.id].photo) || e.photo || latestPhotoOf(e.p.id), ...pinAt(e.p.id, e.p.country) }));
    const palIds = new Set(palPins.map((x) => x.id));
    const activePins = [...palPins, ...Object.values(actMap).filter((a: any) => !palIds.has(a.uid)).map((a: any) => ({ id: a.uid, cc: a.cc, count: 1, kind: "active", photo: a.photo, ...pinAt(a.uid, a.cc) }))];
    const activeWeek = Object.values(actMap).filter((a: any) => nowMs - a.t <= 7 * 864e5);
    const activeCountries = new Set(activeWeek.map((a: any) => a.cc)).size;
    const draftOpen = st.cmp ? started(st.cmp) : hasDraft();
    // the next letter to land here, and how long till then (the sample's too)
    const soonest = (() => {
      const ats = [...(st.inbound || []).map((x: any) => x.at), ...(ARRIVE_SAMPLE && !landedSample ? [ARRIVE_AT] : [])];
      if (!ats.length) return "";
      const ms = Math.min(...ats) - Date.now();
      return ms < 60e3 ? tx("tmS", { s: Math.max(0, Math.ceil(ms / 1000)) }) : eta(ms);
    })();
    const home2 = {
      activePins,
      mtActive: !activePins.length ? tx("mtEmpty") : activeWeek.length ? tx("mtActive", { n: activeWeek.length, lw: tx(activeWeek.length === 1 ? "wLover" : "wLovers"), c: activeCountries, cw: tx(activeCountries === 1 ? "wCountry" : "wCountries") }) : tx("mtSub", { c: new Set(activePins.map((x) => x.cc)).size, cw: tx(new Set(activePins.map((x) => x.cc)).size === 1 ? "wCountry" : "wCountries") }),
      mbHasNew: unreadN > 0, mbCount: unreadN,
      // Home's mailbox chip: the mailbox's own state — new mail; else one on its way (when it lands: only then can it
      // be opened); or none yet
      mbTitle: unreadN ? tx("mbNew") : soonest ? tx("mbComing", { t: soonest }) : tx("mbNone"), mbComing: !unreadN && !!soonest,
      // who the newest is from (and how many more), under it
      mbNewFrom: (() => {
        if (!unreadN) return "";
        const l = unread[unread.length - 1], th = l ? threadById[l.thread_id] : null, o = th ? otherOf(th) : null;
        const who = landedSample ? flagOf(ARRIVE_LETTER.cc) + " " + ARRIVE_LETTER.name : MB_SAMPLE && !o ? flagOf("FR") + " Léa" : o ? flagOf(o.country) + " " + o.nickname : "";
        return !who ? "" : unreadN > 1 ? tx("mbNewFromMore", { who, n: unreadN - 1 }) : tx("mbNewFrom", { who });
      })(),
      mbTurn: false,
      mbSub: unreadN ? tx("mbNewSub", { n: unreadN, lw: tx(unreadN === 1 ? "wLetter" : "wLetters") }) : tx("mbNoneSub"),
      mtSub: cmGroups.length ? tx("mtSub", { c: cmGroups.length, cw: tx(cmGroups.length === 1 ? "wCountry" : "wCountries") }) : tx("mtEmpty"),
      hasPals: pals.length > 0, palAvatars: pals.map((e) => e.photo).filter(Boolean).slice(0, 3),
      palsText: tx("mtPals", { n: pals.length, nw: tx(pals.length === 1 ? "wPal" : "wPals") }), sentCount: sentL.length, recvCount: received.length,
      findPal: () => this.findPal(), palPhase: pal ? pal.phase : null, palCc: pal && pal.phase === "spin" ? pal.cc : pal && pal.phase === "found" ? pal.cc : null,
      palCard: palM ? { ...mini(palM), catName: palM.cat_name || "", key: pal.key } : null,
      palWrite: () => { const m = palM; this.setState({ pal: null }); m && this.letterTo(m); }, palClose: () => { clearInterval(this.palSpin); this.setState({ pal: null }); },
      gmCards: byPopular.slice(0, 8).map(mini), hasGm: byPopular.length > 0, goExplore: () => { this.go("explore", { sheet: null }); this.loadExplore(); },
      goLetters: () => { this.go("mailbox", { sheet: null, mbTab: "received" }); this.refreshMail(); },
      goLetterMap: () => this.go("map", { sheet: null }),
      hmHead: tx("hmHead"), hmSub: tx("hmSub"), hmCta: draftOpen ? tx("hmCtaDraft") : homeTurn ? tx("mbWriteBack", { name: homeTurn.name }) : tx(hmMail ? "hmCta" : "hmCtaFirst"),
      // your turn with a cat pal (their letter read, not answered yet): Home's button writes back; a new cat pal is one link below
      hmTurn: !draftOpen && !!homeTurn, hmLetterToName: !draftOpen && homeTurn ? tx("cpDearName", { name: homeTurn.name }) : "", hmNewPal: tx("hmNewPal"), hmNewPalGo: () => this.openCompose(), hmEnvelope: tx("hmEnvelope"), hmLetterTo: tx("hmLetterTo"), hmLetterLine: tx("hmLetterLine"), startLetter: () => (!draftOpen && homeTurn ? this.writeBack(homeTurn.letter) : this.openCompose()),
      cmFeedLink: tx("cmFeedLink"), dmTitle: !dest ? tx(st.dmKnown ? "cpSendingPal" : "cpSending") : st.firstTrip ? tx("arrFirstTitle") : tx("dmTitle"),
      todayMode: !!st.todayMode, skipToday: () => this.go("home", { sheet: null, todayMode: false }),
      exTab: st.exTab, exTabs: [["latest", tx("exLatest")], ["popular", tx("exPopular")]].map(([id, label]) => ({ id, label, on: st.exTab === id, tap: () => this.setState({ exTab: id }) })),
      exCards: (st.exTab === "popular" ? byPopular : (st.mapMoments as MomentCard[])).map(mini),
      exLoading: !st.mapMoments.length && st.feedState === "loading",
    };

    // my cat pals, for "Send to" on the letter's preview (most recent first)
    const planNow = st.plan as Plan, wantNow: { country?: string | null; similar?: boolean } = (planNow.plus && st.cmp?.match) || {};
    const newLeft = Math.max(0, PLAN.newPerDay - this.newLettersToday());
    const homePals = me ? [...pals].sort((a, b) => (a.last < b.last ? 1 : -1)).map((e) => ({ id: e.p.id, name: e.p.nickname, cc: e.p.country, flag: flagOf(e.p.country), photo: e.photo || latestMomentOf(e.p.id) })) : [];
    // (the friend whose link I accepted) first in "To", even before our thread exists — or before I have a profile
    const pendingPal = readPending();
    if (pendingPal && !homePals.some((x) => x.id === pendingPal.id)) homePals.unshift({ id: pendingPal.id, name: pendingPal.name || tx("palAFriend"), cc: pendingPal.cc, flag: pendingPal.cc ? flagOf(pendingPal.cc) : "🔗", photo: pendingPal.photo });
    const myLatest = st.mine[0];
    // the first photo I saved: my first moment, or the photo on my first letter, whichever came first
    const myFirstPhoto = (() => {
      const m = (st.mine as MomentCard[]).slice().sort((a, b) => (a.created_at < b.created_at ? -1 : 1))[0];
      const l = me ? letters.find((x) => x.sender_id === me.id && x.photo_path && st.urls[x.photo_path]) : null;
      return m && (!l || m.created_at <= l.created_at) ? photoOf(m) : l ? st.urls[l.photo_path] : "";
    })();
    // ---- the letter from Home (see openCompose)
    const c = st.cmp, cCC = c ? c.country : "";
    const cmpVals = !c ? { sCompose: false } : {
      cpT: { ...Object.fromEntries(CP_KEYS.map((k) => [k, tx(k)])), ...(c.reply ? { cpDear: tx("cpDearName", { name: c.reply.name }), cpMsgPh: tx("cpReplyPh", { name: c.reply.name }) } : c.kind === "met_cat" ? { cpMsgPh: tx("cpMsgPhMet") } : {}),
        // to a cat pal picked by name: to them, not "a new friend"
        ...(!c.reply && c.to && homePals.find((p) => p.id === c.to) ? { cpDear: tx("cpDearName", { name: homePals.find((p) => p.id === c.to)!.name }) } : {}),
        ...(!c.reply && !c.to && firstToOp ? { cpDear: tx("cpDearName", { name: tx("opToName") }) } : {}) },
      sCompose: cur === "compose", cmpStep: c.step, cmpBusy: !!c.busy, cmpErr: c.err || "", cmpStartOver: c.err && c.startOver ? { label: tx("acStartOver"), go: () => this.startOver() } : null, cmpWaiting: !!c.waiting,
      cmpText: c.text, cmpPhoto: c.photo, cmpCatName: c.catName, cmpCountry: cCC, cmpTextMax: 500,
      cmpFlag: cCC ? flagOf(cCC) : "🌏", cmpCountryName: cCC ? cName(cCC) : "", cmpPm: (me ? myOrigin : cCC) ? postmarkOf(me ? myOrigin : cCC) : "", cmpStamp: STAMPS[c.stamp || 0],
      cmpCanNext: c.step === 1 ? !!c.photo && !!c.text.trim() : c.step === 2 ? !!this.cmpSignName(c) && !!cCC : true,
      // whose cat it is (asked once there's a photo, and only lightly): yours, or one you met — that one needs no profile
      cmpMet: c.kind === "met_cat",
      // (the plan) the stamp this letter wears: picked, with the plan; otherwise one comes by itself
      // (Plus) every stamp ready to use: "Selected" on the one it wears, "Use" on the rest
      cmpStamps: c.reply && c.reply.sample ? null : { label: tx("cpStampPick"), locked: !planNow.plus, lockText: tx("cpPlusTag"), plus: planNow.plus,
        items: STAMPS.map((src, i) => ({ src, on: (c.stamp || 0) === i, state: planNow.plus ? tx((c.stamp || 0) === i ? "plSelected" : "plUse") : "", tap: () => { if (planNow.plus) this.setCmp({ stamp: i, stampChosen: true }); } })) },
      // (the cat's page) not your cat — a cat you met: then it's signed with your name, and it has no intro
      cmpMetCheck: { label: tx("cpMetCheck"), sub: tx("cpMetCheckSub"), on: c.kind === "met_cat", tap: () => this.setCmp({ kind: c.kind === "met_cat" ? "my_cat" : "met_cat", err: "" }) },
      cmpPenName: c.penName || "", setCmpPen: (e) => this.setCmp({ penName: e.target.value.slice(0, 24), err: "" }),
      // who it goes to (a new letter, once you have cat pals): a new cat pal at random (as before), or one you have
      cmpTo: c.reply ? null : {
        label: tx("cpSendTo"), locked: !planNow.plus, lockTap: () => {}, done: tx("cpToDone"),
        pickLabel: tx("cpToPick"), palsLabel: homePals.length ? tx("cpPlacePals") : "",
        // (the plan) a country (anywhere, as it starts), and / or a cat like yours; "like yours" asks what yours is like first
        country: { label: tx("cpToCountry"), any: tx("cpToAnyCountry"), value: wantNow.country || "", options: countryOptions(LOC),
          set: (e) => this.setCmp({ to: null, err: "", match: { ...wantNow, country: e.target.value || null } }) },
        similar: { name: tx("cpToSimilar"), on: !!wantNow.similar, hint: tx("cpTraitsAsk"), showTraits: !!wantNow.similar && !(st.myTraits as string[]).length, tap: () => this.setCmp({ to: null, err: "", match: { ...wantNow, similar: !wantNow.similar } }) },
        // (test site, with a host) no random stranger to pick
        options: [{ id: "", name: tx(firstToOp ? "opToName" : "cpToRandomName"), photo: "", flag: firstToOp ? "🐾" : "🎲", on: !c.to && !wantNow.country && !wantNow.similar, tap: () => this.setCmp({ to: null, match: null, err: "" }) },
          ...homePals.map((p) => ({ id: p.id, name: p.name, photo: p.photo, flag: p.flag, on: c.to === p.id, tap: () => this.setCmp({ to: p.id, match: null, err: "" }) }))],
        invite: { label: tx("arrInvite"), sub: tx("cpToInviteSub"), tap: () => this.openPalInvite() },
        sendLabel: c.to ? tx("cpSendToName", { name: (homePals.find((p) => p.id === c.to) || { name: "" }).name }) : "", busyLabel: c.to ? tx("cpSendingPal") : "",
      },
      // who it goes to, on the sheet from the start ("To."): the one written back to, the cat pal picked, or a random
      // CatPal (only one cat lover gets it); with cat pals (not a reply), tapped to change — from the cmpTo choices
      cmpToLine: (() => {
        const pal = !c.reply && c.to ? homePals.find((p) => p.id === c.to) : null;
        const who = c.reply ? { name: c.reply.name, flag: flagOf(c.reply.cc), photo: c.reply.photo || "" } : pal ? { name: pal.name, flag: pal.flag, photo: pal.photo } : null;
        // (the plan) who you asked for, in place of "random"
        const asked = !who && planNow.plus && (wantNow.country || wantNow.similar) ? [wantNow.country ? cName(wantNow.country) : "", wantNow.similar ? tx("cpToSimilarShort") : ""].filter(Boolean).join(" · ") : "";
        if (!who && firstToOp) return { label: tx("cpToLabel"), name: tx("opToName"), flag: "🐾", photo: "", note: tx("opToNote"), change: "", quota: "", quotaOut: false };
        return { label: tx("cpToLabel"), name: who ? who.name : asked || tx(c.meet || me ? "mtToName" : "cpToRandomName") + " 🌏", flag: who ? who.flag : wantNow.country ? flagOf(wantNow.country) : asked ? "🐾" : "", photo: who ? who.photo : "", note: who ? "" : tx("cpToRandomOnly"),
          change: !c.reply ? tx("cpToChange") : "",
          // (Plus) new letters left today — replies don't count
          quota: planNow.plus && !c.reply ? tx("plLeft", { n: newLeft, of: PLAN.newPerDay }) : "", quotaOut: planNow.plus && !c.reply && newLeft <= 0 };
      })(),
      // the last step, when it's going to someone you know (a reply, or a cat pal picked): not "a new Cat Pal"
      // before it goes: a bird carries it, and the farther, the longer (to someone known: how long exactly)
      cmpFly: (() => {
        const p = c.reply ? { name: c.reply.name, cc: c.reply.cc } : c.to ? homePals.find((x) => x.id === c.to) : null;
        const from = myCC || c.country || "", fastOn = planNow.plus || (!!c.fast && planNow.birds > 0), ms = p && p.cc ? travelMs(from, p.cc) : 0, t = ms ? eta(ms, 10) : "";
        // (Plus) it goes by Fast Bird, at once — said so, nothing to buy; the send is still yours to tap
        if (planNow.plus) return { title: tx("cpFlyTitle"), body: tx("plInstantBody"), go: tx("cpFlyGo"), back: tx("cpFlyBack"),
          fast: { name: tx("plFastName"), on: true, applied: true, sub: tx("plInstant"), left: "", tap: () => {} },
          line: !p || !p.cc ? tx("plInstantLine") : tx("plInstantTo", { country: cName(p.cc) }), route: p && p.cc ? flagOf(from) + "  →  " + flagOf(p.cc) : "" };
        return { title: tx("cpFlyTitle"), body: tx("cpFlyBody"), go: tx("cpFlyGo"), back: tx("cpFlyBack"),
          // a fast bird: there at once, one used up as it goes; none left: the way to some
          fast: { name: tx("cpFastName"), on: fastOn, left: planNow.birds ? tx("cpFastLeft", { n: planNow.birds }) : tx("cpFastNone"), sub: tx("plInstant"),
            tap: () => { if (planNow.birds > 0) this.setCmp({ fast: !c.fast }); } },
          line: !p || !p.cc ? tx("cpFlyRandom") : km(from, p.cc) ? tx("cpFlyTo", { country: cName(p.cc), km: km(from, p.cc), t }) : tx("cpFlyToNear", { name: p.name, t }),
          route: p && p.cc ? flagOf(from) + "  →  " + flagOf(p.cc) : "" };
      })(),
      // (the last step) back to the letter, its photo and words as they are
      cmpEditLetter: () => this.setCmp({ step: 1, err: "" }),
      // (the last step) how it'll be delivered, over the button: Plus — at once by Fast Bird; otherwise, to someone known,
      // about how long (the real distance); to a random CatPal, not known yet — said so, no made-up time
      cmpDelivery: (() => {
        if (c.reply && c.reply.sample) return null;
        if (planNow.plus) return { text: tx("cdPlus"), plus: true, bird: null };
        if (QUICK) return { text: tx("quickTag"), plus: false, bird: null };
        const p = c.reply ? { cc: c.reply.cc } : c.to ? homePals.find((x) => x.id === c.to) : null;
        const fastOn = !!c.fast && planNow.birds > 0, from = myCC || c.country || "";
        const text = fastOn ? tx("cdPlus") : p && p.cc && from ? tx("cdEta", { t: eta(travelMs(from, p.cc), 10) }) : tx("cdVaries");
        return { text, plus: fastOn, bird: planNow.birds > 0 ? { on: fastOn, label: fastOn ? tx("cdBirdOn") : tx("cdBirdUse", { n: planNow.birds }), tap: () => this.setCmp({ fast: !c.fast }) } : null };
      })(),
      cmpS3: (() => { const p = c.reply ? { name: c.reply.name, cc: c.reply.cc } : c.to ? homePals.find((x) => x.id === c.to) : !c.reply && !c.to && firstToOp ? { name: tx("opToName") } : null;
        return p && p.name ? { title: tx("cpS3ToTitle", { name: p.name }), sub: tx("cpS3ToSub", { name: p.name }) } : null; })(),
      // a link being made (from the Map, when there's no one to match yet)
      cmpRouteInvite: !c.reply && !!c.inviting, cmpInvite: () => this.cmpInvite(),
      // the link (step 4): made, to share; not delivered until a friend writes back
      cmpLink: c.invite ? { url: c.invite.url, copied: !!c.invite.copied, opened: !!c.invite.opened, canShare: typeof navigator !== "undefined" && !!(navigator as any).share,
        share: () => this.shareInvite(), copy: () => this.copyInvite(), cancel: () => this.revokeInvite(), done: () => this.cmpClose() } : null,
      // a reply: to whom, and their letter (to keep in view while writing back)
      cmpReply: c.reply ? { ...c.reply, flag: flagOf(c.reply.cc), country: cName(c.reply.cc), ...(() => { const oc = (c.reply.threadId && this.countryOf(c.reply.threadId)) || c.reply.cc; return { stamp: oc ? stampOf(oc) : "", pm: oc ? postmarkOf(oc) : "" }; })(),
        date: c.reply.dateText || (c.reply.at ? day(c.reply.at) : ""), again: tx("cpReadAgain", { name: c.reply.name }),
        see: tx("cpSeeTheirs", { name: c.reply.name }), from: tx("fromPrefix", { name: c.reply.name }), title: tx(c.reply.pal ? "palWriteTitle" : c.reply.mode === "write" ? "lWriteTo" : "cpReplyTitle", { name: c.reply.name }), sub: tx(c.reply.pal ? "palWriteSub" : "cpReplySub", { name: c.reply.name }), re: tx("cpReplyRe", { name: c.reply.name }) } : null,
      cmpSign: this.cmpSignName(c) || tx(c.kind === "met_cat" ? "cpACatLover" : "cpYourCat"),
      cmpFromLine: tx("cpFromLine", { name: this.cmpSignName(c) || tx("cpYourCat"), flag: cCC ? flagOf(cCC) : "", country: cCC ? cName(cCC) : "" }),
      setCmpText: (e) => this.setCmp({ text: e.target.value.slice(0, 500), err: "" }),
      setCmpCat: (e) => this.setCmp({ catName: e.target.value.slice(0, 24), err: "" }),
      cmpCatIntro: c.catIntro ?? myIntro(me), setCmpIntro: (e) => this.setCmp({ catIntro: e.target.value.slice(0, 120), err: "" }),
      // the buttons: "Next" on the letter; on its profile, going on to the random CatPal it's for (else "Continue")
      cmpNextLabel: c.step === 2 && !c.reply && !c.to && !firstToOp ? tx("cpFindRandom") : c.step === 1 ? tx("cpNext") : tx("cpContinue"),
      setCmpCountry: (e) => this.setCmp({ country: e.target.value, err: "" }),
      cmpPickPhoto: () => this.setState({ sheet: "photo", photoFor: "compose" }),
      // (the letter's own file picker) a photo, straight in — what's written stays as it is
      cmpPhotoFile: (f: File | null) => { if (f) this.cmpPhoto(f); },
      // a few ideas, if wanted: each with an example to write from (the words on the letter are always yours); the
      // first letter shows each as an example letter: a cat's photo — the app's own sample cats — and where it went
      // a new letter's ideas, rolling by at the top (questions to write from)
      // every new letter (not a reply): ideas rolling by at the top, then yours — "Write your first letter" the
      // very first time (nothing sent yet), "Write a letter" after
      cmpFirst: !c.reply,
      cmpTitle: tx(me && (st.letters as Letter[]).some((l) => l.sender_id === me.id) ? "cpNewTitle" : "cpFirstTitle"),
      // a letter to whoever it finds (not a reply, not to a cat pal picked): to one person — not posted anywhere
      cmpNext: () => this.cmpNext(), cmpBack: () => this.cmpBack(), cmpClose: () => this.cmpClose(), cmpSend: () => this.cmpSend(),
    };
    return {
      t, myName,
      // what my cat is like (a few words, on its profile): for "a cat like mine" — theirs and yours
      catTraits: { label: tx("cpTraits"), items: TRAITS.map((id) => { const mine = st.myTraits as string[], on = mine.includes(id); return { id, label: tx("tr_" + id), on, tap: () => this.setMyTraits(on ? mine.filter((x) => x !== id) : [...mine, id]) }; }) },
      // CatPal Plus: its three things, and joining (test-only: nothing is charged, kept on this device)
      // (on Plus: no joining again — the sheet is where the plan is looked after: when it renews, or that it's for good)
      plus: (() => {
        const renew = nextRenewal(planNow), dateText = renew.toLocaleDateString(LOC, { year: "numeric", month: "long", day: "numeric" });
        const pickJoin = (kind: "annual" | "lifetime") => this.setPlan({ plus: true, kind, since: new Date().toISOString(), renews: kind === "annual" });
        return { open: !!st.plusOpen, close: () => this.setState({ plusOpen: false }), openIt: () => this.setState({ plusOpen: true }), on: planNow.plus, birds: planNow.birds,
          name: "CatPal Plus", tagline: tx("plTagline"), badge: "Plus",
          status: planNow.plus ? tx("plActive") : planNow.birds ? tx("plBirds", { n: planNow.birds }) : tx("plOff"),
          perks: [["🌏", tx("plPick"), tx("plPickSub")], ["🎟️", tx("plStamps"), tx("plStampsSub")], ["✦", tx("plFast"), tx("plFastSub")]].map(([icon, title, sub]) => ({ icon, title, sub })),
          // looking after it (on Plus)
          manage: planNow.plus ? { title: tx("plManageTitle"), kind: tx(planNow.kind === "lifetime" ? "plLifetime" : "plAnnual"),
            line: planNow.kind === "lifetime" ? tx("plLifetimeLine") : planNow.renews ? tx("plRenewsOn", { d: dateText }) : tx("plEndsOn", { d: dateText }),
            renewLabel: planNow.kind === "lifetime" ? "" : tx(planNow.renews ? "plManageRenew" : "plResumeRenew"), toggleRenew: () => this.setPlan({ renews: !planNow.renews }) } : null,
          // joining (not on Plus): a year, or for good
          joins: planNow.plus ? [] : [{ id: "annual", label: tx("plJoinAnnual"), price: L === "ko" ? PLAN.annual.ko : PLAN.annual.en, tap: () => pickJoin("annual") },
            { id: "lifetime", label: tx("plJoinLifetime"), price: L === "ko" ? PLAN.lifetime.ko : PLAN.lifetime.en, tap: () => pickJoin("lifetime") }],
          priceNote: tx("plPriceNote"), leave: tx("plLeave"), testNote: tx("plTest"), closeLabel: tx("plClose"), sample: PLUS_SAMPLE,
          // (not on sale yet) "Coming soon", nothing to press; sending, replies and email alerts are free
          comingSoon: tx("plComingSoon"), freeNote: tx("plFreeNote"),
          pack: tx("plPack", { n: PLAN.birdsInPack }), packPrice: L === "ko" ? PLAN.packPrice.ko : PLAN.packPrice.en,
          leaveIt: () => this.setPlan({ plus: false }), buyPack: () => this.setPlan({ birds: planNow.birds + PLAN.birdsInPack }) };
      })(),
      // the account sheet: keep my letters with an email (sign up), sign back in on another device, or my settings
      // master controls (testing): held Passport in the dock. Locked: the code. Unlocked: what this account can do
      master: st.master ? (() => {
        const m = st.master, ms = m.state as api.MasterState | null, meId = me?.id || "", acc = st.account as api.Account | null;
        const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
        const testers = (ms?.testers || []).map((t) => ({ id: t.id, on: m.to === t.id, me: t.id === meId,
          label: `${flagOf(t.origin || t.country)} ${t.name}${t.id === meId ? " (me)" : ""}`,
          online: !!t.active && Date.now() - new Date(t.active).getTime() < 5 * 60e3,
          stamps: (t.stamps || []).map((cc) => flagOf(cc)).join(" "), pick: () => this.setMaster({ to: t.id }) }));
        return {
          close: () => this.setState({ master: null }), loading: !!m.loading, missing: !!m.missing, locked: !m.loading && !ms && !m.missing,
          code: m.code, setCode: (e: any) => this.setMaster({ code: e.target.value.slice(0, 80), err: "" }), unlock: () => this.masterUnlock(),
          busy: m.busy, msg: m.msg, err: m.err,
          info: ms && me ? [
            ["Me", `${me.nickname} · ${meId.slice(0, 8)}`],
            ["From / in", `${flagOf(originOf(me))} ${cName(originOf(me))} / ${flagOf(me.country)} ${cName(me.country)}`],
            ["Account", acc?.confirmed ? `confirmed (${st.settings?.notify_letters ? "letter emails on" : "letter emails off"})` : acc?.pendingEmail ? "email not confirmed yet" : "no email (visitor) — no letter emails"],
            ["Travel scale", ms.travel_scale == null ? "?" : String(ms.travel_scale)],
            ["No CatPal → Sophie", ms.fallback == null ? "?" : ms.fallback ? "on" : "off"],
            ["Mail", `${plural(ms.threads, "conversation")} · ${plural(ms.letters, "letter")}`],
            ["On their way", `${ms.flying_to_me} to me · ${ms.flying_from_me} from me`],
            ["Waiting for a CatPal", String(ms.waiting)],
          ].map(([k, val]) => ({ k, v: val })) : [],
          instant: !!ms?.instant,
          toggleInstant: () => ms && this.masterDo("instant", () => api.masterSetInstant(!ms.instant), () => (!ms.instant ? "Your letters now land at once, anywhere." : "Your letters fly at the usual speed again.")),
          flying: ms ? ms.flying_to_me + ms.flying_from_me : 0,
          landNow: () => this.masterDo("land", api.masterLandNow, (n) => `${plural(n || 0, "letter")} landed now.`),
          testers, ccOpts: countryOptions(LOC), cc: m.cc || "", setCc: (cc: string) => this.setMaster({ cc }),
          give: () => m.cc && m.to && this.masterDo("give", () => api.masterGiveStamp(m.to, m.cc), () => `${flagOf(m.cc)} ${cName(m.cc)} stamp given.`),
          // a handful at once (to fill a few passport pages): countries they haven't a test stamp from, picked at random
          giveSome: () => m.to && this.masterDo("giveSome", async () => {
            const had = new Set((ms?.testers || []).find((t) => t.id === m.to)?.stamps || []);
            const pick = ALL_POSTMARKS.filter((cc) => !had.has(cc)).sort(() => Math.random() - 0.5).slice(0, 8);
            await Promise.all(pick.map((cc) => api.masterGiveStamp(m.to, cc)));
            return pick;
          }, (pick) => `${(pick || []).length} stamps given: ${(pick || []).map((cc: string) => flagOf(cc)).join(" ")}`),
          clear: () => m.to && this.masterDo("clear", () => api.masterClearStamps(m.to), (n) => `${plural(n || 0, "test stamp")} taken away.`),
          unread: () => confirm("Mark every letter to you as new again? (No email goes again.)") && this.masterDo("unread", api.masterMarkUnread, (n) => `${plural(n || 0, "letter")} new again.`),
          runMatch: () => this.masterDo("match", api.masterRunMatch, (n) => `${plural(n || 0, "waiting letter")} sent on.`),
          refresh: () => this.masterDo("refresh", () => this.refreshMail(), () => "Mail looked at again."),
          copyId: () => { try { navigator.clipboard.writeText(meId).then(() => this.setMaster({ msg: "Your id is copied." })); } catch (_) {} },
          // CatPal Plus (not on sale): its features on, on this device, for testing — nothing is paid or charged
          plus: !!(st.plan as Plan).plus,
          togglePlus: () => { const on = !(st.plan as Plan).plus; writeMasterPlus(on); this.setState({ plan: { ...(st.plan as Plan), plus: on, kind: "lifetime", renews: false } }); this.setMaster({ msg: on ? "Plus features on, on this device (nothing is paid)." : "Plus features off." }); },
          // the latest letter emails to me: sent, or why not (read already, emails off, no confirmed address…)
          emails: ms?.emails === undefined ? null : (ms.emails || []).map((e) => ({ key: e.created_at + e.kind, when: day(e.created_at) + " " + new Date(e.created_at).toLocaleTimeString(LOC, { hour: "2-digit", minute: "2-digit" }),
            what: (e.kind === "matched" ? "Matched" : "Letter") + (e.from_name ? " from " + e.from_name : ""), status: e.status, why: e.status === "sent" ? "" : e.last_error || (e.status === "pending" ? "waiting for the next run (every minute)" : "") })),
          screens: [["Onboarding story", "?intro"], ["Sample passport", "?ppSample=1"], ["Sample arrival", "?arrSample=1"]].map(([label, q]) => ({ label, go: () => this.masterGo(q) })),
          startOver: () => this.startOver(),
          lock: () => this.masterDo("lock", api.masterLock, () => "Locked on this account."),
        };
      })() : null,
      acct: st.acct ? (() => {
        const a = st.acct, acc = st.account as api.Account | null;
        return { ...a, title: tx(a.mode === "signin" ? "acSignInTitle" : a.mode === "settings" ? "acSettingsTitle" : "acTitle"),
          sub: a.note || tx(a.mode === "signin" ? "acSignInSub" : a.mode === "settings" ? "" : "acSub"),
          emailPh: tx("emPh"), go: tx(a.mode === "signin" ? "acSignInGo" : "acGo"), busyLabel: tx("acSending"),
          notifyLabel: tx("acNotify"), matchNote: tx("acMatchNote"),
          emailLine: acc?.confirmed ? tx("acSignedInAs", { email: acc.email }) : acc?.pendingEmail ? tx("acPending", { email: acc.pendingEmail }) : "",
          resend: a.mode === "settings" && !acc?.confirmed ? tx("acAddEmail") : "", toRegister: () => this.openAccount("register"),
          switchLabel: a.mode === "signin" ? (me ? tx("acToRegister") : "") : a.mode === "register" ? tx("acToSignIn") : "",
          switchTo: () => this.setAcct({ mode: a.mode === "signin" ? "register" : "signin", err: "", sent: "" }),
          signOut: a.mode === "settings" && acc?.confirmed ? tx("acSignOut") : "", doSignOut: () => this.acctSignOut(),
          startOver: me && !acc?.confirmed && a.mode !== "signin" ? tx("acStartOver") : "", doStartOver: () => this.startOver(),
          privacy: tx("acPrivacy"), close: () => { const after = this.state.acct?.after; this.setState({ acct: null }); if (after === "mailbox" && this.state.waitingPal) this.waitToMailbox(); }, closeLabel: tx("plClose"),
          donate: a.mode === "settings" && st.cfg?.donation_url ? { label: tx("dnLabel"), url: st.cfg.donation_url } : null,
          set: (e: any) => this.setAcct({ email: e.target.value.slice(0, 120), err: "" }), submit: () => this.acctSubmit(),
          toggleNotify: () => this.acctToggle("notify"),
          // notifications on this device: for anyone here (no email needed); where they can't be had, why
          push: REPLY_NOTIFY_OFFERED && me ? { on: st.notify === "on", busy: !!st.notifyBusy, label: tx("psNotify"),
            can: st.notify === "on" || st.notify === "off" || st.notify === "failed",
            sub: st.notify === "ios" ? tx("psIOS") : st.notify === "denied" ? tx("arrNotifyDenied") : st.notify === "unavailable" ? tx("psNA") : st.notify === "failed" ? tx("arrNotifyFail") : "",
            toggle: () => (st.notify === "on" ? this.pushOff() : this.pushOn()) } : null };
      })() : null,
      openSettings: me ? () => this.openAccount() : null, settingsLabel: tx(st.account?.confirmed ? "acSettingsTitle" : "acKeepLetters"),
      // Home, once letters have gone or come: the red mailbox — the letters kept in it (0 / 1 / more poking out), the
      // ones not read yet (its badge), the ones on their way to me (a bird far off, nearer as it gets close; the soonest
      // one's time left), and the way in to them
      hmBox: hmMail ? (() => {
        const sample = MB_SAMPLE || MAP_SAMPLE || ARRIVE_SAMPLE, landed = ARRIVE_SAMPLE && Date.now() >= ARRIVE_AT;
        const way = [...(st.inbound || []).map(({ l, at }: { l: Letter; at: number }) => {
          const th = (st.threads as Thread[]).find((t) => t.id === l.thread_id), o = th ? this.otherOf(th) : null;
          return { key: l.id, at, total: Math.max(60e3, at - new Date(l.created_at).getTime()), flag: o ? flagOf(o.country) : "", country: o ? cName(o.country) : "" };
        }), ...(ARRIVE_SAMPLE && !landed && !planNow.plus ? [{ key: "s0", at: ARRIVE_AT, total: ARRIVE_AT - ARRIVE_FROM, flag: flagOf(ARRIVE_LETTER.cc), country: cName(ARRIVE_LETTER.cc) }] : [])].sort((a, b) => a.at - b.at);
        return {
          stored: sample ? 5 + (landed ? 1 : 0) : me ? letters.filter((l) => l.sender_id !== me.id).length : 0,
          unread: sample ? 3 + (landed ? 1 : 0) : unread.length, way, sample: sample ? tx(ARRIVE_SAMPLE ? "mbArriveSampleNote" : "mbSampleNote") : "",
          open: () => { this.go("mailbox", { sheet: null, mbTab: "received" }); this.refreshMail(); }, plus: planNow.plus,
          // the letter button: a new one — or the one you were writing (its photo and words kept), or your turn to reply
          cta: draftOpen ? tx("hbContinue") : homeTurn ? tx("mbReply") : tx("hbNew"),
          T: Object.fromEntries(["hbOpen", "hbContinue", "hbAllRead", "hbCheckOne", "hbCheckMany", "hbSampleTag", "hbNewOne", "hbNewMany", "hbOnWay", "hbMoreWay", "hbArriving", "hbBadge", "hbHM", "tmMin", "tmSec"].map((k) => [k, tx(k)])),
        };
      })() : null,
      mbHome: () => this.go("home", { sheet: null }),
      sIntro: cur === "intro", sOnboard: cur === "onboard", sFeed: cur === "home" && !hmMail, sHomeBox: cur === "home" && hmMail, sShare: cur === "share", sCamera: cur === "camera",
      sInvite: cur === "invite",
      // after the story's Start: "start with a friend?" (my personal link) — and a friend's link to accept
      sPalStart: cur === "palStart", sPalAccept: cur === "palAccept",
      palPage: (() => {
        const p = st.palShare || {}, inv = st.palInv, d = inv?.d, cc = d?.country || "";
        const T = Object.fromEntries(["palTitle", "palDesc", "palInvite", "palSkip", "palMaking", "palSent", "palCopy", "palCopied", "palShare", "palStartGo",
          "palAcceptGo", "palLater", "palGoneTitle", "palGone", "palMine", "palAccepted", "palNotYetSub", "palFirst", "palStartGo2", "ivRetry", "palNoSignup"].map((k) => [k, tx(k)]));
        // asked for later (after a letter, or from the Mailbox): not "start with a friend?" — and it closes, back to where you were
        if (p.later) Object.assign(T, { palTitle: tx("arrInviteQ"), palSkip: tx("palClose"), palStartGo: tx("palClose") });
        return {
          T,
          share: { phase: p.phase || "idle", url: p.url || "", sent: !!p.sent, copied: !!p.copied, err: p.err || "", canShare: kakaoConfigured || (typeof navigator !== "undefined" && !!(navigator as any).share),
            // (no profile yet) your cat's name and country, asked here — made with the link
            me: !me && !p.url ? { nameLabel: tx("palNameLabel"), namePh: tx("palNamePh"), name: p.name || "", setName: (e: any) => this.setState({ palShare: { ...this.state.palShare, name: e.target.value.slice(0, 24), err: "" } }),
              ccLabel: tx("palCountryLabel"), cc: p.cc || guessCountry() || "", ccOptions: countryOptions(LOC), setCc: (e: any) => this.setState({ palShare: { ...this.state.palShare, cc: e.target.value, err: "" } }) } : null,
            quick: QUICK ? tx("quickTag") : "",
            go: () => this.palInviteShare(), copy: () => this.palCopy(), skip: () => this.palStartDone(), done: () => this.palStartDone() },
          accept: inv ? {
            phase: inv.phase, busy: !!inv.busy, err: inv.err || "", ready: !!d?.ready,
            name: d?.nickname || "", flag: cc ? flagOf(cc) : "", country: cc ? cName(cc) : "", photo: d?.photo_path ? api.momentPhotoUrl(d.photo_path) : "",
            stamp: cc ? stampOf(cc) : STAMPS[0], pm: cc ? postmarkOf(cc) : "",
            who: d?.nickname ? tx("palWho", { name: d.nickname }) : tx("palWhoAnon"),
            acceptedText: d?.ready ? tx("palAccepted", { name: d.nickname || "" }) : tx("palAcceptedAnon"),
            go: () => this.palAccept(), later: () => this.palLater(), first: () => this.palFirstLetter(), retry: () => this.loadPalInvite(), home: () => this.palLater(),
          } : null,
        };
      })(),
      // a letter that came by link: the envelope, then the letter (the Mailbox's), and "Write back"
      ivPage: (() => {
        const inv = st.inv; if (!inv) return null;
        const d = inv.d, cc = d?.sender_country || "";
        const letter = d && d.status === "ok" ? {
          key: "inv-" + inv.token.slice(0, 8), name: d.sign || d.sender_nickname || "", flag: cc ? flagOf(cc) : "", country: cc ? cName(cc) : "", date: d.created_at ? day(d.created_at) : "",
          dateLong: d.created_at ? day(d.created_at) : "",
          photo: d.photo_path ? api.invitePhotoUrl(d.photo_path) : "", stamp: cc ? stampOf(cc) : STAMPS[0], pm: cc ? postmarkOf(cc) : "", isNew: true, body: d.body || "",
          writeBackLabel: d.mine ? tx("ivYours") : tx("mbWriteBack", { name: d.sender_nickname || "" }),
        } : null;
        return {
          phase: inv.phase, letter, mine: !!d?.mine, err: inv.err || "",
          from: cc ? tx("ivFrom", { flag: flagOf(cc), country: cName(cc) }) : "",
          gone: d && d.status !== "ok" ? tx("ivGone_" + d.status) : "",
          writeBack: d && d.status === "ok" && !d.mine ? () => this.inviteWriteBack() : null,
          retry: () => this.loadInvite(), leave: () => this.leaveInvite(),
          T: Object.fromEntries(["ivTitle", "ivNoSignup", "ivGoneTitle", "ivVisit", "ivRetry", "mbTap", "mbClose", "mbFromLabel", "cpDearName"].map((k) => [k, tx(k)])),
        };
      })(),
      sDeliveryMap: cur === "deliveryMap", sArrived: cur === "arrived", sLetters: cur === "letters", sMailbox: cur === "mailbox", sExplore: cur === "explore", sMap: cur === "map", sPassport: cur === "passport",
      showNav: (["home", "explore", "mailbox"].includes(cur) || (cur === "passport" && !st.ppEdit)) || (cur === "catmap" && !st.cmSel && !st.cmRoute && !st.cmList && !st.cmPlaceOpen), tabs,
      showBack: ["onboard", "letters", "map"].includes(cur) || (cur === "share" && !st.todayMode),
      back: () => { this.stopCam(); this.go(backMap[cur] || "home", { sheet: null }); },
      navItems,
      goHome: () => this.go(me ? "home" : "onboard", { sheet: null }),
      authReady: st.authReady,

      // intro (2 steps)
      introStep: st.introStep,
      introNext: () => { const n = this.state.introStep || 0; if (me) this.go("home", { sheet: null }); else if (n < 2) this.setState({ introStep: n + 1 }); else this.go("onboard", { sheet: null }); },
      introTo: (i) => this.setState({ introStep: i }),
      // onboarding world map: letters from Seoul to cat lovers around the world and back (illustration)
      introMapSrc: "./globe.html?mode=mini&bg=E8EFF3&from=" + globePoint("KR") + "&pals=" + ["GB", "IT", "JP", "TW", "TH", "AU"].map((c) => globePoint(c) + ":b").join(","),

      // onboarding
      onbNick: st.onbNick, setOnbNick: (e) => this.setState({ onbNick: e.target.value.slice(0, 24), onbErr: "" }),
      onbCountry: st.onbCountry, setOnbCountry: (e) => this.setState({ onbCountry: e.target.value, onbErr: "" }),
      onbFlag: st.onbCountry ? flagOf(st.onbCountry) : "🌏", onbPm: st.onbCountry ? postmarkOf(st.onbCountry) : "./assets/pm/seoul.png",
      onbBusy: st.onbBusy, onbErr: st.onbErr, join: () => this.join(), countryOpts: opts,
      onbReady: !!st.onbNick.trim() && !!st.onbCountry && !st.onbBusy,

      // home (cat mail)
      homeFeatured, journey, recentLetters, hasRecent: recentLetters.length > 0,
      ...(() => {
        // home map: CatPals' countries with the direction letters have travelled
        const routes = pals.map((e) => {
          const got = e.threads.some((t) => (byThread[t.id] || []).some((l) => l.sender_id !== me.id));
          return globePoint(e.p.country) && e.p.country !== myCC ? globePoint(e.p.country) + ":" + (e.iWrote && got ? "b" : e.iWrote ? "s" : "r") : "";
        }).filter(Boolean);
        if (!routes.length && featured && globePoint(featured.cc) && featured.cc !== myCC) routes.push(globePoint(featured.cc) + ":r");
        const lastAt = letters.length ? letters[letters.length - 1].created_at : featured ? featured.date : null;
        const rel = (iso) => when(iso);
        const cmRoutes = routes.map((r) => { const [x, y, d] = r.split(":"); return { lon: +x, lat: +y, dir: d }; });
        return {
          cmRoutes,
          miniMapSrc: "./globe.html?mode=mini&bg=F4F2EE&from=" + globePoint(myCC || "KR") + "&pals=" + routes.join(","),
          mapTitle: tx("hMapTitle"),
          mapSub: pals.length ? tx("hMapPals", { n: pals.length, c: palCountries, nw: tx(pals.length === 1 ? "wPal" : "wPals"), cw: tx(palCountries === 1 ? "wCountry" : "wCountries") })
            : journey ? tx("hJourneyTitle", { from: journey.from, to: journey.to }) + " · " + journey.km : tx("hMapEmpty"),
          mapLast: lastAt ? rel(lastAt) : "", mapLastLabel: tx("hLastLetter"),
          goMap: () => this.go("map", { sheet: null }),
        };
      })(),
      hey: tx("hHey", { name: myName }), heyLine: unread.length ? tx("hHeyNew", { n: unread.length }) : tx("hHeyNone"),
      unreadCount: unread.length,
      fromWho: featured ? tx("hFromWho", { name: featured.who, country: cName(featured.cc) }) : "",
      journeyTitle: journey ? tx("hJourneyTitle", { from: journey.from, to: journey.to }) : "",
      heroPhotos: [...new Set([...st.feed.map((m) => photoOf(m)), ...recentLetters.map((r) => r.photo)].filter((u) => u && u !== (featured && featured.photo)))].slice(0, 2),
      homeLoading: st.feedState === "loading" && !featured,
      homeGlobeSrc: "./globe.html?mode=hero&bg=F7F2EA&from=" + (featured ? globePoint(featured.cc) : "") + "&to=" + globePoint(myCC || "KR") + "&k=" + (featured ? featured.id : "none"),
      openToday: () => this.openToday(), nextToday: () => this.nextToday(), closeOpen: () => this.setState({ openFx: null, viewMoment: null }),
      openCard, ...home2, ...exPage, ...cmpVals,
      sCatMap: cur === "catmap", goCatMap: () => { this.go("catmap", { sheet: null, cmSel: null, cmRoute: null }); this.loadMap(); },
      // Cat Map tab: moments + public letters by country (moments only until the Explore migration is applied)
      ...(() => {
        const useEx = st.exState === "ready";
        const n = useEx ? exAll.length : st.mapMoments.length, groups = useEx ? Object.values(exG) : cmGroups;
        const sel = st.cmSel;
        const selItems = useEx && sel ? exAll.filter((x) => x.author_country === sel) : [];
        return {
          cmMapGroups: groups,
          // the feed chip's faces: a few of the cats in it, one per cat lover (their latest), and how many more
          ...(() => {
            const byUser = new Map<string, string>();
            for (const [uid, photo] of useEx ? exAll.map((it) => [it.author_id, api.feedPhotoUrl(it)]) : st.mapMoments.map((m) => [m.user_id, photoOf(m)])) if (uid && photo && !byUser.has(uid)) byUser.set(uid, photo);
            const all = [...byUser.values()];
            return { cmFeedFaces: all.slice(0, 3), cmFeedMore: Math.max(0, all.length - 3) };
          })(),
          cmSub2: groups.length ? tx("cmSub", { n, c: groups.length, nw: tx(n === 1 ? "wMoment" : "wMoments"), cw: tx(groups.length === 1 ? "wCountry" : "wCountries") }) : tx("cmEmpty"),
          cmSel2: !sel ? null : useEx ? { cc: sel, flag: flagOf(sel), name: cName(sel), countText: tx("cmCount", { n: selItems.length, nw: tx(selItems.length === 1 ? "wMoment" : "wMoments") }),
            cards: selItems.map((it) => ({ id: it.kind + it.id, photo: api.feedPhotoUrl(it), caption: it.message || "", who: it.author_nickname, whoFlag: flagOf(it.author_country), mine: !!me && it.author_id === me.id,
              likes: it.like_count, liked: it.liked_by_me, like: () => this.toggleFeedLike(it), isLetter: it.kind === "letter", moment: it.kind === "moment" ? asMoment(it) : null, cc: it.author_country, country: cName(it.author_country), open: it.kind === "moment" ? () => this.openMoment(asMoment(it)) : null })) } : null,
        };
      })(),
      // the latest letter's journey, shown on the globe like the original delivery card
      cmFlight: (() => {
        // a letter's way shows on the Map once (one that came to you, not yet seen fly); after that the Map is as it always is
        const l = letters[letters.length - 1], th = l && threadById[l.thread_id];
        if (!me || !th || flown().includes(l.id)) return null;
        const o = otherOf(th), mine = l.sender_id === me.id, a = mine ? myCC : o.country, b2 = mine ? o.country : myCC;
        if (!COUNTRY_COORDS[a] || !COUNTRY_COORDS[b2]) return null;
        const d = distanceKm(a, b2);
        return { mine, key: l.id, play: true, doneText: mine && left(l) > 0 ? tx("cmSentGoing", { name: o.nickname, t: eta(left(l)) }) : tx(mine ? "cmSentDone" : "cmGotDone", { name: o.nickname }),
          label: tx(mine ? "cmLastSent" : "cmLastGot"), fromFlag: flagOf(a), from: cName(a), toFlag: flagOf(b2), to: cName(b2), who: o.nickname,
          km: d == null ? "" : fmt(d) + " km", when: when(l.created_at),
          a: { lon: COUNTRY_COORDS[a][0], lat: COUNTRY_COORDS[a][1] }, b: { lon: COUNTRY_COORDS[b2][0], lat: COUNTRY_COORDS[b2][1] } };
      })(),
      // the World's birds (GlobeMap3D journeys): other people's letters only as far as they made them public (a letter
      // shared on the Map, its recipient's country shown only with their consent) — country to country, never the letter
      // itself; a bird landing changes nothing about a letter. With no public ones, examples (EXAMPLE_WAYS, between the
      // example profiles), said so. (Yours fly in My CatPals: the latest letter's own flight.) ?mapSample=1: samples
      ...(() => {
        const at = (cc: string) => (COUNTRY_COORDS[cc] ? { lon: COUNTRY_COORDS[cc][0], lat: COUNTRY_COORDS[cc][1] } : null);
        const out: any[] = [], seen = new Set<string>();
        // who those letters are from (the strip at the top: one entry per sender, their way to where it went)
        const senders: any[] = [], sent = new Set<string>();
        const add = (key: string, a: string, b: string, mine: boolean, info: { kind: string; status: string; at?: string }, who?: { id: string; name: string; photo: string; more?: any }) => {
          const pa = at(a), pb = at(b); if (!pa || !pb || a === b || seen.has(key)) return;
          seen.add(key); out.push({ key, a: pa, b: pb, mine, onTap: () => this.setState({ cmJourney: { ...info, from: a, to: b } }) });
          if (who && !sent.has(who.id)) { sent.add(who.id); senders.push({ key: who.id, name: who.name, photo: who.photo, cc: a, flag: flagOf(a), country: cName(a), toFlag: flagOf(b), toCountry: cName(b), km: (() => { const d = distanceKm(a, b); return d == null ? "" : fmt(d) + " km"; })(), route: flagOf(a) + " " + cName(a) + "  →  " + flagOf(b) + " " + cName(b), ...who.more }); }
        };
        let examples = false;
        if (MAP_SAMPLE) {
          const ago = (d: number) => new Date(Date.now() - d * 864e5).toISOString();
          add("s-FR-US", "FR", "US", false, { kind: "public", status: "delivered", at: ago(3) });
          add("s-JP-AU", "JP", "AU", false, { kind: "public", status: "delivered", at: ago(5) });
          add("s-TW-FR", "TW", "FR", false, { kind: "public", status: "delivered", at: ago(6) });
        } else {
          if (me && st.exState === "ready") for (const it of exAll as FeedItem[]) {
            if (it.kind !== "letter" || !it.recipient_country) continue;
            add("p-" + it.id, it.author_country, it.recipient_country, false, { kind: "public", status: "delivered", at: it.created_at },
              { id: it.author_id, name: it.author_nickname || it.cat_name || "", photo: api.feedPhotoUrl(it),
                // a real person: what they've made public — their cat's name and the letter they shared (there's no intro yet)
                more: { toName: it.recipient_nickname || "", cat: it.cat_name || "", shared: it.message || "", moreHere: tx("snMoreHere", { country: cName(it.author_country) }) } });
            if (out.length >= 12) break;
          }
          // no public exchange to show yet: examples — never anyone's letter (no names, no dates), between the example
          // cat lovers, only where nobody real is placed (so no example bird ever lands on a real person)
          if (!out.length) {
            const real = new Set<string>([...(st.mapMoments as MomentCard[]).map((m) => m.country), ...(st.exState === "ready" ? (exAll as FeedItem[]).map((it) => it.author_country) : [])]);
            const exOf = (cc: string) => EXAMPLE_PROFILES.find((x) => x[0] === cc);
            for (const [a, b] of EXAMPLE_WAYS) if (!real.has(a) && !real.has(b)) {
              const p = exOf(a), q = exOf(b);
              add("x-" + a + b, a, b, false, { kind: "example", status: "example" }, p ? { id: "ex-" + a, name: p[1], photo: p[2], more: { example: true, active: EXAMPLE_ACTIVE.includes(a), bio: tx("exBio" + a), toName: q ? q[1] : "", toPhoto: q ? q[2] : "" } } : undefined);
            }
            examples = out.length > 0;
          }
        }
        // letters on the way, the world over (the chip at the top and its list — one count, one list): the public ones
        // (shared on the Map) not landed yet by the app's own clock (sent + the bird's time between the two countries),
        // and mine — going out or coming in — still in the air. Landed ones are left out; examples never count
        const transit: any[] = [], tSeen = new Set<string>(), now0 = Date.now();
        const tRow = (key: string, a: string, b: string, at: number, fromName: string, photo: string, toName: string, act: any) => {
          if (tSeen.has(key) || at <= now0 || !COUNTRY_COORDS[a] || !COUNTRY_COORDS[b]) return; tSeen.add(key);
          transit.push({ key, name: fromName, photo, flag: flagOf(a), toFlag: flagOf(b), toName: toName || cName(b), at, left: tx("trLeft", { t: eta(at - now0) }), act });
        };
        if (me && !MAP_SAMPLE) {
          for (const l of sentL) { const th = threadById[l.thread_id]; if (!th) continue; const o = otherOf(th); tRow(l.id, myCC, o.country, this.arriveAt(l), tx("nwMe"), photoOf(st.mine[0]) || "", o.nickname, { pal: o.id }); }
          for (const x of (st.inbound || []) as { l: Letter; at: number }[]) { const th = threadById[x.l.thread_id]; if (!th) continue; const o = otherOf(th); tRow(x.l.id, o.country, myCC, x.at, o.nickname, latestMomentOf(o.id), tx("nwMe"), { pal: o.id }); }
          if (st.exState === "ready") for (const it of exAll as FeedItem[]) {
            if (it.kind !== "letter" || !it.recipient_country) continue;
            tRow(it.id, it.author_country, it.recipient_country, new Date(it.created_at).getTime() + travelMs(it.author_country, it.recipient_country), it.author_nickname || it.cat_name || "", api.feedPhotoUrl(it), it.recipient_nickname || "",
              { journey: { kind: "public", status: "delivered", at: it.created_at, from: it.author_country, to: it.recipient_country } });
          }
        }
        transit.sort((x, y) => x.at - y.at);
        const j = st.cmJourney;
        return {
          cmTransit: { n: transit.length, list: transit, chip: transit.length === 1 ? tx("trChipOne") : transit.length ? tx("trChip", { n: transit.length }) : tx("trNone"),
            title: tx("trTitle", { n: transit.length }), close: tx("cmClose"), me: tx("nwMe"),
            show: (r: any) => { if (r.act?.pal) this.setState((p2) => ({ cmRoute: r.act.pal, cmSel: null, cmList: null, cmFrom: p2.cmFrom || "pals" })); else if (r.act?.journey) this.setState({ cmJourney: r.act.journey }); } },
          cmJourneys: out, cmJourneyEx: examples ? tx("jExNote") : "", cmExamplesOn: examples,
          // the senders strip (collapsed: two faces and a count, "Sending letters"; open: each of them, to see on the map)
          cmSenders: senders.length ? { list: senders, example: examples, n: senders.length, title: tx(examples ? "snTitle" : "snTitlePublic"), tag: examples ? tx("exTag") : "",
            note: examples ? tx("jExNote") : "", view: tx("snView"), open: tx("snOpen"), shut: tx("snShut"), about: tx("snAbout"), sharedLabel: tx("snShared"),
            exNote: tx("exProfileNote"), close: tx("cmClose") } : null,
          // a bird tapped: what it carries, as far as you may know — whose letter, from where to where, how it stands
          cmJourney: j ? { title: tx({ sent: "jSent", got: "jGot", public: "jPublic", example: "jExample" }[j.kind]), route: flagOf(j.from) + " " + cName(j.from) + "  →  " + flagOf(j.to) + " " + cName(j.to),
            status: j.status === "example" ? tx("jExampleSub") : tx({ read: "stRead", delivered: "stDelivered", new: "stNew" }[j.status]), when: j.at ? when(j.at) : "", note: tx("jNote"), mine: j.kind === "sent" || j.kind === "got",
            sample: MAP_SAMPLE ? tx("cmSampleNote") : "", close: () => this.setState({ cmJourney: null }) } : null,
        };
      })(),
      // my cat pals on the Map: pick one to see the way between you — both countries in view on the globe; in the same
      // country, the globe zooms into it and the country map takes over (country level: there are no cities yet)
      ...(() => {
        const at = (cc: string) => (COUNTRY_COORDS[cc] ? { lon: COUNTRY_COORDS[cc][0], lat: COUNTRY_COORDS[cc][1] } : null);
        const myL = me ? [...letters].reverse().find((l) => l.sender_id === me.id && l.photo_path) : null;
        const myPhoto = (myL && st.urls[myL.photo_path]) || photoOf(st.mine[0]) || "";
        // the way on with them, right there: "Reply to …" (their letter was the last) or "Write to …", on the usual paper
        // each cat pal: letters each way (and when the latest went / came), unread ones; where (no place: no marker)
        const letterN = (n: number, k: string) => tx(k, { n, w: tx(n === 1 ? "wLetter" : "wLetters") });
        // active lately: what you can see of them in the last 7 days — a letter to you, or a moment they shared (there is
        // no "last seen" kept, so nothing more is claimed)
        const week = Date.now() - 7 * 864e5, recent = (iso?: string) => !!iso && new Date(iso).getTime() > week;
        const lastMomentAt = (uid: string) => ((st.mapMoments as MomentCard[]).find((m) => m.user_id === uid) || (st.feed as MomentCard[]).find((m) => m.user_id === uid))?.created_at;
        const mk = (id: string, name: string, cc: string, photo: string, sent: string[], got: string[], unread: number, open: (() => void) | null, theirsLast: boolean, write: () => void, active = false) => {
          const n = sent.length + got.length, lastS = sent.sort().slice(-1)[0] || "", lastG = got.sort().slice(-1)[0] || "", last = lastS > lastG ? lastS : lastG;
          return {
            id, name, cc, flag: flagOf(cc), country: cName(cc), photo, n, ...(at(cc) || { lon: 0, lat: 0 }), placed: !!at(cc), unread,
            nText: letterN(n, "mbLetters"), sentN: sent.length, gotN: got.length,
            sentText: letterN(sent.length, "cmNSent"), gotText: letterN(got.length, "cmNGot"),
            sentWhen: lastS ? when(lastS) : "", gotWhen: lastG ? when(lastG) : "", when: last ? when(last) : "",
            sentAt: lastS, gotAt: lastG, lastAt: last, active: active || recent(lastG), open, km: myCC && cc && myCC !== cc ? km(myCC, cc) : "", replyLabel: tx(theirsLast ? "cmReplyTo" : "lWriteTo", { name }), write,
          };
        };
        const ago = (d: number) => new Date(Date.now() - d * 864e5).toISOString();
        const sample = (name: string, cc: string, photo: string, s2: number, r2: number, u: number) => mk("s-" + cc.toLowerCase(), name, cc, photo,
          Array.from({ length: s2 }, (_, i) => ago(2 + i * 3)), Array.from({ length: r2 }, (_, i) => ago(1 + i * 4 + (cc === "JP" ? 9 : 0))), u, null, true, () => this.sampleWriteBack({ name, cc, photo, body: "" }));
        const list = MAP_SAMPLE ? [
          sample("Léa", "FR", "./assets/cats/cat-2.jpg", 2, 2, 1), sample("Yuki", "JP", "./assets/cats/cat-3.jpg", 1, 2, 0), sample("Mochi", COUNTRY_COORDS[myCC] ? myCC : "KR", "./assets/cats/cat-6.jpg", 2, 1, 0),
        ] : pals.map((e) => {
          const t = latestThreadWith(e.p.id), ls = e.threads.flatMap((x) => byThread[x.id] || []), tl = t ? byThread[t.id] || [] : [], last = tl[tl.length - 1];
          const sent = ls.filter((l) => l.sender_id === me.id).map((l) => l.created_at), got = ls.filter((l) => l.sender_id !== me.id).map((l) => l.created_at);
          return mk(e.p.id, e.p.nickname, e.p.country, e.photo || latestMomentOf(e.p.id), sent, got, ls.filter((l) => l.sender_id !== me.id && !l.read_at).length,
            t ? () => this.openThread(t.id) : null, !!last && last.sender_id !== me.id,
            // "Write a letter": a new letter, with them already chosen as who it goes to (Send to, on its preview)
            () => { this.setState({ cmRoute: null, cmList: null }); if (t) { this.setState({ threadId: t.id, pendingMoment: null }); this.writeIn(); } else { this.openCompose(); this.setCmp({ to: e.p.id }); } }, recent(lastMomentAt(e.p.id)));
        });
        const homeCC = MAP_SAMPLE && !COUNTRY_COORDS[myCC] ? "KR" : myCC;
        const p = list.find((x) => x.id === st.cmRoute) || null;
        // picked from a list (Sent / Received / CatPals): its colour marks them, on the card and on the globe
        const tint = { sent: "#E5483D", received: "#3F7FD6", pals: "#A05245" }[st.cmFrom || "pals"];
        const route = p && homeCC ? {
          key: p.id, same: p.cc === homeCC, a: at(homeCC), b: at(p.cc), cc: p.cc, placed: !!(at(homeCC) && p.placed), tint, from: st.cmFrom || "pals",
          stat: st.cmFrom === "sent" ? p.sentText + (p.sentWhen ? " · " + p.sentWhen : "") : st.cmFrom === "received" ? p.gotText + (p.gotWhen ? " · " + p.gotWhen : "") : p.nText + (p.when ? " · " + p.when : ""),
          me: { name: MAP_SAMPLE ? "Tori" : myName, flag: flagOf(homeCC), country: cName(homeCC), photo: MAP_SAMPLE ? "./assets/cats/cat-1.jpg" : myPhoto, mine: true },
          them: p, km: p.cc !== homeCC ? km(homeCC, p.cc) : "",
        } : null;
        // the summary's three lists: who you've written to, who's written to you, and all your cat pals (one row each)
        const newest = (k: "sentAt" | "gotAt" | "lastAt") => (a: any, b: any) => (a[k] < b[k] ? 1 : -1);
        const lists = {
          sent: list.filter((x) => x.sentN).sort(newest("sentAt")).map((x) => ({ ...x, count: x.sentText, at: x.sentWhen })),
          received: list.filter((x) => x.gotN).sort(newest("gotAt")).map((x) => ({ ...x, count: x.gotText, at: x.gotWhen })),
          pals: [...list].sort(newest("lastAt")).map((x) => ({ ...x, count: x.nText, at: x.when })),
        };
        // the Map's two views. The World: one marker for each place people who shared something publicly are placed at
        // (their country — nothing finer is made up; a moment, or a letter shared on the Map), never you; tapped, that
        // place's cats. With no public exchange to show yet, the example cat lovers too (where no one real is placed; their
        // own markers, "Example"). My CatPals: you and your cat pals only, a red badge for letters from them not read yet,
        // one way to each (however many letters went)
        // here right now (Realtime presence): the red dot on their marker — you aren't on the World, so never yours
        const online = new Set<string>((st.online || []).filter((id: string) => !me || id !== me.id));
        const worldBy: Record<string, { ids: Set<string>; photo: string }> = {};
        const addPublic = (uid: string, cc: string, photo: string) => {
          if (!uid || !cc || !at(cc) || (me && uid === me.id)) return;
          const o = worldBy[cc] || (worldBy[cc] = { ids: new Set(), photo }); o.ids.add(uid); if (!o.photo) o.photo = photo;
        };
        for (const m of st.mapMoments as MomentCard[]) addPublic(m.user_id, m.country, photoOf(m));
        if (st.exState === "ready") for (const it of exAll) addPublic(it.author_id, it.author_country, api.feedPhotoUrl(it));
        const cmPlaces: any[] = MAP_SAMPLE ? []
          : Object.entries(worldBy).map(([cc, g]) => ({ id: "place-" + cc, cc, ...at(cc)!, count: g.ids.size, photo: g.photo, pals: [], others: g.ids.size, active: [...g.ids].some((id) => online.has(id)),
            country: cName(cc), flag: flagOf(cc), othersText: tx("cmPlaceOthers", { n: g.ids.size, w: tx(g.ids.size === 1 ? "wLover" : "wLovers") }), momentsLabel: tx("cmPlaceMoments", { country: cName(cc) }) }));
        // the real CatPals (who a letter can go to), by country: a marker each where nothing public is placed yet — how
        // many, never who (no name, no photo: their cat's photos are in their letters, for the one they wrote to only)
        if (!MAP_SAMPLE) for (const w of (st.worldPals || []) as api.WorldCatpals) {
          if (worldBy[w.cc] || !at(w.cc)) continue;
          cmPlaces.push({ id: "cp-" + w.cc, cc: w.cc, ...at(w.cc)!, count: w.n, photo: "./assets/catpal-icon.png", pals: [], others: 0, catpals: w.n, active: w.active,
            country: cName(w.cc), flag: flagOf(w.cc), othersText: tx(w.n === 1 ? "cmCatpalHere1" : "cmCatpalsHere", { n: w.n }), momentsLabel: "" });
        }
        const publicWays = st.exState === "ready" && (exAll as FeedItem[]).some((it) => it.kind === "letter" && it.recipient_country && it.recipient_country !== it.author_country && at(it.author_country) && at(it.recipient_country));
        // (?mapSample=1: the examples too, around your sample cat pals — not where one of them is)
        const palCC = new Set(MAP_SAMPLE ? list.filter((x) => x.placed).map((x) => x.cc) : []);
        if (MAP_SAMPLE || !publicWays) for (const [cc, name, photo] of EXAMPLE_PROFILES) {
          if (worldBy[cc] || palCC.has(cc) || !at(cc) || cmPlaces.some((x) => x.cc === cc)) continue;   // (never where real CatPals are)
          cmPlaces.push({ id: "ex-" + cc, cc, ...at(cc)!, count: 1, photo, pals: [], others: 0, example: { name, photo }, active: EXAMPLE_ACTIVE.includes(cc), country: cName(cc), flag: flagOf(cc), othersText: "", momentsLabel: "" });
        }
        // the World at a glance (its headline): how many cats, in how many countries, and how many here right now — the
        // real ones; none yet, the examples' (said so)
        const realPl = cmPlaces.filter((p) => !p.example), statOf = realPl.length ? realPl : cmPlaces;
        const nCats = statOf.reduce((a, p) => a + (p.count || 1), 0), nCC = new Set(statOf.map((p) => p.cc)).size;
        // (who's here right now: the real ones only — none known, no number at all)
        const nNow = realPl.length && !MAP_SAMPLE ? online.size : 0;
        const cmStat = statOf.length ? { text: tx("cmStat", { n: nCats, c: nCC, cats: tx(nCats === 1 ? "wCat" : "wCats"), countries: tx(nCC === 1 ? "wCountry" : "wCountries") }),
          online: nNow ? tx("cmOnlineN", { n: nNow }) : "", tag: realPl.length && !MAP_SAMPLE ? "" : tx("exTag"), activity: tx("nwWorld") } : null;
        const placedPals = list.filter((x) => x.placed);
        // letters with my cat pals still on their way (mine going, theirs coming): a bird flying each one's way, again
        // and again till it lands — a picture of it on its way, not where it is (the World and My CatPals both)
        const home = homeCC ? at(homeCC) : null, palAt = (id: string) => placedPals.find((x) => x.id === id) || null;
        // (tapped, a letter's bird says how its trip goes: when it lands, how long it is in all, how far)
        const fly = (key: string, palId: string, toMe: boolean, trip?: { sent: number; lands: number }) => {
          const x = palAt(palId); if (!home || !x || x.cc === homeCC) return null;
          return { key, a: toMe ? { lon: x.lon, lat: x.lat } : home, b: toMe ? home : { lon: x.lon, lat: x.lat }, mine: true, toMe, palId, trip, cc: x.cc, name: x.name,
            onTap: () => this.setState({ cmTrip: key, cmJourney: null }) };
        };
        const flying = (MAP_SAMPLE ? [fly("sf-fr", "s-fr", false, { sent: Date.now() - 2 * 3600e3, lands: Date.now() + 5 * 3600e3 }), fly("sf-jp", "s-jp", true, { sent: Date.now() - 3600e3, lands: Date.now() + 2 * 3600e3 })]
          : me ? [...(letters as Letter[]).filter((l) => l.sender_id === me.id && left(l) > 0).map((l) => { const th = threadById[l.thread_id]; return th ? fly(l.id, otherOf(th).id, false, { sent: new Date(l.created_at).getTime(), lands: this.arriveAt(l) }) : null; }),
            ...(st.inbound as { l: Letter; at: number }[]).map(({ l, at }) => { const th = st.threads.find((t: Thread) => t.id === l.thread_id); return th ? fly(l.id, otherOf(th).id, true, { sent: new Date(l.created_at).getTime(), lands: at }) : null; })] : []).filter(Boolean) as any[];
        // the trip of the bird tapped
        const tripOf = flying.find((f: any) => f.key === st.cmTrip);
        const myPlace = homeCC && at(homeCC) ? [{ id: "me", cc: homeCC, ...at(homeCC)!, count: 1, photo: MAP_SAMPLE ? "./assets/cats/cat-1.jpg" : myPhoto, mine: true }] : [];
        const sel = st.cmMineSel ? list.find((x) => x.id === st.cmMineSel) || null : null;
        const mapHasMail = MAP_SAMPLE || (!!me && ((letters as Letter[]).length > 0 || !!st.waiting));
        const view = !mapHasMail ? "world" : st.cmView || mapView() || "mine";
        return {
          cmPals: list.filter((x) => x.placed), cmRoute: route, cmPalCount: MAP_SAMPLE ? list.length : pals.length, cmLang: L, cmPlaces, cmStat,
          // the top of the Map: my own letters, at a glance — how many CatPals, in how many countries; how many letters
          // each way (landed ones; the sample's said so) — none yet: said so
          cmMyStat: (() => {
            const nPals = list.length, nCC = new Set(list.map((x) => x.cc).filter(Boolean)).size;
            const sentN = list.reduce((a, x) => a + x.sentN, 0), gotN = list.reduce((a, x) => a + x.gotN, 0);
            if (!nPals && !sentN) return { text: tx("myNone"), sub: "", tag: "" };
            return { text: tx("myStat", { p: nPals, pals: tx(nPals === 1 ? "wPal" : "wPals"), c: nCC, countries: tx(nCC === 1 ? "wCountry" : "wCountries") }),
              sub: tx("mySub", { s: sentN, r: gotN }), sent: tx("mySent", { s: sentN }), got: tx("myGot", { r: gotN }), tag: MAP_SAMPLE ? tx("exTag") : "" };
          })(),
          // the view: the World (at first) or My CatPals — the last one picked, kept on this device
          // All / Mine: Mine first once you've letters with someone; none yet: only All (the live cats), and the way
          // to a first letter
          cmHasMail: mapHasMail, cmFirstCta: mapHasMail ? null : { label: tx("hmCtaFirst"), go: () => this.openCompose() },
          // the live ones (All, at the top): cats here right now (the real ones only; with none real yet, the examples', said so)
          cmLive: (() => {
            const realPl = cmPlaces.filter((p: any) => !p.example);
            const n = realPl.length && !MAP_SAMPLE ? online.size : cmPlaces.filter((p: any) => p.example && p.active).length;
            return { text: n === 1 ? tx("lvOne") : n ? tx("lvNow", { n }) : tx("lvNone"), tag: realPl.length && !MAP_SAMPLE ? "" : tx("exTag") };
          })(),
          // a cat's profile, opened on the map: (Plus) writing to them; otherwise what Plus is — or a random CatPal
          cmPlus: (st.plan as Plan).plus, cmPlusOpen: () => this.setState({ plusOpen: true }), cmRandom: () => this.openCompose(),
          // (a country's CatPals tapped) a letter: on Plus, to a CatPal there; otherwise to a random CatPal, as always
          cmWriteCountry: (cc: string) => { this.openCompose(); if ((this.state.plan as Plan).plus && cc) this.setCmp({ match: { country: cc } }); },
          cmWriteTo: (m: MomentCard) => { if (!(st.plan as Plan).plus) { this.setState({ plusOpen: true }); return; } this.writeToMoment(m); },
          cmPfT: { write: tx("pfWrite"), random: tx("pfRandom"), plusNote: tx("pfPlusNote"), live: tx("pfLive"), moment: tx("pfMoment") },
          cmTrip: tripOf && tripOf.trip ? (() => {
            const t = tripOf.trip, now0 = Date.now(), total = Math.max(0, t.lands - t.sent), d = myCC ? distanceKm(myCC, tripOf.cc) : null;
            return { title: tripOf.toMe ? tx("trpGot", { name: tripOf.name }) : tx("trpSent", { name: tripOf.name }),
              route: tripOf.toMe ? flagOf(tripOf.cc) + " " + cName(tripOf.cc) + "  →  " + flagOf(myCC) + " " + cName(myCC) : flagOf(myCC) + " " + cName(myCC) + "  →  " + flagOf(tripOf.cc) + " " + cName(tripOf.cc),
              left: total < 60e3 ? tx("trpInstant") : t.lands - now0 < 60e3 ? tx("hbArrivingSoon") : tx("trpLeft", { t: eta(t.lands - now0) }),
              total: total < 60e3 ? "" : d != null ? tx("trpTotal", { t: eta(total), km: fmt(d) }) : tx("trpTotalNoKm", { t: eta(total) }),
              progress: total ? Math.min(1, Math.max(0, (now0 - t.sent) / total)) : 1, toMe: tripOf.toMe,
              pal: () => this.setState({ cmTrip: null, cmMineSel: tripOf.palId }), palLabel: tx("cmViewLetters"), close: () => this.setState({ cmTrip: null }) };
          })() : null,
          cmView: view, cmSetView: (id: string) => { saveMapView(id); this.setState({ cmView: id, cmMineSel: null, cmSel: null, cmJourney: null, cmTrip: null }); },
          cmMine: {
            places: [...myPlace, ...placedPals.map((x) => ({ id: "pal-" + x.id, palId: x.id, cc: x.cc, lon: x.lon, lat: x.lat, count: 1, photo: x.photo, active: online.has(x.id), badge: x.unread }))],
            // the ways letters have come by (landed ones only — one still on its way is drawn by its bird as it flies)
            routes: placedPals.filter((x) => x.cc !== homeCC).map((x) => {
              const sentIn = x.sentN - flying.filter((f: any) => f.palId === x.id && !f.toMe).length;
              return sentIn > 0 || x.gotN ? { lon: x.lon, lat: x.lat, dir: sentIn > 0 && x.gotN ? "b" : sentIn > 0 ? "s" : "r" } : null;
            }).filter(Boolean),
            pals: placedPals, flying,
            // on the World too, picked out: my cat pals (a warm ring; always their photo), where I am, our ways
            worldPals: placedPals.map((x) => ({ id: "wpal-" + x.id, palId: x.id, cc: x.cc, lon: x.lon, lat: x.lat, count: 1, photo: x.photo, kind: "pal", active: online.has(x.id) })),
            // nothing exchanged yet: where its journey will be, and the way to the first letter
            empty: list.length ? null : { text: tx("cmMineEmpty"), cta: tx("hmCtaFirst"), go: () => this.openCompose() },
            // a cat pal picked: who, how many letters each way (the real ones), their letters
            sel: sel ? { id: sel.id, name: sel.name, place: sel.flag + " " + sel.country, flag: sel.flag, country: sel.country, photo: sel.photo, lon: sel.lon, lat: sel.lat, placed: sel.placed,
              km: sel.km, sentN: sel.sentN, gotN: sel.gotN, sentLabel: tx("mtSent"), gotLabel: tx("mtRecv"), flying: (() => {
                const f = (flying as any[]).filter((x) => x.palId === sel.id && x.trip).sort((a, b) => a.trip.lands - b.trip.lands)[0];
                if (!f) return flying.some((x: any) => x.palId === sel.id) ? tx("cmPalFlying") : "";
                const t = f.trip.lands - Date.now() < 60e3 ? tx("hbArrivingSoon") : tx("trpLeft", { t: eta(f.trip.lands - Date.now()) });
                return (f.toMe ? tx("cmPalComing", { name: sel.name }) : tx("cmPalGoing")) + " · " + t;
              })(), flyingIn: (flying as any[]).some((x) => x.palId === sel.id && x.toMe),
              stat: tx("mtSent") + " " + sel.sentN + " · " + tx("mtRecv") + " " + sel.gotN, open: sel.open, view: tx("cmViewLetters"), sampleNote: MAP_SAMPLE ? tx("cmSampleLetters") : "" } : null,
            pick: (id: string) => this.setState({ cmMineSel: id }), unpick: () => this.setState({ cmMineSel: null }),
          },
          // you, on the close-up map (your country, for now)
          cmMe: homeCC && at(homeCC) ? { ...at(homeCC), photo: MAP_SAMPLE ? "./assets/cats/cat-1.jpg" : myPhoto, name: MAP_SAMPLE ? "Tori" : myName, place: cName(homeCC) } : null,
          cmList: st.cmList ? { id: st.cmList, title: tx({ sent: "mtSent", received: "mtRecv", pals: "cmPalsTab" }[st.cmList]), tint: { sent: "#E5483D", received: "#3F7FD6", pals: "#A05245" }[st.cmList], items: lists[st.cmList], empty: tx("cmListEmpty"), sel: st.cmRoute || null } : null,
          cmPlaceShown: (on: boolean) => { if (!!this.state.cmPlaceOpen !== on) this.setState({ cmPlaceOpen: on }); },
          cmOpenList: (id: string) => this.setState((p2) => ({ cmList: p2.cmList === id ? null : id, cmRoute: null, cmSel: null, cmFrom: id })), cmCloseList: () => this.setState({ cmList: null }),
          cmPick: (id: string, from?: string) => this.setState((p2) => ({ cmRoute: id, cmSel: null, cmList: null, cmFrom: from || p2.cmFrom || "pals" })), cmUnpick: () => this.setState({ cmRoute: null, cmList: null }),
          cmT: Object.fromEntries(["cmBackGlobe", "cmViewLetters", "cmYou", "cmSampleLetters", "cmWriteLetter", "cmNoPlace", "mtSent", "mtRecv", "cmPalsTab", "cmClose", "cmUnread", "cmPlacePals", "exTag", "exProfiles", "exProfileNote", "cmViewWorld", "cmViewMine", "cmSendLetter", "cmCatpalsNote"].map((k) => [k, tx(k)])),
        };
      })(),
      cmGroups, cmHome: COUNTRY_COORDS[myCC] ? { lon: COUNTRY_COORDS[myCC][0], lat: COUNTRY_COORDS[myCC][1] } : null,
      cmSub: cmGroups.length ? tx("cmSub", { n: st.mapMoments.length, c: cmGroups.length, nw: tx(st.mapMoments.length === 1 ? "wMoment" : "wMoments"), cw: tx(cmGroups.length === 1 ? "wCountry" : "wCountries") }) : tx("cmEmpty"),
      cmSel: cmSelGroup && { ...cmSelGroup, cards: cmSelGroup.items.map((m) => ({ id: m.id, photo: photoOf(m), caption: m.caption, who: m.nickname, whoFlag: flagOf(m.author_country), cc: m.author_country, country: cName(m.author_country), mine: !!me && m.user_id === me.id, moment: m, open: () => this.openMoment(m) })) },
      // the flight has landed: "Sent" on the card for a moment; each letter flies only once
      // (you stay on the Map: it's your tab; the move to the Mailbox belongs to sending, from the Arrived page)
      // flown: after its "Sent" / "Arrived" moment, the Map goes back to how it always is (no trace of it left)
      cmFlightDone: (f) => { if (f.key === "sample") return; markFlown(f.key); this.timers.push(setTimeout(() => this.setState({ cmTick: Date.now() }), 2400)); },
      cmSelect: (cc) => this.setState({ cmSel: cc }), cmClose: () => this.setState({ cmSel: null }),
      openFx: st.openFx, goMailbox: () => this.go("mailbox", { sheet: null, mbTab: "received" }),
      myAvatar: photoOf(st.mine[0]), myInitial: (myName || "?").slice(0, 1).toUpperCase(), openProfile: () => this.go("passport", { sheet: null, ppTab: "mine" }),
      // feed
      feedCards: st.feed.map(card), topCards: st.top.map(card), hasTop: st.top.length > 0,
      feedLoading: st.feedState === "loading" && !st.feed.length, feedError: st.feedState === "error" ? st.feedErr : "",
      feedEmpty: st.feedState === "ready" && !st.feed.length, feedEmptyText: st.mine.length ? tx("feedOnlyMine") : tx("noMoments"), moreCats: () => { this.loadFeed(); this.loadTop(); },
      openShare: () => this.openShare(), quickShare: () => this.quickShare(),

      // share
      shareCats: [["my_cat", tx("myCat")], ["met_cat", tx("metCat")]].map(([id, label]) => ({ label, bg: st.shareCat === id ? "#fff" : "transparent", color: st.shareCat === id ? "#22304A" : "#a89f8d", shadow: st.shareCat === id ? "0 1px 3px rgba(0,0,0,.1)" : "none", tap: () => this.setState({ shareCat: id }) })),
      sharePhoto: sharePhoto || "", hasSharePhoto: !!sharePhoto,
      shareCaption: st.shareCaption, setShareCaption: (e) => this.setState({ shareCaption: e.target.value.slice(0, 200), shareErr: "" }), captionCount: st.shareCaption.length,
      shareCatName: st.shareCatName, setShareCatName: (e) => this.setState({ shareCatName: e.target.value.slice(0, 30) }),
      shareCountry: st.shareCountry || myCC, setShareCountry: (e) => this.setState({ shareCountry: e.target.value }),
      shareErr: st.shareErr, shareBusy: st.shareBusy, sharedFx: st.sharedFx, postMoment: () => this.postMoment(),
      shareReady: !!sharePhoto && !!st.shareCaption.trim() && !st.shareBusy,

      // photo sheet + camera (prototype)
      sheetPhoto: st.sheet === "photo",
      closeSheet: () => this.setState({ sheet: null }),
      openPhotoSheet: () => this.setState({ sheet: "photo", photoFor: "moment" }),
      videoRef: this.videoRef || (this.videoRef = React.createRef()),
      albumRef: this.albumRef || (this.albumRef = React.createRef()),
      threadRef: this.threadRef || (this.threadRef = React.createRef()),
      // the thread's way to write: the usual letter paper (in reply to their latest letter, or to them)
      lWrite: lOther ? { label: tx("lWriteTo", { name: lOther.nickname }), sub: tx("lWriteSub"), go: () => this.writeIn() } : null,
      pickAlbum: () => { this.setState({ sheet: null }); this.albumRef.current && this.albumRef.current.click(); },
      pickCamera: () => this.setState({ sheet: null, camErr: false, screen: "camera", prev: cur }),
      onAlbum: (e) => { const f = e.target.files && e.target.files[0]; e.target.value = ""; if (!f) return; this.stopCam(); this.afterPhoto(f); },
      camErr: !!st.camErr,
      capture: () => this.snap(),

      // letters (thread)
      lPal: lOther ? { city: cName(lOther.country), flag: flagOf(lOther.country), dist: km(myCC, lOther.country) } : {},
      lMoment: lMoment ? { photo: photoOf(lMoment), caption: lMoment.caption, catName: lMoment.cat_name || "", mine: !!thr && !!me && thr.owner_id === me.id } : null,
      thread: lLetters.map((l) => {
        const you = !!me && l.sender_id === me.id, photo = l.photo_path ? st.urls[l.photo_path] || "" : "";
        return { key: l.id, text: l.body || "", photo, hasPhoto: !!l.photo_path, them: !you, you, who: ((you ? "FROM " + myName : "FROM " + (lOther ? lOther.nickname : "")) + " · " + day(l.created_at)).toUpperCase(), stamp: STAMPS[l.stamp] || STAMPS[0] };
      }),
      draft: st.draft, setDraft: (e) => this.setState({ draft: e.target.value.slice(0, 500), sendErr: "" }), draftCount: st.draft.length,
      inTransit: st.sending, sendErr: st.sendErr,
      sendBg: (st.draft.trim() || st.draftPhoto) && !st.sending ? "#22304A" : "#B9B2A4",
      draftPhoto: st.draftPhoto || "", hasDraftPhoto: !!st.draftPhoto, noDraftPhoto: !st.draftPhoto,
      replyPhotoRef: this.replyPhotoRef || (this.replyPhotoRef = React.createRef()),
      pickReplyPhoto: () => { this.setState({ photoFor: "letter" }); this.replyPhotoRef.current && this.replyPhotoRef.current.click(); },
      onReplyPhoto: (e) => { const f = e.target.files && e.target.files[0]; e.target.value = ""; if (f) { this.setState({ photoFor: "letter" }); this.afterPhoto(f); } },
      clearReplyPhoto: () => { this.draftBlob = null; this.setState({ draftPhoto: null, draftPublic: false }); },
      draftPublic: !!st.draftPublic && !!st.draftPhoto, toggleDraftPublic: () => { if (this.state.draftPhoto) this.setState((p) => ({ draftPublic: !p.draftPublic })); },
      sendLetter: () => this.sendLetter(),
      draftStamp: STAMPS[st.stamp], nextStamp: () => this.setState((p) => ({ stamp: (p.stamp + 1) % STAMPS.length })),

      // mailbox
      mbTabs: [tabDef("received", tx("received"), { badge: unreadThreads > 0 || MB_SAMPLE, count: unreadN }), tabDef("sent", tx("sent"))],
      mbShowCards: st.mbTab !== "pals", mbShowPals: st.mbTab === "pals",
      mbCards, palRows,
      mbEmpty: st.mailReady && (st.mbTab === "pals" ? !palRows.length : !mbCards.length),
      // the Map's "my letters" panel: the one thing that matters most now, and (opened) everything, coming to me / going
      // out — real letters only (no samples, nothing guessed): new ones; one on its way to me; one of mine on its way;
      // else the latest one either way; none at all: the first letter
      mapNews: (() => {
        if (!me || !mailKnown) return null;
        const Me = tx("nwMe"), toMail = () => this.go("mailbox", { sheet: null, mbTab: "received" });
        const coming = (mbInbound as any[]).filter((x) => x.key !== "s0");
        const newOnes = (mbReceived as any[]).filter((m) => m.isNew);
        const sentRows = (mbSent as any[]).filter((m) => !m.invite);
        const comingRows = coming.map((x) => ({ key: "c-" + x.key, dir: "in", flag: x.flag, name: x.name || x.country, photo: x.palPhoto || "", status: x.soon, tone: "way", pal: x.pal, act: "route", leftMs: x.leftMs || 0 }));
        const gotRows: any[] = (mbReceived as any[]).map((m) => ({ key: "r-" + m.key, dir: "in", flag: m.flag, name: m.name, photo: m.palPhoto || "", status: m.isNew ? tx("stNew") : tx("stRead"), tone: m.isNew ? "new" : "", at: m.at, act: "mail" }));
        const outRows: any[] = sentRows.map((m) => ({ key: "s-" + m.key, dir: "out", flag: m.flag, name: m.name, photo: m.palPhoto || "", status: m.statusLabel, tone: m.status === "flying" ? "way" : "", pal: m.pal, at: m.at, act: m.status === "flying" ? "route" : "open", open: m.open, leftMs: m.leftMs || 0 }));
        const latest = [...gotRows, ...outRows].sort((a, b) => ((a.at || "") < (b.at || "") ? 1 : -1))[0];
        const flyingOut = outRows.find((r) => r.tone === "way");
        // (on its way) how long till it lands: a badge on the box's top left
        const etaOf = (r: any) => (r.leftMs > 0 ? (r.leftMs < 60e3 ? tx("hbArrivingSoon") : eta(r.leftMs)) : "");
        const line = (r: any) => (r.dir === "in" ? r.flag + " " + r.name + " → " + Me : Me + " → " + r.flag + " " + r.name);
        const top = newOnes.length ? { text: newOnes.length === 1 ? tx("nwNewOne") : tx("nwNewMany", { n: newOnes.length }), icon: "mail", act: "mail" }
          : comingRows.length ? { text: line(comingRows[0]) + " · " + tx("nwFlying"), icon: "bird", act: "route", pal: comingRows[0].pal, eta: etaOf(comingRows[0]), dir: "in" }
          : flyingOut ? { text: line(flyingOut) + " · " + tx("nwFlying"), icon: "bird", act: "route", pal: flyingOut.pal, eta: etaOf(flyingOut), dir: "out" }
          : latest ? { text: line(latest) + " · " + latest.status, icon: "mail", act: latest.act, pal: latest.pal, open: latest.open }
          : { text: tx("nwFirst"), icon: "pen", act: "write" };
        return { title: tx("nwTitle"), me: Me, top, recv: [...comingRows, ...gotRows].slice(0, 12), sent: [...outRows.filter((r) => r.tone === "way"), ...outRows.filter((r) => r.tone !== "way")].slice(0, 12),
          recvLabel: tx("nwRecv"), sentLabel: tx("nwSent"), recvNone: tx("nwRecvNone"), sentNone: tx("nwSentNone"), more: tx("nwMore"), less: tx("nwLess"),
          toMail, write: () => this.openCompose(), worldLabel: tx("nwWorld") };
      })(),
      mbOpenReq: st.openReq || "", mbOpenReqDone: () => this.setState({ openReq: "" }),
      mbTab: st.mbTab, mbLang: L, mbReady: mailKnown, mbReceived, mbInbound, mbSent, mbPals, arriveAt: ARRIVE_SAMPLE ? ARRIVE_AT : 0,
      // the letter being read (opened from the stack): it, whether it brought a new country's stamp, and on to the reply
      mbReading: (() => {
        const r = st.reading, l = r && me ? (letters as Letter[]).find((x) => x.id === r.id) : null;
        if (!l || !threadById[l.thread_id]) return null;
        const m = mailOf(l, false);
        const lo = otherOf(threadById[l.thread_id]);
        return { ...m, firstStamp: !!r.firstStamp, newStampText: tx("mbNewStamp", { country: m.origin || m.country }), writeBackLabel: tx("mbReply"),
          // Sophie & Tori's automatic welcome: said so, under it; and on to a real CatPal
          welcome: l.kind === "welcome" ? { note: tx("wlNote"), meet: tx("wlMeet"), go: () => this.meetFirstCatPal() } : null,
          block: l.kind !== "welcome" && lo && lo.id !== opId ? { label: tx("blLabel", { name: lo.nickname }), go: () => this.blockPal(lo.id, lo.nickname) } : null,
          // "Write back": to your letters with them (as a Sent letter opens), where the reply is written from
          writeBack: () => { this.setState({ reading: null }); this.writeBack(l); }, close: () => this.setState({ reading: null }) };
      })(),
      mbT: Object.fromEntries(["mbNewN", "mbInboundSoon", "mbInboundFrom", "mbInboundEta", "mbLanded", "mbArriveSampleNote", "tmM", "tmS", "mbEmptyRecvT", "mbEmptyRecvD", "mbEmptySentT", "mbEmptySentD", "mbEmptyPalsT", "mbEmptyPalsD", "mbSendCta", "mbNewTag", "mbSentMark", "mbFromLabel", "mbToLabel", "mbSampleNote", "mbCapRecv", "mbCapSent", "mbCapPals", "mbSwipe", "mbClose", "mbSentOn", "mbSampleReply", "mbOf", "mbWriteBackFor", "mbNewStampFor", "mbTap", "mbYourTurn", "mbSentTo", "mbPalsSum", "wPal", "wPals", "wCountry", "wCountries", "stDelivered", "stRead", "cpDearName", "mbSampleWrite", "arrInviteQ", "arrInvite", "stNew", "mbReply", "mbWayOk", "mbWayTo", "mbWayGroup", "mbNoBodyYet", "mbBrowse"].map((k) => [k, tx(k)])),
      // a friend by my personal link: always here too (in CatPals), never in the way of a letter
      mbInvite: () => this.openPalInvite(),
      // ?mbSample=1: "Write back" on a sample letter opens the reply paper too (to try; it isn't sent)
      mbSampleWriteBack: (c) => this.sampleWriteBack(c),

      // delivery + arrived (prototype animations)
      globeDeliverySrc: dest && myCC ? "./globe.html?mode=delivery&from=" + globePoint(myCC) + "&to=" + globePoint(dest.cc) + "&k=" + st.sendCount : "",
      // the letter's flight on the dotted globe (DeliveryMapScreen → LetterFlight): your country → theirs
      ...(() => {
        const fromCC = myCC || st.cmp?.country || "";   // before the first letter's profile exists: the country picked on the letter
        return {
          flightFrom: fromCC ? COUNTRY_COORDS[fromCC] || null : null, flightTo: dest ? COUNTRY_COORDS[dest.cc] || null : null, flightKey: st.sendCount,
          flightFromLabel: fromCC ? flagOf(fromCC) + " " + (st.cmp?.catName || myName) : "", flightToLabel: dest ? flagOf(dest.cc) + " " + dest.name : "",
          dRouteFrom: fromCC ? flagOf(fromCC) + " " + cName(fromCC) : "", dmFinding: tx("cpSending"), dmWaiting: !dest,
          // the countries the "To" spins through while a cat pal is found (the card shuffles them)
          dmSpinPool: SPIN_CC.filter((cc) => cc !== fromCC && COUNTRY_COORDS[cc]).map((cc) => flagOf(cc) + " " + cName(cc)),
        };
      })(), dRouteTo: dest ? flagOf(dest.cc) + " " + cName(dest.cc) : "", dmFrom: tx("dmFrom"), dmTo: tx("dmTo"),
      // to a cat pal you chose (or wrote back to): no spinning through countries — their cat's name and country, from the start
      dmKnown: st.dmKnown ? { name: st.dmKnown.name, place: flagOf(st.dmKnown.cc) + " " + cName(st.dmKnown.cc), from: (st.cmp?.kind === "met_cat" ? this.cmpSignName(st.cmp) : (st.cmp?.catName || "").trim()) || myName } : null,
      mapDone: st.mapDone, destKm: destKm == null ? "" : fmt(destKm), destCity: dest ? cName(dest.cc) : "", arrFrom: cName(myCC),
      // how long it flies (the farther, the longer): on the way's card, and under the letter — when it lands
      // (the letter just sent: how long the server really gives it — instant when the service is set so — else the estimate)
      ...(() => {
        const trip = this.lastTripMs(), ms = trip ?? (dest ? travelMs(myCC, dest.cc) : 0), now = st.fastTrip || QUICK || (trip != null && trip < 60e3);
        return { arrEta: dest ? (now ? tx("plInstant") : tx("arrAbout", { t: eta(ms, 10) })) : "", arrLandsIn: dest ? (now ? tx("plInstantLanded") : tx("arrLandsIn", { t: eta(ms, 10) })) : "" };
      })(),
      tapDeliveryCard: () => { if (this.state.mapDone) this.go("arrived"); },
      dmNoPal: cur === "deliveryMap" && !!st.noPal, dmNoPalT: Object.fromEntries(["npTitle", "npDesc", "npRetry", "npInvite", "npSave"].map((k) => [k, tx(k)])),
      npInvite: () => this.cmpInvite(), npSave: () => this.saveForLater(), npRetry: () => this.cmpRetry(),
      // no one abroad just now, only in your own country: asked before anything is sent
      dmHomeAsk: cur === "deliveryMap" && st.homeAsk ? { title: tx("hcTitle"), desc: tx("hcDesc", { country: cName(st.homeAsk.cc) }), go: tx("hcGo", { country: cName(st.homeAsk.cc) }), later: tx("npSave"),
        send: () => this.cmpSendHome(), save: () => this.saveForLater() } : null,
      // a letter kept on the server till a CatPal can take it (none yet): said so — and how I'll hear (an email, once
      // my address is confirmed and letter emails are on)
      dmWaiting: cur === "deliveryMap" && st.waitingPal ? (() => {
        const a = st.account as api.Account | null, on = !!a?.confirmed && !!st.settings?.notify_letters;
        // (no email yet: just that — add it, then on to the mailbox; the mailbox link only once there's nothing to add)
        const emailCta = on ? "" : a?.confirmed ? tx("mtWaitNotify") : a?.pendingEmail ? "" : tx("mtWaitEmail");
        return { title: tx("mtWaitTitle"), desc: on ? tx("mtWaitDesc") : a?.pendingEmail ? tx("mtWaitConfirm", { email: a.pendingEmail }) : tx("mtWaitHint"),
          emailCta, email: () => this.openAccount(a?.confirmed ? "settings" : "register", "", "mailbox"),
          mailbox: emailCta ? "" : tx("mtWaitMailbox"), toMailbox: () => this.waitToMailbox() };
      })() : null,
      todayDate: day(new Date().toISOString()),
      isNewPal: st.isNewPal, destSlot: dest ? "pal-" + dest.uid : "", destImg: dest ? dest.photo : "", destStamp: STAMPS[st.stamp],
      openDestProfile: () => this.go("letters"),
      // the Arrived page: the letter just sent (your latest), where it went, and on to the Mailbox or home
      ...(() => {
        const l = me ? [...st.letters].reverse().find((x) => x.sender_id === me.id) : null;
        return {
          arrLetter: st.sampleSend ? { text: st.sampleSend.text, photo: st.sampleSend.photo, sign: st.sampleSend.sign, flag: flagOf(st.sampleSend.from), country: cName(st.sampleSend.from) }
            : l ? { text: l.body || "", photo: l.photo_path ? st.urls[l.photo_path] || "" : "", sign: myName, flag: flagOf(myCC), country: cName(myCC) } : null,
          arrSample: st.sampleSend ? tx("arrSampleSent") : "",
          arrT: { ...Object.fromEntries(["cpDear", "cpPhotoSlot", "cpChangePhoto", "cpAddPhoto", "arrTitle", "arrCta", "arrHome", "dmFrom", "dmTo"].map((k) => [k, tx(k)])),
            // as it was written: to them by name once you know each other (not the thread's first letter)
            ...((st.sampleSend && dest && dest.name) || (l && dest && dest.name && st.letters.some((x) => x.thread_id === l.thread_id && x.id !== l.id)) ? { cpDear: tx("cpDearName", { name: dest.name }) } : {}) },
          // delivered (this page comes only once the letter has really gone): where, and to whom
          arrTitleText: dest ? (st.firstTrip ? tx("arrFirstTitle") : tx("arrTitleIn", { country: cName(dest.cc) })) : tx("arrTitle"), arrGiftOk: tx("arrGiftOk"),
          // the first letter: how it's delivered (as letters are: straight into their mailbox — no waiting made up) and,
          // apart from that, replies (whenever they write back; nothing promised); the Mailbox is the one thing to do,
          // a friend by link only a small offer under it
          arrFirst: st.firstTrip && dest ? {
            cta: tx("arrMailboxCta"), inviteQ: tx("arrInviteQ"), invite: tx("arrInvite"), goInvite: () => this.openPalInvite(),
          } : null,
          arrSub: "",   // (how long it takes: on the card and under the letter)
          // (testing) after a letter has gone: "we'll email you when they write back" — once given, said under the page
          arrEmail: (() => {
            const em = st.em || {}, a = st.account as api.Account | null;
            const savedLine = a?.confirmed ? (st.settings?.notify_letters ? tx("acAlertsTo", { email: a.email }) : "") : a?.pendingEmail ? tx("acPending", { email: a.pendingEmail }) : "";
            return { ask: !a?.confirmed && !a?.pendingEmail && em.skipped !== st.sendCount, open: () => { this.setState({ em: { ...this.state.em, skipped: this.state.sendCount } }); this.openAccount("register"); }, savedLine, saved: em.saved ? tx("emSaved", { email: em.saved }) : "", value: em.value || "", busy: !!em.busy, err: em.err || "",
              title: tx("emTitle"), sub: tx("emSub"), ph: tx("emPh"), go: tx("emGo"), skipLabel: tx("emSkip"), note: tx("emNote"), done: em.justSaved ? tx("emDone", { email: em.saved }) : "",
              set: (e: any) => this.setState({ em: { ...this.state.em, value: e.target.value.slice(0, 120), err: "" } }),
              save: () => this.saveNotifyEmail(), skip: () => this.setState({ em: { ...this.state.em, skipped: this.state.sendCount, err: "" } }),
              close: () => this.setState({ em: { ...this.state.em, justSaved: false } }) };
          })(),
          // replies: notify me (on only when it really is), or on to the Mailbox
          // (an iPhone outside the home-screen app: how to get them; a browser without them: just the Mailbox)
          arrNotify: { state: !REPLY_NOTIFY_OFFERED ? "hidden" : st.notify === "ios" ? "unavailable" : st.notify, label: tx("arrNotify"), view: tx("arrViewMailbox"), on: tx("arrNotifyOn"),
            note: !REPLY_NOTIFY_OFFERED ? "" : st.notify === "ios" ? tx("psIOS") : st.notify === "denied" ? tx("arrNotifyDenied") : st.notify === "failed" ? tx("arrNotifyFail") : "",
            go: () => this.pushOn() },
          // a reply that went: the first to that country stamps its postmark in the passport (once); later ones just count
          arrReward: st.replyReward && dest && st.replyReward.cc === dest.cc ? {
            // (their origin's postmark: where they're from, which may not be where the letter flew to)
            first: !!st.replyReward.first, pm: postmarkOf(st.replyReward.pmCC || dest.cc), flag: flagOf(st.replyReward.pmCC || dest.cc), country: cName(st.replyReward.pmCC || dest.cc),
            text: st.replyReward.first ? tx("arrNewMark") : tx("arrMoreMark", { country: cName(st.replyReward.pmCC || dest.cc) }), sub: st.replyReward.first ? tx("arrNewMarkSub", { country: cName(st.replyReward.pmCC || dest.cc) }) : "",
          } : null,
          arrFromFlag: flagOf(myCC), arrToFlag: dest ? flagOf(dest.cc) : "", arrToName: dest ? dest.name : "", arrFromName: myName,
          // the two cats: yours (the photo on this letter, else your latest moment) and theirs (their moment's photo)
          arrFromPhoto: (l && l.photo_path && st.urls[l.photo_path]) || photoOf(st.mine[0]) || "", arrToPhoto: dest ? dest.photo || "" : "",
          arrDate: day(new Date()),
          arrToMailbox: () => { this.go("mailbox", { sheet: null, mbTab: st.sampleSend ? "received" : "sent", sampleSend: null }); this.refreshMail(); },
          arrToHome: () => this.go("home", { sheet: null, sampleSend: null }),
          // a first real exchange done (their reply, then mine): a small, optional thank-you link, never a condition
          arrDonate: st.cfg?.donation_url && st.replyReward?.first ? { label: tx("dnLabel"), url: st.cfg.donation_url } : null,
        };
      })(),
      // the first exchange with a country, done (a reply that took its postmark): a postcard to share — your cat, the
      // two countries, how far, their stamp; never their name, cat or letter
      ...(() => {
        const sample = ARR_SAMPLE && cur === "arrived";
        const r = sample ? { cc: "FR", first: true } : st.replyReward, toCC = sample ? "FR" : dest?.cc || "", fromCC = sample ? "KR" : myCC;
        if (!r || !r.first || !toCC || (!sample && (!dest || r.cc !== dest.cc))) return { arrPostcard: null };
        const l = !sample && me ? [...st.letters].reverse().find((x) => x.sender_id === me.id) : null;
        const cat = sample ? "Mochi" : catInfo(me, st.mine).name || myName, d = distanceKm(fromCC, toCC);
        return {
          arrPostcard: {
            cta: tx("arrShareCta", { cat }), cat, say: tx("pcSay", { cat, country: cName(toCC) }), shareText: tx("pcShareText", { cat, country: cName(toCC) }),
            photo: sample ? "./assets/cats/cat-1.jpg" : (l && l.photo_path && st.urls[l.photo_path]) || photoOf(st.mine[0]) || "",
            from: flagOf(fromCC) + " " + cName(fromCC), to: flagOf(toCC) + " " + cName(toCC), km: d == null ? "" : fmt(d) + " km",
            date: day(new Date()), stamp: stampOf(toCC), pm: postmarkOf(toCC),
            title: tx("pcTitle", { cat }), T: Object.fromEntries(["pcNote", "pcShare", "pcSave", "pcClose", "pcMaking"].map((k) => [k, tx(k)])),
          },
        };
      })(),
      // ?arrSample=1: the page as it is after a first reply to France (no real letter needed)
      ...(ARR_SAMPLE && cur === "arrived" ? {
        sArrived: true, arrSample: tx("arrSampleNote"), destKm: fmt(distanceKm("KR", "FR") || 0), destCity: cName("FR"),
        arrTitleText: tx("arrTitleIn", { country: cName("FR") }), arrSub: "", arrEta: tx("arrAbout", { t: eta(travelMs("KR", "FR"), 10) }), arrLandsIn: tx("arrLandsIn", { t: eta(travelMs("KR", "FR"), 10) }),
        arrFromFlag: flagOf("KR"), arrToFlag: flagOf("FR"), arrFromName: "Mochi", arrToName: "Léa", arrFromPhoto: "./assets/cats/cat-1.jpg", arrToPhoto: "./assets/cats/cat-2.jpg",
        arrLetter: { text: "Bonjour Léa! Mochi found the sunny spot again today — she says hi to Pom.", photo: "./assets/cats/cat-1.jpg", sign: "Mochi", flag: flagOf("KR"), country: cName("KR") },
        arrReward: { first: true, pm: postmarkOf("FR"), flag: flagOf("FR"), country: cName("FR"), text: tx("arrNewMark"), sub: tx("arrNewMarkSub", { country: cName("FR") }) },
      } : {}),
      myPm: postmarkOf(myCC), stampMotif: STAMPS[st.stamp],
      ...(ARR_SAMPLE && cur === "arrived" ? { myPm: postmarkOf("KR"), stampMotif: STAMPS[2], arrFrom: cName("KR") } : {}),

      // map
      globeMapSrc: "./globe.html?mode=map&from=" + globePoint(myCC || "KR")
        + "&sent=" + encodeURIComponent([...new Set(pals.filter((e) => e.iWrote).map((e) => globePoint(e.p.country)).filter(Boolean))].join(","))
        + "&recv=" + encodeURIComponent([...new Set(stampPals.map((e) => globePoint(e.p.country)).filter(Boolean))].join(",")),

      // passport
      openMe: () => this.go("passport", { ppTab: "mine" }),
      hasPhoto: !!myLatest, noPhoto: !myLatest, myPhoto: photoOf(myLatest),
      ...ppBook,
      ppT: Object.fromEntries(["ppTitle", "ppSub", "ppEditBtn", "ppName", "ppIssued", "ppBook", "ppNotYet", "ppSampleNote", "cpYourCat", "ppStampWord", "ppMarkWord", "ppPalsHead", "ppEmblem", "ppTagline", "ppNoLabel", "ppFile", "ppStampsHead", "ppAsia", "ppEurope", "ppAmericas", "ppAfrica", "ppOceania", "ppEmptyPage"].map((k) => [k, tx(k)])),
      // the passport number: only a real one (the profile's, once issued); none is made up here. The sample shows one, marked as such.
      ppNo: ppBook.ppSample ? "CP—0001" : me && me.passport_no ? String(me.passport_no) : "",
      // the passport, edited (signed in): a new photo, the name on it
      ppEditOpen: me ? () => this.setState({ ppEdit: { name: myName, intro: myIntro(me), photo: st.ppPhoto || myFirstPhoto || photoOf(myLatest) || "", blob: null, busy: false, err: "" } }) : null,
      ppEdit: me && st.ppEdit ? { ...st.ppEdit, title: tx("ppEditTitle"), nameLabel: tx("ppName"), introLabel: tx("cpCatIntro"), introPh: tx("cpCatIntroPh"),
        setIntro: (ev) => this.setState((p) => ({ ppEdit: p.ppEdit && { ...p.ppEdit, intro: ev.target.value.slice(0, 120), err: "" } })), change: tx("ppPhotoChange"), save: tx(st.ppEdit.busy ? "ppSaving" : "ppSave"), cancelLabel: tx("ppCancel"),
        setName: (ev) => this.setState((p) => ({ ppEdit: p.ppEdit && { ...p.ppEdit, name: ev.target.value.slice(0, 24), err: "" } })),
        pick: (f: File | null) => { if (!f) return; const r = new FileReader(); r.onload = () => this.setState((p) => ({ ppEdit: p.ppEdit && { ...p.ppEdit, photo: String(r.result), blob: f, err: "" } })); r.readAsDataURL(f); },
        go: () => this.savePassport(), cancel: () => this.setState({ ppEdit: null }) } : null,
      ppCat: (() => {
        const cc = myCC || (ppBook.ppSample ? "KR" : "");   // the sample: an illustrative cat, from Korea
        return { name: myName || (ppBook.ppSample ? "Mochi" : tx("cpYourCat").replace(/^./, (x) => x.toUpperCase())), intro: me ? myIntro(me) : ppBook.ppSample ? tx("exBioJP") : "", photo: st.ppPhoto || myFirstPhoto || photoOf(myLatest) || (mbSent[0] && mbSent[0].photo) || (ppBook.ppSample ? "./assets/cats/cat-4.jpg" : ""), cc, flag: cc ? flagOf(cc) : "", country: cc ? cName(cc) : "" };
      })(),
      ppStats: [{ n: palCountries, l: tx("countries") }, { n: pals.length, l: tx("cCatsMet") }, { n: stampPals.length + 1, l: tx("stamps") }],
      ppTabs: [["stamps", tx("stampBook")], ["public", tx("pPublic")], ["mine", tx("myMoments")], ["journal", tx("journal")]].map(([id, label]) => ({ label, bg: st.ppTab === id ? "#fff" : "transparent", color: st.ppTab === id ? "#22304A" : "#a89f8d", shadow: st.ppTab === id ? "0 1px 3px rgba(0,0,0,.1)" : "none", tap: () => this.setState({ ppTab: id }) })),
      ppShowStamps: st.ppTab === "stamps", ppShowJournal: st.ppTab === "journal", ppShowMine: st.ppTab === "mine", ppShowPublic: st.ppTab === "public",
      stampBook,
      weekDays: [0, 1, 2, 3, 4, 5, 6].map((i) => new Intl.DateTimeFormat(LOC, { weekday: "narrow" }).format(new Date(2023, 0, 1 + i))),
      calCells,
      mineCards: st.mine.map((m) => ({ ...card(m, 0), remove: () => this.removeMine(m), likesText: tx("likes", { n: m.like_count }) })),
      noMine: !st.mine.length,

      // language (prototype)
      langOpen: !!st.langOpen,
      toggleLang: () => this.setState((p) => ({ langOpen: !p.langOpen })),
      closeLang: () => this.setState({ langOpen: false }),
      langCurrent: L.toUpperCase(),
      langCaret: st.langOpen ? "rotate(135deg) translate(-1px,-1px)" : "rotate(-45deg) translate(1px,-1px)",
      langOpts: LANGS.map(([id, label]) => ({ id, label })).map((o) => ({ ...o, bg: L === o.id ? "#F6F6F6" : "transparent", checkOpacity: L === o.id ? 1 : 0, pick: () => { saveLang(o.id); this.setState({ lang: o.id, langOpen: false }); this.syncPush(); } })),
      // ?mapSample=1 only: sample pals and letters on the Map (nothing real; the subtitle says it's a sample)
      ...(MAP_SAMPLE ? (() => {
        const hc = COUNTRY_COORDS[myCC] ? myCC : "KR", h = COUNTRY_COORDS[hc], pals = SAMPLE_PALS.filter((p) => p[0] !== hc && COUNTRY_COORDS[p[0]]);
        const at = (cc) => ({ lon: COUNTRY_COORDS[cc][0], lat: COUNTRY_COORDS[cc][1] });
        const sel = pals.find((p) => p[0] === st.cmSel), last = pals[0], d = distanceKm(hc, last[0]);
        return {
          cmMapGroups: pals.map(([cc, , , n, s2, r2]) => ({ cc, ...at(cc), count: s2 + r2, photo: "./assets/cats/cat-" + n + ".jpg", id: "sample-" + cc, kind: "pal" })),
          cmFeedFaces: pals.slice(0, 3).map((p) => "./assets/cats/cat-" + p[3] + ".jpg"), cmFeedMore: Math.max(0, pals.length - 3),
          cmRoutes: pals.map(([cc, , , , s2, r2]) => ({ ...at(cc), dir: s2 && r2 ? "b" : s2 ? "s" : "r" })),
          cmHome: { lon: h[0], lat: h[1] }, cmSub2: tx("cmSampleNote"), cmIsSample: true,
          sentCount: pals.reduce((a, p) => a + p[4], 0), recvCount: pals.reduce((a, p) => a + p[5], 0),
          cmFlight: { mine: true, key: "sample", play: true, doneText: tx("cmSentDone", { name: last[1] }), label: tx("cmLastSent"), fromFlag: flagOf(hc), from: cName(hc), toFlag: flagOf(last[0]), to: cName(last[0]), who: last[1],
            km: d == null ? "" : fmt(d) + " km", when: when(new Date(Date.now() - 2 * 86400000).toISOString()), a: at(hc), b: at(last[0]) },
          cmSel2: sel ? { cc: sel[0], flag: flagOf(sel[0]), name: cName(sel[0]), countText: tx("cmCount", { n: 1, nw: tx("wMoment") }),
            cards: [{ id: "sample-" + sel[0], photo: "./assets/cats/cat-" + sel[3] + ".jpg", caption: sel[2], who: sel[1], whoFlag: flagOf(sel[0]), mine: false }] } : null,
        };
      })() : {}),
    };
  }
}
