"""The data browser routes: observed data of a DATA file, alone or with a PRIOR, or through a POST file (plan "Data
browser", `docs/superpowers/plans/2026-11-03-data-browser.md`).

- `GET /api/project/data/summary` is a typed JSON model (`DataSummary`).
- `map`, `line`, `sounding` and `prior` answer raw little-endian float32 bytes with the compact JSON header
  `X-Array-Meta` (ADR-0007). `map` has the explore map's meta (`MapMeta`), `sounding` the explore sounding's
  (`SoundingMeta`, without model blocks), `line` a `LineMeta`, `prior` a `PriorDataMeta`.
- `path` is a DATA or a POST file of the project. A POST file names its DATA and PRIOR (`f5_data`, `f5_prior`, looked
  up as the explore routes do: relative to its folder, never by name). For a DATA file `prior` may name a PRIOR
  file of the project; for a POST file `prior` is refused (the constant `409`).
- Same rules as the explore routes: constant errors, no path or library text in a response, `Cache-Control:
  no-store`, sync routes (threadpool). This module never imports `integrate`.
"""

import threading
from collections.abc import Callable
from pathlib import Path, PurePosixPath
from typing import Annotated, Any

from fastapi import APIRouter, Query, Response
from fastapi.exceptions import RequestValidationError
from pydantic import BaseModel, ConfigDict, Field, StrictBool, StrictInt

from integrate_ui.adapter.data_arrays import (
    DEFAULT_REGION_CURVES,
    DEFAULT_REGION_POSTERIOR,
    MAX_REGION_CURVES,
    MAX_REGION_POSTERIOR,
    MAX_REGION_SOUNDINGS,
    DataSummary,
    RegionOutOfRange,
    data_line,
    data_map,
    data_prior,
    data_region,
    data_region_posterior,
    data_sounding,
    optional_in_contract,
    summarize_data,
)
from integrate_ui.adapter.post_arrays import meta_json
from integrate_ui.api.explore import _NAME, ARRAY_HEADER, _prior_finder
from integrate_ui.api.project import (
    _INVALID_REQUEST,
    _PATH_ERRORS,
    _RESPONSES,
    Service,
    _error,
    _mapped,
)
from integrate_ui.project.service import ProjectService

HEADER_TEXT = (
    "Compact JSON describing the body: dtype ('float32'), endianness ('little'), order ('C'), byteAlignment (4), "
    "shape, plus: map - the explore map's fields (columns, stride, n_total, clim, log, cmap, lut, label, "
    "colour_source); line - columns, line, data_id, n_data, noise_source; sounding - the explore sounding's fields "
    "(blocks d_obs, d_std, d_pred); prior - data_id, id_prior, n_data, quantiles, n_quantile_rows, nr_returned, "
    "prior_sample_seed, n_prior; region - RegionDataMeta (blocks curves, curve_index, obs_pct, n_valid, std_pct, "
    "noise_band, prior_pct); region/posterior - RegionPosteriorMeta (blocks post_pct, post_index, post_curves, "
    "post_curve_index). Never a path."
)

router = APIRouter(prefix="/project/data", tags=["data"], responses=_RESPONSES)

PathQuery = Annotated[
    str, Query(description="A DATA or POST HDF5 file of the project, relative to its root.")
]
PriorQuery = Annotated[
    str | None,
    Query(
        min_length=1,
        max_length=4096,
        description="A PRIOR file of the project, relative to its root (DATA files only).",
    ),
]
DataIdQuery = Annotated[
    int, Query(ge=1, le=99, description="The data type `/D{data}` (the library's 1-based id).")
]
_ABSENT = _error(
    409,
    "The file holds no observed data with the needed arrays (or the requested data type, gate, scalar, line, "
    "sounding or prior is not in it), or it could not be read.",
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


def _array(result: Any) -> Response:
    return Response(
        content=result.body,
        media_type="application/octet-stream",
        headers={
            ARRAY_HEADER: meta_json(result.meta),
            "Access-Control-Expose-Headers": ARRAY_HEADER,
            "Cache-Control": "no-store",
        },
    )


def _files(service: ProjectService, path: str, prior: str | None) -> tuple[Path, Any, Path | None]:
    file = service.resolve_file(path)
    chosen = service.resolve_file(prior) if prior is not None else None
    return file, _prior_finder(service, path), chosen


@router.get("/summary", response_model=DataSummary, responses=_COMMON)
def data_summary_route(
    service: Service, path: PathQuery, response: Response, prior: PriorQuery = None
) -> DataSummary:
    """Structure of the observed data: size, extent, lines, data types (with `id_prior` and whether the PRIOR's
    `/D{id_prior}` fits), which files were found, and the scalars a map can be coloured by."""
    response.headers["Cache-Control"] = "no-store"
    with _mapped():
        file, find, chosen = _files(service, path, prior)
        return summarize_data(file, find, chosen)


@router.get(
    "/map",
    response_class=Response,
    responses={**_binary("Float32 `[4, M]`: x, y, value, line_id."), **_COMMON},
)
def data_map_route(
    service: Service,
    path: PathQuery,
    prior: PriorQuery = None,
    data: Annotated[int | None, Query(ge=1, le=99, description="The data type `/D{data}`.")] = None,
    gate: Annotated[
        int | None, Query(ge=0, le=999, description="0-based data number (column of d_obs).")
    ] = None,
    scalar: Annotated[
        str | None, Query(pattern=_NAME, description="A scalar of the summary's `scalars`.")
    ] = None,
) -> Response:
    """One value per sounding: the observed data `d_obs[:, gate]` of `/D{data}` (`data=&gate=`), or a scalar
    (`scalar=`); exactly one of the two forms, else the constant `422`. Same body and header as the explore map;
    above 200,000 soundings every `stride`-th sounding."""
    if (scalar is None) == (data is None or gate is None) or (
        scalar is not None and (data is not None or gate is not None)
    ):
        raise RequestValidationError([])
    with _mapped():
        file, find, chosen = _files(service, path, prior)
        result = data_map(file, find, chosen, data_id=data, gate=gate, scalar=scalar)
    return _array(result)


@router.get(
    "/line",
    response_class=Response,
    responses={
        **_binary(
            "Float32 `[n, 3 + 2G]`: distance, elevation, sounding_index, G values of d_obs, G of d_std."
        ),
        **_COMMON,
    },
)
def data_line_route(
    service: Service,
    path: PathQuery,
    data: DataIdQuery,
    line: Annotated[int, Query(ge=0, le=2_000_000_000, description="A line id of the summary.")],
    prior: PriorQuery = None,
) -> Response:
    """The observed data of every sounding of one line, in file order (at most 20,000 soundings, else `409`).
    `d_std` is NaN when the file has no noise (`noise_source` 'none')."""
    with _mapped():
        file, find, chosen = _files(service, path, prior)
        result = data_line(file, find, chosen, data_id=data, line=line)
    return _array(result)


@router.get(
    "/sounding",
    response_class=Response,
    responses={
        **_binary(
            "Float32 blocks (`blocks` in `X-Array-Meta`): d_obs [G], d_std [G], d_pred [nr, G]."
        ),
        **_COMMON,
    },
)
def data_sounding_route(
    service: Service,
    path: PathQuery,
    data: DataIdQuery,
    index: Annotated[int, Query(ge=0, le=2_000_000_000, description="Sounding index.")],
    prior: PriorQuery = None,
    nr: Annotated[
        int, Query(ge=1, le=500, description="Accepted realizations (POST only; first of i_use).")
    ] = 100,
    nr_prior: Annotated[
        int,
        Query(
            ge=0,
            le=500,
            description="A merged POST (`f5_post_bin`) only: random realizations of the prior of the sounding's "
            "flight-height interval (block `d_prior`); other files take the prior curves from `prior`.",
        ),
    ] = 0,
) -> Response:
    """The observed data of one sounding; with a POST file also the data predicted by its first `nr` accepted
    realizations (`PRIOR/D{id_prior}[i_use[index, :nr]]`, as `plot_data_prior_post`) and its T, EV, CHI2.

    A merged POST (root attribute `f5_post_bin`, one posterior per flight-height interval with its prior in
    `f5_prior_data_bin`) is read through the sounding's interval: that posterior's `i_use` into that prior, never the
    first prior the merged file names in `f5_prior`. `bin`, `n_bins`, `bin_edges` in the meta say which interval."""
    with _mapped():
        file, find, chosen = _files(service, path, prior)
        result = data_sounding(
            file,
            find,
            chosen,
            data_id=data,
            index=index,
            nr=nr,
            nr_prior=nr_prior,
            sample_key=PurePosixPath(path).as_posix(),
        )
    return _array(result)


@router.get(
    "/prior",
    response_class=Response,
    responses={
        **_binary("Float32 `[3 + k, G]`: p5, p50, p95 of the PRIOR's data, then k realizations."),
        **_COMMON,
    },
)
def data_prior_route(
    service: Service,
    path: PathQuery,
    data: DataIdQuery,
    prior: PriorQuery = None,
    nr: Annotated[int, Query(ge=0, le=500, description="Random realizations to return.")] = 100,
) -> Response:
    """The PRIOR's data for `/D{data}` (its `/D{id_prior}`): per-data p5, p50, p95 over its first 5,000 rows and
    `nr` distinct random realizations, the same for every sounding (fetch once). No PRIOR is the constant `409`."""
    with _mapped():
        file, find, chosen = _files(service, path, prior)
        key = PurePosixPath(path).as_posix() + ("\0" + prior if prior else "")
        result = data_prior(file, find, chosen, data_id=data, nr=nr, sample_key=key)
    return _array(result)


# -- a region (the map's lasso or box) -------------------------------------------------------------------

SoundingIndex = Annotated[StrictInt, Field(ge=0, le=2_000_000_000)]


class RegionRequest(BaseModel):
    """The soundings of a region selected on the map (lasso or box) and the data type to show."""

    model_config = ConfigDict(extra="forbid", strict=True)

    path: str = Field(
        min_length=1,
        max_length=4096,
        description="A DATA or POST HDF5 file of the project, relative to its root.",
    )
    data: Annotated[StrictInt, Field(ge=1, le=99)] = Field(
        description="The data type `/D{data}` (the library's 1-based id)."
    )
    prior: str | None = Field(
        default=None,
        min_length=1,
        max_length=4096,
        description="A PRIOR file of the project, relative to its root (DATA files only).",
    )
    indices: list[SoundingIndex] = Field(
        min_length=1,
        max_length=MAX_REGION_SOUNDINGS,
        description="The selected soundings: 0-based file indices, any order, duplicates ignored. An index the "
        "file does not have, or a file of more than 2**24 soundings (indices are returned as float32), is the "
        "constant `422`.",
    )
    n_curves: Annotated[StrictInt, Field(ge=0, le=MAX_REGION_CURVES)] = Field(
        default=DEFAULT_REGION_CURVES,
        description="At most this many observed curves (a seeded random subsample of the selection).",
    )


class RegionPosteriorRequest(RegionRequest):
    """A region of a POST file: the posterior predicted data of a subsample of its soundings."""

    # `n_post_curves` and `percentiles` (2026-11-10) are optional in the contract until the web sends them
    model_config = ConfigDict(
        extra="forbid",
        strict=True,
        json_schema_extra=optional_in_contract("n_post_curves", "percentiles"),
    )

    max_soundings: Annotated[StrictInt, Field(ge=1, le=MAX_REGION_POSTERIOR)] = Field(
        default=DEFAULT_REGION_POSTERIOR,
        description="At most this many soundings (a seeded random subsample) give the posterior band; "
        "`n_curves` plays no part here.",
    )
    nr: Annotated[StrictInt, Field(ge=1, le=500)] = Field(
        default=100,
        description="Accepted realizations per sounding (the first of `i_use`, as the sounding route) behind "
        "the percentiles.",
    )
    n_post_curves: Annotated[StrictInt, Field(ge=0, le=MAX_REGION_POSTERIOR)] = Field(
        default=0,
        description="Default 0. At most this many posterior predicted realizations (blocks `post_curves`, "
        "`post_curve_index`), from the soundings `/data/region` draws for its curves with `n_curves` equal to "
        "this, split evenly (`divmod`), the first accepted realizations of each.",
    )
    percentiles: StrictBool = Field(
        default=True,
        description="Default true. False skips the per-sounding medians and their percentiles (no `post_pct`, "
        "`post_index`; `max_soundings` and `nr` play no part). False with `n_post_curves` 0 is the constant "
        "`422`.",
    )


# At most two region reads at a time (they read up to ~160 MB and decompress whole PRIOR arrays); a third request
# waits for a slot, so a burst of lasso selections cannot exhaust memory or starve the threadpool's other routes.
REGION_SLOTS = threading.BoundedSemaphore(2)


def _region_result(call: Callable[[], Any]) -> Response:
    """Run a region read in one of the `REGION_SLOTS` under the constant errors; an index outside the file (or a
    file of more than 2**24 soundings) is the constant `422`."""
    out_of_range = False
    with REGION_SLOTS, _mapped():
        try:
            result = call()
        except RegionOutOfRange:
            out_of_range = True
    if out_of_range:
        raise RequestValidationError([])
    return _array(result)


@router.post(
    "/region",
    response_class=Response,
    responses={
        **_binary(
            "Float32 blocks (`blocks` in `X-Array-Meta`, `RegionDataMeta`): curves [k, G], curve_index [k], "
            "obs_pct [3, G], n_valid [G], std_pct [3, G] and noise_band [2, G] (with noise), prior_pct [3, G] "
            "(with a fitting PRIOR)."
        ),
        **_COMMON,
    },
)
def data_region_route(service: Service, body: RegionRequest) -> Response:
    """All the observed data of the soundings selected on the map (lasso or box).

    - `curves [k, G]`: `d_obs` of `k = min(n_curves, n_stats)` soundings drawn at random (seed `seed` in the meta,
      from the path, the data type and the sorted distinct indices: the same request draws the same curves),
      sorted by sounding index; `curve_index [k]` their indices. `k` is also capped at 500,000 values.
    - `obs_pct [3, G]`: p5, p50, p95 of `d_obs` over the `n_stats` soundings (NaN ignored), `n_valid [G]` their
      finite values per data number. `n_stats` is every selected sounding, unless `selected x G` exceeds 20 million
      values: then a seeded random subsample of `20,000,000 / G` soundings (`stats_subsampled` true).
    - `std_pct [3, G]`: the same of `d_std` (or the square root of the diagonal of `Cd`), and `noise_band [2, G]`:
      lower and upper edge `obs_pct[1] -/+ 2 * std_pct[1]` (draw it as is); both left out when the data type has no
      noise (`noise_source` 'none').
    - `prior_pct [3, G]`: the `/data/prior` percentiles of the PRIOR's `/D{id_prior}` (its first 5,000
      realizations, `prior_source` 'first_rows'): the `prior` file for a DATA file, the POST's own PRIOR otherwise.
      Left out without a fitting PRIOR (`none`) and for a merged posterior, whose prior differs per flight-height
      interval (`merged`).

    `log` says to draw y on a log axis (positive over >= 2 decades, the data map's rule). At most two region
    requests are read at a time; a third waits."""
    key = PurePosixPath(body.path).as_posix()

    def call() -> Any:
        file, find, chosen = _files(service, body.path, body.prior)
        return data_region(
            file,
            find,
            chosen,
            data_id=body.data,
            indices=body.indices,
            n_curves=body.n_curves,
            sample_key=key,
        )

    return _region_result(call)


@router.post(
    "/region/posterior",
    response_class=Response,
    responses={
        **_binary(
            "Float32 blocks (`blocks` in `X-Array-Meta`, `RegionPosteriorMeta`): post_pct [3, G], post_index [m] "
            "(with `percentiles`), then post_curves [n, G], post_curve_index [n] (with `n_post_curves` > 0)."
        ),
        **_COMMON,
    },
)
def data_region_posterior_route(service: Service, body: RegionPosteriorRequest) -> Response:
    """The posterior predicted data of a region of a POST file (any other file, or a `prior`, is the constant
    `409`).

    At most `max_soundings` of the selected soundings are drawn at random (the seed of `/data/region`). For each,
    the median over its first `nr` accepted realizations of the predicted data `PRIOR/D{id_prior}[i_use[i, :nr]]`,
    exactly as `/data/sounding` reads them (a merged posterior through the sounding's flight-height interval);
    `post_pct [3, G]` is the p5, p50, p95 across those medians and `post_index [m]` the soundings that had
    predicted data (`n_post_soundings`; 0 is a `200` with NaN percentiles). `percentiles` false leaves both out.

    `n_post_curves` > 0 adds `post_curves [n, G]`: at most `n_post_curves` predicted realizations (fewer when
    `n_post_curves x G` exceeds 500,000 values) from the `m` soundings `/data/region` draws for its curves with
    `n_curves = n_post_curves` (same seed, same draw: same soundings). `q, r = divmod(n_post_curves, m)`: the k-th
    of them (by index) gives its first `q + 1` (k < r) or `q` accepted realizations `PRIOR/D{id_prior}[i_use[i, :q_k]]`,
    read as `/data/sounding` reads them (all of them when `i_use` has fewer columns; none without predicted data, not
    refilled). Rows by sounding index, then `i_use` column; `post_curve_index [n]` is each row's sounding. A region of
    one sounding gives exactly `/data/sounding?nr=n_post_curves` `d_pred`. The meta's `n_post_curves`,
    `n_post_curve_soundings`, `per_sounding_min`, `per_sounding_max` describe the rows returned. `percentiles` false
    with `n_post_curves` 0 is the constant `422`."""
    if not body.percentiles and body.n_post_curves == 0:
        raise RequestValidationError([])
    key = PurePosixPath(body.path).as_posix()

    def call() -> Any:
        file, find, chosen = _files(service, body.path, body.prior)
        return data_region_posterior(
            file,
            find,
            chosen,
            data_id=body.data,
            indices=body.indices,
            max_soundings=body.max_soundings,
            nr=body.nr,
            n_post_curves=body.n_post_curves,
            percentiles=body.percentiles,
            sample_key=key,
        )

    return _region_result(call)
