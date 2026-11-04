"""HTTP tests for `GET /api/project/explore/{summary,map,section}` (plan "Explore, slice 1", Task 1).

Synthetic POST files are built with h5py in `tmp_path`; the real-example tests are skipped when the sibling
`integrate_module` checkout is missing. The whole module records every response: none may contain the tmp
directory, the examples path, library chatter or a traceback, in the body or in any header.
"""

import importlib
import json
import math
import re
import time
from collections.abc import Callable, Iterator
from datetime import UTC, datetime
from pathlib import Path

import h5_fixtures as fx
import h5py
import httpx
import numpy as np
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from integrate_ui.adapter import post_arrays

MakeClient = Callable[..., TestClient]
MakeApp = Callable[..., FastAPI]

BASE = "/api/project/explore"
EXAMPLES = Path(__file__).resolve().parents[3] / "integrate_module/examples"
EXAMPLE_POST = EXAMPLES / "gallery/30_data/POST_type0.h5"
EXAMPLE_PRIOR = (
    EXAMPLES
    / "gallery/30_data/PRIOR_CHI2_NF_3_log-uniform_N25000_TX07_20231016_2x4_RC20-33_simpeg.h5"
)
SAMSOE = EXAMPLES / "SAMSOE/POST.h5"
needs_example = pytest.mark.skipif(
    not (EXAMPLE_POST.is_file() and EXAMPLE_PRIOR.is_file()), reason="library examples not found"
)
needs_samsoe = pytest.mark.skipif(not SAMSOE.is_file(), reason="SAMSOE example not found")
CONSTANT_409 = {"detail": "not a posterior file with the needed arrays"}
HEX = re.compile(r"#[0-9a-f]{6}")
N, L = 50, 10


@pytest.fixture(autouse=True)
def no_secret_in_any_response(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    seen: list[httpx.Response] = []
    real_request = TestClient.request

    def recording(self: TestClient, *args: object, **kwargs: object) -> httpx.Response:
        response = real_request(self, *args, **kwargs)  # type: ignore[arg-type]
        seen.append(response)
        return response

    monkeypatch.setattr(TestClient, "request", recording)
    yield
    needles = {
        str(tmp_path),
        tmp_path.name,
        tmp_path.parent.name,
        fx.OUTSIDE_SECRET,
        "Traceback",
        str(EXAMPLES),
        "h5py",
        "integrate_module",
    }
    for response in seen:
        text = response.content.decode("latin-1") if response.status_code != 200 else ""
        headers = "\n".join(f"{k}: {v}" for k, v in response.headers.items())
        for needle in needles:
            assert needle not in text, f"response body leaks {needle!r}"
            assert needle not in headers, f"response headers leak {needle!r}"


# -- fixtures ---------------------------------------------------------------------------------------------


def stat_values(name: str) -> np.ndarray:
    """Deterministic (N, L) statistics: Median[i, l] = 10 + i + 0.5 l, the others a fixed offset of it."""
    base = 10 + np.arange(N)[:, None] + 0.5 * np.arange(L)[None, :]
    return base + {"Median": 0, "Mean": 1, "LogMean": 2, "HarmonicMean": 3}.get(name, 0.0)


def make_posterior(path: Path, *, geometry: bool = True, f5_prior: str | None = "prior") -> Path:
    """50 soundings: 0-29 on line 1 (10 m steps in x, 5 m in y), 30-49 on line 2; one model with 10 layers."""
    i = np.arange(N, dtype="f8")
    with h5py.File(path, "w") as f:
        if geometry:
            f["UTMX"] = (1000.0 + 10 * np.where(i < 30, i, i - 30))[:, None]
            f["UTMY"] = (2000.0 + 5 * np.where(i < 30, i, i - 30) + 500 * (i >= 30))[:, None]
        f["ELEVATION"] = (20.0 - 0.1 * i)[:, None]
        f["LINE"] = np.where(i < 30, 1.0, 2.0)[:, None]
        f["EV"] = -i
        f["EV_post"] = -i / 2
        f["CHI2"] = (i / 10)[:, None]
        f["T"] = 1 + i
        f["N_UNIQUE"] = 1 + i
        f["i_use"] = np.zeros((N, 4), dtype="i8")
        for name in ("Median", "Mean", "LogMean", "HarmonicMean", "Std", "LogStd"):
            f[f"M1/{name}"] = stat_values(name)
        f["M2/Mode"] = np.zeros((N, 3))
        f["M2/P"] = np.zeros((N, 2, 3))
        if f5_prior is not None:
            f.attrs["f5_prior"] = f5_prior
    return path


def make_explore_prior(path: Path) -> Path:
    with h5py.File(path, "w") as f:
        m1 = f.create_dataset("M1", data=np.ones((20, L)))
        m1.attrs["name"] = "Resistivity"
        m1.attrs["is_discrete"] = 0
        m1.attrs["x"] = 2.5 * np.arange(L)
        m1.attrs["clim"] = np.array([10.0, 1000.0])
    return path


def manifest(root: Path) -> None:
    (root / "integrate_project.json").write_text(
        json.dumps(
            {
                "schema_version": 1,
                "name": "demo",
                "created": datetime.now(UTC).isoformat(timespec="seconds"),
                "app_version": "0",
                "files": {},
            }
        )
    )


@pytest.fixture
def folder(tmp_path: Path) -> Path:
    root = tmp_path / "proj"
    (root / "sub").mkdir(parents=True)
    manifest(root)
    make_posterior(root / "post.h5")
    make_explore_prior(root / "prior.h5")
    make_posterior(root / "noprior.h5", f5_prior="missing")
    make_posterior(root / "nogeom.h5", geometry=False)
    fx.make_post(root / "plain.h5")
    fx.make_data(root / "data.h5")
    fx.make_unknown(root / "unknown.h5")
    (root / "notes.txt").write_text("hello")
    make_posterior(root / "sub" / "post.h5", f5_prior="../prior.h5")
    return root


@pytest.fixture
def opened(make_app: MakeApp, make_client: MakeClient, folder: Path) -> TestClient:
    client = make_client(make_app())
    assert client.post("/api/project/open", json={"path": str(folder)}).status_code == 200
    return client


def fetch(client: TestClient, kind: str, path: str = "post.h5", **query: object) -> httpx.Response:
    return client.get(f"{BASE}/{kind}", params={"path": path, **query})


def array(response: httpx.Response) -> tuple[dict, np.ndarray]:
    """The header meta and the body as an array of the header's shape; checks the wire contract on the way."""
    assert response.status_code == 200, response.text
    assert response.headers["content-type"] == "application/octet-stream"
    assert response.headers["cache-control"] == "no-store"
    raw = response.headers["x-array-meta"]
    meta = json.loads(raw)
    assert raw.isascii() and raw == json.dumps(meta, separators=(",", ":"))  # compact JSON
    assert meta["dtype"] == "float32" and meta["endianness"] == "little" and meta["order"] == "C"
    assert len(response.content) == 4 * math.prod(meta["shape"])
    data = np.frombuffer(response.content, dtype="<f4").reshape(meta["shape"])
    assert len(meta["lut"]) == 256 and all(HEX.fullmatch(c) for c in meta["lut"])
    assert len(meta["clim"]) == 2 and all(math.isfinite(v) for v in meta["clim"])
    assert isinstance(meta["log"], bool) and meta["cmap"] and meta["label"]
    return meta, data


def lut_of(cmap: object) -> list[str]:
    colors = importlib.import_module("matplotlib.colors")
    return [colors.to_hex(c) for c in cmap(np.linspace(0, 1, 256))]  # type: ignore[operator]


# -- summary ----------------------------------------------------------------------------------------------


def test_summary(opened: TestClient):
    response = fetch(opened, "summary")
    assert response.status_code == 200
    assert response.headers["cache-control"] == "no-store"
    body = response.json()
    assert body["n_soundings"] == N and body["has_geometry"] is True
    assert body["extent"] == {"xmin": 1000.0, "xmax": 1290.0, "ymin": 2000.0, "ymax": 2595.0}
    assert body["lines"] == [{"id": 1, "count": 30}, {"id": 2, "count": 20}]
    assert body["lines_truncated"] is False
    assert body["scalars"] == ["EV", "EV_post", "CHI2", "T", "N_UNIQUE", "ELEVATION"]
    assert body["f5_prior_found"] is True
    assert (
        body["models"]
        == [
            {
                "index": 1,
                "name": "Resistivity",
                "n_layers": L,
                "stats": ["Median", "Mean", "LogMean", "HarmonicMean", "Std", "LogStd"],
                "depth": {"z": [2.5 * k for k in range(L)], "source": "prior"},
                "is_discrete": False,
                "class_ids": [],
                "class_names": [],
                "class_colours": [],
                "class_source": "none",
            },
            {  # M2 of the fixture: Mode and P, no model in the PRIOR: classes assumed from the width of P
                "index": 2,
                "name": None,
                "n_layers": 3,
                "stats": ["Mode", "P"],
                "depth": {"z": None, "source": "none"},
                "is_discrete": True,
                "class_ids": [1, 2],
                "class_names": ["Class 1", "Class 2"],
                "class_colours": ["#e41a1c", "#377eb8"],
                "class_source": "assumed",
            },
        ]
    )


def test_summary_without_the_prior_says_so(opened: TestClient):
    body = fetch(opened, "summary", "noprior.h5").json()
    assert body["f5_prior_found"] is False
    model = body["models"][0]
    assert model["name"] is None and model["depth"] == {"z": None, "source": "none"}


def test_prior_reference_resolves_with_or_without_extension_and_relative_to_the_post_file(
    opened: TestClient,
):
    assert fetch(opened, "summary", "post.h5").json()["f5_prior_found"] is True  # "prior"
    # "../prior.h5" leaves the POST file's folder through `..` but stays inside the project: found, as the
    # library's own `get_prior_model_info` resolves it (relative to the POST file's folder)
    assert fetch(opened, "summary", "sub/post.h5").json()["f5_prior_found"] is True


def section_colours(client: TestClient, path: str) -> tuple[bool, str, str | None, str | None]:
    """`(f5_prior_found, colour_rule, prior_file, prior_found_by)`; the map names the same PRIOR as the section."""
    meta = json.loads(
        fetch(client, "section", path, line=1, model=1, stat="Median").headers["x-array-meta"]
    )
    on_map = json.loads(
        fetch(client, "map", path, model=1, stat="Median", layer=0).headers["x-array-meta"]
    )
    assert (on_map["prior_file"], on_map["prior_found_by"]) == (
        meta["prior_file"],
        meta["prior_found_by"],
    )
    return (
        fetch(client, "summary", path).json()["f5_prior_found"],
        meta["colour_rule"],
        meta["prior_file"],
        meta["prior_found_by"],
    )


@pytest.mark.parametrize(
    ("reference", "used", "by"),
    [
        # a bare name next to the POST file, project root two levels up
        ("prior.h5", "runs/a/prior.h5", "reference"),
        ("prior", "runs/a/prior.h5", "reference"),  # without the extension
        ("../../priors/p.h5", "priors/p.h5", "reference"),  # relative to the POST file's folder
        ("{root}/priors/p.h5", "priors/p.h5", "reference"),  # absolute, inside the project
        ("..\\..\\priors\\p.h5", "priors/p.h5", "reference"),  # a relative Windows path
    ],
)
def test_the_prior_reference_resolves_in_the_forms_it_means(
    tmp_path: Path,
    make_app: MakeApp,
    make_client: MakeClient,
    reference: str,
    used: str,
    by: str,
):
    root = tmp_path / "proj"
    (root / "runs" / "a").mkdir(parents=True)
    (root / "priors").mkdir()
    make_explore_prior(root / "runs" / "a" / "prior.h5")
    make_explore_prior(root / "priors" / "p.h5")
    make_explore_prior(root / "rootonly.h5")
    post = "runs/a/post.h5"
    make_posterior(root / post, f5_prior=reference.replace("{root}", str(root)))
    client = make_client(make_app())
    assert client.post("/api/project/open", json={"path": str(root)}).status_code == 200
    assert section_colours(client, post) == (True, "prior_attrs", used, by)


@pytest.mark.parametrize(
    "reference",
    [
        # what is not relative to the POST file's folder nor an absolute path inside the project is never guessed
        # by its name, even when a file of that name exists somewhere in the project
        "priors/p.h5",  # relative to the project root, not to the POST file's folder
        "runs/a/prior",
        "rootonly.h5",  # only at the project root
        "/elsewhere/old/machine/prior.h5",  # a moved project: the same file name is next to the POST file
        "C:\\Users\\me\\run\\prior.h5",  # a Windows path from another machine: the same
    ],
)
def test_a_prior_is_never_guessed_by_its_name(
    tmp_path: Path, make_app: MakeApp, make_client: MakeClient, reference: str
):
    root = tmp_path / "proj"
    (root / "runs" / "a").mkdir(parents=True)
    (root / "priors").mkdir()
    make_explore_prior(root / "runs" / "a" / "prior.h5")
    make_explore_prior(root / "priors" / "p.h5")
    make_explore_prior(root / "rootonly.h5")
    post = "runs/a/post.h5"
    make_posterior(root / post, f5_prior=reference)
    client = make_client(make_app())
    assert client.post("/api/project/open", json={"path": str(root)}).status_code == 200
    assert section_colours(client, post) == (False, "data_range", None, None)


@pytest.mark.parametrize(
    "reference",
    [
        "../outside_prior.h5",  # leaves the project
        "../../outside_prior.h5",
        "{outside}",  # absolute, outside the project
        "linked.h5",  # a symlink inside the project
        "a/../../outside_prior.h5",
    ],
)
def test_a_prior_reference_never_leaves_the_project(
    tmp_path: Path, make_app: MakeApp, make_client: MakeClient, reference: str
):
    root = tmp_path / "proj"
    (root / "a").mkdir(parents=True)
    make_explore_prior(tmp_path / "outside_prior.h5")
    (root / "linked.h5").symlink_to(tmp_path / "outside_prior.h5")
    outside = str(tmp_path / "outside_prior.h5")
    make_posterior(root / "post.h5", f5_prior=reference.replace("{outside}", outside))
    client = make_client(make_app())
    assert client.post("/api/project/open", json={"path": str(root)}).status_code == 200
    assert section_colours(client, "post.h5") == (False, "data_range", None, None)


def test_the_post_files_own_folder_wins_over_the_project_root(
    tmp_path: Path, make_app: MakeApp, make_client: MakeClient
):
    root = tmp_path / "proj"
    (root / "sub").mkdir(parents=True)
    make_explore_prior(root / "sub" / "prior.h5")  # clim [10, 1000]
    with h5py.File(root / "prior.h5", "w") as f:  # a different PRIOR of the same name at the root
        f.create_dataset("M1", data=np.ones((20, L)))
        f["M1"].attrs["clim"] = np.array([1.0, 5.0])
    make_posterior(root / "sub" / "post.h5", f5_prior="prior.h5")
    client = make_client(make_app())
    assert client.post("/api/project/open", json={"path": str(root)}).status_code == 200
    meta = json.loads(
        fetch(client, "section", "sub/post.h5", line=1, model=1, stat="Median").headers[
            "x-array-meta"
        ]
    )
    assert meta["clim"] == [10.0, 1000.0]


def test_prior_must_be_a_regular_file_without_symlink(opened: TestClient, folder: Path):
    (folder / "linked.h5").symlink_to(folder / "prior.h5")
    make_posterior(folder / "link_post.h5", f5_prior="linked")
    assert fetch(opened, "summary", "link_post.h5").json()["f5_prior_found"] is False
    (folder / "dir.h5").mkdir()
    make_posterior(folder / "dir_post.h5", f5_prior="dir")
    assert fetch(opened, "summary", "dir_post.h5").json()["f5_prior_found"] is False


def test_summary_without_geometry(opened: TestClient):
    body = fetch(opened, "summary", "nogeom.h5").json()
    assert body["has_geometry"] is False and body["extent"] is None
    assert "EV" in body["scalars"]


def test_a_posterior_without_statistics_lists_only_scalars(opened: TestClient):
    body = fetch(opened, "summary", "plain.h5").json()
    assert body["n_soundings"] == 4 and body["models"] == []
    assert body["scalars"] == ["EV", "T"] and body["lines"] == []


def test_summary_caps_the_lines(tmp_path: Path, make_app: MakeApp, make_client: MakeClient):
    root = tmp_path / "many"
    root.mkdir()
    n = post_arrays.MAX_LINES + 20
    with h5py.File(root / "p.h5", "w") as f:
        f["LINE"] = np.arange(n, dtype="f8")[:, None]
        f["EV"] = np.zeros(n)
    client = make_client(make_app())
    assert client.post("/api/project/open", json={"path": str(root)}).status_code == 200
    body = fetch(client, "summary", "p.h5").json()
    assert len(body["lines"]) == post_arrays.MAX_LINES and body["lines_truncated"] is True


# -- map --------------------------------------------------------------------------------------------------


def test_map_of_a_scalar(opened: TestClient):
    meta, data = array(fetch(opened, "map", scalar="EV"))
    assert meta["shape"] == [4, N] and meta["columns"] == ["x", "y", "value", "line_id"]
    assert meta["stride"] == 1 and meta["n_total"] == N and meta["byteAlignment"] == 4
    i = np.arange(N)
    assert np.array_equal(data[0], (1000.0 + 10 * np.where(i < 30, i, i - 30)).astype("f4"))
    assert np.array_equal(data[2], -i.astype("f4"))
    assert np.array_equal(data[3], np.where(i < 30, 1, 2).astype("f4"))
    assert meta["label"] == "log(EV)" and meta["log"] is False
    # the library's EV logic: magma, clim = 1st to 99th percentile of the values
    assert meta["cmap"] == "magma"
    assert meta["clim"] == pytest.approx(list(np.percentile(-i.astype(float), [1, 99])))
    assert meta["lut"] == lut_of(importlib.import_module("matplotlib").colormaps["magma"])


def test_map_scalar_conventions_follow_plot_t_ev(opened: TestClient):
    meta, data = array(fetch(opened, "map", scalar="T"))
    assert (meta["cmap"], meta["clim"], meta["log"]) == ("jet", [1.0, 100.0], True)
    meta, data = array(fetch(opened, "map", scalar="CHI2"))  # (N, 1) read as N values
    assert meta["clim"] == [0.0, 5.0] and not meta["log"]
    assert np.allclose(data[2], np.arange(N) / 10)
    meta, _ = array(fetch(opened, "map", scalar="N_UNIQUE"))
    assert meta["log"] is True and meta["clim"] == [1.0, 50.0]
    meta, _ = array(fetch(opened, "map", scalar="ELEVATION"))
    assert meta["clim"] == pytest.approx([20.0 - 0.1 * 49, 20.0])


def test_map_of_a_statistic_at_a_layer_uses_the_prior_colours(opened: TestClient):
    meta, data = array(fetch(opened, "map", model=1, stat="Median", layer=3))
    assert np.allclose(data[2], stat_values("Median")[:, 3])
    assert (
        meta["clim"] == [10.0, 1000.0] and meta["log"] is True
    )  # prior `clim`, plot_feature_2d log
    # without a `cmap` attribute: the colours of get_colormap_and_limits('resistivity'), not jet
    resistivity, _ = importlib.import_module("integrate.integrate_plot").get_colormap_and_limits(
        "resistivity"
    )
    assert meta["lut"] == lut_of(resistivity)
    assert meta["label"] == "M1 Median, layer 3 (z=7.5 m)"
    assert meta["colour_source"] == "h5_get_clim_cmap(PRIOR, '/M1')"


def test_map_statistic_without_the_prior_uses_the_library_default(opened: TestClient):
    meta, _ = array(fetch(opened, "map", "noprior.h5", model=1, stat="Median", layer=0))
    plot = importlib.import_module("integrate.integrate_plot")
    default_cmap, _ = plot.get_colormap_and_limits("default")
    assert meta["lut"] == lut_of(default_cmap) and meta["cmap"] == "default"
    assert (
        meta["clim"] == pytest.approx([10.0, 59.0]) and meta["log"] is False
    )  # under 2 decades: linear
    assert meta["label"] == "M1 Median, layer 0"
    assert meta["colour_source"] == (
        "get_colormap_and_limits('default'), range of the values, no PRIOR found"
    )
    assert meta["colour_defined_in_prior"] is False


def test_uncertainty_statistics_use_the_librarys_std_colours(opened: TestClient):
    plot = importlib.import_module("integrate.integrate_plot")
    entropy, _ = plot.get_colormap_and_limits("entropy")
    meta, _ = array(fetch(opened, "map", model=1, stat="LogStd", layer=2))
    assert (meta["clim"], meta["log"], meta["lut"]) == ([0.0, 1.0], False, lut_of(entropy))
    meta, _ = array(fetch(opened, "map", model=1, stat="Std", layer=2))
    assert meta["log"] is False and meta["clim"][0] == 0.0 and meta["lut"] == lut_of(entropy)


def test_non_finite_values_are_nan_and_never_reach_clim(tmp_path: Path, make_client, make_app):
    root = tmp_path / "nan"
    root.mkdir()
    make_posterior(root / "p.h5", f5_prior=None)
    with h5py.File(root / "p.h5", "a") as f:
        median = f["M1/Median"]
        column = median[:, 0]
        column[0], column[1], column[2] = np.nan, np.inf, -np.inf
        median[:, 0] = column
    client = make_client(make_app())
    assert client.post("/api/project/open", json={"path": str(root)}).status_code == 200
    meta, data = array(fetch(client, "map", "p.h5", model=1, stat="Median", layer=0))
    assert np.isnan(data[2][:3]).all() and np.isfinite(data[2][3:]).all()
    assert meta["clim"] == pytest.approx([13.0, 59.0])


def test_map_decimates_beyond_the_cap(tmp_path: Path, make_app: MakeApp, make_client: MakeClient):
    root = tmp_path / "big"
    root.mkdir()
    n = 300_000
    ramp = np.arange(n, dtype="f8")
    with h5py.File(root / "p.h5", "w") as f:
        f["UTMX"] = ramp[:, None]
        f["UTMY"] = (ramp * 2)[:, None]
        f["LINE"] = (ramp // 1000)[:, None]
        f["EV"] = -ramp
    client = make_client(make_app())
    assert client.post("/api/project/open", json={"path": str(root)}).status_code == 200
    meta, data = array(fetch(client, "map", "p.h5", scalar="EV"))
    assert meta["stride"] == 2 and meta["n_total"] == n and meta["shape"] == [4, n // 2]
    assert np.array_equal(data[0], ramp[::2].astype("f4"))  # point i is sounding i * stride
    assert np.array_equal(data[2], -ramp[::2].astype("f4"))
    assert meta["shape"][1] <= post_arrays.MAX_MAP_POINTS


# -- section ----------------------------------------------------------------------------------------------


def test_section(opened: TestClient):
    meta, data = array(fetch(opened, "section", line=2, model=1, stat="Median"))
    assert meta["shape"] == [20, 3 + L] and meta["n_layers"] == L
    assert meta["columns"] == ["distance", "elevation", "sounding_index"]
    assert meta["line"] == 2 and meta["z"] == [2.5 * k for k in range(L)]
    assert meta["z_source"] == "prior" and meta["label"] == "M1 Median, line 2"
    step = math.hypot(10, 5)
    assert np.allclose(data[:, 0], step * np.arange(20), rtol=1e-6)
    assert np.allclose(data[:, 1], (20.0 - 0.1 * np.arange(30, 50)).astype("f4"))
    assert np.array_equal(data[:, 2], np.arange(30, 50, dtype="f4"))
    assert np.allclose(data[:, 3:], stat_values("Median")[30:50])
    assert meta["clim"] == [10.0, 1000.0] and meta["log"] is True


def test_section_without_the_prior_has_no_depths(opened: TestClient):
    meta, _ = array(fetch(opened, "section", "noprior.h5", line=1, model=1, stat="Mean"))
    assert meta["z"] is None and meta["z_source"] == "none"
    assert meta["clim"] == pytest.approx(
        [float(stat_values("Mean")[:30].min()), float(stat_values("Mean")[:30].max())]
    )


def line_post(root: Path, lines: list[float], xs: list[float] | None = None) -> None:
    n = len(lines)
    xs = xs if xs is not None else [float(k) for k in range(n)]
    with h5py.File(root / "p.h5", "w") as f:
        f["UTMX"] = np.array(xs)[:, None]
        f["UTMY"] = np.zeros((n, 1))
        f["LINE"] = np.array(lines)[:, None]
        f["ELEVATION"] = np.zeros((n, 1))
        f["EV"] = np.zeros(n)
        f["M1/Median"] = np.arange(n * 2, dtype="f8").reshape(n, 2)


def project(tmp_path: Path, make_app: MakeApp, make_client: MakeClient) -> tuple[TestClient, Path]:
    root = tmp_path / "lines"
    root.mkdir()
    client = make_client(make_app())
    assert client.post("/api/project/open", json={"path": str(root)}).status_code == 200
    return client, root


def test_single_sounding_line_and_duplicate_coordinates(
    tmp_path: Path, make_app: MakeApp, make_client: MakeClient
):
    client, root = project(tmp_path, make_app, make_client)
    line_post(root, [1, 1, 1, 7], xs=[0.0, 0.0, 3.0, 9.0])  # a duplicate position, a line of one
    meta, data = array(fetch(client, "section", "p.h5", line=7, model=1, stat="Median"))
    assert meta["shape"] == [1, 5] and data[0, 0] == 0 and data[0, 2] == 3
    meta, data = array(fetch(client, "section", "p.h5", line=1, model=1, stat="Median"))
    assert data[:, 0].tolist() == [0.0, 0.0, 3.0]


def test_a_line_revisited_in_the_file_is_read_by_runs(
    tmp_path: Path, make_app: MakeApp, make_client: MakeClient
):
    client, root = project(tmp_path, make_app, make_client)
    line_post(root, [1, 1, 2, 2, 2, 1, 1, 1, 3], xs=[0, 1, 50, 51, 52, 2, 3, 4, 99])
    _, data = array(fetch(client, "section", "p.h5", line=1, model=1, stat="Median"))
    assert data[:, 2].tolist() == [0, 1, 5, 6, 7]
    assert data[:, 3].tolist() == [0.0, 2.0, 10.0, 12.0, 14.0]
    assert data[:, 0].tolist() == [0.0, 1.0, 2.0, 3.0, 4.0]  # along file order within the line


def test_section_caps(tmp_path: Path, make_app: MakeApp, make_client: MakeClient):
    client, root = project(tmp_path, make_app, make_client)
    n = post_arrays.MAX_SECTION_SOUNDINGS + 1
    line_post(root, [1.0] * n)
    assert fetch(client, "section", "p.h5", line=1, model=1, stat="Median").json() == CONSTANT_409
    with h5py.File(root / "q.h5", "w") as f:
        f["UTMX"] = np.arange(3.0)[:, None]
        f["UTMY"] = np.zeros((3, 1))
        f["LINE"] = np.ones((3, 1))
        f["EV"] = np.zeros(3)
        f["M1/Median"] = np.zeros((3, post_arrays.MAX_SECTION_LAYERS + 1))
    assert fetch(client, "section", "q.h5", line=1, model=1, stat="Median").json() == CONSTANT_409


# -- validation and errors --------------------------------------------------------------------------------


@pytest.mark.parametrize(
    "query",
    [
        {},  # neither form
        {"scalar": "EV", "model": 1, "stat": "Median", "layer": 0},  # both forms
        {"scalar": "EV", "layer": 0},
        {"model": 1, "stat": "Median"},  # no layer
        {"model": 1, "layer": 0},
        {"stat": "Median", "layer": 0},
        {"model": 1, "stat": "Median", "layer": -1},
        {"model": 1, "stat": "Median", "layer": "abc"},
        {"model": 1, "stat": "Median", "layer": 10**9},
        {"model": 0, "stat": "Median", "layer": 0},
        {"model": 100, "stat": "Median", "layer": 0},
        {"model": "x", "stat": "Median", "layer": 0},
        {"model": 1, "stat": "../Median", "layer": 0},
        {"model": 1, "stat": "M" * 40, "layer": 0},
        {"scalar": "../EV"},
        {"scalar": "E" * 40},
        {"scalar": ""},
    ],
)
def test_map_malformed_queries_are_a_constant_422(opened: TestClient, query: dict):
    response = fetch(opened, "map", **query)
    assert response.status_code == 422 and response.json() == {"detail": "invalid request"}


@pytest.mark.parametrize(
    "query",
    [
        {"model": 1, "stat": "Median"},  # no line
        {"line": 1, "stat": "Median"},
        {"line": 1, "model": 1},
        {"line": -1, "model": 1, "stat": "Median"},
        {"line": "abc", "model": 1, "stat": "Median"},
        {"line": 10**12, "model": 1, "stat": "Median"},
        {"line": 1, "model": 0, "stat": "Median"},
        {"line": 1, "model": 1, "stat": "a b"},
    ],
)
def test_section_malformed_queries_are_a_constant_422(opened: TestClient, query: dict):
    response = fetch(opened, "section", **query)
    assert response.status_code == 422 and response.json() == {"detail": "invalid request"}


def test_a_missing_path_parameter_is_422(opened: TestClient):
    for kind in ("summary", "map", "section"):
        assert opened.get(f"{BASE}/{kind}").status_code == 422


@pytest.mark.parametrize(
    ("kind", "query"),
    [
        ("map", {"scalar": "FOO"}),  # unknown scalar
        ("map", {"scalar": "TX"}),
        ("map", {"model": 1, "stat": "Mode", "layer": 0}),  # not a continuous statistic of M1
        ("map", {"model": 1, "stat": "Nope", "layer": 0}),
        ("map", {"model": 5, "stat": "Median", "layer": 0}),  # no such model
        (
            "map",
            {"model": 2, "stat": "Median", "layer": 0},
        ),  # a continuous statistic of a discrete model
        ("map", {"model": 2, "stat": "Mode", "layer": 3}),  # layer out of range
        ("map", {"model": 2, "stat": "Entropy", "layer": 0}),  # not stored in the fixture
        ("map", {"model": 1, "stat": "Median", "layer": L}),  # layer out of range
        ("section", {"line": 99, "model": 1, "stat": "Median"}),  # unknown line
        ("section", {"line": 1, "model": 3, "stat": "Median"}),
        ("section", {"line": 1, "model": 1, "stat": "Mode"}),
    ],
)
def test_a_valid_query_for_something_absent_is_a_constant_409(
    opened: TestClient, kind: str, query: dict
):
    response = fetch(opened, kind, **query)
    assert response.status_code == 409 and response.json() == CONSTANT_409


def test_files_without_the_needed_arrays_are_409(opened: TestClient):
    for name in ("data.h5", "unknown.h5"):
        for kind, query in (
            ("summary", {}),
            ("map", {"scalar": "EV"}),
            ("section", {"line": 1, "model": 1, "stat": "Median"}),
        ):
            response = fetch(opened, kind, name, **query)
            assert response.status_code == 409 and response.json() == CONSTANT_409, (name, kind)
    # a posterior without geometry has no map and no section, but a summary
    assert fetch(opened, "map", "nogeom.h5", scalar="EV").json() == CONSTANT_409
    assert fetch(opened, "section", "nogeom.h5", line=1, model=1, stat="Median").json() == (
        CONSTANT_409
    )
    # nor a map of a scalar the file does not hold
    assert fetch(opened, "map", "plain.h5", scalar="CHI2").json() == CONSTANT_409


@pytest.mark.parametrize("kind", ["summary", "map", "section"])
def test_path_errors_are_constant(opened: TestClient, folder: Path, kind: str):
    query: dict[str, object] = {
        "summary": {},
        "map": {"scalar": "EV"},
        "section": {"line": 1, "model": 1, "stat": "Median"},
    }[kind]
    (folder / "link.h5").symlink_to(folder / "post.h5")
    (folder / "notes.h5").write_text("not hdf5")
    cases = {
        "missing.h5": (404, "not found"),
        "../post.h5": (400, "invalid path"),
        "sub": (400, "invalid path"),
        "link.h5": (400, "invalid path"),
        "notes.h5": (415, "not an HDF5 file"),
        "": (400, "invalid path"),
    }
    for path, (status, detail) in cases.items():
        response = fetch(opened, kind, path, **query)
        assert (response.status_code, response.json()) == (status, {"detail": detail}), path


def test_an_external_link_is_never_followed(
    tmp_path: Path, make_app: MakeApp, make_client: MakeClient
):
    client, root = project(tmp_path, make_app, make_client)
    outside = tmp_path / "outside"
    outside.mkdir()
    fx.make_external_link(root / "ext.h5", outside / "other.h5")
    with h5py.File(root / "ext.h5", "a") as f:
        f["EV"] = np.zeros(3)
        f["UTMX"] = h5py.ExternalLink(str(outside / "other.h5"), "/" + fx.OUTSIDE_SECRET)
        f["UTMY"] = np.zeros(3)
    assert fetch(client, "map", "ext.h5", scalar="EV").json() == CONSTANT_409
    summary = fetch(client, "summary", "ext.h5")
    assert summary.status_code == 200 and summary.json()["has_geometry"] is False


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
    for kind, query in (
        ("summary", {}),
        ("map", {"scalar": "EV"}),
        ("map", {"model": 1, "stat": "Median", "layer": 2}),
        ("section", {"line": 1, "model": 1, "stat": "Median"}),
    ):
        assert fetch(opened, kind, **query).status_code == 200
    assert listing() == before


def test_the_library_printing_never_reaches_the_response(
    opened: TestClient, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
):
    plot = importlib.import_module("integrate.integrate_plot")
    real = plot.get_colormap_and_limits

    def chatty(*args: object, **kwargs: object):
        print("LIBRARY-CHATTER-77")
        return real(*args, **kwargs)

    monkeypatch.setattr(plot, "get_colormap_and_limits", chatty)
    response = fetch(opened, "map", scalar="EV")
    assert response.status_code == 200
    assert b"LIBRARY-CHATTER-77" not in response.content
    assert "LIBRARY-CHATTER-77" not in "".join(response.headers.values())
    assert "LIBRARY-CHATTER-77" not in capsys.readouterr().out


def test_metadata_is_cached_per_file_version(opened: TestClient, folder: Path):
    assert fetch(opened, "summary").json()["n_soundings"] == N
    assert len(post_arrays._INFO_CACHE) <= post_arrays.INFO_CACHE_ENTRIES
    make_posterior(folder / "post.h5")  # same content, new mtime: must be re-read, not stale
    with h5py.File(folder / "post.h5", "a") as f:
        del f["EV"]
    assert "EV" not in fetch(opened, "summary").json()["scalars"]


def test_the_openapi_documents_the_binary_routes_and_the_header(make_app: MakeApp):
    spec = make_app().openapi()
    for route in ("map", "section"):
        ok = spec["paths"][f"{BASE}/{route}"]["get"]["responses"]["200"]
        assert ok["content"]["application/octet-stream"]["schema"] == {
            "type": "string",
            "format": "binary",
        }
        assert "X-Array-Meta" in ok["headers"]
    summary = spec["paths"][f"{BASE}/summary"]["get"]["responses"]["200"]
    assert summary["content"]["application/json"]["schema"]["$ref"].endswith("/ExploreSummary")


# -- the real examples (read-only, in place) -------------------------------------------------------------


def examples_listing() -> dict[str, tuple[int, int]]:
    return {
        p.relative_to(EXAMPLES).as_posix(): (p.stat().st_size, p.stat().st_mtime_ns)
        for p in sorted(EXAMPLES.rglob("*"))
        if p.is_file()
    }


@pytest.fixture
def examples_client(make_app: MakeApp, make_client: MakeClient) -> TestClient:
    client = make_client(make_app())
    assert client.post("/api/project/open", json={"path": str(EXAMPLES)}).status_code == 200
    return client


@needs_example
def test_real_post_agrees_with_the_librarys_own_colours(examples_client: TestClient):
    rel = EXAMPLE_POST.relative_to(EXAMPLES).as_posix()
    before = examples_listing()
    summary = fetch(examples_client, "summary", rel).json()
    assert summary["n_soundings"] == 11693 and summary["f5_prior_found"] is True
    assert [m["index"] for m in summary["models"]] == [1, 2, 3]
    assert summary["models"][0]["depth"]["source"] == "prior"
    plot = importlib.import_module("integrate.integrate_plot")
    clim, cmap = plot.h5_get_clim_cmap(str(EXAMPLE_PRIOR), "/M1")
    meta, data = array(fetch(examples_client, "map", rel, model=1, stat="Median", layer=12))
    assert meta["clim"] == [float(v) for v in clim] and meta["log"] is True
    assert meta["lut"] == lut_of(importlib.import_module("matplotlib").colormaps[cmap])
    line = summary["lines"][0]["id"]
    section_meta, section = array(
        fetch(examples_client, "section", rel, line=line, model=1, stat="Median")
    )
    assert section.shape == (summary["lines"][0]["count"], 3 + 91)
    assert section_meta["clim"] == meta["clim"] and section_meta["lut"] == meta["lut"]
    with h5py.File(EXAMPLE_POST, "r") as f:
        assert np.array_equal(data[2], f["M1/Median"][:, 12].astype("f4"), equal_nan=True)
    assert examples_listing() == before, "the examples folder must stay byte-identical"


@needs_samsoe
def test_real_samsoe_is_read_in_slices(examples_client: TestClient):
    rel = SAMSOE.relative_to(EXAMPLES).as_posix()
    before = examples_listing()
    started = time.perf_counter()
    summary = fetch(examples_client, "summary", rel).json()
    assert summary["n_soundings"] > 100_000
    scalar = summary["scalars"][0]
    meta, data = array(fetch(examples_client, "map", rel, scalar=scalar))
    assert meta["n_total"] == summary["n_soundings"] and data.shape[0] == 4
    if summary["models"]:
        model = summary["models"][0]
        array(
            fetch(
                examples_client, "map", rel, model=model["index"], stat=model["stats"][0], layer=0
            )
        )
        line = summary["lines"][0]["id"]
        array(
            fetch(
                examples_client,
                "section",
                rel,
                line=line,
                model=model["index"],
                stat=model["stats"][0],
            )
        )
    assert time.perf_counter() - started < 120
    assert examples_listing() == before
