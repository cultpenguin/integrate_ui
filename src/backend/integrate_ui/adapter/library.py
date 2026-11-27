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

# Candidate path starts. `file://`, a UNC `\\\\` and a drive (`C:\\`, `C:/`; not after a word character) always
# start a path. A `/` (not the last character) or a `~name/` is only a candidate: `_starts_path` looks at what
# precedes it, because `a/b`, `1/2`, `./x`, `../x` and `https://host/x` are not paths.
_PATH_CANDIDATE = re.compile(r"file://|(?<!\w)[A-Za-z]:[\\/]|\\\\|/(?=\S)|~[\w.-]*/")
_SCHEME = re.compile(r"[A-Za-z][A-Za-z0-9+.-]*")


def _starts_path(line: str, match: re.Match[str]) -> bool:
    """Does the candidate at `match` start an absolute path, given the text before it?

    Glued to punctuation counts (`Error:/home/u`, `<m>/home/u`, `a\\/home/u`, `x.../home/u`, `Error:~/s`); a word
    character, another `/` or a `~` before a slash means it is a fraction, a relative path or a longer one.
    """
    text, i = match.group(), match.start()
    if text[0] not in "/~" or i == 0:
        return True
    prev = line[i - 1]
    if prev.isalnum() or prev == "_" or prev in "/~" and text[0] == "/":
        return False
    if text[0] == "~":
        return prev != "/"
    if (
        prev == "."
    ):  # `./x`, `../x` (a dot run of one or two, not after a word character) is relative
        j = i - 1
        while j > 0 and line[j - 1] == ".":
            j -= 1
        before = line[j - 1] if j > 0 else ""
        return i - j > 2 or before.isalnum() or before == "_"
    if prev == ":" and line.startswith("//", i):  # `scheme://...` is a URL, `scheme:/x` is a path
        k = i - 1
        while k > 0 and (line[k - 1].isalnum() or line[k - 1] in "+.-"):
            k -= 1
        return _SCHEME.fullmatch(line, k, i - 1) is None
    return True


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
    search_from = pos
    while (match := _PATH_CANDIDATE.search(line, search_from)) is not None:
        if not _starts_path(line, match):
            search_from = match.start() + 1
            continue
        start = match.start()
        out.append(line[pos:start])
        out.append(PATH_PLACEHOLDER)
        closer = _CLOSERS.get(line[start - 1]) if start > 0 else None
        found = closer.search(line, match.end()) if closer else None
        pos = search_from = (
            found.start() if found else len(line)
        )  # no closer: to the end of the line
    out.append(line[pos:])
    return "".join(out)


def _truncate(message: str, limit: int = MAX_ERROR_CHARS) -> str:
    """At most `limit` characters; a `<path>` placeholder is dropped whole rather than cut."""
    if len(message) <= limit:
        return message
    cut = limit - 1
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


MAX_DETAIL_CHARS = 500
_MAX_DETAIL_INPUT = 16384  # bounds the work whatever an exception message holds
_TRACEBACK = "Traceback (most recent call last)"


# HDF5 object names of the library's files (`/M1/Median`, `/D2`, `/UTMX`): not filesystem paths, kept in a detail
_HDF5_OBJECT = re.compile(
    r"(?<![\w/~.:\\])/(?:[MD]\d{1,3}(?:/[A-Za-z_]\w{0,63})?|UTMX|UTMY|ELEVATION|LINE|i_use|EV|EV_post|CHI2"
    r"|T|N_UNIQUE)(?![\w/\\]|\.\w)"
)


def _redact_detail_line(line: str) -> str:
    kept: list[str] = []

    def hold(match: re.Match[str]) -> str:
        kept.append(match.group())
        return f"\x00{len(kept) - 1}\x00"

    redacted = _redact_paths(_HDF5_OBJECT.sub(hold, line.replace("\x00", "")))
    return re.sub(r"\x00(\d+)\x00", lambda m: kept[int(m.group(1))], redacted)


def redact_paths_lines(text: str) -> str:
    """`text` with every absolute path in each line replaced by `<path>` as `library_error_detail` does (the HDF5
    object names of the library's files kept); unlike it, the lines stay lines and nothing is cut."""
    return "\n".join(_redact_detail_line(line) for line in text.splitlines())


def library_error_detail(text: str, limit: int = MAX_DETAIL_CHARS) -> str:
    """The text of a library exception (`"ValueError: ..."`) made safe to show a client: one line.

    Everything from a `Traceback (most recent call last)` on is dropped, every absolute path in each line is
    replaced by `<path>` (as `sanitize_error_text`) except the HDF5 object names of the library's files
    (`/M1/Median`, `/D2`, `/UTMX`, ...), the lines are joined with single spaces and the result is at most `limit`
    characters (a cut ends in an ellipsis; a `<path>` is never cut in half). Applying it twice gives the same text.
    """
    text = text[:_MAX_DETAIL_INPUT].split(_TRACEBACK, 1)[0]
    lines = [_redact_detail_line(line[:_MAX_LINE_CHARS]) for line in text.splitlines()]
    return _truncate(" ".join(" ".join(lines).split()), limit)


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
