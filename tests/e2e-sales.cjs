// The Sales tab in the real app, on iPhone-sized browsers, with offers from the daily job.
// The job runs here on the saved shop pages (sales/fixtures/shops) against the local test
// Supabase, so the whole path is tested: shop pages → database → app → notification.
// Run: bash mobile/tool/start-test-backend.sh . && python3 -m http.server 8123 & node tests/e2e-sales.cjs
const { chromium, devices } = require('playwright');
const fs = require('fs');
const path = require('path');

const APP = process.env.APP_URL || 'http://localhost:8123/';
const SB_URL = process.env.SUPABASE_URL || 'http://localhost:54321';
const SHOTS = process.env.SHOTS || null;
const run = Date.now().toString(36);
let pass = 0, fail = 0;
const results = [];
async function check(name, fn) {
  try { await fn(); pass++; results.push(`✓ ${name}`); }
  catch (e) { fail++; results.push(`✗ ${name}\n    ${String(e.message).split("\n").slice(0, process.env.FULL ? 30 : 1).join("\n    ")}`); }
}
function assert(c, msg) { if (!c) throw new Error(msg || 'assertion failed'); }
const page = (f) => fs.readFileSync(path.join(__dirname, '../sales/fixtures/shops', f), 'utf8');
const web = async (url) => {
  const u = new URL(url);
  const first = ['0', null].includes(u.searchParams.get('offset')) && !u.pathname.includes('/page/');
  if (u.host === 'www.lidl.si') return first ? page('lidl-search.json') : '{"items":[]}';
  if (u.host === 'mercatoronline.si') return first ? page('mercator-l100.json') : '{"products":[]}';
  if (u.host === 'api.hofer.si') return first ? page('hofer-cat-a.json') : '{"data":[]}';
  if (u.host === 'www.tus.si') return first ? page(u.pathname.includes('vec-je') ? 'tus-vec.html' : 'tus-katalog.html') : page('tus-katalog-p40.html');
  throw new Error(`unexpected ${url}`);
};

(async () => {
  const { runJob } = await import('../sales/run.mjs');
  const { database } = await import('../sales/db.mjs');
  const anon = (await (await fetch(`${SB_URL}/__test/anon-key`)).json()).key;
  const secret = (await (await fetch(`${SB_URL}/__test/service-key`)).json()).key;
  const db = database(SB_URL, secret);
  await db.call('DELETE', 'push_keys?id=eq.1'); // the job makes a real-looking key pair below
  const sentPushes = [];
  const fakePush = {
    generateVAPIDKeys: () => ({ publicKey: 'BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFgDzkrxZJjSgSnfckjBJuBkr3qBUYIHBQFLXYp5Nksh8U', privateKey: 'test-private' }),
    setVapidDetails() {},
    async sendNotification(sub, payload) { sentPushes.push({ endpoint: sub.endpoint, ...JSON.parse(payload) }); },
  };
  // "Today" is the day the shop pages were saved, for the job and for the phones.
  const NOW = new Date('2026-11-28T09:00:00Z');
  await runJob({ db, webpush: fakePush, fetchPage: web, now: NOW, delay: 0, log: () => {} });

  const browser = await chromium.launch();
  async function phone(device, { colorScheme = 'light', push = false } = {}) {
    const ctx = await browser.newContext({ ...devices[device], locale: 'sl-SI', timezoneId: 'Europe/Ljubljana', colorScheme });
    await ctx.addInitScript(([u, k]) => localStorage.setItem('budget.config.override', JSON.stringify({ supabaseUrl: u, supabaseAnonKey: k })), [SB_URL, anon]);
    if (push) {
      // A browser that can take notifications. The real push service isn't reachable from a test,
      // so subscribing returns a made-up address, the way iPhone returns an Apple one.
      await ctx.grantPermissions(['notifications'], { origin: new URL(APP).origin });
      await ctx.addInitScript((endpoint) => {
        const fake = { endpoint, toJSON: () => ({ endpoint, keys: { p256dh: 'BTestKey', auth: 'TestAuth' } }), unsubscribe: async () => { sub = null; localStorage.removeItem('test.push'); return true; } };
        let sub = localStorage.getItem('test.push') ? fake : null; // stays subscribed across reloads, like a phone
        const pm = { getSubscription: async () => sub, subscribe: async (o) => { window.__subscribeKey = o.applicationServerKey; sub = fake; localStorage.setItem('test.push', '1'); return sub; } };
        Object.defineProperty(ServiceWorkerRegistration.prototype, 'pushManager', { get: () => pm, configurable: true });
        // Headless Chromium always says "denied"; a phone where the person tapped Allow says "granted".
        let perm = 'default';
        Object.defineProperty(Notification, 'permission', { get: () => perm, configurable: true });
        Notification.requestPermission = async () => (perm = 'granted');
      }, `https://push.example/${run}`);
    }
    const p = await ctx.newPage();
    await p.clock.install({ time: NOW });
    await p.clock.resume();
    p.setDefaultTimeout(15000);
    p.errors = [];
    p.on('pageerror', (e) => p.errors.push(e.message));
    await p.goto(APP);
    return { ctx, p };
  }
  const tab = (p, t) => p.click(`[data-tab=${t}]`);
  const loaded = (p) => p.waitForFunction(() => /offers from Lidl/.test(document.querySelector('main')?.textContent || ''));
  const watch = async (p, q) => { await p.fill('#watchInput', q); await p.press('#watchInput', 'Enter'); await p.waitForFunction((q) => [...document.querySelectorAll('.watch-q')].some((e) => e.textContent === q), q); };
  const groupItems = (p, q) => p.$$eval('.offer-group', (hs, q) => {
    const h = hs.find((x) => x.firstChild.textContent.trim() === q);
    return h ? [...h.nextElementSibling.querySelectorAll('.offer-row')].map((li) => li.textContent.replace(/\s+/g, ' ').trim()) : null;
  }, q);

  const A = await phone('iPhone 13', { push: true });

  await check('the Sales tab shows the offers from the daily update, without signing in', async () => {
    await tab(A.p, 'sales');
    await loaded(A.p);
    assert(await A.p.isHidden('#addBtn'), 'no + button on Sales');
    assert(await A.p.isHidden('#monthBar'), 'no month bar on Sales');
    assert((await A.p.textContent('#title')) === 'Shopping');
    const note = await A.p.textContent('main');
    assert(/\d{3,} offers from Lidl, Mercator, Hofer and Tuš/.test(note), note.slice(-300));
    assert(note.includes('Add something to watch'));
  });

  await check('watching "kafa" finds Mercator\'s Barcaffe kava (Bosnian word, Slovenian shop)', async () => {
    await watch(A.p, 'kafa');
    const rows = await groupItems(A.p, 'kafa');
    assert(rows && rows.length >= 2, JSON.stringify(rows));
    assert(rows.some((r) => /Barcaffe, 1 kg/.test(r) && /Mercator/.test(r) && /Pika kartica/.test(r) && /18,99/.test(r) && /23,99/.test(r)), rows.join('\n'));
    const badge = await A.p.textContent('.watch .badge');
    assert(/\d+ on sale/.test(badge), badge);
    if (SHOTS) await A.p.screenshot({ path: `${SHOTS}/sales-watch.png`, fullPage: true });
  });

  await check('watching "jajca" finds eggs only, not Hofer\'s egg noodles or egg liqueur', async () => {
    const all = await A.p.$$eval('.offer-row', (rs) => rs.length);
    assert(all >= 2, 'offers are listed');
    await A.p.fill('#offerSearch', 'jajčni');
    await A.p.waitForFunction(() => /Jajčni liker/.test(document.querySelector('main').textContent));
    await A.p.fill('#offerSearch', '');
    await watch(A.p, 'jajca');
    const rows = await groupItems(A.p, 'jajca');
    assert(!rows || !rows.some((r) => /jajčn/i.test(r)), (rows || []).join('\n'));
    await A.p.locator('.watch', { hasText: 'jajca' }).click();
    await A.p.click('#delWatch');
    await A.p.waitForFunction(() => ![...document.querySelectorAll('.watch-q')].some((e) => e.textContent === 'jajca'));
  });

  await check('the same watch twice is one watch; empty text is refused', async () => {
    await A.p.fill('#watchInput', '  KAFA ');
    await A.p.press('#watchInput', 'Enter');
    await A.p.fill('#watchInput', '   ');
    await A.p.press('#watchInput', 'Enter');
    await A.p.waitForSelector('.toast');
    assert((await A.p.locator('.watch').count()) === 1);
  });

  await check('a watch limited to one shop and a top price', async () => {
    await watch(A.p, 'banane');
    let rows = await groupItems(A.p, 'banane');
    assert(rows.some((r) => /Bio banane/.test(r) && /Lidl/.test(r) && /−35%/.test(r)), rows.join('\n'));
    await A.p.locator('.watch', { hasText: 'banane' }).click();
    await A.p.click('[data-wshop=mercator]');
    await A.p.click('#saveWatch2');
    await A.p.waitForFunction(() => !document.querySelector('#sheet').open);
    await A.p.waitForFunction(() => /Mercator/.test(document.querySelector('.watch:nth-child(1), .watch-list li:nth-child(2) .watch')?.textContent || '') || [...document.querySelectorAll('.watch')].some((w) => /banane/.test(w.textContent) && /Mercator/.test(w.textContent)));
    rows = await groupItems(A.p, 'banane');
    assert(!rows || !rows.some((r) => /Lidl/.test(r)), 'no Lidl after picking Mercator only');
    // Top price: kafa only up to €5.
    await A.p.locator('.watch', { hasText: 'kafa' }).click();
    await A.p.fill('#wmax', '5');
    await A.p.click('#saveWatch');
    await A.p.waitForFunction(() => [...document.querySelectorAll('.watch')].some((w) => /kafa/.test(w.textContent) && /up to/.test(w.textContent)));
    rows = await groupItems(A.p, 'kafa');
    assert(rows && rows.every((r) => !/18,99/.test(r)), (rows || []).join('\n'));
    assert(/up to 5/.test(await A.p.locator('.watch', { hasText: 'kafa' }).textContent()));
  });

  await check('search all offers, with shop chips, and watch from the search', async () => {
    await A.p.fill('#offerSearch', 'čokolada');
    await A.p.waitForFunction(() => document.querySelectorAll('#offerSearch ~ * .offer-row, .card:last-child .offer-row').length > 0);
    const all = await A.p.locator('.card:last-child .offer-row').count();
    await A.p.click('[data-offshop=tus]');
    const rows = await A.p.$$eval('.card:last-child .offer-row', (r) => r.map((x) => x.textContent));
    assert(rows.length > 0 && rows.length < all && rows.every((r) => r.includes('Tuš')), `${rows.length} of ${all}`);
    await A.p.click('#watchThis');
    await A.p.waitForFunction(() => [...document.querySelectorAll('.watch')].some((w) => /čokolada/.test(w.textContent) && /Tuš/.test(w.textContent)));
    assert((await A.p.inputValue('#offerSearch')) === '');
  });

  await check('stop watching', async () => {
    await A.p.locator('.watch', { hasText: 'banane' }).click();
    await A.p.click('#delWatch');
    await A.p.waitForFunction(() => ![...document.querySelectorAll('.watch')].some((w) => /banane/.test(w.textContent)));
  });

  await check('offers link to the shop\'s page', async () => {
    const href = await A.p.locator('.offer-link').first().getAttribute('href');
    assert(/^https:\/\/(www\.lidl\.si|mercatoronline\.si|www\.hofer\.si|www\.tus\.si)\//.test(href), href);
  });

  await check('before signing in, notifications explain they need an account', async () => {
    await A.p.click('#pushOn');
    await A.p.waitForFunction(() => [...document.querySelectorAll('.toast')].some((t) => /^Sign in/.test(t.textContent)));
  });

  const email = `sales-${run}@example.com`;
  await check('after signing in, the watch list is saved in the account', async () => {
    await tab(A.p, 'settings');
    await A.p.fill('#authEmail', email);
    await A.p.fill('#authPass', 'secret123');
    await A.p.click('#signUpBtn');
    await A.p.waitForSelector('#createHh');
    await A.p.fill('#dispName', 'Tosve');
    await A.p.click('#createHh');
    await A.p.waitForSelector('#inviteCode');
    // The watches made before signing in go to the account.
    await A.p.waitForFunction(() => window.__budgetSync?.connected);
    A.userId = await A.p.evaluate(() => window.__budgetSync.meta.userId);
    let rows = [];
    for (let i = 0; i < 50 && rows.length < 3; i++) {
      rows = await db.call('GET', `sale_watches?select=query,stores,max_price,deleted&user_id=eq.${A.userId}`);
      if (rows.length < 3) await A.p.waitForTimeout(200);
    }
    const by = Object.fromEntries(rows.map((r) => [r.query, r]));
    assert(by.kafa && by.kafa.max_price === 500 && !by.kafa.deleted, JSON.stringify(rows));
    assert(by.banane && by.banane.deleted, 'the stopped watch is marked deleted');
    assert(by['čokolada'] && by['čokolada'].stores.join() === 'tus');
  });

  await check('turning on notifications saves this phone for the daily job', async () => {
    await tab(A.p, 'sales');
    await A.p.waitForSelector('#pushOn');
    await A.p.click('#pushOn');
    await A.p.waitForSelector('#pushOff');
    const key = await A.p.evaluate(() => window.__subscribeKey && window.__subscribeKey.length);
    assert(key === 65, `the app subscribed with the 65-byte public key (got ${key})`);
    const subs = await db.call('GET', `push_subscriptions?user_id=eq.${A.userId}`);
    assert(subs.length === 1 && subs[0].endpoint === `https://push.example/${run}`, JSON.stringify(subs));
    assert(/On\./.test(await A.p.textContent('#pushStatus')));
  });

  await check('the next morning\'s job sends this phone one notification about new offers', async () => {
    sentPushes.length = 0;
    await runJob({ db, webpush: fakePush, fetchPage: web, now: new Date('2026-11-28T10:00:00Z'), delay: 0, log: () => {} });
    const mine = sentPushes.filter((s) => s.endpoint === `https://push.example/${run}`);
    assert(mine.length === 1, JSON.stringify(sentPushes));
    assert(/čokolada|kafa/.test(mine[0].title + mine[0].body), JSON.stringify(mine[0]));
    assert(/at Tuš/.test(mine[0].body), mine[0].body);
    assert(mine[0].url === './#sales');
  });

  await check('another device signed in to the same account gets the same watch list', async () => {
    const B = await phone('iPhone SE');
    await tab(B.p, 'settings');
    await B.p.fill('#authEmail', email);
    await B.p.fill('#authPass', 'secret123');
    await B.p.click('#signInBtn');
    await B.p.waitForSelector('#syncNowBtn');
    await tab(B.p, 'sales');
    await B.p.waitForFunction(() => document.querySelectorAll('.watch').length === 2).catch(async (e) => {
      throw new Error(`B shows ${await B.p.locator('.watch').count()} watches (${await B.p.evaluate(() => localStorage.getItem('budget.sales.watches'))}), connected ${await B.p.evaluate(() => window.__budgetSync?.connected)}`);
    });
    const qs = await B.p.$$eval('.watch-q', (e) => e.map((x) => x.textContent).sort());
    assert(qs.join() === 'kafa,čokolada', qs.join());
    // A change on B reaches A.
    await watch(B.p, 'jogurt');
    await A.p.reload();
    await tab(A.p, 'sales');
    await A.p.waitForFunction(() => [...document.querySelectorAll('.watch-q')].some((e) => e.textContent === 'jogurt')).catch(async () => {
      throw new Error(`A: ${await A.p.evaluate(() => localStorage.getItem('budget.sales.watches'))} db: ${JSON.stringify(await db.call('GET', `sale_watches?select=query&user_id=eq.${A.userId}`))} connected ${await A.p.evaluate(() => window.__budgetSync?.connected)}`);
    });
    assert(B.p.errors.length === 0, B.p.errors.join('\n'));
    await B.ctx.close();
  });

  await check('turning notifications off removes this phone', async () => {
    await A.p.waitForSelector('#pushOff');
    await A.p.click('#pushOff');
    await A.p.waitForSelector('#pushOn');
    const subs = await db.call('GET', `push_subscriptions?user_id=eq.${A.userId}`);
    assert(subs.length === 0, JSON.stringify(subs));
  });

  await check('small phone, large text and dark mode: nothing sticks out sideways', async () => {
    const C = await phone('iPhone SE', { colorScheme: 'dark' });
    await C.p.addStyleTag({ content: 'html { font-size: 24px !important; }' });
    await tab(C.p, 'sales');
    await loaded(C.p);
    await watch(C.p, 'adventni koledar milka mlečna čokolada pop up');
    await C.p.fill('#offerSearch', 'kava');
    await C.p.waitForSelector('.card:last-child .offer-row');
    const over = await C.p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    assert(over <= 0, `page is ${over}px too wide`);
    const tabs = await C.p.$$eval('.tabbar button', (b) => b.map((x) => x.getBoundingClientRect().width));
    assert(tabs.length === 5 && tabs.every((w) => w >= 44), tabs.join());
    if (SHOTS) await C.p.screenshot({ path: `${SHOTS}/sales-dark-small.png`, fullPage: true });
    assert(C.p.errors.length === 0, C.p.errors.join('\n'));
    await C.ctx.close();
  });

  await check('offline: a clear message and a way to try again', async () => {
    const D = await phone('iPhone 13');
    await D.ctx.route('**/rest/v1/sale_items**', (r) => r.abort());
    await tab(D.p, 'sales');
    await D.p.waitForSelector('#salesRetry');
    await D.ctx.unroute('**/rest/v1/sale_items**');
    await D.p.click('#salesRetry');
    await loaded(D.p);
    await D.ctx.close();
  });

  await check('a notification tap (#sales) opens the Shopping tab', async () => {
    await A.p.goto(`${APP}#sales`);
    await A.p.waitForFunction(() => document.querySelector('#title').textContent === 'Shopping');
    assert(await A.p.isVisible('[data-tab=sales].active'));
  });

  await check('no errors on the page', async () => { assert(A.p.errors.length === 0, A.p.errors.join('\n')); });

  await browser.close();
  console.log(results.join('\n'));
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
