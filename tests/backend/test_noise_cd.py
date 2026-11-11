"""Noise given as a covariance `Cd` (inventory §3, R-U13): the data browser and the explore sounding show
`sqrt(diag(Cd))`: the sounding's own matrix for a 3-D `Cd (N, G, G)`, the shared matrix for a 2-D `Cd (G, G)` (as the
sampler uses it for every sounding). Before the fix a 2-D `Cd` was read as `sqrt(Cd[i, :])` (a row of the matrix)
and the type's noise was not even found unless `G == N`.
"""

import json
import math
from collections.abc import Callable
from pathlib import Path

import h5py
import numpy as np
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from inversion_fixtures import G1, NDP, make_data, make_prior


@pytest.fixture
def client(
    tmp_path: Path, make_app: Callable[..., FastAPI], make_client: Callable[..., TestClient]
) -> TestClient:
    make_prior(tmp_path / "PRIOR.h5", n=300)
    make_data(tmp_path / "DATA_2d.h5", tmp_path / "PRIOR.h5", cd="2d")
    make_data(tmp_path / "DATA_3d.h5", tmp_path / "PRIOR.h5", cd="3d")
    for name in ("2d", "3d"):
        with h5py.File(tmp_path / f"POST_{name}.h5", "w") as f:
            f["i_use"] = np.zeros((NDP, 4), dtype="i8")
            f["T"] = np.ones(NDP)
            f["EV"] = np.zeros(NDP)
            f.attrs["f5_data"] = f"DATA_{name}.h5"
            f.attrs["f5_prior"] = "PRIOR.h5"
    app = make_app(read_only=True)
    c = make_client(app)
    assert c.post("/api/project/open", json={"path": str(tmp_path)}).status_code == 200
    return c


def blocks(response) -> tuple[dict, dict[str, np.ndarray]]:
    assert response.status_code == 200, response.text
    meta = json.loads(response.headers["x-array-meta"])
    flat = np.frombuffer(response.content, dtype="<f4")
    out = {}
    for b in meta["blocks"]:
        out[b["name"]] = flat[b["offset"] : b["offset"] + math.prod(b["shape"])].reshape(b["shape"])
    return meta, out


def expected(tmp: Path, name: str, index: int) -> np.ndarray:
    with h5py.File(tmp / f"DATA_{name}.h5", "r") as f:
        cd = f["D1/Cd"][()]
    matrix = cd[index] if cd.ndim == 3 else cd
    return np.sqrt(np.diag(matrix)).astype("<f4")


@pytest.mark.parametrize("name", ["2d", "3d"])
def test_cd_noise_is_the_square_root_of_the_diagonal(client: TestClient, tmp_path: Path, name: str):
    summary = client.get("/api/project/data/summary", params={"path": f"DATA_{name}.h5"}).json()
    assert summary["data_types"][0]["noise_source"] == "Cd"
    for index in (0, 7, NDP - 1):  # 7 and NDP - 1 are past the 2-D matrix's G1 rows
        want = expected(tmp_path, name, index)
        meta, b = blocks(
            client.get(
                "/api/project/data/sounding",
                params={"path": f"DATA_{name}.h5", "data": 1, "index": index},
            )
        )
        assert meta["noise_source"] == "Cd"
        np.testing.assert_allclose(b["d_std"], want, rtol=1e-6)
        meta, b = blocks(
            client.get(
                "/api/project/explore/sounding",
                params={"path": f"POST_{name}.h5", "index": index, "nr": 2},
            )
        )
        assert meta["noise_source"] == "Cd"
        np.testing.assert_allclose(b["d_std"], want, rtol=1e-6)
    line = client.get(
        "/api/project/data/line", params={"path": f"DATA_{name}.h5", "data": 1, "line": 2}
    )
    assert line.status_code == 200, line.text
    meta = json.loads(line.headers["x-array-meta"])
    body = np.frombuffer(line.content, dtype="<f4").reshape(meta["shape"])
    for row in body:
        index = int(row[2])
        np.testing.assert_allclose(row[3 + G1 :], expected(tmp_path, name, index), rtol=1e-6)
    if name == "2d":  # one shared matrix: every sounding has the same noise
        assert np.allclose(body[:, 3 + G1 :], body[0, 3 + G1 :])
