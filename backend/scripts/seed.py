"""
Seed the database with starting data. Safe to run more than once: anything
that already exists is left alone.

Creates:
  - an admin and a driver account (credentials come from SEED_* values in
    .env, see .env.example; an account with no password set is skipped)
  - four default delivery time slots
  - starting stock, only if the inventory is still at 0 / 0

Run from the backend/ folder:  python -m scripts.seed
"""

from datetime import time

from pydantic_settings import BaseSettings, SettingsConfigDict
from sqlalchemy import select

from app.database import SessionLocal
from app.models import REFILL_20L, Inventory, Role, TimeSlot, User
from app.security import hash_password

DEFAULT_SLOTS = [
    ("8:00 AM - 10:00 AM", time(8), time(10)),
    ("10:00 AM - 12:00 PM", time(10), time(12)),
    ("1:00 PM - 3:00 PM", time(13), time(15)),
    ("3:00 PM - 5:00 PM", time(15), time(17)),
]


class SeedSettings(BaseSettings):
    """SEED_* values, read from env vars or .env just like the app settings."""

    model_config = SettingsConfigDict(env_file=("../.env", ".env"), extra="ignore")

    seed_admin_email: str = ""
    seed_admin_password: str = ""
    seed_driver_email: str = ""
    seed_driver_password: str = ""
    seed_full_count: int = 100
    seed_empty_count: int = 20


def ensure_user(db, role: Role, email: str, password: str, full_name: str) -> None:
    email = email.strip().lower()
    if not email or not password:
        print(f"- {role.value}: email or password not set in .env, skipped")
        return
    if db.scalars(select(User).where(User.email == email)).first():
        print(f"- {role.value} {email} already exists")
        return
    db.add(
        User(
            email=email,
            password_hash=hash_password(password),
            full_name=full_name,
            phone="09000000000",  # placeholder; change it later
            role=role,
        )
    )
    print(f"+ created {role.value} {email}")


def main() -> None:
    cfg = SeedSettings()
    with SessionLocal() as db:
        ensure_user(db, Role.ADMIN, cfg.seed_admin_email, cfg.seed_admin_password, "Station Admin")
        ensure_user(db, Role.DRIVER, cfg.seed_driver_email, cfg.seed_driver_password, "Delivery Driver")

        if db.scalars(select(TimeSlot)).first() is None:
            for label, start, end in DEFAULT_SLOTS:
                db.add(TimeSlot(label=label, start_time=start, end_time=end, max_orders=10))
            print(f"+ created {len(DEFAULT_SLOTS)} time slots")
        else:
            print("- time slots already exist")

        inventory = db.scalars(select(Inventory).where(Inventory.item_type == REFILL_20L)).first()
        if inventory is None:
            inventory = Inventory(item_type=REFILL_20L, full_count=0, empty_count=0)
            db.add(inventory)
        if inventory.full_count == 0 and inventory.empty_count == 0:
            inventory.full_count = cfg.seed_full_count
            inventory.empty_count = cfg.seed_empty_count
            print(f"+ stock set to {inventory.full_count} full / {inventory.empty_count} empty")
        else:
            print("- inventory already has stock")

        db.commit()


if __name__ == "__main__":
    main()
