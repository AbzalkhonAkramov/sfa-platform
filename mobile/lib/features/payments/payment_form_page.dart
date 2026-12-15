import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_bloc/flutter_bloc.dart';

import '../../core/db/database.dart';
import '../../core/di/injection.dart';
import '../../core/format.dart';
import '../../core/sync/sync_cubit.dart';
import '../../core/theme/app_colors.dart';
import '../../data/repository.dart';
import '../../l10n/l10n_ext.dart';

/// Приём оплаты от клиента. В долг и кассу деньги попадут после подтверждения кассиром.
class PaymentFormPage extends StatefulWidget {
  const PaymentFormPage({super.key, required this.client});

  final Client client;

  @override
  State<PaymentFormPage> createState() => _PaymentFormPageState();
}

class _PaymentFormPageState extends State<PaymentFormPage> {
  final _repo = sl<Repository>();
  final _amount = TextEditingController();
  final _comment = TextEditingController();
  final _form = GlobalKey<FormState>();
  List<Ref> _methods = [];
  List<Order> _orders = [];
  String? _methodId;
  String? _orderId;
  bool _saving = false;

  @override
  void initState() {
    super.initState();
    () async {
      final methods = await _repo.refs('payment_method');
      final orders = await _repo.watchOrders(clientId: widget.client.id).first;
      if (!mounted) return;
      setState(() {
        _methods = methods;
        _methodId = methods.isEmpty ? null : methods.first.id;
        _orders =
            orders.where((o) => o.kind == 'sale' && !['cancelled', 'rejected', 'failed', 'returned'].contains(o.status)).toList();
      });
    }();
    if (widget.client.balance < 0) _amount.text = money(-widget.client.balance);
  }

  @override
  void dispose() {
    _amount.dispose();
    _comment.dispose();
    super.dispose();
  }

  Future<void> _save() async {
    if (!(_form.currentState?.validate() ?? false)) return;
    setState(() => _saving = true);
    await _repo.createPayment(
      client: widget.client,
      amount: parseNum(_amount.text)!,
      methodId: _methodId,
      orderId: _orderId,
      comment: _comment.text,
    );
    if (!mounted) return;
    context.read<SyncCubit>().pushNow();
    ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(context.tr('pay.saved'))));
    Navigator.of(context).pop();
  }

  @override
  Widget build(BuildContext context) {
    final c = widget.client;
    return Scaffold(
      appBar: AppBar(title: Text(context.tr('pay.title'))),
      body: Form(
        key: _form,
        child: ListView(
          padding: const EdgeInsets.all(16),
          children: [
            Text(c.name, style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 16)),
            if (c.balance < 0)
              Text('${context.tr('client.debt')}: ${sum(-c.balance)}', style: const TextStyle(color: AppColors.danger)),
            const SizedBox(height: 16),
            TextFormField(
              controller: _amount,
              autofocus: true,
              keyboardType: const TextInputType.numberWithOptions(decimal: true),
              inputFormatters: [FilteringTextInputFormatter.allow(RegExp(r'[0-9\s.,]'))],
              decoration: InputDecoration(labelText: context.tr('pay.amount'), suffixText: 'сум'),
              style: const TextStyle(fontSize: 20, fontWeight: FontWeight.w700),
              validator: (v) {
                final n = parseNum(v ?? '');
                return (n == null || n <= 0) ? context.tr('pay.amountInvalid') : null;
              },
            ),
            const SizedBox(height: 14),
            if (_methods.isNotEmpty)
              DropdownButtonFormField<String>(
                initialValue: _methodId,
                decoration: InputDecoration(labelText: context.tr('pay.method')),
                items: [for (final m in _methods) DropdownMenuItem(value: m.id, child: Text(m.name))],
                onChanged: (v) => setState(() => _methodId = v),
              ),
            const SizedBox(height: 14),
            if (_orders.isNotEmpty)
              DropdownButtonFormField<String?>(
                initialValue: _orderId,
                decoration: InputDecoration(labelText: context.tr('pay.order'), helperText: context.tr('pay.orderHint')),
                items: [
                  DropdownMenuItem(value: null, child: Text(context.tr('pay.noOrder'))),
                  for (final o in _orders)
                    DropdownMenuItem(
                      value: o.id,
                      child: Text('${o.number ?? context.tr('status.outbox')} · ${date(o.orderedAt)} · ${money(o.total)}'),
                    ),
                ],
                onChanged: (v) => setState(() => _orderId = v),
              ),
            const SizedBox(height: 14),
            TextFormField(
              controller: _comment,
              maxLength: 1000,
              decoration: InputDecoration(labelText: context.tr('order.comment')),
            ),
            const SizedBox(height: 8),
            Text(context.tr('pay.unconfirmedNote'), style: const TextStyle(color: AppColors.neutral, fontSize: 12.5)),
          ],
        ),
      ),
      bottomNavigationBar: SafeArea(
        child: Padding(
          padding: const EdgeInsets.all(12),
          child: FilledButton.icon(
            style: FilledButton.styleFrom(minimumSize: const Size.fromHeight(52)),
            onPressed: _saving ? null : _save,
            icon: const Icon(Icons.check),
            label: Text(context.tr('pay.save')),
          ),
        ),
      ),
    );
  }
}
