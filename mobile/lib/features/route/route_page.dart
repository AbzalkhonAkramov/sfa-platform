import 'package:flutter/material.dart';
import 'package:flutter_bloc/flutter_bloc.dart';

import '../../core/db/database.dart';
import '../../core/di/injection.dart';
import '../../core/format.dart';
import '../../core/sync/sync_cubit.dart';
import '../../core/theme/app_colors.dart';
import '../../core/widgets/labels.dart';
import '../../core/widgets/state_views.dart';
import '../../core/widgets/sync_button.dart';
import '../../data/repository.dart';
import '../../l10n/l10n_ext.dart';
import '../clients/client_page.dart';
import '../clients/new_client_page.dart';

/// Маршрут дня: клиенты, закреплённые за агентом на выбранный день недели (по умолчанию — сегодня), или все.
class RoutePage extends StatefulWidget {
  const RoutePage({super.key});

  @override
  State<RoutePage> createState() => _RoutePageState();
}

class _RoutePageState extends State<RoutePage> {
  final _repo = sl<Repository>();
  int? _day = DateTime.now().weekday; // null — все клиенты
  String _q = '';
  bool _showBalance = true;
  bool _canCreate = false;

  @override
  void initState() {
    super.initState();
    () async {
      final c = await _repo.config();
      final me = await _repo.me();
      if (mounted) {
        setState(() => (_showBalance = c.showBalance, _canCreate = c.clientCanCreate && (me?.can('clients.create') ?? false)));
      }
    }();
  }

  bool _match(Client c) {
    if (_day != null && !c.weekdays.split(',').contains('$_day')) return false;
    if (_q.isEmpty) return true;
    final q = _q.toLowerCase();
    return c.name.toLowerCase().contains(q) ||
        c.code.toLowerCase().contains(q) ||
        (c.address ?? '').toLowerCase().contains(q) ||
        (c.phone ?? '').contains(q);
  }

  @override
  Widget build(BuildContext context) {
    final today = DateTime.now().weekday;
    return Scaffold(
      appBar: AppBar(title: Text(context.tr('route.title')), actions: const [SyncButton()]),
      floatingActionButton:
          _canCreate
              ? FloatingActionButton.extended(
                onPressed: () => Navigator.of(context).push(MaterialPageRoute(builder: (_) => const NewClientPage())),
                icon: const Icon(Icons.add_business_outlined),
                label: Text(context.tr('newClient.title')),
              )
              : null,
      body: StreamBuilder<List<Client>>(
        stream: _repo.watchClients(),
        builder: (context, snap) {
          if (!snap.hasData) return const LoadingView();
          final all = snap.data!;
          final rows = all.where(_match).toList();
          return StreamBuilder<Set<String>>(
            stream: _repo.watchVisitedToday(),
            builder: (context, vsnap) {
              final visited = vsnap.data ?? const <String>{};
              final todayRows = all.where((c) => c.weekdays.split(',').contains('$today')).toList();
              return Column(
                children: [
                  StreamBuilder<Visit?>(
                    stream: _repo.watchActiveVisit(),
                    builder: (context, a) {
                      final v = a.data;
                      if (v == null) return const SizedBox.shrink();
                      final name = all.where((c) => c.id == v.clientId).map((c) => c.name).firstOrNull ?? '';
                      return Padding(
                        padding: const EdgeInsets.fromLTRB(12, 8, 12, 0),
                        child: Card(
                          color: AppColors.success.withValues(alpha: 0.08),
                          child: ListTile(
                            leading: const Icon(Icons.timelapse, color: AppColors.success),
                            title: Text(context.tr('route.activeVisit', {'name': name})),
                            subtitle: Text(context.tr('visit.active', {'n': DateTime.now().difference(v.startedAt).inMinutes})),
                            trailing: const Icon(Icons.chevron_right),
                            onTap:
                                () => Navigator.of(
                                  context,
                                ).push(MaterialPageRoute(builder: (_) => ClientPage(clientId: v.clientId))),
                          ),
                        ),
                      );
                    },
                  ),
                  if (todayRows.isNotEmpty)
                    Padding(
                      padding: const EdgeInsets.fromLTRB(16, 8, 16, 0),
                      child: Row(
                        children: [
                          Text(
                            context.tr('route.progress', {
                              'done': todayRows.where((c) => visited.contains(c.id)).length,
                              'plan': todayRows.length,
                            }),
                            style: const TextStyle(color: AppColors.neutral, fontSize: 13),
                          ),
                          const SizedBox(width: 10),
                          Expanded(
                            child: LinearProgressIndicator(
                              value: todayRows.where((c) => visited.contains(c.id)).length / todayRows.length,
                              minHeight: 6,
                              borderRadius: BorderRadius.circular(3),
                            ),
                          ),
                        ],
                      ),
                    ),
                  Padding(
                    padding: const EdgeInsets.fromLTRB(12, 8, 12, 4),
                    child: TextField(
                      decoration: InputDecoration(
                        hintText: context.tr('route.search'),
                        prefixIcon: const Icon(Icons.search),
                        isDense: true,
                      ),
                      onChanged: (v) => setState(() => _q = v.trim()),
                    ),
                  ),
                  SizedBox(
                    height: 46,
                    child: ListView(
                      scrollDirection: Axis.horizontal,
                      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
                      children: [
                        ChoiceChip(
                          label: Text('${context.tr('route.all')} · ${all.length}'),
                          selected: _day == null,
                          onSelected: (_) => setState(() => _day = null),
                        ),
                        for (var d = 1; d <= 7; d++) ...[
                          const SizedBox(width: 6),
                          ChoiceChip(
                            label: Text(
                              '${weekdayShort(context, d)} · ${all.where((c) => c.weekdays.split(',').contains('$d')).length}',
                              style: TextStyle(fontWeight: d == today ? FontWeight.w800 : null),
                            ),
                            selected: _day == d,
                            onSelected: (_) => setState(() => _day = d),
                          ),
                        ],
                      ],
                    ),
                  ),
                  Expanded(
                    child:
                        rows.isEmpty
                            ? RefreshableEmpty(
                              onRefresh: () async => context.read<SyncCubit>().sync(),
                              message: context.tr(all.isEmpty ? 'route.noClients' : 'route.emptyDay'),
                              icon: Icons.storefront_outlined,
                            )
                            : RefreshIndicator(
                              onRefresh: () async => context.read<SyncCubit>().sync(),
                              child: ListView.separated(
                                padding: const EdgeInsets.fromLTRB(12, 4, 12, 24),
                                itemCount: rows.length,
                                separatorBuilder: (_, _) => const SizedBox(height: 8),
                                itemBuilder:
                                    (context, i) => _ClientTile(
                                      client: rows[i],
                                      showBalance: _showBalance,
                                      visited: visited.contains(rows[i].id),
                                    ),
                              ),
                            ),
                  ),
                ],
              );
            },
          );
        },
      ),
    );
  }
}

class _ClientTile extends StatelessWidget {
  const _ClientTile({required this.client, required this.showBalance, required this.visited});

  final Client client;
  final bool showBalance;
  final bool visited;

  @override
  Widget build(BuildContext context) {
    final c = client;
    final debt = c.balance < 0;
    return Card(
      child: InkWell(
        borderRadius: BorderRadius.circular(16),
        onTap: () => Navigator.of(context).push(MaterialPageRoute(builder: (_) => ClientPage(clientId: c.id))),
        child: Padding(
          padding: const EdgeInsets.all(14),
          child: Row(
            children: [
              CircleAvatar(
                backgroundColor: AppColors.brand.withValues(alpha: 0.1),
                child: Text(
                  c.name.isEmpty ? '?' : c.name.characters.first.toUpperCase(),
                  style: const TextStyle(color: AppColors.brand, fontWeight: FontWeight.w700),
                ),
              ),
              const SizedBox(width: 12),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(c.name, style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 15)),
                    if ((c.address ?? '').isNotEmpty)
                      Text(
                        c.address!,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: const TextStyle(color: AppColors.neutral),
                      ),
                    if (c.syncState == 'failed')
                      Text(context.tr('newClient.rejected'), style: const TextStyle(color: AppColors.danger, fontSize: 12))
                    else if (c.syncState == 'outbox')
                      Text(context.tr('newClient.notSent'), style: const TextStyle(color: AppColors.warning, fontSize: 12))
                    else if (c.status == 'pending')
                      Text(context.tr('client.pending'), style: const TextStyle(color: AppColors.warning, fontSize: 12)),
                  ],
                ),
              ),
              if (visited)
                const Padding(
                  padding: EdgeInsets.only(right: 8),
                  child: Icon(Icons.check_circle, color: AppColors.success, size: 20),
                ),
              if (showBalance && c.balance != 0)
                Text(
                  sum(c.balance.abs()),
                  style: TextStyle(color: debt ? AppColors.danger : AppColors.success, fontWeight: FontWeight.w700),
                ),
            ],
          ),
        ),
      ),
    );
  }
}
