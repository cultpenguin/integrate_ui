"""The interactive API docs (Swagger UI), self-hosted so the strict Content-Security-Policy holds.

`GET /api/docs` is a tiny HTML page: one stylesheet and two scripts, all same-origin, no inline code or style.
The Swagger UI files come from the `swagger-ui-bundle` package (Apache-2.0) and are served read-only from the
installed package, never copied into the repository or the wheel. The page's start-up call is the hand-written
`docs_assets/swagger-initializer.js`. `/docs-assets/<name>` serves exactly the files listed in `_ASSETS`
(an allow-list: no directory listing, no source maps, no package `index.html` or OAuth redirect page, no path
that could leave the directories). The OAuth redirect page stays disabled and the page does not use OAuth.
The bundled Swagger UI (4.15.5) reads OpenAPI 3.0.n only while FastAPI emits 3.1.0: the initializer re-labels the
version in the browser, for display; the served document is unchanged.
This module never imports the `integrate` library (AGENT.md rule 3).
"""

from pathlib import Path

from fastapi import FastAPI
from fastapi.responses import FileResponse, HTMLResponse, PlainTextResponse, Response
from swagger_ui_bundle import swagger_ui_path

DOCS_PAGE = """<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>integrate-ui API</title>
<link rel="stylesheet" href="/docs-assets/swagger-ui.css">
</head>
<body>
<div id="swagger-ui"></div>
<script src="/docs-assets/swagger-ui-bundle.js"></script>
<script src="/docs-assets/swagger-initializer.js"></script>
</body>
</html>
"""
CACHE_CONTROL = "public, max-age=3600"  # unhashed names: an hour, then revalidate

_OWN_DIR = Path(__file__).resolve().parent / "docs_assets"
_PACKAGE_DIR = Path(str(swagger_ui_path))
# name -> (file, media type). The only files `/docs-assets/` ever serves.
_ASSETS: dict[str, tuple[Path, str]] = {
    "swagger-ui.css": (_PACKAGE_DIR / "swagger-ui.css", "text/css"),
    "swagger-ui-bundle.js": (_PACKAGE_DIR / "swagger-ui-bundle.js", "text/javascript"),
    "swagger-initializer.js": (_OWN_DIR / "swagger-initializer.js", "text/javascript"),
}


def mount_docs(app: FastAPI) -> None:
    """Add the docs page and its assets; call before `mount_web_ui` so the SPA catch-all never answers them."""

    @app.get("/api/docs", include_in_schema=False)
    def docs_page() -> HTMLResponse:
        return HTMLResponse(DOCS_PAGE)

    @app.api_route("/docs-assets/{name:path}", methods=["GET", "HEAD"], include_in_schema=False)
    def docs_asset(name: str) -> Response:
        entry = _ASSETS.get(name)
        if entry is None or not entry[0].is_file():
            return PlainTextResponse("Not Found", status_code=404)
        path, media_type = entry
        return FileResponse(path, media_type=media_type, headers={"Cache-Control": CACHE_CONTROL})
