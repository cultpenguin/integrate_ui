"""The probability of one class of a discrete model in the 3D view (design view-3d §0.1): `stat` `P` with `class_id`.

`post_to_voronoi_columns` has no class option: the job calls it with `Mode` (the cells, their order, the layers) and
reads `/M{im}/P[:, index of class_id, iz]` itself for those cells. The fixture trio (`h5_fixtures.make_voronoi_trio`:
M2 discrete, 3 classes with ids 1..3 named a, b, c, 3 layers) gets a `P` that differs by class and cell.
"""

import importlib
import json
from collections.abc import Callable
from pathlib import Path
from typing import Any

import h5_fixtures as fx
import numpy as np
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from integrate_ui.adapter.library_calls import probability_comment, voronoi_key
from integrate_ui.jobs.models import VORONOI3D_BLOCKS, Voronoi3dParams
from test_explore_api import (  # noqa: F401 - the autouse recorder fixture must be visible here
    fetch,
    manifest,
    no_secret_in_any_response,
)
from test_jobs_voronoi3d import (
    CONSTANT_422,
    NOT_POSTERIOR,
    N,
    body,
    library_columns,
    run,
    run_worker,
    wait,
    worker_dir,
)
from test_jobs_voronoi3d_uncertainty import (
    PLAIN_META_KEYS,
    as_array,
    edit_post,
    open_client,
    raw_blocks,
)

MakeClient = Callable[..., TestClient]
MakeApp = Callable[..., FastAPI]

COMMENT = (
    "# values: /M2/P[:, {index}, iz] of POST.h5 (class_id {cid}, {name}), read by the app: "
    "post_to_voronoi_columns has no class option yet"
)
MODE_CALL = (
    'ig.post_to_voronoi_columns(<POST>, ii=np.arange(12), im=2, key="Mode", r_max=150.0, '
    "iz_step=1, f_data_h5=<DATA>, f_prior_h5=<PRIOR>)"
)
ENTROPY_CALL = (
    'ig.post_to_voronoi_columns(<POST>, ii=columns["sounding"], im=2, key="Entropy", r_max=150.0, '
    "iz_step=1, f_data_h5=<DATA>, f_prior_h5=<PRIOR>)"
)


def probabilities() -> np.ndarray:
    """`[N, 3, 3]` class probabilities that differ by class, sounding and layer and sum to 1 over the classes."""
    i, c, k = np.meshgrid(np.arange(N), np.arange(3), np.arange(3), indexing="ij")
    raw = 1.0 + 0.3 * c + 0.1 * i + 0.2 * k * (c - 1)
    return raw / raw.sum(axis=1, keepdims=True)


def put_p(f: Any, p: np.ndarray) -> None:
    del f["M2/P"]
    f["M2/P"] = p


def make_p(f: Any) -> None:
    put_p(f, probabilities())


def with_nan_p(f: Any) -> None:
    p = probabilities()
    p[3, :, 2] = np.nan  # no probability below the DOI of sounding 3 (its Mode stays finite)
    p[7, :, :] = np.nan  # sounding 7 has none at all: its column stays, all NaN
    put_p(f, p)


@pytest.fixture
def folder(tmp_path: Path) -> Path:
    root = tmp_path / "proj"
    root.mkdir()
    manifest(root)
    fx.make_voronoi_trio(root)
    edit_post(root, make_p)
    return root


@pytest.fixture
def opened(make_app: MakeApp, make_client: MakeClient, folder: Path) -> TestClient:
    return open_client(make_app, make_client, folder)


def p_body(class_id: int | None = 2, **kw: object) -> dict:
    return body(**{"model": 2, "stat": "P", "class_id": class_id, **kw})


def result(client: TestClient, status: dict) -> tuple[dict, dict[str, np.ndarray]]:
    assert status["state"] == "done", status
    meta, parts = raw_blocks(client.get(f"/api/jobs/{status['id']}/voronoi3d"))
    names = [b["name"] for b in meta["blocks"]]
    return meta, {n: as_array(p, b) for n, p, b in zip(names, parts, meta["blocks"], strict=True)}


def mode_cells(folder: Path, **kw: Any) -> dict:
    """The library's own call on the same files with `Mode`: the cells the probability must sit on."""
    args: dict[str, Any] = {
        "ii": np.arange(N),
        "im": 2,
        "key": "Mode",
        "r_max": 150.0,
        "iz_step": 1,
    }
    return library_columns(folder, **{**args, **kw})


# -- the request ---------------------------------------------------------------------------------------------


@pytest.mark.parametrize(
    "change",
    [
        {"class_id": None},  # P without a class
        {"stat": "Mode"},  # a class with another statistic
        {"stat": "Median", "model": 1},
        {"class_id": -1},
        {"class_id": 1.5},
        {"class_id": "2"},
        {"class_id": True},
    ],
)
def test_p_and_class_id_go_together_else_the_constant_422(opened: TestClient, change: dict):
    for route in ("/api/jobs/estimate", "/api/jobs"):
        response = opened.post(route, json=p_body(**change))
        assert response.status_code == 422, (route, change)
        assert response.json() == CONSTANT_422
    assert opened.post("/api/jobs/estimate", json=body(model=2, stat="Mode")).status_code == 200


def test_the_request_model_ties_p_to_class_id():
    with pytest.raises(ValueError, match="class_id"):
        Voronoi3dParams(model=2, stat="P")
    with pytest.raises(ValueError, match="class_id"):
        Voronoi3dParams(model=2, stat="Mode", class_id=1)
    assert Voronoi3dParams(model=2, stat="P", class_id=3).describe() == (
        "3D M2 P(class 3), every sounding"
    )


@pytest.mark.parametrize("class_id", [0, 4, 99])
def test_an_unknown_class_is_refused_as_explore_does(opened: TestClient, class_id: int):
    for route in ("/api/jobs/estimate", "/api/jobs"):
        response = opened.post(route, json=p_body(class_id))
        assert response.status_code == 409, route
        assert response.json() == NOT_POSTERIOR
    assert fetch(opened, "map", model=2, stat="P", layer=0, class_id=class_id).status_code == 409


def test_p_of_a_continuous_model_or_a_file_without_p_is_refused(
    opened: TestClient, folder: Path, make_app: MakeApp, make_client: MakeClient
):
    assert opened.post("/api/jobs/estimate", json=p_body(model=1)).status_code == 409
    edit_post(folder, lambda f: f.__delitem__("M2/P"))
    client = open_client(make_app, make_client, folder)
    assert client.post("/api/jobs/estimate", json=p_body()).status_code == 409
    assert client.post("/api/jobs", json=p_body()).status_code == 409


def test_the_key_of_the_library_call_and_the_comment_line():
    params = Voronoi3dParams(model=2, stat="P", class_id=2)
    assert voronoi_key(params, ["Mode", "Entropy", "P"]) == "Mode"
    assert voronoi_key(params, ["Entropy", "P"]) == "Entropy"
    assert voronoi_key(params, ["P"]) is None
    assert voronoi_key(Voronoi3dParams(model=1, stat="Median"), ["Mean"]) == "Median"
    assert probability_comment(params, 1, "b") == COMMENT.format(index=1, cid=2, name="b")
    assert probability_comment(params, 1, "") == (
        "# values: /M2/P[:, 1, iz] of POST.h5 (class_id 2), read by the app: "
        "post_to_voronoi_columns has no class option yet"
    )


@pytest.mark.slow
def test_a_model_without_mode_takes_its_cells_from_entropy(
    folder: Path, make_app: MakeApp, make_client: MakeClient
):
    edit_post(folder, lambda f: f.__delitem__("M2/Mode"))
    client = open_client(make_app, make_client, folder)
    status = run(client, **p_body())
    assert status["state"] == "done", status
    assert status["library_calls"][0] == MODE_CALL.replace('"Mode"', '"Entropy"')
    assert status["library_calls"][-1] == COMMENT.format(index=1, cid=2, name="b")


# -- the estimate --------------------------------------------------------------------------------------------


def test_the_estimate_counts_the_bytes_of_p(opened: TestClient):
    response = opened.post("/api/jobs/estimate", json=p_body())
    assert response.status_code == 200, response.text
    estimate = response.json()
    mode = opened.post("/api/jobs/estimate", json=body(model=2, stat="Mode")).json()
    assert estimate["post_bytes"] == N * 3 * 3 * 8  # P: [N, 3 classes, 3 layers] float64
    assert estimate["voronoi3d"] == mode["voronoi3d"]  # the same columns, layers and transfer
    assert estimate["voronoi3d"]["n_columns"] == N and estimate["voronoi3d"]["n_layers"] == 3
    unc = opened.post("/api/jobs/estimate", json=p_body(uncertainty_stat="auto")).json()
    assert unc["post_bytes"] == estimate["post_bytes"] + N * 3 * 8  # plus Entropy
    assert unc["voronoi3d"]["transfer_bytes"] == estimate["voronoi3d"]["transfer_bytes"] + N * 3 * 4


# -- the result ------------------------------------------------------------------------------------------------


@pytest.mark.slow
@pytest.mark.parametrize(("class_id", "index", "name"), [(1, 0, "a"), (2, 1, "b"), (3, 2, "c")])
def test_the_cells_are_the_librarys_and_the_values_are_explores_p(
    opened: TestClient, folder: Path, class_id: int, index: int, name: str
):
    status = run(opened, **p_body(class_id))
    meta, blocks = result(opened, status)
    assert list(blocks) == list(VORONOI3D_BLOCKS)

    # the cells, their order and the layers: the library's own call with Mode
    lib = mode_cells(folder)
    origin = np.asarray(meta["origin"][:2])
    assert blocks["sounding"].tolist() == lib["sounding"].tolist()
    assert meta["iz"] == lib["iz"].tolist() and meta["z"] == lib["z"].tolist()
    np.testing.assert_array_equal(blocks["xy"], (lib["xy"] - origin).astype("<f4"))
    np.testing.assert_array_equal(blocks["poly_xy"], (lib["poly_xy"] - origin).astype("<f4"))
    assert blocks["poly_offset"].tolist() == lib["poly_offset"].tolist()
    assert meta["n_columns"] == lib["xy"].shape[0]

    # the values: /M2/P[:, index, iz], what Explore's map draws at the same layer
    expected = probabilities()[:, index, :].astype("f4")
    rows = blocks["sounding"].astype(int)
    np.testing.assert_allclose(blocks["values"], expected[rows], rtol=1e-6)
    for layer, iz in enumerate(meta["iz"]):
        mapped = fetch(opened, "map", model=2, stat="P", layer=iz, class_id=class_id)
        assert mapped.status_code == 200
        shape = json.loads(mapped.headers["x-array-meta"])["shape"]
        explore = np.frombuffer(mapped.content, "<f4").reshape(shape)  # x, y, value, line
        np.testing.assert_array_equal(blocks["values"][:, layer], explore[2][rows])
    np.testing.assert_allclose(probabilities().sum(axis=1), 1.0, atol=1e-6)  # the classes sum to 1

    assert meta["stat"] == "P" and meta["model"] == 2 and meta["log"] is False
    assert meta["is_discrete"] is True and meta["clim"] == [0.0, 1.0]
    assert meta["class_id"] == class_id and meta["class_name"] == name
    assert "classes" not in meta
    assert meta["colour_source"].startswith("get_colormap_and_limits('temperature'), 0 to 1")
    assert meta["value_range"] == pytest.approx(
        [float(blocks["values"].min()), float(blocks["values"].max())]
    )
    colours = importlib.import_module("matplotlib.colors")
    cmap, _ = importlib.import_module("integrate.integrate_plot").get_colormap_and_limits(
        "temperature"
    )
    assert meta["lut"] == [colours.to_hex(c) for c in cmap(np.linspace(0, 1, 256))]
    explore_meta = fetch(opened, "map", model=2, stat="P", layer=0, class_id=class_id)
    assert meta["lut"] == json.loads(explore_meta.headers["x-array-meta"])["lut"]
    assert status["library_calls"] == [
        MODE_CALL,
        COMMENT.format(index=index, cid=class_id, name=name),
    ]
    assert meta["library_call"].split("\n") == status["library_calls"]
    assert status["voronoi3d_params"]["class_id"] == class_id
    assert status["voronoi3d_result"]["n_finite_cells"] == N * 3


@pytest.mark.slow
def test_nan_in_p_is_nan_in_the_cell_and_the_cell_order_is_kept(
    folder: Path, make_app: MakeApp, make_client: MakeClient
):
    edit_post(folder, with_nan_p)
    client = open_client(make_app, make_client, folder)
    status = run(client, **p_body(2))
    meta, blocks = result(client, status)
    lib = mode_cells(folder)
    assert blocks["sounding"].tolist() == lib["sounding"].tolist()  # sounding 7 keeps its column
    rows = blocks["sounding"].tolist()
    values = blocks["values"]
    assert np.isnan(values[rows.index(7)]).all()
    assert np.isnan(values[rows.index(3), 2]) and np.isfinite(values[rows.index(3), :2]).all()
    finite = int(np.isfinite(values).sum())
    assert finite == status["voronoi3d_result"]["n_finite_cells"] == (N - 1) * 3 - 1
    assert 0.0 <= meta["value_range"][0] <= meta["value_range"][1] <= 1.0


@pytest.mark.slow
def test_a_probability_that_is_nan_everywhere_fails_and_the_mode_does_not(
    folder: Path, make_app: MakeApp, make_client: MakeClient
):
    edit_post(folder, lambda f: put_p(f, np.full((N, 3, 3), np.nan)))
    client = open_client(make_app, make_client, folder)
    assert run(client, **p_body(2))["state"] == "failed"
    assert run(client, model=2, stat="Mode")["state"] == "done"


@pytest.mark.slow
def test_stride_and_layers_select_the_librarys_cells(opened: TestClient, folder: Path):
    status = run(opened, **p_body(3, stride=3, iz_step=2))
    meta, blocks = result(opened, status)
    lib = mode_cells(folder, ii=np.arange(N)[::3], iz_step=2)
    assert blocks["sounding"].tolist() == lib["sounding"].tolist() == [0, 3, 6, 9]
    assert meta["iz"] == lib["iz"].tolist() == [0, 2]
    expected = probabilities()[:, 2, :][[0, 3, 6, 9]][:, [0, 2]].astype("f4")
    np.testing.assert_allclose(blocks["values"], expected, rtol=1e-6)
    assert status["library_calls"][0] == (
        'ig.post_to_voronoi_columns(<POST>, ii=np.arange(12)[::3], im=2, key="Mode", r_max=150.0, '
        "iz_step=2, f_data_h5=<DATA>, f_prior_h5=<PRIOR>)"
    )


# -- the uncertainty option --------------------------------------------------------------------------------


@pytest.mark.slow
@pytest.mark.parametrize("requested", ["auto", "Entropy"])
def test_the_uncertainty_of_a_probability_is_entropy_on_the_same_cells(
    folder: Path, make_app: MakeApp, make_client: MakeClient, requested: str
):
    def entropy(f: Any) -> None:
        e = np.linspace(0.1, 0.9, N * 3).reshape(N, 3)
        e[5, :] = np.nan  # the second call leaves sounding 5 out: its row is NaN
        del f["M2/Entropy"]
        f["M2/Entropy"] = e

    edit_post(folder, entropy)
    edit_post(folder, with_nan_p)
    client = open_client(make_app, make_client, folder)
    status = run(client, **p_body(2, uncertainty_stat=requested))
    meta, blocks = result(client, status)
    assert [b["name"] for b in meta["blocks"]] == [*VORONOI3D_BLOCKS, "uncertainty"]
    assert meta["uncertainty_stat"] == "Entropy"
    assert status["library_calls"] == [
        MODE_CALL,
        ENTROPY_CALL,
        COMMENT.format(index=1, cid=2, name="b"),  # always the last line
    ]
    assert meta["library_call"].split("\n") == status["library_calls"]
    lib = mode_cells(folder)
    other = mode_cells(folder, ii=lib["sounding"], key="Entropy")
    assert 5 not in other["sounding"]
    rows = blocks["sounding"].tolist()
    assert rows == lib["sounding"].tolist()
    spread = blocks["uncertainty"]
    assert spread.shape == blocks["values"].shape
    assert np.isnan(spread[rows.index(5)]).all()
    for r, s in enumerate(rows):
        if s != 5:
            k = other["sounding"].tolist().index(s)
            np.testing.assert_array_equal(spread[r], other["values"][k].astype("f4"))
    both = np.isfinite(blocks["values"]) & np.isfinite(spread)
    expected = spread[both].astype(float)
    assert meta["uncertainty_range"] == pytest.approx([expected.min(), expected.max()])
    # sounding 7: an entropy but no probability, so no cell
    assert np.isfinite(spread[rows.index(7)]).all()
    assert np.isnan(blocks["values"][rows.index(7)]).all()


@pytest.mark.slow
def test_the_transfer_of_a_probability_with_uncertainty_is_within_the_estimate(opened: TestClient):
    estimate = opened.post("/api/jobs/estimate", json=p_body(uncertainty_stat="auto")).json()
    status = run(opened, **p_body(uncertainty_stat="auto"))
    assert status["state"] == "done", status
    response = opened.get(f"/api/jobs/{status['id']}/voronoi3d")
    assert len(response.content) <= estimate["voronoi3d"]["transfer_bytes"]


# -- the other statistics are untouched, the .vtu follows ----------------------------------------------------


@pytest.mark.slow
def test_a_job_without_the_option_has_no_class_field(opened: TestClient):
    status = run(opened, model=2, stat="Mode")
    assert status["state"] == "done", status
    meta, _ = raw_blocks(opened.get(f"/api/jobs/{status['id']}/voronoi3d"))
    assert set(meta) == PLAIN_META_KEYS
    assert status["library_calls"] == [MODE_CALL]


@pytest.mark.slow
def test_the_vtu_of_a_probability_holds_the_probability_and_the_comment(
    opened: TestClient, folder: Path
):
    status = run(opened, **p_body(2))
    assert status["state"] == "done", status
    vtu = opened.post("/api/jobs", json={"kind": "voronoi3d_vtu", "parent": status["id"]})
    assert vtu.status_code == 200, vtu.text
    exported = wait(opened, vtu.json()["id"])
    assert exported["state"] == "done", exported
    assert exported["library_calls"] == [
        MODE_CALL,
        COMMENT.format(index=1, cid=2, name="b"),
        "ig.voronoi_columns_to_grid(columns)",
    ]
    target = folder.parent / "p.vtu"
    target.write_bytes(opened.get(f"/api/jobs/{exported['id']}/vtu").content)
    grid = importlib.import_module("pyvista").read(str(target))
    values = np.asarray(grid.cell_data["value"])
    assert values.min() >= probabilities()[:, 1, :].min() - 1e-6
    assert values.max() <= probabilities()[:, 1, :].max() + 1e-6


def test_the_worker_writes_the_probability_meta(
    tmp_path: Path, folder: Path, monkeypatch: pytest.MonkeyPatch
):
    from integrate_ui.adapter import query_worker

    directory = worker_dir(tmp_path, folder)
    spec = json.loads((directory / "spec.json").read_text())
    spec["request"] = p_body(3)
    spec["stats"] = ["Mode", "Entropy", "P"]
    (directory / "spec.json").write_text(json.dumps(spec))
    assert run_worker(directory, monkeypatch) == query_worker.EXIT_OK
    written = json.loads((directory / query_worker.META).read_text())
    assert written["meta"]["class_id"] == 3 and written["meta"]["class_name"] == "c"
    comment = COMMENT.format(index=2, cid=3, name="c")
    assert written["meta"]["library_call"].split("\n")[-1] == comment
