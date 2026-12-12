"""
The activity log: a permanent record of who did what, and when.

Services call `log(...)` inside the same transaction as the change they
record, so the log and the data can never disagree: if the change fails and
is rolled back, its log line disappears with it.
"""

from sqlalchemy import func, select
from sqlalchemy.orm import Session, selectinload

from app.models import ActivityLog, LogAction, User


def log(
    db: Session,
    actor: User | None,
    action: LogAction,
    *,
    order_id: int | None = None,
    from_status: str | None = None,
    to_status: str | None = None,
    note: str | None = None,
) -> None:
    """Add one line to the log. The caller commits."""
    db.add(
        ActivityLog(
            actor_id=actor.id if actor else None,
            action=action,
            order_id=order_id,
            from_status=from_status,
            to_status=to_status,
            note=note,
        )
    )


def list_activity(
    db: Session,
    *,
    action: LogAction | None = None,
    order_id: int | None = None,
    actor_id: int | None = None,
    limit: int = 50,
    offset: int = 0,
) -> tuple[list[ActivityLog], int]:
    """Newest first, with optional filters. Returns (one page, total count)."""
    filters = []
    if action is not None:
        filters.append(ActivityLog.action == action)
    if order_id is not None:
        filters.append(ActivityLog.order_id == order_id)
    if actor_id is not None:
        filters.append(ActivityLog.actor_id == actor_id)

    total = db.scalar(select(func.count(ActivityLog.id)).where(*filters))
    rows = db.scalars(
        select(ActivityLog)
        .where(*filters)
        .options(selectinload(ActivityLog.actor))
        .order_by(ActivityLog.created_at.desc(), ActivityLog.id.desc())
        .limit(limit)
        .offset(offset)
    )
    return list(rows), total
