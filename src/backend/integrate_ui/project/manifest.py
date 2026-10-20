"""`integrate_project.json`: the project manifest (PLAN 4.3, AGENT.md rule 8).

The manifest is the only state the project folder adds to the user's files. Reads are strict (unknown fields,
wrong types, a `schema_version` newer than this app are errors) and size-capped; writes are atomic. Every
`ManifestError` carries a constant message: no path and no raw file content ever appears in it, so the HTTP layer
can pass `str(exc)` through. `PermissionError` is re-raised with a constant message for the same reason.
"""

import json
import os
import secrets
import stat
import unicodedata
from datetime import datetime, timedelta
from typing import Annotated, Any, Literal

from pydantic import (
    AfterValidator,
    BaseModel,
    ConfigDict,
    Field,
    StringConstraints,
    ValidationError,
)

from integrate_ui.project.paths import InvalidProjectPath, ProjectRoot, validate_relative_path

MANIFEST_NAME = "integrate_project.json"
MAX_MANIFEST_BYTES = 1024 * 1024
CURRENT_SCHEMA_VERSION = 1

FileRole = Literal["data", "prior", "prior_data", "posterior", "other"]


class ManifestError(Exception):
    """The manifest is missing, unreadable, malformed or cannot be written. The message is constant."""


class ManifestNotFound(ManifestError):
    """There is no `integrate_project.json` in the folder (the folder is not a project yet)."""


class ManifestTooNew(ManifestError):
    """The manifest was written by a newer app (`schema_version` above the supported one)."""


def _no_control_chars(value: str) -> str:
    if any(unicodedata.category(char) in ("Cc", "Cs") for char in value):
        raise ValueError("control characters are not accepted")
    return value


def _utc_iso(value: str) -> str:
    if len(value) > 64:
        raise ValueError("timestamp is too long")
    parsed = datetime.fromisoformat(value)
    if parsed.tzinfo is None or parsed.utcoffset() != timedelta(0):
        raise ValueError("timestamp must be UTC")
    return value


def _project_relative_key(key: str) -> str:
    try:
        segments = validate_relative_path(key)
    except InvalidProjectPath as exc:
        raise ValueError("invalid project-relative path") from exc
    if not segments or key != "/".join(segments):
        raise ValueError("path must be canonical and project-relative")
    return key


ProjectName = Annotated[
    str, StringConstraints(min_length=1, max_length=200), AfterValidator(_no_control_chars)
]
RelativeKey = Annotated[str, AfterValidator(_project_relative_key)]


class ProjectManifest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    schema_version: int = Field(default=CURRENT_SCHEMA_VERSION, ge=1)
    name: ProjectName
    created: Annotated[str, AfterValidator(_utc_iso)]
    app_version: Annotated[
        str, StringConstraints(min_length=1, max_length=200), AfterValidator(_no_control_chars)
    ]
    files: dict[RelativeKey, FileRole] = Field(default_factory=dict)


def valid_project_name(name: str) -> bool:
    """Does `name` satisfy the manifest's rules for `ProjectManifest.name`?"""
    try:
        ProjectManifest.model_validate(
            {"name": name, "created": "2000-01-01T00:00:00+00:00", "app_version": "0"}
        )
    except ValidationError:
        return False
    return True


def _reject_duplicates(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
    result: dict[str, Any] = {}
    for key, value in pairs:
        if key in result:
            raise ValueError("duplicate key")
        result[key] = value
    return result


def _reject_constant(_: str) -> Any:
    raise ValueError("non-finite number")


def _manifest_path(root: ProjectRoot):
    """The manifest path inside the root, refusing a symlink (even a dangling or in-project one)."""
    candidate = root.path / MANIFEST_NAME
    try:
        root.resolve(MANIFEST_NAME)
    except InvalidProjectPath:
        raise ManifestError("project manifest is not usable") from None
    if os.path.islink(candidate):
        raise ManifestError("project manifest must not be a symbolic link")
    return candidate


def read_manifest(root: ProjectRoot) -> ProjectManifest:
    """Read and validate `integrate_project.json` in `root`.

    Raises `ManifestNotFound` (absent), `ManifestTooNew`, `ManifestError` (symlink, not a regular file, over
    1 MB, invalid JSON, invalid content) and `PermissionError` (constant message). Never a path in a message.
    """
    path = _manifest_path(root)
    try:
        if not stat.S_ISREG(os.lstat(path).st_mode):
            raise ManifestError("project manifest is not a regular file")
        flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0)
        fd = os.open(path, flags)
        try:
            if not stat.S_ISREG(os.fstat(fd).st_mode):
                raise ManifestError("project manifest is not a regular file")
            chunks: list[bytes] = []
            remaining = MAX_MANIFEST_BYTES + 1
            while remaining > 0:
                chunk = os.read(fd, min(remaining, 65536))
                if not chunk:
                    break
                chunks.append(chunk)
                remaining -= len(chunk)
        finally:
            os.close(fd)
    except FileNotFoundError:
        raise ManifestNotFound("project manifest not found") from None
    except PermissionError:
        raise PermissionError("permission denied") from None
    except OSError:
        raise ManifestError("project manifest cannot be read") from None
    data = b"".join(chunks)
    if len(data) > MAX_MANIFEST_BYTES:
        raise ManifestError("project manifest is too large")

    try:
        raw = json.loads(
            data.decode("utf-8"),
            object_pairs_hook=_reject_duplicates,
            parse_constant=_reject_constant,
        )
    except (ValueError, RecursionError):  # includes UnicodeDecodeError and JSONDecodeError
        raise ManifestError("project manifest is not valid JSON") from None
    if not isinstance(raw, dict):
        raise ManifestError("project manifest is invalid")
    version = raw.get("schema_version")
    if (
        isinstance(version, int)
        and not isinstance(version, bool)
        and version > CURRENT_SCHEMA_VERSION
    ):
        raise ManifestTooNew("project manifest is newer than this app")
    try:
        return ProjectManifest.model_validate(raw, strict=True)
    except ValidationError:
        raise ManifestError("project manifest is invalid") from None


def write_manifest(root: ProjectRoot, manifest: ProjectManifest) -> None:
    """Atomically write `manifest` as `integrate_project.json` (temp file next to it, then `os.replace`).

    Refuses when the target is a symlink or not a regular file (`ManifestError`). The temp file is created
    exclusively with mode 0o644 and removed on any failure; the old manifest stays intact.
    """
    target = _manifest_path(root)
    try:
        if not stat.S_ISREG(os.lstat(target).st_mode):
            raise ManifestError("project manifest is not a regular file")
    except FileNotFoundError:
        pass
    except OSError:
        raise ManifestError("project manifest cannot be written") from None

    payload = (
        json.dumps(manifest.model_dump(mode="json"), sort_keys=True, indent=2) + "\n"
    ).encode("utf-8")
    temp = root.path / f".{MANIFEST_NAME}.{secrets.token_hex(8)}.tmp"
    created = False
    try:
        fd = os.open(
            temp, os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_NOFOLLOW", 0), 0o644
        )
        created = True
        with os.fdopen(fd, "wb") as handle:
            handle.write(payload)
            handle.flush()
            os.fsync(handle.fileno())
        os.chmod(temp, 0o644)
        os.replace(temp, target)
    except PermissionError:
        _discard(temp, created)
        raise PermissionError("permission denied") from None
    except OSError:
        _discard(temp, created)
        raise ManifestError("project manifest cannot be written") from None


def _discard(temp, created: bool) -> None:
    if created:
        try:
            os.unlink(temp)
        except OSError:
            pass
