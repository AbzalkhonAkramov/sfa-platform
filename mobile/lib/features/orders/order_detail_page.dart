import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_bloc/flutter_bloc.dart';

import '../../core/db/database.dart';
import '../../core/di/injection.dart';
import '../../core/format.dart';
import '../../core/sync/sync_cubit.dart';
import '../../core/theme/app_colors.dart';
import '../../core/widgets/labels.dart';
import '../../core/widgets/state_views.dart';
import '../../data/repository.dart';
import '../../l10n/l10n_ext.dart';

/// Заказ: строки, статус, нарушения; у неотправленного или отклонённого — «Повторить» и «Удалить».
class OrderDetailPage extends StatefulWidget {
  const OrderDetailPage({super.key, required this.orderId});

  final String orderId;

  @override
  State<OrderDetailPage> createState() => _OrderDetailPageState();
}

class _OrderDetailPageState extends State<OrderDetailPage> {
  final _repo = sl<Repository>();
  Map<String, Product> _products = {};
  Client? _client;
  Map<String, String> _reasons = {};

  @override
  void initState() {
    super.initState();
    () async {
      final p = await _repo.productsById();
      final r = await _repo.refNames('return_reason');
      if (mounted) setState(() => (_products = p, _reasons = r));
    }();
  }

  Future<void> _discard(Order o) async {
    final ok = await showDialog<bool>(
      context: context,
      builder:
          (ctx) => AlertDialog(
            title: Text(ctx.tr('doc.discardTitle')),
            content: Text(ctx.tr('doc.discardText')),
            actions: [
              TextButton(onPressed: () => Navigator.pop(ctx, false), child: Text(ctx.tr('common.cancel'))),
              FilledButton(
                style: FilledButton.styleFrom(backgroundColor: AppColors.danger),
                onPressed: () => Navigator.pop(ctx, true),
                child: Text(ctx.tr('common.delete')),
              ),
            ],
          ),
    );
    if (ok == true) {
      await _repo.discard(o.id);
      if (mounted) Navigator.of(context).pop();
    }
  }

  @override
  Widget build(BuildContext context) {
    return StreamBuilder<Order?>(
      stream: _repo.watchOrder(widget.orderId),
      builder: (context, snap) {
        final o = snap.data;
        if (o == null) {
          return Scaffold(
            appBar: AppBar(),
            body: snap.connectionState == ConnectionState.waiting ? const LoadingView() : const SizedBox(),
          );
        }
        if (_client?.id != o.clientId) {
          _repo.client(o.clientId).then((c) => mounted ? setState(() => _client = c) : null);
        }
        final lines = (jsonDecode(o.linesJson) as List).cast<Map<String, dynamic>>();
        final local = o.status == 'outbox' || o.status == 'failed';
        final sale = o.kind == 'sale';
        return Scaffold(
          appBar: AppBar(title: Text('${context.tr('kind.${o.kind}')} ${o.number ?? ''}'.trim())),
          body: ListView(
            padding: const EdgeInsets.all(12),
            children: [
              Card(
                child: Padding(
                  padding: const EdgeInsets.all(14),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Row(
                        children: [
                          Expanded(
                            child: Text(_client?.name ?? '', style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 16)),
                          ),
                          OrderStatusPill(o.status),
                        ],
                      ),
                      const SizedBox(height: 6),
                      Text(
                        '${context.tr('doc.date')}: ${dateTime(o.orderedAt)}',
                        style: const TextStyle(color: AppColors.neutral),
                      ),
                      if (o.shipDate != null)
                        Text(
                          '${context.tr('order.shipDate')}: ${date(o.shipDate!)}',
                          style: const TextStyle(color: AppColors.neutral),
                        ),
                      if (o.returnReasonId != null)
                        Text(
                          '${context.tr('order.reason')}: ${_reasons[o.returnReasonId] ?? ''}',
                          style: const TextStyle(color: AppColors.neutral),
                        ),
                      if ((o.comment ?? '').isNotEmpty) Padding(padding: const EdgeInsets.only(top: 6), child: Text(o.comment!)),
                      if (o.status == 'outbox')
                        Padding(
                          padding: const EdgeInsets.only(top: 8),
                          child: Text(context.tr('doc.queued'), style: const TextStyle(color: AppColors.warning)),
                        ),
                      if (o.status == 'pending_approval')
                        Padding(
                          padding: const EdgeInsets.only(top: 8),
                          child: Text(context.tr('doc.onApproval'), style: const TextStyle(color: AppColors.neutral)),
                        ),
                    ],
                  ),
                ),
              ),
              if (o.error != null)
                Padding(
                  padding: const EdgeInsets.only(top: 10),
                  child: Card(
                    color: AppColors.danger.withValues(alpha: 0.06),
                    child: Padding(
                      padding: const EdgeInsets.all(14),
                      child: Text('${context.tr('doc.rejected')}: ${o.error}', style: const TextStyle(color: AppColors.danger)),
                    ),
                  ),
                ),
              if (o.violations.isNotEmpty)
                Padding(
                  padding: const EdgeInsets.only(top: 10),
                  child: Card(
                    child: Padding(
                      padding: const EdgeInsets.all(14),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(context.tr('doc.violations'), style: const TextStyle(fontWeight: FontWeight.w700)),
                          for (final v in o.violations.split('\n')) Text('• $v'),
                        ],
                      ),
                    ),
                  ),
                ),
              const SizedBox(height: 10),
              Card(
                child: Column(
                  children: [
                    for (final l in lines)
                      ListTile(
                        dense: true,
                        title: Text(_products[l['product_id']]?.name ?? '—'),
                        subtitle: Text(
                          sale || o.kind == 'exchange'
                              ? '${qty(l['qty'] as num)} × ${money((l['price'] as num?) ?? 0)}${l['is_bonus'] == true ? ' · ${context.tr('doc.bonus')}' : ''}'
                              : qty(l['qty'] as num),
                        ),
                        trailing: Text(money((l['sum'] as num?) ?? 0)),
                      ),
                    const Divider(),
                    ListTile(
                      title: Text(context.tr('order.total'), style: const TextStyle(fontWeight: FontWeight.w700)),
                      trailing: Text(sum(o.total), style: const TextStyle(fontWeight: FontWeight.w800, fontSize: 16)),
                    ),
                  ],
                ),
              ),
            ],
          ),
          bottomNavigationBar:
              !local
                  ? null
                  : SafeArea(
                    child: Padding(
                      padding: const EdgeInsets.all(12),
                      child: Row(
                        children: [
                          Expanded(
                            child: OutlinedButton.icon(
                              onPressed: () => _discard(o),
                              icon: const Icon(Icons.delete_outline, color: AppColors.danger),
                              label: Text(context.tr('common.delete'), style: const TextStyle(color: AppColors.danger)),
                            ),
                          ),
                          const SizedBox(width: 10),
                          Expanded(
                            child: FilledButton.icon(
                              onPressed: () async {
                                if (o.status == 'failed') await _repo.retry(o.id);
                                if (context.mounted) context.read<SyncCubit>().sync();
                              },
                              icon: const Icon(Icons.send),
                              label: Text(context.tr(o.status == 'failed' ? 'doc.retry' : 'doc.sendNow')),
                            ),
                          ),
                        ],
                      ),
                    ),
                  ),
        );
      },
    );
  }
}
