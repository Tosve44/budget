// Sale alerts on the phone: the same matching as the daily job and the web app (shared cases in
// sales/fixtures/match-cases.json), the watch list kept on the phone, and (with a test server,
// SUPABASE_TEST_URL=http://localhost:54321) syncing the list and reading the offers.
import 'dart:convert';
import 'dart:io';

import 'package:budget/app_model.dart';
import 'package:budget/core/sales.dart';
import 'package:budget/core/store.dart';
import 'package:budget/core/supabase.dart';
import 'package:budget/core/sync.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;

final baseUrl = Platform.environment['SUPABASE_TEST_URL'];

SalesBook book(MemoryPrefs prefs, {SupabaseClient? Function()? cloud, DateTime Function()? now}) => SalesBook(
  load: () => prefs.get('w'),
  save: (v) => prefs.set('w', v),
  cloud: cloud ?? () => null,
  now: now,
);

void main() {
  group('matching (same cases as the web app and the daily job)', () {
    final file = File('../sales/fixtures/match-cases.json');
    final cases = (jsonDecode(file.readAsStringSync()) as Map)['cases'] as List;
    test('there are cases', () => expect(cases.length, greaterThan(30)));
    for (final c in cases) {
      final m = c as Map;
      test('"${m['query']}" ${m['match'] == true ? 'finds' : 'does not find'} "${m['name']}"', () {
        expect(SaleMatch.matches(m['query'] as String, m['name'] as String, m['brand'] as String?), m['match']);
      });
    }
    test('normalize drops accents, đ and punctuation', () {
      expect(SaleMatch.normalize('Čokolada, Đuveč 3,5%!'), 'cokolada duvec 3 5');
    });
  });

  group('watches', () {
    const items = [
      SaleItem(id: 'mercator:1', store: 'mercator', name: 'Mleta kava Classic, Barcaffe, 1 kg', brand: 'BARCAFFE', price: 1899, pct: 21, validTo: '2026-12-08'),
      SaleItem(id: 'lidl:2', store: 'lidl', name: 'Kava v zrnu', price: 699, pct: 30, validTo: '2026-11-30'),
      SaleItem(id: 'tus:3', store: 'tus', name: 'Kava Franck', price: 449, validTo: '2026-11-27'),
    ];
    test('shops, highest price and ended offers are respected; best deal first', () {
      final now = DateTime.utc(2026, 11, 28, 9);
      final w = SaleWatch(id: 'a', query: 'kafa', createdAt: '', updatedAt: '');
      expect(SaleMatch.find(w, items, today: '2026-11-28').map((i) => i.id), ['lidl:2', 'mercator:1']);
      w.stores = ['mercator'];
      expect(SaleMatch.find(w, items, today: '2026-11-28').map((i) => i.id), ['mercator:1']);
      w
        ..stores = []
        ..maxPrice = 1000;
      expect(SaleMatch.find(w, items, today: '2026-11-28').map((i) => i.id), ['lidl:2']);
      expect(now.isUtc, isTrue);
    });

    test('kept on the phone; a deleted watch is kept as deleted, a duplicate is refused', () {
      final prefs = MemoryPrefs();
      final b = book(prefs);
      final w = b.add('  kafa   barcaffe ')!;
      expect(w.query, 'kafa barcaffe');
      expect(b.add('Kafa Barcaffe'), isNull);
      expect(b.add(''), isNull);
      expect(b.add('x' * 81), isNull);
      b.update(w, stores: ['lidl'], maxPrice: 500);
      final again = book(prefs);
      expect(again.watches.single.stores, ['lidl']);
      expect(again.watches.single.maxPrice, 500);
      expect(again.watches.single.dirty, isTrue);
      again.remove(again.watches.single);
      final third = book(prefs);
      expect(third.watches, isEmpty);
      expect(third.all.single.deleted, isTrue);
    });

    test('"today" is the Slovenian date (winter and summer time)', () {
      expect(book(MemoryPrefs(), now: () => DateTime.utc(2026, 11, 28, 23, 30)).today, '2026-11-29');
      expect(book(MemoryPrefs(), now: () => DateTime.utc(2026, 11, 28, 22, 30)).today, '2026-11-28');
      expect(book(MemoryPrefs(), now: () => DateTime.utc(2026, 7, 1, 22, 30)).today, '2026-07-02');
      expect(book(MemoryPrefs(), now: () => DateTime.utc(2026, 7, 1, 21, 30)).today, '2026-07-01');
    });

    test('search finds Slovenian names for Bosnian words', () {
      final b = book(MemoryPrefs(), now: () => DateTime.utc(2026, 11, 28, 9))..showOffers(items);
      expect(b.search('kafa').map((i) => i.id), ['lidl:2', 'mercator:1']);
      expect(b.search('', shop: 'tus'), isEmpty, reason: 'its offer ended');
    });
  });

  group('with the test server', () {
    final skip = baseUrl == null ? 'Set SUPABASE_TEST_URL to run against a test server.' : null;
    late String anon, service;
    setUpAll(() async {
      if (baseUrl == null) return;
      anon = (jsonDecode((await http.get(Uri.parse('$baseUrl/__test/anon-key'))).body) as Map)['key'] as String;
      service = (jsonDecode((await http.get(Uri.parse('$baseUrl/__test/service-key'))).body) as Map)['key'] as String;
    });

    test('the watch list follows the account; offers can be read without signing in', () async {
      final run = DateTime.now().microsecondsSinceEpoch.toRadixString(36);
      // An offer as the daily job saves it.
      final res = await http.post(
        Uri.parse('$baseUrl/rest/v1/sale_items?on_conflict=id'),
        headers: {'apikey': service, 'authorization': 'Bearer $service', 'content-type': 'application/json', 'prefer': 'resolution=merge-duplicates'},
        body: jsonEncode([
          {'id': 'lidl:flutter-$run', 'store': 'lidl', 'name': 'Mleta kava Flutter $run', 'price': 499, 'old_price': 699, 'pct': 29, 'valid_to': '2099-01-01'},
        ]),
      );
      expect(res.statusCode, inInclusiveRange(200, 204), reason: res.body);

      // Not signed in: offers still load.
      final guest = SupabaseClient(url: Uri.parse(baseUrl!), anonKey: anon);
      final g = book(MemoryPrefs());
      await g.loadOffers(guest);
      expect(g.offersError, isNull);
      expect(g.offers!.any((o) => o.id == 'lidl:flutter-$run'), isTrue);

      // Two phones of the same person (signed in on both). A watch added before signing in goes up too.
      final client1 = SupabaseClient(url: Uri.parse(baseUrl!), anonKey: anon);
      final sync1 = SyncEngine(store: BudgetStore(storage: MemoryStorage()), client: client1, saveMeta: (_) {});
      final p1 = MemoryPrefs();
      final b1 = book(p1, cloud: () => sync1.isConnected ? client1 : null);
      final early = b1.add('kafa $run')!;
      expect(await sync1.signUp('sales-$run@example.test', 'secret123'), isTrue);
      await sync1.createHousehold('Tosve');
      await b1.pullCloud();
      expect(b1.all.single.dirty, isFalse, reason: 'sent to the account');

      final client2 = SupabaseClient(url: Uri.parse(baseUrl!), anonKey: anon);
      final sync2 = SyncEngine(store: BudgetStore(storage: MemoryStorage()), client: client2, saveMeta: (_) {});
      await sync2.signIn('sales-$run@example.test', 'secret123');
      final b2 = book(MemoryPrefs(), cloud: () => client2);
      await b2.pullCloud();
      expect(b2.watches.map((w) => w.query), ['kafa $run']);

      // A change on the second phone reaches the first; newest change wins.
      await Future<void>.delayed(const Duration(milliseconds: 20));
      b2.update(b2.watches.single, stores: ['lidl'], maxPrice: 600);
      await b2.pushCloud();
      await b1.pullCloud();
      expect(b1.watches.single.stores, ['lidl']);
      expect(b1.watches.single.maxPrice, 600);
      await b1.loadOffers(client1, force: true);
      expect(b1.matchesFor(b1.watches.single).map((i) => i.id), ['lidl:flutter-$run']);

      // Stopping on one phone stops it on the other.
      await Future<void>.delayed(const Duration(milliseconds: 20));
      b1.remove(b1.watches.single);
      await b1.pushCloud();
      await b2.pullCloud();
      expect(b2.watches, isEmpty);
      expect(b1.all.singleWhere((w) => w.id == early.id).deleted, isTrue);

      // Another person sees none of it.
      final other = SupabaseClient(url: Uri.parse(baseUrl!), anonKey: anon);
      await other.signUp('sales-other-$run@example.test', 'secret123');
      final o = book(MemoryPrefs(), cloud: () => other);
      await o.pullCloud();
      expect(o.all, isEmpty);
    }, skip: skip);
  });
}
