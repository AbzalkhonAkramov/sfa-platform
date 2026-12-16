import 'package:flutter/material.dart';
import 'package:flutter_bloc/flutter_bloc.dart';

import '../../core/db/database.dart';
import '../../core/di/injection.dart';
import '../../core/format.dart';
import '../../core/settings/settings_cubit.dart';
import '../../core/sync/sync_cubit.dart';
import '../../core/theme/app_colors.dart';
import '../../core/widgets/state_views.dart';
import '../../core/widgets/sync_button.dart';
import '../../data/repository.dart';
import '../../l10n/l10n_ext.dart';
import 'product_page.dart';

/// Каталог: товары с ценой выбранного типа и доступным остатком склада. Работает без сети — из снимка синхронизации.
class CatalogPage extends StatefulWidget {
  const CatalogPage({super.key});

  @override
  State<CatalogPage> createState() => _CatalogPageState();
}

class _CatalogPageState extends State<CatalogPage> {
  final _repo = sl<Repository>();
  final _search = TextEditingController();

  List<Warehouse> _warehouses = [];
  List<Ref> _priceTypes = [];
  Map<String, String> _categories = {};
  Map<String, String> _units = {};
  String? _warehouseId;
  String? _priceTypeId;
  String? _category;
  bool _inStockOnly = false;
  String _q = '';
  List<CatalogItem>? _items;

  @override
  void initState() {
    super.initState();
    _load();
  }

  @override
  void dispose() {
    _search.dispose();
    super.dispose();
  }

  Future<void> _load() async {
    final whs = await _repo.warehouses();
    final pts = await _repo.salePriceTypes();
    final cats = await _repo.refNames('product_category');
    final units = await _repo.refNames('unit');
    final wh = whs.any((w) => w.id == _warehouseId) ? _warehouseId : (whs.isEmpty ? null : whs.first.id);
    final pt = pts.any((p) => p.id == _priceTypeId) ? _priceTypeId : (pts.isEmpty ? null : pts.first.id);
    final items = await _repo.catalog(priceTypeId: pt, warehouseId: wh);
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

  List<CatalogItem> _visible(bool showStock) {
    final q = _q.toLowerCase();
    return [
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
  }

  @override
  Widget build(BuildContext context) {
    final showStock = context.watch<SettingsCubit>().state.showCatalogStock && _warehouseId != null;
    final cats = {for (final it in _items ?? <CatalogItem>[]) it.product.categoryId}..remove(null);
    final list = _visible(showStock);
    return BlocListener<SyncCubit, SyncState>(
      listenWhen: (a, b) => a.lastSync != b.lastSync || a.pending != b.pending,
      listener: (_, _) => _load(),
      child: Scaffold(
        appBar: AppBar(title: Text(context.tr('nav.catalog')), actions: const [SyncButton()]),
        body:
            _items == null
                ? const LoadingView()
                : Column(
                  children: [
                    Padding(
                      padding: const EdgeInsets.fromLTRB(12, 8, 12, 4),
                      child: TextField(
                        controller: _search,
                        decoration: InputDecoration(
                          hintText: context.tr('order.search'),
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
                    if (_warehouses.length > 1 || _priceTypes.length > 1 || showStock)
                      SizedBox(
                        height: 48,
                        child: ListView(
                          scrollDirection: Axis.horizontal,
                          padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 4),
                          children: [
                            if (_warehouses.length > 1) ...[
                              _Picker(
                                icon: Icons.warehouse_outlined,
                                value: _warehouseId,
                                options: {for (final w in _warehouses) w.id: w.name},
                                onChanged: (v) {
                                  _warehouseId = v;
                                  _load();
                                },
                              ),
                              const SizedBox(width: 8),
                            ],
                            if (_priceTypes.length > 1) ...[
                              _Picker(
                                icon: Icons.sell_outlined,
                                value: _priceTypeId,
                                options: {for (final p in _priceTypes) p.id: p.name},
                                onChanged: (v) {
                                  _priceTypeId = v;
                                  _load();
                                },
                              ),
                              const SizedBox(width: 8),
                            ],
                            if (showStock)
                              FilterChip(
                                label: Text(context.tr('catalog.inStock')),
                                selected: _inStockOnly,
                                onSelected: (v) => setState(() => _inStockOnly = v),
                              ),
                          ],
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
                    Padding(
                      padding: const EdgeInsets.fromLTRB(16, 2, 16, 2),
                      child: Align(
                        alignment: Alignment.centerLeft,
                        child: Text(
                          context.tr('catalog.count', {'n': list.length}),
                          style: const TextStyle(color: AppColors.neutral, fontSize: 12.5),
                        ),
                      ),
                    ),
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
                                  padding: const EdgeInsets.fromLTRB(12, 4, 12, 24),
                                  itemCount: list.length,
                                  separatorBuilder: (_, _) => const SizedBox(height: 6),
                                  itemBuilder:
                                      (context, i) => _ProductCard(
                                        item: list[i],
                                        unit: _units[list[i].product.unitId],
                                        category: _categories[list[i].product.categoryId],
                                        showStock: showStock,
                                        onTap:
                                            () => Navigator.of(context).push(
                                              MaterialPageRoute(builder: (_) => ProductPage(product: list[i].product)),
                                            ),
                                      ),
                                ),
                      ),
                    ),
                  ],
                ),
      ),
    );
  }
}

class _ProductCard extends StatelessWidget {
  const _ProductCard({
    required this.item,
    required this.unit,
    required this.category,
    required this.showStock,
    required this.onTap,
  });

  final CatalogItem item;
  final String? unit;
  final String? category;
  final bool showStock;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final p = item.product;
    final avail = item.available;
    final u = unit ?? context.tr('product.pcs');
    return Card(
      child: InkWell(
        borderRadius: BorderRadius.circular(16),
        onTap: onTap,
        child: Padding(
          padding: const EdgeInsets.fromLTRB(12, 10, 12, 10),
          child: Row(
            children: [
              const CircleAvatar(
                radius: 20,
                backgroundColor: Color(0xFFEEF2FF),
                child: Icon(Icons.inventory_2_outlined, color: AppColors.brand, size: 20),
              ),
              const SizedBox(width: 12),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(p.name, style: const TextStyle(fontWeight: FontWeight.w600), maxLines: 2, overflow: TextOverflow.ellipsis),
                    const SizedBox(height: 2),
                    Text(
                      [p.code, if (category != null) category!, if (p.pcsInBlock > 1) context.tr('order.inBlock', {'n': p.pcsInBlock})]
                          .join(' · '),
                      style: const TextStyle(color: AppColors.neutral, fontSize: 12.5),
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                    ),
                  ],
                ),
              ),
              const SizedBox(width: 8),
              Column(
                crossAxisAlignment: CrossAxisAlignment.end,
                children: [
                  Text(
                    item.price == null ? '—' : money(item.price!),
                    style: const TextStyle(color: AppColors.brand, fontWeight: FontWeight.w700, fontSize: 15),
                  ),
                  if (showStock && avail != null)
                    Text(
                      '${qty(avail)} $u',
                      style: TextStyle(
                        color: avail <= 0 ? AppColors.danger : AppColors.success,
                        fontSize: 12.5,
                        fontWeight: FontWeight.w600,
                      ),
                    ),
                ],
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _Picker extends StatelessWidget {
  const _Picker({required this.icon, required this.value, required this.options, required this.onChanged});

  final IconData icon;
  final String? value;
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
            isDense: true,
            underline: const SizedBox(),
            items: [for (final e in options.entries) DropdownMenuItem(value: e.key, child: Text(e.value))],
            onChanged: onChanged,
          ),
        ],
      ),
    );
  }
}
