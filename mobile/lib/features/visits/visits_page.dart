import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_bloc/flutter_bloc.dart';

import '../../core/db/database.dart';
import '../../core/di/injection.dart';
import '../../core/format.dart';
import '../../core/sync/sync_cubit.dart';
import '../../core/theme/app_colors.dart';
import '../../core/widgets/state_views.dart';
import '../../core/widgets/ui.dart';
import '../../data/repository.dart';
import '../../l10n/l10n_ext.dart';

/// Фильтр списка клиентов (общий для «Визитов» и «Клиентов»).
class ClientFilter {
  const ClientFilter({this.categoryId, this.territoryId, this.hideVisited = false, this.byCode = false});

  final String? categoryId;
  final String? territoryId;
  final bool hideVisited;
  final bool byCode;

  bool get isActive => categoryId != null || territoryId != null || hideVisited || byCode;

  bool match(Client c, Set<String> visited) =>
      (categoryId == null || c.categoryId == categoryId) &&
      (territoryId == null || c.territoryId == territoryId) &&
      !(hideVisited && visited.contains(c.id));

  void sort(List<Client> rows) {
    if (byCode) rows.sort((a, b) => a.code.compareTo(b.code));
  }
}

/// Шторка фильтра: категория, территория, скрыть посещённые, сортировка; «Сброс» / «Применить».
Future<ClientFilter?> showClientFilter(BuildContext context, ClientFilter current, {bool visitedOption = true}) async {
  final repo = sl<Repository>();
  final cats = await repo.refs('client_category');
  final terrs = await repo.refs('territory');
  if (!context.mounted) return null;
  var f = current;
  return showModalBottomSheet<ClientFilter>(
    context: context,
    showDragHandle: true,
    isScrollControlled: true,
    backgroundColor: Colors.white,
    builder:
        (ctx) => StatefulBuilder(
          builder: (ctx, set) {
            Widget pick(String label, List<Ref> refs, String? value, void Function(String?) onSet) => Padding(
              padding: const EdgeInsets.only(bottom: 10),
              child: InkWell(
                borderRadius: BorderRadius.circular(12),
                onTap: () async {
                  final v = await pickSheet<String>(
                    ctx,
                    title: label,
                    selected: value ?? '',
                    options: [('', ctx.tr('route.all')), for (final r in refs) (r.id, r.name)],
                  );
                  if (v != null) set(() => onSet(v.isEmpty ? null : v));
                },
                child: Container(
                  padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
                  decoration: BoxDecoration(color: const Color(0xFFF0F3F8), borderRadius: BorderRadius.circular(12)),
                  child: Row(
                    children: [
                      Expanded(
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Text(label, style: const TextStyle(color: AppColors.neutral, fontSize: 13)),
                            Text(
                              refs.where((r) => r.id == value).map((r) => r.name).firstOrNull ??
                                  ctx.tr('filter.choose'),
                              style: const TextStyle(fontWeight: FontWeight.w600, fontSize: 15),
                            ),
                          ],
                        ),
                      ),
                      const Icon(Icons.expand_more, color: AppColors.neutral),
                    ],
                  ),
                ),
              ),
            );
            return SafeArea(
              child: Padding(
                padding: const EdgeInsets.fromLTRB(16, 0, 16, 12),
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    Text(ctx.tr('filter.title'), style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w700)),
                    const SizedBox(height: 12),
                    if (cats.isNotEmpty)
                      pick(
                        ctx.tr('filter.category'),
                        cats,
                        f.categoryId,
                        (v) =>
                            f = ClientFilter(
                              categoryId: v,
                              territoryId: f.territoryId,
                              hideVisited: f.hideVisited,
                              byCode: f.byCode,
                            ),
                      ),
                    if (terrs.isNotEmpty)
                      pick(
                        ctx.tr('filter.territory'),
                        terrs,
                        f.territoryId,
                        (v) =>
                            f = ClientFilter(
                              categoryId: f.categoryId,
                              territoryId: v,
                              hideVisited: f.hideVisited,
                              byCode: f.byCode,
                            ),
                      ),
                    if (visitedOption)
                      SwitchListTile(
                        contentPadding: EdgeInsets.zero,
                        title: Text(ctx.tr('filter.hideVisited')),
                        value: f.hideVisited,
                        onChanged:
                            (v) => set(
                              () =>
                                  f = ClientFilter(
                                    categoryId: f.categoryId,
                                    territoryId: f.territoryId,
                                    hideVisited: v,
                                    byCode: f.byCode,
                                  ),
                            ),
                      ),
                    Text(ctx.tr('filter.sort'), style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 16)),
                    for (final byCode in [false, true])
                      RadioListTile<bool>(
                        contentPadding: EdgeInsets.zero,
                        value: byCode,
                        // ignore: deprecated_member_use
                        groupValue: f.byCode,
                        title: Text(ctx.tr(byCode ? 'filter.byCode' : 'filter.byName')),
                        // ignore: deprecated_member_use
                        onChanged:
                            (v) => set(
                              () =>
                                  f = ClientFilter(
                                    categoryId: f.categoryId,
                                    territoryId: f.territoryId,
                                    hideVisited: f.hideVisited,
                                    byCode: v ?? false,
                                  ),
                            ),
                      ),
                    const SizedBox(height: 8),
                    Row(
                      children: [
                        Expanded(
                          child: OutlinedButton(
                            style: OutlinedButton.styleFrom(minimumSize: const Size.fromHeight(50)),
                            onPressed: () => Navigator.pop(ctx, const ClientFilter()),
                            child: Text(ctx.tr('filter.reset')),
                          ),
                        ),
                        const SizedBox(width: 10),
                        Expanded(
                          child: FilledButton(
                            style: FilledButton.styleFrom(minimumSize: const Size.fromHeight(50)),
                            onPressed: () => Navigator.pop(ctx, f),
                            child: Text(ctx.tr('filter.apply')),
                          ),
                        ),
                      ],
                    ),
                  ],
                ),
              ),
            );
          },
        ),
  );
}

/// Вкладка «Визиты»: маршрут на сегодня и итоги дня.
class VisitsPage extends StatefulWidget {
  const VisitsPage({super.key});

  @override
  State<VisitsPage> createState() => _VisitsPageState();
}

class _VisitsPageState extends State<VisitsPage> {
  final _repo = sl<Repository>();
  bool _showBalance = true;
  String _me = '';
  ClientFilter _filter = const ClientFilter();
  bool _searching = false;
  String _q = '';

  @override
  void initState() {
    super.initState();
    () async {
      final c = await _repo.config();
      final me = await _repo.me();
      if (mounted) setState(() => (_showBalance = c.showBalance, _me = me?.name ?? ''));
    }();
  }

  bool _search(Client c) {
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
    return StreamBuilder<List<Client>>(
      stream: _repo.watchClients(),
      builder: (context, snap) {
        final all = snap.data;
        return StreamBuilder<Set<String>>(
          stream: _repo.watchVisitedToday(),
          builder: (context, vsnap) {
            final visited = vsnap.data ?? const <String>{};
            final route = (all ?? []).where((c) => c.weekdays.split(',').contains('$today')).toList();
            final done = route.where((c) => visited.contains(c.id)).length;
            return DefaultTabController(
              length: 2,
              child: Scaffold(
                appBar: AppBar(
                  title:
                      _searching
                          ? TextField(
                            autofocus: true,
                            decoration: InputDecoration(hintText: context.tr('route.search'), isDense: true),
                            onChanged: (v) => setState(() => _q = v.trim()),
                          )
                          : Text(_me.isEmpty ? context.tr('nav.visits') : _me),
                  actions: [
                    CircleAction(
                      icon: Icons.filter_alt_outlined,
                      dot: _filter.isActive,
                      tooltip: context.tr('filter.title'),
                      onTap: () async {
                        final f = await showClientFilter(context, _filter);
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
                    tabs: [
                      Tab(text: '${context.tr('nav.visits')} ($done/${route.length})'),
                      Tab(text: context.tr('summary.title')),
                    ],
                  ),
                ),
                floatingActionButton: BlocBuilder<SyncCubit, SyncState>(
                  builder:
                      (context, s) => FloatingActionButton(
                        heroTag: 'sync',
                        shape: const CircleBorder(),
                        tooltip: context.tr('sync.now'),
                        onPressed: s.running ? null : () => context.read<SyncCubit>().sync(),
                        child:
                            s.running
                                ? const SizedBox(
                                  width: 22,
                                  height: 22,
                                  child: CircularProgressIndicator(strokeWidth: 2.4, color: Colors.white),
                                )
                                : const Icon(Icons.sync),
                      ),
                ),
                body: Column(
                  children: [
                    Expanded(
                      child:
                          all == null
                              ? const LoadingView()
                              : TabBarView(
                                children: [
                                  StreamBuilder<Visit?>(
                                    stream: _repo.watchActiveVisit(),
                                    builder: (context, a) {
                                      final active = a.data;
                                      final rows = route.where((c) => _filter.match(c, visited) && _search(c)).toList();
                                      _filter.sort(rows);
                                      // клиент с идущим визитом — первым (даже если он не из сегодняшнего маршрута)
                                      if (active != null) {
                                        rows.removeWhere((c) => c.id == active.clientId);
                                        final ac = all.where((c) => c.id == active.clientId).firstOrNull;
                                        if (ac != null) rows.insert(0, ac);
                                      }
                                      return RefreshIndicator(
                                        onRefresh: () async => context.read<SyncCubit>().sync(),
                                        child:
                                            rows.isEmpty
                                                ? ListView(
                                                  physics: const AlwaysScrollableScrollPhysics(),
                                                  children: [
                                                    const SizedBox(height: 60),
                                                    EmptyView(
                                                      message: context.tr(
                                                        all.isEmpty ? 'route.noClients' : 'route.emptyDay',
                                                      ),
                                                      icon: Icons.storefront_outlined,
                                                    ),
                                                  ],
                                                )
                                                : ListView.builder(
                                                  physics: const AlwaysScrollableScrollPhysics(),
                                                  padding: const EdgeInsets.only(bottom: 90),
                                                  itemCount: rows.length,
                                                  itemBuilder:
                                                      (context, i) => ClientRow(
                                                        client: rows[i],
                                                        showBalance: _showBalance,
                                                        visited: visited.contains(rows[i].id),
                                                        active: active?.clientId == rows[i].id,
                                                      ),
                                                ),
                                      );
                                    },
                                  ),
                                  _SummaryTab(clients: all, route: route, visited: visited, showBalance: _showBalance),
                                ],
                              ),
                    ),
                    const SyncStrip(),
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

/// «Итоги» за сегодня — считаются по данным на устройстве.
class _SummaryTab extends StatefulWidget {
  const _SummaryTab({required this.clients, required this.route, required this.visited, required this.showBalance});

  final List<Client> clients;
  final List<Client> route;
  final Set<String> visited;
  final bool showBalance;

  @override
  State<_SummaryTab> createState() => _SummaryTabState();
}

class _SummaryTabState extends State<_SummaryTab> {
  final _repo = sl<Repository>();
  Map<String, Product> _products = {};

  @override
  void initState() {
    super.initState();
    _repo.productsById().then((p) => mounted ? setState(() => _products = p) : null);
  }

  static bool _today(DateTime d) {
    final n = DateTime.now();
    final l = d.toLocal();
    return l.year == n.year && l.month == n.month && l.day == n.day;
  }

  static const _dead = {'cancelled', 'rejected', 'failed'};

  @override
  Widget build(BuildContext context) {
    final routeIds = {for (final c in widget.route) c.id};
    final visited = widget.visited;
    final inRoute = visited.where(routeIds.contains).length;
    final names = {for (final c in widget.clients) c.id: c.name};
    final debt = widget.clients.where((c) => c.balance < 0).fold<double>(0, (s, c) => s - c.balance);
    final now = DateTime.now();
    final title = '${context.tr('summary.today')} (${now.day} ${context.tr('month.${now.month}')})';
    return StreamBuilder<List<Order>>(
      stream: _repo.watchOrders(),
      builder: (context, os) {
        final orders = (os.data ?? []).where((o) => _today(o.orderedAt) && !_dead.contains(o.status)).toList();
        final sales = orders.where((o) => o.kind == 'sale').toList();
        final returns = orders.where((o) => o.kind != 'sale').toList();
        final sold = <String, double>{};
        for (final o in sales) {
          for (final l in (jsonDecode(o.linesJson) as List).cast<Map<String, dynamic>>()) {
            final pid = l['product_id'] as String;
            sold[pid] = (sold[pid] ?? 0) + (l['qty'] as num).toDouble();
          }
        }
        final soldQty = sold.values.fold<double>(0, (s, v) => s + v);
        return StreamBuilder<List<Payment>>(
          stream: _repo.watchPayments(),
          builder: (context, ps) {
            final paid = (ps.data ?? [])
                .where((p) => _today(p.paidAt) && !_dead.contains(p.status))
                .fold<double>(0, (s, p) => s + p.amount);
            return ListView(
              padding: const EdgeInsets.fromLTRB(14, 16, 14, 100),
              children: [
                Center(child: Text(title, style: const TextStyle(fontSize: 19, fontWeight: FontWeight.w800))),
                const SizedBox(height: 14),
                _grid([
                  StatTile(
                    label: context.tr('summary.visited'),
                    value: '${visited.length}',
                    color: AppColors.success,
                    centered: true,
                  ),
                  StatTile(
                    label: context.tr('summary.inRoute'),
                    value: '$inRoute',
                    color: AppColors.info,
                    centered: true,
                  ),
                  StatTile(
                    label: context.tr('summary.outRoute'),
                    value: '${visited.length - inRoute}',
                    color: AppColors.warning,
                    centered: true,
                  ),
                  StatTile(
                    label: context.tr('summary.left'),
                    value: '${widget.route.length - inRoute}',
                    color: AppColors.danger,
                    centered: true,
                  ),
                ]),
                _header(context.tr('summary.payments')),
                StatTile(label: context.tr('summary.paidToday'), value: money(paid), color: AppColors.success),
                if (widget.showBalance) ...[
                  _header(context.tr('summary.debt')),
                  _grid([
                    StatTile(label: context.tr('summary.debtSum'), value: money(debt)),
                    StatTile(
                      label: context.tr('summary.debtors'),
                      value: '${widget.clients.where((c) => c.balance < 0).length}',
                    ),
                  ]),
                ],
                _header(context.tr('summary.main')),
                StatTile(
                  label: context.tr('summary.ordersSum'),
                  value: money(sales.fold<double>(0, (s, o) => s + o.total)),
                ),
                const SizedBox(height: 10),
                _grid([
                  StatTile(label: context.tr('summary.ordersCount'), value: '${sales.length}'),
                  StatTile(
                    label: context.tr('summary.returnsSum'),
                    value: money(returns.fold<double>(0, (s, o) => s + o.total)),
                  ),
                  StatTile(label: context.tr('summary.qty'), value: qty(soldQty)),
                  StatTile(label: context.tr('summary.lines'), value: '${sold.length}'),
                ]),
                _header(context.tr('summary.sold')),
                if (sold.isEmpty)
                  Text(context.tr('summary.none'), style: const TextStyle(color: AppColors.neutral))
                else
                  for (final e in sold.entries) _line(_products[e.key]?.name ?? '—', qty(e.value)),
                _header(context.tr('summary.visitedClients')),
                if (visited.isEmpty)
                  Text(context.tr('summary.none'), style: const TextStyle(color: AppColors.neutral))
                else
                  for (final id in visited)
                    _line(names[id] ?? '—', routeIds.contains(id) ? '' : context.tr('summary.outRouteShort')),
              ],
            );
          },
        );
      },
    );
  }

  Widget _header(String t) => Padding(
    padding: const EdgeInsets.fromLTRB(2, 20, 2, 8),
    child: Text(t, style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 16)),
  );

  Widget _grid(List<Widget> tiles) => Column(
    children: [
      for (var i = 0; i < tiles.length; i += 2) ...[
        if (i > 0) const SizedBox(height: 10),
        Row(
          children: [
            Expanded(child: tiles[i]),
            const SizedBox(width: 10),
            Expanded(child: i + 1 < tiles.length ? tiles[i + 1] : const SizedBox()),
          ],
        ),
      ],
    ],
  );

  Widget _line(String a, String b) => Padding(
    padding: const EdgeInsets.symmetric(vertical: 5),
    child: Row(
      children: [
        Expanded(child: Text(a)),
        Text(b, style: const TextStyle(fontWeight: FontWeight.w600, color: AppColors.neutral)),
      ],
    ),
  );
}
