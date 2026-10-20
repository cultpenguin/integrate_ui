"""FastAPI application factory."""

from collections.abc import Sequence
from pathlib import Path

from fastapi import APIRouter, FastAPI, Security
from fastapi.exceptions import RequestValidationError

from integrate_ui import __version__
from integrate_ui.adapter.library import library_info
from integrate_ui.api.auth import (
    UNAUTHORIZED_DETAIL,
    BearerDocumentation,
    TokenAuthMiddleware,
    generate_token,
    validate_token,
)
from integrate_ui.api.docs_page import mount_docs
from integrate_ui.api.headers import SecurityHeadersMiddleware, server_error_handler
from integrate_ui.api.project import invalid_request_handler
from integrate_ui.api.project import router as project_router
from integrate_ui.api.schemas import HealthResponse, LibraryInfoModel
from integrate_ui.api.security import (
    AllowedHostMiddleware,
    JsonOnlyMutations,
    normalize_allowed_host,
)
from integrate_ui.api.security import allowed_hosts as default_allowed_hosts
from integrate_ui.api.web_ui import find_web_dist, mount_web_ui
from integrate_ui.project.service import ProjectService

# The bearer scheme is only documented here; `TokenAuthMiddleware` enforces it (see `api/auth.py`).
router = APIRouter(
    prefix="/api",
    dependencies=[Security(BearerDocumentation())],
    responses={
        401: {
            "description": "Missing or invalid bearer token.",
            "content": {
                "application/json": {
                    "schema": {
                        "type": "object",
                        "properties": {"detail": {"type": "string", "const": UNAUTHORIZED_DETAIL}},
                        "required": ["detail"],
                    }
                }
            },
        }
    },
)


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
    *,
    token: str | None = None,
) -> FastAPI:
    """Build the app. `web_dist` is the built UI directory; `None` looks for the bundled or repo build.

    `allowed_hosts` are the `Host` names the server answers to (bare names or IPs, normalized and
    validated here; `ValueError` otherwise); `None` means loopback only. No CORS
    middleware is installed on purpose: the UI is same-origin, so cross-origin callers get nothing.
    Every `/api` call needs `Authorization: Bearer <token>` (see `TokenAuthMiddleware`); `token` is
    validated (`ValueError` otherwise, without echoing it), `None` generates a random one, and the
    token is kept in `app.state.token`. Authentication cannot be switched off.
    Mutating `/api` requests must be `application/json` (see `JsonOnlyMutations`).
    Every HTTP response, errors included, carries the security headers and CSP (see `SecurityHeadersMiddleware`).
    The API docs live under `/api` so that every other path belongs to the web app; the Swagger page is
    self-hosted (`/api/docs`, assets under `/docs-assets/`), there is no ReDoc.
    """
    app = FastAPI(
        title="integrate-ui",
        version=__version__,
        docs_url=None,  # our own self-hosted page (see `mount_docs`); no CDN, no ReDoc
        redoc_url=None,
        openapi_url="/api/openapi.json",
        swagger_ui_oauth2_redirect_url=None,
    )
    token = generate_token() if token is None else validate_token(token)
    app.state.token = token
    app.state.project = ProjectService()  # per app: two apps never share the open project
    # FastAPI's default 422 body echoes the submitted input (for `open`, an absolute path); answer a constant.
    app.add_exception_handler(RequestValidationError, invalid_request_handler)  # type: ignore[arg-type]
    app.add_exception_handler(
        Exception, server_error_handler
    )  # 500s are answered outside the middleware stack
    # `add_middleware` puts the newest outermost, so add in reverse: security headers (every response), host
    # check (400), token (401), JSON-only (415).
    app.add_middleware(JsonOnlyMutations)
    app.add_middleware(TokenAuthMiddleware, token=token)
    app.add_middleware(AllowedHostMiddleware, allowed_hosts=_checked_hosts(allowed_hosts))
    app.add_middleware(SecurityHeadersMiddleware)
    app.include_router(router)
    mount_docs(app)
    mount_web_ui(app, web_dist if web_dist is not None else find_web_dist())
    return app
