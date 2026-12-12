"""
Order records for the admin: search, filters, paging and CSV export.
"""

import csv
import io
from collections.abc import Iterator
from datetime import date

from sqlalchemy import String, cast, exists, func, or_, select
from sqlalchemy.orm import Session, aliased

from app.models import Order, OrderStatus, Payment, PaymentStatus, RefundStatus, User
from app.order_service import ORDER_LOAD_OPTIONS

# Values accepted by the "payment" filter.
PAYMENT_FILTERS = ("unpaid", "submitted", "verified", "rejected", "refund_needed")


def _filters(
    *,
    q: str | None,
    date_from: date | None,
    date_to: date | None,
    status: OrderStatus | None,
    payment: str | None,
) -> list:
    """Build the WHERE conditions shared by the list and the CSV export."""
    conditions = []
    if date_from is not None:
        conditions.append(Order.delivery_date >= date_from)
    if date_to is not None:
        conditions.append(Order.delivery_date <= date_to)
    if status is not None:
        conditions.append(Order.status == status)

    if payment == "refund_needed":
        conditions.append(Order.refund_status == RefundStatus.NEEDED)
    elif payment == "unpaid":
        conditions.append(~exists().where(Payment.order_id == Order.id))
    elif payment in ("submitted", "verified", "rejected"):
        # "The order's LATEST payment has this status." The inner query needs
        # its own name (alias) for the payments table, tied to the outer order.
        newer = aliased(Payment)
        latest_id = (
            select(func.max(newer.id))
            .where(newer.order_id == Order.id)
            .correlate(Order)
            .scalar_subquery()
        )
        conditions.append(
            exists().where(
                Payment.order_id == Order.id,
                Payment.id == latest_id,
                Payment.status == PaymentStatus(payment),
            )
        )

    if q:
        text = q.strip()
        term = f"%{text.lower()}%"
        matches = [
            func.lower(User.full_name).like(term),
            func.lower(User.email).like(term),
            User.phone.like(f"%{text}%"),
            func.lower(Order.delivery_address).like(term),
            exists().where(Payment.order_id == Order.id, Payment.reference_no.like(f"%{text}%")),
        ]
        if text.lstrip("#").isdigit():
            matches.append(cast(Order.id, String) == text.lstrip("#"))
        conditions.append(or_(*matches))
    return conditions


def search_orders(
    db: Session,
    *,
    q: str | None = None,
    date_from: date | None = None,
    date_to: date | None = None,
    status: OrderStatus | None = None,
    payment: str | None = None,
    limit: int = 25,
    offset: int = 0,
) -> tuple[list[Order], int]:
    """One page of orders (newest first) and the total number that match."""
    conditions = _filters(q=q, date_from=date_from, date_to=date_to, status=status, payment=payment)
    base = select(Order).join(Order.customer).where(*conditions)
    total = db.scalar(select(func.count()).select_from(base.subquery()))
    orders = db.scalars(
        base.options(*ORDER_LOAD_OPTIONS)
        .order_by(Order.created_at.desc(), Order.id.desc())
        .limit(limit)
        .offset(offset)
    )
    return list(orders), total


CSV_COLUMNS = [
    "order_id", "placed_at", "delivery_date", "time_slot", "customer", "phone", "email",
    "address", "gallons", "total_php", "status", "payment_status", "gcash_reference",
    "refund_status", "driver", "empties_returned", "confirmed_at", "delivered_at",
    "cancelled_at", "has_delivery_photo",
]


def _iso(value) -> str:
    return value.isoformat() if value else ""


def _safe(text: str) -> str:
    """Stop "CSV injection": Excel runs cells starting with = + - @ as formulas.

    Customers type their own names and addresses, so a name like
    "=HYPERLINK(...)" must be stored as plain text in the export.
    """
    return "'" + text if text[:1] in ("=", "+", "-", "@", "\t", "\r") else text


def export_csv(db: Session, **filters) -> Iterator[str]:
    """Yield a CSV file line by line (all matching orders, no paging)."""
    conditions = _filters(**filters)
    query = (
        select(Order).join(Order.customer).where(*conditions)
        .options(*ORDER_LOAD_OPTIONS)
        .order_by(Order.created_at.desc(), Order.id.desc())
    )
    buffer = io.StringIO()
    writer = csv.writer(buffer)

    def flush() -> str:
        text = buffer.getvalue()
        buffer.seek(0)
        buffer.truncate(0)
        return text

    buffer.write("﻿")  # BOM so Excel opens the file as UTF-8 (₱, ñ)
    writer.writerow(CSV_COLUMNS)
    yield flush()
    for order in db.scalars(query):
        payment = order.latest_payment
        writer.writerow([
            order.id, _iso(order.created_at), order.delivery_date.isoformat(),
            order.time_slot.label, _safe(order.customer.full_name), _safe(order.customer.phone),
            _safe(order.customer.email), _safe(order.delivery_address), order.total_quantity,
            f"{order.total_amount:.2f}", order.status.value, order.payment_status,
            payment.reference_no if payment else "", order.refund_status.value,
            order.driver.full_name if order.driver else "", order.empties_returned,
            _iso(order.confirmed_at), _iso(order.delivered_at), _iso(order.cancelled_at),
            "yes" if order.delivery_proof else "no",
        ])
        yield flush()
