"""Find and classify the HDF5 files of the open project. Never imports `integrate` (the classifier is injected).

The walk is iterative (`os.scandir`, no recursion) and bounded, so a huge or hostile tree costs a bounded amount:

- a symbolic link (to a file or a directory) is never followed and never listed; names starting with `.` (files
  and directories) are skipped; directories deeper than `MAX_DEPTH` levels below the root are not entered;
- only names ending in `.h5` or `.hdf5` (any case) are candidates, and only regular files; the name is checked with
  the project path rules (`ProjectRoot.resolve`), so a file whose name those rules refuse (a control character, a
  reserved device name, a trailing dot, ...) is skipped: no client could ask for it again anyway;
- limits: `MAX_FILES` candidate files, `MAX_DIR_ENTRIES` directory entries read in total, `TIME_BUDGET` seconds of
  wall clock (walk plus classification, starting after the library is loaded). Hitting any of them sets
  `truncated`. Which files survive a limit is the file system's scan order, not alphabetical.

A candidate is classified by the injected callable (the adapter's `classify_h5`): its answer is the library's own
`file_type`. A file that cannot be read gets `file_type` `UNKNOWN` and a constant `error`; the library's text never
reaches the response. Output is sorted by type (PRIOR, DATA, POST, FORWARD, UNKNOWN), then path. No response field
holds an absolute path: `path` is project-relative with `/`.
"""

import os
import time
from collections.abc import Callable
from typing import Literal, NamedTuple

from pydantic import BaseModel

from integrate_ui.adapter.h5 import NotHdf5, UnreadableHdf5
from integrate_ui.project.paths import InvalidProjectPath, ProjectRoot
from integrate_ui.project.text import clean_text, iso_utc

MAX_DEPTH = 8
MAX_FILES = 1000
MAX_DIR_ENTRIES = 20_000
TIME_BUDGET = 10.0
H5_SUFFIXES = (".h5", ".hdf5")
NOT_HDF5 = "not an HDF5 file"
UNREADABLE = "unreadable HDF5 file"

FileType = Literal["DATA", "PRIOR", "POST", "FORWARD", "UNKNOWN"]
_ORDER: dict[str, int] = {"PRIOR": 0, "DATA": 1, "POST": 2, "FORWARD": 3, "UNKNOWN": 4}


class H5File(BaseModel):
    path: str
    name: str
    size: int
    modified: str | None
    file_type: FileType
    error: Literal["not an HDF5 file", "unreadable HDF5 file"] | None


class H5FileList(BaseModel):
    files: list[H5File]
    truncated: bool
    scanned_dirs: int


class _Candidate(NamedTuple):
    path: str
    name: str
    size: int
    modified: str | None


def _candidates(
    root: ProjectRoot, deadline: Callable[[], bool]
) -> tuple[list[_Candidate], bool, int]:
    """`(candidates, truncated, scanned directories)`."""
    found: list[_Candidate] = []
    truncated = False
    scanned = 0
    entries = 0
    stack: list[tuple[str, int]] = [("", 0)]  # (project-relative directory, depth)
    while stack and not truncated:
        prefix, depth = stack.pop()
        directory = root.path / prefix if prefix else root.path
        try:
            scan = os.scandir(directory)
        except OSError:  # vanished, unreadable: nothing to list there
            continue
        scanned += 1
        with scan:
            for item in scan:
                entries += 1
                if entries > MAX_DIR_ENTRIES or deadline():
                    truncated = True
                    break
                name = item.name
                if name.startswith("."):
                    continue
                try:
                    if item.is_symlink():
                        continue
                    relative = f"{prefix}/{name}" if prefix else name
                    if item.is_dir(follow_symlinks=False):
                        if depth < MAX_DEPTH:
                            stack.append((relative, depth + 1))
                        continue
                    if not (
                        item.is_file(follow_symlinks=False) and name.lower().endswith(H5_SUFFIXES)
                    ):
                        continue
                    info = item.stat(follow_symlinks=False)
                except OSError:  # vanished between scandir and stat
                    continue
                if len(found) >= MAX_FILES:
                    truncated = True
                    break
                try:
                    root.resolve(relative)  # the path rules, symlinks and containment
                except InvalidProjectPath:
                    continue
                found.append(
                    _Candidate(relative, clean_text(name), info.st_size, iso_utc(info.st_mtime))
                )
    return found, truncated, scanned


def scan_h5_files(
    root: ProjectRoot,
    classify: Callable[[os.PathLike[str]], str],
    *,
    prepare: Callable[[], None] | None = None,
    clock: Callable[[], float] = time.monotonic,
) -> H5FileList:
    """Walk `root`, classify every `.h5`/`.hdf5` file with `classify(real_path)` and return the sorted list.

    `prepare` runs before the clock starts (the adapter loads the library there). `classify` raises the adapter's
    `NotHdf5` and `UnreadableHdf5` (and `OSError` for a file it cannot open): each becomes `UNKNOWN` plus a constant
    `error`. Any other exception (an unavailable library) propagates to the caller.
    """
    if prepare is not None:
        prepare()
    started = clock()

    def expired() -> bool:
        return clock() - started > TIME_BUDGET

    candidates, truncated, scanned = _candidates(root, expired)
    files: list[H5File] = []
    for candidate in candidates:
        if expired():
            truncated = True
            break
        file_type: str = "UNKNOWN"
        error: str | None = None
        try:
            file_type = classify(root.resolve(candidate.path))
        except InvalidProjectPath:
            continue
        except FileNotFoundError:
            continue  # vanished since the walk
        except NotHdf5:
            error = NOT_HDF5
        except (UnreadableHdf5, OSError):
            error = UNREADABLE
        if file_type not in _ORDER:
            file_type = "UNKNOWN"
        files.append(
            H5File(
                path=candidate.path,
                name=candidate.name,
                size=candidate.size,
                modified=candidate.modified,
                file_type=file_type,  # type: ignore[arg-type]
                error=error,  # type: ignore[arg-type]
            )
        )
    files.sort(key=lambda f: (_ORDER[f.file_type], f.path))
    return H5FileList(files=files, truncated=truncated, scanned_dirs=scanned)
