"""Admin: dashboard, stock, order records, activity log and drivers. Admin-only."""

from datetime import date

from fastapi import APIRouter, Depends, Query
from fastapi.responses import StreamingResponse
from sqlalchemy.orm import Session

from app import activity, driver_service, order_service, records_service
from app.database import get_db
from app.deps import require_roles
from app.models import LogAction, OrderStatus, Role, User
from app.schemas import (
    ActivityPage,
    DashboardOut,
    DriverActiveIn,
    DriverCreate,
    DriverOut,
    InventoryOut,
    InventorySet,
    OrderPage,
    RestockIn,
    ShiftOut,
)

require_admin = require_roles(Role.ADMIN)

# Putting the role check on the router applies it to every route below.
router = APIRouter(prefix="/api/admin", tags=["admin"], dependencies=[Depends(require_admin)])

# "unpaid", "submitted", "verified", "rejected" or "refund_needed"
PaymentFilter = Query(None, pattern="^(" + "|".join(records_service.PAYMENT_FILTERS) + ")$")


# ---------- Dashboard & stock ----------

@router.get("/dashboard", response_model=DashboardOut)
def dashboard(delivery_date: date | None = None, db: Session = Depends(get_db)):
    """Today's orders, stock counts, sales total, payments waiting for review."""
    return order_service.daily_dashboard(db, delivery_date or order_service.station_today())


@router.get("/inventory", response_model=InventoryOut)
def get_inventory(db: Session = Depends(get_db)):
    return order_service.get_inventory(db)


@router.put("/inventory", response_model=InventoryOut)
def set_inventory(data: InventorySet, db: Session = Depends(get_db),
                  admin: User = Depends(require_admin)):
    """Overwrite the stock counts, e.g. after counting gallons by hand."""
    return order_service.set_inventory(db, data.full_count, data.empty_count, admin)


@router.post("/inventory/restock", response_model=InventoryOut)
def restock(data: RestockIn, db: Session = Depends(get_db),
            admin: User = Depends(require_admin)):
    """Record that `quantity` empty gallons were refilled (empty -> full)."""
    return order_service.restock(db, data.quantity, admin)


# ---------- Order records ----------

@router.get("/orders", response_model=OrderPage)
def order_records(
    q: str | None = Query(None, max_length=100, description="Name, email, phone, address, order # or GCash ref"),
    date_from: date | None = None,
    date_to: date | None = None,
    status: OrderStatus | None = None,
    payment: str | None = PaymentFilter,
    limit: int = Query(25, ge=1, le=100),
    offset: int = Query(0, ge=0),
    db: Session = Depends(get_db),
):
    """Search all orders (by delivery date range), newest first, one page at a time."""
    items, total = records_service.search_orders(
        db, q=q, date_from=date_from, date_to=date_to, status=status, payment=payment,
        limit=limit, offset=offset,
    )
    return {"items": items, "total": total, "limit": limit, "offset": offset}


@router.get("/orders.csv")
def order_records_csv(
    q: str | None = Query(None, max_length=100),
    date_from: date | None = None,
    date_to: date | None = None,
    status: OrderStatus | None = None,
    payment: str | None = PaymentFilter,
    db: Session = Depends(get_db),
):
    """The same search as /orders, downloaded as a CSV file for Excel."""
    rows = records_service.export_csv(
        db, q=q, date_from=date_from, date_to=date_to, status=status, payment=payment
    )
    filename = f"orders-{order_service.station_today().isoformat()}.csv"
    return StreamingResponse(
        rows,
        media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


# ---------- Activity log ----------

@router.get("/activity", response_model=ActivityPage)
def activity_log(
    action: LogAction | None = None,
    order_id: int | None = None,
    actor_id: int | None = None,
    limit: int = Query(50, ge=1, le=200),
    offset: int = Query(0, ge=0),
    db: Session = Depends(get_db),
):
    """Every recorded action, newest first. `?order_id=` gives one order's timeline."""
    items, total = activity.list_activity(
        db, action=action, order_id=order_id, actor_id=actor_id, limit=limit, offset=offset
    )
    return {"items": items, "total": total, "limit": limit, "offset": offset}


# ---------- Drivers ----------

@router.get("/drivers", response_model=list[DriverOut])
def list_drivers(db: Session = Depends(get_db)):
    """All drivers: on duty or not, deliveries on the road, delivered today."""
    return driver_service.list_drivers(db, order_service.station_today())


@router.post("/drivers", response_model=DriverOut, status_code=201)
def create_driver(data: DriverCreate, db: Session = Depends(get_db),
                  admin: User = Depends(require_admin)):
    """Create a driver account (drivers can't sign up themselves)."""
    driver = driver_service.create_driver(
        db, admin, email=data.email, password=data.password,
        full_name=data.full_name, phone=data.phone,
    )
    return _driver_row(db, driver.id)


@router.patch("/drivers/{driver_id}", response_model=DriverOut)
def set_driver_active(driver_id: int, data: DriverActiveIn, db: Session = Depends(get_db),
                      admin: User = Depends(require_admin)):
    """Deactivate (can no longer log in) or reactivate a driver."""
    driver_service.set_driver_active(db, admin, driver_id, data.is_active)
    return _driver_row(db, driver_id)


@router.post("/drivers/{driver_id}/end-shift", response_model=DriverOut)
def end_driver_shift(driver_id: int, db: Session = Depends(get_db),
                     admin: User = Depends(require_admin)):
    """End a shift for a driver who forgot to (e.g. phone battery died)."""
    driver_service.end_shift(db, driver_service.get_driver(db, driver_id), actor=admin)
    return _driver_row(db, driver_id)


@router.get("/drivers/{driver_id}/shifts", response_model=list[ShiftOut])
def driver_shifts(driver_id: int, db: Session = Depends(get_db)):
    """A driver's most recent shifts (newest first)."""
    return driver_service.driver_shifts(db, driver_id)


def _driver_row(db: Session, driver_id: int) -> dict:
    """One driver in the same shape as the list."""
    rows = driver_service.list_drivers(db, order_service.station_today())
    return next(row for row in rows if row["id"] == driver_id)
