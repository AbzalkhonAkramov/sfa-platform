import 'package:flutter/material.dart';
import 'package:flutter_bloc/flutter_bloc.dart';

import '../../core/db/database.dart';
import '../../core/di/injection.dart';
import '../../core/format.dart';
import '../../core/sync/sync_cubit.dart';
import '../../core/theme/app_colors.dart';
import '../../core/widgets/status_pill.dart';
import '../../data/repository.dart';
import '../../l10n/l10n_ext.dart';

Color _color(String s) => switch (s) {
  'active' => AppColors.success,
  'sent' => AppColors.brand,
  'failed' => AppColors.danger,
  _ => AppColors.warning,
};

/// Строка визита: клиент, время, длительность, статус отправки. У отклонённых — повтор и удаление.
class VisitTile extends StatelessWidget {
  const VisitTile({super.key, required this.visit, this.clientName});

  final Visit visit;
  final String? clientName;

  @override
  Widget build(BuildContext context) {
    final v = visit;
    final mins = (v.endedAt ?? DateTime.now()).difference(v.startedAt).inMinutes;
    return Card(
      child: ListTile(
        onTap: v.status == 'failed' || v.status == 'outbox' ? () => _sheet(context) : null,
        title: Row(
          children: [
            Expanded(child: Text(clientName ?? context.tr('docs.visit'), style: const TextStyle(fontWeight: FontWeight.w700))),
            StatusPill(label: context.tr('visitStatus.${v.status}'), color: _color(v.status)),
          ],
        ),
        subtitle: Text(
          [
            dateTime(v.startedAt),
            context.tr('visit.minutes', {'n': mins}),
            if (v.rejectReasonId != null) context.tr('visit.refusal'),
            if (v.error != null) v.error!,
          ].join(' · '),
        ),
      ),
    );
  }

  Future<void> _sheet(BuildContext context) async {
    final repo = sl<Repository>();
    await showModalBottomSheet<void>(
      context: context,
      showDragHandle: true,
      builder:
          (ctx) => SafeArea(
            child: Padding(
              padding: const EdgeInsets.fromLTRB(20, 0, 20, 16),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Text(clientName ?? '', style: Theme.of(ctx).textTheme.titleLarge),
                  if (visit.error != null)
                    Padding(
                      padding: const EdgeInsets.only(top: 8),
                      child: Text('${ctx.tr('doc.rejected')}: ${visit.error}', style: const TextStyle(color: AppColors.danger)),
                    ),
                  const SizedBox(height: 14),
                  Row(
                    children: [
                      Expanded(
                        child: OutlinedButton(
                          onPressed: () async {
                            await repo.discard(visit.id);
                            if (ctx.mounted) Navigator.pop(ctx);
                          },
                          child: Text(ctx.tr('common.delete'), style: const TextStyle(color: AppColors.danger)),
                        ),
                      ),
                      const SizedBox(width: 10),
                      Expanded(
                        child: FilledButton(
                          onPressed: () async {
                            if (visit.status == 'failed') await repo.retry(visit.id);
                            if (ctx.mounted) {
                              ctx.read<SyncCubit>().sync();
                              Navigator.pop(ctx);
                            }
                          },
                          child: Text(ctx.tr(visit.status == 'failed' ? 'doc.retry' : 'doc.sendNow')),
                        ),
                      ),
                    ],
                  ),
                ],
              ),
            ),
          ),
    );
  }
}
