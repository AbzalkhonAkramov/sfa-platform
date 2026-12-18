import 'package:agentify_agent/core/db/database.dart';
import 'package:agentify_agent/core/di/injection.dart';
import 'package:agentify_agent/core/settings/settings_cubit.dart';
import 'package:agentify_agent/core/sync/sync_cubit.dart';
import 'package:agentify_agent/core/sync/sync_service.dart';
import 'package:agentify_agent/features/catalog/catalog_page.dart';
import 'package:agentify_agent/features/catalog/product_page.dart';
import 'package:agentify_agent/features/clients/client_page.dart';
import 'package:agentify_agent/features/clients/clients_page.dart';
import 'package:agentify_agent/features/visits/visits_page.dart';
import 'package:agentify_agent/l10n/locale_cubit.dart';
import 'package:agentify_agent/l10n/messages.dart';
import 'package:drift/native.dart';
import 'package:flutter/material.dart';
import 'package:flutter_bloc/flutter_bloc.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

/// Вымышленный снимок: два склада, три товара, два клиента.
Map<String, dynamic> _snap() => {
  'me': {'employee_id': 'e1', 'name': 'Агент Тест', 'kind': 'agent', 'permissions': <String>[]},
  'config': <String, dynamic>{},
  'clients': [
    {'id': 'c1', 'code': 'K1', 'name': 'Магазин А', 'weekdays': [DateTime.now().weekday], 'balance': -2500, 'balances': []},
    {'id': 'c2', 'code': 'K2', 'name': 'Магазин Б', 'weekdays': <int>[], 'balance': 0, 'balances': []},
  ],
  'products': [
    {'id': 'p1', 'code': 'P1', 'name': 'Сок яблочный', 'category_id': 'cat1', 'brand_id': 'b1', 'unit_id': 'u1', 'pcs_in_block': 12, 'barcodes': ['4780001'], 'prices': {'pt': 12000}},
    {'id': 'p2', 'code': 'P2', 'name': 'Вода', 'category_id': 'cat2', 'pcs_in_block': 1, 'barcodes': [], 'prices': {'pt': 3000}},
    {'id': 'p3', 'code': 'P3', 'name': 'Печенье', 'category_id': 'cat2', 'pcs_in_block': 1, 'barcodes': [], 'prices': {}},
  ],
  'warehouses': [
    {'id': 'w1', 'name': 'Основной', 'kind': 'main'},
    {'id': 'w2', 'name': 'Второй', 'kind': 'main'},
  ],
  'stock': [
    {'warehouse_id': 'w1', 'product_id': 'p1', 'available': 40},
    {'warehouse_id': 'w2', 'product_id': 'p1', 'available': 5},
  ],
  'refs': {
    'price_type': [
      {'id': 'pt', 'name': 'Розница', 'kind': 'sale'},
    ],
    'product_category': [
      {'id': 'cat1', 'name': 'Соки'},
      {'id': 'cat2', 'name': 'Прочее'},
    ],
    'brand': [
      {'id': 'b1', 'name': 'Бренд Тест'},
    ],
    'unit': [
      {'id': 'u1', 'name': 'бут'},
    ],
  },
  'orders': [],
  'payments': [],
};

void main() {
  late AppDatabase db;

  Future<void> boot(WidgetTester t) => t.runAsync(() async {
    SharedPreferences.setMockInitialValues({});
    await sl.reset();
    db = AppDatabase.forTesting(NativeDatabase.memory());
    configureDependencies(db: db);
    await loadMessages();
    await applySnapshot(db, _snap());
  });

  Future<void> shutdown(WidgetTester t) async {
    await t.pumpWidget(const SizedBox());
    // drift отписывает потоки по таймеру — даём ему сработать до закрытия базы
    await t.pump(const Duration(seconds: 1));
    await t.runAsync(() async {
      await db.close();
      await sl.reset();
    });
  }

  Widget app(Widget home) => MultiBlocProvider(
    providers: [
      BlocProvider.value(value: sl<LocaleCubit>()),
      BlocProvider.value(value: sl<SettingsCubit>()),
      BlocProvider.value(value: sl<SyncCubit>()),
    ],
    child: MaterialApp(home: home),
  );

  Future<void> settle(WidgetTester t) async {
    for (var i = 0; i < 5; i++) {
      await t.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 50)));
      await t.pump();
    }
  }

  testWidgets('stock tab: all warehouses, totals, filter, product sheet', (t) async {
    await boot(t);
    await t.pumpWidget(app(const CatalogPage()));
    await settle(t);

    expect(find.text('Все склады'), findsOneWidget);
    expect(find.text('Сок яблочный'), findsOneWidget);
    expect(find.text('45 бут'), findsOneWidget); // 40 + 5
    expect(find.text('нет'), findsNWidgets(2));
    expect(find.text('19'), findsNothing);
    expect(find.text('540 000'), findsWidgets); // 45 × 12 000

    // склад «Второй»
    await t.tap(find.text('Все склады'));
    await t.pumpAndSettle();
    await t.tap(find.text('Второй').last);
    await settle(t);
    expect(find.text('5 бут'), findsOneWidget);

    await t.tap(find.text('Сок яблочный'));
    await t.pump(const Duration(milliseconds: 500));
    await settle(t);
    Finder onCard(String text) => find.descendant(of: find.byType(ProductPage), matching: find.text(text));
    expect(onCard('Остатки по складам'), findsOneWidget);
    expect(onCard('40 бут'), findsOneWidget);
    expect(onCard('5 бут'), findsOneWidget);
    await t.scrollUntilVisible(
      onCard('Бренд Тест'),
      200,
      scrollable: find.descendant(of: find.byType(ProductPage), matching: find.byType(Scrollable)).first,
    );
    expect(onCard('Бренд Тест'), findsOneWidget);
    expect(t.takeException(), isNull);
    await shutdown(t);
  });

  testWidgets('visits tab: today route and summary; clients tab: weekday tabs', (t) async {
    await boot(t);
    await t.pumpWidget(app(const VisitsPage()));
    await settle(t);
    expect(find.text('Магазин А'), findsOneWidget);
    expect(find.text('Магазин Б'), findsNothing);
    expect(find.text('Визиты (0/1)'), findsOneWidget);
    expect(find.text('Баланс: -2 500'), findsOneWidget);
    await t.tap(find.text('Итоги'));
    await t.pumpAndSettle();
    await settle(t);
    expect(find.text('Осталось'), findsOneWidget);
    expect(t.takeException(), isNull);

    await t.pumpWidget(app(const ClientsPage()));
    await settle(t);
    expect(find.text('Все (2)'), findsOneWidget);
    expect(find.text('Магазин Б'), findsOneWidget);
    expect(t.takeException(), isNull);
    await shutdown(t);
  });

  testWidgets('client card shows action bar; order form asks warehouse first', (t) async {
    await boot(t);
    await t.pumpWidget(app(const ClientPage(clientId: 'c1')));
    await settle(t);
    expect(find.text('Магазин А'), findsOneWidget);
    expect(find.text('Добавить заказ'), findsOneWidget);
    expect(find.text('Пока нет действий'), findsOneWidget);

    await t.tap(find.text('Добавить заказ'));
    await t.pump(const Duration(milliseconds: 500));
    await settle(t);
    expect(find.text('1. Склад'), findsOneWidget);
    await t.tap(find.text('Основной'));
    await settle(t);
    expect(find.text('Сок яблочный'), findsOneWidget);
    expect(find.text('Вода'), findsOneWidget);
    expect(find.text('Печенье'), findsNothing); // без цены
    expect(t.takeException(), isNull);
    await shutdown(t);
  });
}
