"""
Vercel entry point.

Vercel looks for a FastAPI instance named `app` in a file such as index.py at
the project root. The real application lives in backend/app/main.py and
imports itself as `app.…`, so the backend/ folder is put on the import path
first, then the app is imported.

Not used for local development or Docker (they run backend/app/main.py
directly with uvicorn).
"""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent / "backend"))

from app.main import app  # noqa: E402,F401  (Vercel serves this `app`)
