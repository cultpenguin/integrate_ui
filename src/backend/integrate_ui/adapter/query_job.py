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
"""

import os
import re
import sys
from collections.abc import Callable
from dataclasses import dataclass, replace
from pathlib import Path, PurePosixPath
from typing import Any

from integrate_ui.adapter.h5 import _check_signature, _has_external_link
from integrate_ui.adapter.post_arrays import (
    COLUMNS_MAP,
    MAX_MAP_POINTS,
    ArrayResult,
    FindPrior,
    MapMeta,
    NotPosterior,
    _colours,
    _info,
    _meta_fields,
    _run,
    _vector,
)
from integrate_ui.jobs.models import MaskMeta, QueryMetric, QuerySpec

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
}


class QueryTooLarge(NotPosterior):
    """The PRIOR arrays the query would load do not fit the configured limit."""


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

    def work(h5py: Any, _np: Any) -> QueryPlan:
        info = _info(h5py, post)
        if not info.geometry or info.f5_prior is None:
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
        )

    return _run(post, work)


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


def worker_environment(config_dir: Path) -> dict[str, str]:
    """Scrubbed: only `PATH`, `HOME`, `LANG`, `MPLBACKEND=Agg` and a private `MPLCONFIGDIR`."""
    env = {key: os.environ[key] for key in ("PATH", "HOME", "LANG") if key in os.environ}
    if sys.platform == "win32" and "SYSTEMROOT" in os.environ:
        env["SYSTEMROOT"] = os.environ["SYSTEMROOT"]
    env["MPLBACKEND"] = "Agg"
    env["MPLCONFIGDIR"] = str(config_dir)
    return env


def probability_map(post: Path, p_file: Path, label: str) -> ArrayResult:
    """`[4, M]` float32 rows `x, y, P, line_id` (strided above the cap) with the colours of `explore/map?stat=P`."""
    return probability_map_of(post, lambda np, n: np.load(p_file, allow_pickle=False), label)


def probability_map_of(post: Path, load_p: Callable[[Any, int], Any], label: str) -> ArrayResult:
    """`probability_map` for any source of P: `load_p(numpy, n_soundings)` returns the array (a saved decision's)."""

    def work(h5py: Any, np: Any) -> ArrayResult:
        info = _info(h5py, post)
        if not info.geometry:
            raise NotPosterior("no geometry")
        stride = max(1, -(-info.n // MAX_MAP_POINTS))
        p = load_p(np, info.n)
        if p.shape != (info.n,):
            raise NotPosterior("the posterior changed")
        values = np.asarray(p[::stride], dtype=np.float64)
        x = _vector(h5py, np, post, "UTMX", stride)
        y = _vector(h5py, np, post, "UTMY", stride)
        line = (
            _vector(h5py, np, post, "LINE", stride) if info.has_line else np.full(x.shape, np.nan)
        )
        colours = _colours(np, scalar=None, stat="P", model=0, values=values, prior=None)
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
