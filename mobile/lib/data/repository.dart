import 'dart:convert';
import 'dart:io';

import 'package:drift/drift.dart';
import 'package:path/path.dart' as p;
import 'package:path_provider/path_provider.dart';
import 'package:uuid/uuid.dart';

import '../core/location/location_service.dart';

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
  bool get clientCanCreate => _get('client', 'can_create', true);
  bool get clientRequireLocation => _get('client', 'require_location', true);
  bool get clientRequirePhone => _get('client', 'require_phone', true);
  String get phonePrefix => _get('client', 'phone_prefix', '+998');
  bool get hideOutOfStock => _get('order', 'hide_out_of_stock', false);
  bool get commentRequired => _get('order', 'comment_required', false);
  num get minSum => _get<num>('order', 'min_sum', 0);
  bool get allowShelfReturn => _get('order', 'allow_shelf_return', true);
  bool get allowManualPriceType => _get('order', 'allow_manual_price_type', false);
  bool get shipDateRequired => _get('order', 'ship_date_required', false);
  bool get paymentsAllowed => _get('payment', 'allowed', true);
  int get mandatorySyncHours => _get<num>('sync', 'mandatory_hours', 24).toInt();
  int get geofenceM => _get<num>('visit', 'geofence_m', 250).toInt();
  bool get requireGps => _get('visit', 'require_gps', false);
  int get minVisitMinutes => _get<num>('visit', 'min_minutes', 0).toInt();
  bool get orderRequiresVisit => _get('visit', 'order_requires_visit', false);
  bool get photoRequired => _get('visit', 'photo_required', false);
  int get photoMaxWidth => _get<num>('photo', 'max_width', 1600).toInt();
  int get photoQuality => _get<num>('photo', 'quality', 70).toInt();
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
      (db.select(db.refs)
            ..where((r) => r.kind.equals(kind))
            ..orderBy([(r) => OrderingTerm.asc(r.sort)]))
          .get();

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

  Future<List<Ref>> salePriceTypes() async => [
    for (final r in await refs('price_type'))
      if ((jsonDecode(r.extraJson) as Map)['kind'] != 'purchase') r,
  ];

  // ---------- клиенты ----------
  Stream<List<Client>> watchClients() => (db.select(db.clients)..orderBy([(c) => OrderingTerm.asc(c.name)])).watch();

  Stream<Client?> watchClient(String id) => (db.select(db.clients)..where((c) => c.id.equals(id))).watchSingleOrNull();

  Future<Client?> client(String id) => (db.select(db.clients)..where((c) => c.id.equals(id))).getSingleOrNull();

  // ---------- каталог ----------
  /// Значение warehouseId для «Все склады».
  static const allWarehouses = '*';

  /// Товары с ценой выбранного типа и доступным остатком склада за вычетом неотправленных заказов.
  Future<List<CatalogItem>> catalog({String? priceTypeId, String? warehouseId}) async {
    final products = await (db.select(db.products)..orderBy([(p) => OrderingTerm.asc(p.sort)])).get();
    Map<String, double>? avail;
    if (warehouseId != null) {
      // allWarehouses — сумма по всем складам агента
      final all = warehouseId == allWarehouses;
      avail = {};
      final rows = await (db.select(db.stockRows)..where((s) => all ? const Constant(true) : s.warehouseId.equals(warehouseId))).get();
      for (final s in rows) {
        avail[s.productId] = (avail[s.productId] ?? 0) + s.available;
      }
      final local =
          await (db.select(db.orders)..where(
            (o) =>
                o.status.equals('outbox') &
                (all ? o.warehouseId.isNotNull() : o.warehouseId.equals(warehouseId)) &
                o.kind.isIn(['sale', 'exchange']),
          )).get();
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

  /// Доступный остаток одного товара по каждому складу агента (за вычетом неотправленных заказов).
  Future<Map<String, double>> productStock(String productId) async {
    final m = {for (final w in await warehouses()) w.id: 0.0};
    for (final s in await (db.select(db.stockRows)..where((s) => s.productId.equals(productId))).get()) {
      m[s.warehouseId] = s.available;
    }
    final local =
        await (db.select(db.orders)..where(
          (o) => o.status.equals('outbox') & o.warehouseId.isNotNull() & o.kind.isIn(['sale', 'exchange']),
        )).get();
    for (final o in local) {
      for (final l in (jsonDecode(o.linesJson) as List).cast<Map<String, dynamic>>()) {
        if (l['product_id'] == productId && m.containsKey(o.warehouseId)) {
          m[o.warehouseId!] = m[o.warehouseId!]! - (l['qty'] as num).toDouble();
        }
      }
    }
    return m;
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

  Stream<List<OutboxData>> watchOutbox() => (db.select(db.outbox)..orderBy([(o) => OrderingTerm.asc(o.createdAt)])).watch();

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
    String? visitId,
  }) async {
    final id = _uuid.v4();
    final now = DateTime.now();
    final items = [
      for (final l in lines.where((l) => l.qty > 0))
        {'product_id': l.product.id, 'qty': l.qty, if (kind == 'sale') 'price': l.price},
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
      if (visitId != null) 'visit_id': visitId,
      if (comment != null && comment.trim().isNotEmpty) 'comment': comment.trim(),
      'lines': items,
    };
    final total = lines.fold<double>(0, (s, l) => s + l.sum);
    await db.transaction(() async {
      await db
          .into(db.orders)
          .insert(
            OrdersCompanion.insert(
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
              visitId: Value(visitId),
              linesJson: jsonEncode([
                for (final l in lines.where((l) => l.qty > 0))
                  {'product_id': l.product.id, 'qty': l.qty, 'price': l.price, 'sum': l.sum, 'is_bonus': false},
              ]),
            ),
          );
      await db
          .into(db.outbox)
          .insert(OutboxCompanion.insert(id: id, kind: 'order', payload: jsonEncode(payload), createdAt: now));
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
      await db
          .into(db.payments)
          .insert(
            PaymentsCompanion.insert(
              id: id,
              clientId: client.id,
              orderId: Value(orderId),
              amount: amount,
              status: 'outbox',
              paidAt: now,
              methodId: Value(methodId),
              comment: Value(comment),
            ),
          );
      await db
          .into(db.outbox)
          .insert(OutboxCompanion.insert(id: id, kind: 'payment', payload: jsonEncode(payload), createdAt: now));
    });
    return id;
  }

  /// Удалить ещё не принятый сервером документ (в очереди или отклонённый).
  Future<void> discard(String id) => db.transaction(() async {
    final n = await (db.delete(db.outbox)..where((o) => o.id.equals(id))).go();
    if (n == 0) return; // уже на сервере — удалять нельзя
    await (db.delete(db.orders)..where((o) => o.id.equals(id))).go();
    await (db.delete(db.payments)..where((o) => o.id.equals(id))).go();
    await (db.delete(db.visits)..where((o) => o.id.equals(id))).go();
    await (db.delete(db.clients)..where((o) => o.id.equals(id) & o.syncState.isNotNull())).go();
    final ph = await (db.select(db.photos)..where((o) => o.id.equals(id))).getSingleOrNull();
    if (ph?.localPath != null && File(ph!.localPath!).existsSync()) File(ph.localPath!).deleteSync();
    await (db.delete(db.photos)..where((o) => o.id.equals(id))).go();
  });

  /// Вернуть отклонённый документ в очередь (например, после того как офис поправил справочник).
  Future<void> retry(String id) => db.transaction(() async {
    await (db.update(db.outbox)
      ..where((o) => o.id.equals(id))).write(const OutboxCompanion(state: Value('pending'), lastError: Value(null)));
    await (db.update(db.orders)
      ..where((o) => o.id.equals(id))).write(const OrdersCompanion(status: Value('outbox'), error: Value(null)));
    await (db.update(db.payments)
      ..where((o) => o.id.equals(id))).write(const PaymentsCompanion(status: Value('outbox'), error: Value(null)));
    await (db.update(db.visits)
      ..where((o) => o.id.equals(id))).write(const VisitsCompanion(status: Value('outbox'), error: Value(null)));
    await (db.update(db.clients)..where(
      (o) => o.id.equals(id) & o.syncState.isNotNull(),
    )).write(const ClientsCompanion(syncState: Value('outbox'), syncError: Value(null)));
    await (db.update(db.photos)
      ..where((o) => o.id.equals(id))).write(const PhotosCompanion(status: Value('outbox'), error: Value(null)));
  });

  Future<bool> isQueued(String id) async => await (db.select(db.outbox)..where((o) => o.id.equals(id))).getSingleOrNull() != null;

  // ---------- визиты ----------
  /// Идущий визит (одновременно — только один).
  Stream<Visit?> watchActiveVisit() => (db.select(db.visits)..where((v) => v.status.equals('active'))).watchSingleOrNull();

  Future<Visit?> activeVisit() => (db.select(db.visits)..where((v) => v.status.equals('active'))).getSingleOrNull();

  /// Клиенты, у которых сегодня уже был визит.
  Stream<Set<String>> watchVisitedToday() {
    final now = DateTime.now();
    final start = DateTime(now.year, now.month, now.day);
    return (db.select(db.visits)
      ..where((v) => v.startedAt.isBiggerOrEqualValue(start))).watch().map((rows) => {for (final r in rows) r.clientId});
  }

  Future<Visit> startVisit(Client c, Fix? fix) async {
    if (await activeVisit() != null) throw StateError('Уже идёт визит');
    final id = _uuid.v4();
    await db
        .into(db.visits)
        .insert(
          VisitsCompanion.insert(
            id: id,
            clientId: c.id,
            startedAt: DateTime.now(),
            startLat: Value(fix?.lat),
            startLng: Value(fix?.lng),
            accuracyM: Value(fix?.accuracy.round()),
            distanceM: Value(fix != null && c.lat != null && c.lng != null ? distanceM(fix.lat, fix.lng, c.lat!, c.lng!) : null),
            status: 'active',
          ),
        );
    return (await activeVisit())!;
  }

  /// Отменить начатый визит (ошибочно начат): документы, созданные в нём, остаются.
  Future<void> cancelVisit(String id) => (db.delete(db.visits)..where((v) => v.id.equals(id) & v.status.equals('active'))).go();

  Future<int> visitOrders(String visitId) async =>
      (await (db.select(db.orders)..where((o) => o.visitId.equals(visitId))).get()).length;

  Future<int> visitPhotos(String visitId) async =>
      (await (db.select(db.photos)..where((o) => o.visitId.equals(visitId))).get()).length;

  Future<void> finishVisit(Visit v, {Fix? fix, String? rejectReasonId, String? comment}) async {
    final end = DateTime.now();
    final payload = {
      'id': v.id,
      'client_id': v.clientId,
      'started_at': v.startedAt.toUtc().toIso8601String(),
      'ended_at': end.toUtc().toIso8601String(),
      if (v.startLat != null) 'start_lat': v.startLat,
      if (v.startLng != null) 'start_lng': v.startLng,
      if (fix != null) 'end_lat': fix.lat,
      if (fix != null) 'end_lng': fix.lng,
      if (v.accuracyM != null) 'accuracy_m': v.accuracyM,
      if (rejectReasonId != null) 'reject_reason_id': rejectReasonId,
      if (comment != null && comment.trim().isNotEmpty) 'comment': comment.trim(),
    };
    await db.transaction(() async {
      await (db.update(db.visits)..where((x) => x.id.equals(v.id))).write(
        VisitsCompanion(
          endedAt: Value(end),
          endLat: Value(fix?.lat),
          endLng: Value(fix?.lng),
          rejectReasonId: Value(rejectReasonId),
          comment: Value(comment),
          status: const Value('outbox'),
        ),
      );
      await db
          .into(db.outbox)
          .insert(OutboxCompanion.insert(id: v.id, kind: 'visit', payload: jsonEncode(payload), createdAt: end));
    });
  }

  Stream<List<Visit>> watchVisits({String? clientId}) {
    final q = db.select(db.visits)..orderBy([(o) => OrderingTerm.desc(o.startedAt)]);
    if (clientId != null) q.where((o) => o.clientId.equals(clientId));
    return q.watch();
  }

  // ---------- фото ----------
  Stream<List<Photo>> watchPhotos({String? visitId, String? clientId}) {
    final q = db.select(db.photos)..orderBy([(o) => OrderingTerm.desc(o.takenAt)]);
    if (visitId != null) q.where((o) => o.visitId.equals(visitId));
    if (clientId != null) q.where((o) => o.clientId.equals(clientId));
    return q.watch();
  }

  /// Перенос снимка в папку приложения и постановка в очередь.
  Future<String> addPhoto({
    required Client client,
    required String sourcePath,
    String? visitId,
    String? categoryId,
    Fix? fix,
    Directory? dir,
  }) async {
    final id = _uuid.v4();
    final base = dir ?? Directory(p.join((await getApplicationDocumentsDirectory()).path, 'photos'));
    await base.create(recursive: true);
    final dest = p.join(base.path, '$id.jpg');
    await File(sourcePath).copy(dest);
    final now = DateTime.now();
    final payload = {
      'id': id,
      'client_id': client.id,
      'taken_at': now.toUtc().toIso8601String(),
      if (visitId != null) 'visit_id': visitId,
      if (categoryId != null) 'category_id': categoryId,
      if (fix != null) 'lat': fix.lat,
      if (fix != null) 'lng': fix.lng,
      'local_path': dest,
    };
    await db.transaction(() async {
      await db
          .into(db.photos)
          .insert(
            PhotosCompanion.insert(
              id: id,
              clientId: client.id,
              visitId: Value(visitId),
              categoryId: Value(categoryId),
              takenAt: now,
              lat: Value(fix?.lat),
              lng: Value(fix?.lng),
              localPath: Value(dest),
              status: 'outbox',
            ),
          );
      await db
          .into(db.outbox)
          .insert(OutboxCompanion.insert(id: id, kind: 'photo', payload: jsonEncode(payload), createdAt: now));
    });
    return id;
  }

  // ---------- новый клиент ----------
  /// Клиент создаётся локально (сразу доступен для визита и заказа) и ставится в очередь раньше своих документов.
  Future<Client> createClient({
    required String name,
    required String territoryId,
    required String categoryId,
    String? contactName,
    String? phone,
    String? address,
    String? landmark,
    String? inn,
    String? note,
    Fix? fix,
    List<int> weekdays = const [],
  }) async {
    final id = _uuid.v4();
    String? t(String? s) => (s == null || s.trim().isEmpty) ? null : s.trim();
    final days = weekdays.toSet().toList()..sort();
    final payload = {
      'id': id,
      'name': name.trim(),
      'territory_id': territoryId,
      'category_id': categoryId,
      if (t(contactName) != null) 'contact_name': t(contactName),
      if (t(phone) != null) 'phone': t(phone),
      if (t(address) != null) 'address': t(address),
      if (t(landmark) != null) 'landmark': t(landmark),
      if (t(inn) != null) 'inn': t(inn),
      if (t(note) != null) 'note': t(note),
      if (fix != null) 'lat': double.parse(fix.lat.toStringAsFixed(6)),
      if (fix != null) 'lng': double.parse(fix.lng.toStringAsFixed(6)),
      'weekdays': days,
    };
    await db.transaction(() async {
      await db
          .into(db.clients)
          .insert(
            ClientsCompanion.insert(
              id: id,
              code: '',
              name: name.trim(),
              contactName: Value(t(contactName)),
              phone: Value(t(phone)),
              address: Value(t(address)),
              landmark: Value(t(landmark)),
              lat: Value(fix?.lat),
              lng: Value(fix?.lng),
              territoryId: Value(territoryId),
              categoryId: Value(categoryId),
              status: const Value('pending'),
              weekdays: Value(days.join(',')),
              syncState: const Value('outbox'),
            ),
          );
      await db
          .into(db.outbox)
          .insert(OutboxCompanion.insert(id: id, kind: 'client', payload: jsonEncode(payload), createdAt: DateTime.now()));
    });
    return (await client(id))!;
  }

  /// Похожие клиенты по телефону (последние 7 цифр) или точному названию — чтобы не завести дубль.
  Future<List<Client>> similarClients(String name, String phone) async {
    final digits = phone.replaceAll(RegExp(r'\D'), '');
    final n = name.trim().toLowerCase();
    if (n.length < 3 && digits.length < 7) return [];
    final all = await db.select(db.clients).get();
    return all.where((c) {
      final cd = (c.phone ?? '').replaceAll(RegExp(r'\D'), '');
      final byPhone = digits.length >= 7 && cd.length >= 7 && cd.endsWith(digits.substring(digits.length - 7));
      final byName = n.length >= 3 && c.name.toLowerCase() == n;
      return byPhone || byName;
    }).toList();
  }

  Stream<List<Client>> watchLocalClients() =>
      (db.select(db.clients)
            ..where((c) => c.syncState.isNotNull())
            ..orderBy([(c) => OrderingTerm.asc(c.name)]))
          .watch();
}
