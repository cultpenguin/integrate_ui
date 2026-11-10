"""The second write path (ADR-0014): a module run adds ONE new file to the project root, never overwriting.

- **Staging.** The library writes to `<project>/.integrate-ui-staging/<job id>/out.h5`. `.integrate-ui-staging` is a
  real directory created by the server (mode 0o700; a symlink or a file there refuses the run with
  `UnsafeStagingFolder`), the job's folder is new (`mkdir` fails when it exists), so the library's own
  delete-if-exist can only hit a file the job made. Each job folder holds `owner.json` (the server's process id).
- **Placement.** After the run succeeded and the provenance is written, `reserve` takes the final name with
  `O_CREAT|O_EXCL|O_NOFOLLOW` (`name`, else `<stem>_2`, `_3`, ...) and `move_onto` `os.replace`s the staged file onto
  OUR reservation (atomic, same file system). The staged file must be a regular file (never a link). Mode 0o644.
  `release` removes a reservation of ours that was never filled.
- **Cleanup.** `discard` removes one job's staging folder (cancel, failure, project closed, shutdown) and the
  staging root when it is empty; `cleanup_stale` (when a project is opened with writes on) removes job folders whose
  owner process is gone (on Windows: every job folder, the process check would not be safe there). Nothing outside
  `.integrate-ui-staging/` is ever deleted. The file scan skips the folder (it starts with a dot).
- The project folder must be writable (`PermissionError`, constant 403). No message carries a path.

This module never imports `integrate`.
"""

import contextlib
import json
import os
import re
import shutil
import stat
import sys
from pathlib import Path

from integrate_ui.modules.calls import candidates

STAGING = ".integrate-ui-staging"
STAGED_FILE = "out.h5"
OWNER_FILE = "owner.json"
_JOB = re.compile(r"[0-9a-f]{16}")
_NOFOLLOW = getattr(os, "O_NOFOLLOW", 0)
_BINARY = getattr(os, "O_BINARY", 0)


class UnsafeStagingFolder(Exception):
    """`.integrate-ui-staging` exists but is not a real directory (a symlink or a file)."""


class NoFreeName(Exception):
    """Every candidate name (`_2` ... `_999`) is taken."""


class StagedFileMissing(Exception):
    """The run left no regular file at the staging path."""


def can_write(root: Path) -> bool:
    return os.access(root, os.W_OK | os.X_OK)


def _staging_root(root: Path, create: bool) -> Path | None:
    folder = root / STAGING
    try:
        info = os.lstat(folder)
    except FileNotFoundError:
        if not create:
            return None
        with contextlib.suppress(FileExistsError):
            os.mkdir(folder, 0o700)
        info = os.lstat(folder)
    if not stat.S_ISDIR(info.st_mode):  # a symlink (even to a directory) or a file
        raise UnsafeStagingFolder("the staging folder cannot be used")
    return folder


def make_staging(root: Path, job_id: str) -> Path:
    """A fresh staging folder for `job_id`; returns the path the library must write (`.../<job id>/out.h5`)."""
    if not _JOB.fullmatch(job_id):
        raise ValueError("bad job id")
    if not can_write(root):
        raise PermissionError("permission denied")
    folder = _staging_root(root, create=True)
    assert folder is not None
    job = folder / job_id
    os.mkdir(job, 0o700)  # FileExistsError: never reuse a folder
    (job / OWNER_FILE).write_text(json.dumps({"pid": os.getpid()}))
    return job / STAGED_FILE


def discard(root: Path, job_id: str) -> None:
    """Remove the staging folder of `job_id` (and the staging root when it is then empty). Never raises."""
    if not _JOB.fullmatch(job_id):
        return
    with contextlib.suppress(OSError, UnsafeStagingFolder):
        folder = _staging_root(root, create=False)
        if folder is None:
            return
        job = folder / job_id
        if stat.S_ISDIR(os.lstat(job).st_mode):
            shutil.rmtree(job)
    _remove_if_empty(root)


def _remove_if_empty(root: Path) -> None:
    with contextlib.suppress(OSError, UnsafeStagingFolder):
        folder = _staging_root(root, create=False)
        if folder is not None:
            os.rmdir(folder)  # fails (suppressed) when not empty


def _alive(pid: int) -> bool:
    if sys.platform == "win32":
        return False  # os.kill would terminate the process there
    if pid == os.getpid():
        return False  # our own folders are stale once our jobs were cleared
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    except OSError:
        return False
    return True


def cleanup_stale(root: Path) -> int:
    """Remove job folders of `.integrate-ui-staging/` whose owner process is gone; the number removed."""
    try:
        folder = _staging_root(root, create=False)
    except (OSError, UnsafeStagingFolder):
        return 0
    if folder is None:
        return 0
    removed = 0
    try:
        entries = list(os.scandir(folder))
    except OSError:
        return 0
    for entry in entries[:10_000]:
        if not _JOB.fullmatch(entry.name) or not entry.is_dir(follow_symlinks=False):
            continue
        try:
            pid = int(json.loads((Path(entry.path) / OWNER_FILE).read_text())["pid"])
        except (OSError, ValueError, KeyError, TypeError):
            pid = -1
        if pid > 0 and _alive(pid):
            continue
        with contextlib.suppress(OSError):
            shutil.rmtree(entry.path)
            removed += 1
    _remove_if_empty(root)
    return removed


def reserve(root: Path, name: str) -> str:
    """Create an empty file at `name` or the first free `_2`, `_3`, ... with `O_EXCL|O_NOFOLLOW`; the name used."""
    for candidate in candidates(name):
        try:
            fd = os.open(
                root / candidate, os.O_WRONLY | os.O_CREAT | os.O_EXCL | _NOFOLLOW | _BINARY, 0o644
            )
        except FileExistsError:
            continue
        os.close(fd)
        return candidate
    raise NoFreeName("no free name")


def release(root: Path, name: str) -> None:
    """Remove OUR empty reservation `name` (only an empty regular file, never a link). Never raises."""
    with contextlib.suppress(OSError):
        info = os.lstat(root / name)
        if stat.S_ISREG(info.st_mode) and info.st_size == 0:
            os.unlink(root / name)


def check_staged(staged: Path) -> None:
    """The run left a regular file (not a link) at the staging path (`StagedFileMissing`)."""
    try:
        info = os.lstat(staged)
    except OSError:
        raise StagedFileMissing("the run left no file") from None
    if not stat.S_ISREG(info.st_mode):
        raise StagedFileMissing("the run left no file")


def move_onto(root: Path, staged: Path, name: str) -> None:
    """`os.replace` the finished `staged` file onto the reservation `name` (mode 0o644); atomic."""
    check_staged(staged)
    with contextlib.suppress(OSError):
        os.chmod(staged, 0o644)
    os.replace(staged, root / name)
