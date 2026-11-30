import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { matches, watchMatches, findMatches, normalize, wordStems } from '../match.js';
import { planAlerts, offerLine, currentOffers } from '../notify.mjs';

const cases = JSON.parse(readFileSync(new URL('../fixtures/match-cases.json', import.meta.url))).cases;

test('every case in match-cases.json (shared with the phone app)', () => {
  const wrong = cases.filter((c) => matches(c.query, c) !== c.match).map((c) => `"${c.query}" vs "${c.name}": expected ${c.match}`);
  assert.deepEqual(wrong, []);
});

test('normalize drops accents, case and punctuation', () => {
  assert.equal(normalize('Čokolada, ŠEĆER & Đuveč!'), 'cokolada secer duvec');
  assert.equal(normalize(null), '');
  assert.deepEqual(wordStems(''), []);
  assert.ok(wordStems('kafa').includes('kav'));
  assert.ok(wordStems('jajca').includes('jajc'));
});

const item = (over) => ({ id: 'x:1', store: 'mercator', name: 'Mleta kava Classic, Barcaffe, 1 kg', brand: 'BARCAFFE', price: 1899, oldPrice: 2399, pct: 21, validFrom: '2026-11-28', validTo: '2026-12-08', ...over });

test('a watch can be limited to some shops and a top price', () => {
  assert.ok(watchMatches({ query: 'kafa', stores: [] }, item()));
  assert.ok(watchMatches({ query: 'kafa', stores: ['mercator', 'lidl'] }, item()));
  assert.ok(!watchMatches({ query: 'kafa', stores: ['lidl'] }, item()));
  assert.ok(watchMatches({ query: 'kafa', maxPrice: 1899 }, item()));
  assert.ok(!watchMatches({ query: 'kafa', maxPrice: 1500 }, item()));
  // Ended offers don't count.
  assert.ok(watchMatches({ query: 'kafa' }, item(), '2026-12-08'));
  assert.ok(!watchMatches({ query: 'kafa' }, item(), '2026-12-09'));
  assert.ok(!watchMatches(null, item()) && !watchMatches({ query: 'kafa' }, null));
});

test('findMatches puts the biggest discount first', () => {
  const items = [item({ id: 'a', pct: 10 }), item({ id: 'b', pct: 40 }), item({ id: 'c', name: 'Banane', brand: null })];
  const [r] = findMatches([{ id: 'w', query: 'kava' }], items);
  assert.deepEqual(r.items.map((x) => x.id), ['b', 'a']);
});

test('the notification text', () => {
  assert.equal(offerLine(item()), 'Mleta kava Classic, Barcaffe, 1 kg €18.99 (−21%) at Mercator, until 8 Dec');
  assert.equal(offerLine(item({ store: 'lidl', name: 'Topljeni sir', brand: 'MILBONA', pct: 50, price: 99, validTo: '2026-11-28' })),
    'MILBONA Topljeni sir €0.99 (−50%) at Lidl, until 28 Nov');
  assert.equal(offerLine(item({ store: 'hofer', pct: null, validTo: null, validFrom: '2026-12-03' })),
    'Mleta kava Classic, Barcaffe, 1 kg €18.99 at Hofer, from 3 Dec');
  assert.equal(offerLine(item({ store: 'tus', pct: null, validTo: null, validFrom: null })), 'Mleta kava Classic, Barcaffe, 1 kg €18.99 at Tuš');
});

test('offers that ended or start more than a week from now are not announced', () => {
  const items = [item({ id: 'old', validTo: '2026-11-27' }), item({ id: 'now' }), item({ id: 'soon', validFrom: '2026-12-05', validTo: null }),
    item({ id: 'later', validFrom: '2026-12-06', validTo: '2026-12-12' }), item({ id: 'open', validFrom: null, validTo: null })];
  assert.deepEqual(currentOffers(items, '2026-11-28').map((x) => x.id), ['now', 'soon', 'open']);
});

test('planAlerts: one notification per person, only new offers, nothing for deleted watches', () => {
  const items = [
    item({ id: 'mercator:kava' }),
    item({ id: 'lidl:kava', store: 'lidl', name: 'Kava mleta', brand: 'BELLAROM', price: 399, pct: 30 }),
    item({ id: 'lidl:banane', store: 'lidl', name: 'Bio banane', brand: null, price: 129, pct: 35 }),
  ];
  const watches = [
    { id: 'w1', user_id: 'tosve', query: 'kafa', stores: [] },
    { id: 'w2', user_id: 'tosve', query: 'kava', stores: ['lidl'] }, // same Lidl coffee: told once
    { id: 'w3', user_id: 'milica', query: 'banane', stores: [] },
    { id: 'w4', user_id: 'milica', query: 'kava', stores: [], deleted: true },
    { id: 'w5', user_id: 'milica', query: '  ', stores: [] },
  ];
  const plans = planAlerts({ items, watches, sent: new Set(['tosve|mercator:kava']), today: '2026-11-28' });
  assert.equal(plans.length, 2);
  const t = plans.find((p) => p.userId === 'tosve');
  assert.deepEqual(t.itemIds, ['lidl:kava']);
  assert.equal(t.title, 'On sale: kafa');
  assert.equal(t.body, 'BELLAROM Kava mleta €3.99 (−30%) at Lidl, until 8 Dec');
  const m = plans.find((p) => p.userId === 'milica');
  assert.deepEqual(m.itemIds, ['lidl:banane']);

  const many = Array.from({ length: 5 }, (_, i) => item({ id: `m:${i}`, pct: 10 + i }));
  const [p] = planAlerts({ items: many, watches: [watches[0]], sent: new Set(), today: '2026-11-28' });
  assert.equal(p.title, '5 things you watch are on sale');
  assert.equal(p.body.split('\n').length, 4);
  assert.match(p.body, /−14%[\s\S]*and 2 more$/);
  assert.deepEqual(planAlerts({ items: [], watches, sent: new Set(), today: '2026-11-28' }), []);
});

test('planAlerts: shopping-list items are told first and the title says it is the shopping list', () => {
  const items = [
    item({ id: 'lidl:kava', store: 'lidl', name: 'Kava mleta', brand: 'BELLAROM', price: 399, pct: 30 }),
    item({ id: 'lidl:banane', store: 'lidl', name: 'Bio banane', brand: null, price: 129, pct: 10 }),
  ];
  const only = planAlerts({ items, watches: [{ id: 'list:a', user_id: 't', query: 'banane', list: true }], sent: new Set(), today: '2026-11-30' });
  assert.equal(only[0].title, 'On your shopping list, on sale: banane');
  const two = planAlerts({ items, watches: [{ id: 'list:a', user_id: 't', query: 'banane', list: true }, { id: 'list:b', user_id: 't', query: 'kafa', list: true }], sent: new Set(), today: '2026-11-30' });
  assert.equal(two[0].title, '2 things on your shopping list are on sale');
  const mixed = planAlerts({ items, watches: [{ id: 'w', user_id: 't', query: 'kafa' }, { id: 'list:a', user_id: 't', query: 'banane', list: true }], sent: new Set(), today: '2026-11-30' });
  assert.equal(mixed[0].title, '2 things you watch are on sale');
  assert.match(mixed[0].body.split('\n')[0], /banane/i, 'the shopping-list item comes first even with a smaller discount');
  // The same offer from a watch and the list is told once.
  const both = planAlerts({ items, watches: [{ id: 'w', user_id: 't', query: 'banane' }, { id: 'list:a', user_id: 't', query: 'banane', list: true }], sent: new Set(), today: '2026-11-30' });
  assert.deepEqual(both[0].itemIds, ['lidl:banane']);
  assert.match(both[0].title, /shopping list/);
});
