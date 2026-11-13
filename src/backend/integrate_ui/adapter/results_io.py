"""The array files of results: a saved decision (`decisions/<stem>.npz`, ADR-0010) and the Voronoi columns of a
`voronoi3d` job (in the job's private directory); write, and read back, with numpy.

The only numpy of the saved-results feature (`project/results.py` has none). Layout, readable with `numpy.load`:

- `P`: float32 `[N]`, the probability per sounding of the FILE;
- `region_mask_bits` (only with a region): `numpy.packbits` of the boolean mask in FILE index order, plus
  `region_mask_n` (N) and `region_mask_n_true` (soundings in the region); unpack with
  `numpy.unpackbits(bits)[:n].astype(bool)`;
- `n_rings`, `rings_0` ... `rings_{n_rings - 1}`: float64 `[k, 2]` closed rings of absolute x, y (exterior first).

The Voronoi columns (`voronoi3d_columns.npz`, written by the worker) hold the dict `post_to_voronoi_columns`
returned, unchanged: its arrays as stored (float64, int64), `key` as a 0-d string, `im` int64, `log` and
`is_discrete` bool; `read_voronoi_columns` gives the same dict back (for `voronoi_columns_to_grid`).
`pack_voronoi` turns it into the wire body of `GET /api/jobs/{id}/voronoi3d` (`Voronoi3dMeta`: float32 relative to
an origin, uint32 indices, blocks 4-byte aligned) and the job's size summary (`Voronoi3dResult`). With
`uncertainty_stat`, `align_uncertainty` puts the values of the second library call on the rows of the first
(by sounding) and `pack_voronoi` appends them as the 7th block `uncertainty`.

Importable without `integrate`; numpy is imported lazily.
"""

import importlib
import zipfile
from collections.abc import Sequence
from pathlib import Path
from typing import IO, Any

from integrate_ui.adapter.post_arrays import ArrayResult, NotPosterior
from integrate_ui.jobs.models import (
    VORONOI3D_BLOCKS,
    VORONOI3D_UNCERTAINTY_BLOCK,
    MaskMeta,
    RegionPolygon,
    Voronoi3dBlock,
    Voronoi3dMeta,
    Voronoi3dParams,
)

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


# -- Voronoi columns of a voronoi3d job ------------------------------------------------------------------

VORONOI_ARRAYS = (
    "sounding",
    "xy",
    "elevation",
    "poly_xy",
    "poly_offset",
    "z",
    "iz",
    "values",
    "clim",
    "cmap_rgb",
)
VORONOI_SCALARS = ("key", "im", "log", "is_discrete")
LUT_SIZE = 256
UNCERTAINTY_PERCENTILES = (5.0, 95.0)


def write_voronoi_columns(target: Path, columns: dict[str, Any]) -> None:
    """Save the library's columns dict at `target` (a `.npz` name), unchanged (no pickle)."""
    import numpy as np

    arrays: dict[str, Any] = {name: np.asarray(columns[name]) for name in VORONOI_ARRAYS}
    arrays["key"] = np.str_(columns["key"])
    arrays["im"] = np.int64(columns["im"])
    arrays["log"] = np.bool_(columns["log"])
    arrays["is_discrete"] = np.bool_(columns["is_discrete"])
    np.savez(target, **arrays)


def read_voronoi_columns(path: Path) -> dict[str, Any]:
    """The columns dict as `post_to_voronoi_columns` returned it (`BadArrays` when a member is missing)."""
    with _open(path) as archive:
        try:
            columns: dict[str, Any] = {name: archive[name] for name in VORONOI_ARRAYS}
            columns["key"] = str(archive["key"])
            columns["im"] = int(archive["im"])
            columns["log"] = bool(archive["log"])
            columns["is_discrete"] = bool(archive["is_discrete"])
        except KeyError:
            raise BadArrays("not the columns of a voronoi3d job") from None
    columns["clim"] = [float(v) for v in columns["clim"]]
    return columns


def _hex(rgb: Any) -> list[str]:
    to_hex = importlib.import_module("matplotlib.colors").to_hex
    return [to_hex(c) for c in rgb]


def align_uncertainty(columns: dict[str, Any], extra: dict[str, Any]) -> Any:
    """The values of the second `post_to_voronoi_columns` (`extra`, called with `ii` = `columns["sounding"]`) on the
    rows of `columns`: float64 `[Nc, nz]`, NaN for a column `extra` has no row for (the library leaves out soundings
    that are all NaN, and cells without area). ValueError when the layers (`iz`) differ, or `extra` has a sounding
    `columns` has not, or twice, or its shapes are not the documented ones."""
    import numpy as np

    sounding = np.asarray(columns["sounding"], dtype=np.int64).ravel()
    iz = np.asarray(columns["iz"], dtype=np.int64).ravel()
    other = np.asarray(extra["sounding"], dtype=np.int64).ravel()
    other_iz = np.asarray(extra["iz"], dtype=np.int64).ravel()
    values = np.asarray(extra["values"], dtype=np.float64)
    if other_iz.shape != iz.shape or not np.array_equal(other_iz, iz):
        raise ValueError("the uncertainty layers are not those of the statistic")
    if values.shape != (other.size, iz.size):
        raise ValueError("the uncertainty columns do not have the documented shapes")
    if np.unique(other).size != other.size:
        raise ValueError("a sounding twice in the uncertainty columns")
    order = np.argsort(sounding, kind="stable")
    at = np.searchsorted(sounding, other, sorter=order)
    found = at < sounding.size
    found[found] = sounding[order[at[found]]] == other[found]
    if not found.all():
        raise ValueError("an uncertainty column of a sounding without a column")
    aligned = np.full((sounding.size, iz.size), np.nan)
    aligned[order[at]] = values
    return aligned


def pack_voronoi(
    columns: dict[str, Any],
    params: Voronoi3dParams,
    n_soundings: int,
    call_text: str,
    n_not_inverted: int = 0,
    uncertainty: Any = None,
    uncertainty_stat: str | None = None,
    probability: tuple[int, str, str] | None = None,
) -> tuple[list[Any], dict[str, Any], dict[str, Any]]:
    """The wire blocks (numpy arrays, in `VORONOI3D_BLOCKS` order), the `Voronoi3dMeta` fields and the
    `Voronoi3dResult` fields (without `max_vtu_wedges`; `n_duplicate` 0 when the library does not report it) of the
    library's columns. `n_not_inverted`: selected soundings left out because their run did not invert them. ValueError
    when the columns are not what the library documents (shapes, finite coordinates, indices inside the file).

    `uncertainty` (with `uncertainty_stat`, the statistic it is: named in the request, or what `auto` resolved
    to): `[Nc, n_layers]` values on the rows of `columns` (`align_uncertainty`), sent as the 7th block `uncertainty`
    with `uncertainty_stat`, `uncertainty_range` and `uncertainty_percentiles` in the meta (over the float32 values
    as sent, on the cells where the value and the uncertainty are both finite: a flat range is exactly the cells'
    value; None when no cell is: the block is sent all the same). ValueError
    when its shape differs. Without it the blocks and the meta are those of before.

    `probability` `(class_id, class_name, colour_source)`: `columns` hold the probability of that class (the app's
    read of `/M{im}/P`, key `P`, clim [0, 1], the temperature colours): the meta gets `class_id`, `class_name` and
    `colour_source`."""
    import numpy as np

    if (uncertainty is None) != (uncertainty_stat is None) or (
        uncertainty_stat is not None and params.uncertainty_stat not in ("auto", uncertainty_stat)
    ):
        raise ValueError("the uncertainty does not match the request")

    xy = np.asarray(columns["xy"], dtype=np.float64)
    elevation = np.asarray(columns["elevation"], dtype=np.float64)
    offset = np.asarray(columns["poly_offset"], dtype=np.int64)
    poly = np.asarray(columns["poly_xy"], dtype=np.float64)
    values = np.asarray(columns["values"], dtype=np.float64)
    sounding = np.asarray(columns["sounding"], dtype=np.int64)
    z = np.asarray(columns["z"], dtype=np.float64)
    iz = np.asarray(columns["iz"], dtype=np.int64)
    clim = [float(v) for v in np.asarray(columns["clim"], dtype=np.float64).ravel()]
    rgb = np.asarray(columns["cmap_rgb"], dtype=np.float64)
    nc, nv, nz = xy.shape[0], poly.shape[0], iz.shape[0]
    if (
        nc < 1
        or nz < 1
        or xy.shape != (nc, 2)
        or elevation.shape != (nc,)
        or offset.shape != (nc + 1,)
        or poly.shape != (nv, 2)
        or values.shape != (nc, nz)
        or sounding.shape != (nc,)
        or z.shape != (nz + 1,)
        or rgb.shape != (LUT_SIZE, 3)
        or len(clim) != 2
    ):
        raise ValueError("the columns do not have the documented shapes")
    if offset[0] != 0 or offset[-1] != nv or np.any(np.diff(offset) < 3):
        raise ValueError("the cell offsets are not valid")
    if not (np.isfinite(xy).all() and np.isfinite(poly).all() and np.isfinite(elevation).all()):
        raise ValueError("coordinates or elevations are not finite")
    if not np.isfinite(z).all() or not np.isfinite(clim).all() or not np.isfinite(rgb).all():
        raise ValueError("depths or colours are not finite")
    if sounding.min() < 0 or sounding.max() >= n_soundings:
        raise ValueError("a sounding outside the file")
    finite = np.isfinite(values)
    if not finite.any():
        raise ValueError("no finite value")
    origin = [float(xy[:, 0].mean()), float(xy[:, 1].mean()), float(elevation.max())]
    blocks = [
        (xy - origin[:2]).astype("<f4"),
        (elevation - origin[2]).astype("<f4"),
        offset.astype("<u4"),
        (poly - origin[:2]).astype("<f4"),
        values.astype("<f4"),
        sounding.astype("<u4"),
    ]
    names = list(VORONOI3D_BLOCKS)
    extra: dict[str, Any] = {}
    if probability is not None:
        extra = {
            "class_id": probability[0],
            "class_name": probability[1],
            "colour_source": probability[2],
        }
    if uncertainty is not None:
        spread = np.asarray(uncertainty, dtype=np.float64)
        if spread.shape != (nc, nz):
            raise ValueError("the uncertainty does not have the shape of the values")
        sent = spread.astype("<f4")
        # the cells that are drawn and have one, as the client reads them (float32; float64 holds each exactly)
        known = sent[np.isfinite(sent) & finite].astype(np.float64)
        blocks.append(sent)
        names.append(VORONOI3D_UNCERTAINTY_BLOCK)
        extra |= {
            "uncertainty_stat": uncertainty_stat,
            "uncertainty_range": [float(known.min()), float(known.max())] if known.size else None,
            "uncertainty_percentiles": [
                float(v) for v in np.percentile(known, UNCERTAINTY_PERCENTILES)
            ]
            if known.size
            else None,
        }
    described, at = [], 0
    for name, block in zip(names, blocks, strict=True):
        dtype = "float32" if block.dtype.kind == "f" else "uint32"
        described.append(
            Voronoi3dBlock(
                name=name,  # type: ignore[arg-type]
                dtype=dtype,
                shape=list(block.shape),
                offset_bytes=at,
                nbytes=int(block.nbytes),
            )
        )
        at += int(block.nbytes)  # every dtype is 4 bytes wide: each block starts 4-byte aligned
    nverts = np.diff(offset)
    present = values[finite]
    value_range = [float(present.min()), float(present.max())]
    meta = Voronoi3dMeta(
        n_columns=nc,
        n_vertices=nv,
        n_layers=nz,
        n_soundings=n_soundings,
        stride=params.stride,
        iz_step=params.iz_step,
        r_max=params.r_max,
        z_max=params.z_max,
        origin=origin,
        z=[float(v) for v in z],
        iz=[int(v) for v in iz],
        stat=str(columns["key"]),
        model=int(columns["im"]),
        log=bool(columns["log"]),
        is_discrete=bool(columns["is_discrete"]),
        clim=clim,
        lut=_hex(rgb),
        value_range=value_range,
        bounds=[
            float(poly[:, 0].min()),
            float(poly[:, 0].max()),
            float(poly[:, 1].min()),
            float(poly[:, 1].max()),
            float((elevation - z[-1]).min()),
            float(elevation.max()),
        ],
        blocks=described,
        library_call=call_text,
        n_not_inverted=n_not_inverted,
        **extra,
    )
    result = {
        "n_columns": nc,
        "n_vertices": nv,
        "n_layers": nz,
        "layer_cells": nc * nz,
        "n_finite_cells": int(finite.sum()),
        "n_wedges": int((nverts * finite.sum(axis=1)).sum()),
        "value_range": value_range,
        "body_bytes": at,
        "n_duplicate": _count(columns.get("n_duplicate", 0)),  # absent before integrate 1.0.1
        "n_not_inverted": n_not_inverted,
    }
    return blocks, meta.model_dump(mode="json"), result


def _count(value: Any) -> int:
    """A non-negative count the library reports (ValueError when it is not one)."""
    count = int(value)
    if count < 0 or count != value:
        raise ValueError("not a count")
    return count
