"""Плоские справочники. Каждый — отдельная таблица в схеме `ref` с общими полями
(code, name, sort, is_active) и дополнительными атрибутами в `extra` (проверяются схемой ниже)."""

from dataclasses import dataclass, field
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field


class NoExtra(BaseModel):
    model_config = ConfigDict(extra="forbid")


class PriceTypeExtra(NoExtra):
    kind: Literal["purchase", "sale"] = "sale"
    manual: bool = False
    description: str | None = Field(None, max_length=500)


class PaymentMethodExtra(NoExtra):
    kind: Literal["cash", "transfer", "deferred"] = "cash"
    title: str | None = Field(None, max_length=32, description="Короткое название в приложении")


class TagExtra(NoExtra):
    scope: Literal["client", "order"] = "client"
    color: str = Field("#3b4fd9", pattern=r"^#[0-9a-fA-F]{6}$")


class PhotoCategoryExtra(NoExtra):
    required: bool = False


class ExpenseArticleExtra(NoExtra):
    fund: str | None = Field(None, max_length=128)


class PrinterExtra(NoExtra):
    width: Literal["58 мм", "80 мм", "A4"] | None = None


class TaraExtra(NoExtra):
    price: int | None = Field(None, ge=0, description="Залоговая стоимость, сум")


@dataclass(frozen=True)
class Kind:
    table: str
    title: str
    tree: bool = False
    extra: type[BaseModel] = NoExtra
    # право на изменение; чтение — любому вошедшему
    perm: str = "settings.dictionaries"
    tags: list[str] = field(default_factory=list)


KINDS: dict[str, Kind] = {
    k.table: k
    for k in [
        Kind("trade_direction", "Направления торговли"),
        Kind("territory", "Территории", tree=True),
        Kind("client_category", "Категории клиентов"),
        Kind("client_type", "Типы клиентов"),
        Kind("channel", "Каналы сбыта"),
        Kind("client_class", "Классы клиентов"),
        Kind("unit", "Единицы измерения"),
        Kind("product_category", "Категории товаров", tree=True, perm="settings.products"),
        Kind("brand", "Бренды", perm="settings.products"),
        Kind("product_group", "Группы товаров", perm="settings.products"),
        Kind("manufacturer", "Производители", perm="settings.products"),
        Kind("box_type", "Типы коробок", perm="settings.products"),
        Kind("price_type", "Типы цен", extra=PriceTypeExtra, perm="settings.products"),
        Kind("payment_method", "Способы оплаты", extra=PaymentMethodExtra),
        Kind("reject_reason", "Причины отказа"),
        Kind("return_reason", "Причины возврата"),
        Kind("photo_category", "Категории фотоотчёта", extra=PhotoCategoryExtra),
        Kind("inventory_type", "Типы оборудования"),
        Kind("inventory_group", "Группы оборудования"),
        Kind("order_comment", "Примечания к заказу"),
        Kind("task_type", "Типы задач"),
        Kind("tara_type", "Тара", extra=TaraExtra),
        Kind("printer", "Принтеры", extra=PrinterExtra),
        Kind("tag", "Теги", extra=TagExtra),
        Kind("expense_fund", "Фонды расходов", perm="finance.expenses"),
        Kind("expense_article", "Статьи расходов", extra=ExpenseArticleExtra, perm="finance.expenses"),
    ]
}
