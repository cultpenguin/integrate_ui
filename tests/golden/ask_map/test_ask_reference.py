"""The Ask tab's answer maps against the library's figures (docs/design/ask.md §4.3, §12 "qa"; AGENT.md rule 2).

Backend side (here), on a fresh build: `GET /api/jobs/{id}/map` of a `query` job equals `ig.query_plot(P, meta)`,
and `?percentile=p` of a `percentile` job equals panel p of `ig.query_percentile_plot(values, meta)`: the same values
(NaN at the same soundings), the same colormap (`hot_r` / `viridis`) and table, the same limits (0 to 1 / one shared
`[min, max]` over every percentile), linear, the same positions, and the same colour at every point. A POST with
soundings not inverted (ADR-0015) is served NaN there and its percentile limits are those of the finite values.
Browser side: `ask_map.golden.test.ts` (vitest) runs the committed wire through the browser's parser and colour code.
Regenerate with `uv run python tests/golden/ask_map/make_ask_reference.py` after review (README.md).
"""

from __future__ import annotations

import base64
import json
import math
from typing import Any

import make_ask_reference as mar
import numpy as np
import pytest

pytestmark = [pytest.mark.slow, pytest.mark.xdist_group("golden_ask_map")]

REL = 1e-9  # a fresh run of the library side against the committed numbers
CASES = ("probability_all", "probability_not_inverted", "percentile_all", "percentile_not_inverted")
PERCENTILE_CASES = ("percentile_all", "percentile_not_inverted")
PROBABILITY_CASES = ("probability_all", "probability_not_inverted")


@pytest.fixture(scope="module")
def committed() -> dict[str, Any]:
    return json.loads(mar.REFERENCE.read_text(encoding="utf-8"))


@pytest.fixture(scope="module")
def fresh(isolated) -> dict[str, Any]:
    # a fresh process (tests/golden/conftest.py), through JSON as committed (NaN -> null)
    return json.loads(mar.dumps(isolated(mar.build)))


def _array(values: Any) -> np.ndarray:
    return np.asarray([np.nan if v is None else v for v in values], dtype=np.float64)


def _inverted(ref: dict[str, Any], name: str) -> np.ndarray:
    inverted = np.ones(ref["fixture"]["n"], dtype=bool)
    if name.endswith("not_inverted"):
        inverted[ref["fixture"]["not_inverted"]] = False
    return inverted


def _columns(case: dict[str, Any]) -> list[tuple[str, dict[str, Any], dict[str, Any], np.ndarray]]:
    """(wire key, decoded wire, figure panel, library values) per map of a case, in the job's order."""
    return [
        (key, mar.decode(wire), figure, _array(library))
        for (key, wire), figure, library in zip(
            case["wires"].items(), case["figures"], case["library"]["values"], strict=True
        )
    ]


# -- the map against the figure ------------------------------------------------------------------------------------


@pytest.mark.parametrize("name", CASES)
def test_the_served_values_are_the_figures(fresh, name):
    """The value row of every map is the float32 of the array the figure draws (NaN at the same soundings), and that
    array is the library's `ig.query` answer with the not-inverted rows NaN (and nothing else changed)."""
    case = fresh["cases"][name]
    inverted = _inverted(fresh, name)
    raw = np.asarray(case["library"]["raw"], dtype=np.float64)
    raw = raw[:, None] if raw.ndim == 1 else raw
    for k, (key, served, figure, library) in enumerate(_columns(case)):
        drawn = _array(figure["values"])
        np.testing.assert_array_equal(np.isnan(drawn), ~inverted, err_msg=f"{name} {key} NaN")
        np.testing.assert_array_equal(drawn, library, err_msg=f"{name} {key}: figure vs library")
        np.testing.assert_array_equal(library[inverted], raw[inverted, k])
        np.testing.assert_array_equal(
            served["value"], library.astype(np.float32), err_msg=f"{name} {key}: wire vs library"
        )
        assert served["meta"]["stride"] == 1 and served["meta"]["n_total"] == fresh["fixture"]["n"]


@pytest.mark.parametrize("name", CASES)
def test_colormap_table_and_limits_are_the_figures(fresh, name):
    """`cmap` is the figure's colormap name, `lut` its table, `clim` its norm's limits, `log` false for its linear
    `Normalize`. A probability: `hot_r`, 0 to 1. A percentile: `viridis`, one `clim` for every percentile, the job's
    `percentile_result.clim`."""
    case = fresh["cases"][name]
    expected = ("hot_r", [0.0, 1.0]) if name.startswith("probability") else ("viridis", None)
    limits = set()
    for key, served, figure, _ in _columns(case):
        meta = served["meta"]
        assert meta["cmap"] == figure["cmap"] == expected[0], key
        assert meta["lut"] == fresh["luts"][figure["cmap"]], key
        assert figure["norm"] == "Normalize" and meta["log"] is False, key
        assert meta["clim"] == figure["clim"], key
        assert meta["kind"] == "continuous" and meta["columns"] == ["x", "y", "value", "line_id"]
        limits.add(tuple(meta["clim"]))
    assert len(limits) == 1, f"{name}: the percentiles do not share one clim: {limits}"
    if expected[1] is not None:
        assert list(limits.pop()) == expected[1]
    else:
        assert list(limits.pop()) == case["percentile_result"]["clim"]


@pytest.mark.parametrize("name", CASES)
def test_every_point_has_the_figures_colour(fresh, name):
    """The documented lookup (`lut[floor(t * 256)]` of the float32 value, src/web/src/viz/lut.ts) gives every point
    the colour the figure draws; a NaN point has no colour of the map, and the figure draws none."""
    case = fresh["cases"][name]
    for key, served, figure, _ in _columns(case):
        table = served["meta"]["lut"]
        lo, hi = served["meta"]["clim"]
        for p, v in enumerate(served["value"]):
            i = mar.lut_index(float(v), lo, hi)
            drawn = figure["colours"][p]
            if i < 0:
                assert drawn is None, f"{name} {key} point {p}: NaN served, figure draws {drawn}"
            else:
                assert table[i] == drawn, f"{name} {key} point {p}: {v!r} -> {table[i]} != {drawn}"


@pytest.mark.parametrize("name", CASES)
def test_positions_are_the_figures(fresh, name):
    """x and y are the float32 of the figure's positions, which are the file's UTMX / UTMY (the app reads the POST,
    the library `meta['X']`)."""
    case = fresh["cases"][name]
    x, y = (np.asarray(case["positions"][a], dtype=np.float64) for a in ("x", "y"))
    np.testing.assert_array_equal(x, fresh["fixture"]["x"])
    np.testing.assert_array_equal(y, fresh["fixture"]["y"])
    for key, served, _, _ in _columns(case):
        np.testing.assert_array_equal(served["x"], x.astype(np.float32), err_msg=key)
        np.testing.assert_array_equal(served["y"], y.astype(np.float32), err_msg=key)
        line = 1.0 + np.arange(fresh["fixture"]["n"]) // fresh["fixture"]["nx"]
        np.testing.assert_array_equal(served["line"], line.astype(np.float32), err_msg=key)


# -- the probability -----------------------------------------------------------------------------------------------


@pytest.mark.parametrize("name", PROBABILITY_CASES)
def test_the_probability_is_the_hand_known_share(fresh, name):
    """P = K / 20 at every inverted sounding (K of its 20 realizations are thicker than 10 m); the figure draws
    `Probability` on its colour bar and a grey backdrop dot under every sounding, not-inverted ones included (why
    the app outlines every point: P = 0 is white in `hot_r`)."""
    case = fresh["cases"][name]
    inverted = _inverted(fresh, name)
    k = np.asarray(fresh["fixture"]["k"], dtype=np.float64)
    _, _, figure, library = _columns(case)[0]
    np.testing.assert_allclose(
        library[inverted], k[inverted] / fresh["fixture"]["np"], rtol=0, atol=1e-12
    )
    assert figure["colorbar_label"] == "Probability"
    assert figure["backdrop_points"] == fresh["fixture"]["n"]
    assert {0.0, 1.0} <= set(library[inverted].tolist())  # white and black both drawn
    result = case["result"]
    assert result["n"] == fresh["fixture"]["n"]
    assert result["n_not_inverted"] == int((~inverted).sum())
    assert result["mean"] == pytest.approx(float(np.nanmean(library)), rel=1e-12)
    assert result["n_above_half"] == int((library[inverted] > 0.5).sum())


def test_a_not_inverted_sounding_has_no_probability(fresh):
    """The library answers 0.5 at the not-inverted soundings (their rows are half 0 m, half 30 m realizations);
    the app serves NaN there, so they never take a colour."""
    case = fresh["cases"]["probability_not_inverted"]
    lost = fresh["fixture"]["not_inverted"]
    raw = np.asarray(case["library"]["raw"], dtype=np.float64)
    assert np.all(raw[lost] == 0.5)
    served = mar.decode(case["wires"]["P"])
    assert np.isnan(served["value"][lost]).all()
    assert np.isfinite(np.delete(served["value"], lost)).all()


# -- the percentiles -----------------------------------------------------------------------------------------------


def test_the_percentile_figure_of_a_fully_inverted_file_uses_the_library_default(fresh):
    """Every sounding inverted: the figure is the library's own default (no `clim` passed), and its shared limits are
    `[min, max]` over every percentile column, the job's `clim`."""
    case = fresh["cases"]["percentile_all"]
    assert case["figure_call"] == "ig.query_percentile_plot(values, meta)"
    values = np.asarray(case["library"]["values"], dtype=np.float64)
    assert case["percentile_result"]["clim"] == [float(values.min()), float(values.max())]
    assert case["percentile_result"]["n_not_inverted"] == 0


def test_not_inverted_soundings_never_reach_the_percentile_limits(fresh):
    """NaN rows: the served limits are the min and max of the finite values over every column (passed to the
    library as `clim`, see the generator); the leaked rows (0 m and 30 m) would have widened them to [0, 30]."""
    case = fresh["cases"]["percentile_not_inverted"]
    lost = fresh["fixture"]["not_inverted"]
    values = np.asarray([_array(c) for c in case["library"]["values"]])
    finite = values[np.isfinite(values)]
    clim = [float(finite.min()), float(finite.max())]
    assert case["figure_call"] == f"ig.query_percentile_plot(values, meta, clim={clim})"
    assert case["percentile_result"]["clim"] == clim
    assert case["percentile_result"]["n_not_inverted"] == len(lost)
    raw = np.asarray(case["library"]["raw"], dtype=np.float64)
    assert [float(raw.min()), float(raw.max())] == [0.0, 30.0] != clim
    assert clim[0] >= fresh["fixture"]["thin"][0] and clim[1] <= fresh["fixture"]["thick"][1]
    for key, served, _, _ in _columns(case):
        assert np.isnan(served["value"][lost]).all(), key
        assert np.isfinite(np.delete(served["value"], lost)).all(), key


def test_the_library_default_clim_still_fails_on_nan(fresh):
    """Upstream's default `clim` (`values.min()`, `.max()`) is NaN for a result with NaN rows (upstream-requests.md
    draft 20), so the library draws the map in one colour. When this fails, upstream made it NaN-safe: drop the
    explicit `clim` in the generator and compare with the default figure instead."""
    case = fresh["cases"]["percentile_not_inverted"]
    default = case["default_clim"]
    assert default["error"] is not None or default["clim"] != case["percentile_result"]["clim"], (
        default
    )
    assert default["error"] is not None or default["distinct_colours"] == 1, default


@pytest.mark.parametrize("name", PERCENTILE_CASES)
def test_the_percentile_summary_is_the_libraries(fresh, name):
    """`percentile_result.stats` per percentile (min, max, mean, median over the inverted soundings) from the
    library's columns; on a fully inverted file the median is the one the library's panel title shows."""
    case = fresh["cases"][name]
    result = case["percentile_result"]
    assert result["percentiles"] == fresh["fixture"]["percentiles"]
    assert (result["quantity"], result["unit"]) == ("thickness", "m")
    for j, (key, served, figure, library) in enumerate(_columns(case)):
        stats = result["stats"][j]
        finite = library[np.isfinite(library)]
        assert stats["percentile"] == float(key)
        assert stats["min"] == pytest.approx(float(finite.min()), rel=1e-12)
        assert stats["max"] == pytest.approx(float(finite.max()), rel=1e-12)
        assert stats["mean"] == pytest.approx(float(finite.mean()), rel=1e-12)
        assert stats["median"] == pytest.approx(float(np.median(finite)), rel=1e-12)
        assert served["meta"]["label"].startswith(f"P{key} of ")
        if name == "percentile_all":
            assert figure["title"] == f"P{float(key)}  (median={stats['median']:.1f})"
        else:  # the library's title takes np.median over the NaN rows (draft 20)
            assert figure["title"].endswith("(median=nan)")


@pytest.mark.parametrize("name", CASES)
def test_the_library_ran_the_jobs_query(fresh, name):
    """The library side ran `ig.query` with the dict the job recorded: the request plus the library's defaults."""
    case = fresh["cases"][name]
    if name.startswith("probability"):
        constraint = case["library_query"]["constraints"][0]
        wanted = case["request"]["query"]["constraints"][0]
        assert {k: constraint[k] for k in wanted} == wanted
        assert constraint["thickness_mode"] == "cumulative" and constraint["negate"] is False
    else:
        assert case["library_query"] == {
            "metric": {**mar.METRIC, "thickness_mode": "cumulative"},
            "percentiles": mar.PERCENTILES,
        }


# -- the committed reference ---------------------------------------------------------------------------------------


def _diff(a: Any, b: Any, path: str, out: list[str]) -> None:
    if len(out) >= 20:
        return
    if isinstance(a, dict) and isinstance(b, dict):
        if a.keys() != b.keys():
            out.append(f"{path}: keys {sorted(a)} != {sorted(b)}")
            return
        for k in a:
            _diff(a[k], b[k], f"{path}.{k}", out)
    elif isinstance(a, list) and isinstance(b, list):
        if len(a) != len(b):
            out.append(f"{path}: length {len(a)} != {len(b)}")
            return
        for i, (x, y) in enumerate(zip(a, b, strict=True)):
            _diff(x, y, f"{path}[{i}]", out)
    elif isinstance(a, bool) or isinstance(b, bool) or isinstance(a, int) and isinstance(b, int):
        if a != b or type(a) is not type(b):
            out.append(f"{path}: {a!r} != {b!r}")
    elif isinstance(a, int | float) and isinstance(b, int | float):
        if not math.isclose(a, b, rel_tol=REL, abs_tol=1e-300):
            out.append(f"{path}: {a!r} != {b!r}")
    elif a != b:
        out.append(f"{path}: {a!r} != {b!r}")


def test_reference_matches_a_fresh_run(committed, fresh):
    """Everything but the versions equals a fresh run (floats to 1e-9); the wires are compared decoded: the same
    meta, the same float32 rows bit for bit."""
    out: list[str] = []
    for key in ("fixture", "luts"):
        _diff(committed[key], fresh[key], key, out)
    assert committed["cases"].keys() == fresh["cases"].keys()
    for name, old in committed["cases"].items():
        new = fresh["cases"][name]
        _diff(
            {k: v for k, v in old.items() if k != "wires"},
            {k: v for k, v in new.items() if k != "wires"},
            name,
            out,
        )
        assert old["wires"].keys() == new["wires"].keys()
        for key in old["wires"]:
            a, b = mar.decode(old["wires"][key]), mar.decode(new["wires"][key])
            if a["meta"] != b["meta"]:
                out.append(f"{name}.wires.{key}: meta differs")
            body = (base64.b64decode(w["body_b64"]) for w in (old["wires"][key], new["wires"][key]))
            if next(body) != next(body):
                out.append(f"{name}.wires.{key}: body differs")
    assert not out, "ask_reference.json is out of date (regenerate after review):\n" + "\n".join(
        out
    )


def test_the_committed_reference_is_what_the_browser_test_needs(committed):
    """Both maps on both files; the not-inverted file has NaN in every served column; strict JSON under 100 KB."""
    raw = mar.REFERENCE.read_bytes()
    assert len(raw) <= 100 * 1024
    json.loads(raw, parse_constant=lambda c: pytest.fail(f"non-standard JSON constant {c}"))
    assert set(committed["cases"]) == set(CASES)
    assert set(committed["luts"]) == {"hot_r", "viridis"}
    for name in CASES:
        case = committed["cases"][name]
        nan = [np.isnan(mar.decode(w)["value"]).sum() for w in case["wires"].values()]
        expected = len(committed["fixture"]["not_inverted"]) if "not_inverted" in name else 0
        assert nan == [expected] * len(case["wires"]), name
