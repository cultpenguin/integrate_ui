"""HTTP tests for the data browser's region routes `POST /api/project/data/region` and `.../region/posterior`:
all the data responses of the soundings selected on the map (lasso or box).

The synthetic DATA, PRIOR, POST and merged-posterior files are those of `test_data_api` (built with h5py in
`tmp_path`). Percentiles are checked against `np.nanpercentile`, the posterior medians against the predicted data
of the sounding route. The real-example test is skipped when the sibling `integrate_module` checkout is missing.
"""

import json
import math
import threading
import time
from collections.abc import Callable, Sequence
from pathlib import Path

import h5py
import httpx
import numpy as np
import pytest
import test_data_api
from fastapi.exceptions import RequestValidationError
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
    assert list(b) == ["curves", "curve_index", "obs_pct", "n_valid", "std_pct", "noise_band"]
    assert meta["n_selected"] == len(REGION) and meta["n_curves"] == len(REGION)
    assert meta["n_stats"] == len(REGION) and meta["stats_subsampled"] is False
    assert meta["n_gates"] == G and meta["gates"] is None and meta["data"] == 1
    assert meta["unit"] == "V/Am^4" and meta["noise_source"] == "d_std"
    assert meta["label"] == f"{len(REGION)} soundings, D1 dB/dt (V/Am^4)"
    assert meta["prior_source"] == "none" and meta["quantiles"] == [5.0, 50.0, 95.0]
    rows = OBS[REGION]
    np.testing.assert_allclose(b["obs_pct"], pct(rows), rtol=1e-5)
    np.testing.assert_allclose(b["std_pct"], pct(0.05 * rows), rtol=1e-5)
    # the noise band: median observed data -/+ two median standard deviations, from the blocks themselves
    middle, spread = b["obs_pct"][1].astype(float), 2 * b["std_pct"][1].astype(float)
    np.testing.assert_allclose(b["noise_band"], [middle - spread, middle + spread], rtol=1e-6)
    np.testing.assert_allclose(
        b["noise_band"], [pct(rows)[1] * 0.9, pct(rows)[1] * 1.1], rtol=1e-5
    )  # d_std = 0.05 d_obs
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


def test_above_the_budget_the_statistics_take_a_seeded_subsample(
    opened: TestClient, monkeypatch: pytest.MonkeyPatch
):
    selection = list(range(N))
    monkeypatch.setattr(data_arrays, "REGION_STATS_ELEMENTS", 7 * G)
    first = region(opened, indices=selection)
    meta, b = blocks(first)
    assert meta["n_selected"] == N and meta["n_stats"] == 7 and meta["stats_subsampled"] is True
    # the curves are drawn from the statistics' soundings: with n_curves above, they are all of them
    used = b["curve_index"].astype(int)
    expected = data_arrays.region_subsample(np, meta["seed"], np.arange(N), 7)
    np.testing.assert_array_equal(used, expected)
    np.testing.assert_allclose(b["obs_pct"], pct(OBS[used]), rtol=1e-5)
    np.testing.assert_allclose(b["std_pct"], pct(0.05 * OBS[used]), rtol=1e-5)
    np.testing.assert_array_equal(b["n_valid"], np.full(G, 7))
    # the same request: the same soundings
    assert region(opened, indices=selection[::-1]).content == first.content
    meta, b = blocks(region(opened, indices=selection, n_curves=3))
    assert meta["n_curves"] == 3 and set(b["curve_index"].astype(int)) <= set(used)
    # at the budget: every sounding
    monkeypatch.setattr(data_arrays, "REGION_STATS_ELEMENTS", N * G)
    meta, _ = blocks(region(opened, indices=selection))
    assert meta["n_stats"] == N and meta["stats_subsampled"] is False


def test_a_file_beyond_float32_indices_is_422(opened: TestClient, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setattr(data_arrays, "MAX_FLOAT32_INDEX", N - 1)  # stands in for 2**24
    for call in (region, posterior):
        response = call(opened, indices=[0])
        assert response.status_code == 422 and response.json() == INVALID
    monkeypatch.setattr(data_arrays, "MAX_FLOAT32_INDEX", N)
    assert region(opened, indices=[0]).status_code == 200
    assert data_arrays.MAX_FLOAT32_INDEX == N and 2**24 == 16_777_216


def test_at_most_two_region_reads_at_a_time(monkeypatch: pytest.MonkeyPatch):
    from integrate_ui.api import data as data_api

    assert isinstance(data_api.REGION_SLOTS, threading.BoundedSemaphore)
    slots = threading.BoundedSemaphore(2)
    monkeypatch.setattr(data_api, "REGION_SLOTS", slots)
    lock, running, peak = threading.Lock(), [0], [0]

    class Result:
        body = b""
        meta = data_arrays.RegionPosteriorMeta(
            blocks=[],
            data=1,
            label="",
            n_selected=1,
            n_sampled=1,
            n_post_soundings=0,
            n_gates=1,
            nr=1,
            seed=0,
            quantiles=[],
        )

    def slow() -> Result:
        with lock:
            running[0] += 1
            peak[0] = max(peak[0], running[0])
        time.sleep(0.2)
        with lock:
            running[0] -= 1
        return Result()

    threads = [threading.Thread(target=data_api._region_result, args=(slow,)) for _ in range(5)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(timeout=10)
    assert peak[0] == 2
    # every slot is given back, also after an error
    assert slots.acquire(blocking=False) and slots.acquire(blocking=False)
    slots.release()
    slots.release()

    def failing() -> Result:
        raise data_arrays.RegionOutOfRange("no such sounding")

    with pytest.raises(RequestValidationError):
        data_api._region_result(failing)
    assert slots.acquire(blocking=False) and slots.acquire(blocking=False)


def test_chunked_files_are_read_by_whole_chunk_rows(
    opened: TestClient, folder: Path, monkeypatch: pytest.MonkeyPatch
):
    selection = [0, 1, 2, 9, 10, 25, 27, 38]
    expected = region(opened, indices=selection).content
    with h5py.File(folder / "data.h5", "a") as f:
        for name in ("d_obs", "d_std"):
            values = f[f"D1/{name}"][()]
            del f[f"D1/{name}"]
            f.create_dataset(f"D1/{name}", data=values, chunks=(4, 3), compression="gzip")
    assert region(opened, indices=selection).content == expected
    # one chunk row per read, and slices cut inside a chunk row: the same rows
    monkeypatch.setattr(data_arrays, "READ_SLICE_ELEMENTS", 4 * G)
    assert region(opened, indices=selection).content == expected
    monkeypatch.setattr(data_arrays, "READ_SLICE_ELEMENTS", 2 * G)
    assert region(opened, indices=selection).content == expected


def test_slabs_never_skip_a_chunk_row_and_stay_bounded(
    folder: Path, monkeypatch: pytest.MonkeyPatch
):
    monkeypatch.setattr(
        data_arrays, "READ_SLICE_ELEMENTS", 3 * 10 * 2
    )  # 3 chunk rows of 10 rows x 2
    rows = np.array([0, 3, 15, 22, 31, 47, 48, 49, 95, 96])
    with h5py.File(folder / "chunked.h5", "w") as f:
        ds = f.create_dataset("x", data=np.zeros((100, 2)), chunks=(10, 2))
        pieces = data_arrays._slabs(np, rows, ds)
    np.testing.assert_array_equal(np.concatenate(pieces), rows)
    blocks_of = [sorted(set((p // 10).tolist())) for p in pieces]
    assert blocks_of == [
        [0, 1, 2],
        [3, 4],
        [9],
    ]  # a cap of 3 chunk rows; a skipped chunk row starts a slab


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
    assert meta["noise_source"] == "none" and "std_pct" not in b and "noise_band" not in b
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


# -- posterior predicted curves (`n_post_curves`, `percentiles`) ----------------------------------------------

KW = 300  # stored realizations of the wide POST: more than the 200 the browser asks for


def i_use_wide(i: int) -> np.ndarray:
    return (i * 11 + 3 * np.arange(KW)) % test_data_api.NP


def make_wide(root: Path) -> None:
    """`wide.h5`: the POST of `post.h5` with KW (> 200) accepted realizations per sounding."""
    test_data_api.make_post(root / "wide.h5")
    with h5py.File(root / "wide.h5", "a") as f:
        del f["i_use"]
        f["i_use"] = np.array([i_use_wide(i) for i in range(N)], dtype="i8")


def prior_rows(rows: np.ndarray | list[int]) -> np.ndarray:
    """`PRIOR/D1[rows]` of the synthetic `prior.h5` (1e-7 * (1 + row) in every column), as float32."""
    return (1e-7 * (1 + np.asarray(rows, dtype=np.float64))[:, None] * np.ones(G)).astype("<f4")


def expected_curves(
    chosen: list[int], n: int, i_use: Callable[[int], Sequence[int]]
) -> tuple[np.ndarray, np.ndarray, list[int]]:
    """Rule 3 of the design: `q, r = divmod(n, m)`, the k-th sounding takes its first `q + 1` (k < r) or `q`."""
    q, r = divmod(n, len(chosen))
    rows: list[int] = []
    index: list[int] = []
    counts: list[int] = []
    for k, j in enumerate(chosen):
        first = list(i_use(j)[: q + 1 if k < r else q])
        rows += first
        index += [j] * len(first)
        counts.append(len(first))
    return prior_rows(rows), np.array(index, dtype=np.float32), counts


def test_the_default_body_is_unchanged(opened: TestClient):
    default = posterior(opened, indices=REGION, nr=5)
    explicit = posterior(opened, indices=REGION, nr=5, n_post_curves=0, percentiles=True)
    assert explicit.content == default.content
    meta, b = blocks(default)
    assert list(b) == ["post_pct", "post_index"]
    assert meta["n_post_curves"] == 0 and meta["n_post_curve_soundings"] == 0
    assert meta["per_sounding_min"] == 0 and meta["per_sounding_max"] == 0
    assert meta["percentiles"] is True
    assert json.loads(explicit.headers["x-array-meta"]) == meta


def test_post_curves_follow_divmod(opened: TestClient, folder: Path):
    make_wide(folder)
    # 10 soundings, 23 curves: q, r = 2, 3 -> the first three soundings give 3, the others 2
    meta, b = blocks(posterior(opened, path="wide.h5", indices=REGION, nr=5, n_post_curves=23))
    assert list(b) == ["post_pct", "post_index", "post_curves", "post_curve_index"]
    curves, index, counts = expected_curves(REGION, 23, i_use_wide)
    assert counts == [3, 3, 3] + [2] * 7
    np.testing.assert_array_equal(b["post_curves"], curves)
    np.testing.assert_array_equal(b["post_curve_index"], index)
    assert meta["n_post_curves"] == 23 and meta["n_post_curve_soundings"] == len(REGION)
    assert meta["per_sounding_min"] == 2 and meta["per_sounding_max"] == 3
    # the percentiles are those of the default request
    _, default = blocks(posterior(opened, path="wide.h5", indices=REGION, nr=5))
    np.testing.assert_array_equal(b["post_pct"], default["post_pct"])
    np.testing.assert_array_equal(b["post_index"], default["post_index"])
    # 50 over 10: 5 each; the row order is by sounding, then i_use column
    meta, b = blocks(posterior(opened, path="wide.h5", indices=REGION, n_post_curves=50))
    curves, index, counts = expected_curves(REGION, 50, i_use_wide)
    assert counts == [5] * 10 and meta["per_sounding_min"] == meta["per_sounding_max"] == 5
    np.testing.assert_array_equal(b["post_curves"], curves)
    np.testing.assert_array_equal(b["post_curve_index"], index)


def test_fewer_curves_than_soundings_take_one_each(opened: TestClient, folder: Path):
    make_wide(folder)
    selection = list(range(N))
    meta, b = blocks(posterior(opened, path="wide.h5", indices=selection, n_post_curves=13))
    chosen = data_arrays.region_subsample(np, meta["seed"], np.arange(N), 13)
    np.testing.assert_array_equal(b["post_curve_index"], chosen)
    np.testing.assert_array_equal(b["post_curves"], prior_rows([i_use_wide(j)[0] for j in chosen]))
    assert meta["n_post_curves"] == 13 and meta["n_post_curve_soundings"] == 13
    assert meta["per_sounding_min"] == meta["per_sounding_max"] == 1


def test_a_short_i_use_gives_all_its_columns(opened: TestClient):
    # post.h5 stores K = 8 realizations: 200 over 10 soundings asks 20 each, every sounding gives its 8
    meta, b = blocks(posterior(opened, indices=REGION, n_post_curves=200))
    curves, index, counts = expected_curves(REGION, test_data_api.K * len(REGION), i_use_of)
    assert counts == [test_data_api.K] * len(REGION)
    np.testing.assert_array_equal(b["post_curves"], curves)
    np.testing.assert_array_equal(b["post_curve_index"], index)
    assert meta["n_post_curves"] == test_data_api.K * len(REGION)
    assert meta["per_sounding_min"] == meta["per_sounding_max"] == test_data_api.K


@pytest.mark.parametrize("n", [1, 7, 13, 39, 200])
def test_post_curves_come_from_the_observed_curves_soundings(
    opened: TestClient, folder: Path, n: int
):
    make_wide(folder)
    selection = list(range(1, N))
    _, observed = blocks(region(opened, indices=selection, path="wide.h5", n_curves=n))
    meta, b = blocks(posterior(opened, indices=selection, path="wide.h5", n_post_curves=n))
    np.testing.assert_array_equal(np.unique(b["post_curve_index"]), observed["curve_index"])
    assert meta["n_post_curve_soundings"] == observed["curve_index"].size


def test_the_shared_draw_holds_under_the_statistics_budget(
    opened: TestClient, folder: Path, monkeypatch: pytest.MonkeyPatch
):
    make_wide(folder)
    monkeypatch.setattr(data_arrays, "REGION_STATS_ELEMENTS", 9 * G)  # 9 of the 40 soundings
    selection = list(range(N))
    rmeta, observed = blocks(region(opened, indices=selection, path="wide.h5", n_curves=5))
    assert rmeta["stats_subsampled"] is True
    meta, b = blocks(posterior(opened, indices=selection, path="wide.h5", n_post_curves=5))
    np.testing.assert_array_equal(b["post_curve_index"], observed["curve_index"])
    assert meta["seed"] == rmeta["seed"]


def test_the_curve_sample_is_deterministic(opened: TestClient, folder: Path):
    make_wide(folder)
    selection = list(range(0, N, 3))

    def call(indices: list[int]) -> httpx.Response:
        return posterior(
            opened, path="wide.h5", indices=indices, n_post_curves=9, percentiles=False
        )

    first = call(selection)
    again = call(selection[::-1] + selection[:2])
    assert again.content == first.content
    assert again.headers["x-array-meta"] == first.headers["x-array-meta"]
    seed = json.loads(first.headers["x-array-meta"])["seed"]
    assert json.loads(call(selection[1:]).headers["x-array-meta"])["seed"] != seed


@pytest.mark.parametrize(("path", "index"), [("wide.h5", 7), ("post.h5", 7), ("merged.h5", 25)])
def test_one_sounding_is_the_sounding_route(
    opened: TestClient, folder: Path, path: str, index: int
):
    make_wide(folder)
    make_merged(folder)
    meta, b = blocks(posterior(opened, path=path, indices=[index], n_post_curves=200))
    _, s = blocks(get(opened, "sounding", path=path, data=1, index=index, nr=200))
    np.testing.assert_array_equal(b["post_curves"], s["d_pred"])
    np.testing.assert_array_equal(b["post_curve_index"], np.full(len(s["d_pred"]), index))
    assert meta["n_post_curves"] == len(s["d_pred"]) and meta["n_post_curve_soundings"] == 1
    if path == "wide.h5":
        assert b["post_curves"].shape == (200, G)
        np.testing.assert_array_equal(b["post_curves"], prior_rows(i_use_wide(index)[:200]))


def test_percentiles_false_skips_the_medians(opened: TestClient, folder: Path):
    make_wide(folder)

    def call(**body: object) -> httpx.Response:
        return posterior(opened, path="wide.h5", indices=REGION, n_post_curves=23, **body)

    meta, b = blocks(call(percentiles=False))
    assert list(b) == ["post_curves", "post_curve_index"]
    assert meta["percentiles"] is False and meta["n_sampled"] == 0 and meta["n_post_soundings"] == 0
    _, both = blocks(call())
    np.testing.assert_array_equal(b["post_curves"], both["post_curves"])
    np.testing.assert_array_equal(b["post_curve_index"], both["post_curve_index"])
    # max_soundings plays no part (nr only echoes in the meta)
    assert call(percentiles=False, max_soundings=1).content == call(percentiles=False).content


def test_the_curve_rows_are_capped_by_the_body_budget(
    opened: TestClient, folder: Path, monkeypatch: pytest.MonkeyPatch
):
    make_wide(folder)
    monkeypatch.setattr(data_arrays, "MAX_SOUNDING_ELEMENTS", 4 * G)
    meta, b = blocks(posterior(opened, path="wide.h5", indices=REGION, n_post_curves=200))
    assert meta["n_post_curves"] == 4 and b["post_curves"].shape == (4, G)
    _, observed = blocks(region(opened, path="wide.h5", indices=REGION, n_curves=200))
    np.testing.assert_array_equal(b["post_curve_index"], observed["curve_index"])


def test_merged_posterior_curves_read_each_sounding_through_its_interval(
    opened: TestClient, folder: Path
):
    make_merged(folder)
    meta, b = blocks(
        posterior(opened, path="merged.h5", indices=REGION, n_post_curves=20, percentiles=False)
    )
    assert meta["n_bins"] == 2 and meta["n_post_curves"] == 20
    index = b["post_curve_index"].astype(int)
    # interval k's prior data are (k + 1) * 1000 + row
    np.testing.assert_array_equal(b["post_curves"][:, 0] // 1000, index // (N // 2) + 1)
    for j in REGION:
        _, s = blocks(get(opened, "sounding", path="merged.h5", data=1, index=j, nr=2))
        np.testing.assert_array_equal(b["post_curves"][index == j], s["d_pred"])


def test_merged_posterior_soundings_without_an_interval_are_not_refilled(
    opened: TestClient, folder: Path
):
    make_merged(folder, missing="prior_h1.h5")
    meta, b = blocks(posterior(opened, path="merged.h5", indices=REGION, n_post_curves=20))
    first_interval = [i for i in REGION if i < N // 2]
    assert meta["n_post_curve_soundings"] == len(first_interval)
    assert meta["n_post_curves"] == 2 * len(first_interval) and meta["per_sounding_max"] == 2
    assert set(b["post_curve_index"].astype(int)) == set(first_interval)
    # none at all: empty blocks, all counts 0
    meta, b = blocks(posterior(opened, path="merged.h5", indices=[25, 30], n_post_curves=20))
    assert b["post_curves"].shape == (0, G) and b["post_curve_index"].shape == (0,)
    assert meta["n_post_curves"] == 0 and meta["n_post_curve_soundings"] == 0
    assert meta["per_sounding_min"] == 0 and meta["per_sounding_max"] == 0


@pytest.mark.parametrize(
    "body",
    [
        {"n_post_curves": 501},
        {"n_post_curves": -1},
        {"n_post_curves": 1.5},
        {"n_post_curves": "5"},
        {"n_post_curves": True},
        {"percentiles": "false"},
        {"percentiles": 0},
        {"percentiles": None},
        {"percentiles": False},  # neither percentiles nor curves
        {"percentiles": False, "n_post_curves": 0},
    ],
)
def test_invalid_curve_requests_are_422(opened: TestClient, body: dict):
    response = posterior(opened, indices=[0], **body)
    assert response.status_code == 422 and response.json() == INVALID


def test_curve_bounds_are_accepted(opened: TestClient):
    for n in (1, data_arrays.MAX_REGION_POSTERIOR):
        meta, _ = blocks(posterior(opened, indices=[0], n_post_curves=n, percentiles=False))
        assert meta["n_post_curves"] == min(n, test_data_api.K)


def test_curves_need_a_posterior(opened: TestClient):
    for body in ({"path": "data.h5"}, {"prior": "prior.h5"}):
        response = posterior(opened, indices=[0], n_post_curves=5, percentiles=False, **body)
        assert response.json() == CONSTANT_409


def test_the_adapter_refuses_an_empty_request(folder: Path):
    with pytest.raises(ValueError):
        data_arrays.data_region_posterior(
            folder / "post.h5",
            lambda name: None,
            data_id=1,
            indices=[0],
            n_post_curves=0,
            percentiles=False,
            sample_key="k",
        )


def test_the_new_fields_are_optional_in_the_contract(opened: TestClient):
    schemas = opened.get("/api/openapi.json").json()["components"]["schemas"]
    meta_fields = [
        "n_post_curves",
        "n_post_curve_soundings",
        "per_sounding_min",
        "per_sounding_max",
        "percentiles",
    ]
    for name, fields in [
        ("RegionPosteriorMeta", meta_fields),
        ("RegionPosteriorRequest", ["n_post_curves", "percentiles"]),
    ]:
        schema = schemas[name]
        for field in fields:
            assert "default" not in schema["properties"][field]
            assert field not in schema.get("required", [])
    request = schemas["RegionPosteriorRequest"]["properties"]["n_post_curves"]
    assert request["maximum"] == data_arrays.MAX_REGION_POSTERIOR and request["minimum"] == 0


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
