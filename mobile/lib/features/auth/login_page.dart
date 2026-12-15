import 'package:flutter/material.dart';
import 'package:flutter_bloc/flutter_bloc.dart';

import '../../core/theme/app_colors.dart';
import '../../core/widgets/server_url_dialog.dart';
import '../../l10n/l10n_ext.dart';
import '../../l10n/language_switcher.dart';
import 'auth_bloc.dart';

/// Вход по логину и паролю; при первом входе — обязательная смена временного пароля.
class LoginPage extends StatefulWidget {
  const LoginPage({super.key});

  @override
  State<LoginPage> createState() => _LoginPageState();
}

class _LoginPageState extends State<LoginPage> {
  final _login = TextEditingController();
  final _password = TextEditingController();
  final _next = TextEditingController();
  final _repeat = TextEditingController();
  final _form = GlobalKey<FormState>();
  bool _hide = true;

  @override
  void initState() {
    super.initState();
    _login.text = context.read<AuthBloc>().state.login ?? '';
  }

  @override
  void dispose() {
    for (final c in [_login, _password, _next, _repeat]) {
      c.dispose();
    }
    super.dispose();
  }

  void _submit(AuthStatus status) {
    if (!(_form.currentState?.validate() ?? false)) return;
    final bloc = context.read<AuthBloc>();
    if (status == AuthStatus.mustChangePassword) {
      bloc.add(AuthChangePassword(_password.text, _next.text));
    } else {
      bloc.add(AuthLogin(_login.text, _password.text));
    }
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      body: SafeArea(
        child: Column(
          children: [
            Row(
              mainAxisAlignment: MainAxisAlignment.end,
              children: [
                IconButton(
                  icon: const Icon(Icons.dns_outlined),
                  tooltip: context.tr('server.title'),
                  onPressed: () => showServerUrlDialog(context),
                ),
                const LanguageSwitcher(),
              ],
            ),
            Expanded(
              child: Center(
                child: SingleChildScrollView(
                  padding: const EdgeInsets.all(24),
                  child: BlocBuilder<AuthBloc, AuthState>(
                    builder: (context, state) {
                      final loading = state.status == AuthStatus.loading;
                      final change = state.status == AuthStatus.mustChangePassword;
                      return Form(
                        key: _form,
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.stretch,
                          children: [
                            Center(
                              child: Container(
                                width: 76,
                                height: 76,
                                decoration: BoxDecoration(color: AppColors.brand, borderRadius: BorderRadius.circular(22)),
                                alignment: Alignment.center,
                                child: const Text(
                                  'A',
                                  style: TextStyle(color: Colors.white, fontSize: 40, fontWeight: FontWeight.w800),
                                ),
                              ),
                            ),
                            const SizedBox(height: 16),
                            Text(
                              'Agentify',
                              textAlign: TextAlign.center,
                              style: Theme.of(context).textTheme.headlineSmall?.copyWith(fontWeight: FontWeight.bold),
                            ),
                            const SizedBox(height: 4),
                            Text(
                              context.tr(change ? 'login.changeTitle' : 'login.subtitle'),
                              textAlign: TextAlign.center,
                              style: const TextStyle(color: AppColors.neutral),
                            ),
                            const SizedBox(height: 24),
                            Card(
                              child: Padding(
                                padding: const EdgeInsets.all(18),
                                child: Column(
                                  crossAxisAlignment: CrossAxisAlignment.stretch,
                                  children: [
                                    if (!change) ...[
                                      TextFormField(
                                        controller: _login,
                                        autocorrect: false,
                                        textInputAction: TextInputAction.next,
                                        decoration: InputDecoration(
                                          labelText: context.tr('login.login'),
                                          prefixIcon: const Icon(Icons.person_outline),
                                        ),
                                        validator: (v) => (v == null || v.trim().isEmpty) ? context.tr('common.required') : null,
                                      ),
                                      const SizedBox(height: 14),
                                    ],
                                    TextFormField(
                                      controller: _password,
                                      obscureText: _hide,
                                      decoration: InputDecoration(
                                        labelText: context.tr(change ? 'login.tempPassword' : 'login.password'),
                                        prefixIcon: const Icon(Icons.lock_outline),
                                        suffixIcon: IconButton(
                                          icon: Icon(_hide ? Icons.visibility_outlined : Icons.visibility_off_outlined),
                                          onPressed: () => setState(() => _hide = !_hide),
                                        ),
                                      ),
                                      validator: (v) => (v == null || v.isEmpty) ? context.tr('common.required') : null,
                                      onFieldSubmitted: change ? null : (_) => _submit(state.status),
                                    ),
                                    if (change) ...[
                                      const SizedBox(height: 14),
                                      TextFormField(
                                        controller: _next,
                                        obscureText: _hide,
                                        decoration: InputDecoration(
                                          labelText: context.tr('login.newPassword'),
                                          helperText: context.tr('login.passwordRule'),
                                          prefixIcon: const Icon(Icons.key_outlined),
                                        ),
                                        validator: (v) => (v == null || v.length < 8) ? context.tr('login.passwordRule') : null,
                                      ),
                                      const SizedBox(height: 14),
                                      TextFormField(
                                        controller: _repeat,
                                        obscureText: _hide,
                                        decoration: InputDecoration(
                                          labelText: context.tr('login.repeatPassword'),
                                          prefixIcon: const Icon(Icons.key_outlined),
                                        ),
                                        validator: (v) => v != _next.text ? context.tr('login.mismatch') : null,
                                      ),
                                    ],
                                    const SizedBox(height: 20),
                                    FilledButton(
                                      onPressed: loading ? null : () => _submit(state.status),
                                      child:
                                          loading
                                              ? const SizedBox(
                                                height: 20,
                                                width: 20,
                                                child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white),
                                              )
                                              : Text(context.tr(change ? 'login.savePassword' : 'login.signIn')),
                                    ),
                                    if (state.error != null) ...[
                                      const SizedBox(height: 14),
                                      Container(
                                        padding: const EdgeInsets.all(12),
                                        decoration: BoxDecoration(
                                          color: AppColors.danger.withValues(alpha: 0.08),
                                          borderRadius: BorderRadius.circular(10),
                                        ),
                                        child: Text(state.error!, style: const TextStyle(color: AppColors.danger, fontSize: 13)),
                                      ),
                                    ],
                                  ],
                                ),
                              ),
                            ),
                          ],
                        ),
                      );
                    },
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
