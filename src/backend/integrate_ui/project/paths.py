"""Project-rooted path resolution (ADR-0009).

A client never names an absolute path. Every route that touches a file takes a *project-relative* path (always
written with `/`) and calls `resolve_inside` (or `ProjectRoot.resolve`) to get the real path to open.

What is rejected, with `InvalidProjectPath` (or its subclass `PathOutsideProject` when the fully resolved real
path leaves the root):

- absolute paths: POSIX (`/x`, `//host/share`), Windows drive (`C:\\x`, `C:/x`), drive-relative (`C:x`, in any
  segment, because joining it would re-root a Windows path), UNC (`\\\\host\\share`), device prefixes (`\\\\?\\`);
- home forms: a path that starts with `~` (`~`, `~/x`, `~user/x`);
- backslashes anywhere. Choice: client paths use `/` only, so a backslash is never a separator and never
  silently becomes one on Windows; rejecting it outright means the same input gives the same answer on every OS;
- NUL and other control characters (Unicode category Cc, and lone surrogates);
- a `..` segment, and any segment made only of dots and spaces (`...`, `.. `): Windows folds them;
- empty segments. Choice: `a//b` is rejected (it is almost always a client bug); the one tolerated empty
  segment is the trailing slash (`a/b/` equals `a/b`; the slash does not force "directory");
- Windows reserved device names (`CON`, `PRN`, `AUX`, `NUL`, `COM1-9`, `LPT1-9`, `CONIN$`, `CONOUT$`; any case,
  with or without an extension or trailing dots and spaces), on every platform, so behaviour does not depend on
  the host OS;
- segments longer than 255 characters (or 255 UTF-8 bytes, the usual file-system limit) and paths longer than
  4096 characters. Never a 500: too long is an `InvalidProjectPath`.

`.` segments are tolerated and dropped (`./a`, `a/./b`). `""` and `"."` resolve to the root itself (R47).

Percent escapes and Unicode look-alikes (`%2e%2e`, the fullwidth full stop) are ordinary characters here: the API
layer decodes the URL before calling, and this module never decodes or normalises anything.

The candidate is then joined to the REAL root (`root.resolve(strict=True)`: the root itself may be a symlink and
the real directory is the reference), resolved with symlinks followed, and must lie inside the real root. Because
the comparison is between two fully resolved paths (and goes through `os.path.normcase`), a symlink to a file or
directory outside, a chain of links, a dangling link pointing out, a relative link that climbs out, and case
differences on a case-insensitive file system cannot get past it. A symlink loop and a path that goes through a
regular file as if it were a directory are reported as `InvalidProjectPath`.

Limits, stated so nobody assumes more:

- **TOCTOU.** The check and the later `open()` are two steps; a symlink swapped in between is not noticed. A
  single-user local tool accepts that. Code that writes should narrow the gap (open without following symlinks, for
  example `os.O_NOFOLLOW`, or open and then verify with `os.fstat`/`Path.resolve`); this module returns a path
  and cannot open for you.
- Whether the result exists is the caller's concern (a would-be path for a new file is returned as is), but its
  real parent chain is inside the real root.
- Hard links and bind mounts are invisible to path resolution.
"""

import os
import re
import unicodedata
from pathlib import Path, PurePath

MAX_PATH_CHARS = 4096
MAX_SEGMENT_CHARS = 255
MAX_SEGMENT_BYTES = 255

_DRIVE = re.compile(r"[A-Za-z]:")
_RESERVED_DEVICE = re.compile(
    r"(?:CON|PRN|AUX|NUL|COM[1-9\u00b9\u00b2\u00b3]|LPT[1-9\u00b9\u00b2\u00b3]|CONIN\$|CONOUT\$)",
    re.IGNORECASE,
)


class InvalidProjectPath(ValueError):
    """The client-supplied path is malformed, unsafe or cannot be resolved."""


class PathOutsideProject(InvalidProjectPath):
    """The path is well-formed but its resolved real path (symlinks followed) leaves the project root."""


def _segments(relative: str) -> list[str]:
    """Validate the text of `relative` and return its meaningful segments (no `.`, no trailing empty)."""
    if len(relative) > MAX_PATH_CHARS:
        raise InvalidProjectPath("path is too long")
    for char in relative:
        if unicodedata.category(char) in ("Cc", "Cs"):
            raise InvalidProjectPath("path contains a control character")
    if "\\" in relative:
        raise InvalidProjectPath("path must use '/' and contain no backslash")
    if relative.startswith("/"):
        raise InvalidProjectPath("absolute paths are not accepted")
    if relative.startswith("~"):
        raise InvalidProjectPath("home-relative paths are not accepted")

    parts = relative.split("/")
    if parts[-1] == "":  # one trailing slash
        parts.pop()
    segments: list[str] = []
    for part in parts:
        if part == "":
            raise InvalidProjectPath("path contains an empty segment")
        if part == ".":
            continue
        if part == "..":
            raise InvalidProjectPath("'..' is not accepted")
        if len(part) > MAX_SEGMENT_CHARS or len(part.encode("utf-8")) > MAX_SEGMENT_BYTES:
            raise InvalidProjectPath("a path segment is too long")
        if _DRIVE.match(part):
            raise InvalidProjectPath("drive-letter paths are not accepted")
        trimmed = part.rstrip(" .")
        if trimmed == "":
            raise InvalidProjectPath("a path segment consists only of dots or spaces")
        stem = trimmed.split(".", 1)[0].rstrip(" ")
        if _RESERVED_DEVICE.fullmatch(stem):
            raise InvalidProjectPath("reserved device names are not accepted")
        segments.append(part)
    return segments


def validate_relative_path(relative: str) -> list[str]:
    """Check `relative` with the same text rules as `resolve_inside` (no I/O) and return its segments.

    Raises `InvalidProjectPath`. For code that must validate a project-relative path without a root, such as the
    keys of the project manifest. `""` and `"."` give `[]`.
    """
    if not isinstance(relative, str):
        raise InvalidProjectPath("path must be a string")
    return _segments(relative)


def _inside(candidate: Path, real_root: Path) -> bool:
    """Is `candidate` the root or below it? Both are fully resolved; compare case-normalised on Windows."""
    return PurePath(os.path.normcase(candidate)).is_relative_to(
        PurePath(os.path.normcase(real_root))
    )


def _check_resolved_chain(candidate: Path, real_root: Path) -> None:
    """Reject what `Path.resolve(strict=False)` leaves unresolved or cannot be a directory chain.

    A fully resolved path has no symlink component; one that still has one is a symlink loop (non-strict
    resolution returns it untouched). The nearest existing ancestor of a would-be path must be a directory.
    """
    nearest_existing_checked = False
    path = candidate
    while path != real_root and path != path.parent:
        if os.path.islink(path):
            raise InvalidProjectPath("symbolic link loop")
        if not nearest_existing_checked and os.path.lexists(path):
            nearest_existing_checked = True
            if path != candidate and not path.is_dir():
                raise InvalidProjectPath("a parent of the path is not a directory")
        path = path.parent


def resolve_inside(root: Path, relative: str) -> Path:
    """Resolve the project-relative `relative` to a real path inside `root`, or raise.

    Returns the resolved root for `""` and `"."`. Raises `InvalidProjectPath` for malformed input, symlink loops,
    and a missing or non-directory root, and `PathOutsideProject` when the resolved real path is not inside the
    resolved real root. See the module docstring for the full rule list and the TOCTOU limitation.
    """
    try:
        real_root = Path(root).resolve(strict=True)
    except (OSError, RuntimeError, ValueError) as exc:  # ValueError: NUL in the root
        raise InvalidProjectPath("the project root is not accessible") from exc
    if not real_root.is_dir():
        raise InvalidProjectPath("the project root is not a directory")
    if not isinstance(relative, str):
        raise InvalidProjectPath("path must be a string")

    segments = _segments(relative)
    if not segments:
        return real_root

    try:
        candidate = real_root.joinpath(*segments).resolve(strict=False)
    except (OSError, RuntimeError, ValueError) as exc:
        raise InvalidProjectPath("path cannot be resolved") from exc
    if not _inside(candidate, real_root):
        raise PathOutsideProject("path resolves outside the project")
    _check_resolved_chain(candidate, real_root)
    return candidate


class ProjectRoot:
    """An open project folder. Holds only the resolved path; no global state, no I/O besides `resolve`."""

    def __init__(self, path: Path) -> None:
        try:
            resolved = Path(path).resolve(strict=True)
        except (OSError, RuntimeError, ValueError) as exc:  # ValueError: NUL in the root
            raise InvalidProjectPath("the project root is not accessible") from exc
        if not resolved.is_dir():
            raise InvalidProjectPath("the project root is not a directory")
        self.path: Path = resolved

    def resolve(self, relative: str) -> Path:
        return resolve_inside(self.path, relative)
