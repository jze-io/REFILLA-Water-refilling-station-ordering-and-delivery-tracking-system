"""
Order and inventory business logic.

Routers (the HTTP layer) stay thin and call these functions. Each function
that changes data does all of its work in ONE transaction: either everything
is saved (commit) or, if an error is raised, nothing is.
"""

from datetime import date, datetime, time, timedelta, timezone
from decimal import Decimal
from zoneinfo import ZoneInfo

from sqlalchemy import func, select
from sqlalchemy.orm import Session, selectinload

from app import status_rules
from app.activity import log
from app.config import get_settings
from app.errors import Conflict, Forbidden, InsufficientStock, InvalidTransition, NotFound
from app.models import (
    REFILL_20L,
    DeliveryProof,
    Inventory,
    LogAction,
    Order,
    OrderItem,
    OrderStatus,
    Payment,
    PaymentStatus,
    RefundStatus,
    Role,
    TimeSlot,
    User,
    utcnow,
)
from app.uploads import delete_file
from app.schemas import OrderCreate

S = OrderStatus

# Load these relationships together with orders so the API can return them
# without running one extra query per order.
ORDER_LOAD_OPTIONS = (
    selectinload(Order.items),
    selectinload(Order.time_slot),
    selectinload(Order.customer),
    selectinload(Order.driver),
    selectinload(Order.payments),
    selectinload(Order.delivery_proof).selectinload(DeliveryProof.uploaded_by),
)


# ---------- Date helpers ----------

def station_today() -> date:
    """Today's date in the station's timezone (not the server's)."""
    return datetime.now(ZoneInfo(get_settings().station_timezone)).date()


def day_bounds_utc(day: date) -> tuple[datetime, datetime]:
    """Start and end of `day` (station time), converted to UTC for queries."""
    tz = ZoneInfo(get_settings().station_timezone)
    start = datetime.combine(day, time.min, tzinfo=tz).astimezone(timezone.utc)
    return start, start + timedelta(days=1)


# ---------- Inventory ----------

def get_inventory(db: Session, *, lock: bool = False) -> Inventory:
    """Return the inventory row for 20L containers.

    With lock=True the row is locked (SELECT ... FOR UPDATE) until the
    transaction ends, so two requests can't both take the same stock.
    """
    query = select(Inventory).where(Inventory.item_type == REFILL_20L)
    if lock:
        query = query.with_for_update()
    inventory = db.scalars(query).first()
    if inventory is None:
        raise NotFound("Inventory has not been set up; run the seed script")
    return inventory


def restock(db: Session, quantity: int, actor: User) -> Inventory:
    """Refill empty gallons at the station: empty -= quantity, full += quantity."""
    inventory = get_inventory(db, lock=True)
    if inventory.empty_count < quantity:
        raise InsufficientStock(
            f"Only {inventory.empty_count} empty gallons available to refill"
        )
    inventory.empty_count -= quantity
    inventory.full_count += quantity
    log(db, actor, LogAction.STOCK_RESTOCKED, note=f"Refilled {quantity} gallons")
    db.commit()
    return inventory


def set_inventory(db: Session, full_count: int, empty_count: int, actor: User) -> Inventory:
    """Overwrite the counts, e.g. after counting gallons by hand."""
    inventory = get_inventory(db, lock=True)
    note = (
        f"Full {inventory.full_count} -> {full_count}, "
        f"empty {inventory.empty_count} -> {empty_count}"
    )
    inventory.full_count = full_count
    inventory.empty_count = empty_count
    log(db, actor, LogAction.STOCK_CORRECTED, note=note)
    db.commit()
    return inventory


# ---------- Orders ----------

def get_order(db: Session, order_id: int, *, lock: bool = False) -> Order:
    query = (
        select(Order)
        .where(Order.id == order_id)
        .options(*ORDER_LOAD_OPTIONS)
        # Refresh objects already in the session, so e.g. `order.driver` is
        # up to date right after `driver_id` changed.
        .execution_options(populate_existing=True)
    )
    if lock:
        # `of=Order` locks only the order row, not the joined tables.
        query = query.with_for_update(of=Order)
    order = db.scalars(query).first()
    if order is None:
        raise NotFound(f"Order {order_id} not found")
    return order


def create_order(db: Session, customer: User, data: OrderCreate) -> Order:
    """Place a new order (status PLACED). Stock is NOT touched until confirmed."""
    if data.delivery_date < station_today():
        raise Conflict("Delivery date cannot be in the past")

    # Lock the slot row so two customers can't both take its last place.
    slot = db.scalars(
        select(TimeSlot).where(TimeSlot.id == data.time_slot_id).with_for_update()
    ).first()
    if slot is None or not slot.is_active:
        raise NotFound("Time slot not found")

    booked = db.scalar(
        select(func.count(Order.id)).where(
            Order.time_slot_id == slot.id,
            Order.delivery_date == data.delivery_date,
            Order.status != S.CANCELLED,
        )
    )
    if booked >= slot.max_orders:
        raise Conflict(f"The {slot.label} slot is full on {data.delivery_date}")

    unit_price = get_settings().refill_price
    subtotal = unit_price * data.quantity
    order = Order(
        customer_id=customer.id,
        time_slot_id=slot.id,
        delivery_date=data.delivery_date,
        delivery_address=data.delivery_address.strip(),
        notes=data.notes,
        status=S.PLACED,
        total_amount=subtotal,
        items=[
            OrderItem(
                item_type=REFILL_20L,
                quantity=data.quantity,
                unit_price=unit_price,
                subtotal=subtotal,
            )
        ],
    )
    db.add(order)
    db.flush()  # assigns order.id so the log line can point to it
    log(db, customer, LogAction.ORDER_PLACED, order_id=order.id, to_status=S.PLACED.value)
    db.commit()
    return get_order(db, order.id)


def check_can_view(order: Order, user: User) -> None:
    """Customers may only see their own orders; staff may see any."""
    if user.role == Role.CUSTOMER and order.customer_id != user.id:
        # 404 instead of 403 so customers can't probe which order ids exist.
        raise NotFound(f"Order {order.id} not found")


def change_status(
    db: Session,
    order_id: int,
    new_status: OrderStatus,
    actor: User,
    empties_returned: int = 0,
) -> Order:
    """Move an order to `new_status` (see `_apply_status_change` for the rules)."""
    order = get_order(db, order_id, lock=True)
    _apply_status_change(db, order, new_status, actor, empties_returned)
    db.commit()
    return get_order(db, order.id)


def _apply_status_change(
    db: Session,
    order: Order,
    new_status: OrderStatus,
    actor: User,
    empties_returned: int = 0,
) -> None:
    """Check every rule for the move, then apply it and its side effects.

    Does not commit, so callers can combine it with other changes in one
    transaction (e.g. saving the delivery photo).

    Rules on top of status_rules.py:
      CONFIRMED         needs a VERIFIED GCash payment
      OUT_FOR_DELIVERY  a driver must be on duty
      DELIVERED         needs a proof-of-delivery photo; only the driver who
                        took it out (or an admin) may complete it
    Stock effects:
      PLACED    -> CONFIRMED        full_count -= quantity (fails if not enough)
      CONFIRMED -> CANCELLED        full_count += quantity (give the stock back)
      OUT_FOR_DELIVERY -> DELIVERED empty_count += empties_returned
    Refunds:
      cancelling after the customer paid (payment sent or verified) marks the
      order "refund needed".
    """
    check_can_view(order, actor)
    current = order.status

    # 1. Is the move itself allowed?
    if not status_rules.is_valid_transition(current, new_status):
        allowed = ", ".join(s.value for s in status_rules.next_statuses(current)) or "none"
        raise InvalidTransition(
            f"Cannot change order from '{current.value}' to '{new_status.value}'. "
            f"Allowed next: {allowed}"
        )

    # 2. May this user's role make it?
    if not status_rules.role_can_transition(actor.role, current, new_status):
        raise Forbidden(
            f"A {actor.role.value} cannot change an order from "
            f"'{current.value}' to '{new_status.value}'"
        )

    # 3. Extra rules for specific moves.
    if new_status == S.CONFIRMED and order.payment_status != PaymentStatus.VERIFIED.value:
        raise Conflict("Verify the customer's GCash payment before confirming the order")

    if new_status == S.OUT_FOR_DELIVERY and actor.role == Role.DRIVER and not actor.is_on_duty:
        raise Conflict("Start your shift before taking out deliveries")

    if new_status == S.DELIVERED:
        if actor.role == Role.DRIVER and order.driver_id != actor.id:
            raise Forbidden("This delivery is assigned to another driver")
        if order.delivery_proof is None:
            raise Conflict("Take a proof-of-delivery photo before marking it delivered")

    if empties_returned and new_status != S.DELIVERED:
        raise Conflict("Empty gallons can only be recorded when delivering")

    # 4. Apply the change and its side effects.
    now = utcnow()
    quantity = order.total_quantity

    if new_status == S.CONFIRMED:
        inventory = get_inventory(db, lock=True)
        if inventory.full_count < quantity:
            raise InsufficientStock(
                f"Not enough full gallons: need {quantity}, have {inventory.full_count}"
            )
        inventory.full_count -= quantity
        order.confirmed_at = now

    elif new_status == S.CANCELLED:
        if current == S.CONFIRMED:
            # Confirming took stock out; cancelling puts it back.
            get_inventory(db, lock=True).full_count += quantity
        if order.payment_status in (PaymentStatus.SUBMITTED.value, PaymentStatus.VERIFIED.value):
            order.refund_status = RefundStatus.NEEDED
        order.cancelled_at = now

    elif new_status == S.OUT_FOR_DELIVERY:
        if actor.role == Role.DRIVER:
            order.driver_id = actor.id

    elif new_status == S.DELIVERED:
        get_inventory(db, lock=True).empty_count += empties_returned
        order.empties_returned = empties_returned
        order.delivered_at = now

    order.status = new_status
    note = f"{empties_returned} empty gallons returned" if new_status == S.DELIVERED else None
    if order.refund_status == RefundStatus.NEEDED and new_status == S.CANCELLED:
        note = "Paid order cancelled: refund needed"
    log(
        db, actor, LogAction.STATUS_CHANGED, order_id=order.id,
        from_status=current.value, to_status=new_status.value, note=note,
    )


def deliver_with_proof(
    db: Session, order_id: int, actor: User, photo_path: str, empties_returned: int
) -> Order:
    """Save the proof-of-delivery photo and mark the order delivered, together.

    `photo_path` is an already-saved upload. If anything fails, the photo file
    is deleted again so no orphan files are left behind.
    """
    try:
        order = get_order(db, order_id, lock=True)
        check_can_view(order, actor)
        if order.delivery_proof is not None:
            raise Conflict("This order already has a delivery photo")
        order.delivery_proof = DeliveryProof(photo_path=photo_path, uploaded_by_id=actor.id)
        _apply_status_change(db, order, S.DELIVERED, actor, empties_returned)
        db.commit()
    except Exception:
        db.rollback()
        delete_file(photo_path)
        raise
    return get_order(db, order.id)


def mark_refunded(db: Session, order_id: int, actor: User) -> Order:
    """Admin confirms the money of a cancelled, paid order was sent back."""
    order = get_order(db, order_id, lock=True)
    if order.refund_status != RefundStatus.NEEDED:
        raise Conflict("This order does not need a refund")
    order.refund_status = RefundStatus.REFUNDED
    log(db, actor, LogAction.REFUND_MARKED, order_id=order.id, note="Refund sent")
    db.commit()
    return get_order(db, order.id)


def list_orders(
    db: Session,
    user: User,
    *,
    delivery_date: date | None = None,
    status: OrderStatus | None = None,
) -> list[Order]:
    """Customers get their own orders; admins get all. Newest first."""
    query = select(Order).options(*ORDER_LOAD_OPTIONS).order_by(Order.created_at.desc())
    if user.role == Role.CUSTOMER:
        query = query.where(Order.customer_id == user.id)
    if delivery_date is not None:
        query = query.where(Order.delivery_date == delivery_date)
    if status is not None:
        query = query.where(Order.status == status)
    return list(db.scalars(query))


def driver_deliveries(db: Session, day: date) -> list[Order]:
    """Orders a driver works on for `day`, sorted by time slot.

    Includes confirmed (ready to go), out for delivery and delivered orders,
    so the driver can see what is left and what is done.
    """
    query = (
        select(Order)
        .join(Order.time_slot)
        .where(
            Order.delivery_date == day,
            Order.status.in_([S.CONFIRMED, S.OUT_FOR_DELIVERY, S.DELIVERED]),
        )
        .options(*ORDER_LOAD_OPTIONS)
        .order_by(TimeSlot.start_time, Order.id)
    )
    return list(db.scalars(query))


def daily_dashboard(db: Session, day: date) -> dict:
    """Numbers for the admin dashboard.

    Sales total = sum of orders DELIVERED during `day` (paid by GCash before
    delivery; counted as a sale once it is delivered).
    """
    orders = list(
        db.scalars(
            select(Order)
            .join(Order.time_slot)
            .where(Order.delivery_date == day)
            .options(*ORDER_LOAD_OPTIONS)
            .order_by(TimeSlot.start_time, Order.id)
        )
    )
    by_status = {s: 0 for s in OrderStatus}
    for order in orders:
        by_status[order.status] += 1

    start, end = day_bounds_utc(day)
    delivered_count, sales_total = db.execute(
        select(func.count(Order.id), func.coalesce(func.sum(Order.total_amount), 0)).where(
            Order.status == S.DELIVERED,
            Order.delivered_at >= start,
            Order.delivered_at < end,
        )
    ).one()

    # Payments waiting for review on orders that are still open. (On a
    # cancelled order, a waiting payment is handled as a refund instead.)
    payments_to_verify = db.scalar(
        select(func.count(Payment.id))
        .join(Payment.order)
        .where(Payment.status == PaymentStatus.SUBMITTED, Order.status == S.PLACED)
    )
    refunds_needed = db.scalar(
        select(func.count(Order.id)).where(Order.refund_status == RefundStatus.NEEDED)
    )

    inventory = get_inventory(db)
    return {
        "payments_to_verify": payments_to_verify,
        "refunds_needed": refunds_needed,
        "date": day,
        "orders": orders,
        "orders_by_status": by_status,
        "full_count": inventory.full_count,
        "empty_count": inventory.empty_count,
        "delivered_count": delivered_count,
        # str() first: SQLite returns a float here, PostgreSQL a Decimal.
        "sales_total": Decimal(str(sales_total)).quantize(Decimal("0.01")),
    }
