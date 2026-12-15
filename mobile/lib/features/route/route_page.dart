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

  @override
  void initState() {
    super.initState();
    _repo.config().then((c) => mounted ? setState(() => _showBalance = c.showBalance) : null);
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
      body: StreamBuilder<List<Client>>(
        stream: _repo.watchClients(),
        builder: (context, snap) {
          if (!snap.hasData) return const LoadingView();
          final all = snap.data!;
          final rows = all.where(_match).toList();
          return Column(
            children: [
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
                child: rows.isEmpty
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
                          itemBuilder: (context, i) => _ClientTile(client: rows[i], showBalance: _showBalance),
                        ),
                      ),
              ),
            ],
          );
        },
      ),
    );
  }
}

class _ClientTile extends StatelessWidget {
  const _ClientTile({required this.client, required this.showBalance});

  final Client client;
  final bool showBalance;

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
                child: Text(c.name.isEmpty ? '?' : c.name.characters.first.toUpperCase(),
                    style: const TextStyle(color: AppColors.brand, fontWeight: FontWeight.w700)),
              ),
              const SizedBox(width: 12),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(c.name, style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 15)),
                    if ((c.address ?? '').isNotEmpty)
                      Text(c.address!, maxLines: 1, overflow: TextOverflow.ellipsis, style: const TextStyle(color: AppColors.neutral)),
                    if (c.status == 'pending')
                      Text(context.tr('client.pending'), style: const TextStyle(color: AppColors.warning, fontSize: 12)),
                  ],
                ),
              ),
              if (showBalance && c.balance != 0)
                Text(sum(c.balance.abs()),
                    style: TextStyle(color: debt ? AppColors.danger : AppColors.success, fontWeight: FontWeight.w700)),
            ],
          ),
        ),
      ),
    );
  }
}
