// Checks supabase/functions/notify-letters/webpush.ts: what it encrypts, a browser can decrypt (done here with Node's
// own crypto, a separate implementation of RFC 8291), and its VAPID token is a valid ES256 JWT for the push service.
//   node --experimental-strip-types scripts/test-webpush.mjs      (Node 22.6+; plain `node` from 23.6)
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { encryptPayload, vapidAuthorization, sendPush } from '../supabase/functions/notify-letters/webpush.ts';

const b64u = (b) => Buffer.from(b).toString('base64url');
const hk = (salt, ikm, info, len) => Buffer.from(crypto.hkdfSync('sha256', ikm, salt, info, len));

// a browser: its key pair and auth secret
const ua = crypto.createECDH('prime256v1'); ua.generateKeys();
const auth = crypto.randomBytes(16);
const target = { endpoint: 'https://push.example.com/send/abc', p256dh: b64u(ua.getPublicKey()), auth: b64u(auth) };

function decrypt(body) {
  const salt = body.subarray(0, 16), rs = body.readUInt32BE(16), idlen = body[20], asPublic = body.subarray(21, 21 + idlen);
  assert.equal(rs, 4096); assert.equal(idlen, 65);
  const shared = ua.computeSecret(asPublic);
  const ikm = hk(auth, shared, Buffer.concat([Buffer.from('WebPush: info\0'), ua.getPublicKey(), asPublic]), 32);
  const cek = hk(salt, ikm, Buffer.from('Content-Encoding: aes128gcm\0'), 16);
  const nonce = hk(salt, ikm, Buffer.from('Content-Encoding: nonce\0'), 12);
  const ct = body.subarray(21 + idlen);
  const d = crypto.createDecipheriv('aes-128-gcm', cek, nonce);
  d.setAuthTag(ct.subarray(ct.length - 16));
  const plain = Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()]);
  assert.equal(plain[plain.length - 1], 2, 'last-record delimiter');
  return plain.subarray(0, plain.length - 1).toString('utf8');
}

// 1. encryption round trip (Korean and emoji included)
const msg = JSON.stringify({ title: '🐾 새 고양이 편지가 왔어요', body: 'Mochi에게서 편지가 왔어요.', url: 'https://catpal.app/?open=1' });
assert.equal(decrypt(Buffer.from(await encryptPayload(target, new TextEncoder().encode(msg)))), msg);
// a fresh key and salt every time
const [a, b] = await Promise.all([encryptPayload(target, new Uint8Array([1])), encryptPayload(target, new Uint8Array([1]))]);
assert.notDeepEqual(Buffer.from(a).subarray(0, 86), Buffer.from(b).subarray(0, 86));

// 2. VAPID: a JWT signed by the private key, for the push service's origin
const vk = crypto.createECDH('prime256v1'); vk.generateKeys();
const vapid = { publicKey: b64u(vk.getPublicKey()), privateKey: b64u(vk.getPrivateKey()), subject: 'mailto:letters@example.com' };
const now = Date.UTC(2026, 11, 2);
const h = await vapidAuthorization(target.endpoint, vapid, now);
const m = /^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(.+)$/.exec(h); assert.ok(m, h);
assert.equal(m[4], vapid.publicKey);
assert.deepEqual(JSON.parse(Buffer.from(m[1], 'base64url')), { typ: 'JWT', alg: 'ES256' });
assert.deepEqual(JSON.parse(Buffer.from(m[2], 'base64url')), { aud: 'https://push.example.com', exp: now / 1000 + 43200, sub: vapid.subject });
const pub = crypto.createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: b64u(vk.getPublicKey().subarray(1, 33)), y: b64u(vk.getPublicKey().subarray(33)) }, format: 'jwk' });
assert.ok(crypto.verify('sha256', Buffer.from(m[1] + '.' + m[2]), { key: pub, dsaEncoding: 'ieee-p1363' }, Buffer.from(m[3], 'base64url')), 'VAPID signature');

// 3. the request sent to the push service, and what 201 / 410 mean
let seen;
globalThis.fetch = async (url, init) => { seen = { url, init }; return new Response('', { status: seen.status ?? 201 }); };
let r = await sendPush(target, { hi: 1 }, vapid, { topic: 'abc-123/x' });
assert.deepEqual(r, { ok: true, status: 201, gone: false });
assert.equal(seen.url, target.endpoint);
assert.equal(seen.init.headers['Content-Encoding'], 'aes128gcm');
assert.equal(seen.init.headers.TTL, '86400');
assert.equal(seen.init.headers.Topic, 'abc-123x');
assert.equal(decrypt(Buffer.from(seen.init.body)), '{"hi":1}');
globalThis.fetch = async () => new Response('gone', { status: 410 });
r = await sendPush(target, {}, vapid);
assert.equal(r.ok, false); assert.equal(r.gone, true);

console.log('webpush: all checks passed');
