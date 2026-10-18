"""Shared fixtures for backend tests."""

import importlib
from collections.abc import Callable, Iterator

import pytest
from integrate_ui.adapter.library import library_info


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
