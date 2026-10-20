"""The project routes: open a project folder, its summary, list its files, close it.

They follow the ADR-0009 checklist for the first file route:

- the open-project route is the only place an absolute path is accepted (`POST /api/project/open`, field
  `path`); every other path is project-relative and goes through `ProjectRoot.resolve`;
- the token, host and JSON-only checks are the app's middlewares and cover every `/api` route; this router sits
  under `/api` (see `api/app.py`) and documents the bearer scheme there;
- error bodies are constant (`ErrorDetail`): they never contain a path, an exception message or an echo of the
  request, and an unexpected exception is a constant `500` with the full detail in the `integrate_ui.api` log;
- no response carries an absolute path (`ProjectSummary.folder_name` is a base name).

- `GET /api/project/h5` runs the (synchronous, metadata-only) adapter in the threadpool and maps its typed errors to
  constant bodies; the adapter, not this module, imports `integrate`.

This module never imports `integrate`.
"""

import logging
from collections.abc import Iterator
from contextlib import contextmanager
from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse

from integrate_ui.adapter.h5 import (
    H5Inspection,
    LibraryUnavailable,
    NotHdf5,
    UnreadableHdf5,
    inspect_h5,
)
from integrate_ui.api.schemas import CloseResponse, ErrorDetail, OpenProjectRequest
from integrate_ui.project.manifest import ManifestError, ManifestTooNew
from integrate_ui.project.paths import InvalidProjectPath
from integrate_ui.project.service import (
    DirListing,
    NoProjectOpen,
    NotAProject,
    ProjectService,
    ProjectSummary,
)

log = logging.getLogger("integrate_ui.api")

INVALID_REQUEST_DETAIL = "invalid request"

# Order matters: `ManifestTooNew` is a `ManifestError`, `NoProjectOpen` and the others are unrelated.
_ERRORS: tuple[tuple[type[BaseException], int, str], ...] = (
    (InvalidProjectPath, 400, "invalid path"),  # includes PathOutsideProject
    (NotADirectoryError, 400, "invalid path"),  # a file given as `dir`
    (FileNotFoundError, 404, "not found"),
    (PermissionError, 403, "permission denied"),
    (NoProjectOpen, 404, "no project is open"),
    (NotHdf5, 415, "not an HDF5 file"),
    (UnreadableHdf5, 409, "unreadable HDF5 file"),
    (LibraryUnavailable, 503, "library unavailable"),
    (NotAProject, 409, "not an integrate-ui project"),
    (ManifestTooNew, 409, "project manifest is newer than this app"),
    (ManifestError, 409, "invalid project manifest"),
)


def _error(status: int, description: str) -> dict[int | str, dict[str, Any]]:
    return {status: {"model": ErrorDetail, "description": description}}


_RESPONSES: dict[int | str, dict[str, Any]] = {
    **_error(500, "Unexpected server error (constant body; the detail is in the server log)."),
}
_INVALID_REQUEST = _error(422, "Malformed request (constant body; the request is never echoed).")
_PATH_ERRORS: dict[int | str, dict[str, Any]] = {
    **_error(400, "The path is invalid, not absolute where it must be, or leaves the project."),
    **_error(403, "The operating system denied access."),
    **_error(404, "Not found, or no project is open."),
}

router = APIRouter(prefix="/project", tags=["project"], responses=_RESPONSES)


def invalid_request_handler(_: Request, __: RequestValidationError) -> JSONResponse:
    """A constant `422`: FastAPI's default body echoes the submitted input (a path, for `open`)."""
    return JSONResponse(status_code=422, content={"detail": INVALID_REQUEST_DETAIL})


def get_service(request: Request) -> ProjectService:
    service: ProjectService = request.app.state.project
    return service


Service = Annotated[ProjectService, Depends(get_service)]


@contextmanager
def _mapped() -> Iterator[None]:
    """Turn the service's exceptions into constant HTTP errors; log anything else and answer a constant 500."""
    try:
        yield
    except Exception as exc:
        for kind, status, detail in _ERRORS:
            if isinstance(exc, kind):
                raise HTTPException(status_code=status, detail=detail) from None
        log.exception("unexpected error in a project route")
        raise HTTPException(status_code=500, detail="internal error") from None


@router.post(
    "/open",
    response_model=ProjectSummary,
    responses={
        **_PATH_ERRORS,
        **_INVALID_REQUEST,
        **_error(409, "Not an integrate-ui project, or a bad manifest."),
    },
)
def open_project(body: OpenProjectRequest, service: Service) -> ProjectSummary:
    """Open (or, with `create`, create) the project in the absolute folder `path`; replaces the open one."""
    with _mapped():
        return service.open(body.path, create=body.create, name=body.name)


@router.get("", response_model=ProjectSummary, responses=_error(404, "No project is open."))
def project_summary(service: Service) -> ProjectSummary:
    with _mapped():
        return service.summary()


@router.get(
    "/files",
    response_model=DirListing,
    responses={**_PATH_ERRORS, **_INVALID_REQUEST},
)
def project_files(
    service: Service,
    dir: Annotated[str, Query(description="A folder of the project, relative to its root.")] = "",
) -> DirListing:
    """The entries of a project folder (`dir`, project-relative; empty is the root). Never follows symlinks."""
    with _mapped():
        return service.list_dir(dir)


@router.get(
    "/h5",
    response_model=H5Inspection,
    responses={
        **_PATH_ERRORS,
        **_INVALID_REQUEST,
        **_error(
            409, "The file has the HDF5 signature but could not be read (or has external links)."
        ),
        **_error(415, "The file is not an HDF5 file."),
        **_error(503, "The INTEGRATE library cannot be imported."),
    },
)
def project_h5(
    service: Service,
    path: Annotated[str, Query(description="An HDF5 file of the project, relative to its root.")],
) -> H5Inspection:
    """Metadata of an HDF5 file in the open project (file type, attributes, datasets, PRIOR models).

    Reads no data values. A symlink anywhere on the path is refused; files with HDF5 external links are refused.
    The first call imports the library and takes seconds. A missing `path` is a constant `422`, an empty one `400`.
    """
    with _mapped():
        return inspect_h5(service.resolve_file(path))


@router.post("/close", response_model=CloseResponse, responses=_INVALID_REQUEST)
def close_project(service: Service) -> CloseResponse:
    """Close the open project. Idempotent."""
    with _mapped():
        service.close()
    return CloseResponse(closed=True)
