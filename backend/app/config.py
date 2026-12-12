"""
Application settings.

All configuration (and every secret) is read from environment variables, so
nothing sensitive is ever committed to the repository. pydantic-settings maps
each field below to an env var with the same name in UPPER_CASE, e.g.
`database_url` <- DATABASE_URL. A local `.env` file is also read if present.
"""

from decimal import Decimal
from functools import lru_cache

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    # Reads the project-root .env (when run from backend/) or a local .env.
    # Real environment variables always win over values in these files.
    model_config = SettingsConfigDict(env_file=("../.env", ".env"), extra="ignore")

    # Example: postgresql+psycopg://user:password@localhost:5432/water
    database_url: str

    # Secret used to sign login tokens (JWT). Must be long and random.
    jwt_secret: str
    jwt_algorithm: str = "HS256"
    access_token_minutes: int = 60 * 8  # one working day

    # Price of one 20-liter refill. Copied onto each order item when ordered.
    refill_price: Decimal = Decimal("25.00")

    # Timezone the station operates in; "today" is computed in this zone.
    station_timezone: str = "Asia/Manila"

    # Local development only: if set (e.g. "../frontend"), the API also serves
    # the HTML pages, so you can try the app without Docker/Nginx.
    frontend_dir: str | None = None


@lru_cache
def get_settings() -> Settings:
    """Return the settings, created once and reused (cached)."""
    return Settings()
