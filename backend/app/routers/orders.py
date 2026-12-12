"""Creating, listing and updating orders."""

from datetime import date

from fastapi import APIRouter, Depends, File, Form, UploadFile
from fastapi import status as http_status
from fastapi.responses import Response
from sqlalchemy.orm import Session

from app import order_service, payment_service
from app.database import get_db
from app.deps import get_current_user, require_roles
from app.errors import NotFound
from app.models import OrderStatus, Role, User
from app.schemas import OrderCreate, OrderOut, StatusUpdate
from app.uploads import image_response, save_image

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


@router.post("/{order_id}/payments", response_model=OrderOut, status_code=http_status.HTTP_201_CREATED)
async def submit_payment(
    order_id: int,
    reference_no: str = Form(..., description="13-digit GCash reference number"),
    receipt: UploadFile = File(..., description="Screenshot of the GCash receipt"),
    db: Session = Depends(get_db),
    user: User = Depends(require_roles(Role.CUSTOMER)),
):
    """Customer reports their GCash payment (sent as a multipart form)."""
    receipt_path = await save_image(receipt, "receipts")
    return payment_service.submit_payment(db, order_id, user, reference_no, receipt_path)


@router.post("/{order_id}/deliver", response_model=OrderOut)
async def deliver(
    order_id: int,
    photo: UploadFile = File(..., description="Proof-of-delivery photo"),
    empties_returned: int = Form(0, ge=0, le=100),
    db: Session = Depends(get_db),
    user: User = Depends(require_roles(Role.DRIVER, Role.ADMIN)),
):
    """Mark an order delivered WITH its proof photo (multipart form)."""
    photo_path = await save_image(photo, "deliveries")
    return order_service.deliver_with_proof(db, order_id, user, photo_path, empties_returned)


@router.get("/{order_id}/delivery-proof/photo", response_class=Response)
def delivery_photo(
    order_id: int,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    """The delivery photo: for admins, the order's customer, and its driver."""
    order = order_service.get_order(db, order_id)
    order_service.check_can_view(order, user)
    proof = order.delivery_proof
    if proof is None or (user.role == Role.DRIVER and order.driver_id != user.id):
        raise NotFound("No delivery photo for this order")
    return image_response(proof.photo_path)


@router.post("/{order_id}/refund", response_model=OrderOut)
def mark_refunded(
    order_id: int,
    db: Session = Depends(get_db),
    user: User = Depends(require_roles(Role.ADMIN)),
):
    """Admin records that the GCash money of a cancelled order was sent back."""
    return order_service.mark_refunded(db, order_id, user)
