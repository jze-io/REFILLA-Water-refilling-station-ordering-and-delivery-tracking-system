"""Delivery time slots (e.g. 8:00 AM - 10:00 AM)."""

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.database import get_db
from app.deps import get_current_user, require_roles
from app.models import Role, TimeSlot, User
from app.schemas import TimeSlotIn, TimeSlotOut

router = APIRouter(prefix="/api/time-slots", tags=["time slots"])


@router.get("", response_model=list[TimeSlotOut])
def list_time_slots(db: Session = Depends(get_db), _: User = Depends(get_current_user)):
    """Active slots, earliest first. Any logged-in user may read them."""
    query = select(TimeSlot).where(TimeSlot.is_active).order_by(TimeSlot.start_time)
    return db.scalars(query).all()


@router.post("", response_model=TimeSlotOut, status_code=status.HTTP_201_CREATED)
def create_time_slot(
    data: TimeSlotIn,
    db: Session = Depends(get_db),
    _: User = Depends(require_roles(Role.ADMIN)),
):
    if data.end_time <= data.start_time:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "end_time must be after start_time")
    slot = TimeSlot(**data.model_dump())
    db.add(slot)
    db.commit()
    return slot
