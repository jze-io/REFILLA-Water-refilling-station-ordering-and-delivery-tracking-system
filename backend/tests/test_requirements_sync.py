"""
Vercel installs packages from the root requirements.txt, Docker and local
development from backend/requirements.txt. This test fails if the two lists
drift apart, so a package added in one place is never missing in the other.
"""

from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


def packages(path: Path) -> set[str]:
    lines = (line.split("#", 1)[0].strip() for line in path.read_text(encoding="utf-8").splitlines())
    return {line.replace(" ", "").lower() for line in lines if line}


def test_vercel_and_backend_requirements_match():
    assert packages(ROOT / "requirements.txt") == packages(ROOT / "backend" / "requirements.txt")


def test_root_requirements_use_no_include_lines():
    """Vercel's parser can't read '-r other-file' includes."""
    assert not any(p.startswith("-") for p in packages(ROOT / "requirements.txt"))
