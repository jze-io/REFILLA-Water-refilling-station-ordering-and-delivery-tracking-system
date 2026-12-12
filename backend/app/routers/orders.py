"""Creating, listing and updating orders."""

from datetime import date

from fastapi import APIRouter, Depends
from fastapi import status as http_status
from sqlalchemy.orm import Session

from app import order_service
from app.database import get_db
from app.deps import get_current_user, require_roles
from app.models import OrderStatus, Role, User
from app.schemas import OrderCreate, OrderOut, StatusUpdate

router = APIRouter(prefix="/api/orders", tags=["orders"])


@router.post("", response_model=OrderOut, status_code=http_status.HTTP_201_CREATED)
def create_order(
    data: OrderCreate,
    db: Session = Depends(get_db),
    user: User = Depends(require_roles(Role.CUSTOMER)),
):
    """Customer places an order. It starts as `placed`."""
    return order_service.create_order(db, user, data)


@router.get("", response_model=list[OrderOut])
def list_orders(
    delivery_date: date | None = None,
    status: OrderStatus | None = None,
    db: Session = Depends(get_db),
    user: User = Depends(require_roles(Role.CUSTOMER, Role.ADMIN)),
):
    """Customers see only their own orders; admins see everyone's.

    Optional filters: `?delivery_date=2026-12-12&status=placed`.
    Drivers use `GET /api/driver/deliveries` instead.
    """
    return order_service.list_orders(db, user, delivery_date=delivery_date, status=status)


@router.get("/{order_id}", response_model=OrderOut)
def get_order(
    order_id: int,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    order = order_service.get_order(db, order_id)
    order_service.check_can_view(order, user)
    return order


@router.patch("/{order_id}/status", response_model=OrderOut)
def update_status(
    order_id: int,
    data: StatusUpdate,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    """Move an order to its next status.

    Who may do what is enforced in `status_rules.py`; invalid moves get 409,
    moves your role may not make get 403.
    """
    return order_service.change_status(
        db, order_id, data.status, user, empties_returned=data.empties_returned
    )
