"""The committed 3D golden reference (`reference.json`) still matches the library and pyvista.

`make_reference.build_reference()` regenerates it in memory. A library or pyvista change that alters the
Voronoi cells, the prisms, the threshold or the slices fails here; rerun
`uv run python tests/golden/voronoi3d/make_reference.py` after review (README.md).
"""

from __future__ import annotations

import json
import math
from typing import Any

import make_reference
import pytest

REL = 1e-6
# Absolute coordinates [m] (UTM-size x, y; elevations): a relative 1e-6 of 6e6 m would be 6 m, so these
# are compared to 1 micrometre instead.
COORDINATE_KEYS = {"origin", "xy", "poly_xy", "elevation", "pos"}
COORDINATE_ABS = 1e-6


@pytest.fixture(scope="module")
def committed() -> dict[str, Any]:
    return json.loads(make_reference.REFERENCE.read_text(encoding="utf-8"))


@pytest.fixture(scope="module")
def fresh(isolated) -> dict[str, Any]:
    # The same JSON round trip as the file (tuples become lists, floats stay float64); built in a fresh process
    # (tests/golden/conftest.py).
    return json.loads(make_reference.dumps(isolated(make_reference.build_reference)))


def _diff(a: Any, b: Any, path: str, coordinate: bool, out: list[str]) -> None:
    if len(out) >= 20:
        return
    if isinstance(a, dict) and isinstance(b, dict):
        if a.keys() != b.keys():
            out.append(f"{path}: keys {sorted(a)} != {sorted(b)}")
            return
        for k in a:
            _diff(a[k], b[k], f"{path}.{k}", coordinate or k in COORDINATE_KEYS, out)
    elif isinstance(a, list) and isinstance(b, list):
        if len(a) != len(b):
            out.append(f"{path}: length {len(a)} != {len(b)}")
            return
        for i, (x, y) in enumerate(zip(a, b)):
            _diff(x, y, f"{path}[{i}]", coordinate, out)
    elif isinstance(a, bool) or isinstance(b, bool) or isinstance(a, int) and isinstance(b, int):
        if a != b or type(a) is not type(b):
            out.append(f"{path}: {a!r} != {b!r}")
    elif isinstance(a, int | float) and isinstance(b, int | float):
        if coordinate:
            ok = math.isclose(a, b, rel_tol=0.0, abs_tol=COORDINATE_ABS)
        else:
            ok = math.isclose(a, b, rel_tol=REL, abs_tol=1e-12)
        if not ok:
            out.append(f"{path}: {a!r} != {b!r}")
    elif a != b:
        out.append(f"{path}: {a!r} != {b!r}")


def test_reference_matches_a_fresh_run(committed, fresh):
    """Everything but `meta` (versions, SHA) equals a fresh run: ints exactly, floats to 1e-6 relative."""
    out: list[str] = []
    for key in ("columns", "threshold_cases", "slice_cases"):
        _diff(committed[key], fresh[key], key, False, out)
    assert not out, "reference.json is out of date (regenerate after review):\n" + "\n".join(out)
    assert committed.keys() == fresh.keys()
    assert committed["meta"].keys() == fresh["meta"].keys()


def test_reference_is_small_and_valid_json():
    raw = make_reference.REFERENCE.read_bytes()
    assert len(raw) <= 100 * 1024
    json.loads(raw, parse_constant=lambda c: pytest.fail(f"non-standard JSON constant {c}"))


def test_reference_sanity(committed):
    col = committed["columns"]
    meta = committed["meta"]
    nc = len(col["xy"])
    nz = len(col["z"]) - 1
    assert 30 <= nc <= 60 and 6 <= nz <= 10
    assert len(col["elevation"]) == len(col["sounding"]) == len(col["values"]) == nc
    assert len(col["poly_offset"]) == nc + 1 and col["poly_offset"][-1] == len(col["poly_xy"])
    assert all(len(row) == nz for row in col["values"])
    assert all(b - a >= 3 for a, b in zip(col["poly_offset"], col["poly_offset"][1:]))
    assert all(b > a for a, b in zip(col["z"], col["z"][1:]))
    assert max(col["elevation"]) - min(col["elevation"]) > 10  # prisms hang at different heights

    # The all-NaN sounding has no column; NaN layers exist in other columns.
    assert meta["all_nan_sounding"] not in col["sounding"]
    assert all(any(v is not None for v in row) for row in col["values"])
    assert sum(v is None for row in col["values"] for v in row) >= 5
    gap_column = col["sounding"].index(meta["nan_gap"][0])
    assert col["values"][gap_column][meta["nan_gap"][1]] is None

    finite = {
        (c, k) for c, row in enumerate(col["values"]) for k, v in enumerate(row) if v is not None
    }
    by_name = {case["name"]: case for case in committed["threshold_cases"]}
    assert by_name["none"]["n_cells"] == 0 and by_name["none"]["volume"] == 0
    assert {tuple(cell) for cell in by_name["all_clim"]["cells"]} == finite
    for case in committed["threshold_cases"]:
        cells = [tuple(cell) for cell in case["cells"]]
        assert cells == sorted(set(cells)) and len(cells) == case["n_cells"]
        assert set(cells) <= finite
        assert case["volume"] > 0 or case["n_cells"] == 0
        lo, hi = case["range"]
        assert all(lo <= col["values"][c][k] <= hi for c, k in cells)
    volumes = [case["volume"] for case in committed["threshold_cases"]]
    assert max(volumes) == by_name["all_clim"]["volume"]

    for case in committed["slice_cases"]:
        assert case["normal"] in ("x", "y", "z")
        assert case["n_cells"] == len(case["cells"]) > 0
        keys = [(c, k) for c, k, _ in case["cells"]]
        assert keys == sorted(set(keys)) and set(keys) <= finite
        assert all(area > 0 for _, _, area in case["cells"])
        assert math.isclose(case["total_area"], sum(a for _, _, a in case["cells"]), rel_tol=1e-12)
        assert case["margin"] >= meta["min_slice_margin_m"]
    assert {case["normal"] for case in committed["slice_cases"]} == {"x", "y", "z"}
    # One z slice lies above the surface of some columns: those are not cut at all.
    elevation = col["elevation"]
    partial = [
        case
        for case in committed["slice_cases"]
        if case["normal"] == "z" and min(elevation) < case["pos"] < max(elevation)
    ]
    assert partial
    for case in partial:
        cut = {c for c, _, _ in case["cells"]}
        assert all(elevation[c] > case["pos"] for c in cut)
        assert any(e < case["pos"] for e in elevation)
