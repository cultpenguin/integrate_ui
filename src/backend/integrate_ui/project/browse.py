"""List the sub-folders of a local directory, so the UI can offer a folder browser (names only, directories only).

The browser cannot hand a web page a native folder's absolute path, so the server lists folders for it. This is
the user's own browsing of their own machine: it follows symlinks and ignores the open project. It is only
served on a loopback bind (`api/fs.py`). This module never imports `integrate`.
"""

import os
import stat
import sys
from dataclasses import dataclass, field
from pathlib import Path

MAX_ENTRIES = 2000
MAX_SCANNED = (
    200_000  # directory entries looked at, so a folder of 10^6 files cannot hold a worker for long
)
MAX_PATH_LENGTH = 4096
_FILE_ATTRIBUTE_HIDDEN = 0x2


class InvalidBrowsePath(ValueError):
    """Relative, too long, containing NUL, or not a directory."""


@dataclass(frozen=True)
class Listing:
    path: str
    parent: str | None
    names: list[str]
    truncated: bool
    places: list[tuple[str, str]] = field(default_factory=list)


def _is_hidden(entry: os.DirEntry[str]) -> bool:
    if entry.name.startswith("."):
        return True
    if sys.platform == "win32":
        try:
            return bool(entry.stat().st_file_attributes & _FILE_ATTRIBUTE_HIDDEN)  # type: ignore[attr-defined]
        except OSError:
            return False
    return False


def places() -> list[tuple[str, str]]:
    result = [("Home", str(Path.home()))]
    listdrives = getattr(os, "listdrives", None)  # Windows, Python 3.12+
    if listdrives is not None:
        try:
            result += [(drive, drive) for drive in listdrives()]
        except OSError:
            pass
    elif os.name == "posix":
        result.append(("/", "/"))
    else:
        result.append(("Computer", os.path.abspath(os.sep)))
    return result


def _real_directory(path: str) -> str:
    if not path:
        return os.path.realpath(Path.home())
    if len(path) > MAX_PATH_LENGTH or "\0" in path or not os.path.isabs(path):
        raise InvalidBrowsePath
    try:
        real = os.path.realpath(path)
        if not stat.S_ISDIR(os.stat(real).st_mode):
            raise InvalidBrowsePath
    except (FileNotFoundError, PermissionError):
        raise
    except OSError:  # too long a name, a symlink loop, not a directory ...
        raise InvalidBrowsePath from None
    return real


def list_directories(path: str, hidden: bool = False) -> Listing:
    """Sub-directories of `path` (empty: the home folder). Raises `InvalidBrowsePath`, `FileNotFoundError`, `PermissionError`.

    At most `MAX_ENTRIES` names are collected, in the file system's order, and only then sorted: the listing of a
    huge folder may be incomplete, which `truncated` says.
    """
    real = _real_directory(path)
    names: list[str] = []
    truncated = False
    with os.scandir(real) as entries:
        for scanned, entry in enumerate(entries):
            if scanned >= MAX_SCANNED:
                truncated = True
                break
            try:
                if not entry.is_dir() or (not hidden and _is_hidden(entry)):
                    continue
                entry.name.encode("utf-8")  # not valid UTF-8 (surrogateescape): skip
            except (OSError, UnicodeEncodeError):
                continue
            if len(names) >= MAX_ENTRIES:
                truncated = True
                break
            names.append(entry.name)
    names.sort(key=lambda name: (name.casefold(), name))
    parent = os.path.dirname(real)
    return Listing(
        path=real,
        parent=None if parent == real else parent,
        names=names,
        truncated=truncated,
        places=places(),
    )
