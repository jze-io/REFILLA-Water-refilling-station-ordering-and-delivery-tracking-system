"""
GCash payments: submitting, verifying, rejecting, anti-scam rules, refunds,
and the receipt image.
"""

import io

from PIL import Image

from tests.conftest import (
    auth,
    get_stock,
    next_reference,
    photo_bytes,
    photo_file,
    submit_payment,
    uploaded_files,
)


def test_payment_info_shows_station_gcash(client, customer):
    r = client.get("/api/payment-info", headers=auth(customer))
    assert r.status_code == 200
    assert r.json() == {
        "method": "gcash", "gcash_number": "09170000000", "gcash_name": "Test Station",
        "has_qr": False,
    }


def test_new_orders_start_unpaid(place_order):
    order = place_order(paid=False)
    assert order["payment_status"] == "unpaid"
    assert order["payments"] == []


def test_cannot_confirm_unpaid_order(db, place_order, set_status, admin):
    order = place_order(paid=False)
    r = set_status(order["id"], "confirmed", admin)
    assert r.status_code == 409
    assert "Verify the customer's GCash payment" in r.json()["detail"]
    assert get_stock(db) == (10, 0)  # no stock taken


def test_cannot_confirm_until_payment_is_verified(client, place_order, set_status, customer, admin):
    order = place_order(paid=False)
    submit_payment(client, order["id"], customer)
    assert set_status(order["id"], "confirmed", admin).status_code == 409


def test_submit_payment_records_amount_and_reference(client, place_order, customer):
    order = place_order(quantity=3, paid=False)
    r = submit_payment(client, order["id"], customer, reference="1234 5678 90123")
    assert r.status_code == 201
    data = r.json()
    assert data["payment_status"] == "submitted"
    payment = data["payments"][0]
    assert payment["reference_no"] == "1234567890123"   # spaces removed
    assert payment["amount"] == "75.00"                 # the order total


def test_reference_must_be_13_digits(client, place_order, customer):
    order = place_order(paid=False)
    for bad in ("123", "12345678901234", "12345abcde123"):
        r = submit_payment(client, order["id"], customer, reference=bad)
        assert r.status_code == 409
        assert "13 digits" in r.json()["detail"]


def test_same_reference_can_never_be_used_twice(client, place_order, customer, other_customer):
    first = place_order(paid=False)
    second = place_order(paid=False, user=other_customer)
    reference = next_reference()
    assert submit_payment(client, first["id"], customer, reference).status_code == 201
    r = submit_payment(client, second["id"], other_customer, reference)
    assert r.status_code == 409
    assert "already used" in r.json()["detail"]


def test_only_one_payment_waiting_at_a_time(client, place_order, customer):
    order = place_order(paid=False)
    assert submit_payment(client, order["id"], customer).status_code == 201
    assert submit_payment(client, order["id"], customer).status_code == 409


def test_rejected_payment_can_be_resubmitted(client, place_order, set_status, customer, admin):
    order = place_order(paid=False)
    payment_id = submit_payment(client, order["id"], customer).json()["payments"][0]["id"]

    r = client.post(f"/api/payments/{payment_id}/reject", headers=auth(admin),
                    json={"reason": "No matching payment in GCash"})
    assert r.status_code == 200
    assert r.json()["payment_status"] == "rejected"
    assert r.json()["payments"][0]["reject_reason"] == "No matching payment in GCash"

    r = submit_payment(client, order["id"], customer)
    assert r.status_code == 201
    new_id = r.json()["payments"][-1]["id"]
    client.post(f"/api/payments/{new_id}/verify", headers=auth(admin))
    assert set_status(order["id"], "confirmed", admin).status_code == 200


def test_payment_review_can_only_happen_once(client, place_order, customer, admin):
    order = place_order(paid=False)
    payment_id = submit_payment(client, order["id"], customer).json()["payments"][0]["id"]
    assert client.post(f"/api/payments/{payment_id}/verify", headers=auth(admin)).status_code == 200
    assert client.post(f"/api/payments/{payment_id}/verify", headers=auth(admin)).status_code == 409
    r = client.post(f"/api/payments/{payment_id}/reject", headers=auth(admin), json={"reason": "oops"})
    assert r.status_code == 409


def test_only_admins_review_payments(client, place_order, customer, driver):
    order = place_order(paid=False)
    payment_id = submit_payment(client, order["id"], customer).json()["payments"][0]["id"]
    for user in (customer, driver):
        assert client.post(f"/api/payments/{payment_id}/verify", headers=auth(user)).status_code == 403


def test_customer_cannot_pay_someone_elses_order(client, place_order, other_customer):
    order = place_order(paid=False)
    assert submit_payment(client, order["id"], other_customer).status_code == 404


def test_cannot_pay_a_cancelled_order(client, place_order, set_status, customer):
    order = place_order(paid=False)
    set_status(order["id"], "cancelled", customer)
    assert submit_payment(client, order["id"], customer).status_code == 409


def test_receipt_must_be_a_real_image(client, place_order, customer):
    order = place_order(paid=False)
    before = len(uploaded_files())
    r = client.post(
        f"/api/orders/{order['id']}/payments", headers=auth(customer),
        data={"reference_no": next_reference()},
        files={"receipt": ("receipt.png", b"<script>alert(1)</script>", "image/png")},
    )
    assert r.status_code == 422
    assert "not a photo" in r.json()["detail"]
    assert len(uploaded_files()) == before  # nothing stored


def test_failed_payment_leaves_no_file_behind(client, place_order, customer):
    order = place_order(paid=False)
    before = len(uploaded_files())
    assert submit_payment(client, order["id"], customer, reference="123").status_code == 409
    assert len(uploaded_files()) == before


def test_receipt_visible_to_owner_and_admin_only(client, place_order, customer, other_customer,
                                                 driver, admin):
    order = place_order(paid=False)
    payment_id = submit_payment(client, order["id"], customer).json()["payments"][0]["id"]
    url = f"/api/payments/{payment_id}/receipt"

    for user in (customer, admin):
        r = client.get(url, headers=auth(user))
        assert r.status_code == 200
        assert r.headers["content-type"] == "image/jpeg"
    for user in (other_customer, driver):
        assert client.get(url, headers=auth(user)).status_code == 404


def test_uploaded_photos_lose_their_hidden_metadata(client, place_order, customer):
    """Phones store GPS location in photos; it must not be kept."""
    exif = Image.Exif()
    exif[0x010F] = "PhoneMaker"          # camera make
    exif[0x8825] = {2: (14.0, 35.0, 0.0)}  # GPS latitude
    order = place_order(paid=False)
    r = client.post(
        f"/api/orders/{order['id']}/payments", headers=auth(customer),
        data={"reference_no": next_reference()},
        files={"receipt": photo_file("r.jpg", photo_bytes("JPEG", exif=exif.tobytes()))},
    )
    payment_id = r.json()["payments"][0]["id"]
    image_bytes = client.get(f"/api/payments/{payment_id}/receipt", headers=auth(customer)).content
    assert len(Image.open(io.BytesIO(image_bytes)).getexif()) == 0


def test_large_photos_are_resized(client, place_order, customer):
    order = place_order(paid=False)
    r = client.post(
        f"/api/orders/{order['id']}/payments", headers=auth(customer),
        data={"reference_no": next_reference()},
        files={"receipt": photo_file("big.png", photo_bytes(size=(3000, 2000)))},
    )
    payment_id = r.json()["payments"][0]["id"]
    image_bytes = client.get(f"/api/payments/{payment_id}/receipt", headers=auth(customer)).content
    assert max(Image.open(io.BytesIO(image_bytes)).size) == 1600


# ---------- Refunds ----------

def test_cancelling_a_paid_order_needs_a_refund(client, place_order, set_status, customer, admin):
    order = place_order()  # paid and verified
    r = set_status(order["id"], "cancelled", customer)
    assert r.json()["refund_status"] == "needed"

    dashboard = client.get("/api/admin/dashboard", headers=auth(admin)).json()
    assert dashboard["refunds_needed"] == 1

    r = client.post(f"/api/orders/{order['id']}/refund", headers=auth(admin))
    assert r.status_code == 200
    assert r.json()["refund_status"] == "refunded"
    assert client.post(f"/api/orders/{order['id']}/refund", headers=auth(admin)).status_code == 409


def test_cancelling_an_unpaid_order_needs_no_refund(place_order, set_status, customer):
    order = place_order(paid=False)
    assert set_status(order["id"], "cancelled", customer).json()["refund_status"] == "none"


def test_rejecting_a_payment_on_a_cancelled_order_clears_the_refund(
    client, place_order, set_status, customer, admin
):
    order = place_order(paid=False)
    payment_id = submit_payment(client, order["id"], customer).json()["payments"][0]["id"]
    assert set_status(order["id"], "cancelled", customer).json()["refund_status"] == "needed"
    r = client.post(f"/api/payments/{payment_id}/reject", headers=auth(admin),
                    json={"reason": "Not received"})
    assert r.json()["refund_status"] == "none"


def test_dashboard_counts_payments_to_verify(client, place_order, customer, admin):
    order = place_order(paid=False)
    submit_payment(client, order["id"], customer)
    place_order()  # this one is verified already
    data = client.get("/api/admin/dashboard", headers=auth(admin)).json()
    assert data["payments_to_verify"] == 1


def test_payments_to_verify_ignores_cancelled_orders(client, place_order, set_status, customer, admin):
    order = place_order(paid=False)
    submit_payment(client, order["id"], customer)
    set_status(order["id"], "cancelled", customer)
    data = client.get("/api/admin/dashboard", headers=auth(admin)).json()
    assert data["payments_to_verify"] == 0
    assert data["refunds_needed"] == 1
