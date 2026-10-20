"""FastAPI application factory."""

from dataclasses import asdict
from pathlib import Path

from fastapi import APIRouter, FastAPI

from integrate_ui import __version__
from integrate_ui.adapter.library import library_info
from integrate_ui.api.schemas import HealthResponse, LibraryInfoModel
from integrate_ui.api.web_ui import find_web_dist, mount_web_ui

router = APIRouter(prefix="/api")


@router.get("/health", response_model=HealthResponse)
def health() -> HealthResponse:
    return HealthResponse(
        status="ok",
        app_version=__version__,
        library=LibraryInfoModel(**asdict(library_info())),
    )


def create_app(web_dist: Path | None = None) -> FastAPI:
    """Build the app. `web_dist` is the built UI directory; `None` looks for the bundled or repo build."""
    app = FastAPI(title="integrate-ui", version=__version__)
    app.include_router(router)
    mount_web_ui(app, web_dist if web_dist is not None else find_web_dist())
    return app
