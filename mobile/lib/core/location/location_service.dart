import 'dart:math' as math;

import 'package:geolocator/geolocator.dart';

class Fix {
  const Fix(this.lat, this.lng, this.accuracy);

  final double lat;
  final double lng;
  final double accuracy;
}

/// Текущая позиция для визита и фото. null — GPS выключен, нет разрешения или не успели определить.
class LocationService {
  Future<Fix?> current({Duration timeout = const Duration(seconds: 15)}) async {
    try {
      if (!await Geolocator.isLocationServiceEnabled()) return null;
      var perm = await Geolocator.checkPermission();
      if (perm == LocationPermission.denied) perm = await Geolocator.requestPermission();
      if (perm == LocationPermission.denied || perm == LocationPermission.deniedForever) return null;
      final p = await Geolocator.getCurrentPosition(
        locationSettings: LocationSettings(accuracy: LocationAccuracy.high, timeLimit: timeout),
      );
      return Fix(p.latitude, p.longitude, p.accuracy);
    } catch (_) {
      final last = await Geolocator.getLastKnownPosition().catchError((_) => null);
      return last == null ? null : Fix(last.latitude, last.longitude, last.accuracy);
    }
  }
}

/// Расстояние в метрах (та же формула, что на сервере).
int distanceM(double lat1, double lng1, double lat2, double lng2) {
  const r = 6371000.0;
  double rad(double d) => d * math.pi / 180;
  final dp = rad(lat2 - lat1), dl = rad(lng2 - lng1);
  final a = math.pow(math.sin(dp / 2), 2) + math.cos(rad(lat1)) * math.cos(rad(lat2)) * math.pow(math.sin(dl / 2), 2);
  return (2 * r * math.asin(math.sqrt(a))).round();
}
