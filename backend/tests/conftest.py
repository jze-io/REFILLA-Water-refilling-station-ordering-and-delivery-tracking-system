"""
Shared test setup (pytest loads this file automatically).

Tests use a throwaway in-memory SQLite database by default, so they need no
PostgreSQL server. To run them against PostgreSQL instead, set
TEST_DATABASE_URL (use an empty database: all tables are dropped after each test).
"""

import os

# These must be set BEFORE the app is imported, because the app reads its
# settings at import time. They are dummy values for tests only.
TEST_DB_URL = os.getenv("TEST_DATABASE_URL", "sqlite+pysqlite:///:memory:")
os.environ["DATABASE_URL"] = TEST_DB_URL
os.environ["JWT_SECRET"] = "test-only-secret-not-used-anywhere-else"
os.environ["REFILL_PRICE"] = "25.00"
os.environ["STATION_TIMEZONE"] = "Asia/Manila"

from datetime import time, timedelta  # noqa: E402

import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402
from sqlalchemy import create_engine  # noqa: E402
from sqlalchemy.orm import sessionmaker  # noqa: E402
from sqlalchemy.pool import StaticPool  # noqa: E402

from app.database import Base, get_db  # noqa: E402
from app.main import app  # noqa: E402
from app.models import REFILL_20L, Inventory, Role, TimeSlot, User  # noqa: E402
from app.order_service import station_today  # noqa: E402
from app.security import create_access_token, hash_password  # noqa: E402

if TEST_DB_URL.startswith("sqlite"):
    # StaticPool keeps ONE connection so every session sees the same in-memory DB.
    engine = create_engine(
        TEST_DB_URL, connect_args={"check_same_thread": False}, poolclass=StaticPool
    )
else:
    engine = create_engine(TEST_DB_URL)

TestingSession = sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)

# Hashing with bcrypt is deliberately slow, so do it once for all test users.
PASSWORD = "password123"
PASSWORD_HASH = hash_password(PASSWORD)


@pytest.fixture
def db():
    """A fresh, empty database for every test."""
    Base.metadata.create_all(engine)
    session = TestingSession()
    try:
        yield session
    finally:
        session.close()
        Base.metadata.drop_all(engine)


@pytest.fixture
def client(db):
    """An HTTP client for the app that uses the test database."""

    def override_get_db():
        session = TestingSession()
        try:
            yield session
        finally:
            session.close()

    app.dependency_overrides[get_db] = override_get_db
    with TestClient(app) as test_client:
        yield test_client
    app.dependency_overrides.clear()


def make_user(db, email: str, role: Role) -> User:
    user = User(
        email=email,
        password_hash=PASSWORD_HASH,
        full_name=email.split("@")[0].title(),
        phone="09171234567",
        role=role,
    )
    db.add(user)
    db.commit()
    return user


def auth(user: User) -> dict[str, str]:
    """Request headers that log in as `user`."""
    return {"Authorization": f"Bearer {create_access_token(user.id)}"}


@pytest.fixture
def customer(db):
    return make_user(db, "carla@example.com", Role.CUSTOMER)


@pytest.fixture
def other_customer(db):
    return make_user(db, "olivia@example.com", Role.CUSTOMER)


@pytest.fixture
def driver(db):
    return make_user(db, "dan@example.com", Role.DRIVER)


@pytest.fixture
def other_driver(db):
    return make_user(db, "dina@example.com", Role.DRIVER)


@pytest.fixture
def admin(db):
    return make_user(db, "ada@example.com", Role.ADMIN)


@pytest.fixture
def morning_slot(db):
    slot = TimeSlot(label="8-10 AM", start_time=time(8), end_time=time(10), max_orders=10)
    db.add(slot)
    db.commit()
    return slot


@pytest.fixture
def afternoon_slot(db):
    slot = TimeSlot(label="1-3 PM", start_time=time(13), end_time=time(15), max_orders=10)
    db.add(slot)
    db.commit()
    return slot


@pytest.fixture
def inventory(db):
    """Start every test with 10 full and 0 empty containers."""
    inv = Inventory(item_type=REFILL_20L, full_count=10, empty_count=0)
    db.add(inv)
    db.commit()
    return inv


@pytest.fixture
def today():
    return station_today()


@pytest.fixture
def tomorrow(today):
    return today + timedelta(days=1)


@pytest.fixture
def place_order(client, customer, morning_slot, inventory, today):
    """Helper: place an order through the API and return its JSON."""

    def _place(quantity=2, user=None, slot=None, delivery_date=None):
        response = client.post(
            "/api/orders",
            headers=auth(user or customer),
            json={
                "quantity": quantity,
                "delivery_address": "123 Rizal St, Quezon City",
                "delivery_date": str(delivery_date or today),
                "time_slot_id": (slot or morning_slot).id,
            },
        )
        assert response.status_code == 201, response.text
        return response.json()

    return _place


@pytest.fixture
def set_status(client):
    """Helper: PATCH an order's status and return the raw response."""

    def _set(order_id, status, user, empties_returned=0):
        return client.patch(
            f"/api/orders/{order_id}/status",
            headers=auth(user),
            json={"status": status, "empties_returned": empties_returned},
        )

    return _set


def get_stock(db) -> tuple[int, int]:
    """Read (full, empty) straight from the database."""
    db.expire_all()  # make sure we see changes the API just committed
    inv = db.query(Inventory).filter_by(item_type=REFILL_20L).one()
    return inv.full_count, inv.empty_count
