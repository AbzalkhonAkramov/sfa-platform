import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_bloc/flutter_bloc.dart';

import '../../core/db/database.dart';
import '../../core/di/injection.dart';
import '../../core/location/location_service.dart';
import '../../core/sync/sync_cubit.dart';
import '../../core/theme/app_colors.dart';
import '../../data/repository.dart';
import '../../l10n/l10n_ext.dart';
import '../clients/client_page.dart';
import 'photo_report_page.dart';

/// Блок визита в карточке клиента: «Начать визит» или идущий визит с таймером, фото и завершением.
class VisitPanel extends StatefulWidget {
  const VisitPanel({super.key, required this.client, required this.cfg, required this.active});

  final Client client;
  final AppSettingsCfg cfg;
  final Visit? active;

  @override
  State<VisitPanel> createState() => _VisitPanelState();
}

class _VisitPanelState extends State<VisitPanel> {
  final _repo = sl<Repository>();
  Timer? _tick;
  bool _busy = false;

  @override
  void initState() {
    super.initState();
    _tick = Timer.periodic(const Duration(seconds: 20), (_) => mounted ? setState(() {}) : null);
  }

  @override
  void dispose() {
    _tick?.cancel();
    super.dispose();
  }

  void _snack(String s) => ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(s)));

  Future<void> _start() async {
    setState(() => _busy = true);
    try {
      final fix = await sl<LocationService>().current();
      if (!mounted) return;
      final c = widget.client;
      if (fix == null && widget.cfg.requireGps) {
        _snack(context.tr('visit.needGps'));
        return;
      }
      if (fix == null) {
        final go = await _confirm(context.tr('visit.noGpsTitle'), context.tr('visit.noGpsText'));
        if (go != true) return;
      } else if (c.lat != null && c.lng != null) {
        final d = distanceM(fix.lat, fix.lng, c.lat!, c.lng!);
        if (d > widget.cfg.geofenceM) {
          if (!mounted) return;
          final go = await _confirm(
            context.tr('visit.farTitle'),
            context.tr('visit.farText', {'d': d, 'g': widget.cfg.geofenceM}),
          );
          if (go != true) return;
        }
      }
      await _repo.startVisit(c, fix);
    } on StateError {
      if (mounted) _snack(context.tr('visit.alreadyActive'));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<bool?> _confirm(String title, String text) => showDialog<bool>(
    context: context,
    builder:
        (ctx) => AlertDialog(
          title: Text(title),
          content: Text(text),
          actions: [
            TextButton(onPressed: () => Navigator.pop(ctx, false), child: Text(ctx.tr('common.cancel'))),
            FilledButton(onPressed: () => Navigator.pop(ctx, true), child: Text(ctx.tr('visit.startAnyway'))),
          ],
        ),
  );

  Future<void> _finish(Visit v) async {
    final cfg = widget.cfg;
    final minutes = DateTime.now().difference(v.startedAt).inMinutes;
    if (minutes < cfg.minVisitMinutes) {
      _snack(context.tr('visit.tooShort', {'n': cfg.minVisitMinutes}));
      return;
    }
    if (cfg.photoRequired && await _repo.visitPhotos(v.id) == 0) {
      if (mounted) _snack(context.tr('visit.photoRequired'));
      return;
    }
    final orders = await _repo.visitOrders(v.id);
    final reasons = await _repo.refs('reject_reason');
    if (!mounted) return;
    final res = await showModalBottomSheet<_FinishResult>(
      context: context,
      isScrollControlled: true,
      showDragHandle: true,
      builder: (_) => _FinishSheet(hasOrders: orders > 0, reasons: reasons),
    );
    if (res == null) return;
    setState(() => _busy = true);
    final fix = await sl<LocationService>().current(timeout: const Duration(seconds: 8));
    await _repo.finishVisit(v, fix: fix, rejectReasonId: res.reasonId, comment: res.comment);
    if (!mounted) return;
    setState(() => _busy = false);
    context.read<SyncCubit>().pushNow();
    _snack(context.tr('visit.finished'));
  }

  Future<void> _cancel(Visit v) async {
    final ok = await showDialog<bool>(
      context: context,
      builder:
          (ctx) => AlertDialog(
            title: Text(ctx.tr('visit.cancelTitle')),
            content: Text(ctx.tr('visit.cancelText')),
            actions: [
              TextButton(onPressed: () => Navigator.pop(ctx, false), child: Text(ctx.tr('common.no'))),
              FilledButton(onPressed: () => Navigator.pop(ctx, true), child: Text(ctx.tr('visit.cancel'))),
            ],
          ),
    );
    if (ok == true) await _repo.cancelVisit(v.id);
  }

  @override
  Widget build(BuildContext context) {
    final v = widget.active;
    if (v == null) {
      return FilledButton.icon(
        style: FilledButton.styleFrom(minimumSize: const Size.fromHeight(50), backgroundColor: AppColors.success),
        onPressed: _busy ? null : _start,
        icon:
            _busy
                ? const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white))
                : const Icon(Icons.play_arrow_rounded),
        label: Text(context.tr(_busy ? 'visit.locating' : 'visit.start')),
      );
    }
    if (v.clientId != widget.client.id) {
      return Card(
        color: AppColors.warning.withValues(alpha: 0.08),
        child: ListTile(
          leading: const Icon(Icons.timelapse, color: AppColors.warning),
          title: Text(context.tr('visit.otherActive')),
          trailing: const Icon(Icons.chevron_right),
          onTap: () => Navigator.of(context).push(MaterialPageRoute(builder: (_) => ClientPage(clientId: v.clientId))),
        ),
      );
    }
    final mins = DateTime.now().difference(v.startedAt).inMinutes;
    final zone =
        v.distanceM == null
            ? context.tr('visit.zoneUnknown')
            : (v.distanceM! <= widget.cfg.geofenceM
                ? context.tr('visit.inZone', {'d': v.distanceM})
                : context.tr('visit.outZone', {'d': v.distanceM}));
    return Card(
      color: AppColors.success.withValues(alpha: 0.07),
      child: Padding(
        padding: const EdgeInsets.all(12),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Row(
              children: [
                const Icon(Icons.timelapse, color: AppColors.success),
                const SizedBox(width: 8),
                Expanded(
                  child: Text(
                    context.tr('visit.active', {'n': mins}),
                    style: const TextStyle(fontWeight: FontWeight.w700, color: AppColors.success),
                  ),
                ),
                IconButton(tooltip: context.tr('visit.cancel'), onPressed: () => _cancel(v), icon: const Icon(Icons.close)),
              ],
            ),
            Text(
              zone,
              style: TextStyle(
                fontSize: 12.5,
                color: v.distanceM != null && v.distanceM! > widget.cfg.geofenceM ? AppColors.danger : AppColors.neutral,
              ),
            ),
            const SizedBox(height: 8),
            Row(
              children: [
                Expanded(
                  child: OutlinedButton.icon(
                    onPressed:
                        () => Navigator.of(context).push(
                          MaterialPageRoute(
                            builder: (_) => PhotoReportPage(client: widget.client, visitId: v.id, cfg: widget.cfg),
                          ),
                        ),
                    icon: const Icon(Icons.photo_camera_outlined),
                    label: Text(context.tr('visit.photos')),
                  ),
                ),
                const SizedBox(width: 8),
                Expanded(
                  child: FilledButton.icon(
                    onPressed: _busy ? null : () => _finish(v),
                    icon: const Icon(Icons.stop_rounded),
                    label: Text(context.tr('visit.finish')),
                  ),
                ),
              ],
            ),
          ],
        ),
      ),
    );
  }
}

class _FinishResult {
  const _FinishResult(this.reasonId, this.comment);
  final String? reasonId;
  final String? comment;
}

/// Итог визита: если заказа не было — причина отказа (или «без заказа»), комментарий.
class _FinishSheet extends StatefulWidget {
  const _FinishSheet({required this.hasOrders, required this.reasons});

  final bool hasOrders;
  final List<Ref> reasons;

  @override
  State<_FinishSheet> createState() => _FinishSheetState();
}

class _FinishSheetState extends State<_FinishSheet> {
  String? _reason;
  final _comment = TextEditingController();

  @override
  void dispose() {
    _comment.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: EdgeInsets.fromLTRB(20, 0, 20, 16 + MediaQuery.of(context).viewInsets.bottom),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text(context.tr('visit.finishTitle'), style: Theme.of(context).textTheme.titleLarge),
          const SizedBox(height: 8),
          if (widget.hasOrders)
            Text(context.tr('visit.withOrder'), style: const TextStyle(color: AppColors.success))
          else ...[
            Text(context.tr('visit.noOrderQuestion'), style: const TextStyle(color: AppColors.neutral)),
            const SizedBox(height: 6),
            Wrap(
              spacing: 8,
              runSpacing: 4,
              children: [
                ChoiceChip(
                  label: Text(context.tr('visit.noOrder')),
                  selected: _reason == null,
                  onSelected: (_) => setState(() => _reason = null),
                ),
                for (final r in widget.reasons)
                  ChoiceChip(label: Text(r.name), selected: _reason == r.id, onSelected: (_) => setState(() => _reason = r.id)),
              ],
            ),
          ],
          const SizedBox(height: 10),
          TextField(controller: _comment, maxLength: 1000, decoration: InputDecoration(labelText: context.tr('order.comment'))),
          FilledButton(
            onPressed: () => Navigator.pop(context, _FinishResult(widget.hasOrders ? null : _reason, _comment.text)),
            child: Text(context.tr('visit.finish')),
          ),
        ],
      ),
    );
  }
}
