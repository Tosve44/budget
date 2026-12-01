// The whole daily job against the local stand-in for Supabase (real Postgres with the real
// migrations and privacy rules): saved shop pages in, offers in the database and phone
// notifications out. Start the stand-in first:
//   bash mobile/tool/start-test-backend.sh .
// then: node --test sales/test/job.test.mjs
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { database } from '../db.mjs';
import { runJob } from '../run.mjs';

const API = process.env.SUPABASE_TEST_URL || 'http://localhost:54321';
const page = (f) => readFileSync(new URL(`../fixtures/shops/${f}`, import.meta.url), 'utf8');
let anon, service, db;
const users = {};

async function http(method, path, { token = anon, body, prefer } = {}) {
  const res = await fetch(`${API}${path}`, {
    method, headers: { apikey: anon, authorization: `Bearer ${token}`, 'content-type': 'application/json', ...(prefer ? { prefer } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

async function signUp(name) {
  const email = `${name}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}@test.local`;
  const r = await http('POST', '/auth/v1/signup', { body: { email, password: 'secret123' } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return { id: r.body.user.id, token: r.body.access_token };
}

// A pretend internet: the saved shop pages, one page per shop.
const web = async (url) => {
  const u = new URL(url);
  const first = ['0', null].includes(u.searchParams.get('offset')) && !u.pathname.includes('/page/');
  if (u.host === 'www.lidl.si') return first ? page('lidl-search.json') : '{"items":[]}';
  if (u.host === 'mercatoronline.si') return first ? page('mercator-l100.json') : '{"products":[]}';
  if (u.host === 'api.hofer.si') return first ? page('hofer-cat-a.json') : '{"data":[]}';
  if (u.host === 'www.tus.si') return first ? page(u.pathname.includes('vec-je') ? 'tus-vec.html' : 'tus-katalog.html') : page('tus-katalog-p40.html');
  throw new Error(`unexpected ${url}`);
};

// A pretend notification service that records what it was asked to send.
function fakePush({ gone = [] } = {}) {
  const sent = [];
  return {
    sent,
    vapid: null,
    generateVAPIDKeys: () => ({ publicKey: 'BPUBLIC-test-key', privateKey: 'private-test-key' }),
    setVapidDetails(subject, pub, priv) { this.vapid = { subject, pub, priv }; },
    async sendNotification(sub, payload) {
      if (gone.includes(sub.endpoint)) throw Object.assign(new Error('Gone'), { statusCode: 410 });
      sent.push({ endpoint: sub.endpoint, ...JSON.parse(payload) });
    },
  };
}

before(async () => {
  anon = (await (await fetch(`${API}/__test/anon-key`)).json()).key;
  service = (await (await fetch(`${API}/__test/service-key`)).json()).key;
  db = database(API, service);
  // Start from an empty offers list (other runs of this test may have left some).
  await db.call('DELETE', 'sale_items?store=in.(lidl,mercator,hofer,tus,spar)');
  await db.call('DELETE', 'push_keys?id=eq.1'); // the browser tests may have made one
  users.tosve = await signUp('tosve');
  users.milica = await signUp('milica');
});

test('privacy: offers are public, watches and phones are private, the signing key is secret', async () => {
  const t = users.tosve;
  const m = users.milica;
  let r = await http('POST', '/rest/v1/sale_watches', { token: t.token, body: { id: `w_priv_${Date.now()}`, query: 'kafa' }, prefer: 'return=representation' });
  assert.equal(r.status, 201);
  assert.equal(r.body[0].user_id, t.id, 'user_id is filled in from the sign-in');
  // Milica can't see it, can't write one for Tosve, and anonymous visitors see nothing.
  assert.deepEqual((await http('GET', '/rest/v1/sale_watches', { token: m.token })).body, []);
  r = await http('POST', '/rest/v1/sale_watches', { token: m.token, body: { id: `w_fake_${Date.now()}`, query: 'x', user_id: t.id } });
  assert.equal(r.status, 403);
  assert.notEqual((await http('GET', '/rest/v1/sale_watches')).status, 200);
  // Watches can't be deleted, only marked deleted (so the other phones learn about it).
  const del = await http('DELETE', `/rest/v1/sale_watches?user_id=eq.${t.id}`, { token: t.token });
  assert.equal(del.status, 403);
  // Nobody but the job writes offers.
  r = await http('POST', '/rest/v1/sale_items', { token: t.token, body: { id: 'lidl:fake', store: 'lidl', name: 'Fake', price: 1 } });
  assert.equal(r.status, 403);
  r = await http('POST', '/rest/v1/sale_items', { body: { id: 'lidl:fake', store: 'lidl', name: 'Fake', price: 1 } });
  assert.equal(r.status, 403);
  // Signing key: hidden from everyone, public half through the function.
  assert.notEqual((await http('GET', '/rest/v1/push_keys', { token: t.token })).body?.length, 1);
  assert.notEqual((await http('GET', '/rest/v1/sale_alerts_sent', { token: t.token })).body?.length, 1);
  // A phone of Tosve's can't be read or removed by Milica.
  r = await http('POST', '/rest/v1/push_subscriptions', { token: t.token, body: { endpoint: `https://push.example/priv-${Date.now()}`, p256dh: 'k', auth: 'a' } });
  assert.equal(r.status, 201);
  assert.deepEqual((await http('GET', '/rest/v1/push_subscriptions', { token: m.token })).body, []);
  r = await http('POST', '/rest/v1/push_subscriptions', { token: t.token, body: { endpoint: 'http://insecure.example/x', p256dh: 'k', auth: 'a' } });
  assert.equal(r.status, 400, 'only https push addresses');
  // Clean up so the job test below starts clean.
  await db.call('DELETE', `push_subscriptions?user_id=eq.${t.id}`);
  await db.call('PATCH', `sale_watches?user_id=eq.${t.id}`, { deleted: true });
});

test('the daily job: saves offers, tells each person once, removes phones that are gone', async () => {
  const t = users.tosve;
  const m = users.milica;
  const now = new Date('2026-11-28T05:00:00Z');
  for (const [u, id, query, stores] of [[t, 'w_t1', 'kafa', []], [t, 'w_t2', 'topljeni sir', ['lidl']], [m, 'w_m1', 'banane', []], [m, 'w_m2', 'sladkor', ['tus']]]) {
    const r = await http('POST', '/rest/v1/sale_watches', { token: u.token, body: { id: `${id}_${t.id.slice(0, 6)}`, query, stores } });
    assert.equal(r.status, 201, JSON.stringify(r.body));
  }
  const tPhone = `https://push.example/tosve-${t.id}`;
  const mPhone = `https://push.example/milica-${m.id}`;
  const mOld = `https://push.example/milica-old-${m.id}`;
  for (const [u, endpoint] of [[t, tPhone], [m, mPhone], [m, mOld]]) {
    assert.equal((await http('POST', '/rest/v1/push_subscriptions', { token: u.token, body: { endpoint, p256dh: 'p', auth: 'a' } })).status, 201);
  }
  // Only this test's people (other test runs leave their own users and watches behind).
  const only = (plans) => plans.filter((p) => [t.id, m.id].includes(p.userId));
  const push = fakePush({ gone: [mOld] });
  const log = [];
  const out = await runJob({ db, webpush: push, fetchPage: web, now, delay: 0, log: (l) => log.push(l) });
  assert.deepEqual(out.failed, []);

  const offers = await db.offers();
  assert.ok(offers.length > 200, `${offers.length} offers saved`);
  for (const s of ['lidl', 'mercator', 'hofer', 'tus']) assert.ok(offers.some((o) => o.store === s), s);
  const cheese = offers.find((o) => o.id === 'lidl:11008249');
  assert.equal(cheese.price, 99);
  assert.equal(cheese.validTo, '2026-11-28');
  // Anyone, even without signing in, can read the offers.
  assert.ok((await http('GET', '/rest/v1/sale_items?select=id&limit=5')).body.length === 5);

  // The key pair was made once, and the public half is available to the apps.
  assert.deepEqual(push.vapid, { subject: 'https://github.com/Tosve44/budget', pub: 'BPUBLIC-test-key', priv: 'private-test-key' });
  assert.equal((await http('POST', '/rest/v1/rpc/push_public_key', { body: {} })).body, 'BPUBLIC-test-key');

  const plans = only(out.plans);
  assert.equal(plans.length, 2);
  const toT = push.sent.filter((s) => s.endpoint === tPhone);
  const toM = push.sent.filter((s) => s.endpoint === mPhone);
  assert.equal(toT.length, 1);
  assert.equal(toM.length, 1);
  assert.match(toT[0].body, /Barcaffe/);
  assert.match(toT[0].body, /Topljeni sir €0\.99 \(−50%\) at Lidl/);
  assert.match(toM[0].body, /banane/i);
  assert.match(toM[0].body, /sladkor.*at Tuš/i);
  assert.equal(toT[0].url, './#sales');
  // The old phone said "gone", so it was removed.
  const mine = await http('GET', '/rest/v1/push_subscriptions', { token: m.token });
  assert.deepEqual(mine.body.map((r) => r.endpoint), [mPhone]);

  // Next day, same offers: nobody is told again.
  const push2 = fakePush();
  const out2 = await runJob({ db, webpush: push2, fetchPage: web, now: new Date('2026-11-28T09:00:00Z'), delay: 0, log: () => {} });
  assert.deepEqual(only(out2.plans), []);
  assert.equal(push2.sent.filter((s) => [tPhone, mPhone].includes(s.endpoint)).length, 0);
  assert.equal(push2.vapid.pub, 'BPUBLIC-test-key', 'the same key pair is used again');

  // A new watch finds offers that are already there, on the next run.
  await http('POST', '/rest/v1/sale_watches', { token: t.token, body: { id: `w_t3_${t.id.slice(0, 6)}`, query: 'limun' } });
  const push3 = fakePush();
  await runJob({ db, webpush: push3, fetchPage: web, now: new Date('2026-11-28T10:00:00Z'), delay: 0, log: () => {} });
  const t3 = push3.sent.filter((s) => s.endpoint === tPhone);
  assert.equal(t3.length, 1);
  assert.match(t3[0].body, /Limone/);
});

test('offers that disappear from a shop are removed; a shop that failed keeps yesterday\'s', async () => {
  // Lidl now lists nothing new (only page 2's items), Hofer is down.
  const web2 = async (url) => {
    if (url.includes('lidl.si')) return url.includes('offset=0') ? page('lidl-search-p2.json').replace('"numFound":374', '"numFound":30') : '{"items":[]}';
    if (url.includes('hofer')) throw new Error('503 from api.hofer.si');
    return web(url);
  };
  const before = await db.offers();
  const hoferBefore = before.filter((o) => o.store === 'hofer').length;
  assert.ok(hoferBefore > 0);
  const out = await runJob({ db, webpush: fakePush(), fetchPage: web2, now: new Date('2026-11-29T05:00:00Z'), delay: 0, log: () => {} });
  assert.deepEqual(out.failed, ['hofer']);
  const after = await db.offers();
  assert.ok(!after.some((o) => o.id === 'lidl:11008249'), 'yesterday\'s Lidl cheese is gone (and its offer ended)');
  assert.ok(after.some((o) => o.id === 'lidl:11361808'), 'today\'s Lidl offer is there');
  assert.equal(after.filter((o) => o.store === 'hofer').length, hoferBefore, 'Hofer kept its offers');
  // Offers that ended before today are removed for every shop.
  assert.ok(!after.some((o) => o.validTo && o.validTo < '2026-11-29'));
});

test('shopping list: private to each person, and the job tells the owner when an item is on sale', async () => {
  const t = users.tosve;
  const m = users.milica;
  const tag = t.id.slice(0, 6);
  const add = (u, id, name, extra = {}) => http('POST', '/rest/v1/shopping_items', { token: u.token, body: { id: `${id}_${tag}`, name, ...extra }, prefer: 'return=representation' });
  let r = await add(t, 's1', 'banane');
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body[0].user_id, t.id, 'the owner is the signed-in person');
  assert.equal((await add(t, 's2', 'sladkor', { done: true })).status, 201); // already bought
  assert.equal((await add(t, 's3', 'kafa', { deleted: true })).status, 201); // removed from the list
  // Milica sees none of it, cannot add to Tosve's list, and nobody can delete rows.
  assert.deepEqual((await http('GET', '/rest/v1/shopping_items', { token: m.token })).body, []);
  r = await http('POST', '/rest/v1/shopping_items', { token: m.token, body: { id: `s_fake_${tag}`, name: 'x', user_id: t.id } });
  assert.equal(r.status, 403);
  assert.notEqual((await http('GET', '/rest/v1/shopping_items')).status, 200, 'not signed in: nothing');
  assert.equal((await http('DELETE', `/rest/v1/shopping_items?user_id=eq.${t.id}`, { token: t.token })).status, 403);
  r = await http('PATCH', `/rest/v1/shopping_items?id=eq.s1_${tag}`, { token: m.token, body: { name: 'hacked' }, prefer: 'return=representation' });
  assert.deepEqual(r.body, [], 'Milica cannot change it');
  // An older change from a device that was offline does not undo a newer one.
  await http('PATCH', `/rest/v1/shopping_items?id=eq.s1_${tag}`, { token: t.token, body: { name: 'banane', updated_at: '2030-01-01T00:00:00Z' } });
  await http('PATCH', `/rest/v1/shopping_items?id=eq.s1_${tag}`, { token: t.token, body: { done: true, updated_at: '2029-01-01T00:00:00Z' } });
  assert.equal((await http('GET', `/rest/v1/shopping_items?id=eq.s1_${tag}`, { token: t.token })).body[0].done, false);

  const tPhone = `https://push.example/tosve-list-${t.id}`;
  assert.equal((await http('POST', '/rest/v1/push_subscriptions', { token: t.token, body: { endpoint: tPhone, p256dh: 'p', auth: 'a' } })).status, 201);
  const push = fakePush();
  const out = await runJob({ db, webpush: push, fetchPage: web, now: new Date('2026-11-28T12:00:00Z'), delay: 0, log: () => {} });
  const toT = push.sent.filter((s) => s.endpoint === tPhone);
  assert.equal(toT.length, 1, JSON.stringify(out.plans.filter((p) => p.userId === t.id)));
  assert.match(toT[0].title, /shopping list/);
  assert.match(toT[0].body, /banan/i);
  assert.doesNotMatch(toT[0].body, /sladkor/i, 'bought items are not announced');
  // Milica has no list items, so nothing about Tosve's list reaches her.
  assert.ok(!out.plans.some((p) => p.userId === m.id && /shopping list/.test(p.title)));
  // Next run: told once only.
  const push2 = fakePush();
  await runJob({ db, webpush: push2, fetchPage: web, now: new Date('2026-11-28T13:00:00Z'), delay: 0, log: () => {} });
  assert.equal(push2.sent.filter((s) => s.endpoint === tPhone).length, 0);
});
