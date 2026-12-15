import 'dart:convert';
import 'dart:io';

import 'package:agentify_agent/core/db/database.dart';
import 'package:agentify_agent/core/network/api_client.dart';
import 'package:agentify_agent/core/network/api_exception.dart';
import 'package:agentify_agent/core/storage/token_storage.dart';
import 'package:agentify_agent/core/sync/sync_service.dart';
import 'package:agentify_agent/data/repository.dart';
import 'package:drift/native.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

/// Снимок сервера с вымышленными данными.
Map<String, dynamic> snapshot({double stock = 10, List<Map<String, dynamic>> orders = const []}) => {
      'me': {'employee_id': 'e1', 'name': 'Агент Тест', 'kind': 'agent', 'permissions': ['orders.create', 'finance.payments']},
      'config': {
        'order': {'min_sum': 1000, 'comment_required': true},
      },
      'clients': [
        {'id': 'c1', 'code': 'K1', 'name': 'Магазин А', 'weekdays': [1, 4], 'balance': -2500, 'credit_limit': 0, 'balances': []},
        {'id': 'c2', 'code': 'K2', 'name': 'Магазин Б', 'weekdays': [2], 'balance': 0, 'credit_limit': 0, 'balances': []},
      ],
      'products': [
        {'id': 'p1', 'code': 'P1', 'name': 'Сок', 'category_id': 'cat', 'pcs_in_block': 12, 'barcodes': ['4780001'], 'prices': {'pt': 1000}},
        {'id': 'p2', 'code': 'P2', 'name': 'Вода', 'category_id': 'cat', 'pcs_in_block': 1, 'barcodes': [], 'prices': {}},
      ],
      'warehouses': [
        {'id': 'w1', 'name': 'Основной', 'kind': 'main'},
      ],
      'stock': [
        {'warehouse_id': 'w1', 'product_id': 'p1', 'available': stock},
      ],
      'refs': {
        'price_type': [
          {'id': 'pt', 'name': 'Розница', 'kind': 'sale'},
        ],
        'return_reason': [
          {'id': 'r1', 'name': 'Брак'},
        ],
      },
      'orders': orders,
      'payments': [],
    };

class FakeApi extends ApiClient {
  FakeApi() : super(TokenStorage());

  final posted = <String>[];
  Map<String, dynamic> snap = snapshot();
  ApiException? failWith;

  @override
  Future<dynamic> get(String path, {Map<String, dynamic>? query}) async => snap;

  @override
  Future<dynamic> post(String path, {Object? data}) async {
    if (path == '/sync/status') return null;
    if (failWith != null) throw failWith!;
    final body = data as Map<String, dynamic>;
    posted.add('$path ${body['id']}');
    return {'id': body['id'], 'number': path == '/orders' ? 'ORD-1' : 'PAY-1', 'status': path == '/orders' ? 'new' : 'unconfirmed', 'total': 3000};
  }
}

void main() {
  late AppDatabase db;
  late Repository repo;
  late FakeApi api;
  late SyncService sync;

  setUp(() async {
    SharedPreferences.setMockInitialValues({});
    db = AppDatabase.forTesting(NativeDatabase.memory());
    repo = Repository(db);
    api = FakeApi();
    sync = SyncService(db, api, TokenStorage());
    await applySnapshot(db, snapshot());
  });

  tearDown(() => db.close());

  test('snapshot fills clients, config and catalog', () async {
    final clients = await repo.watchClients().first;
    expect(clients.map((c) => c.name), ['Магазин А', 'Магазин Б']);
    expect(clients.first.weekdays, '1,4');
    expect((await repo.me())!.can('finance.payments'), isTrue);
    final cfg = await repo.config();
    expect(cfg.minSum, 1000);
    expect(cfg.commentRequired, isTrue);
    expect(cfg.showBalance, isTrue); // значение по умолчанию
    final cat = await repo.catalog(priceTypeId: 'pt', warehouseId: 'w1');
    expect(cat.firstWhere((i) => i.product.id == 'p1').price, 1000);
    expect(cat.firstWhere((i) => i.product.id == 'p2').available, 0);
    expect(await repo.defaultPriceType(clients.first), 'pt');
  });

  test('offline order reserves stock locally, survives re-sync and is sent once', () async {
    final c = (await repo.client('c1'))!;
    final p = (await repo.productsById())['p1']!;
    final id = await repo.createOrder(
      kind: 'sale',
      client: c,
      lines: [DraftLine(product: p, qty: 3, price: 1000)],
      priceTypeId: 'pt',
      warehouseId: 'w1',
      comment: 'тест',
    );
    var cat = await repo.catalog(priceTypeId: 'pt', warehouseId: 'w1');
    expect(cat.firstWhere((i) => i.product.id == 'p1').available, 7);

    // новый снимок не стирает неотправленный заказ
    await applySnapshot(db, snapshot());
    expect((await repo.watchOrders().first).single.status, 'outbox');

    api.snap = snapshot(stock: 7, orders: [
      {'id': id, 'number': 'ORD-1', 'kind': 'sale', 'status': 'new', 'client_id': 'c1', 'warehouse_id': 'w1', 'ordered_at': DateTime.now().toUtc().toIso8601String(), 'total': 3000, 'lines': [], 'violations': []},
    ]);
    final r = await sync.run();
    expect(r.error, isNull);
    expect(r.sent, 1);
    expect(api.posted, ['/orders $id']);
    final o = (await repo.watchOrders().first).single;
    expect(o.status, 'new');
    expect(o.number, 'ORD-1');
    expect(await db.select(db.outbox).get(), isEmpty);
    cat = await repo.catalog(priceTypeId: 'pt', warehouseId: 'w1');
    expect(cat.firstWhere((i) => i.product.id == 'p1').available, 7); // резерв теперь учтён сервером
    final payload = jsonDecode((await (db.select(db.orders)).get()).single.linesJson);
    expect(payload, isList);
  });

  test('network error keeps queue, rejection marks failed; retry and discard', () async {
    final c = (await repo.client('c1'))!;
    final id = await repo.createPayment(client: c, amount: 500);
    api.failWith = const ApiException('Нет связи', isNetwork: true);
    final r1 = await sync.run();
    expect(r1.error, 'Нет связи');
    expect((await db.select(db.outbox).get()).single.state, 'pending');

    api.failWith = const ApiException('Заказ не найден', statusCode: 400);
    final r2 = await sync.run();
    expect(r2.rejected, 1);
    final p = (await repo.watchPayments().first).single;
    expect(p.status, 'failed');
    expect(p.error, 'Заказ не найден');

    await repo.retry(id);
    expect((await db.select(db.outbox).get()).single.state, 'pending');
    await repo.discard(id);
    expect(await repo.watchPayments().first, isEmpty);
    expect(await db.select(db.outbox).get(), isEmpty);
  });

  test('ru and uz catalogs have the same keys', () {
    final ru = (jsonDecode(File('assets/l10n/ru.json').readAsStringSync()) as Map).keys.toSet();
    final uz = (jsonDecode(File('assets/l10n/uz.json').readAsStringSync()) as Map).keys.toSet();
    expect(ru.difference(uz), isEmpty);
    expect(uz.difference(ru), isEmpty);
  });

  test('wipe clears everything', () async {
    await db.wipe();
    expect(await repo.watchClients().first, isEmpty);
    expect(await repo.me(), isNull);
    expect(await db.select(db.meta).get(), isEmpty);
  });
}
