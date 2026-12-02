// Checks the push half of supabase/functions/notify-letters/index.ts against a fake database and push service:
// what each device is sent, in its language; a device that's gone is forgotten; "sent" if any device took it; and
// email not being set up never stops pushes.
//   node --experimental-strip-types scripts/test-notify-push.mjs
import assert from 'node:assert/strict';
import crypto from 'node:crypto';

const b64u = (b) => Buffer.from(b).toString('base64url');
const vk = crypto.createECDH('prime256v1'); vk.generateKeys();
const dev = (endpoint, lang) => { const k = crypto.createECDH('prime256v1'); k.generateKeys(); return { endpoint, p256dh: b64u(k.getPublicKey()), auth: b64u(crypto.randomBytes(16)), lang }; };

const ENV = { SUPABASE_URL: 'https://db.test', SUPABASE_SERVICE_ROLE_KEY: 'service', APP_URL: 'https://catpal.app', CRON_SECRET: 's',
  VAPID_PUBLIC_KEY: b64u(vk.getPublicKey()), VAPID_PRIVATE_KEY: b64u(vk.getPrivateKey()), VAPID_SUBJECT: 'mailto:letters@catpal.app' };
globalThis.Deno = { env: { get: (k) => ENV[k] }, serve: () => {} };

const L1 = '11111111-2222-3333-4444-555555555555';
const due = [
  { id: 'n1', kind: 'letter', letter_id: L1, from_name: 'Mochi', to_name: 'Tori', attempts: 1,
    devices: [dev('https://fcm.googleapis.com/a', 'ko'), dev('https://web.push.apple.com/gone', 'en')] },
  { id: 'n2', kind: 'matched', letter_id: L1.replace('1', '9'), from_name: 'Mochi', to_name: 'Coco', attempts: 1,
    devices: [dev('https://fcm.googleapis.com/down', 'en')] },
];
const calls = [], pushes = [];
globalThis.fetch = async (url, init) => {
  if (url.startsWith('https://db.test/rest/v1/rpc/')) {
    const fn = url.split('/').pop(), args = JSON.parse(init.body); calls.push([fn, args]);
    const out = { process_match_queue: null, claim_pushes: due, push_still_wanted: true }[fn];
    return new Response(out === undefined || out === null ? '' : JSON.stringify(out), { status: 200 });
  }
  pushes.push({ url, init });
  const status = url.endsWith('/gone') ? 410 : url.endsWith('/down') ? 503 : 201;
  return new Response(status === 201 ? '' : 'nope', { status });
};

const { run, pushMessage } = await import('../supabase/functions/notify-letters/index.ts');
const r = await run();
assert.equal(r.status, 200, 'email not set up: still 200, pushes went');
assert.deepEqual(r.body.email, { missing: ['RESEND_API_KEY', 'MAIL_FROM_ADDRESS'] });
assert.deepEqual(r.body.push, { claimed: 2, sent: 1, failed: 1, skipped: 0 });
assert.equal(pushes.length, 3);
assert.ok(pushes.every((p) => p.init.headers.Authorization.startsWith('vapid t=') && p.init.headers.Topic.length === 32));
const fin = calls.filter(([f]) => f === 'finish_push').map(([, a]) => a);
assert.deepEqual(fin.map((a) => [a.p_id, a.p_result]), [['n1', 'sent'], ['n2', 'failed']]);
assert.match(fin[1].p_error, /push service 503/);
const dr = calls.filter(([f]) => f === 'push_device_result').map(([, a]) => [a.p_endpoint, a.p_ok]);
assert.deepEqual(dr, [['https://fcm.googleapis.com/a', true], ['https://web.push.apple.com/gone', false]], 'gone device forgotten; a 503 is not');
assert.ok(!calls.some(([f]) => f === 'claim_emails'), 'no email claimed while email is not set up');

// the words, in each language
assert.deepEqual(pushMessage(due[0], 'ko', ENV.APP_URL), { title: '🐾 새 고양이 편지가 왔어요', body: 'Mochi에게서 편지가 왔어요.', url: `https://catpal.app/?open=${L1}`, tag: 'letter-' + L1 });
assert.equal(pushMessage(due[0], 'fr', ENV.APP_URL).body, 'Mochi sent you a letter.');
assert.equal(pushMessage(due[1], 'en', ENV.APP_URL).title, '🐾 Your letter found a CatPal');
assert.equal(pushMessage({ ...due[0], from_name: null }, 'en', ENV.APP_URL).body, 'A CatPal sent you a letter.');

console.log('notify-letters push: all checks passed');
