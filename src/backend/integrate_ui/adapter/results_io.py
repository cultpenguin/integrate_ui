"""The array file of a saved decision (`decisions/<stem>.npz`, ADR-0010): write, and read back, with numpy.

The only numpy of the saved-results feature (`project/results.py` has none). Layout, readable with `numpy.load`:

- `P`: float32 `[N]`, the probability per sounding of the FILE;
- `region_mask_bits` (only with a region): `numpy.packbits` of the boolean mask in FILE index order, plus
  `region_mask_n` (N) and `region_mask_n_true` (soundings in the region); unpack with
  `numpy.unpackbits(bits)[:n].astype(bool)`;
- `n_rings`, `rings_0` ... `rings_{n_rings - 1}`: float64 `[k, 2]` closed rings of absolute x, y (exterior first).

Importable without `integrate`; numpy is imported lazily.
"""

import zipfile
from collections.abc import Sequence
from pathlib import Path
from typing import IO, Any

from integrate_ui.adapter.post_arrays import ArrayResult, NotPosterior
from integrate_ui.jobs.models import MaskMeta, RegionPolygon

MAX_UNCOMPRESSED = 256 * 1024**2  # refuse an array file that would inflate beyond this


class BadArrays(NotPosterior):
    """The array file is missing a member, has the wrong shape or is not what the record says."""


def write_arrays(
    target: IO[bytes],
    p_file: Path,
    n: int,
    mask_file: Path | None,
    mask_indices: Sequence[int] | None,
    rings: Sequence[Sequence[Sequence[float]]],
) -> None:
    """Write the array file to the open binary file `target`.

    `p_file` is the job's float64 `P.npy`; the mask is `mask_file` (a region job's `mask.npy`) or built from the
    file indices `mask_indices` (a lasso); neither: a decision without a region.
    """
    import numpy as np

    p = np.load(p_file, allow_pickle=False)
    if p.shape != (n,):
        raise BadArrays("the probability does not match the posterior")
    arrays: dict[str, Any] = {"P": p.astype("<f4")}
    mask: Any = None
    if mask_file is not None:
        mask = np.load(mask_file, allow_pickle=False).astype(bool)
    elif mask_indices is not None:
        mask = np.zeros(n, dtype=bool)
        mask[np.asarray(mask_indices, dtype=np.int64)] = True
    if mask is not None:
        if mask.shape != (n,):
            raise BadArrays("the region does not match the posterior")
        arrays["region_mask_bits"] = np.packbits(mask)
        arrays["region_mask_n"] = np.int64(n)
        arrays["region_mask_n_true"] = np.int64(mask.sum())
    arrays["n_rings"] = np.int64(len(rings))
    for i, ring in enumerate(rings):
        arrays[f"rings_{i}"] = np.asarray(ring, dtype="<f8").reshape(-1, 2)
    np.savez_compressed(target, **arrays)


def _open(path: Path) -> Any:
    import numpy as np

    try:
        archive = np.load(path, allow_pickle=False)
    except (FileNotFoundError, PermissionError):
        raise
    except (zipfile.BadZipFile, ValueError, OSError, EOFError):
        raise BadArrays("not an array file") from None
    zipped = getattr(archive, "zip", None)  # a bare `.npy` is an array, not an archive
    if zipped is None or sum(info.file_size for info in zipped.infolist()) > MAX_UNCOMPRESSED:
        getattr(archive, "close", lambda: None)()
        raise BadArrays("not an array file, or too large")
    return archive


def read_p(path: Path, n: int) -> Any:
    """The float32 `[N]` probability of a saved decision (`BadArrays` when it is not N long)."""
    with _open(path) as archive:
        try:
            p = archive["P"]
        except KeyError:
            raise BadArrays("no probability") from None
    if p.shape != (n,):
        raise BadArrays("the probability does not match the posterior")
    return p


def read_mask(path: Path) -> tuple[Any, int]:
    """The uint8 mask `[N]` (FILE index order) and the number of soundings in the region, or `KeyError` when the
    decision has no region."""
    import numpy as np

    with _open(path) as archive:
        bits, n = archive["region_mask_bits"], int(archive["region_mask_n"])
        n_true = int(archive["region_mask_n_true"])
    mask = np.unpackbits(bits)[:n].astype(np.uint8)
    if mask.size != n or int(mask.sum()) != n_true:
        raise BadArrays("the region is damaged")
    return mask, n_true


def read_rings(path: Path) -> list[list[list[float]]]:
    with _open(path) as archive:
        count = int(archive["n_rings"])
        return [archive[f"rings_{i}"].tolist() for i in range(count)]


def saved_region_mask(path: Path, label: str) -> ArrayResult:
    """The mask of a saved decision as `GET /api/jobs/{id}/region` serves it (raw uint8, FILE indices)."""
    try:
        mask, n_true = read_mask(path)
    except KeyError:
        raise BadArrays("no region") from None
    meta = MaskMeta(shape=[int(mask.size)], n_total=int(mask.size), n_true=n_true, label=label)
    return ArrayResult(mask.tobytes(), meta)  # type: ignore[arg-type]


def saved_polygon(path: Path, simplify_tolerance_m: float) -> RegionPolygon:
    rings = read_rings(path)
    return RegionPolygon(
        rings=rings,
        n_vertices=sum(len(r) for r in rings),
        simplify_tolerance_m=simplify_tolerance_m,
    )
