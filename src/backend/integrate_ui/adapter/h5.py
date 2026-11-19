"""Metadata-only inspection of an HDF5 file through the INTEGRATE library (plan "HDF5 inspector, slice 1").

What comes from where (the response says so in `source`; AGENT.md rule 1, plan R62):

- `file_type`, root attributes and the dataset names: `integrate.integrate_io.hdf5_info(path, verbose=False,
  load_data=False)`. Its `structure` is never filled upstream, and `hdf5_scan` only prints.
- shape, dtype and attributes per dataset: a small, metadata-only `h5py` walk here (`.shape`, `.dtype`, `.attrs`;
  dataset contents are never read). This is a labelled deviation from "reuse, never reimplement", recorded in
  `docs/parity/upstream-requests.md`; replace it when upstream returns the structure.
- PRIOR model parameters: `integrate.integrate_query.get_prior_model_info(path, im)` per `M<i>` dataset. Only the
  three numbers the library's own `prior_describe` prints are derived here (`z[0]`, `z[-1]`, `len(z) - 1`).

Rules kept here:

- Importable without `integrate` or `h5py` (the pydantic models are used by `api/`); both load lazily.
- The HDF5 signature is checked on the first 8 bytes of a regular file BEFORE h5py or the library see it. Only a
  signature at offset 0 counts: a file with an HDF5 user block (signature at 512, 1024, ...) is refused as
  `NotHdf5`. A final symlink, a directory, a FIFO or a socket is refused without being read (the open is
  non-blocking and does not follow symlinks).
- One module lock serialises all library/h5py use, and `redirect_stdout`/`redirect_stderr` (process-global, always
  restored) capture what the library prints, so `serve`'s stdout contract stays clean. Captured text and exception
  detail go to the log (sanitised, `integrate_ui.adapter`) and never to a client; the exceptions raised here carry
  constant messages.
- Links are never followed. The library's own analysis DOES follow links (for an UNKNOWN file it opens every key,
  so an external link makes it open another file, possibly a FIFO that blocks while the lock is held). So an
  iterative, bounded, metadata-only pre-scan (`_has_external_link`, `get(name, getlink=True)` on every entry, no
  link ever opened) runs first, and a file containing an `ExternalLink` is refused as `UnreadableHdf5` without the
  library seeing it. Soft links are harmless to open (they stay inside the file) and are passed on: the names come
  from `visititems` (hard links only), so soft links are not listed, and each name is re-checked with
  `getlink=True` before it is opened. Upstream limitation: a dangling soft link makes the library's analysis of an
  UNKNOWN file fail (`UnreadableHdf5`), and so does a non-UTF-8 byte-string attribute on the root group or in an
  UNKNOWN file.
- `classify_h5` is the light variant for the folder scan: the same guards (signature first, external-link refusal,
  lock, captured output, constant errors) but it returns only the library's `file_type`; no dataset walk.
- Caps: `MAX_SCAN_OBJECTS` objects in the link pre-scan (more: refused), `MAX_DATASETS` datasets (then `truncated`), `MAX_DEPTH` path components (deeper datasets are skipped and
  set `truncated`), `MAX_ATTRS` attributes per object, `MAX_MODELS` prior models. No recursion anywhere.
"""

import contextlib
import errno
import importlib
import io
import logging
import math
import os
import re
import stat
import threading
import unicodedata
from collections.abc import Callable
from pathlib import Path
from typing import Any, Literal, TypeVar

from pydantic import BaseModel
from typing_extensions import TypeAliasType

from integrate_ui.adapter.library import library_info, sanitize_error_text

MAX_DATASETS = 2000
MAX_ATTRS = 100
MAX_DEPTH = 100
MAX_MODELS = 1000
MAX_SCAN_OBJECTS = 100_000
MAX_TEXT_CHARS = 500
MAX_NAME_CHARS = 255
MAX_ARRAY_ELEMENTS = 64
MAX_NESTING = 8

FileType = Literal["DATA", "PRIOR", "POST", "FORWARD", "UNKNOWN"]
_T = TypeVar("_T")

HDF5_SIGNATURE = b"\x89HDF\r\n\x1a\n"

SOURCE_INFO = "integrate.integrate_io.hdf5_info"
SOURCE_PRIOR = "integrate.integrate_query.get_prior_model_info"
SOURCE_WALK = (
    "h5py metadata walk (library gives no structured API; see docs/parity/upstream-requests.md)"
)

logger = logging.getLogger("integrate_ui.adapter")

_LOCK = threading.Lock()
_MODEL_NAME = re.compile(r"M(0|[1-9][0-9]{0,8})")

# A recursive JSON value: the OpenAPI schema is a self-referencing `JsonValue` component.
JsonValue = TypeAliasType(
    "JsonValue", "str | int | float | bool | None | list[JsonValue] | dict[str, JsonValue]"
)


class NotHdf5(Exception):
    """The path is not a regular file that starts with the HDF5 signature. Never reached h5py or the library."""


class UnreadableHdf5(Exception):
    """The file has the HDF5 signature but h5py or the library could not read it."""


class LibraryUnavailable(Exception):
    """The INTEGRATE library cannot be imported."""


class H5Dataset(BaseModel):
    name: str
    shape: list[int]
    dtype: str
    attributes: dict[str, JsonValue]


class PriorModel(BaseModel):
    """One `M<index>` model of a PRIOR file; every field but `index` and `name` is null when the library could not
    describe the model (for example the `x` depth attribute is missing)."""

    index: int
    name: str
    is_discrete: bool | None
    depth_min: float | None
    depth_max: float | None
    n_layers: int | None
    class_names: list[str] | None


class H5Inspection(BaseModel):
    file_name: str
    file_type: FileType
    size_bytes: int
    root_attributes: dict[str, JsonValue]
    datasets: list[H5Dataset]
    truncated: bool
    prior_models: list[PriorModel] | None
    source: dict[str, str]


# -- JSON-safe reduction ------------------------------------------------------------------------------------


def _clean_text(text: str, limit: int) -> str:
    """Control characters and lone surrogates become U+FFFD; at most `limit` characters (the last is `…` if cut)."""
    cleaned = "".join("�" if unicodedata.category(c) in ("Cc", "Cs") else c for c in text[:limit])
    return cleaned if len(text) <= limit else cleaned[: limit - 1] + "…"


def _clean_name(name: object) -> str:
    return _clean_text(name if isinstance(name, str) else str(name), MAX_NAME_CHARS)


def _summary(shape: tuple[int, ...], dtype: object) -> dict[str, JsonValue]:
    return {"array": True, "shape": [int(n) for n in shape], "dtype": str(dtype)}


def json_safe(value: object, _depth: int = 0) -> JsonValue:
    """Reduce an attribute value to something JSON can carry, never failing and never reading more than needed.

    Strings: bytes decoded (undecodable bytes replaced), control characters replaced, 500 characters at most.
    Numbers and bools as they are, numpy scalars converted, NaN and infinities become null. Arrays and lists of
    more than 64 elements become `{"array": true, "shape": [...], "dtype": "..."}`; smaller ones lists of reduced
    values (nesting bounded). Compound, void, vlen, reference, complex and every other kind of value become
    `{"unsupported": "<type name>"}`.
    """
    if value is None or isinstance(value, bool):
        return value
    if isinstance(value, str):
        return _clean_text(value, MAX_TEXT_CHARS)
    if isinstance(value, bytes):
        return _clean_text(value.decode("utf-8", errors="replace"), MAX_TEXT_CHARS)
    if isinstance(value, int):
        return int(value)
    if isinstance(value, float):
        return float(value) if math.isfinite(value) else None
    if type(value).__name__ == "Empty":  # h5py.Empty: an attribute with a null dataspace
        return None
    shape = getattr(value, "shape", None)
    dtype = getattr(value, "dtype", None)
    if dtype is not None and isinstance(
        shape, tuple
    ):  # numpy scalar or array (numpy is not imported here)
        if getattr(dtype, "kind", "") == "V" or getattr(dtype, "names", None):
            return {"unsupported": "void"}
        size = 1
        for extent in shape:
            size *= int(extent)
        if size > MAX_ARRAY_ELEMENTS:
            return _summary(shape, dtype)
        try:
            plain = value.item() if shape == () else value.tolist()
        except Exception:  # noqa: BLE001 - an exotic dtype must degrade, not fail
            return {"unsupported": type(value).__name__}
        return json_safe(plain, _depth + 1) if _depth < MAX_NESTING else {"unsupported": "nested"}
    if isinstance(value, (list, tuple)):
        if _depth >= MAX_NESTING:
            return {"unsupported": "nested"}
        if len(value) > MAX_ARRAY_ELEMENTS:
            return _summary((len(value),), "list")
        return [json_safe(item, _depth + 1) for item in value]
    return {"unsupported": type(value).__name__}


# -- file access -----------------------------------------------------------------------------------------


def _open_regular(path: Path) -> tuple[int, int]:
    """`(file descriptor, size)` of a regular file; closes and raises `NotHdf5` for anything else.

    Opens without blocking (a FIFO would hang) and without following a final symlink. OS errors are re-raised as
    the same kind with a constant message (an OS error's text names the path).
    """
    flags = (
        os.O_RDONLY
        | getattr(os, "O_NONBLOCK", 0)
        | getattr(os, "O_NOFOLLOW", 0)
        | getattr(os, "O_CLOEXEC", 0)
        | getattr(
            os, "O_BINARY", 0
        )  # Windows: text mode would rewrite the signature's \r\n and stop at \x1a
    )
    if not hasattr(os, "O_NOFOLLOW") and os.path.islink(
        path
    ):  # Windows: no flag to refuse a final symlink
        raise NotHdf5("not an HDF5 file")
    try:
        fd = os.open(path, flags)
    except FileNotFoundError:
        raise FileNotFoundError("not found") from None
    except NotADirectoryError:
        raise FileNotFoundError("not found") from None
    except PermissionError:
        if os.path.isdir(path):  # Windows refuses to open a directory with "access denied"
            raise NotHdf5("not an HDF5 file") from None
        raise PermissionError("permission denied") from None
    except OSError as exc:
        if exc.errno in (errno.ELOOP, errno.ENXIO, errno.EISDIR, errno.EMLINK):
            raise NotHdf5("not an HDF5 file") from None  # symlink, socket, directory
        raise OSError("file system error") from None
    try:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode):
            raise NotHdf5("not an HDF5 file")
        return fd, info.st_size
    except BaseException:
        os.close(fd)
        raise


def _check_signature(path: Path) -> int:
    """The size of `path` once it is known to be a regular file starting with the HDF5 signature."""
    fd, size = _open_regular(path)
    try:
        head = os.read(fd, len(HDF5_SIGNATURE))
    except OSError:
        raise OSError("file system error") from None
    finally:
        os.close(fd)
    if head != HDF5_SIGNATURE:
        raise NotHdf5("not an HDF5 file")
    return size


def _has_external_link(h5py: Any, path: Path) -> bool:
    """Does the file hold an `ExternalLink`, or too many objects to say? Iterative, metadata only, no link opened."""
    seen: set[int] = set()
    visited = 0
    with h5py.File(str(path), "r") as handle:
        stack = [handle]
        while stack:
            group = stack.pop()
            if hash(group.id) in seen:  # a hard-link cycle or a group reachable twice
                continue
            seen.add(hash(group.id))
            for name in group:
                visited += 1
                if visited > MAX_SCAN_OBJECTS:
                    return True
                link = group.get(name, getlink=True)
                if isinstance(link, h5py.ExternalLink):
                    return True
                if isinstance(link, h5py.HardLink):
                    child = group.get(name)
                    if isinstance(child, h5py.Group):
                        stack.append(child)
    return False


def _attribute_value(h5py: Any, attrs: Any, key: str) -> JsonValue:
    """One attribute reduced to JSON. Large arrays and unsupported types are described without being read."""
    try:
        attr_id = attrs.get_id(key)
        shape, dtype = attr_id.shape, attr_id.dtype
        if shape is None:
            return None  # null dataspace
        if h5py.check_string_dtype(dtype) is None:
            ref = h5py.check_ref_dtype(dtype)
            if ref is not None:
                return {
                    "unsupported": "region reference"
                    if ref is h5py.RegionReference
                    else "object reference"
                }
            if h5py.check_vlen_dtype(dtype) is not None:
                return {"unsupported": "vlen"}
            if dtype.names:
                return {"unsupported": "compound"}
            if dtype.kind == "V":
                return {"unsupported": "opaque"}
        count = 1
        for extent in shape:
            count *= int(extent)
        if count > MAX_ARRAY_ELEMENTS:
            return _summary(tuple(shape), dtype)
        return json_safe(attrs[key])
    except Exception:
        logger.warning("an HDF5 attribute could not be read", exc_info=True)
        return {"unsupported": "unreadable"}


def _attributes(h5py: Any, obj: Any) -> dict[str, JsonValue]:
    out: dict[str, JsonValue] = {}
    for index, key in enumerate(obj.attrs):
        if index >= MAX_ATTRS:
            break
        out[_clean_name(key)] = _attribute_value(h5py, obj.attrs, key)
    return out


def _walk(h5py: Any, path: Path, names: list[str]) -> tuple[list[H5Dataset], bool]:
    """Shape, dtype and attributes of the datasets `names` (from the library), metadata only."""
    datasets: list[H5Dataset] = []
    truncated = False
    with h5py.File(str(path), "r") as handle:
        for name in names:
            if len(datasets) >= MAX_DATASETS:
                truncated = True
                break
            if name.count("/") + 1 > MAX_DEPTH:
                truncated = True
                continue
            try:
                if not isinstance(handle.get(name, getlink=True), h5py.HardLink):
                    continue  # a soft or external link: never traversed
                obj = handle[name]
                if not isinstance(obj, h5py.Dataset):
                    continue
                try:
                    shape = [int(n) for n in obj.shape or ()]
                    dtype = _clean_text(str(obj.dtype), MAX_NAME_CHARS)
                except Exception:  # noqa: BLE001 - a dtype h5py cannot map
                    shape, dtype = [], "unsupported"
                datasets.append(
                    H5Dataset(
                        name=_clean_text(name, MAX_NAME_CHARS * 4),
                        shape=shape,
                        dtype=dtype,
                        attributes=_attributes(h5py, obj),
                    )
                )
            except Exception:
                logger.warning("an HDF5 object could not be inspected", exc_info=True)
    return datasets, truncated


def _finite(number: float) -> float | None:
    return number if math.isfinite(number) else None


def _prior_model(module: Any, path: Path, index: int) -> PriorModel:
    try:
        info = module.get_prior_model_info(str(path), index)
        z = info["z"]
        depth_min, depth_max, n_layers = (
            float(z[0]),
            float(z[-1]),
            len(z) - 1,
        )  # as `prior_describe`
        raw_names = info["class_name"]
        class_names = (
            None
            if raw_names is None
            else [json_safe(str(n)) for n in list(raw_names.tolist())[:MAX_MODELS]]
        )
        raw_name = info["name"]
        name = json_safe(
            raw_name.decode("utf-8", errors="replace")
            if isinstance(raw_name, bytes)
            else str(raw_name)
        )
        return PriorModel(
            index=index,
            name=name if isinstance(name, str) else f"M{index}",
            is_discrete=bool(info["is_discrete"]),
            depth_min=_finite(depth_min),
            depth_max=_finite(depth_max),
            n_layers=int(n_layers),
            class_names=[n for n in class_names if isinstance(n, str)]
            if class_names is not None
            else None,
        )
    except Exception:
        logger.warning("prior model M%d could not be described", index, exc_info=True)
        return PriorModel(
            index=index,
            name=f"M{index}",
            is_discrete=None,
            depth_min=None,
            depth_max=None,
            n_layers=None,
            class_names=None,
        )


def _library_info(path: Path) -> tuple[Any, dict[str, Any], FileType]:
    """`(h5py, hdf5_info result, file type)` once the file has no external link. Runs under the lock."""
    import h5py

    if _has_external_link(h5py, path):
        logger.warning("an HDF5 file with an external link (or too many objects) was refused")
        raise UnreadableHdf5("unreadable HDF5 file")
    io_module = importlib.import_module("integrate.integrate_io")
    info = io_module.hdf5_info(str(path), verbose=False, load_data=False)
    if info is None:
        raise UnreadableHdf5("unreadable HDF5 file")
    raw_type = info.get("file_type")
    file_type: FileType = (
        raw_type if raw_type in ("DATA", "PRIOR", "POST", "FORWARD") else "UNKNOWN"
    )
    return h5py, info, file_type


def _classify(path: Path, size: int) -> FileType:
    """Only the library's file type (the scan needs nothing else)."""
    return _library_info(path)[2]


def _read(path: Path, size: int) -> H5Inspection:
    """The library and h5py work. Runs under the lock with stdout and stderr redirected."""
    h5py, info, file_type = _library_info(path)
    names = [str(n) for n in info.get("datasets", [])]
    root_attributes = {
        _clean_name(key): json_safe(value)
        for key, value in list(info.get("attributes", {}).items())[:MAX_ATTRS]
    }
    datasets, truncated = _walk(h5py, path, names)
    prior_models: list[PriorModel] | None = None
    source = {
        "file_type": SOURCE_INFO,
        "root_attributes": SOURCE_INFO,
        "dataset_names": SOURCE_INFO,
        "dataset_shape_dtype_attributes": SOURCE_WALK,
    }
    if file_type == "PRIOR":
        query = importlib.import_module("integrate.integrate_query")
        indices = sorted(int(n[1:]) for n in names if _MODEL_NAME.fullmatch(n))
        prior_models = [_prior_model(query, path, index) for index in indices[:MAX_MODELS]]
        source["prior_models"] = SOURCE_PRIOR
    return H5Inspection(
        file_name=_clean_name(path.name),
        file_type=file_type,
        size_bytes=size,
        root_attributes=root_attributes,
        datasets=datasets,
        truncated=truncated,
        prior_models=prior_models,
        source=source,
    )


def _guarded(path: Path, work: Callable[[Path, int], _T]) -> _T:
    """Run `work(path, size)` behind every guard of this module (see the docstring): library available, regular
    file with the HDF5 signature, one lock, captured output, constant errors, detail to the log."""
    if library_info().status != "ok":
        raise LibraryUnavailable("library unavailable")
    size = _check_signature(path)
    out, err = io.StringIO(), io.StringIO()
    failure: Exception | None = None
    result: _T | None = None
    with _LOCK:
        try:
            with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
                result = work(path, size)
        except UnreadableHdf5 as exc:
            failure = exc
        except Exception as exc:  # noqa: BLE001 - library, h5py or file errors: constant message out, detail to the log
            failure = exc
    captured = (out.getvalue() + err.getvalue()).strip()
    if captured:
        logger.warning(
            "the library printed while inspecting a file: %s", sanitize_error_text(captured)
        )
    if failure is not None:
        logger.warning(
            "an HDF5 file could not be inspected: %s",
            sanitize_error_text(str(failure)),
            exc_info=failure,
        )
        raise UnreadableHdf5("unreadable HDF5 file") from None
    assert result is not None
    return result


def inspect_h5(path: Path) -> H5Inspection:
    """Inspect the HDF5 file at `path` (metadata only).

    Raises `LibraryUnavailable`, `NotHdf5` (not a regular file with the signature at offset 0), `UnreadableHdf5`
    (signature valid, h5py or the library failed), and `FileNotFoundError`/`PermissionError` with constant
    messages. See the module docstring for what is read from where and why nothing leaks.
    """
    return _guarded(path, _read)


def classify_h5(path: Path) -> FileType:
    """The library's `file_type` of the HDF5 file at `path` and nothing else; same guards and errors as `inspect_h5`."""
    return _guarded(path, _classify)


def prepare_classification() -> None:
    """Import the library now (seconds on the first call), so a caller can start its clock after the import.

    Raises `LibraryUnavailable`.
    """
    if library_info().status != "ok":
        raise LibraryUnavailable("library unavailable")
    with (
        _LOCK,
        contextlib.redirect_stdout(io.StringIO()),
        contextlib.redirect_stderr(io.StringIO()),
    ):
        importlib.import_module("integrate.integrate_io")
