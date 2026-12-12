"""GCash payments, delivery proofs, activity log, driver shifts.

Adds:
  - payments          GCash payments reported by customers, verified by admins
  - delivery_proofs   the driver's proof-of-delivery photo
  - activity_logs     who did what, when
  - driver_shifts     driver on-duty periods
  - users.is_on_duty  current duty status of a driver
  - orders.refund_status

Revision ID: 0002
Revises: 0001
Create Date: 2026-12-12
"""
from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0002"
down_revision: str | None = "0001"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

payment_status = sa.Enum("submitted", "verified", "rejected", name="payment_status")
refund_status = sa.Enum("none", "needed", "refunded", name="refund_status")
log_action = sa.Enum(
    "order_placed", "payment_submitted", "payment_verified", "payment_rejected",
    "status_changed", "refund_marked", "shift_started", "shift_ended",
    "driver_created", "driver_deactivated", "driver_reactivated",
    "stock_restocked", "stock_corrected",
    name="log_action",
)


def upgrade() -> None:
    bind = op.get_bind()

    # New columns on existing tables. server_default fills existing rows.
    op.add_column(
        "users",
        sa.Column("is_on_duty", sa.Boolean(), nullable=False, server_default=sa.false()),
    )
    # PostgreSQL needs the enum type to exist before a column can use it.
    refund_status.create(bind, checkfirst=True)
    op.add_column(
        "orders",
        sa.Column("refund_status", refund_status, nullable=False, server_default="none"),
    )

    op.create_table(
        "payments",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("order_id", sa.Integer(),
                  sa.ForeignKey("orders.id", ondelete="CASCADE"), nullable=False),
        sa.Column("method", sa.String(20), nullable=False),
        sa.Column("amount", sa.Numeric(10, 2), nullable=False),
        sa.Column("reference_no", sa.String(20), nullable=False, unique=True),
        sa.Column("receipt_path", sa.String(255), nullable=False),
        sa.Column("status", payment_status, nullable=False),
        sa.Column("submitted_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("reviewed_by_id", sa.Integer(), sa.ForeignKey("users.id"), nullable=True),
        sa.Column("reviewed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("reject_reason", sa.Text(), nullable=True),
    )
    op.create_index("ix_payments_order_id", "payments", ["order_id"])

    op.create_table(
        "delivery_proofs",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("order_id", sa.Integer(),
                  sa.ForeignKey("orders.id", ondelete="CASCADE"), nullable=False, unique=True),
        sa.Column("photo_path", sa.String(255), nullable=False),
        sa.Column("uploaded_by_id", sa.Integer(), sa.ForeignKey("users.id"), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
    )

    op.create_table(
        "activity_logs",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("actor_id", sa.Integer(), sa.ForeignKey("users.id"), nullable=True),
        sa.Column("action", log_action, nullable=False),
        sa.Column("order_id", sa.Integer(),
                  sa.ForeignKey("orders.id", ondelete="CASCADE"), nullable=True),
        sa.Column("from_status", sa.String(30), nullable=True),
        sa.Column("to_status", sa.String(30), nullable=True),
        sa.Column("note", sa.Text(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_activity_logs_action", "activity_logs", ["action"])
    op.create_index("ix_activity_logs_order_id", "activity_logs", ["order_id"])
    op.create_index("ix_activity_logs_created_at", "activity_logs", ["created_at"])

    op.create_table(
        "driver_shifts",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("driver_id", sa.Integer(), sa.ForeignKey("users.id"), nullable=False),
        sa.Column("started_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("ended_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.create_index("ix_driver_shifts_driver_id", "driver_shifts", ["driver_id"])


def downgrade() -> None:
    bind = op.get_bind()
    op.drop_table("driver_shifts")
    op.drop_table("activity_logs")
    op.drop_table("delivery_proofs")
    op.drop_table("payments")
    # batch mode lets SQLite drop columns too (it rebuilds the table).
    with op.batch_alter_table("orders") as batch:
        batch.drop_column("refund_status")
    with op.batch_alter_table("users") as batch:
        batch.drop_column("is_on_duty")
    for enum_type in (log_action, payment_status, refund_status):
        enum_type.drop(bind, checkfirst=True)
