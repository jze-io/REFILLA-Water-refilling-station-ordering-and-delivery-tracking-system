"""
Admin order records (search, filters, paging, CSV) and the activity log.
"""

from tests.conftest import auth, make_user, submit_payment
from app.models import Role


def records(client, admin, **params):
    r = client.get("/api/admin/orders", headers=auth(admin), params=params)
    assert r.status_code == 200, r.text
    return r.json()


def test_records_list_and_paging(client, place_order, admin):
    ids = [place_order(paid=False)["id"] for _ in range(5)]
    page = records(client, admin, limit=2, offset=0)
    assert page["total"] == 5
    assert [o["id"] for o in page["items"]] == ids[::-1][:2]  # newest first
    page2 = records(client, admin, limit=2, offset=2)
    assert [o["id"] for o in page2["items"]] == ids[::-1][2:4]


def test_search_by_customer_name_order_number_and_reference(
    client, db, place_order, admin, customer, other_customer
):
    mine = place_order(paid=False)
    theirs = place_order(paid=False, user=other_customer)
    reference = "4455667788990"
    submit_payment(client, theirs["id"], other_customer, reference)

    assert [o["id"] for o in records(client, admin, q="olivia")["items"]] == [theirs["id"]]
    assert [o["id"] for o in records(client, admin, q=f"#{mine['id']}")["items"]] == [mine["id"]]
    assert [o["id"] for o in records(client, admin, q="44556677")["items"]] == [theirs["id"]]


def test_filter_by_payment_status(client, place_order, admin, customer):
    unpaid = place_order(paid=False)
    waiting = place_order(paid=False)
    submit_payment(client, waiting["id"], customer)
    verified = place_order()

    def ids(payment):
        return {o["id"] for o in records(client, admin, payment=payment)["items"]}

    assert ids("unpaid") == {unpaid["id"]}
    assert ids("submitted") == {waiting["id"]}
    assert ids("verified") == {verified["id"]}


def test_filter_by_status_and_date_range(client, place_order, set_status, admin, today, tomorrow):
    a = place_order(delivery_date=today)
    b = place_order(delivery_date=tomorrow)
    set_status(a["id"], "confirmed", admin)
    assert [o["id"] for o in records(client, admin, status="confirmed")["items"]] == [a["id"]]
    only_tomorrow = records(client, admin, date_from=str(tomorrow), date_to=str(tomorrow))
    assert [o["id"] for o in only_tomorrow["items"]] == [b["id"]]


def test_unknown_payment_filter_is_rejected(client, admin):
    r = client.get("/api/admin/orders", headers=auth(admin), params={"payment": "maybe"})
    assert r.status_code == 422


def test_csv_export(client, place_order, admin):
    order = place_order(quantity=3)
    r = client.get("/api/admin/orders.csv", headers=auth(admin))
    assert r.status_code == 200
    assert r.headers["content-type"].startswith("text/csv")
    assert "attachment" in r.headers["content-disposition"]
    lines = r.content.decode("utf-8-sig").strip().splitlines()
    assert lines[0].startswith("order_id,placed_at,delivery_date")
    assert lines[1].startswith(f"{order['id']},")
    assert ",75.00," in lines[1] and ",verified," in lines[1]


def test_csv_neutralises_spreadsheet_formulas(client, db, place_order, admin):
    """A customer named '=HYPERLINK(...)' must not become a formula in Excel."""
    sneaky = make_user(db, "sneaky@example.com", Role.CUSTOMER)
    sneaky.full_name = '=HYPERLINK("http://evil.example","click")'
    db.commit()
    place_order(user=sneaky, paid=False)
    text = client.get("/api/admin/orders.csv", headers=auth(admin)).content.decode("utf-8-sig")
    assert "'=HYPERLINK" in text
    assert ',"=HYPERLINK' not in text and ",=HYPERLINK" not in text


def test_records_are_admin_only(client, customer, driver):
    for user in (customer, driver):
        assert client.get("/api/admin/orders", headers=auth(user)).status_code == 403
        assert client.get("/api/admin/orders.csv", headers=auth(user)).status_code == 403
        assert client.get("/api/admin/activity", headers=auth(user)).status_code == 403


# ---------- Activity log ----------

def test_activity_log_records_an_orders_whole_life(client, place_order, set_status, admin, driver):
    order = place_order()  # placed + payment submitted + payment verified
    set_status(order["id"], "confirmed", admin)
    set_status(order["id"], "out_for_delivery", driver)
    set_status(order["id"], "delivered", driver, empties_returned=1)

    r = client.get("/api/admin/activity", headers=auth(admin), params={"order_id": order["id"]})
    entries = r.json()["items"][::-1]  # oldest first
    assert [e["action"] for e in entries] == [
        "order_placed", "payment_submitted", "payment_verified",
        "status_changed", "status_changed", "status_changed",
    ]
    assert [e["to_status"] for e in entries[3:]] == ["confirmed", "out_for_delivery", "delivered"]
    assert entries[-1]["actor"]["id"] == driver.id
    assert entries[-1]["note"] == "1 empty gallons returned"


def test_activity_log_records_staff_actions(client, db, inventory, admin, off_duty_driver):
    inventory.empty_count = 5
    db.commit()
    client.post("/api/admin/inventory/restock", headers=auth(admin), json={"quantity": 2})
    client.post("/api/driver/shift/start", headers=auth(off_duty_driver))

    actions = [e["action"] for e in client.get("/api/admin/activity", headers=auth(admin)).json()["items"]]
    assert actions[:2] == ["shift_started", "stock_restocked"]


def test_failed_actions_are_not_logged(client, place_order, set_status, admin):
    order = place_order(paid=False)
    set_status(order["id"], "confirmed", admin)  # refused: unpaid
    r = client.get("/api/admin/activity", headers=auth(admin), params={"order_id": order["id"]})
    assert [e["action"] for e in r.json()["items"]] == ["order_placed"]


def test_activity_filter_by_action(client, place_order, admin):
    place_order()
    place_order(paid=False)
    r = client.get("/api/admin/activity", headers=auth(admin), params={"action": "payment_verified"})
    assert r.json()["total"] == 1
