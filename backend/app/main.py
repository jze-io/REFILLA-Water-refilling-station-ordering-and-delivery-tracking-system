"""
FastAPI application entry point.

Run locally with:  uvicorn app.main:app --reload   (from the backend/ folder)
Interactive API docs are then at http://localhost:8000/api/docs
"""

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles

from app.config import get_settings
from app.errors import AppError
from app.routers import admin, auth, driver, orders, payments, time_slots

app = FastAPI(
    title="Refilla API",
    description="Refilla: ordering, GCash payment and delivery tracking for a water refilling station.",
    version="0.1.0",
    # Everything lives under /api so Nginx can route /api/* here and serve
    # the HTML pages for everything else.
    docs_url="/api/docs",
    redoc_url=None,
    openapi_url="/api/openapi.json",
)


class FrontendFiles(StaticFiles):
    """Serves the HTML/CSS/JS pages and tells browsers to re-check them.

    "no-cache" means: you may keep a copy, but ask the server before using it.
    Unchanged files cost only a tiny "304 Not Modified" reply, and a page
    never runs an outdated script after an update.
    """

    async def get_response(self, path, scope):
        response = await super().get_response(path, scope)
        response.headers["Cache-Control"] = "no-cache"
        return response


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


for module in (auth, time_slots, orders, payments, driver, admin):
    app.include_router(module.router)

# On Vercel the pages are served by its CDN from public/. Should "/" ever
# reach the app instead, send the visitor to the login page.
if get_settings().on_vercel:
    @app.get("/", include_in_schema=False)
    def home():
        return RedirectResponse("/index.html")

# Development convenience: serve the frontend from the API itself.
# Mounted last so the /api routes above take priority. In Docker, Nginx
# serves the frontend instead and FRONTEND_DIR is not set.
if get_settings().frontend_dir and not get_settings().on_vercel:
    app.mount("/", FrontendFiles(directory=get_settings().frontend_dir, html=True), name="frontend")
