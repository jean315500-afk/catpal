// notify-letters — "🐾 You've got a new cat letter", by email and by push. Run every minute (Supabase Cron → this function).
//
// Each run: letters waiting for a CatPal are looked at again (process_match_queue), then the emails that are due are
// claimed (claim_emails — each one by one run only; see supabase/fix-2026-11-14-nomad-market.sql):
//   letter   a real letter (not the automatic welcome) has landed and is still unread → its recipient
//   matched  a letter that waited for a CatPal has landed with one → its sender
// Only people who said yes to letter emails, with a confirmed address. Just before each send it's asked again
// (email_still_wanted: read meanwhile? emails turned off?) — then skipped, not sent. A failed send is tried again
// (3 tries in all) and what went wrong is kept. The letter itself is never in the email: who it's from, and a link to
// that letter (no sign-in token in it — the app asks you to sign in if it must, and keeps the letter to open after).
//
// Settings (Supabase → Edge Functions → Secrets):
//   RESEND_API_KEY      the mail service's key (resend.com)
//   MAIL_FROM_ADDRESS   the address it's sent from, e.g. letters@your-domain (a domain verified with Resend); it shows
//                       as "CatPal <letters@your-domain>"
//   APP_URL             the app, e.g. https://catpal.app — "Open your letter" goes to APP_URL/?open=<letter id>
//   CRON_SECRET         any long random text; the schedule sends it as the "x-cron-secret" header
//   RESEND_API_URL      (optional, for local tests) where to send instead of Resend
// SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are there already.
//
// Pushes (supabase/fix-2026-12-02-push.sql): the same two kinds, to every device the person turned them on for — with
// or without an email. Claimed by claim_pushes, asked again just before (push_still_wanted), each device's answer
// noted (push_device_result: a device its browser dropped, 404/410, is forgotten). Sent if any device took it; tried
// again (3 tries in all) only if none did. Its own settings:
//   VAPID_PUBLIC_KEY    \ the key pair from `npx web-push generate-vapid-keys` (the public one is also the app's
//   VAPID_PRIVATE_KEY   /  VITE_VAPID_PUBLIC_KEY). Never change them once devices are on: those devices stop getting pushes
//   VAPID_SUBJECT       how a push service can reach CatPal: "mailto:you@your-domain" or "https://catpal.app"
// (and APP_URL, above). Each channel runs only with its settings: one that's missing is said in the answer (500 only
// when neither can run — matching is done either way). Nothing is claimed or marked sent for a channel missing one.

import { sendPush, type Vapid, type PushTarget } from "./webpush.ts";

const env = (k: string) => (globalThis as any).Deno?.env.get(k) || "";
const URL_ = env("SUPABASE_URL"), SERVICE = env("SUPABASE_SERVICE_ROLE_KEY");
const RESEND = env("RESEND_API_KEY"), FROM = env("MAIL_FROM_ADDRESS"), APP = env("APP_URL"), SECRET = env("CRON_SECRET");
const RESEND_URL = env("RESEND_API_URL") || "https://api.resend.com/emails";
const VAPID: Vapid = { publicKey: env("VAPID_PUBLIC_KEY"), privateKey: env("VAPID_PRIVATE_KEY"), subject: env("VAPID_SUBJECT") };

const rpc = async (fn: string, args: Record<string, unknown> = {}) => {
  const r = await fetch(`${URL_}/rest/v1/rpc/${fn}`, { method: "POST", headers: { apikey: SERVICE, Authorization: "Bearer " + SERVICE, "content-type": "application/json" }, body: JSON.stringify(args) });
  if (!r.ok) throw new Error(`${fn} ${r.status} ${(await r.text()).slice(0, 300)}`);
  const t = await r.text(); return t ? JSON.parse(t) : null;
};
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
const oneLine = (s: string) => (s || "").replace(/[\r\n\t]+/g, " ").trim().slice(0, 40);
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

type Due = { id: string; kind: "letter" | "matched"; letter_id: string; email: string | null; from_name: string | null; to_name: string | null; attempts: number };

export function letterEmail(d: Due, appUrl: string) {
  const link = new URL(appUrl); link.searchParams.set("open", d.letter_id);
  const from = oneLine(d.from_name || "a CatPal"), to = oneLine(d.to_name || "a CatPal");
  const subject = d.kind === "matched" ? `🐾 Your letter found a CatPal: ${to}!` : `🐾 You’ve got a new cat letter from ${from}!`;
  const line = d.kind === "matched" ? `Your letter is with ${esc(to)} now. We’ll tell you when they write back.` : `${esc(from)} sent you a letter on CatPal.`;
  const html = `<!doctype html><html><body style="margin:0;padding:24px;background:#F5EFE4;font-family:-apple-system,'Segoe UI',Roboto,Arial,sans-serif;color:#22304A">
  <div style="max-width:440px;margin:0 auto;background:#FBF7EE;border-radius:20px;padding:28px 24px;text-align:center">
    <img src="${esc(new URL("/assets/email/catpal-logo.png", appUrl).toString())}" width="240" height="54" alt="CatPal" style="display:block;margin:0 auto 4px;width:240px;height:auto;border:0">

    <h1 style="margin:14px 0 6px;font-size:21px;line-height:28px">${d.kind === "matched" ? "Your letter found a CatPal" : "You’ve got a new cat letter"}</h1>
    <p style="margin:0 0 22px;font-size:15px;line-height:22px;color:#5E6A80">${line}</p>
    <a href="${esc(link.toString())}" style="display:inline-block;padding:14px 28px;border-radius:26px;background:#22304A;color:#fff;font-weight:700;font-size:15px;text-decoration:none">Open your letter</a>
    <p style="margin:22px 0 0;font-size:11px;line-height:16px;color:#9AA1B0">You get this because you turned on letter emails in CatPal. You can turn them off in Settings.</p>
  </div>
</body></html>`;
  const text = `${d.kind === "matched" ? `Your letter is with ${to} now.` : `${from} sent you a letter on CatPal.`}\n\nOpen your letter: ${link}\n\nYou can turn letter emails off in CatPal's Settings.`;
  return { subject, html, text };
}

async function sendEmails() {
  const due: Due[] = (await rpc("claim_emails", { p_limit: 20 })) || [];
  let sent = 0, failed = 0, skipped = 0;
  for (const d of due) {
    try {
      // asked again just before: read meanwhile, emails turned off, address gone → not sent
      if (!d.email || !(await rpc("email_still_wanted", { p_id: d.id }))) { await rpc("finish_email", { p_id: d.id, p_result: "skipped", p_error: "not wanted at send time" }); skipped++; continue; }
      const m = letterEmail(d, APP);
      const r = await fetch(RESEND_URL, { method: "POST", headers: { Authorization: "Bearer " + RESEND, "content-type": "application/json" },
        body: JSON.stringify({ from: `CatPal <${FROM}>`, to: [d.email], subject: m.subject, html: m.html, text: m.text }) });
      if (r.ok) { await rpc("finish_email", { p_id: d.id, p_result: "sent" }); sent++; }
      else { await rpc("finish_email", { p_id: d.id, p_result: "failed", p_error: `mail service ${r.status}: ${(await r.text()).slice(0, 300)}` }); failed++; }
    } catch (e) {
      failed++;
      try { await rpc("finish_email", { p_id: d.id, p_result: "failed", p_error: String((e as Error)?.message || e).slice(0, 300) }); } catch (_) { /* stays "sending": taken again after 10 minutes */ }
    }
  }
  return { claimed: due.length, sent, failed, skipped };
}

type DuePush = { id: string; kind: "letter" | "matched"; letter_id: string; from_name: string | null; to_name: string | null; attempts: number;
  devices: (PushTarget & { lang: string })[] };

/** what the notification says, in the language the device was turned on in (Korean or English) */
export function pushMessage(d: Pick<DuePush, "kind" | "letter_id" | "from_name" | "to_name">, lang: string, appUrl: string) {
  const link = new URL(appUrl); link.searchParams.set("open", d.letter_id);
  const from = oneLine(d.from_name || ""), to = oneLine(d.to_name || ""), ko = lang === "ko";
  const [title, body] = d.kind === "matched"
    ? ko ? ["🐾 편지가 캣팔을 만났어요", to ? `${to}에게 편지가 도착했어요. 답장이 오면 알려드릴게요.` : "새 캣팔에게 편지가 도착했어요."]
         : ["🐾 Your letter found a CatPal", to ? `Your letter is with ${to} now. We’ll tell you when they write back.` : "Your letter is with a new CatPal now."]
    : ko ? ["🐾 새 고양이 편지가 왔어요", from ? `${from}에게서 편지가 왔어요.` : "캣팔에게서 편지가 왔어요."]
         : ["🐾 You’ve got a new cat letter", from ? `${from} sent you a letter.` : "A CatPal sent you a letter."];
  return { title, body, url: link.toString(), tag: "letter-" + d.letter_id };
}

async function sendPushes() {
  const due: DuePush[] = (await rpc("claim_pushes", { p_limit: 20 })) || [];
  let sent = 0, failed = 0, skipped = 0;
  for (const d of due) {
    try {
      if (!d.devices?.length || !(await rpc("push_still_wanted", { p_id: d.id }))) { await rpc("finish_push", { p_id: d.id, p_result: "skipped", p_error: "not wanted at send time" }); skipped++; continue; }
      let ok = 0, gone = 0; const errors: string[] = [];
      for (const dev of d.devices) {
        try {
          const r = await sendPush(dev, pushMessage(d, dev.lang, APP), VAPID, { topic: d.letter_id.replace(/-/g, "") });
          if (r.ok || r.gone) await rpc("push_device_result", { p_endpoint: dev.endpoint, p_ok: r.ok }).catch(() => {});
          if (r.ok) ok++; else if (r.gone) gone++; else errors.push(r.error || String(r.status));
        } catch (e) { errors.push(String((e as Error)?.message || e).slice(0, 200)); }
      }
      // (any device that took it: sent — not tried again, so no device gets it twice)
      const result = ok ? "sent" : gone === d.devices.length ? "skipped" : "failed";
      await rpc("finish_push", { p_id: d.id, p_result: result, p_error: result === "skipped" ? "every device had dropped it" : errors.join(" · ").slice(0, 400) || null });
      if (result === "sent") sent++; else if (result === "skipped") skipped++; else failed++;
    } catch (e) {
      failed++;
      try { await rpc("finish_push", { p_id: d.id, p_result: "failed", p_error: String((e as Error)?.message || e).slice(0, 300) }); } catch (_) { /* taken again after 10 minutes */ }
    }
  }
  return { claimed: due.length, sent, failed, skipped };
}

export async function run(): Promise<{ status: number; body: unknown }> {
  const miss = (pairs: [string, string][]) => pairs.filter(([, v]) => !v).map(([k]) => k);
  const emailMissing = miss([["RESEND_API_KEY", RESEND], ["MAIL_FROM_ADDRESS", FROM], ["APP_URL", APP]]);
  const pushMissing = miss([["VAPID_PUBLIC_KEY", VAPID.publicKey], ["VAPID_PRIVATE_KEY", VAPID.privateKey], ["VAPID_SUBJECT", VAPID.subject], ["APP_URL", APP]]);
  // (matching never needs mail: done first, whatever else is missing)
  try { await rpc("process_match_queue", { p_limit: 20 }); } catch (_) { /* tried again next minute */ }
  const body: Record<string, unknown> = {};
  // each channel on its own: one failing (or not set up) never stops the other
  try { body.email = emailMissing.length ? { missing: emailMissing } : await sendEmails(); } catch (e) { body.email = { error: String((e as Error)?.message || e).slice(0, 300) }; }
  try { body.push = pushMissing.length ? { missing: pushMissing } : await sendPushes(); } catch (e) { body.push = { error: String((e as Error)?.message || e).slice(0, 300) }; }
  // (counts only: no address, device or link is ever logged)
  console.log(JSON.stringify(body));
  return { status: emailMissing.length && pushMissing.length ? 500 : 200, body };
}

(globalThis as any).Deno?.serve(async (req: Request) => {
  if (req.method !== "POST") return json(405, { error: "POST only" });
  if (!SECRET || req.headers.get("x-cron-secret") !== SECRET) return json(401, { error: "unauthorized" });
  try { const r = await run(); return json(r.status, r.body); }
  catch (e) { return json(500, { error: String((e as Error)?.message || e).slice(0, 300) }); }
});
