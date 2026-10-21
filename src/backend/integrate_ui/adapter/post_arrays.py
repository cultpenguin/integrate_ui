"""Dense arrays of a posterior (POST) file for the Tier-2 explore views (plan "Explore, slice 1", R69-R73).

What comes from where:

- the arrays (coordinates, line numbers, scalars such as EV or CHI2, the `(N, layers)` statistics of `M<k>`) are
  read with `h5py` here. This is a labelled deviation from "reuse, never reimplement": the library has no array
  accessors yet (`docs/parity/upstream-requests.md`). Only the needed slices are read: a column `[:, layer]`
  (strided when decimated), the rows of one line, never a whole `(N, layers)` statistics array. Read-only.
- colormap, colour limits and log/linear come from the library as its own plots take them for the same data
  (`integrate_plot.h5_get_clim_cmap` of the PRIOR for Median/Mean/LogMean/HarmonicMean as `plot_feature_2d` and
  `plot_profile_continuous` do; `get_colormap_and_limits` otherwise; the scalar conventions of `plot_T_EV`). The
  256-colour `lut` is that matplotlib colormap sampled at 256 points; `colour_source` names what was used.
- layer depths and model names: `integrate.integrate_query.get_prior_model_info` on the PRIOR the POST file names
  in `f5_prior`, when the caller finds it (`find_prior`: a regular file inside the project, no symlink).

Rules kept here (the same guards as `adapter/h5.py`): HDF5 signature checked on a regular file before h5py sees
it; a dataset reached through a soft or external link is "missing" (links are never followed); library calls run
under the module lock of `adapter/h5.py` with stdout and stderr captured and logged, never sent; exceptions carry
constant messages. Importable without `integrate`, `h5py`, `numpy` or `matplotlib` (loaded lazily).

Wire layout (the route adds `X-Array-Meta`): little-endian float32, C order. Map: `[4, M]` rows `x, y, value,
line_id`, point `i` is sounding `i * stride` of the file. Section: `[n, 3 + L]` rows per sounding, columns
`distance, elevation, sounding_index`, then the `L` layer values.
"""

import contextlib
import importlib
import io
import logging
import math
import os
from collections import OrderedDict
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Literal, TypeVar

from pydantic import BaseModel

from integrate_ui.adapter.h5 import (
    _LOCK,
    _MODEL_NAME,
    LibraryUnavailable,
    NotHdf5,
    UnreadableHdf5,
    _check_signature,
    _clean_text,
    _has_external_link,
)
from integrate_ui.adapter.library import library_info, sanitize_error_text

logger = logging.getLogger("integrate_ui.adapter")
_T = TypeVar("_T")

MAX_MAP_POINTS = 200_000
MAX_SECTION_SOUNDINGS = 20_000
MAX_SECTION_LAYERS = 1000
MAX_LINES = 5000
MAX_MODEL = 99
INFO_CACHE_ENTRIES = 4
LUT_SIZE = 256

CONTINUOUS_STATS = ("Median", "Mean", "LogMean", "HarmonicMean", "Std", "LogStd")
RESISTIVITY_STATS = frozenset({"Median", "Mean", "LogMean", "HarmonicMean"})
SCALARS = ("EV", "EV_post", "EV_post_mean", "CHI2", "T", "N_UNIQUE", "ELEVATION")
SIZE_PROBES = ("UTMX", "UTMY", "LINE", *SCALARS, "i_use")
POST_MARKERS = ("i_use", "T", "EV")  # as the library's own file-type detection
SCALAR_LABELS = {
    "T": "Temperature",
    "EV": "log(EV)",
    "CHI2": "CHI2 (reduced chi-squared)",
    "N_UNIQUE": "N_UNIQUE (log scale)",
}
COLUMNS_MAP = ["x", "y", "value", "line_id"]
COLUMNS_SECTION = ["distance", "elevation", "sounding_index"]
SOURCE_PRIOR = "h5_get_clim_cmap(PRIOR, '/M{k}')"
SOURCE_DEFAULT = "get_colormap_and_limits('default'), range of the values"


class NotPosterior(Exception):
    """The file is not a posterior with the arrays asked for (or the selection does not exist in it)."""


class Extent(BaseModel):
    xmin: float
    xmax: float
    ymin: float
    ymax: float


class LineCount(BaseModel):
    id: int
    count: int


class DepthAxis(BaseModel):
    z: list[float] | None
    source: Literal["prior", "none"]


class ExploreModel(BaseModel):
    index: int
    name: str | None
    n_layers: int
    stats: list[str]
    depth: DepthAxis


class ExploreSummary(BaseModel):
    n_soundings: int
    has_geometry: bool
    extent: Extent | None
    lines: list[LineCount]
    lines_truncated: bool
    scalars: list[str]
    models: list[ExploreModel]
    f5_prior_found: bool


class ArrayMeta(BaseModel):
    """The `X-Array-Meta` header (compact JSON): ADR-0007 fields plus the colour description."""

    dtype: Literal["float32"] = "float32"
    endianness: Literal["little"] = "little"
    order: Literal["C"] = "C"
    byteAlignment: int = 4
    shape: list[int]
    columns: list[str]
    clim: list[float]
    log: bool
    cmap: str
    lut: list[str]
    label: str
    colour_source: str


class MapMeta(ArrayMeta):
    stride: int
    n_total: int


class SectionMeta(ArrayMeta):
    line: int
    n_layers: int
    z: list[float] | None
    z_source: Literal["prior", "none"]


@dataclass(frozen=True)
class ArrayResult:
    body: bytes
    meta: ArrayMeta


@dataclass(frozen=True)
class _Info:
    n: int
    geometry: bool
    has_line: bool
    has_elevation: bool
    scalars: tuple[str, ...]
    models: dict[int, tuple[tuple[str, ...], int]]  # index -> (statistics, layers)
    f5_prior: str | None


@dataclass(frozen=True)
class _Colours:
    cmap: Any
    name: str
    clim: list[float]
    log: bool
    source: str


FindPrior = Callable[[str], Path | None]
_INFO_CACHE: OrderedDict[tuple[str, int, int], _Info] = OrderedDict()


# -- guards ----------------------------------------------------------------------------------------------


def _run(path: Path, work: Callable[[Any, Any], _T]) -> _T:
    """`work(h5py, numpy)` behind the library check, the signature check and constant errors."""
    if library_info().status != "ok":
        raise LibraryUnavailable("library unavailable")
    _check_signature(path)
    import h5py
    import numpy

    try:
        return work(h5py, numpy)
    except (NotPosterior, NotHdf5, UnreadableHdf5, LibraryUnavailable):
        raise
    except (FileNotFoundError, PermissionError):
        raise
    except Exception as exc:
        logger.warning(
            "a posterior could not be read: %s", sanitize_error_text(str(exc)), exc_info=exc
        )
        raise UnreadableHdf5("unreadable HDF5 file") from None


def _library(fn: Callable[[], _T]) -> _T:
    """Run a library call under the shared lock with its output captured (logged, never returned)."""
    out, err = io.StringIO(), io.StringIO()
    with _LOCK, contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
        result = fn()
    captured = (out.getvalue() + err.getvalue()).strip()
    if captured:
        logger.warning(
            "the library printed while reading a posterior: %s", sanitize_error_text(captured)
        )
    return result


def _dataset(h5py: Any, group: Any, *names: str) -> Any | None:
    """The dataset at `group/names...` if every step is a hard link (links are never followed), else `None`."""
    obj = group
    try:
        for name in names:
            if not isinstance(obj.get(name, getlink=True), h5py.HardLink):
                return None
            obj = obj.get(name)
        return obj if isinstance(obj, h5py.Dataset) else None
    except Exception:  # noqa: BLE001 - not a group, odd name: missing
        return None


def _numeric(ds: Any) -> bool:
    try:
        return ds.dtype.kind in "fiu"
    except Exception:  # noqa: BLE001
        return False


def _is_vector(ds: Any, n: int) -> bool:
    if ds is None or not _numeric(ds) or not ds.shape or ds.shape[0] != n:
        return False
    return len(ds.shape) == 1 or (len(ds.shape) == 2 and ds.shape[1] == 1)


def _text(value: Any) -> str | None:
    if hasattr(value, "item") and getattr(value, "size", 0) == 1:
        value = value.item()
    if isinstance(value, bytes):
        value = value.decode("utf-8", errors="replace")
    if isinstance(value, str) and value and len(value) <= 500 and "\x00" not in value:
        return value
    return None


def _read_info(h5py: Any, path: Path) -> _Info:
    with h5py.File(str(path), "r") as f:
        probes = {name: _dataset(h5py, f, name) for name in {*SIZE_PROBES, *POST_MARKERS}}
        if not any(probes.get(name) is not None for name in POST_MARKERS):
            raise NotPosterior("not a posterior")
        n = next(
            (
                int(probes[name].shape[0])
                for name in SIZE_PROBES
                if probes[name] is not None and probes[name].shape
            ),
            0,
        )
        if n < 1:
            raise NotPosterior("not a posterior")
        scalars = tuple(
            name
            for name in SCALARS
            if _is_vector(probes[name], n)
            or (
                name == "CHI2"
                and probes[name] is not None
                and _numeric(probes[name])
                and len(probes[name].shape) == 2
                and probes[name].shape[0] == n
            )
        )
        models: dict[int, tuple[tuple[str, ...], int]] = {}
        for key in list(f.keys())[:1000]:
            match = _MODEL_NAME.fullmatch(key)
            if match is None or not 1 <= int(key[1:]) <= MAX_MODEL:
                continue
            found = {
                stat: ds.shape[1]
                for stat in CONTINUOUS_STATS
                if (ds := _dataset(h5py, f, key, stat)) is not None
                and _numeric(ds)
                and len(ds.shape) == 2
                and ds.shape[0] == n
                and ds.shape[1] >= 1
            }
            if found:
                layers = found[next(iter(found))]
                models[int(key[1:])] = (
                    tuple(stat for stat, count in found.items() if count == layers),
                    layers,
                )
        try:
            f5_prior = _text(f.attrs.get("f5_prior"))
        except Exception:  # noqa: BLE001 - an unreadable attribute is "no prior named"
            f5_prior = None
        # evaluated while the file is open: a closed dataset has no shape
        flags = {
            name: _is_vector(probes[name], n) for name in ("UTMX", "UTMY", "LINE", "ELEVATION")
        }
    return _Info(
        n=n,
        geometry=flags["UTMX"] and flags["UTMY"],
        has_line=flags["LINE"],
        has_elevation=flags["ELEVATION"],
        scalars=scalars,
        models=dict(sorted(models.items())),
        f5_prior=f5_prior,
    )


def _info(h5py: Any, path: Path) -> _Info:
    """Structure of the file (no array values), cached by path, mtime and size (LRU of `INFO_CACHE_ENTRIES`)."""
    stat = os.stat(path)
    key = (str(path), stat.st_mtime_ns, stat.st_size)
    cached = _INFO_CACHE.get(key)
    if cached is not None:
        _INFO_CACHE.move_to_end(key)
        return cached
    info = _read_info(h5py, path)
    _INFO_CACHE[key] = info
    while len(_INFO_CACHE) > INFO_CACHE_ENTRIES:
        _INFO_CACHE.popitem(last=False)
    return info


def _usable_prior(h5py: Any, info: _Info, find_prior: FindPrior) -> Path | None:
    """The PRIOR named by `f5_prior` when `find_prior` locates it and it is a safe HDF5 file, else `None`."""
    if info.f5_prior is None:
        return None
    try:
        prior = find_prior(info.f5_prior)
        if prior is None:
            return None
        _check_signature(prior)
        return None if _has_external_link(h5py, prior) else prior
    except Exception:  # noqa: BLE001 - anything wrong with it means "not found"
        return None


# -- reading ---------------------------------------------------------------------------------------------


def _vector(h5py: Any, np: Any, path: Path, name: str, stride: int = 1) -> Any:
    """The scalar dataset `name` (every `stride`-th sounding) as float64; a 2-D CHI2 is summed over its columns."""
    with h5py.File(str(path), "r") as f:
        ds = _dataset(h5py, f, name)
        if ds is None:
            raise NotPosterior("array missing")
        values = np.asarray(ds[::stride], dtype=np.float64)
    if values.ndim == 2:
        values = np.nansum(values, axis=1) if values.shape[1] > 1 else values[:, 0]
    return values


def _finite32(np: Any, values: Any) -> Any:
    """float32 with every non-finite value as NaN."""
    out = np.asarray(values, dtype=np.float32)
    return np.where(np.isfinite(out), out, np.float32("nan")).astype(np.float32)


def _prior_depth(
    h5py: Any, np: Any, prior: Path | None, index: int, layers: int
) -> tuple[str | None, list[float] | None]:
    """`(model name, layer depths)` from the PRIOR model `M<index>` via the library; `(None, None)` when unknown."""
    if prior is None:
        return None, None

    def call() -> tuple[str | None, list[float] | None]:
        query = importlib.import_module("integrate.integrate_query")
        try:
            described = query.get_prior_model_info(str(prior), index)
        except Exception:  # noqa: BLE001 - no such model or no `x`: unknown
            return None, None
        raw_name = described.get("name")
        if isinstance(raw_name, bytes):
            raw_name = raw_name.decode("utf-8", errors="replace")
        name = _clean_text(str(raw_name), 255) if raw_name is not None else None
        z = np.asarray(described.get("z"), dtype=np.float64).ravel()
        if z.size == layers + 1:  # layer boundaries: the tops
            z = z[:layers]
        if z.size != layers or not np.isfinite(z).all():
            return name, None
        return name, [float(v) for v in z]

    return _library(call)


def summarize(path: Path, find_prior: FindPrior) -> ExploreSummary:
    """The structure of the posterior at `path`: size, extent, lines, scalars, models. Raises `NotPosterior`."""

    def work(h5py: Any, np: Any) -> ExploreSummary:
        info = _info(h5py, path)
        prior = _usable_prior(h5py, info, find_prior)
        extent = None
        if info.geometry:
            x, y = _vector(h5py, np, path, "UTMX"), _vector(h5py, np, path, "UTMY")
            both = np.isfinite(x) & np.isfinite(y)
            if both.any():
                extent = Extent(
                    xmin=float(x[both].min()),
                    xmax=float(x[both].max()),
                    ymin=float(y[both].min()),
                    ymax=float(y[both].max()),
                )
        lines: list[LineCount] = []
        truncated = False
        if info.has_line:
            line = _vector(h5py, np, path, "LINE")
            whole = line[np.isfinite(line) & (line == np.floor(line)) & (np.abs(line) < 2**53)]
            ids, counts = np.unique(whole, return_counts=True)
            truncated = ids.size > MAX_LINES
            lines = [
                LineCount(id=int(i), count=int(c))
                for i, c in zip(ids[:MAX_LINES], counts[:MAX_LINES], strict=True)
            ]
        models = []
        for index, (stats, layers) in info.models.items():
            name, z = _prior_depth(h5py, np, prior, index, layers)
            models.append(
                ExploreModel(
                    index=index,
                    name=name,
                    n_layers=layers,
                    stats=list(stats),
                    depth=DepthAxis(z=z, source="prior" if z is not None else "none"),
                )
            )
        return ExploreSummary(
            n_soundings=info.n,
            has_geometry=info.geometry,
            extent=extent,
            lines=lines,
            lines_truncated=truncated,
            scalars=list(info.scalars),
            models=models,
            f5_prior_found=prior is not None,
        )

    return _run(path, work)


# -- colours ---------------------------------------------------------------------------------------------


def _data_range(np: Any, values: Any) -> list[float]:
    finite = values[np.isfinite(values)]
    if finite.size == 0:
        return [0.0, 1.0]
    low, high = float(finite.min()), float(finite.max())
    return [low, high if high > low else low + 1.0]


def _colours(
    np: Any,
    *,
    scalar: str | None,
    stat: str | None,
    model: int,
    values: Any,
    prior: Path | None,
) -> _Colours:
    """Colormap, limits and scale the library's own plots use for this kind of data (see the module docstring)."""
    matplotlib = importlib.import_module("matplotlib")
    matplotlib.use("Agg")  # the server never opens a window

    def call() -> _Colours:
        plot = importlib.import_module("integrate.integrate_plot")

        def named(cmap: Any) -> tuple[Any, str]:
            if isinstance(cmap, str):
                return matplotlib.colormaps[cmap], cmap
            return cmap, str(getattr(cmap, "name", "") or "colormap")

        def helper(kind: str, source: str, clim: list[float] | None, log: bool) -> _Colours:
            cmap, library_clim = plot.get_colormap_and_limits(kind)
            cmap, name = named(cmap)
            limits = clim if clim is not None else [float(v) for v in library_clim]
            return _Colours(cmap, name, limits, log, source)

        finite = values[np.isfinite(values)]
        if scalar == "T":  # plot_T_EV: jet, T_min=1, T_max=100, log
            cmap, name = named("jet")
            return _Colours(cmap, name, [1.0, 100.0], True, "plot_T_EV: cmap='jet', clim=(1, 100)")
        if scalar in ("EV", "EV_post", "EV_post_mean"):  # plot_T_EV: 1st-99th percentile
            low, high = (
                (float(v) for v in np.percentile(finite, [1, 99])) if finite.size else (0.0, 1.0)
            )
            limits = [low, high if high > low else low + 1.0]
            return helper(
                "evidence", "get_colormap_and_limits('evidence', custom_clim)", limits, False
            )
        if scalar == "CHI2":  # plot_T_EV default CHI2_min=0, CHI2_max=5
            return helper(
                "temperature",
                "get_colormap_and_limits('temperature'), clim (0, 5)",
                [0.0, 5.0],
                False,
            )
        if scalar == "N_UNIQUE":  # plot_T_EV: evidence, log, from max(min, 1)
            low = max(float(finite.min()), 1.0) if finite.size else 1.0
            high = float(finite.max()) if finite.size else 2.0
            return helper(
                "evidence",
                "get_colormap_and_limits('evidence'), log",
                [low, high if high > low else low + 1.0],
                True,
            )
        if scalar == "ELEVATION":
            return helper(
                "elevation", "get_colormap_and_limits('elevation')", _data_range(np, values), False
            )
        if stat == "LogStd":  # plot_profile_continuous std panel: entropy, clim (0, 1)
            return helper(
                "entropy", "get_colormap_and_limits('entropy'), clim (0, 1)", [0.0, 1.0], False
            )
        if stat == "Std":
            high = float(np.percentile(finite, 99)) if finite.size else 1.0
            return helper(
                "entropy",
                "get_colormap_and_limits('entropy')",
                [0.0, high if high > 0 else 1.0],
                False,
            )
        # Median, Mean, LogMean, HarmonicMean: the PRIOR's colours, log scale (plot_feature_2d uselog=1)
        if prior is not None:
            try:
                clim, cmap = plot.h5_get_clim_cmap(str(prior), f"/M{model}")
                limits = [float(clim[0]), float(clim[1])]
                if not all(math.isfinite(v) for v in limits) or limits[1] <= limits[0]:
                    raise ValueError("bad clim")
                cmap, name = named(cmap)
                if name == "colormap" or name == "from_list":
                    name = f"M{model} colormap of the PRIOR"
                low = limits[0]
                if (
                    low <= 0
                ):  # LogNorm needs a positive bound: the smallest positive value, as plot_xy does
                    positive = finite[finite > 0]
                    low = float(positive.min()) if positive.size else 1e-10
                    limits = [low, max(limits[1], low * 10)]
                return _Colours(cmap, name, limits, True, SOURCE_PRIOR.format(k=model))
            except Exception:
                logger.warning("the PRIOR colours could not be read", exc_info=True)
        positive = finite[finite > 0]
        if positive.size:  # plot_xy's LogNorm: from the smallest positive value
            low = float(positive.min())
            high = float(finite.max())
            return helper("default", SOURCE_DEFAULT, [low, high if high > low else low * 10], True)
        return helper("default", SOURCE_DEFAULT, _data_range(np, values), False)

    return _library(call)


def _lut(np: Any, cmap: Any) -> list[str]:
    to_hex = importlib.import_module("matplotlib.colors").to_hex
    return [to_hex(c) for c in cmap(np.linspace(0.0, 1.0, LUT_SIZE))]


def _layer_label(model: int, stat: str, layer: int, z: list[float] | None) -> str:
    depth = f" (z={z[layer]:g} m)" if z is not None else ""
    return f"M{model} {stat}, layer {layer}{depth}"


def _meta_fields(np: Any, colours: _Colours, label: str) -> dict[str, Any]:
    return {
        "clim": colours.clim,
        "log": colours.log,
        "cmap": colours.name,
        "lut": _lut(np, colours.cmap),
        "label": label,
        "colour_source": colours.source,
    }


# -- map and section --------------------------------------------------------------------------------------


def explore_map(
    path: Path,
    find_prior: FindPrior,
    *,
    scalar: str | None = None,
    model: int | None = None,
    stat: str | None = None,
    layer: int | None = None,
) -> ArrayResult:
    """`[4, M]` float32 rows `x, y, value, line_id` for a scalar or a statistic at a layer (strided above the cap)."""

    def work(h5py: Any, np: Any) -> ArrayResult:
        info = _info(h5py, path)
        if not info.geometry:
            raise NotPosterior("no geometry")
        stride = max(1, math.ceil(info.n / MAX_MAP_POINTS))
        z: list[float] | None = None
        prior = _usable_prior(h5py, info, find_prior)
        if scalar is not None:
            if scalar not in info.scalars:
                raise NotPosterior("no such scalar")
            values = _vector(h5py, np, path, scalar, stride)
            label = SCALAR_LABELS.get(scalar, scalar)
        else:
            assert model is not None and stat is not None and layer is not None
            stats, layers = info.models.get(model, ((), 0))
            if stat not in stats or not 0 <= layer < layers:
                raise NotPosterior("no such statistic or layer")
            with h5py.File(str(path), "r") as f:
                ds = _dataset(h5py, f, f"M{model}", stat)
                if ds is None:
                    raise NotPosterior("array missing")
                values = np.asarray(ds[::stride, layer], dtype=np.float64)
            z = _prior_depth(h5py, np, prior, model, layers)[1]
            label = _layer_label(model, stat, layer, z)
        values = np.where(np.isfinite(values), values, np.nan)
        x = _vector(h5py, np, path, "UTMX", stride)
        y = _vector(h5py, np, path, "UTMY", stride)
        line = (
            _vector(h5py, np, path, "LINE", stride) if info.has_line else np.full(x.shape, np.nan)
        )
        colours = _colours(
            np, scalar=scalar, stat=stat, model=model or 0, values=values, prior=prior
        )
        body = np.stack([x, y, values, line]).astype("<f4")
        meta = MapMeta(
            shape=list(body.shape),
            columns=COLUMNS_MAP,
            stride=stride,
            n_total=info.n,
            **_meta_fields(np, colours, label),
        )
        return ArrayResult(body.tobytes(), meta)

    return _run(path, work)


def explore_section(
    path: Path, find_prior: FindPrior, *, line: int, model: int, stat: str
) -> ArrayResult:
    """`[n, 3 + L]` float32: distance, elevation, sounding index, then the L layer values of one line."""

    def work(h5py: Any, np: Any) -> ArrayResult:
        info = _info(h5py, path)
        if not (info.geometry and info.has_line):
            raise NotPosterior("no geometry or lines")
        stats, layers = info.models.get(model, ((), 0))
        if stat not in stats or layers > MAX_SECTION_LAYERS:
            raise NotPosterior("no such statistic")
        line_ids = _vector(h5py, np, path, "LINE")
        index = np.flatnonzero(line_ids == float(line))
        if index.size == 0 or index.size > MAX_SECTION_SOUNDINGS:
            raise NotPosterior("no such line, or too long")
        x = _vector(h5py, np, path, "UTMX")[index]
        y = _vector(h5py, np, path, "UTMY")[index]
        step = np.nan_to_num(np.hypot(np.diff(x), np.diff(y)), nan=0.0)
        distance = np.concatenate([[0.0], np.cumsum(step)])
        elevation = (
            _vector(h5py, np, path, "ELEVATION")[index]
            if info.has_elevation
            else np.full(index.size, np.nan)
        )
        runs = np.split(index, np.flatnonzero(np.diff(index) != 1) + 1)
        with h5py.File(str(path), "r") as f:
            ds = _dataset(h5py, f, f"M{model}", stat)
            if ds is None:
                raise NotPosterior("array missing")
            values = np.concatenate(
                [np.asarray(ds[r[0] : r[-1] + 1, :], dtype=np.float64) for r in runs]
            )
        values = np.where(np.isfinite(values), values, np.nan)
        prior = _usable_prior(h5py, info, find_prior)
        z = _prior_depth(h5py, np, prior, model, layers)[1]
        colours = _colours(np, scalar=None, stat=stat, model=model, values=values, prior=prior)
        body = np.empty((index.size, 3 + layers), dtype="<f4")
        body[:, 0], body[:, 1], body[:, 2], body[:, 3:] = (
            distance,
            _finite32(np, elevation),
            index,
            values,
        )
        meta = SectionMeta(
            shape=list(body.shape),
            columns=COLUMNS_SECTION,
            line=line,
            n_layers=layers,
            z=z,
            z_source="prior" if z is not None else "none",
            **_meta_fields(np, colours, f"M{model} {stat}, line {line}"),
        )
        return ArrayResult(body.tobytes(), meta)

    return _run(path, work)
