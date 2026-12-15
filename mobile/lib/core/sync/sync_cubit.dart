import 'dart:async';

import 'package:bloc/bloc.dart';
import 'package:equatable/equatable.dart';

import '../db/database.dart';
import '../network/connectivity_service.dart';
import 'sync_service.dart';

class SyncState extends Equatable {
  const SyncState({this.running = false, this.lastSync, this.pending = 0, this.failed = 0, this.error, this.message});

  final bool running;
  final DateTime? lastSync;

  /// Документов в очереди (ждут отправки).
  final int pending;

  /// Отклонены сервером — нужна правка.
  final int failed;
  final String? error;

  /// Итог последней синхронизации для подсказки агенту.
  final String? message;

  SyncState copyWith({
    bool? running,
    DateTime? lastSync,
    int? pending,
    int? failed,
    String? error,
    String? message,
    bool clearError = false,
  }) => SyncState(
    running: running ?? this.running,
    lastSync: lastSync ?? this.lastSync,
    pending: pending ?? this.pending,
    failed: failed ?? this.failed,
    error: clearError ? null : (error ?? this.error),
    message: message ?? this.message,
  );

  @override
  List<Object?> get props => [running, lastSync, pending, failed, error, message];
}

/// Управляет синхронизацией: вручную, после сохранения документа, при появлении сети и раз в 10 минут.
class SyncCubit extends Cubit<SyncState> {
  SyncCubit(this._db, this._sync, this._net) : super(const SyncState());

  final AppDatabase _db;
  final SyncService _sync;
  final ConnectivityService _net;
  StreamSubscription<List<OutboxData>>? _queueSub;
  StreamSubscription<bool>? _netSub;
  Timer? _timer;

  Future<void> start() async {
    final last = await _db.getMeta('last_sync');
    emit(state.copyWith(lastSync: last == null ? null : DateTime.tryParse(last)));
    _queueSub ??= _db.select(_db.outbox).watch().listen((rows) {
      emit(
        state.copyWith(
          pending: rows.where((r) => r.state == 'pending').length,
          failed: rows.where((r) => r.state == 'failed').length,
        ),
      );
    });
    _netSub ??= _net.onStatusChange.listen((online) {
      if (online) sync(quiet: true);
    });
    _timer ??= Timer.periodic(const Duration(minutes: 10), (_) => sync(quiet: true));
  }

  /// Нужна ли первая загрузка (после входа нет данных).
  Future<bool> get hasData async => await _db.getMeta('last_sync') != null;

  Future<SyncResult?> sync({bool quiet = false}) async {
    if (state.running) return null;
    emit(state.copyWith(running: true, clearError: true));
    final r = await _sync.run();
    final last = await _db.getMeta('last_sync');
    emit(
      state.copyWith(
        running: false,
        lastSync: last == null ? null : DateTime.tryParse(last),
        error: quiet ? null : r.error,
        message: r.error == null ? 'ok:${r.sent}:${r.rejected}' : 'err',
      ),
    );
    return r;
  }

  /// Только отправить очередь (после сохранения документа), без загрузки снимка.
  Future<void> pushNow() async {
    if (state.running) return;
    emit(state.copyWith(running: true));
    try {
      await _sync.push();
    } catch (_) {
      // нет сети — документ остаётся в очереди
    }
    emit(state.copyWith(running: false));
  }

  void stop() {
    _queueSub?.cancel();
    _netSub?.cancel();
    _timer?.cancel();
    _queueSub = null;
    _netSub = null;
    _timer = null;
    emit(const SyncState());
  }

  @override
  Future<void> close() {
    stop();
    return super.close();
  }
}
