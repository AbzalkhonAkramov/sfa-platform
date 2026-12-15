import 'package:flutter/material.dart';
import 'package:intl/date_symbol_data_local.dart';

import 'app.dart';
import 'core/di/injection.dart';
import 'core/server_config.dart';
import 'l10n/messages.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  await loadMessages();
  await initializeDateFormatting('ru');
  await ServerConfig.load();
  configureDependencies();
  runApp(const AgentApp());
}
