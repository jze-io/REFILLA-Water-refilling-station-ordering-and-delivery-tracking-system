"""
The order status rules, in one place.

This module has no database code on purpose: it only answers two questions,
which makes it easy to read and easy to test.

1. Is moving from status A to status B allowed at all?
2. Which roles may make that move?

    PLACED ──► CONFIRMED ──► OUT_FOR_DELIVERY ──► DELIVERED
       │           │
       └───────────┴──► CANCELLED        (DELIVERED and CANCELLED are final)
"""

from app.models import OrderStatus as S
from app.models import Role

# Every allowed move, mapped to the roles that may perform it.
# Any (from, to) pair NOT listed here is an invalid transition.
TRANSITION_ROLES: dict[tuple[S, S], set[Role]] = {
    (S.PLACED, S.CONFIRMED): {Role.ADMIN},
    (S.PLACED, S.CANCELLED): {Role.CUSTOMER, Role.ADMIN},
    (S.CONFIRMED, S.CANCELLED): {Role.ADMIN},
    (S.CONFIRMED, S.OUT_FOR_DELIVERY): {Role.DRIVER, Role.ADMIN},
    (S.OUT_FOR_DELIVERY, S.DELIVERED): {Role.DRIVER, Role.ADMIN},
}


def is_valid_transition(current: S, new: S) -> bool:
    """True if an order may move from `current` to `new` (ignoring who asks)."""
    return (current, new) in TRANSITION_ROLES


def role_can_transition(role: Role, current: S, new: S) -> bool:
    """True if a user with `role` may move an order from `current` to `new`."""
    return role in TRANSITION_ROLES.get((current, new), set())


def next_statuses(current: S) -> list[S]:
    """The statuses an order can move to next (empty list = final status)."""
    return [new for (old, new) in TRANSITION_ROLES if old == current]
