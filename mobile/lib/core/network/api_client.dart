import 'package:dio/dio.dart';

import '../config.dart';
import '../storage/token_storage.dart';
import 'api_exception.dart';

/// Обёртка над Dio: подставляет токен, при 401 один раз обновляет сессию по refresh-токену
/// и повторяет запрос; ошибки приводит к [ApiException].
class ApiClient {
  ApiClient(this._tokens)
    : _dio = Dio(
        BaseOptions(
          baseUrl: AppConfig.baseUrl,
          connectTimeout: const Duration(seconds: 15),
          receiveTimeout: const Duration(seconds: 60),
          headers: {'X-Client': 'mobile'},
        ),
      ) {
    _dio.interceptors.add(
      InterceptorsWrapper(
        onRequest: (options, handler) async {
          final token = await _tokens.read();
          if (token != null) options.headers['Authorization'] = 'Bearer $token';
          handler.next(options);
        },
        onError: (e, handler) async {
          final req = e.requestOptions;
          final retriable = e.response?.statusCode == 401 && req.extra['retried'] != true && !req.path.startsWith('/auth/');
          if (retriable && await _refresh()) {
            req.extra['retried'] = true;
            req.headers['Authorization'] = 'Bearer ${await _tokens.read()}';
            try {
              return handler.resolve(await _dio.fetch(req));
            } on DioException catch (e2) {
              return handler.next(e2);
            }
          }
          if (e.response?.statusCode == 401 && !req.path.startsWith('/auth/login')) {
            onSessionLost?.call();
          }
          handler.next(e);
        },
      ),
    );
  }

  final Dio _dio;
  final TokenStorage _tokens;
  Future<bool>? _refreshing;

  /// Вызывается, когда сессию восстановить нельзя (refresh истёк или отозван).
  void Function()? onSessionLost;

  void setBaseUrl(String url) => _dio.options.baseUrl = url;
  String get baseUrl => _dio.options.baseUrl;

  Future<bool> _refresh() => _refreshing ??= _doRefresh().whenComplete(() => _refreshing = null);

  Future<bool> _doRefresh() async {
    final raw = await _tokens.readRefresh();
    if (raw == null) return false;
    try {
      final res = await _dio.post('/auth/refresh', data: {'refresh_token': raw});
      final data = res.data as Map;
      await _tokens.save(data['access_token'] as String, data['refresh_token'] as String?);
      return true;
    } on DioException {
      return false;
    }
  }

  Future<dynamic> get(String path, {Map<String, dynamic>? query}) => _wrap(() => _dio.get(path, queryParameters: query));

  Future<dynamic> post(String path, {Object? data}) => _wrap(() => _dio.post(path, data: data));

  Future<dynamic> postMultipart(String path, FormData data) =>
      _wrap(() => _dio.post(path, data: data, options: Options(sendTimeout: const Duration(minutes: 2))));

  Future<dynamic> patch(String path, {Object? data}) => _wrap(() => _dio.patch(path, data: data));

  Future<dynamic> _wrap(Future<Response<dynamic>> Function() call) async {
    try {
      return (await call()).data;
    } on DioException catch (e) {
      throw _mapError(e);
    }
  }

  ApiException _mapError(DioException e) {
    final status = e.response?.statusCode;
    final data = e.response?.data;
    final isNetwork = e.response == null;
    var message = 'Ошибка сети';
    String? code;
    final detail = data is Map ? data['detail'] : null;
    if (detail is Map) {
      message = '${detail['message'] ?? detail['code'] ?? message}';
      code = detail['code'] as String?;
    } else if (detail is String) {
      message = detail;
    } else if (detail is List) {
      message = detail.map((d) => d is Map ? d['msg'] : d).join(', ');
    } else if (isNetwork) {
      message = 'Нет связи с сервером ${_dio.options.baseUrl}';
    } else if (status != null) {
      message = 'Ошибка сервера $status';
    }
    return ApiException(message, statusCode: status, isNetwork: isNetwork, code: code);
  }
}
