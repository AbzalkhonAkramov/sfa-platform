import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_bloc/flutter_bloc.dart';

import '../../core/db/database.dart';
import '../../core/di/injection.dart';
import '../../core/format.dart';
import '../../core/settings/settings_cubit.dart';
import '../../core/theme/app_colors.dart';
import '../../core/widgets/state_views.dart';
import '../../core/widgets/ui.dart';
import '../../data/repository.dart';
import '../../l10n/l10n_ext.dart';

/// Карточка товара в нижней шторке.
Future<void> showProductSheet(BuildContext context, Product product) => showModalBottomSheet<void>(
  context: context,
  isScrollControlled: true,
  showDragHandle: true,
  backgroundColor: Colors.white,
  builder:
      (ctx) => DraggableScrollableSheet(
        expand: false,
        initialChildSize: 0.75,
        maxChildSize: 0.95,
        builder: (ctx, controller) => ProductPage(product: product, controller: controller),
      ),
);

/// Карточка товара: цены по типам цен и доступный остаток на каждом складе агента.
class ProductPage extends StatefulWidget {
  const ProductPage({super.key, required this.product, this.controller});

  final ScrollController? controller;

  final Product product;

  @override
  State<ProductPage> createState() => _ProductPageState();
}

class _ProductPageState extends State<ProductPage> {
  final _repo = sl<Repository>();
  bool _loaded = false;
  List<Ref> _priceTypes = [];
  List<Warehouse> _warehouses = [];
  Map<String, double> _stock = {};
  String? _category;
  String? _brand;
  String? _unit;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    final p = widget.product;
    final pts = await _repo.salePriceTypes();
    final whs = await _repo.warehouses();
    final stock = await _repo.productStock(p.id);
    final cats = await _repo.refNames('product_category');
    final brands = await _repo.refNames('brand');
    final units = await _repo.refNames('unit');
    if (!mounted) return;
    setState(() {
      _priceTypes = pts;
      _warehouses = whs;
      _stock = stock;
      _category = cats[p.categoryId];
      _brand = brands[p.brandId];
      _unit = units[p.unitId];
      _loaded = true;
    });
  }

  @override
  Widget build(BuildContext context) {
    final p = widget.product;
    final showStock = context.watch<SettingsCubit>().state.showCatalogStock;
    final prices = (jsonDecode(p.pricesJson) as Map).cast<String, num>();
    final unit = _unit ?? context.tr('product.pcs');
    final barcodes = p.barcodes.split(',').where((b) => b.isNotEmpty).toList();
    final total = _stock.values.fold<double>(0, (s, v) => s + v);
    return !_loaded
        ? const LoadingView()
        : ListView(
          controller: widget.controller,
          padding: const EdgeInsets.fromLTRB(12, 0, 12, 24),
          children: [
            const Center(child: PlaceThumb(icon: Icons.inventory_2_outlined, size: 150)),
            const SizedBox(height: 8),
            Padding(
              padding: const EdgeInsets.all(4),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(p.name, style: const TextStyle(fontSize: 19, fontWeight: FontWeight.w700)),
                  if (p.nameUz != null && p.nameUz!.isNotEmpty && p.nameUz != p.name)
                    Padding(
                      padding: const EdgeInsets.only(top: 2),
                      child: Text(p.nameUz!, style: const TextStyle(color: AppColors.neutral)),
                    ),
                  if (showStock && _warehouses.isNotEmpty) ...[
                    const SizedBox(height: 10),
                    Text(
                      total > 0
                          ? '${context.tr('product.available')}: ${qty(total)} $unit'
                          : context.tr('product.outOfStock'),
                      style: TextStyle(
                        color: total > 0 ? AppColors.success : AppColors.danger,
                        fontWeight: FontWeight.w700,
                      ),
                    ),
                  ],
                ],
              ),
            ),
            if (_priceTypes.isNotEmpty) ...[
              _Header(context.tr('stock.priceType')),
              Card(
                child: Column(
                  children: [
                    for (final pt in _priceTypes)
                      _Row(
                        label: pt.name,
                        value: prices[pt.id] == null ? '—' : sum(prices[pt.id]!),
                        valueColor: AppColors.brand,
                      ),
                  ],
                ),
              ),
            ],
            if (showStock && _warehouses.isNotEmpty) ...[
              _Header(context.tr('product.stockByWarehouse')),
              Card(
                child: Column(
                  children: [
                    for (final w in _warehouses)
                      _Row(
                        label: w.name,
                        value: '${qty(_stock[w.id] ?? 0)} $unit',
                        valueColor: (_stock[w.id] ?? 0) > 0 ? AppColors.success : AppColors.danger,
                      ),
                  ],
                ),
              ),
              Padding(
                padding: const EdgeInsets.fromLTRB(4, 6, 4, 0),
                child: Text(
                  context.tr('product.stockNote'),
                  style: const TextStyle(color: AppColors.neutral, fontSize: 12),
                ),
              ),
            ],
            _Header(context.tr('product.info')),
            Card(
              child: Column(
                children: [
                  _Row(label: context.tr('client.code'), value: p.code),
                  if (_category != null) _Row(label: context.tr('product.category'), value: _category!),
                  if (_brand != null) _Row(label: context.tr('product.brand'), value: _brand!),
                  _Row(label: context.tr('product.unit'), value: unit),
                  if (p.pcsInBlock > 1) _Row(label: context.tr('product.block'), value: '${p.pcsInBlock} $unit'),
                  if (p.sellByBlock) _Row(label: context.tr('product.sellByBlock'), value: context.tr('common.yes')),
                  if (barcodes.isNotEmpty) _Row(label: context.tr('product.barcodes'), value: barcodes.join('\n')),
                ],
              ),
            ),
          ],
        );
  }
}

class _Header extends StatelessWidget {
  const _Header(this.text);

  final String text;

  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.fromLTRB(4, 16, 4, 6),
    child: Text(text, style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 15)),
  );
}

class _Row extends StatelessWidget {
  const _Row({required this.label, required this.value, this.valueColor});

  final String label;
  final String value;
  final Color? valueColor;

  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 11),
    child: Row(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Expanded(child: Text(label, style: const TextStyle(color: AppColors.neutral))),
        const SizedBox(width: 12),
        Expanded(
          child: Text(
            value,
            textAlign: TextAlign.right,
            style: TextStyle(fontWeight: FontWeight.w600, color: valueColor),
          ),
        ),
      ],
    ),
  );
}
