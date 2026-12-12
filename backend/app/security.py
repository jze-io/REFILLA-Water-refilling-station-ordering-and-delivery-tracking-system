"""
Password hashing and login tokens.

- Passwords are hashed with bcrypt; the plain password is never stored.
- After logging in, a user receives a JWT (a signed token). The browser sends
  it back in the `Authorization: Bearer <token>` header on every request.
  The signature, made with JWT_SECRET, proves the server issued the token.
"""

from datetime import timedelta

import bcrypt
import jwt

from app.config import get_settings
from app.models import utcnow


def hash_password(password: str) -> str:
    return bcrypt.hashpw(password.encode(), bcrypt.gensalt()).decode()


def verify_password(password: str, password_hash: str) -> bool:
    return bcrypt.checkpw(password.encode(), password_hash.encode())


def create_access_token(user_id: int) -> str:
    settings = get_settings()
    payload = {
        "sub": str(user_id),  # "subject": who the token belongs to
        "exp": utcnow() + timedelta(minutes=settings.access_token_minutes),
    }
    return jwt.encode(payload, settings.jwt_secret, algorithm=settings.jwt_algorithm)


def decode_access_token(token: str) -> int | None:
    """Return the user id inside a valid token, or None if invalid/expired."""
    settings = get_settings()
    try:
        payload = jwt.decode(token, settings.jwt_secret, algorithms=[settings.jwt_algorithm])
        return int(payload["sub"])
    except (jwt.PyJWTError, KeyError, ValueError):
        return None
