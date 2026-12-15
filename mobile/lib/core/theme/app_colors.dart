import 'package:flutter/material.dart';

/// Brand + semantic colours for the agent app. The Material theme is seeded from
/// [brand]; these extra tokens cover states the ColorScheme doesn't express
/// (success / warning / info) and the order/invoice status accents.
abstract final class AppColors {
  static const brand = Color(0xFF3B4FD9); // акцент Agentify
  static const brandDark = Color(0xFF12161F); // навигация

  static const success = Color(0xFF16A34A); // green-600
  static const warning = Color(0xFFF59E0B); // amber-500
  static const danger = Color(0xFFDC2626); // red-600
  static const info = Color(0xFF2563EB);
  static const neutral = Color(0xFF64748B); // slate-500

  static const surfaceSoft = Color(0xFFF6F8FB); // page background
  static const line = Color(0xFFE7ECF3); // hairline dividers/borders

  /// Цвет статуса заказа.
  static Color orderStatus(String s) {
    switch (s) {
      case 'pending_approval':
        return const Color(0xFFEA580C);
      case 'shipped':
        return info;
      case 'delivered':
        return success;
      case 'returned':
        return const Color(0xFF7C3AED);
      case 'cancelled':
      case 'rejected':
        return neutral;
      case 'draft':
        return neutral;
      case 'outbox':
        return warning;
      case 'failed':
        return danger;
      default:
        return brand; // new
    }
  }

  static Color paymentStatus(String s) => switch (s) {
        'confirmed' => success,
        'rejected' || 'cancelled' => neutral,
        'failed' => danger,
        _ => warning,
      };
}
