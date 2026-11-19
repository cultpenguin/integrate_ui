"""Test session setup shared by all tests: a thread limit for the BLAS library and the order of a parallel run."""

import os
import sys

import pytest

# Every process that imports numpy otherwise starts one busy thread per CPU thread, and a parallel run
# (`pytest -n auto`) starts a dozen such processes plus a worker process per library job: most of the CPU
# time of the whole suite went into those threads. Set before numpy is imported (child processes inherit
# it; the product's own workers get the same limit from `tests/backend/conftest.py`). A value from the
# caller's environment wins.
for _name in ("OPENBLAS_NUM_THREADS", "OMP_NUM_THREADS"):
    os.environ.setdefault(_name, "1")


def pytest_runtest_setup(item):
    """`posix_only` tests (FIFOs, Unix sockets, process groups, /proc, POSIX permissions) do not run on Windows."""
    if sys.platform == "win32" and any(item.iter_markers("posix_only")):
        pytest.skip("POSIX only")


def pytest_collection_modifyitems(config, items):
    """Under pytest-xdist, start the slow tests and the grouped ones first.

    The scheduler hands tests out in collection order; with the slow ones last, one of them is often
    still running alone when the others are done. The order is a stable sort, the same in every worker,
    and the tests are order-independent (nothing is shared but read-only fixtures), so nothing else changes.
    A plain run (no `-n`) keeps the file order.
    """
    if getattr(config.option, "dist", "no") == "no" and not hasattr(config, "workerinput"):
        return
    items.sort(
        key=lambda item: not any(item.iter_markers(name) for name in ("slow", "xdist_group"))
    )
