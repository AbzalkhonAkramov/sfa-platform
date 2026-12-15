"""Каталог ролей и прав. Системный справочник (не данные клиента): синхронизируется в БД командой
`python -m app.cli sync-access`. Права ролей потом меняются на экране «Контроль доступа»."""

ROLES: dict[str, str] = {
    "admin": "Администратор",
    "manager": "Менеджер",
    "supervisor": "Супервайзер",
    "operator": "Оператор",
    "cashier": "Кассир",
    "storekeeper": "Складчик",
    "agent": "Агент",
    "expeditor": "Экспедитор",
    "merchandiser": "Мерчендайзер",
    "partner": "Партнёр",
}

# (код, название). Группа — часть кода до точки.
GROUPS: dict[str, tuple[str, list[tuple[str, str]]]] = {
    "orders": (
        "Заявки",
        [
            ("view", "Просмотр"),
            ("create", "Создание"),
            ("edit", "Редактирование"),
            ("approve", "Одобрение / отклонение"),
            ("status", "Смена статуса"),
            ("cancel_shipped", "Отмена отгруженных"),
            ("print", "Печать накладных"),
        ],
    ),
    "clients": (
        "Клиенты",
        [
            ("view", "Просмотр"),
            ("create", "Создание"),
            ("edit", "Редактирование"),
            ("confirm", "Подтверждение новых"),
            ("merge", "Объединение"),
            ("limits", "Изменение лимитов"),
        ],
    ),
    "warehouse": (
        "Склад",
        [
            ("stock", "Просмотр остатков"),
            ("purchases", "Поступления"),
            ("purchases_confirm", "Подтверждение поступлений"),
            ("transfers", "Перемещения"),
            ("adjustments", "Корректировки"),
            ("writeoffs", "Списания"),
            ("cost", "Видеть себестоимость"),
        ],
    ),
    "finance": (
        "Касса",
        [
            ("payments", "Оплаты клиентов"),
            ("payments_confirm", "Подтверждение оплат"),
            ("expenses", "Расходы"),
            ("suppliers", "Поставщики"),
            ("cashboxes", "Кассы"),
            ("pnl", "P&L и баланс"),
        ],
    ),
    "team": (
        "Команда",
        [
            ("agents", "Агенты"),
            ("app_config", "Настройки приложения агента"),
            ("kpi", "KPI и планы"),
            ("tasks", "Задачи"),
        ],
    ),
    "field": (
        "Визиты и фото",
        [
            ("visits", "Визиты"),
            ("photos", "Фотоотчёты"),
            ("photo_rating", "Оценка фотоотчётов"),
        ],
    ),
    "reports": (
        "Отчёты",
        [
            ("sales", "Отчёты по продажам"),
            ("finance", "Финансовые отчёты"),
            ("export", "Excel-экспорт"),
            ("gps", "GPS"),
        ],
    ),
    "settings": (
        "Настройки",
        [
            ("dictionaries", "Справочники"),
            ("products", "Товары и цены"),
            ("bonuses", "Бонусы и скидки"),
            ("users", "Пользователи"),
            ("access", "Контроль доступа"),
            ("closing", "Закрытие периодов"),
            ("integrations", "Интеграции"),
            ("audit", "Журнал действий"),
        ],
    ),
}

PERMISSIONS: dict[str, tuple[str | None, str]] = {}
for g, (gname, items) in GROUPS.items():
    PERMISSIONS[g] = (None, gname)
    for code, name in items:
        PERMISSIONS[f"{g}.{code}"] = (g, name)

LEAF_PERMISSIONS = [c for c, (parent, _) in PERMISSIONS.items() if parent]


def _group(*groups: str) -> list[str]:
    return [c for c in LEAF_PERMISSIONS if c.split(".")[0] in groups]


# Набор прав роли при первом создании. Администратор получает все права всегда (проверка в коде).
DEFAULT_ROLE_PERMISSIONS: dict[str, list[str]] = {
    "admin": [],
    "manager": _group("orders", "clients", "warehouse", "finance", "team", "field", "reports")
    + ["settings.dictionaries", "settings.products", "settings.bonuses"],
    "supervisor": [
        "orders.view",
        "orders.create",
        "orders.edit",
        "clients.view",
        "clients.create",
        "clients.edit",
        "team.agents",
        "team.kpi",
        "team.tasks",
        "reports.sales",
        "reports.gps",
        "field.visits",
        "field.photos",
        "field.photo_rating",
    ],
    "operator": [
        "orders.view",
        "orders.create",
        "orders.edit",
        "orders.status",
        "orders.print",
        "clients.view",
        "clients.create",
        "clients.edit",
        "warehouse.stock",
    ],
    "cashier": _group("finance") + ["orders.view", "clients.view", "reports.finance"],
    "storekeeper": _group("warehouse") + ["orders.view", "orders.print"],
    "agent": [
        "orders.view",
        "orders.create",
        "clients.view",
        "clients.create",
        "finance.payments",
        "field.visits",
        "field.photos",
    ],
    "expeditor": ["orders.view", "finance.payments"],
    "merchandiser": ["clients.view"],
    "partner": ["orders.view", "reports.sales"],
}
