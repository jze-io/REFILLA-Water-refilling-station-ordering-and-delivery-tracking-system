"""
Application settings.

All configuration (and every secret) is read from environment variables, so
nothing sensitive is ever committed to the repository. pydantic-settings maps
each field below to an env var with the same name in UPPER_CASE, e.g.
`database_url` <- DATABASE_URL. A local `.env` file is also read if present.
"""

from decimal import Decimal
from functools import lru_cache

from pydantic import field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    # Reads the project-root .env (when run from backend/) or a local .env.
    # Real environment variables always win over values in these files.
    model_config = SettingsConfigDict(env_file=("../.env", ".env"), extra="ignore")

    # Example: postgresql+psycopg://user:password@localhost:5432/water
    # Hosted databases (Neon, Supabase, Heroku-style) often give
    # "postgres://..." — that is converted automatically (see below).
    database_url: str

    # Secret used to sign login tokens (JWT). Must be long and random.
    jwt_secret: str
    jwt_algorithm: str = "HS256"
    access_token_minutes: int = 60 * 8  # one working day

    # Price of one 20-liter refill. Copied onto each order item when ordered.
    refill_price: Decimal = Decimal("25.00")

    # Timezone the station operates in; "today" is computed in this zone.
    station_timezone: str = "Asia/Manila"

    # GCash account customers pay into (shown on the payment screen).
    gcash_number: str = ""
    gcash_name: str = ""
    # Optional: path to an image of the station's GCash QR code.
    gcash_qr_path: str | None = None

    # Where uploaded photos (GCash receipts, delivery proofs) are stored:
    #   "local"       -> files in upload_dir (your PC, Docker volume)
    #   "vercel_blob" -> Vercel Blob private storage (needed on Vercel, whose
    #                    disk is wiped after every request)
    #   "auto"        -> vercel_blob when a Blob store is connected, else local
    storage_backend: str = "auto"
    upload_dir: str = "uploads"
    max_upload_mb: int = 8

    # Set automatically by Vercel ("1") when the app runs there.
    vercel: str | None = None
    blob_store_id: str | None = None
    blob_read_write_token: str | None = None

    @field_validator("database_url")
    @classmethod
    def use_psycopg_driver(cls, url: str) -> str:
        """'postgres://...' or 'postgresql://...' -> 'postgresql+psycopg://...'.

        SQLAlchemy needs the driver name in the URL; hosting providers leave
        it out.
        """
        for prefix in ("postgres://", "postgresql://"):
            if url.startswith(prefix):
                return "postgresql+psycopg://" + url[len(prefix):]
        return url

    @property
    def on_vercel(self) -> bool:
        return bool(self.vercel)

    @property
    def upload_limit_mb(self) -> int:
        """Vercel refuses requests over 4.5 MB before our code runs, so stay
        under that there and give the user our own friendly message."""
        return min(self.max_upload_mb, 4) if self.on_vercel else self.max_upload_mb

    @property
    def use_blob_storage(self) -> bool:
        if self.storage_backend == "auto":
            return bool(self.blob_store_id or self.blob_read_write_token)
        return self.storage_backend == "vercel_blob"

    # Local development only: if set (e.g. "../public"), the API also serves
    # the HTML pages, so you can try the app without Docker/Nginx.
    frontend_dir: str | None = None


@lru_cache
def get_settings() -> Settings:
    """Return the settings, created once and reused (cached)."""
    return Settings()
