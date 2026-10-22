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
    "colormap; for kind 'categorical' one colour per entry of the classes' colormap, value v maps to "
    "lut[min(n - 1, floor((v - clim[0]) / (clim[1] - clim[0]) * n))]), label, colour_source, kind ('continuous' or "
    "'categorical'), classes ([{id, name, colour}] of a categorical array), plus stride and n_total (map: point i is sounding i * stride of the file) "
    "or line, n_layers, z and z_source (section: columns after the named ones are the layer values) or blocks "
    "[{name, offset in float32 elements, shape}] with data_found, prior_found, has_stats and the scalars of the "
    "sounding (sounding; it also carries clim, log, cmap, lut, colour_source of its model). "
    "colour_defined_in_prior, clim_defined, cmap_defined say whether the PRIOR's /M{k} defines the colour scale "
    "(false: library default or data range). Never a path."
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
# declared `int` (default `None`, so optional): the generated client type is `number`, not `number | null`, which keeps
# the web's `Record<string, string | number>` query builders valid
ClassQuery = Annotated[
    int,
    Query(
        ge=0,
        le=1_000_000,
        description="A class id of a discrete model (its `class_ids`): required with `stat=P`, refused otherwise.",
    ),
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


def _check_class(stat: str | None, class_id: int | None) -> None:
    """`class_id` goes with `stat=P` and only with it: anything else is a malformed query (constant 422)."""
    if (stat == "P") != (class_id is not None):
        raise _invalid()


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
    class_id: ClassQuery = None,  # type: ignore[assignment]
) -> Response:
    """One value per sounding at its coordinates: a scalar (`scalar=`), or a statistic at a layer
    (`model=&stat=&layer=`); exactly one of the two forms, else a constant `422`.

    For a discrete model (summary `is_discrete`) `stat` is `Mode`, `Entropy` or `P`; `P` needs `class_id`, which is
    refused with any other statistic and with `scalar=` (constant `422`); an unknown class id is the constant `409`.

    Raw little-endian float32, shape `[4, M]` (rows `x, y, value, line_id`), `X-Array-Meta` as documented. Above
    200,000 soundings the server takes every `stride`-th sounding; point `i` is sounding `i * stride` of the file.
    NaN marks a missing value. Colours (`lut`, `clim`, `log`) are the library's for this kind of data.
    """
    by_scalar = scalar is not None
    by_statistic = None not in (model, stat, layer)
    if by_scalar == by_statistic or (
        by_scalar and any(v is not None for v in (model, stat, layer, class_id))
    ):
        raise _invalid()
    _check_class(stat, class_id)
    with _mapped():
        file = service.resolve_file(path)
        result = explore_map(
            file,
            _prior_finder(service, path),
            scalar=scalar,
            model=model,
            stat=stat,
            layer=layer,
            class_id=class_id,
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
    class_id: ClassQuery = None,  # type: ignore[assignment]
) -> Response:
    """The soundings of one line, in file order, with all layers of one statistic.

    Raw little-endian float32, shape `[n, 3 + L]`: `distance` (m, cumulative euclidean), `elevation` (m, NaN when
    absent), `sounding_index` (index into the file), then the `L` layer values. At most 20,000 soundings and 1,000
    layers (else `409`). `X-Array-Meta` carries `z` (layer depths from the PRIOR, or null) and the colours.

    For a discrete model `stat` is `Mode` (class ids, `kind: categorical`, `lut` = the classes' colours, `classes`),
    `Entropy` (0..1) or `P` with the required `class_id` (probability of that class, 0..1). An unknown class id or
    a statistic the model does not hold is the constant `409`; `class_id` without `stat=P` (or `P` without it) `422`.
    """
    _check_class(stat, class_id)
    with _mapped():
        file = service.resolve_file(path)
        result = explore_section(
            file, _prior_finder(service, path), line=line, model=model, stat=stat, class_id=class_id
        )
    return _array(result)


@router.get(
    "/sounding",
    response_class=Response,
    responses={
        **_binary(
            "Float32 blocks (see `blocks` in `X-Array-Meta`): d_obs [G], d_std [G], d_pred [nr, G], models [nr, L], "
            "post_median [L], post_std [L], z [L], d_prior [nr_prior, G] last (a discrete model: post_mode [L], post_entropy [L], post_p [classes, L] "
            "instead of post_median and post_std, kind 'categorical', classes); blocks whose source is missing are left out."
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
    nr_prior: Annotated[
        int,
        Query(
            ge=0,
            le=500,
            description="Random PRIOR realizations (`/D1` rows) for the block `d_prior`; 0 = none.",
        ),
    ] = 100,
) -> Response:
    """The observed data with its noise, the data predicted by the accepted prior realizations, their models and
    the posterior statistic for ONE sounding, as the library's `plot_data_prior_post` reads them.

    One raw little-endian float32 body; `X-Array-Meta.blocks` lists `{name, offset (float32 elements), shape}`.
    The DATA and PRIOR files are those named by the POST file (`f5_data`, `f5_prior`) next to it; when one is not
    found inside the project the blocks that need it are left out and `data_found` / `prior_found` are false
    (still 200). Realizations are `i_use[index, :nr]` in stored order (duplicates kept), clipped so that the body
    stays near 2 MB (`nr_returned` says how many). An index outside the file is the constant `409`.

    A discrete model (`kind: categorical`, `classes` in the meta) returns its class ids in `models` and the stored
    `Mode`, `Entropy` and `P` rows as `post_mode`, `post_entropy`, `post_p` (classes on the first axis, in the order
    of the PRIOR's `class_id`) instead of the median and std blocks.

    The last block `d_prior [nr_prior_returned, G]` is a random sample of the PRIOR's `/D1` rows (as the library's
    "d_prior" lines): distinct rows, the same sample for the same request (`prior_sample_seed` in the meta, derived
    from the POST path, the PRIOR's size and mtime, the sounding and `nr_prior`), clipped to the prior size and the
    body size cap; omitted (`nr_prior_returned` 0) when the PRIOR or its `/D1` is missing or does not fit `d_obs`.
    """
    with _mapped():
        file = service.resolve_file(path)
        result = explore_sounding(
            file,
            _prior_finder(service, path),
            index=index,
            nr=nr,
            model=model,
            nr_prior=nr_prior,
            sample_key=PurePosixPath(path).as_posix(),
        )
    return _array(result)
