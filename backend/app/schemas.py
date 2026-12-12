"""
Pydantic schemas: the shapes of JSON coming into and going out of the API.

`...In` / `...Create` classes validate request bodies (FastAPI returns a 422
error automatically if a field is missing or invalid). `...Out` classes
control exactly which fields are sent back, so e.g. password hashes never leak.
"""

from datetime import date, datetime, time
from decimal import Decimal

from pydantic import BaseModel, ConfigDict, EmailStr, Field

from app.models import LogAction, OrderStatus, PaymentStatus, RefundStatus, Role


class ORMModel(BaseModel):
    # Allows building these schemas directly from SQLAlchemy objects.
    model_config = ConfigDict(from_attributes=True)


# ---------- Users & auth ----------

class RegisterIn(BaseModel):
    email: EmailStr
    password: str = Field(min_length=8, max_length=128)
    full_name: str = Field(min_length=1, max_length=120)
    phone: str = Field(min_length=7, max_length=30)


class UserOut(ORMModel):
    id: int
    email: str
    full_name: str
    phone: str
    role: Role
    is_on_duty: bool = False


class UserBrief(ORMModel):
    """The few user details shown on an order (e.g. to the driver)."""

    id: int
    full_name: str
    phone: str


class TokenOut(BaseModel):
    access_token: str
    token_type: str = "bearer"
    user: UserOut


# ---------- Time slots ----------

class TimeSlotIn(BaseModel):
    label: str = Field(min_length=1, max_length=50)
    start_time: time
    end_time: time
    max_orders: int = Field(default=10, ge=1)


class TimeSlotOut(ORMModel):
    id: int
    label: str
    start_time: time
    end_time: time
    max_orders: int


# ---------- Orders ----------

class OrderCreate(BaseModel):
    quantity: int = Field(ge=1, le=50, description="Number of 20-liter refills")
    delivery_address: str = Field(min_length=5, max_length=500)
    delivery_date: date
    time_slot_id: int
    notes: str | None = Field(default=None, max_length=500)


class OrderItemOut(ORMModel):
    item_type: str
    quantity: int
    unit_price: Decimal
    subtotal: Decimal


class PaymentOut(ORMModel):
    id: int
    method: str
    amount: Decimal
    reference_no: str
    status: PaymentStatus
    submitted_at: datetime
    reviewed_at: datetime | None
    reject_reason: str | None
    # Fetch the receipt image from GET /api/payments/{id}/receipt


class DeliveryProofOut(ORMModel):
    id: int
    created_at: datetime
    uploaded_by: UserBrief
    # Fetch the photo from GET /api/orders/{order_id}/delivery-proof/photo


class OrderOut(ORMModel):
    id: int
    status: OrderStatus
    delivery_date: date
    delivery_address: str
    notes: str | None
    total_amount: Decimal
    total_quantity: int
    empties_returned: int
    time_slot: TimeSlotOut
    customer: UserBrief
    driver: UserBrief | None
    items: list[OrderItemOut]
    # "unpaid", or the status of the latest payment: submitted/verified/rejected
    payment_status: str
    payments: list[PaymentOut]
    refund_status: RefundStatus
    delivery_proof: DeliveryProofOut | None
    created_at: datetime
    confirmed_at: datetime | None
    delivered_at: datetime | None
    cancelled_at: datetime | None


class StatusUpdate(BaseModel):
    status: OrderStatus
    # Only used when marking an order Delivered.
    empties_returned: int = Field(default=0, ge=0, le=100)


# ---------- Inventory & admin ----------

class InventoryOut(ORMModel):
    item_type: str
    full_count: int
    empty_count: int
    updated_at: datetime


class InventorySet(BaseModel):
    """Set the counts directly, e.g. after a physical stock count."""

    full_count: int = Field(ge=0)
    empty_count: int = Field(ge=0)


class RestockIn(BaseModel):
    """Refill this many empty containers at the station (empty -> full)."""

    quantity: int = Field(ge=1)


class DashboardOut(BaseModel):
    date: date
    payments_to_verify: int
    refunds_needed: int
    orders: list[OrderOut]
    orders_by_status: dict[OrderStatus, int]
    full_count: int
    empty_count: int
    delivered_count: int
    sales_total: Decimal


# ---------- Payments ----------

class PaymentInfoOut(BaseModel):
    method: str
    gcash_number: str
    gcash_name: str
    has_qr: bool  # if true, show GET /api/payment-info/qr


class RejectIn(BaseModel):
    reason: str = Field(min_length=3, max_length=300)


# ---------- Records & activity log ----------

class OrderPage(BaseModel):
    items: list[OrderOut]
    total: int
    limit: int
    offset: int


class ActivityOut(ORMModel):
    id: int
    action: LogAction
    actor: UserBrief | None
    order_id: int | None
    from_status: str | None
    to_status: str | None
    note: str | None
    created_at: datetime


class ActivityPage(BaseModel):
    items: list[ActivityOut]
    total: int
    limit: int
    offset: int


# ---------- Drivers ----------

class DriverOut(BaseModel):
    id: int
    full_name: str
    email: str
    phone: str
    is_active: bool
    is_on_duty: bool
    shift_started_at: datetime | None
    on_the_road: int
    delivered_today: int


class DriverCreate(BaseModel):
    email: EmailStr
    password: str = Field(min_length=8, max_length=128)
    full_name: str = Field(min_length=1, max_length=120)
    phone: str = Field(min_length=7, max_length=30)


class DriverActiveIn(BaseModel):
    is_active: bool


class ShiftStatusOut(BaseModel):
    is_on_duty: bool
    started_at: datetime | None


class ShiftOut(ORMModel):
    id: int
    started_at: datetime
    ended_at: datetime | None
