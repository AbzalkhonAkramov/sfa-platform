"""Деньги и долги.

Знак `ledger_entry.amount` — изменение баланса контрагента с нашей стороны: минус — он нам должен
(клиенту отгрузили), плюс — мы ему (клиент заплатил). Для поставщика: поступление товара −, оплата ему +,
то есть отрицательный баланс поставщика = наш долг. Баланс = Σ amount.

`cash_movement.amount`: + приход в кассу, − расход. Остаток кассы = Σ amount.
Отмена документа — сторно: противоположные записи, у исходных ставится `reversed_at`.
"""

import uuid
from datetime import date, datetime
from decimal import Decimal

from sqlalchemy import Boolean, CheckConstraint, Date, DateTime, ForeignKey, Index, Numeric, String, func
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import Base, Timestamps, UUIDPk

SCHEMA = "finance"
USER_FK = "identity.user.id"
EMP_FK = "org.employee.id"


class Cashbox(UUIDPk, Timestamps, Base):
    __tablename__ = "cashbox"
    __table_args__ = {"schema": SCHEMA}
    name: Mapped[str] = mapped_column(String(128), unique=True)
    code: Mapped[str | None] = mapped_column(String(32), unique=True)
    kind: Mapped[str] = mapped_column(String(16), default="cash", server_default="cash")  # cash | bank
    cashier_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey(EMP_FK, ondelete="SET NULL"))
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, server_default="true")


class LedgerEntry(UUIDPk, Base):
    __tablename__ = "ledger_entry"
    __table_args__ = (
        Index("ix_finance_ledger_party", "party_type", "party_id", "at"),
        Index("ix_finance_ledger_doc", "doc_id"),
        {"schema": SCHEMA},
    )
    at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    party_type: Mapped[str] = mapped_column(String(16))  # client | supplier
    party_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True))
    trade_direction_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("ref.trade_direction.id", ondelete="RESTRICT")
    )
    amount: Mapped[Decimal] = mapped_column(Numeric(18, 2))
    doc_type: Mapped[str] = mapped_column(
        String(32)
    )  # order | payment | opening | purchase | supplier_return | supplier_payment
    doc_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True))
    doc_number: Mapped[str | None] = mapped_column(String(32))
    comment: Mapped[str | None] = mapped_column(String(255))
    reversal: Mapped[bool] = mapped_column(Boolean, default=False, server_default="false")
    reversed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class CashMovement(UUIDPk, Base):
    __tablename__ = "cash_movement"
    __table_args__ = (
        Index("ix_finance_cash_box_at", "cashbox_id", "at"),
        Index("ix_finance_cash_doc", "doc_id"),
        {"schema": SCHEMA},
    )
    at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    cashbox_id: Mapped[uuid.UUID] = mapped_column(ForeignKey(f"{SCHEMA}.cashbox.id", ondelete="RESTRICT"))
    amount: Mapped[Decimal] = mapped_column(Numeric(18, 2))
    doc_type: Mapped[str] = mapped_column(String(32))  # payment | supplier_payment | expense | income | transfer
    doc_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True))
    doc_number: Mapped[str | None] = mapped_column(String(32))
    reversal: Mapped[bool] = mapped_column(Boolean, default=False, server_default="false")
    reversed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class _Doc(UUIDPk, Timestamps):
    """Общие поля денежных документов."""

    number: Mapped[str] = mapped_column(String(32), unique=True)
    amount: Mapped[Decimal] = mapped_column(Numeric(18, 2))
    comment: Mapped[str | None] = mapped_column(String(1000))
    status: Mapped[str] = mapped_column(String(16), default="confirmed", server_default="confirmed")
    cancelled_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    cancelled_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey(USER_FK, ondelete="SET NULL"))


class Payment(_Doc, Base):
    """Оплата клиента. Из поля (агент/экспедитор) — unconfirmed; в долг и кассу — после подтверждения кассиром."""

    __tablename__ = "payment"
    __table_args__ = (
        CheckConstraint("amount > 0", name="amount_positive"),
        Index("ix_finance_payment_client", "client_id", "paid_at"),
        {"schema": SCHEMA},
    )
    paid_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    kind: Mapped[str] = mapped_column(String(16), default="payment", server_default="payment")  # payment | refund
    client_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("crm.client.id", ondelete="RESTRICT"))
    order_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("sales.sales_order.id", ondelete="SET NULL"))
    payment_method_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("ref.payment_method.id", ondelete="RESTRICT")
    )
    trade_direction_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("ref.trade_direction.id", ondelete="RESTRICT")
    )
    cashbox_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey(f"{SCHEMA}.cashbox.id", ondelete="RESTRICT"))
    collected_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey(EMP_FK, ondelete="SET NULL"))
    agent_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey(EMP_FK, ondelete="SET NULL"))
    confirmed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    confirmed_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey(USER_FK, ondelete="SET NULL"))
    client_confirmed: Mapped[bool | None] = mapped_column(Boolean)
    source: Mapped[str] = mapped_column(String(16), default="web", server_default="web")


class SupplierPayment(_Doc, Base):
    __tablename__ = "supplier_payment"
    __table_args__ = (CheckConstraint("amount > 0", name="amount_positive"), {"schema": SCHEMA})
    paid_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    supplier_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("inventory.supplier.id", ondelete="RESTRICT"))
    cashbox_id: Mapped[uuid.UUID] = mapped_column(ForeignKey(f"{SCHEMA}.cashbox.id", ondelete="RESTRICT"))


class Expense(_Doc, Base):
    __tablename__ = "expense"
    __table_args__ = (CheckConstraint("amount > 0", name="amount_positive"), {"schema": SCHEMA})
    spent_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    article_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("ref.expense_article.id", ondelete="RESTRICT"))
    cashbox_id: Mapped[uuid.UUID] = mapped_column(ForeignKey(f"{SCHEMA}.cashbox.id", ondelete="RESTRICT"))
    exclude_from_pnl: Mapped[bool] = mapped_column(Boolean, default=False, server_default="false")


class CashIncome(_Doc, Base):
    __tablename__ = "cash_income"
    __table_args__ = (CheckConstraint("amount > 0", name="amount_positive"), {"schema": SCHEMA})
    received_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    cashbox_id: Mapped[uuid.UUID] = mapped_column(ForeignKey(f"{SCHEMA}.cashbox.id", ondelete="RESTRICT"))
    article: Mapped[str] = mapped_column(String(128))


class CashTransfer(_Doc, Base):
    __tablename__ = "cash_transfer"
    __table_args__ = (
        CheckConstraint("amount > 0", name="amount_positive"),
        CheckConstraint("from_cashbox_id <> to_cashbox_id", name="different_boxes"),
        {"schema": SCHEMA},
    )
    moved_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    from_cashbox_id: Mapped[uuid.UUID] = mapped_column(ForeignKey(f"{SCHEMA}.cashbox.id", ondelete="RESTRICT"))
    to_cashbox_id: Mapped[uuid.UUID] = mapped_column(ForeignKey(f"{SCHEMA}.cashbox.id", ondelete="RESTRICT"))


class OpeningBalance(_Doc, Base):
    """Начальное сальдо при переносе. amount со знаком (минус — долг контрагента/наш долг поставщику)."""

    __tablename__ = "opening_balance"
    __table_args__ = {"schema": SCHEMA}
    party_type: Mapped[str] = mapped_column(String(16))
    party_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True))
    trade_direction_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("ref.trade_direction.id", ondelete="RESTRICT")
    )
    as_of: Mapped[date] = mapped_column(Date)


DOC_PREFIX = {
    "payment": "PAY",
    "supplier_payment": "SP",
    "expense": "EXP",
    "cash_income": "INC",
    "cash_transfer": "TRF",
    "opening_balance": "OB",
}
