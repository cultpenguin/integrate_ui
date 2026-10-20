"""Shared fixtures for backend tests."""

import importlib
from collections.abc import Callable, Iterator
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from integrate_ui.adapter.library import library_info
from integrate_ui.api.app import create_app

# A fixed, valid (16-128 characters of [A-Za-z0-9._~-]) token for tests only; real launches use a random one.
TEST_TOKEN = "test-token-0123456789abcdef"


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
def token() -> str:
    """The fixed token every test app is built with."""
    return TEST_TOKEN


@pytest.fixture
def auth_headers(token: str) -> dict[str, str]:
    return {"authorization": f"Bearer {token}"}


@pytest.fixture
def make_app(token: str) -> Callable[..., FastAPI]:
    """`create_app` with the fixed test token (other arguments pass through)."""

    def make(web_dist: Path | None = None, **kwargs: object) -> FastAPI:
        return create_app(web_dist, token=token, **kwargs)  # type: ignore[arg-type]

    return make


@pytest.fixture
def make_client(auth_headers: dict[str, str]) -> Callable[..., TestClient]:
    """A `TestClient` that sends the test token on every request (`authorised=False`: it sends none).

    A header given on a single request still wins, so a test can override or add one.
    """

    def make(
        app: FastAPI, base_url: str = "http://localhost", *, authorised: bool = True
    ) -> TestClient:
        return TestClient(app, base_url=base_url, headers=auth_headers if authorised else None)

    return make
