"""Worker process: ONE module call of the library (a generic prior generator or `integrate_rejection`), ADR-0014 and
ADR-0015.

Run as `python -m integrate_ui.adapter.module_worker <private dir>` by `jobs/module_jobs.py`: a fresh interpreter
(never a `multiprocessing` child: the library returns `None` there), a scrubbed environment (so `REJECTION_BACKEND`
never reaches it), the working directory chosen by the server. `<private dir>/spec.json`:

    prior:      {"mode": "run" | "preview", "module": "<id>", "params": {...}, "output": "<name>" | null,
                 "overrides": {...}, "seed": <int>, "out": "<absolute h5 path>", "python": "<text>" | null,
                 "app_version": "<version>"}
    inversion:  {"mode": ..., "module": "integrate_rejection", "call": <RejectionCall.to_json()>, "seed": <int>,
                 "out": "<absolute h5 path>", "python": "<text>" | null, "app_version": "<version>"}

1. Prior: the values are checked again with the spec (`modules.calls.prepare`). Inversion: the call is rebuilt from the
   server's JSON (`RejectionCall.from_json`: only library arguments of the spec). Either way the Copy-as-Python text
   rebuilt here must equal `python` from the server, so the text is the call made. The library gets the call's
   arguments plus the output path (always explicit), `showInfo=-1` and a `progress_callback(current, total,
   info=None)` that writes `progress.json` (`{"done", "total", "phase"}`, atomically, at most 5 per second and at
   every phase change; jax calls it with two arguments: phase `sampling`). Inversion also: `console_progress=False`.
2. Inversion with jax: `import jax` BEFORE the seed (importing jax draws from numpy's global random state, R-U12).
   `np.random.seed(seed)` immediately before the library call (the library has no seed argument).
3. Run mode: the root attribute `integrate_ui_provenance` is added to the written file (JSON: `schema`, `module`,
   `call` = the Copy-as-Python text, `params` = the arguments sent with the output name, `seed`, `integrate_version`,
   `integrate_git_sha`, `app_version`, `started`, `finished` in UTC; inversion adds `run`: backend, parallel, Ncpu,
   Nchunks, repeatable, the subset as half-open index runs, the notes, the jax version and device, and per input file
   its project-relative name, size and mtime). Nothing else in the file is changed.
4. `meta.json`: `library_seconds`, `file_bytes`, `peak_memory_bytes`, `models` (prior: names and shapes of `/M*`),
   `phase_seconds` (seconds from the call start to the first report of each phase), inversion: `soundings` (the
   preview rows: T, EV, CHI2, N_UNIQUE, LINE), `n_inverted`, `nr`, `device`, `fallback_soundings`.

Cancel (ADR-0015): SIGTERM to this process raises `KeyboardInterrupt` in the main thread, so the library's `finally`
frees its shared memory; forked pool children get the default SIGTERM action. The server kills the process group 5 s
later if it is still running and then unlinks every shared-memory segment this process created (their names are
appended to `shm.txt` as they are created).

Exit status: 0 done, 2 error (a library exception also writes `error.json` = `{"detail": ...}`, made safe by
`library_error_detail`), 3 out of memory, 4 stopped. No path is printed. `integrate`, numpy and h5py are imported
lazily.
"""

import contextlib
import json
import logging
import os
import signal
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
SHM = "shm.txt"
WARNINGS = "warnings.txt"
WORK = "work"
PROVENANCE = "integrate_ui_provenance"
PROVENANCE_SCHEMA = "integrate-ui-provenance/1"
EXIT_OK, EXIT_ERROR, EXIT_MEMORY, EXIT_STOPPED = 0, 2, 3, 4
PHASES = (
    "generating",
    "initializing",
    "sampling",
    "saving",
    "post_processing",
    "completed",
)
FALLBACK_WARNING = "All acceptance probabilities are zero"
INVERSION = "integrate_rejection"


class LibraryFailed(Exception):
    def __init__(self, detail: str) -> None:
        super().__init__(detail)
        self.detail = detail


def _write_json(path: Path, value: object) -> None:
    temp = path.with_name(path.name + ".tmp")
    temp.write_text(json.dumps(value))
    os.replace(temp, path)


class ProgressWriter:
    """The library's `progress_callback(current, total, info=None)`: `progress.json` at most 5 times a second and
    at every phase change; the first report of each phase is timed (`phase_seconds`)."""

    def __init__(self, directory: Path, default_phase: str | None = None) -> None:
        self.directory = directory
        self.default_phase = default_phase
        self.last = 0.0
        self.phase: str | None = None
        self.start = time.perf_counter()
        self.phase_seconds: dict[str, float] = {}

    def __call__(self, current: Any, total: Any, info: Any = None) -> None:
        now = time.monotonic()
        phase = info.get("phase") if isinstance(info, dict) else self.default_phase
        phase = phase if phase in PHASES else None
        if phase is not None and phase not in self.phase_seconds:
            self.phase_seconds[phase] = round(time.perf_counter() - self.start, 4)
        changed = phase != self.phase
        if now - self.last < 0.2 and not changed and phase != "completed":
            return
        self.last, self.phase = now, phase
        try:
            _write_json(
                self.directory / PROGRESS,
                {"done": int(current), "total": int(total), "phase": phase},
            )
        except (OSError, ValueError, TypeError):
            pass


def progress_writer(directory: Path) -> Callable[..., None]:
    return ProgressWriter(directory)


def install_stop_handler() -> None:
    """SIGTERM raises `KeyboardInterrupt` in this (the main) process, so the library's `finally` blocks run; a
    forked child that inherited the handler terminates as by default."""
    main = os.getpid()

    def stop(signum: int, frame: Any) -> None:
        if os.getpid() != main:
            signal.signal(signum, signal.SIG_DFL)
            os.kill(os.getpid(), signum)
            return
        raise KeyboardInterrupt

    if hasattr(signal, "SIGTERM"):
        signal.signal(signal.SIGTERM, stop)


def record_shared_memory(directory: Path) -> None:
    """Append the name of every shared-memory segment this process creates to `shm.txt` (for the cleanup after a
    kill; the library unlinks them only in a `finally`, R-B7)."""
    from multiprocessing import shared_memory

    original = shared_memory.SharedMemory.__init__
    path = directory / SHM

    def init(
        self: Any, name: Any = None, create: bool = False, size: int = 0, *a: Any, **k: Any
    ) -> None:
        original(self, name, create, size, *a, **k)
        if create:
            with contextlib.suppress(OSError), open(path, "a", encoding="ascii") as handle:
                handle.write(f"{self.name}\n")

    shared_memory.SharedMemory.__init__ = init  # type: ignore[method-assign]


class _WarningFile(logging.Handler):
    """Counts the library's "all acceptance probabilities are zero" warnings (pool children too: one line each)."""

    def __init__(self, path: Path) -> None:
        super().__init__(logging.WARNING)
        self.path = path

    def emit(self, record: logging.LogRecord) -> None:
        try:
            if FALLBACK_WARNING in record.getMessage():
                with open(self.path, "a", encoding="ascii") as handle:
                    handle.write("1\n")
        except Exception:  # noqa: BLE001, S110 - counting is best effort
            pass


def model_facts(path: Path, width_varies: Callable[[str | None], bool]) -> list[dict[str, Any]]:
    """Names and shapes of the `/M{i}` datasets of a PRIOR file (no values beyond `x`)."""
    import h5py
    import numpy as np

    facts = []
    with h5py.File(path, "r") as handle:
        keys = sorted(
            (
                k
                for k in handle
                if k[:1] == "M" and k[1:].isdigit() and isinstance(handle[k], h5py.Dataset)
            ),
            key=lambda k: int(k[1:]),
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


def rename_in_provenance(
    path: Path, python: str, output: str, argument: str = "f_prior_h5"
) -> None:
    """The file is placed under another name (`_2`): its provenance names that one (call text and params)."""
    record = read_provenance(path)
    record["call"] = python
    params = dict(record.get("params", {}))
    params[argument] = output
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


def _check_out(raw: dict[str, Any]) -> Path:
    out = Path(raw["out"])
    if not out.is_absolute() or "\x00" in str(out) or os.path.lexists(out):
        raise ValueError("bad output path")
    return out


def _call_library(function: Callable[..., Any], **kwargs: Any) -> Any:
    try:
        return function(**kwargs)
    except (MemoryError, KeyboardInterrupt):
        raise
    except Exception as exc:  # noqa: BLE001 - reported as the library's own message
        raise LibraryFailed(f"{type(exc).__name__}: {exc}") from None


def run(directory: Path) -> None:
    raw = json.loads((directory / SPEC).read_text())
    if raw["mode"] not in ("run", "preview"):
        raise ValueError("bad mode")
    if raw["module"] == INVERSION:
        run_inversion(directory, raw)
    else:
        run_prior(directory, raw)


def run_prior(directory: Path, raw: dict[str, Any]) -> None:
    from integrate_ui.modules.calls import OUTPUT_ARGUMENT, prepare

    mode = raw["mode"]
    out = _check_out(raw)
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
    progress = ProgressWriter(directory)
    t0 = time.perf_counter()
    np.random.seed(seed)  # immediately before the call: the library draws from numpy's global state
    result = _call_library(
        function, **kwargs, **{OUTPUT_ARGUMENT: str(out)}, showInfo=-1, progress_callback=progress
    )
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
            "phase_seconds": progress.phase_seconds,
        },
    )


def _input_facts(name: str) -> dict[str, Any]:
    """Project-relative name, size and mtime of an input (its link in the working directory)."""
    try:
        info = os.stat(name)
    except OSError:
        return {"name": name, "bytes": None, "mtime": None}
    mtime = datetime.fromtimestamp(info.st_mtime, UTC).isoformat(timespec="seconds")
    return {"name": name, "bytes": info.st_size, "mtime": mtime.replace("+00:00", "Z")}


def _posterior_rows(
    path: Path, indices: list[int]
) -> tuple[list[dict[str, Any]], int, int, list[int]]:
    """Preview rows (T, EV, CHI2, N_UNIQUE, LINE of `indices`), finite `/T` count, `nr`."""
    import h5py
    import numpy as np

    def value(handle: Any, name: str, index: int) -> float | None:
        if name not in handle or not isinstance(handle[name], h5py.Dataset):
            return None
        ds = handle[name]
        if not ds.shape or ds.shape[0] <= index:
            return None
        row = np.asarray(ds[index], dtype=float).ravel()
        number = float(np.nansum(row)) if row.size > 1 else float(row[0]) if row.size else np.nan
        return number if np.isfinite(number) else None

    with h5py.File(path, "r") as handle:
        rows = [
            {
                "index": i,
                "line": value(handle, "LINE", i),
                "T": value(handle, "T", i),
                "EV": value(handle, "EV", i),
                "CHI2": value(handle, "CHI2", i),
                "N_UNIQUE": value(handle, "N_UNIQUE", i),
            }
            for i in indices
        ]
        t = np.asarray(handle["T"][:], dtype=float).ravel()
        nr = int(handle["i_use"].shape[1]) if "i_use" in handle else 0
        groups = sorted(int(k[1:]) for k in handle if k[:1] == "M" and k[1:].isdigit())
    return rows, int(np.count_nonzero(np.isfinite(t))), nr, groups


def run_inversion(directory: Path, raw: dict[str, Any]) -> None:
    from integrate_ui.modules.inversion_rejection import OUTPUT_ARGUMENT, RejectionCall

    mode = raw["mode"]
    out = _check_out(raw)
    seed = int(raw["seed"])
    call = RejectionCall.from_json(raw["call"]).with_seed(seed)
    python = call.python()
    if mode == "run" and python != raw.get("python"):
        raise ValueError("the call differs from the server's text")
    for name in (call.data, call.prior):  # the server laid them as links in the working directory
        if not os.path.isfile(name):
            raise ValueError("an input file is missing")

    import numpy as np

    kwargs = call.library_kwargs()
    if "ip_range" in kwargs:
        kwargs["ip_range"] = np.asarray(list(kwargs["ip_range"]), dtype=np.int64)
    device = None
    jax_version = None
    if call.backend == "jax":
        import jax  # BEFORE the seed: importing jax draws numbers from numpy's global state (R-U12)

        jax_version = jax.__version__
        device = str(jax.devices()[0].platform)
    import integrate

    from integrate_ui.adapter.library import library_info

    record_shared_memory(directory)
    logging.getLogger("integrate").addHandler(_WarningFile(directory / WARNINGS))
    started = _now()
    progress = ProgressWriter(directory, default_phase="sampling")
    t0 = time.perf_counter()
    np.random.seed(seed)  # immediately before the call
    result = _call_library(
        integrate.integrate_rejection,
        **kwargs,
        **{OUTPUT_ARGUMENT: str(out)},
        showInfo=-1,
        console_progress=False,
        progress_callback=progress,
    )
    library_seconds = time.perf_counter() - t0
    if result is None or not out.is_file():
        raise ValueError("the library wrote no file")
    if mode == "run":
        info = library_info()
        run_facts = call.provenance_run()
        run_facts["inputs"] = {
            "f_data_h5": _input_facts(call.data),
            "f_prior_h5": _input_facts(call.prior),
        }
        run_facts["jax_version"] = jax_version
        run_facts["device"] = device
        params = {
            name: (list(value) if name == "ip_range" else value)
            for name, value in call.library_kwargs().items()
        }
        write_provenance(
            out,
            {
                "schema": PROVENANCE_SCHEMA,
                "module": call.module_id,
                "call": python,
                "params": {**params, OUTPUT_ARGUMENT: call.output},
                "seed": seed,
                "integrate_version": info.version,
                "integrate_git_sha": info.git_sha,
                "app_version": str(raw.get("app_version", "")),
                "started": started,
                "finished": _now(),
                "run": run_facts,
            },
        )
    indices = list(call.subset) if mode == "preview" and call.subset is not None else []
    rows, n_inverted, nr, groups = _posterior_rows(out, indices)
    try:
        fallback = len((directory / WARNINGS).read_text().splitlines())
    except OSError:
        fallback = 0
    _write_json(
        directory / META,
        {
            "library_seconds": library_seconds,
            "file_bytes": out.stat().st_size,
            "peak_memory_bytes": _peak_memory(),
            "models": [],
            "phase_seconds": progress.phase_seconds,
            "soundings": rows,
            "n_inverted": n_inverted,
            "nr": nr,
            "post_models": groups,
            "device": device,
            "fallback_soundings": fallback,
        },
    )


def main(argv: list[str]) -> int:
    if len(argv) != 1:
        print("usage: module_worker <private dir>", file=sys.stderr)
        return EXIT_ERROR
    directory = Path(argv[0])
    install_stop_handler()
    try:
        run(directory)
    except KeyboardInterrupt:
        print("stopped", file=sys.stderr)
        return EXIT_STOPPED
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
