"""HTTP tests for the data browser routes `GET /api/project/data/{summary,map,line,sounding,prior}`.

Synthetic DATA, PRIOR and POST files are built with h5py in `tmp_path`. The real-example tests compare the arrays
with the library's own `load_data` / `plot_data_prior_post` reads and are skipped when the sibling
`integrate_module` checkout is missing. The recorder fixture of `test_explore_api` (no path, library or traceback
text in any response) is active for every test here.
"""

import json
import math
import time
from collections.abc import Callable
from pathlib import Path

import h5py
import httpx
import numpy as np
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from test_explore_api import (  # noqa: F401 - the autouse recorder fixture must be visible here
    EXAMPLES,
    manifest,
    no_secret_in_any_response,
)

MakeClient = Callable[..., TestClient]
MakeApp = Callable[..., FastAPI]

N, G, NP, K = 40, 6, 30, 8  # soundings, gates of D1, prior size, stored realizations
LINES = [10] * 15 + [20] * 5 + [10] * 5 + [30] * 15  # line 10 is revisited: read by runs
CONSTANT_409 = {"detail": "not a data file with the needed arrays"}
EXAMPLE_DATA = EXAMPLES / "DATA.h5"
EXAMPLE_POST = EXAMPLES / "POST.h5"
needs_example = pytest.mark.skipif(
    not (EXAMPLE_DATA.is_file() and EXAMPLE_POST.is_file()),
    reason="DATA.h5/POST.h5 example not found",
)


def d_obs_of(i: int) -> np.ndarray:
    return 1e-6 * (i + 1) * 10.0 ** (-np.arange(G) / 2)


def i_use_of(i: int) -> list[int]:
    return [(i * 7 + k * k) % NP for k in range(K)]


def make_data(
    path: Path, *, cd: bool = False, nan_gate: bool = False, id_prior: int | None = None
) -> None:
    with h5py.File(path, "w") as f:
        obs = np.array([d_obs_of(i) for i in range(N)])
        if nan_gate:
            obs[:, 2] = np.nan
        f["D1/d_obs"] = obs
        if cd:
            f["D1/Cd"] = np.array([np.diag((0.1 * d_obs_of(i)) ** 2) for i in range(N)])
        else:
            f["D1/d_std"] = 0.05 * obs
        f["D1"].attrs.update({"noise_model": "gaussian", "label": "dB/dt", "unit": "V/Am^4"})
        if id_prior is not None:
            f["D1/id_prior"] = id_prior
        f["D2/d_obs"] = 30.0 + np.arange(N)[:, None]
        f["D2/d_std"] = np.ones((N, 1))
        f["D2"].attrs.update({"name": "Altitude", "unit": "m"})
        f["UTMX"] = (100.0 * np.arange(N))[:, None]
        f["UTMY"] = (5.0 * np.arange(N))[:, None]
        f["LINE"] = np.array(LINES, dtype=float)[:, None]
        f["ELEVATION"] = (10.0 + np.arange(N))[:, None]


def make_prior(path: Path, *, width: int = G, key: str = "D1") -> None:
    with h5py.File(path, "w") as f:
        f[key] = 1e-7 * (1 + np.arange(NP))[:, None] * np.ones(width)[None, :]
        f["D2"] = 25.0 + np.arange(NP)[:, None]
        f["M1"] = np.ones((NP, 3))


def make_post(path: Path, *, data: str = "data.h5", prior: str = "prior.h5") -> None:
    with h5py.File(path, "w") as f:
        f.attrs.update({"f5_data": data, "f5_prior": prior, "id_use": np.array([1])})
        f["i_use"] = np.array([i_use_of(i) for i in range(N)], dtype="i8")
        f["T"] = np.ones(N)
        f["EV"] = -np.arange(N, dtype=float)
        f["CHI2"] = 1.0 + 0.1 * np.arange(N)
        f["UTMX"] = (100.0 * np.arange(N))[:, None]
        f["UTMY"] = (5.0 * np.arange(N))[:, None]
        f["LINE"] = np.array(LINES, dtype=float)[:, None]


@pytest.fixture
def folder(tmp_path: Path) -> Path:
    root = tmp_path / "proj"
    root.mkdir()
    manifest(root)
    make_data(root / "data.h5")
    make_prior(root / "prior.h5")
    make_prior(root / "narrow.h5", width=G - 1)
    make_post(root / "post.h5")
    return root


@pytest.fixture
def opened(make_app: MakeApp, make_client: MakeClient, folder: Path) -> TestClient:
    client = make_client(make_app())
    assert client.post("/api/project/open", json={"path": str(folder)}).status_code == 200
    return client


def get(client: TestClient, route: str, **query: object) -> httpx.Response:
    return client.get(f"/api/project/data/{route}", params=query)


def array(response: httpx.Response) -> tuple[dict, np.ndarray]:
    assert response.status_code == 200, response.text
    assert response.headers["content-type"] == "application/octet-stream"
    assert response.headers["cache-control"] == "no-store"
    raw = response.headers["x-array-meta"]
    meta = json.loads(raw)
    assert raw.isascii() and "\n" not in raw  # compact JSON
    flat = np.frombuffer(response.content, dtype="<f4")
    if "shape" in meta:
        assert len(response.content) == 4 * math.prod(meta["shape"])
        return meta, flat.reshape(meta["shape"])
    return meta, flat


def blocks(response: httpx.Response) -> tuple[dict, dict[str, np.ndarray]]:
    meta, flat = array(response)
    out, end = {}, 0
    for b in meta["blocks"]:
        assert b["offset"] == end
        size = math.prod(b["shape"])
        out[b["name"]] = flat[end : end + size].reshape(b["shape"])
        end += size
    assert flat.size == end
    return meta, out


# -- summary ---------------------------------------------------------------------------------------------


def test_summary_of_a_data_file_alone(opened: TestClient):
    response = get(opened, "summary", path="data.h5")
    assert response.status_code == 200 and response.headers["cache-control"] == "no-store"
    s = response.json()
    assert s["source"] == "data" and s["n_soundings"] == N and s["has_geometry"]
    assert not s["prior_found"] and not s["has_post"] and s["data_found"]
    assert s["lines"] == [{"id": 10, "count": 20}, {"id": 20, "count": 5}, {"id": 30, "count": 15}]
    assert s["scalars"] == ["ELEVATION"]
    d1, d2 = s["data_types"]
    assert d1 == {
        "id": 1,
        "name": None,
        "label": "dB/dt",
        "unit": "V/Am^4",
        "n_data": G,
        "noise_model": "gaussian",
        "noise_source": "d_std",
        "id_prior": 1,
        "prior_compatible": False,
        "used_in_inversion": None,
    }
    assert d2["n_data"] == 1 and d2["name"] == "Altitude"


def test_summary_with_a_chosen_prior_says_which_types_fit(opened: TestClient):
    s = get(opened, "summary", path="data.h5", prior="prior.h5").json()
    assert s["prior_found"] and [t["prior_compatible"] for t in s["data_types"]] == [True, True]
    s = get(opened, "summary", path="data.h5", prior="narrow.h5").json()
    assert [t["prior_compatible"] for t in s["data_types"]] == [False, True]


def test_summary_of_a_posterior_reads_its_data_and_prior(opened: TestClient):
    s = get(opened, "summary", path="post.h5").json()
    assert s["source"] == "post" and s["has_post"] and s["prior_found"] and s["data_found"]
    assert s["scalars"] == ["ELEVATION", "EV", "CHI2", "T"]
    assert [t["used_in_inversion"] for t in s["data_types"]] == [True, False]


def test_a_posterior_whose_data_is_missing_still_has_a_map(opened: TestClient, folder: Path):
    (folder / "data.h5").unlink()
    s = get(opened, "summary", path="post.h5").json()
    assert not s["data_found"] and s["data_types"] == [] and s["n_soundings"] == N
    assert array(get(opened, "map", path="post.h5", scalar="CHI2"))[1].shape == (4, N)
    assert get(opened, "sounding", path="post.h5", data=1, index=0).json() == CONSTANT_409


def test_a_posterior_refuses_a_chosen_prior(opened: TestClient):
    assert get(opened, "summary", path="post.h5", prior="prior.h5").json() == CONSTANT_409


def test_a_file_without_observed_data_is_the_constant_409(opened: TestClient):
    response = get(opened, "summary", path="prior.h5")
    assert response.status_code == 409 and response.json() == CONSTANT_409


def test_id_prior_is_read_from_the_data_file(opened: TestClient, folder: Path):
    make_data(folder / "data.h5", id_prior=2)
    s = get(opened, "summary", path="data.h5", prior="prior.h5").json()
    assert s["data_types"][0]["id_prior"] == 2 and not s["data_types"][0]["prior_compatible"]


# -- map -------------------------------------------------------------------------------------------------


def test_map_of_one_gate_follows_plot_data_xy(opened: TestClient):
    meta, body = array(get(opened, "map", path="data.h5", data=1, gate=3))
    assert meta["columns"] == ["x", "y", "value", "line_id"] and meta["stride"] == 1
    np.testing.assert_allclose(body[2], np.array([d_obs_of(i)[3] for i in range(N)], dtype="<f4"))
    np.testing.assert_array_equal(body[3], np.array(LINES, dtype="<f4"))
    assert meta["cmap"] == "viridis" and len(meta["lut"]) == 256
    values = body[2].astype(float)
    low, high = np.percentile(values, [1, 99])
    np.testing.assert_allclose(meta["clim"], [low, high], rtol=1e-5)
    assert meta["log"] is bool(high / low >= 100)
    assert "plot_data_xy" in meta["colour_source"]


def test_map_of_a_scalar(opened: TestClient):
    _, body = array(get(opened, "map", path="data.h5", scalar="ELEVATION"))
    np.testing.assert_array_equal(body[2], 10.0 + np.arange(N))
    meta, body = array(get(opened, "map", path="post.h5", scalar="CHI2"))
    assert meta["clim"] == [0.0, 5.0]
    assert get(opened, "map", path="data.h5", scalar="CHI2").json() == CONSTANT_409


@pytest.mark.parametrize(
    "query",
    [
        {},
        {"data": 1},
        {"gate": 0},
        {"data": 1, "gate": 0, "scalar": "ELEVATION"},
        {"scalar": "ELEVATION", "gate": 0},
        {"data": 0, "gate": 0},
        {"data": 1, "gate": -1},
        {"scalar": "1bad"},
    ],
)
def test_map_query_must_be_one_form(opened: TestClient, query: dict):
    response = get(opened, "map", path="data.h5", **query)
    assert response.status_code == 422 and response.json() == {"detail": "invalid request"}


@pytest.mark.parametrize(
    "query", [{"data": 3, "gate": 0}, {"data": 1, "gate": G}, {"data": 2, "gate": 1}]
)
def test_map_of_something_not_in_the_file_is_409(opened: TestClient, query: dict):
    assert get(opened, "map", path="data.h5", **query).json() == CONSTANT_409


# -- line ------------------------------------------------------------------------------------------------


def test_line_holds_every_sounding_of_the_line_in_file_order(opened: TestClient):
    meta, body = array(get(opened, "line", path="data.h5", data=1, line=10))
    rows = [i for i, line in enumerate(LINES) if line == 10]
    assert meta["shape"] == [len(rows), 3 + 2 * G] and meta["n_data"] == G
    assert meta["columns"] == ["distance", "elevation", "sounding_index"]
    np.testing.assert_array_equal(body[:, 2], rows)
    obs = np.array([d_obs_of(i) for i in rows], dtype="<f4")
    np.testing.assert_allclose(body[:, 3 : 3 + G], obs)
    np.testing.assert_allclose(body[:, 3 + G :], 0.05 * obs, rtol=1e-6)
    x, y = 100.0 * np.array(rows), 5.0 * np.array(rows)
    expected = np.concatenate([[0.0], np.cumsum(np.hypot(np.diff(x), np.diff(y)))])
    np.testing.assert_allclose(body[:, 0], expected, rtol=1e-6)
    np.testing.assert_array_equal(body[:, 1], 10.0 + np.array(rows))


def test_line_takes_the_noise_from_cd_when_there_is_no_d_std(opened: TestClient, folder: Path):
    make_data(folder / "data.h5", cd=True)
    meta, body = array(get(opened, "line", path="data.h5", data=1, line=20))
    assert meta["noise_source"] == "Cd"
    rows = [i for i, line in enumerate(LINES) if line == 20]
    np.testing.assert_allclose(body[:, 3 + G :], [0.1 * d_obs_of(i) for i in rows], rtol=1e-5)


def test_line_of_a_posterior_reads_its_data_file(opened: TestClient):
    _, a = array(get(opened, "line", path="post.h5", data=1, line=30))
    _, b = array(get(opened, "line", path="data.h5", data=1, line=30))
    np.testing.assert_array_equal(a, b)


def test_unknown_line_is_409(opened: TestClient):
    assert get(opened, "line", path="data.h5", data=1, line=99).json() == CONSTANT_409


# -- sounding --------------------------------------------------------------------------------------------


def test_sounding_of_a_data_file_has_only_the_observed_data(opened: TestClient):
    meta, b = blocks(get(opened, "sounding", path="data.h5", data=1, index=7))
    assert list(b) == ["d_obs", "d_std"]
    np.testing.assert_allclose(b["d_obs"], d_obs_of(7))
    assert meta["n_layers"] == 0 and meta["n_gates"] == G and meta["nr_returned"] == 0
    assert meta["line"] == 10 and meta["x"] == 700.0 and meta["elevation"] == 17.0
    assert meta["label"] == "Sounding 7, line 10, D1 dB/dt (V/Am^4)"


def test_sounding_of_a_posterior_adds_the_predicted_data(opened: TestClient):
    meta, b = blocks(get(opened, "sounding", path="post.h5", data=1, index=7, nr=5))
    assert list(b) == ["d_obs", "d_std", "d_pred"] and meta["nr_returned"] == 5
    prior = 1e-7 * (1 + np.array(i_use_of(7)[:5]))[:, None] * np.ones(G)
    np.testing.assert_allclose(b["d_pred"], prior, rtol=1e-6)
    assert meta["CHI2"] == pytest.approx(1.7) and meta["EV"] == -7.0


def test_sounding_of_a_single_value_data_type(opened: TestClient):
    _, b = blocks(get(opened, "sounding", path="post.h5", data=2, index=3, nr=4))
    assert b["d_obs"].tolist() == [33.0] and b["d_pred"].shape == (4, 1)
    np.testing.assert_array_equal(b["d_pred"][:, 0], 25.0 + np.array(i_use_of(3)[:4]))


def test_nan_gates_stay_nan(opened: TestClient, folder: Path):
    make_data(folder / "data.h5", nan_gate=True)
    _, b = blocks(get(opened, "sounding", path="data.h5", data=1, index=1))
    assert np.isnan(b["d_obs"][2]) and np.isfinite(b["d_obs"][[0, 1, 3]]).all()


@pytest.mark.parametrize("index", [N, 10**6])
def test_sounding_outside_the_file_is_409(opened: TestClient, index: int):
    assert get(opened, "sounding", path="data.h5", data=1, index=index).json() == CONSTANT_409


# -- prior -----------------------------------------------------------------------------------------------


def test_prior_quantiles_and_a_reproducible_sample(opened: TestClient):
    meta, body = array(get(opened, "prior", path="data.h5", prior="prior.h5", data=1, nr=10))
    assert meta["shape"] == [13, G] and meta["nr_returned"] == 10 and meta["n_prior"] == NP
    rows = 1e-7 * (1 + np.arange(NP))[:, None] * np.ones(G)
    np.testing.assert_allclose(body[:3], np.percentile(rows, [5, 50, 95], axis=0), rtol=1e-5)
    sample = body[3:, 0] / 1e-7 - 1
    assert len(set(np.round(sample).astype(int))) == 10  # distinct realizations
    _, again = array(get(opened, "prior", path="data.h5", prior="prior.h5", data=1, nr=10))
    np.testing.assert_array_equal(body, again)


def test_prior_of_a_posterior_and_without_a_prior(opened: TestClient):
    meta, _ = array(get(opened, "prior", path="post.h5", data=2, nr=0))
    assert meta["shape"] == [3, 1] and meta["prior_sample_seed"] is None
    assert get(opened, "prior", path="data.h5", data=1).json() == CONSTANT_409
    assert get(opened, "prior", path="data.h5", prior="narrow.h5", data=1).json() == CONSTANT_409


def test_prior_outside_the_project_is_refused(opened: TestClient):
    assert get(opened, "summary", path="data.h5", prior="../prior.h5").status_code == 400


def test_nothing_is_written(opened: TestClient, folder: Path):
    before = {p.name: p.read_bytes() for p in folder.iterdir() if p.suffix == ".h5"}
    for route, query in [
        ("summary", {}),
        ("map", {"data": 1, "gate": 0}),
        ("line", {"data": 1, "line": 10}),
        ("sounding", {"data": 1, "index": 0}),
        ("prior", {"data": 1}),
    ]:
        get(opened, route, path="data.h5", prior="prior.h5", **query)
        get(opened, route, path="post.h5", **query)
    assert {p.name: p.read_bytes() for p in folder.iterdir() if p.suffix == ".h5"} == before


# -- the real example (DATA.h5, 155,820 soundings x 37 gates, and its POST.h5) -----------------------------


@pytest.fixture
def examples(make_app: MakeApp, make_client: MakeClient) -> TestClient:
    client = make_client(make_app())
    assert client.post("/api/project/open", json={"path": str(EXAMPLES)}).status_code == 200
    return client


@needs_example
@pytest.mark.slow
def test_example_rows_equal_the_librarys_load_data(examples: TestClient):
    import integrate

    summary = get(examples, "summary", path="POST.h5").json()
    line = summary["lines"][3]["id"]
    _, body = array(get(examples, "line", path="POST.h5", data=1, line=line))
    rows = body[:, 2].astype(int)
    DATA = integrate.load_data(str(EXAMPLE_DATA), id_arr=[1], ii=rows, showInfo=0)
    np.testing.assert_array_equal(body[:, 3 : 3 + 37], DATA["d_obs"][0].astype("<f4"))
    np.testing.assert_array_equal(body[:, 3 + 37 :], DATA["d_std"][0].astype("<f4"))
    # the predicted data are the PRIOR rows plot_data_prior_post draws: PRIOR/D1[i_use[i, :nr]]; the example POST
    # inverted only some soundings (finite /T): the others are "not inverted in this run" (no d_pred, ADR-0015)
    with h5py.File(EXAMPLE_POST) as fp:
        finite = np.isfinite(np.asarray(fp["T"][:], dtype=float).ravel())
    inverted = [int(r) for r in rows if finite[r]] or [int(np.flatnonzero(finite)[0])]
    index = inverted[0]
    outside = int(np.flatnonzero(~finite)[0])
    meta_out, b_out = blocks(
        get(examples, "sounding", path="POST.h5", data=1, index=outside, nr=50)
    )
    assert meta_out["inverted"] is False and meta_out["nr_returned"] == 0 and "d_pred" not in b_out
    meta_in, b = blocks(get(examples, "sounding", path="POST.h5", data=1, index=index, nr=50))
    assert "inverted" not in meta_in
    with h5py.File(EXAMPLE_POST) as fp:
        i_use = fp["i_use"][index, :50]
        prior_name = fp.attrs["f5_prior"]
    with h5py.File(EXAMPLES / prior_name) as fp:
        unique, inverse = np.unique(i_use, return_inverse=True)
        expected = fp["D1"][unique, :][inverse]
    np.testing.assert_array_equal(b["d_pred"], expected.astype("<f4"))


@needs_example
@pytest.mark.slow
def test_example_timings(examples: TestClient):
    timings = {}
    for name, route, query in [
        ("summary", "summary", {}),
        ("map", "map", {"data": 1, "gate": 10}),
        ("sounding", "sounding", {"data": 1, "index": 1000}),
        ("prior", "prior", {"data": 1}),
    ]:
        start = time.perf_counter()
        assert get(examples, route, path="POST.h5", **query).status_code == 200
        timings[name] = time.perf_counter() - start
    print("data browser timings (s):", {k: round(v, 3) for k, v in timings.items()})
    assert timings["sounding"] < 1.0 and timings["map"] < 2.0


# -- merged posteriors: one posterior and one prior per flight-height interval (`f5_post_bin`) -------------


def make_merged(root: Path, *, missing: str | None = None) -> None:
    """Soundings 0..19 in interval 0, 20..39 in interval 1. Each interval posterior has a finite T only for its
    soundings and LEFTOVER (non-zero) i_use rows elsewhere, as `integrate_rejection(ip_range=...)` writes them; the
    prior data of interval k is `(k + 1) * 1000 + row`, so a wrong prior or a wrong i_use shows in the values."""
    half = N // 2
    for k in range(2):
        with h5py.File(root / f"prior_h{k}.h5", "w") as f:
            f["D1"] = ((k + 1) * 1000.0 + np.arange(NP))[:, None] * np.ones(G)[None, :]
            f["D2"] = 25.0 + np.arange(NP)[:, None]
        with h5py.File(root / f"post_h{k}.h5", "w") as f:
            mine = np.arange(N) // half == k
            f["T"] = np.where(mine, 1.0, np.nan)
            f["i_use"] = np.where(
                mine[:, None], np.array([i_use_of(i) for i in range(N)]), NP - 1
            ).astype("i8")
            f.attrs.update({"f5_prior": f"prior_h{k}.h5", "f5_data": "data.h5"})
    make_post(root / "merged.h5", prior="prior_h0.h5")
    with h5py.File(root / "merged.h5", "a") as f:
        f.attrs["f5_post_bin"] = ["post_h0.h5", "post_h1.h5"]
        f.attrs["f5_prior_data_bin"] = ["prior_h0.h5", "prior_h1.h5"]
        f.attrs["height_edges"] = np.array([[5.0, 20.0], [20.0, 40.0]])
    if missing is not None:
        (root / missing).unlink()


@pytest.mark.parametrize("index", [3, 25])
def test_a_merged_posterior_reads_each_sounding_through_its_interval(
    opened: TestClient, folder: Path, index: int
):
    make_merged(folder)
    s = get(opened, "summary", path="merged.h5").json()
    assert s["n_bins"] == 2
    meta, b = blocks(
        get(opened, "sounding", path="merged.h5", data=1, index=index, nr=5, nr_prior=4)
    )
    k = index // (N // 2)
    assert (
        meta["bin"] == k
        and meta["n_bins"] == 2
        and meta["bin_edges"] == [[5.0, 20.0], [20.0, 40.0]][k]
    )
    rows = np.array(i_use_of(index)[:5])
    np.testing.assert_array_equal(b["d_pred"][:, 0], (k + 1) * 1000.0 + rows)
    # the prior curves are realizations of the interval's own prior
    assert ((b["d_prior"][:, 0] // 1000) == k + 1).all() and b["d_prior"].shape == (4, G)
    # the explore view of the same file reads the same interval
    _, e = blocks(
        opened.get(
            "/api/project/explore/sounding",
            params={"path": "merged.h5", "index": index, "nr": 5, "nr_prior": 2},
        )
    )
    np.testing.assert_array_equal(e["d_pred"][:, 0], (k + 1) * 1000.0 + rows)
    assert ((e["d_prior"][:, 0] // 1000) == k + 1).all()


def test_a_merged_posterior_has_no_shared_prior_sample(opened: TestClient, folder: Path):
    make_merged(folder)
    assert get(opened, "prior", path="merged.h5", data=1).json() == CONSTANT_409


def test_a_missing_interval_file_draws_nothing_rather_than_the_first_prior(
    opened: TestClient, folder: Path
):
    make_merged(folder, missing="prior_h1.h5")
    meta, b = blocks(get(opened, "sounding", path="merged.h5", data=1, index=25, nr=5, nr_prior=4))
    assert (
        meta["bin"] == 1 and meta["nr_returned"] == 0 and "d_pred" not in b and "d_prior" not in b
    )
    meta, b = blocks(get(opened, "sounding", path="merged.h5", data=1, index=3, nr=5))
    assert meta["bin"] == 0 and b["d_pred"].shape == (5, G)


def test_an_ordinary_posterior_has_no_intervals(opened: TestClient):
    meta, _ = blocks(get(opened, "sounding", path="post.h5", data=1, index=3))
    assert meta["bin"] is None and meta["n_bins"] is None
    assert get(opened, "summary", path="post.h5").json()["n_bins"] == 0
