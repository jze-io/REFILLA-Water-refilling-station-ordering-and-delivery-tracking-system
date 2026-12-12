"""
FastAPI application entry point.

Run locally with:  uvicorn app.main:app --reload   (from the backend/ folder)
Interactive API docs are then at http://localhost:8000/api/docs
"""

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles

from app.config import get_settings
from app.errors import AppError
from app.routers import admin, auth, driver, orders, time_slots

app = FastAPI(
    title="Water Refilling Station API",
    description="Ordering and delivery tracking for a water refilling station.",
    version="0.1.0",
    # Everything lives under /api so Nginx can route /api/* here and serve
    # the HTML pages for everything else.
    docs_url="/api/docs",
    redoc_url=None,
    openapi_url="/api/openapi.json",
)


@app.exception_handler(AppError)
def handle_app_error(_: Request, exc: AppError) -> JSONResponse:
    """Turn business errors from the service layer into JSON responses."""
    return JSONResponse(status_code=exc.status_code, content={"detail": exc.message})


@app.get("/api/health", tags=["health"])
def health():
    """Simple check used by Docker to know the API is up."""
    return {"status": "ok"}


@app.get("/api/pricing", tags=["health"])
def pricing():
    """Public price list, so the order page can show an estimated total."""
    return {"refill_price": get_settings().refill_price}


for module in (auth, time_slots, orders, driver, admin):
    app.include_router(module.router)

# Development convenience: serve the frontend from the API itself.
# Mounted last so the /api routes above take priority. In Docker, Nginx
# serves the frontend instead and FRONTEND_DIR is not set.
if get_settings().frontend_dir:
    app.mount("/", StaticFiles(directory=get_settings().frontend_dir, html=True), name="frontend")
