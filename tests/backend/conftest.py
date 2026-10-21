"""Shared fixtures for backend tests."""

import importlib
import sys
from collections.abc import Callable, Iterator
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from integrate_ui.adapter import query_job
from integrate_ui.adapter.library import library_info
from integrate_ui.api.app import create_app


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
