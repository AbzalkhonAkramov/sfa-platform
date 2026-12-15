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

/// Очередь документов на отправку. id = UUID документа (он же id на сервере — повтор безопасен).
class Outbox extends Table {
  TextColumn get id => text()();

  /// order | payment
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

@DriftDatabase(tables: [Clients, Products, Warehouses, StockRows, Refs, Orders, Payments, Outbox, Meta])
class AppDatabase extends _$AppDatabase {
  AppDatabase() : super(driftDatabase(name: 'agentify'));

  AppDatabase.forTesting(super.e);

  @override
  int get schemaVersion => 1;

  Future<String?> getMeta(String key) async =>
      (await (select(meta)..where((m) => m.key.equals(key))).getSingleOrNull())?.value;

  Future<void> setMeta(String key, String value) =>
      into(meta).insertOnConflictUpdate(MetaCompanion.insert(key: key, value: value));

  /// Всё стереть (выход из аккаунта).
  Future<void> wipe() => transaction(() async {
        for (final t in allTables) {
          await delete(t).go();
        }
      });
}
