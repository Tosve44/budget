// Sale alerts: what a person watches ("kafa barcaffe", "pelene") and the shops' current offers,
// which a daily job (sales/run.mjs) reads from Lidl, Mercator, Hofer and Tuš into Supabase.
//
// The matching rules are a copy of sales/match.js (used by the daily job and the web app), and
// both are checked against sales/fixtures/match-cases.json so they always agree:
// - Case, accents and punctuation are ignored: "Čokolada" = "cokolada".
// - Every typed word must be found at the start of a word of the item's name or brand.
// - Longer words also match without their last letter ("jajca" finds "jajce").
// - Bosnian, Croatian and Serbian words find the Slovenian word the shops use ("kafa" finds "kava").
// - Numbers and very short words must match a whole word ("5" is not "500 g").
import 'dart:async';
import 'dart:convert';
import 'dart:math';

import 'package:unorm_dart/unorm_dart.dart' as unorm;

import 'supabase.dart';

class SaleMatch {
  SaleMatch._();

  static final _marks = RegExp('[̀-ͯ]');
  static final _other = RegExp('[^a-z0-9]+');

  static String normalize(String? s) => unorm
      .nfd(s ?? '')
      .replaceAll(_marks, '')
      .replaceAll(RegExp('[đĐ]'), 'd')
      .toLowerCase()
      .replaceAll(_other, ' ')
      .trim();

  /// Word stems a person might type (left) and the Slovenian stems shops print (right).
  static const synonyms = <String, List<String>>{
    'kafa': ['kav'], 'kafe': ['kav'], 'kava': ['kav'],
    'mlijeko': ['mlek'], 'mleko': ['mlek'], 'mlijecn': ['mlecn'],
    'hljeb': ['kruh'], 'hleb': ['kruh'], 'hlijeb': ['kruh'],
    'jaja': ['jajc', 'jajca'], 'jaje': ['jajc', 'jajce'],
    'pelene': ['plenic'], 'pelena': ['plenic'],
    'piletin': ['piscan', 'pisc'], 'pilec': ['piscan'], 'pile': ['piscan', 'pisc'], 'pilic': ['piscan'],
    'svinjetin': ['svinjsk', 'svinj'], 'govedin': ['govej', 'govedin'], 'teletin': ['telecj', 'telet'],
    'ulje': ['olje'], 'secer': ['sladkor'], 'brasno': ['moka', 'moko'],
    'maslac': ['maslo'], 'puter': ['maslo'], 'pavlak': ['smetan'], 'vrhnj': ['smetan'],
    'pirinac': ['riz'], 'riza': ['riz'], 'tjestenin': ['testenin'], 'testenin': ['testenin'],
    'krompir': ['krompir'], 'krumpir': ['krompir'], 'luk': ['cebul'], 'paradajz': ['paradiznik'], 'rajcic': ['paradiznik'],
    'jabuk': ['jabolk'], 'kruska': ['hrusk'], 'kruske': ['hrusk'], 'grozd': ['grozdj'], 'limun': ['limon'],
    'sapun': ['milo'], 'deterdzent': ['detergent', 'pralni'], 'omeksivac': ['mehcalec'],
    'sampon': ['sampon'], 'pasta': ['pasta'], 'cetkic': ['scetk', 'zobn'],
    'toalet': ['toaletn'], 'salvet': ['servet', 'prtick'], 'maramic': ['robck', 'robc'],
    'sok': ['sok'], 'voda': ['voda', 'vod'], 'pivo': ['pivo', 'piv'], 'vino': ['vino', 'vin'],
    'sir': ['sir'], 'jogurt': ['jogurt'], 'cokolad': ['cokolad'], 'keks': ['keks', 'piskot'],
    'kobasic': ['klobas'], 'kobasica': ['klobas'], 'salam': ['salam'], 'sunka': ['sunk'], 'pecenica': ['hrenovk'],
    'riba': ['rib'], 'tuna': ['tun'], 'tunjevin': ['tun'],
  };

  static List<String> wordStems(String word) {
    final w = normalize(word).replaceAll(' ', '');
    if (w.isEmpty) return [];
    final stems = <String>{w};
    if (w.length >= 5 && RegExp(r'[aeiou]$').hasMatch(w)) stems.add(w.substring(0, w.length - 1));
    for (final e in synonyms.entries) {
      final typed = e.key;
      if (w == typed || (typed.length >= 4 && w.startsWith(typed)) || stems.contains(typed)) stems.addAll(e.value);
    }
    return stems.toList();
  }

  /// True when every word of [query] is found in the item's name or brand.
  static bool matches(String query, String name, [String? brand]) {
    final typed = normalize(query).split(' ').where((w) => w.isNotEmpty).toList();
    if (typed.isEmpty) return false;
    final words = normalize('$name ${brand ?? ''}').split(' ').where((w) => w.isNotEmpty).toList();
    return typed.every((t) {
      final stems = wordStems(t);
      if (RegExp(r'^\d+$').hasMatch(t) || t.length <= 2) {
        return words.contains(t) || stems.any((s) => s != t && words.any((w) => w.startsWith(s)));
      }
      return stems.any((s) => words.any((w) => w.startsWith(s)));
    });
  }

  static bool watchMatches(SaleWatch w, SaleItem it, {String? today}) {
    if (w.deleted) return false;
    if (w.stores.isNotEmpty && !w.stores.contains(it.store)) return false;
    if (w.maxPrice != null && it.price > w.maxPrice!) return false;
    if (today != null && it.validTo != null && it.validTo!.compareTo(today) < 0) return false;
    return matches(w.query, it.name, it.brand);
  }

  /// Best deals first: biggest discount, then cheapest, then by name.
  static int bestFirst(SaleItem a, SaleItem b) {
    final p = (b.pct ?? 0).compareTo(a.pct ?? 0);
    if (p != 0) return p;
    final c = a.price.compareTo(b.price);
    return c != 0 ? c : a.name.compareTo(b.name);
  }

  static List<SaleItem> find(SaleWatch w, List<SaleItem> items, {String? today}) =>
      items.where((it) => watchMatches(w, it, today: today)).toList()..sort(bestFirst);
}

const saleShops = ['lidl', 'mercator', 'hofer', 'tus'];
const saleShopNames = {'lidl': 'Lidl', 'mercator': 'Mercator', 'hofer': 'Hofer', 'tus': 'Tuš', 'spar': 'Spar'};

/// One offer from a shop (a row of sale_items). Prices in cents, dates as YYYY-MM-DD.
class SaleItem {
  final String id, store, name;
  final String? brand, validFrom, validTo, size, url, note;
  final int price;
  final int? oldPrice, pct;
  final String? seenAt;
  const SaleItem({
    required this.id,
    required this.store,
    required this.name,
    required this.price,
    this.brand,
    this.oldPrice,
    this.pct,
    this.validFrom,
    this.validTo,
    this.size,
    this.url,
    this.note,
    this.seenAt,
  });

  factory SaleItem.fromRow(Map<String, dynamic> r) => SaleItem(
    id: r['id'] as String,
    store: r['store'] as String,
    name: r['name'] as String,
    brand: r['brand'] as String?,
    price: (r['price'] as num).toInt(),
    oldPrice: (r['old_price'] as num?)?.toInt(),
    pct: (r['pct'] as num?)?.toInt(),
    validFrom: r['valid_from'] as String?,
    validTo: r['valid_to'] as String?,
    size: r['size'] as String?,
    url: r['url'] as String?,
    note: r['note'] as String?,
    seenAt: r['seen_at'] as String?,
  );

  String get shopName => saleShopNames[store] ?? store;
}

/// Something a person watches. Synced to the account (sale_watches), so the daily job can tell
/// them, and the web app shows the same list. Never deleted, only marked [deleted].
class SaleWatch {
  final String id;
  String query;
  List<String> stores;
  int? maxPrice;
  bool deleted;
  String createdAt, updatedAt;

  /// Changed on this phone and not yet in the account.
  bool dirty;

  SaleWatch({
    required this.id,
    required this.query,
    this.stores = const [],
    this.maxPrice,
    this.deleted = false,
    required this.createdAt,
    required this.updatedAt,
    this.dirty = false,
  });

  Map<String, dynamic> toJson() => {
    'id': id,
    'query': query,
    'stores': stores,
    'maxPrice': maxPrice,
    'deleted': deleted,
    'createdAt': createdAt,
    'updatedAt': updatedAt,
    if (dirty) 'dirty': true,
  };

  factory SaleWatch.fromJson(Map<String, dynamic> j) => SaleWatch(
    id: j['id'] as String,
    query: j['query'] as String,
    stores: [for (final s in (j['stores'] as List? ?? [])) s as String],
    maxPrice: (j['maxPrice'] as num?)?.toInt(),
    deleted: j['deleted'] == true,
    createdAt: j['createdAt'] as String,
    updatedAt: j['updatedAt'] as String,
    dirty: j['dirty'] == true,
  );

  factory SaleWatch.fromRow(Map<String, dynamic> r) => SaleWatch(
    id: r['id'] as String,
    query: r['query'] as String,
    stores: [for (final s in (r['stores'] as List? ?? [])) s as String],
    maxPrice: (r['max_price'] as num?)?.toInt(),
    deleted: r['deleted'] == true,
    createdAt: r['created_at'] as String,
    updatedAt: r['updated_at'] as String,
  );

  Map<String, dynamic> toRow(String userId) => {
    'id': id,
    'user_id': userId,
    'query': query,
    'stores': stores,
    'max_price': maxPrice,
    'deleted': deleted,
    'created_at': createdAt,
    'updated_at': updatedAt,
  };
}

/// The watch list (kept on this phone, and in the account when signed in) and the offers.
class SalesBook {
  /// Reads and writes the list on this phone (a JSON string).
  final String? Function() load;
  final void Function(String) save;

  /// The signed-in connection, or null when not signed in.
  final SupabaseClient? Function() cloud;
  final DateTime Function() now;
  final listeners = <void Function()>[];

  List<SaleWatch> all = [];
  List<SaleItem>? offers;
  DateTime? offersAt;
  String? offersError;
  DateTime? _errorAt;
  Future<void>? _loading;

  SalesBook({required this.load, required this.save, required this.cloud, DateTime Function()? now}) : now = now ?? DateTime.now {
    try {
      final raw = load();
      if (raw != null) all = [for (final j in jsonDecode(raw) as List) SaleWatch.fromJson(Map<String, dynamic>.from(j as Map))];
    } catch (_) {}
  }

  List<SaleWatch> get watches => all.where((w) => !w.deleted).toList()..sort((a, b) => b.createdAt.compareTo(a.createdAt));

  /// Today in Slovenia (offers end on a Slovenian date).
  String get today {
    final n = now().toUtc();
    // Central European time: +1, +2 from the last Sunday of March to the last Sunday of October.
    DateTime lastSunday(int y, int m) {
      var d = DateTime.utc(y, m + 1, 0);
      while (d.weekday != DateTime.sunday) {
        d = d.subtract(const Duration(days: 1));
      }
      return d.add(const Duration(hours: 1));
    }

    final summer = !n.isBefore(lastSunday(n.year, 3)) && n.isBefore(lastSunday(n.year, 10));
    final local = n.add(Duration(hours: summer ? 2 : 1));
    String two(int v) => v.toString().padLeft(2, '0');
    return '${local.year}-${two(local.month)}-${two(local.day)}';
  }

  String _stamp() => now().toUtc().toIso8601String();
  static final _rand = Random();
  static String _id() =>
      'w_${DateTime.now().millisecondsSinceEpoch.toRadixString(36)}${List.generate(6, (_) => _rand.nextInt(36).toRadixString(36)).join()}';

  void _changed() {
    save(jsonEncode([for (final w in all) w.toJson()]));
    for (final l in List.of(listeners)) {
      l();
    }
  }

  /// Adds a watch. Returns null when the text is empty, too long, or already watched.
  SaleWatch? add(String query, {List<String> stores = const []}) {
    final q = query.trim().replaceAll(RegExp(r'\s+'), ' ');
    if (q.isEmpty || q.length > 80) return null;
    if (watches.any((w) => SaleMatch.normalize(w.query) == SaleMatch.normalize(q))) return null;
    final t = _stamp();
    final w = SaleWatch(id: _id(), query: q, stores: List.of(stores), createdAt: t, updatedAt: t, dirty: true);
    all.add(w);
    _changed();
    unawaited(pushCloud().catchError((_) {}));
    return w;
  }

  void update(SaleWatch w, {String? query, List<String>? stores, int? maxPrice, bool clearMaxPrice = false}) {
    if (query != null && query.trim().isNotEmpty) w.query = query.trim().replaceAll(RegExp(r'\s+'), ' ');
    if (stores != null) w.stores = List.of(stores);
    if (clearMaxPrice) {
      w.maxPrice = null;
    } else if (maxPrice != null) {
      w.maxPrice = maxPrice;
    }
    w.updatedAt = _stamp();
    w.dirty = true;
    _changed();
    unawaited(pushCloud().catchError((_) {}));
  }

  void remove(SaleWatch w) {
    w.deleted = true;
    w.updatedAt = _stamp();
    w.dirty = true;
    _changed();
    unawaited(pushCloud().catchError((_) {}));
  }

  /// Sends changes made on this phone to the account.
  Future<void> pushCloud() async {
    final c = cloud();
    final uid = c?.userId;
    final dirty = all.where((w) => w.dirty).toList();
    if (c == null || uid == null || dirty.isEmpty) return;
    final sent = {for (final w in dirty) w.id: w.updatedAt};
    final ok = await c.upsert('sale_watches', [for (final w in dirty) w.toRow(uid)]);
    for (final w in dirty) {
      if (ok.contains(w.id) && sent[w.id] == w.updatedAt) w.dirty = false;
    }
    save(jsonEncode([for (final w in all) w.toJson()]));
  }

  /// Gets the account's list (changes from the web app or the other phone). Newest change wins.
  Future<void> pullCloud() async {
    final c = cloud();
    if (c == null || c.userId == null) return;
    final rows = await c.select('sale_watches');
    var changed = false;
    final ids = <String>{};
    for (final r in rows) {
      final theirs = SaleWatch.fromRow(r);
      ids.add(theirs.id);
      final i = all.indexWhere((w) => w.id == theirs.id);
      if (i < 0) {
        all.add(theirs);
        changed = true;
      } else if (!all[i].dirty && DateTime.parse(theirs.updatedAt).isAfter(DateTime.parse(all[i].updatedAt))) {
        all[i] = theirs;
        changed = true;
      }
    }
    // Watches added before signing in go to the account too.
    for (final w in all) {
      if (!ids.contains(w.id)) w.dirty = true;
    }
    if (changed) {
      _changed();
    } else {
      save(jsonEncode([for (final w in all) w.toJson()]));
    }
    await pushCloud();
  }

  /// Reads the offers (public, no sign-in needed). Kept for 30 minutes; after a failure it
  /// waits a minute before trying again on its own.
  Future<void> loadOffers(SupabaseClient? client, {bool force = false}) {
    if (client == null) {
      if (offers == null) offersError = 'Offers can’t be loaded: this app is not connected to the server.';
      return Future.value();
    }
    final n = now();
    if (!force && offers != null && offersAt != null && n.difference(offersAt!) < const Duration(minutes: 30)) return Future.value();
    if (!force && offersError != null && _errorAt != null && n.difference(_errorAt!) < const Duration(minutes: 1)) return Future.value();
    return _loading ??= () async {
      try {
        final rows = <Map<String, dynamic>>[];
        for (var from = 0; from < 20000; from += 1000) {
          final r = await client.request(
            'GET',
            'rest/v1/sale_items',
            query: [
              ('select', 'id,store,name,brand,price,old_price,pct,valid_from,valid_to,size,url,note,seen_at'),
              ('order', 'id'),
              ('limit', '1000'),
              ('offset', '$from'),
            ],
            auth: client.session != null,
          );
          final page = jsonDecode(utf8.decode(r.bodyBytes));
          if (page is! List) throw SupabaseError.badResponse;
          rows.addAll(page.map((e) => Map<String, dynamic>.from(e as Map)));
          if (page.length < 1000) break;
        }
        final day = today;
        offers = [
          for (final r in rows)
            if (r['valid_to'] == null || (r['valid_to'] as String).compareTo(day) >= 0) SaleItem.fromRow(r),
        ];
        offersAt = now();
        offersError = null;
      } catch (e) {
        offersError = e is SupabaseError ? e.friendly : 'Could not load the offers. Check the internet connection.';
        _errorAt = now();
      } finally {
        _loading = null;
        for (final l in List.of(listeners)) {
          l();
        }
      }
    }();
  }

  /// Puts offers in place without the server (tests, screenshots).
  void showOffers(List<SaleItem> items) {
    offers = items;
    offersAt = now();
    offersError = null;
    for (final l in List.of(listeners)) {
      l();
    }
  }

  /// When the offers were last read from the shops.
  String? get updatedAt {
    String? m;
    for (final o in offers ?? const <SaleItem>[]) {
      if (o.seenAt != null && (m == null || o.seenAt!.compareTo(m) > 0)) m = o.seenAt;
    }
    return m;
  }

  List<SaleItem> matchesFor(SaleWatch w) => SaleMatch.find(w, offers ?? const [], today: today);

  /// Offers whose name or brand matches the search, best deals first.
  List<SaleItem> search(String q, {String? shop}) {
    final list = offers ?? const <SaleItem>[];
    final day = today;
    return list
        .where((it) => (shop == null || it.store == shop) && (it.validTo == null || it.validTo!.compareTo(day) >= 0))
        .where((it) => q.trim().isEmpty || SaleMatch.matches(q, it.name, it.brand))
        .toList()
      ..sort(SaleMatch.bestFirst);
  }
}
