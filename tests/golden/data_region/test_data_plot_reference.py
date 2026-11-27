"""The one data plot's requests against the library (docs/design/data-browser.md, "One data plot: focus and region"
§Tests (qa); AGENT.md rule 2).

The browser asks every family with Nshowmax = 200 (`NSHOWMAX` of `useDataBrowser.ts`):

- Single mode, Tier 1 = `ig.plot_data_prior_post(f_post_h5, i_plot=i, nr=200, id=id)`. On `POST_N250.h5` (250
  accepted realizations stored, so `i_use[i, :200]` is a real cap) for the multi-value type `/D1` and the
  single-value type `/D3`: the figure's black lines are the `d_pred` rows of `/data/sounding?nr=200` in order, its
  red dots `d_obs`, its two red lines `d_obs -/+ 2 d_std`. The library's prior lines are random rows drawn with
  replacement and unseeded, so they are not compared one by one: the 200 rows of `/data/prior?nr=200` are distinct
  rows of PRIOR `/D{id_prior}`, the documented seed reproduces them (and the library's own prior lines are rows of
  the same PRIOR). Histogram mode (one value): the arrays the library gives `plt.hist` are the route's `d_pred`
  values and 200 prior values. The bins are not compared: the library uses 50 bins over each sample's own range,
  the browser 30 over one shared range (`HISTOGRAM_BINS`), on purpose.
- Region mode, `/data/region/posterior` with `n_post_curves` 200 and `percentiles` false: `post_curves[row]` is
  PRIOR `/D{id_prior}[i_use[j, c]]` of its sounding `j = post_curve_index[row]` and column `c` (rule 3: the
  soundings `/data/region` draws for its curves with `n_curves` 200, `divmod(200, m)` rows each, the first of each
  one's `i_use`), read from the files; a merged posterior reads each sounding's interval posterior and prior; a
  one-sounding region gives exactly `/data/sounding?nr=200` `d_pred`; no `post_pct` / `post_index` blocks.
  The default request is unchanged: `test_region_reference.py` compares it with the committed answer.

Browser side: `region.golden.test.ts` draws the stored answers with the `DataPlot` drawing.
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

RTOL = 1e-6  # float32 wire against float64 library numbers
REL = 1e-9  # a fresh run of the library side against the committed numbers

# `committed`, `build` and `fresh` are session fixtures in conftest.py (one build per worker)


def _check(actual: Any, expected: Any, what: str, rtol: float = RTOL) -> None:
    a = np.asarray(actual, dtype=np.float64)
    e = np.asarray(expected, dtype=np.float64)
    assert a.shape == e.shape, f"{what}: shape {a.shape} != {e.shape}"
    nan = np.isnan(a) != np.isnan(e)
    assert not nan.any(), f"{what}: NaN differs at {np.argwhere(nan).tolist()[:5]}"
    ok = np.isfinite(e)
    err = np.abs(a - e)[ok] / np.maximum(np.abs(e)[ok], 1e-300)
    assert float(err.max(initial=0.0)) <= rtol, f"{what}: worst rel {err.max():.3g}"


def _row_numbers(rows: np.ndarray, prior: np.ndarray) -> np.ndarray:
    """The PRIOR row number of each of `rows` (float32 wire, so matched to `RTOL`); -1 when none matches."""
    out = np.full(rows.shape[0], -1, dtype=np.int64)
    p = prior.reshape(prior.shape[0], -1)
    for k, row in enumerate(rows.reshape(rows.shape[0], -1)):
        close = np.all(np.abs(p - row) <= RTOL * np.abs(p), axis=1)
        hits = np.flatnonzero(close)
        if hits.size:
            out[k] = hits[0]
    return out


def _decoded(entry: dict[str, str], prior: bool = False) -> dict[str, Any]:
    raw = (entry["header"], base64.b64decode(entry["body_b64"]))
    return mrr.decode_prior(*raw) if prior else mrr.decode(*raw)


# -- single mode: Tier 1 -------------------------------------------------------------------------------------


def test_the_cap_is_real(build):
    """The stored posterior holds more realizations than the browser asks for, and the region holds more soundings
    than Nshowmax in the `big` case: the caps of every family are exercised."""
    s = build.plot.single["d1"]["sounding"]
    assert mrr.NR_PLOT_STORED > mrr.NSHOWMAX
    assert s["meta"]["nr_returned"] == mrr.NSHOWMAX == s["d_pred"].shape[0]
    assert build.plot.region["big"]["unique"].size > mrr.NSHOWMAX


def test_single_mode_posterior_lines_are_the_routes_d_pred(build):
    """The black lines of `plot_data_prior_post(i_plot=i, nr=200, id=1)` are the route's `d_pred` rows, in order
    (`i_use[i, :200]`, duplicates kept), and so are the rows read from the files."""
    case = build.plot.single["d1"]
    d_pred = case["sounding"]["d_pred"]
    _check(d_pred, case["figure"]["post"], "d_pred vs the figure's black lines")
    # the one-sounding region's expected rows are `library_predicted(POST_N250, FOCUS, 200)`: i_use[FOCUS, :200]
    _check(d_pred, build.plot.region["one"]["expected_post"], "d_pred vs PRIOR/D1[i_use[i, :200]]")


def test_single_mode_observed_data_and_band_are_the_figures(build):
    """The red dots are `d_obs` (NaN where the sounding has no value) and the two red lines `d_obs -/+ 2 d_std`;
    `d_obs` and `d_std` are the `ig.load_data` rows of the focus."""
    case = build.plot.single["d1"]
    s, fig, obs = case["sounding"], case["figure"], case["observed"]
    _check(s["d_obs"], fig["obs"], "d_obs vs the red dots")
    _check(s["d_obs"], obs["d_obs"][0], "d_obs vs ig.load_data")
    _check(s["d_std"], obs["d_std"][0], "d_std vs ig.load_data")
    assert np.isnan(s["d_obs"]).sum() == 2  # the focus has no value in two data numbers
    lower = s["d_obs"] - 2.0 * s["d_std"]
    upper = s["d_obs"] + 2.0 * s["d_std"]
    # the subtraction may cancel: compared to 1e-6 of |d_obs| + 2 |d_std|
    scale = np.abs(s["d_obs"]) + 2.0 * np.abs(s["d_std"])
    for drawn, line, what in ((lower, fig["band"][0], "lower"), (upper, fig["band"][1], "upper")):
        np.testing.assert_array_equal(np.isnan(drawn), np.isnan(line))
        ok = np.isfinite(line)
        assert np.all(np.abs(drawn - line)[ok] <= RTOL * scale[ok]), f"band {what}"


@pytest.mark.parametrize("name", [name for name, _ in mrr.PLOT_SINGLE])
def test_prior_sample_is_distinct_seeded_rows_of_the_prior(build, name):
    """`/data/prior?nr=200`: the 200 rows are distinct rows of PRIOR `/D{id_prior}`, exactly the documented draw
    (`default_rng(prior_sample_seed).choice(n_prior, 200, replace=False)`), and its p5/p50/p95 are those of the first
    5000 rows. The library draws its prior lines with replacement and unseeded (`np.random.randint`), so they are
    only checked to be 200 rows of the same PRIOR."""
    case = build.plot.single[name]
    prior = case["prior"]
    meta = prior["meta"]
    rows = build.plot.prior_rows[meta["id_prior"]]
    assert meta["nr_returned"] == mrr.NSHOWMAX == prior["sample"].shape[0]
    assert meta["n_prior"] == rows.shape[0] == mrr.N_PRIOR
    drawn = mrr.documented_prior_rows(meta["prior_sample_seed"], meta["n_prior"], mrr.NSHOWMAX)
    assert np.unique(drawn).size == drawn.size
    _check(prior["sample"], rows[drawn], f"{name} prior sample vs the documented rows")
    _check(prior["pct"], mrr._pct(rows[: mrr.PRIOR_QUANTILE_ROWS]), f"{name} prior p5/p50/p95")
    fig = case["figure"]
    library = fig["prior"] if "prior" in fig else fig["hist_prior"][:, None]
    assert library.shape[0] == mrr.NSHOWMAX
    assert (_row_numbers(library, rows) >= 0).all(), "a library prior line is not a PRIOR row"


def test_histogram_mode_feeds_the_librarys_values(build):
    """One value per sounding (`/D3`): the values the library bins are the route's (`d_pred` in `i_use` order and
    200 prior values), and its red line is `d_obs`. The bins themselves differ on purpose (library: 50 over each
    sample's range; browser: `HISTOGRAM_BINS` 30 over one shared range), so they are not compared."""
    case = build.plot.single["d3"]
    s, fig = case["sounding"], case["figure"]
    assert s["meta"]["n_gates"] == 1
    _check(
        s["d_pred"].ravel(), fig["hist_post"], "d_pred vs the library's posterior histogram input"
    )
    assert fig["hist_prior"].size == case["prior"]["sample"].size == mrr.NSHOWMAX
    _check(s["d_obs"], fig["obs"], "d_obs vs the red line")
    _check(s["d_std"], case["observed"]["d_std"][0], "d_std vs ig.load_data")


# -- region mode: the posterior predicted curves ---------------------------------------------------------------


@pytest.mark.parametrize("name", [spec[0] for spec in mrr.PLOT_REGION])
def test_post_curves_are_the_rows_of_rule_3(build, name):
    """`post_curves[row]` is PRIOR `/D{id_prior}[i_use[j, c]]` of `j = post_curve_index[row]` (read through the
    sounding's interval for a merged posterior), rows by sounding then `i_use` column; the soundings are the
    documented draw (`region_subsample(seed, unique, 200)`) and each gives `divmod(200, m)` rows. `percentiles`
    false: no `post_pct` / `post_index`."""
    case = build.plot.region[name]
    post = case["posterior"]
    meta = post["meta"]
    assert meta["seed"] == case["seed"] == case["region"]["meta"]["seed"]
    _check(post["post_curves"], case["expected_post"], f"{name} post_curves")
    np.testing.assert_array_equal(post["post_curve_index"], case["expected_index"])
    split = case["split"]
    assert meta["n_post_curves"] == sum(split) == mrr.NSHOWMAX
    assert meta["n_post_curve_soundings"] == case["chosen"].size
    assert (meta["per_sounding_min"], meta["per_sounding_max"]) == (min(split), max(split))
    assert meta["percentiles"] is False and meta["n_sampled"] == meta["n_post_soundings"] == 0
    assert "post_pct" not in post and "post_index" not in post


@pytest.mark.parametrize("name", [spec[0] for spec in mrr.PLOT_REGION])
def test_post_curve_soundings_are_the_observed_curves(build, name):
    """With `n_curves = n_post_curves = 200` the posterior's soundings are the observed curves' soundings (every
    sounding here has predicted data, so the sets are equal), and `curve_index` is the documented subsample."""
    case = build.plot.region[name]
    curve_index = case["region"]["curve_index"].astype(np.int64)
    np.testing.assert_array_equal(curve_index, case["chosen"])
    assert set(case["posterior"]["post_curve_index"].astype(np.int64).tolist()) == set(
        curve_index.tolist()
    )
    assert case["region"]["meta"]["n_curves"] == min(mrr.NSHOWMAX, case["unique"].size)


def test_split_follows_divmod():
    """The documented rows per sounding (§Backend examples): 1 sounding -> 200, 50 -> 4 each, 144 -> 2 for the
    first 56 then 1, 300 -> 200 soundings with 1 each (the draw caps m at 200)."""
    assert mrr.documented_split(200, 1) == [200]
    assert mrr.documented_split(200, 50) == [4] * 50
    assert mrr.documented_split(200, 144) == [2] * 56 + [1] * 88
    assert mrr.documented_split(200, 200) == [1] * 200


def test_a_one_sounding_region_is_the_sounding_route(build):
    """A region of one sounding gives exactly `/data/sounding?nr=200` `d_pred` (the same float32 values)."""
    one = build.plot.region["one"]["posterior"]
    sounding = build.plot.single["d1"]["sounding"]
    np.testing.assert_array_equal(one["post_curves"], sounding["d_pred"])
    assert set(one["post_curve_index"].tolist()) == {mrr.FOCUS}


def test_a_merged_posterior_reads_each_interval(build):
    """Merged posterior: the rows come from both interval posteriors (`f5_post_bin`), each through its own prior;
    reading the merged file's shared `f5_prior` (the first interval's) gives other rows for the second interval's
    soundings, so the check above is not vacuous."""
    case = build.plot.region["merged_d1"]
    assert case["files"] == build.post_bin
    assert case["posterior"]["meta"]["n_bins"] == len(build.post_bin)
    second = np.repeat(case["interval"], case["split"]) != 0
    assert second.any() and (~second).any()
    right, wrong = case["expected_post"], case["shortcut_post"]
    assert not np.allclose(right[second], wrong[second], rtol=1e-3, equal_nan=True)


def test_region_answers_in_the_browsers_form_keep_the_statistics(build):
    """`/data/region` with `n_curves` 200: `obs_pct`, `n_valid` are the library's (np.nanpercentile of the
    `ig.load_data` rows), the same as the default request's, and the curves are the `ig.load_data` rows."""
    for name, case in build.plot.region.items():
        got = case["region"]
        _check(got["obs_pct"], case["obs_pct"], f"{name} obs_pct")
        np.testing.assert_array_equal(got["n_valid"], case["n_valid"])
        _check(got["curves"], case["curves"], f"{name} curves")
    default = build.cases["post_d1"].region
    for block in ("obs_pct", "n_valid", "std_pct", "prior_pct"):
        np.testing.assert_array_equal(build.plot.region["post_d1"]["region"][block], default[block])


# -- the committed reference ---------------------------------------------------------------------------------


def _diff(a: Any, b: Any, path: str, out: list[str]) -> None:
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


def _blocks(a: dict[str, Any], b: dict[str, Any], what: str, out: list[str]) -> None:
    """Both answers have the same meta (but `blocks`) and the same blocks, value for value."""
    ma = {k: v for k, v in a["meta"].items() if k != "blocks"}
    mb = {k: v for k, v in b["meta"].items() if k != "blocks"}
    # Float statistics in the meta (EV, CHI2, T) may differ in the last bit between machines (BLAS / CPU), so the
    # meta is compared like the rest of the reference: floats with the relative tolerance REL, everything else exactly.
    _diff(ma, mb, f"{what} meta", out)
    names = {k for k in a if k != "meta"}
    if names != {k for k in b if k != "meta"}:
        out.append(f"{what}: blocks {sorted(names)} != {sorted(k for k in b if k != 'meta')}")
        return
    for block in sorted(names):
        if not np.array_equal(a[block], b[block], equal_nan=True):
            out.append(f"{what}.{block} differs")


def test_plot_reference_matches_a_fresh_run(committed, fresh, build):
    """The stored answers of the one data plot equal a fresh run, block by block, except the prior sample: its
    seed includes the PRIOR's mtime (`prior_sample_seed`), so a fresh project draws another sample. For it the
    quantile rows must be equal, and the committed sample must still be distinct rows of the (deterministic) PRIOR,
    so the browser test draws a real prior sample."""
    old, new = committed["plot"], fresh["plot"]
    out: list[str] = []
    _diff(old["meta"], new["meta"], "plot.meta", out)
    assert old["single"].keys() == new["single"].keys()
    assert old["region"].keys() == new["region"].keys()
    for name, case in old["single"].items():
        _diff(case["request"], new["single"][name]["request"], f"single.{name}.request", out)
        _blocks(
            _decoded(case["sounding"]),
            _decoded(new["single"][name]["sounding"]),
            f"single.{name}.sounding",
            out,
        )
        a, b = _decoded(case["prior"], True), _decoded(new["single"][name]["prior"], True)
        if not np.array_equal(a["pct"], b["pct"], equal_nan=True):
            out.append(f"single.{name}.prior quantiles differ")
        keep = ("prior_sample_seed",)
        if {k: v for k, v in a["meta"].items() if k not in keep} != {
            k: v for k, v in b["meta"].items() if k not in keep
        }:
            out.append(f"single.{name}.prior meta differs")
        rows = build.plot.prior_rows[a["meta"]["id_prior"]]
        found = _row_numbers(a["sample"], rows)
        if (found < 0).any() or np.unique(found).size != found.size:
            out.append(f"single.{name}.prior: the committed sample is not distinct PRIOR rows")
    for name, case in old["region"].items():
        other = new["region"][name]
        for key in ("request", "posterior_request", "focus", "library"):
            _diff(case[key], other[key], f"region.{name}.{key}", out)
        for route in ("region", "posterior"):
            _blocks(_decoded(case[route]), _decoded(other[route]), f"region.{name}.{route}", out)
    assert not out, "regenerate after review (README.md):\n" + "\n".join(out[:20])


def test_the_stored_plot_cases_are_what_the_browser_test_needs(committed):
    """The browser test draws: D1 in single and region mode with a focus inside the region and a gap in the
    focus's data, a one-sounding region, and D3 (one value per sounding) in both modes."""
    plot = committed["plot"]
    assert plot["meta"]["focus"] in mrr.REGION
    assert set(plot["single"]) == {"d1", "d3"}
    assert set(plot["region"]) == set(mrr.STORED_REGION)
    assert plot["region"]["one"]["library"]["n_selected"] == 1
    assert plot["region"]["d1"]["library"]["n_selected"] == len(mrr.REGION)
    for case in plot["region"].values():
        assert case["request"]["n_curves"] == mrr.NSHOWMAX
        assert case["posterior_request"] == {
            "path": mrr.PLOT_POST,
            "data": case["request"]["data"],
            "n_post_curves": mrr.NSHOWMAX,
            "percentiles": False,
        }
    json.dumps(plot)  # strict JSON
