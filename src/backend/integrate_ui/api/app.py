"""FastAPI application factory."""

from dataclasses import asdict

from fastapi import APIRouter, FastAPI

from integrate_ui import __version__
from integrate_ui.adapter.library import library_info
from integrate_ui.api.schemas import HealthResponse, LibraryInfoModel

router = APIRouter(prefix="/api")


@router.get("/health", response_model=HealthResponse)
def health() -> HealthResponse:
    return HealthResponse(
        status="ok",
        app_version=__version__,
        library=LibraryInfoModel(**asdict(library_info())),
    )


def create_app() -> FastAPI:
    app = FastAPI(title="integrate-ui", version=__version__)
    app.include_router(router)
    return app
