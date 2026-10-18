"""The adapter is the only place that imports the `integrate` library, and it does so lazily."""

import re
import subprocess
import sys
from collections.abc import Callable

import pytest
from integrate_ui.adapter.library import library_info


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
