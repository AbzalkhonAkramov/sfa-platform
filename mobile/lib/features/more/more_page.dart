import 'package:flutter/material.dart';
import 'package:flutter_bloc/flutter_bloc.dart';

import '../../core/config.dart';
import '../../core/settings/settings_cubit.dart';
import '../../core/sync/sync_cubit.dart';
import '../../core/theme/app_colors.dart';
import '../../core/widgets/server_url_dialog.dart';
import '../../core/format.dart';
import '../../l10n/l10n_ext.dart';
import '../../l10n/locale_cubit.dart';
import '../../l10n/messages.dart';
import '../auth/auth_bloc.dart';

/// Профиль, синхронизация, язык, сервер, выход.
class MorePage extends StatelessWidget {
  const MorePage({super.key});

  Future<void> _logout(BuildContext context) async {
    final s = context.read<SyncCubit>().state;
    final unsent = s.pending + s.failed;
    final ok = await showDialog<bool>(
      context: context,
      builder:
          (ctx) => AlertDialog(
            title: Text(ctx.tr('more.logoutTitle')),
            content: Text(unsent > 0 ? ctx.tr('more.logoutUnsent', {'n': unsent}) : ctx.tr('more.logoutText')),
            actions: [
              TextButton(onPressed: () => Navigator.pop(ctx, false), child: Text(ctx.tr('common.cancel'))),
              FilledButton(
                style: unsent > 0 ? FilledButton.styleFrom(backgroundColor: AppColors.danger) : null,
                onPressed: () => Navigator.pop(ctx, true),
                child: Text(ctx.tr('more.logout')),
              ),
            ],
          ),
    );
    if (ok == true && context.mounted) context.read<AuthBloc>().add(const AuthLogout());
  }

  @override
  Widget build(BuildContext context) {
    final me = context.watch<AuthBloc>().state.me;
    return Scaffold(
      appBar: AppBar(title: Text(context.tr('nav.more'))),
      body: ListView(
        padding: const EdgeInsets.all(12),
        children: [
          Card(
            child: ListTile(
              leading: const CircleAvatar(child: Icon(Icons.person)),
              title: Text(me?.name ?? '', style: const TextStyle(fontWeight: FontWeight.w700)),
              subtitle: Text(context.tr('role.${me?.kind ?? 'agent'}')),
            ),
          ),
          const SizedBox(height: 10),
          BlocBuilder<SyncCubit, SyncState>(
            builder:
                (context, s) => Card(
                  child: Padding(
                    padding: const EdgeInsets.all(14),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(context.tr('sync.title'), style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 16)),
                        const SizedBox(height: 6),
                        Text('${context.tr('sync.last')}: ${s.lastSync == null ? '—' : dateTime(s.lastSync!)}'),
                        Text(
                          '${context.tr('sync.pending')}: ${s.pending}',
                          style: TextStyle(color: s.pending > 0 ? AppColors.warning : null),
                        ),
                        if (s.failed > 0)
                          Text('${context.tr('sync.rejected')}: ${s.failed}', style: const TextStyle(color: AppColors.danger)),
                        if (s.error != null) Text(s.error!, style: const TextStyle(color: AppColors.danger, fontSize: 12.5)),
                        const SizedBox(height: 10),
                        FilledButton.icon(
                          onPressed: s.running ? null : () => context.read<SyncCubit>().sync(),
                          icon:
                              s.running
                                  ? const SizedBox(
                                    width: 18,
                                    height: 18,
                                    child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white),
                                  )
                                  : const Icon(Icons.sync),
                          label: Text(context.tr('sync.now')),
                        ),
                      ],
                    ),
                  ),
                ),
          ),
          const SizedBox(height: 10),
          Card(
            child: Column(
              children: [
                ListTile(
                  leading: const Icon(Icons.language),
                  title: Text(context.tr('more.language')),
                  trailing: DropdownButton<AppLang>(
                    value: context.watch<LocaleCubit>().state,
                    underline: const SizedBox(),
                    items: [for (final l in AppLang.values) DropdownMenuItem(value: l, child: Text(langLabels[l]!))],
                    onChanged: (l) => l == null ? null : context.read<LocaleCubit>().setLang(l),
                  ),
                ),
                SwitchListTile(
                  secondary: const Icon(Icons.inventory_2_outlined),
                  title: Text(context.tr('more.showStock')),
                  value: context.watch<SettingsCubit>().state.showCatalogStock,
                  onChanged: (v) => context.read<SettingsCubit>().setShowCatalogStock(v),
                ),
                ListTile(
                  leading: const Icon(Icons.dns_outlined),
                  title: Text(context.tr('server.title')),
                  subtitle: Text(AppConfig.baseUrl),
                  onTap: () => showServerUrlDialog(context),
                ),
                ListTile(
                  leading: const Icon(Icons.info_outline),
                  title: Text(context.tr('more.version')),
                  trailing: const Text(AppConfig.appVersion),
                ),
              ],
            ),
          ),
          const SizedBox(height: 10),
          Card(
            child: ListTile(
              leading: const Icon(Icons.logout, color: AppColors.danger),
              title: Text(context.tr('more.logout'), style: const TextStyle(color: AppColors.danger)),
              onTap: () => _logout(context),
            ),
          ),
        ],
      ),
    );
  }
}
