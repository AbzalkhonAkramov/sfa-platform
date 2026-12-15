import 'package:flutter/material.dart';
import 'package:flutter_bloc/flutter_bloc.dart';

import 'core/di/injection.dart';
import 'core/settings/settings_cubit.dart';
import 'core/sync/sync_cubit.dart';
import 'core/theme/app_theme.dart';
import 'features/auth/auth_bloc.dart';
import 'features/auth/login_page.dart';
import 'features/home/home_page.dart';
import 'l10n/locale_cubit.dart';
import 'l10n/messages.dart';

class AgentApp extends StatelessWidget {
  const AgentApp({super.key});

  @override
  Widget build(BuildContext context) {
    return MultiBlocProvider(
      providers: [
        BlocProvider.value(value: sl<AuthBloc>()..add(const AuthCheck())),
        BlocProvider.value(value: sl<LocaleCubit>()..load()),
        BlocProvider.value(value: sl<SettingsCubit>()..load()),
        BlocProvider.value(value: sl<SyncCubit>()),
      ],
      child: BlocBuilder<LocaleCubit, AppLang>(
        builder:
            (context, _) => MaterialApp(
              title: 'Agentify',
              debugShowCheckedModeBanner: false,
              theme: AppTheme.light,
              home: BlocConsumer<AuthBloc, AuthState>(
                listenWhen: (a, b) => a.status != b.status,
                listener: (context, state) {
                  final sync = context.read<SyncCubit>();
                  if (state.status == AuthStatus.authenticated) {
                    sync.start().then((_) => sync.sync(quiet: true));
                  } else if (state.status == AuthStatus.unauthenticated) {
                    sync.stop();
                  }
                },
                buildWhen: (a, b) => a.status != b.status || a.error != b.error,
                builder:
                    (context, state) => switch (state.status) {
                      AuthStatus.authenticated => const HomePage(),
                      AuthStatus.initial => const Scaffold(body: Center(child: CircularProgressIndicator())),
                      _ => const LoginPage(),
                    },
              ),
            ),
      ),
    );
  }
}
