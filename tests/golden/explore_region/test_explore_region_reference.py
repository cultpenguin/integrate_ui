"""The Explore Region panel's "Posterior with depth" against the library (docs/design/explore-region.md §8, AGENT.md
rule 2).

Backend side (here), `POST /api/project/explore/region` called through the app on a project the library wrote and
inverted (`make_explore_region_reference.py`):

1. one-sounding degenerate case against the Tier-1 figure `ig.plot_post_stats(f_post_h5, i_plot=i, im=k)`: the
   route's p50 with `stat='Median'` (`'Mean'`) is the figure's blue `Median` (red `Mean`) line, the discrete
   `p_mean` the middle panel's `P_class` lines (tolerance 1/n_accepted), with the figure's depths, x limits, x scale,
   colormap and class colours;
2. every block of design §4 against a numpy reference (`np.nanpercentile`, `np.nanmean`, `np.argmax`), NaN at the
   same places; `curves = rows[curve_index]`, `curve_index` a sorted subset of the region; the documented seed and
   seeded subsamples, inside and outside (`complement[sort(default_rng([seed, 1]).choice(complement.size, count,
   replace=False))]`); the same request (any order, duplicates) gives the same bytes;
3. the statistic's fallback `HarmonicMean -> Median -> Mean -> LogMean` and the uncertainty's `LogStd -> Std ->
   none`, the constant errors;
4. the same numpy reference on the real example POST (155,820 soundings) when it is on this machine (not committed).

Browser side: `explore_region.golden.test.ts` (vitest) parses the committed wire bytes and compares the decoded
blocks and what the plot draws with the same numbers and figure lines. The committed JSON must equal a fresh run.
Regenerate with `uv run python tests/golden/explore_region/make_explore_region_reference.py` after review
(README.md).

The wire is float32: blocks are compared with the float64 numpy reference to `RTOL` (a float32 cast is at most
6e-8 relative); counts, indices and class ids exactly.
"""

from __future__ import annotations

import base64
import json
import math
import time
from pathlib import Path
from typing import Any

import make_explore_region_reference as mer
import numpy as np
import pytest

pytestmark = [pytest.mark.slow, pytest.mark.xdist_group("golden_explore_region")]

RTOL = 1e-6
REL = 1e-9  # a fresh run of the library side against the committed numbers (JSON floats round-trip)
META_KEYS = (
    "stat",
    "stat_fallback",
    "unc_source",
    "seed",
    "n_selected",
    "n_stats",
    "stats_subsampled",
    "n_curves",
    "n_outside",
    "n_outside_stats",
    "outside_subsampled",
)
EXAMPLE_NAME = (
    "POST.h5"  # in the examples folder of the installed library checkout (../integrate_module)
)
# the example region: a 5000-sounding run and scattered soundings; outside: 150,764 x 150 values > 20M (subsampled)
EXAMPLE_REGION = sorted({*range(40000, 45000), *range(100000, 155820, 997)})
EXAMPLE_SEED = 20261110


@pytest.fixture(scope="module")
def committed() -> dict[str, Any]:
    return json.loads(mer.REFERENCE.read_text(encoding="utf-8"))


@pytest.fixture(scope="module")
def build(isolated) -> mer.Build:
    return isolated(mer.build)  # a fresh process (tests/golden/conftest.py)


@pytest.fixture(scope="module")
def fresh(build: mer.Build) -> dict[str, Any]:
    return json.loads(mer.dumps(build.reference))


def _same(actual: Any, expected: Any, rtol: float = RTOL, atol: float = 0.0) -> bool:
    """Same shape, NaN at the same places, the finite values within `rtol` (+ `atol`)."""
    a = np.asarray(actual, dtype=np.float64)
    e = np.asarray(expected, dtype=np.float64)
    return a.shape == e.shape and bool(np.allclose(a, e, rtol=rtol, atol=atol, equal_nan=True))


def _explain(actual: Any, expected: Any) -> str:
    a = np.asarray(actual, dtype=np.float64)
    e = np.asarray(expected, dtype=np.float64)
    if a.shape != e.shape:
        return f"shape {a.shape} != {e.shape}"
    nan = np.isnan(a) != np.isnan(e)
    if nan.any():
        return f"NaN at different places: {np.argwhere(nan)[:5].tolist()}"
    with np.errstate(invalid="ignore", divide="ignore"):
        rel = np.nanmax(np.abs(a - e) / np.maximum(np.abs(e), 1e-300))
    return f"max relative difference {rel:.3g}"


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
        if not math.isclose(a, b, rel_tol=REL, abs_tol=1e-12):
            out.append(f"{path}: {a!r} != {b!r}")
    elif a != b:
        out.append(f"{path}: {a!r} != {b!r}")


def _decoded(wire: dict[str, str]) -> dict[str, Any]:
    return mer.decode(wire["header"], base64.b64decode(wire["body_b64"]))


# -- the committed reference ------------------------------------------------------------------------------------


def test_reference_matches_a_fresh_run(committed, fresh):
    """The library side (numpy reference, figure lines) equals a fresh run; the route's wire content too, read by
    block name, so a change of the block order alone does not fail here."""
    out: list[str] = []
    assert committed.keys() == fresh.keys()
    assert committed["meta"].keys() == fresh["meta"].keys()
    _diff(committed["figures"], fresh["figures"], "figures", out)
    assert committed["cases"].keys() == fresh["cases"].keys()
    for name, case in committed["cases"].items():
        new = fresh["cases"][name]
        _diff(case["request"], new["request"], f"{name}.request", out)
        _diff(case["expected"], new["expected"], f"{name}.expected", out)
        old_wire, new_wire = _decoded(case["wire"]), _decoded(new["wire"])
        blocks = {b["name"] for b in old_wire["meta"]["blocks"]}
        if blocks != {b["name"] for b in new_wire["meta"]["blocks"]}:
            out.append(f"{name}: blocks differ")
            continue
        for block in blocks:
            if not _same(old_wire[block], new_wire[block], 0.0):
                out.append(f"{name}.wire.{block} differs")
        for key in (*META_KEYS, "clim", "log", "lut", "z", "n_layers", "kind", "classes", "label"):
            if old_wire["meta"].get(key) != new_wire["meta"].get(key):
                out.append(f"{name}.meta.{key} differs")
    assert not out, (
        "explore_region_reference.json is out of date (regenerate after review):\n" + "\n".join(out)
    )


def test_reference_is_small_and_valid_json():
    raw = mer.REFERENCE.read_bytes()
    assert len(raw) <= 120 * 1024
    json.loads(raw, parse_constant=lambda c: pytest.fail(f"non-standard JSON constant {c}"))


def test_the_committed_cases_cover_the_browser_checks(committed):
    cases = committed["cases"]
    assert set(cases) == {"m1_region", "m2_region", "m1_one_median", "m2_one", "m1_fallback_median"}
    region = cases["m1_region"]["expected"]
    # NaN statistics (soundings left out of ip_range) and the DOI blank: counts differ by layer
    assert len(set(region["n_valid"])) > 1 and max(region["n_valid"]) < region["n_stats"]
    assert region["n_outside"] > 0 and region["n_curves"] == region["n_stats"]
    assert set(committed["figures"]) == {"m1_one_median", "m2_one"}


# -- 1. one sounding against plot_post_stats ----------------------------------------------------------------------


@pytest.mark.parametrize(("case", "line"), [("m1_one_median", "Median"), ("m1_one_mean", "Mean")])
def test_one_sounding_p50_is_the_figures_line(build, case, line):
    """A region of one sounding with `stat=Median` (`Mean`): value_pct p5 = p50 = p95 = the blue `Median` (red
    `Mean`) line of `plot_post_stats(f_post_h5, i_plot=i, im=1)`, its only curve too; depths = the line's y."""
    c = build.cases[case]
    fig = build.figures[case]
    d = c.decoded
    assert d["meta"]["stat"] == line and d["meta"]["stat_fallback"] is False
    assert d["meta"]["n_stats"] == d["meta"]["n_selected"] == 1
    for q in range(3):
        assert _same(d["value_pct"][q], fig[line]), _explain(d["value_pct"][q], fig[line])
    assert _same(d["curves"][0], fig[line]) and d["curve_index"].tolist() == [c.unique[0]]
    # the figure draws the POST's stored statistic (it has both Mean and Median), not one of its own
    assert _same(fig[line], build.stored_one[line], 0.0)
    assert d["meta"]["z"] == fig["z"].tolist() == mer.Z
    assert np.array_equal(d["n_valid"], np.isfinite(fig[line]).astype(float))


def test_one_blanked_sounding_has_nan_where_the_figure_has(build):
    d = build.cases["m1_one_blanked"].decoded
    fig = build.figures["m1_one_blanked"]
    assert (
        np.isnan(fig["Median"][mer.DOI_FROM :]).all()
        and np.isfinite(fig["Median"][: mer.DOI_FROM]).all()
    )
    assert _same(d["value_pct"][1], fig["Median"]), _explain(d["value_pct"][1], fig["Median"])
    assert d["n_valid"].tolist() == [1.0] * mer.DOI_FROM + [0.0] * (mer.L - mer.DOI_FROM)


def test_one_sounding_scale_and_colours_are_the_figures(build):
    """The x axis of the region plot (meta `clim`, `log`: the section's `_profile_scale`) is the middle panel's x
    limits and log scale, and the meta's 256-colour lut is the realization panel's colormap with the same norm."""
    meta = build.cases["m1_one_median"].decoded["meta"]
    fig = build.figures["m1_one_median"]
    assert fig["xscale"] == "log" and meta["log"] is True
    assert meta["clim"] == fig["xlim"] == mer.CLIM
    assert fig["norm"] == {"vmin": mer.CLIM[0], "vmax": mer.CLIM[1], "log": True}
    assert meta["lut"] == fig["lut"]


def test_one_sounding_p_mean_is_the_figures_p_class(build):
    """Discrete: `p_mean` of the one sounding = the middle panel's `P_class` lines, computed by the library from the
    realizations (tolerance 1/n_accepted); the mode is the arg-max of those lines; the class colours are the
    lines' colours; the depths their y."""
    d = build.cases["m2_one"].decoded
    fig = build.figures["m2_one"]
    tol = 1.0 / build.n_accepted
    assert d["meta"]["stat"] == "P" and d["meta"]["kind"] == "categorical"
    assert d["p_mean"].shape == fig["P_class"].shape == (len(mer.CLASS_IDS), mer.L)
    assert np.all(np.abs(d["p_mean"] - fig["P_class"]) <= tol), np.abs(
        d["p_mean"] - fig["P_class"]
    ).max()
    # (it is in fact the same number: integrate_posterior_stats counts the same realizations, stored float32)
    assert np.abs(d["p_mean"] - fig["P_class"]).max() < 1e-6
    expected_mode = np.asarray(mer.CLASS_IDS, dtype=float)[np.argmax(fig["P_class"], axis=0)]
    assert np.array_equal(d["region_mode"], expected_mode)
    assert [c["colour"] for c in d["meta"]["classes"]] == fig["class_colours"]
    assert [c["id"] for c in d["meta"]["classes"]] == mer.CLASS_IDS
    assert [c["name"] for c in d["meta"]["classes"]] == mer.CLASS_NAMES
    assert d["meta"]["z"] == fig["z"].tolist()


def test_plot_post_stats_colour_defaults_differ_from_the_section(build):
    """Recorded, not a product bug: without PRIOR `clim` / `cmap`, `plot_post_stats` (`h5_get_clim_cmap`) draws
    [10, 500] with jet, while `plot_profile_continuous` (the section, whose scale the region plot shares by design
    §3) draws [0.1, 2600] with the GEUS colours. If upstream unifies them, this fails: update the README."""
    bare = build.bare_colours
    assert bare["h5_get_clim_cmap"] == {"clim": [10.0, 500.0], "cmap": "jet"}
    assert bare["figure_xlim"] == [10.0, 500.0]
    assert bare["route"]["clim"] == [0.1, 2600.0] and bare["route"]["log"] is True


# -- 2. the numpy reference of every block --------------------------------------------------------------------------


@pytest.mark.parametrize("name", [spec[0] for spec in mer.CASES])
def test_blocks_equal_the_numpy_reference(build, name):
    """Every block present equals design §4's formula on the stored rows (NaN at the same places); no other
    block is sent; the counts, seed and statistic of the meta are the reference's."""
    c = build.cases[name]
    d, e = c.decoded, c.expected
    meta = d["meta"]
    blocks = mer.BLOCKS_DISCRETE if meta["kind"] == "categorical" else mer.BLOCKS_CONTINUOUS
    sent = {b["name"] for b in meta["blocks"]}
    assert sent == {b for b in blocks if b in e}, (sent, sorted(b for b in blocks if b in e))
    for block in sent:
        assert _same(d[block], e[block]), f"{block}: {_explain(d[block], e[block])}"
    for key in META_KEYS:
        assert meta[key] == e[key], (key, meta[key], e[key])
    assert meta["quantiles"] == mer.QUANT
    assert meta["n_layers"] == mer.L and meta["z"] == mer.Z and meta["z_source"] == "prior"
    assert meta["log_base"] == ("10" if e["unc_source"] == "LogStd" else None)


@pytest.mark.parametrize("name", [spec[0] for spec in mer.CASES])
def test_the_same_region_in_another_order_gives_the_same_bytes(build, name):
    c = build.cases[name]
    assert c.again == c.raw


@pytest.mark.parametrize("name", [s[0] for s in mer.CASES if s[2]["model"] == 1])
def test_curves_are_rows_of_a_seeded_subset_of_the_region(build, name):
    """`curves = rows[curve_index]`; `curve_index` sorted, distinct, inside the statistics' soundings (so inside
    the region); at most 200; all of them when there are fewer."""
    c = build.cases[name]
    d = c.decoded
    index = d["curve_index"].astype(np.int64)
    assert np.array_equal(index, d["curve_index"])  # whole numbers
    assert np.all(np.diff(index) > 0)
    assert set(index.tolist()) <= set(c.expected["inside"].tolist()) <= set(c.unique.tolist())
    assert index.size == min(mer.REGION_CURVES, int(d["meta"]["n_stats"])) == d["meta"]["n_curves"]
    assert _same(d["curves"], c.expected["curves"])


def test_curve_cap_and_seed_subsample(build):
    """A region of more than 200 soundings: 200 curves, the documented draw from the seed (`region_seed` of the
    project-relative path, the model and the sorted distinct soundings), another seed another draw."""
    big, seeded = build.cases["m1_big"], build.cases["m1_big_seed"]
    assert (
        big.decoded["meta"]["n_curves"] == seeded.decoded["meta"]["n_curves"] == mer.REGION_CURVES
    )
    assert big.decoded["meta"]["seed"] == mer.documented_seed("POST.h5", 1, big.unique)
    assert seeded.decoded["meta"]["seed"] == 12345
    expected = mer.inside_subsample(12345, seeded.unique, mer.REGION_CURVES)
    assert np.array_equal(seeded.decoded["curve_index"], expected)
    assert not np.array_equal(big.decoded["curve_index"], seeded.decoded["curve_index"])


@pytest.mark.parametrize("name", ["m1_capped", "m2_capped"])
def test_above_the_cap_inside_and_outside_take_the_documented_subsamples(build, name):
    """Above the cap (`n x width`; reduced here so that the fixture reaches it): the statistics use the seeded
    subsample `unique[sort(default_rng(seed).choice(...))]`, the outside the complement formula
    `complement[sort(default_rng([seed, 1]).choice(complement.size, count, replace=False))]`; the blocks equal the
    numpy reference over exactly those rows (test above); a different outside draw would not."""
    c = build.cases[name]
    meta = c.decoded["meta"]
    assert meta["stats_subsampled"] and meta["outside_subsampled"]
    assert meta["n_stats"] == meta["n_outside_stats"] == c.cap
    seed = meta["seed"]
    complement = np.setdiff1d(np.arange(mer.N), c.unique)
    formula = complement[
        np.sort(np.random.default_rng([seed, 1]).choice(complement.size, c.cap, replace=False))
    ]
    assert np.array_equal(c.expected["outside"], formula)
    # the blocks do not also fit another draw of the same size (the reference is sensitive to the rows)
    other = complement[
        np.sort(np.random.default_rng(seed).choice(complement.size, c.cap, replace=False))
    ]
    assert not np.array_equal(other, formula)
    assert ("out_value_pct" if meta["kind"] == "continuous" else "out_p_mean") in c.decoded


def test_outside_formula_on_its_own():
    """`outside_subsample` of the adapter equals the formula on random regions (the rank computation without the
    complement must give the same soundings)."""
    from integrate_ui.adapter.post_region import outside_subsample

    rng = np.random.default_rng(1)
    for n in (10, 257, 5000):
        for _ in range(20):
            unique = np.unique(rng.integers(0, n, size=int(rng.integers(1, n))))
            count = int(rng.integers(1, n))
            seed = int(rng.integers(0, 2**48))
            got = outside_subsample(np, seed, unique, n, count)
            assert np.array_equal(got, mer.outside_subsample(seed, unique, n, count)), (n, count)


def test_compare_off_leaves_the_outside_out(build):
    for name in ("m1_no_compare", "m2_no_compare"):
        meta = build.cases[name].decoded["meta"]
        assert meta["compare"] is False and meta["n_outside"] == 0 and meta["n_outside_stats"] == 0
        assert not any(b["name"].startswith("out_") for b in meta["blocks"])


@pytest.mark.parametrize("name", ["m2_region", "m2_big"])
def test_discrete_region_is_the_pooled_realizations(build, name):
    """§0 B: the mean of the per-sounding `P` = the class frequency of the region's accepted realizations pooled
    (PRIOR /M2 rows of `i_use`, every sounding has n_accepted of them), over the soundings with statistics."""
    p_mean = build.cases[name].decoded["p_mean"]
    assert _same(p_mean, build.pooled[name]), _explain(p_mean, build.pooled[name])


# -- 3. the fallbacks and the errors --------------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("name", "asked", "used"),
    [
        ("m1_region", None, "HarmonicMean"),
        ("m1_fallback_median", None, "Median"),
        ("m1_fallback_mean", None, "Mean"),
        ("m1_fallback_logmean", None, "LogMean"),
        ("m1_asked_mean_gets_median", "Mean", "Median"),
        ("m1_one_median", "Median", "Median"),
    ],
)
def test_the_statistic_defaults_to_harmonic_mean_and_falls_back(build, name, asked, used):
    """`stat` absent = HarmonicMean; a statistic the file lacks falls back to Median, Mean, LogMean (the first
    present), `meta.stat` says which and `stat_fallback` that it is not the one asked; the label names it."""
    c = build.cases[name]
    assert c.request.get("stat") == asked
    meta = c.decoded["meta"]
    assert meta["stat"] == used
    assert meta["stat_fallback"] is (used != (asked or "HarmonicMean"))
    assert meta["label"].startswith(f"M1 {used}")


@pytest.mark.parametrize(
    ("name", "unc"),
    [
        ("m1_region", "LogStd"),
        ("m1_unc_std", "Std"),
        ("m1_unc_none", None),
        ("m2_region", "Entropy"),
        ("m2_no_entropy", None),
    ],
)
def test_the_uncertainty_is_logstd_else_std_else_absent(build, name, unc):
    meta = build.cases[name].decoded["meta"]
    assert meta["unc_source"] == unc
    names = {b["name"] for b in meta["blocks"]}
    assert ("unc_pct" in names) is (unc is not None)
    assert ("out_unc_pct" in names) is (unc is not None)


def test_the_constant_errors(build):
    assert build.errors["no_value_stats"] == (
        409,
        {"detail": "no posterior statistics for this model: run integrate_posterior_stats"},
    )
    assert build.errors["empty_region"] == (422, {"detail": "invalid request"})
    assert build.errors["out_of_range"] == (422, {"detail": "invalid request"})


# -- 4. the real example ------------------------------------------------------------------------------------------


def _examples() -> Path:
    """`examples/` of the library checkout the environment installs (the sibling ../integrate_module, editable)."""
    import integrate

    return Path(integrate.__file__).resolve().parents[1] / "examples"


@pytest.fixture(scope="module")
def example() -> Any:
    if not (_examples() / EXAMPLE_NAME).is_file():
        pytest.skip("the example POST.h5 (../integrate_module/examples) is not on this machine")
    client = mer.client_for(_examples())
    yield client
    client.close()


def test_example_post_blocks_equal_the_numpy_reference(example):
    """The example POST (M1, 150 layers) with a fixed region and seed: every block equals the numpy reference;
    the outside (150,764 soundings x 150 layers > 20M values) is the seeded complement subsample."""
    body = {"path": "POST.h5", "model": 1, "soundings": EXAMPLE_REGION, "seed": EXAMPLE_SEED}
    start = time.perf_counter()
    raw = mer.call(example, body)
    elapsed = time.perf_counter() - start
    d = mer.decode(*raw)
    unique = np.asarray(EXAMPLE_REGION, dtype=np.int64)
    e = mer.reference(_examples() / EXAMPLE_NAME, 1, None, unique, EXAMPLE_SEED, None, True)
    meta = d["meta"]
    for key in META_KEYS:
        assert meta[key] == e[key], (key, meta[key], e[key])
    assert meta["stat"] == "HarmonicMean" and meta["outside_subsampled"] is True
    assert meta["n_outside_stats"] == mer.STATS_ELEMENTS // meta["n_layers"]
    for block in {b["name"] for b in meta["blocks"]}:
        assert _same(d[block], e[block]), f"{block}: {_explain(d[block], e[block])}"
    assert mer.call(example, body) == raw  # the same seed, the same subsample
    print(
        f"example region route: {elapsed:.2f} s"
    )  # budget (§4: < 1 s for a full-file region) is qa/perf's
