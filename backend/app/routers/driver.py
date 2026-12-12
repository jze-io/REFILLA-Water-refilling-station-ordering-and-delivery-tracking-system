"""The driver's delivery list and shifts."""

from datetime import date

from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from app import driver_service, order_service
from app.database import get_db
from app.deps import require_roles
from app.models import Role, User
from app.schemas import OrderOut, ShiftStatusOut, UserOut

router = APIRouter(prefix="/api/driver", tags=["driver"])


@router.get("/deliveries", response_model=list[OrderOut])
def deliveries(
    delivery_date: date | None = None,
    db: Session = Depends(get_db),
    _: User = Depends(require_roles(Role.DRIVER, Role.ADMIN)),
):
    """Today's deliveries (or `?delivery_date=`), sorted by time slot."""
    return order_service.driver_deliveries(db, delivery_date or order_service.station_today())


@router.get("/shift", response_model=ShiftStatusOut)
def shift_status(
    db: Session = Depends(get_db),
    driver: User = Depends(require_roles(Role.DRIVER)),
):
    """Am I on duty, and since when?"""
    return driver_service.shift_status(db, driver)


@router.post("/shift/start", response_model=UserOut)
def start_shift(
    db: Session = Depends(get_db),
    driver: User = Depends(require_roles(Role.DRIVER)),
):
    """Go on duty. Only on-duty drivers can take orders out for delivery."""
    return driver_service.start_shift(db, driver)


@router.post("/shift/end", response_model=UserOut)
def end_shift(
    db: Session = Depends(get_db),
    driver: User = Depends(require_roles(Role.DRIVER)),
):
    """Go off duty (only when no deliveries are still on the road)."""
    return driver_service.end_shift(db, driver)
