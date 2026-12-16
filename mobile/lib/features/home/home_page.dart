import 'package:flutter/material.dart';

import '../../l10n/l10n_ext.dart';
import '../catalog/catalog_page.dart';
import '../more/more_page.dart';
import '../orders/documents_page.dart';
import '../orders/new_order_page.dart';
import '../route/route_page.dart';

/// Главный экран агента: маршрут, заказ, каталог, документы, ещё.
class HomePage extends StatefulWidget {
  const HomePage({super.key});

  @override
  State<HomePage> createState() => _HomePageState();
}

class _HomePageState extends State<HomePage> {
  int _tab = 0;

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      body: IndexedStack(index: _tab, children: const [RoutePage(), NewOrderPage(), CatalogPage(), DocumentsPage(), MorePage()]),
      bottomNavigationBar: NavigationBar(
        selectedIndex: _tab,
        onDestinationSelected: (i) => setState(() => _tab = i),
        destinations: [
          NavigationDestination(
            icon: const Icon(Icons.route_outlined),
            selectedIcon: const Icon(Icons.route),
            label: context.tr('nav.route'),
          ),
          NavigationDestination(
            icon: const Icon(Icons.add_shopping_cart_outlined),
            selectedIcon: const Icon(Icons.add_shopping_cart),
            label: context.tr('nav.order'),
          ),
          NavigationDestination(
            icon: const Icon(Icons.inventory_2_outlined),
            selectedIcon: const Icon(Icons.inventory_2),
            label: context.tr('nav.catalog'),
          ),
          NavigationDestination(
            icon: const Icon(Icons.receipt_long_outlined),
            selectedIcon: const Icon(Icons.receipt_long),
            label: context.tr('nav.documents'),
          ),
          NavigationDestination(icon: const Icon(Icons.more_horiz), label: context.tr('nav.more')),
        ],
      ),
    );
  }
}
