import 'package:shared_preferences/shared_preferences.dart';
import 'package:uuid/uuid.dart';

/// Токены сессии (access + refresh) и постоянный идентификатор устройства.
class TokenStorage {
  static const _kAccess = 'access_token';
  static const _kRefresh = 'refresh_token';
  static const _kDevice = 'device_id';

  String? _access;
  String? _refresh;

  Future<void> save(String access, String? refresh) async {
    _access = access;
    final prefs = await SharedPreferences.getInstance();
    await prefs.setString(_kAccess, access);
    if (refresh != null) {
      _refresh = refresh;
      await prefs.setString(_kRefresh, refresh);
    }
  }

  Future<String?> read() async {
    if (_access != null) return _access;
    final prefs = await SharedPreferences.getInstance();
    return _access = prefs.getString(_kAccess);
  }

  Future<String?> readRefresh() async {
    if (_refresh != null) return _refresh;
    final prefs = await SharedPreferences.getInstance();
    return _refresh = prefs.getString(_kRefresh);
  }

  Future<String> deviceId() async {
    final prefs = await SharedPreferences.getInstance();
    var id = prefs.getString(_kDevice);
    if (id == null) {
      id = const Uuid().v4();
      await prefs.setString(_kDevice, id);
    }
    return id;
  }

  Future<void> clear() async {
    _access = null;
    _refresh = null;
    final prefs = await SharedPreferences.getInstance();
    await prefs.remove(_kAccess);
    await prefs.remove(_kRefresh);
  }
}
