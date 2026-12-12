"""
Business errors raised by the service layer.

Services raise these instead of HTTP errors so they stay independent of the
web framework. A single handler in `main.py` turns each one into a JSON
response with the matching HTTP status code.
"""


class AppError(Exception):
    status_code = 400

    def __init__(self, message: str):
        super().__init__(message)
        self.message = message


class NotFound(AppError):
    status_code = 404


class Forbidden(AppError):
    status_code = 403


class Conflict(AppError):
    """The request is valid but clashes with the current state (e.g. a bad status move)."""

    status_code = 409


class InvalidTransition(Conflict):
    pass


class InsufficientStock(Conflict):
    pass
