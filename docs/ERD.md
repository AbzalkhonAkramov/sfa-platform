# Agentify — модель данных (ERD) v0.1

PostgreSQL 16 + PostGIS. Одна компания (без `tenant_id`). Схема БД на модуль.

**Общие соглашения (для всех таблиц, в диаграммах не повторяются):**
- `id UUID PK` (генерируется на клиенте для мобильных документов — идемпотентная синхронизация).
- `code VARCHAR` — человекочитаемый номер/код (документы: сквозная нумерация `ORD-000123`).
- `legacy_id VARCHAR NULL UNIQUE` — ID из SalesDoctor (`d0_123`) для переноса.
- `created_at, created_by, updated_at, updated_by`, `is_active` (справочники), `deleted_at` (мягкое удаление документов).
- Деньги `NUMERIC(18,2)` (только UZS), количество `NUMERIC(14,3)` в штуках (блоки/коробки — производные).
- Каждый проведённый документ меняет остатки только через `inventory.stock_movement`, а долги — только через `finance.ledger_entry`. Это единственные источники истины; балансы — материализованные агрегаты.

---

## 1. identity — пользователи и права

```mermaid
erDiagram
  user ||--o{ user_permission : has
  role ||--o{ role_permission : grants
  permission ||--o{ role_permission : ""
  permission ||--o{ user_permission : ""
  permission ||--o{ permission : parent
  user }o--|| role : role
  user ||--o{ device : uses
  user ||--o{ refresh_token : ""
  user ||--o| employee : profile

  user { uuid id string login string password_hash string full_name string phone string email string role_code string lang }
  role { string code PK string name }
  permission { string code PK string parent_code string name_ru string name_uz }
  role_permission { string role_code string permission_code }
  user_permission { uuid user_id string permission_code bool granted }
  device { uuid id uuid user_id string device_id string model string os string app_version datetime last_sync_at bool is_blocked }
  refresh_token { uuid id uuid user_id string token_hash datetime expires_at }
```
Роли: `admin, manager, supervisor, operator, cashier, storekeeper, agent, expeditor, merchandiser, partner`.
`user_permission.granted=false` — явный запрет поверх роли.

## 2. org — компания, команда, конфигурация

```mermaid
erDiagram
  trade_direction ||--o{ warehouse : "основной склад"
  employee }o--o| employee : supervisor
  employee }o--o| trade_direction : direction
  employee ||--o{ agent_product_access : ""
  employee ||--o{ agent_price_type_access : ""
  employee ||--o| warehouse : "van-склад"
  app_config ||--o{ app_config_override : ""

  company { uuid id string name string legal_name string region string phone string address string director string bank_json numeric vat_rate string logo_url }
  trade_direction { uuid id string name int sort }
  employee { uuid id uuid user_id string kind "agent|vanseller|supervisor|expeditor|merch|cashier|storekeeper" string agent_code uuid supervisor_id uuid trade_direction_id uuid van_warehouse_id numeric debt_limit }
  agent_product_access { uuid employee_id uuid product_id bool allowed }
  agent_price_type_access { uuid employee_id uuid price_type_id }
  app_config { uuid id string section jsonb values }
  app_config_override { uuid id uuid config_id uuid employee_id jsonb values }
  period_closing { uuid id string area "sales|cash|purchase|transfer|adjustment|writeoff|supplier_return" date closed_until string_arr roles }
  tag { uuid id string scope "client|order" string name string color }
```
`app_config.section` — 13 разделов конфигурации мобильного приложения (ТЗ §13.2).

## 3. catalog — товары, цены, бонусы

```mermaid
erDiagram
  product_category ||--o{ product_category : parent
  product_category ||--o{ product : ""
  brand ||--o{ product : ""
  manufacturer ||--o{ product : ""
  product_group ||--o{ product : ""
  trade_direction ||--o{ product : ""
  unit ||--o{ product : ""
  product ||--o{ product_barcode : ""
  product ||--o{ product_package : ""
  product ||--o{ product_photo : ""
  product ||--o{ price : ""
  price_type ||--o{ price : ""
  price_type ||--o{ price_list : ""
  price_list ||--o{ price : ""
  bonus_rule ||--o{ bonus_tier : ""
  bonus_rule ||--o{ bonus_rule_product : ""
  bonus_rule ||--o{ bonus_rule_scope : ""
  discount_rule ||--o{ bonus_rule_scope : ""

  product { uuid id string name string name_uz uuid category_id uuid subcategory_id uuid trade_direction_id uuid unit_id uuid brand_id uuid group_id uuid manufacturer_id string segment numeric volume numeric weight_kg int pcs_in_block int blocks_in_box int shelf_life_days bool sell_by_block bool is_mml bool is_power_sku string sku string sap_code string gtin string ikpu_code string ikpu_package_code string ikpu_unit_code int sort }
  product_barcode { uuid product_id string barcode }
  product_package { uuid product_id uuid box_type_id int width_mm int length_mm int height_mm string barcode }
  price_type { uuid id string name string kind "purchase|sale" bool manual }
  price_list { uuid id uuid price_type_id datetime effective_from string comment }
  price { uuid price_list_id uuid product_id numeric price }
  bonus_rule { uuid id string name string kind "qty|sum|volume|mml_product_min|mml_product_max|mml_product_total|mml_cat_min|mml_cat_max|mml_cat_total|block_whole|block_total" string mode "auto|manual|accumulative" date valid_from date valid_to bool in_blocks bool once_per_client bool selected_clients_only bool bonus_as_sum numeric budget numeric budget_used }
  bonus_tier { uuid rule_id numeric min_qty numeric max_qty numeric per_qty numeric bonus_qty numeric max_bonus }
  bonus_rule_product { uuid rule_id uuid product_id string role "trigger|gift" }
  bonus_rule_scope { uuid rule_id string dim "client_category|client_type|channel|agent|territory|price_type|client" uuid value_id }
  discount_rule { uuid id string name string mode "auto|manual" numeric percent date valid_from date valid_to numeric budget numeric budget_used }
```
Справочники-«плоские» (id, name, sort, is_active): `unit, brand, manufacturer, product_group, box_type, reject_reason, return_reason, photo_category, task_type, order_comment_template, channel, client_category, client_type, client_class, inventory_type, inventory_group, tara_type, printer`.
Цена на дату = последний `price_list` типа цены с `effective_from ≤ дата`.

## 4. crm — клиенты

```mermaid
erDiagram
  territory ||--o{ territory : parent
  territory ||--o{ client : ""
  client ||--o{ client_phone : ""
  client ||--o{ client_contact : ""
  client ||--o{ client_assignment : ""
  employee ||--o{ client_assignment : ""
  client ||--o{ client_sold_category : ""
  client ||--o{ client_tag : ""
  client ||--o{ client_photo : ""
  client ||--o{ equipment : "оборудование в ТТ"
  client ||--o{ client_stock_check : "остатки в ТТ"
  client ||--|| client_limits : ""
  client ||--o{ client_merge_log : ""

  territory { uuid id uuid parent_id string name int level }
  client { uuid id string name string legal_name uuid territory_id uuid category_id uuid type_id uuid channel_id uuid class_id string address string landmark geography location string inn string pinfl string contract_no date contract_date string bank_account string bank_name string mfo string oked string vat_code string id_code2 uuid expeditor_id string status "pending|active|inactive" string note int sort }
  client_assignment { uuid client_id uuid employee_id string role "agent|auditor" int slot "1..3" int_arr weekdays int week_period int week_position }
  client_limits { uuid client_id int max_orders_per_day numeric min_order_sum numeric max_order_sum numeric max_debt int max_overdue_days int consignment_days }
  client_phone { uuid client_id string phone string label }
  client_contact { uuid client_id string name string phone string position }
  equipment { uuid id uuid client_id uuid inventory_type_id string serial string qr_code date installed_at string status }
  client_stock_check { uuid id uuid client_id uuid visit_id uuid product_id numeric qty }
```
`status=pending` — клиент, созданный агентом, ждёт подтверждения. Дубликаты объединяются с записью в `client_merge_log`.

## 5. inventory — склады, партии, движения

```mermaid
erDiagram
  warehouse ||--o{ stock_lot : ""
  product ||--o{ stock_lot : ""
  stock_lot ||--o{ stock_movement : ""
  warehouse ||--o{ stock_balance : ""
  supplier ||--o{ purchase : ""
  purchase ||--o{ purchase_line : ""
  purchase_line ||--o| stock_lot : "создаёт"
  transfer ||--o{ transfer_line : ""
  adjustment ||--o{ adjustment_line : ""
  writeoff ||--o{ writeoff_line : ""
  supplier_return ||--o{ supplier_return_line : ""

  warehouse { uuid id string name string kind "main|van|defect" uuid trade_direction_id uuid storekeeper_id uuid van_employee_id }
  stock_lot { uuid id uuid product_id uuid warehouse_id uuid source_lot_id date received_at date expires_at numeric unit_cost numeric qty_in numeric qty_left }
  stock_movement { uuid id datetime at uuid product_id uuid warehouse_id uuid lot_id numeric qty "± шт" numeric unit_cost string doc_type uuid doc_id uuid doc_line_id }
  stock_balance { uuid warehouse_id uuid product_id numeric on_hand numeric reserved }
  supplier { uuid id string name string inn string phone string bank_json }
  purchase { uuid id date doc_date uuid supplier_id uuid warehouse_id uuid purchase_price_type_id uuid sale_price_type_id string status "draft|pending|confirmed|cancelled" string comment }
  purchase_line { uuid purchase_id uuid product_id numeric qty numeric price date expires_at }
  transfer { uuid id date doc_date uuid from_wh uuid to_wh string kind "regular|van_load|van_unload" string status }
  adjustment { uuid id date doc_date uuid warehouse_id string reason string status }
  adjustment_line { uuid adjustment_id uuid product_id numeric qty_book numeric qty_fact }
  writeoff { uuid id date doc_date uuid warehouse_id uuid price_type_id string reason string status }
  supplier_return { uuid id date doc_date uuid supplier_id uuid warehouse_id string status }
```
- `available = on_hand − reserved`; `reserved` = сумма строк заказов в статусах «На одобрении»/«Новый».
- Расход по FIFO: `stock_lot` с `qty_left>0` по `received_at, created_at`. Приход-возврат (возврат с полки, отмена после отгрузки) — новый лот с себестоимостью исходной партии (`source_lot_id`).
- Начальные остатки при переносе = `purchase` с `supplier=«Ввод остатков»`.

## 6. sales — заявки

```mermaid
erDiagram
  client ||--o{ sales_order : ""
  employee ||--o{ sales_order : agent
  sales_order ||--o{ sales_order_line : ""
  sales_order ||--o{ sales_order_status_log : ""
  sales_order ||--o{ approval_request : ""
  sales_order }o--o| sales_order : "основание"
  sales_order }o--o| trip : ""
  sales_order ||--o{ sales_order_tag : ""
  sales_order_line ||--o{ sales_order_line_lot : "FIFO"
  visit ||--o| sales_order : ""
  visit ||--o| order_reject : ""
  trip ||--o{ sales_order : ""

  sales_order { uuid id string code string kind "sale|shelf_return|exchange|order_return" string status "pending_approval|new|shipped|delivered|returned|cancelled|rejected" uuid sub_status_id uuid client_id uuid agent_id uuid expeditor_id uuid warehouse_id uuid trade_direction_id uuid price_type_id uuid base_order_id uuid trip_id uuid visit_id datetime ordered_at datetime ship_date date payment_due bool consignment numeric total numeric discount_total numeric paid_total string comment string note string source "mobile|web|import" }
  sales_order_line { uuid id uuid order_id uuid product_id numeric price numeric qty numeric discount_pct numeric discount_sum numeric sum bool is_bonus uuid bonus_rule_id numeric returned_qty numeric extra_qty uuid return_reason_id }
  sales_order_line_lot { uuid line_id uuid lot_id numeric qty numeric unit_cost }
  sales_order_status_log { uuid order_id string from_status string to_status uuid by datetime at string comment }
  approval_request { uuid id uuid order_id string_arr violations string status "pending|approved|rejected" uuid decided_by datetime decided_at string comment }
  order_reject { uuid id uuid visit_id uuid client_id uuid agent_id uuid reason_id string comment }
  trip { uuid id date trip_date string vehicle uuid expeditor_id string status }
```
Переходы и эффекты:
| Переход | Склад | Долг (ledger) |
|---|---|---|
| создан → `pending_approval` / `new` | `reserved +` | — |
| `new → shipped` | FIFO-списание, `reserved −` | `+ total` клиенту |
| `shipped → delivered` | возврат/догруз при доставке: корректирующие движения | корректировка |
| `shipped/delivered → cancelled/returned` | приход обратно лотами | сторно |
| `shelf_return` (возврат с полки) проведён | приход на склад (или van-склад агента) | `− total` |

## 7. finance — деньги и долги

```mermaid
erDiagram
  cashbox ||--o{ payment : ""
  client ||--o{ payment : ""
  sales_order ||--o{ payment_allocation : ""
  payment ||--o{ payment_allocation : ""
  payment ||--o{ ledger_entry : ""
  sales_order ||--o{ ledger_entry : ""
  supplier ||--o{ supplier_payment : ""
  cashbox ||--o{ cash_movement : ""
  expense_fund ||--o{ expense_article : ""
  expense_article ||--o{ expense : ""
  cashbox ||--o{ expense : ""
  cashbox ||--o{ cash_income : ""
  employee ||--o{ employee_ledger : "подотчёт"

  cashbox { uuid id string name uuid cashier_id string code }
  payment_method { uuid id string name string kind "cash|transfer" }
  payment { uuid id string code date paid_at uuid client_id uuid order_id uuid payment_method_id uuid cashbox_id uuid trade_direction_id uuid collected_by "агент/экспедитор" string kind "payment|refund" numeric amount string status "unconfirmed|confirmed|rejected" uuid confirmed_by datetime confirmed_at bool client_confirmed string comment string source }
  payment_allocation { uuid payment_id uuid order_id numeric amount }
  ledger_entry { uuid id datetime at string party_type "client|supplier" uuid party_id uuid trade_direction_id numeric amount "+долг / −оплата" string doc_type uuid doc_id }
  supplier_payment { uuid id date paid_at uuid supplier_id uuid cashbox_id numeric amount string comment }
  cash_movement { uuid id datetime at uuid cashbox_id numeric amount string doc_type uuid doc_id }
  expense_fund { uuid id string name }
  expense_article { uuid id uuid fund_id string name }
  expense { uuid id date spent_at uuid article_id uuid cashbox_id numeric amount bool exclude_from_pnl string comment }
  cash_income { uuid id date at uuid cashbox_id uuid article_id numeric amount string comment }
  employee_ledger { uuid id uuid employee_id numeric amount string doc_type uuid doc_id }
```
- Баланс клиента = `Σ ledger_entry.amount` (по направлению или общий). Долг по заказам/просрочка = `order.total − Σ allocation`, срок = `payment_due` (или `ordered_at + consignment_days`).
- Оплата из поля: `unconfirmed` → не попадает ни в кассу, ни в долг. Только когда кассир подтверждает → создаются `ledger_entry` (долг ↓) и `cash_movement` (решение заказчика 13.12.2026).
- Акт сверки = выборка `ledger_entry` по контрагенту за период с начальным сальдо.
- Начальные долги при переносе = `ledger_entry` с `doc_type='opening_balance'`.

## 8. field — визиты, GPS, аудит, задачи, планы, KPI

```mermaid
erDiagram
  employee ||--o{ visit : ""
  client ||--o{ visit : ""
  visit ||--o{ photo_report : ""
  visit ||--o{ audit_result : ""
  employee ||--o{ gps_point : ""
  task ||--o{ task_photo : ""
  plan ||--o{ plan_line : ""
  kpi_set ||--o{ kpi_metric : ""
  kpi_set ||--o{ kpi_assignment : ""
  poll ||--o{ poll_question : ""

  visit { uuid id uuid employee_id uuid client_id datetime started_at datetime ended_at geography start_loc numeric distance_m bool in_zone string result "order|reject|no_order" string audio_url }
  gps_point { bigint id uuid employee_id timestamptz at geography loc numeric accuracy numeric speed int battery }
  photo_report { uuid id uuid visit_id uuid client_id uuid category_id string url string kind "before|after|general" int rating }
  audit_result { uuid id uuid visit_id string kind "sku|facing|price|poll|storecheck" uuid product_id uuid brand_id numeric value jsonb answer }
  poll { uuid id string name date valid_from date valid_to }
  poll_question { uuid poll_id string text string type jsonb options }
  task { uuid id string title uuid client_id uuid assigner_id uuid assignee_id uuid task_type_id date due_date string status string assigner_comment string assignee_comment }
  plan { uuid id int year int month uuid employee_id bool include_shelf_returns string basis "ship_date|order_date" }
  plan_line { uuid plan_id string metric "sum|qty|volume|akb|orders" uuid product_id uuid category_id numeric target }
  kpi_set { uuid id string role "agent|supervisor|expeditor" date period_from date period_to }
  kpi_metric { uuid kpi_set_id string metric numeric target numeric weight }
  kpi_assignment { uuid kpi_set_id uuid employee_id }
```
`gps_point` — партиционирование по месяцам (или TimescaleDB hypertable), хранить 6 мес.

## 9. system — синхронизация, файлы, уведомления, аудит

```mermaid
erDiagram
  sync_batch ||--o{ sync_item : ""
  file_object { uuid id string bucket string key string mime int size uuid owner_id }
  sync_batch { uuid id uuid device_id uuid employee_id datetime received_at string status }
  sync_item { uuid batch_id string entity uuid entity_id string op string status string error }
  outbox_event { bigint id string topic jsonb payload datetime created_at datetime processed_at }
  notification { uuid id uuid user_id string kind string title string body bool read }
  telegram_binding { uuid id string party_type uuid party_id bigint chat_id }
  audit_log { bigint id datetime at uuid user_id string entity uuid entity_id string action jsonb before jsonb after }
  import_job { uuid id string entity string file_url string status int ok_rows int error_rows jsonb report }
```
Мобильная синхронизация: `GET /sync/pull?since=<cursor>` (дельта справочников по `updated_at`), `POST /sync/push` (документы с клиентскими UUID; повторная отправка безопасна).

---

## Решено
- Долг уменьшается только после подтверждения оплаты кассиром.
- Баланс клиента общий (лимиты считаются по нему), `trade_direction_id` в `ledger_entry` — для разреза в отчётах и акте сверки.
