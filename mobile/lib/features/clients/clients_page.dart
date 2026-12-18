import 'package:flutter/material.dart';
import 'package:flutter_bloc/flutter_bloc.dart';

import '../../core/db/database.dart';
import '../../core/di/injection.dart';
import '../../core/sync/sync_cubit.dart';
import '../../core/theme/app_colors.dart';
import '../../core/widgets/labels.dart';
import '../../core/widgets/state_views.dart';
import '../../core/widgets/ui.dart';
import '../../data/repository.dart';
import '../../l10n/l10n_ext.dart';
import '../visits/visits_page.dart';
import 'new_client_page.dart';

/// Вкладка «Клиенты»: все закреплённые клиенты по дням посещения.
class ClientsPage extends StatefulWidget {
  const ClientsPage({super.key});

  @override
  State<ClientsPage> createState() => _ClientsPageState();
}

class _ClientsPageState extends State<ClientsPage> {
  final _repo = sl<Repository>();
  bool _showBalance = true;
  bool _canCreate = false;
  ClientFilter _filter = const ClientFilter();
  bool _searching = false;
  String _q = '';

  @override
  void initState() {
    super.initState();
    () async {
      final c = await _repo.config();
      final me = await _repo.me();
      if (mounted) {
        setState(
          () => (_showBalance = c.showBalance, _canCreate = c.clientCanCreate && (me?.can('clients.create') ?? false)),
        );
      }
    }();
  }

  bool _search(Client c) {
    if (_q.isEmpty) return true;
    final q = _q.toLowerCase();
    return c.name.toLowerCase().contains(q) ||
        c.code.toLowerCase().contains(q) ||
        (c.legalName ?? '').toLowerCase().contains(q) ||
        (c.address ?? '').toLowerCase().contains(q) ||
        (c.phone ?? '').contains(q);
  }

  @override
  Widget build(BuildContext context) {
    final today = DateTime.now().weekday;
    return StreamBuilder<List<Client>>(
      stream: _repo.watchClients(),
      builder: (context, snap) {
        final all = snap.data;
        int count(int? d) => (all ?? []).where((c) => d == null || c.weekdays.split(',').contains('$d')).length;
        return StreamBuilder<Set<String>>(
          stream: _repo.watchVisitedToday(),
          builder: (context, vs) {
            final visited = vs.data ?? const <String>{};
            return DefaultTabController(
              length: 8,
              initialIndex: 0,
              child: Scaffold(
                appBar: AppBar(
                  title:
                      _searching
                          ? TextField(
                            autofocus: true,
                            decoration: InputDecoration(hintText: context.tr('route.search'), isDense: true),
                            onChanged: (v) => setState(() => _q = v.trim()),
                          )
                          : Text(context.tr('nav.clients')),
                  actions: [
                    CircleAction(
                      icon: Icons.filter_alt_outlined,
                      dot: _filter.isActive,
                      onTap: () async {
                        final f = await showClientFilter(context, _filter, visitedOption: false);
                        if (f != null) setState(() => _filter = f);
                      },
                    ),
                    CircleAction(
                      icon: _searching ? Icons.close : Icons.search,
                      onTap: () => setState(() => (_searching = !_searching, _q = '')),
                    ),
                    const SizedBox(width: 6),
                  ],
                  bottom: TabBar(
                    isScrollable: true,
                    tabAlignment: TabAlignment.start,
                    tabs: [
                      Tab(text: '${context.tr('route.all')} (${count(null)})'),
                      for (var d = 1; d <= 7; d++)
                        Tab(
                          child: Text(
                            '${weekdayShort(context, d)} (${count(d)})',
                            style: TextStyle(fontWeight: d == today ? FontWeight.w800 : null),
                          ),
                        ),
                    ],
                  ),
                ),
                body:
                    all == null
                        ? const LoadingView()
                        : TabBarView(
                          children: [
                            for (var d = 0; d <= 7; d++)
                              Builder(
                                builder: (context) {
                                  final rows =
                                      all
                                          .where(
                                            (c) =>
                                                (d == 0 || c.weekdays.split(',').contains('$d')) &&
                                                _filter.match(c, visited) &&
                                                _search(c),
                                          )
                                          .toList();
                                  _filter.sort(rows);
                                  return RefreshIndicator(
                                    onRefresh: () async => context.read<SyncCubit>().sync(),
                                    child: ListView.builder(
                                      physics: const AlwaysScrollableScrollPhysics(),
                                      padding: const EdgeInsets.only(bottom: 24),
                                      itemCount: rows.length + (_canCreate ? 1 : 0) + (rows.isEmpty ? 1 : 0),
                                      itemBuilder: (context, i) {
                                        if (_canCreate && i == 0) return const _AddClientRow();
                                        final j = i - (_canCreate ? 1 : 0);
                                        if (rows.isEmpty) {
                                          return Padding(
                                            padding: const EdgeInsets.only(top: 60),
                                            child: EmptyView(
                                              message: context.tr(all.isEmpty ? 'route.noClients' : 'route.emptyDay'),
                                              icon: Icons.storefront_outlined,
                                            ),
                                          );
                                        }
                                        return ClientRow(
                                          client: rows[j],
                                          showBalance: _showBalance,
                                          visited: visited.contains(rows[j].id),
                                        );
                                      },
                                    ),
                                  );
                                },
                              ),
                          ],
                        ),
              ),
            );
          },
        );
      },
    );
  }
}

class _AddClientRow extends StatelessWidget {
  const _AddClientRow();

  @override
  Widget build(BuildContext context) => Material(
    color: const Color(0xFFF0F3F8),
    child: InkWell(
      onTap: () => Navigator.of(context).push(MaterialPageRoute(builder: (_) => const NewClientPage())),
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
        child: Row(
          children: [
            Stack(
              clipBehavior: Clip.none,
              children: [
                const PlaceThumb(icon: Icons.storefront_outlined, size: 48),
                Positioned(
                  right: -8,
                  bottom: 8,
                  child: Container(
                    decoration: const BoxDecoration(color: Colors.white, shape: BoxShape.circle),
                    child: const Icon(Icons.add_circle_outline, color: AppColors.brand, size: 26),
                  ),
                ),
              ],
            ),
            const SizedBox(width: 18),
            Text(
              context.tr('clients.add'),
              style: const TextStyle(color: AppColors.brand, fontWeight: FontWeight.w700, fontSize: 15.5),
            ),
          ],
        ),
      ),
    ),
  );
}
