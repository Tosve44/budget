// The shopping list in the real app (Shopping tab), on iPhone-sized browsers, with offers from
// the daily job: adding an item says right away if it is on sale, the list follows the account,
// and the daily job tells the owner. Same setup as e2e-sales.cjs.
// The job runs here on the saved shop pages (sales/fixtures/shops) against the local test
// Supabase, so the whole path is tested: shop pages → database → app → notification.
// Run: bash mobile/tool/start-test-backend.sh . && python3 -m http.server 8123 & node tests/e2e-shopping.cjs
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


  const items = (p, sel = '#listOpen') => p.$$eval(`${sel} .list-item`, (li) => li.map((x) => x.querySelector('.list-name').textContent));
  const toastSeen = (p, re) => p.waitForFunction((src) => [...document.querySelectorAll('.toast')].some((t) => new RegExp(src).test(t.textContent)), re.source);
  const addItem = async (p, name) => { await p.fill('#listInput', name); await p.press('#listInput', 'Enter'); };
  const lsList = (p) => p.evaluate(() => JSON.parse(localStorage.getItem('budget.shopping.list') || '[]'));

  const A = await phone('iPhone 13', { push: true });

  await check('the Shopping tab starts with an empty shopping list', async () => {
    await tab(A.p, 'sales');
    assert((await A.p.textContent('#title')) === 'Shopping');
    await A.p.waitForSelector('#listEmpty');
    assert(/Shopping list/.test(await A.p.textContent('#listCard h2')));
  });

  await check('adding something on sale says so right away, with the best offer', async () => {
    await loaded(A.p);
    await addItem(A.p, 'banane');
    await toastSeen(A.p, /On sale: banane .*1,29.*−35%.* at Lidl/);
    const line = await A.p.textContent('.list-sale');
    assert(/On sale: .*1,29.*\(−35%\) at Lidl/.test(line), line);
  });

  await check('a Bosnian word finds the Slovenian product ("kafa" → kava), and several offers are counted', async () => {
    await addItem(A.p, 'kafa');
    await toastSeen(A.p, /On sale: kafa/);
    const line = await A.p.locator('.list-item', { hasText: 'kafa' }).locator('.list-sale').textContent();
    assert(/\d+ offers/.test(line), line);
  });

  await check('tapping "On sale" shows the offers for that item, and tapping again hides them', async () => {
    await A.p.locator('.list-item', { hasText: 'banane' }).locator('.list-sale').click();
    await A.p.waitForSelector('#listOffers');
    const rows = await A.p.$$eval('#listOffers .offer-row', (r) => r.map((x) => x.textContent.replace(/\s+/g, ' ')));
    assert(rows.length >= 1 && rows.some((r) => /Bio banane/.test(r) && /Lidl/.test(r)), rows.join('\n'));
    await A.p.locator('.list-item', { hasText: 'banane' }).locator('.list-sale').click();
    await A.p.waitForSelector('#listOffers', { state: 'detached' });
  });

  await check('something not on sale is added with a note that you will be told later', async () => {
    await addItem(A.p, 'zubna pasta xyz123');
    await toastSeen(A.p, /Added "zubna pasta xyz123"\. Not on sale right now/);
    assert(await A.p.locator('.list-item', { hasText: 'xyz123' }).locator('.list-sale').count() === 0);
  });

  await check('the same item twice is one item; empty text is refused', async () => {
    await addItem(A.p, '  BANANE ');
    await addItem(A.p, '   ');
    await toastSeen(A.p, /Type what to buy/);
    const names = await items(A.p);
    assert(names.filter((n) => /banane/i.test(n)).length === 1, names.join());
    assert(names.length === 3, names.join());
  });

  await check('ticking an item moves it to Bought (no sale line there); unticking puts it back', async () => {
    await A.p.locator('#listOpen .list-item', { hasText: 'kafa' }).locator('.list-check').click();
    await A.p.waitForSelector('#listBought');
    assert((await items(A.p, '#listBought')).join() === 'kafa');
    assert(!(await items(A.p)).includes('kafa'));
    assert(await A.p.locator('#listBought .list-sale').count() === 0);
    assert((await A.p.getAttribute('#listBought .list-check', 'aria-pressed')) === 'true');
    await A.p.locator('#listBought .list-item', { hasText: 'kafa' }).locator('.list-check').click();
    await A.p.waitForSelector('#listBought', { state: 'detached' });
    assert((await items(A.p)).includes('kafa'));
  });

  await check('adding a bought item again puts it back on the list', async () => {
    await A.p.locator('#listOpen .list-item', { hasText: 'kafa' }).locator('.list-check').click();
    await A.p.waitForSelector('#listBought');
    await addItem(A.p, 'Kafa');
    await A.p.waitForSelector('#listBought', { state: 'detached' });
    assert((await items(A.p)).filter((n) => n === 'kafa').length === 1);
  });

  await check('remove (×) and clear bought items', async () => {
    await A.p.locator('#listOpen .list-item', { hasText: 'xyz123' }).locator('.list-del').click();
    await toastSeen(A.p, /Removed "zubna pasta xyz123"/);
    assert(!(await items(A.p)).some((n) => /xyz123/.test(n)));
    await addItem(A.p, 'sol');
    await A.p.locator('#listOpen .list-item', { hasText: 'sol' }).locator('.list-check').click();
    await A.p.waitForSelector('#listClear');
    await A.p.click('#listClear');
    await A.p.waitForSelector('#listBought', { state: 'detached' });
    const saved = await lsList(A.p);
    assert(saved.find((i) => i.name === 'sol').deleted && saved.find((i) => /xyz123/.test(i.name)).deleted, 'kept as deleted for other devices');
  });

  await check('the list is still there after closing and opening the app', async () => {
    await A.p.reload();
    await tab(A.p, 'sales');
    await A.p.waitForSelector('#listOpen');
    assert((await items(A.p)).join() === 'banane,kafa', (await items(A.p)).join());
  });

  await check('what is being typed is kept when the offers arrive and the screen redraws', async () => {
    const E = await phone('iPhone 13');
    await E.ctx.route('**/rest/v1/sale_items**', async (r) => { await new Promise((res) => setTimeout(res, 1500)); await r.continue(); });
    await tab(E.p, 'sales');
    await E.p.click('#listInput');
    await E.p.keyboard.type('mlije');
    await loaded(E.p);
    await E.p.keyboard.type('ko');
    assert((await E.p.inputValue('#listInput')) === 'mlijeko');
    await E.p.press('#listInput', 'Enter');
    await toastSeen(E.p, /mlijeko/);
    assert(E.p.errors.length === 0, E.p.errors.join('\n'));
    await E.ctx.close();
  });

  await check('without internet: items are still added (and the sale check waits)', async () => {
    const F = await phone('iPhone 13');
    await F.ctx.route('**/rest/v1/**', (r) => r.abort());
    await tab(F.p, 'sales');
    await addItem(F.p, 'jogurt');
    await toastSeen(F.p, /Added "jogurt"/);
    assert((await items(F.p)).join() === 'jogurt');
    await F.ctx.unroute('**/rest/v1/**');
    await F.p.click('#salesRetry');
    await loaded(F.p);
    await F.p.waitForSelector('.list-sale');
    assert(F.p.errors.length === 0, F.p.errors.join('\n'));
    await F.ctx.close();
  });

  const email = `shop-${run}@example.com`;
  await check('after signing in, the list is saved in the account (only for this person)', async () => {
    await tab(A.p, 'settings');
    await A.p.fill('#authEmail', email);
    await A.p.fill('#authPass', 'secret123');
    await A.p.click('#signUpBtn');
    await A.p.waitForSelector('#createHh');
    await A.p.fill('#dispName', 'Tosve');
    await A.p.click('#createHh');
    await A.p.waitForSelector('#inviteCode');
    await A.p.waitForFunction(() => window.__budgetSync?.connected);
    A.userId = await A.p.evaluate(() => window.__budgetSync.meta.userId);
    let rows = [];
    for (let i = 0; i < 50 && rows.length < 5; i++) {
      rows = await db.call('GET', `shopping_items?select=name,done,deleted,user_id&user_id=eq.${A.userId}`);
      if (rows.length < 5) await A.p.waitForTimeout(200);
    }
    const by = Object.fromEntries(rows.map((r) => [r.name, r]));
    assert(by.banane && !by.banane.done && !by.banane.deleted, JSON.stringify(rows));
    assert(by.kafa && !by.kafa.deleted && by.sol.deleted, JSON.stringify(rows));
    assert(rows.every((r) => r.user_id === A.userId));
  });

  await check('another device of the same person shows the same list, and changes go both ways', async () => {
    const B = await phone('iPhone SE');
    await tab(B.p, 'settings');
    await B.p.fill('#authEmail', email);
    await B.p.fill('#authPass', 'secret123');
    await B.p.click('#signInBtn');
    await B.p.waitForSelector('#syncNowBtn');
    await tab(B.p, 'sales');
    await B.p.waitForFunction(() => document.querySelectorAll('#listOpen .list-item').length === 2).catch(async () => {
      throw new Error(`B: ${await B.p.evaluate(() => localStorage.getItem('budget.shopping.list'))}`);
    });
    // B ticks kafa and adds mlijeko; A sees both after opening the app again.
    await B.p.locator('#listOpen .list-item', { hasText: 'kafa' }).locator('.list-check').click();
    await addItem(B.p, 'mlijeko');
    await B.p.waitForFunction(() => !JSON.parse(localStorage.getItem('budget.shopping.list')).some((i) => i.dirty));
    await A.p.reload();
    await tab(A.p, 'sales');
    await A.p.waitForFunction(() => [...document.querySelectorAll('#listOpen .list-name')].some((e) => e.textContent === 'mlijeko')).catch(async () => {
      throw new Error(`A: ${await A.p.evaluate(() => localStorage.getItem('budget.shopping.list'))}`);
    });
    assert((await items(A.p, '#listBought')).join() === 'kafa');
    assert(B.p.errors.length === 0, B.p.errors.join('\n'));
    await B.ctx.close();
  });

  await check('another person (e.g. Milica on her own account) does not see this list', async () => {
    const M = await phone('iPhone 13');
    await tab(M.p, 'settings');
    await M.p.fill('#authEmail', `milica-${run}@example.com`);
    await M.p.fill('#authPass', 'secret123');
    await M.p.click('#signUpBtn');
    await M.p.waitForSelector('#createHh');
    await M.p.fill('#dispName', 'Milica');
    await M.p.click('#createHh');
    await M.p.waitForFunction(() => window.__budgetSync?.connected);
    await tab(M.p, 'sales');
    await M.p.waitForTimeout(800);
    assert(await M.p.locator('.list-item').count() === 0);
    await M.ctx.close();
  });

  await check('the morning job tells the owner what on the list is on sale, once', async () => {
    await A.p.waitForSelector('#pushOn');
    await A.p.click('#pushOn');
    await A.p.waitForSelector('#pushOff');
    sentPushes.length = 0;
    await runJob({ db, webpush: fakePush, fetchPage: web, now: new Date('2026-11-28T11:00:00Z'), delay: 0, log: () => {} });
    const mine = sentPushes.filter((s) => s.endpoint === `https://push.example/${run}`);
    assert(mine.length === 1, JSON.stringify(sentPushes.map((s) => s.title)));
    assert(/shopping list/.test(mine[0].title), mine[0].title);
    assert(/banane/i.test(mine[0].body) && /mle/i.test(mine[0].body), mine[0].body);
    assert(!/Barcaffe/.test(mine[0].body), 'kafa was bought: not announced');
    sentPushes.length = 0;
    await runJob({ db, webpush: fakePush, fetchPage: web, now: new Date('2026-11-28T12:00:00Z'), delay: 0, log: () => {} });
    assert(sentPushes.filter((s) => s.endpoint === `https://push.example/${run}`).length === 0, 'told only once');
  });

  await check('small phone, large text and dark mode: long names wrap, nothing sticks out, buttons big enough', async () => {
    const C = await phone('iPhone SE', { colorScheme: 'dark' });
    await C.p.addStyleTag({ content: 'html { font-size: 24px !important; }' });
    await tab(C.p, 'sales');
    await loaded(C.p);
    await addItem(C.p, 'adventni koledar milka mlečna čokolada s celimi lešniki pop up edition');
    await addItem(C.p, 'banane');
    await C.p.waitForSelector('.list-sale');
    const over = await C.p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    assert(over <= 0, `page is ${over}px too wide`);
    const sizes = await C.p.$$eval('.list-del, .list-item', (b) => b.map((x) => x.getBoundingClientRect().height));
    assert(sizes.every((h) => h >= 44), sizes.join());
    if (SHOTS) await C.p.screenshot({ path: `${SHOTS}/shopping-dark-small.png`, fullPage: true });
    assert(C.p.errors.length === 0, C.p.errors.join('\n'));
    await C.ctx.close();
  });

  await check('keyboard: the add field, ticks, offers and remove can all be reached and used', async () => {
    const K = await phone('iPhone 13');
    await tab(K.p, 'sales');
    await loaded(K.p);
    await K.p.focus('#listInput');
    await K.p.keyboard.type('banane');
    await K.p.keyboard.press('Enter');
    await K.p.waitForSelector('.list-sale');
    await K.p.focus('.list-sale');
    await K.p.keyboard.press('Enter');
    await K.p.waitForSelector('#listOffers');
    await K.p.focus('.list-check');
    await K.p.keyboard.press('Enter');
    await K.p.waitForSelector('#listBought');
    const labels = await K.p.$$eval('.list-check, .list-del', (b) => b.map((x) => x.getAttribute('aria-label')));
    assert(labels.every((l) => /banane/.test(l)), labels.join());
    await K.ctx.close();
  });

  await check('no errors on the page', async () => { assert(A.p.errors.length === 0, A.p.errors.join('\n')); });

  await browser.close();
  console.log(results.join('\n'));
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
