import 'package:flutter/material.dart';

import '../../core/db/database.dart';
import '../../core/di/injection.dart';
import '../../core/widgets/state_views.dart';
import '../../core/widgets/sync_button.dart';
import '../../data/repository.dart';
import '../../l10n/l10n_ext.dart';
import '../clients/client_page.dart';
import '../payments/payment_sheet.dart';
import '../visits/visit_tile.dart';

/// Все документы агента: заказы и оплаты (на устройстве и с сервера за 30 дней).
class DocumentsPage extends StatelessWidget {
  const DocumentsPage({super.key});

  @override
  Widget build(BuildContext context) {
    final repo = sl<Repository>();
    return DefaultTabController(
      length: 3,
      child: Scaffold(
        appBar: AppBar(
          title: Text(context.tr('docs.title')),
          actions: const [SyncButton()],
          bottom: TabBar(
            tabs: [
              Tab(text: context.tr('docs.orders')),
              Tab(text: context.tr('docs.payments')),
              Tab(text: context.tr('docs.visits')),
            ],
          ),
        ),
        body: StreamBuilder<List<Client>>(
          stream: repo.watchClients(),
          builder: (context, cs) {
            final names = {for (final c in cs.data ?? <Client>[]) c.id: c.name};
            return TabBarView(
              children: [
                StreamBuilder<List<Order>>(
                  stream: repo.watchOrders(),
                  builder: (context, s) {
                    if (!s.hasData) return const LoadingView();
                    final rows = s.data!;
                    if (rows.isEmpty) return EmptyView(message: context.tr('docs.noOrders'), icon: Icons.receipt_long_outlined);
                    return ListView.separated(
                      padding: const EdgeInsets.all(12),
                      itemCount: rows.length,
                      separatorBuilder: (_, _) => const SizedBox(height: 8),
                      itemBuilder: (context, i) => OrderTile(order: rows[i], clientName: names[rows[i].clientId]),
                    );
                  },
                ),
                StreamBuilder<List<Payment>>(
                  stream: repo.watchPayments(),
                  builder: (context, s) {
                    if (!s.hasData) return const LoadingView();
                    final rows = s.data!;
                    if (rows.isEmpty) return EmptyView(message: context.tr('docs.noPayments'), icon: Icons.payments_outlined);
                    return ListView.separated(
                      padding: const EdgeInsets.all(12),
                      itemCount: rows.length,
                      separatorBuilder: (_, _) => const SizedBox(height: 8),
                      itemBuilder: (context, i) => PaymentTile(payment: rows[i], clientName: names[rows[i].clientId]),
                    );
                  },
                ),
                StreamBuilder<List<Visit>>(
                  stream: repo.watchVisits(),
                  builder: (context, s) {
                    if (!s.hasData) return const LoadingView();
                    final rows = s.data!;
                    if (rows.isEmpty) return EmptyView(message: context.tr('docs.noVisits'), icon: Icons.storefront_outlined);
                    return ListView.separated(
                      padding: const EdgeInsets.all(12),
                      itemCount: rows.length,
                      separatorBuilder: (_, _) => const SizedBox(height: 8),
                      itemBuilder: (context, i) => VisitTile(visit: rows[i], clientName: names[rows[i].clientId]),
                    );
                  },
                ),
              ],
            );
          },
        ),
      ),
    );
  }
}
