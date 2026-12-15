import 'package:flutter/material.dart';
import 'package:flutter_bloc/flutter_bloc.dart';
import 'package:image_picker/image_picker.dart';

import '../../core/db/database.dart';
import '../../core/di/injection.dart';
import '../../core/location/location_service.dart';
import '../../core/sync/sync_cubit.dart';
import '../../core/theme/app_colors.dart';
import '../../core/widgets/labels.dart';
import '../../data/repository.dart';
import '../../l10n/l10n_ext.dart';
import 'client_page.dart';

/// Новая торговая точка из поля. Сохраняется локально, уходит на сервер при синхронизации со статусом «Ждёт проверки».
class NewClientPage extends StatefulWidget {
  const NewClientPage({super.key});

  @override
  State<NewClientPage> createState() => _NewClientPageState();
}

class _NewClientPageState extends State<NewClientPage> {
  final _repo = sl<Repository>();
  final _form = GlobalKey<FormState>();
  final _name = TextEditingController();
  final _contact = TextEditingController();
  final _phone = TextEditingController();
  final _address = TextEditingController();
  final _landmark = TextEditingController();
  final _inn = TextEditingController();
  final _note = TextEditingController();
  AppSettingsCfg? _cfg;
  List<Ref> _territories = [], _categories = [];
  String? _territory, _category;
  final Set<int> _days = {DateTime.now().weekday};
  Fix? _fix;
  bool _locating = false, _saving = false;
  String? _photo;

  @override
  void initState() {
    super.initState();
    () async {
      final cfg = await _repo.config();
      final t = await _repo.refs('territory');
      final c = await _repo.refs('client_category');
      if (!mounted) return;
      setState(() {
        _cfg = cfg;
        _territories = t;
        _categories = c;
        _territory = t.length == 1 ? t.first.id : null;
        _category = c.length == 1 ? c.first.id : null;
        _phone.text = cfg.phonePrefix;
      });
      _locate();
    }();
  }

  @override
  void dispose() {
    for (final c in [_name, _contact, _phone, _address, _landmark, _inn, _note]) {
      c.dispose();
    }
    super.dispose();
  }

  Future<void> _locate() async {
    setState(() => _locating = true);
    final f = await sl<LocationService>().current();
    if (mounted) setState(() => (_fix = f ?? _fix, _locating = false));
  }

  Future<void> _shoot() async {
    final cfg = _cfg;
    final x = await ImagePicker().pickImage(
      source: ImageSource.camera,
      maxWidth: (cfg?.photoMaxWidth ?? 1600).toDouble(),
      maxHeight: (cfg?.photoMaxWidth ?? 1600).toDouble(),
      imageQuality: cfg?.photoQuality ?? 70,
    );
    if (x != null && mounted) setState(() => _photo = x.path);
  }

  void _snack(String s) => ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(s)));

  String get _phoneValue {
    final p = _phone.text.trim();
    return p == _cfg?.phonePrefix ? '' : p;
  }

  Future<void> _save() async {
    if (!_form.currentState!.validate()) return;
    final cfg = _cfg!;
    if (cfg.clientRequireLocation && _fix == null) {
      _snack(context.tr('newClient.needGps'));
      return;
    }
    final similar = await _repo.similarClients(_name.text, _phoneValue);
    if (!mounted) return;
    if (similar.isNotEmpty) {
      final go = await showDialog<bool>(
        context: context,
        builder:
            (ctx) => AlertDialog(
              title: Text(ctx.tr('newClient.dupTitle')),
              content: Text(
                '${ctx.tr('newClient.dupText')}\n\n${similar.take(5).map((c) => '• ${c.name}${c.phone == null ? '' : ' · ${c.phone}'}').join('\n')}',
              ),
              actions: [
                TextButton(onPressed: () => Navigator.pop(ctx, false), child: Text(ctx.tr('common.cancel'))),
                FilledButton(onPressed: () => Navigator.pop(ctx, true), child: Text(ctx.tr('newClient.createAnyway'))),
              ],
            ),
      );
      if (go != true) return;
    }
    setState(() => _saving = true);
    final c = await _repo.createClient(
      name: _name.text,
      territoryId: _territory!,
      categoryId: _category!,
      contactName: _contact.text,
      phone: _phoneValue,
      address: _address.text,
      landmark: _landmark.text,
      inn: _inn.text,
      note: _note.text,
      fix: _fix,
      weekdays: _days.toList(),
    );
    if (_photo != null) await _repo.addPhoto(client: c, sourcePath: _photo!, fix: _fix);
    if (!mounted) return;
    context.read<SyncCubit>().pushNow();
    _snack(context.tr('newClient.saved'));
    Navigator.of(context).pushReplacement(MaterialPageRoute(builder: (_) => ClientPage(clientId: c.id)));
  }

  String? _required(String? v) => (v == null || v.trim().isEmpty) ? context.tr('common.required') : null;

  @override
  Widget build(BuildContext context) {
    final cfg = _cfg;
    return Scaffold(
      appBar: AppBar(title: Text(context.tr('newClient.title'))),
      body:
          cfg == null
              ? const Center(child: CircularProgressIndicator())
              : Form(
                key: _form,
                child: ListView(
                  padding: const EdgeInsets.all(16),
                  children: [
                    TextFormField(
                      controller: _name,
                      maxLength: 255,
                      textCapitalization: TextCapitalization.sentences,
                      decoration: InputDecoration(labelText: '${context.tr('newClient.name')} *'),
                      validator: _required,
                    ),
                    DropdownButtonFormField<String>(
                      initialValue: _territory,
                      isExpanded: true,
                      decoration: InputDecoration(labelText: '${context.tr('newClient.territory')} *'),
                      items: [for (final t in _territories) DropdownMenuItem(value: t.id, child: Text(t.name))],
                      onChanged: (v) => setState(() => _territory = v),
                      validator: _required,
                    ),
                    const SizedBox(height: 12),
                    DropdownButtonFormField<String>(
                      initialValue: _category,
                      isExpanded: true,
                      decoration: InputDecoration(labelText: '${context.tr('newClient.category')} *'),
                      items: [for (final t in _categories) DropdownMenuItem(value: t.id, child: Text(t.name))],
                      onChanged: (v) => setState(() => _category = v),
                      validator: _required,
                    ),
                    const SizedBox(height: 12),
                    TextFormField(
                      controller: _phone,
                      keyboardType: TextInputType.phone,
                      maxLength: 32,
                      decoration: InputDecoration(
                        labelText: '${context.tr('newClient.phone')}${cfg.clientRequirePhone ? ' *' : ''}',
                      ),
                      validator: (_) => cfg.clientRequirePhone && _phoneValue.isEmpty ? context.tr('common.required') : null,
                    ),
                    TextFormField(
                      controller: _contact,
                      maxLength: 128,
                      textCapitalization: TextCapitalization.words,
                      decoration: InputDecoration(labelText: context.tr('newClient.contact')),
                    ),
                    TextFormField(
                      controller: _address,
                      maxLength: 255,
                      decoration: InputDecoration(labelText: context.tr('newClient.address')),
                    ),
                    TextFormField(
                      controller: _landmark,
                      maxLength: 255,
                      decoration: InputDecoration(labelText: context.tr('newClient.landmark')),
                    ),
                    TextFormField(
                      controller: _inn,
                      keyboardType: TextInputType.number,
                      maxLength: 14,
                      decoration: InputDecoration(labelText: context.tr('newClient.inn')),
                      validator: (v) {
                        final s = (v ?? '').trim();
                        return s.isEmpty || RegExp(r'^\d{9}(\d{5})?$').hasMatch(s) ? null : context.tr('newClient.badInn');
                      },
                    ),
                    const SizedBox(height: 4),
                    Text(context.tr('newClient.days'), style: const TextStyle(color: AppColors.neutral)),
                    const SizedBox(height: 6),
                    Wrap(
                      spacing: 6,
                      children: [
                        for (var d = 1; d <= 7; d++)
                          FilterChip(
                            label: Text(weekdayShort(context, d)),
                            selected: _days.contains(d),
                            onSelected: (on) => setState(() => on ? _days.add(d) : _days.remove(d)),
                          ),
                      ],
                    ),
                    const SizedBox(height: 14),
                    Card(
                      child: ListTile(
                        leading: Icon(
                          _fix == null ? Icons.location_off_outlined : Icons.location_on,
                          color: _fix == null ? AppColors.danger : AppColors.success,
                        ),
                        title: Text(
                          _locating
                              ? context.tr('visit.locating')
                              : _fix == null
                              ? context.tr('newClient.noGps')
                              : context.tr('newClient.gps', {'a': _fix!.accuracy.round()}),
                        ),
                        subtitle: _fix == null ? null : Text('${_fix!.lat.toStringAsFixed(6)}, ${_fix!.lng.toStringAsFixed(6)}'),
                        trailing: IconButton(
                          tooltip: context.tr('newClient.refreshGps'),
                          onPressed: _locating ? null : _locate,
                          icon: const Icon(Icons.my_location),
                        ),
                      ),
                    ),
                    Card(
                      child: ListTile(
                        leading: Icon(
                          _photo == null ? Icons.add_a_photo_outlined : Icons.check_circle,
                          color: _photo == null ? AppColors.neutral : AppColors.success,
                        ),
                        title: Text(context.tr(_photo == null ? 'newClient.photo' : 'newClient.photoDone')),
                        onTap: _shoot,
                      ),
                    ),
                    TextFormField(
                      controller: _note,
                      maxLength: 1000,
                      maxLines: 2,
                      decoration: InputDecoration(labelText: context.tr('order.comment')),
                    ),
                    const SizedBox(height: 4),
                    Text(context.tr('newClient.hint'), style: const TextStyle(color: AppColors.neutral, fontSize: 12.5)),
                  ],
                ),
              ),
      bottomNavigationBar: SafeArea(
        child: Padding(
          padding: const EdgeInsets.all(12),
          child: FilledButton(
            style: FilledButton.styleFrom(minimumSize: const Size.fromHeight(52)),
            onPressed: cfg == null || _saving ? null : _save,
            child: Text(context.tr('newClient.save')),
          ),
        ),
      ),
    );
  }
}
