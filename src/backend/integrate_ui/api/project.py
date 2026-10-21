"""The project routes: open a folder as the project, its summary, scan it for HDF5 files, close it.

They follow the ADR-0009 checklist for the first file route:

- the open-project route is the only place an absolute path is accepted (`POST /api/project/open`, field
  `path`); every other path is project-relative and goes through `ProjectRoot.resolve`;
- the host and JSON-only checks are the app's middlewares and cover every `/api` route; this router sits
  under `/api` (see `api/app.py`); the API has no authentication (local single-user tool);
- error bodies are constant (`ErrorDetail`): they never contain a path, an exception message or an echo of the
  request, and an unexpected exception is a constant `500` with the full detail in the `integrate_ui.api` log;
- no response carries an absolute path (`ProjectSummary.folder_name` is a base name).

- `GET /api/project/figure` classifies the file (threadpool) and has the library render its figure in a worker
  process (`adapter/render.py`), answering `image/png` with the constant header `X-Library-Call`.
- `GET /api/project/python` returns the runnable Python behind an inspect, scan or figure action (`adapter/pyexport.py`).
- `GET /api/project/h5` runs the (synchronous, metadata-only) adapter in the threadpool and maps its typed errors to
  constant bodies; the adapter, not this module, imports `integrate`.

This module never imports `integrate`.
"""

import logging
from collections.abc import Iterator
from contextlib import contextmanager
from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse, Response

from integrate_ui.adapter.h5 import (
    H5Inspection,
    LibraryUnavailable,
    NotHdf5,
    UnreadableHdf5,
    classify_h5,
    inspect_h5,
    prepare_classification,
)
from integrate_ui.adapter.pyexport import Action, NotApplicable, PythonExport, build_export
from integrate_ui.adapter.render import FigureFailed, FigureRenderer, FigureTimeout, NoFigure
from integrate_ui.api.schemas import CloseResponse, ErrorDetail, OpenProjectRequest
from integrate_ui.project.paths import InvalidProjectPath
from integrate_ui.project.scan import H5FileList, scan_h5_files
from integrate_ui.project.service import NoProjectOpen, ProjectService, ProjectSummary

log = logging.getLogger("integrate_ui.api")

INVALID_REQUEST_DETAIL = "invalid request"


class MissingPath(Exception):
    """`inspect` and `figure` need `path`."""


_ERRORS: tuple[tuple[type[BaseException], int, str], ...] = (
    (InvalidProjectPath, 400, "invalid path"),  # includes PathOutsideProject
    (NotADirectoryError, 400, "invalid path"),  # a file given as `dir`
    (FileNotFoundError, 404, "not found"),
    (PermissionError, 403, "permission denied"),
    (NoProjectOpen, 404, "no project is open"),
    (NotHdf5, 415, "not an HDF5 file"),
    (UnreadableHdf5, 409, "unreadable HDF5 file"),
    (LibraryUnavailable, 503, "library unavailable"),
    (MissingPath, 422, INVALID_REQUEST_DETAIL),
    (NotApplicable, 409, "does not apply to this action"),
    (NoFigure, 415, "no figure for this file type"),
    (FigureFailed, 409, "figure could not be rendered"),
    (FigureTimeout, 504, "figure timed out"),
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
    responses={**_PATH_ERRORS, **_INVALID_REQUEST},
)
def open_project(body: OpenProjectRequest, service: Service) -> ProjectSummary:
    """Open the existing folder `path` (absolute) as the project; replaces the open one. Writes nothing to it."""
    with _mapped():
        return service.open(body.path)


@router.get("", response_model=ProjectSummary, responses=_error(404, "No project is open."))
def project_summary(service: Service) -> ProjectSummary:
    with _mapped():
        return service.summary()


@router.get(
    "/h5-files",
    response_model=H5FileList,
    responses={
        **_error(404, "No project is open."),
        **_error(503, "The INTEGRATE library cannot be imported."),
    },
)
def project_h5_files(service: Service) -> H5FileList:
    """Scan the open project for HDF5 files (`.h5`, `.hdf5`) and classify each as the library does.

    Recursive (8 levels), never follows symlinks, skips names starting with a dot, and stops at 1000 files,
    20000 directory entries or about 10 s (`truncated`). A file that cannot be read is `UNKNOWN` with an `error`.
    The first call loads the library and takes seconds. Sorted PRIOR, DATA, POST, FORWARD, UNKNOWN, then path.
    """
    with _mapped():
        return scan_h5_files(service.root(), classify_h5, prepare=prepare_classification)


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


FIGURE_CALL_HEADER = "X-Library-Call"


def get_renderer(request: Request) -> FigureRenderer:
    renderer: FigureRenderer = request.app.state.figures
    return renderer


ModelQuery = Annotated[
    int | None,
    Query(
        ge=1,
        le=99,
        description="PRIOR only: the model `/M{model}` to plot (the library's 1-based `im`).",
    ),
]
DataKeyQuery = Annotated[
    str | None,
    Query(
        pattern=r"^D[0-9]{1,3}$",
        max_length=4,
        description="DATA only: the data group `/D{i}` to plot (the library's `Dkey`), e.g. `D2`.",
    ),
]
SoundingQuery = Annotated[
    int | None,
    Query(
        ge=0,
        le=10_000_000,
        description=(
            "DATA only: 0-based index into the sounding axis N of `/D{i}` (its `shape[0]`). The library "
            "draws a window of up to 51 soundings centered on it (`i_plot`); N or more is 409."
        ),
    ),
]


@router.get(
    "/figure",
    response_class=Response,
    responses={
        200: {
            "description": "The library's own figure of the file as a PNG.",
            "content": {"image/png": {"schema": {"type": "string", "format": "binary"}}},
            "headers": {
                FIGURE_CALL_HEADER: {
                    "description": "Constant text: the library call and parameters that made the figure "
                    "(never a path).",
                    "schema": {"type": "string"},
                }
            },
        },
        **_PATH_ERRORS,
        **_INVALID_REQUEST,
        **_error(409, "The file could not be read, or the library could not render its figure."),
        **_error(415, "Not an HDF5 file, or the library has no figure for this file type."),
        **_error(503, "The INTEGRATE library cannot be imported."),
        **_error(504, "The figure took longer than 60 seconds."),
    },
)
async def project_figure(
    service: Service,
    renderer: Annotated[FigureRenderer, Depends(get_renderer)],
    path: Annotated[str, Query(description="An HDF5 file of the project, relative to its root.")],
    model: ModelQuery = None,
    data_key: DataKeyQuery = None,
    sounding: SoundingQuery = None,
) -> Response:
    """The library's figure of an HDF5 file: PRIOR `plot_prior_stats`, DATA `plot_data`, POST `plot_T_EV`.

    Optional `model` (PRIOR) or `data_key` and `sounding` (DATA) choose what the library plots; without them it plots its
    default (PRIOR: every model, only the first figure is returned; DATA: every `/D{i}`, first figure). A malformed
    value is a constant `422`; a valid one that does not apply to the file type or does not exist is `409`.

    Drawn by the library in a worker process (never in the server), as a PNG of at most 20 MB, and cached for
    re-selection. Only the first figure of the call is returned. `X-Library-Call` names the call. The library
    writes nothing into the project. FORWARD and UNKNOWN files have no figure (415). The first call imports the
    library and takes seconds; a render is stopped after 60 seconds (504).
    """
    with _mapped():
        root = service.root()
        file = service.resolve_file(path)
        file_type = await run_in_threadpool(classify_h5, file)
        figure = await renderer.figure(
            file,
            root.path,
            file.relative_to(root.path).as_posix(),
            file_type,
            model,
            data_key,
            sounding,
        )
    return Response(
        content=figure.png,
        media_type="image/png",
        headers={FIGURE_CALL_HEADER: figure.call, "Cache-Control": "no-store"},
    )


@router.get(
    "/python",
    response_model=PythonExport,
    responses={
        **_PATH_ERRORS,
        **_INVALID_REQUEST,
        **_error(
            409, "The file is unreadable, or the path or selector does not apply to the action."
        ),
        **_error(415, "Not an HDF5 file, or the library has no figure for this file type."),
        **_error(503, "The INTEGRATE library cannot be imported."),
    },
)
async def project_python(
    service: Service,
    action: Annotated[Action, Query(description="`inspect` or `figure` (need `path`), or `scan`.")],
    path: Annotated[
        str | None,
        Query(description="An HDF5 file of the project, relative to its root (not for `scan`)."),
    ] = None,
    model: ModelQuery = None,
    data_key: DataKeyQuery = None,
    sounding: SoundingQuery = None,
) -> PythonExport:
    """The runnable Python script that does what the app does for `action`, with the library (rule 10).

    The script makes exactly the library call, with the parameters, of the `h5`, `figure` or `h5-files` routes (one
    shared call description) and holds no absolute path: the user sets `project_dir`. `library_call` is the constant
    text of the call. The same path rules and constant errors as `h5` and `figure` apply; `inspect` and `figure`
    need `path` (missing is `422`), `scan` takes no `path` or selector (`409`), and a selector the file type lacks is `409`.
    """
    with _mapped():
        relative: str | None = (
            path if action == "scan" else None
        )  # a path is refused by the adapter
        file_type = None
        if action != "scan":
            if path is None:
                raise MissingPath
            root = service.root()
            file = service.resolve_file(path)
            file_type = await run_in_threadpool(classify_h5, file)
            relative = file.relative_to(root.path).as_posix()
        return build_export(action, relative, file_type, model, data_key, sounding)


@router.post("/close", response_model=CloseResponse, responses=_INVALID_REQUEST)
def close_project(service: Service) -> CloseResponse:
    """Close the open project. Idempotent."""
    with _mapped():
        service.close()
    return CloseResponse(closed=True)
