import 'dart:convert';
import 'dart:io' show Platform;

import 'dart:io' show File;

import 'package:dio/dio.dart' show DioMediaType, FormData, MultipartFile;
import 'package:drift/drift.dart';
import 'package:flutter/foundation.dart' show kIsWeb;

import '../config.dart';
import '../db/database.dart';
import '../network/api_client.dart';
import '../network/api_exception.dart';
import '../storage/token_storage.dart';

class SyncResult {
  const SyncResult({this.sent = 0, this.rejected = 0, this.error, this.pulled = false});

  final int sent;
  final int rejected;
  final bool pulled;

  /// Ошибка связи/сервера — синхронизация не завершена (документы остались в очереди).
  final String? error;
}

/// Синхронизация: сначала отправляем очередь (заказы, оплаты), потом забираем свежий снимок данных
/// и сообщаем серверу о результате. Справочники — «сервер прав»: локальные заменяются целиком.
class SyncService {
  SyncService(this._db, this._api, this._tokens);

  final AppDatabase _db;
  final ApiClient _api;
  final TokenStorage _tokens;

  static const _paths = {
    'client': '/sync/clients',
    'order': '/orders',
    'payment': '/payments',
    'visit': '/field/visits',
    'photo': '/field/photos',
  };

  Future<SyncResult> run() async {
    var sent = 0;
    var rejected = 0;
    try {
      final r = await push();
      sent = r.$1;
      rejected = r.$2;
      await pull();
      await _status();
      return SyncResult(sent: sent, rejected: rejected, pulled: true);
    } on ApiException catch (e) {
      return SyncResult(sent: sent, rejected: rejected, error: e.message);
    }
  }

  /// Отправляет документы по порядку создания. Сетевая ошибка прерывает отправку (остальное — в следующий раз);
  /// отказ сервера помечает документ как failed — агент исправит или удалит его.
  Future<(int, int)> push() async {
    final queue =
        await (_db.select(_db.outbox)
              ..where((o) => o.state.equals('pending'))
              ..orderBy([(o) => OrderingTerm.asc(o.createdAt)]))
            .get();
    var sent = 0;
    var rejected = 0;
    for (final doc in queue) {
      try {
        final body = jsonDecode(doc.payload) as Map<String, dynamic>;
        final res = doc.kind == 'photo' ? await _sendPhoto(body) : await _api.post(_paths[doc.kind]!, data: body);
        await _db.transaction(() async {
          await (_db.delete(_db.outbox)..where((o) => o.id.equals(doc.id))).go();
          await _markSent(doc.kind, res as Map<String, dynamic>);
        });
        sent++;
      } on ApiException catch (e) {
        if (!e.isRejected) rethrow;
        rejected++;
        await _db.transaction(() async {
          await (_db.update(_db.outbox)..where(
            (o) => o.id.equals(doc.id),
          )).write(OutboxCompanion(state: const Value('failed'), lastError: Value(e.message), attempts: Value(doc.attempts + 1)));
          if (doc.kind == 'order') {
            await (_db.update(_db.orders)
              ..where((o) => o.id.equals(doc.id))).write(OrdersCompanion(status: const Value('failed'), error: Value(e.message)));
          } else if (doc.kind == 'client') {
            await (_db.update(_db.clients)..where(
              (o) => o.id.equals(doc.id),
            )).write(ClientsCompanion(syncState: const Value('failed'), syncError: Value(e.message)));
          } else if (doc.kind == 'visit') {
            await (_db.update(_db.visits)
              ..where((o) => o.id.equals(doc.id))).write(VisitsCompanion(status: const Value('failed'), error: Value(e.message)));
          } else if (doc.kind == 'photo') {
            await (_db.update(_db.photos)
              ..where((o) => o.id.equals(doc.id))).write(PhotosCompanion(status: const Value('failed'), error: Value(e.message)));
          } else {
            await (_db.update(_db.payments)..where(
              (o) => o.id.equals(doc.id),
            )).write(PaymentsCompanion(status: const Value('failed'), error: Value(e.message)));
          }
        });
      }
    }
    return (sent, rejected);
  }

  Future<Map<String, dynamic>> _sendPhoto(Map<String, dynamic> body) async {
    final path = body.remove('local_path') as String?;
    final file = path == null ? null : File(path);
    if (file == null || !file.existsSync()) {
      throw const ApiException('Файл фото не найден на устройстве', statusCode: 400);
    }
    final form = FormData.fromMap({
      for (final e in body.entries)
        if (e.value != null) e.key: '${e.value}',
      'file': await MultipartFile.fromFile(path!, filename: '${body['id']}.jpg', contentType: DioMediaType('image', 'jpeg')),
    });
    return (await _api.postMultipart('/field/photos', form)) as Map<String, dynamic>;
  }

  Future<void> _markSent(String kind, Map<String, dynamic> j) async {
    final id = j['id'] as String;
    if (kind == 'client') {
      // сервер присвоил код и статус «Ждёт проверки»
      await (_db.update(_db.clients)..where((o) => o.id.equals(id))).write(
        ClientsCompanion(
          code: Value(j['code'] ?? ''),
          status: Value(j['status'] ?? 'pending'),
          syncState: const Value(null),
          syncError: const Value(null),
        ),
      );
      return;
    }
    if (kind == 'visit') {
      await (_db.update(_db.visits)
        ..where((o) => o.id.equals(id))).write(const VisitsCompanion(status: Value('sent'), error: Value(null)));
      return;
    }
    if (kind == 'photo') {
      final row = await (_db.select(_db.photos)..where((o) => o.id.equals(id))).getSingleOrNull();
      final p = row?.localPath;
      if (p != null && File(p).existsSync()) File(p).deleteSync(); // на сервере уже есть — место на телефоне освобождаем
      await (_db.update(_db.photos)..where(
        (o) => o.id.equals(id),
      )).write(const PhotosCompanion(status: Value('sent'), localPath: Value(null), error: Value(null)));
      return;
    }
    if (kind == 'order') {
      await (_db.update(_db.orders)..where((o) => o.id.equals(id))).write(
        OrdersCompanion(
          number: Value(j['number'] as String?),
          status: Value(j['status'] as String),
          total: Value(_d(j['total'])),
          error: const Value(null),
        ),
      );
    } else {
      await (_db.update(_db.payments)..where((o) => o.id.equals(id))).write(
        PaymentsCompanion(number: Value(j['number'] as String?), status: Value(j['status'] as String), error: const Value(null)),
      );
    }
  }

  Future<void> pull() async {
    final data = await _api.get('/sync/pull') as Map<String, dynamic>;
    await applySnapshot(_db, data);
  }

  Future<void> _status() async {
    final pending = await _db.outbox.count().getSingle();
    await _api.post(
      '/sync/status',
      data: {
        'device_id': await _tokens.deviceId(),
        'device': kIsWeb ? 'web' : Platform.operatingSystem,
        'app_version': AppConfig.appVersion,
        'pending': pending,
      },
    );
  }
}

double _d(Object? v) => v == null ? 0 : (v is num ? v.toDouble() : double.tryParse('$v') ?? 0);
double? _dn(Object? v) => v == null ? null : _d(v);
DateTime _dt(Object? v) => DateTime.parse(v as String).toLocal();

/// Применяет снимок сервера. Документы, которые ещё в очереди (или отклонены), остаются как есть.
Future<void> applySnapshot(AppDatabase db, Map<String, dynamic> data) async {
  final keep = (await db.select(db.outbox).get()).map((o) => o.id).toSet();
  await db.transaction(() async {
    // клиенты, добавленные в приложении и ещё не принятые сервером, остаются
    await (db.delete(db.clients)..where((c) => c.id.isNotIn(keep))).go();
    await db.delete(db.products).go();
    await db.delete(db.warehouses).go();
    await db.delete(db.stockRows).go();
    await db.delete(db.refs).go();
    await (db.delete(db.orders)..where((o) => o.id.isNotIn(keep))).go();
    await (db.delete(db.payments)..where((o) => o.id.isNotIn(keep))).go();
    // визиты: идущий и неотправленные остаются, отправленные заменяются данными сервера
    await (db.delete(db.visits)..where((v) => v.id.isNotIn(keep) & v.status.isNotIn(['active']))).go();

    await db.batch((b) {
      b.insertAll(db.clients, [
        for (final c in (data['clients'] as List).cast<Map<String, dynamic>>())
          if (!keep.contains(c['id']))
            ClientsCompanion.insert(
              id: c['id'],
              code: c['code'] ?? '',
              name: c['name'],
              legalName: Value(c['legal_name']),
              contactName: Value(c['contact_name']),
              phone: Value(c['phone']),
              address: Value(c['address']),
              landmark: Value(c['landmark']),
              lat: Value(_dn(c['lat'])),
              lng: Value(_dn(c['lng'])),
              territoryId: Value(c['territory_id']),
              categoryId: Value(c['category_id']),
              priceTypeId: Value(c['price_type_id']),
              creditLimit: Value(_d(c['credit_limit'])),
              status: Value(c['status'] ?? 'active'),
              weekdays: Value((c['weekdays'] as List? ?? []).join(',')),
              balance: Value(_d(c['balance'])),
              balancesJson: Value(jsonEncode(c['balances'] ?? [])),
            ),
      ], mode: InsertMode.insertOrReplace);
      var n = 0;
      b.insertAll(db.products, [
        for (final p in (data['products'] as List).cast<Map<String, dynamic>>())
          ProductsCompanion.insert(
            id: p['id'],
            code: p['code'] ?? '',
            name: p['name'],
            nameUz: Value(p['name_uz']),
            categoryId: Value(p['category_id']),
            brandId: Value(p['brand_id']),
            directionId: Value(p['trade_direction_id']),
            unitId: Value(p['unit_id']),
            pcsInBlock: Value((p['pcs_in_block'] as num?)?.toInt() ?? 1),
            sellByBlock: Value(p['sell_by_block'] == true),
            barcodes: Value((p['barcodes'] as List? ?? []).join(',')),
            pricesJson: Value(jsonEncode(p['prices'] ?? {})),
            sort: Value(n++),
          ),
      ]);
      b.insertAll(db.warehouses, [
        for (final w in (data['warehouses'] as List).cast<Map<String, dynamic>>())
          WarehousesCompanion.insert(id: w['id'], name: w['name'], kind: w['kind'], directionId: Value(w['trade_direction_id'])),
      ]);
      b.insertAll(db.stockRows, [
        for (final s in (data['stock'] as List).cast<Map<String, dynamic>>())
          StockRowsCompanion.insert(warehouseId: s['warehouse_id'], productId: s['product_id'], available: _d(s['available'])),
      ]);
      final refs = (data['refs'] as Map<String, dynamic>);
      for (final e in refs.entries) {
        var i = 0;
        b.insertAll(db.refs, [
          for (final r in (e.value as List).cast<Map<String, dynamic>>())
            RefsCompanion.insert(
              kind: e.key,
              id: r['id'],
              name: r['name'],
              sort: Value(i++),
              extraJson: Value(jsonEncode(Map.of(r)..removeWhere((k, _) => k == 'id' || k == 'name'))),
            ),
        ]);
      }
      b.insertAll(db.orders, [
        for (final o in (data['orders'] as List).cast<Map<String, dynamic>>())
          if (!keep.contains(o['id']))
            OrdersCompanion.insert(
              id: o['id'],
              number: Value(o['number']),
              kind: o['kind'],
              status: o['status'],
              clientId: o['client_id'],
              warehouseId: Value(o['warehouse_id']),
              priceTypeId: Value(o['price_type_id']),
              orderedAt: _dt(o['ordered_at']),
              shipDate: Value(o['ship_date'] == null ? null : DateTime.parse(o['ship_date'])),
              total: _d(o['total']),
              comment: Value(o['comment']),
              linesJson: jsonEncode(o['lines'] ?? []),
              visitId: Value(o['visit_id']),
              violations: Value((o['violations'] as List? ?? []).join('\n')),
            ),
      ], mode: InsertMode.insertOrReplace);
      b.insertAll(db.visits, [
        for (final v in (data['visits'] as List? ?? []).cast<Map<String, dynamic>>())
          if (!keep.contains(v['id']))
            VisitsCompanion.insert(
              id: v['id'],
              clientId: v['client_id'],
              startedAt: _dt(v['started_at']),
              endedAt: Value(_dt(v['ended_at'])),
              rejectReasonId: Value(v['reject_reason_id']),
              status: 'sent',
            ),
      ], mode: InsertMode.insertOrIgnore);
      b.insertAll(db.payments, [
        for (final p in (data['payments'] as List).cast<Map<String, dynamic>>())
          if (!keep.contains(p['id']))
            PaymentsCompanion.insert(
              id: p['id'],
              number: Value(p['number']),
              clientId: p['client_id'],
              orderId: Value(p['order_id']),
              amount: _d(p['amount']),
              status: p['status'],
              paidAt: _dt(p['paid_at']),
              methodId: Value(p['payment_method_id']),
              comment: Value(p['comment']),
            ),
      ], mode: InsertMode.insertOrReplace);
    });
    await db.setMeta('me', jsonEncode(data['me']));
    await db.setMeta('config', jsonEncode(data['config']));
    await db.setMeta('last_sync', DateTime.now().toIso8601String());
  });
}
