"""HTTP tests for `POST /api/project/explore/profile`: a profile along a polyline drawn on the map.

Synthetic POST and PRIOR files are built with h5py in `tmp_path`. The selection and the offsets must be the library's
`find_points_along_line_segments` (compared here with a direct call on all soundings); the chainage is checked by hand
on a two-segment polyline. The recorder of `test_explore_api` (no path, library or traceback text in any response)
is active for every test here.
"""

import importlib
import json
import math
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
    HEX,
    manifest,
    no_secret_in_any_response,
)

MakeClient = Callable[..., TestClient]
MakeApp = Callable[..., FastAPI]
URL = "/api/project/explore/profile"
CONSTANT_422 = {"detail": "invalid request"}
L = 6  # layers of M1
L2 = 4  # layers of the discrete M2
NAMES = ["Sand", "Clay", "Till"]
CLASS_COLOURS = np.array([[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]])
M1_CMAP = np.array(  # (3, 5) as the library stores a `cmap` attribute: one column per colour
    [[0.0, 0.2, 0.5, 0.8, 1.0], [0.0, 0.6, 1.0, 0.4, 0.0], [1.0, 0.8, 0.2, 0.1, 0.0]]
)
COLUMNS = ["distance", "x", "y", "elevation", "sounding_index", "offset", "line_id"]
# two segments: 93 m east along y = 2003, then 94 m north along x = 1098
POLYLINE = [[1005.0, 2003.0], [1098.0, 2003.0], [1098.0, 2097.0]]
BUFFER = 4.0
UTM_SHIFT = (541736.37, 6172470.61)  # real UTM magnitudes, not whole metres


def grid() -> tuple[np.ndarray, np.ndarray]:
    """A 10 m grid over x 1000..1100, y 2000..2100 in a shuffled file order, one duplicate of (1050, 2000) last
    and one sounding without coordinates."""
    gx, gy = np.meshgrid(np.arange(1000.0, 1101.0, 10.0), np.arange(2000.0, 2101.0, 10.0))
    order = np.random.default_rng(7).permutation(gx.size)
    x = np.concatenate([gx.ravel()[order], [np.nan, 1050.0]])
    y = np.concatenate([gy.ravel()[order], [2050.0, 2000.0]])
    return x, y


X, Y = grid()
N = X.size
LINES = 100.0 + np.arange(N) % 7  # a LINE value per sounding
ORIGIN = [1005.0, 2003.0]  # the first vertex of POLYLINE, rounded to whole metres


def median() -> np.ndarray:
    return 10 + np.arange(N)[:, None] + 0.5 * np.arange(L)[None, :]


def mode_ids() -> np.ndarray:
    return 1 + (np.arange(N)[:, None] + np.arange(L2)[None, :]) % 3


def probabilities() -> np.ndarray:
    i, c, layer = np.meshgrid(np.arange(N), np.arange(3), np.arange(L2), indexing="ij")
    return np.where(c == (i + layer) % 3, 0.6, 0.2)


def make_post(
    path: Path,
    *,
    f5_prior: str | None = "prior.h5",
    geometry: bool = True,
    lines: bool = True,
    shift: tuple[float, float] = (0.0, 0.0),
) -> Path:
    with h5py.File(path, "w") as f:
        if geometry:
            f["UTMX"] = (X + shift[0])[:, None]
            f["UTMY"] = (Y + shift[1])[:, None]
        if lines:
            f["LINE"] = LINES[:, None]
        f["ELEVATION"] = (50.0 - 0.1 * np.arange(N))[:, None]
        f["EV"] = -np.arange(N, dtype="f8")
        f["T"] = 1 + np.arange(N, dtype="f8")
        f["i_use"] = np.zeros((N, 2), dtype="i8")
        f["M1/Median"] = median()
        f["M1/Std"] = np.full((N, L), 0.5)
        f["M2/Mode"] = mode_ids().astype("f4")
        f["M2/Entropy"] = np.full((N, L2), 0.25, dtype="f4")
        f["M2/P"] = probabilities().astype("f4")
        if f5_prior is not None:
            f.attrs["f5_prior"] = f5_prior
    return path


def make_prior(path: Path) -> Path:
    with h5py.File(path, "w") as f:
        m1 = f.create_dataset("M1", data=np.full((20, L), 50.0))
        m1.attrs["name"] = "Resistivity"
        m1.attrs["is_discrete"] = 0
        m1.attrs["x"] = 3.0 * np.arange(L)
        m1.attrs["clim"] = np.array([0.1, 2600.0])
        m1.attrs["cmap"] = M1_CMAP
        m2 = f.create_dataset("M2", data=np.ones((20, L2)))
        m2.attrs["name"] = "Lithology"
        m2.attrs["is_discrete"] = 1
        m2.attrs["x"] = 5.0 * np.arange(L2)
        m2.attrs["class_id"] = np.array([1, 2, 3])
        m2.attrs["class_name"] = np.array([n.encode() for n in NAMES])
        m2.attrs["cmap"] = CLASS_COLOURS.T
    return path


@pytest.fixture
def folder(tmp_path: Path) -> Path:
    root = tmp_path / "proj"
    root.mkdir()
    manifest(root)
    make_post(root / "post.h5")
    make_prior(root / "prior.h5")
    make_post(root / "nogeom.h5", geometry=False)
    make_post(root / "noprior.h5", f5_prior="missing.h5")
    make_post(root / "nolines.h5", lines=False)
    make_post(root / "utm.h5", shift=UTM_SHIFT)
    with h5py.File(root / "data.h5", "w") as f:
        f["UTMX"] = X[:, None]
        f["UTMY"] = Y[:, None]
    return root


@pytest.fixture
def opened(make_app: MakeApp, make_client: MakeClient, folder: Path) -> TestClient:
    client = make_client(make_app())
    assert client.post("/api/project/open", json={"path": str(folder)}).status_code == 200
    return client


def profile(client: TestClient, **body: object) -> httpx.Response:
    request = {
        "path": "post.h5",
        "model": 1,
        "stat": "Median",
        "polyline": POLYLINE,
        "buffer": BUFFER,
        **body,
    }
    return client.post(URL, json={k: v for k, v in request.items() if v is not None})


def served(response: httpx.Response) -> tuple[dict, np.ndarray]:
    assert response.status_code == 200, response.text
    assert response.headers["content-type"] == "application/octet-stream"
    assert response.headers["cache-control"] == "no-store"
    raw = response.headers["x-array-meta"]
    meta = json.loads(raw)
    assert raw.isascii() and raw == json.dumps(meta, separators=(",", ":"))
    assert meta["dtype"] == "float32" and meta["endianness"] == "little" and meta["order"] == "C"
    assert meta["columns"] == COLUMNS
    assert len(response.content) == 4 * math.prod(meta["shape"])
    assert all(HEX.fullmatch(c) for c in meta["lut"])
    return meta, np.frombuffer(response.content, dtype="<f4").reshape(meta["shape"])


def library_selection(polyline: list[list[float]], buffer: float) -> tuple[np.ndarray, np.ndarray]:
    plot = importlib.import_module("integrate.integrate_plot")
    line = np.asarray(polyline)
    index, offset, _ = plot.find_points_along_line_segments(
        X, Y, line[:, 0], line[:, 1], tolerance=buffer
    )
    return np.asarray(index), np.asarray(offset)


def at(x: float, y: float) -> list[int]:
    """File indices of the soundings at (x, y)."""
    return np.flatnonzero((X == x) & (Y == y)).tolist()


# -- selection, chainage, order ---------------------------------------------------------------------------


def test_the_selection_and_the_offsets_are_the_librarys(opened: TestClient):
    for polyline, buffer in (
        (POLYLINE, BUFFER),
        (POLYLINE, 12.0),
        ([[990.0, 1990.0], [1110.0, 2110.0]], 7.5),  # the diagonal
        ([[1000.0, 2000.0], [1100.0, 2000.0], [1000.0, 2100.0], [1100.0, 2100.0]], 30.0),
        ([[1040.0, 2040.0], [1040.0, 2040.0], [1060.0, 2060.0]], 5.0),  # a degenerate segment
    ):
        _, body = served(profile(opened, polyline=polyline, buffer=buffer))
        index, offset = library_selection(polyline, buffer)
        assert index.size > 0
        got = body[:, 4].astype(np.int64)
        assert sorted(got.tolist()) == index.tolist(), (polyline, buffer)
        by_index = dict(zip(got.tolist(), body[:, 5].tolist(), strict=True))
        np.testing.assert_allclose([by_index[i] for i in index], offset, rtol=1e-6, atol=1e-4)


def test_distance_is_the_chainage_along_a_two_segment_polyline(opened: TestClient):
    meta, body = served(profile(opened))
    rows = {int(i): row for i, row in zip(body[:, 4], body, strict=True)}
    expected: dict[int, tuple[float, float]] = {}  # index -> (distance, offset)
    for x in range(1010, 1091, 10):  # first segment, 3 m south of it
        for i in at(float(x), 2000.0):
            expected[i] = (x - 1005.0, 3.0)
    for y in range(2010, 2091, 10):  # second segment, 2 m east of it
        for i in at(1100.0, float(y)):
            expected[i] = (93.0 + y - 2003.0, 2.0)
    # the corner (1100, 2000) is as close to the end of segment 0 as to the start of segment 1: the library takes
    # the first segment, the chainage is 93 either way; (1100, 2100) lies beyond the end of the polyline
    expected[at(1100.0, 2000.0)[0]] = (93.0, math.sqrt(13.0))
    expected[at(1100.0, 2100.0)[0]] = (187.0, math.sqrt(13.0))
    assert set(rows) == set(expected)
    assert meta["shape"] == [len(expected), 7 + L]
    for i, (distance, offset) in expected.items():
        assert rows[i][0] == pytest.approx(distance, abs=1e-4)
        assert rows[i][5] == pytest.approx(offset, abs=1e-4)
        assert (rows[i][1], rows[i][2]) == (np.float32(X[i] - 1005.0), np.float32(Y[i] - 2003.0))
        assert rows[i][3] == np.float32(50.0 - 0.1 * i)
        assert rows[i][6] == LINES[i]
        np.testing.assert_array_equal(rows[i][7:], median()[i].astype("f4"))
    assert meta["polyline_length"] == pytest.approx(187.0)
    assert meta["n_vertices"] == 3 and meta["buffer"] == BUFFER
    assert meta["origin"] == ORIGIN


def test_x_and_y_are_relative_to_the_origin_and_keep_their_resolution_at_utm_scale(
    opened: TestClient,
):
    polyline = [[x + UTM_SHIFT[0], y + UTM_SHIFT[1]] for x, y in POLYLINE]
    meta, body = served(profile(opened, path="utm.h5", polyline=polyline))
    x0, y0 = meta["origin"]
    assert (x0, y0) == (float(round(polyline[0][0])), float(round(polyline[0][1])))
    assert (x0, y0) == (542741.0, 6174474.0) and x0.is_integer() and y0.is_integer()
    index = body[:, 4].astype(np.int64)
    assert index.size == 21  # the same soundings as without the shift
    utmx, utmy = X[index] + UTM_SHIFT[0], Y[index] + UTM_SHIFT[1]
    # float64 from the float32 column plus the origin: well below a millimetre (absolute float32 would be ~0.5 m)
    assert np.max(np.abs(body[:, 1].astype(np.float64) + x0 - utmx)) < 1e-3
    assert np.max(np.abs(body[:, 2].astype(np.float64) + y0 - utmy)) < 1e-3
    np.testing.assert_array_equal(body[:, 1], (utmx - x0).astype("f4"))


def test_line_id_is_nan_without_a_line_dataset(opened: TestClient):
    meta, body = served(profile(opened, path="nolines.h5"))
    assert meta["shape"][0] == 21 and np.isnan(body[:, 6]).all()
    _, body = served(profile(opened))
    np.testing.assert_array_equal(body[:, 6], LINES[body[:, 4].astype(np.int64)])


def test_rows_are_sorted_by_distance_then_by_sounding_index(opened: TestClient):
    _, body = served(profile(opened))
    distance, index = body[:, 0], body[:, 4]
    assert np.all(np.diff(distance) >= 0)
    duplicates = at(1050.0, 2000.0)  # one in the grid, one appended last: the same distance
    assert len(duplicates) == 2
    tied = [int(i) for i in index if int(i) in duplicates]
    assert tied == sorted(duplicates)
    assert body[:, 0][np.isin(index, duplicates)].tolist() == [45.0, 45.0]
    # the file order is shuffled, so sorting by distance is not the file order
    assert index.tolist() != sorted(index.tolist())


def test_a_sounding_without_coordinates_is_never_selected(opened: TestClient):
    _, body = served(profile(opened, polyline=[[1000.0, 2050.0], [1100.0, 2050.0]], buffer=1.0))
    assert N - 2 not in body[:, 4].astype(int).tolist()
    assert body.shape[0] == 11


def test_no_sounding_in_the_buffer_is_an_empty_200(opened: TestClient):
    meta, body = served(profile(opened, polyline=[[5000.0, 5000.0], [6000.0, 6000.0]]))
    assert meta["shape"] == [0, 7 + L] and body.size == 0
    assert meta["n_layers"] == L and meta["z"] == [3.0 * k for k in range(L)]
    assert meta["clim"] == [0.1, 2600.0]  # the colours do not depend on the (absent) values
    meta, body = served(
        profile(opened, model=2, stat="Mode", polyline=[[5000.0, 5000.0], [6000.0, 6000.0]])
    )
    assert meta["shape"] == [0, 7 + L2] and meta["kind"] == "categorical"


# -- colours and statistics -------------------------------------------------------------------------------


def test_colours_come_from_the_priors_clim_and_cmap(opened: TestClient, folder: Path):
    meta, _ = served(profile(opened))
    plot = importlib.import_module("integrate.integrate_plot")
    clim, cmap = plot.h5_get_clim_cmap(str(folder / "prior.h5"), "/M1")
    to_hex = importlib.import_module("matplotlib.colors").to_hex
    assert meta["lut"] == [to_hex(c) for c in cmap(np.linspace(0.0, 1.0, 256))]
    assert meta["lut"][0] == to_hex(M1_CMAP[:, 0]) and meta["lut"][-1] == to_hex(M1_CMAP[:, -1])
    assert meta["colour_rule"] == "prior_attrs"
    assert meta["clim"] == [float(v) for v in np.ravel(clim)] == [0.1, 2600.0]
    assert meta["log"] is True
    assert meta["clim_defined"] is True and meta["cmap_defined"] is True
    assert meta["colour_defined_in_prior"] is True
    assert meta["kind"] == "continuous" and len(meta["lut"]) == 256
    assert meta["z"] == [3.0 * k for k in range(L)] and meta["z_source"] == "prior"
    assert meta["label"] == "M1 Median, profile of 3 vertices, buffer 4 m"
    assert (meta["prior_file"], meta["prior_found_by"]) == ("prior.h5", "reference")


def test_without_the_prior_there_are_no_depths_and_the_data_range(opened: TestClient):
    meta, _ = served(profile(opened, path="noprior.h5"))
    assert meta["z"] is None and meta["z_source"] == "none"
    assert meta["colour_rule"] == "data_range" and meta["colour_defined_in_prior"] is False
    assert meta["prior_file"] is None and meta["prior_found_by"] is None


def test_discrete_mode_entropy_and_p(opened: TestClient):
    meta, body = served(profile(opened, model=2, stat="Mode"))
    index = body[:, 4].astype(np.int64)
    assert meta["shape"] == [index.size, 7 + L2] and meta["kind"] == "categorical"
    assert meta["clim"] == [0.5, 3.5] and meta["lut"] == ["#ff0000", "#00ff00", "#0000ff"]
    assert [(c["id"], c["name"]) for c in meta["classes"]] == list(
        zip([1, 2, 3], NAMES, strict=True)
    )
    np.testing.assert_array_equal(body[:, 7:], mode_ids()[index])
    meta, body = served(profile(opened, model=2, stat="Entropy"))
    assert meta["clim"] == [0.0, 1.0] and np.all(body[:, 7:] == np.float32(0.25))
    meta, body = served(profile(opened, model=2, stat="P", class_id=2))
    index = body[:, 4].astype(np.int64)
    assert meta["clim"] == [0.0, 1.0] and meta["label"].startswith("M2 P(Clay), profile")
    np.testing.assert_allclose(body[:, 7:], probabilities()[index, 1, :].astype("f4"))


def test_rows_are_read_by_contiguous_runs_only(opened: TestClient, monkeypatch: pytest.MonkeyPatch):
    reads: list[object] = []
    real = h5py.Dataset.__getitem__

    def recording(self: h5py.Dataset, key: object) -> object:
        if self.name == "/M1/Median":
            reads.append(key)
        return real(self, key)

    monkeypatch.setattr(h5py.Dataset, "__getitem__", recording)
    _, body = served(profile(opened))
    assert reads and all(
        isinstance(k, tuple) and isinstance(k[0], slice) and k[0].stop - k[0].start < N
        for k in reads
    )
    rows = sum(k[0].stop - k[0].start for k in reads)  # type: ignore[index]
    assert rows == body.shape[0]  # every row read once, no more


# -- validation and errors --------------------------------------------------------------------------------


@pytest.mark.parametrize(
    "change",
    [
        {"polyline": [[1000.0, 2000.0]]},  # one vertex
        {"polyline": []},
        {"polyline": [[float(i), 0.0] for i in range(201)]},  # more than 200 vertices
        {"polyline": [[1000.0, 2000.0, 0.0], [1010.0, 2000.0]]},
        {"polyline": [["1000", 2000.0], [1010.0, 2000.0]]},
        {"polyline": [[True, 2000.0], [1010.0, 2000.0]]},
        {"polyline": [[1e12, 2000.0], [1010.0, 2000.0]]},
        {"polyline": "1000,2000"},
        {"buffer": 0.0},
        {"buffer": -5.0},
        {"buffer": "10"},
        {"model": 0},
        {"model": 100},
        {"model": "1"},
        {"stat": "../Median"},
        {"stat": "P"},  # P without class_id
        {"class_id": 1},  # class_id without P
        {"model": 2, "stat": "P", "class_id": -1},
        {"extra": 1},
    ],
)
def test_malformed_bodies_are_a_constant_422(opened: TestClient, change: dict):
    response = profile(opened, **change)
    assert response.status_code == 422 and response.json() == CONSTANT_422


@pytest.mark.parametrize("token", ["NaN", "Infinity", "-Infinity"])
def test_non_finite_numbers_are_a_constant_422(opened: TestClient, token: str):
    for body in (
        f'{{"path":"post.h5","model":1,"stat":"Median","polyline":[[{token},2000],[1010,2000]],"buffer":4}}',
        f'{{"path":"post.h5","model":1,"stat":"Median","polyline":[[1000,2000],[1010,2000]],"buffer":{token}}}',
    ):
        response = opened.post(URL, content=body, headers={"content-type": "application/json"})
        assert response.status_code == 422 and response.json() == CONSTANT_422


def test_two_hundred_vertices_and_integer_coordinates_are_accepted(opened: TestClient):
    zigzag = [[1000 + i % 2 * 100, 2000 + i // 2] for i in range(200)]
    meta, _ = served(profile(opened, polyline=zigzag, buffer=1))
    assert meta["n_vertices"] == 200


@pytest.mark.parametrize(
    "change",
    [
        {"stat": "Mode"},  # not a statistic of the continuous M1
        {"stat": "Mean"},  # not stored
        {"model": 5},
        {"model": 2, "stat": "P", "class_id": 9},  # no such class
        {"path": "nogeom.h5"},
        {"path": "data.h5"},  # not a posterior
    ],
)
def test_a_valid_request_for_something_absent_is_a_constant_409(opened: TestClient, change: dict):
    response = profile(opened, **change)
    assert response.status_code == 409 and response.json() == CONSTANT_409


def test_caps_are_the_sections(opened: TestClient, monkeypatch: pytest.MonkeyPatch):
    assert served(profile(opened))[0]["shape"][0] == 21  # 20 grid points and the duplicate
    monkeypatch.setattr(post_arrays, "MAX_SECTION_SOUNDINGS", 20)
    assert profile(opened).json() == CONSTANT_409
    monkeypatch.setattr(post_arrays, "MAX_SECTION_SOUNDINGS", 21)
    assert profile(opened).status_code == 200
    monkeypatch.setattr(post_arrays, "MAX_SECTION_LAYERS", L - 1)
    assert profile(opened).json() == CONSTANT_409


def test_path_errors_are_constant(opened: TestClient, folder: Path):
    (folder / "link.h5").symlink_to(folder / "post.h5")
    (folder / "notes.h5").write_text("not hdf5")
    cases = {
        "missing.h5": (404, "not found"),
        "../post.h5": (400, "invalid path"),
        "/etc/passwd": (400, "invalid path"),
        "link.h5": (400, "invalid path"),
        "notes.h5": (415, "not an HDF5 file"),
        "": (400, "invalid path"),
    }
    for path, (status, detail) in cases.items():
        response = profile(opened, path=path)
        assert (response.status_code, response.json()) == (status, {"detail": detail}), path


def test_a_body_that_is_not_json_is_refused(opened: TestClient):
    response = opened.post(URL, content="path=post.h5", headers={"content-type": "text/plain"})
    assert response.status_code == 415


def test_the_openapi_documents_the_profile_route(make_app: MakeApp):
    spec = make_app().openapi()
    operation = spec["paths"][URL]["post"]
    ok = operation["responses"]["200"]
    assert ok["content"]["application/octet-stream"]["schema"] == {
        "type": "string",
        "format": "binary",
    }
    assert "X-Array-Meta" in ok["headers"]
    assert operation["requestBody"]["content"]["application/json"]["schema"]["$ref"].endswith(
        "/ProfileRequest"
    )
    request = spec["components"]["schemas"]["ProfileRequest"]
    polyline = request["properties"]["polyline"]
    assert (polyline["minItems"], polyline["maxItems"]) == (2, post_arrays.MAX_PROFILE_VERTICES)
    assert polyline["items"]["prefixItems"] and len(polyline["items"]["prefixItems"]) == 2
    assert request["properties"]["buffer"]["exclusiveMinimum"] == 0.0
