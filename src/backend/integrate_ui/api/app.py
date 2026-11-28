"""FastAPI application factory."""

import logging
from collections.abc import AsyncIterator, Sequence
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

from fastapi import APIRouter, FastAPI
from fastapi.exceptions import RequestValidationError

from integrate_ui import __version__
from integrate_ui.adapter.data_arrays import RegionDataMeta, RegionPosteriorMeta
from integrate_ui.adapter.library import library_info
from integrate_ui.adapter.post_region import ExploreRegionMeta
from integrate_ui.adapter.render import FigureRenderer
from integrate_ui.api.data import router as data_router
from integrate_ui.api.decision import llm_router
from integrate_ui.api.decision import router as decision_router
from integrate_ui.api.demo import router as demo_router
from integrate_ui.api.docs_page import mount_docs
from integrate_ui.api.explore import router as explore_router
from integrate_ui.api.explore_region import router as explore_region_router
from integrate_ui.api.fs import router as fs_router
from integrate_ui.api.headers import SecurityHeadersMiddleware, server_error_handler
from integrate_ui.api.inversion import router as inversion_router
from integrate_ui.api.jobs import router as jobs_router
from integrate_ui.api.modules import router as modules_router
from integrate_ui.api.project import invalid_request_handler
from integrate_ui.api.project import router as project_router
from integrate_ui.api.results import router as results_router
from integrate_ui.api.schemas import HealthResponse, LibraryInfoModel
from integrate_ui.api.security import (
    AllowedHostMiddleware,
    JsonOnlyMutations,
    normalize_allowed_host,
)
from integrate_ui.api.security import allowed_hosts as default_allowed_hosts
from integrate_ui.api.web_ui import find_web_dist, mount_web_ui
from integrate_ui.jobs.models import Voronoi3dMeta
from integrate_ui.jobs.module_jobs import ModuleJobs
from integrate_ui.jobs.registry import JobRegistry
from integrate_ui.project.module_outputs import cleanup_stale
from integrate_ui.project.service import ProjectService

router = APIRouter(prefix="/api")

# Models that describe a binary response's `X-Array-Meta` header rather than a JSON body: FastAPI does not list them,
# so they are added to `components.schemas` for the generated TypeScript types (AGENT.md rule 4).
HEADER_MODELS = (Voronoi3dMeta, RegionDataMeta, RegionPosteriorMeta, ExploreRegionMeta)


def _with_header_models(app: FastAPI) -> None:
    generate = app.openapi

    def openapi() -> dict[str, Any]:
        if app.openapi_schema is not None:
            return app.openapi_schema
        schema = generate()
        schemas = schema.setdefault("components", {}).setdefault("schemas", {})
        for model in HEADER_MODELS:
            described = model.model_json_schema(
                ref_template="#/components/schemas/{model}", mode="serialization"
            )
            for name, definition in described.pop("$defs", {}).items():
                schemas.setdefault(name, definition)
            schemas[model.__name__] = described
        return schema

    app.openapi = openapi  # type: ignore[method-assign]


@router.get("/health", response_model=HealthResponse)
def health() -> HealthResponse:
    info = library_info()
    return HealthResponse(
        status="ok",
        app_version=__version__,
        # Field by field on purpose: the adapter's `path` (an absolute filesystem path) stays out of the API.
        library=LibraryInfoModel(
            status=info.status,
            version=info.version,
            git_sha=info.git_sha,
            public_names=info.public_names,
            error=info.error,
        ),
    )


router.include_router(project_router)
router.include_router(explore_router)
router.include_router(explore_region_router)
router.include_router(data_router)
router.include_router(fs_router)
router.include_router(jobs_router)
router.include_router(modules_router)
router.include_router(inversion_router)
router.include_router(decision_router)
router.include_router(llm_router)
router.include_router(results_router)
router.include_router(demo_router)


def _checked_hosts(allowed_hosts: Sequence[str] | None) -> list[str]:
    """`None` is loopback only; otherwise every entry in its `Host` form (`::1` becomes `[::1]`, case folded)."""
    if allowed_hosts is None:
        return default_allowed_hosts()
    try:
        hosts = [normalize_allowed_host(host) for host in allowed_hosts]
    except ValueError as error:
        raise ValueError(f"allowed_hosts: {error}") from None
    if not hosts:
        raise ValueError("allowed_hosts: the allow-list must not be empty")
    return hosts


def create_app(
    web_dist: Path | None = None,
    allowed_hosts: Sequence[str] | None = None,
    browse_filesystem: bool = True,
    enable_jobs: bool = True,
    read_only: bool = False,
) -> FastAPI:
    """Build the app. `web_dist` is the built UI directory; `None` looks for the bundled or repo build.

    `allowed_hosts` are the `Host` names the server answers to (bare names or IPs, normalized and
    validated here; `ValueError` otherwise); `None` means loopback only. No CORS
    middleware is installed on purpose: the UI is same-origin, so cross-origin callers get nothing.
    The API has no authentication: it is a local single-user tool, protected by the loopback `Host` allow-list.
    `browse_filesystem` turns `GET /api/fs/dirs` (the folder browser, see `api/fs.py`) on; off, it answers `404`.
    `enable_jobs` turns the job routes (`/api/jobs`, see `api/jobs.py`) on; off, they answer `404`. Jobs run local
    code on user-chosen files, so the CLI turns them off together with the folder browser on a network bind.
    Saving decision results into the project (`api/results.py`, ADR-0010) and module runs (`kind: module` jobs, a new
    file in the project root, ADR-0014) are the only writes into a project folder; both are off (constant `403`) with
    `read_only` and whenever jobs are off. Opening a project with writes on removes stale `.integrate-ui-staging/`
    folders of runs whose server is gone.
    Mutating `/api` requests must be `application/json` (see `JsonOnlyMutations`).
    Every HTTP response, errors included, carries the security headers and CSP (see `SecurityHeadersMiddleware`).
    The API docs live under `/api` so that every other path belongs to the web app; the Swagger page is
    self-hosted (`/api/docs`, assets under `/docs-assets/`), there is no ReDoc.
    """
    jobs = JobRegistry()
    module_jobs = ModuleJobs()

    @asynccontextmanager
    async def lifespan(_: FastAPI) -> AsyncIterator[None]:
        yield
        jobs.shutdown()  # kill the workers, remove their temporary directories
        module_jobs.shutdown()  # also their staging folders in the project

    app = FastAPI(
        lifespan=lifespan,
        title="integrate-ui",
        version=__version__,
        docs_url=None,  # our own self-hosted page (see `mount_docs`); no CDN, no ReDoc
        redoc_url=None,
        openapi_url="/api/openapi.json",
        swagger_ui_oauth2_redirect_url=None,
    )
    writes_enabled = enable_jobs and not read_only
    app.state.project = ProjectService(
        writes_enabled
    )  # per app: two apps never share the open project
    app.state.writes_enabled = writes_enabled
    app.state.figures = FigureRenderer()  # per app: the figure cache and the render limit
    app.state.browse_filesystem = browse_filesystem
    app.state.enable_jobs = enable_jobs
    app.state.jobs = jobs
    app.state.module_jobs = module_jobs
    project: ProjectService = app.state.project

    def project_changed() -> None:
        """A closed or replaced project: its jobs and files go; a newly opened one loses stale staging folders."""
        jobs.clear()
        module_jobs.clear()
        state = project.current()
        if writes_enabled and state is not None:
            try:
                cleanup_stale(state[0].path)
            except Exception:  # a listener must not raise
                logging.getLogger("integrate_ui.api").exception("staging cleanup failed")

    project.add_listener(project_changed)
    # FastAPI's default 422 body echoes the submitted input (for `open`, an absolute path); answer a constant.
    app.add_exception_handler(RequestValidationError, invalid_request_handler)  # type: ignore[arg-type]
    app.add_exception_handler(
        Exception, server_error_handler
    )  # 500s are answered outside the middleware stack
    # `add_middleware` puts the newest outermost, so add in reverse: security headers (every response), host
    # check (400), JSON-only (415).
    app.add_middleware(JsonOnlyMutations)
    app.add_middleware(AllowedHostMiddleware, allowed_hosts=_checked_hosts(allowed_hosts))
    app.add_middleware(SecurityHeadersMiddleware)
    app.include_router(router)
    _with_header_models(app)
    mount_docs(app)
    mount_web_ui(app, web_dist if web_dist is not None else find_web_dist())
    return app
