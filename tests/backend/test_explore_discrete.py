"""Discrete models (lithology classes) in the explore routes: Mode, Entropy and class probabilities P.

Synthetic discrete posteriors are built with h5py in `tmp_path`. The real fixture is made by the library itself: the
first 300 soundings of `DAUGAARD_AVG.h5`, the simpeg PRIOR with the discrete `/M2` 'Lithology' (8 classes), the
library's `integrate_rejection` (+ `integrate_posterior_stats`) writing `Mode`, `Entropy` and `P` to a POST file. It
takes a few seconds; set `INTEGRATE_UI_DISCRETE_POST` to a prebuilt `post.h5` (with `prior.h5` and `data.h5` next
to it) to reuse one. Tests skip when the sibling `integrate_module` checkout is missing. The recorder of
`test_explore_api` (no path, library or traceback text in any response) is active for every test here.
"""

import contextlib
import hashlib
import importlib
import io
import json
import math
import os
import shutil
from collections.abc import Callable
from pathlib import Path

import h5py
import numpy as np
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from test_explore_api import (  # noqa: F401 - the autouse recorder fixture must be visible here
    CONSTANT_409,
    EXAMPLES,
    HEX,
    fetch,
    make_explore_prior,
    make_posterior,
    manifest,
    no_secret_in_any_response,
)
from test_explore_sounding import NP, K, decode, make_trio

MakeClient = Callable[..., TestClient]
MakeApp = Callable[..., FastAPI]
CONSTANT_422 = {"detail": "invalid request"}
N = 50
L2 = 4  # layers of the discrete model
NAMES = ["Sand", "Clay", "Till"]
COLOURS = np.array(
    [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]]
)  # one colour per class (rows)
SOURCE_DATA = EXAMPLES / "DAUGAARD_AVG.h5"
SOURCE_PRIOR = EXAMPLES / "daugaard_standard_N10000_TX07_20231016_2x4_RC20-33_simpeg.h5"
needs_library_files = pytest.mark.skipif(
    not (SOURCE_DATA.is_file() and SOURCE_PRIOR.is_file()), reason="library examples not found"
)


def hexes(rgb: np.ndarray) -> list[str]:
    to_hex = importlib.import_module("matplotlib.colors").to_hex
    return [to_hex(c) for c in rgb]


def probabilities(ids: int = 3) -> np.ndarray:
    """P[i, c, l]: class `(i + l) % ids` has 0.6, the others share 0.4 (rows sum to 1)."""
    i, c, layer = np.meshgrid(np.arange(N), np.arange(ids), np.arange(L2), indexing="ij")
    return np.where(c == (i + layer) % ids, 0.6, 0.4 / (ids - 1))


def make_discrete_posterior(
    path: Path,
    *,
    ids: tuple[int, ...] = (1, 2, 3),
    entropy: bool = True,
    p: bool = True,
    prior: str | None = "prior",
) -> None:
    """The synthetic posterior (50 soundings, lines 1 and 2) whose `M2` holds only discrete statistics."""
    make_posterior(path, f5_prior=prior)
    P = probabilities(len(ids))
    with h5py.File(path, "a") as f:
        del f["M2"]
        f["M2/Mode"] = np.asarray(ids, dtype="f4")[np.argmax(P, axis=1)]
        if entropy:
            f["M2/Entropy"] = np.full((N, L2), 0.9, dtype="f4") - 0.01 * np.arange(N)[:, None]
        if p:
            f["M2/P"] = P.astype("f4")


def make_discrete_prior(path: Path, ids: tuple[int, ...] = (1, 2, 3), cmap: bool = True) -> None:
    make_explore_prior(path)
    with h5py.File(path, "a") as f:
        m2 = f.create_dataset("M2", data=np.zeros((20, L2)))
        m2.attrs["name"] = "Lithology"
        m2.attrs["is_discrete"] = 1
        m2.attrs["x"] = 5.0 * np.arange(L2)
        m2.attrs["class_id"] = np.asarray(ids)
        m2.attrs["class_name"] = np.array([n.encode() for n in NAMES[: len(ids)]])
        if cmap:
            m2.attrs["cmap"] = COLOURS[: len(ids)].T  # (3, n_classes) as the library stores it


@pytest.fixture
def folder(tmp_path: Path) -> Path:
    root = tmp_path / "proj"
    root.mkdir()
    manifest(root)
    make_discrete_posterior(root / "post.h5")
    make_discrete_prior(root / "prior.h5")
    make_discrete_posterior(root / "noprior.h5", prior="missing")
    make_discrete_posterior(root / "nop.h5", p=False)
    return root


@pytest.fixture
def opened(make_app: MakeApp, make_client: MakeClient, folder: Path) -> TestClient:
    client = make_client(make_app())
    assert client.post("/api/project/open", json={"path": str(folder)}).status_code == 200
    return client


def served(response) -> tuple[dict, np.ndarray]:
    """Meta and body of a 200 array response (categorical LUTs have one colour per class, not 256)."""
    assert response.status_code == 200, response.text
    assert response.headers["content-type"] == "application/octet-stream"
    assert response.headers["cache-control"] == "no-store"
    raw = response.headers["x-array-meta"]
    meta = json.loads(raw)
    assert raw.isascii() and raw == json.dumps(meta, separators=(",", ":"))
    assert meta["dtype"] == "float32" and meta["endianness"] == "little" and meta["order"] == "C"
    assert len(response.content) == 4 * math.prod(meta["shape"])
    assert all(HEX.fullmatch(c) for c in meta["lut"]) and meta["kind"] in (
        "continuous",
        "categorical",
    )
    return meta, np.frombuffer(response.content, dtype="<f4").reshape(meta["shape"])


# -- summary ----------------------------------------------------------------------------------------------


def test_summary_lists_the_classes_of_the_prior(opened: TestClient):
    model = {m["index"]: m for m in fetch(opened, "summary").json()["models"]}[2]
    assert model["is_discrete"] is True and model["name"] == "Lithology"
    assert model["stats"] == ["Mode", "Entropy", "P"] and model["n_layers"] == L2
    assert model["class_ids"] == [1, 2, 3] and model["class_names"] == NAMES
    assert model["class_colours"] == hexes(COLOURS) and model["class_source"] == "prior"
    assert model["depth"] == {"z": [5.0 * k for k in range(L2)], "source": "prior"}
    assert {m["index"]: m for m in fetch(opened, "summary").json()["models"]}[1][
        "is_discrete"
    ] is False


def test_summary_without_the_prior_assumes_ids_from_the_width_of_p(opened: TestClient):
    model = fetch(opened, "summary", "noprior.h5").json()["models"][1]
    assert model["is_discrete"] and model["name"] is None and model["class_source"] == "assumed"
    assert model["class_ids"] == [1, 2, 3]
    assert model["class_names"] == ["Class 1", "Class 2", "Class 3"]
    # the library's categorical map (Set1), as `get_colormap_and_limits('discrete')`
    assert model["class_colours"] == ["#e41a1c", "#377eb8", "#4daf4a"]


def test_summary_without_p_and_without_prior_has_no_classes(opened: TestClient, folder: Path):
    make_discrete_posterior(folder / "bare.h5", p=False, prior="missing")
    model = fetch(opened, "summary", "bare.h5").json()["models"][1]
    assert model["stats"] == ["Mode", "Entropy"] and model["class_ids"] == []
    assert model["class_source"] == "none" and model["class_colours"] == []
    with_prior = fetch(opened, "summary", "nop.h5").json()["models"][
        1
    ]  # the prior names the classes
    assert with_prior["stats"] == ["Mode", "Entropy"] and with_prior["class_ids"] == [1, 2, 3]


def test_prior_with_another_number_of_classes_than_p_is_not_used(opened: TestClient, folder: Path):
    make_discrete_prior(folder / "prior.h5", ids=(1, 2))  # P has 3 classes
    model = fetch(opened, "summary").json()["models"][1]
    assert model["class_source"] == "assumed" and model["class_ids"] == [1, 2, 3]


def test_prior_without_cmap_uses_the_library_categorical_map(opened: TestClient, folder: Path):
    make_discrete_prior(folder / "prior.h5", cmap=False)
    model = fetch(opened, "summary").json()["models"][1]
    assert model["class_names"] == NAMES and model["class_colours"][0] == "#e41a1c"


# -- map ----------------------------------------------------------------------------------------------------


def test_map_of_the_mode_is_categorical(opened: TestClient):
    meta, data = served(fetch(opened, "map", model=2, stat="Mode", layer=2))
    assert meta["kind"] == "categorical" and meta["log"] is False
    assert meta["shape"] == [4, N] and meta["columns"] == ["x", "y", "value", "line_id"]
    assert meta["lut"] == hexes(COLOURS) and len(meta["lut"]) == 3  # one colour per class
    assert meta["clim"] == [0.5, 3.5]  # [min id - 0.5, max id + 0.5] as plot_feature_2d
    assert meta["classes"] == [
        {"id": i, "name": n, "colour": c}
        for i, n, c in zip([1, 2, 3], NAMES, hexes(COLOURS), strict=True)
    ]
    assert meta["label"] == "M2 Mode, layer 2 (z=10 m)" and "PRIOR" in meta["cmap"]
    np.testing.assert_array_equal(data[2], 1 + (np.arange(N) + 2) % 3)


def test_map_of_the_mode_with_non_contiguous_ids_draws_as_the_library_does(
    opened: TestClient, folder: Path
):
    colors = importlib.import_module("matplotlib.colors")
    make_discrete_posterior(folder / "ids.h5", ids=(2, 5, 7), prior="prior2")
    make_discrete_prior(folder / "prior2.h5", ids=(2, 5, 7))
    meta, data = served(fetch(opened, "map", "ids.h5", model=2, stat="Mode", layer=0))
    assert meta["clim"] == [1.5, 7.5]  # [min id - 0.5, max id + 0.5]
    assert set(np.unique(data[2])) == {2.0, 5.0, 7.0} and len(meta["lut"]) == 3
    listed = colors.ListedColormap(meta["lut"])  # what plot_feature_2d does with the PRIOR's cmap
    norm = colors.Normalize(*meta["clim"])
    assert [c["id"] for c in meta["classes"]] == [2, 5, 7]
    for cls in meta["classes"]:
        assert cls["colour"] == colors.to_hex(listed(norm(cls["id"])))
    assert [c["colour"] for c in meta["classes"]] == hexes(COLOURS)
    _, p = served(fetch(opened, "map", "ids.h5", model=2, stat="P", layer=0, class_id=5))
    np.testing.assert_allclose(p[2], probabilities()[:, 1, 0].astype("f4"))


def test_map_of_the_mode_without_prior_and_without_p_uses_the_ids_found(
    opened: TestClient, folder: Path
):
    make_discrete_posterior(folder / "bare.h5", p=False, prior="missing", ids=(2, 5, 7))
    meta, _ = served(fetch(opened, "map", "bare.h5", model=2, stat="Mode", layer=1))
    assert [c["id"] for c in meta["classes"]] == [2, 5, 7]
    assert [c["name"] for c in meta["classes"]] == ["Class 2", "Class 5", "Class 7"]
    assert len(meta["lut"]) == 3 and meta["clim"] == [1.5, 7.5]
    assert meta["colour_source"].startswith("get_colormap_and_limits('discrete')")


def test_map_of_the_entropy_is_the_library_entropy_colours(opened: TestClient):
    plot = importlib.import_module("integrate.integrate_plot")
    cmap, clim = plot.get_colormap_and_limits("entropy")
    meta, data = served(fetch(opened, "map", model=2, stat="Entropy", layer=1))
    assert meta["kind"] == "continuous" and meta["classes"] is None and meta["log"] is False
    assert meta["clim"] == [0.0, 1.0] == list(clim) and meta["cmap"] == "entropy"
    assert len(meta["lut"]) == 256
    colors = importlib.import_module("matplotlib.colors")
    assert meta["lut"] == [colors.to_hex(c) for c in cmap(np.linspace(0, 1, 256))]
    np.testing.assert_allclose(data[2], 0.9 - 0.01 * np.arange(N), rtol=1e-6)


def test_map_of_a_class_probability(opened: TestClient):
    meta, data = served(fetch(opened, "map", model=2, stat="P", layer=3, class_id=2))
    assert meta["kind"] == "continuous" and meta["clim"] == [0.0, 1.0] and meta["log"] is False
    assert meta["label"] == "M2 P(Clay), layer 3 (z=15 m)" and len(meta["lut"]) == 256
    np.testing.assert_allclose(
        data[2], probabilities()[:, 1, 3].astype("f4")
    )  # class id 2 = index 1 on the class axis
    # the same class from a posterior without PRIOR: ids assumed 1..3, name 'Class 2'
    meta, data = served(fetch(opened, "map", "noprior.h5", model=2, stat="P", layer=3, class_id=2))
    assert "P(Class 2)" in meta["label"]
    np.testing.assert_allclose(data[2], probabilities()[:, 1, 3].astype("f4"))


def test_p_follows_the_order_of_the_prior_class_ids(opened: TestClient, folder: Path):
    make_discrete_prior(folder / "prior.h5", ids=(3, 1, 2))
    # `P[:, 0]` belongs to the first class id of the PRIOR (3)
    _, data = served(fetch(opened, "map", model=2, stat="P", layer=0, class_id=3))
    np.testing.assert_allclose(data[2], probabilities()[:, 0, 0].astype("f4"))
    _, data = served(fetch(opened, "map", model=2, stat="P", layer=0, class_id=1))
    np.testing.assert_allclose(data[2], probabilities()[:, 1, 0].astype("f4"))


@pytest.mark.parametrize(
    ("kind", "query"),
    [
        ("map", {"model": 2, "stat": "Mode", "layer": 0, "class_id": 1}),  # class_id only with P
        ("map", {"model": 2, "stat": "Entropy", "layer": 0, "class_id": 1}),
        ("map", {"model": 1, "stat": "Median", "layer": 0, "class_id": 1}),
        ("map", {"model": 2, "stat": "P", "layer": 0}),  # P needs class_id
        ("map", {"scalar": "EV", "class_id": 1}),
        ("map", {"model": 2, "stat": "P", "layer": 0, "class_id": -1}),
        ("map", {"model": 2, "stat": "P", "layer": 0, "class_id": 10**9}),
        ("map", {"model": 2, "stat": "P", "layer": 0, "class_id": "x"}),
        ("map", {"model": 2, "stat": "P", "layer": 0, "class_id": 1.5}),
        ("section", {"line": 1, "model": 2, "stat": "Mode", "class_id": 1}),
        ("section", {"line": 1, "model": 2, "stat": "P"}),
    ],
)
def test_class_id_validation_is_a_constant_422(opened: TestClient, kind: str, query: dict):
    response = fetch(opened, kind, **query)
    assert response.status_code == 422 and response.json() == CONSTANT_422


@pytest.mark.parametrize(
    ("kind", "name", "query"),
    [
        ("map", "post.h5", {"model": 2, "stat": "P", "layer": 0, "class_id": 4}),  # unknown class
        ("map", "post.h5", {"model": 2, "stat": "P", "layer": 0, "class_id": 0}),
        (
            "map",
            "post.h5",
            {"model": 1, "stat": "P", "layer": 0, "class_id": 1},
        ),  # M1 is continuous
        ("map", "nop.h5", {"model": 2, "stat": "P", "layer": 0, "class_id": 1}),  # P not stored
        ("map", "post.h5", {"model": 2, "stat": "P", "layer": L2, "class_id": 1}),  # layer range
        (
            "map",
            "post.h5",
            {"model": 2, "stat": "Std", "layer": 0},
        ),  # continuous stat, discrete model
        ("map", "post.h5", {"model": 1, "stat": "Mode", "layer": 0}),
        ("section", "post.h5", {"line": 1, "model": 2, "stat": "P", "class_id": 4}),
        ("section", "nop.h5", {"line": 1, "model": 2, "stat": "P", "class_id": 1}),
        ("section", "post.h5", {"line": 1, "model": 1, "stat": "Mode"}),
        ("section", "post.h5", {"line": 99, "model": 2, "stat": "Mode"}),
    ],
)
def test_unknown_class_or_statistic_is_the_constant_409(
    opened: TestClient, kind: str, name: str, query: dict
):
    response = fetch(opened, kind, name, **query)
    assert response.status_code == 409 and response.json() == CONSTANT_409


# -- section ------------------------------------------------------------------------------------------------


def test_section_of_the_mode_entropy_and_p(opened: TestClient):
    rows = np.arange(30, N)  # line 2
    meta, body = served(fetch(opened, "section", line=2, model=2, stat="Mode"))
    assert (
        meta["shape"] == [20, 3 + L2] and meta["kind"] == "categorical" and meta["n_layers"] == L2
    )
    assert meta["z"] == [5.0 * k for k in range(L2)] and meta["z_source"] == "prior"
    assert len(meta["lut"]) == 3 and [c["id"] for c in meta["classes"]] == [1, 2, 3]
    np.testing.assert_array_equal(body[:, 2], rows)
    expected = 1 + (rows[:, None] + np.arange(L2)[None, :]) % 3
    np.testing.assert_array_equal(body[:, 3:], expected)
    meta, body = served(fetch(opened, "section", line=2, model=2, stat="Entropy"))
    assert meta["kind"] == "continuous" and meta["clim"] == [0.0, 1.0]
    np.testing.assert_allclose(body[:, 3], 0.9 - 0.01 * rows, rtol=1e-6)
    meta, body = served(fetch(opened, "section", line=2, model=2, stat="P", class_id=3))
    assert meta["clim"] == [0.0, 1.0] and meta["label"] == "M2 P(Till), line 2"
    np.testing.assert_allclose(body[:, 3:], probabilities()[rows, 2, :].astype("f4"))


def test_continuous_responses_are_unchanged_but_for_kind(opened: TestClient):
    meta, _ = served(fetch(opened, "map", model=1, stat="Median", layer=0))
    assert meta["kind"] == "continuous" and meta["classes"] is None and len(meta["lut"]) == 256
    meta, _ = served(fetch(opened, "section", line=1, model=1, stat="Median"))
    assert meta["kind"] == "continuous" and meta["classes"] is None
    meta, _ = served(fetch(opened, "map", scalar="EV"))
    assert meta["kind"] == "continuous" and meta["classes"] is None


# -- sounding -----------------------------------------------------------------------------------------------


def add_discrete_model_to_trio(root: Path) -> None:
    make_trio(root)
    ids = np.array([1, 2, 3])
    with h5py.File(root / "post.h5", "a") as f:
        del f["M2"]
        P = probabilities()
        f["M2/Mode"] = ids[np.argmax(P, axis=1)].astype("f4")
        f["M2/Entropy"] = np.full((N, L2), 0.5, dtype="f4")
        f["M2/P"] = P.astype("f4")
    with h5py.File(root / "prior.h5", "a") as f:
        m2 = f.create_dataset("M2", data=ids[(np.arange(NP)[:, None] + np.arange(L2)) % 3])
        m2.attrs.update({"name": "Lithology", "is_discrete": 1, "x": 5.0 * np.arange(L2)})
        m2.attrs["class_id"] = ids
        m2.attrs["class_name"] = np.array([n.encode() for n in NAMES])
        m2.attrs["cmap"] = COLOURS.T


def test_sounding_of_a_discrete_model(tmp_path: Path, make_app: MakeApp, make_client: MakeClient):
    root = tmp_path / "proj"
    root.mkdir()
    manifest(root)
    add_discrete_model_to_trio(root)
    client = make_client(make_app())
    assert client.post("/api/project/open", json={"path": str(root)}).status_code == 200
    i = 13
    meta, b = decode(
        client.get(
            "/api/project/explore/sounding",
            params={"path": "post.h5", "index": i, "model": 2, "nr": 5},
        )
    )
    assert [x["name"] for x in meta["blocks"]] == [
        "d_obs",
        "d_std",
        "d_pred",
        "models",
        "post_mode",
        "post_entropy",
        "post_p",
        "z",
        "d_prior",  # D1 does not depend on the model: the default sample of 100 (20 stored rows)
    ]
    assert meta["nr_prior_returned"] == b["d_prior"].shape[0] > 0
    assert meta["kind"] == "categorical" and meta["model"] == 2 and meta["n_layers"] == L2
    assert meta["has_stats"] is True and meta["has_log_stats"] is False and meta["has_std"] is False
    assert meta["classes"] == [
        {"id": k, "name": n, "colour": c}
        for k, n, c in zip([1, 2, 3], NAMES, hexes(COLOURS), strict=True)
    ]
    assert meta["nr_returned"] == 5 and meta["z_source"] == "prior"
    assert (
        b["post_mode"].shape == (L2,)
        and b["post_p"].shape == (3, L2)
        and b["models"].shape == (5, L2)
    )
    used = np.array([(i * 7 + k * k) % NP for k in range(K)])[:5]  # the stored order of the fixture
    np.testing.assert_array_equal(b["models"], 1 + (used[:, None] + np.arange(L2)) % 3)
    np.testing.assert_array_equal(b["post_mode"], 1 + (i + np.arange(L2)) % 3)
    np.testing.assert_allclose(b["post_entropy"], 0.5)
    np.testing.assert_allclose(b["post_p"], probabilities()[i].astype("f4"))
    np.testing.assert_allclose(b["z"], 5.0 * np.arange(L2))
    # the continuous model of the same files is as before
    meta1, b1 = decode(
        client.get("/api/project/explore/sounding", params={"path": "post.h5", "index": i, "nr": 5})
    )
    assert meta1["kind"] == "continuous" and meta1["classes"] is None and "post_median" in b1


def test_sounding_of_a_discrete_model_without_statistics_arrays(
    tmp_path: Path, make_app: MakeApp, make_client: MakeClient
):
    root = tmp_path / "proj"
    root.mkdir()
    manifest(root)
    add_discrete_model_to_trio(root)
    with h5py.File(root / "post.h5", "a") as f:
        del f["M2/Entropy"], f["M2/P"]
    client = make_client(make_app())
    assert client.post("/api/project/open", json={"path": str(root)}).status_code == 200
    meta, b = decode(
        client.get(
            "/api/project/explore/sounding", params={"path": "post.h5", "index": 2, "model": 2}
        )
    )
    names = [x["name"] for x in meta["blocks"]]
    assert "post_mode" in names and "post_p" not in names
    assert np.isnan(b["post_entropy"]).all() and meta["has_stats"] is True


# -- the real posterior (written by the library) -----------------------------------------------------------


def build_real_discrete(out: Path) -> None:
    """`data.h5` (300 soundings of the library example), `prior.h5` and the `post.h5` the library makes of them."""
    n = 300
    with h5py.File(SOURCE_DATA, "r") as source, h5py.File(out / "data.h5", "w") as target:

        def copy(name: str, obj: h5py.HLObject) -> None:
            if isinstance(obj, h5py.Dataset):
                full = obj.shape and obj.shape[0] == 11693
                target.create_dataset(name, data=obj[:n] if full else obj[()])
                target[name].attrs.update(dict(obj.attrs))
            else:
                target.require_group(name).attrs.update(dict(obj.attrs))

        source.visititems(copy)
    shutil.copy(SOURCE_PRIOR, out / "prior.h5")
    integrate = importlib.import_module("integrate")
    here = Path.cwd()
    os.chdir(out)  # relative file names end up in the POST attributes, as for a project
    try:
        with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
            integrate.integrate_rejection(
                "prior.h5", "data.h5", f_post_h5="post.h5", N_use=10000, nr=200, parallel=False,
                showInfo=0, post_dir=".",
            )  # fmt: skip
    finally:
        os.chdir(here)


@pytest.fixture(scope="session")
def real_dir(build_once: Callable[[str, Callable[[Path], None]], Path]) -> Path:
    """Folder with `post.h5`, `prior.h5`, `data.h5`: prebuilt (INTEGRATE_UI_DISCRETE_POST) or made by the library.

    Built once per test run (not once per xdist worker) and read-only: tests copy from it.
    """
    prebuilt = os.environ.get("INTEGRATE_UI_DISCRETE_POST")
    if prebuilt:
        post = Path(prebuilt)
        if not (post.is_file() and (post.parent / "prior.h5").is_file()):
            pytest.skip(
                "INTEGRATE_UI_DISCRETE_POST does not name a post.h5 next to prior.h5, data.h5"
            )
        return post.parent
    if not (SOURCE_DATA.is_file() and SOURCE_PRIOR.is_file()):
        pytest.skip("library examples not found")
    return build_once("real_discrete", build_real_discrete)


@pytest.fixture
def real(tmp_path: Path, real_dir: Path, make_app: MakeApp, make_client: MakeClient):
    root = tmp_path / "proj"
    root.mkdir()
    manifest(root)
    for name in ("post.h5", "prior.h5", "data.h5"):
        shutil.copy(real_dir / name, root / name)
    client = make_client(make_app())
    assert client.post("/api/project/open", json={"path": str(root)}).status_code == 200
    return client, root


def listing(root: Path) -> dict[str, str]:
    return {
        str(p.relative_to(root)): hashlib.sha256(p.read_bytes()).hexdigest()
        for p in sorted(root.rglob("*"))
        if p.is_file()
    }


def entropy_of(p: np.ndarray, base: int) -> np.ndarray:
    """Shannon entropy over axis 0 normalised by log(base), 0 log 0 = 0 (scipy.stats.entropy(p, base=base))."""
    with np.errstate(divide="ignore", invalid="ignore"):
        terms = np.where(p > 0, p * np.log(p), 0.0)
    return -terms.sum(axis=0) / np.log(base)


@needs_library_files
def test_real_library_wrote_the_discrete_statistics_with_these_shapes(real):
    _, root = real
    with h5py.File(root / "post.h5", "r") as f:
        assert f["M2/Mode"].shape == (300, 90) and f["M2/Entropy"].shape == (300, 90)
        assert f["M2/P"].shape == (
            300,
            8,
            90,
        )  # (N, classes, layers), class axis in `class_id` order
        assert f["M2/Mode"].dtype == f["M2/Entropy"].dtype == f["M2/P"].dtype == np.float32
        assert set(np.unique(f["M2/Mode"][:])) <= {
            float(k) for k in range(1, 9)
        }  # class ids, not indices
        np.testing.assert_allclose(f["M2/P"][:].sum(axis=1), 1.0, atol=1e-6)
        assert 0.0 <= f["M2/Entropy"][:].min() and f["M2/Entropy"][:].max() <= 1.0


@needs_library_files
def test_real_summary_and_colours_match_the_prior(real):
    client, root = real
    plot = importlib.import_module("integrate.integrate_plot")
    models = {m["index"]: m for m in fetch(client, "summary").json()["models"]}
    assert models[1]["is_discrete"] is False and models[2]["is_discrete"] is True
    m2 = models[2]
    with h5py.File(root / "prior.h5", "r") as f:
        attrs = f["M2"].attrs
        names = [b.decode() for b in attrs["class_name"]]
        cmap = np.asarray(attrs["cmap"])
        assert list(attrs["class_id"]) == list(range(1, 9)) and list(attrs["clim"]) == [0.5, 8.5]
    assert m2["name"] == "Lithology" and m2["class_ids"] == list(range(1, 9))
    assert m2["class_names"] == names and m2["stats"] == ["Mode", "Entropy", "P"]
    assert m2["class_colours"] == hexes(cmap.T) and m2["class_source"] == "prior"
    meta, data = served(fetch(client, "map", model=2, stat="Mode", layer=10))
    assert meta["lut"] == hexes(cmap.T) and len(meta["lut"]) == 8 and meta["clim"] == [0.5, 8.5]
    assert meta["clim"] == [m2["class_ids"][0] - 0.5, m2["class_ids"][-1] + 0.5]
    # what the library's own colour mapping does for each class id (plot_feature_2d: ListedColormap, clim)
    _, lib_cmap = plot.h5_get_clim_cmap(str(root / "prior.h5"), "/M2")
    colors = importlib.import_module("matplotlib.colors")
    norm = colors.Normalize(*meta["clim"])
    assert [c["colour"] for c in meta["classes"]] == [
        colors.to_hex(lib_cmap(norm(k))) for k in range(1, 9)
    ]
    with h5py.File(root / "post.h5", "r") as f:
        np.testing.assert_array_equal(data[2], f["M2/Mode"][:, 10])
        np.testing.assert_array_equal(data[0], f["UTMX"][:, 0].astype("f4"))


@needs_library_files
def test_real_served_arrays_equal_the_stored_statistics(real):
    client, root = real
    with h5py.File(root / "post.h5", "r") as f:
        mode, entropy, p = f["M2/Mode"][:], f["M2/Entropy"][:], f["M2/P"][:]
        line = f["LINE"][:, 0]
    for layer in (0, 17, 89):
        np.testing.assert_array_equal(
            served(fetch(client, "map", model=2, stat="Mode", layer=layer))[1][2], mode[:, layer]
        )
        meta, data = served(fetch(client, "map", model=2, stat="Entropy", layer=layer))
        np.testing.assert_array_equal(data[2], entropy[:, layer])
        assert meta["clim"] == [0.0, 1.0]
        for cls in (1, 5, 8):
            meta, data = served(fetch(client, "map", model=2, stat="P", layer=layer, class_id=cls))
            np.testing.assert_array_equal(data[2], p[:, cls - 1, layer])
            assert meta["clim"] == [0.0, 1.0] and "P(" in meta["label"]
    one_line = int(line[17])
    rows = np.flatnonzero(line == one_line)
    _, body = served(fetch(client, "section", line=one_line, model=2, stat="P", class_id=3))
    np.testing.assert_array_equal(body[:, 3:], p[rows, 2, :])
    _, body = served(fetch(client, "section", line=one_line, model=2, stat="Mode"))
    np.testing.assert_array_equal(body[:, 3:], mode[rows])
    _, body = served(fetch(client, "section", line=one_line, model=2, stat="Entropy"))
    np.testing.assert_array_equal(body[:, 3:], entropy[rows])


@needs_library_files
@pytest.mark.parametrize("index", [0, 17, 299])
def test_real_statistics_are_what_the_accepted_realizations_give(real, index: int):
    """Mode, Entropy and P recomputed from the accepted realizations: the `i_use` rows of the PRIOR's `/M2`."""
    client, root = real
    with h5py.File(root / "post.h5", "r") as f:
        i_use = f["i_use"][index]
        stored = {k: f[f"M2/{k}"][index] for k in ("Mode", "Entropy", "P")}
    with h5py.File(root / "prior.h5", "r") as f:
        ids = f["M2"].attrs["class_id"]
        realizations = f["M2"][:][i_use]  # (nr, layers) class ids, duplicates kept
    nr = len(i_use)
    counts = np.stack([(realizations == k).sum(axis=0) / nr for k in ids])  # (classes, layers)
    np.testing.assert_allclose(stored["P"], counts, atol=1e-6)  # the library wrote the frequencies
    np.testing.assert_array_equal(stored["Mode"], ids[np.argmax(counts, axis=0)])
    np.testing.assert_allclose(stored["Entropy"], entropy_of(counts, len(ids)), atol=1e-5)
    # ... and the route serves exactly these, next to the realizations themselves
    response = client.get(
        "/api/project/explore/sounding",
        params={"path": "post.h5", "index": index, "model": 2, "nr": 200},
    )
    meta, b = decode(response)
    assert meta["kind"] == "categorical" and meta["nr_returned"] == nr == 200
    np.testing.assert_array_equal(b["models"], realizations.astype("f4"))
    from_served = np.stack([(b["models"] == k).sum(axis=0) / nr for k in ids])
    np.testing.assert_allclose(b["post_p"], from_served, atol=1e-6)
    np.testing.assert_array_equal(b["post_mode"], ids[np.argmax(from_served, axis=0)])
    np.testing.assert_allclose(b["post_entropy"], entropy_of(from_served, len(ids)), atol=1e-5)
    assert [c["name"] for c in meta["classes"]][:2] == ["Organic rich", "Meltwater sand"]
    assert meta["has_stats"] is True and meta["z_source"] == "prior"


@needs_library_files
def test_real_requests_leave_the_folder_unchanged(real):
    client, root = real
    before = listing(root)
    for kind, query in (
        ("summary", {}),
        ("map", {"model": 2, "stat": "Mode", "layer": 3}),
        ("map", {"model": 2, "stat": "P", "layer": 3, "class_id": 2}),
        ("section", {"line": 1, "model": 2, "stat": "Entropy"}),
    ):
        fetch(client, kind, **query)
    client.get("/api/project/explore/sounding", params={"path": "post.h5", "index": 4, "model": 2})
    assert listing(root) == before


# -- colour scale of the sounding --------------------------------------------------------------------------

FLAGS = ("colour_defined_in_prior", "clim_defined", "cmap_defined")


def test_sounding_of_a_discrete_model_has_the_class_scale_and_flags_the_prior_cmap(
    tmp_path: Path, make_app: MakeApp, make_client: MakeClient
):
    root = tmp_path / "proj"
    root.mkdir()
    manifest(root)
    add_discrete_model_to_trio(root)
    client = make_client(make_app())
    assert client.post("/api/project/open", json={"path": str(root)}).status_code == 200

    def sounding_meta() -> dict:
        query = {"path": "post.h5", "index": 3, "model": 2, "nr": 2}
        return decode(client.get("/api/project/explore/sounding", params=query))[0]

    meta = sounding_meta()
    assert meta["kind"] == "categorical" and meta["clim"] == [0.5, 3.5] and meta["log"] is False
    assert (meta["colour_defined_in_prior"], meta["clim_defined"], meta["cmap_defined"]) == (
        True,
        False,  # the class limits come from the ids, not from a `clim` attribute
        True,
    )
    assert meta["colour_source"].startswith("h5_get_clim_cmap(PRIOR, '/M2')")
    assert len(meta["lut"]) == 3 == len(meta["classes"])
    m = served(fetch(client, "map", model=2, stat="Mode", layer=1))[0]
    assert (m["clim"], m["lut"], m["colour_defined_in_prior"]) == (meta["clim"], meta["lut"], True)
    with h5py.File(root / "prior.h5", "a") as f:
        del f["M2"].attrs["cmap"]
    meta = sounding_meta()
    assert [meta[k] for k in FLAGS] == [False] * 3
    assert meta["colour_source"].startswith("get_colormap_and_limits('discrete')")
