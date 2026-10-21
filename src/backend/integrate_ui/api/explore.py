"""The explore routes: the arrays of a posterior (POST) file for the map and section views (plan "Explore, slice 1").

- `GET /api/project/explore/summary` is a normal typed JSON model (`ExploreSummary`).
- `GET /api/project/explore/map` and `.../section` answer raw bytes (`application/octet-stream`: little-endian
  float32, C order, ADR-0007) with the description of the array and of its colours in the compact JSON header
  `X-Array-Meta` (`MapMeta`, `SectionMeta` in `adapter/post_arrays.py`). They are sync routes (threadpool).
- Same rules as the other file routes: the path is project-relative (`ProjectService.resolve_file`), errors are the
  constant bodies of `api/project.py`, no response carries a path, the library or h5py text, `Cache-Control:
  no-store`. A valid query for something the file does not hold is the constant `409`; a malformed one the
  constant `422`.
- The PRIOR named by `f5_prior` is looked up next to the POST file (as given, then with `.h5`) through
  `resolve_file`, so it must be a regular file inside the project without a symlink on the way.

This module never imports `integrate`.
"""

import contextlib
from pathlib import Path, PurePosixPath
from typing import Annotated, Any

from fastapi import APIRouter, Query, Response
from fastapi.exceptions import RequestValidationError

from integrate_ui.adapter.post_arrays import (
    ExploreSummary,
    FindPrior,
    explore_map,
    explore_section,
    explore_sounding,
    summarize,
)
from integrate_ui.api.project import (
    _INVALID_REQUEST,
    _PATH_ERRORS,
    _RESPONSES,
    Service,
    _error,
    _mapped,
)
from integrate_ui.project.service import ProjectService

ARRAY_HEADER = "X-Array-Meta"
HEADER_TEXT = (
    "Compact JSON describing the body: dtype ('float32'), endianness ('little'), order ('C'), byteAlignment (4), "
    "shape, columns, clim [low, high], log (bool), cmap (name), lut (256 '#rrggbb' colours of the library "
    "colormap), label, colour_source, plus stride and n_total (map: point i is sounding i * stride of the file) "
    "or line, n_layers, z and z_source (section: columns after the named ones are the layer values) or blocks "
    "[{name, offset in float32 elements, shape}] with data_found, prior_found, has_stats and the scalars of the "
    "sounding (sounding). Never a path."
)

router = APIRouter(prefix="/project/explore", tags=["explore"], responses=_RESPONSES)

PathQuery = Annotated[
    str, Query(description="A POST (posterior) HDF5 file of the project, relative to its root.")
]
_NAME = r"^[A-Za-z][A-Za-z0-9_]{0,31}$"
ScalarQuery = Annotated[
    str | None,
    Query(
        pattern=_NAME, description="A per-sounding scalar of the summary's `scalars` (map only)."
    ),
]
ModelQuery = Annotated[
    int | None,
    Query(ge=1, le=99, description="The model `/M{model}` (the library's 1-based index)."),
]
StatQuery = Annotated[
    str | None, Query(pattern=_NAME, description="A statistic of the model, e.g. `Median`.")
]
LayerQuery = Annotated[
    int | None, Query(ge=0, le=100_000, description="0-based layer of the model (map only).")
]
LineQuery = Annotated[int, Query(ge=0, le=2_000_000_000, description="A line id of the summary.")]

_ABSENT = _error(
    409,
    "The file is not a posterior with the needed arrays (or the requested scalar, model, statistic, layer or "
    "line is not in it), or it could not be read.",
)
_COMMON = {
    **_PATH_ERRORS,
    **_INVALID_REQUEST,
    **_ABSENT,
    **_error(415, "The file is not an HDF5 file."),
    **_error(503, "The INTEGRATE library cannot be imported."),
}


def _binary(description: str) -> dict[int | str, dict[str, Any]]:
    return {
        200: {
            "description": description,
            "content": {
                "application/octet-stream": {"schema": {"type": "string", "format": "binary"}}
            },
            "headers": {ARRAY_HEADER: {"description": HEADER_TEXT, "schema": {"type": "string"}}},
        }
    }


def _prior_finder(service: ProjectService, relative: str) -> FindPrior:
    """`find_prior(f5_prior) -> real path | None`: next to the POST file, as written and with `.h5`."""
    folder = PurePosixPath(relative).parent

    def find(name: str) -> Path | None:
        found: Path | None = None
        for candidate in (name, f"{name}.h5"):
            with contextlib.suppress(
                Exception
            ):  # not found, outside, a symlink, not a regular file
                found = service.resolve_file((folder / candidate).as_posix())
                break
        return found

    return find


def _invalid() -> RequestValidationError:
    return RequestValidationError([])  # the app answers the constant 422 body


def _array(result: Any) -> Response:
    return Response(
        content=result.body,
        media_type="application/octet-stream",
        headers={
            ARRAY_HEADER: result.meta.model_dump_json(),
            "Access-Control-Expose-Headers": ARRAY_HEADER,
            "Cache-Control": "no-store",
        },
    )


@router.get("/summary", response_model=ExploreSummary, responses=_COMMON)
def explore_summary_route(service: Service, path: PathQuery, response: Response) -> ExploreSummary:
    """Structure of a posterior for the explore views: size, extent, lines, scalars, models, depths.

    Reads coordinates and line numbers only (never a statistics array). `models[].depth` comes from the PRIOR named
    by the file's `f5_prior` when it is a regular file inside the project, else `source` is `none`.
    """
    response.headers["Cache-Control"] = "no-store"
    with _mapped():
        file = service.resolve_file(path)
        return summarize(file, _prior_finder(service, path))


@router.get(
    "/map",
    response_class=Response,
    responses={**_binary("Float32 `[4, M]`: x, y, value, line_id."), **_COMMON},
)
def explore_map_route(
    service: Service,
    path: PathQuery,
    scalar: ScalarQuery = None,
    model: ModelQuery = None,
    stat: StatQuery = None,
    layer: LayerQuery = None,
) -> Response:
    """One value per sounding at its coordinates: a scalar (`scalar=`), or a statistic at a layer
    (`model=&stat=&layer=`); exactly one of the two forms, else a constant `422`.

    Raw little-endian float32, shape `[4, M]` (rows `x, y, value, line_id`), `X-Array-Meta` as documented. Above
    200,000 soundings the server takes every `stride`-th sounding; point `i` is sounding `i * stride` of the file.
    NaN marks a missing value. Colours (`lut`, `clim`, `log`) are the library's for this kind of data.
    """
    by_scalar = scalar is not None
    by_statistic = None not in (model, stat, layer)
    if by_scalar == by_statistic or (
        by_scalar and any(v is not None for v in (model, stat, layer))
    ):
        raise _invalid()
    with _mapped():
        file = service.resolve_file(path)
        result = explore_map(
            file,
            _prior_finder(service, path),
            scalar=scalar,
            model=model,
            stat=stat,
            layer=layer,
        )
    return _array(result)


@router.get(
    "/section",
    response_class=Response,
    responses={
        **_binary(
            "Float32 `[n, 3 + L]`: distance, elevation, sounding_index, then L layer values."
        ),
        **_COMMON,
    },
)
def explore_section_route(
    service: Service,
    path: PathQuery,
    line: LineQuery,
    model: Annotated[int, Query(ge=1, le=99, description="The model `/M{model}`.")],
    stat: Annotated[
        str, Query(pattern=_NAME, description="A statistic of the model, e.g. `Median`.")
    ],
) -> Response:
    """The soundings of one line, in file order, with all layers of one statistic.

    Raw little-endian float32, shape `[n, 3 + L]`: `distance` (m, cumulative euclidean), `elevation` (m, NaN when
    absent), `sounding_index` (index into the file), then the `L` layer values. At most 20,000 soundings and 1,000
    layers (else `409`). `X-Array-Meta` carries `z` (layer depths from the PRIOR, or null) and the colours.
    """
    with _mapped():
        file = service.resolve_file(path)
        result = explore_section(
            file, _prior_finder(service, path), line=line, model=model, stat=stat
        )
    return _array(result)


@router.get(
    "/sounding",
    response_class=Response,
    responses={
        **_binary(
            "Float32 blocks (see `blocks` in `X-Array-Meta`): d_obs [G], d_std [G], d_pred [nr, G], models [nr, L], "
            "post_median [L], post_std [L], z [L]; blocks whose source is missing are left out."
        ),
        **_COMMON,
    },
)
def explore_sounding_route(
    service: Service,
    path: PathQuery,
    index: Annotated[
        int, Query(ge=0, le=2_000_000_000, description="Sounding index in the POST file.")
    ],
    nr: Annotated[
        int, Query(ge=1, le=500, description="Accepted realizations to return (first of i_use).")
    ] = 100,
    model: Annotated[int, Query(ge=1, le=99, description="The model `/M{model}`.")] = 1,
) -> Response:
    """The observed data with its noise, the data predicted by the accepted prior realizations, their models and
    the posterior statistic for ONE sounding, as the library's `plot_data_prior_post` reads them.

    One raw little-endian float32 body; `X-Array-Meta.blocks` lists `{name, offset (float32 elements), shape}`.
    The DATA and PRIOR files are those named by the POST file (`f5_data`, `f5_prior`) next to it; when one is not
    found inside the project the blocks that need it are left out and `data_found` / `prior_found` are false
    (still 200). Realizations are `i_use[index, :nr]` in stored order (duplicates kept), clipped so that the body
    stays near 2 MB (`nr_returned` says how many). An index outside the file is the constant `409`.
    """
    with _mapped():
        file = service.resolve_file(path)
        result = explore_sounding(
            file, _prior_finder(service, path), index=index, nr=nr, model=model
        )
    return _array(result)
