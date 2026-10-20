"""FastAPI application factory."""

from collections.abc import Sequence
from dataclasses import asdict
from pathlib import Path

from fastapi import APIRouter, FastAPI

from integrate_ui import __version__
from integrate_ui.adapter.library import library_info
from integrate_ui.api.schemas import HealthResponse, LibraryInfoModel
from integrate_ui.api.security import AllowedHostMiddleware
from integrate_ui.api.security import allowed_hosts as default_allowed_hosts
from integrate_ui.api.web_ui import find_web_dist, mount_web_ui

router = APIRouter(prefix="/api")


@router.get("/health", response_model=HealthResponse)
def health() -> HealthResponse:
    return HealthResponse(
        status="ok",
        app_version=__version__,
        library=LibraryInfoModel(**asdict(library_info())),
    )


def create_app(web_dist: Path | None = None, allowed_hosts: Sequence[str] | None = None) -> FastAPI:
    """Build the app. `web_dist` is the built UI directory; `None` looks for the bundled or repo build.

    `allowed_hosts` are the `Host` names the server answers to; `None` means loopback only. No CORS
    middleware is installed on purpose: the UI is same-origin, so cross-origin callers get nothing.
    The API docs live under `/api` so that every other path belongs to the web app.
    """
    app = FastAPI(
        title="integrate-ui",
        version=__version__,
        docs_url="/api/docs",
        redoc_url="/api/redoc",
        openapi_url="/api/openapi.json",
        swagger_ui_oauth2_redirect_url="/api/docs/oauth2-redirect",
    )
    app.add_middleware(
        AllowedHostMiddleware,
        allowed_hosts=default_allowed_hosts() if allowed_hosts is None else list(allowed_hosts),
    )
    app.include_router(router)
    mount_web_ui(app, web_dist if web_dist is not None else find_web_dist())
    return app
