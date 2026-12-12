"""
ORM models: each class below is one database table.

The Alembic migration in `alembic/versions/` creates exactly these tables; if
you change a model, generate a new migration (see README).
"""

import enum
from datetime import date, datetime, time, timezone
from decimal import Decimal

from sqlalchemy import (
    CheckConstraint,
    Date,
    DateTime,
    Enum,
    ForeignKey,
    Integer,
    Numeric,
    String,
    Text,
    Time,
    false,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.database import Base


def utcnow() -> datetime:
    """Current time in UTC. All timestamps are stored in UTC."""
    return datetime.now(timezone.utc)


class Role(str, enum.Enum):
    CUSTOMER = "customer"
    DRIVER = "driver"
    ADMIN = "admin"


class OrderStatus(str, enum.Enum):
    PLACED = "placed"
    CONFIRMED = "confirmed"
    OUT_FOR_DELIVERY = "out_for_delivery"
    DELIVERED = "delivered"
    CANCELLED = "cancelled"


class PaymentStatus(str, enum.Enum):
    SUBMITTED = "submitted"  # customer sent the GCash reference + receipt
    VERIFIED = "verified"    # admin checked it in the station's GCash app
    REJECTED = "rejected"    # admin could not find / match the payment


class RefundStatus(str, enum.Enum):
    NONE = "none"
    NEEDED = "needed"        # a paid order was cancelled: money must go back
    REFUNDED = "refunded"


class LogAction(str, enum.Enum):
    """Everything that is written to the activity log."""

    ORDER_PLACED = "order_placed"
    PAYMENT_SUBMITTED = "payment_submitted"
    PAYMENT_VERIFIED = "payment_verified"
    PAYMENT_REJECTED = "payment_rejected"
    STATUS_CHANGED = "status_changed"
    REFUND_MARKED = "refund_marked"
    SHIFT_STARTED = "shift_started"
    SHIFT_ENDED = "shift_ended"
    DRIVER_CREATED = "driver_created"
    DRIVER_DEACTIVATED = "driver_deactivated"
    DRIVER_REACTIVATED = "driver_reactivated"
    STOCK_RESTOCKED = "stock_restocked"
    STOCK_CORRECTED = "stock_corrected"


# The only product for now. Kept as a constant so new sizes can be added later.
REFILL_20L = "refill_20l"


def _enum(enum_cls: type[enum.Enum], name: str) -> Enum:
    """Store an enum by its lowercase *value* (e.g. 'placed'), not its name."""
    return Enum(enum_cls, name=name, values_callable=lambda e: [m.value for m in e])


class User(Base):
    __tablename__ = "users"

    id: Mapped[int] = mapped_column(primary_key=True)
    email: Mapped[str] = mapped_column(String(255), unique=True, index=True)
    password_hash: Mapped[str] = mapped_column(String(255))
    full_name: Mapped[str] = mapped_column(String(120))
    phone: Mapped[str] = mapped_column(String(30))
    role: Mapped[Role] = mapped_column(_enum(Role, "user_role"), default=Role.CUSTOMER)
    is_active: Mapped[bool] = mapped_column(default=True)
    # Drivers only: True between "Start shift" and "End shift".
    is_on_duty: Mapped[bool] = mapped_column(default=False, server_default=false())
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)


class TimeSlot(Base):
    __tablename__ = "time_slots"

    id: Mapped[int] = mapped_column(primary_key=True)
    label: Mapped[str] = mapped_column(String(50))
    start_time: Mapped[time] = mapped_column(Time)
    end_time: Mapped[time] = mapped_column(Time)
    max_orders: Mapped[int] = mapped_column(Integer, default=10)
    is_active: Mapped[bool] = mapped_column(default=True)


class Order(Base):
    __tablename__ = "orders"

    id: Mapped[int] = mapped_column(primary_key=True)
    customer_id: Mapped[int] = mapped_column(ForeignKey("users.id"), index=True)
    # Empty until a driver takes the order out for delivery.
    driver_id: Mapped[int | None] = mapped_column(ForeignKey("users.id"))
    time_slot_id: Mapped[int] = mapped_column(ForeignKey("time_slots.id"))
    delivery_date: Mapped[date] = mapped_column(Date, index=True)
    delivery_address: Mapped[str] = mapped_column(Text)
    status: Mapped[OrderStatus] = mapped_column(
        _enum(OrderStatus, "order_status"), default=OrderStatus.PLACED, index=True
    )
    total_amount: Mapped[Decimal] = mapped_column(Numeric(10, 2))
    empties_returned: Mapped[int] = mapped_column(Integer, default=0)
    notes: Mapped[str | None] = mapped_column(Text)
    refund_status: Mapped[RefundStatus] = mapped_column(
        _enum(RefundStatus, "refund_status"),
        default=RefundStatus.NONE,
        server_default=RefundStatus.NONE.value,
    )

    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    confirmed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    delivered_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    cancelled_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))

    customer: Mapped[User] = relationship(foreign_keys=[customer_id])
    driver: Mapped[User | None] = relationship(foreign_keys=[driver_id])
    time_slot: Mapped[TimeSlot] = relationship()
    items: Mapped[list["OrderItem"]] = relationship(
        back_populates="order", cascade="all, delete-orphan"
    )
    # Oldest first; a customer may pay again after a rejected payment.
    payments: Mapped[list["Payment"]] = relationship(
        back_populates="order", order_by="Payment.id", cascade="all, delete-orphan"
    )
    delivery_proof: Mapped["DeliveryProof | None"] = relationship(
        back_populates="order", cascade="all, delete-orphan"
    )

    __table_args__ = (CheckConstraint("empties_returned >= 0", name="ck_orders_empties"),)

    @property
    def total_quantity(self) -> int:
        """Total number of containers in this order."""
        return sum(item.quantity for item in self.items)

    @property
    def latest_payment(self) -> "Payment | None":
        return self.payments[-1] if self.payments else None

    @property
    def payment_status(self) -> str:
        """'unpaid', or the status of the most recent payment."""
        latest = self.latest_payment
        return latest.status.value if latest else "unpaid"


class OrderItem(Base):
    __tablename__ = "order_items"

    id: Mapped[int] = mapped_column(primary_key=True)
    order_id: Mapped[int] = mapped_column(
        ForeignKey("orders.id", ondelete="CASCADE"), index=True
    )
    item_type: Mapped[str] = mapped_column(String(50), default=REFILL_20L)
    quantity: Mapped[int] = mapped_column(Integer)
    # Price at the moment of ordering, so later price changes don't alter history.
    unit_price: Mapped[Decimal] = mapped_column(Numeric(10, 2))
    subtotal: Mapped[Decimal] = mapped_column(Numeric(10, 2))

    order: Mapped[Order] = relationship(back_populates="items")

    __table_args__ = (CheckConstraint("quantity > 0", name="ck_order_items_quantity"),)


class Inventory(Base):
    __tablename__ = "inventory"

    id: Mapped[int] = mapped_column(primary_key=True)
    item_type: Mapped[str] = mapped_column(String(50), unique=True)
    full_count: Mapped[int] = mapped_column(Integer, default=0)
    empty_count: Mapped[int] = mapped_column(Integer, default=0)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, onupdate=utcnow
    )

    __table_args__ = (
        CheckConstraint("full_count >= 0", name="ck_inventory_full"),
        CheckConstraint("empty_count >= 0", name="ck_inventory_empty"),
    )


class Payment(Base):
    """A GCash payment the customer reports for an order.

    The customer pays in the GCash app, then sends the 13-digit reference
    number and a screenshot of the receipt. An admin checks it against the
    station's GCash account and verifies or rejects it.
    """

    __tablename__ = "payments"

    id: Mapped[int] = mapped_column(primary_key=True)
    order_id: Mapped[int] = mapped_column(
        ForeignKey("orders.id", ondelete="CASCADE"), index=True
    )
    method: Mapped[str] = mapped_column(String(20), default="gcash")
    amount: Mapped[Decimal] = mapped_column(Numeric(10, 2))
    # Unique: the same GCash receipt can never be used for two payments.
    reference_no: Mapped[str] = mapped_column(String(20), unique=True)
    receipt_path: Mapped[str] = mapped_column(String(255))
    status: Mapped[PaymentStatus] = mapped_column(
        _enum(PaymentStatus, "payment_status"), default=PaymentStatus.SUBMITTED
    )
    submitted_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    reviewed_by_id: Mapped[int | None] = mapped_column(ForeignKey("users.id"))
    reviewed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    reject_reason: Mapped[str | None] = mapped_column(Text)

    order: Mapped[Order] = relationship(back_populates="payments")
    reviewed_by: Mapped[User | None] = relationship()


class DeliveryProof(Base):
    """The photo a driver takes when handing over the order."""

    __tablename__ = "delivery_proofs"

    id: Mapped[int] = mapped_column(primary_key=True)
    order_id: Mapped[int] = mapped_column(
        ForeignKey("orders.id", ondelete="CASCADE"), unique=True
    )
    photo_path: Mapped[str] = mapped_column(String(255))
    uploaded_by_id: Mapped[int] = mapped_column(ForeignKey("users.id"))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)

    order: Mapped[Order] = relationship(back_populates="delivery_proof")
    uploaded_by: Mapped[User] = relationship()


class ActivityLog(Base):
    """One line in the activity log: who did what, when (and to which order)."""

    __tablename__ = "activity_logs"

    id: Mapped[int] = mapped_column(primary_key=True)
    actor_id: Mapped[int | None] = mapped_column(ForeignKey("users.id"))
    action: Mapped[LogAction] = mapped_column(_enum(LogAction, "log_action"), index=True)
    order_id: Mapped[int | None] = mapped_column(
        ForeignKey("orders.id", ondelete="CASCADE"), index=True
    )
    from_status: Mapped[str | None] = mapped_column(String(30))
    to_status: Mapped[str | None] = mapped_column(String(30))
    note: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, index=True
    )

    actor: Mapped[User | None] = relationship()


class DriverShift(Base):
    """A driver's working period, from "Start shift" to "End shift"."""

    __tablename__ = "driver_shifts"

    id: Mapped[int] = mapped_column(primary_key=True)
    driver_id: Mapped[int] = mapped_column(ForeignKey("users.id"), index=True)
    started_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    ended_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))

    driver: Mapped[User] = relationship()
