"""
Proof-of-delivery photos, driver shifts (on duty / off duty), and the admin's
driver management.
"""

from tests.conftest import PASSWORD, auth, get_stock, photo_file, uploaded_files


def out_for_delivery(place_order, set_status, admin, driver, **kwargs):
    """Helper: a paid, confirmed order that `driver` has taken out."""
    order = place_order(**kwargs)
    assert set_status(order["id"], "confirmed", admin).status_code == 200
    assert set_status(order["id"], "out_for_delivery", driver).status_code == 200
    return order


# ---------- Proof of delivery ----------

def test_cannot_mark_delivered_without_a_photo(client, place_order, set_status, admin, driver):
    order = out_for_delivery(place_order, set_status, admin, driver)
    r = client.patch(f"/api/orders/{order['id']}/status", headers=auth(driver),
                     json={"status": "delivered"})
    assert r.status_code == 409
    assert "photo" in r.json()["detail"]


def test_delivering_with_a_photo(client, db, place_order, set_status, admin, driver):
    order = out_for_delivery(place_order, set_status, admin, driver, quantity=2)
    r = set_status(order["id"], "delivered", driver, empties_returned=2)
    assert r.status_code == 200
    data = r.json()
    assert data["status"] == "delivered"
    assert data["delivery_proof"]["uploaded_by"]["id"] == driver.id
    assert get_stock(db) == (8, 2)


def test_delivery_photo_access(client, place_order, set_status, admin, driver, other_driver,
                               customer, other_customer):
    order = out_for_delivery(place_order, set_status, admin, driver)
    set_status(order["id"], "delivered", driver)
    url = f"/api/orders/{order['id']}/delivery-proof/photo"
    for user in (admin, customer, driver):
        r = client.get(url, headers=auth(user))
        assert r.status_code == 200
        assert r.headers["content-type"] == "image/jpeg"
    for user in (other_customer, other_driver):
        assert client.get(url, headers=auth(user)).status_code == 404


def test_invalid_photo_does_not_deliver(client, place_order, set_status, admin, driver):
    order = out_for_delivery(place_order, set_status, admin, driver)
    before = len(uploaded_files())
    r = client.post(f"/api/orders/{order['id']}/deliver", headers=auth(driver),
                    files={"photo": ("x.png", b"not an image", "image/png")})
    assert r.status_code == 422
    assert client.get(f"/api/orders/{order['id']}", headers=auth(admin)).json()["status"] == "out_for_delivery"
    assert len(uploaded_files()) == before


def test_other_driver_cannot_deliver_and_photo_is_discarded(
    client, place_order, set_status, admin, driver, other_driver
):
    order = out_for_delivery(place_order, set_status, admin, driver)
    before = len(uploaded_files())
    assert set_status(order["id"], "delivered", other_driver).status_code == 403
    assert len(uploaded_files()) == before  # the rejected photo was deleted


def test_cannot_deliver_an_order_that_is_not_out(client, place_order, set_status, admin, driver):
    order = place_order()
    set_status(order["id"], "confirmed", admin)
    assert set_status(order["id"], "delivered", driver).status_code == 409


# ---------- Shifts ----------

def test_off_duty_driver_cannot_take_deliveries(client, place_order, set_status, admin,
                                                off_duty_driver):
    order = place_order()
    set_status(order["id"], "confirmed", admin)
    r = set_status(order["id"], "out_for_delivery", off_duty_driver)
    assert r.status_code == 409
    assert "Start your shift" in r.json()["detail"]

    r = client.post("/api/driver/shift/start", headers=auth(off_duty_driver))
    assert r.status_code == 200
    assert r.json()["is_on_duty"] is True
    assert set_status(order["id"], "out_for_delivery", off_duty_driver).status_code == 200


def test_shift_start_and_end(client, off_duty_driver, admin):
    d = off_duty_driver
    assert client.post("/api/driver/shift/start", headers=auth(d)).status_code == 200
    assert client.post("/api/driver/shift/start", headers=auth(d)).status_code == 409
    assert client.get("/api/auth/me", headers=auth(d)).json()["is_on_duty"] is True
    r = client.post("/api/driver/shift/end", headers=auth(d))
    assert r.status_code == 200
    assert r.json()["is_on_duty"] is False

    shifts = client.get(f"/api/admin/drivers/{d.id}/shifts", headers=auth(admin)).json()
    assert len(shifts) == 1
    assert shifts[0]["ended_at"] is not None


def test_cannot_end_shift_with_deliveries_on_the_road(client, place_order, set_status, admin,
                                                      off_duty_driver):
    d = off_duty_driver
    client.post("/api/driver/shift/start", headers=auth(d))
    order = place_order()
    set_status(order["id"], "confirmed", admin)
    set_status(order["id"], "out_for_delivery", d)
    assert client.post("/api/driver/shift/end", headers=auth(d)).status_code == 409
    set_status(order["id"], "delivered", d)
    assert client.post("/api/driver/shift/end", headers=auth(d)).status_code == 200


def test_only_drivers_have_shifts(client, customer, admin):
    for user in (customer, admin):
        assert client.post("/api/driver/shift/start", headers=auth(user)).status_code == 403


# ---------- Admin: drivers list & accounts ----------

def test_admin_drivers_list(client, place_order, set_status, admin, driver, off_duty_driver):
    delivered = out_for_delivery(place_order, set_status, admin, driver)
    set_status(delivered["id"], "delivered", driver)
    out_for_delivery(place_order, set_status, admin, driver)

    rows = {r["id"]: r for r in client.get("/api/admin/drivers", headers=auth(admin)).json()}
    assert rows[driver.id]["is_on_duty"] is True
    assert rows[driver.id]["on_the_road"] == 1
    assert rows[driver.id]["delivered_today"] == 1
    assert rows[off_duty_driver.id]["is_on_duty"] is False


def test_admin_creates_a_driver_who_can_log_in(client, admin):
    r = client.post("/api/admin/drivers", headers=auth(admin), json={
        "email": "New.Driver@example.com", "password": "drive-safe-1",
        "full_name": "Nonoy Garcia", "phone": "09181112222",
    })
    assert r.status_code == 201
    assert r.json()["is_on_duty"] is False
    r = client.post("/api/auth/login", data={"username": "new.driver@example.com",
                                             "password": "drive-safe-1"})
    assert r.status_code == 200
    assert r.json()["user"]["role"] == "driver"


def test_driver_email_must_be_unique(client, admin, driver):
    r = client.post("/api/admin/drivers", headers=auth(admin), json={
        "email": driver.email, "password": "whatever12", "full_name": "X", "phone": "09181112222",
    })
    assert r.status_code == 409


def test_deactivated_driver_is_locked_out(client, admin, driver):
    r = client.patch(f"/api/admin/drivers/{driver.id}", headers=auth(admin), json={"is_active": False})
    assert r.status_code == 200
    assert r.json()["is_active"] is False
    assert r.json()["is_on_duty"] is False  # shift ended automatically
    # Existing token stops working, and logging in again is refused.
    assert client.get("/api/auth/me", headers=auth(driver)).status_code == 401
    r = client.post("/api/auth/login", data={"username": driver.email, "password": PASSWORD})
    assert r.status_code == 403


def test_cannot_deactivate_driver_with_deliveries_on_the_road(
    client, place_order, set_status, admin, driver
):
    out_for_delivery(place_order, set_status, admin, driver)
    r = client.patch(f"/api/admin/drivers/{driver.id}", headers=auth(admin), json={"is_active": False})
    assert r.status_code == 409


def test_admin_can_end_a_forgotten_shift(client, admin, driver):
    r = client.post(f"/api/admin/drivers/{driver.id}/end-shift", headers=auth(admin))
    assert r.status_code == 200
    assert r.json()["is_on_duty"] is False


def test_only_admins_manage_drivers(client, customer, driver):
    for user in (customer, driver):
        assert client.get("/api/admin/drivers", headers=auth(user)).status_code == 403
        r = client.post("/api/admin/drivers", headers=auth(user), json={
            "email": "x@example.com", "password": "whatever12", "full_name": "X", "phone": "0918111222",
        })
        assert r.status_code == 403


def test_photo_upload_needs_login(client, place_order):
    order = place_order(paid=False)
    r = client.post(f"/api/orders/{order['id']}/deliver", files={"photo": photo_file()})
    assert r.status_code == 401


def test_driver_sees_own_shift_start(client, off_duty_driver):
    d = off_duty_driver
    assert client.get("/api/driver/shift", headers=auth(d)).json() == {
        "is_on_duty": False, "started_at": None,
    }
    client.post("/api/driver/shift/start", headers=auth(d))
    status = client.get("/api/driver/shift", headers=auth(d)).json()
    assert status["is_on_duty"] is True
    assert status["started_at"] is not None
