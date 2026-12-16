"""Worker process: ONE job of the library on a POST file (`integrate_query`, AGENT.md rules 1, 9).

Run as `python -m integrate_ui.adapter.query_worker <private dir>` by `jobs/registry.py`, with `<private dir>/work`
as the working directory and a scrubbed environment. Kinds (`<private dir>/spec.json` = `{"request": <job request>,
"post": "<absolute POST file>", "links": [[name, target], ...]}`, validated again here with the route's models):

- `query`: `ig.query(post, {"constraints": ...})` -> `P.npy`; `meta.json` = `n, mean, n_above_half, min, max,
  histogram`. The library loops over the soundings with its own `tqdm` (`integrate_query.tqdm`): that name is replaced
  by a pass-through iterator that writes `progress.json` (`{"done", "total"}`, atomically, at most 5 times a second).
- `region`: `ig.find_coherent_area(X, Y, P, p_min, ...)` on `parent_P.npy` (the finished query job's P) and the
  POST's `UTMX`/`UTMY` (of a POST file without them: those of the DATA file the parent resolved, `spec.json`
  `geometry`, absolute; the same for `volume`) -> `mask.npy` (uint8, file indices), `cell_area.npy` (float64) and the polygon in `meta.json`
  (Douglas-Peucker simplified until it has at most `MAX_VERTICES` vertices).
- `volume`: `ig.query(post, {"metric", "percentiles"})`, the mask and `cell_area` of a region job (`mask.npy`,
  `cell_area.npy`; the cell areas of a lasso come from a region job when there is one, else from
  `ig.find_coherent_area` on a flat P, `library_calls.SCAFFOLD_P_MIN`), `ig.region_volumes(pct, area)` -> `meta.json`.
- `voronoi3d`: `ig.post_to_voronoi_columns(post, ii=np.arange(N)[::stride], ..., f_data_h5=<DATA>,
  f_prior_h5=<PRIOR>)` with the DATA and PRIOR files the parent resolved (`spec.json` `files`: `data`, `prior`,
  absolute) and `N` = `spec.json` `n_soundings` -> `voronoi3d_columns.npz` (the columns unchanged,
  `results_io.write_voronoi_columns`), `voronoi3d.bin` (the wire body, `results_io.pack_voronoi`) and `meta.json`
  `{"result": <Voronoi3dResult fields>, "meta": <Voronoi3dMeta>}`. No progress steps (the job is indeterminate).
  With `uncertainty_stat`, a second `ig.post_to_voronoi_columns(post, ii=columns["sounding"], ...,
  key=<uncertainty_stat>)` (same model, cells, layers and files) whose values `results_io.align_uncertainty` puts on
  the rows of the first (by sounding; NaN where it left a column out; ValueError when its `iz` differ): the 7th block
  `uncertainty`. `auto` is resolved from the first call's `is_discrete` and `log` and the model's statistics the
  parent listed (`spec.json` `stats`; `library_calls.resolve_uncertainty_stat`); resolved to none, or a named
  statistic not among them, there is no second call. The second call never fails the job: a `ValueError` or
  `KeyError` the library raises there (e.g. `/M1/Std is NaN for all selected soundings`) leaves the result of the
  first call alone (no block, no uncertainty fields, one call in `library_call`) with `uncertainty_note` in the
  result (`library.library_error_detail`, at most `MAX_UNCERTAINTY_NOTE` characters); any other exception of it
  fails the job as a first call's would. The stored columns stay those of the first call (the `.vtu` has no
  uncertainty).
- `percentile`: `ig.query(post, {"metric", "percentiles"})` -> `values.npy` (float64 `[N, n_percentiles]`, written
  atomically like `P.npy`) and `meta.json` = `n, percentiles, quantity, unit, label` (what the metric measures, from
  the parent's plan: `spec.json` `metric`), `stats` (min, max, mean, median per percentile), `clim` (the shared colour
  limits of the maps) and `n_not_inverted`. Progress as `query`.
- `llm_test`: `ig.query_test_llm(model=..., api_key=<key>, verbose=0)` (no file) -> `meta.json` = `ok, model, error`
  (the library's `str(e)`, which it does not redact: the key is replaced by `<key>` here, made safe as
  `error_detail`). LiteLLM missing (the library raises ImportError) is a done test with `ok` false and the constant
  `LITELLM_MISSING`, not a failed job. The library's `litellm.completion` has no timeout: cancel kills the worker.
- `voronoi3d_vtu`: `ig.voronoi_columns_to_grid(columns)` of the parent's `voronoi3d_columns.npz` (linked or copied
  into this directory by the parent) saved as `voronoi3d.vtu`, with the provenance as field data
  `integrate_ui_provenance` (one JSON string: app and library versions, the library calls, UTC time; never a
  path); `meta.json` = `n_cells, n_points, file_bytes`. No progress steps.
- `demo_download`: `ig.get_case_data(case=..., filelist=['UI/<name>'], showInfo=-1)` once per missing file of the case,
  run in `<target>/.integrate-ui-download/` (`spec.json` `target`: the absolute folder the server checked), each file
  checked and moved into the folder (`demo_data.run_download`) -> `meta.json` = `files` (role, name, bytes,
  skipped). `progress.json` counts files and carries a `label`. A file the library could not get, or one that is
  not the expected HDF5 file, fails the job with the reason (which file, why) as `error_detail`.

Soundings not inverted in the run of the POST (ADR-0015): when the parent wrote `inverted.npy` (bool [N], from
`post_arrays.inverted_soundings` at plan time) the jobs leave the others out: `query` sets their P to NaN and its
summary covers the inverted soundings only (`n_not_inverted`), `percentile` likewise (NaN rows); `region` passes that NaN P (the library never adds
a NaN sounding) and checks the mask; `volume` drops them from the mask (`n_not_inverted`: those of the requested
region); `voronoi3d` passes only inverted soundings in `ii` (`n_not_inverted`: those the stride selected).

The library opens the PRIOR named in the POST attribute `f5_prior` relative to the working directory: the parent has
found it with the explore resolver (a regular file inside the project, with or without `.h5`) and lists it in
`links`, which this process lays as symlinks at the name the attribute has. Nothing is written outside the private
directory, and no path is ever printed.

Exit status: 0 done, 2 library or input error, 3 out of memory, 4 the seed is not usable (the parent shows constant
texts, never this output). An exception raised BY A LIBRARY CALL (`_call`) also writes `error.json` =
`{"detail": "<type>: <message>"}` (`library.library_error_detail`: one line, paths redacted, no traceback, at most
500 characters), which the parent shows as `error_detail`; errors of this module's own checks do not.
`integrate` and numpy are imported lazily in `main`.
"""

import json
import os
import sys
import time
from collections.abc import Iterable, Iterator
from pathlib import Path
from typing import Any

from pydantic import TypeAdapter

from integrate_ui.adapter.library import library_error_detail, redact_paths_lines
from integrate_ui.adapter.library_calls import (
    LibraryCall,
    llm_test_call,
    metric_call,
    probability_comment,
    query_call,
    region_call,
    resolve_uncertainty_stat,
    scaffold_call,
    text_query_call,
    volumes_call,
    voronoi_call,
    voronoi_grid_call,
    voronoi_key,
    voronoi_uncertainty_call,
)
from integrate_ui.adapter.post_arrays import PROBABILITY_COLOUR_SOURCE, class_probability
from integrate_ui.jobs.models import (
    HISTOGRAM_BINS,
    MAX_ANSWER_JSON,
    MAX_SYSTEM_PROMPT,
    MAX_UNCERTAINTY_NOTE,
    DemoDownloadJobRequest,
    JobRequest,
    LlmTestJobRequest,
    PercentileJobRequest,
    QueryJobRequest,
    QueryMetric,
    QuerySpec,
    RegionJobRequest,
    TextQueryJobRequest,
    VolumeJobRequest,
    Voronoi3dJobRequest,
    Voronoi3dVtuJobRequest,
)

SPEC = "spec.json"
PROGRESS = "progress.json"
RESULT = "P.npy"
VALUES = "values.npy"
PARENT_P = "parent_P.npy"
MASK = "mask.npy"
CELL_AREA = "cell_area.npy"
META = "meta.json"
VORONOI_COLUMNS = "voronoi3d_columns.npz"
VORONOI_BODY = "voronoi3d.bin"
VORONOI_VTU = "voronoi3d.vtu"
INVERTED = "inverted.npy"
ERROR = "error.json"
WORK = "work"
EXIT_OK, EXIT_ERROR, EXIT_MEMORY, EXIT_SEED = 0, 2, 3, 4
PROGRESS_INTERVAL = 0.2  # seconds between progress writes
MAX_VERTICES = 5000  # of a region polygon
SIMPLIFY_STEPS = (0.05, 0.1, 0.2, 0.4, 0.8, 1.6, 3.2, 6.4, 12.8)  # x the side of a median cell


class SeedNotUsable(Exception):
    pass


class LibraryFailed(Exception):
    """A library call raised: `detail` is its exception's type and message (made safe by `main`); `failure`: what a
    `text_query` failure was (`TextQueryFailure` fields), written to `error.json` with it."""

    def __init__(self, detail: str, failure: dict[str, Any] | None = None) -> None:
        super().__init__(detail)
        self.detail = detail
        self.failure = failure


def _call(call: LibraryCall, module: Any, data: dict[str, Any]) -> Any:
    """`call.run(module, data)`; whatever the library raises becomes `LibraryFailed` (a MemoryError stays one)."""
    try:
        return call.run(module, data)
    except MemoryError:
        raise
    except Exception as exc:
        raise LibraryFailed(f"{type(exc).__name__}: {exc}") from exc


def _refusable_call(call: LibraryCall, module: Any, data: dict[str, Any]) -> tuple[Any, str | None]:
    """`_call` for a call the job can do without: `(result, None)`, or `(None, note)` when the library raised a
    ValueError or KeyError (`note`: its type and message, made safe and short); any other exception as `_call`.
    The arguments are taken from `data` before the call, so a KeyError of this module is never taken for one of
    the library."""
    args, kwargs = call.arguments(data)
    function = getattr(module, call.function)
    try:
        return function(*args, **kwargs), None
    except MemoryError:
        raise
    except (ValueError, KeyError) as exc:
        return None, library_error_detail(f"{type(exc).__name__}: {exc}", MAX_UNCERTAINTY_NOTE)
    except Exception as exc:
        raise LibraryFailed(f"{type(exc).__name__}: {exc}") from exc


REPLACE_TRIES = 50  # x 10 ms


def _write_json(path: Path, value: object) -> None:
    """Atomically (a temp file, then `os.replace`). Windows refuses to replace a file another process has open (the
    server reading `progress.json`): the replace is tried again for up to half a second."""
    temp = path.with_name(path.name + ".tmp")
    temp.write_text(json.dumps(value))
    for attempt in range(REPLACE_TRIES):
        try:
            os.replace(temp, path)
            return
        except PermissionError:
            if attempt == REPLACE_TRIES - 1:
                raise
            time.sleep(0.01)


def _write_progress(directory: Path, done: int, total: int) -> None:
    """Progress is for the user only: a write that cannot get through is skipped, never a failed job."""
    try:
        _write_json(directory / PROGRESS, {"done": done, "total": total})
    except OSError:
        pass


def _progress_hook(directory: Path) -> Any:
    """A stand-in for `tqdm`: iterates like it, writes the progress file while doing so."""

    class Progress:
        def __init__(self, iterable: Iterable[Any], *args: Any, **kwargs: Any) -> None:
            self._items = iterable
            self._total = int(kwargs.get("total") or len(iterable))  # type: ignore[arg-type]

        def __iter__(self) -> Iterator[Any]:
            done, last = 0, 0.0
            _write_progress(directory, 0, self._total)
            for item in self._items:
                yield item
                done += 1
                now = time.monotonic()
                if now - last >= PROGRESS_INTERVAL:
                    _write_progress(directory, done, self._total)
                    last = now
            _write_progress(directory, done, self._total)

    return Progress


def _lay_links(links: list[list[str]]) -> None:
    """Symlinks in the working directory, at the names the POST attribute gives (relative, no `..`)."""
    here = Path.cwd().resolve()
    for name, target in links:
        parts = Path(name).parts
        if not name or "\x00" in name or Path(name).is_absolute() or ".." in parts:
            raise ValueError("bad link name")
        if not Path(target).is_absolute() or not Path(target).is_file():
            raise ValueError("bad link target")
        link = here.joinpath(*parts)
        link.parent.mkdir(parents=True, exist_ok=True)
        os.symlink(target, link)


def _coordinates(post: str, geometry: str | None) -> tuple[Any, Any]:
    """`UTMX`, `UTMY` of the POST file, or of `geometry`, the file the parent resolved for a POST without them
    (`spec.json` `geometry`: the DATA file named by `f5_data`, absolute)."""
    import h5py

    source = post if geometry is None else _absolute_file(geometry)
    with h5py.File(source, "r") as f:
        return f["UTMX"][:].ravel().astype(float), f["UTMY"][:].ravel().astype(float)


def _inverted(directory: Path, np: Any, n: int) -> Any:
    """The parent's inverted mask (bool [n]) or None (every sounding was inverted)."""
    if not (directory / INVERTED).is_file():
        return None
    inverted = np.load(directory / INVERTED, allow_pickle=False)
    if inverted.dtype != bool or inverted.shape != (n,) or not inverted.any():
        raise ValueError("the inverted soundings do not match the posterior")
    return inverted


# what `integrate_query` understands when it does not say so (no `THICKNESS_MODES` / `COMPARISONS`, up to 1.0.3)
OLD_THICKNESS_MODES = ("cumulative", "first_occurrence")
OLD_COMPARISONS = ("<", ">")


def _require_supported(request: Any, module: Any) -> None:
    """Refuse a query that the installed library would misread. Versions without `THICKNESS_MODES` raise nothing:
    they run `from_surface` as `first_occurrence`, and a value comparison `<=` as `>`."""
    query, metric = getattr(request, "query", None), getattr(request, "metric", None)
    selections = [*(query.constraints if query is not None else []), metric]
    modes = getattr(module, "THICKNESS_MODES", OLD_THICKNESS_MODES)
    comparisons = getattr(module, "COMPARISONS", OLD_COMPARISONS)
    for s in selections:
        if s is None:
            continue
        for name, value, known in (
            ("thickness_mode", s.thickness_mode, modes),
            ("value_comparison", s.value_comparison, comparisons),
        ):
            if value is not None and value not in known:
                raise LibraryFailed(
                    f"the installed integrate_module does not support {name} '{value}': "
                    "upgrade integrate_module"
                )


def _query_probability(
    directory: Path, request: QueryJobRequest, post: str, np: Any, module: Any
) -> None:
    P, _ = _call(query_call(request.query), module, {"post": post})
    if P is None:
        raise ValueError("the library returned no result")
    P = np.asarray(P, dtype=np.float64)
    if P.ndim != 1 or P.size == 0 or not np.all(np.isfinite(P)):
        raise ValueError("the library returned an unexpected result")
    inverted = _inverted(directory, np, P.size)
    if inverted is not None:  # their P comes from random prior rows: not a posterior probability
        P[~inverted] = np.nan
    np.save(directory / "P.tmp.npy", P)
    os.replace(directory / "P.tmp.npy", directory / RESULT)
    present = P[np.isfinite(P)]
    counts, _ = np.histogram(present, bins=HISTOGRAM_BINS, range=(0.0, 1.0))
    _write_json(
        directory / META,
        {
            "n": int(P.size),
            "mean": float(present.mean()),
            "n_above_half": int((present > 0.5).sum()),
            "min": float(present.min()),
            "max": float(present.max()),
            "histogram": [int(c) for c in counts],
            "n_not_inverted": int(P.size - present.size),
        },
    )


def _stat(values: Any, np: Any, reduce: str) -> float | None:
    finite = values[np.isfinite(values)]
    return float(getattr(np, reduce)(finite)) if finite.size else None


def _percentile(
    directory: Path,
    request: PercentileJobRequest,
    post: str,
    raw: dict[str, Any],
    np: Any,
    module: Any,
) -> None:
    from integrate_ui.adapter.query_job import percentile_clim

    meaning = raw["metric"]
    values, _ = _call(metric_call(request.metric, request.percentiles), module, {"post": post})
    if values is None:
        raise ValueError("the library returned no result")
    values = np.asarray(values, dtype=np.float64)
    k = len(request.percentiles)
    if values.ndim != 2 or values.shape[0] == 0 or values.shape[1] != k:
        raise ValueError("the library returned an unexpected result")
    n = values.shape[0]
    inverted = _inverted(directory, np, n)
    if inverted is not None:  # their percentiles come from random prior rows
        values[~inverted, :] = np.nan
    np.save(directory / "values.tmp.npy", values)
    os.replace(directory / "values.tmp.npy", directory / VALUES)
    rows = values if inverted is None else values[inverted]
    stats = [
        {
            "percentile": float(p),
            **{name: _stat(rows[:, j], np, name) for name in ("min", "max", "mean", "median")},
        }
        for j, p in enumerate(request.percentiles)
    ]
    _write_json(
        directory / META,
        {
            "n": int(n),
            "percentiles": [float(p) for p in request.percentiles],
            "quantity": str(meaning["quantity"]),
            "unit": None if meaning.get("unit") is None else str(meaning["unit"]),
            "label": str(meaning["label"]),
            "stats": stats,
            "clim": percentile_clim(_stat(rows, np, "min"), _stat(rows, np, "max")),
            "n_not_inverted": 0 if inverted is None else int((~inverted).sum()),
        },
    )


def _simplified(polygon: Any, cell_area: Any, np: Any) -> tuple[list[list[list[float]]], float]:
    """The rings of `polygon` (exterior, holes) with at most `MAX_VERTICES` vertices, and the tolerance used [m]."""
    side = float(np.sqrt(np.median(cell_area[cell_area > 0]))) if (cell_area > 0).any() else 1.0
    shape, tolerance = polygon, 0.0
    for step in (0.0, *SIMPLIFY_STEPS):
        tolerance = step * side
        shape = polygon.simplify(tolerance, preserve_topology=True) if step else polygon
        rings = [shape.exterior, *shape.interiors] if not shape.is_empty else []
        if sum(len(r.coords) for r in rings) <= MAX_VERTICES:
            return [[[float(x), float(y)] for x, y in r.coords] for r in rings], tolerance
    raise ValueError("polygon too complex")


def _region(
    directory: Path,
    request: RegionJobRequest,
    post: str,
    np: Any,
    module: Any,
    geometry: str | None = None,
) -> None:
    X, Y = _coordinates(post, geometry)
    P = np.load(directory / PARENT_P, allow_pickle=False)
    if not (X.size == Y.size == P.size):
        raise ValueError("the posterior does not match the probability")
    inverted = _inverted(directory, np, P.size)
    if inverted is not None:
        P = np.where(
            inverted, P, np.nan
        )  # never added by the library's growth (the seed is checked)
    try:
        region = _call(region_call(request), module, {"X": X, "Y": Y, "P": P})
    except LibraryFailed as exc:
        cause = exc.__cause__
        if isinstance(cause, ValueError) and "edge-affected" in str(cause):  # a dropped seed
            raise SeedNotUsable from None
        raise
    mask = np.asarray(region["mask"], dtype=np.uint8)
    cell_area = np.asarray(region["cell_area"], dtype=np.float64)
    if inverted is not None and mask[~inverted].any():
        raise ValueError("a sounding that was not inverted is in the region")
    rings, tolerance = _simplified(region["polygon"], cell_area, np)
    np.save(directory / MASK, mask)
    np.save(directory / CELL_AREA, cell_area)
    _write_json(
        directory / META,
        {
            "n": int(mask.sum()),
            "area_m2": float(region["area"]),
            "seed": int(region["seed"]),
            "x_center": float(region["X_center"]),
            "y_center": float(region["Y_center"]),
            "p_min": request.p_min,
            "max_area_m2": request.max_area_m2,
            "n_edge_dropped": int((~np.asarray(region["good"], dtype=bool)).sum()),
            "n_soundings": int(mask.size),
            "rings": rings,
            "n_vertices": sum(len(r) for r in rings),
            "simplify_tolerance_m": tolerance,
            "n_not_inverted": 0 if inverted is None else int((~inverted).sum()),
        },
    )


def _volume(
    directory: Path,
    request: VolumeJobRequest,
    post: str,
    np: Any,
    module: Any,
    geometry: str | None = None,
) -> None:
    pct, _ = _call(metric_call(request.metric, request.percentiles), module, {"post": post})
    if pct is None:
        raise ValueError("the library returned no result")
    pct = np.asarray(pct, dtype=np.float64)
    n = pct.shape[0]
    if (directory / CELL_AREA).is_file():  # of a region job (the region itself or its scaffold)
        cell_area = np.load(directory / CELL_AREA, allow_pickle=False)
    else:
        X, Y = _coordinates(post, geometry)
        flat = np.ones(X.size)
        scaffold = _call(scaffold_call(), module, {"X": X, "Y": Y, "ones": flat})
        cell_area = np.asarray(scaffold["cell_area"], dtype=float)
    if cell_area.size != n:
        raise ValueError("the posterior does not match the region")
    if request.region.whole:
        mask = np.ones(n, dtype=bool)
        source = "whole"
    elif request.region.indices is not None:
        mask = np.zeros(n, dtype=bool)
        indices = np.asarray(request.region.indices, dtype=np.int64)
        if indices.max() >= n:
            raise ValueError("index outside the posterior")
        mask[indices] = True
        source = "indices"
    else:
        mask = np.load(directory / MASK, allow_pickle=False).astype(bool)
        source = "region_job"
    if mask.shape != (n,):
        raise ValueError("the posterior does not match the region")
    inverted = _inverted(directory, np, n)
    n_not_inverted = 0
    if inverted is not None:  # their percentiles come from random prior rows
        n_not_inverted = int((mask & ~inverted).sum())
        mask = mask & inverted
    volumes = _call(
        volumes_call(), module, {"pct": pct, "area": {"mask": mask, "cell_area": cell_area}}
    )
    area = float(cell_area[mask].sum())
    _write_json(
        directory / META,
        {
            "percentiles": [float(p) for p in request.percentiles],
            "volumes_m3": [float(v) for v in volumes],
            "n_in_region": int(mask.sum()),
            "area_m2": area,
            "mean_thickness_m": [float(v) / area if area > 0 else None for v in volumes],
            "n_nan": int(np.isnan(pct[mask]).sum()),
            "region_source": source,
            "n_not_inverted": n_not_inverted,
        },
    )


class AnswerNotUsable(Exception):
    """The LLM's answer is not a query this app can run (its own text, made safe, is the detail); `answer`: the
    query dict it gave, when it gave one."""

    def __init__(self, text: str, answer: object = None) -> None:
        super().__init__(text)
        self.answer = answer


UNSUPPORTED_PREFIX = (
    "Query cannot be expressed with the current schema:"  # the library's text for `UNSUPPORTED:`
)


def _failure_of(exc: LibraryFailed, key: str | None) -> dict[str, Any]:
    """What a failed `query_from_text` call was: the LLM said UNSUPPORTED (with its reason), its answer was no query
    (empty, or not JSON after the library's retry), LiteLLM is missing, or the provider could not be reached (any
    other exception: LiteLLM's authentication, connection, timeout, model-not-found errors)."""
    cause = exc.__cause__
    text = _hidden(str(cause), key)
    if isinstance(cause, ImportError):
        return {"kind": "litellm_missing"}
    if isinstance(cause, ValueError) and text.startswith(UNSUPPORTED_PREFIX):
        return {"kind": "unsupported", "reason": text[len(UNSUPPORTED_PREFIX) :].strip()}
    if isinstance(cause, ValueError):
        return {"kind": "invalid_answer", "reason": text}
    return {"kind": "provider", "reason": text}


def query_json(query: dict[str, Any]) -> str:
    """The query as the library's `save_query` writes it (`json.dump(query, f, indent=2)`)."""
    return json.dumps(query, indent=2)


LLM_KEY_VARIABLE = (
    "INTEGRATE_UI_LLM_KEY"  # as `query_job.LLM_KEY_VARIABLE` (that module needs no import here)
)
MAX_INTERPRETATION = 1000
LITELLM_MISSING = "LiteLLM is not installed on the server (pip install litellm)"


def _metric_of(constraint: dict[str, Any]) -> dict[str, Any]:
    """A probability constraint as a percentile metric: the selection and the depth window, no comparison."""
    keep = set(QueryMetric.model_fields)
    return {k: v for k, v in constraint.items() if k in keep}


def _hidden(text: str, key: str | None) -> str:
    """`text` with the LLM key replaced by `<key>`."""
    return text.replace(key, "<key>") if key else text


def _text_query(
    directory: Path, request: TextQueryJobRequest, raw: dict[str, Any], module: Any, key: str | None
) -> None:
    prior = _absolute_file(raw["prior"])
    data = {"text": request.text, "prior": prior, "api_key": key}
    try:
        answer = _call(text_query_call(request.model), module, data)
    except LibraryFailed as exc:
        raise LibraryFailed(_hidden(exc.detail, key), _failure_of(exc, key)) from None
    query_dict, interpretation = answer[0], str(answer[1] or "")
    if not isinstance(query_dict, dict):
        raise AnswerNotUsable("the answer is not a query")
    query: QuerySpec | None = None
    metric: QueryMetric | None = None
    percentiles: list[float] | None = None
    try:
        if "metric" in query_dict:
            kind = "percentile"
            metric = QueryMetric.model_validate(query_dict["metric"])
            # checked as a `percentile` job's (the library's default when the LLM gave none)
            percentiles = PercentileJobRequest.model_validate(
                {
                    "kind": "percentile",
                    "path": "-",
                    "metric": query_dict["metric"],
                    "percentiles": [
                        float(p) for p in query_dict.get("percentiles") or [5.0, 50.0, 95.0]
                    ],
                }
            ).percentiles
        else:
            kind = "probability"
            query = QuerySpec.model_validate({"constraints": query_dict.get("constraints")})
            metric = QueryMetric.model_validate(_metric_of(query_dict["constraints"][0]))
    except (ValueError, TypeError, KeyError, IndexError) as exc:
        raise AnswerNotUsable(
            f"the answer is not a valid query: {str(exc).splitlines()[0]}", query_dict
        ) from None
    sent: dict[str, Any] = (
        {"metric": metric.library_dict(), "percentiles": percentiles}
        if kind == "percentile" and metric is not None
        else query.library_query()
        if query is not None
        else {}
    )
    result: dict[str, Any] = {
        "query_type": kind,
        "interpretation": " ".join(interpretation.split())[:MAX_INTERPRETATION],
        "query": None if query is None else query.model_dump(mode="json", exclude_none=True),
        "metric": None if metric is None else metric.model_dump(mode="json", exclude_none=True),
        "percentiles": percentiles,
        "query_json": query_json(sent),
        "model": request.model,
    }
    if request.include_system_prompt and len(answer) > 2 and isinstance(answer[2], str):
        prompt = redact_paths_lines(_hidden(answer[2], key))
        result["system_prompt"] = prompt[:MAX_SYSTEM_PROMPT]
    _write_json(directory / META, result)


def _llm_test(directory: Path, request: LlmTestJobRequest, module: Any, key: str | None) -> None:
    try:
        answer = _call(llm_test_call(request.model), module, {"api_key": key})
    except LibraryFailed as exc:
        if not isinstance(exc.__cause__, ImportError):
            raise LibraryFailed(_hidden(exc.detail, key)) from None
        # the library raises (not returns) when LiteLLM is missing: the test's answer all the same
        answer = {"ok": False, "error": LITELLM_MISSING}
    if not isinstance(answer, dict):
        raise TypeError("the library returned an unexpected result")
    ok = answer.get("ok") is True
    error = answer.get("error")
    detail = None
    if not ok:
        detail = library_error_detail(_hidden(str(error or "no valid answer"), key)) or "failed"
    _write_json(directory / META, {"ok": ok, "model": request.model, "error": detail})


def _demo_download(
    directory: Path, request: DemoDownloadJobRequest, raw: dict[str, Any], module: Any
) -> None:
    """The demo files into the folder `raw["target"]` (absolute, checked by the server); see `demo_data`."""
    from integrate_ui.adapter import demo_data

    target = str(raw["target"])
    if not os.path.isabs(target) or "\x00" in target:
        raise ValueError("bad folder")

    def progress(done: int, total: int, label: str) -> None:
        try:
            _write_json(directory / PROGRESS, {"done": done, "total": total, "label": label})
        except OSError:
            pass

    def call(library_call: LibraryCall, library: Any, data: dict[str, Any]) -> Any:
        name = demo_data.local_name(dict(library_call.kwargs)["filelist"][0])
        try:
            return _call(library_call, library, data)
        except LibraryFailed as exc:
            raise LibraryFailed(f"{name} could not be downloaded: {exc.detail}") from exc.__cause__

    try:
        rows = demo_data.run_download(
            Path.cwd(), Path(target), request.case, module, progress, call
        )
    except demo_data.DownloadFailed as exc:
        raise LibraryFailed(str(exc)) from None
    _write_json(directory / META, {"files": rows})


def _absolute_file(value: object) -> str:
    text = str(value)
    if not os.path.isabs(text) or "\x00" in text or not os.path.isfile(text):
        raise ValueError("bad file name")
    return text


def _voronoi3d(
    directory: Path, request: Voronoi3dJobRequest, post: str, raw: dict[str, Any], np: Any
) -> None:
    import integrate

    from integrate_ui.adapter.results_io import (
        align_uncertainty,
        pack_voronoi,
        write_voronoi_columns,
    )

    n = int(raw["n_soundings"])
    if n < 1:
        raise ValueError("no soundings")
    files = raw["files"]
    inverted = _inverted(directory, np, n)
    stats = [str(name) for name in raw.get("stats", [])]
    first_key = voronoi_key(request, stats)
    if first_key is None:
        raise ValueError("no statistic for the cells of the probability")
    call = voronoi_call(request, n, inverted is not None, first_key)
    ii = np.arange(n)[:: request.stride]
    n_not_inverted = 0
    if inverted is not None:
        n_not_inverted = int((~inverted[ii]).sum())
        ii = ii[inverted[ii]]
        if ii.size == 0:
            raise ValueError("no selected sounding was inverted")
    data = {
        "post": post,
        "ii": ii,
        "data": _absolute_file(files["data"]),
        "prior": _absolute_file(files["prior"]),
    }
    columns = _call(call, integrate, data)
    texts, uncertainty, note = [call.text()], None, None
    key = resolve_uncertainty_stat(
        request.uncertainty_stat,
        bool(columns["is_discrete"]),
        bool(columns["log"]),
        stats,
    )
    if key is not None:
        second = voronoi_uncertainty_call(request, key)
        ii_columns = np.asarray(columns["sounding"], dtype=np.int64)
        extra, note = _refusable_call(second, integrate, {**data, "ii": ii_columns})
        if extra is None:  # refused by the library: the result of the first call alone
            key = None
        else:
            uncertainty = align_uncertainty(columns, extra)
            texts.append(second.text())
    probability = None
    if request.class_id is not None:
        # the library has no class option: its cells (the call above), the values read here from `/M{im}/P`
        values, index, name, rgb = class_probability(
            Path(post),
            Path(data["prior"]),
            request.model,
            request.class_id,
            columns["sounding"],
            columns["iz"],
        )
        columns = {
            **columns,
            "key": "P",
            "values": values,
            "clim": [0.0, 1.0],
            "log": False,
            "cmap_rgb": rgb,
        }
        texts.append(probability_comment(request, index, name))
        probability = (request.class_id, name, PROBABILITY_COLOUR_SOURCE)
    blocks, meta, result = pack_voronoi(
        columns, request, n, "\n".join(texts), n_not_inverted, uncertainty, key, probability
    )
    if note is not None:
        result["uncertainty_note"] = note
    write_voronoi_columns(directory / "voronoi3d_columns.tmp.npz", columns)
    os.replace(directory / "voronoi3d_columns.tmp.npz", directory / VORONOI_COLUMNS)
    with (directory / "voronoi3d.tmp.bin").open("wb") as body:
        for block in blocks:
            body.write(block.tobytes())
    os.replace(directory / "voronoi3d.tmp.bin", directory / VORONOI_BODY)
    _write_json(directory / META, {"result": result, "meta": meta})


def _provenance(raw: dict[str, Any]) -> str:
    """The `integrate_ui_provenance` field of a `.vtu`: versions, the library calls, the UTC time (no path)."""
    from datetime import UTC, datetime

    from integrate_ui import __version__
    from integrate_ui.adapter.library import library_info

    info = library_info()
    calls = [str(c) for c in raw.get("library_calls", [])]
    return json.dumps(
        {
            "app": "integrate-ui",
            "app_version": __version__,
            "library_version": info.version,
            "library_git_sha": info.git_sha,
            "library_calls": [*calls, voronoi_grid_call().text()],
            "created": datetime.now(UTC).isoformat(timespec="seconds"),
        }
    )


def _voronoi3d_vtu(directory: Path, raw: dict[str, Any]) -> None:
    import integrate

    from integrate_ui.adapter.results_io import read_voronoi_columns

    columns = read_voronoi_columns(directory / VORONOI_COLUMNS)
    grid = _call(voronoi_grid_call(), integrate, {"columns": columns})
    grid.field_data["integrate_ui_provenance"] = [_provenance(raw)]
    temp = directory / "voronoi3d.tmp.vtu"
    grid.save(str(temp))
    os.replace(temp, directory / VORONOI_VTU)
    _write_json(
        directory / META,
        {
            "n_cells": int(grid.n_cells),
            "n_points": int(grid.n_points),
            "file_bytes": (directory / VORONOI_VTU).stat().st_size,
        },
    )


def main(argv: list[str]) -> int:
    if len(argv) != 1:
        print("usage: query_worker <private dir>", file=sys.stderr)
        return EXIT_ERROR
    directory = Path(argv[0])
    key = (
        os.environ.pop(LLM_KEY_VARIABLE, None) or None
    )  # this request's LLM key: out of the environment at once
    try:
        raw = json.loads((directory / SPEC).read_text())
        request = TypeAdapter(JobRequest).validate_python(raw["request"])
        if isinstance(request, LlmTestJobRequest):  # no file
            from integrate import integrate_query

            _llm_test(directory, request, integrate_query, key)
            return EXIT_OK
        if isinstance(request, DemoDownloadJobRequest):  # no file to read: files to write
            import integrate

            _demo_download(directory, request, raw, integrate)
            return EXIT_OK
        post = str(raw["post"])
        if not os.path.isabs(post) or "\x00" in post:
            raise ValueError("bad file name")
        _lay_links(raw.get("links", []))
        geometry = None if raw.get("geometry") is None else str(raw["geometry"])
        import numpy as np
        from integrate import integrate_query

        _require_supported(request, integrate_query)
        integrate_query.tqdm = _progress_hook(directory)
        if isinstance(request, QueryJobRequest):
            _query_probability(directory, request, post, np, integrate_query)
        elif isinstance(request, PercentileJobRequest):
            _percentile(directory, request, post, raw, np, integrate_query)
        elif isinstance(request, RegionJobRequest):
            _region(directory, request, post, np, integrate_query, geometry)
        elif isinstance(request, Voronoi3dJobRequest):
            _voronoi3d(directory, request, post, raw, np)
        elif isinstance(request, Voronoi3dVtuJobRequest):
            _voronoi3d_vtu(directory, raw)
        elif isinstance(request, TextQueryJobRequest):
            _text_query(directory, request, raw, integrate_query, key)
        else:
            _volume(directory, request, post, np, integrate_query, geometry)
    except MemoryError:
        print("MemoryError", file=sys.stderr)
        return EXIT_MEMORY
    except SeedNotUsable:
        print("the seed is an edge-affected sounding", file=sys.stderr)
        return EXIT_SEED
    except AnswerNotUsable as exc:
        detail = library_error_detail(f"AnswerNotUsable: {exc}")
        print(detail, file=sys.stderr)
        answer = None
        if isinstance(exc.answer, dict):
            try:
                answer = redact_paths_lines(_hidden(query_json(exc.answer), key))[:MAX_ANSWER_JSON]
            except (TypeError, ValueError):
                answer = None
        failure = {"kind": "invalid_answer", "reason": str(exc), "answer_json": answer}
        try:
            _write_json(directory / ERROR, {"detail": detail, "failure": failure})
        except OSError:
            pass
        return EXIT_ERROR
    except LibraryFailed as exc:
        print(exc.detail, file=sys.stderr)
        try:
            error = {"detail": library_error_detail(exc.detail), "failure": exc.failure}
            _write_json(directory / ERROR, error)
        except OSError:
            pass
        return EXIT_ERROR
    except BaseException as exc:  # noqa: BLE001 - the parent only needs "failed"; the last output line is logged
        print(f"{type(exc).__name__}: {exc}", file=sys.stderr)
        return EXIT_ERROR
    return EXIT_OK


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
