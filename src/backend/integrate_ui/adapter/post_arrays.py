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
MAX_SOUNDING_REALIZATIONS = 500
MAX_SOUNDING_ELEMENTS = 500_000  # float32 elements of d_pred + models: about 2 MB
MAX_SOUNDING_WIDTH = 1000  # gates, or layers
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


class ArrayBlock(BaseModel):
    """One array inside the body of the sounding route: `offset` in float32 elements, C order."""

    name: str
    offset: int
    shape: list[int]


class SoundingMeta(BaseModel):
    """The `X-Array-Meta` header of the sounding route (ADR-0007 fields plus the blocks and the scalars)."""

    dtype: Literal["float32"] = "float32"
    endianness: Literal["little"] = "little"
    order: Literal["C"] = "C"
    byteAlignment: int = 4
    blocks: list[ArrayBlock]
    index: int
    model: int
    label: str
    data_found: bool
    prior_found: bool
    has_stats: bool
    has_std: bool
    has_log_stats: bool
    log_base: Literal["e", "10", "unknown"]
    noise_source: Literal["d_std", "Cd", "none"]
    noise_model: str | None
    z_source: Literal["prior", "none"]
    gates: list[float] | None
    nr_returned: int
    n_gates: int | None
    n_layers: int | None
    EV: float | None
    CHI2: float | None
    T: float | None
    N_UNIQUE: float | None
    x: float | None
    y: float | None
    line: int | None
    elevation: float | None


@dataclass(frozen=True)
class ArrayResult:
    body: bytes
    meta: ArrayMeta | SoundingMeta


@dataclass(frozen=True)
class _Info:
    n: int
    geometry: bool
    has_line: bool
    has_elevation: bool
    scalars: tuple[str, ...]
    models: dict[int, tuple[tuple[str, ...], int]]  # index -> (statistics, layers)
    f5_prior: str | None
    f5_data: str | None = None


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
        try:
            f5_data = _text(f.attrs.get("f5_data"))
        except Exception:  # noqa: BLE001 - likewise for the DATA file
            f5_data = None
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
        f5_data=f5_data,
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


def _usable_file(h5py: Any, name: str | None, find: FindPrior) -> Path | None:
    """The file `name` (an `f5_prior` / `f5_data` attribute) when `find` locates it and it is a safe HDF5 file."""
    if name is None:
        return None
    try:
        found = find(name)
        if found is None:
            return None
        _check_signature(found)
        return None if _has_external_link(h5py, found) else found
    except Exception:  # noqa: BLE001 - anything wrong with it means "not found"
        return None


def _usable_prior(h5py: Any, info: _Info, find_prior: FindPrior) -> Path | None:
    """The PRIOR named by `f5_prior` when `find_prior` locates it and it is a safe HDF5 file, else `None`."""
    return _usable_file(h5py, info.f5_prior, find_prior)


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


# -- one sounding -----------------------------------------------------------------------------------------


def _finite_or_none(np: Any, value: Any) -> float | None:
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return number if math.isfinite(number) else None


def _scalar_at(h5py: Any, np: Any, f: Any, name: str, index: int) -> float | None:
    """Element `index` of the per-sounding dataset `name` (a 2-D CHI2 is summed over data types, as the library
    does for its text); `None` when absent or not finite."""
    ds = _dataset(h5py, f, name)
    if ds is None or not _numeric(ds) or not ds.shape or ds.shape[0] <= index:
        return None
    row = np.asarray(ds[index], dtype=np.float64).ravel()
    if row.size == 0:
        return None
    return _finite_or_none(np, np.nansum(row) if row.size > 1 else row[0])


def _row(h5py: Any, np: Any, f: Any, key: tuple[str, ...], index: int, width: int | None) -> Any:
    """Row `index` of the 2-D numeric dataset at `key` as float32 (non-finite as NaN), else `None`; with `width`
    the row must have that many columns."""
    ds = _dataset(h5py, f, *key)
    if ds is None or not _numeric(ds) or len(ds.shape) != 2 or ds.shape[0] <= index:
        return None
    if width is not None and ds.shape[1] != width:
        return None
    return _finite32(np, ds[index, :])


def _read_data(
    h5py: Any, np: Any, path: Path, index: int
) -> tuple[Any, Any, str, str | None, list[str]]:
    """`(d_obs, d_std, noise_source, noise_model, label_parts)` of `/D1` in the DATA file as
    `plot_data_prior_post` reads them: `d_obs[index]`, `d_std[index]` or, when absent, the sqrt of the diagonal of
    `Cd[index]` (3-D) or `Cd[index, :]` (2-D); no noise = no band. Row reads only."""
    with h5py.File(str(path), "r") as f:
        group = _dataset(h5py, f, "D1", "d_obs")
        if group is None:
            return None, None, "none", None, []
        d_obs = _row(h5py, np, f, ("D1", "d_obs"), index, None)
        if d_obs is None or d_obs.size < 1 or d_obs.size > MAX_SOUNDING_WIDTH:
            return None, None, "none", None, []
        d_std = _row(h5py, np, f, ("D1", "d_std"), index, d_obs.size)
        source = "d_std"
        if d_std is None:
            source = "Cd"
            cd = _dataset(h5py, f, "D1", "Cd")
            if cd is not None and _numeric(cd) and cd.shape and cd.shape[0] > index:
                if len(cd.shape) == 3 and cd.shape[1] == cd.shape[2] == d_obs.size:
                    d_std = _finite32(np, np.sqrt(np.diag(np.asarray(cd[index], dtype=np.float64))))
                elif len(cd.shape) == 2 and cd.shape[1] == d_obs.size:
                    d_std = _finite32(np, np.sqrt(np.asarray(cd[index, :], dtype=np.float64)))
        if d_std is None:
            source = "none"
        group_attrs = f["D1"].attrs
        noise_model = _text(group_attrs.get("noise_model"))
        label = _text(group_attrs.get("label")) or _text(group_attrs.get("name"))
        unit = _text(group_attrs.get("unit"))
    parts = [_clean_text(part, 80) for part in (label, f"({unit})" if unit else None) if part]
    return (
        d_obs,
        d_std,
        source,
        _clean_text(noise_model, 64) if noise_model else None,
        parts,
    )


def _rows(np: Any, ds: Any, indices: Any) -> Any:
    """`ds[indices, :]` as float32 in the order of `indices` (duplicates kept): h5py needs strictly increasing
    indices, so the unique sorted rows are read once and expanded."""
    unique, inverse = np.unique(indices, return_inverse=True)
    return _finite32(np, ds[unique, :])[inverse.ravel()]


def explore_sounding(
    path: Path,
    find_file: FindPrior,
    *,
    index: int,
    nr: int = 100,
    model: int = 1,
) -> ArrayResult:
    """The data and models of one sounding of a posterior as one float32 body (blocks in `meta.blocks`).

    Mirrors `integrate_plot.plot_data_prior_post(f_post, i_plot=index, nr=nr)` for `Dkey='D1'`: `d_obs`, `d_std`
    from the DATA file named by `f5_data`; the accepted realizations are `/i_use[index, :nr]` of the POST file in
    the order stored (the order the library draws them: sampling order, duplicates kept, not sorted by
    likelihood); their predicted data are `/D1[i]` of the PRIOR file named by `f5_prior`, their models `/M{model}[i]`.
    `post_median`/`post_std` are the POST file's `/M{model}/Median[index]`, `/Std[index]`. When both `LogMean`
    and `LogStd` are stored, `post_logmean`/`post_logstd` (last blocks) are their rows as stored: the library
    (`integrate_posterior_stats`) writes `LogMean = exp(mean(ln m))`, the geometric mean in model units (not a
    log value), and `LogStd = std(log10 m)` (a spread in decades), so the band is `LogMean * 10**(+-LogStd)`
    and `meta.log_base` is "10". A missing DATA or PRIOR
    file (or a part of it) drops the blocks that need it and says so in the meta. Only row reads of at most `nr`
    rows. Raises `NotPosterior` for an index outside the file.
    """

    def work(h5py: Any, np: Any) -> ArrayResult:
        info = _info(h5py, path)
        if not 0 <= index < info.n:
            raise NotPosterior("no such sounding")
        data_path = _usable_file(h5py, info.f5_data, find_file)
        prior = _usable_prior(h5py, info, find_file)
        d_obs = d_std = None
        noise_source, noise_model, label_parts = "none", None, []
        if data_path is not None:
            d_obs, d_std, noise_source, noise_model, label_parts = _read_data(
                h5py, np, data_path, index
            )
        stats, layers = info.models.get(model, ((), 0))
        with h5py.File(str(path), "r") as f:
            scalars = {
                name: _scalar_at(h5py, np, f, name, index) if name in info.scalars else None
                for name in ("EV", "CHI2", "T", "N_UNIQUE")
            }
            x = _scalar_at(h5py, np, f, "UTMX", index) if info.geometry else None
            y = _scalar_at(h5py, np, f, "UTMY", index) if info.geometry else None
            line = _scalar_at(h5py, np, f, "LINE", index) if info.has_line else None
            elevation = _scalar_at(h5py, np, f, "ELEVATION", index) if info.has_elevation else None
            median = (
                _row(h5py, np, f, (f"M{model}", "Median"), index, layers)
                if "Median" in stats
                else None
            )
            std = _row(h5py, np, f, (f"M{model}", "Std"), index, layers) if "Std" in stats else None
            log_mean, log_std = (
                _row(h5py, np, f, (f"M{model}", name), index, layers) if name in stats else None
                for name in ("LogMean", "LogStd")
            )
            if log_mean is None or log_std is None:
                log_mean = log_std = None
            use_ds = _dataset(h5py, f, "i_use")
            first = None
            if use_ds is not None and use_ds.dtype.kind in "iu" and len(use_ds.shape) == 2:
                width = min(nr, MAX_SOUNDING_REALIZATIONS, int(use_ds.shape[1]))
                if use_ds.shape[0] > index and width > 0:
                    first = np.asarray(use_ds[index, :width], dtype=np.int64).ravel()

        # the prior side: predicted data and models of the accepted realizations
        d_pred = models = None
        n_prior_layers = None
        prior_ok = False
        with contextlib.ExitStack() as stack:
            if prior is not None and first is not None and first.size:
                fp = stack.enter_context(h5py.File(str(prior), "r"))
                pred_ds = _dataset(h5py, fp, "D1")
                model_ds = _dataset(h5py, fp, f"M{model}")

                def usable(ds: Any) -> Any:
                    ok = (
                        ds is not None
                        and _numeric(ds)
                        and len(ds.shape) == 2
                        and 1 <= ds.shape[1] <= MAX_SOUNDING_WIDTH
                    )
                    return ds if ok else None

                pred_ds, model_ds = usable(pred_ds), usable(model_ds)
                sizes = [int(ds.shape[0]) for ds in (pred_ds, model_ds) if ds is not None]
                if (
                    sizes
                    and int(first.min()) >= 0
                    and int(first.max()) < min(sizes)  # accepted indices must exist in the PRIOR
                ):
                    prior_ok = True
                    gates = int(d_obs.size) if d_obs is not None else None
                    if pred_ds is not None and gates in (None, int(pred_ds.shape[1])):
                        d_pred_width = int(pred_ds.shape[1])
                    else:
                        d_pred_width = 0
                    if model_ds is not None:
                        n_prior_layers = int(model_ds.shape[1])
                    width_layers = layers if layers else (n_prior_layers or 0)
                    use_models = model_ds is not None and n_prior_layers == width_layers
                    per_row = d_pred_width + (width_layers if use_models else 0)
                    keep = max(1, min(int(first.size), MAX_SOUNDING_ELEMENTS // max(1, per_row)))
                    first = first[:keep]
                    if d_pred_width:
                        d_pred = _rows(np, pred_ds, first)
                    if use_models:
                        models = _rows(np, model_ds, first)
        if not prior_ok:
            first = None

        n_layers = layers or (n_prior_layers or None)
        if n_layers is not None and n_layers > MAX_SOUNDING_WIDTH:
            raise NotPosterior("too many layers")
        n_gates = (
            int(d_obs.size)
            if d_obs is not None
            else (int(d_pred.shape[1]) if d_pred is not None else None)
        )
        z = None
        if prior is not None and n_layers:
            z_list = _prior_depth(h5py, np, prior, model, n_layers)[1]
            z = None if z_list is None else np.asarray(z_list, dtype=np.float32)

        blocks: list[tuple[str, Any]] = []
        if d_obs is not None:
            blocks.append(("d_obs", d_obs))
        if d_std is not None:
            blocks.append(("d_std", d_std))
        if d_pred is not None:
            blocks.append(("d_pred", d_pred))
        if models is not None:
            blocks.append(("models", models))
        if n_layers:
            nan_row = np.full(n_layers, np.nan, dtype=np.float32)
            blocks.append(("post_median", median if median is not None else nan_row))
            blocks.append(("post_std", std if std is not None else nan_row))
        if z is not None:
            blocks.append(("z", z))
        if log_mean is not None and log_std is not None:
            blocks.append(("post_logmean", log_mean))
            blocks.append(("post_logstd", log_std))
        described: list[ArrayBlock] = []
        offset = 0
        for name, array in blocks:
            described.append(ArrayBlock(name=name, offset=offset, shape=list(array.shape)))
            offset += int(array.size)
        body = b"".join(np.ascontiguousarray(a, dtype="<f4").tobytes() for _, a in blocks)
        nr_returned = (
            int(first.size)
            if first is not None and (d_pred is not None or models is not None)
            else 0
        )
        label = f"Sounding {index}" + (f", line {int(line)}" if line is not None else "")
        if label_parts:
            label += ", " + " ".join(label_parts)
        meta = SoundingMeta(
            blocks=described,
            index=index,
            model=model,
            label=label,
            data_found=d_obs is not None,
            prior_found=prior is not None,
            has_stats=median is not None,
            has_std=std is not None,
            has_log_stats=log_mean is not None,
            # LogMean is the geometric mean in model units; LogStd is std(log10(m)): the base is of LogStd
            log_base="10" if log_mean is not None else "unknown",
            noise_source=noise_source,  # type: ignore[arg-type]
            noise_model=noise_model,
            z_source="prior" if z is not None else "none",
            gates=None,  # the library plots against the data number 0..n_gates-1, it has no gate times here
            nr_returned=nr_returned,
            n_gates=n_gates,
            n_layers=n_layers,
            EV=scalars["EV"],
            CHI2=scalars["CHI2"],
            T=scalars["T"],
            N_UNIQUE=scalars["N_UNIQUE"],
            x=x,
            y=y,
            line=None if line is None or line != int(line) else int(line),
            elevation=elevation,
        )
        return ArrayResult(body, meta)

    return _run(path, work)
