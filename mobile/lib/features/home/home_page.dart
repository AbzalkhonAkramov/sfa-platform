import 'package:flutter/material.dart';

import '../../l10n/l10n_ext.dart';
import '../catalog/catalog_page.dart';
import '../clients/clients_page.dart';
import '../more/more_page.dart';
import '../visits/visits_page.dart';

/// Главный экран агента: Визиты · Клиенты · Остатки · Еще. Заказ создаётся из карточки клиента.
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
      body: IndexedStack(index: _tab, children: const [VisitsPage(), ClientsPage(), CatalogPage(), MorePage()]),
      bottomNavigationBar: NavigationBar(
        selectedIndex: _tab,
        labelBehavior: NavigationDestinationLabelBehavior.alwaysShow,
        onDestinationSelected: (i) => setState(() => _tab = i),
        destinations: [
          NavigationDestination(
            icon: const Icon(Icons.explore_outlined),
            selectedIcon: const Icon(Icons.explore),
            label: context.tr('nav.visits'),
          ),
          NavigationDestination(
            icon: const Icon(Icons.storefront_outlined),
            selectedIcon: const Icon(Icons.storefront),
            label: context.tr('nav.clients'),
          ),
          NavigationDestination(
            icon: const Icon(Icons.inventory_2_outlined),
            selectedIcon: const Icon(Icons.inventory_2),
            label: context.tr('nav.stock'),
          ),
          NavigationDestination(icon: const Icon(Icons.menu), label: context.tr('nav.more')),
        ],
      ),
    );
  }
}
