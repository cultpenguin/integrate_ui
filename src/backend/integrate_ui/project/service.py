"""`ProjectService`: the one open project (a folder with `integrate_project.json`) and directory listings.

Rules (ADR-0009, plan "project folder slice 1"):

- `open` is the only place an absolute path is accepted; everything else is project-relative and goes through
  `ProjectRoot.resolve`.
- No exception raised here carries a path: messages are constant, and OS errors are re-raised as the same type
  with a constant message (`from None`), so the HTTP layer can map types to fixed bodies.
- `list_dir` never follows a symlink (a symlink is listed as `other`, a symlinked directory is not listed
  into), never reads file contents, and stops after `MAX_ENTRIES` entries (`truncated`). Which entries survive
  the cap is the file system's scan order, not alphabetical; the returned entries are sorted by name.
- The manifest is read at `open` only. A failed `open` keeps the previously open project.
"""

import os
import stat
import threading
import unicodedata
from datetime import UTC, datetime
from pathlib import Path
from typing import Literal

from pydantic import BaseModel

from integrate_ui import __version__
from integrate_ui.project.manifest import (
    FileRole,
    ManifestError,
    ManifestNotFound,
    ProjectManifest,
    read_manifest,
    valid_project_name,
    write_manifest,
)
from integrate_ui.project.paths import (
    MAX_PATH_CHARS,
    InvalidProjectPath,
    ProjectRoot,
    validate_relative_path,
)

MAX_ENTRIES = 5000
DEFAULT_NAME = "project"
_H5_SUFFIXES = (".h5", ".hdf5")


class NotAProject(Exception):
    """The folder has no `integrate_project.json` and `create` was not requested."""


class NoProjectOpen(Exception):
    """No project is open."""


class ProjectSummary(BaseModel):
    name: str
    folder_name: str
    schema_version: int
    created: str
    file_count: int


class DirEntry(BaseModel):
    name: str
    kind: Literal["file", "dir", "other"]
    size: int | None
    modified: str | None
    role: FileRole | None
    is_h5: bool


class DirListing(BaseModel):
    entries: list[DirEntry]
    truncated: bool


def _clean_text(text: str) -> str:
    """Replace control characters and lone surrogates (undecodable bytes) with U+FFFD, so JSON never fails."""
    return "".join("�" if unicodedata.category(char) in ("Cc", "Cs") else char for char in text)


def _iso(timestamp: float) -> str | None:
    try:
        return datetime.fromtimestamp(timestamp, UTC).isoformat(timespec="seconds")
    except (OverflowError, OSError, ValueError):
        return None


def _scrubbed(exc: OSError) -> OSError:
    """The same kind of OS error with a constant message (`str(exc)` of an OS error names the path)."""
    if isinstance(exc, PermissionError):
        return PermissionError("permission denied")
    if isinstance(exc, FileNotFoundError):
        return FileNotFoundError("not found")
    if isinstance(exc, NotADirectoryError):
        return NotADirectoryError("not a directory")
    return OSError("file system error")


def _check_open_path(path: object) -> str:
    if not isinstance(path, str):
        raise InvalidProjectPath("the project path must be a string")
    if not path or len(path) > MAX_PATH_CHARS:
        raise InvalidProjectPath("the project path is empty or too long")
    if "\x00" in path:  # other control characters are legal in folder names; the OS decides
        raise InvalidProjectPath("the project path contains a NUL character")
    if not os.path.isabs(path):
        raise InvalidProjectPath("the project path must be absolute")
    return path


def _default_name(root: ProjectRoot) -> str:
    return root.path.name if valid_project_name(root.path.name) else DEFAULT_NAME


class ProjectService:
    """Holds `None` or one open project. Thread-safe: `open` and `close` are serialised by a lock."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._state: tuple[ProjectRoot, ProjectManifest] | None = None

    def open(self, path: str, create: bool = False, name: str | None = None) -> ProjectSummary:
        text = _check_open_path(path)
        with self._lock:
            if not os.path.exists(text):
                raise FileNotFoundError("not found")
            root = ProjectRoot(Path(text))  # InvalidProjectPath: not a directory, not accessible
            try:
                try:
                    manifest = read_manifest(root)
                except ManifestNotFound:
                    if not create:
                        raise NotAProject("not an integrate-ui project") from None
                    chosen = _default_name(root) if name is None else name
                    if not valid_project_name(chosen):
                        raise ManifestError("invalid project name") from None
                    manifest = ProjectManifest(
                        name=chosen,
                        created=datetime.now(UTC).isoformat(timespec="seconds"),
                        app_version=__version__,
                    )
                    write_manifest(root, manifest)
            except OSError as exc:
                raise _scrubbed(exc) from None
            self._state = (root, manifest)
            return self._summary(root, manifest)

    def close(self) -> None:
        with self._lock:
            self._state = None

    def current(self) -> tuple[ProjectRoot, ProjectManifest] | None:
        with self._lock:
            return self._state

    def summary(self) -> ProjectSummary:
        state = self._require()
        return self._summary(*state)

    def list_dir(self, relative: str = "") -> DirListing:
        root, manifest = self._require()
        try:
            resolved = root.resolve(relative)  # InvalidProjectPath / PathOutsideProject
            segments = validate_relative_path(relative)
            for depth in range(1, len(segments) + 1):
                if os.path.islink(root.path.joinpath(*segments[:depth])):
                    raise InvalidProjectPath("symbolic links are not followed")
            prefix = "/".join(segments)
            entries: list[DirEntry] = []
            truncated = False
            with os.scandir(resolved) as scan:
                for item in scan:
                    if len(entries) >= MAX_ENTRIES:
                        truncated = True
                        break
                    entry = self._entry(item, prefix, manifest)
                    if entry is not None:
                        entries.append(entry)
        except OSError as exc:
            raise _scrubbed(exc) from None
        entries.sort(key=lambda e: e.name)
        return DirListing(entries=entries, truncated=truncated)

    def resolve_file(self, relative: str) -> Path:
        """The real path of the regular file `relative` (project-relative) inside the open project.

        Same text rules as every project path (`resolve_inside`), and stricter about links: every component of the
        path below the project root is checked with `os.lstat` on the UNRESOLVED joined path, and ANY symlink
        (a final file, a directory on the way, a dangling or an inside-pointing one) is `InvalidProjectPath`. The
        root itself may be a symlink (it was resolved at `open`). `""` and `"."` are `InvalidProjectPath` (a file is
        required). Raises `FileNotFoundError` when something on the path is missing, `InvalidProjectPath` when the
        target exists but is not a regular file (directory, FIFO, socket, device) or lies behind a regular file, and
        `PermissionError`. No message carries a path.

        The check and the later open are two steps (TOCTOU, see `paths.py`); callers only read, and the adapter
        opens the final component without following a symlink.
        """
        root, _ = self._require()
        try:
            resolved = root.resolve(relative)  # InvalidProjectPath / PathOutsideProject
            segments = validate_relative_path(relative)
            if not segments:
                raise InvalidProjectPath("a file path is required")
            current = root.path
            info: os.stat_result | None = None
            for segment in segments:
                current = current / segment
                info = os.lstat(current)
                if stat.S_ISLNK(info.st_mode):
                    raise InvalidProjectPath("symbolic links are not followed")
            if info is None or not stat.S_ISREG(info.st_mode):
                raise InvalidProjectPath("not a regular file")
        except NotADirectoryError:
            raise InvalidProjectPath("a parent of the path is not a directory") from None
        except OSError as exc:
            raise _scrubbed(exc) from None
        return resolved

    # -- internals ---------------------------------------------------------------------------------------

    def _require(self) -> tuple[ProjectRoot, ProjectManifest]:
        with self._lock:
            if self._state is None:
                raise NoProjectOpen("no project is open")
            return self._state

    @staticmethod
    def _summary(root: ProjectRoot, manifest: ProjectManifest) -> ProjectSummary:
        return ProjectSummary(
            name=manifest.name,
            folder_name=_clean_text(root.path.name) or "root",
            schema_version=manifest.schema_version,
            created=manifest.created,
            file_count=len(manifest.files),
        )

    @staticmethod
    def _entry(item: os.DirEntry[str], prefix: str, manifest: ProjectManifest) -> DirEntry | None:
        raw_name = item.name
        try:
            if item.is_symlink():
                kind: Literal["file", "dir", "other"] = "other"
            elif item.is_dir(follow_symlinks=False):
                kind = "dir"
            elif item.is_file(follow_symlinks=False):
                kind = "file"
            else:
                kind = "other"
            info = item.stat(follow_symlinks=False)
        except FileNotFoundError:
            return None  # vanished between scandir and stat
        name = _clean_text(raw_name)
        role: FileRole | None = None
        if kind == "file":
            role = manifest.files.get(f"{prefix}/{raw_name}" if prefix else raw_name)
        return DirEntry(
            name=name,
            kind=kind,
            size=info.st_size if kind == "file" else None,
            modified=_iso(info.st_mtime),
            role=role,
            is_h5=kind == "file" and name.lower().endswith(_H5_SUFFIXES),
        )
