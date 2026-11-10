"""Fixtures shared by the golden tests: `isolated`, which builds a library project in a fresh process
(golden_isolation.py says why)."""

from __future__ import annotations

import sys
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest

# importable by name here and in the spawned child (spawn sends `sys.path`); not as `tests.golden...`: a
# third-party package named `tests` in site-packages shadows the folder
sys.path.insert(0, str(Path(__file__).resolve().parent))

from golden_isolation import run_isolated


@pytest.fixture(scope="session")
def isolated() -> Callable[[Callable[[], Any]], Any]:
    """`isolated(make_x.build)`: the build in a fresh `spawn` process, its result pickled back."""
    return run_isolated
