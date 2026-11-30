// The shopping list on the phone: kept on the phone, checked against the offers, and (with a
// test server, SUPABASE_TEST_URL=http://localhost:54321) synced with the person's other devices,
// private from everyone else.
import 'dart:convert';
import 'dart:io';

import 'package:budget/app_model.dart';
import 'package:budget/core/sales.dart';
import 'package:budget/core/shopping.dart';
import 'package:budget/core/store.dart';
import 'package:budget/core/supabase.dart';
import 'package:budget/core/sync.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;

final baseUrl = Platform.environment['SUPABASE_TEST_URL'];

ShoppingList list(MemoryPrefs prefs, {SupabaseClient? Function()? cloud, DateTime Function()? now}) {
  final sales = SalesBook(load: () => null, save: (_) {}, cloud: cloud ?? () => null, now: now);
  return ShoppingList(load: () => prefs.get('l'), save: (v) => prefs.set('l', v), sales: sales);
}

const offers = [
  SaleItem(id: 'lidl:ban', store: 'lidl', name: 'Bio banane', price: 129, pct: 35, validTo: '2026-12-01'),
  SaleItem(id: 'mercator:kava', store: 'mercator', name: 'Mleta kava Classic, Barcaffe, 1 kg', brand: 'BARCAFFE', price: 1899, pct: 21, validTo: '2026-12-08'),
  SaleItem(id: 'lidl:kava', store: 'lidl', name: 'Kava v zrnu', price: 699, pct: 30, validTo: '2026-11-29'),
];

void main() {
  group('on the phone', () {
    test('add, same item twice, empty and too long text', () {
      final l = list(MemoryPrefs());
      final a = l.add('  mlijeko   3,5% ')!;
      expect(a.name, 'mlijeko 3,5%');
      expect(identical(l.add('MLIJEKO 3,5%'), a), isTrue);
      expect(l.add('   '), isNull);
      expect(l.add('?!'), isNull, reason: 'only punctuation');
      expect(l.add('x' * 81), isNull);
      expect(l.items.length, 1);
      expect(a.dirty, isTrue);
    });

    test('bought items move down; adding one again puts it back; clear removes only bought ones', () {
      final l = list(MemoryPrefs());
      final a = l.add('kafa')!, b = l.add('sol')!;
      l.toggle(a);
      expect(l.items.map((i) => i.name), ['sol']);
      expect(l.bought.map((i) => i.name), ['kafa']);
      l.add('Kafa');
      expect(l.bought, isEmpty);
      l.toggle(b);
      l.clearBought();
      expect(l.items.map((i) => i.name), ['kafa']);
      expect(l.all.firstWhere((i) => i.name == 'sol').deleted, isTrue);
      // A removed item can be added again (as a new item).
      expect(l.add('sol')!.id, isNot(b.id));
    });

    test('kept on the phone across restarts', () {
      final prefs = MemoryPrefs();
      final l = list(prefs);
      l.add('banane');
      l.toggle(l.add('kafa')!);
      final again = list(prefs);
      expect(again.items.map((i) => i.name), ['banane']);
      expect(again.bought.map((i) => i.name), ['kafa']);
      expect(again.all.every((i) => i.dirty), isTrue);
    });

    test('a change is never stamped earlier than the last one, even if the clock went back', () {
      var now = DateTime.utc(2026, 11, 30, 12);
      final l = list(MemoryPrefs(), now: () => now);
      final a = l.add('banane')!;
      final first = a.updatedAt;
      now = DateTime.utc(2026, 11, 30, 11); // the phone's clock was set back an hour
      l.toggle(a);
      expect(DateTime.parse(a.updatedAt).isAfter(DateTime.parse(first)), isTrue);
    });

    test('offers for an item: Bosnian words, best deal first, ended offers left out', () {
      final l = list(MemoryPrefs(), now: () => DateTime.utc(2026, 11, 30, 9));
      l.sales.showOffers(offers);
      final kafa = l.add('kafa')!;
      expect(l.offersFor(kafa).map((o) => o.id), ['mercator:kava'], reason: 'the Lidl coffee ended on 29 Nov');
      expect(l.offersFor(l.add('banane')!).single.id, 'lidl:ban');
      expect(l.offersFor(l.add('sol')!), isEmpty);
      final empty = list(MemoryPrefs());
      expect(empty.offersFor(empty.add('kafa')!), isEmpty, reason: 'offers not loaded yet');
    });

    test('a broken saved list does not stop the app', () {
      final prefs = MemoryPrefs()..set('l', '{not json');
      expect(list(prefs).all, isEmpty);
    });
  });

  group('with the test server', () {
    final skip = baseUrl == null ? 'Set SUPABASE_TEST_URL to run against a test server.' : null;
    late String anon;
    setUpAll(() async {
      if (baseUrl == null) return;
      anon = (jsonDecode((await http.get(Uri.parse('$baseUrl/__test/anon-key'))).body) as Map)['key'] as String;
    });

    test('the list follows the person to their other device and stays private', () async {
      final run = DateTime.now().microsecondsSinceEpoch.toRadixString(36);
      final c1 = SupabaseClient(url: Uri.parse(baseUrl!), anonKey: anon);
      final s1 = SyncEngine(store: BudgetStore(storage: MemoryStorage()), client: c1, saveMeta: (_) {});
      final l1 = list(MemoryPrefs(), cloud: () => s1.isConnected ? c1 : null);
      // Added before signing in: goes up after.
      l1.add('banane');
      expect(await s1.signUp('shop-$run@example.test', 'secret123'), isTrue);
      await s1.createHousehold('Tosve');
      await l1.pullCloud();
      expect(l1.all.every((i) => !i.dirty), isTrue, reason: 'all in the account');

      final c2 = SupabaseClient(url: Uri.parse(baseUrl!), anonKey: anon);
      final s2 = SyncEngine(store: BudgetStore(storage: MemoryStorage()), client: c2, saveMeta: (_) {});
      await s2.signIn('shop-$run@example.test', 'secret123');
      final l2 = list(MemoryPrefs(), cloud: () => c2);
      await l2.pullCloud();
      expect(l2.items.map((i) => i.name), ['banane']);

      // Changes go both ways; newest wins.
      await Future<void>.delayed(const Duration(milliseconds: 20));
      l2.add('kafa');
      l2.toggle(l2.items.first);
      await l2.pushCloud();
      await l1.pullCloud();
      expect(l1.items.map((i) => i.name), ['kafa']);
      expect(l1.bought.map((i) => i.name), ['banane']);
      await Future<void>.delayed(const Duration(milliseconds: 20));
      l1.clearBought();
      await l1.pushCloud();
      await l2.pullCloud();
      expect(l2.bought, isEmpty);
      expect(l2.all.firstWhere((i) => i.name == 'banane').deleted, isTrue);

      // An offline device's older change does not undo a newer one.
      final stale = l2.all.firstWhere((i) => i.name == 'kafa');
      final old = ShoppingItem(id: stale.id, name: 'kafa', done: true, createdAt: stale.createdAt, updatedAt: '2020-01-01T00:00:00.000Z');
      await c2.upsert('shopping_items', [old.toRow(c2.userId!)]);
      await l1.pullCloud();
      expect(l1.items.map((i) => i.name), ['kafa'], reason: 'still to buy');

      // Someone else sees nothing, and cannot write into this person's list.
      final other = SupabaseClient(url: Uri.parse(baseUrl!), anonKey: anon);
      await other.signUp('shop-other-$run@example.test', 'secret123');
      final lo = list(MemoryPrefs(), cloud: () => other);
      await lo.pullCloud();
      expect(lo.all, isEmpty);
      Object? error;
      try {
        await other.upsert('shopping_items', [
          {'id': 'x_$run', 'user_id': c1.userId, 'name': 'hacked'},
        ]);
      } catch (e) {
        error = e;
      }
      expect(error, isNotNull);
    }, skip: skip);
  });
}
