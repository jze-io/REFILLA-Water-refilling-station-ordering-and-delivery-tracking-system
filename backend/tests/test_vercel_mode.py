"""
Settings and storage used when Refilla runs on Vercel.

Vercel Blob itself isn't contacted in tests: the three small functions in
app/uploads.py that talk to it are replaced by an in-memory fake.
"""

import pytest

from app import uploads
from app.config import Settings, get_settings
from tests.conftest import auth, next_reference, photo_file, uploaded_files


@pytest.mark.parametrize("given", [
    "postgres://u:p@host.neon.tech/db?sslmode=require",
    "postgresql://u:p@host.neon.tech/db?sslmode=require",
])
def test_hosted_database_urls_get_the_psycopg_driver(given):
    settings = Settings(database_url=given, jwt_secret="x")
    assert settings.database_url == "postgresql+psycopg://u:p@host.neon.tech/db?sslmode=require"


def test_sqlite_and_explicit_urls_are_left_alone():
    for url in ("sqlite:///water.db", "postgresql+psycopg://u:p@localhost/db"):
        assert Settings(database_url=url, jwt_secret="x").database_url == url


def test_blob_storage_is_used_automatically_when_a_store_is_connected():
    base = {"database_url": "sqlite://", "jwt_secret": "x", "storage_backend": "auto"}
    assert Settings(**base).use_blob_storage is False
    assert Settings(**base, blob_store_id="store_abc").use_blob_storage is True
    assert Settings(**base, blob_read_write_token="vercel_blob_rw_x").use_blob_storage is True


@pytest.fixture
def fake_blob(monkeypatch):
    """Switch the app to Blob storage, backed by a dict instead of Vercel."""
    store: dict[str, bytes] = {}

    async def put(key, data):
        store[key] = data

    def get(key):
        if key not in store:
            raise uploads.NotFound("Photo not found")
        return store[key]

    monkeypatch.setattr(uploads, "_blob_put", put)
    monkeypatch.setattr(uploads, "_blob_get", get)
    monkeypatch.setattr(uploads, "_blob_delete", lambda key: store.pop(key, None))
    monkeypatch.setattr(get_settings(), "storage_backend", "vercel_blob")
    return store


def test_receipts_go_to_blob_storage_not_the_disk(client, place_order, customer, admin, fake_blob):
    order = place_order(paid=False)
    before = len(uploaded_files())
    r = client.post(
        f"/api/orders/{order['id']}/payments", headers=auth(customer),
        data={"reference_no": next_reference()}, files={"receipt": photo_file()},
    )
    assert r.status_code == 201
    assert len(fake_blob) == 1 and next(iter(fake_blob)).startswith("receipts/")
    assert len(uploaded_files()) == before  # nothing written to local disk

    payment_id = r.json()["payments"][0]["id"]
    photo = client.get(f"/api/payments/{payment_id}/receipt", headers=auth(admin))
    assert photo.status_code == 200
    assert photo.headers["content-type"] == "image/jpeg"
    assert photo.content == next(iter(fake_blob.values()))


def test_failed_request_removes_the_blob_again(client, place_order, customer, fake_blob):
    order = place_order(paid=False)
    r = client.post(
        f"/api/orders/{order['id']}/payments", headers=auth(customer),
        data={"reference_no": "123"}, files={"receipt": photo_file()},  # bad reference
    )
    assert r.status_code == 409
    assert fake_blob == {}


def test_delivery_photo_round_trip_through_blob(client, place_order, set_status, admin, driver,
                                                customer, fake_blob):
    order = place_order()
    set_status(order["id"], "confirmed", admin)
    set_status(order["id"], "out_for_delivery", driver)
    assert set_status(order["id"], "delivered", driver).status_code == 200
    assert any(key.startswith("deliveries/") for key in fake_blob)
    r = client.get(f"/api/orders/{order['id']}/delivery-proof/photo", headers=auth(customer))
    assert r.status_code == 200


def test_upload_limit_stays_under_vercels_request_cap():
    base = {"database_url": "sqlite://", "jwt_secret": "x", "max_upload_mb": 8}
    assert Settings(**base).upload_limit_mb == 8
    assert Settings(**base, vercel="1").upload_limit_mb == 4
