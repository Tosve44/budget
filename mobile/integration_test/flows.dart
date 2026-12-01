// Screen tests that tap through the app like a person. The same tests run in two places:
//  - test/screens_test.dart: on the computer (fast, many screen sizes and text sizes)
//  - integration_test/app_test.dart: on real Android emulators and iPhone simulators (CI)
import 'package:budget/app_model.dart';
import 'package:budget/core/models.dart';
import 'package:budget/core/money.dart';
import 'package:budget/core/premium.dart';
import 'package:budget/core/sales.dart';
import 'package:budget/main.dart';
import 'package:budget/platform/purchases.dart';
import 'package:budget/platform/receipt_reader.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

Future<AppModel> pumpApp(
  WidgetTester tester, {
  bool demo = false,
  bool asMilica = false,
  Plan plan = Plan.full,
  FakePurchases? purchases,
  ReceiptReader? reader,
  DateTime Function()? now,
}) async {
  final model = AppModel.forTests(demo: demo, asMilica: asMilica, plan: plan, purchases: purchases, reader: reader, now: now);
  await tester.pumpWidget(BudgetApp(model: model));
  await tester.pumpAndSettle();
  return model;
}

String eur(int cents) => Money.format(cents);

/// The main vertical list of what is on top (a sheet or dialog covers the screen behind it,
/// whose lists are still there).
Finder topList() {
  final vertical = find.byWidgetPredicate((w) => w is Scrollable && w.axisDirection == AxisDirection.down);
  final onTop = find.byElementPredicate(
    (e) => e.widget is Scrollable && (e.widget as Scrollable).axisDirection == AxisDirection.down && (ModalRoute.of(e)?.isCurrent ?? true),
  );
  return onTop.evaluate().isNotEmpty ? onTop.first : vertical.first;
}

/// Scrolls the screen until [f] is built (long lists build only what is on screen).
Future<void> reveal(WidgetTester tester, Finder f) async {
  if (f.evaluate().isEmpty) {
    // Start from the top, then scroll down until it shows up. Every list goes back to the top:
    // the first one found can be the screen behind the one in front.
    for (final e in find.byType(Scrollable).evaluate()) {
      final position = (e as StatefulElement).state as ScrollableState;
      if (position.position.hasPixels && position.position.pixels != position.position.minScrollExtent) {
        position.position.jumpTo(position.position.minScrollExtent);
      }
    }
    await tester.pumpAndSettle();
  }
  for (var i = 0; i < 80 && f.evaluate().isEmpty; i++) {
    await tester.drag(topList(), const Offset(0, -150));
    await tester.pumpAndSettle();
  }
  await tester.ensureVisible(f.first);
  // Bring it towards the middle, away from bars and messages at the bottom of the screen.
  final element = tester.element(f.first);
  if (Scrollable.maybeOf(element) != null) {
    await Scrollable.ensureVisible(element, alignment: 0.3);
    await tester.pumpAndSettle();
  }
}

Future<void> tapKey(WidgetTester tester, String key) async {
  final f = find.byKey(Key(key));
  // On a real phone the keyboard can open or close meanwhile and move things around, so the
  // widget is looked up again right before the tap.
  for (var attempt = 0; ; attempt++) {
    await reveal(tester, f);
    await tester.pumpAndSettle();
    if (f.evaluate().isNotEmpty || attempt == 2) break;
  }
  await tester.tap(f.first);
  await tester.pumpAndSettle();
}

Future<void> typeInto(WidgetTester tester, String key, String text) async {
  final f = find.byKey(Key(key));
  String? typed;
  // Like a person: tap the field first so it has the focus, then type. On a slow or small phone
  // the first try can land while the screen is still moving, so it is checked and tried again.
  for (var attempt = 0; attempt < 3; attempt++) {
    await reveal(tester, f);
    await tester.pumpAndSettle();
    await tester.tap(f.first, warnIfMissed: false);
    await tester.pumpAndSettle();
    await tester.enterText(f.first, text);
    await tester.pumpAndSettle();
    await reveal(tester, f);
    typed = tester
        .widget<TextField>(find.descendant(of: f.first, matching: find.byType(TextField), matchRoot: true).first)
        .controller
        ?.text;
    if (typed == text) return;
    debugPrint('typeInto $key: attempt ${attempt + 1} left "$typed", focus on ${FocusManager.instance.primaryFocus}');
  }
  expect(typed, text, reason: 'typing into $key');
}

/// Taps "Take photo" and waits until [done] shows. A tap can land while the screen is still
/// moving or under a message on a slow phone; a person would tap again, and so does this.
Future<void> scanReceipt(WidgetTester tester, Finder done) async {
  // The keyboard (open for the amount) leaves less room, and the result may be below it.
  FocusManager.instance.primaryFocus?.unfocus();
  await tester.pumpAndSettle();
  for (var attempt = 0; attempt < 3; attempt++) {
    await tapKey(tester, 'scanReceipt');
    await waitFor(tester, done, timeout: const Duration(seconds: 20));
    if (done.evaluate().isNotEmpty) return;
    // The result can be off the screen (lists build only what is on it), or a slow phone is still
    // reading (scrolling waits for that): look before tapping again, so a photo isn't read twice.
    try {
      await reveal(tester, done);
    } catch (_) {}
    if (done.evaluate().isNotEmpty) return;
    debugPrint('scanReceipt: nothing read after tap ${attempt + 1}');
  }
}

/// Waits for something that the app does in the background, such as reading a photo, which on a
/// real phone can take longer than one settled frame.
Future<void> waitFor(WidgetTester tester, Finder f, {Duration timeout = const Duration(seconds: 60)}) async {
  final end = DateTime.now().add(timeout);
  while (f.evaluate().isEmpty && DateTime.now().isBefore(end)) {
    await tester.pump(const Duration(milliseconds: 200));
  }
  if (f.evaluate().isNotEmpty) await tester.pumpAndSettle();
}

/// Closes the message at the bottom of the screen (a person would wait or swipe it away; on a
/// tiny screen it can cover what is tapped next).
Future<void> closeMessage(WidgetTester tester) async {
  for (final e in find.byType(ScaffoldMessenger).evaluate()) {
    (e as StatefulElement).state is ScaffoldMessengerState ? (e.state as ScaffoldMessengerState).removeCurrentSnackBar() : null;
  }
  await tester.pumpAndSettle();
}

Future<void> tapText(WidgetTester tester, String text) async {
  final f = find.text(text);
  await reveal(tester, f);
  await tester.pumpAndSettle();
  await tester.tap(f.first);
  await tester.pumpAndSettle();
}

Future<void> pickChip(WidgetTester tester, String name) => tapKey(tester, 'chip.$name');

String statText(WidgetTester tester, String label) {
  final t = tester.widget<Text>(find.byKey(Key('stat.$label')).first);
  return t.data!;
}

/// Every flow, with a short name. Each one starts the app fresh.
/// Taps "New category" on the add screen until its form opens. The keyboard (opened for the
/// amount) can move the chip while it is tapped; a person would tap again, and so does this.
Future<void> openNewCategory(WidgetTester tester) async {
  FocusManager.instance.primaryFocus?.unfocus();
  await tester.pumpAndSettle();
  for (var attempt = 0; attempt < 3 && find.byKey(const Key('categoryName')).evaluate().isEmpty; attempt++) {
    await tapKey(tester, 'chip.new');
    await waitFor(tester, find.byKey(const Key('categoryName')), timeout: const Duration(seconds: 5));
  }
}

final flows = <String, Future<void> Function(WidgetTester)>{
  'tap Income opens the add form for income, and saving shows it': (tester) async {
    final model = await pumpApp(tester);
    await tapKey(tester, 'addIncome');
    expect(find.textContaining('New income'), findsOneWidget);
    await typeInto(tester, 'amountField', '2000');
    await pickChip(tester, 'Salary');
    await tapKey(tester, 'saveEntry');
    expect(find.textContaining('New income'), findsNothing);
    expect(statText(tester, 'Income'), eur(200000));
    expect(tester.widget<Text>(find.byKey(const Key('stat.Balance'))).data, '+${eur(200000)}');
    expect(model.store.data.transactions.single.kind, EntryKind.income);
  },
  'tap Spent opens the add form for an expense; 5 spent shows as −5': (tester) async {
    await pumpApp(tester);
    await tapKey(tester, 'addExpense');
    expect(find.textContaining('New expense'), findsOneWidget);
    await typeInto(tester, 'amountField', '5');
    await pickChip(tester, 'Groceries');
    await tapKey(tester, 'saveEntry');
    expect(statText(tester, 'Spent'), eur(500));
    expect(find.text('−${eur(500)}'), findsWidgets);
    expect(tester.widget<Text>(find.byKey(const Key('stat.Balance'))).data, '−${eur(500)}');
  },
  '"1.000" is one thousand euros, "12,50" is twelve fifty': (tester) async {
    final model = await pumpApp(tester);
    await tapKey(tester, 'addEntry');
    await typeInto(tester, 'amountField', '1.000');
    await pickChip(tester, 'Rent');
    await tapKey(tester, 'saveEntry');
    await tapKey(tester, 'addEntry');
    await typeInto(tester, 'amountField', '12,50');
    await pickChip(tester, 'Gas');
    await tapKey(tester, 'saveEntry');
    expect(model.store.data.transactions.map((t) => t.amount).toList()..sort(), [1250, 100000]);
  },
  'wrong input is explained and nothing is saved': (tester) async {
    final model = await pumpApp(tester);
    await tapKey(tester, 'addEntry');
    await tapKey(tester, 'saveEntry');
    expect(find.text('Enter an amount bigger than 0.'), findsOneWidget);
    await typeInto(tester, 'amountField', 'abc');
    await tapKey(tester, 'saveEntry2');
    expect(find.text('Enter an amount bigger than 0.'), findsOneWidget);
    await typeInto(tester, 'amountField', '12');
    await tapKey(tester, 'saveEntry2');
    expect(find.text('Pick a category.'), findsOneWidget);
    await typeInto(tester, 'amountField', '99999999');
    await pickChip(tester, 'Car');
    await tapKey(tester, 'saveEntry2');
    expect(find.text('That amount is too big.'), findsOneWidget);
    expect(model.store.data.transactions, isEmpty);
  },
  'a receipt photo fills in the items and the total, and Prices shows them': (tester) async {
    final model = await pumpApp(tester);
    await tapKey(tester, 'addEntry');
    await scanReceipt(tester, find.byKey(const Key('readNote')));
    expect(find.byKey(const Key('readNote')), findsOneWidget);
    expect(find.textContaining('Found 2 items'), findsOneWidget);
    await reveal(tester, find.byKey(const Key('amountField')));
    expect(tester.widget<TextField>(find.byKey(const Key('amountField'))).controller!.text, '2,78');
    await tapKey(tester, 'saveEntry');
    final t = model.store.data.transactions.single;
    expect(t.amount, 278);
    expect(model.store.category(t.categoryId)!.name, 'Groceries');
    expect(t.items!.map((i) => i.name).toList(), ['MLEKO ALPSKO 3,5% 1L', 'KRUH BELI 500G']);
    expect(t.receiptId, isNotNull);
    await tapKey(tester, 'tab.prices');
    expect(find.text('MLEKO ALPSKO 3,5% 1L'), findsOneWidget);
    expect(find.text('KRUH BELI 500G'), findsOneWidget);
    // The second time, each item is compared with the first.
    await tapKey(tester, 'tab.personal');
    await tapKey(tester, 'addEntry');
    await scanReceipt(tester, find.byKey(const Key('itemPrice.0')));
    await typeInto(tester, 'itemPrice.0', '1,39');
    expect(find.textContaining('▲ +7.8%'), findsOneWidget);
    expect(find.textContaining('Same as'), findsOneWidget);
  },
  'edit and delete an entry': (tester) async {
    final model = await pumpApp(tester, demo: true);
    final before = model.store.data.transactions.length;
    await tapKey(tester, 'entry');
    expect(find.text('Edit entry'), findsOneWidget);
    await typeInto(tester, 'noteField', 'changed note');
    await tapKey(tester, 'saveEntry');
    expect(
      model.store.data.transactions.where((t) => t.note == 'changed note').length,
      1,
      reason:
          'still editing: ${find.text('Edit entry').evaluate().isNotEmpty}, '
          'problem: ${find.byKey(const Key('formProblem')).evaluate().map((e) => (e.widget as Text).data).join()}, '
          'notes: ${model.store.data.transactions.map((t) => t.note).toList()}',
    );
    await tapKey(tester, 'entry');
    await tapKey(tester, 'deleteEntry');
    await tapKey(tester, 'confirmYes');
    expect(model.store.data.transactions.length, before - 1);
  },
  'tapping a category shows only its entries': (tester) async {
    await pumpApp(tester, demo: true);
    await reveal(tester, find.byKey(const Key('entry')));
    expect(find.byKey(const Key('entry')), findsNWidgets(3));
    await tapKey(tester, 'category.Rent');
    await reveal(tester, find.byKey(const Key('entry')));
    expect(find.byKey(const Key('entry')), findsOneWidget);
    await reveal(tester, find.byKey(const Key('clearFilter')));
    await tapKey(tester, 'clearFilter');
    await reveal(tester, find.byKey(const Key('entry')));
    expect(find.byKey(const Key('entry')), findsNWidgets(3));
  },
  'months switch, also across the year': (tester) async {
    await pumpApp(tester, demo: true);
    final now = DateKey.month();
    await tapKey(tester, 'prevMonth');
    expect(find.byKey(const Key('entry')), findsNothing);
    for (var i = 0; i < 12; i++) {
      await tapKey(tester, 'nextMonth');
    }
    expect(tester.widget<Text>(find.byKey(const Key('monthTitle')).first).data, contains(DateKey.shiftMonth(now, 11).substring(0, 4)));
  },
  'budget left, over budget and the House space': (tester) async {
    final model = await pumpApp(tester, demo: true);
    // Demo: budgets 300 + 500, spent 45,50 + 500.
    expect(tester.widget<Text>(find.byKey(const Key('leftAmount')).first).data, eur(80000 - 54550));
    await tapKey(tester, 'tab.house');
    expect(find.text('House'), findsWidgets);
    expect(find.textContaining('Tosve'), findsWidgets, reason: 'House entries show who added them');
    final h = model.store.houseSpace!.id;
    final g = model.store.categories(h).firstWhere((c) => c.name == 'Groceries').id;
    model.store.addTransaction(spaceId: h, categoryId: g, kind: EntryKind.expense, amount: 50000, date: DateKey.day());
    await tester.pumpAndSettle();
    expect(find.text('Over budget'), findsOneWidget);
  },
  'Light, Dark and Automatic appearance': (tester) async {
    final model = await pumpApp(tester);
    await tapKey(tester, 'tab.settings');
    await tapText(tester, 'Dark');
    expect(model.appearance, Appearance.dark);
    expect(Theme.of(tester.element(find.byKey(const Key('settingsList')))).brightness, Brightness.dark);
    await tapText(tester, 'Light');
    expect(Theme.of(tester.element(find.byKey(const Key('settingsList')))).brightness, Brightness.light);
    await tapText(tester, 'Automatic');
    expect(model.appearance, Appearance.system);
  },
  'categories: add with a budget, refuse a duplicate name, hide': (tester) async {
    final model = await pumpApp(tester);
    await tapKey(tester, 'tab.settings');
    await tapKey(tester, 'editPersonalCategories');
    await tapKey(tester, 'addCategory.expense');
    await typeInto(tester, 'categoryName', 'Pets');
    await typeInto(tester, 'categoryBudget', '50');
    await tapKey(tester, 'saveCategory');
    final pets = model.store.data.categories.where((c) => c.name == 'Pets').single;
    expect(pets.budget, 5000);
    await tapKey(tester, 'addCategory.expense');
    await typeInto(tester, 'categoryName', ' pets ');
    await tapKey(tester, 'saveCategory');
    expect(find.byKey(const Key('categoryProblem')), findsOneWidget);
    await tapKey(tester, 'cancelCategory');
    await tapKey(tester, 'categoryRow.Pets');
    await tapKey(tester, 'toggleHidden');
    expect(model.store.category(pets.id)!.archived, isTrue);
  },
  'category icons: defaults by name, pick one, back to default': (tester) async {
    final model = await pumpApp(tester, demo: true);
    // Every default category has its own icon, shown on the month screen.
    await reveal(tester, find.byKey(const Key('categoryIcon.Rent')));
    expect(tester.widget<Text>(find.byKey(const Key('categoryIcon.Rent')).first).data, '🏠');
    await tapKey(tester, 'tab.settings');
    await tapKey(tester, 'editPersonalCategories');
    await tapKey(tester, 'addCategory.expense');
    await typeInto(tester, 'categoryName', 'Pets');
    await tapKey(tester, 'iconField');
    await tapKey(tester, 'iconChoice.🐶');
    expect(tester.widget<Text>(find.byKey(const Key('iconShown'))).data, '🐶');
    await tapKey(tester, 'saveCategory');
    final pets = model.store.data.categories.where((c) => c.name == 'Pets').single;
    expect(pets.icon, '🐶');
    // Change it, then go back to the default for the name.
    await tapKey(tester, 'categoryRow.Pets');
    await tapKey(tester, 'iconField');
    await tapKey(tester, 'iconChoice.🎁');
    await tapKey(tester, 'saveCategory');
    expect(model.store.category(pets.id)!.icon, '🎁');
    await tapKey(tester, 'categoryRow.Pets');
    await tapKey(tester, 'iconField');
    await tapKey(tester, 'iconDefault');
    await tapKey(tester, 'saveCategory');
    expect(model.store.category(pets.id)!.icon, '');
    await tester.pageBack();
    await tester.pumpAndSettle();
    // The add form shows the icons on the category chips.
    await tapKey(tester, 'tab.personal');
    await tapKey(tester, 'addExpense');
    await reveal(tester, find.byKey(const Key('chipIcon.Groceries')));
    expect(tester.widget<Text>(find.byKey(const Key('chipIcon.Groceries')).first).data, '🛒');
    await reveal(tester, find.byKey(const Key('chipIcon.Pets')));
    expect(tester.widget<Text>(find.byKey(const Key('chipIcon.Pets')).first).data, '🏷️');
  },
  'new category right from the add screen: what was typed stays, and it is picked': (tester) async {
    final model = await pumpApp(tester);
    await tapKey(tester, 'addExpense');
    await typeInto(tester, 'amountField', '12');
    await typeInto(tester, 'noteField', 'vet');
    await openNewCategory(tester);
    await typeInto(tester, 'categoryName', 'Dog');
    await tapKey(tester, 'iconField');
    await tapKey(tester, 'iconChoice.🐶');
    await tapKey(tester, 'saveCategory');
    final dog = model.store.data.categories.where((c) => c.name == 'Dog').single;
    expect(dog.kind, EntryKind.expense);
    expect(dog.icon, '🐶');
    await reveal(tester, find.byKey(const Key('chip.Dog')));
    expect(tester.widget<ChoiceChip>(find.byKey(const Key('chip.Dog'))).selected, isTrue, reason: 'picked for this entry');
    await tapKey(tester, 'saveEntry');
    final t = model.store.data.transactions.single;
    expect((t.amount, t.categoryId, t.note), (1200, dog.id, 'vet'));
    // The same name again (any case) picks the one that is there, even a hidden one.
    model.store.updateCategory(dog.id, archived: true);
    await tapKey(tester, 'addExpense');
    await openNewCategory(tester);
    await typeInto(tester, 'categoryName', ' dog ');
    await tapKey(tester, 'saveCategory');
    expect(model.store.data.categories.where((c) => c.name.toLowerCase() == 'dog').length, 1);
    expect(model.store.category(dog.id)!.archived, isFalse, reason: 'shown again');
    expect(tester.widget<ChoiceChip>(find.byKey(const Key('chip.Dog'))).selected, isTrue);
    // Cancel keeps the form as it was, with nothing picked.
    await openNewCategory(tester);
    await tapKey(tester, 'cancelCategory');
    expect(find.byKey(const Key('editorList')), findsOneWidget);
  },
  'free version: the new category chip leads to Premium': (tester) async {
    final model = await pumpApp(tester, plan: Plan.free, purchases: FakePurchases());
    await tapKey(tester, 'addExpense');
    FocusManager.instance.primaryFocus?.unfocus();
    await tester.pumpAndSettle();
    for (var attempt = 0; attempt < 3 && find.byKey(const Key('premiumScreen')).evaluate().isEmpty; attempt++) {
      await tapKey(tester, 'chip.new');
      await waitFor(tester, find.byKey(const Key('premiumScreen')), timeout: const Duration(seconds: 5));
    }
    await reveal(tester, find.byKey(const Key('premiumBecause')));
    expect(find.byKey(const Key('premiumBecause')), findsOneWidget);
    expect(find.byKey(const Key('categoryName')), findsNothing);
    final before = model.store.data.categories.length;
    await tester.pageBack();
    await tester.pumpAndSettle();
    expect(model.store.data.categories.length, before);
  },
  'free version: House, Prices and receipt photos lead to Premium; buying unlocks them': (tester) async {
    final store = FakePurchases();
    final model = await pumpApp(tester, demo: true, plan: Plan.free, purchases: store);
    expect(model.plan, Plan.free);
    await tapKey(tester, 'tab.house');
    expect(find.byKey(const Key('premiumGate.house')), findsOneWidget);
    await tapKey(tester, 'tab.prices');
    expect(find.byKey(const Key('premiumGate.prices')), findsOneWidget);
    // Only the main categories can be picked, and a receipt photo needs Premium.
    await tapKey(tester, 'tab.personal');
    await tapKey(tester, 'addExpense');
    await reveal(tester, find.byKey(const Key('chip.Groceries')));
    expect(find.byKey(const Key('chip.Groceries')), findsOneWidget);
    expect(find.byKey(const Key('chip.Nicotine')), findsNothing);
    // The keyboard (opened for the amount) can move the button while it is tapped; a person would
    // tap again, and so does this.
    FocusManager.instance.primaryFocus?.unfocus();
    await tester.pumpAndSettle();
    for (var attempt = 0; attempt < 3 && find.byKey(const Key('premiumScreen')).evaluate().isEmpty; attempt++) {
      await tapKey(tester, 'scanReceipt');
      await waitFor(tester, find.byKey(const Key('premiumScreen')), timeout: const Duration(seconds: 5));
    }
    await reveal(tester, find.byKey(const Key('premiumBecause')));
    expect(find.byKey(const Key('premiumBecause')), findsOneWidget);
    // A failed purchase changes nothing and says so.
    store.nextOutcome = PurchaseOutcome.failed;
    await tapKey(tester, 'buy.premium_yearly');
    await reveal(tester, find.byKey(const Key('premiumMessage')));
    expect(find.byKey(const Key('premiumMessage')), findsOneWidget);
    expect(model.plan, Plan.free);
    // A cancelled one says nothing.
    store.nextOutcome = PurchaseOutcome.cancelled;
    await tapKey(tester, 'buy.premium_monthly');
    expect(find.byKey(const Key('premiumMessage')), findsNothing);
    expect(model.plan, Plan.free);
    store.nextOutcome = PurchaseOutcome.bought;
    await tapKey(tester, 'buy.premium_yearly');
    expect(store.bought, [PremiumProduct.yearly]);
    expect(model.plan, Plan.full);
    expect(find.byKey(const Key('buy.premium_monthly')), findsNothing, reason: 'nothing more to buy');
    await tester.pageBack();
    await tester.pumpAndSettle();
    await reveal(tester, find.byKey(const Key('chip.Nicotine')));
    expect(find.byKey(const Key('chip.Nicotine')), findsOneWidget, reason: 'all categories now');
    Navigator.of(tester.element(find.byKey(const Key('editorList')))).pop();
    await tester.pumpAndSettle();
    await tapKey(tester, 'tab.house');
    expect(find.byKey(const Key('premiumGate.house')), findsNothing);
    await tapKey(tester, 'tab.prices');
    expect(find.byKey(const Key('premiumGate.prices')), findsNothing);
  },
  'restore purchases on a new phone, and when there is nothing to restore': (tester) async {
    final store = FakePurchases(owned: true);
    final model = await pumpApp(tester, plan: Plan.free, purchases: store);
    await tapKey(tester, 'tab.settings');
    await tapKey(tester, 'openPremium');
    expect(model.plan, Plan.free, reason: 'not asked yet');
    await tapKey(tester, 'restorePurchases');
    expect(model.plan, Plan.full);
    await reveal(tester, find.text('Premium is back on this phone.'));
    expect(find.text('Premium is back on this phone.'), findsOneWidget);
    // The subscription ran out: restoring finds nothing and the free version is back.
    store.owned = false;
    await tapKey(tester, 'restorePurchases');
    expect(model.plan, Plan.free);
    await reveal(tester, find.text('No Premium purchase was found for this store account.'));
    expect(find.text('No Premium purchase was found for this store account.'), findsOneWidget);
    // No internet: nothing changes, and it says why.
    store.storeReachable = false;
    await tapKey(tester, 'restorePurchases');
    expect(model.plan, Plan.free);
    await reveal(tester, find.byKey(const Key('premiumMessage')));
    expect((tester.widget(find.byKey(const Key('premiumMessage'))) as Text).data, contains('cannot be reached'));
  },
  'the add screen closes with a swipe down; a short swipe keeps what was typed': (tester) async {
    final model = await pumpApp(tester, demo: true);
    final before = model.store.data.transactions.length;
    await tapKey(tester, 'addExpense');
    await typeInto(tester, 'amountField', '7,40');
    FocusManager.instance.primaryFocus?.unfocus();
    await tester.pumpAndSettle();
    // The top bar of the sheet (with the drag handle above it).
    final handle = find.byType(AppBar).last;
    // A short, slow pull springs back.
    await tester.drag(handle, const Offset(0, 60));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('editorList')), findsOneWidget);
    await reveal(tester, find.byKey(const Key('amountField')));
    expect(tester.widget<TextField>(find.byKey(const Key('amountField'))).controller!.text, '7,40');
    // A real swipe down closes it, and nothing is saved.
    await tester.fling(find.byType(AppBar).last, const Offset(0, 500), 1500);
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('editorList')), findsNothing);
    expect(model.store.data.transactions.length, before);
    // Cancel still works too.
    await tapKey(tester, 'addExpense');
    await tester.tap(find.byTooltip('Cancel'));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('editorList')), findsNothing);
  },
  'who uses the phone, and the partner balance': (tester) async {
    final model = await pumpApp(tester);
    final s = model.store;
    final month = DateKey.month();
    s.addTransaction(
      spaceId: s.personalSpace('u_tosve')!.id,
      categoryId: s.categories(s.personalSpace('u_tosve')!.id).firstWhere((c) => c.name == 'Salary').id,
      kind: EntryKind.income,
      amount: 300000,
      date: '$month-02',
    );
    s.addTransaction(
      spaceId: s.personalSpace('u_milica')!.id,
      categoryId: s.categories(s.personalSpace('u_milica')!.id).firstWhere((c) => c.name == 'Salary').id,
      kind: EntryKind.income,
      amount: 200000,
      date: '$month-02',
    );
    await tapKey(tester, 'tab.settings');
    await reveal(tester, find.byKey(const Key('partnerBalanceText')));
    expect(tester.widget<Text>(find.byKey(const Key('partnerBalanceText'))).data, contains('Tosve sends Milica ${eur(50000)}'));
    await tapKey(tester, 'user.Milica');
    expect(s.currentUser.name, 'Milica');
    await tapKey(tester, 'tab.personal');
    expect(statText(tester, 'Income'), eur(200000));
  },
  'sale alerts: watch "kafa", see the coffee on sale, limit it to a shop, search and stop watching': (tester) async {
    final model = await pumpApp(tester);
    // Offers as the daily job saves them (the phone reads them from the server).
    model.sales.showOffers(const [
      SaleItem(id: 'mercator:1', store: 'mercator', name: 'Mleta kava Classic, Barcaffe, 1 kg', brand: 'BARCAFFE', price: 1899, oldPrice: 2399, pct: 21, validTo: '2099-12-08'),
      SaleItem(id: 'lidl:2', store: 'lidl', name: 'Kava v zrnu', price: 699, oldPrice: 999, pct: 30, validTo: '2099-12-01'),
      SaleItem(id: 'tus:3', store: 'tus', name: 'Kava Franck Jubilarna, 400 g', price: 449, validTo: '2020-01-01'),
      SaleItem(id: 'hofer:4', store: 'hofer', name: 'Otroške plenice Pampers 4, 46 kosov', price: 1299, oldPrice: 1599, pct: 19, note: '2+1 gratis'),
    ]);
    await tapKey(tester, 'tab.sales');
    await reveal(tester, find.text('Nothing watched yet.'));
    await typeInto(tester, 'watchInput', 'kafa');
    await tapKey(tester, 'watchAdd');
    final w = model.sales.watches.single;
    expect(w.query, 'kafa');
    expect(w.dirty, isTrue, reason: 'waits to go to the account');
    // Both current coffees, the bigger discount first; the one that ended is not there.
    await reveal(tester, find.byKey(const Key('offer.lidl:2')));
    await reveal(tester, find.byKey(const Key('offer.mercator:1')));
    expect(find.byKey(const Key('offer.tus:3')), findsNothing);
    await reveal(tester, find.textContaining('2 on sale'));
    // The same word twice is refused.
    await typeInto(tester, 'watchInput', 'Kafa');
    await tapKey(tester, 'watchAdd');
    expect(model.sales.watches.length, 1);
    // Only at Mercator, and only up to 20 euros.
    await tapKey(tester, 'watch.${w.id}');
    await tapKey(tester, 'watch.shop.mercator');
    await typeInto(tester, 'watch.max', '20');
    await tapKey(tester, 'watch.save');
    expect(w.stores, ['mercator']);
    expect(w.maxPrice, 2000);
    await reveal(tester, find.textContaining('1 on sale'));
    expect(find.byKey(const Key('offer.lidl:2')), findsNothing);
    // Search everything ("pelene" finds Slovenian "plenice") and watch it from there.
    await typeInto(tester, 'offerSearch', 'pelene');
    await reveal(tester, find.byKey(const Key('offer.hofer:4')));
    await reveal(tester, find.textContaining('2+1 gratis'));
    await tapKey(tester, 'watchThis');
    expect(model.sales.watches.map((w) => w.query), containsAll(['kafa', 'pelene']));
    // Stop watching: marked deleted (so other phones learn about it), gone from the list.
    await tapKey(tester, 'watch.${w.id}');
    await tapKey(tester, 'watch.delete');
    expect(model.sales.watches.map((w) => w.query), ['pelene']);
    expect(model.sales.all.firstWhere((x) => x.id == w.id).deleted, isTrue);
    // Kept on the phone.
    expect(model.prefs.get('sales.watches'), contains('pelene'));
  },
  'shopping list: adding says right away what is on sale; tick, untick, remove and clear': (tester) async {
    final model = await pumpApp(tester);
    model.sales.showOffers(const [
      SaleItem(id: 'lidl:ban', store: 'lidl', name: 'Bio banane', price: 129, oldPrice: 199, pct: 35, validTo: '2099-12-01'),
      SaleItem(id: 'mercator:kava', store: 'mercator', name: 'Mleta kava Classic, Barcaffe, 1 kg', brand: 'BARCAFFE', price: 1899, pct: 21, validTo: '2099-12-08'),
      SaleItem(id: 'lidl:kava', store: 'lidl', name: 'Kava v zrnu', price: 699, pct: 30, validTo: '2099-12-01'),
      SaleItem(id: 'tus:old', store: 'tus', name: 'Sol morska', price: 49, validTo: '2020-01-01'),
    ]);
    await tapKey(tester, 'tab.sales');
    await reveal(tester, find.textContaining('Nothing on the list'));
    // On sale: said right away, and shown under the item.
    await typeInto(tester, 'listInput', 'banane');
    await tapKey(tester, 'listAdd');
    expect(find.textContaining('On sale: banane'), findsOneWidget);
    await closeMessage(tester);
    await reveal(tester, find.byKey(const Key('list.sale.banane')));
    expect(find.textContaining('(−35%) at Lidl'), findsWidgets);
    // A Bosnian word, two shops: the best deal first and the number of offers.
    await typeInto(tester, 'listInput', 'kafa');
    await tapKey(tester, 'listAdd');
    expect(find.textContaining('On sale: kafa'), findsOneWidget);
    await closeMessage(tester);
    await reveal(tester, find.byKey(const Key('list.sale.kafa')));
    expect(find.textContaining('(−30%) at Lidl · 2 offers'), findsOneWidget);
    // Tapping it shows the offers.
    await tapKey(tester, 'list.sale.kafa');
    await reveal(tester, find.byKey(const Key('offer.mercator:kava')));
    await tapKey(tester, 'list.sale.kafa');
    expect(find.byKey(const Key('listOffers')), findsNothing);
    // Not on sale (the only salt offer has ended): added, with a note.
    await typeInto(tester, 'listInput', 'sol');
    await tapKey(tester, 'listAdd');
    expect(find.textContaining('Not on sale right now'), findsOneWidget);
    await closeMessage(tester);
    expect(find.byKey(const Key('list.sale.sol')), findsNothing);
    // The same thing twice is one item; empty text is refused.
    await typeInto(tester, 'listInput', ' BANANE ');
    await tapKey(tester, 'listAdd');
    expect(model.shopping.items.length, 3);
    await closeMessage(tester);
    await tapKey(tester, 'listAdd');
    expect(find.text('Type what to buy.'), findsOneWidget);
    await closeMessage(tester);
    // Bought: moves down, without the sale line; untick puts it back.
    await tapKey(tester, 'list.check.kafa');
    expect(model.shopping.bought.single.name, 'kafa');
    await reveal(tester, find.textContaining('Bought (1)'));
    expect(find.byKey(const Key('list.sale.kafa')), findsNothing);
    await tapKey(tester, 'list.check.kafa');
    expect(model.shopping.bought, isEmpty);
    // Remove, and clear the bought ones.
    await tapKey(tester, 'list.del.sol');
    await closeMessage(tester);
    expect(model.shopping.items.map((i) => i.name), ['banane', 'kafa']);
    await tapKey(tester, 'list.check.banane');
    await tapKey(tester, 'listClear');
    expect(model.shopping.bought, isEmpty);
    expect(model.shopping.items.map((i) => i.name), ['kafa']);
    // Kept on the phone, with removed items marked deleted (for the other devices).
    final saved = model.prefs.get('shopping.list')!;
    expect(saved, contains('"deleted":true'));
    expect(saved, contains('kafa'));
  },
};
