import 'package:intl/intl.dart';

final NumberFormat _moneyFmt = NumberFormat('#,##0.##');
final NumberFormat _qtyFmt = NumberFormat('#,##0.###');

/// Сумма с пробелами между разрядами: `150 000`, `150 000,5`.
String money(num value) => _moneyFmt.format(value).replaceAll(',', ' ').replaceAll('.', ',');

/// Сумма с валютой.
String sum(num value) => '${money(value)} сум';

String qty(num value) => _qtyFmt.format(value).replaceAll(',', ' ').replaceAll('.', ',');

String dateTime(DateTime d) => DateFormat('dd.MM.yyyy HH:mm').format(d);

String time(DateTime d) => DateFormat('HH:mm').format(d);

String date(DateTime d) => DateFormat('dd.MM.yyyy').format(d);

/// Ввод числа с запятой или точкой и пробелами.
double? parseNum(String s) => double.tryParse(s.replaceAll(RegExp(r'\s'), '').replaceAll(',', '.'));
