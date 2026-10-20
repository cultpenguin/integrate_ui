"""The adapter is the only place that imports the `integrate` library, and it does so lazily."""

import importlib
import logging
import re
import subprocess
import sys
from collections.abc import Callable

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from integrate_ui.adapter.library import library_info, sanitize_error_text


@pytest.mark.parametrize(
    "module",
    [
        "integrate_ui.adapter",
        "integrate_ui.adapter.library",
        "integrate_ui.api.app",
        "integrate_ui.cli",
    ],
)
def test_import_is_lazy(module: str):
    code = (
        f"import {module}, sys; "
        "assert 'integrate' not in sys.modules, 'integrate was imported eagerly'"
    )
    result = subprocess.run(
        [sys.executable, "-I", "-c", code],
        check=False,
        capture_output=True,
        text=True,
    )
    assert result.returncode == 0, result.stderr


def test_library_info_ok():
    info = library_info()

    assert info.status == "ok"
    assert info.version == "1.0.0"
    assert info.public_names is not None and info.public_names > 100
    assert info.error is None
    assert info.path is not None
    assert info.git_sha is None or re.fullmatch(r"[0-9a-f]{40}", info.git_sha)


def test_library_info_cached(count_library_imports: Callable[[], int]):
    first = library_info()
    second = library_info()

    assert first is second
    assert count_library_imports() == 1


@pytest.mark.usefixtures("library_import_fails")
def test_library_info_unavailable():
    info = library_info()

    assert info.status == "unavailable"
    assert info.error is not None and "jax missing" in info.error
    assert info.version is None
    assert info.path is None
    assert info.git_sha is None
    assert info.public_names is None


# --- the unavailable-library error text never carries an absolute path (ADR-0009) -----------------------

LEAKY_MESSAGES = [
    ("cannot open /home/u/x/y.py", "/home/u"),
    ("cannot open C:\\Users\\u\\x.py", "Users"),
    ("cannot open C:/Users/u/x.py", "Users"),
    ("cannot open \\\\host\\share\\f", "share"),
    ("cannot open //host/share/f", "share"),
    ("cannot open file:///home/u/x", "/home/u"),
    ("cannot open 'C:\\Program Files\\u\\x.py'", "Program"),
    ('cannot open "/home/my user/x y.py"', "my user"),
    ("cannot open ~/lib/integrate", "lib/integrate"),
    (
        "cannot import name 'x' from 'integrate' (/home/u/lib/integrate/__init__.py)",
        "/home/u",
    ),
    ("cannot import name 'x' from '/home/u/lib/integrate/__init__.py'", "/home/u"),
    ("No such file or directory: '/home/u/x'", "/home/u"),
    ("(/home/u/a.py:12)", "/home/u"),
]


@pytest.mark.parametrize(("message", "secret"), LEAKY_MESSAGES)
def test_sanitize_removes_absolute_paths(message: str, secret: str):
    cleaned = sanitize_error_text(message)

    assert secret not in cleaned
    assert "<path>" in cleaned
    assert cleaned.startswith(("cannot", "No such", "("))


def test_sanitize_keeps_context_around_the_path():
    cleaned = sanitize_error_text(
        "cannot import name 'x' from 'integrate' (/home/u/lib/integrate/__init__.py)"
    )

    assert cleaned == "cannot import name 'x' from 'integrate' (<path>)"


def test_sanitize_keeps_only_the_first_line():
    cleaned = sanitize_error_text("first line\nsecond line /home/u/x\r\nthird")

    assert cleaned == "first line"


def test_sanitize_truncates_to_300_characters():
    cleaned = sanitize_error_text("x" * 1000)

    assert len(cleaned) == 300


def test_sanitize_leaves_a_message_without_paths_readable():
    for message in (
        "jax missing",
        "No module named 'jax'",
        "either/or and 1/2 are fine",
        "see https://example.org/docs for details",
        "",
    ):
        assert sanitize_error_text(message) == message


def test_sanitize_is_idempotent():
    once = sanitize_error_text("from '/home/u/x' and C:\\a\\b")

    assert sanitize_error_text(once) == once


@pytest.fixture
def library_import_fails_with_paths(monkeypatch: pytest.MonkeyPatch) -> None:
    real_import_module = importlib.import_module

    def failing(name: str, package: str | None = None):
        if name == "integrate":
            raise ImportError(
                "cannot import name 'x' from 'integrate' (/home/u/lib/integrate/__init__.py)\n"
                "second line C:\\Users\\u\\x.py"
            )
        return real_import_module(name, package)

    monkeypatch.setattr(importlib, "import_module", failing)


@pytest.mark.usefixtures("library_import_fails_with_paths")
def test_library_error_is_sanitised_and_the_detail_is_logged(caplog: pytest.LogCaptureFixture):
    with caplog.at_level(logging.WARNING, logger="integrate_ui.adapter"):
        info = library_info()

    assert info.status == "unavailable"
    assert info.error == "ImportError: cannot import name 'x' from 'integrate' (<path>)"
    records = [r for r in caplog.records if r.name == "integrate_ui.adapter"]
    assert len(records) == 1 and records[0].levelno == logging.WARNING
    assert records[0].exc_info is not None
    assert "/home/u/lib/integrate/__init__.py" in caplog.text
    assert "C:\\Users\\u\\x.py" in caplog.text


@pytest.mark.usefixtures("library_import_fails_with_paths")
def test_health_error_has_no_absolute_path(
    make_app: Callable[..., FastAPI], make_client: Callable[..., TestClient]
):
    response = make_client(make_app()).get("/api/health")

    error = response.json()["library"]["error"]
    assert error == "ImportError: cannot import name 'x' from 'integrate' (<path>)"
    for fragment in ("/home", "C:\\", "\\\\", "Users"):
        assert fragment not in error
    assert "/home" not in response.text
