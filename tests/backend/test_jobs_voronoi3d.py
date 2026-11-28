"""HTTP tests for the `voronoi3d` job: a posterior statistic on exact 3D Voronoi columns (`post_to_voronoi_columns`).

A tiny POST + DATA + PRIOR trio (`h5_fixtures.make_voronoi_trio`: 12 soundings at UTM-size coordinates, NaN below
the DOI of one sounding, one sounding all NaN) runs through estimate -> start -> poll -> result. The served blocks
are compared with a direct library call on the same files (golden), the `.vtu` (a `voronoi3d_vtu` job, then its
download) with `ig.voronoi_columns_to_grid` of those columns. The recorder fixture of `test_explore_api` (no path, library or
traceback text in any response or header) is active everywhere.
"""

import importlib
import json
import os
import time
from collections.abc import Callable
from pathlib import Path

import h5_fixtures as fx
import numpy as np
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from integrate_ui.adapter import query_job
from integrate_ui.adapter.library_calls import voronoi_call
from integrate_ui.jobs.models import VORONOI3D_BLOCKS, Voronoi3dJobRequest, Voronoi3dParams
from pydantic import ValidationError
from test_explore_api import (  # noqa: F401 - the autouse recorder fixture must be visible here
    manifest,
    no_secret_in_any_response,
)
from test_jobs_query import NO_UNIT

MakeClient = Callable[..., TestClient]
MakeApp = Callable[..., FastAPI]
CONSTANT_422 = {"detail": "invalid request"}
NOT_POSTERIOR = {"detail": "not a posterior file with the needed arrays"}
TOO_MANY_CELLS = {"detail": "too many cells for the 3D view"}
TOO_MANY_WEDGES = {"detail": "too many cells for a .vtu export"}
NO_RESULT = {"detail": "the job has no result"}
N = fx.VORONOI_N


@pytest.fixture
def folder(tmp_path: Path) -> Path:
    root = tmp_path / "proj"
    root.mkdir()
    manifest(root)
    fx.make_voronoi_trio(root)
    return root


@pytest.fixture
def opened(make_app: MakeApp, make_client: MakeClient, folder: Path) -> TestClient:
    client = make_client(make_app())
    assert client.post("/api/project/open", json={"path": str(folder)}).status_code == 200
    return client


def body(**kw: object) -> dict:
    return {"kind": "voronoi3d", "path": "post.h5", "model": 1, "stat": "Median", **kw}


def wait(client: TestClient, job_id: str, timeout: float = 90.0) -> dict:
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        status = client.get(f"/api/jobs/{job_id}").json()
        if status["state"] in ("done", "failed", "cancelled"):
            return status
        time.sleep(0.05)
    raise AssertionError("the job did not finish")


def run(client: TestClient, **kw: object) -> dict:
    response = client.post("/api/jobs", json=body(**kw))
    assert response.status_code == 200, response.text
    assert response.json()["kind"] == "voronoi3d"
    return wait(client, response.json()["id"])


def served(client: TestClient, job_id: str) -> tuple[dict, dict[str, np.ndarray]]:
    response = client.get(f"/api/jobs/{job_id}/voronoi3d")
    assert response.status_code == 200, response.text
    assert response.headers["content-type"] == "application/octet-stream"
    assert response.headers["cache-control"] == "no-store"
    meta = json.loads(response.headers["x-array-meta"])
    content = response.content
    blocks, at = {}, 0
    assert [b["name"] for b in meta["blocks"]] == list(VORONOI3D_BLOCKS)
    for block in meta["blocks"]:
        assert block["offset_bytes"] == at and block["offset_bytes"] % 4 == 0
        dtype = {"float32": "<f4", "uint32": "<u4"}[block["dtype"]]
        count = int(np.prod(block["shape"]))
        assert block["nbytes"] == 4 * count
        blocks[block["name"]] = np.frombuffer(content, dtype, count=count, offset=at).reshape(
            block["shape"]
        )
        at += block["nbytes"]
    assert at == len(content)
    return meta, blocks


def library_columns(folder: Path, **kw: object) -> dict:
    """The library's own columns on the same files (the golden reference)."""
    ig = importlib.import_module("integrate")
    return ig.post_to_voronoi_columns(
        str(folder / "post.h5"),
        f_data_h5=str(folder / "data.h5"),
        f_prior_h5=str(folder / "prior.h5"),
        **kw,
    )


# -- the request model -------------------------------------------------------------------------------------


@pytest.mark.parametrize(
    "change",
    [
        {"stride": 0},
        {"stride": 1.5},
        {"stride": "5"},
        {"iz_step": 0},
        {"r_max": 0.0},
        {"r_max": -1.0},
        {"z_max": -1.0},
        {"model": 0},
        {"model": 100},
        {"stat": "../x"},
        {"stat": ""},
        {"unknown": 1},
    ],
)
def test_invalid_requests_are_the_constant_422(opened: TestClient, change: dict):
    for route in ("/api/jobs/estimate", "/api/jobs"):
        response = opened.post(route, json=body(**change))
        assert response.status_code == 422
        assert response.json() == CONSTANT_422


def test_request_defaults_and_status_params_have_no_path():
    request = Voronoi3dJobRequest.model_validate(body())
    assert (request.stride, request.iz_step, request.z_max, request.r_max) == (1, 1, None, 20.0)
    with pytest.raises(ValidationError):
        Voronoi3dJobRequest.model_validate(body(stride=True))
    assert "path" not in Voronoi3dParams.model_fields


def test_library_call_text_is_the_exact_call():
    params = Voronoi3dParams(model=2, stat="Mode", stride=5, iz_step=2, z_max=300.0, r_max=100.0)
    assert voronoi_call(params, 66870).text() == (
        'ig.post_to_voronoi_columns(<POST>, ii=np.arange(66870)[::5], im=2, key="Mode", r_max=100.0, '
        "iz_step=2, z_max=300.0, f_data_h5=<DATA>, f_prior_h5=<PRIOR>)"
    )
    plain = Voronoi3dParams(model=1, stat="Median")
    assert voronoi_call(plain, 12).text() == (
        'ig.post_to_voronoi_columns(<POST>, ii=np.arange(12), im=1, key="Median", r_max=20.0, '
        "iz_step=1, f_data_h5=<DATA>, f_prior_h5=<PRIOR>)"
    )


# -- the estimate --------------------------------------------------------------------------------------------


def test_suggested_stride_and_size_on_the_measured_file_shape():
    # 66,870 soundings x 126 layers (the file the library's timings were measured on)
    size = query_job.voronoi_size(66870, 126, 1)
    assert (size.n_columns, size.layer_cells, size.over_cap) == (66870, 66870 * 126, False)
    assert size.suggested_stride == 85  # every 84th: 100,296 cells > 100,000; every 85th: 99,162
    assert -(-66870 // 85) * 126 <= query_job.VORONOI_DEFAULT_LAYER_CELLS < -(-66870 // 84) * 126
    assert query_job.voronoi_size(66870, 126, 6).layer_cells == 11145 * 126
    assert query_job.voronoi_size(10, 5, 1).suggested_stride == 1
    assert query_job.suggested_stride(100, 10, budget=5) == 100  # nothing fits: one column
    huge = query_job.voronoi_size(200_000, 100, 1)
    assert huge.over_cap and huge.layer_cells == 20_000_000


@pytest.mark.parametrize(
    ("change", "columns", "layers"),
    [
        ({}, N, 6),
        ({"stride": 5}, 3, 6),
        ({"iz_step": 2}, N, 3),
        ({"z_max": 12.0}, N, 3),  # tops 0, 5, 10 are above 12 m
        ({"z_max": 12.0, "iz_step": 2, "stride": 4}, 3, 2),
        ({"z_max": 0.0}, N, 1),
        ({"model": 2, "stat": "Mode"}, N, 3),
        ({"model": 2, "stat": "Entropy", "iz_step": 2}, N, 2),
    ],
)
def test_estimate_counts_columns_and_layers_as_the_library(
    opened: TestClient, change: dict, columns: int, layers: int
):
    response = opened.post("/api/jobs/estimate", json=body(**change))
    assert response.status_code == 200, response.text
    estimate = response.json()
    v = estimate["voronoi3d"]
    assert (v["n_columns"], v["n_layers"], v["layer_cells"]) == (columns, layers, columns * layers)
    assert estimate["n_soundings"] == N and estimate["n_layers"] == layers
    assert estimate["prior_bytes"] == 0
    assert estimate["post_bytes"] == N * (6 if change.get("model", 1) == 1 else 3) * 8
    assert v["suggested_stride"] == 1 and v["over_cap"] is False
    assert v["default_layer_cells"] == 100_000 and v["max_layer_cells"] == 12_000_000
    assert v["transfer_bytes"] >= 4 * columns * layers
    assert 0 < estimate["seconds_min"] < estimate["seconds_max"]


def test_estimate_above_the_cap_is_answered_and_the_start_refused(
    opened: TestClient, monkeypatch: pytest.MonkeyPatch
):
    monkeypatch.setattr(query_job, "VORONOI_MAX_LAYER_CELLS", 20)
    monkeypatch.setattr(query_job, "VORONOI_DEFAULT_LAYER_CELLS", 18)
    estimate = opened.post("/api/jobs/estimate", json=body()).json()["voronoi3d"]
    assert estimate["layer_cells"] == 72 and estimate["over_cap"] is True
    assert estimate["max_layer_cells"] == 20
    response = opened.post("/api/jobs", json=body())
    assert response.status_code == 409 and response.json() == TOO_MANY_CELLS
    # the stride below the cap starts (it is not run here: the estimate says it fits)
    fits = opened.post("/api/jobs/estimate", json=body(stride=4)).json()["voronoi3d"]
    assert fits["layer_cells"] == 18 and fits["over_cap"] is False


@pytest.mark.parametrize(
    "change",
    [
        {"stat": "LogMean"},  # not in the file
        {
            "stat": "P",
            "model": 1,
            "class_id": 1,
        },  # a continuous model has no P (a class is in test_jobs_voronoi3d_class)
        {"model": 3},
        {"model": 2, "stat": "Median"},
    ],
)
def test_a_statistic_the_file_does_not_hold_is_the_constant_409(opened: TestClient, change: dict):
    for route in ("/api/jobs/estimate", "/api/jobs"):
        response = opened.post(route, json=body(**change))
        assert response.status_code == 409, response.text
        assert response.json() == NOT_POSTERIOR


@pytest.mark.parametrize("damage", ["no_data", "data_outside", "no_elevation", "no_prior", "no_x"])
def test_missing_companions_are_the_constant_409(opened: TestClient, folder: Path, damage: str):
    import h5py

    if damage == "no_data":
        (folder / "data.h5").unlink()
    elif damage == "data_outside":
        with h5py.File(folder / "post.h5", "a") as f:
            f.attrs["f5_data"] = "../data.h5"  # the raw attribute is never trusted
        (folder / "data.h5").rename(folder.parent / "data.h5")
    elif damage == "no_elevation":
        with h5py.File(folder / "data.h5", "a") as f:
            del f["ELEVATION"]
    elif damage == "no_prior":
        (folder / "prior.h5").unlink()
    else:
        with h5py.File(folder / "prior.h5", "a") as f:
            del f["M1"].attrs["x"]
    response = opened.post("/api/jobs/estimate", json=body())
    assert response.status_code == 409 and response.json() == NOT_POSTERIOR


def test_result_routes_of_other_or_unknown_jobs(opened: TestClient):
    assert opened.get("/api/jobs/0123456789abcdef/voronoi3d").status_code == 404
    assert opened.get("/api/jobs/0123456789abcdef/vtu").status_code == 404
    assert opened.get("/api/jobs/not-a-job/voronoi3d").status_code == 422
    assert opened.get("/api/jobs/not-a-job/vtu").status_code == 422
    vtu = {"kind": "voronoi3d_vtu", "parent": "0123456789abcdef"}
    for route in ("/api/jobs/estimate", "/api/jobs"):
        assert opened.post(route, json=vtu).status_code == 404
        bad = opened.post(route, json={**vtu, "parent": "x"})
        assert bad.status_code == 422 and bad.json() == CONSTANT_422
        extra = opened.post(route, json={**vtu, "path": "post.h5"})
        assert extra.status_code == 422 and extra.json() == CONSTANT_422


def test_the_old_synchronous_vtu_route_is_gone(make_app: MakeApp):
    paths = make_app().openapi()["paths"]
    assert "/api/jobs/{job_id}/voronoi3d.vtu" not in paths
    assert "/api/jobs/{job_id}/vtu" in paths
    assert not hasattr(query_job, "voronoi_vtu")


def test_the_vtu_cap_follows_the_memory(monkeypatch: pytest.MonkeyPatch):
    per, base = query_job.VORONOI_VTU_BYTES_PER_WEDGE, query_job.VORONOI_VTU_BASE_BYTES
    monkeypatch.setattr(query_job, "_physical_memory", lambda: None)
    assert query_job.vtu_max_wedges() == query_job.VORONOI_MAX_VTU_WEDGES == 25_000_000
    monkeypatch.setattr(query_job, "_physical_memory", lambda: 64 * 1024**3)
    assert query_job.vtu_max_wedges() == 25_000_000  # 32 GB for one export: the fixed cap
    monkeypatch.setattr(query_job, "_physical_memory", lambda: 16 * 1024**3)
    assert query_job.vtu_max_wedges() == int((8 * 1024**3 - base) // per)  # about 16.6 M
    monkeypatch.setattr(query_job, "_physical_memory", lambda: 1024**2)
    assert query_job.vtu_max_wedges() == 1
    monkeypatch.setattr(query_job, "_physical_memory", lambda: None)
    plan = query_job.plan_vtu(query_job.plan_region(dummy_plan()), 8_514_198).vtu
    assert plan is not None and not plan.over_cap and plan.max_wedges == 25_000_000
    assert plan.file_bytes == 8_514_198 * 21 and plan.memory_bytes == base + 8_514_198 * per
    assert query_job.plan_vtu(dummy_plan(), 25_000_001).vtu.over_cap  # type: ignore[union-attr]


def dummy_plan() -> query_job.QueryPlan:
    return query_job.QueryPlan(10, 0, 6, 0, 480, 1.0, 2.0, 4 * 1024**3)


# -- the worker, end to end ----------------------------------------------------------------------------------


@pytest.mark.slow
def test_columns_match_the_library_and_the_vtu_its_grid(
    opened: TestClient, folder: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    estimate = opened.post("/api/jobs/estimate", json=body()).json()["voronoi3d"]
    status = run(opened)
    assert status["state"] == "done", status
    assert status["progress"] == {
        "done": 1,
        "total": 1,
        "fraction": 1.0,
        "indeterminate": True,
        **NO_UNIT,
    }
    assert status["voronoi3d_params"] == {
        "model": 1,
        "stat": "Median",
        "stride": 1,
        "iz_step": 1,
        "z_max": None,
        "r_max": 20.0,
        "uncertainty_stat": None,
        "class_id": None,
    }
    assert status["question_text"] == "3D M1 Median, every sounding"
    call = (
        'ig.post_to_voronoi_columns(<POST>, ii=np.arange(12), im=1, key="Median", r_max=20.0, '
        "iz_step=1, f_data_h5=<DATA>, f_prior_h5=<PRIOR>)"
    )
    assert status["library_calls"] == [call]

    meta, blocks = served(opened, status["id"])
    lib = library_columns(folder, ii=np.arange(N), im=1, key="Median", r_max=20.0, iz_step=1)
    nc, nv, nz = len(lib["sounding"]), len(lib["poly_xy"]), len(lib["iz"])
    assert (meta["n_columns"], meta["n_vertices"], meta["n_layers"]) == (nc, nv, nz)
    assert nc == N - 1 and estimate["n_columns"] == N  # the all-NaN sounding 7 is dropped
    assert 7 not in blocks["sounding"]
    assert meta["library_call"] == call
    assert meta["stat"] == "Median" and meta["model"] == 1 and meta["n_soundings"] == N
    assert meta["log"] is lib["log"] is True and meta["is_discrete"] is False
    assert meta["clim"] == [5.0, 500.0] == lib["clim"]
    to_hex = importlib.import_module("matplotlib.colors").to_hex
    assert meta["lut"] == [to_hex(c) for c in lib["cmap_rgb"]] and len(meta["lut"]) == 256
    assert meta["z"] == list(lib["z"]) and meta["iz"] == list(lib["iz"])
    assert meta["z"] == [0.0, 5.0, 10.0, 20.0, 30.0, 45.0, 60.0]

    origin = np.asarray(meta["origin"])
    assert origin[2] == lib["elevation"].max()
    np.testing.assert_allclose(origin[:2], lib["xy"].mean(axis=0))
    # float32 relative to the origin round-trips to absolute UTM within a millimetre
    np.testing.assert_allclose(blocks["xy"] + origin[:2], lib["xy"], rtol=0, atol=1e-3)
    np.testing.assert_allclose(blocks["poly_xy"] + origin[:2], lib["poly_xy"], rtol=0, atol=1e-3)
    np.testing.assert_allclose(blocks["elevation"] + origin[2], lib["elevation"], rtol=0, atol=1e-3)
    assert blocks["poly_offset"].tolist() == lib["poly_offset"].tolist()
    assert blocks["sounding"].tolist() == lib["sounding"].tolist()
    values = blocks["values"]
    assert np.array_equal(np.isnan(values), np.isnan(lib["values"]))  # NaN below the DOI kept
    assert np.isnan(values).sum() == 2
    np.testing.assert_allclose(values, lib["values"].astype("f4"), equal_nan=True)
    finite = lib["values"][np.isfinite(lib["values"])]
    assert meta["value_range"] == [float(finite.min()), float(finite.max())]
    x, y = lib["poly_xy"][:, 0], lib["poly_xy"][:, 1]
    bottom = (lib["elevation"] - lib["z"][-1]).min()
    expected_bounds = [x.min(), x.max(), y.min(), y.max(), bottom, lib["elevation"].max()]
    np.testing.assert_allclose(meta["bounds"], expected_bounds)

    result = opened.get(f"/api/jobs/{status['id']}").json()["voronoi3d_result"]
    nverts = np.diff(lib["poly_offset"])
    wedges = int((nverts * np.isfinite(lib["values"]).sum(axis=1)).sum())
    assert result["n_wedges"] == wedges == 256  # r_max=20 clips every cell to a square
    assert result["n_finite_cells"] == nc * nz - 2 and result["layer_cells"] == nc * nz
    assert result["body_bytes"] == sum(b["nbytes"] for b in meta["blocks"])
    assert result["max_vtu_wedges"] == query_job.vtu_max_wedges()
    assert result["n_duplicate"] == lib["n_duplicate"] == 0

    # the .vtu, a job: estimated, refused above the wedge cap, else the library's own grid of the same columns
    vtu = {"kind": "voronoi3d_vtu", "parent": status["id"]}
    monkeypatch.setattr(query_job, "VORONOI_MAX_VTU_WEDGES", wedges - 1)
    over = opened.post("/api/jobs/estimate", json=vtu).json()["vtu"]
    assert over["n_wedges"] == wedges and over["over_cap"] is True
    assert over["max_wedges"] == wedges - 1
    refused = opened.post("/api/jobs", json=vtu)
    assert refused.status_code == 409 and refused.json() == TOO_MANY_WEDGES
    monkeypatch.setattr(query_job, "VORONOI_MAX_VTU_WEDGES", wedges)
    estimate = opened.post("/api/jobs/estimate", json=vtu).json()
    assert estimate["vtu"] == {
        "n_wedges": wedges,
        "file_bytes": wedges * query_job.VORONOI_VTU_FILE_BYTES_PER_WEDGE,
        "memory_bytes": query_job.VORONOI_VTU_BASE_BYTES
        + wedges * query_job.VORONOI_VTU_BYTES_PER_WEDGE,
        "max_wedges": wedges,
        "over_cap": False,
    }
    assert estimate["voronoi3d"] is None and estimate["prior_bytes"] == estimate["post_bytes"] == 0
    assert 0 < estimate["seconds_min"] < estimate["seconds_max"]
    started = opened.post("/api/jobs", json=vtu)
    assert started.status_code == 200, started.text
    assert started.json()["kind"] == "voronoi3d_vtu" and started.json()["parent"] == status["id"]
    not_yet = opened.get(f"/api/jobs/{started.json()['id']}/vtu")
    exported = wait(opened, started.json()["id"])
    assert exported["state"] == "done", exported
    assert not_yet.status_code in (200, 409)  # 409 while it runs
    assert exported["progress"]["indeterminate"] is True
    assert exported["library_calls"] == [call, "ig.voronoi_columns_to_grid(columns)"]
    assert exported["voronoi3d_params"] == status["voronoi3d_params"]
    assert exported["question_text"] == "3D M1 Median, every sounding: .vtu export"
    assert exported["error_detail"] is None and exported["voronoi3d_result"] is None
    download = opened.get(f"/api/jobs/{exported['id']}/vtu")
    assert download.status_code == 200
    assert download.headers["content-type"] == "application/octet-stream"
    assert download.headers["cache-control"] == "no-store"
    assert 'filename="post_Median_voronoi3d.vtu"' in download.headers["content-disposition"]
    assert exported["vtu_result"]["file_bytes"] == len(download.content)
    target = tmp_path / "download.vtu"
    target.write_bytes(download.content)
    pv = importlib.import_module("pyvista")
    grid = pv.read(str(target))
    golden = importlib.import_module("integrate").voronoi_columns_to_grid(lib)
    assert grid.n_cells == golden.n_cells == wedges == exported["vtu_result"]["n_cells"]
    assert grid.n_points == exported["vtu_result"]["n_points"]
    np.testing.assert_allclose(np.sort(grid.cell_data["value"]), np.sort(golden.cell_data["value"]))
    provenance = json.loads(str(np.asarray(grid.field_data["integrate_ui_provenance"]).ravel()[0]))
    assert provenance["library_calls"] == [call, "ig.voronoi_columns_to_grid(columns)"]
    assert provenance["app"] == "integrate-ui" and provenance["library_version"]
    assert str(tmp_path) not in json.dumps(provenance)
    assert opened.get(f"/api/jobs/{exported['id']}/vtu").content == download.content
    # the columns route of the export job and the export route of the columns job are not results
    assert opened.get(f"/api/jobs/{exported['id']}/voronoi3d").status_code == 409
    assert opened.get(f"/api/jobs/{status['id']}/vtu").status_code == 409
    # an export of an export is refused
    nested = {"kind": "voronoi3d_vtu", "parent": exported["id"]}
    assert opened.post("/api/jobs", json=nested).json() == NO_RESULT

    # a changed posterior: the result is refused
    stamp = (folder / "post.h5").stat()
    os.utime(folder / "post.h5", ns=(stamp.st_atime_ns, stamp.st_mtime_ns + 10**9))
    changed = opened.get(f"/api/jobs/{status['id']}/voronoi3d")
    assert changed.status_code == 409 and changed.json() == NOT_POSTERIOR
    gone = opened.get(f"/api/jobs/{exported['id']}/vtu")
    assert gone.status_code == 409 and gone.json() == NOT_POSTERIOR
    assert opened.post("/api/jobs", json=vtu).json() == NOT_POSTERIOR


@pytest.mark.slow
def test_stride_layers_and_a_discrete_model(opened: TestClient, folder: Path):
    status = run(opened, model=2, stat="Mode", stride=2, iz_step=2, r_max=40.0)
    assert status["state"] == "done", status
    call = (
        'ig.post_to_voronoi_columns(<POST>, ii=np.arange(12)[::2], im=2, key="Mode", r_max=40.0, '
        "iz_step=2, f_data_h5=<DATA>, f_prior_h5=<PRIOR>)"
    )
    assert status["library_calls"] == [call]
    meta, blocks = served(opened, status["id"])
    lib = library_columns(folder, ii=np.arange(N)[::2], im=2, key="Mode", r_max=40.0, iz_step=2)
    assert meta["n_columns"] == 6 and meta["n_layers"] == 2 and meta["is_discrete"] is True
    assert blocks["sounding"].tolist() == [0, 2, 4, 6, 8, 10] == lib["sounding"].tolist()
    assert meta["iz"] == [0, 2] and meta["stride"] == 2 and meta["iz_step"] == 2
    np.testing.assert_array_equal(blocks["values"], lib["values"].astype("f4"))
    np.testing.assert_allclose(
        blocks["poly_xy"] + np.asarray(meta["origin"][:2]), lib["poly_xy"], atol=1e-3, rtol=0
    )
    # r_max clips each cell to a square of half-width 40 m around its sounding
    xy = blocks["xy"]
    for c in range(meta["n_columns"]):
        cell = blocks["poly_xy"][blocks["poly_offset"][c] : blocks["poly_offset"][c + 1]]
        assert np.abs(cell - xy[c]).max() <= 40.0 + 1e-3


@pytest.mark.slow
def test_a_library_refusal_fails_the_job_with_the_constant_code(
    make_app: MakeApp, make_client: MakeClient, tmp_path: Path
):
    root = tmp_path / "proj"
    root.mkdir()
    manifest(root)
    fx.make_voronoi_trio(root, all_nan=True)  # the library refuses an all-NaN statistic
    client = make_client(make_app())
    assert client.post("/api/project/open", json={"path": str(root)}).status_code == 200
    status = run(client)
    assert status["state"] == "failed"
    assert (status["error_code"], status["error"]) == ("library_error", "library error")
    # the library's own message, so the user learns why
    assert status["error_detail"] == (
        "ValueError: post_to_voronoi_columns: /M1/Median is NaN for all selected soundings"
    )
    assert status["voronoi3d_result"] is None
    response = client.get(f"/api/jobs/{status['id']}/voronoi3d")
    assert response.status_code == 409 and response.json() == NO_RESULT


@pytest.mark.slow
def test_duplicate_xy_keeps_the_first_sounding_per_location(
    make_app: MakeApp, make_client: MakeClient, tmp_path: Path
):
    root = tmp_path / "proj"
    root.mkdir()
    manifest(root)
    fx.make_voronoi_trio(root, duplicate_xy=True)  # sounding 1 sits on sounding 0
    client = make_client(make_app())
    assert client.post("/api/project/open", json={"path": str(root)}).status_code == 200
    status = run(client)
    assert status["state"] == "done", status
    meta, blocks = served(client, status["id"])
    # without the duplicate: N - 1 columns (all-NaN sounding 7 dropped); the duplicate drops sounding 1 as well
    assert meta["n_columns"] == N - 2
    assert 1 not in blocks["sounding"].tolist() and 0 in blocks["sounding"].tolist()
    assert status["voronoi3d_result"]["n_duplicate"] == 1


# -- the worker: only an exception of a library call carries a detail ---------------------------------------


def worker_dir(tmp_path: Path, folder: Path) -> Path:
    directory = tmp_path / "private"
    (directory / "work").mkdir(parents=True)
    spec = {
        "request": body(),
        "post": str(folder / "post.h5"),
        "links": [],
        "files": {"data": str(folder / "data.h5"), "prior": str(folder / "prior.h5")},
        "n_soundings": N,
    }
    (directory / "spec.json").write_text(json.dumps(spec))
    return directory


def run_worker(directory: Path, monkeypatch: pytest.MonkeyPatch) -> int:
    from integrate_ui.adapter import query_worker

    integrate_query = importlib.import_module("integrate.integrate_query")
    monkeypatch.setattr(
        integrate_query, "tqdm", integrate_query.tqdm
    )  # main replaces it: restore after
    return query_worker.main([str(directory)])


def test_the_worker_writes_the_detail_of_a_library_exception_only(
    tmp_path: Path, folder: Path, monkeypatch: pytest.MonkeyPatch
):
    from integrate_ui.adapter import query_worker
    from integrate_ui.adapter.library_calls import LibraryCall

    class Library:
        @staticmethod
        def boom(**_: object) -> None:
            raise ValueError(
                f"cannot read {folder}/post.h5 at /M1/Median\n\nTraceback (most recent call last):\n x"
            )

    with pytest.raises(query_worker.LibraryFailed) as failed:
        query_worker._call(LibraryCall("boom", (), ()), Library, {})
    assert failed.value.detail.startswith("ValueError: cannot read ")
    assert isinstance(failed.value.__cause__, ValueError)

    def library_raises(directory: Path, *_: object) -> None:
        query_worker._call(LibraryCall("boom", (), ()), Library, {})

    directory = worker_dir(tmp_path, folder)
    monkeypatch.setattr(query_worker, "_voronoi3d", library_raises)
    assert run_worker(directory, monkeypatch) == query_worker.EXIT_ERROR
    detail = json.loads((directory / "error.json").read_text())["detail"]
    assert detail == "ValueError: cannot read <path>"
    assert str(folder) not in detail

    def own_check_fails(*_: object) -> None:
        raise ValueError(f"the columns do not have the documented shapes {folder}")

    directory = worker_dir(tmp_path / "again", folder)
    monkeypatch.setattr(query_worker, "_voronoi3d", own_check_fails)
    assert run_worker(directory, monkeypatch) == query_worker.EXIT_ERROR
    assert not (directory / "error.json").exists()

    def out_of_memory(*_: object) -> None:
        query_worker._call(
            LibraryCall("oom", (), ()), type("L", (), {"oom": staticmethod(_oom)}), {}
        )

    directory = worker_dir(tmp_path / "oom", folder)
    monkeypatch.setattr(query_worker, "_voronoi3d", out_of_memory)
    assert run_worker(directory, monkeypatch) == query_worker.EXIT_MEMORY
    assert not (directory / "error.json").exists()


def _oom() -> None:
    raise MemoryError


def small_columns() -> dict:
    square = np.array([[-1.0, -1.0], [1.0, -1.0], [1.0, 1.0], [-1.0, 1.0]])
    return {
        "sounding": np.array([0, 2]),
        "xy": np.array([[0.0, 0.0], [3.0, 0.0]]),
        "elevation": np.array([10.0, 11.0]),
        "poly_xy": np.r_[square, square + [3.0, 0.0]],
        "poly_offset": np.array([0, 4, 8]),
        "z": np.array([0.0, 5.0, 10.0]),
        "iz": np.array([0, 1]),
        "values": np.array([[1.0, 2.0], [3.0, np.nan]]),
        "key": "Median",
        "im": 1,
        "log": False,
        "is_discrete": False,
        "clim": [1.0, 3.0],
        "cmap_rgb": np.zeros((256, 3)),
    }


@pytest.mark.parametrize(("value", "expected"), [(None, 0), (0, 0), (3, 3), (np.int64(2), 2)])
def test_n_duplicate_defaults_to_zero_for_an_older_library(value: object, expected: int):
    from integrate_ui.adapter.results_io import pack_voronoi

    columns = small_columns()
    if value is not None:
        columns["n_duplicate"] = value
    _, _, result = pack_voronoi(columns, Voronoi3dParams(model=1, stat="Median"), 3, "ig.x()")
    assert result["n_duplicate"] == expected
    assert result["n_wedges"] == 4 * 2 + 4 * 1


@pytest.mark.parametrize("value", [-1, 1.5, "x"])
def test_a_bad_n_duplicate_is_refused(value: object):
    from integrate_ui.adapter.results_io import pack_voronoi

    columns = {**small_columns(), "n_duplicate": value}
    with pytest.raises(ValueError):
        pack_voronoi(columns, Voronoi3dParams(model=1, stat="Median"), 3, "ig.x()")
