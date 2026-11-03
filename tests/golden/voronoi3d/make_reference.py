"""Golden reference for the 3D tab (ADR-0011): the upstream Voronoi grid, thresholded and sliced by pyvista.

Run from the project root:

    uv run python tests/golden/voronoi3d/make_reference.py

It writes `reference.json` next to this file. The browser geometry (`src/web/src/viz/voronoi3d/geometry.ts`,
`slices.ts`) must select the same cells, with the same volumes and slice areas.

Steps: a synthetic DATA / PRIOR / POST trio in a temporary folder (48 soundings on a jittered grid, terrain
that varies by about 20 m, 8 irregular layers, NaN below the DOI in some soundings, one NaN gap, one all-NaN
sounding), then `ig.post_to_voronoi_columns` and `ig.voronoi_columns_to_grid`, then `grid.threshold(...)` and
`grid.slice(...)` with `compute_cell_sizes`. Each result is also checked against a direct computation from the
columns (shoelace area x thickness, chord length x overlap), so a wrong mapping fails here and not in the
browser test.
"""

from __future__ import annotations

import importlib.metadata
import json
import math
import subprocess
import sys
import tempfile
from pathlib import Path
from typing import Any

import h5py
import numpy as np

HERE = Path(__file__).resolve().parent
REFERENCE = HERE / "reference.json"
COMMAND = "uv run python tests/golden/voronoi3d/make_reference.py"

# Layout: an 8 x 6 grid with 40 m spacing at UTM-size coordinates, jittered by up to 11 m.
X0, Y0 = 550000.0, 6200000.0
N_X, N_Y, SPACING = 8, 6, 40.0
N = N_X * N_Y
R_MAX = 30.0  # smaller than the spacing: the outer cells are clipped by the square
# Layer tops [m]; the library makes the last layer as thick as the one above it (8 m)
DEPTHS = np.array([0.0, 2.0, 4.5, 8.0, 12.5, 18.0, 25.0, 33.0])
CLIM = [5.0, 500.0]  # the prior's colour limits; all values lie inside
ALL_NAN = 29  # this sounding is NaN in every layer: it gets no column
GAP = (20, 3)  # (sounding, layer): a NaN layer between two finite ones

# (name, scalars, [lo, hi] in value units). `scalars` is the cell array pyvista thresholds on, as
# `ig.plot_voronoi_3d` does: 'log10_value' with log10 of the range when the columns are on a log scale.
THRESHOLDS = [
    ("value_mid", "value", [25.2, 123.1]),
    ("log_low", "log10_value", [8.4, 29.4]),
    ("none", "value", [600.0, 900.0]),
    ("all_clim", "log10_value", CLIM),
]

# (normal, position). x, y: absolute metres; z: elevation [m], not exaggerated. None of them lies within
# MIN_MARGIN of a vertex coordinate (polygon vertices and sounding locations, which are the fan centres of
# the wedges) or of a layer boundary; the generator asserts it and records each case's margin.
SLICES = [
    ("x", X0 + 91.5),
    ("x", X0 + 199.0),
    ("y", Y0 + 67.9),
    ("y", Y0 + 150.95),
    ("z", 37.4),
    ("z", 25.1),
    ("z", 44.75),  # above the surface of 27 columns: only the higher ones are cut
]
MIN_MARGIN = 0.05  # [m]
MIN_THRESHOLD_MARGIN = 5e-3  # min |log10(value) - log10(bound)| over all finite values


def layout() -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Sounding x, y and surface elevation (deterministic, no random generator)."""
    i = np.arange(N)
    col, row = i % N_X, i // N_X
    x = X0 + SPACING * col + 11.0 * np.sin(1.3 * i + 0.4)
    y = Y0 + SPACING * row + 9.0 * np.cos(0.7 * i + 1.1) + 4.0 * col
    elevation = 40.0 + 6.0 * np.sin(1.7 * i) + 0.06 * (x - X0) - 0.05 * (y - Y0)
    return x, y, elevation


def model_values() -> np.ndarray:
    """(N, nz) resistivity-like values in (5, 500), with NaN layers."""
    i = np.arange(N)[:, None].astype(float)
    k = np.arange(len(DEPTHS))[None, :].astype(float)
    v = 10.0 ** (1.5 + 0.55 * np.sin(0.9 * i + 0.7 * k) + 0.2 * np.cos(0.31 * i * k))
    v[np.arange(N) % 7 == 3, 6:] = np.nan  # below the DOI
    v[np.arange(N) % 11 == 5, 5:] = np.nan
    v[GAP] = np.nan
    v[ALL_NAN] = np.nan
    return v


def write_trio(root: Path) -> Path:
    """DATA, PRIOR and POST files in `root`; returns the POST path."""
    x, y, elevation = layout()
    vectors = (
        ("UTMX", x),
        ("UTMY", y),
        ("ELEVATION", elevation),
        ("LINE", 1.0 + np.arange(N) // N_X),
    )
    with h5py.File(root / "data.h5", "w") as f:
        for name, values in vectors:
            f[name] = np.asarray(values, dtype="f8")[:, None]
        f["D1/d_obs"] = np.ones((N, 3))
    with h5py.File(root / "prior.h5", "w") as f:
        m1 = f.create_dataset("M1", data=np.ones((10, len(DEPTHS))))
        m1.attrs["x"] = DEPTHS
        m1.attrs["is_discrete"] = 0
        m1.attrs["clim"] = np.array(CLIM)
    with h5py.File(root / "post.h5", "w") as f:
        for name, values in vectors:
            f[name] = np.asarray(values, dtype="f8")[:, None]
        f["M1/Median"] = model_values()
        f.attrs["f5_prior"] = "prior.h5"
        f.attrs["f5_data"] = "data.h5"
    return root / "post.h5"


def _polygon(columns: dict[str, Any], c: int) -> np.ndarray:
    off = columns["poly_offset"]
    return np.asarray(columns["poly_xy"][off[c] : off[c + 1]], dtype=float)


def _shoelace(p: np.ndarray) -> float:
    x, y = p[:, 0] - p[0, 0], p[:, 1] - p[0, 1]  # relative: UTM-size products lose digits
    return 0.5 * float(np.sum(x * np.roll(y, -1) - np.roll(x, -1) * y))


def _chord(p: np.ndarray, axis: int, pos: float) -> float:
    """Length of the cut of a convex polygon by the line `coordinate[axis] == pos`."""
    other = 1 - axis
    hits = []
    for a, b in zip(p, np.roll(p, -1, axis=0)):
        if (a[axis] - pos) * (b[axis] - pos) < 0:
            t = (pos - a[axis]) / (b[axis] - a[axis])
            hits.append(a[other] + t * (b[other] - a[other]))
    return max(hits) - min(hits) if len(hits) >= 2 else 0.0


def _prism_key(sounding_to_column: dict[int, int], layer_of_iz: dict[int, int], s: int, iz: int):
    return sounding_to_column[int(s)], layer_of_iz[int(iz)]


def _close(a: float, b: float, what: str) -> None:
    if not math.isclose(a, b, rel_tol=1e-9, abs_tol=1e-9):
        raise AssertionError(f"{what}: pyvista {a!r} != direct {b!r}")


def threshold_cases(columns, grid, maps) -> list[dict[str, Any]]:
    values = columns["values"]
    finite = values[np.isfinite(values)]
    thickness = np.diff(columns["z"])
    cases = []
    for name, scalars, (lo, hi) in THRESHOLDS:
        margin = float(np.min(np.abs(np.log10(finite)[:, None] - np.log10([lo, hi])[None, :])))
        if margin < MIN_THRESHOLD_MARGIN:
            raise AssertionError(f"threshold {name}: a value lies within {margin} of a bound")
        rng = np.log10([lo, hi]) if scalars == "log10_value" else np.array([lo, hi])
        sel = grid.threshold([float(rng[0]), float(rng[1])], scalars=scalars)
        volume: dict[tuple[int, int], float] = {}
        if sel.n_cells:
            sizes = sel.compute_cell_sizes(length=False, area=False, volume=True)
            for s, iz, vol in zip(
                sizes.cell_data["sounding"], sizes.cell_data["iz"], sizes.cell_data["Volume"]
            ):
                key = _prism_key(*maps, s, iz)
                volume[key] = volume.get(key, 0.0) + float(vol)
        cells = sorted(volume)
        # Direct check: the same cells as a plain range test on the columns, and prism volumes
        # equal to polygon area x layer thickness.
        expected = sorted(
            (c, k) for c, k in zip(*np.nonzero(np.isfinite(values))) if lo <= values[c, k] <= hi
        )
        if cells != [(int(c), int(k)) for c, k in expected]:
            raise AssertionError(f"threshold {name}: pyvista cells differ from the range test")
        for c, k in cells:
            _close(volume[c, k], _shoelace(_polygon(columns, c)) * thickness[k], f"volume {c},{k}")
        cases.append(
            {
                "name": name,
                "range": [lo, hi],
                "scalars": scalars,
                "range_scalars": [float(rng[0]), float(rng[1])],
                "cells": [[c, k] for c, k in cells],
                "n_cells": len(cells),
                "volume": float(sum(volume.values())),
                "value_margin_log10": margin,
            }
        )
    return cases


def slice_cases(columns, grid, maps) -> list[dict[str, Any]]:
    xy = np.asarray(columns["xy"], dtype=float)
    poly = np.asarray(columns["poly_xy"], dtype=float)
    elev = np.asarray(columns["elevation"], dtype=float)
    z_lev = np.asarray(columns["z"], dtype=float)
    finite = np.isfinite(columns["values"])
    tops = elev[:, None] - z_lev[None, :]  # (Nc, nz + 1) elevations of the layer boundaries
    cx, cy, cz = grid.center
    cases = []
    for normal, pos in SLICES:
        axis = "xyz".index(normal)
        if axis < 2:
            coords = np.r_[poly[:, axis], xy[:, axis]]
        else:
            coords = tops.ravel()
        margin = float(np.min(np.abs(coords - pos)))
        if margin < MIN_MARGIN:
            raise AssertionError(f"slice {normal}={pos}: within {margin} m of a vertex or boundary")
        origin = [cx, cy, cz]
        origin[axis] = pos
        sl = grid.slice(normal=normal, origin=origin)
        area: dict[tuple[int, int], float] = {}
        if sl.n_cells:
            sizes = sl.compute_cell_sizes(length=False, area=True, volume=False)
            for s, iz, a in zip(
                sizes.cell_data["sounding"], sizes.cell_data["iz"], sizes.cell_data["Area"]
            ):
                key = _prism_key(*maps, s, iz)
                area[key] = area.get(key, 0.0) + float(a)
        # Direct check: every cut prism, with area chord x thickness (x, y) or polygon area (z).
        direct: dict[tuple[int, int], float] = {}
        for c in range(len(xy)):
            p = _polygon(columns, c)
            for k in np.nonzero(finite[c])[0]:
                if axis < 2:
                    a = _chord(p, axis, pos) * (z_lev[k + 1] - z_lev[k])
                elif tops[c, k + 1] < pos < tops[c, k]:
                    a = _shoelace(p)
                else:
                    a = 0.0
                if a > 0:
                    direct[c, int(k)] = a
        if sorted(area) != sorted(direct):
            raise AssertionError(f"slice {normal}={pos}: pyvista cells differ from the direct cut")
        for key, a in area.items():
            _close(a, direct[key], f"slice area {key}")
        cells = sorted(area)
        cases.append(
            {
                "normal": normal,
                "pos": float(pos),
                "cells": [[c, k, area[c, k]] for c, k in cells],
                "n_cells": len(cells),
                "total_area": float(sum(area.values())),
                "margin": margin,
            }
        )
    return cases


def _json_columns(columns: dict[str, Any]) -> dict[str, Any]:
    xy = np.asarray(columns["xy"], dtype=float)
    elev = np.asarray(columns["elevation"], dtype=float)
    values = np.asarray(columns["values"], dtype=float)
    return {
        "origin": [float(xy[:, 0].mean()), float(xy[:, 1].mean()), float(elev.max())],
        "sounding": [int(s) for s in columns["sounding"]],
        "xy": xy.tolist(),
        "elevation": elev.tolist(),
        "poly_offset": [int(o) for o in columns["poly_offset"]],
        "poly_xy": np.asarray(columns["poly_xy"], dtype=float).tolist(),
        "z": np.asarray(columns["z"], dtype=float).tolist(),
        "iz": [int(i) for i in columns["iz"]],
        "values": [[None if not np.isfinite(v) else float(v) for v in row] for row in values],
        "log": bool(columns["log"]),
        "clim": [float(c) for c in columns["clim"]],
        "key": str(columns["key"]),
    }


def _library_sha(module_file: str) -> str:
    try:
        out = subprocess.run(
            ["git", "-C", str(Path(module_file).parent), "rev-parse", "HEAD"],
            capture_output=True,
            text=True,
            check=True,
        )
    except (OSError, subprocess.CalledProcessError):
        return "unknown"
    return out.stdout.strip()


def build_reference() -> dict[str, Any]:
    """The reference as a dict (also used by `test_reference.py`, which compares it to the file)."""
    import integrate as ig
    import pyvista as pv

    with tempfile.TemporaryDirectory() as tmp:
        columns = ig.post_to_voronoi_columns(str(write_trio(Path(tmp))), r_max=R_MAX)
    grid = ig.voronoi_columns_to_grid(columns)
    sounding_to_column = {int(s): c for c, s in enumerate(columns["sounding"])}
    layer_of_iz = {int(iz): k for k, iz in enumerate(columns["iz"])}
    maps = (sounding_to_column, layer_of_iz)
    return {
        "meta": {
            "library": "integrate_module",
            "library_version": importlib.metadata.version("integrate_module"),
            "library_git_sha": _library_sha(ig.__file__),
            "pyvista_version": pv.__version__,
            "generator": COMMAND,
            "upstream_calls": [
                f"ig.post_to_voronoi_columns(post, r_max={R_MAX})",
                "ig.voronoi_columns_to_grid(columns)",
                "grid.threshold([lo, hi], scalars=scalars)",
                "grid.slice(normal=normal, origin=origin)",
                "compute_cell_sizes()",
            ],
            "n_soundings_in_file": N,
            "all_nan_sounding": ALL_NAN,
            "nan_gap": list(GAP),
            "r_max": R_MAX,
            "min_slice_margin_m": MIN_MARGIN,
            "min_threshold_margin_log10": MIN_THRESHOLD_MARGIN,
            "n_grid_wedges": int(grid.n_cells),
        },
        "columns": _json_columns(columns),
        "threshold_cases": threshold_cases(columns, grid, maps),
        "slice_cases": slice_cases(columns, grid, maps),
    }


def dumps(reference: dict[str, Any]) -> str:
    """Compact, deterministic JSON (one line per top-level key would not help a diff much)."""
    return json.dumps(reference, allow_nan=False, separators=(",", ":"), sort_keys=False) + "\n"


def main() -> int:
    text = dumps(build_reference())
    REFERENCE.write_text(text, encoding="utf-8")
    print(f"wrote {REFERENCE} ({len(text.encode()) / 1024:.1f} KB)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
