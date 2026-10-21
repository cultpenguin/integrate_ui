"""THE library calls of the jobs, in one place: the worker executes them and the status/record show them.

`LibraryCall` names a function of the library (`ig.<function>`), its data arguments by display name (`X`, `Y`, `P`,
`pct`, ...) and its keyword arguments (literals). `text()` is the constant call text (no path); the worker calls
`call.run(module, data)` with the very same object, so what is shown is what ran (tests compare the recorded
arguments of a run with `text()`). No heavy imports here.
"""

import json
from dataclasses import dataclass
from typing import Any

from integrate_ui.jobs.models import QueryMetric, QuerySpec, RegionParams

# a lasso volume needs the cell areas of the library's Voronoi scaffold: `find_coherent_area` on a flat P that no
# `p_min` reaches grows only the seed, and returns the scaffold (`cell_area`, `good`) of all soundings
SCAFFOLD_P_MIN = 2.0
AREA_ARGUMENT = "{'mask': mask, 'cell_area': cell_area}"


@dataclass(frozen=True)
class LibraryCall:
    function: str  # in `integrate.integrate_query`, also exported as `ig.<function>`
    positional: tuple[
        tuple[str, str], ...
    ]  # (shown text, key of the value in the data given to `run`)
    kwargs: tuple[tuple[str, Any], ...]

    def text(self) -> str:
        parts = [shown for shown, _ in self.positional]
        parts += [f"{name}={json.dumps(value)}" for name, value in self.kwargs]
        return f"ig.{self.function}({', '.join(parts)})"

    def run(self, module: Any, data: dict[str, Any]) -> Any:
        args = [data[key] for _, key in self.positional]
        return getattr(module, self.function)(*args, **dict(self.kwargs))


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
