// Web Push, by hand: the message encrypted for one browser (RFC 8291, "aes128gcm") and signed with CatPal's VAPID key
// (RFC 8292) — WebCrypto only, no library, so it runs the same in Supabase's Deno and in Node (where it's tested:
// scripts/test-webpush.mjs decrypts what this makes with an independent implementation).
//
// Keys: VAPID_PUBLIC_KEY is the 65-byte uncompressed P-256 point, VAPID_PRIVATE_KEY the 32-byte private scalar, both
// base64url (what `npx web-push generate-vapid-keys` prints). The public one is also the app's VITE_VAPID_PUBLIC_KEY.

export type PushTarget = { endpoint: string; p256dh: string; auth: string };
export type Vapid = { publicKey: string; privateKey: string; subject: string };

const te = new TextEncoder();
const b64uDecode = (s: string): Uint8Array => {
  const b = atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4));
  const out = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) out[i] = b.charCodeAt(i); return out;
};
const b64uEncode = (u: Uint8Array): string => {
  let s = ""; for (let i = 0; i < u.length; i++) s += String.fromCharCode(u[i]);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};
const concat = (...parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; } return out;
};
const subtle = () => globalThis.crypto.subtle;
const hmac = async (key: Uint8Array, data: Uint8Array) =>
  new Uint8Array(await subtle().sign("HMAC", await subtle().importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]), data));
// HKDF with a single output block (every length here is ≤ 32)
const hkdf = async (salt: Uint8Array, ikm: Uint8Array, info: Uint8Array, len: number) =>
  (await hmac(await hmac(salt, ikm), concat(info, new Uint8Array([1])))).slice(0, len);

/** the message, encrypted for this browser's keys: one aes128gcm record (salt, record size, our key, ciphertext) */
export async function encryptPayload(t: PushTarget, payload: Uint8Array, salt = globalThis.crypto.getRandomValues(new Uint8Array(16))): Promise<Uint8Array> {
  const uaPublic = b64uDecode(t.p256dh), authSecret = b64uDecode(t.auth);
  if (uaPublic.length !== 65 || authSecret.length !== 16) throw new Error("bad subscription keys");
  const local = (await subtle().generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"])) as CryptoKeyPair;
  const asPublic = new Uint8Array(await subtle().exportKey("raw", local.publicKey));
  const uaKey = await subtle().importKey("raw", uaPublic, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const shared = new Uint8Array(await subtle().deriveBits({ name: "ECDH", public: uaKey } as any, local.privateKey, 256));
  const ikm = await hkdf(authSecret, shared, concat(te.encode("WebPush: info\0"), uaPublic, asPublic), 32);
  const cek = await hkdf(salt, ikm, te.encode("Content-Encoding: aes128gcm\0"), 16);
  const nonce = await hkdf(salt, ikm, te.encode("Content-Encoding: nonce\0"), 12);
  const key = await subtle().importKey("raw", cek, "AES-GCM", false, ["encrypt"]);
  // the last (and only) record: the message, then the delimiter 0x02
  const sealed = new Uint8Array(await subtle().encrypt({ name: "AES-GCM", iv: nonce }, key, concat(payload, new Uint8Array([2]))));
  const rs = 4096, header = new Uint8Array(21);
  header.set(salt, 0); new DataView(header.buffer).setUint32(16, rs); header[20] = asPublic.length;
  return concat(header, asPublic, sealed);
}

/** "vapid t=<signed JWT>, k=<public key>": who's sending (CatPal), for this push service, for the next 12 hours */
export async function vapidAuthorization(endpoint: string, v: Vapid, now = Date.now()): Promise<string> {
  const pub = b64uDecode(v.publicKey);
  if (pub.length !== 65 || pub[0] !== 4) throw new Error("VAPID_PUBLIC_KEY is not an uncompressed P-256 key");
  const jwk = { kty: "EC", crv: "P-256", x: b64uEncode(pub.slice(1, 33)), y: b64uEncode(pub.slice(33, 65)), d: v.privateKey, ext: true };
  const key = await subtle().importKey("jwk", jwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const part = (o: unknown) => b64uEncode(te.encode(JSON.stringify(o)));
  const unsigned = part({ typ: "JWT", alg: "ES256" }) + "." + part({ aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 12 * 3600, sub: v.subject });
  // (WebCrypto's ECDSA signature is already r‖s, the form a JWT wants)
  const sig = new Uint8Array(await subtle().sign({ name: "ECDSA", hash: "SHA-256" }, key, te.encode(unsigned)));
  return `vapid t=${unsigned}.${b64uEncode(sig)}, k=${v.publicKey}`;
}

/** one push to one browser. `gone`: the browser has dropped this subscription (404/410) — forget it */
export async function sendPush(t: PushTarget, message: unknown, v: Vapid, opts: { ttl?: number; topic?: string } = {}):
  Promise<{ ok: boolean; status: number; gone: boolean; error?: string }> {
  const body = await encryptPayload(t, te.encode(JSON.stringify(message)));
  const headers: Record<string, string> = {
    Authorization: await vapidAuthorization(t.endpoint, v), TTL: String(opts.ttl ?? 86400), Urgency: "normal",
    "Content-Encoding": "aes128gcm", "Content-Type": "application/octet-stream",
  };
  // (a newer push with the same topic replaces one not yet delivered: base64url, ≤ 32 characters)
  if (opts.topic) headers.Topic = opts.topic.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 32);
  const r = await fetch(t.endpoint, { method: "POST", headers, body });
  if (r.ok) return { ok: true, status: r.status, gone: false };
  return { ok: false, status: r.status, gone: r.status === 404 || r.status === 410, error: `push service ${r.status}: ${(await r.text()).slice(0, 200)}` };
}
