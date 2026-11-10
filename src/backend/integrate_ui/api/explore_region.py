"""`POST /api/project/explore/region`: the posterior with depth of the soundings of a region selected on the
Explore map (design contract `docs/design/explore-region.md` §4).

Raw little-endian float32 blocks with the compact JSON header `X-Array-Meta` (`ExploreRegionMeta`, ADR-0007), as
the data browser's `POST /api/project/data/region`: the same request shape (project-relative path, file sounding
indices in the JSON body), the same seeded subsampling, the same two read slots (`api.data.REGION_SLOTS`) and the
same constant errors (an index the file does not have is the constant `422`). This module never imports
`integrate`.
"""

from pathlib import PurePosixPath
from typing import Annotated, Any

from fastapi import APIRouter, Response
from pydantic import BaseModel, ConfigDict, Field, StrictBool, StrictInt

from integrate_ui.adapter.data_arrays import MAX_REGION_SOUNDINGS
from integrate_ui.adapter.post_region import ValueStat, explore_region
from integrate_ui.api.data import SoundingIndex, _region_result
from integrate_ui.api.explore import ARRAY_HEADER, _prior_finder
from integrate_ui.api.project import (
    _INVALID_REQUEST,
    _PATH_ERRORS,
    _RESPONSES,
    NO_POSTERIOR_STATS_DETAIL,
    Service,
    _error,
)

MAX_SEED = 2**53 - 1  # a JSON-safe integer

HEADER_TEXT = (
    "Compact JSON `ExploreRegionMeta` (see components.schemas): dtype ('float32'), endianness ('little'), order "
    "('C'), byteAlignment (4), blocks [{name, offset in float32 elements, shape}], the statistic used (stat, "
    "stat_fallback), kind, label, n_layers, z, z_source, the colours (clim, log, cmap, lut, colour_source; classes "
    "of a discrete model), unc_source, log_base, quantiles, the counts (n_selected, n_stats, stats_subsampled, "
    "n_curves, n_outside, n_outside_stats, outside_subsampled), seed, prior_file, prior_found_by. Never a path "
    "other than the project-relative prior_file."
)

router = APIRouter(prefix="/project/explore", tags=["explore"], responses=_RESPONSES)


class ExploreRegionRequest(BaseModel):
    """The soundings of a region selected on the Explore map (lasso, box, value range or Decision's coherent
    area) and the model whose posterior is summarised with depth."""

    model_config = ConfigDict(extra="forbid", strict=True)

    path: str = Field(
        min_length=1,
        max_length=4096,
        description="A POST (posterior) HDF5 file of the project, relative to its root.",
    )
    model: Annotated[StrictInt, Field(ge=1, le=99)] = Field(
        description="The model `/M{model}` (the library's 1-based index)."
    )
    stat: ValueStat | None = Field(
        default=None,
        description="The per-sounding statistic of a continuous model whose spread across the region is shown; "
        "absent = `HarmonicMean`. A statistic the file lacks falls back to `Median`, `Mean`, `LogMean` (the first "
        "present; `stat` and `stat_fallback` in the meta say which). Ignored for a discrete model (its `P`).",
    )
    soundings: list[SoundingIndex] = Field(
        min_length=1,
        max_length=MAX_REGION_SOUNDINGS,
        description="The selected soundings: 0-based file indices (map point index x map stride), any order, "
        "duplicates ignored. Empty, an index the file does not have, or a file of more than 2**24 soundings "
        "(indices travel as float32) is the constant `422`.",
    )
    compare: StrictBool = Field(
        default=True,
        description="Also summarise the file's other soundings (the outside blocks `out_*`).",
    )
    seed: Annotated[StrictInt, Field(ge=0, le=MAX_SEED)] | None = Field(
        default=None,
        description="Seed of every subsample (statistics, curves, outside); absent = derived from the path, the "
        "model and the sorted distinct soundings (the same request draws the same soundings). Returned in the "
        "meta.",
    )


_COMMON = {
    **_PATH_ERRORS,
    **_INVALID_REQUEST,
    **_error(
        409,
        "The file is not a posterior with the needed arrays, or could not be read (constant body); a model "
        f"without statistics is the constant `{NO_POSTERIOR_STATS_DETAIL}`.",
    ),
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


@router.post(
    "/region",
    response_class=Response,
    responses={
        **_binary(
            "Float32 blocks (`blocks` in `X-Array-Meta`, `ExploreRegionMeta`). Continuous: value_pct [3, L], "
            "n_valid [L], curves [k, L], curve_index [k], unc_pct [3, L] (with LogStd or Std), out_value_pct [3, L], "
            "out_n_valid [L], out_unc_pct [3, L] (with the outside). Discrete: p_mean [C, L], region_mode [L], "
            "n_valid [L], unc_pct [3, L] (with Entropy), out_p_mean [C, L], out_mode [L], out_n_valid [L], "
            "out_unc_pct [3, L]."
        ),
        **_COMMON,
    },
)
def explore_region_route(service: Service, body: ExploreRegionRequest) -> Response:
    """The posterior with depth of the soundings selected on the map: aggregation over the region's soundings of
    the per-sounding arrays `integrate_posterior_stats` stored in the POST file (no new statistic per sounding).

    Continuous model (`kind` 'continuous'):
    - `value_pct [3, L]`: `np.nanpercentile(rows, [5, 50, 95], axis=0)` of `/M{model}/{stat}` over the `n_stats`
      soundings, `n_valid [L]` their finite values per layer;
    - `curves [k, L]`: the rows of `k <= 200` of those soundings drawn at random (seed `seed`), sorted by index,
      `curve_index [k]` their file indices;
    - `unc_pct [3, L]`: the same percentiles of `/M{model}/LogStd` (std of log10, decades), else `/M{model}/Std`
      (`unc_source`); absent, and `unc_source` null, when the file has neither.

    Discrete model (`kind` 'categorical', `classes` in the order of `P`'s class axis):
    - `p_mean [C, L]`: `np.nanmean(rows, axis=0)` of `/M{model}/P` (the share of the region's accepted
      realizations in each class), `region_mode [L]` the class id of its arg-max per layer (the first on ties),
      `n_valid [L]` the soundings with a probability per layer;
    - `unc_pct [3, L]`: the percentiles of `/M{model}/Entropy` (absent without it).

    With `compare` (default) the same blocks prefixed `out_` (`out_mode` for the mode, no curves) summarise the
    file's soundings NOT in the region (`n_outside`); left out when there are none.

    `n_stats` is every selected sounding while `selected x width <= 20,000,000` values (`width` = L, or C x L for
    `P`); above, a seeded random subsample (`stats_subsampled`); the outside likewise (`n_outside_stats`,
    `outside_subsampled`). Only those rows are read, in sorted chunks. A model without statistics (or without `P`)
    is the constant `409` `no posterior statistics for this model: run integrate_posterior_stats`; a file that is not
    a posterior the constant `409`. At most two region requests (this one and the data browser's) are read at a
    time; a third waits."""
    key = PurePosixPath(body.path).as_posix()

    def call() -> Any:
        file = service.resolve_file(body.path)
        return explore_region(
            file,
            _prior_finder(service, body.path),
            model=body.model,
            soundings=body.soundings,
            stat=body.stat,
            compare=body.compare,
            seed=body.seed,
            sample_key=key,
        )

    return _region_result(call)
