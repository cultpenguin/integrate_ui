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

    def arguments(self, data: dict[str, Any]) -> tuple[list[Any], dict[str, Any]]:
        """The positional and keyword arguments of the call, taken from `data` (KeyError when one is missing)."""
        args = [data[key] for _, key in self.positional]
        kwargs = {
            name: data[value.key] if isinstance(value, Data) else value
            for name, value in self.kwargs
        }
        return args, kwargs

    def run(self, module: Any, data: dict[str, Any]) -> Any:
        args, kwargs = self.arguments(data)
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


def text_query_call(model: str) -> LibraryCall:
    """`query_from_text`: the key is passed as data (`api_key`) and shown only as `<key>` (None: the environment's)."""
    return LibraryCall(
        "query_from_text",
        (("<text>", "text"), ("<PRIOR>", "prior")),
        (("model", model), ("api_key", Data("<key>", "api_key"))),
    )


def llm_test_call(model: str) -> LibraryCall:
    """`query_test_llm`: one tiny request to the provider of `model`; the key is passed as data (`api_key`) and shown
    only as `<key>` (None: the environment's). `verbose=0`: the library prints nothing (its printed error could hold
    the key)."""
    return LibraryCall(
        "query_test_llm",
        (),
        (("model", model), ("api_key", Data("<key>", "api_key")), ("verbose", 0)),
    )


def voronoi_key(params: Voronoi3dParams, stats: Iterable[str]) -> str | None:
    """The `key` of the first `post_to_voronoi_columns` of a voronoi3d job: the statistic itself, except for the
    probability of a class (`P`, which the library cannot take: a `(N, classes, layers)` array): `Mode`, else
    `Entropy`, the statistics of the discrete model with the same rows and layers (None: the model has neither)."""
    if params.class_id is None:
        return params.stat
    present = set(stats)
    return next((key for key in ("Mode", "Entropy") if key in present), None)


def probability_comment(params: Voronoi3dParams, index: int, name: str) -> str:
    """The last line of the `library_call` of a probability (`class_id`): the values are not a library result."""
    who = f"class_id {params.class_id}" + (f", {name}" if name else "")
    return (
        f"# values: /M{params.model}/P[:, {index}, iz] of POST.h5 ({who}), read by the app: "
        "post_to_voronoi_columns has no class option yet"
    )


def voronoi_call(
    params: Voronoi3dParams, n_soundings: int, subset: bool = False, key: str | None = None
) -> LibraryCall:
    """`post_to_voronoi_columns` on every `stride`-th of the `n_soundings` soundings, with the DATA and PRIOR files
    the server resolved (never the raw attribute path); `data` holds `post`, `ii`, `data` and `prior`. `subset`:
    the POST is of a subset run, and `ii` keeps only the selected soundings that were inverted (`inverted`, bool
    [N], `post_arrays.inverted_soundings`)."""
    step = f"[::{params.stride}]" if params.stride > 1 else ""
    ii = f"np.arange({n_soundings}){step}" + (f"[inverted{step}]" if subset else "")
    if key is None and params.class_id is not None:
        raise ValueError("the probability of a class needs the key of the library call")
    return _voronoi_columns(params, ii, params.stat if key is None else key)


def voronoi_uncertainty_call(params: Voronoi3dParams, key: str) -> LibraryCall:
    """The second `post_to_voronoi_columns` of a voronoi3d job with `uncertainty_stat`: the same model, cells and
    layers on the soundings of the first call's columns (`data["ii"]` = `columns["sounding"]`), with `key` (the
    named statistic, or what `auto` resolved to). A stand-in for a library option that returns several statistics
    in one call."""
    return _voronoi_columns(params, 'columns["sounding"]', key)


def resolve_uncertainty_stat(
    requested: str | None, is_discrete: bool, log: bool, stats: Iterable[str]
) -> str | None:
    """The uncertainty statistic of a voronoi3d job, or None (no second call, no uncertainty): a named one when
    `/M{im}` in the POST file has it (`stats`, the statistics the plan listed), else None (design view-3d §0: no
    block when the dataset is missing); `auto` from the first call's `is_discrete` and `log`: discrete and `Entropy`
    -> `Entropy`; else `log` and `LogStd` -> `LogStd`; else `Std` when present; else None."""
    present = set(stats)
    if requested != "auto":
        return requested if requested in present else None
    if is_discrete and "Entropy" in present:
        return "Entropy"
    if log and "LogStd" in present:
        return "LogStd"
    return "Std" if "Std" in present else None


def voronoi_calls(
    params: Voronoi3dParams,
    n_soundings: int,
    subset: bool = False,
    uncertainty: str | None = None,
    key: str | None = None,
) -> list[LibraryCall]:
    """The library calls of a voronoi3d job, in order: the columns, then, when `uncertainty` names a statistic,
    the second call with it (the caller knows which: before the run a named statistic the file has, after it the
    statistic the result was sent with; None: the first call only, e.g. `auto` not resolved yet, resolved to
    nothing, or a second call the library refused). `key`: the first call's, for the probability of a class
    (`voronoi_key`)."""
    calls = [voronoi_call(params, n_soundings, subset, key)]
    if uncertainty is not None:
        calls.append(voronoi_uncertainty_call(params, uncertainty))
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
