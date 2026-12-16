import 'package:drift/drift.dart';
import 'package:drift_flutter/drift_flutter.dart';

part 'database.g.dart';

/// Клиенты агента (снимок с сервера).
class Clients extends Table {
  TextColumn get id => text()();
  TextColumn get code => text()();
  TextColumn get name => text()();
  TextColumn get legalName => text().nullable()();
  TextColumn get contactName => text().nullable()();
  TextColumn get phone => text().nullable()();
  TextColumn get address => text().nullable()();
  TextColumn get landmark => text().nullable()();
  RealColumn get lat => real().nullable()();
  RealColumn get lng => real().nullable()();
  TextColumn get territoryId => text().nullable()();
  TextColumn get categoryId => text().nullable()();
  TextColumn get priceTypeId => text().nullable()();
  RealColumn get creditLimit => real().withDefault(const Constant(0))();
  TextColumn get status => text().withDefault(const Constant('active'))();

  /// Дни посещения через запятую: «1,4» = Пн, Чт.
  TextColumn get weekdays => text().withDefault(const Constant(''))();

  /// Баланс: минус — клиент должен.
  RealColumn get balance => real().withDefault(const Constant(0))();

  /// JSON [{trade_direction_id, balance}]
  TextColumn get balancesJson => text().withDefault(const Constant('[]'))();

  /// Клиент, добавленный в приложении: outbox — ждёт отправки, failed — отклонён сервером; null — с сервера.
  TextColumn get syncState => text().nullable()();
  TextColumn get syncError => text().nullable()();

  @override
  Set<Column> get primaryKey => {id};
}

class Products extends Table {
  TextColumn get id => text()();
  TextColumn get code => text()();
  TextColumn get name => text()();
  TextColumn get nameUz => text().nullable()();
  TextColumn get categoryId => text().nullable()();
  TextColumn get brandId => text().nullable()();
  TextColumn get directionId => text().nullable()();
  TextColumn get unitId => text().nullable()();
  IntColumn get pcsInBlock => integer().withDefault(const Constant(1))();
  BoolColumn get sellByBlock => boolean().withDefault(const Constant(false))();
  TextColumn get barcodes => text().withDefault(const Constant(''))();

  /// JSON {price_type_id: цена}
  TextColumn get pricesJson => text().withDefault(const Constant('{}'))();
  IntColumn get sort => integer().withDefault(const Constant(0))();

  @override
  Set<Column> get primaryKey => {id};
}

class Warehouses extends Table {
  TextColumn get id => text()();
  TextColumn get name => text()();
  TextColumn get kind => text()();
  TextColumn get directionId => text().nullable()();

  @override
  Set<Column> get primaryKey => {id};
}

/// Доступный остаток (с учётом резерва отправленных заказов) на момент синхронизации.
class StockRows extends Table {
  TextColumn get warehouseId => text()();
  TextColumn get productId => text()();
  RealColumn get available => real()();

  @override
  Set<Column> get primaryKey => {warehouseId, productId};
}

/// Справочники: типы цен, способы оплаты, причины возврата/отказа, направления, категории…
class Refs extends Table {
  TextColumn get kind => text()();
  TextColumn get id => text()();
  TextColumn get name => text()();
  IntColumn get sort => integer().withDefault(const Constant(0))();

  /// Дополнительные атрибуты справочника (kind типа цены, title способа оплаты…) — JSON.
  TextColumn get extraJson => text().withDefault(const Constant('{}'))();

  @override
  Set<Column> get primaryKey => {kind, id};
}

/// Заказы агента: с сервера (последние 30 дней) и созданные на устройстве.
class Orders extends Table {
  TextColumn get id => text()();
  TextColumn get number => text().nullable()();
  TextColumn get kind => text()();

  /// Статус сервера; у неотправленных — outbox, у отклонённых сервером — failed.
  TextColumn get status => text()();
  TextColumn get clientId => text()();
  TextColumn get warehouseId => text().nullable()();
  TextColumn get priceTypeId => text().nullable()();
  TextColumn get returnReasonId => text().nullable()();
  DateTimeColumn get orderedAt => dateTime()();
  DateTimeColumn get shipDate => dateTime().nullable()();
  RealColumn get total => real()();
  TextColumn get comment => text().nullable()();

  /// JSON [{product_id, qty, price, sum, is_bonus}]
  TextColumn get linesJson => text()();
  TextColumn get violations => text().withDefault(const Constant(''))();
  TextColumn get error => text().nullable()();
  TextColumn get visitId => text().nullable()();

  @override
  Set<Column> get primaryKey => {id};
}

/// Визиты: идущий (active), ждущий отправки (outbox), отправленный (sent), отклонённый (failed).
class Visits extends Table {
  TextColumn get id => text()();
  TextColumn get clientId => text()();
  DateTimeColumn get startedAt => dateTime()();
  DateTimeColumn get endedAt => dateTime().nullable()();
  RealColumn get startLat => real().nullable()();
  RealColumn get startLng => real().nullable()();
  RealColumn get endLat => real().nullable()();
  RealColumn get endLng => real().nullable()();
  IntColumn get accuracyM => integer().nullable()();

  /// Расстояние до точки клиента при начале визита (если известны обе координаты).
  IntColumn get distanceM => integer().nullable()();
  TextColumn get rejectReasonId => text().nullable()();
  TextColumn get comment => text().nullable()();
  TextColumn get status => text()();
  TextColumn get error => text().nullable()();

  @override
  Set<Column> get primaryKey => {id};
}

/// Фото фотоотчёта. Файл лежит в папке приложения до успешной отправки.
class Photos extends Table {
  TextColumn get id => text()();
  TextColumn get clientId => text()();
  TextColumn get visitId => text().nullable()();
  TextColumn get categoryId => text().nullable()();
  DateTimeColumn get takenAt => dateTime()();
  RealColumn get lat => real().nullable()();
  RealColumn get lng => real().nullable()();
  TextColumn get localPath => text().nullable()();
  TextColumn get status => text()();
  TextColumn get error => text().nullable()();

  @override
  Set<Column> get primaryKey => {id};
}

class Payments extends Table {
  TextColumn get id => text()();
  TextColumn get number => text().nullable()();
  TextColumn get clientId => text()();
  TextColumn get orderId => text().nullable()();
  RealColumn get amount => real()();
  TextColumn get status => text()();
  DateTimeColumn get paidAt => dateTime()();
  TextColumn get methodId => text().nullable()();
  TextColumn get comment => text().nullable()();
  TextColumn get error => text().nullable()();

  @override
  Set<Column> get primaryKey => {id};
}

/// Очередь документов на отправку (client | order | payment | visit | photo). id = UUID документа (он же id на сервере — повтор безопасен).
class Outbox extends Table {
  TextColumn get id => text()();

  /// client | order | payment | visit | photo
  TextColumn get kind => text()();
  TextColumn get payload => text()();
  DateTimeColumn get createdAt => dateTime()();
  IntColumn get attempts => integer().withDefault(const Constant(0))();

  /// pending — ждёт отправки; failed — сервер отклонил, нужна правка агентом.
  TextColumn get state => text().withDefault(const Constant('pending'))();
  TextColumn get lastError => text().nullable()();

  @override
  Set<Column> get primaryKey => {id};
}

class Meta extends Table {
  TextColumn get key => text()();
  TextColumn get value => text()();

  @override
  Set<Column> get primaryKey => {key};
}

@DriftDatabase(tables: [Clients, Products, Warehouses, StockRows, Refs, Orders, Visits, Photos, Payments, Outbox, Meta])
class AppDatabase extends _$AppDatabase {
  AppDatabase() : super(driftDatabase(name: 'agentify'));

  AppDatabase.forTesting(super.e);

  @override
  int get schemaVersion => 4;

  @override
  MigrationStrategy get migration => MigrationStrategy(
    onUpgrade: (m, from, to) async {
      if (from < 2) {
        await m.addColumn(orders, orders.visitId);
        await m.createTable(visits);
        await m.createTable(photos);
      }
      if (from < 3) {
        await m.addColumn(clients, clients.syncState);
        await m.addColumn(clients, clients.syncError);
      }
      if (from < 4) {
        await m.addColumn(products, products.unitId);
      }
    },
  );

  Future<String?> getMeta(String key) async => (await (select(meta)..where((m) => m.key.equals(key))).getSingleOrNull())?.value;

  Future<void> setMeta(String key, String value) =>
      into(meta).insertOnConflictUpdate(MetaCompanion.insert(key: key, value: value));

  /// Всё стереть (выход из аккаунта).
  Future<void> wipe() => transaction(() async {
    for (final t in allTables) {
      await delete(t).go();
    }
  });
}
