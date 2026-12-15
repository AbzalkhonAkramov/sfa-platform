import 'dart:convert';

import 'package:drift/drift.dart';
import 'package:uuid/uuid.dart';

import '../core/db/database.dart';

/// Профиль агента из последней синхронизации.
class Me {
  const Me({required this.employeeId, required this.name, required this.kind, this.directionId, this.permissions = const []});

  factory Me.fromJson(Map<String, dynamic> j) => Me(
        employeeId: j['employee_id'] as String,
        name: j['name'] as String,
        kind: j['kind'] as String,
        directionId: j['trade_direction_id'] as String?,
        permissions: (j['permissions'] as List? ?? []).cast<String>(),
      );

  final String employeeId;
  final String name;
  final String kind;
  final String? directionId;
  final List<String> permissions;

  bool can(String perm) => permissions.contains(perm);
}

/// Настройки приложения, заданные офисом (ТЗ §13.2).
class AppSettingsCfg {
  const AppSettingsCfg(this.raw);

  final Map<String, dynamic> raw;

  T _get<T>(String section, String key, T def) {
    final v = (raw[section] as Map?)?[key];
    return v is T ? v : def;
  }

  bool get showBalance => _get('client', 'show_balance', true);
  bool get hideOutOfStock => _get('order', 'hide_out_of_stock', false);
  bool get commentRequired => _get('order', 'comment_required', false);
  num get minSum => _get<num>('order', 'min_sum', 0);
  bool get allowShelfReturn => _get('order', 'allow_shelf_return', true);
  bool get allowManualPriceType => _get('order', 'allow_manual_price_type', false);
  bool get shipDateRequired => _get('order', 'ship_date_required', false);
  bool get paymentsAllowed => _get('payment', 'allowed', true);
  int get mandatorySyncHours => _get<num>('sync', 'mandatory_hours', 24).toInt();
}

class CatalogItem {
  const CatalogItem({required this.product, required this.price, required this.available});

  final Product product;
  final double? price;

  /// null — склад не выбран / остатки не ведутся.
  final double? available;
}

class DraftLine {
  DraftLine({required this.product, required this.qty, required this.price});

  final Product product;
  double qty;
  double price;

  double get sum => qty * price;
}

class Repository {
  Repository(this.db);

  final AppDatabase db;
  final _uuid = const Uuid();

  // ---------- профиль и настройки ----------
  Future<Me?> me() async {
    final s = await db.getMeta('me');
    return s == null ? null : Me.fromJson(jsonDecode(s) as Map<String, dynamic>);
  }

  Future<AppSettingsCfg> config() async {
    final s = await db.getMeta('config');
    return AppSettingsCfg(s == null ? {} : jsonDecode(s) as Map<String, dynamic>);
  }

  // ---------- справочники ----------
  Future<List<Ref>> refs(String kind) =>
      (db.select(db.refs)..where((r) => r.kind.equals(kind))..orderBy([(r) => OrderingTerm.asc(r.sort)])).get();

  Future<Map<String, String>> refNames(String kind) async => {for (final r in await refs(kind)) r.id: r.name};

  Future<List<Warehouse>> warehouses() => (db.select(db.warehouses)..orderBy([(w) => OrderingTerm.asc(w.name)])).get();

  /// Тип цены для клиента: его собственный, иначе первый «продажный».
  Future<String?> defaultPriceType(Client c) async {
    if (c.priceTypeId != null) return c.priceTypeId;
    for (final r in await refs('price_type')) {
      if ((jsonDecode(r.extraJson) as Map)['kind'] != 'purchase') return r.id;
    }
    return null;
  }

  Future<List<Ref>> salePriceTypes() async =>
      [for (final r in await refs('price_type')) if ((jsonDecode(r.extraJson) as Map)['kind'] != 'purchase') r];

  // ---------- клиенты ----------
  Stream<List<Client>> watchClients() => (db.select(db.clients)..orderBy([(c) => OrderingTerm.asc(c.name)])).watch();

  Stream<Client?> watchClient(String id) =>
      (db.select(db.clients)..where((c) => c.id.equals(id))).watchSingleOrNull();

  Future<Client?> client(String id) => (db.select(db.clients)..where((c) => c.id.equals(id))).getSingleOrNull();

  // ---------- каталог ----------
  /// Товары с ценой выбранного типа и доступным остатком склада за вычетом неотправленных заказов.
  Future<List<CatalogItem>> catalog({String? priceTypeId, String? warehouseId}) async {
    final products = await (db.select(db.products)..orderBy([(p) => OrderingTerm.asc(p.sort)])).get();
    Map<String, double>? avail;
    if (warehouseId != null) {
      avail = {
        for (final s in await (db.select(db.stockRows)..where((s) => s.warehouseId.equals(warehouseId))).get())
          s.productId: s.available,
      };
      final local = await (db.select(db.orders)
            ..where((o) => o.status.equals('outbox') & o.warehouseId.equals(warehouseId) & o.kind.isIn(['sale', 'exchange'])))
          .get();
      for (final o in local) {
        for (final l in (jsonDecode(o.linesJson) as List).cast<Map<String, dynamic>>()) {
          final pid = l['product_id'] as String;
          avail[pid] = (avail[pid] ?? 0) - (l['qty'] as num).toDouble();
        }
      }
    }
    return [
      for (final p in products)
        CatalogItem(
          product: p,
          price: priceTypeId == null ? null : ((jsonDecode(p.pricesJson) as Map)[priceTypeId] as num?)?.toDouble(),
          available: avail == null ? null : (avail[p.id] ?? 0),
        ),
    ];
  }

  Future<Map<String, Product>> productsById() async => {for (final p in await db.select(db.products).get()) p.id: p};

  // ---------- заказы и оплаты ----------
  Stream<List<Order>> watchOrders({String? clientId}) {
    final q = db.select(db.orders)..orderBy([(o) => OrderingTerm.desc(o.orderedAt)]);
    if (clientId != null) q.where((o) => o.clientId.equals(clientId));
    return q.watch();
  }

  Stream<Order?> watchOrder(String id) => (db.select(db.orders)..where((o) => o.id.equals(id))).watchSingleOrNull();

  Stream<List<Payment>> watchPayments({String? clientId}) {
    final q = db.select(db.payments)..orderBy([(o) => OrderingTerm.desc(o.paidAt)]);
    if (clientId != null) q.where((o) => o.clientId.equals(clientId));
    return q.watch();
  }

  Stream<List<OutboxData>> watchOutbox() =>
      (db.select(db.outbox)..orderBy([(o) => OrderingTerm.asc(o.createdAt)])).watch();

  /// Сохраняет заказ (продажа / возврат с полки) на устройстве и ставит в очередь отправки.
  Future<String> createOrder({
    required String kind,
    required Client client,
    required List<DraftLine> lines,
    String? priceTypeId,
    String? warehouseId,
    String? returnReasonId,
    String? paymentMethodId,
    DateTime? shipDate,
    String? comment,
  }) async {
    final id = _uuid.v4();
    final now = DateTime.now();
    final items = [
      for (final l in lines.where((l) => l.qty > 0))
        {'product_id': l.product.id, 'qty': l.qty, if (kind == 'sale') 'price': l.price}
    ];
    final payload = {
      'id': id,
      'kind': kind,
      'client_id': client.id,
      'source': 'mobile',
      'ordered_at': now.toUtc().toIso8601String(),
      if (priceTypeId != null) 'price_type_id': priceTypeId,
      if (warehouseId != null && kind == 'sale') 'warehouse_id': warehouseId,
      if (returnReasonId != null) 'return_reason_id': returnReasonId,
      if (paymentMethodId != null) 'payment_method_id': paymentMethodId,
      if (shipDate != null) 'ship_date': shipDate.toIso8601String().substring(0, 10),
      if (comment != null && comment.trim().isNotEmpty) 'comment': comment.trim(),
      'lines': items,
    };
    final total = lines.fold<double>(0, (s, l) => s + l.sum);
    await db.transaction(() async {
      await db.into(db.orders).insert(OrdersCompanion.insert(
            id: id,
            kind: kind,
            status: 'outbox',
            clientId: client.id,
            warehouseId: Value(kind == 'sale' ? warehouseId : null),
            priceTypeId: Value(priceTypeId),
            returnReasonId: Value(returnReasonId),
            orderedAt: now,
            shipDate: Value(shipDate),
            total: kind == 'shelf_return' ? -total : total,
            comment: Value(comment),
            linesJson: jsonEncode([
              for (final l in lines.where((l) => l.qty > 0))
                {'product_id': l.product.id, 'qty': l.qty, 'price': l.price, 'sum': l.sum, 'is_bonus': false}
            ]),
          ));
      await db.into(db.outbox).insert(OutboxCompanion.insert(id: id, kind: 'order', payload: jsonEncode(payload), createdAt: now));
    });
    return id;
  }

  Future<String> createPayment({
    required Client client,
    required double amount,
    String? methodId,
    String? orderId,
    String? comment,
  }) async {
    final id = _uuid.v4();
    final now = DateTime.now();
    final payload = {
      'id': id,
      'client_id': client.id,
      'amount': amount,
      'source': 'mobile',
      'paid_at': now.toUtc().toIso8601String(),
      if (methodId != null) 'payment_method_id': methodId,
      if (orderId != null) 'order_id': orderId,
      if (comment != null && comment.trim().isNotEmpty) 'comment': comment.trim(),
    };
    await db.transaction(() async {
      await db.into(db.payments).insert(PaymentsCompanion.insert(
            id: id,
            clientId: client.id,
            orderId: Value(orderId),
            amount: amount,
            status: 'outbox',
            paidAt: now,
            methodId: Value(methodId),
            comment: Value(comment),
          ));
      await db.into(db.outbox).insert(OutboxCompanion.insert(id: id, kind: 'payment', payload: jsonEncode(payload), createdAt: now));
    });
    return id;
  }

  /// Удалить ещё не принятый сервером документ (в очереди или отклонённый).
  Future<void> discard(String id) => db.transaction(() async {
        final n = await (db.delete(db.outbox)..where((o) => o.id.equals(id))).go();
        if (n == 0) return; // уже на сервере — удалять нельзя
        await (db.delete(db.orders)..where((o) => o.id.equals(id))).go();
        await (db.delete(db.payments)..where((o) => o.id.equals(id))).go();
      });

  /// Вернуть отклонённый документ в очередь (например, после того как офис поправил справочник).
  Future<void> retry(String id) => db.transaction(() async {
        await (db.update(db.outbox)..where((o) => o.id.equals(id)))
            .write(const OutboxCompanion(state: Value('pending'), lastError: Value(null)));
        await (db.update(db.orders)..where((o) => o.id.equals(id)))
            .write(const OrdersCompanion(status: Value('outbox'), error: Value(null)));
        await (db.update(db.payments)..where((o) => o.id.equals(id)))
            .write(const PaymentsCompanion(status: Value('outbox'), error: Value(null)));
      });

  Future<bool> isQueued(String id) async =>
      await (db.select(db.outbox)..where((o) => o.id.equals(id))).getSingleOrNull() != null;
}
