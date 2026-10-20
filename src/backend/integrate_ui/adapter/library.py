"""Lazy, cached access to the INTEGRATE library.

Importing `integrate` pulls in jax and friends, which takes seconds, so it happens on the first
`library_info()` call rather than at import time. A broken or missing library degrades to an
"unavailable" report instead of crashing the app.
"""

import functools
import importlib
import importlib.metadata
import logging
import re
import subprocess
from dataclasses import dataclass
from pathlib import Path
from typing import Literal

LIBRARY_MODULE = "integrate"
LIBRARY_DISTRIBUTION = "integrate-module"

logger = logging.getLogger("integrate_ui.adapter")

MAX_ERROR_CHARS = 300

# Absolute filesystem paths, most specific first. Quoted paths may contain spaces, so a quoted path is replaced
# as a whole; an unquoted one ends at whitespace (a path with spaces in an unquoted message keeps its tail).
_PATH_CHARS = r"""[^\s'"()<>]+"""
_PATH_PATTERNS = (
    re.compile(r"file://" + _PATH_CHARS),
    # quoted: '/a b/c', "C:\\a b\\c", '\\\\host\\share\\f'
    re.compile(r"""(['"])(?:[A-Za-z]:[\\/]|\\\\|/)[^'"]*\1"""),
    re.compile(r"(?<![\w:])[A-Za-z]:[\\/]" + _PATH_CHARS),  # C:\a\b, C:/a/b
    re.compile(r"\\\\" + _PATH_CHARS),  # UNC \\host\share
    re.compile(r"(?<![\w.~:/\\<>])/" + _PATH_CHARS),  # /a/b and //host/share
    re.compile(r"(?<![\w.~:/\\<>])~[\w.-]*/" + _PATH_CHARS),  # ~/a, ~user/a
)


def sanitize_error_text(text: str) -> str:
    """The first line of `text`, with every absolute filesystem path replaced by `<path>`, at most 300 characters.

    Used for the `error` that `/api/health` shows: a library error must not tell a client where the library or the
    user's files live. Covers POSIX and Windows drive paths, UNC paths, `file://` URLs, `~` paths and quoted paths.
    Limitation: an unquoted path that contains spaces keeps the part after its first space. The full, unsanitised
    detail is logged (stderr), never returned.
    """
    lines = text.strip().splitlines()
    message = lines[0] if lines else ""
    for pattern in _PATH_PATTERNS:
        message = pattern.sub(_replace_path, message)
    if len(message) > MAX_ERROR_CHARS:
        message = message[: MAX_ERROR_CHARS - 1] + "\u2026"
    return message


def _replace_path(match: re.Match[str]) -> str:
    quote = match.group(1) if match.re.groups else ""
    return f"{quote}<path>{quote}"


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
    except Exception as exc:  # any failure must degrade, never crash the app
        # The full detail (it may contain paths) goes to the log on stderr, never into the API response.
        logger.warning(
            "the INTEGRATE library is unavailable: %s", type(exc).__name__, exc_info=True
        )
        return LibraryInfo(
            status="unavailable",
            version=None,
            path=None,
            git_sha=None,
            public_names=None,
            error=f"{type(exc).__name__}: {sanitize_error_text(str(exc))}",
        )
