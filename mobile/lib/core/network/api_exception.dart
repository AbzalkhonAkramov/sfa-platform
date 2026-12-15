/// Ошибка API, приведённая к одному виду.
class ApiException implements Exception {
  const ApiException(this.message, {this.statusCode, this.isNetwork = false, this.code});

  final String message;
  final int? statusCode;
  final String? code;

  /// Сервер недоступен (нет ответа) — документ остаётся в очереди до следующей синхронизации.
  final bool isNetwork;

  bool get isUnauthorized => statusCode == 401;

  /// Повторять бессмысленно: сервер отклонил документ (ошибка данных или прав).
  bool get isRejected => !isNetwork && statusCode != null && statusCode! >= 400 && statusCode! < 500 && statusCode != 401;

  @override
  String toString() => message;
}
