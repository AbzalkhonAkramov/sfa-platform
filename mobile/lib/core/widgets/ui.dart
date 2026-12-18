import 'package:flutter/material.dart';
import 'package:flutter_bloc/flutter_bloc.dart';

import '../../features/clients/client_page.dart';
import '../../l10n/l10n_ext.dart';
import '../db/database.dart';
import '../format.dart';
import '../sync/sync_cubit.dart';
import '../theme/app_colors.dart';
import 'labels.dart';

/// Круглая кнопка в шапке (серый круг, иконка), с необязательной точкой-индикатором.
class CircleAction extends StatelessWidget {
  const CircleAction({super.key, required this.icon, required this.onTap, this.tooltip, this.dot = false});

  final IconData icon;
  final VoidCallback? onTap;
  final String? tooltip;
  final bool dot;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.only(right: 6),
      child: Stack(
        clipBehavior: Clip.none,
        children: [
          Material(
            color: const Color(0xFFF0F3F8),
            shape: const CircleBorder(),
            child: IconButton(
              tooltip: tooltip,
              onPressed: onTap,
              icon: Icon(icon, size: 22),
              constraints: const BoxConstraints.tightFor(width: 42, height: 42),
              padding: EdgeInsets.zero,
            ),
          ),
          if (dot)
            const Positioned(right: 4, bottom: 4, child: CircleAvatar(radius: 4.5, backgroundColor: AppColors.warning)),
        ],
      ),
    );
  }
}

/// Квадратная заглушка-миниатюра (точка продаж / товар).
class PlaceThumb extends StatelessWidget {
  const PlaceThumb({super.key, required this.icon, this.size = 64});

  final IconData icon;
  final double size;

  @override
  Widget build(BuildContext context) => Container(
    width: size,
    height: size,
    decoration: BoxDecoration(color: const Color(0xFFEEF1F6), borderRadius: BorderRadius.circular(14)),
    child: Icon(icon, size: size * 0.5, color: const Color(0xFFB4BDCB)),
  );
}

/// Строка клиента: миниатюра, название (зелёное — посещён сегодня), юр. название/контакт,
/// баланс, дни посещения, значок геометки.
class ClientRow extends StatelessWidget {
  const ClientRow({
    super.key,
    required this.client,
    required this.showBalance,
    this.visited = false,
    this.active = false,
  });

  final Client client;
  final bool showBalance;
  final bool visited;
  final bool active;

  @override
  Widget build(BuildContext context) {
    final c = client;
    final sub = [c.legalName, c.contactName, c.address].firstWhere((s) => (s ?? '').isNotEmpty, orElse: () => c.code)!;
    final days = c.weekdays
        .split(',')
        .where((d) => d.isNotEmpty)
        .map((d) => weekdayShort(context, int.parse(d)))
        .join(', ');
    String? state;
    Color stateColor = AppColors.warning;
    if (c.syncState == 'failed') {
      state = context.tr('newClient.rejected');
      stateColor = AppColors.danger;
    } else if (c.syncState == 'outbox') {
      state = context.tr('newClient.notSent');
    } else if (c.status == 'pending') {
      state = context.tr('client.pending');
    }
    return Material(
      color: active ? AppColors.success.withValues(alpha: 0.07) : Colors.white,
      child: InkWell(
        onTap: () => Navigator.of(context).push(MaterialPageRoute(builder: (_) => ClientPage(clientId: c.id))),
        child: Container(
          padding: const EdgeInsets.fromLTRB(14, 12, 10, 12),
          decoration: const BoxDecoration(border: Border(bottom: BorderSide(color: AppColors.line))),
          child: Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              const PlaceThumb(icon: Icons.storefront_outlined),
              const SizedBox(width: 12),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      c.name,
                      style: TextStyle(
                        fontWeight: FontWeight.w700,
                        fontSize: 15.5,
                        color: visited ? AppColors.success : const Color(0xFF0F172A),
                      ),
                    ),
                    if (sub != c.name)
                      Text(
                        sub,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: const TextStyle(color: AppColors.neutral),
                      ),
                    if (showBalance && c.balance != 0)
                      Text(
                        '${context.tr('client.balance')}: ${money(c.balance)}',
                        style: TextStyle(
                          fontWeight: FontWeight.w700,
                          fontSize: 15,
                          color: c.balance < 0 ? AppColors.danger : AppColors.success,
                        ),
                      ),
                    if (state != null) Text(state, style: TextStyle(color: stateColor, fontSize: 12.5)),
                    if (days.isNotEmpty)
                      Text(
                        days,
                        style: const TextStyle(color: AppColors.neutral, fontStyle: FontStyle.italic, fontSize: 12.5),
                      ),
                  ],
                ),
              ),
              if (active)
                const Icon(Icons.timelapse, color: AppColors.success, size: 20)
              else if (c.lat != null && c.lng != null)
                const Icon(Icons.location_on_outlined, color: AppColors.success, size: 20),
            ],
          ),
        ),
      ),
    );
  }
}

/// Тонкая полоса состояния синхронизации над нижним меню.
class SyncStrip extends StatelessWidget {
  const SyncStrip({super.key});

  @override
  Widget build(BuildContext context) {
    return BlocBuilder<SyncCubit, SyncState>(
      builder: (context, s) {
        final unsent = s.pending + s.failed;
        final color = s.failed > 0 ? AppColors.danger : (unsent > 0 ? AppColors.warning : AppColors.success);
        final left =
            s.running
                ? context.tr('sync.running')
                : unsent > 0
                ? context.tr('sync.unsentN', {'n': unsent})
                : context.tr('sync.allSent');
        return Container(
          width: double.infinity,
          color: color.withValues(alpha: 0.12),
          padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 5),
          child: Row(
            children: [
              Expanded(child: Text(left, style: TextStyle(fontWeight: FontWeight.w600, fontSize: 12.5, color: color))),
              Text(
                '${context.tr('sync.last')}: ${s.lastSync == null ? '—' : time(s.lastSync!)}',
                style: const TextStyle(fontSize: 12.5, fontWeight: FontWeight.w600),
              ),
            ],
          ),
        );
      },
    );
  }
}

/// Нижняя шторка выбора из списка: «Выберите» + строки, отмеченная — галочкой.
Future<T?> pickSheet<T>(
  BuildContext context, {
  required String title,
  required List<(T, String)> options,
  T? selected,
  bool fullHeight = false,
}) {
  return showModalBottomSheet<T>(
    context: context,
    showDragHandle: true,
    isScrollControlled: fullHeight,
    backgroundColor: Colors.white,
    builder:
        (ctx) => SafeArea(
          child: ConstrainedBox(
            constraints: BoxConstraints(maxHeight: MediaQuery.of(ctx).size.height * (fullHeight ? 0.9 : 0.6)),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Padding(
                  padding: const EdgeInsets.fromLTRB(20, 0, 20, 8),
                  child: Text(title, style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w700)),
                ),
                Flexible(
                  child: ListView(
                    shrinkWrap: true,
                    children: [
                      for (final (v, label) in options)
                        ListTile(
                          contentPadding: const EdgeInsets.symmetric(horizontal: 20),
                          title: Text(label, style: TextStyle(fontWeight: v == selected ? FontWeight.w700 : null)),
                          trailing: v == selected ? const Icon(Icons.check, color: AppColors.brand) : null,
                          onTap: () => Navigator.pop(ctx, v),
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

/// Группа строк с подписью капсом (как в настройках).
class MenuGroup extends StatelessWidget {
  const MenuGroup({super.key, this.title, required this.children});

  final String? title;
  final List<Widget> children;

  @override
  Widget build(BuildContext context) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        if (title != null)
          Padding(
            padding: const EdgeInsets.fromLTRB(8, 16, 8, 6),
            child: Text(
              title!.toUpperCase(),
              style: const TextStyle(
                color: AppColors.neutral,
                fontSize: 12,
                fontWeight: FontWeight.w700,
                letterSpacing: 0.6,
              ),
            ),
          ),
        Container(
          clipBehavior: Clip.antiAlias,
          decoration: BoxDecoration(color: Colors.white, borderRadius: BorderRadius.circular(18)),
          child: Column(
            children: [
              for (var i = 0; i < children.length; i++) ...[if (i > 0) const Divider(indent: 72), children[i]],
            ],
          ),
        ),
      ],
    );
  }
}

/// Строка меню: цветная круглая иконка, заголовок, подзаголовок.
class MenuRow extends StatelessWidget {
  const MenuRow({
    super.key,
    required this.icon,
    required this.title,
    this.subtitle,
    this.color = AppColors.brand,
    this.trailing,
    this.onTap,
  });

  final IconData icon;
  final String title;
  final String? subtitle;
  final Color color;
  final Widget? trailing;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) => ListTile(
    onTap: onTap,
    contentPadding: const EdgeInsets.symmetric(horizontal: 14, vertical: 4),
    leading: CircleAvatar(radius: 22, backgroundColor: color.withValues(alpha: 0.13), child: Icon(icon, color: color)),
    title: Text(title, style: const TextStyle(fontWeight: FontWeight.w700)),
    subtitle: subtitle == null ? null : Text(subtitle!, style: const TextStyle(color: AppColors.neutral)),
    trailing: trailing,
  );
}

/// Круглая кнопка действия с подписью снизу (панель действий клиента).
class RoundAction extends StatelessWidget {
  const RoundAction({
    super.key,
    required this.icon,
    required this.label,
    required this.onTap,
    this.color = AppColors.brand,
  });

  final IconData icon;
  final String label;
  final VoidCallback? onTap;
  final Color color;

  @override
  Widget build(BuildContext context) {
    return InkWell(
      borderRadius: BorderRadius.circular(14),
      onTap: onTap,
      child: Padding(
        padding: const EdgeInsets.symmetric(vertical: 6, horizontal: 2),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            CircleAvatar(
              radius: 27,
              backgroundColor: onTap == null ? AppColors.line : color,
              child: Icon(icon, color: Colors.white, size: 26),
            ),
            const SizedBox(height: 6),
            Text(
              label,
              textAlign: TextAlign.center,
              maxLines: 2,
              overflow: TextOverflow.ellipsis,
              style: const TextStyle(fontSize: 12.5, height: 1.15),
            ),
          ],
        ),
      ),
    );
  }
}

/// Плитка-показатель: подпись сверху, значение крупно.
class StatTile extends StatelessWidget {
  const StatTile({super.key, required this.label, required this.value, this.color, this.centered = false});

  final String label;
  final String value;
  final Color? color;
  final bool centered;

  @override
  Widget build(BuildContext context) {
    final c = color;
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 12),
      decoration: BoxDecoration(
        color: c == null ? const Color(0xFFF0F3F8) : c.withValues(alpha: 0.14),
        borderRadius: BorderRadius.circular(12),
      ),
      child: Column(
        crossAxisAlignment: centered ? CrossAxisAlignment.center : CrossAxisAlignment.start,
        children: [
          Text(
            label,
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            style: TextStyle(color: c ?? AppColors.neutral, fontSize: 13.5),
          ),
          const SizedBox(height: 4),
          Text(value, style: TextStyle(fontWeight: FontWeight.w800, fontSize: 19, color: c)),
        ],
      ),
    );
  }
}

/// Пустое состояние «нет действий» в духе эталона: круглая иллюстрация и две строки.
class NoActions extends StatelessWidget {
  const NoActions({super.key, required this.title, this.hint});

  final String title;
  final String? hint;

  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.symmetric(vertical: 28, horizontal: 24),
    child: Column(
      children: [
        const CircleAvatar(
          radius: 44,
          backgroundColor: Colors.white,
          child: Icon(Icons.fact_check_outlined, size: 38, color: AppColors.neutral),
        ),
        const SizedBox(height: 14),
        Text(title, style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 16)),
        if (hint != null) ...[
          const SizedBox(height: 4),
          Text(hint!, textAlign: TextAlign.center, style: const TextStyle(color: AppColors.neutral)),
        ],
      ],
    ),
  );
}

/// Помощник: ближайший доступный остаток для отображения.
String stockLabel(BuildContext context, double? v, String unit) =>
    v == null ? '—' : (v <= 0 ? context.tr('stock.none') : '${qty(v)} $unit');
