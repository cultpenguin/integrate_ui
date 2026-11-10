"""Worker process: ONE module call of the library (a generic prior generator), ADR-0014.

Run as `python -m integrate_ui.adapter.module_worker <private dir>` by `jobs/module_jobs.py`: a fresh interpreter
(never a `multiprocessing` child: the generators return `None` there), the private directory's `work/` as the working
directory, a scrubbed environment. `<private dir>/spec.json`:

    {"mode": "run" | "preview", "module": "<id>", "params": {...}, "output": "<name>" | null,
     "overrides": {...}, "seed": <int>, "out": "<absolute h5 path>", "python": "<text>" | null,
     "app_version": "<version>"}

1. The values are checked again with the spec (`modules.calls.prepare`): the library gets ONLY the spec's keys
   (all generators swallow unknown keys), plus `f_prior_h5=out` (always explicit), `showInfo=-1` and a
   `progress_callback` that writes `progress.json` (`{"done", "total", "phase"}`, atomically, at most 5 per second).
   A run's Copy-as-Python text rebuilt here must equal `python` from the server, so the text is the call made.
2. `np.random.seed(seed)` immediately before the library call (the library has no seed argument).
3. Run mode: the root attribute `integrate_ui_provenance` is added to the written file (JSON: `schema`, `module`,
   `call` = the Copy-as-Python text, `params` = the arguments sent with the output name, `seed`, `integrate_version`,
   `integrate_git_sha`, `app_version`, `started`, `finished` in UTC). Nothing else in the file is changed.
4. `meta.json`: `library_seconds`, `file_bytes`, `peak_memory_bytes`, `models` (names and shapes of `/M*`).

Exit status: 0 done, 2 error (a library exception also writes `error.json` = `{"detail": ...}`, made safe by
`library_error_detail`), 3 out of memory. No path is printed. `integrate`, numpy and h5py are imported lazily.
"""

import json
import os
import sys
import time
from collections.abc import Callable
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from integrate_ui.adapter.library import library_error_detail

SPEC = "spec.json"
PROGRESS = "progress.json"
META = "meta.json"
ERROR = "error.json"
WORK = "work"
PROVENANCE = "integrate_ui_provenance"
PROVENANCE_SCHEMA = "integrate-ui-provenance/1"
EXIT_OK, EXIT_ERROR, EXIT_MEMORY = 0, 2, 3
PHASES = ("generating", "saving", "completed")


class LibraryFailed(Exception):
    def __init__(self, detail: str) -> None:
        super().__init__(detail)
        self.detail = detail


def _write_json(path: Path, value: object) -> None:
    temp = path.with_name(path.name + ".tmp")
    temp.write_text(json.dumps(value))
    os.replace(temp, path)


def progress_writer(directory: Path) -> Callable[[Any, Any, Any], None]:
    """The library's `progress_callback(current, total, info)`: `progress.json`, at most 5 times a second."""
    last = [0.0]

    def report(current: Any, total: Any, info: Any = None) -> None:
        now = time.monotonic()
        phase = info.get("phase") if isinstance(info, dict) else None
        if now - last[0] < 0.2 and phase != "completed":
            return
        last[0] = now
        try:
            _write_json(
                directory / PROGRESS,
                {
                    "done": int(current),
                    "total": int(total),
                    "phase": phase if phase in PHASES else None,
                },
            )
        except (OSError, ValueError, TypeError):
            pass

    return report


def model_facts(path: Path, width_varies: Callable[[str | None], bool]) -> list[dict[str, Any]]:
    """Names and shapes of the `/M{i}` datasets of a PRIOR file (no values beyond `x`)."""
    import h5py
    import numpy as np

    facts = []
    with h5py.File(path, "r") as handle:
        keys = sorted(
            (k for k in handle if k[:1] == "M" and k[1:].isdigit()), key=lambda k: int(k[1:])
        )
        for key in keys:
            dataset = handle[key]
            name = dataset.attrs.get("name")
            if isinstance(name, bytes):
                name = name.decode("utf-8", "replace")
            x = np.asarray(dataset.attrs["x"], dtype=float) if "x" in dataset.attrs else None
            finite = x[np.isfinite(x)] if x is not None else None
            shape = dataset.shape
            facts.append(
                {
                    "key": key,
                    "index": int(key[1:]),
                    "name": name if isinstance(name, str) else None,
                    "values": int(shape[1]) if len(shape) > 1 else 1,
                    "x_min": float(finite.min()) if finite is not None and finite.size else None,
                    "x_max": float(finite.max()) if finite is not None and finite.size else None,
                    "width_varies": width_varies(name if isinstance(name, str) else None),
                }
            )
    return facts


def write_provenance(path: Path, record: dict[str, Any]) -> None:
    """Add (or replace) the root attribute `integrate_ui_provenance` (one JSON string)."""
    import h5py

    with h5py.File(path, "r+") as handle:
        handle.attrs[PROVENANCE] = json.dumps(record, sort_keys=False)


def read_provenance(path: Path) -> dict[str, Any]:
    import h5py

    with h5py.File(path, "r") as handle:
        value = handle.attrs[PROVENANCE]
    if isinstance(value, bytes):
        value = value.decode("utf-8")
    record = json.loads(value)
    if not isinstance(record, dict):
        raise TypeError("not a provenance record")
    return record


def rename_in_provenance(path: Path, python: str, output: str) -> None:
    """The file is placed under another name (`_2`): its provenance names that one (call text and params)."""
    record = read_provenance(path)
    record["call"] = python
    params = dict(record.get("params", {}))
    params["f_prior_h5"] = output
    record["params"] = params
    write_provenance(path, record)


def _peak_memory() -> int | None:
    try:
        import resource
    except ImportError:  # Windows
        return None
    peak = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    return int(peak if sys.platform == "darwin" else peak * 1024)


def _now() -> str:
    return datetime.now(UTC).isoformat(timespec="seconds").replace("+00:00", "Z")


def run(directory: Path) -> None:
    from integrate_ui.modules.calls import OUTPUT_ARGUMENT, prepare

    raw = json.loads((directory / SPEC).read_text())
    mode = raw["mode"]
    if mode not in ("run", "preview"):
        raise ValueError("bad mode")
    out = Path(raw["out"])
    if not out.is_absolute() or "\x00" in str(out) or os.path.lexists(out):
        raise ValueError("bad output path")
    seed = int(raw["seed"])
    prepared = prepare(raw["module"], raw["params"], raw.get("output"), raw.get("overrides"))
    if prepared.call is None:
        raise ValueError("the values do not pass the spec")
    call = prepared.call.with_seed(seed)
    if raw.get("output_final"):
        call = call.with_output(str(raw["output_final"]))
    python = call.python()
    if mode == "run" and python != raw.get("python"):
        raise ValueError("the call differs from the server's text")
    kwargs = call.library_kwargs()

    import integrate
    import numpy as np

    from integrate_ui.adapter.library import library_info

    function = getattr(integrate, call.function)
    started = _now()
    t0 = time.perf_counter()
    np.random.seed(seed)  # immediately before the call: the library draws from numpy's global state
    try:
        result = function(
            **kwargs,
            **{OUTPUT_ARGUMENT: str(out)},
            showInfo=-1,
            progress_callback=progress_writer(directory),
        )
    except MemoryError:
        raise
    except Exception as exc:  # noqa: BLE001 - reported as the library's own message
        raise LibraryFailed(f"{type(exc).__name__}: {exc}") from None
    library_seconds = time.perf_counter() - t0
    if result is None or not out.is_file():
        raise ValueError("the library wrote no file")
    if mode == "run":
        info = library_info()
        write_provenance(
            out,
            {
                "schema": PROVENANCE_SCHEMA,
                "module": call.module_id,
                "call": python,
                "params": {**kwargs, OUTPUT_ARGUMENT: call.output},
                "seed": seed,
                "integrate_version": info.version,
                "integrate_git_sha": info.git_sha,
                "app_version": str(raw.get("app_version", "")),
                "started": started,
                "finished": _now(),
            },
        )
    varies = call.module_id == "prior_model_sharp" or kwargs.get("lay_dist") == "chi2"
    facts = model_facts(out, lambda name: varies and bool(name) and name.startswith("sparse"))
    _write_json(
        directory / META,
        {
            "library_seconds": library_seconds,
            "file_bytes": out.stat().st_size,
            "peak_memory_bytes": _peak_memory(),
            "models": facts,
        },
    )


def main(argv: list[str]) -> int:
    if len(argv) != 1:
        print("usage: module_worker <private dir>", file=sys.stderr)
        return EXIT_ERROR
    directory = Path(argv[0])
    try:
        run(directory)
    except MemoryError:
        print("MemoryError", file=sys.stderr)
        return EXIT_MEMORY
    except LibraryFailed as exc:
        print(exc.detail, file=sys.stderr)
        try:
            _write_json(directory / ERROR, {"detail": library_error_detail(exc.detail)})
        except OSError:
            pass
        return EXIT_ERROR
    except BaseException as exc:  # noqa: BLE001 - the parent only needs "failed"; the last line is logged
        print(f"{type(exc).__name__}: {exc}", file=sys.stderr)
        return EXIT_ERROR
    return EXIT_OK


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
