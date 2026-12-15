import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_bloc/flutter_bloc.dart';
import 'package:image_picker/image_picker.dart';

import '../../core/db/database.dart';
import '../../core/di/injection.dart';
import '../../core/location/location_service.dart';
import '../../core/sync/sync_cubit.dart';
import '../../core/theme/app_colors.dart';
import '../../core/widgets/state_views.dart';
import '../../data/repository.dart';
import '../../l10n/l10n_ext.dart';

/// Фотоотчёт по визиту: выбрать категорию, снять фото. Каждое фото сразу встаёт в очередь отправки.
class PhotoReportPage extends StatefulWidget {
  const PhotoReportPage({super.key, required this.client, required this.visitId, required this.cfg});

  final Client client;
  final String visitId;
  final AppSettingsCfg cfg;

  @override
  State<PhotoReportPage> createState() => _PhotoReportPageState();
}

class _PhotoReportPageState extends State<PhotoReportPage> {
  final _repo = sl<Repository>();
  final _picker = ImagePicker();
  List<Ref> _cats = [];
  String? _cat;
  bool _busy = false;

  @override
  void initState() {
    super.initState();
    _repo.refs('photo_category').then((c) {
      if (mounted) setState(() => (_cats = c, _cat = c.isEmpty ? null : c.first.id));
    });
  }

  Future<void> _shoot(ImageSource source) async {
    final x = await _picker.pickImage(
      source: source,
      maxWidth: widget.cfg.photoMaxWidth.toDouble(),
      maxHeight: widget.cfg.photoMaxWidth.toDouble(),
      imageQuality: widget.cfg.photoQuality,
    );
    if (x == null) return;
    setState(() => _busy = true);
    final fix = await sl<LocationService>().current(timeout: const Duration(seconds: 6));
    await _repo.addPhoto(client: widget.client, sourcePath: x.path, visitId: widget.visitId, categoryId: _cat, fix: fix);
    if (!mounted) return;
    setState(() => _busy = false);
    context.read<SyncCubit>().pushNow();
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: Text(context.tr('photo.title'))),
      body: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          if (_cats.isNotEmpty)
            SizedBox(
              height: 52,
              child: ListView(
                scrollDirection: Axis.horizontal,
                padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
                children: [
                  for (final c in _cats) ...[
                    ChoiceChip(label: Text(c.name), selected: _cat == c.id, onSelected: (_) => setState(() => _cat = c.id)),
                    const SizedBox(width: 6),
                  ],
                ],
              ),
            ),
          Expanded(
            child: StreamBuilder<List<Photo>>(
              stream: _repo.watchPhotos(visitId: widget.visitId),
              builder: (context, s) {
                final rows = s.data ?? [];
                if (rows.isEmpty) return EmptyView(message: context.tr('photo.empty'), icon: Icons.photo_camera_outlined);
                final names = {for (final c in _cats) c.id: c.name};
                return GridView.builder(
                  padding: const EdgeInsets.all(12),
                  gridDelegate: const SliverGridDelegateWithFixedCrossAxisCount(
                    crossAxisCount: 3,
                    mainAxisSpacing: 8,
                    crossAxisSpacing: 8,
                  ),
                  itemCount: rows.length,
                  itemBuilder: (context, i) {
                    final p = rows[i];
                    final file = p.localPath == null ? null : File(p.localPath!);
                    return ClipRRect(
                      borderRadius: BorderRadius.circular(10),
                      child: Stack(
                        fit: StackFit.expand,
                        children: [
                          file != null && file.existsSync()
                              ? Image.file(file, fit: BoxFit.cover, cacheWidth: 300)
                              : Container(
                                color: AppColors.line,
                                child: const Icon(Icons.cloud_done_outlined, color: AppColors.success),
                              ),
                          Positioned(
                            left: 0,
                            right: 0,
                            bottom: 0,
                            child: Container(
                              color: Colors.black54,
                              padding: const EdgeInsets.symmetric(horizontal: 4, vertical: 2),
                              child: Text(
                                '${names[p.categoryId] ?? ''} · ${context.tr('photoStatus.${p.status}')}',
                                maxLines: 1,
                                overflow: TextOverflow.ellipsis,
                                style: const TextStyle(color: Colors.white, fontSize: 11),
                              ),
                            ),
                          ),
                        ],
                      ),
                    );
                  },
                );
              },
            ),
          ),
        ],
      ),
      bottomNavigationBar: SafeArea(
        child: Padding(
          padding: const EdgeInsets.all(12),
          child: Row(
            children: [
              IconButton.outlined(
                tooltip: context.tr('photo.gallery'),
                onPressed: _busy ? null : () => _shoot(ImageSource.gallery),
                icon: const Icon(Icons.photo_library_outlined),
              ),
              const SizedBox(width: 10),
              Expanded(
                child: FilledButton.icon(
                  style: FilledButton.styleFrom(minimumSize: const Size.fromHeight(52)),
                  onPressed: _busy ? null : () => _shoot(ImageSource.camera),
                  icon: const Icon(Icons.photo_camera),
                  label: Text(context.tr('photo.shoot')),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}
