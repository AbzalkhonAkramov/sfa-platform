import 'package:get_it/get_it.dart';

import '../../data/repository.dart';
import '../../features/auth/auth_bloc.dart';
import '../../l10n/locale_cubit.dart';
import '../db/database.dart';
import '../location/location_service.dart';
import '../network/api_client.dart';
import '../network/connectivity_service.dart';
import '../settings/settings_cubit.dart';
import '../storage/token_storage.dart';
import '../sync/sync_cubit.dart';
import '../sync/sync_service.dart';

final GetIt sl = GetIt.instance;

void configureDependencies({AppDatabase? db}) {
  sl.registerLazySingleton(() => db ?? AppDatabase());
  sl.registerLazySingleton(() => TokenStorage());
  sl.registerLazySingleton(() => ApiClient(sl()));
  sl.registerLazySingleton(() => ConnectivityService());
  sl.registerLazySingleton(() => LocationService());
  sl.registerLazySingleton(() => LocaleCubit());
  sl.registerLazySingleton(() => SettingsCubit());
  sl.registerLazySingleton(() => Repository(sl()));
  sl.registerLazySingleton(() => SyncService(sl(), sl(), sl()));
  sl.registerLazySingleton(() => SyncCubit(sl(), sl(), sl()));
  sl.registerLazySingleton(() => AuthBloc(sl(), sl(), sl(), sl(), sl()));
}
