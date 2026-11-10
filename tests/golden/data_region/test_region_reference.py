"""The region data routes against the library (docs/design/data-browser.md, the 2026-11-04 region statistics, kept
by "One data plot: focus and region" §Backend and §Tests; AGENT.md rule 2).

Backend side (here): `POST /api/project/data/region` and `.../region/posterior` with their DEFAULT request
(`percentiles` on, no `n_post_curves`), called through the app on a project the library wrote and inverted
(`make_region_reference.py`), equal the library's own reads: `ig.load_data` rows and `np.nanpercentile` for
`obs_pct`, `std_pct`, `n_valid` and `curves`; the PRIOR's first 5000 realizations (`ig.load_prior_data`) for
`prior_pct`; the black lines of `ig.plot_data_prior_post` (through the interval posterior for a merged posterior)
for `post_pct`. The browser's own requests of the one data plot (`n_curves` / `n_post_curves` 200, `percentiles`
false, `/data/sounding?nr=200`, `/data/prior?nr=200`) are checked in `test_data_plot_reference.py`. Browser side:
`region.golden.test.ts` (vitest) parses the committed wire bytes, draws them with the `DataPlot` drawing and
compares the result with the library numbers. The committed `region_reference.json` must equal a fresh run. Regenerate with `uv run python tests/golden/data_region/make_region_reference.py` after
review (README.md).

The wire is float32: the route's values are compared with the library's float64 numbers to `RTOL` (a float32 cast
of the inputs and of the result is at most 1.2e-7 relative); counts and indices exactly.
"""

from __future__ import annotations

import base64
import json
import math
from typing import Any

import make_region_reference as mrr
import numpy as np
import pytest

pytestmark = [pytest.mark.slow, pytest.mark.xdist_group("golden_data_region")]

RTOL = 1e-6
REL = 1e-9  # a fresh run of the library side against the committed numbers (JSON floats round-trip)
# blocks the fresh-run check requires on both sides (the optional ones are compared when both have them)
REQUIRED = {"curves", "curve_index", "obs_pct", "n_valid", "post_pct", "post_index"}

# `committed`, `build` and `fresh` are session fixtures in conftest.py (one build, shared with
# test_data_plot_reference.py)


def _same(actual: Any, expected: Any, rtol: float = RTOL) -> bool:
    """Same shape, NaN at the same places, the finite values within `rtol`."""
    a = np.asarray(actual, dtype=np.float64)
    e = np.asarray(expected, dtype=np.float64)
    return a.shape == e.shape and bool(np.allclose(a, e, rtol=rtol, atol=0.0, equal_nan=True))


def _explain(actual: Any, expected: Any) -> str:
    a = np.asarray(actual, dtype=np.float64)
    e = np.asarray(expected, dtype=np.float64)
    if a.shape != e.shape:
        return f"shape {a.shape} != {e.shape}"
    nan = np.isnan(a) != np.isnan(e)
    with np.errstate(invalid="ignore", divide="ignore"):
        rel = np.abs(a - e) / np.abs(e)
    rel[np.isnan(rel)] = 0.0
    worst = np.unravel_index(int(np.argmax(rel)), rel.shape)
    return (
        f"NaN differs at {np.argwhere(nan).tolist()[:5]}; worst {worst}: route {a[worst]!r}, "
        f"library {e[worst]!r} (rel {rel[worst]:.3g})"
    )


def _check(actual: Any, expected: Any, what: str) -> None:
    assert _same(actual, expected), f"{what}: {_explain(actual, expected)}"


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


def _decoded(entry: dict[str, str]) -> dict[str, Any]:
    return mrr.decode(entry["header"], base64.b64decode(entry["body_b64"]))


def _cases(posterior: bool = False) -> list[str]:
    return [spec[0] for spec in mrr.CASES if spec[6] or not posterior]


# -- the committed reference -------------------------------------------------------------------------------


def test_reference_matches_a_fresh_run(committed, fresh):
    """The library side equals a fresh run (ints exactly, floats to 1e-9), and so does every route answer, read
    block by block. A change of the block order alone does not fail here. Neither does a block or meta field that
    only one side has (an additive contract change, e.g. `noise_band`, `n_stats`): the tests below check those on
    the fresh run. A block or field both sides have must be identical."""
    out: list[str] = []
    library_meta = ("library", "library_version", "library_git_sha", "matplotlib_version")
    _diff(
        {k: v for k, v in committed["meta"].items() if k not in library_meta},
        {k: v for k, v in fresh["meta"].items() if k not in library_meta},
        "meta",
        out,
    )
    assert committed["cases"].keys() == fresh["cases"].keys()
    for name, case in committed["cases"].items():
        new = fresh["cases"][name]
        _diff(case["request"], new["request"], f"{name}.request", out)
        _diff(case["library"], new["library"], f"{name}.library", out)
        for route in ("region", "posterior"):
            if route not in case and route not in new:
                continue
            a, b = _decoded(case[route]), _decoded(new[route])
            a["meta"].pop("blocks")
            b["meta"].pop("blocks")
            for key in sorted(a["meta"].keys() & b["meta"].keys()):
                if a["meta"][key] != b["meta"][key]:
                    out.append(f"{name}.{route} meta.{key}: {a['meta'][key]} != {b['meta'][key]}")
            names = ({k for k in a if k != "meta"} & {k for k in b if k != "meta"}) | REQUIRED
            for block in sorted(names & (a.keys() | b.keys())):
                if block not in a or block not in b or not _same(a[block], b[block], 0.0):
                    out.append(f"{name}.{route}.{block} differs")
    assert not out, "regenerate after review (README.md):\n" + "\n".join(out)


def test_reference_is_small_and_valid_json():
    raw = mrr.REFERENCE.read_bytes()
    assert len(raw) < 200_000  # AGENT.md rule 12 asks < 1 MB; this one is about 170 KB
    json.loads(raw, parse_constant=lambda c: pytest.fail(f"non-standard JSON constant {c}"))


def test_the_fixture_reaches_what_the_design_asks(committed):
    """The cases hold what the comparison needs: a curve subsample and an all-drawn region, NaN values and a data
    number without any value, Cd noise, a PRIOR with more rows than the route uses, a posterior subsample, and a
    merged posterior whose subsample spans both intervals."""
    meta = committed["meta"]
    assert meta["n_prior"] > mrr.PRIOR_QUANTILE_ROWS
    assert len(meta["post_bin"]) == 2 and min(meta["interval_sizes"]) > 0
    cases = committed["cases"]
    lib = {name: case["library"] for name, case in cases.items()}
    assert len(lib["post_d1"]["unique"]) > mrr.N_CURVES > len(lib["data_d2_cd"]["unique"])
    assert len(lib["post_d1"]["unique"]) > mrr.MAX_SOUNDINGS
    assert min(lib["post_d1"]["n_valid"]) < len(lib["post_d1"]["unique"])  # NaN in some soundings
    assert min(lib["data_d2_cd"]["n_valid"]) == 0  # a data number without any value: a gap
    assert set(lib["merged_d1"]["post_files"]) == set(meta["post_bin"])


# -- the observed data -------------------------------------------------------------------------------------


@pytest.mark.parametrize("name", _cases())
def test_obs_and_std_percentiles_are_the_librarys(build, name):
    """`obs_pct` and `std_pct` equal `np.nanpercentile([5, 50, 95])` over the region's rows of the d_obs and d_std
    `ig.load_data` reads (d_std of a Cd data type: the square root of the diagonal, as plot_data_prior_post), NaN
    at the same places; `n_valid` equals the finite counts; the duplicates and the order of the request do not
    count."""
    case = build.cases[name]
    lib, got = case.library, case.region
    meta = got["meta"]
    assert meta["n_selected"] == case.unique.size
    assert meta["quantiles"] == mrr.QUANT
    _check(got["obs_pct"], lib["obs_pct"], f"{name} obs_pct")
    _check(got["std_pct"], lib["std_pct"], f"{name} std_pct")
    np.testing.assert_array_equal(got["n_valid"], lib["n_valid"])
    assert meta["noise_source"] == ("Cd" if case.data == 2 else "d_std")
    # NaN exactly where no selected sounding has a value
    np.testing.assert_array_equal(np.isnan(got["obs_pct"]).all(axis=0), lib["n_valid"] == 0)


@pytest.mark.parametrize("name", _cases())
def test_noise_band_is_p50_minus_and_plus_two_p50_std(build, name):
    """`noise_band [2, G]`, when the route sends it (an additive block): the library's p50(d_obs) -/+ 2 * p50(d_std),
    NaN where either is NaN. Compared to 1e-6 of |p50| + 2 |p50 std| (the subtraction may cancel)."""
    case = build.cases[name]
    got, lib = case.region, case.library
    if "noise_band" not in got:
        pytest.skip("the route sends no noise_band (yet)")
    p50, s50 = lib["obs_pct"][1], lib["std_pct"][1]
    expected = np.stack([p50 - 2.0 * s50, p50 + 2.0 * s50])
    band = np.asarray(got["noise_band"], dtype=np.float64)
    assert band.shape == expected.shape
    np.testing.assert_array_equal(np.isnan(band), np.isnan(expected))
    scale = np.abs(p50) + 2.0 * np.abs(s50)
    ok = np.isfinite(expected)
    err = np.abs(band - expected)[ok] / np.broadcast_to(scale, expected.shape)[ok]
    assert float(err.max(initial=0.0)) <= RTOL, f"{name} noise_band: worst {err.max():.3g}"


@pytest.mark.parametrize("name", _cases())
def test_statistics_use_every_selected_sounding_under_the_budget(build, name):
    """`n_stats` / `stats_subsampled`, when the route sends them: these regions are far below the 20M-value budget,
    so the statistics come from all selected soundings (and the percentiles above are over all of them)."""
    meta = build.cases[name].region["meta"]
    if "n_stats" not in meta and "stats_subsampled" not in meta:
        pytest.skip("the route sends no n_stats / stats_subsampled (yet)")
    assert meta["n_stats"] == meta["n_selected"] == build.cases[name].unique.size
    assert meta["stats_subsampled"] is False


@pytest.mark.parametrize("name", _cases())
def test_curves_are_the_library_rows_of_curve_index(build, name):
    """`curves` are the `ig.load_data` rows of `curve_index`: distinct, sorted, inside the region, and the documented
    subsample (`region_subsample` with `region_seed`: the SHA-256 of path, data type and sorted indices)."""
    case = build.cases[name]
    got, lib = case.region, case.library
    index = got["curve_index"].astype(np.int64)
    np.testing.assert_array_equal(got["curve_index"], index)  # whole numbers
    assert got["meta"]["n_curves"] == index.size == min(mrr.N_CURVES, case.unique.size)
    assert np.all(np.diff(index) > 0) and np.isin(index, case.unique).all()
    assert got["meta"]["seed"] == lib["seed"]
    np.testing.assert_array_equal(
        index, mrr.documented_subsample(lib["seed"], case.unique, mrr.N_CURVES)
    )
    _check(got["curves"], lib["curves"], f"{name} curves")


@pytest.mark.parametrize("name", _cases())
def test_prior_band_is_the_first_rows_of_the_prior(build, name):
    """`prior_pct` equals the percentiles of the PRIOR's first `n_prior_quantile_rows` (5000) realizations of
    `/D{id_prior}` (`prior_source` 'first_rows'); a data type the PRIOR lacks has none, and a merged posterior has
    none ('merged': one prior per interval)."""
    case = build.cases[name]
    got, lib = case.region, case.library
    meta = got["meta"]
    assert meta["id_prior"] == lib["id_prior"]
    if case.path == "POST_EMH.h5":
        assert meta["prior_source"] == "merged" and "prior_pct" not in got
        assert meta["n_prior_quantile_rows"] == 0
    elif lib["prior_pct"] is None:
        assert meta["prior_source"] == "none" and "prior_pct" not in got
    else:
        assert meta["prior_source"] == "first_rows"
        assert meta["n_prior_quantile_rows"] == lib["n_prior_rows"] == mrr.PRIOR_QUANTILE_ROWS
        _check(got["prior_pct"], lib["prior_pct"], f"{name} prior_pct")
        # the rule matters here: all 6000 rows give other percentiles
        assert not _same(got["prior_pct"], lib["prior_pct_all_rows"])


def test_the_data_and_post_files_give_the_same_region(build):
    """The same soundings of the same DATA, read through the POST or directly with its PRIOR: the same statistics
    (the curve subsample differs: its seed includes the path)."""
    a, b = build.cases["post_d1"].region, build.cases["data_d1_prior"].region
    for block in ("obs_pct", "std_pct", "n_valid", "prior_pct"):
        np.testing.assert_array_equal(a[block], b[block])
    assert a["meta"]["seed"] != b["meta"]["seed"]


# -- the posterior predicted data --------------------------------------------------------------------------


@pytest.mark.parametrize("name", _cases(posterior=True))
def test_post_pct_is_the_spread_of_the_librarys_posterior_medians(build, name):
    """For every `post_index` sounding the median of the posterior predicted data `ig.plot_data_prior_post` draws
    (through `f5_post_bin[k]` for a merged posterior); `post_pct` equals their p5/p50/p95. `post_index` is the
    documented subsample of the region (`max_soundings`, the seed of /data/region)."""
    case = build.cases[name]
    got, lib = case.posterior, case.library
    meta = got["meta"]
    index = got["post_index"].astype(np.int64)
    np.testing.assert_array_equal(got["post_index"], index)
    assert meta["seed"] == lib["seed"] == case.region["meta"]["seed"]
    np.testing.assert_array_equal(
        index, mrr.documented_subsample(lib["seed"], case.unique, mrr.MAX_SOUNDINGS)
    )
    assert meta["n_sampled"] == meta["n_post_soundings"] == index.size == mrr.MAX_SOUNDINGS
    assert meta["nr"] == mrr.NR
    _check(got["post_pct"], lib["post_pct"], f"{name} post_pct")
    if case.path == "POST_EMH.h5":
        assert meta["n_bins"] == len(build.post_bin)
        assert len(set(build.interval[index].tolist())) == len(build.post_bin)
    else:
        assert meta["n_bins"] is None


@pytest.mark.parametrize("name", _cases(posterior=True))
def test_each_median_is_the_sounding_routes(build, name):
    """The design's own wording: the median of each `j` in `post_index` equals the median predicted data the
    sounding route returns for `j` (here: both equal the library's)."""
    case = build.cases[name]
    medians = case.library["post_median"]
    for row, j in enumerate(case.posterior["post_index"].astype(np.int64)):
        _check(case.sounding_medians[int(j)], medians[row], f"{name} sounding {j}")


def test_a_merged_posterior_is_not_read_through_its_shared_prior(build):
    """The check above is not vacuous: plotting the merged file itself (its `f5_prior` is the first interval's
    prior data, as `integrate_rejection_em_height` documents) gives other medians for the soundings of the second
    interval, and the route does not."""
    case = build.cases["merged_d1"]
    assert case.shortcut_medians, "no sounding of the second interval in the posterior subsample"
    index = case.posterior["post_index"].astype(np.int64).tolist()
    for j, wrong in case.shortcut_medians.items():
        right = case.library["post_median"][index.index(j)]
        assert not _same(wrong, right), f"sounding {j}: the interval priors do not differ"


# -- determinism ---------------------------------------------------------------------------------------------


@pytest.mark.parametrize("name", _cases())
def test_the_same_request_gives_the_same_answer(build, name):
    """The same region sent in another order and with duplicates: the same bytes (same `curve_index`, same
    `post_index`, same seed)."""
    case = build.cases[name]
    assert case.region_again == case.region_raw
    if case.posterior_raw is not None:
        assert case.posterior_again == case.posterior_raw
