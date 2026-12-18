import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_bloc/flutter_bloc.dart';
import 'package:url_launcher/url_launcher.dart';

import '../../core/db/database.dart';
import '../../core/di/injection.dart';
import '../../core/format.dart';
import '../../core/sync/sync_cubit.dart';
import '../../core/theme/app_colors.dart';
import '../../core/widgets/labels.dart';
import '../../core/widgets/state_views.dart';
import '../../core/widgets/ui.dart';
import '../../data/repository.dart';
import '../../l10n/l10n_ext.dart';
import '../orders/order_detail_page.dart';
import '../orders/order_form_page.dart';
import '../payments/payment_form_page.dart';
import '../payments/payment_sheet.dart';
import '../visits/photo_report_page.dart';
import '../visits/visit_panel.dart';

/// Карточка клиента: заголовок, баланс, визит, «Ваши действия» за сегодня и панель действий снизу.
class ClientPage extends StatefulWidget {
  const ClientPage({super.key, required this.clientId});

  final String clientId;

  @override
  State<ClientPage> createState() => _ClientPageState();
}

class _ClientPageState extends State<ClientPage> {
  final _repo = sl<Repository>();
  AppSettingsCfg _cfg = const AppSettingsCfg({});
  Me? _me;
  Map<String, String> _directions = {};

  @override
  void initState() {
    super.initState();
    () async {
      final cfg = await _repo.config();
      final me = await _repo.me();
      final dirs = await _repo.refNames('trade_direction');
      if (mounted) setState(() => (_cfg = cfg, _me = me, _directions = dirs));
    }();
  }

  Future<void> _open(Uri uri) async {
    if (!await launchUrl(uri, mode: LaunchMode.externalApplication) && mounted) {
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(context.tr('common.cannotOpen'))));
    }
  }

  void _go(Widget page) => Navigator.of(context).push(MaterialPageRoute(builder: (_) => page));

  void _snack(String s) =>
      ScaffoldMessenger.of(context)
        ..clearSnackBars()
        ..showSnackBar(SnackBar(content: Text(s)));

  static bool _today(DateTime d) {
    final n = DateTime.now();
    final l = d.toLocal();
    return l.year == n.year && l.month == n.month && l.day == n.day;
  }

  @override
  Widget build(BuildContext context) {
    return StreamBuilder<Client?>(
      stream: _repo.watchClient(widget.clientId),
      builder: (context, snap) {
        final c = snap.data;
        if (c == null) {
          return Scaffold(
            appBar: AppBar(),
            body:
                snap.connectionState == ConnectionState.waiting
                    ? const LoadingView()
                    : EmptyView(message: context.tr('client.gone')),
          );
        }
        final canPay = _cfg.paymentsAllowed && (_me?.can('finance.payments') ?? false);
        return StreamBuilder<Visit?>(
          stream: _repo.watchActiveVisit(),
          builder: (context, vs) {
            final active = vs.data;
            final here = active != null && active.clientId == c.id ? active : null;
            final blocked = _cfg.orderRequiresVisit && here == null;
            void act(Widget page) => blocked ? _snack(context.tr('visit.startFirst')) : _go(page);
            void photo() =>
                here == null
                    ? _snack(context.tr('visit.startFirst'))
                    : _go(PhotoReportPage(client: c, visitId: here.id, cfg: _cfg));
            final hasPhone = (c.phone ?? '').isNotEmpty;
            final hasGeo = c.lat != null && c.lng != null;
            return Scaffold(
              appBar: AppBar(
                actions: [
                  if (hasPhone)
                    CircleAction(icon: Icons.call_outlined, onTap: () => _open(Uri(scheme: 'tel', path: c.phone))),
                  if (hasGeo)
                    CircleAction(
                      icon: Icons.location_on_outlined,
                      onTap: () => _open(Uri.parse('https://maps.google.com/?q=${c.lat},${c.lng}')),
                    ),
                  PopupMenuButton<String>(
                    icon: const Icon(Icons.more_vert),
                    onSelected:
                        (v) => switch (v) {
                          'info' => _go(
                            ClientInfoPage(client: c, directions: _directions, showBalance: _cfg.showBalance),
                          ),
                          'history' => _go(ClientHistoryPage(client: c)),
                          _ => context.read<SyncCubit>().sync(),
                        },
                    itemBuilder:
                        (ctx) => [
                          PopupMenuItem(value: 'info', child: Text(ctx.tr('client.details'))),
                          PopupMenuItem(value: 'history', child: Text(ctx.tr('client.history'))),
                          PopupMenuItem(value: 'sync', child: Text(ctx.tr('sync.now'))),
                        ],
                  ),
                ],
              ),
              body: ListView(
                padding: const EdgeInsets.only(bottom: 24),
                children: [
                  Container(
                    color: Colors.white,
                    padding: const EdgeInsets.fromLTRB(16, 4, 16, 16),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.stretch,
                      children: [
                        InkWell(
                          onTap:
                              () => _go(
                                ClientInfoPage(client: c, directions: _directions, showBalance: _cfg.showBalance),
                              ),
                          child: Row(
                            children: [
                              const PlaceThumb(icon: Icons.storefront_outlined, size: 72),
                              const SizedBox(width: 14),
                              Expanded(
                                child: Column(
                                  crossAxisAlignment: CrossAxisAlignment.start,
                                  children: [
                                    Text(c.name, style: const TextStyle(fontSize: 20, fontWeight: FontWeight.w800)),
                                    Text(
                                      [c.legalName, c.code].where((s) => (s ?? '').isNotEmpty).join(' · '),
                                      style: const TextStyle(color: AppColors.neutral),
                                    ),
                                    if (c.status == 'pending')
                                      Text(
                                        context.tr('client.pending'),
                                        style: const TextStyle(color: AppColors.warning),
                                      ),
                                  ],
                                ),
                              ),
                            ],
                          ),
                        ),
                        if (_cfg.showBalance) ...[const SizedBox(height: 14), _balanceTiles(c)],
                      ],
                    ),
                  ),
                  Padding(
                    padding: const EdgeInsets.fromLTRB(12, 12, 12, 0),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.stretch,
                      children: [
                        if (c.syncState != null) ...[_syncBanner(c), const SizedBox(height: 10)],
                        VisitPanel(client: c, cfg: _cfg, active: active),
                        const SizedBox(height: 16),
                        Text(
                          context.tr('client.actions'),
                          style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w800),
                        ),
                        const SizedBox(height: 8),
                        _todayActions(c, here),
                      ],
                    ),
                  ),
                ],
              ),
              bottomNavigationBar: SafeArea(
                child: Container(
                  margin: const EdgeInsets.fromLTRB(12, 0, 12, 8),
                  padding: const EdgeInsets.symmetric(vertical: 8, horizontal: 4),
                  decoration: BoxDecoration(
                    color: Colors.white,
                    borderRadius: BorderRadius.circular(20),
                    boxShadow: const [BoxShadow(color: Color(0x14000000), blurRadius: 16, offset: Offset(0, 4))],
                  ),
                  child: Row(
                    children: [
                      Expanded(
                        child: RoundAction(
                          icon: Icons.photo_camera_outlined,
                          label: context.tr('visit.photo'),
                          onTap: photo,
                        ),
                      ),
                      if (_cfg.allowShelfReturn)
                        Expanded(
                          child: RoundAction(
                            icon: Icons.assignment_return_outlined,
                            label: context.tr('client.return'),
                            onTap: () => act(OrderFormPage(client: c, kind: 'shelf_return', visitId: here?.id)),
                          ),
                        ),
                      Expanded(
                        child: RoundAction(
                          icon: Icons.add_shopping_cart,
                          label: context.tr('client.addOrder'),
                          onTap: () => act(OrderFormPage(client: c, kind: 'sale', visitId: here?.id)),
                        ),
                      ),
                      Expanded(
                        child: RoundAction(
                          icon: Icons.more_horiz,
                          label: context.tr('client.other'),
                          color: AppColors.neutral,
                          onTap:
                              () => _others(
                                c,
                                canPay: canPay,
                                pay: () => act(PaymentFormPage(client: c)),
                                photo: photo,
                                hasPhone: hasPhone,
                              ),
                        ),
                      ),
                    ],
                  ),
                ),
              ),
            );
          },
        );
      },
    );
  }

  /// Шторка «Все действия» — сетка круглых кнопок.
  void _others(
    Client c, {
    required bool canPay,
    required VoidCallback pay,
    required VoidCallback photo,
    required bool hasPhone,
  }) {
    showModalBottomSheet<void>(
      context: context,
      showDragHandle: true,
      backgroundColor: Colors.white,
      builder: (ctx) {
        void run(VoidCallback f) {
          Navigator.pop(ctx);
          f();
        }

        final items = <Widget>[
          if (canPay)
            RoundAction(icon: Icons.payments_outlined, label: ctx.tr('client.payment'), onTap: () => run(pay)),
          RoundAction(
            icon: Icons.history,
            label: ctx.tr('client.history'),
            onTap: () => run(() => _go(ClientHistoryPage(client: c))),
          ),
          RoundAction(
            icon: Icons.info_outline,
            label: ctx.tr('client.details'),
            onTap:
                () => run(() => _go(ClientInfoPage(client: c, directions: _directions, showBalance: _cfg.showBalance))),
          ),
          RoundAction(icon: Icons.photo_camera_outlined, label: ctx.tr('visit.photo'), onTap: () => run(photo)),
          if (hasPhone)
            RoundAction(
              icon: Icons.call_outlined,
              label: ctx.tr('client.call'),
              onTap: () => run(() => _open(Uri(scheme: 'tel', path: c.phone))),
            ),
          RoundAction(
            icon: Icons.close,
            label: ctx.tr('common.close'),
            color: AppColors.neutral,
            onTap: () => Navigator.pop(ctx),
          ),
        ];
        return SafeArea(
          child: Padding(
            padding: const EdgeInsets.fromLTRB(12, 0, 12, 12),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Padding(
                  padding: const EdgeInsets.fromLTRB(8, 0, 8, 10),
                  child: Text(
                    ctx.tr('client.allActions'),
                    style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w700),
                  ),
                ),
                GridView.count(
                  crossAxisCount: 4,
                  shrinkWrap: true,
                  childAspectRatio: 0.82,
                  physics: const NeverScrollableScrollPhysics(),
                  children: items,
                ),
              ],
            ),
          ),
        );
      },
    );
  }

  /// Документы по клиенту за сегодня (заказы, возвраты, оплаты).
  Widget _todayActions(Client c, Visit? here) {
    return StreamBuilder<List<Order>>(
      stream: _repo.watchOrders(clientId: c.id),
      builder: (context, os) {
        final orders = (os.data ?? []).where((o) => _today(o.orderedAt)).toList();
        return StreamBuilder<List<Payment>>(
          stream: _repo.watchPayments(clientId: c.id),
          builder: (context, ps) {
            final pays = (ps.data ?? []).where((p) => _today(p.paidAt)).toList();
            if (orders.isEmpty && pays.isEmpty) {
              return NoActions(
                title: context.tr('client.noActions'),
                hint: here == null ? context.tr('client.noActionsHint') : null,
              );
            }
            return Column(
              children: [
                for (final o in orders) Padding(padding: const EdgeInsets.only(bottom: 8), child: OrderTile(order: o)),
                for (final p in pays)
                  Padding(padding: const EdgeInsets.only(bottom: 8), child: PaymentTile(payment: p)),
              ],
            );
          },
        );
      },
    );
  }

  Widget _balanceTiles(Client c) {
    final debt = c.balance < 0;
    final free = c.creditLimit > 0 ? c.creditLimit + c.balance : null;
    return Row(
      children: [
        Expanded(
          child: StatTile(
            label: context.tr(debt ? 'client.debt' : 'client.balance'),
            value: money(c.balance),
            color: debt ? AppColors.danger : null,
          ),
        ),
        const SizedBox(width: 10),
        Expanded(
          child: StatTile(
            label: context.tr(free == null ? 'client.limit' : 'client.limitFree'),
            value: free == null ? context.tr('client.noLimit') : money(free),
            color: free != null && free < 0 ? AppColors.danger : null,
          ),
        ),
      ],
    );
  }

  /// Клиент, добавленный в приложении и ещё не принятый сервером.
  Widget _syncBanner(Client c) {
    final failed = c.syncState == 'failed';
    final color = failed ? AppColors.danger : AppColors.warning;
    return Card(
      color: color.withValues(alpha: 0.07),
      child: Padding(
        padding: const EdgeInsets.all(12),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text(
              failed
                  ? '${context.tr('newClient.rejected')}: ${c.syncError ?? ''}'
                  : context.tr('newClient.notSentHint'),
              style: TextStyle(color: color),
            ),
            if (failed) ...[
              const SizedBox(height: 8),
              Row(
                children: [
                  Expanded(
                    child: OutlinedButton(
                      onPressed: () async {
                        await _repo.discard(c.id);
                        if (mounted) Navigator.of(context).pop();
                      },
                      child: Text(context.tr('common.delete'), style: const TextStyle(color: AppColors.danger)),
                    ),
                  ),
                  const SizedBox(width: 8),
                  Expanded(
                    child: FilledButton(
                      onPressed: () async {
                        await _repo.retry(c.id);
                        if (mounted) context.read<SyncCubit>().sync();
                      },
                      child: Text(context.tr('doc.retry')),
                    ),
                  ),
                ],
              ),
            ],
          ],
        ),
      ),
    );
  }
}

/// «Подробно»: обложка с названием и адресом, ниже — поля клиента строками.
class ClientInfoPage extends StatelessWidget {
  const ClientInfoPage({super.key, required this.client, required this.directions, required this.showBalance});

  final Client client;
  final Map<String, String> directions;
  final bool showBalance;

  Future<void> _open(BuildContext context, Uri uri) async {
    if (!await launchUrl(uri, mode: LaunchMode.externalApplication) && context.mounted) {
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(context.tr('common.cannotOpen'))));
    }
  }

  @override
  Widget build(BuildContext context) {
    final c = client;
    final repo = sl<Repository>();
    final days = c.weekdays
        .split(',')
        .where((d) => d.isNotEmpty)
        .map((d) => weekdayShort(context, int.parse(d)))
        .join(', ');
    final parts = (jsonDecode(c.balancesJson) as List).cast<Map<String, dynamic>>();
    return Scaffold(
      body: FutureBuilder<(Map<String, String>, Map<String, String>)>(
        future: () async {
          return (await repo.refNames('client_category'), await repo.refNames('territory'));
        }(),
        builder: (context, refs) {
          final cats = refs.data?.$1 ?? const {};
          final terrs = refs.data?.$2 ?? const {};
          return CustomScrollView(
            slivers: [
              SliverAppBar(
                pinned: true,
                expandedHeight: 230,
                backgroundColor: Colors.white,
                flexibleSpace: FlexibleSpaceBar(
                  titlePadding: const EdgeInsetsDirectional.only(start: 56, bottom: 14, end: 16),
                  title: Text(
                    c.name,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: const TextStyle(fontSize: 17),
                  ),
                  background: Container(
                    color: const Color(0xFFE6EAF1),
                    child: const Icon(Icons.storefront_outlined, size: 96, color: Color(0xFFB4BDCB)),
                  ),
                ),
              ),
              SliverList.list(
                children: [
                  _row(
                    context,
                    context.tr('client.location'),
                    c.lat == null
                        ? context.tr('client.noLocation')
                        : '${c.lat!.toStringAsFixed(5)}, ${c.lng!.toStringAsFixed(5)}',
                    icon: c.lat == null ? null : Icons.location_on_outlined,
                    onIcon: () => _open(context, Uri.parse('https://maps.google.com/?q=${c.lat},${c.lng}')),
                  ),
                  if ((c.address ?? '').isNotEmpty) _row(context, context.tr('client.address'), c.address!),
                  if ((c.landmark ?? '').isNotEmpty) _row(context, context.tr('client.landmark'), c.landmark!),
                  _row(
                    context,
                    context.tr('client.phone'),
                    (c.phone ?? '').isEmpty ? '—' : c.phone!,
                    icon: (c.phone ?? '').isEmpty ? null : Icons.call_outlined,
                    onIcon: () => _open(context, Uri(scheme: 'tel', path: c.phone)),
                  ),
                  _row(context, context.tr('client.code'), c.code),
                  if ((c.legalName ?? '').isNotEmpty) _row(context, context.tr('client.legalName'), c.legalName!),
                  _row(context, context.tr('filter.category'), cats[c.categoryId] ?? '—'),
                  _row(context, context.tr('filter.territory'), terrs[c.territoryId] ?? '—'),
                  _row(context, context.tr('client.days'), days.isEmpty ? '—' : days),
                  _row(context, context.tr('client.contact'), (c.contactName ?? '').isEmpty ? '—' : c.contactName!),
                  if (showBalance) ...[
                    _row(context, context.tr('client.balance'), sum(c.balance)),
                    if (c.creditLimit > 0) _row(context, context.tr('client.limit'), sum(c.creditLimit)),
                    if (parts.length > 1 || (parts.length == 1 && parts.first['trade_direction_id'] != null))
                      for (final p in parts)
                        _row(
                          context,
                          directions[p['trade_direction_id']] ?? context.tr('client.noDirection'),
                          money((p['balance'] as num).toDouble()),
                        ),
                    Padding(
                      padding: const EdgeInsets.fromLTRB(16, 10, 16, 24),
                      child: Text(
                        context.tr('client.balanceNote'),
                        style: const TextStyle(color: AppColors.neutral, fontSize: 12),
                      ),
                    ),
                  ],
                ],
              ),
            ],
          );
        },
      ),
    );
  }

  Widget _row(BuildContext context, String label, String value, {IconData? icon, VoidCallback? onIcon}) => Container(
    color: Colors.white,
    padding: const EdgeInsets.fromLTRB(16, 10, 10, 10),
    decoration: null,
    child: Row(
      children: [
        Expanded(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(label, style: const TextStyle(color: AppColors.neutral, fontSize: 13.5)),
              const SizedBox(height: 2),
              Text(value, style: const TextStyle(fontSize: 16)),
            ],
          ),
        ),
        if (icon != null) CircleAction(icon: icon, onTap: onIcon),
      ],
    ),
  );
}

/// История клиента: заказы и оплаты.
class ClientHistoryPage extends StatelessWidget {
  const ClientHistoryPage({super.key, required this.client});

  final Client client;

  @override
  Widget build(BuildContext context) {
    final repo = sl<Repository>();
    return DefaultTabController(
      length: 2,
      child: Scaffold(
        appBar: AppBar(
          title: Text(client.name),
          bottom: TabBar(tabs: [Tab(text: context.tr('docs.orders')), Tab(text: context.tr('docs.payments'))]),
        ),
        body: TabBarView(
          children: [
            StreamBuilder<List<Order>>(
              stream: repo.watchOrders(clientId: client.id),
              builder: (context, s) {
                final rows = s.data ?? [];
                if (rows.isEmpty) return EmptyView(message: context.tr('docs.noOrders'));
                return ListView.separated(
                  padding: const EdgeInsets.all(12),
                  itemCount: rows.length,
                  separatorBuilder: (_, _) => const SizedBox(height: 8),
                  itemBuilder: (context, i) => OrderTile(order: rows[i]),
                );
              },
            ),
            StreamBuilder<List<Payment>>(
              stream: repo.watchPayments(clientId: client.id),
              builder: (context, s) {
                final rows = s.data ?? [];
                if (rows.isEmpty) return EmptyView(message: context.tr('docs.noPayments'));
                return ListView.separated(
                  padding: const EdgeInsets.all(12),
                  itemCount: rows.length,
                  separatorBuilder: (_, _) => const SizedBox(height: 8),
                  itemBuilder: (context, i) => PaymentTile(payment: rows[i]),
                );
              },
            ),
          ],
        ),
      ),
    );
  }
}

/// Строка заказа в списках.
class OrderTile extends StatelessWidget {
  const OrderTile({super.key, required this.order, this.clientName});

  final Order order;
  final String? clientName;

  @override
  Widget build(BuildContext context) {
    final o = order;
    return Card(
      child: InkWell(
        borderRadius: BorderRadius.circular(16),
        onTap: () => Navigator.of(context).push(MaterialPageRoute(builder: (_) => OrderDetailPage(orderId: o.id))),
        child: Padding(
          padding: const EdgeInsets.all(14),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(
                children: [
                  Expanded(
                    child: Text(
                      '${context.tr('kind.${o.kind}')} ${o.number ?? ''}'.trim(),
                      style: const TextStyle(fontWeight: FontWeight.w800, fontSize: 15.5),
                    ),
                  ),
                  OrderStatusPill(o.status),
                ],
              ),
              if (clientName != null) ...[const SizedBox(height: 2), Text(clientName!)],
              const SizedBox(height: 2),
              Text(money(o.total), style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 15.5)),
              Text(
                '${context.tr('doc.created')}: ${dateTime(o.orderedAt.toLocal())}',
                style: const TextStyle(color: AppColors.neutral, fontSize: 13),
              ),
              if ((o.comment ?? '').isNotEmpty)
                Text(
                  '${context.tr('order.comment')}: ${o.comment}',
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: const TextStyle(color: AppColors.neutral, fontSize: 13),
                ),
            ],
          ),
        ),
      ),
    );
  }
}
