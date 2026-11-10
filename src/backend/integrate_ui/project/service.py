"""`ProjectService`: the one open project (any folder) and safe resolution of its files.

Rules (ADR-0009, plan "project folder slice 1"):

- `open` is the only place an absolute path is accepted; everything else is project-relative and goes through
  `ProjectRoot.resolve`.
- No exception raised here carries a path: messages are constant, and OS errors are re-raised as the same type
  with a constant message (`from None`), so the HTTP layer can map types to fixed bodies.
- Opening a folder writes nothing to it. `integrate_project.json` is optional: it is read at `open` when it is
  there and valid (file roles will come from it); when it is absent, unreadable, invalid or too new the project
  simply has no manifest (`has_manifest` is false) and everything else works the same. A failed `open` keeps
  the previously open project.
"""

import os
import stat
import threading
from collections.abc import Callable
from pathlib import Path
from typing import Any

from pydantic import BaseModel, ConfigDict, Field

from integrate_ui.project.manifest import (
    ManifestError,
    ProjectManifest,
    read_manifest,
)
from integrate_ui.project.paths import (
    MAX_PATH_CHARS,
    InvalidProjectPath,
    ProjectRoot,
    validate_relative_path,
)
from integrate_ui.project.results import can_write
from integrate_ui.project.text import clean_text


class NoProjectOpen(Exception):
    """No project is open."""


def _can_save_optional(schema: dict[str, Any]) -> None:
    """Make `can_save` an optional field without a default in the generated contract (the TS type is `can_save?`).

    The server always sends it; the web mock of a summary predates the field. Remove this (and let the web mock carry
    `can_save`) once web-dev has updated it.
    """
    schema["required"] = [name for name in schema.get("required", []) if name != "can_save"]
    schema["properties"]["can_save"].pop("default", None)


class ProjectSummary(BaseModel):
    model_config = ConfigDict(json_schema_extra=_can_save_optional)

    name: str
    folder_name: str
    has_manifest: bool
    can_save: bool = Field(
        default=True,
        description="Saving decision results into the project works: writes are on (not `--read-only`, jobs on) "
        "and the folder is writable. The UI hides the save buttons and module Run buttons otherwise.",
    )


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


def _optional_manifest(root: ProjectRoot) -> ProjectManifest | None:
    """The valid manifest of the folder, else `None` (absent, unreadable, malformed or too new: never an error)."""
    try:
        return read_manifest(root)
    except (ManifestError, OSError):
        return None


class ProjectService:
    """Holds `None` or one open project. Thread-safe: `open` and `close` are serialised by a lock."""

    def __init__(self, allow_writes: bool = True) -> None:
        self._allow_writes = (
            allow_writes  # False: `--read-only` or jobs off; `can_save` is then never true
        )
        self._lock = threading.Lock()
        self._state: tuple[ProjectRoot, ProjectManifest | None] | None = None
        self._listeners: list[Callable[[], None]] = []

    def add_listener(self, listener: Callable[[], None]) -> None:
        """Call `listener()` after every successful `open` and after `close` (it must not raise)."""
        self._listeners.append(listener)

    def _changed(self) -> None:
        for listener in self._listeners:
            listener()

    def open(self, path: str) -> ProjectSummary:
        text = _check_open_path(path)
        with self._lock:
            if not os.path.exists(text):
                raise FileNotFoundError("not found")
            root = ProjectRoot(Path(text))  # InvalidProjectPath: not a directory, not accessible
            if not os.access(root.path, os.R_OK | os.X_OK):
                raise PermissionError("permission denied")
            manifest = _optional_manifest(root)
            self._state = (root, manifest)
            summary = self._summary(root, manifest)
        self._changed()
        return summary

    def close(self) -> None:
        with self._lock:
            self._state = None
        self._changed()

    def current(self) -> tuple[ProjectRoot, ProjectManifest | None] | None:
        with self._lock:
            return self._state

    def summary(self) -> ProjectSummary:
        state = self._require()
        return self._summary(*state)

    def root(self) -> ProjectRoot:
        """The root of the open project (`NoProjectOpen` when none is)."""
        return self._require()[0]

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

    def _require(self) -> tuple[ProjectRoot, ProjectManifest | None]:
        with self._lock:
            if self._state is None:
                raise NoProjectOpen("no project is open")
            return self._state

    def _summary(self, root: ProjectRoot, manifest: ProjectManifest | None) -> ProjectSummary:
        folder_name = clean_text(root.path.name) or "root"
        return ProjectSummary(
            name=folder_name if manifest is None else manifest.name,
            folder_name=folder_name,
            has_manifest=manifest is not None,
            can_save=self._allow_writes and can_write(root),
        )
