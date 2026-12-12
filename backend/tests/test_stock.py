"""
Stock (inventory) changes caused by order status changes and restocking.

The `inventory` fixture starts every test with 10 full / 0 empty containers.
"""

from decimal import Decimal

from tests.conftest import auth, get_stock


def test_placing_an_order_does_not_change_stock(db, place_order):
    place_order(quantity=3)
    assert get_stock(db) == (10, 0)


def test_confirming_decreases_full_stock(db, place_order, set_status, admin):
    order = place_order(quantity=3)
    assert set_status(order["id"], "confirmed", admin).status_code == 200
    assert get_stock(db) == (7, 0)


def test_confirming_fails_when_not_enough_stock(client, db, place_order, set_status, admin):
    order = place_order(quantity=11)  # only 10 full in stock
    r = set_status(order["id"], "confirmed", admin)
    assert r.status_code == 409
    assert "Not enough full containers" in r.json()["detail"]
    # Nothing changed: stock is intact and the order is still placed.
    assert get_stock(db) == (10, 0)
    assert client.get(f"/api/orders/{order['id']}", headers=auth(admin)).json()["status"] == "placed"


def test_confirming_exactly_all_stock_is_allowed(db, place_order, set_status, admin):
    order = place_order(quantity=10)
    assert set_status(order["id"], "confirmed", admin).status_code == 200
    assert get_stock(db) == (0, 0)


def test_second_confirm_cannot_oversell(db, place_order, set_status, admin):
    first = place_order(quantity=6)
    second = place_order(quantity=6)
    assert set_status(first["id"], "confirmed", admin).status_code == 200
    assert set_status(second["id"], "confirmed", admin).status_code == 409
    assert get_stock(db) == (4, 0)


def test_cancelling_a_confirmed_order_returns_stock(db, place_order, set_status, admin):
    order = place_order(quantity=4)
    set_status(order["id"], "confirmed", admin)
    assert get_stock(db) == (6, 0)
    assert set_status(order["id"], "cancelled", admin).status_code == 200
    assert get_stock(db) == (10, 0)


def test_cancelling_a_placed_order_leaves_stock_alone(db, place_order, set_status, customer):
    order = place_order(quantity=4)
    set_status(order["id"], "cancelled", customer)
    assert get_stock(db) == (10, 0)


def test_out_for_delivery_does_not_change_stock(db, place_order, set_status, admin, driver):
    order = place_order(quantity=2)
    set_status(order["id"], "confirmed", admin)
    set_status(order["id"], "out_for_delivery", driver)
    assert get_stock(db) == (8, 0)


def test_returned_empties_increase_empty_stock(db, place_order, set_status, admin, driver):
    order = place_order(quantity=2)
    set_status(order["id"], "confirmed", admin)
    set_status(order["id"], "out_for_delivery", driver)
    r = set_status(order["id"], "delivered", driver, empties_returned=3)
    assert r.status_code == 200
    assert r.json()["empties_returned"] == 3
    assert get_stock(db) == (8, 3)


def test_failed_status_change_does_not_change_stock(db, place_order, set_status, admin):
    order = place_order(quantity=2)
    set_status(order["id"], "delivered", admin, empties_returned=5)  # invalid move
    assert get_stock(db) == (10, 0)


def test_restock_moves_empty_to_full(client, db, inventory, admin):
    inventory.empty_count = 5
    db.commit()
    r = client.post("/api/admin/inventory/restock", headers=auth(admin), json={"quantity": 3})
    assert r.status_code == 200
    assert get_stock(db) == (13, 2)


def test_cannot_restock_more_than_empty_stock(client, db, inventory, admin):
    r = client.post("/api/admin/inventory/restock", headers=auth(admin), json={"quantity": 1})
    assert r.status_code == 409
    assert get_stock(db) == (10, 0)


def test_dashboard_counts_stock_and_todays_sales(
    client, place_order, set_status, admin, driver, today, tomorrow
):
    delivered = place_order(quantity=2)  # 2 x 25.00 = 50.00
    set_status(delivered["id"], "confirmed", admin)
    set_status(delivered["id"], "out_for_delivery", driver)
    set_status(delivered["id"], "delivered", driver, empties_returned=2)

    confirmed_only = place_order(quantity=1)  # confirmed but not delivered: no sale yet
    set_status(confirmed_only["id"], "confirmed", admin)

    place_order(quantity=5, delivery_date=tomorrow)  # another day: not in today's list

    r = client.get("/api/admin/dashboard", headers=auth(admin))
    assert r.status_code == 200
    data = r.json()
    assert data["date"] == str(today)
    assert len(data["orders"]) == 2
    assert data["orders_by_status"]["delivered"] == 1
    assert data["orders_by_status"]["confirmed"] == 1
    assert data["delivered_count"] == 1
    assert Decimal(data["sales_total"]) == Decimal("50.00")
    assert (data["full_count"], data["empty_count"]) == (7, 2)


def test_only_admins_see_dashboard_and_inventory(client, customer, driver, inventory):
    for user in (customer, driver):
        assert client.get("/api/admin/dashboard", headers=auth(user)).status_code == 403
        assert client.get("/api/admin/inventory", headers=auth(user)).status_code == 403
