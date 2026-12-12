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
from app.config import get_settings
from app.errors import Conflict, Forbidden, InsufficientStock, InvalidTransition, NotFound
from app.models import (
    REFILL_20L,
    Inventory,
    Order,
    OrderItem,
    OrderStatus,
    Role,
    TimeSlot,
    User,
    utcnow,
)
from app.schemas import OrderCreate

S = OrderStatus

# Load these relationships together with orders so the API can return them
# without running one extra query per order.
ORDER_LOAD_OPTIONS = (
    selectinload(Order.items),
    selectinload(Order.time_slot),
    selectinload(Order.customer),
    selectinload(Order.driver),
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


def restock(db: Session, quantity: int) -> Inventory:
    """Refill empty containers at the station: empty -= quantity, full += quantity."""
    inventory = get_inventory(db, lock=True)
    if inventory.empty_count < quantity:
        raise InsufficientStock(
            f"Only {inventory.empty_count} empty containers available to refill"
        )
    inventory.empty_count -= quantity
    inventory.full_count += quantity
    db.commit()
    return inventory


def set_inventory(db: Session, full_count: int, empty_count: int) -> Inventory:
    """Overwrite the counts, e.g. after counting containers by hand."""
    inventory = get_inventory(db, lock=True)
    inventory.full_count = full_count
    inventory.empty_count = empty_count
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
    """Move an order to `new_status`, applying permission checks and stock effects.

    Stock effects:
      PLACED    -> CONFIRMED        full_count -= quantity (fails if not enough)
      CONFIRMED -> CANCELLED        full_count += quantity (give the stock back)
      OUT_FOR_DELIVERY -> DELIVERED empty_count += empties_returned
    """
    order = get_order(db, order_id, lock=True)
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

    # 3. A driver can only complete a delivery they took out themselves.
    if (
        actor.role == Role.DRIVER
        and new_status == S.DELIVERED
        and order.driver_id != actor.id
    ):
        raise Forbidden("This delivery is assigned to another driver")

    if empties_returned and new_status != S.DELIVERED:
        raise Conflict("Empty containers can only be recorded when delivering")

    # 4. Apply the change and its side effects.
    now = utcnow()
    quantity = order.total_quantity

    if new_status == S.CONFIRMED:
        inventory = get_inventory(db, lock=True)
        if inventory.full_count < quantity:
            raise InsufficientStock(
                f"Not enough full containers: need {quantity}, have {inventory.full_count}"
            )
        inventory.full_count -= quantity
        order.confirmed_at = now

    elif new_status == S.CANCELLED:
        if current == S.CONFIRMED:
            # Confirming took stock out; cancelling puts it back.
            get_inventory(db, lock=True).full_count += quantity
        order.cancelled_at = now

    elif new_status == S.OUT_FOR_DELIVERY:
        if actor.role == Role.DRIVER:
            order.driver_id = actor.id

    elif new_status == S.DELIVERED:
        get_inventory(db, lock=True).empty_count += empties_returned
        order.empties_returned = empties_returned
        order.delivered_at = now

    order.status = new_status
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

    Sales total = sum of orders DELIVERED during `day` (cash on delivery).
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

    inventory = get_inventory(db)
    return {
        "date": day,
        "orders": orders,
        "orders_by_status": by_status,
        "full_count": inventory.full_count,
        "empty_count": inventory.empty_count,
        "delivered_count": delivered_count,
        # str() first: SQLite returns a float here, PostgreSQL a Decimal.
        "sales_total": Decimal(str(sales_total)).quantize(Decimal("0.01")),
    }
