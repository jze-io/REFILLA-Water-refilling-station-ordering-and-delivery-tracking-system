"""GCash payment details, receipts, and the admin's verify / reject actions."""

from fastapi import APIRouter, Depends
from fastapi.responses import FileResponse, Response
from sqlalchemy.orm import Session

from app import payment_service
from app.config import get_settings
from app.database import get_db
from app.deps import get_current_user, require_roles
from app.errors import NotFound
from app.models import Role, User
from app.schemas import OrderOut, PaymentInfoOut, RejectIn
from app.uploads import image_response

router = APIRouter(prefix="/api", tags=["payments"])


@router.get("/payment-info", response_model=PaymentInfoOut)
def payment_info(_: User = Depends(get_current_user)):
    """The station's GCash account the customer should pay into."""
    return payment_service.payment_info()


@router.get("/payment-info/qr", response_class=FileResponse)
def payment_qr(_: User = Depends(get_current_user)):
    """The station's GCash QR code image, if one is configured (GCASH_QR_PATH)."""
    path = get_settings().gcash_qr_path
    if not path:
        raise NotFound("No GCash QR code has been set up")
    return FileResponse(path)


@router.get("/payments/{payment_id}/receipt", response_class=Response)
def payment_receipt(
    payment_id: int,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    """The receipt screenshot: for admins and the customer who paid."""
    payment = payment_service.get_payment(db, payment_id)
    payment_service.check_can_view_payment(payment, user)
    return image_response(payment.receipt_path)


@router.post("/payments/{payment_id}/verify", response_model=OrderOut)
def verify_payment(
    payment_id: int,
    db: Session = Depends(get_db),
    admin: User = Depends(require_roles(Role.ADMIN)),
):
    """The money arrived in the station's GCash: the order can now be confirmed."""
    return payment_service.verify_payment(db, payment_id, admin)


@router.post("/payments/{payment_id}/reject", response_model=OrderOut)
def reject_payment(
    payment_id: int,
    data: RejectIn,
    db: Session = Depends(get_db),
    admin: User = Depends(require_roles(Role.ADMIN)),
):
    """No matching payment was found: the customer sees the reason and can pay again."""
    return payment_service.reject_payment(db, payment_id, admin, data.reason)
