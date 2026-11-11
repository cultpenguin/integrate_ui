"""Observed data of a DATA file (alone, or through the POST file that names it) for the data browser (plan
"Data browser", `docs/superpowers/plans/2026-11-03-data-browser.md`).

What comes from where:

- `d_obs`, `d_std` (or the square root of the diagonal of `Cd`), `id_prior`, geometry and line numbers are read with
  `h5py`, laid out as `integrate_io.load_data` and `get_geometry` lay them out (`/D{id}/d_obs`, `/D{id}/d_std`,
  `/D{id}/Cd`, `/D{id}/id_prior`, `/UTMX`, `/UTMY`, `/LINE`, `/ELEVATION`). This is the labelled deviation of
  `post_arrays.py`: `load_data` reads every dataset of a data type in full (a `(N, G, G)` `Cd` can be gigabytes), so
  only the rows asked for are read here. The golden test compares these rows with `load_data(ii=...)`.
- the PRIOR's data realizations are `/D{id_prior}` of the PRIOR file (as `integrate_rejection` and
  `plot_data_prior_post` use them). The predicted data of a posterior are `PRIOR/D{id_prior}[i_use[index, :nr]]`.
- the colours of a data map follow `integrate_plot.plot_data_xy` (`cmap='viridis'`); its default limits are those of
  matplotlib (min, max), here the 1st-99th percentile so one outlier does not flatten the map, log when the values are
  positive and span two or more decades (`post_arrays.LOG_MIN_RATIO`). `colour_source` says so.

Which files: a POST file names its DATA and PRIOR (`f5_data`, `f5_prior`, found by the caller's `find` next to it); a
DATA file is browsed alone or with a PRIOR the caller picked. Same guards as `post_arrays.py` (signature, no links
followed, constant errors, nothing written).

Wire layouts (little-endian float32, C order, the route adds `X-Array-Meta`):
- map: `[4, M]` rows `x, y, value, line_id` with `post_arrays.MapMeta` (the explore map's format).
- sounding: blocks `d_obs [G]`, `d_std [G]`, `d_pred [nr, G]` with `post_arrays.SoundingMeta` (the explore sounding's
  format, without model blocks: `n_layers` 0).
- line: `[n, 3 + 2G]` columns `distance, elevation, sounding_index`, then `G` values of `d_obs`, then `G` of `d_std`.
- prior: `[3 + k, G]`: rows p5, p50, p95 of the PRIOR's data over its first rows, then `k` random realizations.
"""

import hashlib
import math
import os
import re
import time
from collections import OrderedDict
from collections.abc import Callable, Iterator
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict

from integrate_ui.adapter.h5 import _clean_text
from integrate_ui.adapter.post_arrays import (
    COLUMNS_MAP,
    COLUMNS_SECTION,
    LOG_MIN_RATIO,
    MAX_LINES,
    MAX_MAP_POINTS,
    MAX_PRIOR_SAMPLE,
    MAX_SECTION_SOUNDINGS,
    MAX_SOUNDING_ELEMENTS,
    MAX_SOUNDING_WIDTH,
    POST_MARKERS,
    ArrayBlock,
    ArrayResult,
    Extent,
    FindPrior,
    LineCount,
    MapMeta,
    NotPosterior,
    RowSource,
    SoundingMeta,
    _bin_fields,
    _Colours,
    _colours,
    _dataset,
    _finite32,
    _info,
    _is_vector,
    _library,
    _meta_fields,
    _numeric,
    _prior_sample,
    _rows,
    _run,
    _scalar_at,
    _text,
    _usable_file,
    _vector,
    accepted,
    inverted_at,
    inverted_soundings,
    not_inverted_fields,
    prior_sample_indices,
    prior_sample_seed,
    row_source,
)
from integrate_ui.contract import optional_in_contract

MAX_DATA_TYPES = 99
PRIOR_QUANTILE_ROWS = (
    5000  # the first rows of a PRIOR are a fair sample (independent draws, see post_arrays)
)
QUANTILES = (5.0, 50.0, 95.0)
DATA_INFO_CACHE_ENTRIES = 4
_DATA_KEY = re.compile(r"D([1-9][0-9]?)")
SOURCE_DATA_MAP = "plot_data_xy: cmap='viridis'; clim 1st-99th percentile; log when positive and spanning >= 2 decades"
POST_MAP_SCALARS = ("CHI2", "T", "EV", "EV_post", "N_UNIQUE")
# read up to this many unwanted values between two wanted rows rather than a new slice (contiguous storage)
READ_GAP_ELEMENTS = 4096
# values of one slice read: bounds the memory of one read and how long one read holds h5py's global lock
READ_SLICE_ELEMENTS = 1_000_000
SLAB_PAUSE = 0.001  # s between two slab reads: lets a waiting thread take h5py's global lock
MAX_REGION_SOUNDINGS = MAX_MAP_POINTS  # selected soundings of one region request
MAX_REGION_CURVES = 2000
DEFAULT_REGION_CURVES = 1000
MAX_REGION_POSTERIOR = 500
DEFAULT_REGION_POSTERIOR = 200
# values (soundings x data numbers) of d_obs (and as many of d_std) read for the region statistics; above it a
# seeded subsample of the soundings (`n_stats`, `stats_subsampled` in the meta). 20M float32 = 80 MB per array.
REGION_STATS_ELEMENTS = 20_000_000
# sounding indices travel as float32 (`curve_index`, `post_index`): exact up to 2**24
MAX_FLOAT32_INDEX = 2**24


class NotDataFile(NotPosterior):
    """The file holds no observed data the browser can show (or the selection does not exist in it)."""


class RegionOutOfRange(NotDataFile):
    """A region names a sounding index the file does not have, or the file has more than `MAX_FLOAT32_INDEX`
    soundings (the route answers the constant `422`)."""


class DataType(BaseModel):
    """One `/D{id}` group of the DATA file."""

    id: int
    name: str | None
    label: str | None
    unit: str | None
    n_data: int
    noise_model: str | None
    noise_source: Literal["d_std", "Cd", "none"]
    id_prior: int
    prior_compatible: bool  # the PRIOR's `/D{id_prior}` has `n_data` columns
    used_in_inversion: bool | None  # the POST's `id_use` names it; None without a POST


class DataSummary(BaseModel):
    model_config = ConfigDict(
        json_schema_extra=optional_in_contract(
            "n_not_inverted", "not_inverted", "not_inverted_truncated"
        )
    )

    source: Literal["data", "post"]
    n_soundings: int
    has_geometry: bool
    extent: Extent | None
    lines: list[LineCount]
    lines_truncated: bool
    data_types: list[DataType]
    data_found: bool
    prior_found: bool
    has_post: bool
    scalars: list[str]
    # a merged posterior (`f5_post_bin`): number of flight-height intervals, each with its own posterior and prior
    # (the prior curves then come with each sounding, `/data/sounding?nr_prior=`); 0 otherwise
    n_bins: int = 0
    # a POST of a subset run: the soundings "not inverted in this run" (as `post_arrays.ExploreSummary`)
    n_not_inverted: int = 0
    not_inverted: list[list[int]] = []
    not_inverted_truncated: bool = False
    inverted_source: Literal["provenance", "T"] | None = None


class LineMeta(BaseModel):
    """`X-Array-Meta` of the line route."""

    dtype: Literal["float32"] = "float32"
    endianness: Literal["little"] = "little"
    order: Literal["C"] = "C"
    byteAlignment: int = 4
    shape: list[int]
    columns: list[str]
    line: int
    data_id: int
    n_data: int
    noise_source: Literal["d_std", "Cd", "none"]


class PriorDataMeta(BaseModel):
    """`X-Array-Meta` of the prior route: rows p5, p50, p95, then `nr_returned` realizations."""

    dtype: Literal["float32"] = "float32"
    endianness: Literal["little"] = "little"
    order: Literal["C"] = "C"
    byteAlignment: int = 4
    shape: list[int]
    data_id: int
    id_prior: int
    n_data: int
    quantiles: list[float]
    n_quantile_rows: int
    nr_returned: int
    prior_sample_seed: int | None
    n_prior: int


class RegionDataMeta(BaseModel):
    """`X-Array-Meta` of the region route: the blocks `curves [k, G]`, `curve_index [k]`, `obs_pct [3, G]`,
    `n_valid [G]`, then `std_pct [3, G]` and `noise_band [2, G]` (only with noise) and `prior_pct [3, G]` (only
    with a compatible PRIOR)."""

    dtype: Literal["float32"] = "float32"
    endianness: Literal["little"] = "little"
    order: Literal["C"] = "C"
    byteAlignment: int = 4
    blocks: list[ArrayBlock]
    data: int
    label: str
    unit: str | None
    n_selected: int  # distinct soundings of the request
    # soundings behind obs_pct, n_valid, std_pct, noise_band and the curves: all selected, or a seeded subsample
    # of `REGION_STATS_ELEMENTS / n_gates` of them (`stats_subsampled`)
    n_stats: int
    stats_subsampled: bool
    n_curves: int  # rows of `curves`
    n_gates: int
    gates: list[float] | None = (
        None  # as the sounding meta: the library plots against the data number
    )
    log: bool  # y on a log axis: the values are positive over >= 2 decades (the data map's rule)
    seed: int  # of the curve subsample, from (path, data, the sorted distinct indices)
    quantiles: list[float]
    noise_source: Literal["d_std", "Cd", "none"]
    # `prior_pct`: `first_rows` = the p5/p50/p95 of `/data/prior` (the PRIOR's first `n_prior_quantile_rows`
    # realizations of `/D{id_prior}`); `merged` = left out, a merged posterior has one prior per flight-height
    # interval; `none` = no PRIOR, or its `/D{id_prior}` does not fit
    prior_source: Literal["first_rows", "merged", "none"]
    n_prior_quantile_rows: int
    id_prior: int


# added 2026-11-10 (docs/design/data-browser.md, "One data plot: focus and region"); optional in the contract until
# `viz/regionData.ts` parses them
_POSTERIOR_CURVE_FIELDS = (
    "n_not_inverted",
    "n_post_curves",
    "n_post_curve_soundings",
    "per_sounding_min",
    "per_sounding_max",
    "percentiles",
)


class RegionPosteriorMeta(BaseModel):
    """`X-Array-Meta` of the region posterior route: the blocks `post_pct [3, G]`, `post_index [m]` (with
    `percentiles`), then `post_curves [n, G]`, `post_curve_index [n]` (when the request asked for curves)."""

    model_config = ConfigDict(json_schema_extra=optional_in_contract(*_POSTERIOR_CURVE_FIELDS))

    dtype: Literal["float32"] = "float32"
    endianness: Literal["little"] = "little"
    order: Literal["C"] = "C"
    byteAlignment: int = 4
    blocks: list[ArrayBlock]
    data: int
    label: str
    n_selected: int
    n_sampled: int  # soundings drawn (at most `max_soundings`)
    n_post_soundings: int  # of those, the ones with predicted data (rows of `post_index`)
    n_gates: int
    nr: int
    seed: int
    quantiles: list[float]
    n_bins: int | None = None  # a merged posterior: its number of flight-height intervals
    # the posterior curves: rows of `post_curves`, the soundings they come from, the fewest and most rows of one of
    # those soundings (all 0 without curves); `percentiles` false: no `post_pct`/`post_index`, `n_sampled` and
    # `n_post_soundings` 0
    n_post_curves: int = 0
    n_post_curve_soundings: int = 0
    per_sounding_min: int = 0
    per_sounding_max: int = 0
    percentiles: bool = True
    # soundings of the region that were not inverted in the run of this POST (left out: no predicted data)
    n_not_inverted: int = 0


@dataclass(frozen=True)
class _DataType:
    id: int
    n_data: int
    name: str | None
    label: str | None
    unit: str | None
    noise_model: str | None
    noise_source: str
    id_prior: int


@dataclass(frozen=True)
class _DataInfo:
    n: int
    geometry: bool
    has_line: bool
    has_elevation: bool
    types: dict[int, _DataType]


@dataclass(frozen=True)
class _Sources:
    source: Literal["data", "post"]
    data: Path | None
    prior: Path | None
    post: Path | None
    info: (
        _DataInfo | None
    )  # of `data`; None when the DATA file is not found (or does not match the POST)
    post_scalars: tuple[str, ...] = ()
    id_use: tuple[int, ...] | None = None


_DATA_CACHE: OrderedDict[tuple[str, int, int], _DataInfo] = OrderedDict()


def _id_prior(h5py: Any, group: Any, data_id: int) -> int:
    """`/D{id}/id_prior` as `load_data` reads it (a scalar dataset), else an attribute, else `data_id`."""
    ds = _dataset(h5py, group, "id_prior")
    value: Any = None
    try:
        if ds is not None and _numeric(ds) and ds.size == 1:
            value = ds[()]
        elif "id_prior" in group.attrs:
            value = group.attrs["id_prior"]
        if value is not None:
            number = int(getattr(value, "item", lambda: value)())
            if 1 <= number <= MAX_DATA_TYPES:
                return number
    except Exception:  # noqa: BLE001 - an odd value is "not given"
        return data_id
    return data_id


def _cd_fits(shape: tuple[int, ...], n: int, width: int) -> bool:
    """A `Cd` the sampler uses (R:1518 to R:1521): 3-D `(N, G, G)`, one matrix per sounding, or 2-D `(G, G)`,
    shared by all soundings."""
    if len(shape) == 3:
        return shape[0] == n and shape[1] == shape[2] == width
    return len(shape) == 2 and shape[0] == shape[1] == width


def _read_data_info(h5py: Any, path: Path) -> _DataInfo:
    with h5py.File(str(path), "r") as f:
        types: dict[int, _DataType] = {}
        n = 0
        for key in sorted(f.keys(), key=lambda k: (len(k), k))[:1000]:
            match = _DATA_KEY.fullmatch(key)
            if match is None:
                continue
            obs = _dataset(h5py, f, key, "d_obs")
            if obs is None or not _numeric(obs) or len(obs.shape) not in (1, 2) or obs.shape[0] < 1:
                continue
            width = int(obs.shape[1]) if len(obs.shape) == 2 else 1
            if not 1 <= width <= MAX_SOUNDING_WIDTH or (n and obs.shape[0] != n):
                continue
            n = n or int(obs.shape[0])
            group = f[key]
            std = _dataset(h5py, f, key, "d_std")
            cd = _dataset(h5py, f, key, "Cd")
            if std is not None and _numeric(std) and tuple(std.shape) == tuple(obs.shape):
                noise = "d_std"
            elif cd is not None and _numeric(cd) and _cd_fits(cd.shape, n, width):
                noise = "Cd"
            else:
                noise = "none"
            attrs = group.attrs
            data_id = int(match.group(1))

            def text(name: str, limit: int = 80, attrs: Any = attrs) -> str | None:
                value = _text(attrs.get(name))
                return _clean_text(value, limit) if value else None

            types[data_id] = _DataType(
                id=data_id,
                n_data=width,
                name=text("name"),
                label=text("label"),
                unit=text("unit"),
                noise_model=text("noise_model", 64),
                noise_source=noise,
                id_prior=_id_prior(h5py, group, data_id),
            )
        if not types:
            raise NotDataFile("no observed data")
        flags = {
            name: _is_vector(_dataset(h5py, f, name), n)
            for name in ("UTMX", "UTMY", "LINE", "ELEVATION")
        }
    return _DataInfo(
        n=n,
        geometry=flags["UTMX"] and flags["UTMY"],
        has_line=flags["LINE"],
        has_elevation=flags["ELEVATION"],
        types=types,
    )


def _data_info(h5py: Any, path: Path) -> _DataInfo:
    """Structure of the DATA file (no array values), cached by path, mtime and size."""
    stat = os.stat(path)
    key = (str(path), stat.st_mtime_ns, stat.st_size)
    cached = _DATA_CACHE.get(key)
    if cached is not None:
        _DATA_CACHE.move_to_end(key)
        return cached
    info = _read_data_info(h5py, path)
    _DATA_CACHE[key] = info
    while len(_DATA_CACHE) > DATA_INFO_CACHE_ENTRIES:
        _DATA_CACHE.popitem(last=False)
    return info


def _is_post(h5py: Any, path: Path) -> bool:
    with h5py.File(str(path), "r") as f:
        return any(_dataset(h5py, f, name) is not None for name in POST_MARKERS)


def _id_use(h5py: Any, np: Any, path: Path) -> tuple[int, ...] | None:
    """The POST's `id_use` attribute (the data types the inversion used), else None."""
    try:
        with h5py.File(str(path), "r") as f:
            raw = f.attrs.get("id_use")
        if raw is None:
            return None
        ids = np.asarray(raw).ravel()
        return tuple(int(v) for v in ids[:MAX_DATA_TYPES] if 1 <= int(v) <= MAX_DATA_TYPES)
    except Exception:  # noqa: BLE001 - an odd attribute is "not said"
        return None


def _sources(h5py: Any, np: Any, path: Path, find: FindPrior, prior: Path | None) -> _Sources:
    """Which DATA, PRIOR and POST files to read for `path` (a DATA or a POST file)."""
    if _is_post(h5py, path):
        if prior is not None:
            raise NotDataFile("a posterior names its own prior")
        post_info = _info(h5py, path)
        data = _usable_file(h5py, post_info.f5_data, find)
        info = None
        if data is not None:
            try:
                info = _data_info(h5py, data)
            except NotPosterior:
                info = None
            if info is not None and info.n != post_info.n:
                data, info = None, None  # not the DATA of this posterior
        return _Sources(
            source="post",
            data=data,
            prior=_usable_file(h5py, post_info.f5_prior, find),
            post=path,
            info=info,
            post_scalars=tuple(s for s in post_info.scalars if s in POST_MAP_SCALARS),
            id_use=_id_use(h5py, np, path),
        )
    info = _data_info(h5py, path)
    chosen = None
    if prior is not None:
        chosen = _usable_file(h5py, prior.name, lambda _name: prior)
        if chosen is None:
            raise NotDataFile("the prior cannot be read")
    return _Sources(source="data", data=path, prior=chosen, post=None, info=info)


def _prior_width(h5py: Any, prior: Path | None, id_prior: int) -> tuple[int, int] | None:
    """`(realizations, columns)` of the PRIOR's `/D{id_prior}`, or None."""
    if prior is None:
        return None
    with h5py.File(str(prior), "r") as fp:
        ds = _dataset(h5py, fp, f"D{id_prior}")
        if ds is None or not _numeric(ds) or len(ds.shape) not in (1, 2) or ds.shape[0] < 1:
            return None
        return int(ds.shape[0]), int(ds.shape[1]) if len(ds.shape) == 2 else 1


def _n_bins(h5py: Any, np: Any, src: _Sources, find: FindPrior) -> int:
    """Number of flight-height intervals of a merged posterior (`f5_post_bin`), else 0."""
    if src.post is None:
        return 0
    rows = row_source(h5py, np, src.post, _info(h5py, src.post), find, 0)
    return rows.n_bins or 0


def _type_of(src: _Sources, data_id: int) -> _DataType:
    if src.info is None or data_id not in src.info.types:
        raise NotDataFile("no such data type")
    return src.info.types[data_id]


def summarize_data(path: Path, find: FindPrior, prior: Path | None = None) -> DataSummary:
    """The structure of the observed data at `path` (a DATA file, or a POST file and the DATA it names)."""

    def work(h5py: Any, np: Any) -> DataSummary:
        src = _sources(h5py, np, path, find, prior)
        info = src.info
        geometry_file = src.data if info is not None else src.post
        n = info.n if info is not None else (_info(h5py, path).n if src.post else 0)
        geometry = info.geometry if info is not None else _info(h5py, path).geometry
        has_line = info.has_line if info is not None else _info(h5py, path).has_line
        extent = None
        lines: list[LineCount] = []
        truncated = False
        if geometry and geometry_file is not None:
            x, y = (
                _vector(h5py, np, geometry_file, "UTMX"),
                _vector(h5py, np, geometry_file, "UTMY"),
            )
            both = np.isfinite(x) & np.isfinite(y)
            if both.any():
                extent = Extent(
                    xmin=float(x[both].min()),
                    xmax=float(x[both].max()),
                    ymin=float(y[both].min()),
                    ymax=float(y[both].max()),
                )
        if has_line and geometry_file is not None:
            line = _vector(h5py, np, geometry_file, "LINE")
            whole = line[np.isfinite(line) & (line == np.floor(line)) & (np.abs(line) < 2**53)]
            ids, counts = np.unique(whole, return_counts=True)
            truncated = ids.size > MAX_LINES
            lines = [
                LineCount(id=int(i), count=int(c))
                for i, c in zip(ids[:MAX_LINES], counts[:MAX_LINES], strict=True)
            ]
        types = []
        for t in info.types.values() if info is not None else []:
            width = _prior_width(h5py, src.prior, t.id_prior)
            types.append(
                DataType(
                    id=t.id,
                    name=t.name,
                    label=t.label,
                    unit=t.unit,
                    n_data=t.n_data,
                    noise_model=t.noise_model,
                    noise_source=t.noise_source,  # type: ignore[arg-type]
                    id_prior=t.id_prior,
                    prior_compatible=width is not None and width[1] == t.n_data,
                    used_in_inversion=None if src.id_use is None else t.id in src.id_use,
                )
            )
        scalars = (["ELEVATION"] if info is not None and info.has_elevation else []) + list(
            src.post_scalars
        )
        not_inverted: dict[str, Any] = {}
        if src.post is not None:
            with h5py.File(str(src.post), "r") as f:
                post_n = _info(h5py, src.post).n
                inverted = inverted_soundings(h5py, np, src.post, f, post_n)
            not_inverted = not_inverted_fields(np, inverted, post_n)
        return DataSummary(
            **not_inverted,
            source=src.source,
            n_soundings=n,
            has_geometry=geometry,
            extent=extent,
            lines=lines,
            lines_truncated=truncated,
            data_types=types,
            data_found=info is not None,
            prior_found=src.prior is not None,
            has_post=src.post is not None,
            scalars=scalars,
            n_bins=_n_bins(h5py, np, src, find),
        )

    return _run(path, work)


# -- map -------------------------------------------------------------------------------------------------


def _data_limits(np: Any, values: Any) -> tuple[float, float, bool] | None:
    """`(low, high, log)`: the 1st-99th percentile of the finite values, log when positive over >= 2 decades (the
    data map's rule, also the y axis of the region panel); None when no value is finite."""
    finite = values[np.isfinite(values)]  # a copy: partitioned in place below
    if finite.size == 0:
        return None
    low, high = (float(v) for v in np.percentile(finite, [1, 99], overwrite_input=True))
    return low, high, bool(low > 0 and high / low >= LOG_MIN_RATIO)


def _data_colours(np: Any, values: Any) -> _Colours:
    """`plot_data_xy`'s viridis, limits the 1st-99th percentile, log when positive over >= 2 decades."""
    matplotlib = __import__("matplotlib")
    matplotlib.use("Agg")

    def call() -> _Colours:
        cmap = matplotlib.colormaps["viridis"]
        limits = _data_limits(np, values)
        if limits is None:
            return _Colours(
                cmap, "viridis", [0.0, 1.0], False, SOURCE_DATA_MAP, rule="data_percentiles"
            )
        low, high, log = limits
        if not high > low:
            high = low * 10 if log or low > 0 else low + 1.0
        return _Colours(cmap, "viridis", [low, high], log, SOURCE_DATA_MAP, rule="data_percentiles")

    return _library(call)


def data_map(
    path: Path,
    find: FindPrior,
    prior: Path | None = None,
    *,
    data_id: int | None = None,
    gate: int | None = None,
    scalar: str | None = None,
) -> ArrayResult:
    """`[4, M]` float32 rows `x, y, value, line_id`: `d_obs[:, gate]` of `/D{data_id}`, or a scalar (`ELEVATION`
    of the DATA file, `CHI2`, `T`, `EV`... of the POST file). Strided above `MAX_MAP_POINTS`."""

    def work(h5py: Any, np: Any) -> ArrayResult:
        src = _sources(h5py, np, path, find, prior)
        geometry_file = src.data if src.info is not None else src.post
        if geometry_file is None:
            raise NotDataFile("no geometry")
        geometry_info = src.info if src.info is not None else _info(h5py, path)
        if not geometry_info.geometry:
            raise NotDataFile("no geometry")
        n = geometry_info.n
        stride = max(1, math.ceil(n / MAX_MAP_POINTS))
        if scalar is not None:
            if scalar == "ELEVATION" and src.info is not None and src.info.has_elevation:
                assert src.data is not None
                values = _vector(h5py, np, src.data, "ELEVATION", stride)
            elif scalar in src.post_scalars and src.post is not None:
                values = _vector(h5py, np, src.post, scalar, stride)
            else:
                raise NotDataFile("no such scalar")
            values = np.where(np.isfinite(values), values, np.nan)
            colours = _colours(np, scalar=scalar, stat=None, model=0, values=values, prior=None)
            label = scalar
        else:
            assert data_id is not None and gate is not None
            t = _type_of(src, data_id)
            if not 0 <= gate < t.n_data:
                raise NotDataFile("no such gate")
            assert src.data is not None
            with h5py.File(str(src.data), "r") as f:
                ds = _dataset(h5py, f, f"D{data_id}", "d_obs")
                if ds is None:
                    raise NotDataFile("array missing")
                column = ds[::stride, gate] if len(ds.shape) == 2 else ds[::stride]
                values = np.asarray(column, dtype=np.float64)
            values = np.where(np.isfinite(values), values, np.nan)
            colours = _data_colours(np, values)
            what = t.label or t.name or f"D{data_id}"
            label = f"D{data_id} {what}, data #{gate}" + (f" ({t.unit})" if t.unit else "")
        x = _vector(h5py, np, geometry_file, "UTMX", stride)
        y = _vector(h5py, np, geometry_file, "UTMY", stride)
        line = (
            _vector(h5py, np, geometry_file, "LINE", stride)
            if geometry_info.has_line
            else np.full(x.shape, np.nan)
        )
        body = np.stack([x, y, values, line]).astype("<f4")
        meta = MapMeta(
            shape=list(body.shape),
            columns=COLUMNS_MAP,
            stride=stride,
            n_total=n,
            **_meta_fields(np, colours, label),
        )
        return ArrayResult(body.tobytes(), meta)

    return _run(path, work)


# -- rows of observed data ------------------------------------------------------------------------------


def _spans(np: Any, rows: Any, per_row: int, *, gaps: bool = True) -> list[Any]:
    """The sorted unique `rows` cut into pieces, each read with ONE slice `ds[piece[0] : piece[-1] + 1]`: a gap of
    up to `READ_GAP_ELEMENTS / per_row` unwanted rows is read rather than paying another HDF5 call (a lasso holds
    many short runs, one per pass of a flight line; `gaps=False`: any gap), and no slice is longer than
    `READ_SLICE_ELEMENTS / per_row` rows (the memory of one read stays bounded)."""
    if rows.size == 0:
        return []
    gap = max(1, READ_GAP_ELEMENTS // per_row) if gaps else int(rows[-1]) + 1
    longest = max(1, READ_SLICE_ELEMENTS // per_row)
    pieces = []
    for part in np.split(rows, np.flatnonzero(np.diff(rows) > gap) + 1):
        while part.size:
            take = max(1, int(np.searchsorted(part, int(part[0]) + longest)))
            pieces.append(part[:take])
            part = part[take:]
    return pieces


def _slabs(np: Any, rows: Any, ds: Any) -> list[Any]:
    """The sorted unique `rows` of `ds` cut into pieces, each read with ONE slice `ds[piece[0] : piece[-1] + 1]`.

    Chunked storage (gzip): a piece covers whole chunk rows (`ds.chunks[0]` file rows): it never skips a chunk row
    and spans at most `READ_SLICE_ELEMENTS` values' worth of chunk rows, so every chunk is decompressed once and one
    read holds h5py's global lock (shared by every request) for a bounded time. Contiguous storage: `_spans`."""
    per_row = max(1, math.prod(ds.shape[1:]))
    chunks = getattr(ds, "chunks", None)
    if rows.size == 0 or not chunks:
        return _spans(np, rows, per_row)
    block = max(1, int(chunks[0]))
    per_slab = max(1, READ_SLICE_ELEMENTS // (block * per_row))  # chunk rows of one read
    ids, starts = np.unique(rows // block, return_index=True)
    pieces, first, begin = [], int(ids[0]), 0
    for b, s, prev in zip(ids[1:], starts[1:], ids[:-1], strict=True):
        if b - prev > 1 or b - first >= per_slab:
            pieces.append(rows[begin:s])
            first, begin = int(b), int(s)
    pieces.append(rows[begin:])
    # one chunk row larger than the budget (very wide rows): cut it by rows, never at a gap
    return [p for piece in pieces for p in _spans(np, piece, per_row, gaps=False)]


def _read_rows32(
    np: Any, ds: Any, rows: Any, width: int, transform: Callable[[Any], Any] | None = None
) -> Any:
    """`ds[rows]` as ONE preallocated float32 `[len(rows), width]` array, non-finite values NaN, read slab by slab
    (`_slabs`). Without `transform` HDF5 converts to float32 while reading (no float64 copy); with it (the
    square root of a `Cd` diagonal) each bounded slab is transformed in its stored type, then stored as float32."""
    out = np.empty((rows.size, width), dtype=np.float32)
    source = ds if transform is not None else ds.astype("<f4")
    pos = 0
    for r in _slabs(np, rows, ds):
        start = int(r[0])
        block = np.asarray(source[start : int(r[-1]) + 1])
        if transform is not None:
            block = transform(block)
        part = out[pos : pos + r.size]
        part[...] = block.reshape(block.shape[0], width)[r - start]
        part[~np.isfinite(part)] = np.nan
        pos += r.size
        if pos < rows.size:
            # h5py's global lock is not fair: without a pause this thread takes it straight back and a request of
            # another thread waits through every slab (measured: 0.5-0.75 s stalls of a 25 ms sounding request)
            time.sleep(SLAB_PAUSE)
    return out


def _obs_rows(h5py: Any, np: Any, f: Any, t: _DataType, rows: Any) -> tuple[Any, Any]:
    """`(d_obs [n, G], d_std [n, G] or None)` float32 of the sorted unique file rows `rows` (`_read_rows32`).

    `d_std` as `plot_data_prior_post` takes it: the stored `d_std`, else the square root of the diagonal of the
    sounding's 3-D `Cd[i]` or of the shared 2-D `Cd` (the matrix the sampler uses for every sounding; the library
    figure reads `sqrt(Cd)[i, :]` there, inventory R-U13, which is wrong); else none."""
    key = f"D{t.id}"
    obs = _dataset(h5py, f, key, "d_obs")
    if obs is None:
        raise NotDataFile("array missing")
    d_obs = _read_rows32(np, obs, rows, t.n_data)
    d_std = None
    if t.noise_source == "d_std":
        d_std = _read_rows32(np, _dataset(h5py, f, key, "d_std"), rows, t.n_data)
    elif t.noise_source == "Cd":
        cd = _dataset(h5py, f, key, "Cd")
        if len(cd.shape) == 3 and cd.shape[1] == cd.shape[2] == t.n_data:
            d_std = _read_rows32(
                np, cd, rows, t.n_data, lambda b: np.sqrt(np.diagonal(b, axis1=1, axis2=2))
            )
        elif len(cd.shape) == 2 and cd.shape[0] == cd.shape[1] == t.n_data:
            diagonal = np.sqrt(np.diagonal(np.asarray(cd[()], dtype=np.float64)))
            d_std = np.ascontiguousarray(
                np.broadcast_to(_finite32(np, diagonal), (rows.size, t.n_data))
            )
    return d_obs, d_std


def _line_rows(h5py: Any, np: Any, path: Path, line: int) -> Any:
    ids = _vector(h5py, np, path, "LINE")
    rows = np.flatnonzero(ids == float(line))
    if rows.size == 0 or rows.size > MAX_SECTION_SOUNDINGS:
        raise NotDataFile("no such line, or too long")
    return rows


def data_line(
    path: Path,
    find: FindPrior,
    prior: Path | None = None,
    *,
    data_id: int,
    line: int,
) -> ArrayResult:
    """`[n, 3 + 2G]` float32: distance (m, cumulative along file order), elevation, sounding index, then `d_obs`
    and `d_std` (NaN when there is no noise) of every sounding of one line. At most 20,000 soundings."""

    def work(h5py: Any, np: Any) -> ArrayResult:
        src = _sources(h5py, np, path, find, prior)
        t = _type_of(src, data_id)
        assert src.info is not None and src.data is not None
        if not (src.info.geometry and src.info.has_line):
            raise NotDataFile("no geometry or lines")
        rows = _line_rows(h5py, np, src.data, line)
        x = _vector(h5py, np, src.data, "UTMX")[rows]
        y = _vector(h5py, np, src.data, "UTMY")[rows]
        step = np.nan_to_num(np.hypot(np.diff(x), np.diff(y)), nan=0.0)
        distance = np.concatenate([[0.0], np.cumsum(step)])
        elevation = (
            _vector(h5py, np, src.data, "ELEVATION")[rows]
            if src.info.has_elevation
            else np.full(rows.size, np.nan)
        )
        with h5py.File(str(src.data), "r") as f:
            d_obs, d_std = _obs_rows(h5py, np, f, t, rows)
        body = np.empty((rows.size, 3 + 2 * t.n_data), dtype="<f4")
        body[:, 0] = distance
        body[:, 1] = _finite32(np, elevation)
        body[:, 2] = rows
        body[:, 3 : 3 + t.n_data] = d_obs
        body[:, 3 + t.n_data :] = d_std if d_std is not None else np.nan
        meta = LineMeta(
            shape=list(body.shape),
            columns=COLUMNS_SECTION,
            line=line,
            data_id=data_id,
            n_data=t.n_data,
            noise_source="none" if d_std is None else t.noise_source,  # type: ignore[arg-type]
        )
        return ArrayResult(body.tobytes(), meta)  # type: ignore[arg-type]

    return _run(path, work)


# -- one sounding ---------------------------------------------------------------------------------------


# The predicted data of a sounding are `PRIOR/D{id_prior}[i_use[index, :nr]]` (stored order, duplicates kept, as
# `plot_data_prior_post` draws them). Which rows of which PRIOR: `_accepted_rows`; whether the PRIOR's array fits
# and how many rows are kept: `_prior_data` and `_kept`. The sounding route reads them with `_predicted`, the region
# posterior route with ONE read of all its soundings' rows per PRIOR file (`_region_rows`, under both its medians
# and its curves): same rows, same values.


def _accepted_rows(
    h5py: Any,
    np: Any,
    src: _Sources,
    find: FindPrior,
    index: int,
    nr: int,
    rows: RowSource | None = None,
) -> tuple[Any | None, RowSource]:
    """`(i_use[index, :nr] or None, where to read them)`. A merged posterior (`f5_post_bin`) is read through the
    sounding's flight-height interval (`post_arrays.row_source`): that interval's `i_use` into that interval's
    prior, nothing when either is missing. `rows` may pass the `RowSource` of an ORDINARY posterior from an
    earlier call (it is the file itself and its `f5_prior` for every sounding)."""
    if rows is None:
        rows = RowSource(post=None, prior=src.prior)
        if src.post is not None:
            rows = row_source(h5py, np, src.post, _info(h5py, src.post), find, index)
    first = accepted(h5py, np, rows.post, index, nr) if src.post is not None else None
    if rows.prior is None or first is None or not first.size:
        return None, rows
    return first, rows


def _kept(ds: Any, t: _DataType, first: Any) -> Any | None:
    """The accepted rows read from the PRIOR data `ds` (a `_prior_data`): all inside it, at most
    `MAX_SOUNDING_ELEMENTS` values; None when a row is outside."""
    if int(first.min()) < 0 or int(first.max()) >= int(ds.shape[0]):
        return None
    return first[: max(1, min(int(first.size), MAX_SOUNDING_ELEMENTS // t.n_data))]


def _predicted(
    h5py: Any, np: Any, src: _Sources, t: _DataType, find: FindPrior, index: int, nr: int
) -> tuple[Any | None, RowSource]:
    """`(d_pred [nr, G] float32 or None, where it was read)`: the data predicted by the first `nr` accepted
    realizations of sounding `index`. None without a POST, a prior, accepted realizations or a matching
    `/D{id_prior}`."""
    first, rows = _accepted_rows(h5py, np, src, find, index, nr)
    if first is None or rows.prior is None:
        return None, rows
    with h5py.File(str(rows.prior), "r") as fp:
        ds = _prior_data(h5py, fp, t)
        kept = _kept(ds, t, first) if ds is not None else None
        return (_rows(np, ds, kept) if kept is not None else None), rows


def data_sounding(
    path: Path,
    find: FindPrior,
    prior: Path | None = None,
    *,
    data_id: int,
    index: int,
    nr: int = 100,
    nr_prior: int = 0,
    sample_key: str = "",
) -> ArrayResult:
    """The observed data of one sounding and, with a POST file, the data predicted by its accepted realizations
    (`PRIOR/D{id_prior}[i_use[index, :nr]]`, as `plot_data_prior_post` draws them, duplicates kept). The body and
    `X-Array-Meta` are the explore sounding's (`SoundingMeta`) without model blocks.

    A merged posterior (`f5_post_bin`, one posterior and prior per flight-height interval) is read through the
    sounding's interval (`post_arrays.row_source`): its `i_use` into its own prior data, and `nr_prior > 0` adds the
    block `d_prior` with random realizations of THAT prior (`bin`, `n_bins`, `bin_edges` in the meta)."""

    def work(h5py: Any, np: Any) -> ArrayResult:
        src = _sources(h5py, np, path, find, prior)
        t = _type_of(src, data_id)
        assert src.info is not None and src.data is not None
        if not 0 <= index < src.info.n:
            raise NotDataFile("no such sounding")
        with h5py.File(str(src.data), "r") as f:
            d_obs, d_std = _obs_rows(h5py, np, f, t, np.asarray([index]))
            x = _scalar_at(h5py, np, f, "UTMX", index) if src.info.geometry else None
            y = _scalar_at(h5py, np, f, "UTMY", index) if src.info.geometry else None
            line = _scalar_at(h5py, np, f, "LINE", index) if src.info.has_line else None
            elevation = (
                _scalar_at(h5py, np, f, "ELEVATION", index) if src.info.has_elevation else None
            )
        scalars: dict[str, float | None] = {"EV": None, "CHI2": None, "T": None, "N_UNIQUE": None}
        inverted = None
        if src.post is not None:
            post_info = _info(h5py, src.post)
            with h5py.File(str(src.post), "r") as f:
                n_post = post_info.n
                if index < n_post and inverted_at(h5py, np, src.post, f, n_post, index) is False:
                    inverted = False
                for name in scalars:
                    if name in post_info.scalars:
                        scalars[name] = _scalar_at(h5py, np, f, name, index)
        d_pred, rows = _predicted(h5py, np, src, t, find, index, nr)
        # The prior curves of a merged posterior differ per interval: they come with the sounding (the same sample
        # for every sounding of one interval), never from the first prior.
        sample = None
        if rows.n_bins is not None and rows.prior is not None and nr_prior > 0:
            used = 0 if d_pred is None else int(d_pred.size)
            sample = _prior_sample(
                h5py,
                np,
                rows.prior,
                t.n_data,
                key=f"{sample_key}\0D{t.id_prior}",
                index=int(rows.bin or 0),
                nr_prior=nr_prior,
                budget=max(0, MAX_SOUNDING_ELEMENTS - used),
                data_key=f"D{t.id_prior}",
            )
        blocks: list[tuple[str, Any]] = [("d_obs", d_obs[0])]
        if d_std is not None:
            blocks.append(("d_std", d_std[0]))
        if d_pred is not None:
            blocks.append(("d_pred", d_pred))
        if sample is not None:
            blocks.append(("d_prior", sample[0]))
        described, offset = [], 0
        for name, array in blocks:
            described.append(ArrayBlock(name=name, offset=offset, shape=list(array.shape)))
            offset += int(array.size)
        body = b"".join(np.ascontiguousarray(a, dtype="<f4").tobytes() for _, a in blocks)
        what = " ".join(
            part
            for part in (t.label or t.name or f"D{t.id}", f"({t.unit})" if t.unit else None)
            if part
        )
        label = f"Sounding {index}" + (f", line {int(line)}" if line is not None else "")
        meta = SoundingMeta(
            blocks=described,
            index=index,
            model=1,
            label=f"{label}, D{t.id} {what}",
            data_found=True,
            prior_found=src.prior is not None,
            clim=[0.0, 1.0],
            log=False,
            cmap="",
            lut=[],
            colour_source="",
            colour_defined_in_prior=False,
            clim_defined=False,
            cmap_defined=False,
            has_stats=False,
            has_std=False,
            has_log_stats=False,
            log_base="unknown",
            noise_source="none" if d_std is None else t.noise_source,  # type: ignore[arg-type]
            noise_model=t.noise_model,
            z_source="none",
            gates=None,
            nr_returned=int(d_pred.shape[0]) if d_pred is not None else 0,
            n_gates=t.n_data,
            n_layers=0,
            EV=scalars["EV"],
            CHI2=scalars["CHI2"],
            T=scalars["T"],
            N_UNIQUE=scalars["N_UNIQUE"],
            x=x,
            y=y,
            line=None if line is None or line != int(line) else int(line),
            elevation=elevation,
            nr_prior_returned=int(sample[0].shape[0]) if sample is not None else 0,
            prior_sample_seed=sample[1] if sample is not None else None,
            prior_sample_source="random" if sample is not None else None,
            inverted=inverted,
            **_bin_fields(rows),
        )
        return ArrayResult(body, meta)

    return _run(path, work)


# -- the prior's data ------------------------------------------------------------------------------------


def _prior_data(h5py: Any, fp: Any, t: _DataType) -> Any | None:
    """The PRIOR's `/D{id_prior}` when it fits the data type (2-D, `n_data` columns), else None."""
    ds = _dataset(h5py, fp, f"D{t.id_prior}")
    if ds is None or not _numeric(ds) or len(ds.shape) != 2 or ds.shape[1] != t.n_data:
        return None
    return ds


def _column_stats(np: Any, values: Any, *, overwrite: bool = False) -> tuple[Any, Any]:
    """`(p5/p50/p95 [3, G] float32, finite values [G])` per column of `values [n, G]`, over the finite values
    only (what `np.nanpercentile` gives, without its all-NaN warning: a column with no finite value stays NaN).

    Columns that are all finite are done together; the others one by one on a copy of their finite values.
    `overwrite=True` lets the all-finite case partition `values` in place (the caller no longer needs it)."""
    n, width = values.shape
    out = np.full((3, width), np.nan, dtype=np.float32)
    finite = np.isfinite(values)
    counts = finite.sum(axis=0)
    if n == 0:
        return out, counts
    full = counts == n
    if full.all():
        out[:] = np.percentile(values, QUANTILES, axis=0, overwrite_input=overwrite)
    elif full.any():
        columns = np.flatnonzero(full)
        out[:, columns] = np.percentile(values[:, columns], QUANTILES, axis=0, overwrite_input=True)
    for g in np.flatnonzero(~full & (counts > 0)):
        out[:, g] = np.percentile(values[finite[:, g], g], QUANTILES, overwrite_input=True)
    return out, counts


def _column_median(np: Any, values: Any) -> Any:
    """`[G]` float64: the median per column of `values [n, G]` over its finite values (NaN when none), as
    `np.nanmedian` without its all-NaN warning."""
    values = np.asarray(values, dtype=np.float64)
    finite = np.isfinite(values)
    if finite.all():
        return np.median(values, axis=0)
    out = np.full(values.shape[1], np.nan)
    for g in np.flatnonzero(finite.any(axis=0)):
        out[g] = np.median(values[finite[:, g], g])
    return out


def _prior_quantiles(np: Any, ds: Any) -> tuple[Any, int]:
    """`(p5/p50/p95 [3, G] float32, rows used)` of the PRIOR data `ds` over its first `PRIOR_QUANTILE_ROWS` rows
    (realizations are independent draws, so the first rows are a fair fixed sample)."""
    head = np.asarray(ds[: min(PRIOR_QUANTILE_ROWS, int(ds.shape[0]))], dtype=np.float64)
    head = head.reshape(head.shape[0], -1)
    return _column_stats(np, head, overwrite=True)[0], int(head.shape[0])


def data_prior(
    path: Path,
    find: FindPrior,
    prior: Path | None = None,
    *,
    data_id: int,
    nr: int = 100,
    sample_key: str,
) -> ArrayResult:
    """`[3 + k, G]` float32: the p5, p50, p95 of the PRIOR's `/D{id_prior}` over its first `PRIOR_QUANTILE_ROWS`
    rows, then `k <= nr` distinct random realizations (seed `prior_sample_seed(sample_key, prior size, mtime,
    data_id, nr)`: the same sample for every sounding, so it is fetched once)."""

    def work(h5py: Any, np: Any) -> ArrayResult:
        src = _sources(h5py, np, path, find, prior)
        t = _type_of(src, data_id)
        if src.prior is None:
            raise NotDataFile("no prior")
        if _n_bins(h5py, np, src, find) > 0:  # one prior per interval: they come with each sounding
            raise NotDataFile("a merged posterior has one prior per interval")
        stat = src.prior.stat()
        with h5py.File(str(src.prior), "r") as fp:
            ds = _prior_data(h5py, fp, t)
            if ds is None:
                raise NotDataFile("the prior has no matching data")
            n_prior = int(ds.shape[0])
            quant, n_rows = _prior_quantiles(np, ds)
            count = min(nr, MAX_PRIOR_SAMPLE, n_prior)
            seed = None
            sample = np.zeros((0, t.n_data), dtype=np.float32)
            if count > 0:
                seed = prior_sample_seed(sample_key, stat.st_size, stat.st_mtime_ns, data_id, nr)
                sample = _rows(np, ds, prior_sample_indices(np, seed, n_prior, count))
        body = np.concatenate([quant, sample]).astype("<f4")
        meta = PriorDataMeta(
            shape=list(body.shape),
            data_id=data_id,
            id_prior=t.id_prior,
            n_data=t.n_data,
            quantiles=list(QUANTILES),
            n_quantile_rows=n_rows,
            nr_returned=int(sample.shape[0]),
            prior_sample_seed=seed,
            n_prior=n_prior,
        )
        return ArrayResult(body.tobytes(), meta)  # type: ignore[arg-type]

    return _run(path, work)


# -- a region (the map's lasso or box) -------------------------------------------------------------------


def _region(np: Any, indices: Any, n: int) -> Any:
    """The sorted distinct sounding indices of a region (int64); any index outside `0..n-1` is
    `RegionOutOfRange`, more than `MAX_REGION_SOUNDINGS` is refused, and so is a file of more than
    `MAX_FLOAT32_INDEX` soundings (its indices would not survive float32 in `curve_index` / `post_index`)."""
    if n > MAX_FLOAT32_INDEX:
        raise RegionOutOfRange("too many soundings for float32 indices")
    unique = np.unique(np.asarray(indices, dtype=np.int64).ravel())
    if unique.size == 0 or unique.size > MAX_REGION_SOUNDINGS:
        raise RegionOutOfRange("empty or too large")
    if int(unique[0]) < 0 or int(unique[-1]) >= n:
        raise RegionOutOfRange("no such sounding")
    return unique


def region_seed(key: str, data_id: int, unique: Any) -> int:
    """The seed of a region's random subsample: the first 6 bytes (a JSON-safe integer) of the SHA-256 of
    `"{key}\\0{data_id}\\0"` and the sorted distinct indices as little-endian int64 (`key` is the project-relative
    path), so the same request draws the same soundings."""
    digest = hashlib.sha256(f"{key}\0{data_id}\0".encode())
    digest.update(unique.astype("<i8").tobytes())
    return int.from_bytes(digest.digest()[:6], "big")


def region_subsample(np: Any, seed: int, unique: Any, count: int) -> Any:
    """`count` distinct soundings of `unique` (all of them when `count >= unique.size`), sorted:
    `unique[sort(default_rng(seed).choice(unique.size, count, replace=False))]`."""
    if count >= unique.size:
        return unique
    if count <= 0:
        return unique[:0]
    picks = np.random.default_rng(seed).choice(unique.size, size=count, replace=False)
    return unique[np.sort(picks)]


def region_draw(np: Any, seed: int, unique: Any, n_data: int, count: int) -> tuple[Any, Any]:
    """`(stats_rows, chosen)`: the region's soundings behind the statistics (all of `unique`, or a seeded
    subsample of `REGION_STATS_ELEMENTS // n_data` of them) and `count` of those drawn at random (at most
    `MAX_SOUNDING_ELEMENTS // n_data`), both sorted. The ONE draw of `data_region`'s `curve_index` and
    `data_region_posterior`'s `post_curve_index` soundings: with the same `count` they are the same soundings."""
    stats_rows = region_subsample(np, seed, unique, max(1, REGION_STATS_ELEMENTS // n_data))
    count = min(count, int(stats_rows.size), MAX_SOUNDING_ELEMENTS // n_data)
    return stats_rows, region_subsample(np, seed, stats_rows, count)


def _pack(np: Any, blocks: list[tuple[str, Any]]) -> tuple[list[ArrayBlock], bytes]:
    described, offset = [], 0
    for name, array in blocks:
        described.append(ArrayBlock(name=name, offset=offset, shape=list(array.shape)))
        offset += int(array.size)
    body = b"".join(np.ascontiguousarray(a, dtype="<f4").tobytes() for _, a in blocks)
    return described, body


def _what(t: _DataType) -> str:
    unit = f"({t.unit})" if t.unit else None
    return " ".join(part for part in (t.label or t.name or f"D{t.id}", unit) if part)


def data_region(
    path: Path,
    find: FindPrior,
    prior: Path | None = None,
    *,
    data_id: int,
    indices: Any,
    n_curves: int = DEFAULT_REGION_CURVES,
    sample_key: str,
) -> ArrayResult:
    """The observed data of the soundings of a region (the map's lasso or box), as float32 blocks:

    - `curves [k, G]`: `d_obs` of `k = min(n_curves, n_stats, MAX_SOUNDING_ELEMENTS // G)` random soundings
      (`region_subsample` with `region_seed(sample_key, data_id, indices)`), sorted by index; `curve_index [k]`;
    - `obs_pct [3, G]`: the nan-aware p5, p50, p95 of `d_obs` over the `n_stats` soundings, `n_valid [G]` their
      finite values per data number;
    - `std_pct [3, G]`: the same of `d_std`, and `noise_band [2, G]`: `obs_pct[1] -/+ 2 * std_pct[1]` (lower,
      upper; the median observed data +/- two median standard deviations); both left out without noise;
    - `prior_pct [3, G]`: the `/data/prior` percentiles of the PRIOR's `/D{id_prior}` (left out without a fitting
      PRIOR, and for a merged posterior, whose prior differs per flight-height interval: `prior_source`).

    `n_stats` is every selected sounding, or, when `selected * G > REGION_STATS_ELEMENTS`, a seeded subsample of
    `REGION_STATS_ELEMENTS // G` of them (`stats_subsampled`; the curves are drawn from it, still a uniform random
    sample of the selection). Only those rows are read, straight into float32 (`_read_rows32`). An index outside
    the file, or a file of more than `MAX_FLOAT32_INDEX` soundings, is `RegionOutOfRange`."""

    def work(h5py: Any, np: Any) -> ArrayResult:
        src = _sources(h5py, np, path, find, prior)
        t = _type_of(src, data_id)
        assert src.info is not None and src.data is not None
        unique = _region(np, indices, src.info.n)
        seed = region_seed(sample_key, data_id, unique)
        stats_rows, chosen = region_draw(np, seed, unique, t.n_data, n_curves)
        with h5py.File(str(src.data), "r") as f:
            d_obs, d_std = _obs_rows(h5py, np, f, t, stats_rows)
        curves = d_obs[np.searchsorted(stats_rows, chosen)]
        limits = _data_limits(np, d_obs)
        obs_pct, n_valid = _column_stats(np, d_obs, overwrite=True)  # d_obs is not used after this
        del d_obs
        blocks: list[tuple[str, Any]] = [
            ("curves", curves),
            ("curve_index", chosen.astype(np.float32)),
            ("obs_pct", obs_pct),
            ("n_valid", n_valid.astype(np.float32)),
        ]
        noise = "none" if d_std is None else t.noise_source
        if d_std is not None:
            std_pct, _ = _column_stats(np, d_std, overwrite=True)
            del d_std
            middle, spread = obs_pct[1].astype(np.float64), 2.0 * std_pct[1].astype(np.float64)
            blocks.append(("std_pct", std_pct))
            blocks.append(("noise_band", np.stack([middle - spread, middle + spread])))
        prior_source, n_rows = "none", 0
        if _n_bins(h5py, np, src, find) > 0:
            prior_source = "merged"
        elif src.prior is not None:
            with h5py.File(str(src.prior), "r") as fp:
                ds = _prior_data(h5py, fp, t)
                if ds is not None:
                    quant, n_rows = _prior_quantiles(np, ds)
                    blocks.append(("prior_pct", quant))
                    prior_source = "first_rows"
        described, body = _pack(np, blocks)
        meta = RegionDataMeta(
            blocks=described,
            data=data_id,
            label=f"{unique.size} soundings, D{t.id} {_what(t)}",
            unit=t.unit,
            n_selected=int(unique.size),
            n_stats=int(stats_rows.size),
            stats_subsampled=bool(stats_rows.size < unique.size),
            n_curves=int(chosen.size),
            n_gates=t.n_data,
            log=limits is not None and limits[2],
            seed=seed,
            quantiles=list(QUANTILES),
            noise_source=noise,  # type: ignore[arg-type]
            prior_source=prior_source,  # type: ignore[arg-type]
            n_prior_quantile_rows=n_rows,
            id_prior=t.id_prior,
        )
        return ArrayResult(body, meta)  # type: ignore[arg-type]

    return _run(path, work)


def _region_rows(
    h5py: Any,
    np: Any,
    src: _Sources,
    t: _DataType,
    find: FindPrior,
    wanted: list[tuple[int, int]],
) -> tuple[Iterator[tuple[int, Any]], int | None]:
    """`(rows, n_bins)` for the `(sounding, nr)` pairs `wanted`: `rows` yields `(sounding, d_pred [k, G] float32)`,
    the rows of `_accepted_rows` and `_kept` exactly as `_predicted` reads them for one sounding
    (`PRIOR/D{id_prior}[i_use[sounding, :nr]]`, stored order, duplicates kept; a merged posterior through the
    sounding's flight-height interval), but the union of the rows of a batch of soundings is read once per PRIOR file
    (a PRIOR's data are gzip chunks: reading them per sounding decompresses the same chunks again and again), slab by
    slab (`_read_rows32`: chunk-aligned contiguous slices of bounded size, so no single read holds h5py's global lock
    for long). A batch holds at most `READ_SLICE_ELEMENTS` values of rows. Soundings without predicted data are not
    yielded; the others come grouped by PRIOR file, in the order of `wanted` within one file. `n_bins` is known
    before the first row is read."""
    plan: dict[Path, list[tuple[int, Any]]] = {}
    shared: RowSource | None = None
    n_bins = None
    for index, nr in wanted:
        first, rows = _accepted_rows(h5py, np, src, find, index, nr, shared)
        if rows.n_bins is None and rows.post is not None:
            shared = rows  # an ordinary posterior: the same files for every sounding
        n_bins = rows.n_bins
        if first is not None and rows.prior is not None:
            plan.setdefault(rows.prior, []).append((index, first))

    def read() -> Iterator[tuple[int, Any]]:
        budget = max(1, READ_SLICE_ELEMENTS // t.n_data)  # rows of one read
        for prior_file, items in plan.items():
            with h5py.File(str(prior_file), "r") as fp:
                ds = _prior_data(h5py, fp, t)
                if ds is None:
                    continue
                kept = [(i, k) for i, first in items if (k := _kept(ds, t, first)) is not None]
                start = 0
                while start < len(kept):
                    stop, size = start, 0
                    while stop < len(kept) and (
                        stop == start or size + kept[stop][1].size <= budget
                    ):
                        size += int(kept[stop][1].size)
                        stop += 1
                    batch = kept[start:stop]
                    union = np.unique(np.concatenate([k for _, k in batch]))
                    values = _read_rows32(np, ds, union, t.n_data)
                    for i, k in batch:
                        yield i, values[np.searchsorted(union, k)]  # = `_rows(np, ds, k)`
                    start = stop

    return read(), n_bins


def _region_medians(
    h5py: Any, np: Any, src: _Sources, t: _DataType, find: FindPrior, chosen: Any, nr: int
) -> tuple[dict[int, Any], int | None]:
    """`({sounding: median over its d_pred [G] float64}, n_bins)` for the soundings `chosen`, each over its first
    `nr` accepted realizations (`_region_rows`). Soundings without predicted data are absent."""
    rows, n_bins = _region_rows(h5py, np, src, t, find, [(int(i), nr) for i in chosen])
    return {i: _column_median(np, d_pred) for i, d_pred in rows}, n_bins


@dataclass(frozen=True)
class _RegionCurves:
    curves: Any  # [n, G] float32
    index: Any  # [n] the sounding of each row
    counts: list[int]  # rows per sounding with rows
    n_bins: int | None


def _region_curves(
    h5py: Any, np: Any, src: _Sources, t: _DataType, find: FindPrior, chosen: Any, count: int
) -> _RegionCurves:
    """At most `count` posterior predicted realizations from the soundings `chosen` (sorted): `q, r =
    divmod(count, m)` for `m = chosen.size`; the k-th sounding takes its first `q + 1` (k < r) or `q` accepted
    realizations (`_region_rows`: fewer when `i_use` has fewer columns). Soundings without predicted data give no
    rows and are not refilled. Rows ordered by sounding, then by `i_use` column."""
    m = int(chosen.size)
    got: dict[int, Any] = {}
    n_bins = None
    if m > 0 and count > 0:
        q, r = divmod(count, m)
        wanted = [(int(i), q + 1 if k < r else q) for k, i in enumerate(chosen)]
        rows, n_bins = _region_rows(h5py, np, src, t, find, [w for w in wanted if w[1] > 0])
        got = dict(rows)
    used = sorted(got)
    if not used:
        return _RegionCurves(np.empty((0, t.n_data), np.float32), np.empty(0), [], n_bins)
    counts = [int(got[i].shape[0]) for i in used]
    return _RegionCurves(
        np.concatenate([got[i] for i in used]),
        np.repeat(np.asarray(used, dtype=np.float64), counts),
        counts,
        n_bins,
    )


def data_region_posterior(
    path: Path,
    find: FindPrior,
    prior: Path | None = None,
    *,
    data_id: int,
    indices: Any,
    max_soundings: int = DEFAULT_REGION_POSTERIOR,
    nr: int = 100,
    n_post_curves: int = 0,
    percentiles: bool = True,
    sample_key: str,
) -> ArrayResult:
    """The posterior predicted data of a region of a POST file, as float32 blocks `post_pct [3, G]` and
    `post_index [m]` (with `percentiles`), then `post_curves [n, G]` and `post_curve_index [n]` (with
    `n_post_curves > 0`).

    Percentiles: at most `max_soundings` of the selected soundings are drawn (`region_subsample`, the seed of
    `data_region`). For each, the median over its first `nr` accepted realizations of the predicted data, read
    exactly as the sounding route reads them (`_predicted`: `PRIOR/D{id_prior}[i_use[i, :nr]]`, a merged posterior
    through the sounding's flight-height interval); `post_pct` is the p5, p50, p95 across those medians. Soundings
    without predicted data (an interval file missing, a PRIOR that does not fit) are left out of `post_index`; none
    at all is a `200` with `m = 0` and NaN percentiles. `percentiles=False` skips them (`n_sampled`,
    `n_post_soundings` 0).

    Curves: `n = min(n_post_curves, MAX_SOUNDING_ELEMENTS // G)` rows over the soundings `region_draw` draws for
    `data_region`'s `curve_index` with the same count (so with `n_curves == n_post_curves` the posterior's soundings
    are the observed curves' soundings), split `divmod(n, m)` by `_region_curves`: each sounding's first accepted
    realizations, read as `_predicted` reads them. One sounding gives exactly the sounding route's `d_pred` with
    `nr = n_post_curves`.

    Neither percentiles nor curves is a `ValueError` (the route answers the constant `422` before). A DATA file, or a
    `prior` with a POST file, is `NotDataFile` (the constant `409`)."""
    if not percentiles and n_post_curves <= 0:
        raise ValueError("nothing requested")

    def work(h5py: Any, np: Any) -> ArrayResult:
        src = _sources(h5py, np, path, find, prior)
        if src.post is None:
            raise NotDataFile("not a posterior")
        t = _type_of(src, data_id)
        assert src.info is not None
        unique = _region(np, indices, src.info.n)
        seed = region_seed(sample_key, data_id, unique)
        blocks: list[tuple[str, Any]] = []
        n_bins = None
        n_sampled = n_post = 0
        n_not_inverted = 0
        with h5py.File(str(src.post), "r") as f:
            post_n = _info(h5py, src.post).n
            inverted = inverted_soundings(h5py, np, src.post, f, post_n)
        if inverted.mask is not None and unique.size and int(unique.max()) < post_n:
            n_not_inverted = int(np.count_nonzero(~inverted.mask[unique.astype(np.int64)]))
        if percentiles:
            chosen = region_subsample(np, seed, unique, max_soundings)
            medians, n_bins = _region_medians(h5py, np, src, t, find, chosen, nr)
            used = sorted(medians)
            stacked = np.asarray([medians[i] for i in used], dtype=np.float64).reshape(-1, t.n_data)
            blocks.append(("post_pct", _column_stats(np, stacked, overwrite=True)[0]))
            blocks.append(("post_index", np.asarray(used, dtype=np.float32)))
            n_sampled, n_post = int(chosen.size), len(used)
        counts: list[int] = []
        if n_post_curves > 0:
            count = min(n_post_curves, MAX_SOUNDING_ELEMENTS // t.n_data)
            _, drawn = region_draw(np, seed, unique, t.n_data, count)
            curves = _region_curves(h5py, np, src, t, find, drawn, count)
            n_bins = curves.n_bins if n_bins is None else n_bins
            counts = curves.counts
            blocks.append(("post_curves", curves.curves))
            blocks.append(("post_curve_index", curves.index.astype(np.float32)))
        described, body = _pack(np, blocks)
        meta = RegionPosteriorMeta(
            blocks=described,
            data=data_id,
            label=f"{unique.size} soundings, D{t.id} {_what(t)}",
            n_selected=int(unique.size),
            n_sampled=n_sampled,
            n_post_soundings=n_post,
            n_gates=t.n_data,
            nr=nr,
            seed=seed,
            quantiles=list(QUANTILES),
            n_bins=n_bins,
            n_post_curves=sum(counts),
            n_post_curve_soundings=len(counts),
            per_sounding_min=min(counts, default=0),
            per_sounding_max=max(counts, default=0),
            percentiles=percentiles,
            n_not_inverted=n_not_inverted,
        )
        return ArrayResult(body, meta)  # type: ignore[arg-type]

    return _run(path, work)


__all__ = [
    "DEFAULT_REGION_CURVES",
    "DEFAULT_REGION_POSTERIOR",
    "MAX_REGION_CURVES",
    "MAX_REGION_POSTERIOR",
    "MAX_REGION_SOUNDINGS",
    "DataSummary",
    "DataType",
    "LineMeta",
    "NotDataFile",
    "PriorDataMeta",
    "RegionDataMeta",
    "RegionOutOfRange",
    "RegionPosteriorMeta",
    "data_line",
    "data_map",
    "data_prior",
    "data_region",
    "data_region_posterior",
    "data_sounding",
    "optional_in_contract",
    "region_draw",
    "summarize_data",
]
