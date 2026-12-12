"""
Registering, logging in, placing orders, listing them, and the driver list.
"""

from datetime import timedelta
from decimal import Decimal

from tests.conftest import PASSWORD, auth


def test_register_then_login(client, db):
    r = client.post(
        "/api/auth/register",
        json={
            "email": "New.User@Example.com",
            "password": "s3cure-pass",
            "full_name": "New User",
            "phone": "09181234567",
        },
    )
    assert r.status_code == 201
    assert r.json()["role"] == "customer"  # public sign-up is always a customer
    assert "password" not in r.text

    r = client.post(
        "/api/auth/login", data={"username": "new.user@example.com", "password": "s3cure-pass"}
    )
    assert r.status_code == 200
    token = r.json()["access_token"]
    me = client.get("/api/auth/me", headers={"Authorization": f"Bearer {token}"})
    assert me.json()["email"] == "new.user@example.com"


def test_register_rejects_duplicate_email(client, customer):
    r = client.post(
        "/api/auth/register",
        json={"email": customer.email, "password": "whatever1", "full_name": "X", "phone": "0917000000"},
    )
    assert r.status_code == 409


def test_login_with_wrong_password_fails(client, customer):
    r = client.post("/api/auth/login", data={"username": customer.email, "password": "nope"})
    assert r.status_code == 401
    r = client.post("/api/auth/login", data={"username": customer.email, "password": PASSWORD})
    assert r.status_code == 200


def test_order_total_uses_unit_price(place_order):
    order = place_order(quantity=3)
    assert order["status"] == "placed"
    assert order["total_quantity"] == 3
    assert Decimal(order["total_amount"]) == Decimal("75.00")
    assert order["items"][0]["item_type"] == "refill_20l"


def test_order_in_the_past_is_rejected(client, customer, morning_slot, inventory, today):
    r = client.post(
        "/api/orders",
        headers=auth(customer),
        json={
            "quantity": 1,
            "delivery_address": "123 Rizal St",
            "delivery_date": str(today - timedelta(days=1)),
            "time_slot_id": morning_slot.id,
        },
    )
    assert r.status_code == 409


def test_invalid_quantity_is_rejected(client, customer, morning_slot, today):
    for quantity in (0, -1, 51):
        r = client.post(
            "/api/orders",
            headers=auth(customer),
            json={
                "quantity": quantity,
                "delivery_address": "123 Rizal St",
                "delivery_date": str(today),
                "time_slot_id": morning_slot.id,
            },
        )
        assert r.status_code == 422


def test_full_time_slot_rejects_new_orders(client, db, place_order, customer, morning_slot, today):
    morning_slot.max_orders = 1
    db.commit()
    place_order()
    r = client.post(
        "/api/orders",
        headers=auth(customer),
        json={
            "quantity": 1,
            "delivery_address": "123 Rizal St",
            "delivery_date": str(today),
            "time_slot_id": morning_slot.id,
        },
    )
    assert r.status_code == 409
    assert "full" in r.json()["detail"]


def test_only_customers_can_place_orders(client, driver, admin, morning_slot, today):
    body = {
        "quantity": 1,
        "delivery_address": "123 Rizal St",
        "delivery_date": str(today),
        "time_slot_id": morning_slot.id,
    }
    for user in (driver, admin):
        assert client.post("/api/orders", headers=auth(user), json=body).status_code == 403


def test_customers_only_see_their_own_orders(client, place_order, customer, other_customer, admin):
    mine = place_order()
    theirs = place_order(user=other_customer)

    my_list = client.get("/api/orders", headers=auth(customer)).json()
    assert [o["id"] for o in my_list] == [mine["id"]]

    r = client.get(f"/api/orders/{theirs['id']}", headers=auth(customer))
    assert r.status_code == 404

    all_orders = client.get("/api/orders", headers=auth(admin)).json()
    assert {o["id"] for o in all_orders} == {mine["id"], theirs["id"]}


def test_admin_can_filter_orders_by_status(client, place_order, set_status, admin):
    first = place_order()
    place_order()
    set_status(first["id"], "confirmed", admin)
    r = client.get("/api/orders", params={"status": "confirmed"}, headers=auth(admin))
    assert [o["id"] for o in r.json()] == [first["id"]]


def test_driver_list_is_sorted_by_time_slot(
    client, place_order, set_status, admin, driver, morning_slot, afternoon_slot, tomorrow
):
    afternoon = place_order(slot=afternoon_slot)
    morning = place_order(slot=morning_slot)
    not_confirmed = place_order(slot=morning_slot)       # still placed: hidden
    other_day = place_order(slot=morning_slot, delivery_date=tomorrow)

    for order in (afternoon, morning, other_day):
        set_status(order["id"], "confirmed", admin)

    r = client.get("/api/driver/deliveries", headers=auth(driver))
    assert r.status_code == 200
    ids = [o["id"] for o in r.json()]
    assert ids == [morning["id"], afternoon["id"]]
    assert not_confirmed["id"] not in ids


def test_customers_cannot_see_driver_list(client, customer):
    assert client.get("/api/driver/deliveries", headers=auth(customer)).status_code == 403


def test_list_time_slots(client, customer, morning_slot, afternoon_slot):
    r = client.get("/api/time-slots", headers=auth(customer))
    assert [s["label"] for s in r.json()] == ["8-10 AM", "1-3 PM"]
