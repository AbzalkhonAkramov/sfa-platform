import 'package:flutter/material.dart';
import 'package:flutter_bloc/flutter_bloc.dart';

import '../../core/db/database.dart';
import '../../core/di/injection.dart';
import '../../core/format.dart';
import '../../core/sync/sync_cubit.dart';
import '../../core/theme/app_colors.dart';
import '../../core/widgets/labels.dart';
import '../../data/repository.dart';
import '../../l10n/l10n_ext.dart';

class PaymentTile extends StatelessWidget {
  const PaymentTile({super.key, required this.payment, this.clientName});

  final Payment payment;
  final String? clientName;

  @override
  Widget build(BuildContext context) {
    final p = payment;
    return Card(
      child: ListTile(
        onTap: () => showPaymentSheet(context, p),
        title: Row(
          children: [
            Expanded(
              child: Text(
                '${context.tr('docs.payment')} ${p.number ?? ''}'.trim(),
                style: const TextStyle(fontWeight: FontWeight.w700),
              ),
            ),
            PaymentStatusPill(p.status),
          ],
        ),
        subtitle: Text([if (clientName != null) clientName!, dateTime(p.paidAt)].join(' · ')),
        trailing: Text(sum(p.amount), style: const TextStyle(fontWeight: FontWeight.w700, color: AppColors.success)),
      ),
    );
  }
}

Future<void> showPaymentSheet(BuildContext context, Payment p) async {
  final repo = sl<Repository>();
  final methods = await repo.refNames('payment_method');
  if (!context.mounted) return;
  final local = p.status == 'outbox' || p.status == 'failed';
  await showModalBottomSheet<void>(
    context: context,
    showDragHandle: true,
    builder:
        (ctx) => SafeArea(
          child: Padding(
            padding: const EdgeInsets.fromLTRB(20, 0, 20, 16),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  children: [
                    Expanded(
                      child: Text('${ctx.tr('docs.payment')} ${p.number ?? ''}', style: Theme.of(ctx).textTheme.titleLarge),
                    ),
                    PaymentStatusPill(p.status),
                  ],
                ),
                const SizedBox(height: 8),
                Text(sum(p.amount), style: const TextStyle(fontSize: 22, fontWeight: FontWeight.w800)),
                Text(dateTime(p.paidAt), style: const TextStyle(color: AppColors.neutral)),
                if (p.methodId != null) Text(methods[p.methodId] ?? ''),
                if ((p.comment ?? '').isNotEmpty) Text(p.comment!),
                const SizedBox(height: 8),
                Text(
                  ctx.tr(p.status == 'confirmed' ? 'pay.confirmedNote' : 'pay.unconfirmedNote'),
                  style: const TextStyle(color: AppColors.neutral, fontSize: 12.5),
                ),
                if (p.error != null)
                  Padding(
                    padding: const EdgeInsets.only(top: 8),
                    child: Text('${ctx.tr('doc.rejected')}: ${p.error}', style: const TextStyle(color: AppColors.danger)),
                  ),
                if (local) ...[
                  const SizedBox(height: 14),
                  Row(
                    children: [
                      Expanded(
                        child: OutlinedButton(
                          onPressed: () async {
                            await repo.discard(p.id);
                            if (ctx.mounted) Navigator.pop(ctx);
                          },
                          child: Text(ctx.tr('common.delete'), style: const TextStyle(color: AppColors.danger)),
                        ),
                      ),
                      const SizedBox(width: 10),
                      Expanded(
                        child: FilledButton(
                          onPressed: () async {
                            if (p.status == 'failed') await repo.retry(p.id);
                            if (ctx.mounted) {
                              ctx.read<SyncCubit>().sync();
                              Navigator.pop(ctx);
                            }
                          },
                          child: Text(ctx.tr(p.status == 'failed' ? 'doc.retry' : 'doc.sendNow')),
                        ),
                      ),
                    ],
                  ),
                ],
              ],
            ),
          ),
        ),
  );
}
