import 'package:flutter/material.dart';
import 'package:flutter_bloc/flutter_bloc.dart';

import '../../core/db/database.dart';
import '../../core/di/injection.dart';
import '../../core/format.dart';
import '../../core/settings/settings_cubit.dart';
import '../../core/sync/sync_cubit.dart';
import '../../core/theme/app_colors.dart';
import '../../core/widgets/state_views.dart';
import '../../core/widgets/ui.dart';
import '../../data/repository.dart';
import '../../l10n/l10n_ext.dart';
import 'product_page.dart';

/// Вкладка «Остатки»: товары склада с остатком, ценой и суммой. Работает без сети — из снимка синхронизации.
class CatalogPage extends StatefulWidget {
  const CatalogPage({super.key});

  @override
  State<CatalogPage> createState() => _CatalogPageState();
}

class _CatalogPageState extends State<CatalogPage> {
  final _repo = sl<Repository>();

  List<Warehouse> _warehouses = [];
  List<Ref> _priceTypes = [];
  Map<String, String> _categories = {};
  Map<String, String> _units = {};
  String _warehouseId = Repository.allWarehouses;
  String? _priceTypeId;
  String? _category;
  bool _inStockOnly = false;
  bool _showSum = true;
  bool _byName = false;
  bool _searching = false;
  String _q = '';
  List<CatalogItem>? _items;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    final whs = await _repo.warehouses();
    final pts = await _repo.salePriceTypes();
    final cats = await _repo.refNames('product_category');
    final units = await _repo.refNames('unit');
    final wh =
        whs.length == 1
            ? whs.first.id
            : (whs.any((w) => w.id == _warehouseId) ? _warehouseId : Repository.allWarehouses);
    final pt = pts.any((p) => p.id == _priceTypeId) ? _priceTypeId : (pts.isEmpty ? null : pts.first.id);
    final items = await _repo.catalog(priceTypeId: pt, warehouseId: whs.isEmpty ? null : wh);
    if (!mounted) return;
    setState(() {
      _warehouses = whs;
      _priceTypes = pts;
      _categories = cats;
      _units = units;
      _warehouseId = wh;
      _priceTypeId = pt;
      _items = items;
    });
  }

  String get _warehouseName =>
      _warehouseId == Repository.allWarehouses
          ? context.tr('stock.allWarehouses')
          : _warehouses.where((w) => w.id == _warehouseId).map((w) => w.name).firstOrNull ?? '';

  List<CatalogItem> _visible(bool showStock) {
    final q = _q.toLowerCase();
    final rows = [
      for (final it in _items ?? <CatalogItem>[])
        if ((_category == null || it.product.categoryId == _category) &&
            (q.isEmpty ||
                it.product.name.toLowerCase().contains(q) ||
                (it.product.nameUz ?? '').toLowerCase().contains(q) ||
                it.product.code.toLowerCase().contains(q) ||
                it.product.barcodes.split(',').contains(q)) &&
            !(showStock && _inStockOnly && (it.available ?? 0) <= 0))
          it,
    ];
    if (_byName) rows.sort((a, b) => a.product.name.toLowerCase().compareTo(b.product.name.toLowerCase()));
    return rows;
  }

  Future<void> _pickWarehouse() async {
    if (_warehouses.length < 2) return;
    final v = await pickSheet<String>(
      context,
      title: context.tr('filter.choose'),
      selected: _warehouseId,
      options: [
        (Repository.allWarehouses, context.tr('stock.allWarehouses')),
        for (final w in _warehouses) (w.id, w.name),
      ],
    );
    if (v != null) {
      _warehouseId = v;
      _load();
    }
  }

  Future<void> _pickPriceType() async {
    if (_priceTypes.isEmpty) return;
    final v = await pickSheet<String>(
      context,
      title: context.tr('stock.priceType'),
      selected: _priceTypeId,
      options: [for (final p in _priceTypes) (p.id, p.name)],
    );
    if (v != null) {
      _priceTypeId = v;
      _load();
    }
  }

  Future<void> _pickCategory(Set<String?> cats) async {
    final v = await pickSheet<String>(
      context,
      title: context.tr('filter.choose'),
      fullHeight: true,
      selected: _category ?? '',
      options: [('', context.tr('stock.allCategories')), for (final c in cats) (c!, _categories[c] ?? '—')],
    );
    if (v != null) setState(() => _category = v.isEmpty ? null : v);
  }

  Future<void> _filterSheet() async {
    var inStock = _inStockOnly, showSum = _showSum, byName = _byName;
    final ok = await showModalBottomSheet<bool>(
      context: context,
      showDragHandle: true,
      backgroundColor: Colors.white,
      builder:
          (ctx) => StatefulBuilder(
            builder:
                (ctx, set) => SafeArea(
                  child: Padding(
                    padding: const EdgeInsets.fromLTRB(16, 0, 16, 12),
                    child: Column(
                      mainAxisSize: MainAxisSize.min,
                      crossAxisAlignment: CrossAxisAlignment.stretch,
                      children: [
                        Text(ctx.tr('filter.sort'), style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w700)),
                        for (final n in [false, true])
                          RadioListTile<bool>(
                            contentPadding: EdgeInsets.zero,
                            value: n,
                            // ignore: deprecated_member_use
                            groupValue: byName,
                            title: Text(ctx.tr(n ? 'filter.byName' : 'filter.byCatalog')),
                            // ignore: deprecated_member_use
                            onChanged: (v) => set(() => byName = v ?? false),
                          ),
                        SwitchListTile(
                          contentPadding: EdgeInsets.zero,
                          title: Text(ctx.tr('stock.onlyInStock')),
                          value: inStock,
                          onChanged: (v) => set(() => inStock = v),
                        ),
                        SwitchListTile(
                          contentPadding: EdgeInsets.zero,
                          title: Text(ctx.tr('stock.showSum')),
                          value: showSum,
                          onChanged: (v) => set(() => showSum = v),
                        ),
                        const SizedBox(height: 8),
                        Row(
                          children: [
                            Expanded(
                              child: OutlinedButton(
                                style: OutlinedButton.styleFrom(minimumSize: const Size.fromHeight(50)),
                                onPressed: () => set(() => (inStock = false, showSum = true, byName = false)),
                                child: Text(ctx.tr('filter.reset')),
                              ),
                            ),
                            const SizedBox(width: 10),
                            Expanded(
                              child: FilledButton(
                                style: FilledButton.styleFrom(minimumSize: const Size.fromHeight(50)),
                                onPressed: () => Navigator.pop(ctx, true),
                                child: Text(ctx.tr('filter.apply')),
                              ),
                            ),
                          ],
                        ),
                      ],
                    ),
                  ),
                ),
          ),
    );
    if (ok == true) setState(() => (_inStockOnly = inStock, _showSum = showSum, _byName = byName));
  }

  @override
  Widget build(BuildContext context) {
    final showStock = context.watch<SettingsCubit>().state.showCatalogStock && _warehouses.isNotEmpty;
    final cats = {for (final it in _items ?? <CatalogItem>[]) it.product.categoryId}..remove(null);
    final list = _visible(showStock);
    final totalQty = list.fold<double>(0, (s, it) => s + ((it.available ?? 0) > 0 ? it.available! : 0));
    final totalSum = list.fold<double>(
      0,
      (s, it) => s + ((it.available ?? 0) > 0 ? it.available! * (it.price ?? 0) : 0),
    );
    return BlocListener<SyncCubit, SyncState>(
      listenWhen: (a, b) => a.lastSync != b.lastSync || a.pending != b.pending,
      listener: (_, _) => _load(),
      child: Scaffold(
        appBar: AppBar(
          title:
              _searching
                  ? TextField(
                    autofocus: true,
                    decoration: InputDecoration(hintText: context.tr('order.search'), isDense: true),
                    onChanged: (v) => setState(() => _q = v.trim()),
                  )
                  : InkWell(
                    onTap: _pickWarehouse,
                    child: Row(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        Flexible(
                          child: Text(
                            _warehouses.isEmpty ? context.tr('nav.stock') : _warehouseName,
                            overflow: TextOverflow.ellipsis,
                          ),
                        ),
                        if (_warehouses.length > 1) const Icon(Icons.expand_more),
                      ],
                    ),
                  ),
          actions: [
            CircleAction(icon: Icons.filter_alt_outlined, dot: _inStockOnly || _byName, onTap: _filterSheet),
            if (_priceTypes.length > 1) CircleAction(icon: Icons.sell_outlined, onTap: _pickPriceType),
            CircleAction(
              icon: _searching ? Icons.close : Icons.search,
              onTap: () => setState(() => (_searching = !_searching, _q = '')),
            ),
            const SizedBox(width: 6),
          ],
        ),
        body:
            _items == null
                ? const LoadingView()
                : Column(
                  children: [
                    if (cats.length > 1)
                      Material(
                        color: Colors.white,
                        child: InkWell(
                          onTap: () => _pickCategory(cats),
                          child: Padding(
                            padding: const EdgeInsets.symmetric(vertical: 12),
                            child: Row(
                              mainAxisAlignment: MainAxisAlignment.center,
                              children: [
                                const Icon(Icons.folder_outlined, color: AppColors.brand, size: 20),
                                const SizedBox(width: 8),
                                Flexible(
                                  child: Text(
                                    _category == null
                                        ? context.tr('stock.allCategories')
                                        : (_categories[_category] ?? '—'),
                                    overflow: TextOverflow.ellipsis,
                                    style: const TextStyle(
                                      color: AppColors.brand,
                                      fontWeight: FontWeight.w600,
                                      fontSize: 15.5,
                                    ),
                                  ),
                                ),
                                const Icon(Icons.arrow_drop_down, color: AppColors.brand),
                              ],
                            ),
                          ),
                        ),
                      ),
                    if (showStock)
                      Container(
                        color: Colors.white,
                        padding: const EdgeInsets.fromLTRB(16, 6, 16, 10),
                        child: Column(
                          children: [
                            _total(context.tr('stock.qty'), qty(totalQty)),
                            if (_showSum) _total(context.tr('stock.sum'), money(totalSum)),
                          ],
                        ),
                      ),
                    const Divider(),
                    Expanded(
                      child: RefreshIndicator(
                        onRefresh: () async {
                          await context.read<SyncCubit>().sync();
                          await _load();
                        },
                        child:
                            list.isEmpty
                                ? ListView(
                                  physics: const AlwaysScrollableScrollPhysics(),
                                  children: [
                                    const SizedBox(height: 80),
                                    EmptyView(
                                      message: context.tr(
                                        (_items ?? []).isEmpty ? 'catalog.empty' : 'order.noProducts',
                                      ),
                                      icon: Icons.inventory_2_outlined,
                                    ),
                                  ],
                                )
                                : ListView.separated(
                                  physics: const AlwaysScrollableScrollPhysics(),
                                  padding: const EdgeInsets.fromLTRB(12, 10, 12, 24),
                                  itemCount: list.length,
                                  separatorBuilder: (_, _) => const SizedBox(height: 10),
                                  itemBuilder:
                                      (context, i) => _StockCard(
                                        item: list[i],
                                        unit: _units[list[i].product.unitId] ?? context.tr('product.pcs'),
                                        warehouse: _warehouseId == Repository.allWarehouses ? context.tr('order.stock') : _warehouseName,
                                        priceType:
                                            _priceTypes
                                                .where((p) => p.id == _priceTypeId)
                                                .map((p) => p.name)
                                                .firstOrNull,
                                        showStock: showStock,
                                        showSum: _showSum,
                                        onTap: () => showProductSheet(context, list[i].product),
                                      ),
                                ),
                      ),
                    ),
                  ],
                ),
      ),
    );
  }

  Widget _total(String label, String value) => Row(
    children: [
      Text(label, style: const TextStyle(fontWeight: FontWeight.w600, fontSize: 15.5)),
      const Spacer(),
      Text(value, style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 15.5)),
    ],
  );
}

class _StockCard extends StatelessWidget {
  const _StockCard({
    required this.item,
    required this.unit,
    required this.warehouse,
    required this.priceType,
    required this.showStock,
    required this.showSum,
    required this.onTap,
  });

  final CatalogItem item;
  final String unit;
  final String warehouse;
  final String? priceType;
  final bool showStock;
  final bool showSum;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final p = item.product;
    final avail = item.available;
    final price = item.price;
    return Card(
      child: InkWell(
        borderRadius: BorderRadius.circular(16),
        onTap: onTap,
        child: Padding(
          padding: const EdgeInsets.all(12),
          child: Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              const PlaceThumb(icon: Icons.inventory_2_outlined, size: 76),
              const SizedBox(width: 12),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(p.name, style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 15.5)),
                    Text(p.code, style: const TextStyle(color: AppColors.neutral, fontSize: 12.5)),
                    const SizedBox(height: 6),
                    if (showStock && avail != null)
                      _line(
                        Icons.warehouse_outlined,
                        warehouse,
                        stockLabel(context, avail, unit),
                        avail > 0 ? AppColors.success : AppColors.danger,
                      ),
                    _line(
                      Icons.sell_outlined,
                      priceType ?? context.tr('product.price'),
                      price == null ? '—' : money(price),
                      null,
                    ),
                    if (showStock && showSum && avail != null)
                      _line(
                        Icons.functions,
                        context.tr('stock.sum'),
                        money(avail > 0 ? avail * (price ?? 0) : 0),
                        avail > 0 ? null : AppColors.neutral,
                      ),
                    if (p.pcsInBlock > 1)
                      _line(
                        Icons.view_module_outlined,
                        context.tr('product.block'),
                        '${p.pcsInBlock} $unit',
                        AppColors.neutral,
                      ),
                  ],
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }

  Widget _line(IconData icon, String label, String value, Color? color) => Padding(
    padding: const EdgeInsets.only(top: 4),
    child: Row(
      children: [
        Icon(icon, size: 17, color: AppColors.neutral),
        const SizedBox(width: 8),
        Expanded(child: Text(label, maxLines: 1, overflow: TextOverflow.ellipsis)),
        Text(value, style: TextStyle(fontWeight: FontWeight.w700, color: color)),
      ],
    ),
  );
}
