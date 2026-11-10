"""Isolation of the golden builds: each library project is built in a fresh Python process.

A build seeds numpy's GLOBAL random state (`np.random.seed`) before each library call that draws, as the library
draws from it. Anything else that touches that state between the seed and the draw changes the answer, and some of
it happens once per process only. Found 2026-11-10: with `REJECTION_BACKEND=jax` in the environment the library's
inversion takes the jax backend, and the first one in a process imports jax, whose
`jax._src.clusters.k8s_cluster` draws `np.random.rand(5)` at import (a default argument). Only the first build of a
pytest process paid those five draws, so the explore_region build gave other posteriors after the data_region build
had run in the same worker, and the committed references (written with that variable set) did not match a run
without it (CI). The generators now pass `backend="numpy"`, so the references no longer depend on the environment,
and `run_isolated` runs each build in a fresh interpreter, so no state of one build (numpy's global random state,
matplotlib, module-level caches of the library or of the app, the working directory) can reach another, whatever
the worker ran before.

A plain subprocess, not `multiprocessing`: the library's entry points return without doing anything outside the
main process (`multiprocessing.current_process().name != 'MainProcess'`, e.g. `integrate_rejection`). The child
gets the parent's `sys.path` and the warning filters in force when the build is asked for (pytest's `-W error`
included), so a warning still fails the build as it did in-process. Its result comes back pickled.
"""

from __future__ import annotations

import pickle
import subprocess
import sys
import tempfile
import warnings
from collections.abc import Callable
from pathlib import Path
from typing import TypeVar

T = TypeVar("T")

_CHILD = """
import importlib, pickle, sys, warnings
with open(sys.argv[1], "rb") as f:
    job = pickle.load(f)
sys.path[:0] = job["path"]
warnings.resetwarnings()
for action, message, category, module, lineno in reversed(job["filters"]):
    warnings.filterwarnings(
        action,
        message=getattr(message, "pattern", message) or "",
        category=category,
        module=getattr(module, "pattern", module) or "",
        lineno=lineno,
    )
result = getattr(importlib.import_module(job["module"]), job["name"])()
with open(job["out"], "wb") as f:
    pickle.dump(result, f, protocol=pickle.HIGHEST_PROTOCOL)
"""


def run_isolated(fn: Callable[[], T]) -> T:
    """`fn()` in a fresh interpreter; its result is pickled back. `fn` is a module-level function of a module the
    child can import from the parent's `sys.path` (the generators: pytest puts their folders on it)."""
    with tempfile.TemporaryDirectory(prefix="golden-build-") as tmp:
        job = Path(tmp) / "job.pickle"
        out = Path(tmp) / "result.pickle"
        with job.open("wb") as f:
            pickle.dump(
                {
                    "path": list(sys.path),
                    "filters": list(warnings.filters),
                    "module": fn.__module__,
                    "name": fn.__qualname__,
                    "out": str(out),
                },
                f,
            )
        done = subprocess.run([sys.executable, "-c", _CHILD, str(job)], check=False)
        if done.returncode != 0:
            raise RuntimeError(
                f"the isolated build {fn.__module__}.{fn.__qualname__} failed (exit {done.returncode}); "
                "its traceback is in the captured output"
            )
        with out.open("rb") as f:
            return pickle.load(f)
