"""
Status changes through the real API: correct flow, invalid moves, and
role-based access control.
"""

from tests.conftest import auth


def test_full_happy_path(client, place_order, set_status, customer, driver, admin):
    order = place_order()
    assert order["status"] == "placed"

    r = set_status(order["id"], "confirmed", admin)
    assert r.status_code == 200
    assert r.json()["confirmed_at"] is not None

    r = set_status(order["id"], "out_for_delivery", driver)
    assert r.status_code == 200
    assert r.json()["driver"]["id"] == driver.id  # the driver claimed it

    r = set_status(order["id"], "delivered", driver)
    assert r.status_code == 200
    assert r.json()["status"] == "delivered"
    assert r.json()["delivered_at"] is not None

    # The customer sees the final status in their order list.
    orders = client.get("/api/orders", headers=auth(customer)).json()
    assert orders[0]["status"] == "delivered"


def test_placed_straight_to_delivered_is_rejected(client, place_order, set_status, admin):
    order = place_order()
    r = set_status(order["id"], "delivered", admin)
    assert r.status_code == 409
    assert "Cannot change order" in r.json()["detail"]

    # The order did not change.
    r = client.get(f"/api/orders/{order['id']}", headers=auth(admin))
    assert r.json()["status"] == "placed"


def test_cannot_cancel_after_out_for_delivery(place_order, set_status, admin, driver):
    order = place_order()
    set_status(order["id"], "confirmed", admin)
    set_status(order["id"], "out_for_delivery", driver)
    assert set_status(order["id"], "cancelled", admin).status_code == 409


def test_final_statuses_cannot_change(place_order, set_status, admin, customer):
    cancelled = place_order()
    set_status(cancelled["id"], "cancelled", customer)
    assert set_status(cancelled["id"], "confirmed", admin).status_code == 409
    assert set_status(cancelled["id"], "placed", admin).status_code == 409


def test_customer_can_cancel_own_placed_order(place_order, set_status, customer):
    order = place_order()
    r = set_status(order["id"], "cancelled", customer)
    assert r.status_code == 200
    assert r.json()["cancelled_at"] is not None


def test_customer_cannot_cancel_confirmed_order(place_order, set_status, customer, admin):
    order = place_order()
    set_status(order["id"], "confirmed", admin)
    assert set_status(order["id"], "cancelled", customer).status_code == 403


def test_customer_cannot_touch_someone_elses_order(place_order, set_status, other_customer):
    order = place_order()
    # 404, not 403: customers shouldn't learn that the order exists.
    assert set_status(order["id"], "cancelled", other_customer).status_code == 404


def test_customer_and_driver_cannot_confirm(place_order, set_status, customer, driver):
    order = place_order()
    assert set_status(order["id"], "confirmed", customer).status_code == 403
    assert set_status(order["id"], "confirmed", driver).status_code == 403


def test_driver_cannot_deliver_another_drivers_order(
    place_order, set_status, admin, driver, other_driver
):
    order = place_order()
    set_status(order["id"], "confirmed", admin)
    set_status(order["id"], "out_for_delivery", driver)
    assert set_status(order["id"], "delivered", other_driver).status_code == 403
    assert set_status(order["id"], "delivered", driver).status_code == 200


def test_empties_only_recorded_on_delivery(place_order, set_status, admin):
    order = place_order()
    r = set_status(order["id"], "confirmed", admin, empties_returned=2)
    assert r.status_code == 409


def test_unknown_status_value_is_a_validation_error(place_order, set_status, admin):
    order = place_order()
    assert set_status(order["id"], "teleported", admin).status_code == 422


def test_requests_without_login_are_rejected(client, place_order):
    order = place_order()
    assert client.get("/api/orders").status_code == 401
    r = client.patch(f"/api/orders/{order['id']}/status", json={"status": "confirmed"})
    assert r.status_code == 401
