import 'package:flutter/material.dart';
import 'package:flutter_bloc/flutter_bloc.dart';

import '../../core/db/database.dart';
import '../../core/di/injection.dart';
import '../../core/format.dart';
import '../../core/settings/settings_cubit.dart';
import '../../core/sync/sync_cubit.dart';
import '../../core/theme/app_colors.dart';
import '../../core/widgets/state_views.dart';
import '../../data/repository.dart';
import '../../l10n/l10n_ext.dart';

/// Новый заказ (sale) или возврат с полки (shelf_return). Работает без сети: сохраняется на устройстве
/// и уходит на сервер при синхронизации.
class OrderFormPage extends StatefulWidget {
  const OrderFormPage({super.key, required this.client, required this.kind, this.visitId});

  final Client client;
  final String kind;

  /// Идущий визит к этому клиенту — заказ привязывается к нему.
  final String? visitId;

  @override
  State<OrderFormPage> createState() => _OrderFormPageState();
}

class _OrderFormPageState extends State<OrderFormPage> {
  final _repo = sl<Repository>();
  bool get _sale => widget.kind == 'sale';

  AppSettingsCfg _cfg = const AppSettingsCfg({});
  List<Warehouse> _warehouses = [];
  List<Ref> _priceTypes = [];
  List<Ref> _reasons = [];
  Map<String, String> _categories = {};
  String? _warehouseId;
  String? _priceTypeId;
  String? _reasonId;
  String? _category;
  String _q = '';
  List<CatalogItem>? _items;
  final Map<String, DraftLine> _lines = {};

  @override
  void initState() {
    super.initState();
    _init();
  }

  Future<void> _init() async {
    final cfg = await _repo.config();
    final whs = await _repo.warehouses();
    final pts = await _repo.salePriceTypes();
    final reasons = await _repo.refs('return_reason');
    final cats = await _repo.refNames('product_category');
    final pt = await _repo.defaultPriceType(widget.client);
    setState(() {
      _cfg = cfg;
      _warehouses = whs;
      _priceTypes = pts;
      _reasons = reasons;
      _categories = cats;
      _warehouseId = whs.isEmpty ? null : whs.first.id;
      _priceTypeId = pt;
    });
    await _load();
  }

  Future<void> _load() async {
    final items = await _repo.catalog(priceTypeId: _priceTypeId, warehouseId: _sale ? _warehouseId : null);
    if (!mounted) return;
    setState(() {
      _items = items;
      for (final l in _lines.values) {
        final it = items.firstWhere((i) => i.product.id == l.product.id);
        l.price = it.price ?? 0;
      }
    });
  }

  double get _total => _lines.values.fold(0, (s, l) => s + l.sum);

  void _setQty(CatalogItem it, double q) {
    setState(() {
      if (q <= 0) {
        _lines.remove(it.product.id);
      } else {
        (_lines[it.product.id] ??= DraftLine(product: it.product, qty: 0, price: it.price ?? 0)).qty = q;
      }
    });
  }

  Future<void> _editQty(CatalogItem it) async {
    final ctl = TextEditingController(text: _lines[it.product.id] == null ? '' : qty(_lines[it.product.id]!.qty));
    final res = await showDialog<double>(
      context: context,
      builder:
          (ctx) => AlertDialog(
            title: Text(it.product.name),
            content: TextField(
              controller: ctl,
              autofocus: true,
              keyboardType: const TextInputType.numberWithOptions(decimal: true),
              decoration: InputDecoration(
                labelText: ctx.tr('order.qtyPcs'),
                helperText: it.product.pcsInBlock > 1 ? ctx.tr('order.inBlock', {'n': it.product.pcsInBlock}) : null,
              ),
            ),
            actions: [
              TextButton(onPressed: () => Navigator.pop(ctx), child: Text(ctx.tr('common.cancel'))),
              FilledButton(onPressed: () => Navigator.pop(ctx, parseNum(ctl.text) ?? 0), child: Text(ctx.tr('common.ok'))),
            ],
          ),
    );
    if (res != null) _setQty(it, res);
  }

  List<CatalogItem> get _visible {
    final q = _q.toLowerCase();
    final showStock = _sale;
    return [
      for (final it in _items ?? <CatalogItem>[])
        if ((_category == null || it.product.categoryId == _category) &&
            (q.isEmpty ||
                it.product.name.toLowerCase().contains(q) ||
                it.product.code.toLowerCase().contains(q) ||
                it.product.barcodes.contains(q)) &&
            !(showStock && _cfg.hideOutOfStock && (it.available ?? 1) <= 0 && !_lines.containsKey(it.product.id)) &&
            !(_sale && it.price == null))
          it,
    ];
  }

  Future<void> _review() async {
    if (_lines.isEmpty) return;
    final saved = await Navigator.of(context).push<bool>(
      MaterialPageRoute(
        builder:
            (_) => _ReviewPage(
              client: widget.client,
              kind: widget.kind,
              lines: _lines.values.toList(),
              items: {for (final it in _items!) it.product.id: it},
              cfg: _cfg,
              warehouseId: _sale ? _warehouseId : null,
              priceTypeId: _priceTypeId,
              reasonId: _reasonId,
              reasons: _reasons,
              visitId: widget.visitId,
            ),
      ),
    );
    if (saved == true && mounted) Navigator.of(context).pop();
  }

  @override
  Widget build(BuildContext context) {
    final showStock = context.watch<SettingsCubit>().state.showCatalogStock;
    final cats = {for (final it in _items ?? <CatalogItem>[]) it.product.categoryId}..remove(null);
    return Scaffold(
      appBar: AppBar(
        title: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(context.tr(_sale ? 'order.newTitle' : 'order.returnTitle')),
            Text(widget.client.name, style: const TextStyle(fontSize: 13, color: AppColors.neutral, fontWeight: FontWeight.w400)),
          ],
        ),
      ),
      body:
          _items == null
              ? const LoadingView()
              : Column(
                children: [
                  Padding(
                    padding: const EdgeInsets.fromLTRB(12, 8, 12, 0),
                    child: Wrap(
                      spacing: 8,
                      runSpacing: 8,
                      children: [
                        if (_sale && _warehouses.length > 1)
                          _Picker(
                            icon: Icons.warehouse_outlined,
                            value: _warehouseId,
                            options: {for (final w in _warehouses) w.id: w.name},
                            onChanged: (v) {
                              setState(() => _warehouseId = v);
                              _load();
                            },
                          ),
                        if (_sale && _priceTypes.length > 1 && _cfg.allowManualPriceType)
                          _Picker(
                            icon: Icons.sell_outlined,
                            value: _priceTypeId,
                            options: {for (final p in _priceTypes) p.id: p.name},
                            onChanged: (v) {
                              setState(() => _priceTypeId = v);
                              _load();
                            },
                          ),
                        if (!_sale)
                          _Picker(
                            icon: Icons.report_problem_outlined,
                            hint: context.tr('order.reason'),
                            value: _reasonId,
                            options: {for (final r in _reasons) r.id: r.name},
                            onChanged: (v) => setState(() => _reasonId = v),
                          ),
                      ],
                    ),
                  ),
                  Padding(
                    padding: const EdgeInsets.fromLTRB(12, 8, 12, 4),
                    child: TextField(
                      decoration: InputDecoration(
                        hintText: context.tr('order.search'),
                        prefixIcon: const Icon(Icons.search),
                        isDense: true,
                      ),
                      onChanged: (v) => setState(() => _q = v.trim()),
                    ),
                  ),
                  if (cats.length > 1)
                    SizedBox(
                      height: 44,
                      child: ListView(
                        scrollDirection: Axis.horizontal,
                        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 4),
                        children: [
                          ChoiceChip(
                            label: Text(context.tr('route.all')),
                            selected: _category == null,
                            onSelected: (_) => setState(() => _category = null),
                          ),
                          for (final c in cats) ...[
                            const SizedBox(width: 6),
                            ChoiceChip(
                              label: Text(_categories[c] ?? '—'),
                              selected: _category == c,
                              onSelected: (_) => setState(() => _category = c),
                            ),
                          ],
                        ],
                      ),
                    ),
                  if (_sale && _priceTypeId == null)
                    Padding(
                      padding: const EdgeInsets.all(12),
                      child: Text(context.tr('order.noPriceType'), style: const TextStyle(color: AppColors.danger)),
                    ),
                  Expanded(
                    child:
                        _visible.isEmpty
                            ? EmptyView(message: context.tr('order.noProducts'))
                            : ListView.separated(
                              padding: const EdgeInsets.fromLTRB(12, 4, 12, 100),
                              itemCount: _visible.length,
                              separatorBuilder: (_, _) => const SizedBox(height: 6),
                              itemBuilder: (context, i) {
                                final it = _visible[i];
                                return _ProductRow(
                                  item: it,
                                  line: _lines[it.product.id],
                                  showStock: showStock && _sale,
                                  showPrice: _sale,
                                  onQty: (q) => _setQty(it, q),
                                  onTapQty: () => _editQty(it),
                                );
                              },
                            ),
                  ),
                ],
              ),
      bottomNavigationBar:
          _lines.isEmpty
              ? null
              : SafeArea(
                child: Padding(
                  padding: const EdgeInsets.fromLTRB(12, 8, 12, 8),
                  child: FilledButton(
                    style: FilledButton.styleFrom(minimumSize: const Size.fromHeight(52)),
                    onPressed: (!_sale && _reasonId == null) ? null : _review,
                    child: Text(
                      !_sale && _reasonId == null
                          ? context.tr('order.chooseReason')
                          : '${context.tr('order.next')} · ${_lines.length} ${context.tr('order.items')}${_sale ? ' · ${sum(_total)}' : ''}',
                    ),
                  ),
                ),
              ),
    );
  }
}

class _Picker extends StatelessWidget {
  const _Picker({required this.icon, required this.value, required this.options, required this.onChanged, this.hint});

  final IconData icon;
  final String? value;
  final String? hint;
  final Map<String, String> options;
  final ValueChanged<String?> onChanged;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 10),
      decoration: BoxDecoration(
        border: Border.all(color: AppColors.line),
        borderRadius: BorderRadius.circular(10),
        color: Colors.white,
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          Icon(icon, size: 18, color: AppColors.neutral),
          const SizedBox(width: 6),
          DropdownButton<String>(
            value: value,
            hint: hint == null ? null : Text(hint!),
            underline: const SizedBox(),
            items: [for (final e in options.entries) DropdownMenuItem(value: e.key, child: Text(e.value))],
            onChanged: onChanged,
          ),
        ],
      ),
    );
  }
}

class _ProductRow extends StatelessWidget {
  const _ProductRow({
    required this.item,
    required this.line,
    required this.showStock,
    required this.showPrice,
    required this.onQty,
    required this.onTapQty,
  });

  final CatalogItem item;
  final DraftLine? line;
  final bool showStock;
  final bool showPrice;
  final ValueChanged<double> onQty;
  final VoidCallback onTapQty;

  @override
  Widget build(BuildContext context) {
    final p = item.product;
    final q = line?.qty ?? 0;
    final avail = item.available;
    final over = showStock && avail != null && q > avail;
    final block = p.pcsInBlock;
    return Card(
      color: q > 0 ? AppColors.brand.withValues(alpha: 0.04) : null,
      child: Padding(
        padding: const EdgeInsets.fromLTRB(12, 10, 6, 10),
        child: Row(
          children: [
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(p.name, style: const TextStyle(fontWeight: FontWeight.w600)),
                  const SizedBox(height: 2),
                  Wrap(
                    spacing: 10,
                    children: [
                      if (showPrice && item.price != null) Text(sum(item.price!), style: const TextStyle(color: AppColors.brand)),
                      if (showStock && avail != null)
                        Text(
                          '${context.tr('order.stock')}: ${qty(avail)}',
                          style: TextStyle(color: avail <= 0 || over ? AppColors.danger : AppColors.neutral, fontSize: 12.5),
                        ),
                      if (block > 1)
                        Text(
                          context.tr('order.inBlock', {'n': block}),
                          style: const TextStyle(color: AppColors.neutral, fontSize: 12.5),
                        ),
                    ],
                  ),
                ],
              ),
            ),
            if (q > 0) IconButton(onPressed: () => onQty(q - 1), icon: const Icon(Icons.remove_circle_outline)),
            if (q > 0)
              InkWell(
                onTap: onTapQty,
                child: Container(
                  constraints: const BoxConstraints(minWidth: 40),
                  padding: const EdgeInsets.symmetric(vertical: 6, horizontal: 4),
                  alignment: Alignment.center,
                  child: Text(
                    qty(q),
                    style: TextStyle(fontWeight: FontWeight.w800, fontSize: 16, color: over ? AppColors.danger : null),
                  ),
                ),
              ),
            IconButton(onPressed: () => onQty(q + 1), icon: const Icon(Icons.add_circle, color: AppColors.brand)),
            if (block > 1)
              TextButton(
                onPressed: () => onQty(q + block),
                style: TextButton.styleFrom(minimumSize: const Size(44, 36), padding: const EdgeInsets.symmetric(horizontal: 6)),
                child: Text('+$block'),
              ),
          ],
        ),
      ),
    );
  }
}

/// Проверка и сохранение: строки, комментарий, дата отгрузки, предупреждения.
class _ReviewPage extends StatefulWidget {
  const _ReviewPage({
    required this.client,
    required this.kind,
    required this.lines,
    required this.items,
    required this.cfg,
    required this.warehouseId,
    required this.priceTypeId,
    required this.reasonId,
    required this.reasons,
    this.visitId,
  });

  final Client client;
  final String kind;
  final List<DraftLine> lines;
  final Map<String, CatalogItem> items;
  final AppSettingsCfg cfg;
  final String? warehouseId;
  final String? priceTypeId;
  final String? reasonId;
  final List<Ref> reasons;
  final String? visitId;

  @override
  State<_ReviewPage> createState() => _ReviewPageState();
}

class _ReviewPageState extends State<_ReviewPage> {
  final _comment = TextEditingController();
  DateTime? _shipDate;
  bool _saving = false;

  bool get _sale => widget.kind == 'sale';
  double get _total => widget.lines.fold(0, (s, l) => s + l.sum);

  @override
  void dispose() {
    _comment.dispose();
    super.dispose();
  }

  List<String> _warnings(BuildContext context) {
    final w = <String>[];
    if (!_sale) return w;
    for (final l in widget.lines) {
      final a = widget.items[l.product.id]?.available;
      if (a != null && l.qty > a) w.add(context.tr('order.warnStock', {'name': l.product.name, 'n': qty(a)}));
    }
    final c = widget.client;
    if (c.creditLimit > 0 && -c.balance + _total > c.creditLimit) w.add(context.tr('order.warnLimit'));
    if (c.status == 'pending') w.add(context.tr('order.warnPending'));
    return w;
  }

  String? _error(BuildContext context) {
    if (_sale && widget.cfg.minSum > 0 && _total < widget.cfg.minSum) {
      return context.tr('order.minSum', {'sum': sum(widget.cfg.minSum)});
    }
    if (widget.cfg.commentRequired && _comment.text.trim().isEmpty) return context.tr('order.commentRequired');
    if (_sale && widget.cfg.shipDateRequired && _shipDate == null) return context.tr('order.shipDateRequired');
    return null;
  }

  Future<void> _save() async {
    setState(() => _saving = true);
    final repo = sl<Repository>();
    await repo.createOrder(
      kind: widget.kind,
      client: widget.client,
      lines: widget.lines,
      priceTypeId: _sale ? widget.priceTypeId : null,
      warehouseId: widget.warehouseId,
      returnReasonId: widget.reasonId,
      shipDate: _shipDate,
      comment: _comment.text,
      visitId: widget.visitId,
    );
    if (!mounted) return;
    context.read<SyncCubit>().pushNow();
    ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(context.tr('order.saved'))));
    Navigator.of(context).pop(true);
  }

  @override
  Widget build(BuildContext context) {
    final warnings = _warnings(context);
    final error = _error(context);
    return Scaffold(
      appBar: AppBar(title: Text(context.tr(_sale ? 'order.review' : 'order.reviewReturn'))),
      body: ListView(
        padding: const EdgeInsets.all(12),
        children: [
          Card(
            child: Column(
              children: [
                for (final l in widget.lines)
                  ListTile(
                    dense: true,
                    title: Text(l.product.name),
                    subtitle: Text(_sale ? '${qty(l.qty)} × ${money(l.price)}' : qty(l.qty)),
                    trailing: _sale ? Text(money(l.sum), style: const TextStyle(fontWeight: FontWeight.w600)) : null,
                  ),
                const Divider(),
                ListTile(
                  title: Text(context.tr('order.total'), style: const TextStyle(fontWeight: FontWeight.w700)),
                  trailing: Text(sum(_total), style: const TextStyle(fontWeight: FontWeight.w800, fontSize: 16)),
                ),
              ],
            ),
          ),
          if (!_sale && widget.reasonId != null)
            Padding(
              padding: const EdgeInsets.only(top: 8),
              child: Text(
                '${context.tr('order.reason')}: ${widget.reasons.firstWhere((r) => r.id == widget.reasonId).name}',
                style: const TextStyle(color: AppColors.neutral),
              ),
            ),
          const SizedBox(height: 12),
          if (_sale)
            Card(
              child: ListTile(
                leading: const Icon(Icons.local_shipping_outlined),
                title: Text(context.tr('order.shipDate')),
                subtitle: Text(_shipDate == null ? context.tr('order.shipDateAuto') : date(_shipDate!)),
                trailing:
                    _shipDate == null
                        ? null
                        : IconButton(icon: const Icon(Icons.close), onPressed: () => setState(() => _shipDate = null)),
                onTap: () async {
                  final now = DateTime.now();
                  final d = await showDatePicker(
                    context: context,
                    firstDate: DateTime(now.year, now.month, now.day),
                    lastDate: now.add(const Duration(days: 60)),
                    initialDate: _shipDate ?? now.add(const Duration(days: 1)),
                  );
                  if (d != null) setState(() => _shipDate = d);
                },
              ),
            ),
          const SizedBox(height: 12),
          TextField(
            controller: _comment,
            maxLines: 3,
            maxLength: 1000,
            onChanged: (_) => setState(() {}),
            decoration: InputDecoration(labelText: context.tr('order.comment')),
          ),
          for (final w in warnings)
            Padding(
              padding: const EdgeInsets.only(top: 6),
              child: Row(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  const Icon(Icons.warning_amber_rounded, color: AppColors.warning, size: 18),
                  const SizedBox(width: 6),
                  Expanded(child: Text(w)),
                ],
              ),
            ),
          if (warnings.isNotEmpty)
            Padding(
              padding: const EdgeInsets.only(top: 6),
              child: Text(context.tr('order.warnApproval'), style: const TextStyle(color: AppColors.neutral, fontSize: 12.5)),
            ),
          if (error != null)
            Padding(padding: const EdgeInsets.only(top: 10), child: Text(error, style: const TextStyle(color: AppColors.danger))),
        ],
      ),
      bottomNavigationBar: SafeArea(
        child: Padding(
          padding: const EdgeInsets.all(12),
          child: FilledButton.icon(
            style: FilledButton.styleFrom(minimumSize: const Size.fromHeight(52)),
            onPressed: _saving || error != null ? null : _save,
            icon: const Icon(Icons.check),
            label: Text(context.tr('order.save')),
          ),
        ),
      ),
    );
  }
}
