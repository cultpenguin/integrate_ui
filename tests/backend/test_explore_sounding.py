"""HTTP tests for `GET /api/project/explore/sounding` (explore, the sounding view).

A small synthetic POST + DATA + PRIOR trio is built with h5py in `tmp_path`; the real-example tests compare the
blocks with what the library's own `plot_data_prior_post` plots and are skipped when the sibling `integrate_module`
checkout is missing. The recorder fixture of `test_explore_api` (no path, library or traceback text in any
response) is active for every test here.
"""

import importlib
import json
import math
import os
import subprocess
import sys
import time
from collections.abc import Callable
from pathlib import Path

import h5py
import httpx
import numpy as np
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from integrate_ui.adapter import post_arrays
from test_explore_api import (  # noqa: F401 - the autouse recorder fixture must be visible here
    CONSTANT_409,
    EXAMPLE_POST,
    EXAMPLE_PRIOR,
    EXAMPLES,
    SAMSOE,
    make_posterior,
    manifest,
    needs_example,
    needs_samsoe,
    no_secret_in_any_response,
)
from test_explore_api import array as map_array
from test_explore_api import fetch as map_fetch

MakeClient = Callable[..., TestClient]
MakeApp = Callable[..., FastAPI]

URL = "/api/project/explore/sounding"
N, G, L, NP, K = 50, 6, 10, 20, 8  # soundings, gates, layers, prior size, stored realizations


def i_use_of(i: int) -> list[int]:
    """Not sorted, with duplicates (k*k % 20 repeats 16 and 9)."""
    return [(i * 7 + k * k) % NP for k in range(K)]


def d_obs_of(i: int) -> np.ndarray:
    return 1000.0 * i + np.arange(G)


def make_trio(root: Path, *, stats: bool = True, cd: bool = False, bad_i_use: bool = False) -> None:
    make_posterior(root / "post.h5", f5_prior="prior.h5")
    with h5py.File(root / "post.h5", "a") as f:
        f.attrs["f5_data"] = "data"  # no extension: resolved as written, then with `.h5`
        del f["i_use"]
        f["i_use"] = np.array([i_use_of(i) for i in range(N)], dtype="i8") + (
            NP if bad_i_use else 0
        )
        if not stats:
            del f["M1"]
    with h5py.File(root / "data.h5", "w") as f:
        f["D1/d_obs"] = np.array([d_obs_of(i) for i in range(N)])
        if cd:
            f["D1/Cd"] = np.array([np.diag((np.arange(G) + 1.0 + i) ** 2) for i in range(N)])
        else:
            f["D1/d_std"] = np.array([0.5 + 0.01 * np.arange(G) + i for i in range(N)])
        f["D1"].attrs.update({"noise_model": "gaussian", "label": "dB/dt", "unit": "V/Am^4"})
    with h5py.File(root / "prior.h5", "w") as f:
        f["D1"] = 100.0 * np.arange(NP)[:, None] + np.arange(G)[None, :]
        m1 = f.create_dataset("M1", data=np.arange(NP)[:, None] + 0.01 * np.arange(L)[None, :])
        m1.attrs["x"] = 2.5 * np.arange(L)
        m1.attrs["name"] = "Resistivity"
        m1.attrs["is_discrete"] = 0


@pytest.fixture
def folder(tmp_path: Path) -> Path:
    root = tmp_path / "proj"
    root.mkdir()
    manifest(root)
    make_trio(root)
    return root


def open_client(make_app: MakeApp, make_client: MakeClient, folder: Path) -> TestClient:
    client = make_client(make_app())
    assert client.post("/api/project/open", json={"path": str(folder)}).status_code == 200
    return client


@pytest.fixture
def opened(make_app: MakeApp, make_client: MakeClient, folder: Path) -> TestClient:
    return open_client(make_app, make_client, folder)


def sounding(
    client: TestClient, path: str = "post.h5", **query: object
) -> tuple[dict, dict[str, np.ndarray]]:
    """Meta and the named blocks; checks the wire contract (length, layout, little-endian) on the way."""
    response = fetch(client, path, **query)
    assert response.status_code == 200, response.text
    return decode(response)


def fetch(client: TestClient, path: str = "post.h5", **query: object) -> httpx.Response:
    return client.get(
        URL, params={"path": path, "nr_prior": 0, **query}
    )  # the sample has its own tests


def decode(response: httpx.Response) -> tuple[dict, dict[str, np.ndarray]]:
    assert response.headers["content-type"] == "application/octet-stream"
    assert response.headers["cache-control"] == "no-store"
    raw = response.headers["x-array-meta"]
    meta = json.loads(raw)
    assert raw.isascii() and raw == json.dumps(meta, separators=(",", ":"))
    assert meta["dtype"] == "float32" and meta["endianness"] == "little" and meta["order"] == "C"
    flat = np.frombuffer(response.content, dtype="<f4")
    expected = 0
    blocks: dict[str, np.ndarray] = {}
    for block in meta["blocks"]:
        assert block["offset"] == expected  # contiguous, in order
        size = math.prod(block["shape"])
        blocks[block["name"]] = flat[expected : expected + size].reshape(block["shape"])
        expected += size
    assert len(response.content) == 4 * expected  # exact byte length
    assert len(blocks) == len(meta["blocks"])
    return meta, blocks


def test_a_full_sounding(opened: TestClient):
    i = 13
    meta, b = sounding(opened, index=i, nr=5)
    assert [x["name"] for x in meta["blocks"]] == [
        "d_obs",
        "d_std",
        "d_pred",
        "models",
        "post_median",
        "post_std",
        "z",
        "post_logmean",
        "post_logstd",
    ]
    assert meta["data_found"] and meta["prior_found"] and meta["has_stats"] and meta["has_std"]
    assert meta["has_log_stats"] is True and meta["log_base"] == "10"
    assert meta["nr_returned"] == 5 and meta["n_gates"] == G and meta["n_layers"] == L
    assert meta["index"] == i and meta["model"] == 1 and meta["gates"] is None
    assert meta["noise_source"] == "d_std" and meta["noise_model"] == "gaussian"
    assert meta["z_source"] == "prior"
    assert meta["label"] == "Sounding 13, line 1, dB/dt (V/Am^4)"
    assert (meta["EV"], meta["CHI2"], meta["T"], meta["N_UNIQUE"]) == pytest.approx(
        (-13, 1.3, 14, 14)
    )
    assert (meta["x"], meta["y"], meta["line"], meta["elevation"]) == pytest.approx(
        (1130.0, 2065.0, 1, 20.0 - 1.3), rel=1e-6
    )
    np.testing.assert_allclose(b["d_obs"], d_obs_of(i))
    np.testing.assert_allclose(b["d_std"], 0.5 + 0.01 * np.arange(G) + i, rtol=1e-6)
    used = i_use_of(i)[:5]  # the stored order, duplicates kept
    np.testing.assert_allclose(b["d_pred"], [100.0 * r + np.arange(G) for r in used])
    np.testing.assert_allclose(b["models"], [r + 0.01 * np.arange(L) for r in used], rtol=1e-6)
    np.testing.assert_allclose(b["post_median"], 10 + i + 0.5 * np.arange(L))
    np.testing.assert_allclose(b["post_std"], 10 + i + 0.5 * np.arange(L))
    np.testing.assert_allclose(b["z"], 2.5 * np.arange(L))
    np.testing.assert_allclose(b["post_logmean"], 12 + i + 0.5 * np.arange(L))  # as stored
    np.testing.assert_allclose(b["post_logstd"], 10 + i + 0.5 * np.arange(L))
    assert b["post_logmean"].shape == b["post_logstd"].shape == (L,)


def test_the_realizations_keep_the_stored_order_with_duplicates(opened: TestClient):
    i = 3
    _, b = sounding(opened, index=i, nr=K)
    used = i_use_of(i)
    assert used != sorted(used) and len(set(used)) < len(used)  # the fixture exercises both
    np.testing.assert_allclose(b["d_pred"][:, 0], [100.0 * r for r in used])


def test_nr_is_clipped_to_the_stored_realizations_and_to_the_size_cap(
    opened: TestClient, monkeypatch: pytest.MonkeyPatch
):
    assert sounding(opened, index=0, nr=500)[0]["nr_returned"] == K
    assert sounding(opened, index=0)[0]["nr_returned"] == K  # default 100 > K
    meta, b = sounding(opened, index=0, nr=1)
    assert meta["nr_returned"] == 1 and b["d_pred"].shape == (1, G) and b["models"].shape == (1, L)
    monkeypatch.setattr(post_arrays, "MAX_SOUNDING_ELEMENTS", 3 * (G + L))
    meta, b = sounding(opened, index=0, nr=500)
    assert meta["nr_returned"] == 3 and b["d_pred"].shape == (3, G)


def test_the_real_size_cap_keeps_the_body_near_two_megabytes():
    assert post_arrays.MAX_SOUNDING_REALIZATIONS * 4 * (2 * post_arrays.MAX_SOUNDING_WIDTH) > 2e6
    assert post_arrays.MAX_SOUNDING_ELEMENTS * 4 <= 2_000_000


def test_only_row_reads_of_at_most_nr_rows(opened: TestClient, monkeypatch: pytest.MonkeyPatch):
    sizes: list[int] = []
    real = h5py.Dataset.__getitem__

    def recording(self: h5py.Dataset, args: object):
        result = real(self, args)
        sizes.append(int(np.size(result)))
        return result

    # the scale of the PRIOR model is read once, from its first rows (cached): not what this test is about
    monkeypatch.setattr(
        post_arrays, "_prior_model_facts", lambda *a: ("resistivity", 10.0, 500.0, False)
    )
    monkeypatch.setattr(h5py.Dataset, "__getitem__", recording)
    meta, _ = sounding(opened, index=9, nr=3)
    assert meta["nr_returned"] == 3
    assert sizes and max(sizes) <= 3 * max(G, L)  # whole D1 would be NP*G, whole M1 NP*L


def test_missing_data_file_drops_only_its_blocks(opened: TestClient, folder: Path):
    (folder / "data.h5").unlink()
    meta, b = sounding(opened, index=2, nr=4)
    assert meta["data_found"] is False and meta["prior_found"] is True
    assert set(b) == {
        "d_pred",
        "models",
        "post_median",
        "post_std",
        "z",
        "post_logmean",
        "post_logstd",
    }
    assert meta["n_gates"] == G and meta["noise_source"] == "none" and meta["noise_model"] is None


def test_missing_prior_file_drops_its_blocks_and_the_depths(opened: TestClient, folder: Path):
    (folder / "prior.h5").unlink()
    meta, b = sounding(opened, index=2, nr=4)
    assert meta["prior_found"] is False and meta["data_found"] is True
    assert set(b) == {"d_obs", "d_std", "post_median", "post_std", "post_logmean", "post_logstd"}
    assert meta["nr_returned"] == 0 and meta["z_source"] == "none" and meta["n_layers"] == L


def test_missing_data_and_prior_still_serves_the_posterior_statistics(
    opened: TestClient, folder: Path
):
    (folder / "prior.h5").unlink()
    (folder / "data.h5").unlink()
    meta, b = sounding(opened, index=2)
    assert (
        set(b) == {"post_median", "post_std", "post_logmean", "post_logstd"}
        and meta["has_stats"] is True
    )
    assert meta["EV"] == pytest.approx(-2)


def test_data_and_prior_outside_the_project_are_not_found(
    make_app: MakeApp, make_client: MakeClient, folder: Path, tmp_path: Path
):
    (tmp_path / "outside.h5").write_bytes((folder / "data.h5").read_bytes())
    (tmp_path / "outside_prior.h5").write_bytes((folder / "prior.h5").read_bytes())
    with h5py.File(folder / "post.h5", "a") as f:
        f.attrs["f5_data"] = "../outside.h5"
        f.attrs["f5_prior"] = "../outside_prior.h5"
    (folder / "data.h5").unlink()
    (folder / "prior.h5").unlink()
    client = open_client(make_app, make_client, folder)
    meta, b = sounding(client, index=1)
    assert meta["data_found"] is False and meta["prior_found"] is False
    assert set(b) == {"post_median", "post_std", "post_logmean", "post_logstd"}


def test_a_symlinked_data_file_is_not_found(opened: TestClient, folder: Path, tmp_path: Path):
    real = tmp_path / "real_data.h5"
    (folder / "data.h5").rename(real)
    (folder / "data.h5").symlink_to(real)
    assert sounding(opened, index=1)[0]["data_found"] is False


def test_missing_statistics_are_nan_and_flagged(
    make_app: MakeApp, make_client: MakeClient, folder: Path
):
    make_trio(folder, stats=False)
    meta, b = sounding(open_client(make_app, make_client, folder), index=4, nr=2)
    assert meta["has_stats"] is False and meta["has_std"] is False
    assert meta["n_layers"] == L  # from the PRIOR's /M1
    assert b["post_median"].shape == (L,) and np.isnan(b["post_median"]).all()
    assert np.isnan(b["post_std"]).all() and b["models"].shape == (2, L)


@pytest.mark.parametrize("missing", ["LogMean", "LogStd", "both"])
def test_missing_log_statistics_omit_both_blocks(opened: TestClient, folder: Path, missing: str):
    with h5py.File(folder / "post.h5", "a") as f:
        for name in ("LogMean", "LogStd") if missing == "both" else (missing,):
            del f[f"M1/{name}"]
    meta, b = sounding(opened, index=4)
    assert meta["has_log_stats"] is False and meta["log_base"] == "unknown"
    assert [x["name"] for x in meta["blocks"]] == [
        "d_obs",
        "d_std",
        "d_pred",
        "models",
        "post_median",
        "post_std",
        "z",
    ]
    assert meta["has_stats"] is True and meta["has_std"] is True and "post_logmean" not in b


def test_a_discrete_model_has_no_log_statistics(opened: TestClient):
    meta, b = sounding(opened, index=4, model=2)
    assert meta["has_log_stats"] is False and "post_logmean" not in b


def test_a_statistic_without_std_flags_it(opened: TestClient, folder: Path):
    with h5py.File(folder / "post.h5", "a") as f:
        del f["M1/Std"]
    meta, b = sounding(opened, index=4)
    assert meta["has_stats"] is True and meta["has_std"] is False
    assert np.isnan(b["post_std"]).all() and not np.isnan(b["post_median"]).any()


def test_realizations_outside_the_prior_are_not_returned(
    make_app: MakeApp, make_client: MakeClient, folder: Path
):
    make_trio(folder, bad_i_use=True)
    meta, b = sounding(open_client(make_app, make_client, folder), index=4)
    assert meta["prior_found"] is True and meta["nr_returned"] == 0
    assert "d_pred" not in b and "models" not in b and "d_obs" in b


def test_noise_from_cd_is_the_square_root_of_its_diagonal(
    make_app: MakeApp, make_client: MakeClient, folder: Path
):
    make_trio(folder, cd=True)
    meta, b = sounding(open_client(make_app, make_client, folder), index=7)
    assert meta["noise_source"] == "Cd"
    np.testing.assert_allclose(b["d_std"], np.arange(G) + 1.0 + 7)


def test_no_noise_at_all_has_no_band(opened: TestClient, folder: Path):
    with h5py.File(folder / "data.h5", "a") as f:
        del f["D1/d_std"]
    meta, b = sounding(opened, index=7)
    assert meta["noise_source"] == "none" and "d_std" not in b and "d_obs" in b


def test_a_posterior_without_i_use_still_shows_the_rest(opened: TestClient, folder: Path):
    with h5py.File(folder / "post.h5", "a") as f:
        del f["i_use"]
    meta, b = sounding(opened, index=7)
    assert meta["nr_returned"] == 0 and meta["prior_found"] is True
    assert set(b) == {
        "d_obs",
        "d_std",
        "post_median",
        "post_std",
        "z",
        "post_logmean",
        "post_logstd",
    }


def test_the_last_sounding_is_valid_and_the_one_after_is_a_constant_409(opened: TestClient):
    assert sounding(opened, index=N - 1)[0]["index"] == N - 1
    response = fetch(opened, index=N)
    assert response.status_code == 409 and response.json() == CONSTANT_409


@pytest.mark.parametrize(
    "query",
    [
        {},
        {"index": -1},
        {"index": "x"},
        {"index": "1.5"},
        {"index": ""},
        {"index": 2_000_000_001},
        {"index": 10**30},
        {"index": 1, "nr": 0},
        {"index": 1, "nr": 501},
        {"index": 1, "nr": -3},
        {"index": 1, "nr": "many"},
        {"index": 1, "model": 0},
        {"index": 1, "model": 100},
        {"index": 1, "model": "a"},
        {"index": 1, "nr_prior": -1},
        {"index": 1, "nr_prior": 501},
        {"index": 1, "nr_prior": "a"},
    ],
)
def test_malformed_queries_are_a_constant_422(opened: TestClient, query: dict):
    response = opened.get(URL, params={"path": "post.h5", **query})
    assert response.status_code == 422 and response.json() == {"detail": "invalid request"}


def test_a_missing_path_parameter_is_422(opened: TestClient):
    assert opened.get(URL, params={"index": 1}).status_code == 422


def test_a_file_that_is_not_a_posterior_or_not_there(opened: TestClient, folder: Path):
    assert fetch(opened, "data.h5", index=0).json() == CONSTANT_409
    assert fetch(opened, "nope.h5", index=0).status_code == 404
    (folder / "notes.txt").write_text("hello")
    assert fetch(opened, "notes.txt", index=0).status_code == 415


def test_an_unknown_model_degrades_to_the_data_only(opened: TestClient):
    meta, b = sounding(opened, index=5, model=7)
    assert meta["has_stats"] is False and meta["n_layers"] is None
    assert set(b) == {"d_obs", "d_std", "d_pred"}


def test_requests_leave_the_project_folder_byte_identical(opened: TestClient, folder: Path):
    def listing() -> dict[str, tuple[int, int, bytes]]:
        return {
            p.relative_to(folder).as_posix(): (
                p.stat().st_size,
                p.stat().st_mtime_ns,
                p.read_bytes(),
            )
            for p in sorted(folder.rglob("*"))
            if p.is_file()
        }

    before = listing()
    for index in (0, 20, N - 1):
        assert fetch(opened, index=index, nr=7).status_code == 200
    assert fetch(opened, index=N).status_code == 409
    assert listing() == before


def test_the_openapi_documents_the_binary_route_and_the_header(make_app: MakeApp):
    ok = make_app().openapi()["paths"][URL]["get"]["responses"]["200"]
    assert ok["content"]["application/octet-stream"]["schema"] == {
        "type": "string",
        "format": "binary",
    }
    assert "X-Array-Meta" in ok["headers"]


# -- the real examples (read-only, in place) -------------------------------------------------------------


def listing() -> dict[str, tuple[int, int]]:
    return {
        p.relative_to(EXAMPLES).as_posix(): (p.stat().st_size, p.stat().st_mtime_ns)
        for p in sorted(EXAMPLES.rglob("*"))
        if p.is_file()
    }


@pytest.fixture
def examples_client(make_app: MakeApp, make_client: MakeClient) -> TestClient:
    return open_client(make_app, make_client, EXAMPLES)


def independent_reads(post: Path, index: int, nr: int) -> dict[str, np.ndarray]:
    """What `plot_data_prior_post` reads, written out here with plain h5py (row by row, as the library does)."""
    with h5py.File(post, "r") as f:
        f_data = post.parent / str(f.attrs["f5_data"])
        f_prior = post.parent / str(f.attrs["f5_prior"])
        i_use = f["/i_use"][index, 0:nr].flatten()
        median = f["/M1/Median"][index]
        std = f["/M1/Std"][index]
    with h5py.File(f_data, "r") as fd, h5py.File(f_prior, "r") as fp:
        return {
            "i_use": i_use,
            "d_obs": fd["/D1"]["d_obs"][index],
            "d_std": fd["/D1"]["d_std"][index],
            "d_pred": np.array([fp["D1"][i, :] for i in i_use]),
            "models": np.array([fp["M1"][i, :] for i in i_use]),
            "post_median": median,
            "post_std": std,
            "z": fp["M1"].attrs["x"],
        }


@needs_example
@pytest.mark.parametrize("index", [0, 100, 5000, 11692])
def test_real_blocks_equal_what_the_library_reads(examples_client: TestClient, index: int):
    nr = 60
    rel = EXAMPLE_POST.relative_to(EXAMPLES).as_posix()
    before = listing()
    meta, b = sounding(examples_client, rel, index=index, nr=nr)
    ref = independent_reads(EXAMPLE_POST, index, nr)
    assert meta["data_found"] and meta["prior_found"] and meta["nr_returned"] == nr
    assert meta["n_gates"] == 40 and meta["n_layers"] == 91 and meta["noise_source"] == "d_std"
    for name in ("d_obs", "d_std", "d_pred", "models", "post_median", "post_std", "z"):
        np.testing.assert_allclose(b[name], ref[name].astype("f4"), rtol=0, atol=0, equal_nan=True)
    with h5py.File(EXAMPLE_POST, "r") as f:  # the scalars are the file's own
        assert meta["EV"] == pytest.approx(float(f["EV"][index]), rel=1e-6)
        assert meta["T"] == pytest.approx(float(f["T"][index]), rel=1e-6)
        assert meta["CHI2"] == pytest.approx(float(f["CHI2"][index][0]), rel=1e-6)
        assert meta["line"] == int(f["LINE"][index][0])
    assert listing() == before, "the examples folder must stay byte-identical"


@needs_example
@pytest.mark.parametrize("index", [0, 100, 5000, 11692])
def test_real_log_statistics_are_geometric_mean_and_log10_std(
    examples_client: TestClient, index: int
):
    """`LogMean = exp(mean(ln m))` (model units, not a log value) and `LogStd = std(log10 m)` over the stored
    `i_use` realizations of the PRIOR (all 1000), recomputed here without the route."""
    rel = EXAMPLE_POST.relative_to(EXAMPLES).as_posix()
    meta, b = sounding(examples_client, rel, index=index, nr=500)
    with h5py.File(EXAMPLE_POST, "r") as f:
        ids = np.sort(np.unique(f["i_use"][index]))  # statistics do not depend on the order
        prior = EXAMPLE_POST.parent / str(f.attrs["f5_prior"])
    with h5py.File(prior, "r") as fp:
        m = np.asarray(fp["M1"][ids.tolist()], dtype="f8")
    with h5py.File(EXAMPLE_POST, "r") as f:
        counts = np.bincount(f["i_use"][index], minlength=int(ids.max()) + 1)[ids]
    m = np.repeat(m, counts, axis=0)  # duplicates count as often as they were drawn
    assert m.shape[0] == 1000 and meta["has_log_stats"] and meta["log_base"] == "10"
    np.testing.assert_allclose(b["post_logmean"], np.exp(np.log(m).mean(0)), rtol=2e-5)
    np.testing.assert_allclose(b["post_logstd"], np.log10(m).std(0), rtol=2e-5)
    assert b["post_logmean"].shape == b["post_logstd"].shape == (91,)
    assert (b["post_logmean"] > 0).all() and (b["post_logstd"] >= 0).all()


@needs_example
def test_real_i_use_is_stored_in_sampling_order_not_sorted(examples_client: TestClient):
    """The assumption behind the block order: row i of `d_pred` is `/D1[i_use[index, i]]`, as stored."""
    rel = EXAMPLE_POST.relative_to(EXAMPLES).as_posix()
    with h5py.File(EXAMPLE_POST, "r") as f:
        stored = f["i_use"][100, :200].flatten()
    assert not np.array_equal(stored, np.sort(stored)) and len(set(stored)) < len(stored)
    _, b = sounding(examples_client, rel, index=100, nr=200)
    with h5py.File(EXAMPLE_PRIOR, "r") as fp:
        first = fp["D1"][int(stored[0]), :].astype("f4")
        dup = np.flatnonzero(np.bincount(stored) > 1)[0]
        rows = np.flatnonzero(stored == dup)
    np.testing.assert_array_equal(b["d_pred"][0], first)
    assert len(rows) > 1 and np.array_equal(b["d_pred"][rows[0]], b["d_pred"][rows[1]])


@needs_example
def test_real_blocks_are_the_lines_the_librarys_own_plot_draws(
    examples_client: TestClient, monkeypatch: pytest.MonkeyPatch
):
    """Run `plot_data_prior_post(i_plot=index)` itself (Agg, read-only) and compare its plotted lines."""
    matplotlib = importlib.import_module("matplotlib")
    matplotlib.use("Agg")
    plt = importlib.import_module("matplotlib.pyplot")
    plot = importlib.import_module("integrate.integrate_plot")
    index, nr = 4321, 30
    monkeypatch.chdir(EXAMPLE_POST.parent)  # the library opens f5_data / f5_prior as written
    monkeypatch.setattr(plt, "show", lambda *a, **k: None)
    plot.plot_data_prior_post(str(EXAMPLE_POST), i_plot=index, nr=nr, id=1)
    lines = plt.gcf().axes[0].lines
    plt.close("all")
    # nr wheat prior lines, nr black accepted-realization lines, d_obs, d_obs -/+ 2 d_std
    assert len(lines) == 2 * nr + 3
    _meta, b = sounding(
        examples_client, EXAMPLE_POST.relative_to(EXAMPLES).as_posix(), index=index, nr=nr
    )
    y = [np.asarray(line.get_ydata(), dtype=float) for line in lines]
    np.testing.assert_allclose(np.array(y[nr : 2 * nr]), b["d_pred"], rtol=1e-6)
    np.testing.assert_allclose(y[2 * nr], b["d_obs"], rtol=1e-6)
    np.testing.assert_allclose(y[2 * nr + 1], b["d_obs"] - 2 * b["d_std"], rtol=1e-5, atol=1e-30)
    np.testing.assert_allclose(y[2 * nr + 2], b["d_obs"] + 2 * b["d_std"], rtol=1e-5, atol=1e-30)


@needs_example
def test_real_example_is_quick(examples_client: TestClient):
    rel = EXAMPLE_POST.relative_to(EXAMPLES).as_posix()
    started = time.perf_counter()
    for index in (0, 3000, 9000):
        sounding(examples_client, rel, index=index, nr=500)
    assert time.perf_counter() - started < 30


@needs_samsoe
@pytest.mark.slow
def test_real_samsoe_reads_slices_of_the_big_prior(examples_client: TestClient):
    rel = SAMSOE.relative_to(EXAMPLES).as_posix()
    before = listing()
    started = time.perf_counter()
    for index in (0, 155_819):
        meta, b = sounding(examples_client, rel, index=index, nr=40)
        assert meta["data_found"] and meta["prior_found"] and meta["nr_returned"] == 40
        ref = independent_reads(SAMSOE, index, 40)
        np.testing.assert_array_equal(b["d_pred"], ref["d_pred"].astype("f4"))
        np.testing.assert_array_equal(b["d_obs"], ref["d_obs"].astype("f4"))
    assert time.perf_counter() - started < 120
    assert listing() == before


# ---- the sample of prior data (`d_prior`) ----


def expected_prior_rows(
    root: Path,
    prior: Path,
    index: int,
    nr_prior: int,
    count: int | None = None,
    key: str = "post.h5",
) -> tuple[int, np.ndarray]:
    """The documented derivation, written out: (seed, the PRIOR /D1 rows in draw order, read one by one)."""
    stat = prior.stat()
    seed = post_arrays.prior_sample_seed(key, stat.st_size, stat.st_mtime_ns, index, nr_prior)
    with h5py.File(prior, "r") as f:
        n = f["D1"].shape[0]
        draw = np.random.default_rng(seed).choice(n, size=count or min(nr_prior, n), replace=False)
        return seed, np.array([f["D1"][int(i), :] for i in draw], dtype="f4")


def test_the_prior_sample_is_random_prior_rows_after_all_other_blocks(
    opened: TestClient, folder: Path
):
    i = 13
    meta, b = sounding(opened, index=i, nr=5, nr_prior=12)
    names = [x["name"] for x in meta["blocks"]]
    assert names[-1] == "d_prior" and names[:-1] == [
        "d_obs",
        "d_std",
        "d_pred",
        "models",
        "post_median",
        "post_std",
        "z",
        "post_logmean",
        "post_logstd",
    ]
    assert b["d_prior"].shape == (12, G) and b["d_prior"].dtype == np.float32
    assert meta["nr_prior_returned"] == 12 and meta["prior_sample_source"] == "random"
    seed, rows = expected_prior_rows(folder, folder / "prior.h5", i, 12)
    assert meta["prior_sample_seed"] == seed and 0 <= seed < 2**48
    np.testing.assert_array_equal(b["d_prior"], rows)
    assert len({int(r[0] // 100) for r in b["d_prior"]}) == 12  # distinct prior rows
    assert not np.array_equal(b["d_prior"][:5], b["d_pred"][:5])


def test_the_default_is_100_clipped_to_the_prior_size(opened: TestClient):
    meta, b = sounding(opened, index=2, nr_prior=100)
    assert meta["nr_prior_returned"] == NP and b["d_prior"].shape == (NP, G)
    assert sorted(int(r[0] // 100) for r in b["d_prior"]) == list(range(NP))  # all, shuffled
    response = opened.get(URL, params={"path": "post.h5", "index": 2})  # no nr_prior: 100
    assert decode(response)[0]["nr_prior_returned"] == NP


def test_the_same_request_gives_the_same_sample_others_do_not(opened: TestClient):
    first = sounding(opened, index=4, nr=3, nr_prior=7)
    again = sounding(opened, index=4, nr=3, nr_prior=7)
    assert first[0] == again[0]
    np.testing.assert_array_equal(first[1]["d_prior"], again[1]["d_prior"])
    for other in ({"index": 5, "nr_prior": 7}, {"index": 4, "nr_prior": 8}):
        meta, b = sounding(opened, nr=3, **other)
        assert meta["prior_sample_seed"] != first[0]["prior_sample_seed"]
        assert not np.array_equal(b["d_prior"][:7], first[1]["d_prior"])


@pytest.mark.slow
def test_the_sample_is_the_same_in_another_process(folder: Path):
    code = (
        "import hashlib, sys, pathlib;"
        "from integrate_ui.adapter.post_arrays import explore_sounding;"
        "root = pathlib.Path(sys.argv[1]);"
        "r = explore_sounding(root / 'post.h5', lambda n: root / (n + '.h5') if n == 'data' else root / n,"
        " index=9, nr=2, nr_prior=6, sample_key='post.h5');"
        "print(r.meta.prior_sample_seed, hashlib.sha256(r.body).hexdigest())"
    )
    here = subprocess.run(
        [sys.executable, "-I", "-c", code, str(folder)], capture_output=True, text=True, check=True
    ).stdout
    there = subprocess.run(
        [sys.executable, "-I", "-c", code, str(folder)],
        capture_output=True,
        text=True,
        check=True,
        env={**os.environ, "PYTHONHASHSEED": "12345"},
    ).stdout
    assert here == there and here.split()[0].isdigit()


def test_a_changed_prior_file_or_path_changes_the_sample(opened: TestClient, folder: Path):
    before = sounding(opened, index=4, nr_prior=6)[0]["prior_sample_seed"]
    prior = folder / "prior.h5"
    stat = prior.stat()
    os.utime(prior, ns=(stat.st_atime_ns, stat.st_mtime_ns + 1_000_000))
    assert sounding(opened, index=4, nr_prior=6)[0]["prior_sample_seed"] != before
    assert post_arrays.prior_sample_seed("a.h5", 1, 2, 3, 4) != post_arrays.prior_sample_seed(
        "b.h5", 1, 2, 3, 4
    )
    assert post_arrays.prior_sample_seed("a.h5", 1, 2, 3, 4) == post_arrays.prior_sample_seed(
        "a.h5", 1, 2, 3, 4
    )


def test_a_posterior_in_a_subfolder_keys_the_sample_on_its_project_relative_path(
    make_app: MakeApp, make_client: MakeClient, tmp_path: Path
):
    root = tmp_path / "proj"
    (root / "sub").mkdir(parents=True)
    manifest(root)
    make_trio(root / "sub")
    client = open_client(make_app, make_client, root)
    _meta, b = sounding(client, "sub/post.h5", index=1, nr_prior=5)
    _, rows = expected_prior_rows(root, root / "sub" / "prior.h5", 1, 5, key="sub/post.h5")
    np.testing.assert_array_equal(b["d_prior"], rows)


def test_no_sample_requested_means_no_block(opened: TestClient):
    meta, b = sounding(opened, index=1, nr_prior=0)
    assert "d_prior" not in b and meta["nr_prior_returned"] == 0
    assert meta["prior_sample_seed"] is None and meta["prior_sample_source"] is None
    assert meta["prior_found"] is True


def test_the_sample_is_clipped_to_the_body_size_cap(
    opened: TestClient, monkeypatch: pytest.MonkeyPatch
):
    monkeypatch.setattr(post_arrays, "MAX_SOUNDING_ELEMENTS", 3 * (G + L) + 4 * G + 1)
    meta, b = sounding(opened, index=1, nr=3, nr_prior=10)
    assert meta["nr_returned"] == 3 and meta["nr_prior_returned"] == 4
    assert b["d_prior"].shape == (4, G)
    capped = ("d_pred", "models", "d_prior")  # what the cap counts
    assert sum(b[n].size for n in capped) <= 3 * (G + L) + 4 * G + 1
    monkeypatch.setattr(post_arrays, "MAX_SOUNDING_ELEMENTS", 3 * (G + L))  # nothing left
    meta, b = sounding(opened, index=1, nr=3, nr_prior=10)
    assert "d_prior" not in b and meta["nr_prior_returned"] == 0


def test_missing_prior_file_has_no_sample(opened: TestClient, folder: Path):
    (folder / "prior.h5").unlink()
    meta, b = sounding(opened, index=1, nr_prior=10)
    assert meta["prior_found"] is False and "d_prior" not in b and meta["nr_prior_returned"] == 0
    assert meta["prior_sample_seed"] is None


def test_a_prior_without_d1_or_of_another_width_has_no_sample(opened: TestClient, folder: Path):
    with h5py.File(folder / "prior.h5", "a") as f:
        data = f["D1"][...]
        del f["D1"]
    meta, b = sounding(opened, index=1, nr_prior=10)
    assert "d_prior" not in b and meta["nr_prior_returned"] == 0 and meta["prior_found"] is True
    with h5py.File(folder / "prior.h5", "a") as f:
        f["D1"] = np.hstack([data, data[:, :1]])  # G + 1 gates, d_obs has G
    meta, b = sounding(opened, index=1, nr_prior=10)
    assert "d_prior" not in b and meta["nr_prior_returned"] == 0
    assert meta["prior_sample_seed"] is None and meta["prior_found"] is True


def test_without_a_data_file_the_sample_has_the_width_of_the_prior(
    opened: TestClient, folder: Path
):
    (folder / "data.h5").unlink()
    meta, b = sounding(opened, index=1, nr_prior=5)
    assert meta["data_found"] is False and b["d_prior"].shape == (5, G)


def test_the_sample_is_independent_of_the_posterior_realizations(opened: TestClient):
    a = sounding(opened, index=1, nr=2, nr_prior=5)[1]["d_prior"]
    b = sounding(opened, index=1, nr=8, nr_prior=5)[1]["d_prior"]
    np.testing.assert_array_equal(a, b)


def test_the_sample_reads_only_nr_prior_rows(opened: TestClient, monkeypatch: pytest.MonkeyPatch):
    sizes: list[int] = []
    real = h5py.Dataset.__getitem__

    def recording(self: h5py.Dataset, args: object):
        result = real(self, args)
        if self.name == "/D1" and self.file.filename.endswith("prior.h5"):
            sizes.append(len(result))
        return result

    monkeypatch.setattr(h5py.Dataset, "__getitem__", recording)
    sounding(opened, index=1, nr=1, nr_prior=9)
    assert max(sizes) <= 9


@needs_example
@pytest.mark.parametrize("index", [0, 7000])
def test_real_prior_sample_equals_direct_reads_with_the_documented_seed(
    examples_client: TestClient, index: int
):
    rel = EXAMPLE_POST.relative_to(EXAMPLES).as_posix()
    started = time.perf_counter()
    meta, b = sounding(examples_client, rel, index=index, nr=100, nr_prior=100)
    elapsed = time.perf_counter() - started
    seed, rows = expected_prior_rows(EXAMPLES, EXAMPLE_PRIOR, index, 100, key=rel)
    assert meta["nr_prior_returned"] == 100 and meta["prior_sample_seed"] == seed
    np.testing.assert_array_equal(b["d_prior"], rows)
    assert b["d_prior"].shape == (100, meta["n_gates"]) and elapsed < 10


@needs_samsoe
def test_real_samsoe_prior_sample_is_quick_and_equals_direct_reads(examples_client: TestClient):
    rel = SAMSOE.relative_to(EXAMPLES).as_posix()
    with h5py.File(SAMSOE, "r") as f:
        prior = SAMSOE.parent / str(f.attrs["f5_prior"])
    before = listing()
    started = time.perf_counter()
    _meta, b = sounding(examples_client, rel, index=70_000, nr=1, nr_prior=100)
    assert time.perf_counter() - started < 20
    _, rows = expected_prior_rows(EXAMPLES, prior, 70_000, 100, key=rel)
    np.testing.assert_array_equal(b["d_prior"], rows)
    assert listing() == before


# ---- the colour scale follows the PRIOR: the map as plot_feature_2d (`h5_get_clim_cmap(PRIOR, '/M<k>')`), the
# section and the sounding beside it as plot_profile_continuous ----

PALETTE = np.array([[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]])  # (3, n_colours)


def set_prior_colours(
    folder: Path, *, clim: bool = False, cmap: bool = False, model: str = "M1"
) -> None:
    with h5py.File(folder / "prior.h5", "a") as f:
        if clim:
            f[model].attrs["clim"] = np.array([0.1, 2600.0])
        if cmap:
            f[model].attrs["cmap"] = PALETTE


def colour_view(client: TestClient) -> dict[str, dict]:
    """The colour fields of the three routes for M1 (sounding, map of Median, section of Median)."""
    out = {"sounding": sounding(client, index=3)[0]}
    out["map"] = map_array(map_fetch(client, "map", model=1, stat="Median", layer=2))[0]
    out["section"] = map_array(map_fetch(client, "section", line=1, model=1, stat="Median"))[0]
    return out


FLAGS = ("colour_defined_in_prior", "clim_defined", "cmap_defined")


def resistivity_lut() -> tuple[list[float], list[str]]:
    """Limits and 256-colour lut of the library's `get_colormap_and_limits('resistivity')`."""
    cmap, clim = importlib.import_module("integrate.integrate_plot").get_colormap_and_limits(
        "resistivity"
    )
    to_hex = importlib.import_module("matplotlib.colors").to_hex
    return [float(v) for v in np.ravel(clim)], [to_hex(c) for c in cmap(np.linspace(0, 1, 256))]


def test_a_prior_without_clim_and_cmap_is_flagged_as_the_library_default(opened: TestClient):
    views = colour_view(opened)
    for name, meta in views.items():
        assert [meta[k] for k in FLAGS] == [False, False, False], name
        assert meta["colour_rule"] == "library_default", name
        assert meta["log"] is True and len(meta["lut"]) == 256, name
    # all three take the defaults of get_colormap_and_limits('resistivity') (the map: not h5_get_clim_cmap's jet
    # and [10, 500]), LogNorm
    clim, lut = resistivity_lut()
    meta = views["map"]
    assert meta["clim"] == clim == [0.1, 2600.0] and meta["lut"] == lut
    assert meta["colour_source"].startswith("h5_get_clim_cmap(PRIOR, '/M1')")
    for name in ("section", "sounding"):
        meta = views[name]
        assert meta["clim"] == clim == [0.1, 2600.0] and meta["lut"] == lut, name
        assert meta["colour_source"] == (
            "plot_profile_continuous: clim get_colormap_and_limits('resistivity'), "
            "cmap get_colormap_and_limits('resistivity'), LogNorm"
        ), name
    colour_keys = ("clim", "log", "cmap", "lut", "colour_source", "colour_rule", *FLAGS)
    assert [views["sounding"][k] for k in colour_keys] == [views["section"][k] for k in colour_keys]


@pytest.mark.parametrize(
    ("clim", "cmap"), [(True, False), (False, True), (True, True)], ids=["clim", "cmap", "both"]
)
def test_the_scale_defined_in_the_prior_is_followed_by_all_three_routes(
    opened: TestClient, folder: Path, clim: bool, cmap: bool
):
    set_prior_colours(folder, clim=clim, cmap=cmap)
    views = colour_view(opened)
    default_clim, default_lut = resistivity_lut()
    for name, meta in views.items():
        assert meta["colour_defined_in_prior"] is True, name
        assert (meta["clim_defined"], meta["cmap_defined"]) == (clim, cmap), name
        assert meta["log"] is True, name
        assert meta["colour_rule"] == ("prior_attrs" if clim else "library_default"), name
    meta = views["map"]  # each attribute of the PRIOR, else the resistivity default for that part
    assert meta["clim"] == ([0.1, 2600.0] if clim else default_clim)
    assert meta["colour_source"].startswith("h5_get_clim_cmap(PRIOR, '/M1')")
    if not cmap:
        assert meta["lut"] == default_lut
    # plot_profile_continuous (the section, and the sounding beside it): each attribute of the PRIOR, else the
    # resistivity default for that part
    for name in ("section", "sounding"):
        meta = views[name]
        assert meta["clim"] == ([0.1, 2600.0] if clim else default_clim), name
        assert meta["colour_source"].startswith("plot_profile_continuous: "), name
        if cmap:
            assert meta["lut"] == views["map"]["lut"], name
            assert meta["lut"][0] == "#ff0000" and meta["lut"][-1] == "#0000ff", name
        else:
            assert meta["lut"] == default_lut, name
    colour_keys = ("clim", "log", "cmap", "lut", "colour_source", "colour_rule", *FLAGS)
    assert [views["sounding"][k] for k in colour_keys] == [views["section"][k] for k in colour_keys]


def test_without_a_prior_the_fallback_is_said_and_nothing_is_defined(
    opened: TestClient, folder: Path
):
    (folder / "prior.h5").unlink()
    meta = sounding(opened, index=3)[0]
    assert meta["prior_found"] is False and [meta[k] for k in FLAGS] == [False] * 3
    assert meta["colour_source"].startswith("get_colormap_and_limits('default')")
    assert meta["colour_source"].endswith("no PRIOR found")
    assert meta["clim"][0] < meta["clim"][1] and isinstance(meta["log"], bool)
    assert meta["cmap"] == "default" and len(meta["lut"]) == 256
    for kind, query in (("map", {"layer": 2}), ("section", {"line": 1})):
        m = map_array(map_fetch(opened, kind, model=1, stat="Median", **query))[0]
        assert [m[k] for k in FLAGS] == [False] * 3 and m["colour_source"].endswith(
            "no PRIOR found"
        )


def test_an_unusable_clim_in_the_prior_is_not_reported_as_defined(opened: TestClient, folder: Path):
    with h5py.File(folder / "prior.h5", "a") as f:
        f["M1"].attrs["clim"] = np.array([5.0, 5.0])
    views = colour_view(opened)
    for name, meta in views.items():
        assert [meta[k] for k in FLAGS] == [False] * 3, name
    assert views["map"]["colour_source"].endswith("the PRIOR's colours are not usable")
    # plot_profile_continuous (the section and the sounding): a clim LogNorm cannot use gives the default limits
    clim, lut = resistivity_lut()
    for name in ("section", "sounding"):
        assert (views[name]["clim"], views[name]["lut"]) == (clim, lut), name
        assert views[name]["colour_source"].startswith("plot_profile_continuous: "), name


@needs_example
def test_real_example_prior_defines_no_colours_so_the_library_default_shows(
    examples_client: TestClient,
):
    rel = EXAMPLE_POST.relative_to(EXAMPLES).as_posix()
    meta = sounding(examples_client, rel, index=100)[0]
    assert [meta[k] for k in FLAGS] == [False] * 3
    # the sounding follows the section (plot_profile_continuous: the resistivity default, LogNorm)
    clim, lut = resistivity_lut()
    assert (meta["clim"], meta["lut"], meta["log"]) == (clim, lut, True)
    # the map takes the same default (not h5_get_clim_cmap's jet and [10, 500])
    m = map_array(map_fetch(examples_client, "map", rel, model=1, stat="Median", layer=3))[0]
    assert (m["clim"], m["lut"], m["log"], m["colour_defined_in_prior"]) == (clim, lut, True, False)
