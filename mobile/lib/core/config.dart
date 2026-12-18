import 'dart:io' show Platform;

import 'package:flutter/foundation.dart' show kIsWeb;

/// Адрес API. Порядок: значение, введённое в приложении (ServerConfig) →
/// `--dart-define=API_BASE_URL=...` (релиз: https://abzalxon.me) → адрес по умолчанию для эмулятора.
class AppConfig {
  static const String _override = String.fromEnvironment('API_BASE_URL');
  static const String appVersion = '0.3.0';

  static String? _runtime;

  static void setRuntimeBase(String? url) {
    final u = url?.trim();
    _runtime = (u == null || u.isEmpty) ? null : _normalize(u);
  }

  /// Пользователь может ввести адрес сервера без `/api` — добавим сами.
  static String _normalize(String u) {
    var s = u.replaceAll(RegExp(r'/+$'), '');
    if (!s.endsWith('/api')) s = '$s/api';
    return s;
  }

  static bool get hasRuntimeBase => _runtime != null;

  static String get defaultBase {
    if (_override.isNotEmpty) return _normalize(_override);
    final host = (!kIsWeb && Platform.isAndroid) ? '10.0.2.2' : 'localhost';
    return 'http://$host:8000/api';
  }

  static String get baseUrl => _runtime ?? defaultBase;
}
