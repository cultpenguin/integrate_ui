"""Serve the built web app (`src/web/dist`, or the copy shipped in the wheel) same-origin.

API routes are registered first and keep priority. Everything else is the single-page app:
real files from the build directory, `index.html` as the fallback for client-side routes.
This module never imports the `integrate` library (AGENT.md rule 3).
"""

from pathlib import Path
from typing import Any

from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse, PlainTextResponse, Response
from starlette.staticfiles import StaticFiles

NOT_BUILT_MESSAGE = (
    "The web app is not built, so there is no UI to serve.\n"
    "Build it once with:  npm --prefix src/web run build\n"
    "(the API is still available under /api, see /api/docs)\n"
)
IMMUTABLE = "public, max-age=31536000, immutable"
REVALIDATE = "no-cache"

_PACKAGE_DIR = Path(__file__).resolve().parents[1]


def find_web_dist() -> Path | None:
    """First directory with an `index.html`: the bundled `web_dist`, then the repo's `src/web/dist`."""
    # Layout: `_PACKAGE_DIR.parents[1]` is `src/` in a checkout or editable install (so `src/web/dist`)
    # and a harmless non-existent path inside site-packages, where only `web_dist` matters.
    candidates = (
        _PACKAGE_DIR / "web_dist",
        _PACKAGE_DIR.parents[1] / "web" / "dist",
    )
    for candidate in candidates:
        if (candidate / "index.html").is_file():
            return candidate
    return None


class _ImmutableStaticFiles(StaticFiles):
    """Content-hashed build assets never change under a given URL, so cache them forever."""

    def lookup_path(self, path: str) -> tuple[str, Any]:
        """Any OS error on a path is "not found" (404): Starlette passes only POSIX's ENAMETOOLONG as such, and on
        Windows a too long or odd name raises other errors (WinError 123), which would be a 500."""
        try:
            return super().lookup_path(path)
        except OSError:
            return "", None

    def file_response(self, *args: Any, **kwargs: Any) -> Response:
        response = super().file_response(*args, **kwargs)
        if response.status_code < 400:
            response.headers["Cache-Control"] = IMMUTABLE
        return response


def _resolve_inside(root: Path, relative: str) -> Path | None:
    """`root/relative` as a real file, or None if it is missing or escapes `root` (symlinks included)."""
    try:
        candidate = (root / relative).resolve()
        if candidate.is_relative_to(root) and candidate.is_file():
            return candidate
    except (ValueError, OSError):  # NUL byte, name too long, permission, symlink loop ...
        pass
    return None


def mount_web_ui(app: FastAPI, web_dist: Path | None) -> None:
    """Add the UI routes after the API routes; without a built `index.html` they answer 503."""
    built = web_dist is not None and (web_dist / "index.html").is_file()
    root = web_dist.resolve() if built and web_dist is not None else None

    if root is not None and (root / "assets").is_dir():
        app.mount("/assets", _ImmutableStaticFiles(directory=root / "assets"), name="web-assets")

    @app.api_route("/{full_path:path}", methods=["GET", "HEAD"], include_in_schema=False)
    def web_ui(full_path: str) -> Response:
        if full_path == "api" or full_path.startswith("api/"):
            raise HTTPException(status_code=404)
        if root is None:
            return PlainTextResponse(NOT_BUILT_MESSAGE, status_code=503)
        target = _resolve_inside(root, full_path) if full_path else None
        return FileResponse(target or root / "index.html", headers={"Cache-Control": REVALIDATE})
