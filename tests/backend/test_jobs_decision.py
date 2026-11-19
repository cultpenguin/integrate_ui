"""HTTP tests for region and volume jobs and the decision record (plan "Decision, slice 1", Task 2).

A synthetic posterior on a regular grid (9 x 7 soundings, 10 m apart) whose probability P is 1 in a block of 12
soundings and in one isolated sounding, 0 elsewhere, makes the coherent area, the mask, the area and the volumes
hand-computable. They are also compared with direct library calls and an independent numpy recomputation of
`region_volumes`. The real discrete fixture and `POST_type0.h5` (read in place) are compared with direct library
calls. The recorder fixture of `test_explore_api` (no path, library or traceback text in any response) is active.
"""

import importlib
import json
import os
import re
import time
from collections.abc import Callable
from pathlib import Path

import h5py
import numpy as np
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from integrate_ui.adapter import query_job, query_worker
from integrate_ui.adapter.library import library_info
from integrate_ui.jobs.models import QueryMetric, RegionJobRequest, VolumeJobRequest
from test_explore_api import (  # noqa: F401 - the autouse recorder fixture must be visible here
    EXAMPLE_POST,
    manifest,
    needs_example,
    no_secret_in_any_response,
)
from test_explore_discrete import (  # noqa: F401 - session fixture building the real discrete fixture
    listing,
    needs_library_files,
    real,
    real_dir,
)
from test_jobs_query import (  # noqa: F401 - helpers and the fake-worker fixture
    CONSTANT_422,
    FAKE_DONE,
    NO_UNIT,
    NOT_FOUND,
    NOT_POSTERIOR,
    SLEEPER,
    cons,
    q,
    start,
    until,
    wait,
)

MakeApp = Callable[..., FastAPI]
MakeClient = Callable[..., TestClient]
NX, NY, NP = 9, 7, 4
N = NX * NY
NO_RESULT = {"detail": "the job has no result"}
ID = "0123456789abcdef"


def sid(ix: int, iy: int) -> int:
    return iy * NX + ix


BLOCK = [sid(ix, iy) for iy in (2, 3, 4) for ix in (2, 3, 4, 5)]  # 12 soundings with P = 1
ISLAND = sid(7, 1)  # P = 1, not connected to the block; the first maximum of P, so the default seed
HIGH = [*BLOCK, ISLAND]
SEED = sid(3, 3)
RING = sid(0, 3)  # on the outer ring of the survey: the library's edge filter drops it
LOW_ROW, HIGH_ROW = [0, 0, 0, 0], [1, 2, 3, 3]
# realizations of M2 (4 layers of 10 m): class 2 thickness in 0-30 m is 0, 10, 20, 30 m
M2 = np.array([[1, 1, 1, 1], [2, 1, 1, 1], [2, 2, 1, 1], [2, 2, 2, 1]])
THICKNESS = np.array([0.0, 10.0, 20.0, 30.0])
PCT = np.percentile(THICKNESS[HIGH_ROW], [5, 50, 95])  # [11.5, 25, 30] for a high sounding
CLASS2 = cons(thickness_threshold=5.0, depth_min=0.0, depth_max=30.0)  # P = 1 in HIGH
CLASS2_15 = cons(thickness_threshold=15.0, depth_min=0.0, depth_max=30.0)  # P = 0.75 in HIGH
METRIC = {
    "im": 2,
    "classes": [2],
    "thickness_mode": "cumulative",
    "depth_min": 0.0,
    "depth_max": 30.0,
}


def make_grid(root: Path, name: str = "post.h5") -> None:
    i = np.arange(N)
    with h5py.File(root / name, "w") as f:
        f["UTMX"] = (1000.0 + 10 * (i % NX))[:, None]
        f["UTMY"] = (2000.0 + 10 * (i // NX))[:, None]
        f["LINE"] = (1.0 + i // NX)[:, None]
        f["EV"] = -i.astype(float)
        f["i_use"] = np.array([HIGH_ROW if k in HIGH else LOW_ROW for k in i], dtype="i8")
        f.attrs["f5_prior"] = "prior.h5"
        f.attrs["f5_data"] = "elsewhere/data.h5"
    if not (root / "prior.h5").exists():
        with h5py.File(root / "prior.h5", "w") as f:
            ds = f.create_dataset("M2", data=M2.astype("f8"))
            ds.attrs["x"] = 10.0 * np.arange(5)
            ds.attrs["is_discrete"] = 1


@pytest.fixture
def folder(tmp_path: Path) -> Path:
    root = tmp_path / "proj"
    root.mkdir()
    manifest(root)
    make_grid(root)
    return root


@pytest.fixture
def app(make_app: MakeApp) -> FastAPI:
    return make_app()


@pytest.fixture
def opened(app: FastAPI, make_client: MakeClient, folder: Path) -> TestClient:
    client = make_client(app)
    assert client.post("/api/project/open", json={"path": str(folder)}).status_code == 200
    return client


JSON = {"content-type": "application/json"}


def submit(client: TestClient, body: dict):
    return client.post("/api/jobs", json=body)


def finish(client: TestClient, body: dict) -> dict:
    response = submit(client, body)
    assert response.status_code == 200, response.text
    return wait(client, response.json()["id"], 120)


def done(client: TestClient, body: dict) -> dict:
    status = finish(client, body)
    assert status["state"] == "done", status
    return status


def query_job_of(client: TestClient, constraint: dict = CLASS2, path: str = "post.h5") -> str:
    return done(client, {"kind": "query", "path": path, "query": q(constraint)})["id"]


def region_body(parent: str, p_min: float = 1.0, **kw: object) -> dict:
    return {"kind": "region", "parent": parent, "p_min": p_min, **kw}


def volume_body(parent: str, region: dict, **kw: object) -> dict:
    return {"kind": "volume", "parent": parent, "metric": METRIC, "region": region, **kw}


def mask_of(client: TestClient, job_id: str) -> tuple[dict, np.ndarray]:
    response = client.get(f"/api/jobs/{job_id}/region")
    assert response.status_code == 200 and response.headers["cache-control"] == "no-store"
    meta = json.loads(response.headers["x-array-meta"])
    return meta, np.frombuffer(response.content, np.uint8)


@pytest.fixture
def queried(opened: TestClient) -> str:
    return query_job_of(opened)


# -- the probability (histogram) -----------------------------------------------------------------------------


@pytest.mark.slow
def test_the_probability_summary_has_a_histogram(opened: TestClient, queried: str):
    result = opened.get(f"/api/jobs/{queried}").json()["result"]
    assert result["histogram"] == [N - len(HIGH)] + [0] * 18 + [
        len(HIGH)
    ]  # P = 1 lands in the last bin
    assert result["n_above_half"] == len(HIGH) and result["mean"] == pytest.approx(13 / 63)
    quarter = query_job_of(opened, CLASS2_15)
    histogram = opened.get(f"/api/jobs/{quarter}").json()["result"]["histogram"]
    assert histogram[15] == len(HIGH) and sum(histogram) == N  # 0.75 is in [0.75, 0.80)


# -- region jobs -----------------------------------------------------------------------------------------------


def direct_region(folder: Path, p: np.ndarray, **kwargs: object) -> dict:
    ig = importlib.import_module("integrate")
    with h5py.File(folder / "post.h5") as f:
        return ig.find_coherent_area(f["UTMX"][:], f["UTMY"][:], p, **kwargs)


def p_of(opened: TestClient, job_id: str) -> np.ndarray:
    served = opened.get(f"/api/jobs/{job_id}/map")
    meta = json.loads(served.headers["x-array-meta"])
    return np.frombuffer(served.content, "<f4").reshape(meta["shape"])[2].astype(float)


@pytest.mark.slow
def test_a_coherent_area_from_a_seed_is_the_block(opened: TestClient, queried: str, folder: Path):
    status = done(opened, region_body(queried, 1.0, seed_index=SEED))
    assert status["kind"] == "region" and status["parent"] == queried
    assert status["progress"] == {
        "done": 1,
        "total": 1,
        "fraction": 1.0,
        "indeterminate": True,
        **NO_UNIT,
    }
    assert status["library_calls"] == ["ig.find_coherent_area(X, Y, P, p_min=1.0, seed_index=30)"]
    result = status["region_result"]
    assert (result["n"], result["seed"], result["p_min"], result["n_soundings"]) == (
        12,
        SEED,
        1.0,
        N,
    )
    assert (result["x_center"], result["y_center"]) == (1030.0, 2030.0)
    assert result["area_m2"] == pytest.approx(12 * 100.0) and result["max_area_m2"] is None
    assert result["n_edge_dropped"] == 28  # the outer ring of the 9 x 7 grid: open Voronoi cells
    meta, mask = mask_of(opened, status["id"])
    assert meta == {
        "dtype": "uint8", "endianness": "little", "order": "C", "byteAlignment": 1,
        "shape": [N], "columns": ["in_region"], "stride": 1, "n_total": N, "n_true": 12,
        "index_space": "file", "label": "coherent area",
    }  # fmt: skip
    assert np.flatnonzero(mask).tolist() == BLOCK
    polygon = opened.get(f"/api/jobs/{status['id']}/polygon").json()
    (ring,) = polygon["rings"]  # no holes
    xs, ys = np.array(ring).T
    assert (xs.min(), xs.max(), ys.min(), ys.max()) == (1015.0, 1055.0, 2015.0, 2045.0)
    assert ring[0] == ring[-1] and polygon["n_vertices"] == len(ring) == result["n_vertices"]
    assert polygon["simplify_tolerance_m"] == 0.0 == result["simplify_tolerance_m"]
    # the library on the same arrays gives the same region
    direct = direct_region(folder, p_of(opened, queried), p_min=1.0, seed_index=SEED)
    np.testing.assert_array_equal(mask.astype(bool), direct["mask"])
    assert result["area_m2"] == pytest.approx(direct["area"]) and direct[
        "polygon"
    ].area == pytest.approx(1200.0)
    assert result["n_edge_dropped"] == int((~direct["good"]).sum())


@pytest.mark.slow
def test_the_default_seed_is_the_maximum_of_p_and_the_seed_is_always_in(
    opened: TestClient, queried: str
):
    status = done(opened, region_body(queried, 1.0))
    assert (
        status["region_result"]["seed"] == ISLAND and status["region_result"]["n"] == 1
    )  # not connected to the block
    assert mask_of(opened, status["id"])[1].sum() == 1
    # p_min above the largest P (0.75): nothing qualifies, the library still returns the seed alone (never empty)
    quarter = query_job_of(opened, CLASS2_15)
    alone = done(opened, region_body(quarter, 0.9))["region_result"]
    assert alone["n"] == 1 and alone["seed"] == ISLAND


@pytest.mark.slow
def test_p_min_and_the_area_cap(opened: TestClient, queried: str):
    everything = done(opened, region_body(queried, 0.0, seed_index=SEED))["region_result"]
    assert everything["n"] == 35 and everything["area_m2"] == pytest.approx(
        3500.0
    )  # all usable soundings
    capped = done(opened, region_body(queried, 0.0, seed_index=SEED, max_area_m2=250.0))
    assert capped["region_result"]["n"] == 3 and capped["region_result"]["max_area_m2"] == 250.0
    assert capped["library_calls"] == [
        "ig.find_coherent_area(X, Y, P, p_min=0.0, seed_index=30, max_area_m2=250.0)"
    ]


@pytest.mark.slow
def test_a_dropped_seed_fails_with_a_constant_text(opened: TestClient, queried: str):
    status = finish(opened, region_body(queried, 0.5, seed_index=RING))
    assert (status["state"], status["error"], status["error_code"]) == (
        "failed",
        "seed is not usable",
        "seed_not_usable",
    )
    assert status["region_result"] is None
    assert opened.get(f"/api/jobs/{status['id']}/region").json() == NO_RESULT
    assert opened.get(f"/api/jobs/{status['id']}/polygon").json() == NO_RESULT


@pytest.mark.slow
def test_the_mask_is_in_file_indices_even_when_the_map_is_decimated(
    opened: TestClient, queried: str, monkeypatch: pytest.MonkeyPatch
):
    monkeypatch.setattr(query_job, "MAX_MAP_POINTS", 8)
    meta = json.loads(opened.get(f"/api/jobs/{queried}/map").headers["x-array-meta"])
    assert meta["stride"] == 8
    status = done(opened, region_body(queried, 1.0, seed_index=SEED))
    mask_meta, mask = mask_of(opened, status["id"])
    assert mask.size == N and mask_meta["stride"] == 1 and mask_meta["index_space"] == "file"


def test_a_polygon_is_simplified_to_at_most_5000_vertices(tmp_path: Path):
    shapely = importlib.import_module("shapely")
    t = np.linspace(0, 2 * np.pi, 20001)[:-1]
    wiggly = shapely.Polygon(
        np.c_[100 * np.cos(t) * (1 + 0.01 * np.sin(300 * t)), 100 * np.sin(t)], []
    )
    cell_area = np.full(10, 100.0)
    rings, tolerance = query_worker._simplified(wiggly, cell_area, np)
    assert sum(len(r) for r in rings) <= query_worker.MAX_VERTICES and tolerance > 0
    assert rings[0][0] == rings[0][-1]
    small, none = query_worker._simplified(shapely.box(0, 0, 10, 10), cell_area, np)
    assert none == 0.0 and len(small[0]) == 5


def test_region_requests_are_validated(opened: TestClient, app: FastAPI, queried: str):
    good = region_body(queried, 0.5)
    for change in (
        {"p_min": -0.1}, {"p_min": 1.1}, {"p_min": "0.5"}, {"p_min": float("nan")}, {"p_min": None},
        {"seed_index": -1}, {"seed_index": "3"}, {"seed_index": 1.5}, {"seed_index": True}, {"seed_index": 2_000_000_001},
        {"max_area_m2": 0}, {"max_area_m2": -1.0}, {"max_area_m2": float("inf")}, {"max_area_m2": "x"},
        {"parent": "x"}, {"parent": ID.upper()}, {"parent": None}, {"kind": "regions"}, {"extra": 1},
    ):  # fmt: skip
        response = opened.post("/api/jobs", content=json.dumps({**good, **change}), headers=JSON)
        assert response.status_code == 422 and response.json() == CONSTANT_422, change
    missing = {k: v for k, v in good.items() if k != "p_min"}
    assert opened.post("/api/jobs", json=missing).json() == CONSTANT_422
    assert (
        submit(opened, region_body(queried, 0.5, seed_index=N)).json() == CONSTANT_422
    )  # outside the posterior
    assert submit(opened, region_body(ID)).json() == NOT_FOUND
    assert len(app.state.jobs._jobs) == 1  # nothing was started


@pytest.mark.slow
def test_the_parent_must_be_a_finished_query_job(opened: TestClient, queried: str, fake):
    region = done(opened, region_body(queried, 1.0, seed_index=SEED))["id"]
    assert (
        submit(opened, region_body(region)).json() == NO_RESULT
    )  # a region job has no probability
    failed = finish(opened, region_body(queried, 0.5, seed_index=RING))["id"]
    assert submit(opened, region_body(failed)).json() == NO_RESULT
    fake(SLEEPER)
    running = start(opened, q(CLASS2)).json()["id"]
    assert submit(opened, region_body(running)).json() == NO_RESULT  # not finished
    opened.delete(f"/api/jobs/{running}", headers=JSON)
    assert opened.delete(f"/api/jobs/{queried}", headers=JSON).status_code == 200
    assert submit(opened, region_body(queried)).json() == NOT_FOUND  # removed
    assert (
        opened.get(f"/api/jobs/{region}/map").json() == NO_RESULT
    )  # a region job has no probability map
    assert opened.get(f"/api/jobs/{queried}/polygon").json() == NOT_FOUND


@pytest.mark.slow
def test_a_region_job_keeps_its_input_when_the_parent_goes_away(
    opened: TestClient, queried: str, fake
):
    first = submit(opened, region_body(queried, 1.0, seed_index=SEED)).json()["id"]
    opened.delete(f"/api/jobs/{queried}", headers=JSON)  # evicted at once: the job has its own copy
    assert wait(opened, first)["state"] == "done"


def test_a_changed_posterior_is_refused_for_new_jobs(
    opened: TestClient, queried: str, folder: Path
):
    with h5py.File(folder / "post.h5", "a") as f:
        f["more"] = np.arange(3)
    assert submit(opened, region_body(queried)).json() == NOT_POSTERIOR


def test_a_region_job_can_be_cancelled(opened: TestClient, queried: str, fake):
    fake(SLEEPER)
    job_id = submit(opened, region_body(queried, 1.0)).json()["id"]
    cancelled = opened.delete(f"/api/jobs/{job_id}", headers=JSON).json()
    assert (cancelled["state"], cancelled["error"]) == ("cancelled", "cancelled")


# -- volume jobs ----------------------------------------------------------------------------------------------


def independent_volumes(
    folder: Path, mask: np.ndarray, p_min_seed: int = SEED
) -> tuple[np.ndarray, np.ndarray, float]:
    """`region_volumes` recomputed with numpy from the library's percentiles and cell areas (direct calls)."""
    ig = importlib.import_module("integrate")
    iq = importlib.import_module("integrate.integrate_query")
    iq.tqdm = lambda items, **kw: items
    cwd = os.getcwd()
    os.chdir(folder)
    try:
        pct, _ = ig.query("post.h5", {"metric": METRIC, "percentiles": [5, 50, 95]})
    finally:
        os.chdir(cwd)
    cell_area = direct_region(folder, np.ones(N), p_min=2.0)["cell_area"]
    volumes = (pct[mask] * cell_area[mask, None]).sum(axis=0)
    return pct, volumes, float(cell_area[mask].sum())


@pytest.mark.slow
def test_volume_over_a_region_job_equals_the_hand_numbers_and_the_library(
    opened: TestClient, queried: str, folder: Path
):
    region = done(opened, region_body(queried, 1.0, seed_index=SEED))["id"]
    status = done(opened, volume_body(region, {"from_region_job": region}))
    assert (
        status["kind"] == "volume" and status["parent"] == region and status["region_job"] == region
    )
    assert status["library_calls"] == [
        (
            'ig.query(<POST>, query_dict={"metric": {"im": 2, "classes": [2], "thickness_mode": "cumulative", '
            '"depth_min": 0.0, "depth_max": 30.0}, "percentiles": [5.0, 50.0, 95.0]})'
        ),
        "ig.region_volumes(pct, {'mask': mask, 'cell_area': cell_area})",
    ]
    assert status["progress"]["fraction"] == 1.0 and status["metric"]["classes"] == [2]
    result = status["volume_result"]
    assert result["percentiles"] == [5.0, 50.0, 95.0] and result["region_source"] == "region_job"
    assert result["n_in_region"] == 12 and result["n_nan"] == 0
    assert result["area_m2"] == pytest.approx(1200.0)
    # by hand: 12 soundings x 100 m2 x percentiles [11.5, 25, 30] of the thicknesses [10, 20, 30, 30]
    np.testing.assert_allclose(result["volumes_m3"], [13800.0, 30000.0, 36000.0])
    np.testing.assert_allclose(
        result["mean_thickness_m"], [11.5, 25.0, 30.0]
    )  # derived: volume / area
    mask = np.zeros(N, bool)
    mask[BLOCK] = True
    pct, volumes, area = independent_volumes(folder, mask)
    np.testing.assert_allclose(pct[BLOCK], np.tile(PCT, (12, 1)))
    np.testing.assert_allclose(result["volumes_m3"], volumes)
    assert result["area_m2"] == pytest.approx(area)


@pytest.mark.slow
def test_a_lasso_volume_equals_the_region_volume_on_the_same_mask(
    opened: TestClient, queried: str, folder: Path
):
    region = done(opened, region_body(queried, 1.0, seed_index=SEED))["id"]
    from_job = done(opened, volume_body(region, {"from_region_job": region}))["volume_result"]
    lasso = [*reversed(BLOCK), *BLOCK[:3]]  # unordered, with duplicates
    status = done(
        opened, volume_body(queried, {"indices": lasso})
    )  # the cell areas come from the library scaffold
    assert status["n_region_indices"] == 12 and status["region_job"] is None
    assert [c.split("(")[0] for c in status["library_calls"]] == [
        "ig.query",
        "ig.find_coherent_area",
        "ig.region_volumes",
    ]
    assert status["library_calls"][1] == "ig.find_coherent_area(X, Y, ones(N), p_min=2.0)"
    got = status["volume_result"]
    assert got["region_source"] == "indices" and got["n_in_region"] == 12
    np.testing.assert_allclose(got["volumes_m3"], from_job["volumes_m3"])
    # a region job as parent already holds the scaffold: no second find_coherent_area
    again = done(opened, volume_body(region, {"indices": BLOCK}))
    assert [c.split("(")[0] for c in again["library_calls"]] == ["ig.query", "ig.region_volumes"]
    np.testing.assert_allclose(again["volume_result"]["volumes_m3"], from_job["volumes_m3"])
    # a lasso that also holds dropped soundings keeps the library's cell areas for them (against direct calls)
    mixed = [*BLOCK, RING, 0]
    mask = np.zeros(N, bool)
    mask[mixed] = True
    _, volumes, area = independent_volumes(folder, mask)
    result = done(opened, volume_body(queried, {"indices": mixed}))["volume_result"]
    np.testing.assert_allclose(result["volumes_m3"], volumes)
    assert (
        result["area_m2"] == pytest.approx(area)
        and result["n_in_region"] == 14
        and result["area_m2"] > 1200.0
    )


@pytest.mark.slow
def test_volume_percentiles_and_a_metric_without_a_value(opened: TestClient, queried: str):
    status = done(opened, volume_body(queried, {"indices": BLOCK}, percentiles=[50.0]))
    assert status["volume_result"]["percentiles"] == [50.0]
    np.testing.assert_allclose(status["volume_result"]["volumes_m3"], [30000.0])
    zero = done(opened, volume_body(queried, {"indices": [0, 1, 2]}))[
        "volume_result"
    ]  # LOW soundings: no class 2
    assert zero["volumes_m3"] == [0.0, 0.0, 0.0] and zero["n_nan"] == 0


@pytest.mark.slow
def test_volume_requests_are_validated(
    opened: TestClient, app: FastAPI, queried: str, folder: Path
):
    region = done(opened, region_body(queried, 1.0, seed_index=SEED))["id"]
    base = volume_body(queried, {"indices": BLOCK})
    changes = [
        {"percentiles": []}, {"percentiles": [50.0, 5.0]}, {"percentiles": [5.0, 5.0]}, {"percentiles": [-1.0]},
        {"percentiles": [101.0]}, {"percentiles": list(range(8))}, {"percentiles": ["5"]}, {"percentiles": [float("nan")]},
        {"metric": {**METRIC, "unknown": 1}}, {"metric": {**METRIC, "thickness_comparison": ">"}},
        {"metric": {**METRIC, "negate": True}}, {"metric": {**METRIC, "value_comparison": "<"}},
        {"metric": {"im": 2, "depth_max": 3.0}}, {"metric": {**METRIC, "im": 0}}, {"metric": {**METRIC, "depth_min": 40.0}},
        {"metric": {**{k: v for k, v in METRIC.items() if k != "classes"}, "value_comparison": "<"}},
        {"metric": None}, {"region": {}}, {"region": {"indices": []}}, {"region": {"indices": [-1]}},
        {"region": {"indices": [True]}}, {"region": {"indices": ["1"]}}, {"region": {"indices": [1.5]}},
        {"region": {"indices": [1], "from_region_job": region}}, {"region": {"from_region_job": "x"}},
        {"region": {"indices": list(range(200_001))}}, {"region": {"extra": 1}}, {"parent": "x"}, {"extra": 1},
    ]  # fmt: skip
    for change in changes:
        response = opened.post("/api/jobs", content=json.dumps({**base, **change}), headers=JSON)
        assert response.status_code == 422 and response.json() == CONSTANT_422, str(change)[:80]
    assert (
        submit(opened, volume_body(queried, {"indices": [N]})).json() == CONSTANT_422
    )  # outside the posterior
    assert (
        submit(opened, volume_body(queried, {"indices": [0, 2_000_000_000]})).json() == CONSTANT_422
    )
    assert submit(opened, volume_body(ID, {"indices": [1]})).json() == NOT_FOUND
    assert submit(opened, volume_body(queried, {"from_region_job": ID})).json() == NOT_FOUND
    assert (
        submit(opened, volume_body(queried, {"from_region_job": queried})).json() == NO_RESULT
    )  # not a region job
    assert (
        submit(
            opened, volume_body(queried, {"from_region_job": region}, metric={**METRIC, "im": 5})
        ).json()
        == NOT_POSTERIOR
    )
    volume = done(opened, volume_body(queried, {"indices": [1]}))["id"]
    assert (
        submit(opened, volume_body(volume, {"indices": [1]})).json() == NO_RESULT
    )  # a volume job is no parent
    make_grid(folder, "other.h5")
    other = query_job_of(opened, CLASS2, "other.h5")
    foreign = done(opened, region_body(other, 1.0, seed_index=SEED))["id"]
    assert submit(opened, volume_body(queried, {"from_region_job": foreign})).json() == CONSTANT_422
    assert len([j for j in app.state.jobs._jobs.values() if j.state == "running"]) == 0
    assert opened.get(f"/api/jobs/{volume}/map").json() == NO_RESULT


@pytest.mark.slow
def test_estimates_for_all_kinds(opened: TestClient, queried: str):
    region = done(opened, region_body(queried, 1.0, seed_index=SEED))["id"]

    def estimate(body: dict) -> dict:
        response = opened.post("/api/jobs/estimate", json=body)
        assert response.status_code == 200, response.text
        return response.json()

    on_region = estimate(region_body(queried, 0.5))
    assert (
        on_region["n_soundings"],
        on_region["prior_bytes"],
        on_region["post_bytes"],
        on_region["n_layers"],
    ) == (N, 0, 0, 0)
    assert 0 < on_region["seconds_min"] < on_region["seconds_max"]
    cheap = estimate(volume_body(region, {"from_region_job": region}))
    lasso = estimate(volume_body(queried, {"indices": BLOCK}))
    assert (
        cheap["prior_bytes"] == NP * 4 * 8
        and cheap["post_bytes"] == N * NP * 8
        and cheap["n_layers"] == 4
    )
    assert lasso["seconds_min"] > cheap["seconds_min"]  # the Voronoi scaffold is extra
    assert (
        estimate(volume_body(region, {"indices": BLOCK}))["seconds_min"] == cheap["seconds_min"]
    )  # scaffold at hand
    slow = estimate(
        volume_body(
            region,
            {"from_region_job": region},
            metric={**METRIC, "thickness_mode": "first_occurrence"},
        )
    )
    assert slow["seconds_min"] > cheap["seconds_min"]
    assert opened.post("/api/jobs/estimate", json=region_body(ID)).json() == NOT_FOUND
    assert (
        opened.post("/api/jobs/estimate", json={"path": "post.h5", "query": q(CLASS2)}).json()
        == CONSTANT_422
    )  # no kind


def test_a_volume_job_can_be_cancelled_and_over_the_byte_limit_is_refused(
    opened: TestClient, queried: str, fake, monkeypatch: pytest.MonkeyPatch
):
    fake(SLEEPER)
    job_id = submit(opened, volume_body(queried, {"indices": BLOCK})).json()["id"]
    assert opened.delete(f"/api/jobs/{job_id}", headers=JSON).json()["state"] == "cancelled"
    monkeypatch.setenv("INTEGRATE_UI_MAX_QUERY_BYTES", "10")
    refused = submit(opened, volume_body(queried, {"indices": BLOCK}))
    assert refused.status_code == 409 and refused.json() == {
        "detail": "prior model too large for a query on this machine"
    }


# -- what the worker calls is what is shown -------------------------------------------------------------------


class Recorder:
    """The library module, recording the keyword arguments of every function the worker calls."""

    def __init__(self, module):
        self.module, self.calls = module, []

    def __getattr__(self, name: str):
        function = getattr(self.module, name)

        def call(*args, **kwargs):
            self.calls.append((name, kwargs))
            return function(*args, **kwargs)

        return call


def test_the_worker_calls_exactly_what_the_status_shows(
    tmp_path: Path, folder: Path, monkeypatch: pytest.MonkeyPatch
):
    iq = importlib.import_module("integrate.integrate_query")
    monkeypatch.setattr(iq, "tqdm", lambda items, **kw: items)
    monkeypatch.chdir(folder)  # `prior.h5` is next to the POST file
    private, post = tmp_path, str(folder / "post.h5")
    np.save(private / query_worker.PARENT_P, np.where(np.isin(np.arange(N), HIGH), 1.0, 0.0))
    region = RegionJobRequest(
        kind="region", parent=ID, p_min=1.0, seed_index=SEED, max_area_m2=500.0
    )
    recorder = Recorder(iq)
    query_worker._region(private, region, post, np, recorder)
    assert recorder.calls == [
        ("find_coherent_area", {"p_min": 1.0, "seed_index": SEED, "max_area_m2": 500.0})
    ]
    from integrate_ui.adapter import library_calls

    assert library_calls.region_call(region).text() == (
        "ig.find_coherent_area(X, Y, P, p_min=1.0, seed_index=30, max_area_m2=500.0)"
    )
    (private / query_worker.CELL_AREA).unlink()
    volume = VolumeJobRequest(
        kind="volume",
        parent=ID,
        metric=QueryMetric(**METRIC),
        percentiles=[5.0, 95.0],
        region={"indices": BLOCK},
    )
    recorder = Recorder(iq)
    query_worker._volume(private, volume, post, np, recorder)
    assert [name for name, _ in recorder.calls] == ["query", "find_coherent_area", "region_volumes"]
    assert recorder.calls[0][1] == {"query_dict": {"metric": METRIC, "percentiles": [5.0, 95.0]}}
    assert recorder.calls[1][1] == {"p_min": library_calls.SCAFFOLD_P_MIN}
    shown = [
        library_calls.metric_call(volume.metric, volume.percentiles).text(),
        library_calls.scaffold_call().text(),
    ]
    assert (
        shown[0]
        == 'ig.query(<POST>, query_dict={"metric": {"im": 2, "classes": [2], "thickness_mode": "cumulative", "depth_min": 0.0, "depth_max": 30.0}, "percentiles": [5.0, 95.0]})'
    )
    assert shown[1] == "ig.find_coherent_area(X, Y, ones(N), p_min=2.0)"


# -- the decision record ------------------------------------------------------------------------------------------


def record_of(client: TestClient, **body: object):
    return client.post("/api/decision/record", json=body)


@pytest.fixture
def jobs(opened: TestClient, queried: str) -> dict[str, str]:
    region = done(opened, region_body(queried, 1.0, seed_index=SEED))["id"]
    volume = done(opened, volume_body(region, {"from_region_job": region}))["id"]
    return {"query_job": queried, "region_job": region, "volume_job": volume}


SNAPSHOT = """# Decision record

## Question

`P(M2 class 2: cumulative thickness > 5 m in 0-30 m)`

| # | model | selects | thickness | must be | depth window | negated |
|---|---|---|---|---|---|---|
| 1 | M2 | class 2 | cumulative | > 5 m | 0 - 30 m | no |

All constraints must hold (AND).

## Probability

| soundings | mean P | soundings with P > 0.5 | min P | max P |
|---|---|---|---|---|
| 63 | 0.2063 | 13 | 0 | 1 |

Histogram of P (20 equal bins over 0..1): 50, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 13

## Region

| item | value |
|---|---|
| kind | coherent area |
| soundings | 12 |
| area | 1,200 m2 |
| p_min | 1 |
| seed (file index) | 30 |
| max area | - |
| polygon vertices | 15 |

## Volume

Metric: `M2 class 2: cumulative thickness in 0-30 m`

| percentile | volume | mean thickness (volume / area, derived) |
|---|---|---|
| p5 | 13,800 m3 | 11.5 m |
| p50 | 30,000 m3 | 25 m |
| p95 | 36,000 m3 | 30 m |

Summed over 12 soundings, 1,200 m2; 0 NaN values counted as 0.

## Provenance

| item | value |
|---|---|
| integrate-ui | <app> |
| integrate library | <library> |
| posterior file | post.h5 |
| prior file | prior.h5 |
| data file | data.h5 |
| soundings / realizations | 63 / 4 |
| created (UTC) | <created> |

## Library calls

1. `ig.query(<POST>, query_dict={"constraints": [{"im": 2, "classes": [2], "thickness_mode": "cumulative", "depth_min": 0.0, "depth_max": 30.0, "thickness_comparison": ">", "thickness_threshold": 5.0, "negate": false}]})`
1. `ig.find_coherent_area(X, Y, P, p_min=1.0, seed_index=30)`
1. `ig.query(<POST>, query_dict={"metric": {"im": 2, "classes": [2], "thickness_mode": "cumulative", "depth_min": 0.0, "depth_max": 30.0}, "percentiles": [5.0, 50.0, 95.0]})`
1. `ig.region_volumes(pct, {'mask': mask, 'cell_area': cell_area})`

## Notes

```text
Checked with the field team.
```
"""


@pytest.mark.slow
def test_the_decision_record_holds_the_jobs_results_and_provenance(
    opened: TestClient, jobs: dict, tmp_path: Path
):
    response = record_of(opened, **jobs, notes="Checked with the field team.")
    assert response.status_code == 200, response.text
    record = response.json()
    assert record["question_text"] == "P(M2 class 2: cumulative thickness > 5 m in 0-30 m)"
    assert record["question"]["constraints"][0]["thickness_threshold"] == 5.0
    assert record["probability"] == opened.get(f"/api/jobs/{jobs['query_job']}").json()["result"]
    assert record["region"] == {
        "kind": "coherent_area", "n": 12, "area_m2": pytest.approx(1200.0), "p_min": 1.0, "seed_index": SEED,
        "max_area_m2": None, "n_polygon_vertices": 15,
    }  # fmt: skip
    assert record["volume"] == opened.get(f"/api/jobs/{jobs['volume_job']}").json()["volume_result"]
    assert (
        record["volume_metric"]["classes"] == [2]
        and record["notes"] == "Checked with the field team."
    )
    info = library_info()
    prov = record["provenance"]
    assert (prov["library_version"], prov["library_git_sha"]) == (info.version, info.git_sha)
    assert (prov["post_file"], prov["prior_file"], prov["data_file"]) == (
        "post.h5",
        "prior.h5",
        "data.h5",
    )
    assert (prov["n_soundings"], prov["n_post"]) == (N, 4) and prov["created"].endswith("Z")
    from integrate_ui import __version__

    assert prov["app_version"] == __version__
    calls = [
        c
        for k in ("query_job", "region_job", "volume_job")
        for c in opened.get(f"/api/jobs/{jobs[k]}").json()["library_calls"]
    ]
    assert record["library_calls"] == calls and len(calls) == 4
    text = json.dumps(record)
    assert (
        str(tmp_path) not in text
        and tmp_path.name not in text
        and "/tmp" not in text
        and "elsewhere" not in text
    )
    shown = record["markdown"]
    expected = (
        SNAPSHOT.replace("<app>", prov["app_version"])
        .replace("<library>", f"{info.version or '-'} ({info.git_sha or 'no git sha'})")
        .replace("<created>", prov["created"][:10] + " " + prov["created"][11:19])
    )
    assert shown == expected
    assert "<" not in re.sub(r"`[^`]*`", "", shown) and "http" not in shown  # no HTML


@pytest.mark.slow
def test_records_of_a_lasso_and_of_a_query_alone(opened: TestClient, queried: str):
    alone = record_of(opened, query_job=queried).json()
    assert alone["region"] is None and alone["volume"] is None and alone["volume_metric"] is None
    assert "## Region" not in alone["markdown"] and "## Notes" not in alone["markdown"]
    lasso = done(opened, volume_body(queried, {"indices": BLOCK}))["id"]
    region = record_of(opened, query_job=queried, volume_job=lasso).json()["region"]
    assert region == {
        "kind": "lasso",
        "n": 12,
        "area_m2": pytest.approx(1200.0),
        "p_min": None,
        "seed_index": None,
        "max_area_m2": None,
        "n_polygon_vertices": None,
    }


@pytest.mark.slow
def test_record_errors_are_constant(opened: TestClient, jobs: dict, folder: Path):
    assert record_of(opened, query_job=ID).json() == NOT_FOUND
    assert record_of(opened, **{**jobs, "region_job": ID}).json() == NOT_FOUND
    assert record_of(opened, query_job=jobs["region_job"]).json() == NO_RESULT  # not a query job
    assert (
        record_of(opened, query_job=jobs["query_job"], region_job=jobs["query_job"]).json()
        == NO_RESULT
    )
    assert (
        record_of(opened, query_job=jobs["query_job"], volume_job=jobs["region_job"]).json()
        == NO_RESULT
    )
    other_region = done(opened, region_body(jobs["query_job"], 0.0, seed_index=SEED))["id"]
    assert (
        record_of(opened, **{**jobs, "region_job": other_region}).json() == CONSTANT_422
    )  # the volume is of another region
    make_grid(folder, "other.h5")
    other = query_job_of(opened, CLASS2, "other.h5")
    assert record_of(opened, query_job=other, region_job=jobs["region_job"]).json() == CONSTANT_422
    failed = finish(opened, region_body(jobs["query_job"], 0.5, seed_index=RING))["id"]
    assert record_of(opened, query_job=jobs["query_job"], region_job=failed).json() == NO_RESULT
    for body in (
        {}, {"query_job": "x"}, {"query_job": jobs["query_job"], "notes": "x" * 2001},
        {"query_job": jobs["query_job"], "notes": 5}, {"query_job": jobs["query_job"], "extra": 1},
        {"query_job": jobs["query_job"], "region_job": "x"},
    ):  # fmt: skip
        assert opened.post("/api/decision/record", json=body).json() == CONSTANT_422
    assert record_of(opened, query_job=jobs["query_job"], notes="x" * 2000).status_code == 200


def test_the_record_route_is_off_with_the_jobs(
    make_app: MakeApp, make_client: MakeClient, folder: Path
):
    client = make_client(make_app(enable_jobs=False))
    assert client.post("/api/decision/record", json={"query_job": ID}).json() == NOT_FOUND
    assert client.get(f"/api/jobs/{ID}/region").json() == NOT_FOUND
    assert client.get(f"/api/jobs/{ID}/polygon").json() == NOT_FOUND


@pytest.mark.slow
def test_the_project_folder_is_not_written(opened: TestClient, folder: Path, queried: str):
    before = listing(folder)
    region = done(opened, region_body(queried, 1.0, seed_index=SEED))["id"]
    done(opened, volume_body(region, {"indices": BLOCK}))
    assert listing(folder) == before and not any(p.name == "__pycache__" for p in folder.rglob("*"))


def test_the_openapi_documents_the_new_routes(make_app: MakeApp):
    spec = make_app().openapi()
    for route in ("region", "polygon"):
        assert f"/api/jobs/{{job_id}}/{route}" in spec["paths"]
    ok = spec["paths"]["/api/jobs/{job_id}/region"]["get"]["responses"]["200"]
    assert "X-Array-Meta" in ok["headers"] and "/api/decision/record" in spec["paths"]
    body = spec["paths"]["/api/jobs"]["post"]["requestBody"]["content"]["application/json"][
        "schema"
    ]
    assert body["discriminator"]["propertyName"] == "kind"
    assert {"RegionPolygon", "VolumeResult", "RegionResult", "RecordRequest"} <= set(
        spec["components"]["schemas"]
    )


# -- the real library ---------------------------------------------------------------------------------------------


def direct_chain(
    folder: Path,
    post: str,
    query: dict,
    metric: dict,
    p_min: float,
    monkeypatch: pytest.MonkeyPatch,
):
    """The library called directly: P, the coherent area from the maximum of P, the volumes over it."""
    ig = importlib.import_module("integrate")
    iq = importlib.import_module("integrate.integrate_query")
    monkeypatch.setattr(iq, "tqdm", lambda items, **kw: items)
    monkeypatch.chdir(folder)
    P, _ = ig.query(post, query)
    with h5py.File(post) as f:
        region = ig.find_coherent_area(f["UTMX"][:], f["UTMY"][:], P, p_min=p_min)
    pct, _ = ig.query(post, {"metric": metric, "percentiles": [5, 50, 95]})
    return P, region, pct, ig.region_volumes(pct, region)


def run_chain(
    client: TestClient, post: str, constraint: dict, metric: dict, p_min: float
) -> tuple[dict, dict, dict]:
    started = time.monotonic()
    query = done(client, {"kind": "query", "path": post, "query": q(constraint)})
    t_query = time.monotonic() - started
    region = done(client, region_body(query["id"], p_min))
    t_region = time.monotonic() - started - t_query
    volume = done(
        client, volume_body(region["id"], {"from_region_job": region["id"]}, metric=metric)
    )
    t_volume = time.monotonic() - started - t_query - t_region
    print(f"{post}: query {t_query:.1f} s, region {t_region:.1f} s, volume {t_volume:.1f} s")
    return query, region, volume


@needs_library_files
@pytest.mark.slow
def test_real_discrete_fixture_chain_matches_direct_library_calls(
    real,  # noqa: F811
    monkeypatch: pytest.MonkeyPatch,
):
    client, root = real
    constraint = cons(2, classes=[2], thickness_threshold=5.0, depth_min=0.0, depth_max=30.0)
    metric = {
        "im": 2,
        "classes": [2],
        "thickness_mode": "cumulative",
        "depth_min": 0.0,
        "depth_max": 30.0,
    }
    before = listing(root)
    query, region, volume = run_chain(client, "post.h5", constraint, metric, 0.3)
    P, direct, pct, volumes = direct_chain(root, "post.h5", q(constraint), metric, 0.3, monkeypatch)
    mask_meta, mask = mask_of(client, region["id"])
    np.testing.assert_array_equal(mask.astype(bool), direct["mask"])
    assert region["region_result"]["seed"] == direct["seed"] and region["region_result"][
        "n"
    ] == len(direct["idx"])
    assert region["region_result"]["area_m2"] == pytest.approx(direct["area"])
    assert mask_meta["n_true"] == mask.sum() and mask.size == len(P)
    np.testing.assert_allclose(volume["volume_result"]["volumes_m3"], volumes, rtol=1e-9)
    in_region = direct["mask"]
    assert volume["volume_result"]["n_nan"] == int(np.isnan(pct[in_region]).sum())
    assert listing(root) == before
    record = record_of(
        client, query_job=query["id"], region_job=region["id"], volume_job=volume["id"]
    ).json()
    assert record["provenance"]["prior_file"] == "prior.h5" and record["region"]["n"] == len(
        direct["idx"]
    )
    # the alias of a PRIOR named without its extension: same answer
    with h5py.File(root / "post.h5", "a") as f:
        f.attrs["f5_prior"] = "prior"
    assert client.get("/api/project/explore/summary", params={"path": "post.h5"}).json()[
        "f5_prior_found"
    ]
    again = done(client, {"kind": "query", "path": "post.h5", "query": q(constraint)})
    assert again["result"] == query["result"]


@needs_example
@pytest.mark.slow
def test_real_post_type0_chain_with_a_continuous_metric(
    make_app: MakeApp, make_client: MakeClient, monkeypatch: pytest.MonkeyPatch
):
    folder = EXAMPLE_POST.parent
    client = make_client(make_app())
    assert client.post("/api/project/open", json={"path": str(folder)}).status_code == 200
    constraint = cons(
        1,
        value_comparison="<",
        value_threshold=30.0,
        thickness_threshold=10.0,
        depth_min=0.0,
        depth_max=30.0,
    )
    metric = {
        "im": 1,
        "value_comparison": "<",
        "value_threshold": 30.0,
        "thickness_mode": "cumulative",
        "depth_min": 0.0,
        "depth_max": 30.0,
    }
    before = {p.name: (p.stat().st_size, p.stat().st_mtime_ns) for p in folder.iterdir()}
    query, region, volume = run_chain(client, EXAMPLE_POST.name, constraint, metric, 0.5)
    estimate = client.post("/api/jobs/estimate", json=region_body(query["id"], 0.5)).json()
    _, direct, _, volumes = direct_chain(
        folder, EXAMPLE_POST.name, q(constraint), metric, 0.5, monkeypatch
    )
    _, mask = mask_of(client, region["id"])
    np.testing.assert_array_equal(mask.astype(bool), direct["mask"])
    np.testing.assert_allclose(volume["volume_result"]["volumes_m3"], volumes, rtol=1e-9)
    result = region["region_result"]
    assert result["n"] == len(direct["idx"]) and result["area_m2"] == pytest.approx(direct["area"])
    polygon = client.get(f"/api/jobs/{region['id']}/polygon").json()
    assert polygon["n_vertices"] <= 5000 and polygon["simplify_tolerance_m"] >= 0
    assert len(polygon["rings"]) == 1 + len(direct["polygon"].interiors)
    assert estimate["seconds_max"] >= 0.5 and volume["volume_result"]["n_in_region"] == result["n"]
    assert {p.name: (p.stat().st_size, p.stat().st_mtime_ns) for p in folder.iterdir()} == before


def path_volume_body(region: dict, path: str = "post.h5", **kw: object) -> dict:
    return {"kind": "volume", "path": path, "metric": METRIC, "region": region, **kw}


def test_a_volume_of_the_whole_survey_needs_no_question(opened: TestClient, queried: str):
    """Decision step 2 without step 1: the volume starts from the file, summed over every sounding."""
    whole = done(opened, path_volume_body({"whole": True}))
    assert whole["region_job"] is None
    assert [c.split("(")[0] for c in whole["library_calls"]] == [
        "ig.query",
        "ig.find_coherent_area",
        "ig.region_volumes",
    ]
    got = whole["volume_result"]
    assert got["region_source"] == "whole" and got["n_in_region"] == N
    # the same sum as a lasso over every sounding, from a question
    every = done(opened, volume_body(queried, {"indices": list(range(N))}))["volume_result"]
    np.testing.assert_allclose(got["volumes_m3"], every["volumes_m3"])
    assert got["area_m2"] == pytest.approx(every["area_m2"])
    # a lasso from the file alone, and the whole survey with a question as the parent
    lasso = done(opened, path_volume_body({"indices": BLOCK}))["volume_result"]
    assert lasso["region_source"] == "indices" and lasso["n_in_region"] == 12
    again = done(opened, volume_body(queried, {"whole": True}))["volume_result"]
    np.testing.assert_allclose(again["volumes_m3"], got["volumes_m3"])
    # the record of a volume alone: no question, no probability, the region is the whole survey
    record = record_of(opened, volume_job=whole["id"]).json()
    assert record["question"] is None and record["probability"] is None
    assert record["region"]["kind"] == "whole_area" and record["region"]["n"] == N
    assert "## Question" not in record["markdown"] and "whole survey" in record["markdown"]
    assert record["provenance"]["post_file"] == "post.h5"


def test_volume_requests_from_a_path_are_validated(opened: TestClient, queried: str):
    region = done(opened, region_body(queried, 1.0, seed_index=SEED))["id"]
    bad = [
        path_volume_body({"whole": False}),
        path_volume_body({"whole": True, "indices": [1]}),
        path_volume_body({"whole": "yes"}),
        path_volume_body({"from_region_job": region}),  # a region job needs its parent
        {**path_volume_body({"whole": True}), "parent": queried},  # parent and path
        {"kind": "volume", "metric": METRIC, "region": {"whole": True}},  # neither
    ]
    for body in bad:
        response = opened.post("/api/jobs", content=json.dumps(body), headers=JSON)
        assert response.status_code == 422 and response.json() == CONSTANT_422, str(body)[:80]
    assert submit(opened, path_volume_body({"indices": [N]})).json() == CONSTANT_422
    assert submit(opened, path_volume_body({"whole": True}, path="missing.h5")).status_code == 404
    response = opened.post("/api/decision/record", json={"notes": ""})
    assert response.status_code == 422 and response.json() == CONSTANT_422
    whole = done(opened, path_volume_body({"whole": True}))["id"]
    assert record_of(opened, volume_job=whole, region_job=region).json() == CONSTANT_422
