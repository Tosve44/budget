// Shopping list: each person's own, kept on this phone and, when signed in, in the account
// (Supabase table shopping_items), so the person's other devices (and the web app) show the same
// list and the morning sales job tells them when something on it is on sale. When an item is
// added, the shops' current offers are checked right away (SalesBook). Items are never deleted,
// only marked deleted, so the other devices learn about it. Same rules as the web app's
// ShoppingList in sales-ui.js.
import 'dart:async';
import 'dart:convert';
import 'dart:math';

import 'sales.dart';
import 'supabase.dart';

class ShoppingItem {
  final String id;
  String name;
  String? qty;
  bool done, deleted;
  String createdAt, updatedAt;

  /// Changed on this phone and not yet in the account.
  bool dirty;

  ShoppingItem({
    required this.id,
    required this.name,
    this.qty,
    this.done = false,
    this.deleted = false,
    required this.createdAt,
    required this.updatedAt,
    this.dirty = false,
  });

  Map<String, dynamic> toJson() => {
    'id': id,
    'name': name,
    'qty': qty,
    'done': done,
    'deleted': deleted,
    'createdAt': createdAt,
    'updatedAt': updatedAt,
    if (dirty) 'dirty': true,
  };

  factory ShoppingItem.fromJson(Map<String, dynamic> j) => ShoppingItem(
    id: j['id'] as String,
    name: j['name'] as String,
    qty: j['qty'] as String?,
    done: j['done'] == true,
    deleted: j['deleted'] == true,
    createdAt: j['createdAt'] as String,
    updatedAt: j['updatedAt'] as String,
    dirty: j['dirty'] == true,
  );

  factory ShoppingItem.fromRow(Map<String, dynamic> r) => ShoppingItem(
    id: r['id'] as String,
    name: r['name'] as String,
    qty: r['qty'] as String?,
    done: r['done'] == true,
    deleted: r['deleted'] == true,
    createdAt: r['created_at'] as String,
    updatedAt: r['updated_at'] as String,
  );

  Map<String, dynamic> toRow(String userId) => {
    'id': id,
    'user_id': userId,
    'name': name,
    'qty': qty,
    'done': done,
    'deleted': deleted,
    'created_at': createdAt,
    'updated_at': updatedAt,
  };
}

class ShoppingList {
  final String? Function() load;
  final void Function(String) save;

  /// The offers, the signed-in connection and the clock.
  final SalesBook sales;
  final listeners = <void Function()>[];
  List<ShoppingItem> all = [];

  ShoppingList({required this.load, required this.save, required this.sales}) {
    try {
      final raw = load();
      if (raw != null) all = [for (final j in jsonDecode(raw) as List) ShoppingItem.fromJson(Map<String, dynamic>.from(j as Map))];
    } catch (_) {}
  }

  /// Still to buy, in the order they were added.
  List<ShoppingItem> get items => all.where((i) => !i.deleted && !i.done).toList()..sort((a, b) => a.createdAt.compareTo(b.createdAt));

  /// Bought, the latest first.
  List<ShoppingItem> get bought => all.where((i) => !i.deleted && i.done).toList()..sort((a, b) => b.updatedAt.compareTo(a.updatedAt));

  static final _rand = Random();
  static String _id() =>
      's_${DateTime.now().millisecondsSinceEpoch.toRadixString(36)}${List.generate(8, (_) => _rand.nextInt(36).toRadixString(36)).join()}';

  /// Never earlier than [after], even if this phone's clock is behind.
  String _stamp([String? after]) {
    var t = sales.now().toUtc();
    if (after != null) {
      final prev = DateTime.tryParse(after);
      if (prev != null && !t.isAfter(prev)) t = prev.toUtc().add(const Duration(milliseconds: 1));
    }
    return t.toIso8601String();
  }

  void _write() => save(jsonEncode([for (final i in all) i.toJson()]));

  void _changed() {
    _write();
    for (final l in List.of(listeners)) {
      l();
    }
    unawaited(pushCloud().catchError((_) {}));
  }

  static String _clean(String s) => s.trim().replaceAll(RegExp(r'\s+'), ' ');

  /// Adds an item; the same thing twice is one item (a bought one goes back on the list).
  /// Returns null when the text is empty or too long.
  ShoppingItem? add(String name) {
    final n = _clean(name);
    if (SaleMatch.normalize(n).isEmpty || n.length > 80) return null;
    for (final i in all) {
      if (!i.deleted && SaleMatch.normalize(i.name) == SaleMatch.normalize(n)) {
        if (i.done) {
          i
            ..done = false
            ..updatedAt = _stamp(i.updatedAt)
            ..dirty = true;
          _changed();
        }
        return i;
      }
    }
    final t = _stamp();
    final it = ShoppingItem(id: _id(), name: n, createdAt: t, updatedAt: t, dirty: true);
    all.add(it);
    _changed();
    return it;
  }

  void _edit(ShoppingItem i, void Function() change) {
    change();
    i
      ..updatedAt = _stamp(i.updatedAt)
      ..dirty = true;
    _changed();
  }

  void toggle(ShoppingItem i) => _edit(i, () => i.done = !i.done);
  void remove(ShoppingItem i) => _edit(i, () => i.deleted = true);

  void clearBought() {
    final b = bought;
    if (b.isEmpty) return;
    for (final i in b) {
      i
        ..deleted = true
        ..updatedAt = _stamp(i.updatedAt)
        ..dirty = true;
    }
    _changed();
  }

  /// The current offers for an item, best deal first (empty until the offers are loaded).
  List<SaleItem> offersFor(ShoppingItem i) {
    final offers = sales.offers;
    if (offers == null) return const [];
    final day = sales.today;
    return offers.where((o) => (o.validTo == null || o.validTo!.compareTo(day) >= 0) && SaleMatch.matches(i.name, o.name, o.brand)).toList()
      ..sort(SaleMatch.bestFirst);
  }

  /// Sends changes made on this phone to the account.
  Future<void> pushCloud() async {
    final c = sales.cloud();
    final uid = c?.userId;
    final dirty = all.where((i) => i.dirty).toList();
    if (c == null || uid == null || dirty.isEmpty) return;
    final sent = {for (final i in dirty) i.id: i.updatedAt};
    final ok = await c.upsert('shopping_items', [for (final i in dirty) i.toRow(uid)]);
    for (final i in dirty) {
      if (ok.contains(i.id) && sent[i.id] == i.updatedAt) i.dirty = false;
    }
    _write();
  }

  /// Gets the account's list (changes from the person's other devices). Newest change wins.
  Future<void> pullCloud() async {
    final SupabaseClient? c = sales.cloud();
    if (c == null || c.userId == null) return;
    final rows = await c.select('shopping_items');
    var changed = false;
    final ids = <String>{};
    for (final r in rows) {
      final theirs = ShoppingItem.fromRow(r);
      ids.add(theirs.id);
      final k = all.indexWhere((i) => i.id == theirs.id);
      if (k < 0) {
        all.add(theirs);
        changed = true;
      } else if (!all[k].dirty && DateTime.parse(theirs.updatedAt).isAfter(DateTime.parse(all[k].updatedAt))) {
        all[k] = theirs;
        changed = true;
      }
    }
    // Items added before signing in go to the account too.
    for (final i in all) {
      if (!ids.contains(i.id)) i.dirty = true;
    }
    _write();
    if (changed) {
      for (final l in List.of(listeners)) {
        l();
      }
    }
    await pushCloud();
  }
}
