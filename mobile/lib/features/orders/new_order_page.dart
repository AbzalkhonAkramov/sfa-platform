import 'package:flutter/material.dart';

import '../../core/db/database.dart';
import '../../core/di/injection.dart';
import '../../core/format.dart';
import '../../core/theme/app_colors.dart';
import '../../core/widgets/state_views.dart';
import '../../core/widgets/sync_button.dart';
import '../../data/repository.dart';
import '../../l10n/l10n_ext.dart';
import '../clients/client_page.dart';
import 'order_form_page.dart';

/// Вкладка «Заказ»: выбрать клиента и сразу перейти к набору товаров.
/// Клиент с идущим визитом — первым, затем клиенты сегодняшнего маршрута.
class NewOrderPage extends StatefulWidget {
  const NewOrderPage({super.key});

  @override
  State<NewOrderPage> createState() => _NewOrderPageState();
}

class _NewOrderPageState extends State<NewOrderPage> {
  final _repo = sl<Repository>();
  final _search = TextEditingController();
  AppSettingsCfg _cfg = const AppSettingsCfg({});
  bool _todayOnly = true;
  String _q = '';

  @override
  void initState() {
    super.initState();
    _repo.config().then((c) {
      if (mounted) setState(() => _cfg = c);
    });
  }

  @override
  void dispose() {
    _search.dispose();
    super.dispose();
  }

  bool _match(Client c, int today) {
    if (c.syncState == 'failed') return false;
    if (_q.isEmpty) {
      return !_todayOnly || c.weekdays.split(',').contains('$today');
    }
    final q = _q.toLowerCase();
    return c.name.toLowerCase().contains(q) ||
        c.code.toLowerCase().contains(q) ||
        (c.address ?? '').toLowerCase().contains(q) ||
        (c.phone ?? '').contains(q);
  }

  void _open(Client c, Visit? active) {
    final here = active != null && active.clientId == c.id ? active : null;
    if (_cfg.orderRequiresVisit && here == null) {
      ScaffoldMessenger.of(context)
        ..clearSnackBars()
        ..showSnackBar(
          SnackBar(
            content: Text(context.tr('visit.startFirst')),
            action: SnackBarAction(
              label: context.tr('neworder.openClient'),
              onPressed:
                  () => Navigator.of(context).push(MaterialPageRoute(builder: (_) => ClientPage(clientId: c.id))),
            ),
          ),
        );
      return;
    }
    Navigator.of(
      context,
    ).push(MaterialPageRoute(builder: (_) => OrderFormPage(client: c, kind: 'sale', visitId: here?.id)));
  }

  @override
  Widget build(BuildContext context) {
    final today = DateTime.now().weekday;
    return Scaffold(
      appBar: AppBar(title: Text(context.tr('order.newTitle')), actions: const [SyncButton()]),
      body: StreamBuilder<Visit?>(
        stream: _repo.watchActiveVisit(),
        builder: (context, vs) {
          final active = vs.data;
          return StreamBuilder<List<Client>>(
            stream: _repo.watchClients(),
            builder: (context, snap) {
              if (!snap.hasData) return const LoadingView();
              final all = snap.data!;
              final list = all.where((c) => _match(c, today)).toList();
              if (active != null) {
                final i = list.indexWhere((c) => c.id == active.clientId);
                if (i > 0) list.insert(0, list.removeAt(i));
              }
              return Column(
                children: [
                  Padding(
                    padding: const EdgeInsets.fromLTRB(12, 8, 12, 4),
                    child: TextField(
                      controller: _search,
                      decoration: InputDecoration(
                        hintText: context.tr('route.search'),
                        prefixIcon: const Icon(Icons.search),
                        isDense: true,
                        suffixIcon:
                            _q.isEmpty
                                ? null
                                : IconButton(
                                  icon: const Icon(Icons.close),
                                  onPressed: () {
                                    _search.clear();
                                    setState(() => _q = '');
                                  },
                                ),
                      ),
                      onChanged: (v) => setState(() => _q = v.trim()),
                    ),
                  ),
                  if (_q.isEmpty)
                    Padding(
                      padding: const EdgeInsets.fromLTRB(12, 4, 12, 4),
                      child: Row(
                        children: [
                          ChoiceChip(
                            label: Text(context.tr('neworder.today')),
                            selected: _todayOnly,
                            onSelected: (_) => setState(() => _todayOnly = true),
                          ),
                          const SizedBox(width: 6),
                          ChoiceChip(
                            label: Text('${context.tr('route.all')} · ${all.length}'),
                            selected: !_todayOnly,
                            onSelected: (_) => setState(() => _todayOnly = false),
                          ),
                        ],
                      ),
                    ),
                  Expanded(
                    child:
                        list.isEmpty
                            ? EmptyView(
                              message: context.tr(all.isEmpty ? 'route.noClients' : 'neworder.empty'),
                              icon: Icons.storefront_outlined,
                            )
                            : ListView.separated(
                              padding: const EdgeInsets.fromLTRB(12, 4, 12, 24),
                              itemCount: list.length,
                              separatorBuilder: (_, _) => const SizedBox(height: 6),
                              itemBuilder: (context, i) {
                                final c = list[i];
                                final visiting = active?.clientId == c.id;
                                return Card(
                                  color: visiting ? AppColors.brand.withValues(alpha: 0.06) : null,
                                  child: ListTile(
                                    shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(16)),
                                    leading: CircleAvatar(
                                      backgroundColor: const Color(0xFFEEF2FF),
                                      child: Icon(
                                        visiting ? Icons.where_to_vote : Icons.storefront_outlined,
                                        color: AppColors.brand,
                                      ),
                                    ),
                                    title: Text(c.name, style: const TextStyle(fontWeight: FontWeight.w600)),
                                    subtitle: Text(
                                      visiting ? context.tr('neworder.visiting') : (c.address ?? c.code),
                                      maxLines: 1,
                                      overflow: TextOverflow.ellipsis,
                                      style: TextStyle(color: visiting ? AppColors.brand : AppColors.neutral),
                                    ),
                                    trailing:
                                        _cfg.showBalance && c.balance < 0
                                            ? Text(
                                              money(-c.balance),
                                              style: const TextStyle(color: AppColors.danger, fontWeight: FontWeight.w600),
                                            )
                                            : const Icon(Icons.add_shopping_cart, color: AppColors.brand),
                                    onTap: () => _open(c, active),
                                  ),
                                );
                              },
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
