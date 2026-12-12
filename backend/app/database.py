"""
Database connection setup.

`engine` holds the connection pool; `SessionLocal` creates sessions (one per
request). `get_db` is a FastAPI dependency that opens a session for a request
and always closes it afterwards, even if an error happens.
"""

from collections.abc import Iterator

from sqlalchemy import create_engine
from sqlalchemy.orm import DeclarativeBase, Session, sessionmaker
from sqlalchemy.pool import NullPool

from app.config import get_settings


class Base(DeclarativeBase):
    """Parent class for all ORM models (tables)."""


settings = get_settings()

if settings.on_vercel:
    # Serverless: each request may run in a fresh, short-lived copy of the
    # app, so keeping a pool of open connections only wastes database slots.
    # Open one per request instead (use the provider's *pooled* URL).
    engine = create_engine(settings.database_url, poolclass=NullPool)
else:
    engine = create_engine(settings.database_url, pool_pre_ping=True)
SessionLocal = sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)


def get_db() -> Iterator[Session]:
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()
