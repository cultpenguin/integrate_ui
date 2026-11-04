"""HTTP tests for the data browser's region routes `POST /api/project/data/region` and `.../region/posterior`:
all the data responses of the soundings selected on the map (lasso or box).

The synthetic DATA, PRIOR, POST and merged-posterior files are those of `test_data_api` (built with h5py in
`tmp_path`). Percentiles are checked against `np.nanpercentile`, the posterior medians against the predicted data
of the sounding route. The real-example test is skipped when the sibling `integrate_module` checkout is missing.
"""

import json
import math
import time
from pathlib import Path

import h5py
import httpx
import numpy as np
import pytest
import test_data_api
from fastapi.testclient import TestClient
from integrate_ui.adapter import data_arrays
from test_data_api import (  # noqa: F401 - the autouse recorder fixture must be visible here
    CONSTANT_409,
    G,
    N,
    blocks,
    d_obs_of,
    get,
    i_use_of,
    make_data,
    make_merged,
    no_secret_in_any_response,
)

# the synthetic project of `test_data_api` (DATA, PRIOR, narrow PRIOR, POST), opened
folder = test_data_api.folder
opened = test_data_api.opened

INVALID = {"detail": "invalid request"}
QUANT = [5, 50, 95]
OBS = np.array([d_obs_of(i) for i in range(N)])
REGION = [3, 4, 5, 6, 17, 18, 30, 31, 32, 39]


def region(client: TestClient, **body: object) -> httpx.Response:
    return client.post("/api/project/data/region", json={"path": "data.h5", "data": 1, **body})


def posterior(client: TestClient, **body: object) -> httpx.Response:
    return client.post(
        "/api/project/data/region/posterior", json={"path": "post.h5", "data": 1, **body}
    )


def pct(values: np.ndarray) -> np.ndarray:
    return np.nanpercentile(np.asarray(values, dtype=np.float64), QUANT, axis=0)


def median_of_sounding(client: TestClient, path: str, index: int, nr: int) -> np.ndarray:
    """The median over the predicted data the sounding route returns for one sounding."""
    _, b = blocks(get(client, "sounding", path=path, data=1, index=index, nr=nr))
    return np.median(b["d_pred"].astype(np.float64), axis=0)


# -- observed data -----------------------------------------------------------------------------------------


def test_region_of_a_data_file(opened: TestClient):
    meta, b = blocks(region(opened, indices=REGION))
    assert list(b) == ["curves", "curve_index", "obs_pct", "n_valid", "std_pct"]
    assert meta["n_selected"] == len(REGION) and meta["n_curves"] == len(REGION)
    assert meta["n_gates"] == G and meta["gates"] is None and meta["data"] == 1
    assert meta["unit"] == "V/Am^4" and meta["noise_source"] == "d_std"
    assert meta["label"] == f"{len(REGION)} soundings, D1 dB/dt (V/Am^4)"
    assert meta["prior_source"] == "none" and meta["quantiles"] == [5.0, 50.0, 95.0]
    rows = OBS[REGION]
    np.testing.assert_allclose(b["obs_pct"], pct(rows), rtol=1e-5)
    np.testing.assert_allclose(b["std_pct"], pct(0.05 * rows), rtol=1e-5)
    np.testing.assert_array_equal(b["n_valid"], np.full(G, len(REGION)))
    np.testing.assert_array_equal(b["curve_index"], REGION)  # all of them, sorted by index
    np.testing.assert_allclose(b["curves"], rows.astype("<f4"))
    # log: positive over >= 2 decades (the data map's rule on the 1st-99th percentile)
    low, high = np.percentile(rows, [1, 99])
    assert meta["log"] is bool(low > 0 and high / low >= 100) and meta["log"]


def test_the_same_selection_draws_the_same_curves(opened: TestClient):
    selection = list(range(0, N, 2))
    first = region(opened, indices=selection, n_curves=5)
    meta, b = blocks(first)
    assert meta["n_curves"] == 5 and b["curves"].shape == (5, G)
    index = b["curve_index"].astype(int)
    assert set(index) <= set(selection) and list(index) == sorted(set(index))
    np.testing.assert_allclose(b["curves"], OBS[index].astype("<f4"))
    # the percentiles are over ALL selected soundings, not the curves
    np.testing.assert_allclose(b["obs_pct"], pct(OBS[selection]), rtol=1e-5)
    # any order and duplicates: the same request
    shuffled = selection[::-1] + selection[:4]
    again = region(opened, indices=shuffled, n_curves=5)
    assert again.content == first.content
    assert json.loads(again.headers["x-array-meta"])["seed"] == meta["seed"]
    assert meta["seed"] == data_arrays.region_seed("data.h5", 1, np.array(selection))
    # another selection or data type: another seed
    other = blocks(region(opened, indices=selection[1:], n_curves=5))[0]["seed"]
    assert other != meta["seed"]
    assert blocks(region(opened, indices=selection, data=2))[0]["seed"] != meta["seed"]


def test_curve_caps(opened: TestClient, monkeypatch: pytest.MonkeyPatch):
    meta, b = blocks(region(opened, indices=REGION, n_curves=0))
    assert meta["n_curves"] == 0 and b["curves"].shape == (0, G) and b["curve_index"].shape == (0,)
    assert b["obs_pct"].shape == (3, G)
    meta, _ = blocks(region(opened, indices=REGION, n_curves=2000))
    assert meta["n_curves"] == len(REGION)
    monkeypatch.setattr(data_arrays, "MAX_SOUNDING_ELEMENTS", 3 * G)  # the body size cap
    meta, b = blocks(region(opened, indices=REGION))
    assert meta["n_curves"] == 3 and b["curves"].shape == (3, G)


def test_short_reads_give_the_same_rows(opened: TestClient, monkeypatch: pytest.MonkeyPatch):
    """Gaps read and dropped, and slices cut short: the rows do not change."""
    selection = [0, 1, 2, 9, 10, 25, 27, 38]
    expected = region(opened, indices=selection).content
    monkeypatch.setattr(data_arrays, "READ_GAP_ELEMENTS", 1)
    monkeypatch.setattr(data_arrays, "READ_SLICE_ELEMENTS", 2 * G)
    assert region(opened, indices=selection).content == expected
    monkeypatch.setattr(data_arrays, "READ_GAP_ELEMENTS", 10**6)
    monkeypatch.setattr(data_arrays, "READ_SLICE_ELEMENTS", 10**6)
    assert region(opened, indices=selection).content == expected


def test_nan_data_numbers_are_counted(opened: TestClient, folder: Path):
    make_data(folder / "data.h5", nan_gate=True)
    _, b = blocks(region(opened, indices=REGION))
    assert b["n_valid"][2] == 0 and np.isnan(b["obs_pct"][:, 2]).all()
    assert (b["n_valid"][[0, 1, 3]] == len(REGION)).all()
    assert np.isfinite(b["obs_pct"][:, [0, 1, 3]]).all()


def test_noise_from_cd_and_no_noise(opened: TestClient, folder: Path):
    make_data(folder / "data.h5", cd=True)
    meta, b = blocks(region(opened, indices=REGION))
    assert meta["noise_source"] == "Cd"
    np.testing.assert_allclose(b["std_pct"], pct(0.1 * OBS[REGION]), rtol=1e-5)
    with h5py.File(folder / "data.h5", "a") as f:
        f["D3/d_obs"] = np.arange(N * 2, dtype=float).reshape(N, 2)
    meta, b = blocks(region(opened, indices=REGION, data=3))
    assert meta["noise_source"] == "none" and "std_pct" not in b
    assert meta["unit"] is None and meta["label"] == f"{len(REGION)} soundings, D3 D3"
    assert not meta["log"]  # starts at 0: not positive


def test_the_prior_band_is_the_prior_routes(opened: TestClient):
    meta, b = blocks(region(opened, indices=REGION, prior="prior.h5"))
    assert meta["prior_source"] == "first_rows" and meta["id_prior"] == 1
    prior = get(opened, "prior", path="data.h5", prior="prior.h5", data=1, nr=0)
    prior_meta = json.loads(prior.headers["x-array-meta"])
    assert meta["n_prior_quantile_rows"] == prior_meta["n_quantile_rows"]
    expected = np.frombuffer(prior.content, dtype="<f4").reshape(3, G)
    np.testing.assert_array_equal(b["prior_pct"], expected)
    # the PRIOR's data do not fit: no band
    meta, b = blocks(region(opened, indices=REGION, prior="narrow.h5"))
    assert meta["prior_source"] == "none" and "prior_pct" not in b
    # a POST file: its own PRIOR
    meta, b = blocks(region(opened, indices=REGION, path="post.h5"))
    assert meta["prior_source"] == "first_rows"
    np.testing.assert_array_equal(b["prior_pct"], expected)


def test_a_merged_posterior_has_no_single_prior_band(opened: TestClient, folder: Path):
    make_merged(folder)
    meta, b = blocks(region(opened, indices=REGION, path="merged.h5"))
    assert meta["prior_source"] == "merged" and "prior_pct" not in b
    np.testing.assert_allclose(b["obs_pct"], pct(OBS[REGION]), rtol=1e-5)


@pytest.mark.parametrize("bad", [[N], [0, N], [10**6]])
def test_an_index_outside_the_file_is_422(opened: TestClient, bad: list[int]):
    for call in (region, posterior):
        response = call(opened, indices=bad)
        assert response.status_code == 422 and response.json() == INVALID


@pytest.mark.parametrize(
    "body",
    [
        {"indices": []},
        {"indices": [-1]},
        {"indices": [1.5]},
        {"indices": ["3"]},
        {"indices": [True]},
        {"indices": "3"},
        {"indices": [0], "n_curves": 2001},
        {"indices": [0], "n_curves": -1},
        {"indices": [0], "data": 0},
        {"indices": [0], "data": 100},
        {"indices": [0], "prior": ""},
        {"indices": [0], "extra": 1},
        {"data": 1},
    ],
)
def test_invalid_region_requests_are_422(opened: TestClient, body: dict):
    response = region(opened, **body)
    assert response.status_code == 422 and response.json() == INVALID


def test_more_than_the_cap_is_422(opened: TestClient):
    too_many = [0] * (data_arrays.MAX_REGION_SOUNDINGS + 1)
    assert region(opened, indices=too_many).status_code == 422


def test_what_is_not_in_the_file_is_409(opened: TestClient, folder: Path):
    assert region(opened, indices=[0], data=9).json() == CONSTANT_409
    assert region(opened, indices=[0], path="prior.h5").json() == CONSTANT_409
    assert region(opened, indices=[0], path="post.h5", prior="prior.h5").json() == CONSTANT_409
    assert region(opened, indices=[0], path="../data.h5").status_code == 400


# -- posterior predicted data ------------------------------------------------------------------------------


def test_posterior_medians_are_the_sounding_routes(opened: TestClient):
    meta, b = blocks(posterior(opened, indices=REGION, nr=5))
    assert list(b) == ["post_pct", "post_index"]
    assert meta["n_selected"] == len(REGION) and meta["n_sampled"] == len(REGION)
    assert meta["n_post_soundings"] == len(REGION) and meta["nr"] == 5 and meta["n_bins"] is None
    np.testing.assert_array_equal(b["post_index"], REGION)
    medians = np.array([median_of_sounding(opened, "post.h5", i, 5) for i in REGION])
    np.testing.assert_allclose(b["post_pct"], pct(medians), rtol=1e-6)
    # the median itself, from the synthetic prior: PRIOR/D1[i_use[i, :5]] = 1e-7 * (1 + row)
    expected = np.array([1e-7 * (1 + np.median(i_use_of(i)[:5])) for i in REGION])
    np.testing.assert_allclose(medians[:, 0], expected, rtol=1e-6)


def test_one_sounding_gives_its_own_median(opened: TestClient):
    _, b = blocks(posterior(opened, indices=[7], nr=4))
    median = median_of_sounding(opened, "post.h5", 7, 4).astype("<f4")
    for row in b["post_pct"]:
        np.testing.assert_array_equal(row, median)


def test_the_posterior_subsample_is_seeded_and_capped(opened: TestClient):
    selection = list(range(N))
    first = posterior(opened, indices=selection, max_soundings=6)
    meta, b = blocks(first)
    assert meta["n_sampled"] == 6 and meta["n_post_soundings"] == 6
    index = b["post_index"].astype(int)
    assert list(index) == sorted(set(index)) and set(index) <= set(selection)
    assert posterior(opened, indices=selection[::-1], max_soundings=6).content == first.content
    # the seed of the region route; n_curves plays no part
    assert meta["seed"] == blocks(region(opened, indices=selection, path="post.h5"))[0]["seed"]
    assert (
        posterior(opened, indices=selection, max_soundings=6, n_curves=0).content == first.content
    )
    medians = np.array([median_of_sounding(opened, "post.h5", i, 100) for i in index])
    np.testing.assert_allclose(b["post_pct"], pct(medians), rtol=1e-6)


@pytest.mark.parametrize(
    "body", [{"max_soundings": 0}, {"max_soundings": 501}, {"nr": 0}, {"nr": 501}]
)
def test_invalid_posterior_requests_are_422(opened: TestClient, body: dict):
    response = posterior(opened, indices=[0], **body)
    assert response.status_code == 422 and response.json() == INVALID


def test_the_posterior_route_needs_a_posterior(opened: TestClient):
    assert posterior(opened, indices=[0], path="data.h5").json() == CONSTANT_409
    assert posterior(opened, indices=[0], path="data.h5", prior="prior.h5").json() == CONSTANT_409
    assert posterior(opened, indices=[0], prior="prior.h5").json() == CONSTANT_409


def test_a_merged_posterior_reads_each_sounding_through_its_interval(
    opened: TestClient, folder: Path
):
    make_merged(folder)
    meta, b = blocks(posterior(opened, path="merged.h5", indices=REGION, nr=5))
    assert meta["n_bins"] == 2 and meta["n_post_soundings"] == len(REGION)
    medians = np.array([median_of_sounding(opened, "merged.h5", i, 5) for i in REGION])
    # interval k's prior data are (k + 1) * 1000 + row: both intervals are in the band
    assert set((medians[:, 0] // 1000).astype(int)) == {1, 2}
    np.testing.assert_allclose(b["post_pct"], pct(medians), rtol=1e-6)


def test_a_missing_interval_leaves_its_soundings_out(opened: TestClient, folder: Path):
    make_merged(folder, missing="prior_h1.h5")
    meta, b = blocks(posterior(opened, path="merged.h5", indices=REGION, nr=5))
    first_interval = [i for i in REGION if i < N // 2]
    assert meta["n_sampled"] == len(REGION) and meta["n_post_soundings"] == len(first_interval)
    np.testing.assert_array_equal(b["post_index"], first_interval)
    medians = np.array([median_of_sounding(opened, "merged.h5", i, 5) for i in first_interval])
    np.testing.assert_allclose(b["post_pct"], pct(medians), rtol=1e-6)
    # no interval at all: a 200 with NaN percentiles
    meta, b = blocks(posterior(opened, path="merged.h5", indices=[25, 30], nr=5))
    assert meta["n_post_soundings"] == 0 and b["post_index"].shape == (0,)
    assert np.isnan(b["post_pct"]).all() and b["post_pct"].shape == (3, G)


def test_nothing_is_written(opened: TestClient, folder: Path):
    before = {p.name: p.read_bytes() for p in folder.iterdir() if p.suffix == ".h5"}
    blocks(region(opened, indices=REGION, prior="prior.h5"))
    blocks(region(opened, indices=REGION, path="post.h5"))
    blocks(posterior(opened, indices=REGION))
    assert {p.name: p.read_bytes() for p in folder.iterdir() if p.suffix == ".h5"} == before


# -- the real example (read-only, through the adapter: the library's folder is not a project) ---------------

RAW = Path(__file__).resolve().parents[3] / "integrate_module/examples/gallery/85_rawmaterial"
RAW_POST = RAW / "DAUGAARD_POST_XLS_EM_BH_N10001_iN2.h5"


@pytest.mark.skipif(not RAW_POST.is_file(), reason="the 85_rawmaterial example is not found")
@pytest.mark.slow
def test_example_region_timings():
    def find(name: str) -> Path | None:
        path = RAW / name
        return path if path.is_file() else None

    with h5py.File(RAW_POST) as f:
        x, y = f["UTMX"][:, 0], f["UTMY"][:, 0]
    disc = np.sort(np.argsort(np.hypot(x - np.median(x), y - np.median(y)))[:2000])
    timings = {}
    for name, call in [
        (
            "region",
            lambda: data_arrays.data_region(
                RAW_POST, find, data_id=1, indices=disc, sample_key="k"
            ),
        ),
        (
            "posterior",
            lambda: data_arrays.data_region_posterior(
                RAW_POST, find, data_id=1, indices=disc, sample_key="k"
            ),
        ),
    ]:
        call()  # warm (file structure caches)
        start = time.perf_counter()
        result = call()
        timings[name] = time.perf_counter() - start
        assert math.prod(result.meta.blocks[0].shape) > 0  # type: ignore[union-attr]
    print("region timings (s):", {k: round(v, 3) for k, v in timings.items()})
    assert timings["region"] < 1.0 and timings["posterior"] < 1.0
