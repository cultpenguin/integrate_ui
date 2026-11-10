"""Shared fixtures of the data region golden tests: ONE build of the library project per worker.

`test_region_reference.py` (the region routes against the library) and `test_data_plot_reference.py` (the one data
plot's requests against `plot_data_prior_post` and the files) read the same build. Both modules are in the
`golden_data_region` xdist group, so a parallel run builds it once, on one worker.
"""

from __future__ import annotations

import json
from typing import Any

import make_region_reference as mrr
import pytest


@pytest.fixture(scope="session")
def committed() -> dict[str, Any]:
    return json.loads(mrr.REFERENCE.read_text(encoding="utf-8"))


@pytest.fixture(scope="session")
def build(isolated) -> mrr.Build:
    return isolated(mrr.build)  # a fresh process (tests/golden/conftest.py)


@pytest.fixture(scope="session")
def fresh(build: mrr.Build) -> dict[str, Any]:
    return json.loads(mrr.dumps(build.reference))
