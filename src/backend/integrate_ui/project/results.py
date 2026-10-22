"""Saved decision results inside the project folder (ADR-0010). The one place that writes into a project.

Layout: `<project>/decisions/<stem>.json` (a `SavedRecord`, plain JSON) and `<project>/decisions/<stem>.npz` (the
arrays, `adapter/results_io.py`). Nothing outside `decisions/` is ever touched; nothing is written by any other route.

The writer (the first-write-route checklist, extending ADR-0009):

- the stem is generated here from a slug of the user's title (ASCII `[a-z0-9_-]`, empty -> `decision`), a UTC
  timestamp and 4 random hex digits: a client never names a path;
- `decisions/` must be a real directory (never a symlink), it is created on the first save; the project folder and
  `decisions/` must be writable, else `PermissionError` (constant 403) before anything is created;
- both names are reserved first with `O_CREAT|O_EXCL|O_NOFOLLOW` (an existing file or link is never overwritten:
  a collision draws a new suffix), the content is written to a temp file in the same folder (same flags, mode 0o644)
  and `os.replace`d onto OUR reservation: atomic, no partial record is ever visible under a real name;
- on any failure the reservations and temp files of THIS request are removed, nothing else is deleted;
- caps: 20 MB per record (JSON + arrays), 500 records per project, 1 MiB for the JSON;
- `delete` removes only `<id>.json`/`<id>.npz` of a valid id whose JSON is a record of ours (schema and id match);
- no exception message carries a path (the HTTP layer answers constant bodies).

This module never imports `integrate` or numpy; the arrays are written by the adapter.
"""

import contextlib
import json
import os
import re
import secrets
import stat
import threading
import unicodedata
from collections.abc import Callable, Iterator
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import IO

from pydantic import ValidationError

from integrate_ui.adapter import results_io
from integrate_ui.project.paths import (
    InvalidProjectPath,
    ProjectRoot,
    validate_relative_path,
)
from integrate_ui.project.results_models import (
    ID_PATTERN,
    SCHEMA,
    DecisionList,
    DecisionSummary,
    Lineage,
    LineageEdge,
    LineageNode,
    SavedArrays,
    SavedDecision,
    SavedRecord,
    Status,
)

WriteFn = Callable[[IO[bytes]], object]
FOLDER = "decisions"
MAX_RECORD_BYTES = 20 * 1024 * 1024
MAX_JSON_BYTES = 1024 * 1024
MAX_RECORDS = 500
MAX_SCAN = 5000  # directory entries looked at
MAX_NODES = 2000
MAX_SLUG = 40
_ID = re.compile(ID_PATTERN)
_NOFOLLOW = getattr(os, "O_NOFOLLOW", 0)
_BINARY = getattr(os, "O_BINARY", 0)
_WRITE_LOCK = threading.Lock()  # serialises the count + reservation of the writers of this process


class ResultsError(Exception):
    """Base of the errors of this module (constant messages)."""


class UnsafeResultsFolder(InvalidProjectPath):
    """`decisions/` exists but is not a real directory (a symlink or a file)."""


class ResultTooLarge(ResultsError):
    """One record would exceed the byte caps."""


class TooManyRecords(ResultsError):
    """The project already holds the maximum number of saved decisions."""


class NoSuchRecord(FileNotFoundError):
    """No valid saved decision has this id."""


@dataclass(frozen=True)
class ArraySource:
    """Where the arrays of a decision come from (files of the finished jobs, no numpy here)."""

    p_file: Path
    n: int
    mask_file: Path | None = None
    mask_indices: tuple[int, ...] | None = None
    rings: tuple[tuple[tuple[float, float], ...], ...] = ()


def slugify(title: str) -> str:
    """ASCII `[a-z0-9_-]` only, at most 40 characters, starting with a letter or digit; `decision` when empty."""
    ascii_text = unicodedata.normalize("NFKD", title).encode("ascii", "ignore").decode("ascii")
    slug = re.sub(r"[^a-z0-9_]+", "-", ascii_text.lower())
    slug = re.sub(r"-{2,}", "-", slug)[:MAX_SLUG].strip("-_")
    return slug or "decision"


def _stem(title: str, created: datetime) -> str:
    return f"{slugify(title)}-{created.strftime('%Y%m%d-%H%M%S')}-{secrets.token_hex(2)}"


def _valid_id(record_id: object) -> bool:
    return isinstance(record_id, str) and _ID.fullmatch(record_id) is not None


def _is_dir_writable(path: Path) -> bool:
    return os.access(path, os.W_OK | os.X_OK)


def can_write(root: ProjectRoot) -> bool:
    """Would a save work here: the folder (and `decisions/` when it exists) is a writable real directory."""
    try:
        if not _is_dir_writable(root.path):
            return False
        info = os.lstat(root.path / FOLDER)
    except FileNotFoundError:
        return True
    except OSError:
        return False
    return stat.S_ISDIR(info.st_mode) and _is_dir_writable(root.path / FOLDER)


def _fingerprint(
    root: Path, relative: str, cache: dict[str, tuple[int, int] | None]
) -> tuple[int, int] | None:
    """`(size, mtime_ns)` of the regular file `relative` below `root`, `None` when it is gone, not a regular file,
    behind a symlink (any component) or not a valid project-relative path (`lstat`, no link is followed)."""
    if relative in cache:
        return cache[relative]
    found: tuple[int, int] | None = None
    try:
        segments = validate_relative_path(relative)
        if segments:
            current, info = root, None
            for segment in segments:
                current = current / segment
                info = os.lstat(current)
                if stat.S_ISLNK(info.st_mode):
                    info = None
                    break
            if info is not None and stat.S_ISREG(info.st_mode):
                found = (info.st_size, info.st_mtime_ns)
    except (OSError, InvalidProjectPath):
        found = None
    cache[relative] = found
    return found


class DecisionStore:
    """The saved decisions of one project folder."""

    def __init__(self, root: ProjectRoot) -> None:
        self._root = root
        self._folder = root.path / FOLDER

    # -- reading -------------------------------------------------------------------------------------

    def _read(self, stem: str) -> SavedRecord | None:
        """The valid record of `stem`, or `None` (missing, a link, too big, malformed, foreign or a wrong id)."""
        if not _valid_id(stem):
            return None
        path = self._folder / f"{stem}.json"
        try:
            if stat.S_ISLNK(os.lstat(path).st_mode):  # O_NOFOLLOW does not exist everywhere
                return None
            fd = os.open(path, os.O_RDONLY | _NOFOLLOW | _BINARY)
        except OSError:
            return None
        try:
            with os.fdopen(fd, "rb") as handle:
                info = os.fstat(handle.fileno())
                if not stat.S_ISREG(info.st_mode) or info.st_size > MAX_JSON_BYTES:
                    return None
                data = json.loads(handle.read(MAX_JSON_BYTES + 1))
        except (OSError, ValueError):
            return None
        if not isinstance(data, dict) or data.get("schema") != SCHEMA or data.get("id") != stem:
            return None
        try:
            return SavedRecord.model_validate(data)
        except ValidationError:
            return None

    def _stems(self) -> Iterator[str]:
        """The stems of the `*.json` regular files of `decisions/` (links skipped), at most `MAX_SCAN` entries."""
        try:
            with os.scandir(self._folder) as entries:
                for count, entry in enumerate(entries):
                    if count >= MAX_SCAN:
                        return
                    name = entry.name
                    if (
                        name.endswith(".json")
                        and _valid_id(name[:-5])
                        and entry.is_file(follow_symlinks=False)
                    ):
                        yield name[:-5]
        except OSError:  # no folder yet, not a directory or a link
            return

    def _records(self) -> list[SavedRecord]:
        found = [r for r in map(self._read, sorted(self._stems())) if r is not None]
        found.sort(key=lambda r: (r.created, r.id), reverse=True)
        return found

    def _status(
        self, record: SavedRecord, cache: dict[str, tuple[int, int] | None]
    ) -> dict[str, Status]:
        """`current`, `inputs_changed` or `input_missing` per input of `record` (compared with the files now)."""
        out: dict[str, Status] = {}
        for role in ("post", "prior", "data"):
            saved = getattr(record.inputs, role)
            if saved is None:
                continue
            now = _fingerprint(self._root.path, saved.path, cache)
            out[role] = (
                "input_missing"
                if now is None
                else "current"
                if now == (saved.size, saved.mtime_ns)
                else "inputs_changed"
            )
        return out

    @staticmethod
    def _overall(per_input: dict[str, Status]) -> Status:
        values = set(per_input.values())
        return (
            "input_missing"
            if "input_missing" in values
            else "inputs_changed"
            if "inputs_changed" in values
            else "current"
        )

    def _summary(self, record: SavedRecord, status: Status) -> DecisionSummary:
        return DecisionSummary(
            id=record.id,
            title=record.title,
            created=record.created,
            path=f"{FOLDER}/{record.id}.json",
            status=status,
            post=record.inputs.post.path,
            question_text=record.question.text,
            n_soundings=record.n_soundings,
            probability_mean=record.probability.mean,
            region=record.region,
            volumes=record.volumes,
            parent_id=record.parent_id,
        )

    def list(self, post: str | None = None) -> DecisionList:
        """The saved decisions, newest first (at most 500), optionally of one POST file (project-relative path)."""
        wanted = None if post is None else "/".join(validate_relative_path(post))
        cache: dict[str, tuple[int, int] | None] = {}
        records = [r for r in self._records() if wanted is None or r.inputs.post.path == wanted]
        return DecisionList(
            decisions=[
                self._summary(r, self._overall(self._status(r, cache)))
                for r in records[:MAX_RECORDS]
            ],
            truncated=len(records) > MAX_RECORDS,
        )

    def load(self, record_id: str) -> SavedDecision:
        """The record with its status (`NoSuchRecord`)."""
        record = self._read(record_id)
        if record is None:
            raise NoSuchRecord("not found")
        per_input = self._status(record, {})
        return SavedDecision(
            **record.model_dump(by_alias=True),
            path=f"{FOLDER}/{record.id}.json",
            status=self._overall(per_input),
            input_status=per_input,
        )

    def arrays_path(self, record_id: str) -> Path:
        """The array file of a valid record (a regular file, no link); `NoSuchRecord` otherwise."""
        record = self._read(record_id)
        path = self._folder / f"{record_id}.npz"
        try:
            info = os.lstat(path)
        except OSError:
            raise NoSuchRecord("not found") from None
        if record is None or not stat.S_ISREG(info.st_mode) or info.st_size > MAX_RECORD_BYTES:
            raise NoSuchRecord("not found")
        return path

    def exists(self, record_id: str) -> bool:
        return self._read(record_id) is not None

    def lineage(self) -> Lineage:
        """Files and decisions with how they relate, from the saved records only (no index file)."""
        cache: dict[str, tuple[int, int] | None] = {}
        records = self._records()[:MAX_RECORDS]
        known = {r.id for r in records}
        nodes: dict[str, LineageNode] = {}
        edges: list[LineageEdge] = []
        changed: set[str] = set()
        truncated = False
        for record in records:
            per_input = self._status(record, cache)
            node_id = f"decision:{record.id}"
            if len(nodes) >= MAX_NODES:
                truncated = True
                break
            nodes[node_id] = LineageNode(
                id=node_id, kind="decision", title=record.title, status=self._overall(per_input)
            )
            for role in ("post", "prior", "data"):
                saved = getattr(record.inputs, role)
                if saved is None:
                    continue
                file_id = f"file:{saved.path}"
                if file_id not in nodes:
                    if len(nodes) >= MAX_NODES:
                        truncated = True
                        continue
                    exists = _fingerprint(self._root.path, saved.path, cache) is not None
                    nodes[file_id] = LineageNode(
                        id=file_id,
                        kind="file",
                        role=role,
                        path=saved.path,
                        exists=exists,
                        status="current" if exists else "input_missing",
                    )
                if per_input[role] == "inputs_changed":
                    changed.add(file_id)
                edges.append(LineageEdge(**{"from": file_id, "to": node_id, "role": role}))
            if record.parent_id in known:
                edges.append(LineageEdge(**{"from": f"decision:{record.parent_id}", "to": node_id}))
        for file_id in changed:
            node = nodes[file_id]
            if node.exists:
                nodes[file_id] = node.model_copy(update={"status": "inputs_changed"})
        edges = [e for e in edges if e.from_ in nodes and e.to in nodes]
        return Lineage(nodes=list(nodes.values()), edges=edges, truncated=truncated)

    # -- writing -------------------------------------------------------------------------------------

    def _ensure_folder(self) -> None:
        if not _is_dir_writable(self._root.path):
            raise PermissionError("permission denied")
        try:
            info = os.lstat(self._folder)
        except FileNotFoundError:
            try:
                os.mkdir(self._folder, 0o755)
            except FileExistsError:
                pass
            info = os.lstat(self._folder)
        if not stat.S_ISDIR(info.st_mode):  # a symlink (even to a directory) or a file
            raise UnsafeResultsFolder("the results folder is not a real directory")
        if not _is_dir_writable(self._folder):
            raise PermissionError("permission denied")

    def _count(self) -> int:
        return sum(1 for _ in self._stems())

    @staticmethod
    def _create(path: Path) -> int:
        """A new file that did not exist, no link followed, mode 0o644 (`FileExistsError` otherwise)."""
        fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | _NOFOLLOW | _BINARY, 0o644)
        with contextlib.suppress(OSError, AttributeError):  # the umask must not decide the mode
            os.fchmod(fd, 0o644)
        return fd

    def _reserve(self, title: str, created: datetime) -> str:
        """Create the empty `.json` and `.npz` of a fresh stem (ours alone until replaced); return the stem."""
        for _ in range(16):
            stem = _stem(title, created)
            made: list[Path] = []
            try:
                for suffix in (".json", ".npz"):
                    path = self._folder / f"{stem}{suffix}"
                    os.close(self._create(path))
                    made.append(path)
            except FileExistsError:
                for path in made:
                    with contextlib.suppress(OSError):
                        path.unlink()
                continue
            return stem
        raise ResultsError("no free name")

    def _publish(self, final: Path, write: WriteFn) -> int:
        """Write via `write(file)` to a temp file next to `final` and replace the reservation `final` with it."""
        temp = final.with_name(f".{final.name}.{secrets.token_hex(4)}.tmp")
        fd = self._create(temp)
        try:
            with os.fdopen(fd, "wb") as handle:
                write(handle)
                handle.flush()
                size = os.fstat(handle.fileno()).st_size
            if size > MAX_RECORD_BYTES:
                raise ResultTooLarge("the record is too large")
            os.replace(temp, final)
        except BaseException:
            with contextlib.suppress(OSError):
                temp.unlink()
            raise
        return size

    def save(
        self, record: SavedRecord, arrays: ArraySource, title: str | None = None
    ) -> DecisionSummary:
        """Write `record` (its `id`, `created` and `arrays.file` are set here) and its arrays; `DecisionSummary`.

        `PermissionError` (not writable), `UnsafeResultsFolder`, `TooManyRecords`, `ResultTooLarge`; any other
        failure (a full disk) leaves no file of this request behind.
        """
        created = datetime.now(UTC).replace(microsecond=0)
        self._ensure_folder()
        with _WRITE_LOCK:
            if self._count() >= MAX_RECORDS:
                raise TooManyRecords("too many saved decisions")
            stem = self._reserve(title if title is not None else record.title, created)
        json_path, npz_path = self._folder / f"{stem}.json", self._folder / f"{stem}.npz"
        try:
            rings = len(arrays.rings)
            has_mask = arrays.mask_file is not None or arrays.mask_indices is not None
            final = record.model_copy(
                update={
                    "id": stem,
                    "created": created,
                    "arrays": SavedArrays(
                        file=f"{stem}.npz", n=arrays.n, has_region_mask=has_mask, n_rings=rings
                    ),
                }
            )
            text = json.dumps(
                final.model_dump(by_alias=True, mode="json"), indent=2, ensure_ascii=False
            )
            data = (text + "\n").encode("utf-8")
            if len(data) > MAX_JSON_BYTES:
                raise ResultTooLarge("the record is too large")
            used = self._publish(
                npz_path,
                lambda f: results_io.write_arrays(
                    f, arrays.p_file, arrays.n, arrays.mask_file, arrays.mask_indices, arrays.rings
                ),
            )
            if used + len(data) > MAX_RECORD_BYTES:
                raise ResultTooLarge("the record is too large")
            self._publish(json_path, lambda f: f.write(data))
        except BaseException:
            for path in (json_path, npz_path):  # our reservations (or the finished arrays) only
                with contextlib.suppress(OSError):
                    path.unlink()
            raise
        return self._summary(final, "current")

    def delete(self, record_id: str) -> None:
        """Remove the record `record_id` (`NoSuchRecord` unless its JSON is a valid record of ours)."""
        if self._read(record_id) is None:
            raise NoSuchRecord("not found")
        try:
            (self._folder / f"{record_id}.npz").unlink(missing_ok=True)
            (self._folder / f"{record_id}.json").unlink()
        except FileNotFoundError:
            raise NoSuchRecord("not found") from None
