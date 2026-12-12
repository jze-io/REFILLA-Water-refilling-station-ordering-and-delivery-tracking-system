"""
Drivers: shifts (on duty / off duty) and driver accounts managed by the admin.
"""

from datetime import date

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.activity import log
from app.errors import Conflict, NotFound
from app.models import DriverShift, LogAction, Order, OrderStatus, Role, User, utcnow
from app.order_service import day_bounds_utc
from app.security import hash_password


def _open_shift(db: Session, driver_id: int) -> DriverShift | None:
    return db.scalars(
        select(DriverShift)
        .where(DriverShift.driver_id == driver_id, DriverShift.ended_at.is_(None))
        .order_by(DriverShift.id.desc())
    ).first()


def _deliveries_on_the_road(db: Session, driver_id: int) -> int:
    return db.scalar(
        select(func.count(Order.id)).where(
            Order.driver_id == driver_id, Order.status == OrderStatus.OUT_FOR_DELIVERY
        )
    )


def shift_status(db: Session, driver: User) -> dict:
    """The driver's own duty status and when the current shift started."""
    shift = _open_shift(db, driver.id) if driver.is_on_duty else None
    return {"is_on_duty": driver.is_on_duty, "started_at": shift.started_at if shift else None}


def start_shift(db: Session, driver: User) -> User:
    if driver.is_on_duty:
        raise Conflict("Your shift has already started")
    driver.is_on_duty = True
    db.add(DriverShift(driver_id=driver.id))
    log(db, driver, LogAction.SHIFT_STARTED)
    db.commit()
    return driver


def end_shift(db: Session, driver: User, *, actor: User | None = None) -> User:
    """End a shift. Blocked while the driver still has orders on the road."""
    if not driver.is_on_duty:
        raise Conflict("The shift has not started")
    if _deliveries_on_the_road(db, driver.id):
        raise Conflict("Finish the deliveries on the road before ending the shift")
    driver.is_on_duty = False
    shift = _open_shift(db, driver.id)
    if shift:
        shift.ended_at = utcnow()
    log(db, actor or driver, LogAction.SHIFT_ENDED,
        note=None if actor is None or actor.id == driver.id else f"Ended for {driver.full_name}")
    db.commit()
    return driver


def get_driver(db: Session, driver_id: int) -> User:
    driver = db.get(User, driver_id)
    if driver is None or driver.role != Role.DRIVER:
        raise NotFound(f"Driver {driver_id} not found")
    return driver


def list_drivers(db: Session, day: date) -> list[dict]:
    """Every driver with today's numbers, on-duty drivers first."""
    start, end = day_bounds_utc(day)
    drivers = db.scalars(
        select(User)
        .where(User.role == Role.DRIVER)
        .order_by(User.is_active.desc(), User.is_on_duty.desc(), User.full_name)
    ).all()

    rows = []
    for driver in drivers:
        shift = _open_shift(db, driver.id)
        delivered_today = db.scalar(
            select(func.count(Order.id)).where(
                Order.driver_id == driver.id,
                Order.status == OrderStatus.DELIVERED,
                Order.delivered_at >= start,
                Order.delivered_at < end,
            )
        )
        rows.append({
            "id": driver.id,
            "full_name": driver.full_name,
            "email": driver.email,
            "phone": driver.phone,
            "is_active": driver.is_active,
            "is_on_duty": driver.is_on_duty,
            "shift_started_at": shift.started_at if shift else None,
            "on_the_road": _deliveries_on_the_road(db, driver.id),
            "delivered_today": delivered_today,
        })
    return rows


def driver_shifts(db: Session, driver_id: int, limit: int = 20) -> list[DriverShift]:
    get_driver(db, driver_id)
    return list(db.scalars(
        select(DriverShift)
        .where(DriverShift.driver_id == driver_id)
        .order_by(DriverShift.started_at.desc())
        .limit(limit)
    ))


def create_driver(
    db: Session, admin: User, *, email: str, password: str, full_name: str, phone: str
) -> User:
    email = email.lower()
    if db.scalars(select(User).where(User.email == email)).first():
        raise Conflict("An account with this email already exists")
    driver = User(
        email=email,
        password_hash=hash_password(password),
        full_name=full_name.strip(),
        phone=phone.strip(),
        role=Role.DRIVER,
    )
    db.add(driver)
    db.flush()
    log(db, admin, LogAction.DRIVER_CREATED, note=f"{driver.full_name} ({email})")
    db.commit()
    return driver


def set_driver_active(db: Session, admin: User, driver_id: int, active: bool) -> User:
    """Deactivate (can't log in, shift ended) or reactivate a driver account."""
    driver = get_driver(db, driver_id)
    if driver.is_active == active:
        return driver
    if not active:
        if _deliveries_on_the_road(db, driver.id):
            raise Conflict("This driver still has deliveries on the road")
        if driver.is_on_duty:
            driver.is_on_duty = False
            shift = _open_shift(db, driver.id)
            if shift:
                shift.ended_at = utcnow()
    driver.is_active = active
    action = LogAction.DRIVER_REACTIVATED if active else LogAction.DRIVER_DEACTIVATED
    log(db, admin, action, note=driver.full_name)
    db.commit()
    return driver
