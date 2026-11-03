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

import math
import os
import re
from collections import OrderedDict
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Literal

from pydantic import BaseModel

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
    prior_sample_indices,
    prior_sample_seed,
    row_source,
)

MAX_DATA_TYPES = 99
PRIOR_QUANTILE_ROWS = (
    5000  # the first rows of a PRIOR are a fair sample (independent draws, see post_arrays)
)
QUANTILES = (5.0, 50.0, 95.0)
DATA_INFO_CACHE_ENTRIES = 4
_DATA_KEY = re.compile(r"D([1-9][0-9]?)")
SOURCE_DATA_MAP = "plot_data_xy: cmap='viridis'; clim 1st-99th percentile; log when positive and spanning >= 2 decades"
POST_MAP_SCALARS = ("CHI2", "T", "EV", "EV_post", "N_UNIQUE")


class NotDataFile(NotPosterior):
    """The file holds no observed data the browser can show (or the selection does not exist in it)."""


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
            elif cd is not None and _numeric(cd) and cd.shape and cd.shape[0] == n:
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
        return DataSummary(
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


def _data_colours(np: Any, values: Any) -> _Colours:
    """`plot_data_xy`'s viridis, limits the 1st-99th percentile, log when positive over >= 2 decades."""
    matplotlib = __import__("matplotlib")
    matplotlib.use("Agg")

    def call() -> _Colours:
        cmap = matplotlib.colormaps["viridis"]
        finite = values[np.isfinite(values)]
        if finite.size == 0:
            return _Colours(
                cmap, "viridis", [0.0, 1.0], False, SOURCE_DATA_MAP, rule="data_percentiles"
            )
        low, high = (float(v) for v in np.percentile(finite, [1, 99]))
        log = bool(low > 0 and high / low >= LOG_MIN_RATIO)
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


def _obs_rows(h5py: Any, np: Any, f: Any, t: _DataType, rows: Any) -> tuple[Any, Any]:
    """`(d_obs [n, G], d_std [n, G] or None)` of the sorted file rows `rows`, read run by run (contiguous slices).

    `d_std` as `plot_data_prior_post` takes it: the stored `d_std`, else the square root of the diagonal of a 3-D
    `Cd[i]` or of a 2-D `Cd[i, :]`; else none."""
    key = f"D{t.id}"
    obs = _dataset(h5py, f, key, "d_obs")
    if obs is None:
        raise NotDataFile("array missing")
    runs = np.split(rows, np.flatnonzero(np.diff(rows) != 1) + 1) if rows.size else []

    def read(ds: Any, transform: Callable[[Any], Any] | None = None) -> Any:
        parts = []
        for r in runs:
            block = np.asarray(ds[int(r[0]) : int(r[-1]) + 1], dtype=np.float64)
            parts.append(transform(block) if transform else block)
        out = np.concatenate(parts) if parts else np.zeros((0, t.n_data))
        return _finite32(np, out.reshape(rows.size, t.n_data))

    d_obs = read(obs)
    d_std = None
    if t.noise_source == "d_std":
        d_std = read(_dataset(h5py, f, key, "d_std"))
    elif t.noise_source == "Cd":
        cd = _dataset(h5py, f, key, "Cd")
        if len(cd.shape) == 3 and cd.shape[1] == cd.shape[2] == t.n_data:
            d_std = read(cd, lambda b: np.sqrt(np.diagonal(b, axis1=1, axis2=2)))
        elif len(cd.shape) == 2 and cd.shape[1] == t.n_data:
            d_std = read(cd, np.sqrt)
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
        first = None
        rows = RowSource(post=None, prior=src.prior)
        if src.post is not None:
            post_info = _info(h5py, src.post)
            with h5py.File(str(src.post), "r") as f:
                for name in scalars:
                    if name in post_info.scalars:
                        scalars[name] = _scalar_at(h5py, np, f, name, index)
            # a merged posterior (`f5_post_bin`): the posterior and prior of the sounding's interval
            rows = row_source(h5py, np, src.post, post_info, find, index)
            first = accepted(h5py, np, rows.post, index, nr)
        d_pred = None
        if rows.prior is not None and first is not None and first.size:
            with h5py.File(str(rows.prior), "r") as fp:
                ds = _dataset(h5py, fp, f"D{t.id_prior}")
                if (
                    ds is not None
                    and _numeric(ds)
                    and len(ds.shape) == 2
                    and int(ds.shape[1]) == t.n_data
                    and int(first.min()) >= 0
                    and int(first.max()) < int(ds.shape[0])
                ):
                    keep = max(1, min(int(first.size), MAX_SOUNDING_ELEMENTS // t.n_data))
                    first = first[:keep]
                    d_pred = _rows(np, ds, first)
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
            **_bin_fields(rows),
        )
        return ArrayResult(body, meta)

    return _run(path, work)


# -- the prior's data ------------------------------------------------------------------------------------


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
            ds = _dataset(h5py, fp, f"D{t.id_prior}")
            if ds is None or not _numeric(ds) or len(ds.shape) != 2 or ds.shape[1] != t.n_data:
                raise NotDataFile("the prior has no matching data")
            n_prior = int(ds.shape[0])
            head = np.asarray(ds[: min(PRIOR_QUANTILE_ROWS, n_prior)], dtype=np.float64)
            head = np.where(np.isfinite(head), head, np.nan)
            quant = np.nanpercentile(head, QUANTILES, axis=0) if head.size else None
            count = min(nr, MAX_PRIOR_SAMPLE, n_prior)
            seed = None
            sample = np.zeros((0, t.n_data), dtype=np.float32)
            if count > 0:
                seed = prior_sample_seed(sample_key, stat.st_size, stat.st_mtime_ns, data_id, nr)
                sample = _rows(np, ds, prior_sample_indices(np, seed, n_prior, count))
        quant = _finite32(np, quant if quant is not None else np.full((3, t.n_data), np.nan))
        body = np.concatenate([quant, sample]).astype("<f4")
        meta = PriorDataMeta(
            shape=list(body.shape),
            data_id=data_id,
            id_prior=t.id_prior,
            n_data=t.n_data,
            quantiles=list(QUANTILES),
            n_quantile_rows=int(head.shape[0]),
            nr_returned=int(sample.shape[0]),
            prior_sample_seed=seed,
            n_prior=n_prior,
        )
        return ArrayResult(body.tobytes(), meta)  # type: ignore[arg-type]

    return _run(path, work)


__all__ = [
    "DataSummary",
    "DataType",
    "LineMeta",
    "NotDataFile",
    "PriorDataMeta",
    "data_line",
    "data_map",
    "data_prior",
    "data_sounding",
    "summarize_data",
]
