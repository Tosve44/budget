import 'package:flutter/material.dart';

import '../core/money.dart';
import '../core/sales.dart';
import '../core/shopping.dart';
import 'home.dart';
import 'widgets.dart';

/// Sale alerts: things you watch, which of them are on sale now, and a search of all offers.
/// The same list as the web app's Sales tab (synced through the account).
class SalesScreen extends StatefulWidget {
  const SalesScreen({super.key});
  @override
  State<SalesScreen> createState() => _SalesScreenState();
}

class _SalesScreenState extends State<SalesScreen> {
  final watchInput = TextEditingController();
  final listInput = TextEditingController();
  final listFocus = FocusNode();

  /// The list item whose offers are shown.
  String? openItem;
  final searchInput = TextEditingController();
  String search = '';
  String? shop;
  bool _started = false;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    if (!_started) {
      _started = true;
      final model = ModelScope.read(context);
      model.loadOffers();
      model.pullSales();
    }
  }

  @override
  void dispose() {
    watchInput.dispose();
    listInput.dispose();
    listFocus.dispose();
    searchInput.dispose();
    super.dispose();
  }

  String _euros(int cents) => Money.format(cents);

  String _line(SaleItem it) {
    final b = StringBuffer(_euros(it.price));
    if (it.pct != null && it.pct! > 0) b.write(' (−${it.pct}%)');
    b.write(' at ${it.shopName}');
    if (it.validTo != null) b.write(', until ${shortDay(it.validTo!)}');
    if (it.note != null && it.note!.isNotEmpty) b.write(' · ${it.note}');
    return b.toString();
  }

  void _say(String text) {
    final m = ScaffoldMessenger.of(context);
    m.hideCurrentSnackBar();
    m.showSnackBar(SnackBar(content: Text(text, key: const Key('listToast'))));
  }

  /// Adds to the shopping list and says right away whether it is on sale somewhere.
  Future<void> _addToList() async {
    final model = ModelScope.read(context);
    final it = model.shopping.add(listInput.text);
    if (it == null) {
      if (listInput.text.trim().isEmpty) _say('Type what to buy.');
      return;
    }
    listInput.clear();
    if (model.sales.offers == null) await model.loadOffers();
    if (!mounted) return;
    final offers = model.shopping.offersFor(it);
    if (offers.isNotEmpty) {
      final b = offers.first;
      _say('On sale: ${it.name} ${_euros(b.price)}${b.pct != null && b.pct! > 0 ? ' (−${b.pct}%)' : ''} at ${b.shopName}');
    } else {
      _say(model.sales.offers != null ? 'Added "${it.name}". Not on sale right now: you\'ll be told when it is.' : 'Added "${it.name}".');
    }
  }

  Widget _listRow(BuildContext context, ShoppingList list, ShoppingItem it) {
    final pal = Palette.of(context);
    final offers = it.done ? const <SaleItem>[] : list.offersFor(it);
    return Padding(
      key: Key('list.${it.name}'),
      padding: const EdgeInsets.symmetric(vertical: 2),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.center,
        children: [
          IconButton(
            key: Key('list.check.${it.name}'),
            tooltip: it.done ? 'Put back on the list: ${it.name}' : 'Bought: ${it.name}',
            icon: Icon(it.done ? Icons.check_circle : Icons.radio_button_unchecked, color: it.done ? Theme.of(context).colorScheme.primary : pal.muted),
            onPressed: () => list.toggle(it),
          ),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  it.name,
                  style: TextStyle(
                    fontWeight: FontWeight.w500,
                    decoration: it.done ? TextDecoration.lineThrough : null,
                    color: it.done ? pal.muted : null,
                  ),
                ),
                if (offers.isNotEmpty)
                  InkWell(
                    key: Key('list.sale.${it.name}'),
                    onTap: () => setState(() => openItem = openItem == it.id ? null : it.id),
                    child: Padding(
                      padding: const EdgeInsets.symmetric(vertical: 4),
                      child: Text(
                        'On sale: ${_euros(offers.first.price)}${offers.first.pct != null && offers.first.pct! > 0 ? ' (−${offers.first.pct}%)' : ''} at ${offers.first.shopName}'
                        '${offers.length > 1 ? ' · ${offers.length} offers' : ''}',
                        style: TextStyle(color: pal.income, fontWeight: FontWeight.w600, fontSize: 13),
                      ),
                    ),
                  ),
              ],
            ),
          ),
          IconButton(
            key: Key('list.del.${it.name}'),
            tooltip: 'Remove ${it.name}',
            icon: Icon(Icons.close, color: pal.muted),
            onPressed: () {
              list.remove(it);
              _say('Removed "${it.name}".');
            },
          ),
        ],
      ),
    );
  }

  void _add(SalesBook sales) {
    final q = watchInput.text;
    if (q.trim().isEmpty) return;
    final w = sales.add(q);
    if (w == null) {
      ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('You already watch that.')));
      return;
    }
    watchInput.clear();
    FocusScope.of(context).unfocus();
  }

  Future<void> _edit(SalesBook sales, SaleWatch w) async {
    final r = await showModalBottomSheet<_WatchEdit>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      showDragHandle: true,
      builder: (_) => _WatchSheet(watch: w),
    );
    if (r == null) return;
    if (r.delete) {
      sales.remove(w);
    } else {
      sales.update(w, query: r.query, stores: r.stores, maxPrice: r.maxPrice, clearMaxPrice: r.maxPrice == null);
    }
  }

  Widget _offer(BuildContext context, SaleItem it) {
    final muted = Palette.of(context).muted;
    return Padding(
      key: Key('offer.${it.id}'),
      padding: const EdgeInsets.symmetric(vertical: 6),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            [it.name, if (it.size != null && !it.name.contains(it.size!)) it.size].join(', '),
            style: const TextStyle(fontWeight: FontWeight.w500),
          ),
          Text.rich(
            TextSpan(
              children: [
                TextSpan(text: _line(it)),
                if (it.oldPrice != null && it.oldPrice! > it.price)
                  TextSpan(
                    text: '  ${_euros(it.oldPrice!)}',
                    style: TextStyle(decoration: TextDecoration.lineThrough, color: muted),
                  ),
              ],
            ),
            style: TextStyle(color: muted, fontSize: 13),
          ),
        ],
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final model = ModelScope.of(context);
    final sales = model.sales;
    final list = model.shopping;
    final watches = sales.watches;
    final offers = sales.offers;
    final signedIn = model.sync?.isConnected ?? false;
    final results = offers == null || (search.trim().isEmpty && shop == null) ? const <SaleItem>[] : sales.search(search, shop: shop);
    return Scaffold(
      appBar: AppBar(title: const Text('Shopping', style: TextStyle(fontWeight: FontWeight.w700))),
      body: RefreshIndicator(
        onRefresh: () => Future.wait([model.loadOffers(force: true), model.pullSales(force: true)]),
        child: ListView(
          key: const Key('salesList'),
          padding: const EdgeInsets.only(bottom: 24),
          children: [
            SectionCard(
              title: 'Shopping list',
              children: [
                Row(
                  children: [
                    Expanded(
                      child: TextField(
                        key: const Key('listInput'),
                        controller: listInput,
                        focusNode: listFocus,
                        maxLength: 80,
                        textInputAction: TextInputAction.done,
                        onSubmitted: (_) => _addToList(),
                        decoration: const InputDecoration(
                          hintText: 'e.g. mlijeko, kafa, banane',
                          counterText: '',
                          isDense: true,
                          border: OutlineInputBorder(),
                        ),
                      ),
                    ),
                    const SizedBox(width: 8),
                    FilledButton(key: const Key('listAdd'), onPressed: _addToList, child: const Text('Add')),
                  ],
                ),
                const SizedBox(height: 6),
                if (list.items.isEmpty)
                  const Muted('Nothing on the list. Add what you need: you\'ll see right away if a shop has it on sale.')
                else
                  for (final it in list.items) ...[
                    _listRow(context, list, it),
                    if (openItem == it.id)
                      Padding(
                        key: const Key('listOffers'),
                        padding: const EdgeInsets.only(left: 48, bottom: 6),
                        child: Column(children: [for (final o in list.offersFor(it).take(10)) _offer(context, o)]),
                      ),
                  ],
                if (list.bought.isNotEmpty) ...[
                  Padding(
                    padding: const EdgeInsets.only(top: 10),
                    child: Text('Bought (${list.bought.length})', style: Theme.of(context).textTheme.titleSmall),
                  ),
                  for (final it in list.bought.take(30)) _listRow(context, list, it),
                  Align(
                    alignment: Alignment.centerLeft,
                    child: TextButton(
                      key: const Key('listClear'),
                      onPressed: () {
                        list.clearBought();
                        _say('Cleared the bought items.');
                      },
                      child: const Text('Clear bought items'),
                    ),
                  ),
                ],
              ],
            ),
            SectionCard(
              title: 'Watch list',
              children: [
                Row(
                  children: [
                    Expanded(
                      child: TextField(
                        key: const Key('watchInput'),
                        controller: watchInput,
                        maxLength: 80,
                        textInputAction: TextInputAction.done,
                        onSubmitted: (_) => _add(sales),
                        decoration: const InputDecoration(
                          hintText: 'e.g. kafa barcaffe, pelene, sir',
                          counterText: '',
                          isDense: true,
                          border: OutlineInputBorder(),
                        ),
                      ),
                    ),
                    const SizedBox(width: 8),
                    FilledButton(key: const Key('watchAdd'), onPressed: () => _add(sales), child: const Text('Watch')),
                  ],
                ),
                const SizedBox(height: 8),
                if (watches.isEmpty)
                  const Muted('Add things you buy. When a shop has them on sale, they show up below.')
                else
                  for (final w in watches)
                    ListTile(
                      key: Key('watch.${w.id}'),
                      contentPadding: EdgeInsets.zero,
                      dense: true,
                      title: Text(w.query),
                      subtitle: Text(
                        [
                          w.stores.isEmpty ? 'All shops' : w.stores.map((s) => saleShopNames[s] ?? s).join(', '),
                          if (w.maxPrice != null) 'up to ${_euros(w.maxPrice!)}',
                          if (offers != null) '${sales.matchesFor(w).length} on sale',
                        ].join(' · '),
                      ),
                      trailing: const Icon(Icons.chevron_right),
                      onTap: () => _edit(sales, w),
                    ),
                if (!signedIn && watches.isNotEmpty)
                  const Padding(
                    padding: EdgeInsets.only(top: 6),
                    child: Muted('Sign in under Settings › Sharing to keep this list on the web app too and get alerts.'),
                  ),
              ],
            ),
            SectionCard(
              title: 'On sale now',
              children: [
                if (sales.offersError != null && offers == null) ...[
                  Muted(sales.offersError!),
                  Align(
                    alignment: Alignment.centerLeft,
                    child: TextButton(key: const Key('salesRetry'), onPressed: () => model.loadOffers(force: true), child: const Text('Try again')),
                  ),
                ] else if (offers == null)
                  const Padding(padding: EdgeInsets.all(8), child: Center(child: CircularProgressIndicator()))
                else if (watches.isEmpty)
                  const Muted('Nothing watched yet.')
                else ...[
                  for (final w in watches)
                    if (sales.matchesFor(w).isNotEmpty) ...[
                      Padding(
                        padding: const EdgeInsets.only(top: 6),
                        child: Text(w.query, style: Theme.of(context).textTheme.titleSmall),
                      ),
                      for (final it in sales.matchesFor(w).take(10)) _offer(context, it),
                    ],
                  if (watches.every((w) => sales.matchesFor(w).isEmpty))
                    const Muted('None of the things you watch are on sale right now.'),
                ],
              ],
            ),
            if (signedIn)
              const SectionCard(
                title: 'Notifications',
                children: [
                  Muted(
                    'Phone notifications come through the web app for now: open it from the Home Screen and turn them on in its Sales tab. Your watch list is the same there.',
                  ),
                ],
              ),
            SectionCard(
              title: 'Search all offers',
              children: [
                TextField(
                  key: const Key('offerSearch'),
                  controller: searchInput,
                  decoration: InputDecoration(
                    hintText: 'Search offers',
                    prefixIcon: const Icon(Icons.search),
                    filled: true,
                    border: OutlineInputBorder(borderRadius: BorderRadius.circular(12), borderSide: BorderSide.none),
                    isDense: true,
                  ),
                  onChanged: (v) => setState(() => search = v),
                ),
                const SizedBox(height: 8),
                Wrap(
                  spacing: 6,
                  runSpacing: 6,
                  children: [
                    for (final s in [null, ...saleShops])
                      ChoiceChip(
                        key: Key('offshop.${s ?? ''}'),
                        label: Text(s == null ? 'All shops' : saleShopNames[s]!),
                        selected: shop == s,
                        onSelected: (_) => setState(() => shop = s),
                      ),
                  ],
                ),
                const SizedBox(height: 4),
                if (search.trim().isNotEmpty && offers != null && !watches.any((w) => SaleMatch.normalize(w.query) == SaleMatch.normalize(search)))
                  Align(
                    alignment: Alignment.centerLeft,
                    child: TextButton.icon(
                      key: const Key('watchThis'),
                      icon: const Icon(Icons.add),
                      label: Text('Watch “${search.trim()}”'),
                      onPressed: () => setState(() => sales.add(search, stores: shop == null ? const [] : [shop!])),
                    ),
                  ),
                if (offers != null && (search.trim().isNotEmpty || shop != null)) ...[
                  if (results.isEmpty) const Muted('No offers found.'),
                  for (final it in results.take(50)) _offer(context, it),
                  if (results.length > 50) Muted('and ${results.length - 50} more. Type more to narrow it down.'),
                ],
                if (offers != null)
                  Padding(
                    padding: const EdgeInsets.only(top: 8),
                    child: Muted(
                      '${offers.length} offers from Lidl, Mercator, Hofer and Tuš'
                      '${sales.updatedAt == null ? '' : ', updated ${shortDay(sales.updatedAt!.substring(0, 10))}'}. Prices can differ in some shops.',
                    ),
                  ),
              ],
            ),
          ],
        ),
      ),
    );
  }
}

class _WatchEdit {
  final bool delete;
  final String query;
  final List<String> stores;
  final int? maxPrice;
  const _WatchEdit({this.delete = false, this.query = '', this.stores = const [], this.maxPrice});
}

/// Change a watch: the words, which shops, the highest price; or stop watching it.
class _WatchSheet extends StatefulWidget {
  final SaleWatch watch;
  const _WatchSheet({required this.watch});
  @override
  State<_WatchSheet> createState() => _WatchSheetState();
}

class _WatchSheetState extends State<_WatchSheet> {
  late final q = TextEditingController(text: widget.watch.query);
  late final max = TextEditingController(text: widget.watch.maxPrice == null ? '' : Money.inputText(widget.watch.maxPrice!));
  late final picked = Set<String>.of(widget.watch.stores);
  String? problem;

  @override
  void dispose() {
    q.dispose();
    max.dispose();
    super.dispose();
  }

  void _save() {
    final text = q.text.trim();
    if (text.isEmpty) return setState(() => problem = 'Type what to look for.');
    int? cents;
    if (max.text.trim().isNotEmpty) {
      cents = Money.cents(max.text);
      if (cents == null || cents <= 0) return setState(() => problem = 'The price should be a number, like 2,50.');
    }
    Navigator.pop(context, _WatchEdit(query: text, stores: picked.toList()..sort(), maxPrice: cents));
  }

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: EdgeInsets.fromLTRB(16, 0, 16, 16 + MediaQuery.viewInsetsOf(context).bottom.clamp(0, double.infinity)),
      child: SingleChildScrollView(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text('Watch', style: Theme.of(context).textTheme.titleLarge),
            const SizedBox(height: 12),
            TextField(
              key: const Key('watch.query'),
              controller: q,
              maxLength: 80,
              decoration: const InputDecoration(labelText: 'What to look for', border: OutlineInputBorder()),
            ),
            const SizedBox(height: 4),
            const Muted('Shops (none picked = all shops)'),
            const SizedBox(height: 6),
            Wrap(
              spacing: 6,
              runSpacing: 6,
              children: [
                for (final s in saleShops)
                  FilterChip(
                    key: Key('watch.shop.$s'),
                    label: Text(saleShopNames[s]!),
                    selected: picked.contains(s),
                    onSelected: (v) => setState(() => v ? picked.add(s) : picked.remove(s)),
                  ),
              ],
            ),
            const SizedBox(height: 12),
            TextField(
              key: const Key('watch.max'),
              controller: max,
              keyboardType: const TextInputType.numberWithOptions(decimal: true),
              decoration: const InputDecoration(labelText: 'Only when it costs at most (€, optional)', border: OutlineInputBorder()),
            ),
            if (problem != null)
              Padding(
                padding: const EdgeInsets.only(top: 8),
                child: Text(problem!, key: const Key('watch.problem'), style: TextStyle(color: Theme.of(context).colorScheme.error)),
              ),
            const SizedBox(height: 16),
            FilledButton(key: const Key('watch.save'), onPressed: _save, child: const Text('Save')),
            const SizedBox(height: 8),
            TextButton(
              key: const Key('watch.delete'),
              onPressed: () => Navigator.pop(context, const _WatchEdit(delete: true)),
              style: TextButton.styleFrom(foregroundColor: Theme.of(context).colorScheme.error),
              child: const Text('Stop watching'),
            ),
          ],
        ),
      ),
    );
  }
}
