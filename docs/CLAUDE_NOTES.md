# Заметки для Claude — пересоздание SalesDoctor-подобной платформы

Читать перед любой работой над `/Users/mellionte/sfa-platform`. ТЗ: `docs/TZ.md`.

## Правила работы
- Отвечать пользователю **по-русски**.
- Референс: `https://yevrotek.salesdoc.io/` (пользователь залогинен в Chrome). Это **боевой кабинет реального дистрибьютора** (EUROTEK, Наманган, ~2 800 клиентов, 16 агентов).
  - Только просмотр. **Никогда не нажимать «Сохранить», «Удалить», «Подтвердить», не менять статусы, не применять групповую обработку.** Формы открывать можно, закрывать через Escape / уход со страницы (`navigate` с `force: true` только если введённого нами нет).
  - Не копировать реальные данные (имена клиентов, телефоны, суммы) в код, seed или доки.
  - Не копировать бренд/логотип/тексты SalesDoctor — только функционал.
- Попапы «Уведомления браузера» на сайте — игнорировать (не нажимать «Разрешить»).
- JS-инструмент Chrome блокирует вывод, если там есть `href` целиком/query-строки — брать `new URL(a.href).pathname`, выводить порциями ≤ ~900 символов (лимит вывода), сохранять в `window.__x` и читать срезами.

## Карта URL референса (для повторной сверки)
- Дашборды: `/dashboard/supervayzer`, `/dashboard/sales`, `/dashboard/finans`, биллинг `/dashboard/billing`, уведомления `/dashboard/view/notificationCenter`
- Заявки: `/orders/list`, просмотр `/orders/view/viewOrder?id=…`, создание `/orders/view/createOrder`, возврат с полки `/orders/recoveryOrder/create`, обмен `/orders/recoveryOrder/createReplace`, отказы `/orders/rejects`, онлайн `/onlineOrder/order`, карта `/orders/view/onMap`, рейсы `/orders/view/trips`, импорт `/orders/importOrder`
- Склад: `/warehouse/list`, остатки `/stock/stock/detail`, поступления `/warehouse/view/listPurchase` (создание `/warehouse/view/createPurchase`), черновики `/warehouse/view/purchaseDraft`, корректировки `/warehouse/view/listAdjustment`, перемещения `/warehouse/view/exchangeList`, списания `/stock/excretion`, возврат поставщику `/stock/purchase/refund`, партии `/stock/lotReport`
- Маркировка: `/markirovka/view/incomingInvoices`, `/markirovka/view/outgoingInvoices`
- Клиенты: `/clients/client`, неподтверждённые `/clients/approval`, карта `/clients/view/clientMap`, визиты `/clients/agentRoute`, оборудование `/inventory/list`, остатки ТТ `/clients/stock`, дубликаты `/clients/client/duplicate`, тара `/clients/taradoc`, SMS `/sms/view/list`
- Команда: `/staff/view/agent` (кнопка «Конфигурация» = настройки моб. приложения, 13 разделов), `/staff/view/supervisor`, `/staff/view/expeditor`, `/staff/view/balance`, KPI `/agents/kpiNew`, `/dashboard/kpi`, лимиты `/agents/limit`, задачи `/agents/taskNew`
- Планы: `/planning`, `/planning/monthly2`, `/planning/outlet`, `/stock/planProduct`
- Аудит: `/audit/audits`, `/audit/facing`, `/audit/sku`, `/audit/price`, `/audit/pollResult`, `/audit/storecheck`, `/audit/settings`, `/audit/photoReport`
- Финансы: оплаты `/clients/finans`, акт сверки `/clients/finans/revise2`, обороты `/clients/finans/report`, нач. балансы `/clients/finans/initialBalans`, балансы `/clients/transactions`, кассы `/clients/finans/cashbox`, подтверждение `/payment/approval`, поставщики `/clients/shipper`, `/clients/shipperFinans*`, расходы `/finans/consumption`, статьи `/finans/consumption/category/`, P&L `/finans/pnl`, баланс бизнеса `/finans/view/businessBalance`
- GPS: `/gps2/monitoring`, `/gps/monitoring`
- Отчёты: `/report/*` (≈40 шт., список в ТЗ §12), конструктор `/report/reportBuilder`
- Настройки: `/settings/diler` + 33 пункта (`/settings/currency`, `/unit`, `/city`, `/clientCategory`, `/clientType`, `/view/productCategory`, `/view/product`, `/view/priceType`, `/prices`, `/reject`, `/rejectDefect`, `/photoReportCategory`, `/inventoryType`, `/bonus`, `/rlpBonus`, `/user`, `/partners/list`, `/orderComment`, `/closed`, `/taskType/newTaskType`, `/tradeDirection`, `/channel`, `/productCaseType`, `/knowledgeCategory`, `/knowledgePost`, `/integration`, `/printer`, `/tara`, `/inventoryGroup`, `/view/tag`, `/applications`, `/backup`)
- Доступ: `/access/frontend/permissionUsers` (дерево прав на пользователя), журнал API `/api/apiLog/index`

## Наблюдения (неочевидное)
- В UI много «версия 1 / Новый» — у них идёт миграция со старого Yii-UI на новый Vue. Копируем только «Новые» версии экранов.
- ID сущностей вида `d0_123` (префикс филиала/сервера). У нас — UUID + `code`.
- Статусы заказа фиксированные (Новый/Отгружен/Доставлен/Возврат/Отменён) + отдельный настраиваемый «доп. статус».
- Остаток: «Фактический» − «Новые заявки» = «Доступно для продаж» → резерв по статусу «Новый».
- Агенты привязаны к клиенту слотами Агент1..3 со своими днями — один клиент обслуживается несколькими направлениями торговли.
- Оплаты из поля всегда проходят «подтверждение» кассиром.
- Тип цены несёт валюту (способ оплаты). Цена устанавливается списком на дату (история цен).
- Тип кнопок количества в приложении — настройка компании.
- P&L считается асинхронно («отчёт готовится, обновится через 1–2 мин») → у нас фоновые задачи для тяжёлых отчётов.

## Связь с существующими проектами
- `/Users/mellionte/warehouse-erp` — тот же стек (FastAPI + React/Vite + Flutter BLoC). Мобильное приложение агента брать оттуда как основу (auth, customers, orders, photo_report, returns, l10n ru/uz). **Внимание:** в warehouse-erp финчасть специально удалена — это НЕ распространяется на новый проект, здесь финансы нужны (если пользователь не скажет иное).
- `/Users/mellionte/retailplatform` — пример offline-first на Flutter (Drift + Riverpod). Идеи синхронизации можно взять оттуда.

## Решения заказчика (13.12.2026)
- Продукт называется **Agentify**. Один дистрибьютор (без тенантов/биллинга, без tenant_id).
- Финансы — полностью. Модульный монолит (FastAPI) + воркеры. Стек как в warehouse-erp.
- Дедлайна нет. Маркировка, ЭСФ, SMS — НЕ делать.
- Перенос данных из SalesDoctor нужен (через Excel-выгрузки, legacy_id, дата отсечки) — ТЗ §13a.

## Решения раунд 2 (13.12.2026)
- Склад списывается и долг растёт при «Отгружен».
- Одобрения заказов НЕТ (решение пользователя 20.12.2026): заказ всегда сразу «Новый», нарушения правил — только замечания (`violations`). Статус `pending_approval` и действия approve/reject оставлены в API для старых заказов.
- Валюта только UZS (USD отменён пользователем явно — не добавлять).
- Оплаты: наличные агенту/экспедитору (подтверждение кассиром), перечисление, консигнация/отсрочка.
- Мобильное приложение только у агента (включая van-selling и аудит полки). Экспедитор/мерчендайзер — через веб.
- Нужны все: van-selling, GPS, аудит, оборудование+тара.
- Mobile = копия warehouse-erp/mobile в sfa-platform/mobile + офлайн-слой (Drift). Оригинал warehouse-erp не трогать.
- Отдельный репозиторий /Users/mellionte/sfa-platform.

## Открытые вопросы
- см. раунд 3 в чате.

## Решения раунд 3 (13.12.2026)
- Склад = направление торговли (+ склады van-selling агентов).
- Партии FIFO + срок годности, себестоимость по партиям.
- Хостинг: один VPS + Docker Compose.
- Порядок: ТЗ → дизайн UI → ERD → каркас. Код не писать до утверждения ERD/дизайна.

## Дизайн и ERD (13.12.2026)
- ERD: `docs/ERD.md` (9 модулей, mermaid). Открытые: долг уменьшается неподтверждённой оплатой сразу или после кассира; баланс клиента по направлениям или общий.
- Дизайн-холст: https://claude.ai/artifact/913uQeV8Co6hFuq63DsJZe — 7 досок: Web «Заявки», «Новый заказ», «Дашборд супервайзера»; Mobile «Маршрут дня», «Визит», «Заказ»; «Основы» (Inter, навигация #12161F, акцент #3B4FD9, цвета статусов). Исходники в scratchpad — актуальную версию брать через Artifact read.
- Следующий шаг после утверждения: каркас (этап 0).

## Решения раунд 4 (13.12.2026)
- Неподтверждённая оплата долг НЕ уменьшает: ledger-проводка создаётся только при подтверждении кассиром.
- Баланс клиента общий (лимиты/блокировки по общему) + разрез по направлениям в отчётах/акте сверки.
- warehouse-erp backend и web НЕ используем. Mobile — копия warehouse-erp/mobile (как решили).
- Web = рабочий React-фронтенд со ВСЕМИ страницами SalesDoctor (структура/раскладка как в SD: узкое меню иконками слева с выпадающими разделами, верхнее меню, фильтры над таблицами), стиль Agentify (Inter, #12161F, #3B4FD9). Пока backend нет — mock API.

## Веб-фронтенд (web/) — состояние на 13.12.2026
- Запуск: `cd web && npm run dev` → http://localhost:5180 (мок-данные, бэкенда пока нет).
- Структура: `nav/menu.ts` (всё меню) → `pages/registry.tsx` (путь → страница) → `pages/defs/*.tsx` по модулям.
- Типовые страницы описываются `ListDef` и рендерятся `ListPage`; документы — `DocumentEditor`.
- Данные только через `api/client.ts` (useList/useMutate) — при подключении бэкенда меняется только этот файл.
- Проверка: все 162 пункта меню + детальные страницы (170 маршрутов) открываются без ошибок; `npm run typecheck` и `npm run build` проходят.

### Рабочие кнопки и карточки (13.12.2026)
- Карточки складских документов: `pages/defs/warehouseDocs.tsx` — `/warehouse/<раздел>/:id`, `/edit`, `/history`; строки в `db.docLines`.
- Карточки: оплата `/finance/payments/:id`, рейс `/orders/trips/:id` (`pages/defs/details.tsx`); модальные карточки визита/фотоотчёта/отказа через `ListDef.detail`.
- Заказ: `/orders/:id/edit`, `/orders/new?copy=<id>`, `?client=<id>`, `?action=quick|partial`; журнал статусов `order.statusLog`.
- Печать: `/print/:kind` (`PrintPage.tsx`, `lib/print.ts`): invoice, load-sheet, expeditor-sheet, registry, receipt, doc, reconciliation, qr.
- `ListDef`: `bulk[].form/patchFrom`, `extraButtons[].onClick(rows, selected)`, `importSpec`, `detail`. Глобальные окна — `openModal()` (`components/ModalHost.tsx`).
- Импорт CSV: `ImportModal` + `ImportSpec` (`pages/defs/importSpecs.ts` для заказов/возвратов/статусов/остатков); утилиты `lib/files.ts`.

### Сервер (backend/) — этап 1 «Основа», 13.12.2026
- Git: ветка `main` (веб на mock), работа над сервером — ветка `backend-foundation`.
- backend/: FastAPI + SQLAlchemy async + Alembic + uv; схемы БД по модулям (`identity`, `system`). БД в Docker на 127.0.0.1:5433 (порт 5432 занят другим проектом), тестовая база `agentify_test`.
- Готово: auth (access JWT 15 мин + refresh с ротацией в httpOnly cookie / в теле для mobile), блокировка после 5 ошибок, пользователи, роли/права (каталог `identity/catalog.py`, команда `python -m app.cli sync-access`), журнал действий. 19 тестов.
- Веб: `api/http.ts` (токен в памяти, авто-refresh), `api/auth.tsx` (режим server/demo по /api/health; в prod только server), `api/remote.ts` — коллекции на сервере (пока `users`). Страницы /login, /change-password, guard `RequireAuth`, «Контроль доступа» — `AccessServerPage`.
- Локальный dev-админ: `backend/var/dev-admin.txt` (gitignored). Первого админа на сервере создаёт пользователь: `python -m app.cli create-admin`.
- Дальше: этап 2 — справочники (товары, цены, склады, направления, сотрудники, клиенты) в REMOTE.

## Сервер: этап 2 — справочники (ветка backend-foundation)
- Схемы: `ref` (плоские справочники, по таблице на вид; доп. поля в `extra` JSONB, проверяются pydantic-моделями в `app/modules/ref/kinds.py`; деревья — territory, product_category), `org` (company, employee, employee_price_type), `inventory` (warehouse, supplier), `catalog` (product, product_barcode, price_list, price), `crm` (client, client_assignment — 3 слота агента с днями 1..7 и периодичностью, client_tag).
- API: `/api/ref/{kind}`, `/api/company` (GET/PUT), `/api/employees` (с `login` создаётся учётка, временный пароль один раз в `temp_password`; удаления нет), `/api/warehouses`, `/api/suppliers`, `/api/products` (?barcode=), `/api/price-lists`, `/api/prices/current?price_type_id&at`, `/api/clients` (?employee_id, ?weekday; удаления нет).
- Типовые роутеры — `app/core/crud.py` (поиск q, фильтры, страницы {items,total}, права, аудит, понятные 409).
- Цена на дату = последний price_list этого типа с effective_from ≤ даты. Цены не редактируются — каждый раз новый прайс-лист.
- Коды по умолчанию: товары `catalog.product_code_seq` (00001), клиенты `crm.client_code_seq` (C-00001).
- Баланс клиента в API пока 0 — посчитает модуль финансов (этап 5).
- Refresh: заменённый токен в течение 30 с даёт 401 `refresh_race` (две вкладки), веб повторяет обновление; позже — повторное использование = кража, отзыв всех сессий.
- Веб: `web/src/api/remoteRef.ts` — адаптеры (названия ↔ id). В серверном режиме `preloadServerData()` после входа заменяет mock-коллекции серверными (недоступные — пустые). Остальные разделы (заказы, склад, касса, отчёты) пока на mock до этапов 3–6.
- Не сделано: страница истории прайс-листов на вебе ещё на mock (`db.priceHistory`); поля веба без колонок на сервере (phone2/3, auditor1/2, soldCategories, фото, упаковка, sapCode/gtin, настройки приложения агента) пока не сохраняются в серверном режиме.

## Сервер: этап 3 — склад (FIFO)
- Отступление от ERD: вместо отдельных таблиц purchase/transfer/adjustment/writeoff/supplier_return — одна пара `inventory.stock_doc` (+ `kind`) и `stock_doc_line`. Номера: последовательности `inventory.stock_doc_{kind}_seq`, префиксы PU/TF/ADJ/WO/SR.
- Остатки меняют только `app/modules/inventory/stock.py`: `receive` (новая партия), `consume` (FIFO по received_at, created_at с `FOR UPDATE`), `reverse` (сторно движений документа). Журнал `stock_movement` — источник истины, `stock_balance.on_hand` — агрегат (отрицательная дельта — через UPDATE: INSERT…ON CONFLICT проверяет CHECK на вставляемой строке).
- Статусы: draft → pending (только поступления, «на подтверждение») → confirmed → cancelled. Подтверждение поступления — право `warehouse.purchases_confirm`, остальных — право вида. Отмена = сторно; приход, из которого уже был расход, не отменяется (409 already_used).
- Перемещение переносит партии с себестоимостью, сроком, датой прихода (место в FIFO) и ссылкой source_lot_id.
- Инвентаризация: в строке фактическое кол-во, при проведении фиксируется qty_book и проводится разница; излишек — по цене строки или средней себестоимости.
- Доп. расход поступления распределяется в себестоимость пропорционально сумме строк.
- Себестоимость (value, unit_cost, cost_sum) отдаётся только с правом `warehouse.cost`.
- Веб: `web/src/api/stockDocs.ts`; страницы документов (`warehouseDocs.tsx`) в серверном режиме работают через API (+ «Отменить проведение», история из журнала аудита). «Остатки на дату» и «Движение товаров» — `ServerReport` с датами.
- Пока на mock: импорт остатков/поступлений из Excel, закрытие периодов (не проверяется сервером), автонаценка по типу цены продажи, отчёты склада (финансовый, материальный, pivot).

## Этап 4 — заказы (backend + web server mode)
- `app/modules/sales/`: models (Trip, SalesOrder, SalesOrderLine, SalesOrderStatusLog), service.py (сборка, правила, резерв, переходы), router.py.
- API: `/api/orders` (GET фильтры status/kind/agent_id/ids/trip_id/q/with_lines; POST; PUT только pending_approval/new; PATCH быстрые поля),
  `/api/orders/{id}/actions/{approve|reject|ship|deliver|cancel|return|reopen|partial_return}`, `/api/orders/bulk` (каждый заказ — своя транзакция),
  `/api/trips` (+ PATCH, PUT `/trips/{id}/orders` — только отгруженные, порядок = порядок доставки). Номера ORD-000001 / TR-00001 (sales.order_seq / trip_seq).
- Замечания (не останавливают заказ): клиент не подтверждён, нет остатка (available = on_hand − reserved), лимит долга (`svc.client_debt` = 0 до этапа 5!), цена ниже прайса.
- Резерв: sale/exchange в pending/new. Ship: FIFO consume doc_type="order"; exchange — приход на склад брака; shelf_return — приход по средней себестоимости.
  Cancel/return после отгрузки и reopen из shipped = `stock.reverse` (движения помечаются `reversed_at`, повторное сторно их не трогает).
- `stock_lot.doc_id` больше без FK (партия может прийти из заказа), есть `doc_type`.
- Видимость: роль agent/expeditor видит только свои заказы (Employee.user_id); агент всегда создаёт на себя. cost_total скрыт без warehouse.cost.
- Web: `src/api/orders.ts` (ORDER_ADAPTERS orders/trips, ordersApi, tripsApi, printOrderIds со snapshot для окна печати, bulk через /orders/bulk).
  Preload группами: сначала рейсы, потом заказы. TODO этап 5: долг клиента в правилах и «Приход в кассу» из списка заявок (пока мок).

## Этап 5 — касса и финансы
- `app/modules/finance/`: models (Cashbox, LedgerEntry, CashMovement, Payment, SupplierPayment, Expense, CashIncome, CashTransfer, OpeningBalance),
  ledger.py (post/cash/reverse, balances, client_debt, check_cash, order_debts), router.py.
- Знаки: `ledger_entry.amount` — изменение баланса контрагента, минус = долг клиента / наш долг поставщику. `cash_movement.amount`: + приход.
  Отмена = сторно (обратные записи reversal=true, у исходных reversed_at). Касса не уходит в минус (check_cash с FOR UPDATE кассы).
- Хуки: отгрузка sale → −total, возврат с полки → +total, частичный возврат → +разница, отмена/возврат/reopen отгруженного → ledger.reverse(order.id).
  Поступление → поставщик −Σqty·price (extra_cost не входит), возврат поставщику → +, отмена документа → reverse.
- Оплаты: кассир (право finance.payments_confirm, без collected_by) — сразу confirmed + проводки; из поля — unconfirmed (не в долге и не в кассе),
  confirm/reject/cancel `/payments/{id}/{action}`, массово `/payments-bulk`. Агент/экспедитор видят только свои (collected_by подменяется на себя).
  Номер выдаётся после проверок, чтобы не было дыр.
- Документы `/supplier-payments`, `/expenses`, `/cash-incomes`, `/cash-transfers`, `/opening-balances`: POST проводит, PUT = сторно + новая проводка, DELETE = отмена.
- Отчёты: `/finance/balances`, `/statement` (акт сверки; пары запись+сторно внутри периода скрыты), `/turnover`, `/cash-movements`, `/staff-cash`,
  `/order-debts` (FIFO, оплата с order_id сначала гасит свой заказ), `/pnl`, `/business-balance`. Заказы отдают `debt_left`, клиенты и поставщики — `balance`.
- Web: `src/api/finance.ts` (FIN_ADAPTERS, paymentsApi, загрузчики отчётов); `financePages` в серверном режиме подменяет отчётные страницы (serverPages).
  «Приход в кассу» из заявок — через bulk адаптера заказов (`__cashIn`).
- Не сделано: закрытие периодов, Telegram (акт/подтверждение клиентом), импорт оплат из Excel, у роли agent по умолчанию нет finance.payments (нужно для моб. приложения).

## Этап 6 — отчёты и импорт (2026-12-15)
- `app/modules/reports/router.py` (prefix /reports): `GET /sales` — сводная до 3 измерений (agent, client, product, category, brand, territory, direction, warehouse, expeditor, status, kind, price_type, day/week/month по Asia/Tashkent…); basis shipped|ordered; по умолчанию статусы shipped+delivered, виды sale+shelf_return; возврат с полки — минус, обмен — 0; cost/margin только с правом warehouse.cost. `GET /order-lines` (reports.export), `GET /daily`, шаблоны конструктора `/templates` (system.report_template, upsert по имени на пользователя).
- `app/modules/imports/router.py` (prefix /import): `GET /kinds`; `POST /{kind}?dry_run=` multipart (xlsx через openpyxl или csv ;/, utf-8-sig→cp1251, ≤10 МБ, ≤10000 строк). Строки → тела API-запросов (проверка pydantic-схемами API уже в пробном прогоне); импорт выполняется через `httpx.ASGITransport(app)` с тем же Authorization → права, аудит, проводки как при ручном вводе. Пустые ячейки не передаются (обновление по коду не стирает поля). Остатки → черновик корректировки на склад. Заказы группируются по дате+клиенту+агенту+типу цены+складу.
- Заказ без agent_id берёт агента из закрепления клиента (слот 1) — sales/service.
- Web: `api/reports.ts` (loadSales, loadOrderLines, templatesApi), серверные версии отчётов в `pages/defs/reports.tsx` (serverPages переопределяют mockPages в серверном режиме), `components/ServerImport.tsx`; `ImportSpec.server` и `ListDef.importServer` включают серверный импорт.
- На моках остаются: визиты, ван-селлеры, долги по экспедиторам, дашборды (будут после полевого модуля).

## Этап 7 — мобильное приложение агента (2026-12-15)
- Backend `app/modules/sync/router.py`: `GET /sync/pull` (только сотрудник agent/vanseller/merchandiser; клиенты по закреплению + дни, балансы по направлениям, товары с текущими ценами, остатки основных складов направления агента (у ван-селлера — его машина), справочники, его заказы и оплаты за 30 дней, эффективные настройки), `POST /sync/status` (system.mobile_device), `GET/PUT /sync/config` (system.app_config: общие employee_id=NULL + переопределения агента; право team.app_config), `GET /sync/devices`. DEFAULT_CONFIG — разделы client/order/payment/visit/gps/sync.
- Идемпотентность: `OrderIn.id` и `PaymentIn.id` (UUID с устройства); повтор от того же пользователя возвращает существующий документ, чужой — 409 id_taken.
- Роль agent по умолчанию получила finance.payments (в существующих БД роли не меняются автоматически — включить в «Роли»).
- `mobile/` — Flutter, пакет `agentify_agent`, applicationId/bundle `uz.agentify.agent`. Drift (`database.g.dart` в репозитории). BLoC/Cubit, get_it, Dio (X-Client: mobile, refresh в теле, авто-обновление на 401). Языки ru/uz. Тесты `test/offline_test.dart` (in-memory sqlite).
- Сборка: `flutter build apk --debug` OK. iOS-симулятор: нет runtime iOS 27 в Xcode; `flutter build ios --simulator` падает на `lipo -verify_arch` (Flutter 3.41 + Xcode 27) — проблема окружения.
- Нет в приложении пока: визиты/геозона/фото/аудит/GPS-трек (нужен полевой модуль на сервере), добавление клиентов, ван-селлинг, печать чеков, push.

## Этап 8 — полевой модуль (визиты и фото)
- Backend: схема `field` (visit, photo), `app/modules/field/router.py`. Визит приходит с телефона целиком (начало+конец), id — с устройства, повтор идемпотентен. Расстояние — haversine до координат клиента, геозона из `effective_config` (visit.geofence_m). Результат визита вычисляется: есть заказ с `visit_id` → order, есть reject_reason → refusal, иначе visit.
- Фото: multipart, файлы в `settings.media_dir/photos/YYYY/MM/{id}.ext` (docker volume `media`). Отдача по подписанной ссылке `?exp&sig` (HMAC jwt_secret, 1 час) — потому что <img> не шлёт токен. Оценка 1..5 — право field.photo_rating.
- `/field/summary`: план = клиенты агента по дням посещения за период; факт = разные посещённые точки.
- Права: группа field (visits, photos, photo_rating). Существующие роли в dev-БД включать вручную через «Роли».
- `orders.visit_id` без FK (заказ может прийти раньше визита).
- sync/pull отдаёт visits за 7 дней; конфиг: visit.order_requires_visit, visit.photo_required, photo.max_width/quality.
- Mobile: Drift schemaVersion 2 (orders.visitId, Visits, Photos). Outbox kinds visit/photo; фото отправляется multipart, после успеха локальный файл удаляется. Визит в очередь ставится при завершении; в очереди он идёт после заказов/фото того же визита. geolocator + image_picker; разрешения в AndroidManifest/Info.plist.
- Web: `api/field.ts`, `pages/defs/field.tsx` (daily-visits с карточкой визита, visits, working-time, u-visits, photos и audit/photo-rating — галерея с оценкой).

## Этап 9 — Telegram-бот
- Схема `telegram`: binding (чат ↔ client|employee, несколько чатов на контрагента), link_code (одноразовый, 24 ч), message (очередь исходящих: pending/sent/failed, attempts, meta для акта).
- Уведомления ставятся в очередь в транзакции документа (`telegram/notify.py`, импортирует только модели — без циклов): payment_created (клиенту, кнопки ✅/❌ → payment.client_confirmed), payment_disputed (сотрудникам с finance.payments_confirm), order_pending (сотрудникам с orders.approve, кнопки одобрить/отклонить → svc.transition + audit). Без TELEGRAM_BOT_TOKEN ничего не ставится.
- Воркер `python -m app.modules.telegram.worker` (сервис `bot` в compose, один экземпляр; без токена просто ждёт): long polling + отправка очереди каждые 3 с; 403 → привязка снимается, сообщение failed; 5 попыток.
- Клиент в боте: /balance (итог + по направлениям), /act (акт за месяц текстом + xlsx через `finance.router.compute_statement`), /stop. Сотрудник: /pending.
- Веб-API: /telegram/status, /links (clients.edit | settings.users), /bindings, /messages (+retry; без текста — там суммы), /send-act (finance.payments).
- Web: `components/TelegramLink.tsx` (ссылка + QR + список чатов), кнопка «Telegram» в карточке клиента, `pages/defs/telegram.tsx` на «Интеграциях», отправка акта со страницы акта сверки.
- Тексты бота пока только на русском.
- Тесты: `tests/test_telegram.py` — Bot API подменён `httpx.MockTransport` через `telegram.api.TRANSPORT`.

## Запуск в Docker
- `docker compose up -d --build` — db, api (миграции + sync-access при старте), web (nginx: сборка фронта + прокси /api → api:8000, SPA fallback) на http://localhost:5180, bot.
- Образы: `agentify-backend` (api и bot), `agentify-web`. В рантайме программы из /app/.venv/bin напрямую — `uv run` падал без домашней папки у пользователя app.
- `backend/var` исключён из образа (.dockerignore): там dev-admin.txt и тестовые файлы.
- Разработка без Docker по-прежнему: `docker compose up -d db` + uvicorn + vite (vite проксирует /api на :8000). Сначала `docker compose stop api web`, иначе порты 8000/5180 заняты.
- После изменений кода: `docker compose up -d --build`.

## Этап 10 — закрытие периодов
- `system.period_close` (area PK, closed_through date, exempt_roles[]). Разделы: sales, cash, stock_purchase/transfer/adjustment/writeoff/supplier_return (`system/periods.py: AREAS`).
- `ensure_open(session, user, area, *dates)` → 409 period_closed; дата сравнивается по Ташкенту. Вызывается в 15 местах: заказы (create, update старая+новая дата, patch, все действия), оплаты (create, update, confirm/reject/cancel), кассовые DocSpec (create/update/cancel; opening_balance тоже area cash), складские документы (create, update, submit/confirm/cancel, delete).
- GET /period-closing — любому авторизованному; PUT — settings.closing, audit entity=period_close.
- Мобильные заказы/оплаты задним числом в закрытый период получают 409 → в приложении «Отклонён» с текстом.
- Web: `pages/defs/closingServer.tsx` (строка «Все разделы сразу», «Открыть», исключения по ролям).
- conftest обнуляет TELEGRAM_BOT_TOKEN — иначе тесты берут настоящий токен из backend/.env.

## Этап 11 — новые клиенты из приложения
- `POST /sync/clients` (sync/router.py): id с устройства, идемпотентно (чужой id → 409); статус всегда pending; закрепление slot 1 за агентом с днями; код через `crm.router.client_before`. Конфиг client: can_create, require_location, require_phone (+ подписи в web/api/mobile.ts).
- Заказ на pending-клиента → «Новый» с замечанием «Клиент не подтверждён».
- Mobile: Drift schemaVersion 3 — clients.syncState (outbox|failed|null) и syncError. Outbox kind `client` идёт раньше своих заказов/фото (по createdAt). applySnapshot не удаляет клиентов из очереди и не перезаписывает их. `features/clients/new_client_page.dart`: GPS, дни, фото фасада, проверка дублей по телефону (последние 7 цифр)/названию.
- Web: ClientOut.created_at; «Неподтверждённые клиенты»: «Подтвердить» и «Отклонить (деактивировать)» (клиенты не удаляются).

## Аудит «все страницы на сервере» (после этапа 11)
- Серверный режим (`api/auth.tsx: clearMockData`): все mock-коллекции без серверного адаптера очищаются при входе — демо-данные не показываются.
- `api/client.ts: guardLocalWrite` — в серверном режиме запись в коллекцию без адаптера даёт ошибку 501 not_connected (раньше «сохранялось» в память браузера и пропадало).
- `pages/PageGuard.tsx` оборачивает каждую страницу реестра: error boundary (падение страницы не роняет приложение; page() вызывается внутри boundary); `NOT_CONNECTED` — разделы без серверного API показывают заглушку «не подключён к серверу» (аудит, оборудование, тара, GPS, планы, KPI, задачи, лимиты, команды, бонусы, база знаний, партнёры, бэкапы, уведомления, журнал интеграций, материальный отчёт в суммах, ван-селлеры).
- `pages/defs/serverOverrides.tsx` (SERVER_PAGES): серверные версии отказов (/field/visits, result=refusal), мерчандайзинга (фото), «Склад: финансовый отчёт» и «Продажи по дням» (/reports/sales).
- Дашборды «Супервайзер» (/field/summary + /sync/devices) и «Продажи» (/reports/sales за период) в серверном режиме считаются сервером; даты — текущие, не 13.12.2026.
- Даты: `format.ts: localInput/localDay`. toISOString().slice() давал UTC (−5 ч в Ташкенте): дата заказа по умолчанию, фильтр периода в ListPage, datetime-поля Form (ISO с Z в datetime-local показывался пустым).
- Проверка потока делалась во временной БД agentify_flow (API :8001, vite :5182, затем DROP) — dev-база без тестовых данных.

## Сервер (продакшен)
- AWS EC2 Ubuntu 26.04 x86_64, 1 ГБ RAM + 1 ГБ swap, диск 6.7 ГБ. https://abzalxon.me (и www) → 16.179.11.164. SSH: `ssh -i ~/Downloads/warehouse.pem ubuntu@abzalxon.me`.
- Внешний nginx (`/etc/nginx/sites-available/agentify`) → 127.0.0.1:5180 (контейнер web) → /api → api. HTTPS — certbot --nginx, автопродление (certbot.timer), HTTP → 301 на HTTPS.
- На сервере нет git: `deploy/deploy.sh` (на Mac) копирует `git archive HEAD` без mobile/, `docker compose up -d --build`, чистит кэш сборки, проверяет /api/health. Деплоится только закоммиченное. `.env` и `backend/.env` на сервере не перезаписываются (ENV=prod, CORS_ORIGINS https-домен, случайные POSTGRES_PASSWORD и JWT_SECRET).
- Бэкапы: cron ubuntu `30 21 * * *` (02:30 Ташкент) → `deploy/backup.sh` → ~/backups (pg_dump -Fc + media.tgz, 14 дней). Копия на Mac: `deploy/pull-backups.sh`. Восстановление проверено (pg_restore в временную БД).
- Логи контейнеров ограничены (json-file 10m × 3). api: FORWARDED_ALLOW_IPS=* (порт только на localhost).
- Сборка amd64 на Mac (эмуляция) падала по таймауту загрузки пакетов — образы собираются на сервере.
