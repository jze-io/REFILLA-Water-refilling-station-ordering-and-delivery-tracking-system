"""The driver's delivery list."""

from datetime import date

from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from app import order_service
from app.database import get_db
from app.deps import require_roles
from app.models import Role, User
from app.schemas import OrderOut

router = APIRouter(prefix="/api/driver", tags=["driver"])


@router.get("/deliveries", response_model=list[OrderOut])
def deliveries(
    delivery_date: date | None = None,
    db: Session = Depends(get_db),
    _: User = Depends(require_roles(Role.DRIVER, Role.ADMIN)),
):
    """Today's deliveries (or `?delivery_date=`), sorted by time slot."""
    return order_service.driver_deliveries(db, delivery_date or order_service.station_today())
