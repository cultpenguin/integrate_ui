"""Shared fixtures for backend tests."""

import importlib
import os
import shutil
import sys
import time
from collections.abc import Callable, Iterator
from pathlib import Path
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from integrate_ui.adapter import query_job, render
from integrate_ui.adapter.library import library_info
from integrate_ui.api.app import create_app
from integrate_ui.jobs import module_jobs


@pytest.fixture(scope="session")
def font_cache_seed(tmp_path_factory: pytest.TempPathFactory) -> Path:
    """A directory holding matplotlib's font cache, built once per test process.

    Every worker process of the product gets a fresh private `MPLCONFIGDIR`, and matplotlib then rebuilds
    its font list (2 to 4 s, more under load) before the library import is done. Tests that start workers
    would spend most of their time on that, so the fixture below lays this cache into the private directory.
    """
    font_manager = importlib.import_module(
        "matplotlib.font_manager"
    )  # builds the cache when absent
    cache = Path(importlib.import_module("matplotlib").get_cachedir())
    seed = tmp_path_factory.mktemp("font_cache_seed")
    for name in cache.glob("fontlist-v*.json"):
        shutil.copy(name, seed / name.name)
    assert font_manager.fontManager.ttflist, "no fonts found"
    return seed


# The workers run with a scrubbed environment, so the thread limit of the BLAS library has to be set from
# inside the process, before numpy is imported. Each worker otherwise starts one busy thread per CPU
# thread of the machine: 3.5 s of CPU instead of 0.8 s for the library import, and a parallel test run
# spends most of its time on those threads.
LAUNCH_LIMITED = (
    "import os, runpy, sys\n"
    "os.environ['OPENBLAS_NUM_THREADS'] = os.environ['OMP_NUM_THREADS'] = '1'\n"
    "module = sys.argv.pop(1)\n"
    "runpy.run_module(module, run_name='__main__', alter_sys=True)\n"
)


def limited(real: Callable[..., list[str]]) -> Callable[..., list[str]]:
    """`real` (a `worker_argv`) with the worker started by `-c LAUNCH_LIMITED <module>` instead of `-m <module>`."""

    def argv(*args: object, **kwargs: object) -> list[str]:
        command = real(*args, **kwargs)
        if command[:2] == [sys.executable, "-m"]:
            return [sys.executable, "-c", LAUNCH_LIMITED, *command[2:]]
        return command

    return argv


@pytest.fixture(autouse=True)
def _cheap_worker_start(monkeypatch: pytest.MonkeyPatch, font_cache_seed: Path) -> None:
    """Real workers start cheaply in tests: font cache in their private `MPLCONFIGDIR`, one BLAS thread (above).

    The environment each function returns is unchanged: the wrapper only fills the directory it names.
    Tests that substitute a fake worker (`fake` here, `Fake` of `test_figure_api`) do so after this.
    """

    def warmed(real: Callable[..., dict[str, str]]) -> Callable[..., dict[str, str]]:
        def environment(config_dir: Path, *args: Any, **kwargs: Any) -> dict[str, str]:
            config_dir.mkdir(parents=True, exist_ok=True)
            for name in font_cache_seed.iterdir():
                if not (config_dir / name.name).exists():
                    shutil.copy(name, config_dir / name.name)
            return real(config_dir, *args, **kwargs)

        return environment

    monkeypatch.setattr(query_job, "worker_environment", warmed(query_job.worker_environment))
    monkeypatch.setattr(render, "_environment", warmed(render._environment))
    monkeypatch.setattr(query_job, "worker_argv", limited(query_job.worker_argv))
    monkeypatch.setattr(render, "worker_argv", limited(render.worker_argv))
    monkeypatch.setattr(module_jobs, "worker_argv", limited(module_jobs.worker_argv))


@pytest.fixture(scope="session")
def build_once(
    tmp_path_factory: pytest.TempPathFactory,
) -> Callable[[str, Callable[[Path], None]], Path]:
    """`build_once(name, build)`: a read-only fixture folder made by `build(folder)` once per test run.

    Without pytest-xdist this is a folder of this process. With it, the folders of all workers are
    one folder under the run's shared temporary root: the first worker to ask builds it while the others
    wait for it, so an expensive fixture (a posterior written by the library) is built once, not once
    per worker. Callers must not change the folder (copy from it).
    """
    own = tmp_path_factory.getbasetemp()
    shared = own.parent if os.environ.get("PYTEST_XDIST_WORKER") else None

    def build_once(name: str, build: Callable[[Path], None]) -> Path:
        if shared is None:
            folder = tmp_path_factory.mktemp(name)
            build(folder)
            return folder
        folder, lock = shared / f"once-{name}", shared / f"once-{name}.lock"
        done, failed = shared / f"once-{name}.done", shared / f"once-{name}.failed"
        deadline = time.monotonic() + 900
        while not done.exists():
            if failed.exists():
                pytest.fail(f"another worker could not build the fixture {name!r}")
            try:
                lock.mkdir()  # atomic: the one that creates it builds
            except FileExistsError:
                if time.monotonic() > deadline:
                    pytest.fail(f"timed out waiting for the fixture {name!r}")
                time.sleep(0.2)
                continue
            try:
                folder.mkdir()
                build(folder)
            except BaseException:
                failed.touch()
                raise
            done.touch()
        return folder

    return build_once


@pytest.fixture(autouse=True)
def _isolated_library_cache() -> Iterator[None]:
    """`library_info` is cached process-wide; never let one test's result leak into another."""
    library_info.cache_clear()
    yield
    library_info.cache_clear()


@pytest.fixture
def count_library_imports(monkeypatch: pytest.MonkeyPatch) -> Callable[[], int]:
    """Count `import_module("integrate")` calls while delegating to the real import."""
    real_import_module = importlib.import_module
    calls: list[str] = []

    def counting_import_module(name: str, package: str | None = None):
        if name == "integrate":
            calls.append(name)
        return real_import_module(name, package)

    monkeypatch.setattr(importlib, "import_module", counting_import_module)
    return lambda: len(calls)


@pytest.fixture
def library_import_fails(monkeypatch: pytest.MonkeyPatch) -> None:
    """Make importing the `integrate` library raise `ImportError("jax missing")`."""
    real_import_module = importlib.import_module

    def failing_import_module(name: str, package: str | None = None):
        if name == "integrate":
            raise ImportError("jax missing")
        return real_import_module(name, package)

    monkeypatch.setattr(importlib, "import_module", failing_import_module)


@pytest.fixture
def make_app() -> Callable[..., FastAPI]:
    """`create_app` (arguments pass through)."""

    def make(web_dist: Path | None = None, **kwargs: object) -> FastAPI:
        return create_app(web_dist, **kwargs)  # type: ignore[arg-type]

    return make


@pytest.fixture
def make_client() -> Callable[..., TestClient]:
    """A `TestClient` for `app` (no authentication exists)."""

    def make(app: FastAPI, base_url: str = "http://localhost") -> TestClient:
        return TestClient(app, base_url=base_url)

    return make


FAKE_HEAD = "import json, os, signal, subprocess, sys, time\nimport numpy as np\nfrom pathlib import Path\nd = Path(sys.argv[1])\n"


@pytest.fixture
def fake(monkeypatch: pytest.MonkeyPatch) -> Callable[[str], None]:
    """Substitute the worker command line by a script (the module name `query_worker` is the real one)."""

    def use(body: str) -> None:
        monkeypatch.setattr(
            query_job,
            "worker_argv",
            lambda private: [sys.executable, "-c", FAKE_HEAD + body, str(private)],
        )

    return use
