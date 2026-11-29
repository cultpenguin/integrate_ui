"""Dense arrays of a posterior (POST) file for the Tier-2 explore views (plan "Explore, slice 1", R69-R73).

What comes from where:

- the arrays (coordinates, line numbers, scalars such as EV or CHI2, the `(N, layers)` statistics of `M<k>`) are
  read with `h5py` here. This is a labelled deviation from "reuse, never reimplement": the library has no array
  accessors yet (`docs/parity/upstream-requests.md`). Only the needed slices are read: a column `[:, layer]`
  (strided when decimated), the rows of one line, never a whole `(N, layers)` statistics array. Read-only.
- colormap, colour limits and log/linear come from the library as its own plots take them for the same data
  (Median/Mean/LogMean/HarmonicMean: on the map as `plot_feature_2d` does, `_model_scale`, but with the defaults of
  `get_colormap_and_limits('resistivity')` for a PRIOR without `clim` / `cmap`, not jet and [10, 500]; in the section, the
  profile and the sounding (drawn next to the section, so it matches it) as `plot_profile_continuous` does,
  `_profile_scale`: the PRIOR's `clim` and `cmap` attributes, else
  `get_colormap_and_limits('resistivity')`, always log; `get_colormap_and_limits` otherwise; the scalar conventions
  of `plot_T_EV`). The 256-colour `lut` is that matplotlib colormap sampled at 256 points; `colour_source` names
  what was used. Labelled deviations from `plot_profile_continuous`: a model that is clearly not a resistivity
  (its name does not say so and its PRIOR values are integers or not all positive, e.g. 'Number of layers' or
  'Waterlevel') keeps the map's rule, because a log scale with resistivity colours means nothing for it; without a
  PRIOR (the library cannot draw a profile then) the range of the shown values is used.
- layer depths and model names: `integrate.integrate_query.get_prior_model_info` on the PRIOR the POST file names
  in `f5_prior`, when the caller finds it (`find_prior`: a regular file inside the project, no symlink).
- coordinates (`UTMX`, `UTMY`, `LINE`, `ELEVATION`): the POST file's own, else (older POST files do not copy them)
  those of the DATA file named by `f5_data`, found by the same resolver, when they have the POST's length; the
  library's `get_geometry(f_post)` and `integrate_query` read that file too (`_geometry`).

Rules kept here (the same guards as `adapter/h5.py`): HDF5 signature checked on a regular file before h5py sees
it; a dataset reached through a soft or external link is "missing" (links are never followed); library calls run
under the module lock of `adapter/h5.py` with stdout and stderr captured and logged, never sent; exceptions carry
constant messages. Importable without `integrate`, `h5py`, `numpy` or `matplotlib` (loaded lazily).

Discrete models (`Mode`, `Entropy` `(N, layers)`, `P` `(N, classes, layers)`, classes in the order of the PRIOR's
`class_id`, as `integrate_posterior_stats` writes them): `Mode` is coloured as `plot_feature_2d` does (the PRIOR's
`cmap` attribute as a ListedColormap, clim `[min id - 0.5, max id + 0.5]`), `Entropy` as `plot_profile_discrete`
(`get_colormap_and_limits('entropy')`, 0..1), `P` with `get_colormap_and_limits('temperature')`, 0..1 (the library
has no map for a probability). Without the PRIOR's classes the ids are assumed `1..n` from the width of `P`.

Profile along a drawn polyline (`explore_profile`, the counterpart of `plot_profile(..., ii=
find_points_along_line_segments(X, Y, Xl, Yl, tolerance=buffer)[0], xaxis='x')`): the soundings and their offsets
come from the library's `find_points_along_line_segments`. The chainage along the polyline is computed here (the
library returns none): pure geometry from the library's `segment_ids` (cumulative length of the earlier segments
plus the projection onto the closest one), labelled as such.

Wire layout (the route adds `X-Array-Meta`): little-endian float32, C order. Map: `[4, M]` rows `x, y, value,
line_id`, point `i` is sounding `i * stride` of the file. Section: `[n, 3 + L]` rows per sounding, columns
`distance, elevation, sounding_index`, then the `L` layer values. Profile: `[n, 7 + L]`, columns `distance, x, y,
elevation, sounding_index, offset, line_id`, then the `L` layer values, sorted by distance (ties by sounding index);
`x`, `y` relative to the meta's `origin` `[x0, y0]` (the first vertex rounded to whole metres; float32 would
otherwise keep only about 0.5 m at a northing of 6e6 m), `line_id` NaN without a LINE dataset.

The metas of the map, the section and the profile name the PRIOR they used (`prior_file`, project-relative) and
how it was found (`prior_found_by`: `reference`, what `f5_prior` means; the project's resolver never guesses a file
by its name, so `name` no longer occurs: the type keeps it for compatibility, the value is `reference` or null).
"""

import contextlib
import dataclasses
import functools
import hashlib
import importlib
import io
import json
import logging
import math
import os
from collections import OrderedDict
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Literal, TypeVar

from pydantic import BaseModel, ConfigDict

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
from integrate_ui.contract import optional_in_contract
from integrate_ui.jobs.models import VORONOI3D_UNCERTAINTY_FIELDS

logger = logging.getLogger("integrate_ui.adapter")
_T = TypeVar("_T")

MAX_MAP_POINTS = 200_000
MAX_SECTION_SOUNDINGS = 20_000
MAX_SECTION_LAYERS = 1000
MAX_PROFILE_VERTICES = 200
MAX_LINES = 5000
MAX_MODEL = 99
MAX_SOUNDING_REALIZATIONS = 500
MAX_SOUNDING_ELEMENTS = 500_000  # float32 elements of d_pred + models: about 2 MB
MAX_SOUNDING_WIDTH = 1000  # gates, or layers
MAX_PRIOR_SAMPLE = 500
INFO_CACHE_ENTRIES = 4
MAX_INVERTED_RUNS = 10_000
PROVENANCE = "integrate_ui_provenance"
LUT_SIZE = 256

CONTINUOUS_STATS = ("Median", "Mean", "LogMean", "HarmonicMean", "Std", "LogStd")
DISCRETE_STATS = ("Mode", "Entropy", "P")  # `P` is `(N, classes, layers)`, the others `(N, layers)`
MAX_CLASSES = 100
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
COLUMNS_PROFILE = ["distance", "x", "y", "elevation", "sounding_index", "offset", "line_id"]
SOURCE_PRIOR = "h5_get_clim_cmap(PRIOR, '/M{k}')"
SOURCE_DEFAULT = "get_colormap_and_limits('default'), range of the values"
SOURCE_RESISTIVITY = (
    "h5_get_clim_cmap(PRIOR, '/M{k}') defines no clim: get_colormap_and_limits('resistivity'), log"
)
SOURCE_PRIOR_VALUES = "range of the PRIOR's M{k} values ({scale}); the PRIOR defines no clim"
LOG_MIN_RATIO = 100.0  # log scale only when the limits span 2 or more orders of magnitude (plot_prior_stats docstring)
PRIOR_SCALE_ROWS = 20000  # the first rows of a PRIOR model array are a fair sample (realizations are independent draws)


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
    is_discrete: bool = False
    class_ids: list[int] = []
    class_names: list[str] = []
    class_colours: list[str] = []
    class_source: Literal["prior", "assumed", "none"] = "none"


class ExploreSummary(BaseModel):
    model_config = ConfigDict(
        json_schema_extra=optional_in_contract(
            "n_not_inverted", "not_inverted", "not_inverted_truncated"
        )
    )

    n_soundings: int
    has_geometry: bool
    extent: Extent | None
    lines: list[LineCount]
    lines_truncated: bool
    scalars: list[str]
    models: list[ExploreModel]
    f5_prior_found: bool
    # "not inverted in this run" (ADR-0015, design §8): soundings of a subset run that have no posterior (their
    # `/i_use` rows are random prior rows). `inverted_source`: `provenance` (the subset an integrate-ui run recorded),
    # `T` (no such record: a non-finite `/T`, a fallback), None (nothing to tell: no such soundings).
    n_not_inverted: int = 0
    not_inverted: list[list[int]] = []  # half-open runs [start, stop) of file sounding indices
    not_inverted_truncated: bool = (
        False  # more than MAX_INVERTED_RUNS runs (the mask route has all)
    )
    inverted_source: Literal["provenance", "T"] | None = None


class ClassInfo(BaseModel):
    """One class of a discrete model: its id as stored in `Mode`, its name and the colour the library draws it with."""

    id: int
    name: str
    colour: str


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
    colour_defined_in_prior: bool = False
    clim_defined: bool = False
    cmap_defined: bool = False
    colour_rule: str = ""
    kind: Literal["continuous", "categorical"] = "continuous"
    classes: list[ClassInfo] | None = None
    # the PRIOR used for the colours, depths and classes (explore map, section, profile; null elsewhere): its
    # project-relative path, and how it was found: `reference` (what the POST file's `f5_prior` means: relative
    # to the POST file's folder, or an absolute path inside the project). A file is never guessed by its name, so
    # the value is only ever `reference` or null; `name` stays in the type for compatibility and is not produced.
    prior_file: str | None = None
    prior_found_by: Literal["reference", "name"] | None = None


class MapMeta(ArrayMeta):
    stride: int
    n_total: int


class SectionMeta(ArrayMeta):
    line: int
    n_layers: int
    z: list[float] | None
    z_source: Literal["prior", "none"]


class ProfileMeta(ArrayMeta):
    """The `X-Array-Meta` of a profile along a drawn polyline: the section's fields without `line`, plus the
    polyline's description (the buffer and the length are in metres) and `origin` `[x0, y0]` (m, the first vertex
    rounded to whole metres): the columns `x` and `y` are `UTMX - x0` and `UTMY - y0`, so that float32 keeps
    sub-millimetre resolution at UTM northings of millions of metres."""

    n_layers: int
    z: list[float] | None
    z_source: Literal["prior", "none"]
    buffer: float
    polyline_length: float
    n_vertices: int
    origin: list[float]


class ArrayBlock(BaseModel):
    """One array inside the body of the sounding route: `offset` in float32 elements, C order."""

    name: str
    offset: int
    shape: list[int]


class SoundingMeta(BaseModel):
    """The `X-Array-Meta` header of the sounding route (ADR-0007 fields plus the blocks and the scalars)."""

    model_config = ConfigDict(json_schema_extra=optional_in_contract("inverted"))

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
    clim: list[float]
    log: bool
    cmap: str
    lut: list[str]
    colour_source: str
    colour_defined_in_prior: bool
    clim_defined: bool
    cmap_defined: bool
    colour_rule: str = ""
    has_stats: bool
    has_std: bool
    has_log_stats: bool
    log_base: Literal["e", "10", "unknown"]
    kind: Literal["continuous", "categorical"] = "continuous"
    classes: list[ClassInfo] | None = None
    noise_source: Literal["d_std", "Cd", "none"]
    noise_model: str | None
    z_source: Literal["prior", "none"]
    gates: list[float] | None
    nr_returned: int
    nr_prior_returned: int = 0
    prior_sample_seed: int | None = None
    prior_sample_source: Literal["random"] | None = None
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
    # "not inverted in this run" (ADR-0015): `false` for a sounding outside the subset of the run that wrote the
    # POST (no posterior blocks are returned for it, `nr_returned` 0); absent otherwise
    inverted: Literal[False] | None = None
    # a merged posterior (`f5_post_bin`): the flight-height interval whose posterior and prior gave the realizations
    bin: int | None = None
    n_bins: int | None = None
    bin_edges: list[float] | None = None


@dataclass(frozen=True)
class ArrayResult:
    body: bytes
    meta: ArrayMeta | SoundingMeta


def meta_json(meta: BaseModel) -> str:
    """The `X-Array-Meta` text of `meta`. The "not inverted" fields appear only when they say something (`inverted`
    false, `n_not_inverted` > 0), so metas of ordinary posteriors are unchanged (optional in the contract). The same
    for the uncertainty fields of a 3D meta: only with its `uncertainty_stat` (its ranges may then be null)."""
    omit = set()
    if getattr(meta, "inverted", False) is None:
        omit.add("inverted")
    if getattr(meta, "n_not_inverted", 1) == 0:
        omit.add("n_not_inverted")
    if getattr(meta, "class_id", 0) is None:
        omit.update(("class_id", "class_name", "colour_source"))
    if hasattr(meta, "uncertainty_stat") and meta.uncertainty_stat is None:
        omit.update(VORONOI3D_UNCERTAINTY_FIELDS)
    return meta.model_dump_json(exclude=omit or None)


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
    discrete: dict[int, tuple[tuple[str, ...], int, int]] = field(default_factory=dict)
    # discrete models: index -> (statistics, layers, classes); classes is 0 when `P` is not stored


@dataclass(frozen=True)
class _ClassTable:
    """The classes of a discrete model and the colours the library draws them with (`plot_feature_2d`)."""

    ids: list[int]
    names: list[str]
    table: list[str]  # the colormap's own colours (matplotlib ListedColormap, one entry per colour)
    cmap_name: str
    source: str
    origin: Literal["prior", "assumed"]
    cmap_from_prior: bool = (
        False  # the colours are the PRIOR's `cmap` attribute, not the library's palette
    )

    @property
    def clim(self) -> list[float]:
        """`[min id - 0.5, max id + 0.5]` as `plot_feature_2d` sets it for a discrete statistic."""
        return [min(self.ids) - 0.5, max(self.ids) + 0.5] if self.ids else [0.5, 1.5]

    def colour_of(self, class_id: int) -> str:
        """The colour of a class id under that clim, with matplotlib's indexing of a ListedColormap."""
        low, high = self.clim
        size = len(self.table)
        index = min(size - 1, max(0, math.floor((class_id - low) / (high - low) * size)))
        return self.table[index]

    def classes(self) -> list[ClassInfo]:
        return [
            ClassInfo(id=i, name=n, colour=self.colour_of(i))
            for i, n in zip(self.ids, self.names, strict=True)
        ]


@dataclass(frozen=True)
class _Colours:
    cmap: Any
    name: str
    clim: list[float]
    log: bool
    source: str
    lut: list[str] | None = None  # categorical: the colours of the classes instead of 256 samples
    classes: list[ClassInfo] | None = None
    clim_defined: bool = (
        False  # the PRIOR's `/M{k}` has a `clim` attribute and it is what `clim` is
    )
    cmap_defined: bool = False  # the same for the `cmap` attribute
    rule: str = (
        ""  # which rule chose the scale: prior_attrs | library_default | prior_values | data_range
    )


FindPrior = Callable[[str], Path | None]
PriorFoundBy = Literal["reference", "name"]


@dataclass(frozen=True)
class Located:
    """A file named by a POST file's attribute, as the project's resolver found it (`find.locate(name)`)."""

    path: Path
    relative: str  # project-relative, `/`-separated
    by: PriorFoundBy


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
        discrete: dict[int, tuple[tuple[str, ...], int, int]] = {}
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
                continue
            shapes = {
                stat: ds.shape
                for stat in DISCRETE_STATS
                if (ds := _dataset(h5py, f, key, stat)) is not None
                and _numeric(ds)
                and len(ds.shape) == (3 if stat == "P" else 2)
                and ds.shape[0] == n
                and all(1 <= size for size in ds.shape[1:])
                and (stat != "P" or ds.shape[1] <= MAX_CLASSES)
            }
            if shapes:  # Mode, Entropy: (N, layers); P: (N, classes, layers)
                width = {stat: shape[-1] for stat, shape in shapes.items()}
                layers = width[next(iter(width))]
                stats = tuple(stat for stat, count in width.items() if count == layers)
                classes = shapes["P"][1] if "P" in stats else 0
                discrete[int(key[1:])] = (stats, layers, classes)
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
        discrete=dict(sorted(discrete.items())),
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


@dataclass(frozen=True)
class _Geometry:
    """Where the coordinates of a posterior's soundings are read: `xy` holds `UTMX` and `UTMY`, `line` holds
    `LINE`, `elevation` holds `ELEVATION` (each the POST file itself, the DATA file named by `f5_data`, or `None`:
    not available). See `_geometry`."""

    xy: Path | None
    line: Path | None
    elevation: Path | None

    @property
    def geometry(self) -> bool:
        return self.xy is not None

    @property
    def has_line(self) -> bool:
        return self.line is not None

    @property
    def has_elevation(self) -> bool:
        return self.elevation is not None


def _geometry(h5py: Any, path: Path, info: _Info, find: FindPrior | None) -> _Geometry:
    """The files the coordinates of the posterior at `path` come from.

    A POST file holding `UTMX` and `UTMY` (`LINE`, `ELEVATION`) for each of its `info.n` soundings is read itself.
    What it lacks is read from the DATA file named by `f5_data` (older POST files do not copy the geometry; the
    library's `integrate_io.get_geometry(f_post)` and `integrate_query` read it from that file too) when `find`
    locates it as a safe HDF5 file (`_usable_file`) and its dataset is a vector of exactly `info.n` values; a DATA
    file of another length, an unreadable one or none at all adds nothing (the POST's own fields are kept)."""
    xy = path if info.geometry else None
    line = path if info.has_line else None
    elevation = path if info.has_elevation else None
    if (xy is not None and line is not None and elevation is not None) or find is None:
        return _Geometry(xy, line, elevation)
    data = _usable_file(h5py, info.f5_data, find)
    if data is None:
        return _Geometry(xy, line, elevation)
    try:
        with h5py.File(str(data), "r") as f:
            has = {
                name: _is_vector(_dataset(h5py, f, name), info.n)
                for name in ("UTMX", "UTMY", "LINE", "ELEVATION")
            }
    except Exception:  # noqa: BLE001 - an unreadable DATA file adds nothing
        return _Geometry(xy, line, elevation)
    if xy is None and has["UTMX"] and has["UTMY"]:
        xy = data
    if line is None and has["LINE"]:
        line = data
    if elevation is None and has["ELEVATION"]:
        elevation = data
    return _Geometry(xy, line, elevation)


def _prior_fields(info: _Info, find_prior: FindPrior, prior: Path | None) -> dict[str, Any]:
    """`prior_file` and `prior_found_by` of the meta for the PRIOR in use (`None` both when there is none, or when
    `find_prior` cannot say where it found it: only the project's resolver has `locate`)."""
    locate = getattr(find_prior, "locate", None)
    if prior is None or info.f5_prior is None or locate is None:
        return {"prior_file": None, "prior_found_by": None}
    try:
        found = locate(info.f5_prior)
    except Exception:  # noqa: BLE001 - not locatable now: unknown
        found = None
    if not isinstance(found, Located) or found.path != prior:
        return {"prior_file": None, "prior_found_by": None}
    return {"prior_file": found.relative, "prior_found_by": found.by}


# -- merged posteriors (one posterior and one prior per flight-height interval) ---------------------------
#
# `integrate_rejection_em_height` inverts each flight-height interval k with its own prior data
# (`f5_prior_data_bin[k]`) into its own posterior (`f5_post_bin[k]`) and merges them with `shared_prior=True`: the
# merged POST names only the FIRST prior in `f5_prior`, so its `i_use` read against that prior gives the right
# predicted data only for the soundings of the first interval (the library's docstring says to use the posterior of
# the interval for the others). Here the sounding's interval is found from the interval posteriors themselves: each
# has a finite `T` exactly for the soundings it inverted (its other rows of `i_use` are leftovers, never zero), and
# its realizations are read from the interval's own posterior and prior.


@dataclass(frozen=True)
class _Bins:
    posts: tuple[Path | None, ...]
    priors: tuple[Path | None, ...]
    which: Any  # int16 per sounding: the interval, -1 when none (or the interval posterior was not found)
    edges: tuple[tuple[float, float] | None, ...]


@dataclass(frozen=True)
class RowSource:
    """Where the accepted realizations of one sounding are read: `i_use` of `post` into `prior`."""

    post: Path | None
    prior: Path | None
    bin: int | None = None  # 0-based interval of a merged posterior, else None
    n_bins: int | None = None
    edges: tuple[float, float] | None = None


MAX_BINS = 1000
_BIN_CACHE: OrderedDict[tuple[str, int, int], _Bins | None] = OrderedDict()


def _text_list(value: Any) -> list[str] | None:
    """A string-array attribute as a list of strings (None when it is not one)."""
    if value is None:
        return None
    items = (
        list(value)
        if hasattr(value, "__iter__") and not isinstance(value, (str, bytes))
        else [value]
    )
    out = [_text(item) for item in items[:MAX_BINS]]
    return None if any(item is None for item in out) else [str(item) for item in out]


def _read_bins(h5py: Any, np: Any, path: Path, n: int, find: FindPrior) -> _Bins | None:
    with h5py.File(str(path), "r") as f:
        posts = _text_list(f.attrs.get("f5_post_bin"))
        priors = _text_list(f.attrs.get("f5_prior_data_bin"))
        raw_edges = f.attrs.get("height_edges")
    if not posts:
        return None
    post_paths = tuple(_usable_file(h5py, name, find) for name in posts)
    prior_names: list[str | None] = list(priors) if priors and len(priors) == len(posts) else []
    if not prior_names:  # older merged files: each interval posterior names its own prior
        for p in post_paths:
            name = None
            if p is not None:
                with h5py.File(str(p), "r") as g:
                    name = _text(g.attrs.get("f5_prior"))
            prior_names.append(name)
    prior_paths = tuple(_usable_file(h5py, name, find) for name in prior_names)
    which = np.full(n, -1, dtype=np.int16)
    for k, p in enumerate(post_paths):
        if p is None:
            continue
        with h5py.File(str(p), "r") as g:
            t = _dataset(h5py, g, "T")
            if t is None or not _numeric(t) or not t.shape or t.shape[0] != n:
                continue
            values = np.asarray(t[:], dtype=np.float64).reshape(n, -1)[:, 0]
        mine = np.isfinite(values) & (which < 0)  # a sounding in two intervals keeps the first
        which[mine] = k
    edges: list[tuple[float, float] | None] = [None] * len(posts)
    with contextlib.suppress(Exception):  # no usable edges: the intervals are only numbered
        e = np.asarray(raw_edges, dtype=np.float64)
        if e.shape == (len(posts), 2) and np.isfinite(e).all():
            edges = [(float(a), float(b)) for a, b in e]
    return _Bins(posts=post_paths, priors=prior_paths, which=which, edges=tuple(edges))


def row_source(
    h5py: Any, np: Any, path: Path, info: _Info, find: FindPrior, index: int
) -> RowSource:
    """Where to read the realizations of sounding `index` of the POST file at `path`: the file itself and its
    `f5_prior`, or, for a merged posterior (`f5_post_bin`), the posterior and prior of the sounding's interval
    (both None when that interval or its files are not found: nothing is read rather than the wrong prior)."""
    stat = os.stat(path)
    key = (str(path), stat.st_mtime_ns, stat.st_size)
    if key in _BIN_CACHE:
        _BIN_CACHE.move_to_end(key)
        bins = _BIN_CACHE[key]
    else:
        bins = _read_bins(h5py, np, path, info.n, find)
        _BIN_CACHE[key] = bins
        while len(_BIN_CACHE) > INFO_CACHE_ENTRIES:
            _BIN_CACHE.popitem(last=False)
    if bins is None:
        return RowSource(post=path, prior=_usable_prior(h5py, info, find))
    n_bins = len(bins.posts)
    k = int(bins.which[index]) if 0 <= index < info.n else -1
    if k < 0:
        return RowSource(post=None, prior=None, n_bins=n_bins)
    return RowSource(
        post=bins.posts[k], prior=bins.priors[k], bin=k, n_bins=n_bins, edges=bins.edges[k]
    )


@dataclass(frozen=True)
class Inverted:
    """Which soundings of a POST were inverted: `mask` (bool [n]) and where that comes from; `mask` None = all."""

    mask: Any | None
    source: Literal["provenance", "T"] | None

    def at(self, index: int) -> bool | None:
        if self.source is None:
            return None
        return True if self.mask is None else bool(self.mask[index])


_INVERTED_CACHE: OrderedDict[tuple[str, int, int], Inverted] = OrderedDict()
_RECORDED_CACHE: OrderedDict[tuple[str, int, int], Inverted | None] = OrderedDict()


def _subset_from_provenance(np: Any, f: Any, n: int) -> Inverted | None:
    """The subset an integrate-ui run recorded (`run.soundings` of `integrate_ui_provenance`), else None."""
    try:
        raw = f.attrs.get(PROVENANCE)
        if raw is None:
            return None
        if isinstance(raw, bytes):
            raw = raw.decode("utf-8")
        record = json.loads(raw)
        soundings = record["run"]["soundings"]
        if int(soundings["n_total"]) != n:
            return None
        runs = soundings["runs"]
        if runs is None:
            return Inverted(None, "provenance")
        mask = np.zeros(n, dtype=bool)
        for start, stop in runs:
            start, stop = int(start), int(stop)
            if not 0 <= start < stop <= n:
                return None
            mask[start:stop] = True
        return Inverted(mask, "provenance")
    except Exception:  # noqa: BLE001 - no usable record: the fallback decides
        return None


def _cached(cache: OrderedDict, key: tuple[str, int, int], make: Callable[[], Any]) -> Any:
    if key in cache:
        cache.move_to_end(key)
        return cache[key]
    value = make()
    cache[key] = value
    while len(cache) > INFO_CACHE_ENTRIES:
        cache.popitem(last=False)
    return value


def _key(path: Path) -> tuple[str, int, int]:
    stat = os.stat(path)
    return (str(path), stat.st_mtime_ns, stat.st_size)


def _recorded(np: Any, path: Path, f: Any, n: int) -> Inverted | None:
    found = _cached(_RECORDED_CACHE, _key(path), lambda: _subset_from_provenance(np, f, n))
    return found if found is None or found.mask is None or found.mask.shape == (n,) else None


def inverted_soundings(h5py: Any, np: Any, path: Path, f: Any, n: int) -> Inverted:
    """Which soundings of the open POST file `f` (at `path`, `n` soundings) were inverted (cached by path, mtime,
    size): the subset its integrate-ui provenance records, else a finite `/T` (reads the whole `/T`), else nothing
    to tell (no `/T`, or every `/T` finite: source None)."""
    found = _recorded(np, path, f, n)
    if found is not None:
        return found

    def from_t() -> Inverted:
        t = _dataset(h5py, f, "T")
        if t is None or not _numeric(t) or not t.shape or t.shape[0] != n:
            return Inverted(None, None)
        finite = np.isfinite(np.asarray(t[:], dtype=np.float64).reshape(n, -1)[:, 0])
        return Inverted(None, None) if finite.all() else Inverted(finite, "T")

    return _cached(_INVERTED_CACHE, _key(path), from_t)


def inverted_at(h5py: Any, np: Any, path: Path, f: Any, n: int, index: int) -> bool | None:
    """Was sounding `index` inverted? The recorded subset, else whether its `/T` is finite (a row read); None
    when the file says nothing (no record, no `/T`)."""
    found = _recorded(np, path, f, n)
    if found is not None:
        return found.at(index)
    t = _dataset(h5py, f, "T")
    if t is None or not _numeric(t) or not t.shape or t.shape[0] != n or not 0 <= index < n:
        return None
    return bool(np.isfinite(np.asarray(t[index], dtype=np.float64).ravel()[:1]).all())


def inverted_mask(path: Path) -> Inverted:
    """`inverted_soundings` of the POST file at `path` (opens it; constant errors as the other readers)."""

    def work(h5py: Any, np: Any) -> Inverted:
        info = _info(h5py, path)
        with h5py.File(str(path), "r") as f:
            return inverted_soundings(h5py, np, path, f, info.n)

    return _run(path, work)


def not_inverted_fields(np: Any, inverted: Inverted, n: int) -> dict[str, Any]:
    """The `ExploreSummary` / `DataSummary` fields of `inverted`."""
    if inverted.source is None or inverted.mask is None:
        return {"inverted_source": inverted.source}
    missing = np.flatnonzero(~inverted.mask)
    if missing.size == 0:
        return {"inverted_source": inverted.source}
    starts = np.flatnonzero(np.diff(np.r_[-2, missing]) != 1)
    stops = np.r_[starts[1:], missing.size]
    runs = [[int(missing[a]), int(missing[b - 1]) + 1] for a, b in zip(starts, stops, strict=True)]
    return {
        "n_not_inverted": int(missing.size),
        "not_inverted": runs[:MAX_INVERTED_RUNS],
        "not_inverted_truncated": len(runs) > MAX_INVERTED_RUNS,
        "inverted_source": inverted.source,
    }


def accepted(h5py: Any, np: Any, post: Path | None, index: int, nr: int) -> Any:
    """The first `nr` accepted realizations `i_use[index, :nr]` of the posterior `post` (stored order, duplicates
    kept), else None. None also for a sounding that was not inverted in the run that wrote `post` (its `i_use` row
    holds random prior rows; `inverted_soundings`)."""
    if post is None:
        return None
    with h5py.File(str(post), "r") as f:
        use_ds = _dataset(h5py, f, "i_use")
        if use_ds is None or use_ds.dtype.kind not in "iu" or len(use_ds.shape) != 2:
            return None
        width = min(nr, MAX_SOUNDING_REALIZATIONS, int(use_ds.shape[1]))
        if use_ds.shape[0] <= index or width <= 0:
            return None
        if inverted_at(h5py, np, post, f, int(use_ds.shape[0]), index) is False:
            return None
        return np.asarray(use_ds[index, :width], dtype=np.int64).ravel()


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


def _class_table(
    np: Any, prior: Path | None, model: int, n_classes: int, values: Any = None
) -> _ClassTable:
    """Ids, names and colours of the classes of the discrete model `M<model>` as the library's plots take them.

    From the PRIOR (`get_prior_model_info`: `class_id`, `class_name`; `h5_get_clim_cmap`: the `cmap` attribute as a
    ListedColormap, drawn with clim `[min id - 0.5, max id + 0.5]` as `plot_feature_2d` does). The PRIOR's classes
    are used only when their number equals the width of `P` (when `P` is stored). Without them the ids are assumed
    to be `1..n_classes` (the library's examples; the order of `P`), else the ids found in `values`, named
    `Class <id>` and coloured with the library's categorical map (`get_colormap_and_limits('discrete')`).
    """
    matplotlib = importlib.import_module("matplotlib")
    matplotlib.use("Agg")
    to_hex = importlib.import_module("matplotlib.colors").to_hex

    def call() -> _ClassTable:
        query = importlib.import_module("integrate.integrate_query")
        plot = importlib.import_module("integrate.integrate_plot")
        ids: list[int] | None = None
        raw_names: list[str] | None = None
        table: list[str] | None = None
        if prior is not None:
            try:
                described = query.get_prior_model_info(str(prior), model)
                raw_ids = described.get("class_id")
                found = None if raw_ids is None else np.asarray(raw_ids, dtype=np.float64).ravel()
                if (
                    found is not None
                    and 1 <= found.size <= MAX_CLASSES
                    and n_classes in (0, found.size)
                    and np.isfinite(found).all()
                    and (found == np.round(found)).all()
                    and np.unique(found).size == found.size
                ):
                    ids = [int(v) for v in found]
                    given = described.get("class_name")
                    if given is not None and len(given) == len(ids):
                        raw_names = [
                            _clean_text(
                                v.decode("utf-8", errors="replace")
                                if isinstance(v, bytes)
                                else str(v),
                                255,
                            )
                            for v in given
                        ]
            except Exception:  # noqa: BLE001 - not a usable description: classes are assumed
                ids = None
            if ids is not None:
                try:
                    _, cmap = plot.h5_get_clim_cmap(str(prior), f"/M{model}")
                    colors = None if isinstance(cmap, str) else getattr(cmap, "colors", None)
                    if colors is not None and len(colors) >= 1:
                        table = [to_hex(c) for c in colors]
                except Exception:  # noqa: BLE001 - no usable colours in the PRIOR
                    table = None
        origin: Literal["prior", "assumed"] = "prior" if ids is not None else "assumed"
        if ids is None:
            if n_classes > 0:
                ids = list(range(1, n_classes + 1))
            elif values is not None:
                finite = np.asarray(values, dtype=np.float64)
                finite = finite[np.isfinite(finite)]
                ids = sorted({int(v) for v in np.round(finite)})[:MAX_CLASSES]
            else:
                ids = []
        names = raw_names or [f"Class {i}" for i in ids]
        if table is not None:
            return _ClassTable(
                ids,
                names,
                table,
                f"M{model} classes of the PRIOR",
                f"h5_get_clim_cmap(PRIOR, '/M{model}'), clim [min id - 0.5, max id + 0.5] as plot_feature_2d",
                origin,
                cmap_from_prior=True,
            )
        base, _ = plot.get_colormap_and_limits("discrete")
        palette = [to_hex(c) for c in getattr(base, "colors", [])] or ["#808080"]
        return _ClassTable(
            ids,
            names,
            [palette[i % len(palette)] for i in range(max(1, len(ids)))],
            "discrete",
            "get_colormap_and_limits('discrete'), no class colours in the PRIOR",
            origin,
        )

    return _library(call)


def _kind_of(info: _Info, model: int) -> tuple[tuple[str, ...], int, int, bool]:
    """`(statistics, layers, classes, is_discrete)` of `M<model>`; `((), 0, 0, False)` when it has none."""
    if model in info.discrete:
        return (*info.discrete[model], True)
    stats, layers = info.models.get(model, ((), 0))
    return stats, layers, 0, False


def summarize(path: Path, find_prior: FindPrior) -> ExploreSummary:
    """The structure of the posterior at `path`: size, extent, lines, scalars, models. Raises `NotPosterior`."""

    def work(h5py: Any, np: Any) -> ExploreSummary:
        info = _info(h5py, path)
        prior = _usable_prior(h5py, info, find_prior)
        geo = _geometry(h5py, path, info, find_prior)
        extent = None
        if geo.xy is not None:
            x, y = _vector(h5py, np, geo.xy, "UTMX"), _vector(h5py, np, geo.xy, "UTMY")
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
        if geo.line is not None:
            line = _vector(h5py, np, geo.line, "LINE")
            whole = line[np.isfinite(line) & (line == np.floor(line)) & (np.abs(line) < 2**53)]
            ids, counts = np.unique(whole, return_counts=True)
            truncated = ids.size > MAX_LINES
            lines = [
                LineCount(id=int(i), count=int(c))
                for i, c in zip(ids[:MAX_LINES], counts[:MAX_LINES], strict=True)
            ]
        models = []
        for index in sorted({*info.models, *info.discrete}):
            stats, layers, classes, is_discrete = _kind_of(info, index)
            name, z = _prior_depth(h5py, np, prior, index, layers)
            table = _class_table(np, prior, index, classes) if is_discrete else None
            models.append(
                ExploreModel(
                    index=index,
                    name=name,
                    n_layers=layers,
                    stats=list(stats),
                    depth=DepthAxis(z=z, source="prior" if z is not None else "none"),
                    is_discrete=is_discrete,
                    class_ids=table.ids if table else [],
                    class_names=table.names if table else [],
                    class_colours=[c.colour for c in table.classes()] if table else [],
                    class_source=(table.origin if table and table.ids else "none"),
                )
            )
        with h5py.File(str(path), "r") as f:
            inverted = inverted_soundings(h5py, np, path, f, info.n)
        return ExploreSummary(
            n_soundings=info.n,
            has_geometry=geo.geometry,
            extent=extent,
            lines=lines,
            lines_truncated=truncated,
            scalars=list(info.scalars),
            models=models,
            f5_prior_found=prior is not None,
            **not_inverted_fields(np, inverted, info.n),
        )

    return _run(path, work)


# -- colours ---------------------------------------------------------------------------------------------


def _data_range(np: Any, values: Any) -> list[float]:
    finite = values[np.isfinite(values)]
    if finite.size == 0:
        return [0.0, 1.0]
    low, high = float(finite.min()), float(finite.max())
    return [low, high if high > low else low + 1.0]


def _defined_in_prior(prior: Path | None, model: int) -> tuple[bool, bool]:
    """`(clim, cmap)`: whether the PRIOR's `/M{model}` carries those attributes (read only; False when unreadable)."""
    if prior is None:
        return False, False
    try:
        h5py = importlib.import_module("h5py")
        with h5py.File(str(prior), "r") as f:
            node = f.get(f"M{model}", getlink=True)
            if not isinstance(node, h5py.HardLink):
                return False, False
            attrs = f[f"M{model}"].attrs
            return "clim" in attrs, "cmap" in attrs
    except Exception:  # noqa: BLE001 - not readable: nothing is defined
        return False, False


@functools.lru_cache(maxsize=64)
def _prior_model_facts(
    path: str, mtime_ns: int, size: int, model: int
) -> tuple[str, float, float, bool] | None:
    """`(name, min, max, integer_valued)` of the PRIOR's `/M{model}` (first rows only, finite values); None if unreadable."""
    del mtime_ns, size  # only part of the cache key: a rewritten PRIOR is read again
    try:
        np = importlib.import_module("numpy")
        h5py = importlib.import_module("h5py")
        with h5py.File(path, "r") as f:
            ds = f[f"M{model}"]
            raw = ds.attrs.get("name", "")
            name = raw.decode("utf-8", "replace") if isinstance(raw, bytes) else str(raw)
            rows = ds[: min(int(ds.shape[0]), PRIOR_SCALE_ROWS)] if ds.ndim else ds[()]
        values = np.asarray(rows, dtype=float).ravel()
        values = values[np.isfinite(values)]
        if values.size == 0:
            return None
        return (
            name,
            float(values.min()),
            float(values.max()),
            bool(np.all(values == np.rint(values))),
        )
    except Exception:  # noqa: BLE001 - not readable: the caller falls back to the shown values
        return None


def _model_scale(
    np: Any,
    plot: Any,
    named: Callable[[Any], tuple[Any, str]],
    prior: Path | None,
    model: int,
    finite: Any,
    values: Any,
    helper: Callable[..., _Colours],
) -> _Colours:
    """Colormap, limits and log/linear for a continuous model's statistic (Median, Mean, LogMean, HarmonicMean).

    The colours are the PRIOR's `cmap` attribute, else those of `get_colormap_and_limits('resistivity')` (the
    library's own default for continuous models, as `plot_profile_continuous` takes it; `h5_get_clim_cmap` alone would
    give jet). The limits, in order (`plot_feature_2d` would use `h5_get_clim_cmap` for EVERY model, which gives
    [10, 500] and a log scale even for a model such as 'Number of layers'; that is wrong for those models):
    1. the PRIOR's `/M{k}` defines `clim`: use it; log only if the limits span more than 2 decades;
    2. no `clim` and the model is a resistivity (its name says so): the limits of
       `get_colormap_and_limits('resistivity')`, [0.1, 2600], log;
    3. any other model: the range of the PRIOR's own values, linear (log only if all
       positive and more than 2 decades and not integer-valued, as `plot_prior_stats` decides, with its docstring's
       threshold);
    4. no PRIOR: the range of the values shown.
    """
    clim_defined, cmap_defined = _defined_in_prior(prior, model)
    facts = None
    if prior is not None:
        try:
            st = prior.stat()
            facts = _prior_model_facts(str(prior), st.st_mtime_ns, st.st_size, model)
        except OSError:
            facts = None

    def prior_colours() -> tuple[Any, str]:
        """The PRIOR's `cmap` attribute, else the colours of `get_colormap_and_limits('resistivity')`."""
        if prior is not None and cmap_defined:
            try:
                cmap, name = named(plot.h5_get_clim_cmap(str(prior), f"/M{model}")[1])
            except Exception:
                logger.warning("the PRIOR colormap could not be read", exc_info=True)
            else:
                if name in GENERIC_CMAP_NAMES:
                    name = f"M{model} colormap of the PRIOR"
                return cmap, name
        return _resistivity_default(np, plot, named)[0:2]

    unusable = ""
    if prior is not None and clim_defined:
        try:
            clim, _ = plot.h5_get_clim_cmap(str(prior), f"/M{model}")
            limits = [float(clim[0]), float(clim[1])]
            if not all(math.isfinite(v) for v in limits) or limits[1] <= limits[0]:
                raise ValueError("bad clim")
            cmap, name = prior_colours()
            log = limits[0] > 0 and limits[1] / limits[0] >= LOG_MIN_RATIO
            return _Colours(
                cmap,
                name,
                limits,
                log,
                SOURCE_PRIOR.format(k=model),
                clim_defined=True,
                cmap_defined=cmap_defined,
                rule="prior_attrs",
            )
        except Exception:
            logger.warning("the PRIOR colours could not be read", exc_info=True)
            unusable = ", the PRIOR's colours are not usable"

    is_resistivity = facts is not None and "resistiv" in facts[0].lower()
    if prior is not None and facts is not None and is_resistivity:
        cmap, name = prior_colours()
        limits = _resistivity_default(np, plot, named)[2]
        return _Colours(
            cmap,
            name,
            limits,
            True,
            SOURCE_RESISTIVITY.format(k=model) + unusable,
            clim_defined=False,
            cmap_defined=cmap_defined,
            rule="library_default",
        )

    if facts is not None:
        _, low, high, integer = facts
        if integer:
            low, high = math.floor(low), math.ceil(high)
        if high <= low:
            low, high = low - 0.5, high + 0.5
        log = (not integer) and low > 0 and high / low >= LOG_MIN_RATIO
        cmap, name = prior_colours()
        return _Colours(
            cmap,
            name,
            [float(low), float(high)],
            log,
            SOURCE_PRIOR_VALUES.format(k=model, scale="log" if log else "linear") + unusable,
            cmap_defined=cmap_defined,
            rule="prior_values",
        )

    positive = finite[finite > 0]
    source = SOURCE_DEFAULT + (
        ", no PRIOR found" if prior is None else unusable or ", the PRIOR has no usable model"
    )
    if positive.size and float(finite.max()) / float(positive.min()) >= LOG_MIN_RATIO:
        low = float(positive.min())
        high = float(finite.max())
        colours = helper("default", source, [low, high], True)
    else:
        colours = helper("default", source, _data_range(np, values), False)
    return dataclasses.replace(colours, rule="data_range")


SOURCE_PROFILE = "plot_profile_continuous: clim {clim}, cmap {cmap}, LogNorm"  # the library's profile always uses LogNorm


# Names matplotlib gives a colormap built without one (`ListedColormap` is "unnamed" in matplotlib >= 3.8,
# "from_list" before; `named` falls back to "colormap"); they say nothing, so the adapter names the source instead.
GENERIC_CMAP_NAMES = ("colormap", "from_list", "unnamed")


def _resistivity_default(
    np: Any, plot: Any, named: Callable[[Any], tuple[Any, str]]
) -> tuple[Any, str, list[float]]:
    """Colormap, its name and the limits of `get_colormap_and_limits('resistivity')` (GEUS colours, [0.1, 2600])."""
    cmap, clim = plot.get_colormap_and_limits("resistivity")
    cmap, name = named(cmap)
    if name in GENERIC_CMAP_NAMES:  # a ListedColormap without a name: say where it came from
        name = "resistivity (get_colormap_and_limits)"
    return cmap, name, [float(v) for v in np.asarray(clim, dtype=np.float64).ravel()[:2]]


def _not_a_resistivity(facts: tuple[str, float, float, bool] | None) -> bool:
    """The PRIOR's model is clearly not a resistivity: its name does not say so and its values are integers or not
    all positive (e.g. 'Number of layers', 'Waterlevel'); a log scale with resistivity colours means nothing there."""
    if facts is None:
        return False
    name, low, _, integer = facts
    return "resistiv" not in name.lower() and (integer or low <= 0)


def _profile_scale(
    np: Any,
    plot: Any,
    named: Callable[[Any], tuple[Any, str]],
    prior: Path | None,
    model: int,
    finite: Any,
    values: Any,
    helper: Callable[..., _Colours],
) -> _Colours:
    """The colours of `plot_profile_continuous` for a value statistic (Median, Mean, LogMean, HarmonicMean).

    The library takes the PRIOR's `/M{k}` `clim` attribute, else the limits of
    `get_colormap_and_limits('resistivity')`; its `cmap` attribute as a ListedColormap, else the resistivity map;
    and ALWAYS a LogNorm. Labelled deviations: a model that is clearly not a resistivity (`_not_a_resistivity`)
    keeps the map's rule (`_model_scale`: its PRIOR's values, linear, or the PRIOR's limits with log only from two
    decades), and without a PRIOR (the library cannot draw the profile then) the map's data-range rule applies; a
    `clim` that LogNorm cannot use (not positive, not increasing) falls back to the library default limits.
    """
    if prior is None:
        return _model_scale(np, plot, named, prior, model, finite, values, helper)
    facts = None
    try:
        st = prior.stat()
        facts = _prior_model_facts(str(prior), st.st_mtime_ns, st.st_size, model)
    except OSError:
        facts = None
    if _not_a_resistivity(facts):
        return _model_scale(np, plot, named, prior, model, finite, values, helper)
    clim_defined, cmap_defined = _defined_in_prior(prior, model)
    cmap, name, limits = _resistivity_default(np, plot, named)
    clim_text, cmap_text = (
        "get_colormap_and_limits('resistivity')",
        "get_colormap_and_limits('resistivity')",
    )
    if clim_defined or cmap_defined:
        try:
            prior_clim, prior_cmap = plot.h5_get_clim_cmap(str(prior), f"/M{model}")
        except Exception:  # unreadable attributes: the library defaults (logged)
            logger.warning("the PRIOR colours could not be read", exc_info=True)
            clim_defined = cmap_defined = False
        else:
            if clim_defined:
                found = [float(v) for v in np.asarray(prior_clim, dtype=np.float64).ravel()[:2]]
                if (
                    len(found) == 2
                    and all(math.isfinite(v) for v in found)
                    and 0 < found[0] < found[1]
                ):
                    limits, clim_text = found, f"the PRIOR's /M{model} clim"
                else:
                    clim_defined = False
            if cmap_defined:
                cmap, name = named(prior_cmap)
                if name in GENERIC_CMAP_NAMES:
                    name = f"M{model} colormap of the PRIOR"
                cmap_text = f"the PRIOR's /M{model} cmap"
    return _Colours(
        cmap,
        name,
        limits,
        True,
        SOURCE_PROFILE.format(clim=clim_text, cmap=cmap_text),
        clim_defined=clim_defined,
        cmap_defined=cmap_defined,
        rule="prior_attrs" if clim_defined else "library_default",
    )


def _colours(
    np: Any,
    *,
    scalar: str | None,
    stat: str | None,
    model: int,
    values: Any,
    prior: Path | None,
    scheme: Literal["feature", "profile"] = "feature",
) -> _Colours:
    """Colormap, limits and scale the library's own plots use for this kind of data (see the module docstring).

    `scheme` picks the library plot a continuous model's value statistic follows: `feature` (the map,
    `plot_feature_2d`: `_model_scale`) or `profile` (the section, the profile and the sounding,
    `plot_profile_continuous`: `_profile_scale`)."""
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
        if stat == "Entropy":  # plot_profile_discrete entropy panel: 'entropy' map, set_clim(0, 1)
            return helper(
                "entropy",
                "get_colormap_and_limits('entropy'), clim (0, 1) as plot_profile_discrete",
                [0.0, 1.0],
                False,
            )
        if (
            stat == "P"
        ):  # a probability: the library has no map for it, 'temperature' (white to dark), 0..1
            return helper(
                "temperature",
                "get_colormap_and_limits('temperature'), clim (0, 1)",
                [0.0, 1.0],
                False,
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
        # Median, Mean, LogMean, HarmonicMean: the scale of the PRIOR's model (see `_model_scale`, `_profile_scale`)
        if scheme == "profile":
            return _profile_scale(np, plot, named, prior, model, finite, values, helper)
        return _model_scale(np, plot, named, prior, model, finite, values, helper)

    return _library(call)


def _lut(np: Any, cmap: Any) -> list[str]:
    to_hex = importlib.import_module("matplotlib.colors").to_hex
    return [to_hex(c) for c in cmap(np.linspace(0.0, 1.0, LUT_SIZE))]


def _layer_label(model: int, stat: str, layer: int, z: list[float] | None) -> str:
    depth = f" (z={z[layer]:g} m)" if z is not None else ""
    return f"M{model} {stat}, layer {layer}{depth}"


def _meta_fields(np: Any, colours: _Colours, label: str) -> dict[str, Any]:
    fields: dict[str, Any] = {
        "clim": colours.clim,
        "log": colours.log,
        "cmap": colours.name,
        "lut": colours.lut if colours.lut is not None else _lut(np, colours.cmap),
        "label": label,
        "colour_source": colours.source,
        "colour_defined_in_prior": colours.clim_defined or colours.cmap_defined,
        "clim_defined": colours.clim_defined,
        "cmap_defined": colours.cmap_defined,
        "colour_rule": colours.rule,
    }
    if colours.classes is not None:
        fields["kind"] = "categorical"
        fields["classes"] = colours.classes
    return fields


def _categorical(table: _ClassTable) -> _Colours:
    """The colours of a `Mode` array: the classes' own colormap, `clim = [min id - 0.5, max id + 0.5]`, no log."""
    return _Colours(
        None,
        table.cmap_name,
        table.clim,
        False,
        table.source,
        lut=table.table,
        classes=table.classes(),
        cmap_defined=table.cmap_from_prior,  # the class limits come from the ids, not from a `clim` attribute
    )


def _class_index(table: _ClassTable, class_id: int | None) -> int:
    """Position of `class_id` on the class axis of `P` (the order of the PRIOR's `class_id`), else `NotPosterior`."""
    if class_id is None or class_id not in table.ids:
        raise NotPosterior("no such class")
    return table.ids.index(class_id)


PROBABILITY_COLOUR_SOURCE = (
    "get_colormap_and_limits('temperature'), 0 to 1 (probability of a class; the library has no 3D "
    "probability colours)"
)


def class_of_probability(
    np: Any, prior: Path | None, model: int, n_classes: int, class_id: int | None
) -> tuple[int, str]:
    """`(index on the class axis of P, class name)` of `class_id` of the discrete model, as Explore's routes take
    them (`_class_table`, `_class_index`); `NotPosterior` for a class the model does not have. The name is the PRIOR's
    `class_name`, empty when the PRIOR was not found (the ids are then assumed)."""
    table = _class_table(np, prior, model, n_classes)
    index = _class_index(table, class_id)
    return index, table.names[index] if table.origin == "prior" else ""


def class_probability(
    path: Path, prior: Path, model: int, class_id: int, sounding: Any, iz: Any
) -> tuple[Any, int, str, Any]:
    """The probability of `class_id` at the cells of 3D columns: `(values, index, class_name, rgb)`.

    `index` is the class's place on the class axis of `P`. `values` float64 `[len(sounding), len(iz)]` = `/M{model}/P[:, index of class_id, iz]` of the soundings in
    `sounding` (any order), NaN where `P` is NaN or not finite; `rgb` float64 `[256, 3]` is the colour map Explore
    draws `P` with (`get_colormap_and_limits('temperature')`, 0..1). `NotPosterior` when the model is not discrete or
    has no `P`, or has no such class. The library has no 3D class option: the app reads this itself."""

    def work(h5py: Any, np: Any) -> tuple[Any, int, str, Any]:
        info = _info(h5py, path)
        stats, layers, n_classes, discrete = _kind_of(info, model)
        if not discrete or "P" not in stats:
            raise NotPosterior("no probability")
        index, name = class_of_probability(np, prior, model, n_classes, class_id)
        rows = np.asarray(sounding, dtype=np.int64).ravel()
        columns = np.asarray(iz, dtype=np.int64).ravel()
        if rows.size and (rows.min() < 0 or rows.max() >= info.n):
            raise NotPosterior("sounding outside the file")
        if columns.size and (columns.min() < 0 or columns.max() >= layers):
            raise NotPosterior("layer outside the model")
        unique = np.unique(rows)
        read = _read_rows(h5py, np, path, f"M{model}/P", unique, index)
        if read is None or read.shape[1] != layers:
            raise NotPosterior("array missing")
        values = read[np.searchsorted(unique, rows)][:, columns]
        colours = _colours(np, scalar=None, stat="P", model=model, values=np.zeros(0), prior=prior)
        rgb = np.asarray(colours.cmap(np.linspace(0.0, 1.0, LUT_SIZE)), dtype=np.float64)[:, :3]
        return values, index, name, rgb

    return _run(path, work)


# -- map and section --------------------------------------------------------------------------------------


def explore_map(
    path: Path,
    find_prior: FindPrior,
    *,
    scalar: str | None = None,
    model: int | None = None,
    stat: str | None = None,
    layer: int | None = None,
    class_id: int | None = None,
) -> ArrayResult:
    """`[4, M]` float32 rows `x, y, value, line_id` for a scalar or a statistic at a layer (strided above the cap).

    A discrete model offers `Mode` (class ids, categorical colours), `Entropy` (0..1) and `P` (needs `class_id`:
    the probability of that class)."""

    def work(h5py: Any, np: Any) -> ArrayResult:
        info = _info(h5py, path)
        geo = _geometry(h5py, path, info, find_prior)
        if geo.xy is None:
            raise NotPosterior("no geometry")
        stride = max(1, math.ceil(info.n / MAX_MAP_POINTS))
        z: list[float] | None = None
        n_classes = 0
        prior = _usable_prior(h5py, info, find_prior)
        if scalar is not None:
            if scalar not in info.scalars:
                raise NotPosterior("no such scalar")
            values = _vector(h5py, np, path, scalar, stride)
            label = SCALAR_LABELS.get(scalar, scalar)
        else:
            assert model is not None and stat is not None and layer is not None
            stats, layers, n_classes, _ = _kind_of(info, model)
            if (
                stat not in stats
                or not 0 <= layer < layers
                or (stat == "P") != (class_id is not None)
            ):
                raise NotPosterior("no such statistic, layer or class")
            index = None
            if stat == "P":
                table = _class_table(np, prior, model, n_classes)
                index = _class_index(table, class_id)
            with h5py.File(str(path), "r") as f:
                ds = _dataset(h5py, f, f"M{model}", stat)
                if ds is None:
                    raise NotPosterior("array missing")
                values = np.asarray(
                    ds[::stride, layer] if index is None else ds[::stride, index, layer],
                    dtype=np.float64,
                )
            z = _prior_depth(h5py, np, prior, model, layers)[1]
            label = _layer_label(
                model, stat if index is None else f"P({table.names[index]})", layer, z
            )
        values = np.where(np.isfinite(values), values, np.nan)
        x = _vector(h5py, np, geo.xy, "UTMX", stride)
        y = _vector(h5py, np, geo.xy, "UTMY", stride)
        line = (
            _vector(h5py, np, geo.line, "LINE", stride)
            if geo.line is not None
            else np.full(x.shape, np.nan)
        )
        if stat == "Mode":
            colours = _categorical(_class_table(np, prior, model or 0, n_classes, values))
        else:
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
            **_prior_fields(info, find_prior, prior),
        )
        return ArrayResult(body.tobytes(), meta)

    return _run(path, work)


def explore_section(
    path: Path,
    find_prior: FindPrior,
    *,
    line: int,
    model: int,
    stat: str,
    class_id: int | None = None,
) -> ArrayResult:
    """`[n, 3 + L]` float32: distance, elevation, sounding index, then the L layer values of one line.

    For a discrete model `stat` is `Mode`, `Entropy` or `P` (with `class_id`: the probability of that class)."""

    def work(h5py: Any, np: Any) -> ArrayResult:
        info = _info(h5py, path)
        geo = _geometry(h5py, path, info, find_prior)
        if geo.xy is None or geo.line is None:
            raise NotPosterior("no geometry or lines")
        stats, layers, n_classes, _ = _kind_of(info, model)
        if (
            stat not in stats
            or layers > MAX_SECTION_LAYERS
            or (stat == "P") != (class_id is not None)
        ):
            raise NotPosterior("no such statistic")
        prior = _usable_prior(h5py, info, find_prior)
        table = _class_table(np, prior, model, n_classes) if stat == "P" else None
        cls = None if table is None else _class_index(table, class_id)
        line_ids = _vector(h5py, np, geo.line, "LINE")
        index = np.flatnonzero(line_ids == float(line))
        if index.size == 0 or index.size > MAX_SECTION_SOUNDINGS:
            raise NotPosterior("no such line, or too long")
        x = _vector(h5py, np, geo.xy, "UTMX")[index]
        y = _vector(h5py, np, geo.xy, "UTMY")[index]
        step = np.nan_to_num(np.hypot(np.diff(x), np.diff(y)), nan=0.0)
        distance = np.concatenate([[0.0], np.cumsum(step)])
        elevation = (
            _vector(h5py, np, geo.elevation, "ELEVATION")[index]
            if geo.elevation is not None
            else np.full(index.size, np.nan)
        )
        runs = np.split(index, np.flatnonzero(np.diff(index) != 1) + 1)
        with h5py.File(str(path), "r") as f:
            ds = _dataset(h5py, f, f"M{model}", stat)
            if ds is None:
                raise NotPosterior("array missing")
            values = np.concatenate(
                [
                    np.asarray(
                        ds[r[0] : r[-1] + 1, :] if cls is None else ds[r[0] : r[-1] + 1, cls, :],
                        dtype=np.float64,
                    )
                    for r in runs
                ]
            )
        values = np.where(np.isfinite(values), values, np.nan)
        z = _prior_depth(h5py, np, prior, model, layers)[1]
        if stat == "Mode":
            colours = _categorical(_class_table(np, prior, model, n_classes, values))
        else:
            colours = _colours(
                np,
                scalar=None,
                stat=stat,
                model=model,
                values=values,
                prior=prior,
                scheme="profile",
            )
        name = stat if table is None or cls is None else f"P({table.names[cls]})"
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
            **_meta_fields(np, colours, f"M{model} {name}, line {line}"),
            **_prior_fields(info, find_prior, prior),
        )
        return ArrayResult(body.tobytes(), meta)

    return _run(path, work)


def _read_rows(h5py: Any, np: Any, path: Path, key: str, index: Any, cls: int | None) -> Any:
    """Rows `index` (sorted, unique) of `M<k>/<stat>` read by contiguous runs, as float64 with NaN for non-finite."""
    if index.size == 0:
        return None
    runs = np.split(index, np.flatnonzero(np.diff(index) != 1) + 1)
    with h5py.File(str(path), "r") as f:
        ds = _dataset(h5py, f, *key.split("/"))
        if ds is None:
            raise NotPosterior("array missing")
        values = np.concatenate(
            [
                np.asarray(
                    ds[r[0] : r[-1] + 1, :] if cls is None else ds[r[0] : r[-1] + 1, cls, :],
                    dtype=np.float64,
                )
                for r in runs
            ]
        )
    return np.where(np.isfinite(values), values, np.nan)


def _along_polyline(np: Any, x: Any, y: Any, polyline: Any, buffer: float) -> tuple[Any, Any, Any]:
    """`(indices, offset, distance)` of the soundings within `buffer` of the polyline, unsorted (file order).

    The selection and the offsets are the library's `find_points_along_line_segments(X, Y, Xl, Yl,
    tolerance=buffer)` (under the module lock). It is given only the soundings inside the polyline's bounding box
    grown by the buffer (plus a margin): a sounding outside it is farther than `buffer` from every segment, so the
    selection is the same as on all soundings, at a fraction of the cost on a large file. Soundings with a
    non-finite coordinate are never selected (the library's distance is NaN for them, too).

    `distance` (chainage) is computed here because the library returns none: the cumulative length of the
    segments before the sounding's closest segment (the library's `segment_ids`) plus `t` times that segment's
    length, with `t` the clamped projection parameter the library uses for its distance.
    """
    xl, yl = polyline[:, 0], polyline[:, 1]
    margin = buffer * 1e-6 + 1e-3
    low_x, high_x = xl.min() - buffer - margin, xl.max() + buffer + margin
    low_y, high_y = yl.min() - buffer - margin, yl.max() + buffer + margin
    with np.errstate(invalid="ignore"):
        near = np.flatnonzero(
            np.isfinite(x)
            & np.isfinite(y)
            & (x >= low_x)
            & (x <= high_x)
            & (y >= low_y)
            & (y <= high_y)
        )
    if near.size == 0:
        empty = np.zeros(0)
        return np.zeros(0, dtype=np.int64), empty, empty

    def call() -> tuple[Any, Any, Any]:
        plot = importlib.import_module("integrate.integrate_plot")
        return plot.find_points_along_line_segments(
            x[near], y[near], xl, yl, tolerance=float(buffer)
        )

    picked, offset, segment = _library(call)
    picked = np.asarray(picked, dtype=np.int64)
    offset = np.asarray(offset, dtype=np.float64)
    segment = np.asarray(segment, dtype=np.int64)
    index = near[picked]
    dx, dy = np.diff(xl), np.diff(yl)
    length = np.hypot(dx, dy)
    start = np.concatenate([[0.0], np.cumsum(length)[:-1]])
    square = dx * dx + dy * dy
    sx, sy = dx[segment], dy[segment]
    with np.errstate(invalid="ignore", divide="ignore"):
        t = ((x[index] - xl[segment]) * sx + (y[index] - yl[segment]) * sy) / square[segment]
    t = np.where(
        square[segment] < 1e-12, 0.0, np.clip(t, 0.0, 1.0)
    )  # degenerate segment: its start
    distance = start[segment] + t * length[segment]
    return index, offset, distance


def explore_profile(
    path: Path,
    find_prior: FindPrior,
    *,
    model: int,
    stat: str,
    polyline: list[tuple[float, float]],
    buffer: float,
    class_id: int | None = None,
) -> ArrayResult:
    """`[n, 7 + L]` float32: distance, x, y, elevation, sounding index, offset, line id, then the L layer values of
    the soundings within `buffer` m of a drawn polyline, sorted by distance along it (ties by sounding index). `x`
    and `y` are relative to the meta's `origin` (the first vertex rounded to whole metres); `line_id` is NaN when
    the file has no LINE.

    The counterpart of the library's `plot_profile(f_post_h5, ii=find_points_along_line_segments(X, Y, Xl, Yl,
    tolerance=buffer)[0], xaxis='x')`; see `_along_polyline` for the selection and the chainage. No sounding in the
    buffer gives shape `[0, 7 + L]` (not an error). Same statistics and `class_id` rules as `explore_section`.
    """

    def work(h5py: Any, np: Any) -> ArrayResult:
        info = _info(h5py, path)
        geo = _geometry(h5py, path, info, find_prior)
        if geo.xy is None:
            raise NotPosterior("no geometry")
        stats, layers, n_classes, _ = _kind_of(info, model)
        if (
            stat not in stats
            or layers > MAX_SECTION_LAYERS
            or (stat == "P") != (class_id is not None)
        ):
            raise NotPosterior("no such statistic")
        line = np.asarray(polyline, dtype=np.float64).reshape(-1, 2)
        if (
            not 2 <= line.shape[0] <= MAX_PROFILE_VERTICES
            or not np.isfinite(line).all()
            or not (math.isfinite(buffer) and buffer > 0)
        ):
            raise NotPosterior("no usable polyline")
        prior = _usable_prior(h5py, info, find_prior)
        table = _class_table(np, prior, model, n_classes) if stat == "P" else None
        cls = None if table is None else _class_index(table, class_id)
        x = _vector(h5py, np, geo.xy, "UTMX")
        y = _vector(h5py, np, geo.xy, "UTMY")
        index, offset, distance = _along_polyline(np, x, y, line, buffer)
        if index.size > MAX_SECTION_SOUNDINGS:
            raise NotPosterior("too many soundings")
        order = np.argsort(index, kind="stable")  # the library returns file order; be sure of it
        index, offset, distance = index[order], offset[order], distance[order]
        elevation = (
            _vector(h5py, np, geo.elevation, "ELEVATION")[index]
            if geo.elevation is not None
            else np.full(index.size, np.nan)
        )
        values = _read_rows(h5py, np, path, f"M{model}/{stat}", index, cls)
        if values is None:
            values = np.zeros((0, layers))
        z = _prior_depth(h5py, np, prior, model, layers)[1]
        if stat == "Mode":
            colours = _categorical(_class_table(np, prior, model, n_classes, values))
        else:
            colours = _colours(
                np,
                scalar=None,
                stat=stat,
                model=model,
                values=values,
                prior=prior,
                scheme="profile",
            )
        name = stat if table is None or cls is None else f"P({table.names[cls]})"
        line_ids = (
            _vector(h5py, np, geo.line, "LINE")[index]
            if geo.line is not None
            else np.full(index.size, np.nan)
        )
        origin = [float(round(line[0, 0])), float(round(line[0, 1]))]
        sort = np.lexsort((index, distance))  # by distance, ties by sounding index
        body = np.empty((index.size, 7 + layers), dtype="<f4")
        body[:, 0], body[:, 1], body[:, 2], body[:, 3], body[:, 4], body[:, 5], body[:, 6] = (
            distance[sort],
            x[index][sort] - origin[0],  # in float64 before the cast: no loss at large UTM values
            y[index][sort] - origin[1],
            _finite32(np, elevation[sort]),
            index[sort],
            offset[sort],
            _finite32(np, line_ids[sort]),
        )
        body[:, 7:] = values[sort]
        length = float(np.hypot(np.diff(line[:, 0]), np.diff(line[:, 1])).sum())
        meta = ProfileMeta(
            shape=list(body.shape),
            columns=COLUMNS_PROFILE,
            n_layers=layers,
            z=z,
            z_source="prior" if z is not None else "none",
            buffer=float(buffer),
            polyline_length=length,
            n_vertices=int(line.shape[0]),
            origin=origin,
            **_prior_fields(info, find_prior, prior),
            **_meta_fields(
                np,
                colours,
                f"M{model} {name}, profile of {line.shape[0]} vertices, buffer {buffer:g} m",
            ),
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


def _scalar_in(h5py: Any, np: Any, path: Path | None, name: str, index: int) -> float | None:
    """`_scalar_at` in the file at `path` (a `_Geometry` file); `None` without a file."""
    if path is None:
        return None
    with h5py.File(str(path), "r") as f:
        return _scalar_at(h5py, np, f, name, index)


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
    `Cd[index]` (3-D) or of the shared `Cd` (2-D, as the sampler uses it; the library figure's `sqrt(Cd)[index, :]`
    is wrong, inventory R-U13); no noise = no band. Row reads only."""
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
            if cd is not None and _numeric(cd) and cd.shape:
                if (
                    len(cd.shape) == 3
                    and cd.shape[0] > index
                    and cd.shape[1] == cd.shape[2] == d_obs.size
                ):
                    d_std = _finite32(np, np.sqrt(np.diag(np.asarray(cd[index], dtype=np.float64))))
                elif len(cd.shape) == 2 and cd.shape[0] == cd.shape[1] == d_obs.size:
                    d_std = _finite32(np, np.sqrt(np.diag(np.asarray(cd[()], dtype=np.float64))))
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


def prior_sample_seed(key: str, size: int, mtime_ns: int, index: int, nr_prior: int) -> int:
    """The seed of the random prior sample: the first 6 bytes (a JSON-safe integer) of the SHA-256 of
    `"{key}\\0{size}\\0{mtime_ns}\\0{index}\\0{nr_prior}"` (project-relative POST path, size and `st_mtime_ns` of
    the PRIOR file, sounding index, REQUESTED `nr_prior`), so the same request draws the same sample."""
    text = f"{key}\0{size}\0{mtime_ns}\0{index}\0{nr_prior}"
    return int.from_bytes(hashlib.sha256(text.encode()).digest()[:6], "big")


def prior_sample_indices(np: Any, seed: int, n_prior: int, count: int) -> Any:
    """`count` distinct rows of `range(n_prior)` in draw order: `default_rng(seed).choice(n_prior, count,
    replace=False)` (the library draws `np.random.randint(0, N, nr)`: unseeded and with replacement)."""
    return np.random.default_rng(seed).choice(n_prior, size=count, replace=False)


def _prior_sample(
    h5py: Any,
    np: Any,
    prior: Path,
    gates: int | None,
    *,
    key: str,
    index: int,
    nr_prior: int,
    budget: int,
    data_key: str = "D1",
) -> tuple[Any, int] | None:
    """`(rows [k, G] float32, seed)` of random PRIOR `/{data_key}` realizations, or None (missing, wrong width, none
    wanted). `k <= nr_prior`, the prior size and `budget // G` (float32 elements left of the body size cap)."""
    if nr_prior <= 0:
        return None
    stat = prior.stat()
    with h5py.File(str(prior), "r") as fp:
        ds = _dataset(h5py, fp, data_key)
        if ds is None or not _numeric(ds) or len(ds.shape) != 2:
            return None
        n_prior, width = int(ds.shape[0]), int(ds.shape[1])
        if not 1 <= width <= MAX_SOUNDING_WIDTH or gates not in (None, width):
            return None
        count = min(nr_prior, MAX_PRIOR_SAMPLE, n_prior, budget // width)
        if count < 1:
            return None
        seed = prior_sample_seed(key, stat.st_size, stat.st_mtime_ns, index, nr_prior)
        draw = prior_sample_indices(np, seed, n_prior, count)
        return _rows(np, ds, draw), seed


def explore_sounding(
    path: Path,
    find_file: FindPrior,
    *,
    index: int,
    nr: int = 100,
    model: int = 1,
    nr_prior: int = 0,
    sample_key: str | None = None,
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

    `nr_prior > 0` adds the last block `d_prior [k, G]`: random PRIOR `/D1` rows, as the library draws its "d_prior"
    lines, but distinct and reproducible: seed `prior_sample_seed(sample_key, prior size, prior mtime_ns, index,
    nr_prior)` (`sample_key` = the project-relative POST path), rows `prior_sample_indices(seed, N_prior, k)`.
    `k` is clipped to the prior size and so that the body stays within `MAX_SOUNDING_ELEMENTS`.
    """

    def work(h5py: Any, np: Any) -> ArrayResult:
        info = _info(h5py, path)
        if not 0 <= index < info.n:
            raise NotPosterior("no such sounding")
        data_path = _usable_file(h5py, info.f5_data, find_file)
        prior = _usable_prior(h5py, info, find_file)  # depths and colours of the model
        rows = row_source(
            h5py, np, path, info, find_file, index
        )  # realizations (a merged file: its interval)
        d_obs = d_std = None
        noise_source, noise_model, label_parts = "none", None, []
        if data_path is not None:
            d_obs, d_std, noise_source, noise_model, label_parts = _read_data(
                h5py, np, data_path, index
            )
        stats, layers, n_classes, is_discrete = _kind_of(info, model)
        geo = _geometry(h5py, path, info, find_file)
        x = _scalar_in(h5py, np, geo.xy, "UTMX", index)
        y = _scalar_in(h5py, np, geo.xy, "UTMY", index)
        line = _scalar_in(h5py, np, geo.line, "LINE", index)
        elevation = _scalar_in(h5py, np, geo.elevation, "ELEVATION", index)
        with h5py.File(str(path), "r") as f:
            inverted = False if inverted_at(h5py, np, path, f, info.n, index) is False else None
            scalars = {
                name: _scalar_at(h5py, np, f, name, index) if name in info.scalars else None
                for name in ("EV", "CHI2", "T", "N_UNIQUE")
            }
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
            mode = entropy = post_p = None
            if is_discrete:  # Mode, Entropy: (N, layers); P: (N, classes, layers)
                mode, entropy = (
                    _row(h5py, np, f, (f"M{model}", name), index, layers) if name in stats else None
                    for name in ("Mode", "Entropy")
                )
                p_ds = _dataset(h5py, f, f"M{model}", "P") if "P" in stats else None
                if p_ds is not None:
                    post_p = _finite32(np, p_ds[index, :, :])
        first = accepted(h5py, np, rows.post, index, nr)

        # the prior side: predicted data and models of the accepted realizations
        d_pred = models = None
        n_prior_layers = None
        prior_ok = False
        with contextlib.ExitStack() as stack:
            if rows.prior is not None and first is not None and first.size:
                fp = stack.enter_context(h5py.File(str(rows.prior), "r"))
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

        sample = None
        if rows.prior is not None:  # a merged file: the prior of the sounding's interval
            used = sum(int(a.size) for a in (d_pred, models) if a is not None)
            sample = _prior_sample(
                h5py,
                np,
                rows.prior,
                int(d_obs.size) if d_obs is not None else None,
                key=sample_key if sample_key is not None else path.name,
                index=index,
                nr_prior=nr_prior,
                budget=max(0, MAX_SOUNDING_ELEMENTS - used),
            )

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
            if is_discrete:
                blocks.append(("post_mode", mode if mode is not None else nan_row))
                blocks.append(("post_entropy", entropy if entropy is not None else nan_row))
                if post_p is not None:
                    blocks.append(("post_p", post_p))
            else:
                blocks.append(("post_median", median if median is not None else nan_row))
                blocks.append(("post_std", std if std is not None else nan_row))
        if z is not None:
            blocks.append(("z", z))
        if log_mean is not None and log_std is not None:
            blocks.append(("post_logmean", log_mean))
            blocks.append(("post_logstd", log_std))
        if sample is not None:
            blocks.append(("d_prior", sample[0]))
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
        if is_discrete:
            table = _class_table(np, prior, model, n_classes, mode)
            colours, classes = _categorical(table), table.classes()
        else:
            shown = [a.ravel() for a in (models, median) if a is not None]
            # the section's rule (plot_profile_continuous), so the sounding beside it matches it
            colours = _colours(
                np,
                scalar=None,
                stat="Median",
                model=model,
                values=np.concatenate(shown) if shown else np.zeros(0, dtype=np.float32),
                prior=prior,
                scheme="profile",
            )
            classes = None
        colour_fields = _meta_fields(np, colours, "")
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
            **{k: v for k, v in colour_fields.items() if k not in ("label", "kind", "classes")},
            has_stats=(mode if is_discrete else median) is not None,
            has_std=std is not None,
            has_log_stats=log_mean is not None,
            # LogMean is the geometric mean in model units; LogStd is std(log10(m)): the base is of LogStd
            log_base="10" if log_mean is not None else "unknown",
            kind="categorical" if is_discrete else "continuous",
            classes=classes,
            noise_source=noise_source,  # type: ignore[arg-type]
            noise_model=noise_model,
            z_source="prior" if z is not None else "none",
            gates=None,  # the library plots against the data number 0..n_gates-1, it has no gate times here
            nr_returned=nr_returned,
            nr_prior_returned=int(sample[0].shape[0]) if sample is not None else 0,
            prior_sample_seed=sample[1] if sample is not None else None,
            prior_sample_source="random" if sample is not None else None,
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
            inverted=inverted,
            **_bin_fields(rows),
        )
        return ArrayResult(body, meta)

    return _run(path, work)


def _bin_fields(rows: RowSource) -> dict[str, Any]:
    """The `bin`, `n_bins`, `bin_edges` of a sounding meta (all None for an ordinary posterior)."""
    return {
        "bin": rows.bin,
        "n_bins": rows.n_bins,
        "bin_edges": list(rows.edges) if rows.edges is not None else None,
    }
