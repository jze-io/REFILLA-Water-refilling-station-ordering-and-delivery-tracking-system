"""
Shared test setup (pytest loads this file automatically).

Tests use a throwaway in-memory SQLite database by default, so they need no
PostgreSQL server. To run them against PostgreSQL instead, set
TEST_DATABASE_URL (use an empty database: all tables are dropped after each test).
"""

import io
import itertools
import os
import tempfile

# These must be set BEFORE the app is imported, because the app reads its
# settings at import time. They are dummy values for tests only.
TEST_DB_URL = os.getenv("TEST_DATABASE_URL", "sqlite+pysqlite:///:memory:")
os.environ["DATABASE_URL"] = TEST_DB_URL
os.environ["JWT_SECRET"] = "test-only-secret-not-used-anywhere-else"
os.environ["REFILL_PRICE"] = "25.00"
os.environ["STATION_TIMEZONE"] = "Asia/Manila"
# Uploaded test photos go to a throwaway folder, never the real uploads/.
UPLOAD_DIR = tempfile.mkdtemp(prefix="water-test-uploads-")
os.environ["UPLOAD_DIR"] = UPLOAD_DIR
os.environ["STORAGE_BACKEND"] = "local"  # tests for Vercel Blob use a fake
os.environ["GCASH_NUMBER"] = "09170000000"
os.environ["GCASH_NAME"] = "Test Station"

from datetime import time, timedelta  # noqa: E402

import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402
from PIL import Image  # noqa: E402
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


def make_user(db, email: str, role: Role, on_duty: bool = False) -> User:
    user = User(
        email=email,
        password_hash=PASSWORD_HASH,
        full_name=email.split("@")[0].title(),
        phone="09171234567",
        role=role,
        is_on_duty=on_duty,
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
    """A driver who has already started their shift (on duty)."""
    return make_user(db, "dan@example.com", Role.DRIVER, on_duty=True)


@pytest.fixture
def other_driver(db):
    return make_user(db, "dina@example.com", Role.DRIVER, on_duty=True)


@pytest.fixture
def off_duty_driver(db):
    return make_user(db, "omar@example.com", Role.DRIVER, on_duty=False)


# ---------- Photos for upload tests ----------

def photo_bytes(fmt: str = "PNG", size=(40, 30), exif: bytes | None = None) -> bytes:
    """A small real image, as the bytes of a file."""
    buffer = io.BytesIO()
    image = Image.new("RGB", size, (30, 140, 200))
    if exif is not None:
        image.save(buffer, fmt, exif=exif)
    else:
        image.save(buffer, fmt)
    return buffer.getvalue()


def photo_file(name: str = "photo.png", data: bytes | None = None):
    """The `files=` value for TestClient uploads."""
    return (name, data if data is not None else photo_bytes(), "image/png")


def uploaded_files() -> list[str]:
    """All files currently stored in the test upload folder."""
    return [
        os.path.join(root, f) for root, _, files in os.walk(UPLOAD_DIR) for f in files
    ]


# Every GCash reference must be unique, so tests take the next one from here.
_references = itertools.count(1000000000000)


def next_reference() -> str:
    return str(next(_references))


def submit_payment(client, order_id: int, user: User, reference: str | None = None):
    """POST a GCash payment for an order and return the raw response."""
    return client.post(
        f"/api/orders/{order_id}/payments",
        headers=auth(user),
        data={"reference_no": reference or next_reference()},
        files={"receipt": photo_file("receipt.png")},
    )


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
def place_order(client, customer, admin, morning_slot, inventory, today):
    """Helper: place an order through the API and return its JSON.

    By default the order is also PAID: the customer submits a GCash payment
    and the admin verifies it, because confirming needs a verified payment.
    Use paid=False to get an unpaid order.
    """

    def _place(quantity=2, user=None, slot=None, delivery_date=None, paid=True):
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
        order = response.json()
        if paid:
            r = submit_payment(client, order["id"], user or customer)
            assert r.status_code == 201, r.text
            payment_id = r.json()["payments"][-1]["id"]
            r = client.post(f"/api/payments/{payment_id}/verify", headers=auth(admin))
            assert r.status_code == 200, r.text
        return order

    return _place


@pytest.fixture
def set_status(client):
    """Helper: change an order's status and return the raw response.

    "delivered" goes through the real delivery endpoint with a photo, because
    an order can't be delivered without proof.
    """

    def _set(order_id, status, user, empties_returned=0):
        if status == "delivered":
            return client.post(
                f"/api/orders/{order_id}/deliver",
                headers=auth(user),
                data={"empties_returned": str(empties_returned)},
                files={"photo": photo_file("delivery.png")},
            )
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
