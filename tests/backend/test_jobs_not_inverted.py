"""Decision jobs and the 3D view on a POST of a subset run (ADR-0015, design inversion-rejection §8).

Soundings "not inverted in this run" have `/i_use` rows of random prior realizations; the jobs must leave them out.
The fixture (`inversion_fixtures.make_subset_trio`) gives those soundings realizations that WOULD count (P = 1, a
thickness of 55 m), so any leak shows: the query summary, the map, the coherent area, the volumes, the decision
record and the Voronoi columns are checked against direct library calls on the inverted soundings only. Both ways
of deciding are run: the integrate-ui provenance's recorded subset, and the non-finite `/T` fallback. The recorder
fixture of `test_explore_api` (no path, library or traceback text in any response) is active.
"""

import importlib
import json
import os
from collections.abc import Callable
from pathlib import Path

import h5py
import numpy as np
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from integrate_ui.adapter.library_calls import voronoi_call
from integrate_ui.adapter.query_job import estimate_seconds
from integrate_ui.jobs.models import QuerySpec, Voronoi3dParams
from inversion_fixtures import (
    SUB_HIGH,
    SUB_INVERTED,
    SUB_METRIC,
    SUB_N,
    SUB_NOT_INVERTED,
    SUB_QUERY,
    SUB_SEED,
    make_subset_trio,
    sub_id,
)
from test_explore_api import (  # noqa: F401 - the autouse recorder fixture must be visible here
    manifest,
    no_secret_in_any_response,
)
from test_jobs_query import wait

MakeApp = Callable[..., FastAPI]
MakeClient = Callable[..., TestClient]
POST = "POST_sub.h5"
K = len(SUB_NOT_INVERTED)
INVERTED = np.zeros(SUB_N, dtype=bool)
INVERTED[SUB_INVERTED] = True
NOTHING_INVERTED = {"detail": "no sounding was inverted in this run"}
SEED_NOT_INVERTED = {"detail": "the seed was not inverted in this run"}
PERCENTILES = [10.0, 50.0, 90.0]


@pytest.fixture(params=[True, False], ids=["provenance", "T"])
def folder(request: pytest.FixtureRequest, tmp_path: Path) -> Path:
    root = tmp_path / "proj"
    root.mkdir()
    manifest(root)
    make_subset_trio(root, record=request.param)
    return root


@pytest.fixture
def opened(make_app: MakeApp, make_client: MakeClient, folder: Path) -> TestClient:
    client = make_client(make_app())
    assert client.post("/api/project/open", json={"path": str(folder)}).status_code == 200
    return client


def done(client: TestClient, body: dict) -> dict:
    response = client.post("/api/jobs", json=body)
    assert response.status_code == 200, response.text
    status = wait(client, response.json()["id"], 120)
    assert status["state"] == "done", status
    return status


def query_body() -> dict:
    return {"kind": "query", "path": POST, "query": SUB_QUERY}


def library(folder: Path) -> object:
    os.chdir(folder)  # the library opens `f5_prior` relative to the working directory
    return importlib.import_module("integrate")


def coordinates(folder: Path) -> tuple[np.ndarray, np.ndarray]:
    with h5py.File(folder / POST) as f:
        return f["UTMX"][:], f["UTMY"][:]


@pytest.fixture
def home(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.chdir(Path.cwd())  # `library` changes the directory: restore it after the test


# -- the probability query ---------------------------------------------------------------------------------------


@pytest.mark.slow
def test_the_query_leaves_the_not_inverted_soundings_out(
    opened: TestClient, folder: Path, home: None
):
    estimate = opened.post("/api/jobs/estimate", json=query_body())
    assert estimate.status_code == 200, estimate.text
    assert estimate.json()["n_not_inverted"] == K
    status = done(opened, query_body())
    result = status["result"]
    assert result["n"] == SUB_N and result["n_not_inverted"] == K
    # the library's P on the inverted soundings only: 1 in SUB_HIGH, 0 elsewhere
    p_all, _ = library(folder).query(str(folder / POST), SUB_QUERY)
    assert p_all[SUB_NOT_INVERTED].min() == 1.0  # they WOULD count
    p = np.asarray(p_all)[INVERTED]
    assert result["mean"] == pytest.approx(p.mean()) == pytest.approx(len(SUB_HIGH) / len(p))
    assert result["n_above_half"] == len(SUB_HIGH)
    assert (result["min"], result["max"]) == (0.0, 1.0)
    assert sum(result["histogram"]) == len(SUB_INVERTED)
    assert result["histogram"][-1] == len(SUB_HIGH)
    served = opened.get(f"/api/jobs/{status['id']}/map")
    assert served.status_code == 200
    meta = json.loads(served.headers["x-array-meta"])
    values = np.frombuffer(served.content, "<f4").reshape(meta["shape"])[2]
    assert meta["stride"] == 1
    assert np.isnan(values[SUB_NOT_INVERTED]).all()
    np.testing.assert_array_equal(values[INVERTED], p)


def test_the_estimate_counts_the_inverted_soundings_and_times_the_whole_file(opened: TestClient):
    estimate = opened.post("/api/jobs/estimate", json=query_body())
    assert estimate.status_code == 200, estimate.text
    e = estimate.json()
    # the soundings that get a P; the file has n_soundings + n_not_inverted
    assert e["n_soundings"] == len(SUB_INVERTED) == SUB_N - K and e["n_not_inverted"] == K
    # the library's `query` still evaluates every `/i_use` row: the seconds are those of the whole file
    spec = QuerySpec.model_validate(SUB_QUERY)
    nbytes = e["prior_bytes"] + e["post_bytes"]
    seconds = estimate_seconds(SUB_N, e["n_post"], e["n_layers"], spec, nbytes)
    assert (e["seconds_min"], e["seconds_max"]) == pytest.approx(seconds)
    voronoi = opened.post("/api/jobs/estimate", json=voronoi_body(stride=1)).json()
    assert voronoi["n_soundings"] == SUB_N - K and voronoi["n_not_inverted"] == K


# -- the coherent area ---------------------------------------------------------------------------------------------


@pytest.mark.slow
def test_a_region_never_grows_into_not_inverted_soundings(
    opened: TestClient, folder: Path, home: None
):
    query = done(opened, query_body())["id"]
    status = done(opened, {"kind": "region", "parent": query, "p_min": 0.5, "seed_index": SUB_SEED})
    region = status["region_result"]
    assert region["n_not_inverted"] == K and region["n"] == len(SUB_HIGH)
    served = opened.get(f"/api/jobs/{status['id']}/region")
    mask = np.frombuffer(served.content, np.uint8).astype(bool)
    assert sorted(np.flatnonzero(mask)) == sorted(SUB_HIGH)
    # the library on the same P with NaN where not inverted; with them counted it would be larger
    ig = library(folder)
    x, y = coordinates(folder)
    p_all, _ = ig.query(str(folder / POST), SUB_QUERY)
    p = np.where(INVERTED, p_all, np.nan)
    direct = ig.find_coherent_area(x, y, p, p_min=0.5, seed_index=SUB_SEED)
    np.testing.assert_array_equal(mask, direct["mask"])
    assert region["area_m2"] == pytest.approx(direct["area"])
    leaky = ig.find_coherent_area(x, y, p_all, p_min=0.5, seed_index=SUB_SEED)
    assert leaky["mask"][SUB_NOT_INVERTED].any()
    # the default seed (the highest P) is an inverted sounding too
    default = done(opened, {"kind": "region", "parent": query, "p_min": 0.5})["region_result"]
    assert default["n"] == len(SUB_HIGH) and INVERTED[default["seed"]]


def test_a_seed_on_a_not_inverted_sounding_is_refused(opened: TestClient):
    status = done(opened, query_body())
    body = {"kind": "region", "parent": status["id"], "p_min": 0.5}
    for route in ("/api/jobs/estimate", "/api/jobs"):
        refused = opened.post(route, json={**body, "seed_index": sub_id(3, 3)})
        assert (refused.status_code, refused.json()) == (409, SEED_NOT_INVERTED)


# -- the volumes -------------------------------------------------------------------------------------------------


def volume_body(parent: str, region: dict) -> dict:
    return {
        "kind": "volume",
        "parent": parent,
        "metric": SUB_METRIC,
        "percentiles": PERCENTILES,
        "region": region,
    }


@pytest.mark.slow
def test_volumes_leave_the_not_inverted_soundings_of_a_lasso_out(
    opened: TestClient, folder: Path, home: None
):
    query = done(opened, query_body())["id"]
    interior = [sub_id(ix, iy) for iy in (2, 3, 4) for ix in (1, 2, 3, 4)]
    lasso = done(opened, volume_body(query, {"indices": interior}))
    volume = lasso["volume_result"]
    inside = [i for i in interior if INVERTED[i]]
    assert volume["n_not_inverted"] == len(interior) - len(inside) == 6
    assert volume["n_in_region"] == len(inside) == len(SUB_HIGH)
    # the library: the percentiles and the scaffold's cell areas, summed over the inverted soundings only
    ig = library(folder)
    x, y = coordinates(folder)
    pct, _ = ig.query(str(folder / POST), {"metric": SUB_METRIC, "percentiles": PERCENTILES})
    cell_area = ig.find_coherent_area(x, y, np.ones(SUB_N), p_min=2.0)["cell_area"]
    mask = np.zeros(SUB_N, dtype=bool)
    mask[inside] = True
    expected = ig.region_volumes(pct, {"mask": mask, "cell_area": cell_area})
    np.testing.assert_allclose(volume["volumes_m3"], expected)
    assert volume["area_m2"] == pytest.approx(cell_area[inside].sum())
    assert expected[1] > 0 and pct[SUB_NOT_INVERTED].min() > 0  # they WOULD add volume
    # over a region job: the region already has none of them
    region = done(opened, {"kind": "region", "parent": query, "p_min": 0.5, "seed_index": SUB_SEED})
    over = done(opened, volume_body(region["id"], {"from_region_job": region["id"]}))
    assert over["volume_result"]["n_not_inverted"] == 0
    assert over["volume_result"]["n_in_region"] == len(SUB_HIGH)
    # the decision record says it
    record = opened.post(
        "/api/decision/record",
        json={"query_job": query, "region_job": region["id"], "volume_job": over["id"]},
    )
    assert record.status_code == 200, record.text
    assert record.json()["probability"]["n_not_inverted"] == K
    assert f"{K} of {SUB_N} soundings were not inverted in this run" in record.json()["markdown"]
    lasso_record = opened.post(
        "/api/decision/record", json={"query_job": query, "volume_job": lasso["id"]}
    ).json()
    assert "6 soundings of the region were not inverted in this run" in lasso_record["markdown"]


# -- percentile jobs (the Ask tab, ADR-0018) ------------------------------------------------------------------------


@pytest.mark.slow
def test_percentiles_leave_the_not_inverted_soundings_out(
    opened: TestClient, folder: Path, home: None
):
    body = {"kind": "percentile", "path": POST, "metric": SUB_METRIC, "percentiles": PERCENTILES}
    estimate = opened.post("/api/jobs/estimate", json=body).json()
    assert estimate["n_soundings"] == SUB_N - K and estimate["n_not_inverted"] == K
    status = done(opened, body)
    result = status["percentile_result"]
    assert result["n"] == SUB_N and result["n_not_inverted"] == K
    # the library's percentiles on the inverted soundings only (the summaries never see the others)
    query = {"metric": SUB_METRIC, "percentiles": PERCENTILES}
    pct = np.asarray(library(folder).query(str(folder / POST), query)[0])
    assert pct[SUB_NOT_INVERTED].min() > 0  # they WOULD count
    kept = pct[INVERTED]
    for j, stats in enumerate(result["stats"]):
        assert stats["min"] == pytest.approx(kept[:, j].min())
        assert stats["max"] == pytest.approx(kept[:, j].max())
        assert stats["mean"] == pytest.approx(kept[:, j].mean())
        assert stats["median"] == pytest.approx(np.median(kept[:, j]))
    assert result["clim"] == pytest.approx([kept.min(), kept.max()])
    for j, p in enumerate(PERCENTILES):
        served = opened.get(f"/api/jobs/{status['id']}/map", params={"percentile": p})
        assert served.status_code == 200
        meta = json.loads(served.headers["x-array-meta"])
        values = np.frombuffer(served.content, "<f4").reshape(meta["shape"])[2]
        assert np.isnan(values[SUB_NOT_INVERTED]).all()
        np.testing.assert_allclose(values[INVERTED], kept[:, j], rtol=1e-6)
        assert meta["clim"] == pytest.approx(result["clim"])


# -- the 3D view ---------------------------------------------------------------------------------------------------


def voronoi_body(**kw: object) -> dict:
    return {"kind": "voronoi3d", "path": POST, "model": 1, "stat": "Median", **kw}


@pytest.mark.slow
@pytest.mark.parametrize("stride", [1, 4])
def test_the_3d_columns_skip_not_inverted_soundings(
    opened: TestClient, folder: Path, stride: int, home: None
):
    selected = np.arange(SUB_N)[::stride]
    ii = selected[INVERTED[selected]]
    skipped = int((~INVERTED[selected]).sum())
    assert skipped > 0
    estimate = opened.post("/api/jobs/estimate", json=voronoi_body(stride=stride)).json()
    assert estimate["n_not_inverted"] == K
    assert estimate["voronoi3d"]["n_columns"] == ii.size
    status = done(opened, voronoi_body(stride=stride))
    result = status["voronoi3d_result"]
    assert result["n_columns"] == ii.size and result["n_not_inverted"] == skipped
    call = voronoi_call(Voronoi3dParams(model=1, stat="Median", stride=stride), SUB_N, True).text()
    assert status["library_calls"] == [call]
    step = f"[::{stride}]" if stride > 1 else ""
    assert f"ii=np.arange({SUB_N}){step}[inverted{step}]" in call
    served = opened.get(f"/api/jobs/{status['id']}/voronoi3d")
    assert served.status_code == 200
    meta = json.loads(served.headers["x-array-meta"])
    assert meta["n_not_inverted"] == skipped and meta["library_call"] == call
    at = next(b for b in meta["blocks"] if b["name"] == "sounding")
    sounding = np.frombuffer(served.content, "<u4", count=at["shape"][0], offset=at["offset_bytes"])
    np.testing.assert_array_equal(sounding, ii)
    # golden: the library's columns of the inverted soundings
    columns = library(folder).post_to_voronoi_columns(
        str(folder / POST),
        ii=ii,
        im=1,
        key="Median",
        f_data_h5=str(folder / "DATA.h5"),
        f_prior_h5=str(folder / "PRIOR.h5"),
    )
    np.testing.assert_array_equal(columns["sounding"], sounding)
    values = next(b for b in meta["blocks"] if b["name"] == "values")
    served_values = np.frombuffer(
        served.content, "<f4", count=int(np.prod(values["shape"])), offset=values["offset_bytes"]
    ).reshape(values["shape"])
    np.testing.assert_array_equal(served_values, columns["values"].astype("<f4"))


# -- a posterior with no inverted sounding --------------------------------------------------------------------------


@pytest.fixture
def nothing_inverted(make_app: MakeApp, make_client: MakeClient, tmp_path: Path) -> TestClient:
    root = tmp_path / "none"
    root.mkdir()
    manifest(root)
    make_subset_trio(root, record=False)
    with h5py.File(root / POST, "a") as f:
        f["T"][...] = np.nan
    client = make_client(make_app())
    assert client.post("/api/project/open", json={"path": str(root)}).status_code == 200
    return client


@pytest.mark.parametrize(
    "body",
    [
        query_body(),
        voronoi_body(),
    ],
    ids=["query", "voronoi3d"],
)
def test_a_posterior_with_no_inverted_sounding_is_refused(nothing_inverted: TestClient, body: dict):
    for route in ("/api/jobs/estimate", "/api/jobs"):
        refused = nothing_inverted.post(route, json=body)
        assert (refused.status_code, refused.json()) == (409, NOTHING_INVERTED)
