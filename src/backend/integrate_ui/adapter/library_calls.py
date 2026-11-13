"""THE library calls of the jobs, in one place: the worker executes them and the status/record show them.

`LibraryCall` names a function of the library (`ig.<function>`), its data arguments by display name (`X`, `Y`, `P`,
`pct`, ...) and its keyword arguments (literals, or `Data` for a keyword argument that is data, shown by name). `text()` is the constant call text (no path); the worker calls
`call.run(module, data)` with the very same object, so what is shown is what ran (tests compare the recorded
arguments of a run with `text()`). No heavy imports here.
"""

import json
from collections.abc import Iterable
from dataclasses import dataclass
from typing import Any

from integrate_ui.jobs.models import QueryMetric, QuerySpec, RegionParams, Voronoi3dParams

# a lasso volume needs the cell areas of the library's Voronoi scaffold: `find_coherent_area` on a flat P that no
# `p_min` reaches grows only the seed, and returns the scaffold (`cell_area`, `good`) of all soundings
SCAFFOLD_P_MIN = 2.0
AREA_ARGUMENT = "{'mask': mask, 'cell_area': cell_area}"


@dataclass(frozen=True)
class Data:
    """A keyword argument whose value is data: shown as `shown`, passed as `data[key]` by `run`."""

    shown: str
    key: str


@dataclass(frozen=True)
class LibraryCall:
    function: str  # exported by the library as `ig.<function>` (the module given to `run` holds it)
    positional: tuple[
        tuple[str, str], ...
    ]  # (shown text, key of the value in the data given to `run`)
    kwargs: tuple[tuple[str, Any], ...]

    def text(self) -> str:
        parts = [shown for shown, _ in self.positional]
        parts += [
            f"{name}={value.shown if isinstance(value, Data) else json.dumps(value)}"
            for name, value in self.kwargs
        ]
        return f"ig.{self.function}({', '.join(parts)})"

    def run(self, module: Any, data: dict[str, Any]) -> Any:
        args = [data[key] for _, key in self.positional]
        kwargs = {
            name: data[value.key] if isinstance(value, Data) else value
            for name, value in self.kwargs
        }
        return getattr(module, self.function)(*args, **kwargs)


def query_call(spec: QuerySpec) -> LibraryCall:
    return LibraryCall("query", (("<POST>", "post"),), (("query_dict", spec.library_query()),))


def region_call(params: RegionParams) -> LibraryCall:
    kwargs: list[tuple[str, Any]] = [("p_min", params.p_min)]
    if params.seed_index is not None:
        kwargs.append(("seed_index", params.seed_index))
    if params.max_area_m2 is not None:
        kwargs.append(("max_area_m2", params.max_area_m2))
    return LibraryCall("find_coherent_area", (("X", "X"), ("Y", "Y"), ("P", "P")), tuple(kwargs))


def scaffold_call() -> LibraryCall:
    return LibraryCall(
        "find_coherent_area",
        (("X", "X"), ("Y", "Y"), ("ones(N)", "ones")),
        (("p_min", SCAFFOLD_P_MIN),),
    )


def metric_call(metric: QueryMetric, percentiles: list[float]) -> LibraryCall:
    query = {"metric": metric.library_dict(), "percentiles": percentiles}
    return LibraryCall("query", (("<POST>", "post"),), (("query_dict", query),))


def volumes_call() -> LibraryCall:
    return LibraryCall("region_volumes", (("pct", "pct"), (AREA_ARGUMENT, "area")), ())


def voronoi_call(params: Voronoi3dParams, n_soundings: int, subset: bool = False) -> LibraryCall:
    """`post_to_voronoi_columns` on every `stride`-th of the `n_soundings` soundings, with the DATA and PRIOR files
    the server resolved (never the raw attribute path); `data` holds `post`, `ii`, `data` and `prior`. `subset`:
    the POST is of a subset run, and `ii` keeps only the selected soundings that were inverted (`inverted`, bool
    [N], `post_arrays.inverted_soundings`)."""
    step = f"[::{params.stride}]" if params.stride > 1 else ""
    ii = f"np.arange({n_soundings}){step}" + (f"[inverted{step}]" if subset else "")
    return _voronoi_columns(params, ii, params.stat)


def voronoi_uncertainty_call(params: Voronoi3dParams, key: str) -> LibraryCall:
    """The second `post_to_voronoi_columns` of a voronoi3d job with `uncertainty_stat`: the same model, cells and
    layers on the soundings of the first call's columns (`data["ii"]` = `columns["sounding"]`), with `key` (the
    named statistic, or what `auto` resolved to). A stand-in for a library option that returns several statistics
    in one call."""
    return _voronoi_columns(params, 'columns["sounding"]', key)


def resolve_uncertainty_stat(
    requested: str | None, is_discrete: bool, log: bool, stats: Iterable[str]
) -> str | None:
    """The uncertainty statistic of a voronoi3d job: a named one as is; `auto` from the first call's
    `is_discrete` and `log` and the statistics of `/M{im}` in the POST file (`stats`): discrete and `Entropy` ->
    `Entropy`; else `log` and `LogStd` -> `LogStd`; else `Std` when present; else None (no uncertainty)."""
    if requested != "auto":
        return requested
    present = set(stats)
    if is_discrete and "Entropy" in present:
        return "Entropy"
    if log and "LogStd" in present:
        return "LogStd"
    return "Std" if "Std" in present else None


def voronoi_calls(
    params: Voronoi3dParams, n_soundings: int, subset: bool = False, resolved: str | None = None
) -> list[LibraryCall]:
    """The library calls of a voronoi3d job, in order: the columns, then the uncertainty (a named
    `uncertainty_stat`, or `resolved`: what `auto` resolved to once the job ran; `auto` before that, or resolved to
    nothing, shows the first call only)."""
    calls = [voronoi_call(params, n_soundings, subset)]
    key = resolved if params.uncertainty_stat == "auto" else params.uncertainty_stat
    if key is not None:
        calls.append(voronoi_uncertainty_call(params, key))
    return calls


def _voronoi_columns(params: Voronoi3dParams, ii: str, key: str) -> LibraryCall:
    kwargs: list[tuple[str, Any]] = [
        ("ii", Data(ii, "ii")),
        ("im", params.model),
        ("key", key),
        ("r_max", params.r_max),
        ("iz_step", params.iz_step),
    ]
    if params.z_max is not None:
        kwargs.append(("z_max", params.z_max))
    kwargs += [("f_data_h5", Data("<DATA>", "data")), ("f_prior_h5", Data("<PRIOR>", "prior"))]
    return LibraryCall("post_to_voronoi_columns", (("<POST>", "post"),), tuple(kwargs))


def voronoi_grid_call() -> LibraryCall:
    """The .vtu export: the library's grid of the stored columns (`data` holds `columns`)."""
    return LibraryCall("voronoi_columns_to_grid", (("columns", "columns"),), ())
