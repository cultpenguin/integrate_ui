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

PATH_PLACEHOLDER = "<path>"
_MAX_LINE_CHARS = 4096  # bounds the work whatever an exception message holds

# Where an absolute path starts: `file://`, a drive (`C:\\`, `C:/`), UNC (`\\\\host`), `/x` (also `//host/share`)
# and `~/x`, `~user/x`. A `/` that follows a word character, `.`, `:` or another `/` is not a start, so `a/b`,
# `1/2`, `./x`, `../x` and `https://host/x` stay as they are.
_PATH_START = re.compile(
    r"file://"
    r"|(?<![\w:])[A-Za-z]:[\\/]"
    r"|\\\\"
    r"|(?<![\w.~:/\\<>])(?:/(?=\S)|~[\w.-]*/)"
)
# A path opened by one of these (right before its start) ends at the matching closer, which is kept. The
# closer only counts when followed by the end, whitespace or punctuation, so a quote inside a name does not end it.
_CLOSERS = {
    "'": re.compile(r"'(?=[\s,;:.)\]}!?]|$)"),
    '"': re.compile(r'"(?=[\s,;:.)\]}!?]|$)'),
    "`": re.compile(r"`(?=[\s,;:.)\]}!?]|$)"),
    "(": re.compile(r"\)(?=[\s,;:.)\]}!?]|$)"),
    "[": re.compile(r"\](?=[\s,;:.)\]}!?]|$)"),
    "{": re.compile(r"\}(?=[\s,;:.)\]}!?]|$)"),
}


def _redact_paths(line: str) -> str:
    out: list[str] = []
    pos = 0
    while (match := _PATH_START.search(line, pos)) is not None:
        start = match.start()
        out.append(line[pos:start])
        out.append(PATH_PLACEHOLDER)
        closer = _CLOSERS.get(line[start - 1]) if start > 0 else None
        found = closer.search(line, match.end()) if closer else None
        pos = found.start() if found else len(line)  # no closer: to the end of the line
    out.append(line[pos:])
    return "".join(out)


def _truncate(message: str) -> str:
    """At most `MAX_ERROR_CHARS` characters; a `<path>` placeholder is dropped whole rather than cut."""
    if len(message) <= MAX_ERROR_CHARS:
        return message
    cut = MAX_ERROR_CHARS - 1
    for match in re.finditer(re.escape(PATH_PLACEHOLDER), message):
        if match.start() < cut < match.end():
            cut = match.start()
            break
    return message[:cut] + "\u2026"


def sanitize_error_text(text: str) -> str:
    """The first line of `text` with every absolute filesystem path replaced by `<path>`, at most 300 characters.

    Used for the `error` that `/api/health` shows: a library error must not tell a client where the library or the
    user's files live. A path starts at `/x`, `//host`, `X:\\` or `X:/`, `\\\\`, `~/` or `file://`. If a quote,
    parenthesis, bracket or backtick opens right before it, it ends at the matching closer (kept); otherwise it
    ends at the end of the line. That over-redacts (`open /a b/c failed` becomes `open <path>`), which is the safe
    failure: paths with spaces cannot be told apart from prose. URLs and relative forms are left alone. The full,
    unsanitised detail is logged (stderr), never returned.
    """
    lines = text.strip().splitlines()
    line = lines[0][:_MAX_LINE_CHARS] if lines else ""
    return _truncate(_redact_paths(line))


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
