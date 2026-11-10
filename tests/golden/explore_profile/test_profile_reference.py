"""The Explore profile against the library's profile figure (docs/design/explore-profile.md §9, AGENT.md rule 2).

Backend side (here): the adapter's soundings, values and colours equal the library's `find_points_along_line_segments`
and the top panel of `plot_profile`. Browser side: `profile.golden.test.ts` (vitest) compares the section geometry and
colours with the same figure through the committed `profile_reference.json`, which a fresh run must still reproduce.
Regenerate with `uv run python tests/golden/explore_profile/make_profile_reference.py` after review (README.md).
"""

from __future__ import annotations

import base64
import json
import math
from typing import Any

import make_profile_reference as mpr
import numpy as np
import pytest

REL = 1e-6
COORDINATE_KEYS = {"corner_x", "corner_z", "x", "y", "elevation", "offset"}
COORDINATE_ABS = 2e-6  # the JSON rounds coordinates to 1e-6 m
# Decoded wire columns of two runs. x / y are origin + relative float32 (`meta.origin`, since the 7-column wire);
# a wire without an origin (absolute float32) gets 0.5 m, half a float32 ulp of a UTM northing being 0.25 m.
WIRE_ABS = 1e-3
WIRE_XY_ABS_NO_ORIGIN = 0.5


def _xy_tol(*decoded: dict[str, Any]) -> float:
    return WIRE_ABS if all(d["meta"].get("origin") for d in decoded) else WIRE_XY_ABS_NO_ORIGIN


@pytest.fixture(scope="module")
def committed() -> dict[str, Any]:
    return json.loads(mpr.REFERENCE.read_text(encoding="utf-8"))


@pytest.fixture(scope="module")
def build(isolated) -> mpr.Build:
    return isolated(mpr.build)  # a fresh process (tests/golden/conftest.py)


@pytest.fixture(scope="module")
def fresh(build: mpr.Build) -> dict[str, Any]:
    return json.loads(mpr.dumps(build.reference))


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
        for i, (x, y) in enumerate(zip(a, b, strict=True)):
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


def _decoded(entry: dict[str, Any]) -> dict[str, Any]:
    return mpr.decode(entry["header"], base64.b64decode(entry["body_b64"]))


def _same_floats(a: np.ndarray, b: np.ndarray, atol: float, rtol: float = 0.0) -> bool:
    return a.shape == b.shape and bool(np.allclose(a, b, rtol=rtol, atol=atol, equal_nan=True))


def test_reference_matches_a_fresh_run(committed, fresh):
    """The library side equals a fresh run (ints exactly, floats to 1e-6); the adapter's wire content too, read by
    column name, so a change of the wire layout alone does not fail here."""
    out: list[str] = []
    for key in ("selection", "colour_tables", "figures", "colour_cases"):
        _diff(committed[key], fresh[key], key, False, out)
    assert committed.keys() == fresh.keys()
    assert committed["meta"].keys() == fresh["meta"].keys()
    for model in ("M1", "M2"):
        old, new = _decoded(committed["adapter"][model]), _decoded(fresh["adapter"][model])
        if not np.array_equal(old["sounding_index"], new["sounding_index"]):
            out.append(f"adapter.{model}: sounding_index differs")
            continue
        xy = _xy_tol(old, new)
        for name, atol in (("x", xy), ("y", xy), ("distance", WIRE_ABS)):
            if not _same_floats(old[name], new[name], atol):
                out.append(f"adapter.{model}.{name} differs by more than {atol} m")
        for name in ("elevation", "offset"):
            if not _same_floats(old[name], new[name], WIRE_ABS):
                out.append(f"adapter.{model}.{name} differs")
        if not _same_floats(old["values"], new["values"], 0.0, REL):
            out.append(f"adapter.{model}.values differ")
        for key in ("clim", "log", "lut", "z", "n_layers", "kind", "classes"):
            if old["meta"].get(key) != new["meta"].get(key):
                out.append(
                    f"adapter.{model}.meta.{key}: {old['meta'].get(key)!r} != {new['meta'].get(key)!r}"
                )
    assert not out, (
        "profile_reference.json is out of date (regenerate after review):\n" + "\n".join(out)
    )


def test_reference_is_small_and_valid_json():
    raw = mpr.REFERENCE.read_bytes()
    assert len(raw) <= 100 * 1024
    json.loads(raw, parse_constant=lambda c: pytest.fail(f"non-standard JSON constant {c}"))


# -- 1. selection ----------------------------------------------------------------------------------------


@pytest.mark.parametrize("model", [1, 2])
def test_selection_is_the_library_selection(build, model):
    """The profile holds exactly the soundings of `find_points_along_line_segments(X, Y, Xl, Yl, tolerance=buffer)`
    on all soundings, with the library's distance to the polyline as `offset`."""
    profile = build.profiles["prior_attrs"][model]
    index = profile["sounding_index"]
    assert sorted(index.tolist()) == sorted(build.ii.tolist())
    assert len(set(index.tolist())) == index.size
    library_offset = dict(zip(build.ii.tolist(), build.distance.tolist(), strict=True))
    expected = np.array([library_offset[i] for i in index.tolist()])
    assert _same_floats(profile["offset"], expected, WIRE_ABS)
    # positions: the file's X / Y (with `meta.origin` added) to 1e-3 m, ELEVATION to 1e-3 m
    tol = _xy_tol(profile)
    assert _same_floats(profile["x"], build.x[index], tol)
    assert _same_floats(profile["y"], build.y[index], tol)
    assert _same_floats(profile["elevation"], build.elevation[index], WIRE_ABS)
    # The fixture: soundings past both ends and a parallel line outside the buffer exist and are left out.
    assert 0 < index.size < build.x.size - 20
    assert np.all(np.diff(profile["distance"]) >= 0)  # rows sorted along the polyline


# -- 2. values and colours -------------------------------------------------------------------------------


@pytest.mark.parametrize("name", ["M1_x", "M1_y", "M2_x"])
def test_values_are_the_figures_array(build, name):
    """Each profile row holds the POST row of its sounding, and the library figure draws the same numbers in the
    column of that sounding (gap columns included: the library masks them, the data are the same)."""
    fig = build.figures["prior_attrs"][name]
    profile = build.profiles["prior_attrs"][fig.model]
    post = build.posts["prior_attrs"][f"M{fig.model}"]
    index = profile["sounding_index"]
    assert _same_floats(profile["values"], post[index].astype(np.float32).astype(float), 0.0)
    row = {s: r for r, s in enumerate(index.tolist())}
    for j, sounding in enumerate(fig.ii.tolist()):
        drawn = fig.data[:, j]
        assert _same_floats(profile["values"][row[sounding]], drawn, 0.0, REL), f"column {j}"
    assert np.isnan(fig.data).any() == (
        fig.model == 1
    )  # M1 has NaN below the DOI in some soundings


def test_colour_scale_is_the_figures(build):
    """M1 HarmonicMean with the PRIOR's `clim` and `cmap`: the same limits, LogNorm, and the 256-colour lut equal to
    the figure's colormap sampled at linspace(0, 1, 256)."""
    fig = build.figures["prior_attrs"]["M1_x"]
    meta = build.profiles["prior_attrs"][1]["meta"]
    assert fig.log and meta["log"] is True
    assert meta["clim"] == [fig.vmin, fig.vmax] == mpr.CLIM
    assert meta["lut"] == fig.lut
    assert len(fig.table) == 443  # the GEUS colours stored in the PRIOR, not a 256-entry map


def test_class_colours_are_the_figures(build):
    """M2 Mode: every class is drawn in the colour the library figure gives its id, through the browser's
    categorical lookup (clim and lut of the meta)."""
    fig = build.figures["prior_attrs"]["M2_x"]
    meta = build.profiles["prior_attrs"][2]["meta"]
    assert meta["kind"] == "categorical" and not fig.log
    lo, hi = meta["clim"]
    assert [lo, hi] == [fig.vmin, fig.vmax]
    n = len(meta["lut"])
    from matplotlib.colors import Normalize, to_hex

    colour_of = {c["id"]: c["colour"] for c in meta["classes"]}
    for class_id in mpr.CLASS_IDS:
        library = fig.table[
            mpr._index(np.array([Normalize(fig.vmin, fig.vmax)(class_id)]), len(fig.table))[0]
        ]
        browser = meta["lut"][min(n - 1, max(0, math.floor((class_id - lo) / (hi - lo) * n)))]
        assert library == browser == colour_of[class_id] == to_hex(mpr.CLASS_RGB[class_id - 1])


# PRIORs without (some of) the colour attributes. Both were disagreements beyond docs/design/explore-profile.md §10
# until the adapter's `_profile_scale` followed plot_profile_continuous (c366e33). Variant -> what the library draws.
COLOUR_VARIANTS = {
    "no_colour_attrs": (
        "PRIOR /M1 without clim/cmap (as prior_model_layered writes it): get_colormap_and_limits('resistivity'), "
        "GEUS colours, clim [0.1, 2600], LogNorm (the adapter drew jet, [10, 500] before c366e33)"
    ),
    "clim_under_two_decades": (
        "PRIOR /M1 clim [5, 300] (1.8 decades), no cmap: that clim, GEUS colours, LogNorm (the adapter drew it "
        "linear with jet before c366e33)"
    ),
}


@pytest.mark.parametrize("variant", list(COLOUR_VARIANTS))
def test_colour_scale_without_prior_colours_is_the_figures(build, variant):
    """The adapter's clim, log and lut equal the figure's for a PRIOR without (some of) the colour attributes."""
    fig = build.figures[variant]["M1_x"]
    meta = build.profiles[variant][1]["meta"]
    assert (meta["clim"], meta["log"], meta["lut"]) == ([fig.vmin, fig.vmax], fig.log, fig.lut)


def test_the_colour_variants_reach_the_library_defaults(build):
    """Guard for the test above: each variant must still reach the library path it is named after, so a fixture
    change cannot make that comparison trivial (or all three variants the same scale)."""
    import integrate.integrate_plot as plot
    from matplotlib import colormaps

    default_cmap, default_clim = plot.get_colormap_and_limits("resistivity")
    default_lut = mpr._hex(default_cmap(np.linspace(0.0, 1.0, 256)))
    jet_lut = mpr._hex(colormaps["jet"](np.linspace(0.0, 1.0, 256)))
    scales = {}
    for variant in mpr.VARIANTS:
        fig = build.figures[variant]["M1_x"]
        assert fig.log, variant  # plot_profile_continuous always draws a LogNorm
        scales[variant] = ([fig.vmin, fig.vmax], fig.lut)
    assert scales["no_colour_attrs"] == ([float(v) for v in default_clim], default_lut)
    assert scales["clim_under_two_decades"] == (mpr.CLIM_SHORT, default_lut)
    assert scales["prior_attrs"][0] == mpr.CLIM  # its cmap attribute holds the same GEUS colours
    assert (
        mpr.CLIM_SHORT[1] / mpr.CLIM_SHORT[0] < 100
    )  # under two decades: the map's rule would draw it linear
    assert len({str(s[0]) for s in scales.values()}) == 3
    assert all(build.profiles[v][1]["meta"]["lut"] != jet_lut for v in COLOUR_VARIANTS)


# -- 3. the library bugs the view does not copy (§10) --------------------------------------------------------


@pytest.mark.parametrize("name", ["M1_x", "M1_y", "M2_x"])
def test_the_library_still_has_the_section_10_quirks(build, name):
    """The golden comparison leaves out exactly these; if one goes away upstream, tighten the vitest comparison."""
    fig = build.figures["prior_attrs"][name]
    axis = {"x": build.x, "y": build.y}[fig.xaxis][fig.ii]
    ddc, zzc = fig.corner_x, fig.corner_z
    n = axis.size
    # 1. column edges at a_j - 0.5 (pcolormesh corners), the last one at a_{n-1} + 0.5
    assert np.array_equal(ddc[:-1, :-1], np.broadcast_to(axis - 0.5, (ddc.shape[0] - 1, n)))
    assert np.all(ddc[:-1, -1] == axis[-1] + 0.5)
    # 2. the bottom boundary is a 1 m cell ABOVE the last layer top
    assert np.array_equal(zzc[-1], zzc[-2] + 1.0)
    # 3. the right corners of the last column at elevation 0
    assert np.all(zzc[:-1, -1] == 0.0)
    # 4. a gap between a_j and a_{j+1} blanks columns j and j + 1
    gaps = np.flatnonzero(np.diff(axis) > mpr.GAP_THRESHOLD)
    assert gaps.size == 1
    expected = np.zeros(n, dtype=bool)
    expected[gaps] = True
    expected[gaps + 1] = True
    assert np.array_equal(np.all(fig.mask, axis=0), expected)


def test_reference_sanity(committed):
    sel = committed["selection"]
    n = len(sel["sounding"])
    assert n == committed["meta"]["n_selected"] and 40 <= n <= 80
    assert max(sel["elevation"]) - min(sel["elevation"]) > 20  # the cells follow real relief
    tables = committed["colour_tables"]
    for fig in committed["figures"]:
        nz = len(fig["corner_z"]) - 1
        assert sorted(fig["ii"]) == sel["sounding"]
        assert len(fig["corner_x"]) == n + 1 and all(len(r) == n + 1 for r in fig["corner_z"])
        assert nz == (len(mpr.Z1) if fig["model"] == 1 else len(mpr.Z2))
        assert sum(fig["gap_columns"]) == 2
        for lo_row, hi_row in zip(fig["colour_lo"], fig["colour_hi"], strict=True):
            assert len(lo_row) == n
            for lo, hi in zip(lo_row, hi_row, strict=True):
                assert (lo is None) == (hi is None)
                assert lo is None or 0 <= lo <= hi < len(tables[f"M{fig['model']}"])
    header = json.loads(committed["adapter"]["M1"]["header"])
    assert header["shape"][0] == n and header["n_layers"] == len(mpr.Z1)
