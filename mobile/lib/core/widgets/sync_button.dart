import 'package:flutter/material.dart';
import 'package:flutter_bloc/flutter_bloc.dart';

import '../../l10n/l10n_ext.dart';
import '../sync/sync_cubit.dart';
import '../theme/app_colors.dart';

/// Кнопка синхронизации в шапке: крутится во время обмена, показывает число неотправленных документов.
class SyncButton extends StatelessWidget {
  const SyncButton({super.key});

  @override
  Widget build(BuildContext context) {
    return BlocConsumer<SyncCubit, SyncState>(
      listenWhen: (a, b) => a.running && !b.running && b.error != null,
      listener:
          (context, s) =>
              ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text('${context.tr('sync.failed')}: ${s.error}'))),
      builder: (context, s) {
        final count = s.pending + s.failed;
        return IconButton(
          tooltip: context.tr('sync.now'),
          onPressed:
              s.running
                  ? null
                  : () async {
                    final r = await context.read<SyncCubit>().sync();
                    if (r != null && r.error == null && context.mounted) {
                      ScaffoldMessenger.of(context).showSnackBar(
                        SnackBar(
                          content: Text(
                            context.tr(r.rejected > 0 ? 'sync.doneRejected' : 'sync.done', {
                              'sent': r.sent,
                              'rejected': r.rejected,
                            }),
                          ),
                        ),
                      );
                    }
                  },
          icon:
              s.running
                  ? const SizedBox(width: 22, height: 22, child: CircularProgressIndicator(strokeWidth: 2.4))
                  : Badge(
                    isLabelVisible: count > 0,
                    backgroundColor: s.failed > 0 ? AppColors.danger : AppColors.warning,
                    label: Text('$count'),
                    child: const Icon(Icons.sync_rounded),
                  ),
        );
      },
    );
  }
}
