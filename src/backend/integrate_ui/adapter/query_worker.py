"""Worker process: ONE job of the library on a POST file (`integrate_query`, AGENT.md rules 1, 9).

Run as `python -m integrate_ui.adapter.query_worker <private dir>` by `jobs/registry.py`, with `<private dir>/work`
as the working directory and a scrubbed environment. Kinds (`<private dir>/spec.json` = `{"request": <job request>,
"post": "<absolute POST file>", "links": [[name, target], ...]}`, validated again here with the route's models):

- `query`: `ig.query(post, {"constraints": ...})` -> `P.npy`; `meta.json` = `n, mean, n_above_half, min, max,
  histogram`. The library loops over the soundings with its own `tqdm` (`integrate_query.tqdm`): that name is replaced
  by a pass-through iterator that writes `progress.json` (`{"done", "total"}`, atomically, at most 5 times a second).
- `region`: `ig.find_coherent_area(X, Y, P, p_min, ...)` on `parent_P.npy` (the finished query job's P) and the
  POST's `UTMX`/`UTMY` -> `mask.npy` (uint8, file indices), `cell_area.npy` (float64) and the polygon in `meta.json`
  (Douglas-Peucker simplified until it has at most `MAX_VERTICES` vertices).
- `volume`: `ig.query(post, {"metric", "percentiles"})`, the mask and `cell_area` of a region job (`mask.npy`,
  `cell_area.npy`; the cell areas of a lasso come from a region job when there is one, else from
  `ig.find_coherent_area` on a flat P, `library_calls.SCAFFOLD_P_MIN`), `ig.region_volumes(pct, area)` -> `meta.json`.
- `voronoi3d`: `ig.post_to_voronoi_columns(post, ii=np.arange(N)[::stride], ..., f_data_h5=<DATA>,
  f_prior_h5=<PRIOR>)` with the DATA and PRIOR files the parent resolved (`spec.json` `files`: `data`, `prior`,
  absolute) and `N` = `spec.json` `n_soundings` -> `voronoi3d_columns.npz` (the columns unchanged,
  `results_io.write_voronoi_columns`), `voronoi3d.bin` (the wire body, `results_io.pack_voronoi`) and `meta.json`
  `{"result": <Voronoi3dResult fields>, "meta": <Voronoi3dMeta>}`. No progress steps (the job is indeterminate).

The library opens the PRIOR named in the POST attribute `f5_prior` relative to the working directory: the parent has
found it with the explore resolver (a regular file inside the project, with or without `.h5`) and lists it in
`links`, which this process lays as symlinks at the name the attribute has. Nothing is written outside the private
directory, and no path is ever printed.

Exit status: 0 done, 2 library or input error, 3 out of memory, 4 the seed is not usable (the parent shows constant
texts, never this output). `integrate` and numpy are imported lazily in `main`.
"""

import json
import os
import sys
import time
from collections.abc import Iterable, Iterator
from pathlib import Path
from typing import Any

from pydantic import TypeAdapter

from integrate_ui.adapter.library_calls import (
    metric_call,
    query_call,
    region_call,
    scaffold_call,
    volumes_call,
    voronoi_call,
)
from integrate_ui.jobs.models import (
    HISTOGRAM_BINS,
    JobRequest,
    QueryJobRequest,
    RegionJobRequest,
    VolumeJobRequest,
    Voronoi3dJobRequest,
)

SPEC = "spec.json"
PROGRESS = "progress.json"
RESULT = "P.npy"
PARENT_P = "parent_P.npy"
MASK = "mask.npy"
CELL_AREA = "cell_area.npy"
META = "meta.json"
VORONOI_COLUMNS = "voronoi3d_columns.npz"
VORONOI_BODY = "voronoi3d.bin"
VORONOI_VTU = "voronoi3d.vtu"
WORK = "work"
EXIT_OK, EXIT_ERROR, EXIT_MEMORY, EXIT_SEED = 0, 2, 3, 4
PROGRESS_INTERVAL = 0.2  # seconds between progress writes
MAX_VERTICES = 5000  # of a region polygon
SIMPLIFY_STEPS = (0.05, 0.1, 0.2, 0.4, 0.8, 1.6, 3.2, 6.4, 12.8)  # x the side of a median cell


class SeedNotUsable(Exception):
    pass


def _write_json(path: Path, value: object) -> None:
    temp = path.with_name(path.name + ".tmp")
    temp.write_text(json.dumps(value))
    os.replace(temp, path)


def _progress_hook(directory: Path) -> Any:
    """A stand-in for `tqdm`: iterates like it, writes the progress file while doing so."""

    class Progress:
        def __init__(self, iterable: Iterable[Any], *args: Any, **kwargs: Any) -> None:
            self._items = iterable
            self._total = int(kwargs.get("total") or len(iterable))  # type: ignore[arg-type]

        def __iter__(self) -> Iterator[Any]:
            done, last = 0, 0.0
            _write_json(directory / PROGRESS, {"done": 0, "total": self._total})
            for item in self._items:
                yield item
                done += 1
                now = time.monotonic()
                if now - last >= PROGRESS_INTERVAL:
                    _write_json(directory / PROGRESS, {"done": done, "total": self._total})
                    last = now
            _write_json(directory / PROGRESS, {"done": done, "total": self._total})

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


def _coordinates(post: str) -> tuple[Any, Any]:
    import h5py

    with h5py.File(post, "r") as f:
        return f["UTMX"][:].ravel().astype(float), f["UTMY"][:].ravel().astype(float)


def _query_probability(
    directory: Path, request: QueryJobRequest, post: str, np: Any, module: Any
) -> None:
    P, _ = query_call(request.query).run(module, {"post": post})
    if P is None:
        raise ValueError("the library returned no result")
    P = np.asarray(P, dtype=np.float64)
    if P.ndim != 1 or P.size == 0 or not np.all(np.isfinite(P)):
        raise ValueError("the library returned an unexpected result")
    np.save(directory / "P.tmp.npy", P)
    os.replace(directory / "P.tmp.npy", directory / RESULT)
    counts, _ = np.histogram(P, bins=HISTOGRAM_BINS, range=(0.0, 1.0))
    _write_json(
        directory / META,
        {
            "n": int(P.size),
            "mean": float(P.mean()),
            "n_above_half": int((P > 0.5).sum()),
            "min": float(P.min()),
            "max": float(P.max()),
            "histogram": [int(c) for c in counts],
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


def _region(directory: Path, request: RegionJobRequest, post: str, np: Any, module: Any) -> None:
    X, Y = _coordinates(post)
    P = np.load(directory / PARENT_P, allow_pickle=False)
    if not (X.size == Y.size == P.size):
        raise ValueError("the posterior does not match the probability")
    try:
        region = region_call(request).run(module, {"X": X, "Y": Y, "P": P})
    except ValueError as exc:
        if "edge-affected" in str(exc):  # the library's message for a dropped seed
            raise SeedNotUsable from None
        raise
    mask = np.asarray(region["mask"], dtype=np.uint8)
    cell_area = np.asarray(region["cell_area"], dtype=np.float64)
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
        },
    )


def _volume(directory: Path, request: VolumeJobRequest, post: str, np: Any, module: Any) -> None:
    pct, _ = metric_call(request.metric, request.percentiles).run(module, {"post": post})
    if pct is None:
        raise ValueError("the library returned no result")
    pct = np.asarray(pct, dtype=np.float64)
    n = pct.shape[0]
    if (directory / CELL_AREA).is_file():  # of a region job (the region itself or its scaffold)
        cell_area = np.load(directory / CELL_AREA, allow_pickle=False)
    else:
        X, Y = _coordinates(post)
        flat = np.ones(X.size)
        cell_area = np.asarray(
            scaffold_call().run(module, {"X": X, "Y": Y, "ones": flat})["cell_area"], dtype=float
        )
    if cell_area.size != n:
        raise ValueError("the posterior does not match the region")
    if request.region.indices is not None:
        mask = np.zeros(n, dtype=bool)
        indices = np.asarray(request.region.indices, dtype=np.int64)
        if indices.max() >= n:
            raise ValueError("index outside the posterior")
        mask[indices] = True
        source = "indices"
    else:
        mask = np.load(directory / MASK, allow_pickle=False).astype(bool)
        source = "region_job"
    volumes = volumes_call().run(
        module, {"pct": pct, "area": {"mask": mask, "cell_area": cell_area}}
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
        },
    )


def _absolute_file(value: object) -> str:
    text = str(value)
    if not os.path.isabs(text) or "\x00" in text or not os.path.isfile(text):
        raise ValueError("bad file name")
    return text


def _voronoi3d(
    directory: Path, request: Voronoi3dJobRequest, post: str, raw: dict[str, Any], np: Any
) -> None:
    import integrate

    from integrate_ui.adapter.results_io import pack_voronoi, write_voronoi_columns

    n = int(raw["n_soundings"])
    if n < 1:
        raise ValueError("no soundings")
    files = raw["files"]
    call = voronoi_call(request, n)
    data = {
        "post": post,
        "ii": np.arange(n)[:: request.stride],
        "data": _absolute_file(files["data"]),
        "prior": _absolute_file(files["prior"]),
    }
    columns = call.run(integrate, data)
    blocks, meta, result = pack_voronoi(columns, request, n, call.text())
    write_voronoi_columns(directory / "voronoi3d_columns.tmp.npz", columns)
    os.replace(directory / "voronoi3d_columns.tmp.npz", directory / VORONOI_COLUMNS)
    with (directory / "voronoi3d.tmp.bin").open("wb") as body:
        for block in blocks:
            body.write(block.tobytes())
    os.replace(directory / "voronoi3d.tmp.bin", directory / VORONOI_BODY)
    _write_json(directory / META, {"result": result, "meta": meta})


def main(argv: list[str]) -> int:
    if len(argv) != 1:
        print("usage: query_worker <private dir>", file=sys.stderr)
        return EXIT_ERROR
    directory = Path(argv[0])
    try:
        raw = json.loads((directory / SPEC).read_text())
        request = TypeAdapter(JobRequest).validate_python(raw["request"])
        post = str(raw["post"])
        if not os.path.isabs(post) or "\x00" in post:
            raise ValueError("bad file name")
        _lay_links(raw.get("links", []))
        import numpy as np
        from integrate import integrate_query

        integrate_query.tqdm = _progress_hook(directory)
        if isinstance(request, QueryJobRequest):
            _query_probability(directory, request, post, np, integrate_query)
        elif isinstance(request, RegionJobRequest):
            _region(directory, request, post, np, integrate_query)
        elif isinstance(request, Voronoi3dJobRequest):
            _voronoi3d(directory, request, post, raw, np)
        else:
            _volume(directory, request, post, np, integrate_query)
    except MemoryError:
        print("MemoryError", file=sys.stderr)
        return EXIT_MEMORY
    except SeedNotUsable:
        print("the seed is an edge-affected sounding", file=sys.stderr)
        return EXIT_SEED
    except BaseException as exc:  # noqa: BLE001 - the parent only needs "failed"; the last output line is logged
        print(f"{type(exc).__name__}: {exc}", file=sys.stderr)
        return EXIT_ERROR
    return EXIT_OK


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
