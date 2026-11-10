"""HTTP tests for `POST /api/project/explore/region`: the posterior with depth of a region of a POST file
(design contract `docs/design/explore-region.md` §4, §8 numpy reference).

Small synthetic POST and PRIOR files are built with h5py in `tmp_path` (the explore fixtures: 50 soundings, the
continuous `M1` of 10 layers, the discrete `M2` of 3 classes and 4 layers). Every block is checked against the §4
numpy formula on the stored rows. The recorder of `test_explore_api` (no path, library or traceback text in any
response) is active for every test here.
"""

import contextlib
import json
import warnings
from collections.abc import Callable
from pathlib import Path

import h5_fixtures as fx
import h5py
import httpx
import numpy as np
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from integrate_ui.adapter import data_arrays, post_region
from integrate_ui.api.project import NO_POSTERIOR_STATS_DETAIL
from test_explore_api import (  # noqa: F401 - the autouse recorder fixture must be visible here
    CONSTANT_409,
    HEX,
    L,
    N,
    manifest,
    no_secret_in_any_response,
)
from test_explore_discrete import L2, make_discrete_posterior, make_discrete_prior

MakeClient = Callable[..., TestClient]
MakeApp = Callable[..., FastAPI]
URL = "/api/project/explore/region"
INVALID = {"detail": "invalid request"}
NO_STATS = {"detail": NO_POSTERIOR_STATS_DETAIL}
QUANT = [5, 50, 95]
C = 3  # classes of M2
REGION = [3, 4, 5, 6, 7, 17, 18, 30, 31, 32, 39]
NAN_SOUNDING = 5  # every layer of M1/HarmonicMean and of M2/P is NaN
STATS = ("Median", "Mean", "LogMean", "HarmonicMean", "Std", "LogStd")


def make_region_posterior(path: Path, *, drop: tuple[str, ...] = (), prior: str = "prior") -> None:
    """The discrete explore posterior with varied values: M1's six statistics random (seeded), a NaN sounding and
    a non-finite value in HarmonicMean, a NaN sounding in P, a layer of P where the classes tie; `drop` removes
    statistics of M1."""
    make_discrete_posterior(path, prior=prior)
    rng = np.random.default_rng(7)
    with h5py.File(path, "a") as f:
        for name in STATS:
            del f[f"M1/{name}"]
            if name in drop:
                continue
            values = rng.lognormal(3.0, 1.0, size=(N, L))
            if name == "HarmonicMean":
                values[NAN_SOUNDING] = np.nan
                values[7, 2] = np.inf
            f[f"M1/{name}"] = values.astype("f4")
        p = f["M2/P"][()]
        p[NAN_SOUNDING] = np.nan
        p[[4, 6], :, 1] = 1.0 / C  # a tie in layer 1 for two soundings
        p[30, :, 2] = [0.2, 0.4, 0.4]  # a tie of the mean is still possible: argmax takes the first
        del f["M2/P"]
        f["M2/P"] = p
        entropy = f["M2/Entropy"][()]
        entropy[[3, 4], 0] = np.nan
        del f["M2/Entropy"]
        f["M2/Entropy"] = entropy


@pytest.fixture
def folder(tmp_path: Path) -> Path:
    root = tmp_path / "proj"
    root.mkdir()
    manifest(root)
    make_region_posterior(root / "post.h5")
    make_discrete_prior(root / "prior.h5")
    make_region_posterior(root / "nohm.h5", drop=("HarmonicMean",))
    make_region_posterior(root / "onlymean.h5", drop=("HarmonicMean", "Median", "LogMean"))
    make_region_posterior(root / "stdonly.h5", drop=("LogStd",))
    make_region_posterior(root / "nounc.h5", drop=("LogStd", "Std"))
    make_region_posterior(root / "nostats.h5", drop=STATS)
    make_region_posterior(root / "noprior.h5", prior="missing")
    make_discrete_posterior(root / "nop.h5", p=False)
    make_discrete_posterior(root / "noentropy.h5", entropy=False)
    fx.make_data(root / "data.h5")
    (root / "notes.h5").write_text("not hdf5")
    return root


@pytest.fixture
def opened(make_app: MakeApp, make_client: MakeClient, folder: Path) -> TestClient:
    client = make_client(make_app())
    assert client.post("/api/project/open", json={"path": str(folder)}).status_code == 200
    return client


def region(client: TestClient, **body: object) -> httpx.Response:
    return client.post(URL, json={"path": "post.h5", "model": 1, "soundings": REGION, **body})


def blocks(response: httpx.Response) -> tuple[dict, dict[str, np.ndarray]]:
    """Meta and named blocks of a 200 response; checks the wire contract on the way."""
    assert response.status_code == 200, response.text
    assert response.headers["content-type"] == "application/octet-stream"
    assert response.headers["cache-control"] == "no-store"
    raw = response.headers["x-array-meta"]
    meta = json.loads(raw)
    assert raw.isascii() and raw == json.dumps(meta, separators=(",", ":"))
    assert meta["dtype"] == "float32" and meta["endianness"] == "little" and meta["order"] == "C"
    assert all(HEX.fullmatch(c) for c in meta["lut"])
    flat = np.frombuffer(response.content, dtype="<f4")
    out, end = {}, 0
    for block in meta["blocks"]:
        size = int(np.prod(block["shape"]))
        assert block["offset"] == end
        out[block["name"]] = flat[end : end + size].reshape(block["shape"])
        end += size
    assert end == flat.size
    return meta, out


def stored(folder: Path, name: str, file: str = "post.h5") -> np.ndarray:
    """A stored statistic as the route reads it: float32, non-finite values NaN."""
    with h5py.File(folder / file, "r") as f:
        values = f[name][()].astype("f4")
    values[~np.isfinite(values)] = np.nan
    return values


def quiet() -> contextlib.AbstractContextManager[None]:
    """numpy's all-NaN warnings (an empty slice) off: those columns are NaN, as the route's."""
    stack = contextlib.ExitStack()
    stack.enter_context(warnings.catch_warnings())
    warnings.simplefilter("ignore", RuntimeWarning)
    return stack


def pct(rows: np.ndarray) -> np.ndarray:
    with quiet():
        return np.nanpercentile(rows.astype(np.float64), QUANT, axis=0)


def complement(selection: list[int] | np.ndarray) -> np.ndarray:
    return np.setdiff1d(np.arange(N), selection)


# -- continuous ---------------------------------------------------------------------------------------------


def test_continuous_region_defaults_to_harmonic_mean_with_the_outside(
    opened: TestClient, folder: Path
):
    meta, b = blocks(region(opened))
    assert list(b) == [
        "value_pct",
        "n_valid",
        "curves",
        "curve_index",
        "unc_pct",
        "out_value_pct",
        "out_n_valid",
        "out_unc_pct",
    ]
    assert meta["stat"] == "HarmonicMean" and meta["stat_fallback"] is False
    assert meta["kind"] == "continuous" and meta["classes"] is None and meta["model"] == 1
    assert meta["unc_source"] == "LogStd" and meta["log_base"] == "10"
    assert meta["n_selected"] == len(REGION) and meta["n_stats"] == len(REGION)
    assert meta["stats_subsampled"] is False and meta["n_curves"] == len(REGION)
    assert meta["compare"] is True and meta["n_outside"] == N - len(REGION)
    assert meta["n_outside_stats"] == N - len(REGION) and meta["outside_subsampled"] is False
    assert meta["n_layers"] == L and meta["z"] == [2.5 * i for i in range(L)]
    assert meta["z_source"] == "prior" and meta["quantiles"] == [5.0, 50.0, 95.0]
    assert meta["model_name"] == "Resistivity" and meta["label"] == "M1 HarmonicMean (Resistivity)"
    assert meta["prior_file"] == "prior.h5" and meta["prior_found_by"] == "reference"
    assert meta["seed"] == data_arrays.region_seed("post.h5", 1, np.array(REGION))

    value = stored(folder, "M1/HarmonicMean")
    logstd = stored(folder, "M1/LogStd")
    np.testing.assert_allclose(b["value_pct"], pct(value[REGION]), rtol=1e-6)
    # sounding 5 is NaN everywhere, sounding 7 at layer 2
    expected_valid = np.full(L, len(REGION) - 1)
    expected_valid[2] -= 1
    np.testing.assert_array_equal(b["n_valid"], expected_valid)
    np.testing.assert_array_equal(b["curve_index"], REGION)  # all of them, sorted
    np.testing.assert_array_equal(b["curves"], value[REGION])
    np.testing.assert_allclose(b["unc_pct"], pct(logstd[REGION]), rtol=1e-6)
    outside = complement(REGION)
    np.testing.assert_allclose(b["out_value_pct"], pct(value[outside]), rtol=1e-6)
    np.testing.assert_array_equal(b["out_n_valid"], np.full(L, outside.size))
    np.testing.assert_allclose(b["out_unc_pct"], pct(logstd[outside]), rtol=1e-6)


def test_the_colours_are_the_sections(opened: TestClient):
    """The same rule as the section and the sounding view (`_profile_scale`), so the three views agree."""
    meta, _ = blocks(region(opened))
    section = opened.get(
        "/api/project/explore/section",
        params={"path": "post.h5", "line": 1, "model": 1, "stat": "HarmonicMean"},
    )
    assert section.status_code == 200
    other = json.loads(section.headers["x-array-meta"])
    for key in ("clim", "log", "cmap", "lut", "colour_source", "colour_rule", "clim_defined"):
        assert meta[key] == other[key], key
    assert meta["clim"] == [10.0, 1000.0] and meta["log"] is True  # the PRIOR's clim


def test_a_chosen_statistic_and_the_percentile_maths(opened: TestClient, folder: Path):
    meta, b = blocks(region(opened, stat="Median", soundings=list(range(N))))
    assert meta["stat"] == "Median" and meta["stat_fallback"] is False
    assert meta["n_outside"] == 0 and meta["n_outside_stats"] == 0
    assert not any(name.startswith("out_") for name in b)  # the whole file: nothing outside
    value = stored(folder, "M1/Median")
    np.testing.assert_allclose(b["value_pct"], pct(value), rtol=1e-6)
    np.testing.assert_array_equal(b["n_valid"], np.full(L, N))


def test_one_sounding_has_no_spread(opened: TestClient, folder: Path):
    """§8 (1): a region of one sounding gives that sounding's stored statistic in all three percentiles."""
    meta, b = blocks(region(opened, stat="Median", soundings=[12]))
    value = stored(folder, "M1/Median")[12]
    np.testing.assert_array_equal(b["value_pct"], np.stack([value] * 3))
    assert meta["n_curves"] == 1 and b["curve_index"].tolist() == [12]


@pytest.mark.parametrize(
    ("file", "asked", "used"),
    [
        ("nohm.h5", None, "Median"),
        ("nohm.h5", "HarmonicMean", "Median"),
        ("onlymean.h5", None, "Mean"),
        ("onlymean.h5", "LogMean", "Mean"),
        ("nohm.h5", "LogMean", "LogMean"),
    ],
)
def test_a_missing_statistic_falls_back(
    opened: TestClient, folder: Path, file: str, asked: str | None, used: str
):
    body = {"stat": asked} if asked else {}
    meta, b = blocks(region(opened, path=file, **body))
    assert meta["stat"] == used and meta["stat_fallback"] is (used != (asked or "HarmonicMean"))
    assert meta["label"].startswith(f"M1 {used}")
    np.testing.assert_allclose(b["value_pct"], pct(stored(folder, f"M1/{used}", file)[REGION]))


def test_the_uncertainty_is_std_without_logstd_and_absent_without_both(
    opened: TestClient, folder: Path
):
    meta, b = blocks(region(opened, path="stdonly.h5"))
    assert meta["unc_source"] == "Std" and meta["log_base"] is None
    np.testing.assert_allclose(
        b["unc_pct"], pct(stored(folder, "M1/Std", "stdonly.h5")[REGION]), rtol=1e-6
    )
    meta, b = blocks(region(opened, path="nounc.h5"))
    assert meta["unc_source"] is None and meta["log_base"] is None
    assert "unc_pct" not in b and "out_unc_pct" not in b and "value_pct" in b


def test_without_the_prior_there_are_no_depths_and_the_data_range(opened: TestClient):
    meta, b = blocks(region(opened, path="noprior.h5"))
    assert meta["z"] is None and meta["z_source"] == "none" and meta["model_name"] is None
    assert meta["prior_file"] is None and meta["label"] == "M1 HarmonicMean"
    assert meta["colour_rule"] == "data_range" and b["value_pct"].shape == (3, L)


def test_compare_off_leaves_the_outside_out(opened: TestClient):
    meta, b = blocks(region(opened, compare=False))
    assert meta["compare"] is False and meta["n_outside"] == 0 and meta["n_outside_stats"] == 0
    assert list(b) == ["value_pct", "n_valid", "curves", "curve_index", "unc_pct"]


def test_curves_are_a_seeded_subsample_of_at_most_200(
    opened: TestClient, folder: Path, monkeypatch: pytest.MonkeyPatch
):
    monkeypatch.setattr(post_region, "REGION_CURVES", 4)
    selection = list(range(0, N, 2))
    first = region(opened, soundings=selection)
    meta, b = blocks(first)
    index = b["curve_index"].astype(int)
    assert meta["n_curves"] == 4 and b["curves"].shape == (4, L)
    expected = data_arrays.region_subsample(np, meta["seed"], np.array(selection), 4)
    np.testing.assert_array_equal(index, expected)
    assert set(index) <= set(selection) and list(index) == sorted(index)
    np.testing.assert_array_equal(b["curves"], stored(folder, "M1/HarmonicMean")[index])
    # the percentiles are over all selected soundings, not the curves
    assert meta["n_stats"] == len(selection)
    # any order and duplicates: the same request, the same bytes
    again = region(opened, soundings=selection[::-1] + selection[:3])
    assert (
        again.content == first.content
        and again.headers["x-array-meta"] == first.headers["x-array-meta"]
    )
    # a given seed is used and returned
    meta, b = blocks(region(opened, soundings=selection, seed=12345))
    assert meta["seed"] == 12345
    np.testing.assert_array_equal(
        b["curve_index"], data_arrays.region_subsample(np, 12345, np.array(selection), 4)
    )


def test_above_the_budget_inside_and_outside_take_seeded_subsamples(
    opened: TestClient, folder: Path, monkeypatch: pytest.MonkeyPatch
):
    monkeypatch.setattr(data_arrays, "REGION_STATS_ELEMENTS", 7 * L)  # 7 soundings of M1
    selection = list(range(30))
    meta, b = blocks(region(opened, soundings=selection, seed=99))
    assert meta["n_selected"] == 30 and meta["n_stats"] == 7 and meta["stats_subsampled"] is True
    assert meta["n_outside"] == N - 30 and meta["n_outside_stats"] == 7
    assert meta["outside_subsampled"] is True
    inside = data_arrays.region_subsample(np, 99, np.array(selection), 7)
    # the documented formula of the outside subsample
    others = complement(selection)
    outside = others[np.sort(np.random.default_rng([99, 1]).choice(others.size, 7, replace=False))]
    np.testing.assert_array_equal(
        post_region.outside_subsample(np, 99, np.array(selection), N, 7), outside
    )
    value = stored(folder, "M1/HarmonicMean")
    np.testing.assert_allclose(b["value_pct"], pct(value[inside]), rtol=1e-6)
    np.testing.assert_allclose(b["out_value_pct"], pct(value[outside]), rtol=1e-6)
    assert set(b["curve_index"].astype(int)) <= set(inside)


def test_outside_subsample_matches_the_complement_formula():
    rng = np.random.default_rng(3)
    for n in (1, 2, 50, 1000):
        for size in {1, n // 3, n - 1, n}:
            if size < 1:
                continue
            unique = np.sort(rng.choice(n, size=size, replace=False))
            others = np.setdiff1d(np.arange(n), unique)
            for count in {0, 1, others.size // 2, others.size, others.size + 5}:
                got = post_region.outside_subsample(np, 11, unique, n, count)
                if count <= 0 or others.size == 0:
                    assert got.size == 0
                elif count >= others.size:
                    np.testing.assert_array_equal(got, others)
                else:
                    pick = np.random.default_rng([11, 1]).choice(others.size, count, replace=False)
                    np.testing.assert_array_equal(got, others[np.sort(pick)])


def test_percentiles_equal_numpy_nanpercentile():
    rng = np.random.default_rng(5)
    values = rng.normal(size=(37, 6)).astype("f4")
    values[rng.random(values.shape) < 0.2] = np.nan
    values[:, 4] = np.nan  # a column without any value
    values[1:, 5] = np.nan  # a column of one value
    got, counts = post_region._percentiles(np, values)
    with quiet():
        expected = np.nanpercentile(values.astype(np.float64), QUANT, axis=0)
    np.testing.assert_allclose(got, expected, rtol=1e-6, equal_nan=True)
    np.testing.assert_array_equal(counts, np.isfinite(values).sum(axis=0))


# -- discrete -----------------------------------------------------------------------------------------------


def test_discrete_region_mean_of_p_mode_and_entropy(opened: TestClient, folder: Path):
    meta, b = blocks(
        region(opened, model=2, stat="Median")
    )  # `stat` is ignored for a discrete model
    assert list(b) == [
        "p_mean",
        "region_mode",
        "n_valid",
        "unc_pct",
        "out_p_mean",
        "out_mode",
        "out_n_valid",
        "out_unc_pct",
    ]
    assert meta["kind"] == "categorical" and meta["stat"] == "P" and meta["stat_fallback"] is False
    assert meta["unc_source"] == "Entropy" and meta["log_base"] is None and meta["n_curves"] == 0
    assert [c["id"] for c in meta["classes"]] == [1, 2, 3]
    assert [c["name"] for c in meta["classes"]] == ["Sand", "Clay", "Till"]
    assert meta["n_layers"] == L2 and meta["label"] == "M2 P (Lithology)"
    p = stored(folder, "M2/P")
    entropy = stored(folder, "M2/Entropy")
    with quiet():
        mean = np.nanmean(p[REGION].astype(np.float64), axis=0)
        out_mean = np.nanmean(p[complement(REGION)].astype(np.float64), axis=0)
    np.testing.assert_allclose(b["p_mean"], mean, rtol=1e-6)
    np.testing.assert_allclose(b["out_p_mean"], out_mean, rtol=1e-6)
    ids = np.array([1, 2, 3])
    np.testing.assert_array_equal(b["region_mode"], ids[np.argmax(mean, axis=0)])
    np.testing.assert_array_equal(b["out_mode"], ids[np.argmax(out_mean, axis=0)])
    np.testing.assert_array_equal(b["n_valid"], np.full(L2, len(REGION) - 1))  # sounding 5: NaN P
    np.testing.assert_allclose(b["unc_pct"], pct(entropy[REGION]), rtol=1e-6)
    np.testing.assert_allclose(b["out_unc_pct"], pct(entropy[complement(REGION)]), rtol=1e-6)


def test_discrete_ties_take_the_first_class_and_one_sounding_is_its_p(
    opened: TestClient, folder: Path
):
    _, b = blocks(region(opened, model=2, soundings=[4], compare=False))
    p = stored(folder, "M2/P")[4]
    np.testing.assert_array_equal(b["p_mean"], p)  # §8 (1): one sounding's P
    assert b["region_mode"][1] == 1  # all three classes tie at layer 1: the first
    _, b = blocks(region(opened, model=2, soundings=[NAN_SOUNDING], compare=False))
    assert np.isnan(b["p_mean"]).all() and np.isnan(b["region_mode"]).all()
    assert b["n_valid"].tolist() == [0] * L2


def test_discrete_subsample_uses_classes_times_layers(
    opened: TestClient, folder: Path, monkeypatch: pytest.MonkeyPatch
):
    monkeypatch.setattr(data_arrays, "REGION_STATS_ELEMENTS", 5 * C * L2)  # 5 soundings of P
    selection = list(range(N))
    meta, b = blocks(region(opened, model=2, soundings=selection, seed=4))
    assert meta["n_stats"] == 5 and meta["stats_subsampled"] is True and meta["n_outside"] == 0
    inside = data_arrays.region_subsample(np, 4, np.arange(N), 5)
    with quiet():
        mean = np.nanmean(stored(folder, "M2/P")[inside].astype(np.float64), axis=0)
    np.testing.assert_allclose(b["p_mean"], mean, rtol=1e-6)


def test_p_is_read_in_bounded_slabs_never_whole(
    opened: TestClient, folder: Path, monkeypatch: pytest.MonkeyPatch
):
    """Rows are read in sorted chunks of at most `READ_SLICE_ELEMENTS` values: never the whole `P` array."""
    monkeypatch.setattr(data_arrays, "READ_SLICE_ELEMENTS", 4 * C * L2)
    monkeypatch.setattr(data_arrays, "SLAB_PAUSE", 0.0)
    reads: list[tuple[str, int]] = []
    real = h5py.Dataset.__getitem__

    def recording(self: h5py.Dataset, args: object, new_dtype: object = None) -> object:
        out = real(self, args, new_dtype=new_dtype)
        reads.append((self.name, int(np.shape(out)[0]) if np.ndim(out) else 1))
        return out

    monkeypatch.setattr(h5py.Dataset, "__getitem__", recording)
    selection = [1, 2, 3, 20, 21, 40, 41, 42, 43, 44, 45, 46]
    _, b = blocks(region(opened, model=2, soundings=selection))
    p_reads = [rows for name, rows in reads if name == "/M2/P"]
    assert p_reads and max(p_reads) <= 4 and sum(p_reads) < 2 * N
    with quiet():
        mean = np.nanmean(stored(folder, "M2/P")[selection].astype(np.float64), axis=0)
    np.testing.assert_allclose(b["p_mean"], mean, rtol=1e-6)


def test_discrete_without_entropy_has_no_uncertainty(opened: TestClient):
    meta, b = blocks(region(opened, path="noentropy.h5", model=2))
    assert meta["unc_source"] is None and "unc_pct" not in b and "p_mean" in b


# -- errors -------------------------------------------------------------------------------------------------


@pytest.mark.parametrize(
    "body",
    [
        {"soundings": []},
        {"soundings": [N]},  # not in the file
        {"soundings": [-1]},
        {"soundings": [1.5]},
        {"soundings": "1,2"},
        {"stat": "Std"},
        {"stat": "P"},
        {"stat": "median"},
        {"model": 0},
        {"model": 100},
        {"model": "1"},
        {"compare": "yes"},
        {"compare": 1},
        {"seed": -1},
        {"seed": 2**53},
        {"seed": 1.0},
        {"line": 3},  # no "line" region source
        {"extra": True},
        {"path": ""},
    ],
)
def test_malformed_requests_are_a_constant_422(opened: TestClient, body: dict):
    response = region(opened, **body)
    assert response.status_code == 422 and response.json() == INVALID


def test_a_missing_body_field_is_422(opened: TestClient):
    response = opened.post(URL, json={"path": "post.h5", "soundings": [1]})
    assert response.status_code == 422 and response.json() == INVALID


@pytest.mark.parametrize(
    ("body", "status", "detail"),
    [
        (
            {"path": "nostats.h5"},
            409,
            NO_STATS,
        ),  # no M1 statistics (integrate_posterior_stats not run)
        ({"model": 9}, 409, NO_STATS),  # no such model
        ({"path": "nop.h5", "model": 2}, 409, NO_STATS),  # a discrete model without P
        ({"path": "data.h5"}, 409, CONSTANT_409),  # not a posterior
        ({"path": "notes.h5"}, 415, {"detail": "not an HDF5 file"}),
        ({"path": "missing.h5"}, 404, {"detail": "not found"}),
        ({"path": "../outside.h5"}, 400, {"detail": "invalid path"}),
    ],
)
def test_absent_things_are_constant_errors(
    opened: TestClient, body: dict, status: int, detail: dict
):
    response = region(opened, **body)
    assert response.status_code == status and response.json() == detail


def test_no_project_is_404(make_app: MakeApp, make_client: MakeClient):
    client = make_client(make_app())
    response = client.post(URL, json={"path": "post.h5", "model": 1, "soundings": [1]})
    assert response.status_code == 404


def test_requests_leave_the_project_byte_identical(opened: TestClient, folder: Path):
    before = {p: p.read_bytes() for p in folder.iterdir() if p.is_file()}
    blocks(region(opened))
    blocks(region(opened, model=2))
    assert {p: p.read_bytes() for p in folder.iterdir() if p.is_file()} == before


def test_the_contract_lists_the_route_and_its_meta(make_app: MakeApp):
    schema = make_app().openapi()
    route = schema["paths"][URL]["post"]
    ref = route["requestBody"]["content"]["application/json"]["schema"]["$ref"]
    assert ref == "#/components/schemas/ExploreRegionRequest"
    assert "application/octet-stream" in route["responses"]["200"]["content"]
    meta = schema["components"]["schemas"]["ExploreRegionMeta"]
    for key in ("stat", "stat_fallback", "unc_source", "n_outside_stats", "seed", "blocks"):
        assert key in meta["properties"]
    request = schema["components"]["schemas"]["ExploreRegionRequest"]["properties"]
    assert set(request) == {"path", "model", "stat", "soundings", "compare", "seed"}
