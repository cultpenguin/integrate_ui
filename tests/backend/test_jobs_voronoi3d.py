"""HTTP tests for the `voronoi3d` job: a posterior statistic on exact 3D Voronoi columns (`post_to_voronoi_columns`).

A tiny POST + DATA + PRIOR trio (`h5_fixtures.make_voronoi_trio`: 12 soundings at UTM-size coordinates, NaN below
the DOI of one sounding, one sounding all NaN) runs through estimate -> start -> poll -> result. The served blocks
are compared with a direct library call on the same files (golden), the `.vtu` download with
`ig.voronoi_columns_to_grid` of those columns. The recorder fixture of `test_explore_api` (no path, library or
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
    assert (request.stride, request.iz_step, request.z_max, request.r_max) == (1, 1, None, 150.0)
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
        'ig.post_to_voronoi_columns(<POST>, ii=np.arange(12), im=1, key="Median", r_max=150.0, '
        "iz_step=1, f_data_h5=<DATA>, f_prior_h5=<PRIOR>)"
    )


# -- the estimate --------------------------------------------------------------------------------------------


def test_suggested_stride_and_size_on_the_measured_file_shape():
    # 66,870 soundings x 126 layers (the file the library's timings were measured on)
    size = query_job.voronoi_size(66870, 126, 1)
    assert (size.n_columns, size.layer_cells, size.over_cap) == (66870, 66870 * 126, False)
    assert size.suggested_stride == 6  # every 5th: 1,685,124 cells > 1.5 M; every 6th: 1,404,270
    assert -(-66870 // 6) * 126 <= query_job.VORONOI_DEFAULT_LAYER_CELLS < -(-66870 // 5) * 126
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
    assert v["default_layer_cells"] == 1_500_000 and v["max_layer_cells"] == 12_000_000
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
        {"stat": "P", "model": 2},  # (N, classes, layers): not a statistic per layer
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
    assert opened.get("/api/jobs/0123456789abcdef/voronoi3d.vtu").status_code == 404
    assert opened.get("/api/jobs/not-a-job/voronoi3d").status_code == 422


# -- the worker, end to end ----------------------------------------------------------------------------------


@pytest.mark.slow
def test_columns_match_the_library_and_the_vtu_its_grid(
    opened: TestClient, folder: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    estimate = opened.post("/api/jobs/estimate", json=body()).json()["voronoi3d"]
    status = run(opened)
    assert status["state"] == "done", status
    assert status["progress"] == {"done": 1, "total": 1, "fraction": 1.0, "indeterminate": True}
    assert status["voronoi3d_params"] == {
        "model": 1,
        "stat": "Median",
        "stride": 1,
        "iz_step": 1,
        "z_max": None,
        "r_max": 150.0,
    }
    assert status["question_text"] == "3D M1 Median, every sounding"
    call = (
        'ig.post_to_voronoi_columns(<POST>, ii=np.arange(12), im=1, key="Median", r_max=150.0, '
        "iz_step=1, f_data_h5=<DATA>, f_prior_h5=<PRIOR>)"
    )
    assert status["library_calls"] == [call]

    meta, blocks = served(opened, status["id"])
    lib = library_columns(folder, ii=np.arange(N), im=1, key="Median", r_max=150.0, iz_step=1)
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
    assert result["n_wedges"] == wedges == 320
    assert result["n_finite_cells"] == nc * nz - 2 and result["layer_cells"] == nc * nz
    assert result["body_bytes"] == sum(b["nbytes"] for b in meta["blocks"])
    assert result["max_vtu_wedges"] == 6_000_000

    # the .vtu: refused above the wedge cap, else the library's own grid of the same columns
    monkeypatch.setattr(query_job, "VORONOI_MAX_VTU_WEDGES", wedges - 1)
    refused = opened.get(f"/api/jobs/{status['id']}/voronoi3d.vtu")
    assert refused.status_code == 409 and refused.json() == TOO_MANY_WEDGES
    monkeypatch.setattr(query_job, "VORONOI_MAX_VTU_WEDGES", wedges)
    download = opened.get(f"/api/jobs/{status['id']}/voronoi3d.vtu")
    assert download.status_code == 200
    assert download.headers["content-type"] == "application/octet-stream"
    assert 'filename="post_Median_voronoi3d.vtu"' in download.headers["content-disposition"]
    target = tmp_path / "download.vtu"
    target.write_bytes(download.content)
    pv = importlib.import_module("pyvista")
    grid = pv.read(str(target))
    golden = importlib.import_module("integrate").voronoi_columns_to_grid(lib)
    assert grid.n_cells == golden.n_cells == wedges
    np.testing.assert_allclose(np.sort(grid.cell_data["value"]), np.sort(golden.cell_data["value"]))
    assert again_same(opened, status["id"], download.content)

    # a changed posterior: the result is refused
    stamp = (folder / "post.h5").stat()
    os.utime(folder / "post.h5", ns=(stamp.st_atime_ns, stamp.st_mtime_ns + 10**9))
    changed = opened.get(f"/api/jobs/{status['id']}/voronoi3d")
    assert changed.status_code == 409 and changed.json() == NOT_POSTERIOR


def again_same(client: TestClient, job_id: str, content: bytes) -> bool:
    """A second download serves the file built by the first."""
    return client.get(f"/api/jobs/{job_id}/voronoi3d.vtu").content == content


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
