"""
GCash payments, verified by hand.

The flow:
  1. Customer places an order (status PLACED, payment "unpaid").
  2. Customer pays the exact amount in the GCash app, then submits the
     13-digit reference number and a screenshot of the receipt.
  3. An admin compares it with the station's GCash transaction history and
     VERIFIES it (the order can now be confirmed) or REJECTS it with a reason
     (the customer can submit again).

Anti-scam rules:
  - A reference number can only ever be used once (unique in the database).
  - Only one payment per order can be waiting for review or verified.
  - An order cannot be confirmed (and so never leaves the station) until its
    payment is verified.
"""

import re

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.activity import log
from app.config import get_settings
from app.errors import Conflict, Forbidden, NotFound
from app.models import (
    LogAction,
    Order,
    OrderStatus,
    Payment,
    PaymentStatus,
    RefundStatus,
    Role,
    User,
    utcnow,
)
from app.order_service import check_can_view, get_order
from app.uploads import delete_file

# GCash reference numbers are 13 digits; people often type them with spaces.
REFERENCE_PATTERN = re.compile(r"^\d{13}$")


def clean_reference(raw: str) -> str:
    """'1234 567 890123' -> '1234567890123', or raise if it isn't 13 digits."""
    reference = re.sub(r"[\s-]", "", raw or "")
    if not REFERENCE_PATTERN.match(reference):
        raise Conflict("The GCash reference number must be exactly 13 digits")
    return reference


def payment_info() -> dict:
    """What the customer needs to pay: the station's GCash account."""
    settings = get_settings()
    return {
        "method": "gcash",
        "gcash_number": settings.gcash_number,
        "gcash_name": settings.gcash_name,
        "has_qr": bool(settings.gcash_qr_path),
    }


def submit_payment(
    db: Session, order_id: int, customer: User, reference_raw: str, receipt_path: str
) -> Order:
    """Record the customer's GCash payment for their own order.

    `receipt_path` is an already-saved upload; it is deleted again if the
    payment can't be recorded.
    """
    try:
        reference = clean_reference(reference_raw)
        order = get_order(db, order_id, lock=True)
        check_can_view(order, customer)
        if order.customer_id != customer.id:
            raise Forbidden("You can only pay for your own orders")
        if order.status != OrderStatus.PLACED:
            raise Conflict("Only orders that are still waiting can be paid")
        if order.payment_status in (PaymentStatus.SUBMITTED.value, PaymentStatus.VERIFIED.value):
            raise Conflict("A payment for this order is already being checked or was verified")
        if db.scalars(select(Payment).where(Payment.reference_no == reference)).first():
            raise Conflict("This GCash reference number was already used")

        order.payments.append(
            Payment(
                method="gcash",
                amount=order.total_amount,
                reference_no=reference,
                receipt_path=receipt_path,
                status=PaymentStatus.SUBMITTED,
            )
        )
        log(db, customer, LogAction.PAYMENT_SUBMITTED, order_id=order.id,
            note=f"GCash ref {reference}")
        db.commit()
    except IntegrityError:
        # Two requests with the same reference at the same moment.
        db.rollback()
        delete_file(receipt_path)
        raise Conflict("This GCash reference number was already used") from None
    except Exception:
        db.rollback()
        delete_file(receipt_path)
        raise
    return get_order(db, order.id)


def get_payment(db: Session, payment_id: int, *, lock: bool = False) -> Payment:
    query = select(Payment).where(Payment.id == payment_id)
    if lock:
        query = query.with_for_update()
    payment = db.scalars(query).first()
    if payment is None:
        raise NotFound(f"Payment {payment_id} not found")
    return payment


def check_can_view_payment(payment: Payment, user: User) -> None:
    """Admins see every payment; customers only their own."""
    if user.role == Role.ADMIN:
        return
    if user.role == Role.CUSTOMER and payment.order.customer_id == user.id:
        return
    raise NotFound(f"Payment {payment.id} not found")


def verify_payment(db: Session, payment_id: int, admin: User) -> Order:
    payment = get_payment(db, payment_id, lock=True)
    if payment.status != PaymentStatus.SUBMITTED:
        raise Conflict(f"This payment was already {payment.status.value}")
    payment.status = PaymentStatus.VERIFIED
    payment.reviewed_by_id = admin.id
    payment.reviewed_at = utcnow()
    log(db, admin, LogAction.PAYMENT_VERIFIED, order_id=payment.order_id,
        note=f"GCash ref {payment.reference_no}, PHP {payment.amount}")
    db.commit()
    return get_order(db, payment.order_id)


def reject_payment(db: Session, payment_id: int, admin: User, reason: str) -> Order:
    payment = get_payment(db, payment_id, lock=True)
    if payment.status != PaymentStatus.SUBMITTED:
        raise Conflict(f"This payment was already {payment.status.value}")
    payment.status = PaymentStatus.REJECTED
    payment.reviewed_by_id = admin.id
    payment.reviewed_at = utcnow()
    payment.reject_reason = reason.strip()

    # If the order was cancelled while this payment waited for review, a
    # rejected (= never received) payment means there is nothing to refund.
    order = payment.order
    if order.status == OrderStatus.CANCELLED and order.refund_status == RefundStatus.NEEDED:
        order.refund_status = RefundStatus.NONE

    log(db, admin, LogAction.PAYMENT_REJECTED, order_id=payment.order_id,
        note=f"GCash ref {payment.reference_no}: {payment.reject_reason}")
    db.commit()
    return get_order(db, payment.order_id)
