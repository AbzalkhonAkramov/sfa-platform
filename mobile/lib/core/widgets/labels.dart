import 'package:flutter/material.dart';

import '../../l10n/l10n_ext.dart';
import '../theme/app_colors.dart';
import 'status_pill.dart';

/// Подпись и цвет статуса заказа (включая локальные «в очереди» и «отклонён сервером»).
class OrderStatusPill extends StatelessWidget {
  const OrderStatusPill(this.status, {super.key});

  final String status;

  @override
  Widget build(BuildContext context) =>
      StatusPill(label: context.tr('status.$status'), color: AppColors.orderStatus(status));
}

class PaymentStatusPill extends StatelessWidget {
  const PaymentStatusPill(this.status, {super.key});

  final String status;

  @override
  Widget build(BuildContext context) =>
      StatusPill(label: context.tr('payStatus.$status'), color: AppColors.paymentStatus(status));
}

/// Короткие названия дней недели (1 = Пн).
String weekdayShort(BuildContext context, int d) => context.tr('day.$d');
