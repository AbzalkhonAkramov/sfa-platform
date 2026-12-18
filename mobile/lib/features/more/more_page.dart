import 'package:flutter/material.dart';
import 'package:flutter_bloc/flutter_bloc.dart';

import '../../core/config.dart';
import '../../core/db/database.dart';
import '../../core/di/injection.dart';
import '../../core/format.dart';
import '../../core/settings/settings_cubit.dart';
import '../../core/sync/sync_cubit.dart';
import '../../core/theme/app_colors.dart';
import '../../core/widgets/server_url_dialog.dart';
import '../../core/widgets/state_views.dart';
import '../../core/widgets/ui.dart';
import '../../data/repository.dart';
import '../../l10n/l10n_ext.dart';
import '../../l10n/locale_cubit.dart';
import '../../l10n/messages.dart';
import '../auth/auth_bloc.dart';
import '../orders/documents_page.dart';

/// Вкладка «Еще»: профиль и разделы — продажи, финансы, прочее.
class MorePage extends StatefulWidget {
  const MorePage({super.key});

  @override
  State<MorePage> createState() => _MorePageState();
}

class _MorePageState extends State<MorePage> {
  bool _showBalance = true;

  @override
  void initState() {
    super.initState();
    sl<Repository>().config().then((c) => mounted ? setState(() => _showBalance = c.showBalance) : null);
  }

  void _go(Widget page) => Navigator.of(context).push(MaterialPageRoute(builder: (_) => page));

  @override
  Widget build(BuildContext context) {
    final me = context.watch<AuthBloc>().state.me;
    final host = Uri.tryParse(AppConfig.baseUrl)?.host ?? AppConfig.baseUrl;
    return Scaffold(
      body: SafeArea(
        child: ListView(
          padding: const EdgeInsets.fromLTRB(14, 12, 14, 24),
          children: [
            Container(
              decoration: BoxDecoration(color: Colors.white, borderRadius: BorderRadius.circular(18)),
              child: ListTile(
                contentPadding: const EdgeInsets.symmetric(horizontal: 14, vertical: 8),
                leading: const CircleAvatar(radius: 24, child: Icon(Icons.person)),
                title: Text(me?.name ?? '', style: const TextStyle(fontWeight: FontWeight.w800, fontSize: 17)),
                subtitle: Text('${context.tr('role.${me?.kind ?? 'agent'}')} · $host'),
                trailing: const Icon(Icons.chevron_right),
                onTap: () => _go(const SettingsPage()),
              ),
            ),
            MenuGroup(
              title: context.tr('more.sales'),
              children: [
                BlocBuilder<SyncCubit, SyncState>(
                  builder: (context, s) {
                    final unsent = s.pending + s.failed;
                    return MenuRow(
                      icon: unsent > 0 ? Icons.schedule : Icons.cloud_done_outlined,
                      color: s.failed > 0 ? AppColors.danger : (unsent > 0 ? AppColors.warning : AppColors.success),
                      title: context.tr(unsent > 0 ? 'more.unsent' : 'sync.allSent'),
                      subtitle:
                          unsent > 0
                              ? context.tr('sync.unsentN', {'n': unsent})
                              : '${context.tr('sync.last')}: ${s.lastSync == null ? '—' : dateTime(s.lastSync!)}',
                      trailing:
                          s.running
                              ? const SizedBox(width: 20, height: 20, child: CircularProgressIndicator(strokeWidth: 2))
                              : IconButton(
                                icon: const Icon(Icons.sync),
                                onPressed: () => context.read<SyncCubit>().sync(),
                              ),
                      onTap: () => _go(const DocumentsPage()),
                    );
                  },
                ),
                MenuRow(
                  icon: Icons.history,
                  title: context.tr('more.orderHistory'),
                  subtitle: context.tr('more.orderHistoryHint'),
                  onTap: () => _go(const DocumentsPage()),
                ),
              ],
            ),
            if (_showBalance)
              MenuGroup(
                title: context.tr('more.finance'),
                children: [
                  MenuRow(
                    icon: Icons.groups_outlined,
                    color: AppColors.danger,
                    title: context.tr('more.debtors'),
                    subtitle: context.tr('more.debtorsHint'),
                    onTap: () => _go(const DebtorsPage()),
                  ),
                ],
              ),
            MenuGroup(
              title: context.tr('more.other'),
              children: [
                MenuRow(
                  icon: Icons.settings_outlined,
                  title: context.tr('more.settings'),
                  subtitle: context.tr('more.settingsHint'),
                  onTap: () => _go(const SettingsPage()),
                ),
                MenuRow(
                  icon: Icons.logout,
                  color: AppColors.danger,
                  title: context.tr('more.logout'),
                  onTap: () => confirmLogout(context),
                ),
              ],
            ),
          ],
        ),
      ),
    );
  }
}

Future<void> confirmLogout(BuildContext context) async {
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

/// Настройки: синхронизация, язык, остатки, сервер, версия.
class SettingsPage extends StatelessWidget {
  const SettingsPage({super.key});

  @override
  Widget build(BuildContext context) {
    final me = context.watch<AuthBloc>().state.me;
    return Scaffold(
      appBar: AppBar(title: Text(context.tr('more.settings'))),
      body: ListView(
        padding: const EdgeInsets.fromLTRB(14, 8, 14, 24),
        children: [
          MenuGroup(
            children: [
              MenuRow(
                icon: Icons.person_outline,
                title: me?.name ?? '',
                subtitle: context.tr('role.${me?.kind ?? 'agent'}'),
              ),
            ],
          ),
          MenuGroup(
            title: context.tr('sync.title'),
            children: [
              BlocBuilder<SyncCubit, SyncState>(
                builder:
                    (context, s) => Padding(
                      padding: const EdgeInsets.all(14),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text('${context.tr('sync.last')}: ${s.lastSync == null ? '—' : dateTime(s.lastSync!)}'),
                          Text(
                            '${context.tr('sync.pending')}: ${s.pending}',
                            style: TextStyle(color: s.pending > 0 ? AppColors.warning : null),
                          ),
                          if (s.failed > 0)
                            Text(
                              '${context.tr('sync.rejected')}: ${s.failed}',
                              style: const TextStyle(color: AppColors.danger),
                            ),
                          if (s.error != null)
                            Text(s.error!, style: const TextStyle(color: AppColors.danger, fontSize: 12.5)),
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
            ],
          ),
          MenuGroup(
            title: context.tr('more.app'),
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
        ],
      ),
    );
  }
}

/// Должники: клиенты с отрицательным балансом, по убыванию долга.
class DebtorsPage extends StatelessWidget {
  const DebtorsPage({super.key});

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: Text(context.tr('more.debtors'))),
      body: StreamBuilder<List<Client>>(
        stream: sl<Repository>().watchClients(),
        builder: (context, s) {
          if (!s.hasData) return const LoadingView();
          final rows = s.data!.where((c) => c.balance < 0).toList()..sort((a, b) => a.balance.compareTo(b.balance));
          if (rows.isEmpty) return EmptyView(message: context.tr('more.noDebtors'), icon: Icons.verified_outlined);
          final total = rows.fold<double>(0, (t, c) => t - c.balance);
          return Column(
            children: [
              Container(
                color: Colors.white,
                padding: const EdgeInsets.fromLTRB(16, 12, 16, 12),
                child: Row(
                  children: [
                    Text(
                      '${context.tr('more.debtors')}: ${rows.length}',
                      style: const TextStyle(fontWeight: FontWeight.w600),
                    ),
                    const Spacer(),
                    Text(
                      money(total),
                      style: const TextStyle(color: AppColors.danger, fontWeight: FontWeight.w800, fontSize: 16),
                    ),
                  ],
                ),
              ),
              const Divider(),
              Expanded(
                child: ListView.builder(
                  itemCount: rows.length,
                  itemBuilder: (context, i) => ClientRow(client: rows[i], showBalance: true),
                ),
              ),
            ],
          );
        },
      ),
    );
  }
}
