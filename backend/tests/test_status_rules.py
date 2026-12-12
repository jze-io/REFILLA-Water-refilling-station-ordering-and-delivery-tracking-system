"""
Unit tests for the status rules themselves (no database, no HTTP).
"""

import itertools

import pytest

from app.models import OrderStatus as S
from app.models import Role
from app.status_rules import is_valid_transition, next_statuses, role_can_transition

VALID = {
    (S.PLACED, S.CONFIRMED),
    (S.PLACED, S.CANCELLED),
    (S.CONFIRMED, S.OUT_FOR_DELIVERY),
    (S.CONFIRMED, S.CANCELLED),
    (S.OUT_FOR_DELIVERY, S.DELIVERED),
}

# Every possible (from, to) pair that is NOT in VALID, including staying put.
INVALID = [pair for pair in itertools.product(S, S) if pair not in VALID]


@pytest.mark.parametrize("current,new", sorted(VALID))
def test_valid_transitions_are_allowed(current, new):
    assert is_valid_transition(current, new)


@pytest.mark.parametrize("current,new", INVALID)
def test_every_other_transition_is_rejected(current, new):
    assert not is_valid_transition(current, new)


def test_cannot_skip_straight_to_delivered():
    assert not is_valid_transition(S.PLACED, S.DELIVERED)
    assert not is_valid_transition(S.CONFIRMED, S.DELIVERED)


def test_cannot_cancel_once_out_for_delivery():
    assert not is_valid_transition(S.OUT_FOR_DELIVERY, S.CANCELLED)


@pytest.mark.parametrize("final", [S.DELIVERED, S.CANCELLED])
def test_final_statuses_have_no_next_status(final):
    assert next_statuses(final) == []


def test_next_statuses_from_placed():
    assert set(next_statuses(S.PLACED)) == {S.CONFIRMED, S.CANCELLED}


@pytest.mark.parametrize(
    "role,current,new,allowed",
    [
        # Only admins confirm.
        (Role.ADMIN, S.PLACED, S.CONFIRMED, True),
        (Role.CUSTOMER, S.PLACED, S.CONFIRMED, False),
        (Role.DRIVER, S.PLACED, S.CONFIRMED, False),
        # Customers may cancel only while the order is still placed.
        (Role.CUSTOMER, S.PLACED, S.CANCELLED, True),
        (Role.CUSTOMER, S.CONFIRMED, S.CANCELLED, False),
        (Role.ADMIN, S.CONFIRMED, S.CANCELLED, True),
        (Role.DRIVER, S.PLACED, S.CANCELLED, False),
        # Drivers handle the delivery steps.
        (Role.DRIVER, S.CONFIRMED, S.OUT_FOR_DELIVERY, True),
        (Role.DRIVER, S.OUT_FOR_DELIVERY, S.DELIVERED, True),
        (Role.CUSTOMER, S.CONFIRMED, S.OUT_FOR_DELIVERY, False),
        (Role.CUSTOMER, S.OUT_FOR_DELIVERY, S.DELIVERED, False),
        # No role can make an invalid move.
        (Role.ADMIN, S.PLACED, S.DELIVERED, False),
    ],
)
def test_role_permissions(role, current, new, allowed):
    assert role_can_transition(role, current, new) is allowed
