"""Lazy, cached access to the INTEGRATE library.

Importing `integrate` pulls in jax and friends, which takes seconds, so it happens on the first
`library_info()` call rather than at import time. A broken or missing library degrades to an
"unavailable" report instead of crashing the app.
"""

import functools
import importlib
import importlib.metadata
import subprocess
from dataclasses import dataclass
from pathlib import Path
from typing import Literal

LIBRARY_MODULE = "integrate"
LIBRARY_DISTRIBUTION = "integrate-module"


@dataclass(frozen=True)
class LibraryInfo:
    status: Literal["ok", "unavailable"]
    version: str | None
    path: str | None
    git_sha: str | None
    public_names: int | None
    error: str | None


def _git_sha(checkout: Path) -> str | None:
    """HEAD of the git checkout the library was loaded from, or None if it is not one."""
    if not (checkout / ".git").exists():
        return None
    try:
        result = subprocess.run(
            ["git", "-C", str(checkout), "rev-parse", "HEAD"],
            capture_output=True,
            text=True,
            timeout=10,
            check=True,
        )
    except (OSError, subprocess.SubprocessError):
        return None
    return result.stdout.strip() or None


@functools.cache
def library_info() -> LibraryInfo:
    try:
        module = importlib.import_module(LIBRARY_MODULE)
        package_dir = Path(module.__file__).resolve().parent
        return LibraryInfo(
            status="ok",
            version=importlib.metadata.version(LIBRARY_DISTRIBUTION),
            path=str(package_dir),
            git_sha=_git_sha(package_dir.parent),
            public_names=sum(1 for name in dir(module) if not name.startswith("_")),
            error=None,
        )
    except Exception as exc:  # noqa: BLE001 - any failure must degrade, never crash the app
        return LibraryInfo(
            status="unavailable",
            version=None,
            path=None,
            git_sha=None,
            public_names=None,
            error=f"{type(exc).__name__}: {exc}",
        )
