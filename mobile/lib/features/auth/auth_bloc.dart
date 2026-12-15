import 'package:drift/drift.dart';
import 'package:bloc/bloc.dart';
import 'package:equatable/equatable.dart';

import '../../core/db/database.dart';
import '../../core/network/api_client.dart';
import '../../core/network/api_exception.dart';
import '../../core/storage/token_storage.dart';
import '../../core/sync/sync_service.dart';
import '../../data/repository.dart';

enum AuthStatus { initial, loading, authenticated, mustChangePassword, unauthenticated }

class AuthState extends Equatable {
  const AuthState(this.status, {this.me, this.error, this.login});

  final AuthStatus status;
  final Me? me;
  final String? error;
  final String? login;

  @override
  List<Object?> get props => [status, me?.employeeId, error, login];
}

sealed class AuthEvent {
  const AuthEvent();
}

class AuthCheck extends AuthEvent {
  const AuthCheck();
}

class AuthLogin extends AuthEvent {
  const AuthLogin(this.login, this.password);
  final String login;
  final String password;
}

class AuthChangePassword extends AuthEvent {
  const AuthChangePassword(this.current, this.next);
  final String current;
  final String next;
}

class AuthLogout extends AuthEvent {
  const AuthLogout();
}

class AuthSessionLost extends AuthEvent {
  const AuthSessionLost();
}

/// Вход агента. После входа загружается снимок данных; дальше приложение работает и без сети.
/// Если сессия истекла, локальная база (и неотправленные документы) сохраняется до повторного входа того же агента.
class AuthBloc extends Bloc<AuthEvent, AuthState> {
  AuthBloc(this._api, this._tokens, this._db, this._sync, this._repo) : super(const AuthState(AuthStatus.initial)) {
    _api.onSessionLost = () => add(const AuthSessionLost());
    on<AuthCheck>(_check);
    on<AuthLogin>(_login);
    on<AuthChangePassword>(_changePassword);
    on<AuthLogout>(_logout);
    on<AuthSessionLost>(_lost);
  }

  final ApiClient _api;
  final TokenStorage _tokens;
  final AppDatabase _db;
  final SyncService _sync;
  final Repository _repo;

  Future<void> _check(AuthCheck e, Emitter<AuthState> emit) async {
    final me = await _repo.me();
    if (await _tokens.read() != null && me != null) {
      emit(AuthState(AuthStatus.authenticated, me: me));
    } else {
      emit(const AuthState(AuthStatus.unauthenticated));
    }
  }

  Future<void> _login(AuthLogin e, Emitter<AuthState> emit) async {
    emit(AuthState(AuthStatus.loading, login: e.login));
    try {
      final res = await _api.post('/auth/login', data: {'login': e.login.trim(), 'password': e.password}) as Map;
      await _tokens.save(res['access_token'] as String, res['refresh_token'] as String?);
      // другой пользователь на этом устройстве — локальные данные прежнего не показываем
      final prev = await _db.getMeta('login');
      if (prev != null && prev.toLowerCase() != e.login.trim().toLowerCase()) {
        if (await _db.outbox.count().getSingle() > 0) {
          await _tokens.clear();
          emit(
            AuthState(
              AuthStatus.unauthenticated,
              error: 'На устройстве есть неотправленные документы агента «$prev». Войдите под ним и синхронизируйтесь.',
            ),
          );
          return;
        }
        await _db.wipe();
      }
      await _db.setMeta('login', e.login.trim());
      if (res['must_change_password'] == true) {
        emit(AuthState(AuthStatus.mustChangePassword, login: e.login.trim()));
        return;
      }
      await _afterLogin(emit);
    } on ApiException catch (err) {
      emit(AuthState(AuthStatus.unauthenticated, error: err.message, login: e.login));
    }
  }

  Future<void> _changePassword(AuthChangePassword e, Emitter<AuthState> emit) async {
    final login = state.login;
    emit(AuthState(AuthStatus.loading, login: login));
    try {
      await _api.post('/auth/change-password', data: {'current_password': e.current, 'new_password': e.next});
      // смена пароля завершает сессии — входим заново новым паролем
      final res = await _api.post('/auth/login', data: {'login': login, 'password': e.next}) as Map;
      await _tokens.save(res['access_token'] as String, res['refresh_token'] as String?);
      await _afterLogin(emit);
    } on ApiException catch (err) {
      emit(AuthState(AuthStatus.mustChangePassword, error: err.message, login: login));
    }
  }

  Future<void> _afterLogin(Emitter<AuthState> emit) async {
    try {
      await _sync.pull();
    } on ApiException catch (err) {
      await _tokens.clear();
      emit(AuthState(AuthStatus.unauthenticated, error: err.message));
      return;
    }
    emit(AuthState(AuthStatus.authenticated, me: await _repo.me()));
  }

  Future<void> _logout(AuthLogout e, Emitter<AuthState> emit) async {
    try {
      final raw = await _tokens.readRefresh();
      if (raw != null) await _api.post('/auth/logout', data: {'refresh_token': raw});
    } on ApiException {
      // нет сети — токен истечёт сам
    }
    await _tokens.clear();
    await _db.wipe();
    emit(const AuthState(AuthStatus.unauthenticated));
  }

  Future<void> _lost(AuthSessionLost e, Emitter<AuthState> emit) async {
    if (state.status != AuthStatus.authenticated) return;
    await _tokens.clear();
    emit(
      AuthState(
        AuthStatus.unauthenticated,
        error: 'Сессия истекла — войдите снова. Неотправленные документы сохранены.',
        login: await _db.getMeta('login'),
      ),
    );
  }
}
