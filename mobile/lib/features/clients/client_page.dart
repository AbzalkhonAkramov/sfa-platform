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
import '../../core/widgets/sync_button.dart';
import '../../data/repository.dart';
import '../../l10n/l10n_ext.dart';
import '../orders/order_detail_page.dart';
import '../orders/order_form_page.dart';
import '../payments/payment_form_page.dart';
import '../payments/payment_sheet.dart';
import '../visits/visit_panel.dart';

/// Карточка клиента: контакты, баланс по направлениям, действия (заказ, возврат, оплата) и история.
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
            void act(Widget page) =>
                blocked
                    ? ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(context.tr('visit.startFirst'))))
                    : _go(page);
            return DefaultTabController(
              length: 2,
              child: Scaffold(
                appBar: AppBar(title: Text(c.name), actions: const [SyncButton()]),
                body: NestedScrollView(
                  headerSliverBuilder:
                      (context, _) => [
                        SliverToBoxAdapter(
                          child: Padding(
                            padding: const EdgeInsets.fromLTRB(12, 8, 12, 0),
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.stretch,
                              children: [
                                _info(c),
                                if (c.syncState != null) ...[const SizedBox(height: 10), _syncBanner(c)],
                                if (_cfg.showBalance) ...[const SizedBox(height: 10), _balance(c)],
                                const SizedBox(height: 12),
                                VisitPanel(client: c, cfg: _cfg, active: active),
                                const SizedBox(height: 10),
                                Row(
                                  children: [
                                    Expanded(
                                      child: FilledButton.icon(
                                        onPressed: () => act(OrderFormPage(client: c, kind: 'sale', visitId: here?.id)),
                                        icon: const Icon(Icons.add_shopping_cart),
                                        label: Text(context.tr('client.newOrder')),
                                      ),
                                    ),
                                    if (_cfg.allowShelfReturn) ...[
                                      const SizedBox(width: 8),
                                      Expanded(
                                        child: OutlinedButton.icon(
                                          onPressed: () => act(OrderFormPage(client: c, kind: 'shelf_return', visitId: here?.id)),
                                          icon: const Icon(Icons.assignment_return_outlined),
                                          label: Text(context.tr('client.return')),
                                        ),
                                      ),
                                    ],
                                  ],
                                ),
                                if (canPay) ...[
                                  const SizedBox(height: 8),
                                  OutlinedButton.icon(
                                    onPressed: () => act(PaymentFormPage(client: c)),
                                    icon: const Icon(Icons.payments_outlined),
                                    label: Text(context.tr('client.payment')),
                                  ),
                                ],
                                const SizedBox(height: 8),
                              ],
                            ),
                          ),
                        ),
                        SliverToBoxAdapter(
                          child: TabBar(tabs: [Tab(text: context.tr('docs.orders')), Tab(text: context.tr('docs.payments'))]),
                        ),
                      ],
                  body: TabBarView(
                    children: [
                      StreamBuilder<List<Order>>(
                        stream: _repo.watchOrders(clientId: c.id),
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
                        stream: _repo.watchPayments(clientId: c.id),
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
              ),
            );
          },
        );
      },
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
              failed ? '${context.tr('newClient.rejected')}: ${c.syncError ?? ''}' : context.tr('newClient.notSentHint'),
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

  Widget _info(Client c) {
    final days = c.weekdays.split(',').where((d) => d.isNotEmpty).map((d) => weekdayShort(context, int.parse(d))).join(', ');
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(14),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                Expanded(
                  child: Text('${context.tr('client.code')}: ${c.code}', style: const TextStyle(color: AppColors.neutral)),
                ),
                if (c.status == 'pending')
                  Text(
                    context.tr('client.pending'),
                    style: const TextStyle(color: AppColors.warning, fontWeight: FontWeight.w600),
                  ),
              ],
            ),
            if ((c.legalName ?? '').isNotEmpty) _line(Icons.business_outlined, c.legalName!),
            if ((c.address ?? '').isNotEmpty) _line(Icons.place_outlined, c.address!),
            if ((c.landmark ?? '').isNotEmpty) _line(Icons.flag_outlined, c.landmark!),
            if ((c.contactName ?? '').isNotEmpty) _line(Icons.person_outline, c.contactName!),
            if (days.isNotEmpty) _line(Icons.event_repeat_outlined, days),
            const SizedBox(height: 6),
            Row(
              children: [
                if ((c.phone ?? '').isNotEmpty)
                  TextButton.icon(
                    onPressed: () => _open(Uri(scheme: 'tel', path: c.phone)),
                    icon: const Icon(Icons.call_outlined),
                    label: Text(c.phone!),
                  ),
                const Spacer(),
                if (c.lat != null && c.lng != null)
                  TextButton.icon(
                    onPressed: () => _open(Uri.parse('https://maps.google.com/?q=${c.lat},${c.lng}')),
                    icon: const Icon(Icons.map_outlined),
                    label: Text(context.tr('client.map')),
                  ),
              ],
            ),
          ],
        ),
      ),
    );
  }

  Widget _line(IconData icon, String text) => Padding(
    padding: const EdgeInsets.only(top: 6),
    child: Row(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [Icon(icon, size: 18, color: AppColors.neutral), const SizedBox(width: 8), Expanded(child: Text(text))],
    ),
  );

  Widget _balance(Client c) {
    final parts = (jsonDecode(c.balancesJson) as List).cast<Map<String, dynamic>>();
    final debt = c.balance < 0;
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(14),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                Text(context.tr(debt ? 'client.debt' : 'client.balance'), style: const TextStyle(color: AppColors.neutral)),
                const Spacer(),
                Text(
                  sum(c.balance.abs()),
                  style: TextStyle(
                    fontSize: 18,
                    fontWeight: FontWeight.w800,
                    color: debt ? AppColors.danger : (c.balance > 0 ? AppColors.success : null),
                  ),
                ),
              ],
            ),
            if (parts.length > 1 || (parts.length == 1 && parts.first['trade_direction_id'] != null))
              for (final p in parts)
                Padding(
                  padding: const EdgeInsets.only(top: 4),
                  child: Row(
                    children: [
                      Text(
                        _directions[p['trade_direction_id']] ?? context.tr('client.noDirection'),
                        style: const TextStyle(color: AppColors.neutral, fontSize: 13),
                      ),
                      const Spacer(),
                      Text(money((p['balance'] as num).toDouble()), style: const TextStyle(fontSize: 13)),
                    ],
                  ),
                ),
            if (c.creditLimit > 0)
              Padding(
                padding: const EdgeInsets.only(top: 4),
                child: Text(
                  '${context.tr('client.limit')}: ${sum(c.creditLimit)}',
                  style: const TextStyle(color: AppColors.neutral, fontSize: 13),
                ),
              ),
            Padding(
              padding: const EdgeInsets.only(top: 6),
              child: Text(context.tr('client.balanceNote'), style: const TextStyle(color: AppColors.neutral, fontSize: 11.5)),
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
      child: ListTile(
        onTap: () => Navigator.of(context).push(MaterialPageRoute(builder: (_) => OrderDetailPage(orderId: o.id))),
        title: Row(
          children: [
            Expanded(
              child: Text(
                '${context.tr('kind.${o.kind}')} ${o.number ?? ''}'.trim(),
                style: const TextStyle(fontWeight: FontWeight.w700),
              ),
            ),
            OrderStatusPill(o.status),
          ],
        ),
        subtitle: Text([if (clientName != null) clientName!, dateTime(o.orderedAt)].join(' · ')),
        trailing: Text(sum(o.total), style: const TextStyle(fontWeight: FontWeight.w700)),
      ),
    );
  }
}
