"""The adapter side of a probability-query job: validation and cost estimate before the start, the worker command
line and environment, and the probability map served from a finished job (AGENT.md rules 1, 3, 9).

The library runs only in `adapter/query_worker.py` (a worker process). Here h5py reads shapes and attributes, never
arrays of the PRIOR; the map reads coordinates the way `explore/map` does and colours P as `explore/map?stat=P`
does (the library's own `get_colormap_and_limits('temperature')`, clim 0..1; the library has no map for a
probability). Importable without `integrate`, `h5py` or `numpy` (loaded lazily).

Cost estimate (`COST`): the library loads the whole `/M{im}` array of every model the query uses and `i_use`, then
loops over the soundings. Seconds = fixed + bytes / read rate + N x constraints x (per-sounding overhead + n_post x
layers x per-cell cost) + N x first_occurrence constraints x n_post x per-realization cost (a Python loop in the
library, about 15 times slower than the vectorised cumulative mode). The constants are MEASURED (see `COST`) and give
a range, not a promise.

Soundings "not inverted in this run" (ADR-0015, design inversion-rejection §8): every plan reads, once, which
soundings of the POST were inverted with THE helper of the explore and data routes (`post_arrays.inverted_soundings`:
the subset an integrate-ui run recorded, else a finite `/T`) and keeps the mask (`QueryPlan.inverted`, None = all).
The registry hands it to the worker as `inverted.npy` (`save_inverted`), which leaves those soundings out: NaN in P,
never part of a region (NaN is never added by the library's growth; a seed there is refused, `SeedNotInverted`),
outside every volume mask, no 3D column. A posterior with no inverted sounding is refused (`NothingInverted`).

`voronoi3d` jobs (`plan_voronoi3d`): the library's `post_to_voronoi_columns` reads the whole `/M{im}/{key}` array
of the POST file, the coordinates and elevations of the DATA file and the depth grid (attribute `x`) of the PRIOR's
`/M{im}`, then builds one shapely Voronoi cell per selected sounding. The plan finds the DATA and PRIOR files with
explore's resolver (`find_prior`, `_usable_file`) and the worker passes those files explicitly (`f_data_h5`,
`f_prior_h5`), never the raw attribute path. Its size: columns about ceil(N / stride), layers as the library
counts them (`voronoi_layers`), layer cells = columns x layers; above `VORONOI_MAX_LAYER_CELLS` a start is
refused, and `suggested_stride` keeps the cells within `VORONOI_DEFAULT_LAYER_CELLS` (the design target). With
a named `uncertainty_stat` the POST file holds under `/M{im}`, the library reads it whole in a second call, so its
bytes count in `post_bytes`, the limit and the seconds, and the transfer has 4 more bytes per layer cell (the block
`uncertainty`); one the file does not hold is not refused and counts nothing (no second call, no block). `auto` is
resolved by the worker after the first call (its `is_discrete` and `log`, `library_calls.resolve_uncertainty_stat`);
the plan only knows which of `Entropy`, `LogStd`, `Std` exist and counts, conservatively, the largest of them (no
second call when none exists).

`voronoi3d_vtu` jobs (`plan_vtu`): the library's grid (`voronoi_columns_to_grid`, pyvista) of a finished voronoi3d
job's columns, saved as `.vtu` by a worker (never in the server process). Its size is the parent's `n_wedges`; the
memory, file size and seconds per wedge are MEASURED (`VORONOI_VTU_*`, `COST["per_vtu_wedge"]`), and the cap
(`vtu_max_wedges`) is `VORONOI_MAX_VTU_WEDGES`, lowered on a machine whose memory would not hold it.
"""

import importlib
import os
import re
import sys
from collections.abc import Callable
from dataclasses import dataclass, field, replace
from pathlib import Path, PurePosixPath
from typing import Any

from integrate_ui.adapter.demo_data import NETWORK_ENVIRONMENT
from integrate_ui.adapter.h5 import _check_signature, _clean_text, _has_external_link
from integrate_ui.adapter.library_calls import voronoi_key
from integrate_ui.adapter.post_arrays import (
    COLUMNS_MAP,
    MAX_MAP_POINTS,
    ArrayResult,
    FindPrior,
    MapMeta,
    NotPosterior,
    _Colours,
    _colours,
    _dataset,
    _geometry,
    _info,
    _is_vector,
    _kind_of,
    _meta_fields,
    _run,
    _text,
    _usable_file,
    _vector,
    class_of_probability,
    inverted_soundings,
)
from integrate_ui.jobs.models import MaskMeta, QueryMetric, QuerySpec, Voronoi3dParams

DEFAULT_MAX_BYTES = 4 * 1024**3
DEFAULT_TIMEOUT_SECONDS = 900.0
SECONDS_MARGIN = (
    0.5,
    2.5,
)  # low/high factor around the model: the depth window, true runs and caches vary

# Measured 2026-10-21 on an AMD Ryzen 7 PRO 6860Z (16 threads), 30 GB RAM, Linux 7.0, Python 3.13, one worker, warm
# file cache, on the library examples `gallery/30_data/POST_type0.h5` (11693 soundings, 1000 realizations, 91 layers,
# float32 PRIOR) and the 300-sounding discrete fixture: a worker for 300 soundings takes 1.7 s (start + library
# import), 1 cumulative constraint on POST_type0 2.7 s (3 constraints 4.4 s, no depth window limit 1.9 s of loop),
# first_occurrence 40 s. The loop alone: 0.09 ms per sounding for one constraint in a 0-30 m window. A percentile
# metric adds 0.03 ms per sounding; `find_coherent_area` takes 0.55 s for 11693 soundings and 8.5 s for 155820 (SAMSOE).
COST = {
    "fixed": 1.7,
    "read_bytes_per_second": 3e8,
    "per_sounding": 1.5e-5,
    "per_cell": 1.4e-9,
    "per_first_occurrence": 3.2e-6,
    "per_percentile": 3.0e-5,  # `np.percentile` per sounding on top of the metric (query with `metric`)
    "per_region_sounding": 5.7e-5,  # Voronoi + concave hull + edge filter of `find_coherent_area`
    # `post_to_voronoi_columns`, measured 2026-11-02 on a 66,870-sounding x 126-layer POST file: 0.18 s for every
    # 5th sounding and 2nd layer (13k columns), 0.78 s at full resolution; the cost is the shapely Voronoi per
    # column, plus writing the columns and the wire body (about 12 bytes per layer cell)
    "per_voronoi_column": 1.2e-5,
    "per_voronoi_cell": 1.5e-8,
    # `voronoi_columns_to_grid` + `grid.save` (.vtu), measured 2026-11-02 (same machine, one worker): Marokko
    # POST.h5 every 6th sounding 8.5 M wedges 2.6 s + 6.0 s, every sounding 48.9 M wedges 14.9 s + 33.7 s;
    # synthetic columns 3.2 M / 12.9 M / 54 M wedges alike (about 1.0-1.1 microseconds per wedge in all)
    "per_vtu_wedge": 1.1e-6,
}

# The default budget follows the 3D design target (docs/design/view-3d.md §0: about 100,000 prisms; qa measured the
# interactive frame times near budget at about 100,000 layer cells). `suggested_stride` keeps within it; the HARD cap
# below is unchanged, so a smaller stride can still be chosen on purpose.
VORONOI_DEFAULT_LAYER_CELLS = 100_000
VORONOI_MAX_LAYER_CELLS = 12_000_000  # a start above it is refused (Voronoi3dTooLarge)
# The .vtu export, measured with the runs of `COST["per_vtu_wedge"]`: the worker's peak memory grows by 428-469
# bytes per wedge over the columns (points, wedges and cell data of the build, pyvista's copy, `clean`, the XML
# writer), the file is 17-21 bytes per wedge (the library's compressed binary XML)
VORONOI_VTU_BYTES_PER_WEDGE = 480
VORONOI_VTU_BASE_BYTES = 600 * 1024**2  # the worker with the library and the columns loaded
VORONOI_VTU_FILE_BYTES_PER_WEDGE = 21
VORONOI_MAX_VTU_WEDGES = (
    25_000_000  # about 12 GB at the peak; `vtu_max_wedges` lowers it on a smaller machine
)
VORONOI_VTU_MEMORY_SHARE = 0.5  # at most this share of the physical memory for one export
VORONOI_VERTICES_PER_CELL = 7  # a typical Voronoi cell, for the transfer size estimate
VORONOI_STATS_EXCLUDED = frozenset(
    {"P"}
)  # `(N, classes, layers)`: only with a `class_id` (see plan_voronoi3d)
UNCERTAINTY_STATS = ("Entropy", "LogStd", "Std")  # what `uncertainty_stat` `auto` may resolve to


class QueryTooLarge(NotPosterior):
    """The PRIOR arrays the query would load do not fit the configured limit."""


class Voronoi3dTooLarge(NotPosterior):
    """A voronoi3d job above `VORONOI_MAX_LAYER_CELLS` layer cells."""


class VtuTooLarge(NotPosterior):
    """A .vtu export above `vtu_max_wedges()` wedges."""


class NothingInverted(NotPosterior):
    """No sounding of the posterior (or of the soundings a voronoi3d stride selects) was inverted in its run."""


class SeedNotInverted(NotPosterior):
    """A region seed on a sounding that was not inverted in the run of the posterior."""


INVERTED = "inverted.npy"  # bool [N] in a job's private directory: the soundings the run inverted


@dataclass(frozen=True)
class VoronoiPlan:
    """The size of a voronoi3d job (see `voronoi_size`)."""

    n_columns: int
    n_layers: int
    layer_cells: int
    transfer_bytes: int
    suggested_stride: int
    over_cap: bool


@dataclass(frozen=True)
class VtuPlan:
    """The size of a voronoi3d_vtu job (see `plan_vtu`)."""

    n_wedges: int
    file_bytes: int
    memory_bytes: int
    max_wedges: int
    over_cap: bool


@dataclass(frozen=True)
class MetricMeaning:
    """What the values of a percentile `metric` are (`metric_meaning`)."""

    quantity: str  # "thickness" | "value"
    unit: str | None
    label: str


@dataclass(frozen=True)
class QueryPlan:
    """What a job needs and costs, known before it starts (shapes only)."""

    n_soundings: int
    n_post: int
    n_layers: int
    prior_bytes: int
    post_bytes: int
    seconds_min: float
    seconds_max: float
    max_bytes: int
    prior_link: str | None = None  # `f5_prior` as written: the name the worker lays a symlink at
    prior_target: Path | None = None  # the real PRIOR file (a regular file inside the project)
    data_name: str | None = None  # base name of `f5_data`, for the record only
    prior_stat: tuple[int, int] | None = (
        None  # (size, mtime_ns) of the PRIOR when planned (lineage)
    )
    data_target: Path | None = (
        None  # the DATA file named by `f5_data`, when it is inside the project
    )
    data_stat: tuple[int, int] | None = None
    # the file a region or volume worker reads `UTMX`/`UTMY` from when the POST file does not hold them: the DATA
    # file named by `f5_data` (`post_arrays._geometry`); None = the POST file itself
    geometry_target: Path | None = None
    voronoi: VoronoiPlan | None = None  # voronoi3d jobs only
    vtu: VtuPlan | None = None  # voronoi3d_vtu jobs only
    voronoi_stats: tuple[
        str, ...
    ] = ()  # voronoi3d jobs: the statistics of `/M{model}` (`uncertainty_stat` auto)
    # voronoi3d jobs with `class_id` (the probability of a class): the first library call's `key`, the index of the
    # class on the class axis of `P` and its name (`post_arrays.class_of_probability`)
    voronoi_key: str | None = None
    class_index: int | None = None
    class_name: str = ""
    # bool [n_soundings]: the soundings the run inverted (`post_arrays.inverted_soundings`); None = all of them
    inverted: Any = field(default=None, compare=False, repr=False)
    # percentile jobs: what the metric measures (`metric_meaning`)
    metric: MetricMeaning | None = None

    @property
    def n_not_inverted(self) -> int:
        return 0 if self.inverted is None else int(self.inverted.size - self.inverted.sum())

    @property
    def n_inverted(self) -> int:
        """The soundings the run inverted (`n_soundings` when all were): those a job gives a result for."""
        return self.n_soundings - self.n_not_inverted

    def is_inverted(self, index: int) -> bool:
        return self.inverted is None or bool(self.inverted[index])


def max_query_bytes() -> int:
    try:
        return max(1, int(os.environ["INTEGRATE_UI_MAX_QUERY_BYTES"]))
    except (KeyError, ValueError):
        return DEFAULT_MAX_BYTES


def query_timeout() -> float:
    try:
        value = float(os.environ["INTEGRATE_UI_QUERY_TIMEOUT"])
        return value if value > 0 else DEFAULT_TIMEOUT_SECONDS
    except (KeyError, ValueError):
        return DEFAULT_TIMEOUT_SECONDS


def _range(model: float) -> tuple[float, float]:
    return model * SECONDS_MARGIN[0], model * SECONDS_MARGIN[1]


def _loop_seconds(
    n: int, n_post: int, n_layers: int, nbytes: int, constraints: int, first: int
) -> float:
    return (
        COST["fixed"]
        + nbytes / COST["read_bytes_per_second"]
        + n * constraints * (COST["per_sounding"] + n_post * n_layers * COST["per_cell"])
        + n * first * n_post * COST["per_first_occurrence"]
    )


def region_seconds(n: int) -> float:
    """The Voronoi scaffold of `find_coherent_area` (the cost of a region job or of a lasso volume's cell areas)."""
    return n * COST["per_region_sounding"]


def estimate_seconds(
    n: int, n_post: int, n_layers: int, spec: QuerySpec, nbytes: int
) -> tuple[float, float]:
    """The seconds range of a query from its sizes (see the module docstring)."""
    first = sum(c.thickness_mode == "first_occurrence" for c in spec.constraints)
    return _range(_loop_seconds(n, n_post, n_layers, nbytes, len(spec.constraints), first))


def _base_name(text: str | None) -> str | None:
    return re.split(r"[\\/]", text)[-1] if text else None


def _plan(
    post: Path,
    find_prior: FindPrior,
    models: set[int],
    seconds: Callable[[int, int, int, int], tuple[float, float]],
) -> QueryPlan:
    """The checks and the plan of any job that runs a library `query` on `post` over the PRIOR models `models`.

    The PRIOR named by `f5_prior` is found with `find_prior` (explore's resolver: next to the POST file, as written
    or with `.h5`; a regular, non-symlink file inside the project). `NotPosterior` when anything needed is missing,
    `QueryTooLarge` above the byte limit.
    """

    def work(h5py: Any, np: Any) -> QueryPlan:
        info = _info(h5py, post)
        geometry = _geometry(h5py, post, info, find_prior).xy
        if geometry is None or info.f5_prior is None:
            raise NotPosterior("no geometry or no PRIOR")
        prior = find_prior(info.f5_prior)
        link = PurePosixPath(info.f5_prior)
        if prior is None or link.is_absolute() or ".." in link.parts:
            raise NotPosterior("the PRIOR is not found")
        _check_signature(prior)
        if _has_external_link(h5py, prior):
            raise NotPosterior("external link")
        with h5py.File(str(post), "r") as f:
            ds = f.get("i_use")
            if not isinstance(ds, h5py.Dataset) or len(ds.shape) != 2 or ds.shape[0] != info.n:
                raise NotPosterior("no i_use")
            n_post, post_bytes = int(ds.shape[1]), int(ds.size * ds.dtype.itemsize)
            inverted = _inverted(h5py, np, post, f, info.n)
        prior_bytes, n_layers = 0, 1
        with h5py.File(str(prior), "r") as f:
            for im in sorted(models):
                model = f.get(f"M{im}")
                if (
                    not isinstance(model, h5py.Dataset)
                    or len(model.shape) != 2
                    or "x" not in model.attrs
                ):
                    raise NotPosterior("model missing in the PRIOR")
                prior_bytes += int(model.size * model.dtype.itemsize)
                n_layers = max(n_layers, int(model.shape[1]))
        limit = max_query_bytes()
        if prior_bytes + post_bytes > limit:
            raise QueryTooLarge("prior model too large")
        low, high = seconds(info.n, n_post, n_layers, prior_bytes + post_bytes)
        prior_info = prior.stat()
        data = find_prior(info.f5_data) if info.f5_data else None  # same resolver as the PRIOR
        data_info = data.stat() if data is not None else None
        return QueryPlan(
            info.n,
            n_post,
            n_layers,
            prior_bytes,
            post_bytes,
            low,
            high,
            limit,
            prior_link=info.f5_prior,
            prior_target=prior,
            data_name=_base_name(info.f5_data),
            prior_stat=(prior_info.st_size, prior_info.st_mtime_ns),
            data_target=data,
            data_stat=None if data_info is None else (data_info.st_size, data_info.st_mtime_ns),
            geometry_target=None if geometry == post else geometry,
            inverted=inverted,
        )

    return _run(post, work)


def _inverted(h5py: Any, np: Any, post: Path, f: Any, n: int) -> Any:
    """The inverted mask of the open POST `f` (None: all inverted); `NothingInverted` when none was."""
    mask = inverted_soundings(h5py, np, post, f, n).mask
    if mask is not None and not mask.any():
        raise NothingInverted("no sounding was inverted")
    return mask


def save_inverted(plan: QueryPlan, target: Path) -> bool:
    """Write the plan's inverted mask (bool [N]) to `target` for the worker; False (nothing written) when every
    sounding was inverted."""
    if plan.inverted is None:
        return False
    import numpy as np

    np.save(target, np.asarray(plan.inverted, dtype=bool))
    return True


def plan_query(post: Path, find_prior: FindPrior, spec: QuerySpec) -> QueryPlan:
    """Check that the probability query `spec` can run on `post` and estimate its cost."""
    return _plan(
        post,
        find_prior,
        spec.needed_models(),
        lambda n, n_post, layers, nbytes: estimate_seconds(n, n_post, layers, spec, nbytes),
    )


def plan_volume(
    post: Path, find_prior: FindPrior, metric: QueryMetric, scaffold: bool
) -> QueryPlan:
    """Check that the percentile `metric` can run on `post` and estimate it (`scaffold`: plus the Voronoi cells)."""
    first = int(metric.thickness_mode == "first_occurrence")

    def seconds(n: int, n_post: int, layers: int, nbytes: int) -> tuple[float, float]:
        model = _loop_seconds(n, n_post, layers, nbytes, 1, first) + n * COST["per_percentile"]
        return _range(model + (region_seconds(n) if scaffold else 0.0))

    return _plan(post, find_prior, metric.needed_models(), seconds)


def metric_meaning(prior: Path, metric: QueryMetric) -> MetricMeaning:
    """Thickness or value, unit and label of `metric`, from the PRIOR's `/M{im}` attributes (`x`, `name`, `unit`).

    The library's `_compute_metric` returns the model's own value per realization for a scalar model (a depth grid
    `x` of one value, or of zero extent) and a thickness in metres otherwise; the unit of a value is the model's
    `unit` attribute when it has one. WORKAROUND (docs/parity upstream requests): the library's `query_percentile`
    meta has no unit or metric kind and `get_prior_model_info` does not return the `unit` attribute, so the
    attributes are read here; use the library's own once it reports them."""
    import h5py
    import numpy as np

    with h5py.File(str(prior), "r") as f:
        model = f[f"M{metric.im}"]
        z = np.asarray(model.attrs["x"], dtype=np.float64).ravel()
        name = _text(model.attrs.get("name"))
        unit = _text(model.attrs.get("unit"))
    if z.size < 2 or z[-1] - z[0] == 0:
        title = f"M{metric.im}" + (f" {_clean_text(name, 80)}" if name else "")
        return MetricMeaning("value", _clean_text(unit, 32) if unit else None, title)
    return MetricMeaning("thickness", "m", metric.describe())


def plan_percentile(post: Path, find_prior: FindPrior, metric: QueryMetric) -> QueryPlan:
    """A `percentile` job: `plan_volume`'s checks and cost model without the Voronoi scaffold, plus what the
    metric measures (`QueryPlan.metric`)."""
    plan = plan_volume(post, find_prior, metric, scaffold=False)
    assert plan.prior_target is not None
    return replace(plan, metric=metric_meaning(plan.prior_target, metric))


# `query_test_llm` is one tiny request to an LLM provider: the worker start, the library and LiteLLM imports, then
# seconds (a local model may have to be loaded first)
LLM_TEST_SECONDS = (2.0, 60.0)


def plan_llm_test() -> QueryPlan:
    """An `llm_test` job reads no file: a fixed estimate (`LLM_TEST_SECONDS`)."""
    low, high = LLM_TEST_SECONDS
    return QueryPlan(0, 0, 0, 0, 0, low, high, max_query_bytes())


def plan_demo_download(seconds: tuple[float, float]) -> QueryPlan:
    """A `demo_download` job reads no posterior: its cost is in `demo_data.DownloadPlan` (the seconds from it)."""
    return QueryPlan(0, 0, 0, 0, 0, seconds[0], seconds[1], max_query_bytes())


# `query_from_text` is one request to an LLM provider (two when the first answer is not JSON): seconds, not
# soundings. A local model on a slow machine can take a minute.
TEXT_QUERY_SECONDS = (2.0, 120.0)


def plan_text_query(post: Path, find_prior: FindPrior) -> QueryPlan:
    """Check that `post` is a posterior whose PRIOR is in the project (the LLM is told its models) and plan it."""
    return _plan(post, find_prior, set(), lambda *_: TEXT_QUERY_SECONDS)


def voronoi_layers(np: Any, z: Any, n_layers: int, z_max: float | None, iz_step: int) -> int:
    """The number of layers `post_to_voronoi_columns` uses, counted as the library counts them."""
    nz_all = min(len(z), n_layers)
    if nz_all < 1:
        raise NotPosterior("no depth grid")
    n_use = (
        nz_all if z_max is None else max(1, int(np.searchsorted(z[:nz_all], z_max, side="right")))
    )
    return len(range(0, n_use, max(1, iz_step)))


def suggested_stride(n: int, n_layers: int, budget: int = VORONOI_DEFAULT_LAYER_CELLS) -> int:
    """The smallest stride with ceil(n / stride) x n_layers <= budget (n when no stride gets there)."""
    per_layer = budget // max(1, n_layers)
    return n if per_layer < 1 else max(1, -(-n // per_layer))


def voronoi_size(
    n: int,
    n_layers: int,
    stride: int,
    n_inverted: int | None = None,
    columns: int | None = None,
    uncertainty: bool = False,
) -> VoronoiPlan:
    """Columns, layer cells, the transfer bytes (float32 body) and the suggested stride of a voronoi3d job.

    `columns`: the selected soundings that were inverted (default ceil(n / stride), all inverted); `n_inverted`:
    the inverted soundings of the file the suggested stride is based on (default n); `uncertainty`: the body has the
    block `uncertainty` (4 bytes per cell)."""
    columns = -(-n // stride) if columns is None else columns
    cells = columns * n_layers
    # xy 8 + elevation 4 + poly_offset 4 + poly_xy 8 per vertex + sounding 4 per column, values 4 per cell
    # (and uncertainty 4 per cell)
    per_cell = 8 if uncertainty else 4
    transfer = columns * (20 + 8 * VORONOI_VERTICES_PER_CELL) + 4 + per_cell * cells
    return VoronoiPlan(
        columns,
        n_layers,
        cells,
        transfer,
        suggested_stride(n if n_inverted is None else n_inverted, n_layers),
        cells > VORONOI_MAX_LAYER_CELLS,
    )


def voronoi_seconds(
    stat_bytes: int, size: VoronoiPlan, uncertainty_bytes: int | None = None
) -> tuple[float, float]:
    """The seconds of the library call(s): `uncertainty_bytes` (with `uncertainty_stat`) adds the second call, which
    reads that array and builds the same columns again (the worker start is paid once)."""
    calls = 1 if uncertainty_bytes is None else 2
    return _range(
        COST["fixed"]
        + (stat_bytes + (uncertainty_bytes or 0)) / COST["read_bytes_per_second"]
        + calls * size.n_columns * COST["per_voronoi_column"]
        + calls * size.layer_cells * COST["per_voronoi_cell"]
    )


def plan_voronoi3d(post: Path, find_prior: FindPrior, params: Voronoi3dParams) -> QueryPlan:
    """Check that `post_to_voronoi_columns` can run on `post` with `params` and size it (shapes only).

    The statistic must be a `(N, layers)` statistic of `/M{model}`, or `P` of a discrete model with a `class_id` it
    has (`NotPosterior` otherwise, as Explore's routes: the library's call then uses `Mode`, else `Entropy`, for the
    cells, and the app reads `P[:, class index, iz]`; `P`'s bytes are counted); the DATA (`f5_data`) and PRIOR
    (`f5_prior`) files must be found by `find_prior` (regular, non-symlink HDF5 files inside the project, without
    external links); the DATA must hold `UTMX`, `UTMY` and `ELEVATION` for every sounding of the POST file and the
    PRIOR's `/M{model}` a depth grid `x`. `NotPosterior` otherwise; `QueryTooLarge` when a statistic array the
    library loads whole is above the byte limit. Above the layer-cell cap the plan is returned with
    `voronoi.over_cap` set (the estimate shows it; the start refuses it). `uncertainty_stat` is never refused: a
    named one the model has counts its bytes in `post_bytes`, the seconds and the transfer; a named one it has not
    counts nothing (no second call, no block; design view-3d §0); `auto` counts the largest of the uncertainty
    statistics the model has (none: no second call).
    """

    def work(h5py: Any, np: Any) -> QueryPlan:
        info = _info(h5py, post)
        if not _geometry(h5py, post, info, find_prior).geometry:
            raise NotPosterior("no geometry")
        stats, layers, n_classes, is_discrete = _kind_of(info, params.model)
        requested = params.uncertainty_stat
        # the uncertainty statistics the worker may read: those the model has (a missing one: no second call)
        if requested == "auto":
            extra = [key for key in UNCERTAINTY_STATS if key in stats]
        else:
            extra = [] if requested is None or requested not in stats else [requested]
        probability = params.class_id is not None  # (`stat` is `P` exactly then: the request model)
        if params.stat not in stats or (params.stat in VORONOI_STATS_EXCLUDED and not probability):
            raise NotPosterior("statistic missing")
        first_key = voronoi_key(params, stats)
        if first_key is None or (probability and not is_discrete):
            raise NotPosterior("no statistic for the cells of the probability")
        prior = _usable_file(h5py, info.f5_prior, find_prior)
        data = _usable_file(h5py, info.f5_data, find_prior)
        if prior is None or data is None:
            raise NotPosterior("the DATA or the PRIOR is not found")
        with h5py.File(str(post), "r") as f:
            ds = _dataset(h5py, f, f"M{params.model}", params.stat)
            if ds is None or (probability and (len(ds.shape) != 3 or ds.shape[1] != n_classes)):
                raise NotPosterior("statistic missing")
            sizes = [int(ds.size * ds.dtype.itemsize)]
            for (
                key
            ) in extra:  # one that is not a dataset after all: not counted (the library refuses it)
                ds = _dataset(h5py, f, f"M{params.model}", key)
                if ds is not None:
                    sizes.append(int(ds.size * ds.dtype.itemsize))
            stat_bytes = sizes[0]
            # `auto`: the largest candidate, as the worker picks one only after the first call
            uncertainty_bytes = max(sizes[1:]) if len(sizes) > 1 else None
            use = _dataset(h5py, f, "i_use")
            n_post = int(use.shape[1]) if use is not None and len(use.shape) == 2 else 0
            inverted = _inverted(h5py, np, post, f, info.n)
        index, class_name = None, ""
        if probability:
            index, class_name = class_of_probability(
                np, prior, params.model, n_classes, params.class_id
            )
        with h5py.File(str(data), "r") as f:
            for name in ("UTMX", "UTMY", "ELEVATION"):
                if not _is_vector(_dataset(h5py, f, name), info.n):
                    raise NotPosterior("the DATA does not match the posterior")
        with h5py.File(str(prior), "r") as f:
            model = _dataset(h5py, f, f"M{params.model}")
            if model is None or "x" not in model.attrs:
                raise NotPosterior("model missing in the PRIOR")
            z = np.asarray(model.attrs["x"], dtype=np.float64).ravel()
        if not np.isfinite(z).all():
            raise NotPosterior("no depth grid")
        n_layers = voronoi_layers(np, z, layers, params.z_max, params.iz_step)
        limit = max_query_bytes()
        if max(sizes) > limit:  # one call after the other: one statistic array in memory at a time
            raise QueryTooLarge("statistic too large")
        both = uncertainty_bytes is not None
        if inverted is None:
            size = voronoi_size(info.n, n_layers, params.stride, uncertainty=both)
        else:
            columns = int(inverted[:: params.stride].sum())
            if columns == 0:
                raise NothingInverted("no selected sounding was inverted")
            size = voronoi_size(
                info.n, n_layers, params.stride, int(inverted.sum()), columns, uncertainty=both
            )
        low, high = voronoi_seconds(stat_bytes, size, uncertainty_bytes)
        prior_info, data_info = prior.stat(), data.stat()
        return QueryPlan(
            info.n,
            n_post,
            n_layers,
            0,
            stat_bytes + (uncertainty_bytes or 0),
            low,
            high,
            limit,
            prior_target=prior,
            data_name=_base_name(info.f5_data),
            prior_stat=(prior_info.st_size, prior_info.st_mtime_ns),
            data_target=data,
            data_stat=(data_info.st_size, data_info.st_mtime_ns),
            voronoi=size,
            inverted=inverted,
            voronoi_stats=tuple(stats),
            voronoi_key=first_key if probability else None,
            class_index=index,
            class_name=class_name,
        )

    return _run(post, work)


def _physical_memory() -> int | None:
    """Bytes of physical memory (`None` where the OS does not tell, e.g. Windows)."""
    try:
        return int(os.sysconf("SC_PHYS_PAGES")) * int(os.sysconf("SC_PAGE_SIZE"))
    except (AttributeError, ValueError, OSError):
        return None


def vtu_max_wedges() -> int:
    """The most wedges a `.vtu` export may have: `VORONOI_MAX_VTU_WEDGES`, or fewer when the export's peak memory
    (`VORONOI_VTU_BASE_BYTES` + `VORONOI_VTU_BYTES_PER_WEDGE` per wedge) would exceed `VORONOI_VTU_MEMORY_SHARE`
    of this machine's physical memory."""
    memory = _physical_memory()
    if memory is None:
        return VORONOI_MAX_VTU_WEDGES
    budget = memory * VORONOI_VTU_MEMORY_SHARE - VORONOI_VTU_BASE_BYTES
    return max(1, min(VORONOI_MAX_VTU_WEDGES, int(budget // VORONOI_VTU_BYTES_PER_WEDGE)))


def plan_vtu(base: QueryPlan, n_wedges: int) -> QueryPlan:
    """The plan of a `.vtu` export of the voronoi3d job planned as `base` whose result has `n_wedges` wedges.

    Nothing is read: no PRIOR or POST bytes; the seconds come from `COST["per_vtu_wedge"]`. Above the cap the plan is
    returned with `vtu.over_cap` set (the estimate shows it; the start refuses it with `VtuTooLarge`).
    """
    cap = vtu_max_wedges()
    low, high = _range(COST["fixed"] + n_wedges * COST["per_vtu_wedge"])
    return replace(
        base,
        prior_bytes=0,
        post_bytes=0,
        seconds_min=low,
        seconds_max=high,
        prior_link=None,
        prior_target=None,
        voronoi=None,
        vtu=VtuPlan(
            n_wedges=n_wedges,
            file_bytes=n_wedges * VORONOI_VTU_FILE_BYTES_PER_WEDGE,
            memory_bytes=VORONOI_VTU_BASE_BYTES + n_wedges * VORONOI_VTU_BYTES_PER_WEDGE,
            max_wedges=cap,
            over_cap=n_wedges > cap,
        ),
    )


def plan_region(base: QueryPlan) -> QueryPlan:
    """The plan of a region job on the posterior of `base`: no PRIOR, only the coordinates and the Voronoi scaffold."""
    low, high = _range(COST["fixed"] + region_seconds(base.n_soundings))
    return replace(
        base,
        n_layers=0,
        prior_bytes=0,
        post_bytes=0,
        seconds_min=low,
        seconds_max=high,
        prior_link=None,
        prior_target=None,
    )


def worker_argv(private: Path) -> list[str]:
    """The worker command line (a module-level function so tests can substitute a fake worker)."""
    return [sys.executable, "-m", "integrate_ui.adapter.query_worker", str(private)]


def worker_environment(
    config_dir: Path, llm_key: str | None = None, llm: bool = False, network: bool = False
) -> dict[str, str]:
    """Scrubbed: only `PATH`, `HOME`, `LANG`, `MPLBACKEND=Agg` and a private `MPLCONFIGDIR`. A `text_query` or
    `llm_test` worker (`llm`) also gets the server's LLM provider settings (`LLM_ENVIRONMENT`) and the key of this one request in
    `LLM_KEY_VARIABLE` (the worker removes it from its environment before calling the library). A `demo_download`
    worker (`network`) gets the proxy and certificate settings a download needs (`NETWORK_ENVIRONMENT`)."""
    env = {key: os.environ[key] for key in ("PATH", "HOME", "LANG") if key in os.environ}
    if sys.platform == "win32" and "SYSTEMROOT" in os.environ:
        env["SYSTEMROOT"] = os.environ["SYSTEMROOT"]
    env["MPLBACKEND"] = "Agg"
    env["MPLCONFIGDIR"] = str(config_dir)
    if network:
        env.update({key: os.environ[key] for key in NETWORK_ENVIRONMENT if key in os.environ})
    if llm:
        env.update({key: os.environ[key] for key in LLM_ENVIRONMENT if key in os.environ})
        # the library passes `OLLAMA_API_BASE` (else `OLLAMA_HOST`) to LiteLLM as it is, and LiteLLM needs a scheme;
        # the `ollama` tool itself accepts `host:port`
        base = (env.get("OLLAMA_API_BASE") or env.get("OLLAMA_HOST") or "").strip()
        if base and not base.startswith(("http://", "https://")):
            env["OLLAMA_API_BASE"] = f"http://{base}"
        if llm_key:
            env[LLM_KEY_VARIABLE] = llm_key
    return env


LLM_KEY_VARIABLE = "INTEGRATE_UI_LLM_KEY"
# The provider keys and endpoints LiteLLM reads, and what a network request needs (proxy, certificates)
LLM_ENVIRONMENT = (
    "ANTHROPIC_API_KEY",
    "OPENAI_API_KEY",
    "GEMINI_API_KEY",
    "MISTRAL_API_KEY",
    "OLLAMA_HOST",
    "OLLAMA_API_BASE",
    "HTTPS_PROXY",
    "HTTP_PROXY",
    "NO_PROXY",
    "https_proxy",
    "http_proxy",
    "no_proxy",
    "SSL_CERT_FILE",
    "REQUESTS_CA_BUNDLE",
)


def probability_map(
    post: Path, p_file: Path, label: str, find: FindPrior | None = None
) -> ArrayResult:
    """`[4, M]` float32 rows `x, y, P, line_id` (strided above the cap) with the colours of `explore/map?stat=P`;
    coordinates as `explore/map` reads them (`find` locates the DATA file named by `f5_data`, `_value_map`)."""
    return probability_map_of(post, lambda np, n: np.load(p_file, allow_pickle=False), label, find)


def probability_map_of(
    post: Path, load_p: Callable[[Any, int], Any], label: str, find: FindPrior | None = None
) -> ArrayResult:
    """`probability_map` for any source of P: `load_p(numpy, n_soundings)` returns the array (a saved decision's)."""

    def colours(np: Any, values: Any) -> _Colours:
        # explore/map's colours of P, which are `query_plot`'s defaults (the `temperature` map is `hot_r`)
        found = _colours(np, scalar=None, stat="P", model=0, values=values, prior=None)
        return replace(found, source=f"query_plot: cmap='{found.name}', clim (0, 1)")

    return _value_map(post, load_p, label, colours, find)


# `query_percentile_plot`'s defaults: `cmap='viridis'`, one `clim` for all percentiles
PERCENTILE_CMAP = "viridis"
PERCENTILE_COLOUR_SOURCE = (
    "query_percentile_plot: cmap='viridis', clim [min, max] of all percentiles of the job"
)


def percentile_clim(low: float | None, high: float | None) -> list[float]:
    """The shared colour limits of a percentile job's maps (`[0, 1]` without a finite value; widened by 1 when
    `low == high`, where the library's scale would be empty)."""
    if low is None or high is None:
        return [0.0, 1.0]
    return [low, high if high > low else low + 1.0]


def percentile_map(
    post: Path,
    values_file: Path,
    column: int,
    clim: list[float],
    label: str,
    find: FindPrior | None = None,
) -> ArrayResult:
    """`[4, M]` float32 rows `x, y, value, line_id` of one percentile (column `column` of a percentile job's
    `values.npy`), coloured as `query_percentile_plot` colours it (viridis, the job's shared `clim`)."""

    def load(np: Any, n: int) -> Any:
        values = np.load(values_file, mmap_mode="r", allow_pickle=False)
        if values.ndim != 2 or values.shape[0] != n or not 0 <= column < values.shape[1]:
            raise NotPosterior("the posterior changed")
        return np.asarray(values[:, column], dtype=np.float64)

    def colours(np: Any, values: Any) -> _Colours:
        matplotlib = importlib.import_module("matplotlib")
        cmap = matplotlib.colormaps[PERCENTILE_CMAP]
        return _Colours(cmap, PERCENTILE_CMAP, clim, False, PERCENTILE_COLOUR_SOURCE)

    return _value_map(post, load, label, colours, find)


def _value_map(
    post: Path,
    load: Callable[[Any, int], Any],
    label: str,
    colours_of: Callable[[Any, Any], _Colours],
    find: FindPrior | None = None,
) -> ArrayResult:
    """The map of one value per sounding (`load(numpy, n_soundings)`), strided above the cap, with the colours of
    `colours_of(numpy, values)`. The coordinates come from the POST file, else from the DATA file named by
    `f5_data` when `find` locates it (`post_arrays._geometry`, as `explore/map`)."""

    def work(h5py: Any, np: Any) -> ArrayResult:
        info = _info(h5py, post)
        geo = _geometry(h5py, post, info, find)
        if geo.xy is None:
            raise NotPosterior("no geometry")
        stride = max(1, -(-info.n // MAX_MAP_POINTS))
        p = load(np, info.n)
        if p.shape != (info.n,):
            raise NotPosterior("the posterior changed")
        values = np.asarray(p[::stride], dtype=np.float64)
        x = _vector(h5py, np, geo.xy, "UTMX", stride)
        y = _vector(h5py, np, geo.xy, "UTMY", stride)
        line = (
            _vector(h5py, np, geo.line, "LINE", stride)
            if geo.line is not None
            else np.full(x.shape, np.nan)
        )
        colours = colours_of(np, values)
        body = np.stack([x, y, values, line]).astype("<f4")
        meta = MapMeta(
            shape=list(body.shape),
            columns=COLUMNS_MAP,
            stride=stride,
            n_total=info.n,
            **_meta_fields(np, colours, label),
        )
        return ArrayResult(body.tobytes(), meta)

    return _run(post, work)


def region_mask(mask_file: Path, n_true: int, label: str) -> ArrayResult:
    """The uint8 mask of a finished region job, one byte per sounding of the FILE (never decimated)."""
    import numpy as np

    mask = np.load(mask_file, allow_pickle=False).astype(np.uint8)
    meta = MaskMeta(shape=[int(mask.size)], n_total=int(mask.size), n_true=n_true, label=label)
    return ArrayResult(mask.tobytes(), meta)  # type: ignore[arg-type]
