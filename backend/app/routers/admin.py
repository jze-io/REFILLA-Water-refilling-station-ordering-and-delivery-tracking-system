"""Admin dashboard and inventory management. Every route here is admin-only."""

from datetime import date

from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from app import order_service
from app.database import get_db
from app.deps import require_roles
from app.models import Role
from app.schemas import DashboardOut, InventoryOut, InventorySet, RestockIn

# Putting the role check on the router applies it to every route below.
router = APIRouter(
    prefix="/api/admin",
    tags=["admin"],
    dependencies=[Depends(require_roles(Role.ADMIN))],
)


@router.get("/dashboard", response_model=DashboardOut)
def dashboard(delivery_date: date | None = None, db: Session = Depends(get_db)):
    """Today's orders, stock counts and sales total (orders delivered today)."""
    return order_service.daily_dashboard(db, delivery_date or order_service.station_today())


@router.get("/inventory", response_model=InventoryOut)
def get_inventory(db: Session = Depends(get_db)):
    return order_service.get_inventory(db)


@router.put("/inventory", response_model=InventoryOut)
def set_inventory(data: InventorySet, db: Session = Depends(get_db)):
    """Overwrite the stock counts, e.g. after counting containers by hand."""
    return order_service.set_inventory(db, data.full_count, data.empty_count)


@router.post("/inventory/restock", response_model=InventoryOut)
def restock(data: RestockIn, db: Session = Depends(get_db)):
    """Record that `quantity` empty containers were refilled (empty -> full)."""
    return order_service.restock(db, data.quantity)
