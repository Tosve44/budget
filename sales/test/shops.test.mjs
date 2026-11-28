// The shop readers, on real pages saved from the shops' websites on 28 Nov 2026
// (sales/fixtures/shops). If a shop changes its website, save a new page and update these tests.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { lidl, mercator, hofer, tus } from '../stores.mjs';
import { collectAll, dedupe } from '../collect.mjs';

const page = (f) => readFileSync(new URL(`../fixtures/shops/${f}`, import.meta.url), 'utf8');
const shape = (it) => {
  assert.match(it.id, /^(lidl|mercator|hofer|tus):\S+/);
  assert.ok(it.name.length > 1, `name of ${it.id}`);
  assert.ok(Number.isInteger(it.price) && it.price > 0 && it.price < 100000, `price of ${it.id}: ${it.price}`);
  if (it.oldPrice !== null) assert.ok(it.oldPrice > it.price, `old price above price: ${it.id}`);
  if (it.pct !== null) assert.ok(it.pct > 0 && it.pct < 100, `percent of ${it.id}: ${it.pct}`);
  for (const d of [it.validFrom, it.validTo]) if (d !== null) assert.match(d, /^202[67]-\d\d-\d\d$/);
  if (it.validFrom && it.validTo) assert.ok(it.validFrom <= it.validTo, `dates of ${it.id}`);
  if (it.url) assert.match(it.url, /^https:\/\//);
};

test('Lidl: offers with old price, percent and the offer week', () => {
  const items = lidl.parse(page('lidl-search.json'));
  assert.equal(items.length, 48);
  items.forEach(shape);
  assert.equal(lidl.total(page('lidl-search.json')), 374);
  const cheese = items.find((x) => x.id === 'lidl:11008249');
  assert.deepEqual({ ...cheese, image: undefined }, {
    id: 'lidl:11008249', store: 'lidl', name: 'Topljeni sir', brand: 'MILBONA', price: 99, oldPrice: 199, pct: 50,
    validFrom: '2026-11-23', validTo: '2026-11-28', size: '200 g', url: 'https://www.lidl.si/p/milbona-topljeni-sir/p11008249', image: undefined, note: null,
  });
  const bananas = items.find((x) => x.name === 'Bio banane');
  assert.equal(bananas.price, 129);
  assert.equal(bananas.oldPrice, 199);
  // Lidl Plus only: the app price counts, and it says so.
  const plus = items.find((x) => x.name.startsWith('Party Mix'));
  assert.equal(plus.price, 174);
  assert.equal(plus.oldPrice, 319);
  assert.equal(plus.pct, 45);
  assert.match(plus.note, /Lidl Plus/);
});

test('Lidl: the end of the list has offer-week products without an old price, and skips plain products', () => {
  const items = lidl.parse(page('lidl-search-p2.json'));
  items.forEach(shape);
  assert.ok(items.length >= 20 && items.length < 34, `${items.length}`);
  const goat = items.find((x) => x.name === 'Kozji sir v slanini');
  assert.equal(goat.oldPrice, null);
  assert.equal(goat.validFrom, '2026-11-30');
  assert.equal(goat.validTo, '2026-12-05');
  // Pet food with no offer week and no lower price is just a product, not an offer.
  assert.ok(!items.some((x) => x.brand === "MAX & MILA'S WORLD" && !x.validFrom && !x.oldPrice));
});

test('Mercator: lower prices, Pika card prices and "buy 2" offers', () => {
  const items = mercator.parse(page('mercator-l100.json'));
  assert.ok(items.length >= 95, `${items.length}`);
  items.forEach(shape);
  assert.equal(mercator.total(page('mercator-l100.json')), 4240);
  const lemons = items.find((x) => x.name === 'Limone, cena za kg');
  assert.equal(lemons.price, 129);
  assert.equal(lemons.oldPrice, 199);
  assert.equal(lemons.pct, 35);
  assert.equal(lemons.validFrom, '2026-11-28');
  assert.equal(lemons.validTo, '2026-12-08');
  const kava = items.find((x) => x.name === 'Mleta kava Classic, Barcaffe, 1 kg');
  assert.equal(kava.price, 1899);
  assert.equal(kava.oldPrice, 2399);
  assert.equal(kava.note, 'Pika kartica');
  // "Buy 2 or more, each 25% cheaper": the shelf price stays, the condition is in the note.
  const small = items.find((x) => x.name === 'Mleta kava Classic, Barcaffe, 100 g');
  assert.equal(small.price, 239);
  assert.equal(small.oldPrice, null);
  assert.equal(small.pct, 25);
  assert.match(small.note, /Ob nakupu 2/);
  // offset=1 is the second page (saved with 40 per page: products 41 to 80), not the second product.
  const p2 = mercator.parse(page('mercator-o1.json'));
  // (The shop's order shifts a little between requests, so most, not all, are further down.)
  const order = items.map((x) => x.id);
  assert.ok(p2.length >= 38);
  assert.ok(p2.filter((x) => order.indexOf(x.id) >= 40).length >= 30);
});

test('Hofer: weekly specials with the day they go on sale', () => {
  const items = hofer.parse(page('hofer-cat-a.json'));
  assert.equal(items.length, 60);
  items.forEach(shape);
  assert.equal(hofer.total(page('hofer-cat-a.json')), 437);
  const v = items.find((x) => x.name === 'Karamelni vaflji');
  assert.equal(v.price, 195);
  assert.equal(v.validFrom, '2026-11-02');
  assert.equal(v.size, '400 g');
  assert.equal(v.url, 'https://www.hofer.si/izdelek/finest-bakery-karamelni-vaflji-000000000000107088');
  assert.ok(!v.image.includes('{'));
  // "TO NI AKCIJA" (permanently low prices) are not offers.
  const lowered = hofer.parse(page('hofer-cat-d.json'));
  assert.equal(lowered.length, 1);
  assert.ok(!lowered.some((x) => x.name === 'Toast'));
});

test('Tuš: catalogue, "buy more" and Tuš klub pages', () => {
  const cat = tus.parse(page('tus-katalog.html'), null);
  assert.equal(cat.length, 36);
  cat.forEach(shape);
  const kinder = cat.find((x) => x.id === 'tus:8000500468685');
  assert.equal(kinder.name, 'Adventni koledar Kinder biscuits, Xmas, 218 g');
  assert.equal(kinder.price, 937);
  assert.equal(kinder.oldPrice, 1249);
  assert.equal(kinder.pct, 25);
  const more = tus.parse(page('tus-vec.html'), 'Kupi več, plačaj manj');
  assert.equal(more.length, 36);
  more.forEach(shape);
  const sugar = more.find((x) => x.name.startsWith('Beli kristalni sladkor'));
  assert.equal(sugar.price, 89);
  assert.equal(sugar.oldPrice, 159);
  assert.equal(sugar.note, 'Ob nakupu 2 ali več');
  const club = tus.parse(page('tus-klub50.html'), 'Tuš klub');
  assert.equal(club.length, 36);
  assert.ok(club.every((x) => x.note === 'Tuš klub'));
  assert.equal(tus.parse(page('tus-katalog-p40.html'), null).length, 0);
});

test('A page that changed layout gives no items, never made-up ones', () => {
  assert.deepEqual(tus.parse('<html><body>Vzdrževanje strani</body></html>'), []);
  assert.deepEqual(lidl.parse('{"items":[{"gridbox":{"data":{"fullTitle":"X"}}}]}'), []);
  assert.deepEqual(mercator.parse('{"products":[{"data":{"name":"X","normal_price":"0","discounts":[]}}]}'), []);
  assert.deepEqual(hofer.parse('{"data":[{"sku":"1","name":"X","price":{}}]}'), []);
  assert.throws(() => lidl.parse('<html>blocked</html>'));
});

// A pretend internet that serves the saved pages.
function fakeWeb(log = []) {
  return async (url) => {
    log.push(url);
    const u = new URL(url);
    if (u.host === 'www.lidl.si') return u.searchParams.get('offset') === '0' ? page('lidl-search.json') : '{"items":[]}';
    if (u.host === 'mercatoronline.si') return u.searchParams.get('offset') === '0' ? page('mercator-l100.json') : u.searchParams.get('offset') === '1' ? page('mercator-o1.json') : '{"products":[]}';
    if (u.host === 'api.hofer.si') return u.searchParams.get('offset') === '0' ? page('hofer-cat-a.json') : '{"data":[]}';
    if (u.host === 'www.tus.si') {
      if (u.pathname.includes('/page/2/') && u.pathname.includes('kataloga')) return page('tus-katalog-p2.html');
      if (u.pathname.includes('/page/')) return page('tus-katalog-p40.html');
      return page(u.pathname.includes('kataloga') ? 'tus-katalog.html' : u.pathname.includes('vec-je') ? 'tus-vec.html' : 'tus-klub50.html');
    }
    throw new Error(`unexpected ${url}`);
  };
}

test('Reading all shops: pages until the list ends, nothing twice', async () => {
  const urls = [];
  const lines = [];
  const { items, failed } = await collectAll(fakeWeb(urls), { delay: 0, log: (l) => lines.push(l) });
  assert.deepEqual(failed, []);
  assert.equal(new Set(items.map((x) => x.id)).size, items.length);
  for (const s of ['lidl', 'mercator', 'hofer', 'tus']) assert.ok(items.some((x) => x.store === s), s);
  // Mercator counts pages (0, 1, 2 …), the others count products.
  assert.ok(urls.some((u) => u.includes('mercatoronline') && u.includes('offset=1&')));
  assert.ok(urls.some((u) => u.includes('lidl') && u.includes('offset=100')));
  assert.ok(urls.some((u) => u.includes('hofer') && u.includes('offset=60')));
  // Tuš: two catalogue pages, then the empty third one ends the list.
  assert.ok(urls.includes('https://www.tus.si/aktualno/akcijska-ponudba/aktualno-iz-kataloga/page/3/'));
  assert.ok(!urls.includes('https://www.tus.si/aktualno/akcijska-ponudba/aktualno-iz-kataloga/page/4/'));
  assert.equal(urls.length, new Set(urls).size);
  assert.ok(lines.some((l) => /^Lidl: 374 on the shop's list/.test(l)));
});

test('A shop that is down does not stop the others', async () => {
  const web = fakeWeb();
  const lines = [];
  const { items, failed } = await collectAll(async (url) => {
    if (url.includes('hofer')) throw new Error('503 from api.hofer.si');
    if (url.includes('tus.si')) return '<html>new layout</html>';
    return web(url);
  }, { delay: 0, log: (l) => lines.push(l) });
  assert.deepEqual(failed, ['hofer', 'tus']);
  assert.ok(items.some((x) => x.store === 'lidl') && items.some((x) => x.store === 'mercator'));
  assert.ok(lines.some((l) => l.startsWith('hofer: FAILED: 503')));
  assert.ok(lines.some((l) => l.startsWith('tus: FAILED: no offers found')));
});

test('The same product twice keeps the lower price', () => {
  const a = { id: 'tus:1', price: 300, note: 'Tuš klub' };
  const b = { id: 'tus:1', price: 250, note: null };
  assert.deepEqual(dedupe([a, b]), [{ id: 'tus:1', price: 250, note: 'Tuš klub' }]);
  assert.deepEqual(dedupe([b, a]), [b]);
});
