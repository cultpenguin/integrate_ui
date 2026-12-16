"""HTTP tests for the job routes: probability queries (`/api/jobs`, plan "Decision, slice 1", Task 1).

A tiny synthetic POST + PRIOR with known classes gives hand-computed probabilities; the real discrete fixture and
`POST_type0.h5` (continuous `M1`, read in place from the examples) are compared with a direct `integrate_query.query`
call. The runner is tested with fake workers (small scripts substituted for `query_job.worker_argv`). The recorder
fixture of `test_explore_api` (no path, library or traceback text in any response or header) is active everywhere.
"""

import importlib
import json
import math
import os
import time
from collections.abc import Callable
from pathlib import Path
from types import SimpleNamespace

import h5py
import numpy as np
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from integrate_ui.adapter import query_job, query_worker
from integrate_ui.cli import jobs_enabled
from integrate_ui.jobs.models import PercentileJobRequest, QueryJobRequest
from test_explore_api import (  # noqa: F401 - the autouse recorder fixture must be visible here
    EXAMPLE_POST,
    EXAMPLE_PRIOR,
    lut_of,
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

MakeClient = Callable[..., TestClient]
MakeApp = Callable[..., FastAPI]
CONSTANT_422 = {"detail": "invalid request"}
NOT_FOUND = {"detail": "not found"}
# the progress fields of module and download jobs
NO_UNIT = {"unit": None, "phase": None, "label": None}
NOT_POSTERIOR = {"detail": "not a posterior file with the needed arrays"}
TOO_LARGE = {"detail": "prior model too large for a query on this machine"}
N, NP, L = 6, 6, 4
M2 = np.array([[1, 1, 1, 1], [2, 2, 1, 1], [2, 2, 2, 1], [1, 2, 2, 1], [3, 3, 2, 2], [2, 1, 2, 2]])
M1 = np.array(
    [[10, 10, 10, 10], [100, 100, 10, 10], [100, 100, 100, 10]]
    + [[10, 100, 100, 10], [50, 50, 100, 100], [100, 10, 100, 100]],
    dtype=float,
)
I_USE = np.array(
    [[(i + k) % NP for k in range(4)] for i in range(N)]
)  # soundings 0..5: realizations i..i+3


def cons(im: int = 2, **kw: object) -> dict:
    """A constraint on the 10 m layers 0-30 m (layer 3 is 30-40 m)."""
    base: dict = {"im": im, "thickness_comparison": ">", "thickness_threshold": 10.0}
    if "value_comparison" not in kw and im == 2:
        base["classes"] = [2]
    return {**base, **kw}


def q(*constraints: dict) -> dict:
    return {"constraints": list(constraints)}


A = q(cons(depth_min=0.0, depth_max=30.0))
# hand computed: realizations meeting a query, then the mean over each sounding's four realizations
EXPECTED = {
    # class 2 cumulative > 10 m in 0-30 m: realizations 1, 2, 3, 5
    "cumulative": (A, [0.75, 0.75, 0.75, 0.5, 0.5, 0.75]),
    # ... AND resistivity > 60 for >= 30 m in 0-30 m (realization 2 only)
    "and": (
        q(
            cons(depth_min=0.0, depth_max=30.0),
            cons(
                1,
                value_comparison=">",
                value_threshold=60.0,
                thickness_comparison=">=",
                thickness_threshold=30.0,
                depth_min=0.0,
                depth_max=30.0,
            ),
        ),
        [0.25, 0.25, 0.25, 0.0, 0.0, 0.25],
    ),
    # NOT (class 2 first-occurrence run > 15 m): realizations 0 and 5 (realization 5 runs 10 m first, 30 m in all)
    "negate_first": (
        q(
            cons(
                thickness_mode="first_occurrence",
                thickness_threshold=15.0,
                depth_max=40.0,
                negate=True,
            )
        ),
        [0.25, 0.0, 0.25, 0.5, 0.5, 0.5],
    ),
    # class 2 cumulative >= 20 m in the window 10-30 m: realizations 2 and 3
    "window": (
        q(
            cons(
                thickness_comparison=">=", thickness_threshold=20.0, depth_min=10.0, depth_max=30.0
            )
        ),
        [0.5, 0.5, 0.5, 0.25, 0.0, 0.25],
    ),
    # resistivity < 20 for more than 5 m in 0-30 m: realizations 0, 1, 3, 5
    "value": (
        q(
            cons(
                1,
                value_comparison="<",
                value_threshold=20.0,
                thickness_threshold=5.0,
                depth_min=0.0,
                depth_max=30.0,
            )
        ),
        [0.75, 0.5, 0.5, 0.75, 0.75, 0.75],
    ),
}


# queries that only libraries with `THICKNESS_MODES` and `COMPARISONS` understand
EXPECTED_NEW_LIBRARY = {
    # the class 2 body at the surface > 5 m: realizations 1, 2, 5 (3 and 4 have class 2 only deeper)
    "from_surface": (
        q(cons(thickness_mode="from_surface", thickness_threshold=5.0)),
        [0.5, 0.5, 0.5, 0.25, 0.5, 0.75],
    ),
    # resistivity <= 10 for more than 5 m in 0-30 m: realizations 0, 1, 3, 5
    "at_most": (
        q(
            cons(
                1,
                value_comparison="<=",
                value_threshold=10.0,
                thickness_threshold=5.0,
                depth_min=0.0,
                depth_max=30.0,
            )
        ),
        [0.75, 0.5, 0.5, 0.75, 0.75, 0.75],
    ),
}


def make_trio(root: Path, i_use: np.ndarray = I_USE, prior: str = "prior.h5") -> None:
    i = np.arange(N, dtype=float)
    with h5py.File(root / "post.h5", "w") as f:
        f["UTMX"] = (1000.0 + 10 * i)[:, None]
        f["UTMY"] = (2000.0 + 5 * i)[:, None]
        f["LINE"] = np.where(i < 3, 1.0, 2.0)[:, None]
        f["EV"] = -i
        f["i_use"] = i_use.astype("i8")
        f.attrs["f5_prior"] = prior
    with h5py.File(root / "prior.h5", "w") as f:
        for im, values in ((1, M1), (2, M2)):
            ds = f.create_dataset(f"M{im}", data=values.astype("f8"))
            ds.attrs["x"] = 10.0 * np.arange(L + 1)  # interfaces: 4 layers of 10 m
            ds.attrs["is_discrete"] = int(im == 2)
        f["M3"] = np.zeros((NP, 1))  # a scalar model: depth of a hypothetical bedrock
        f["M3"].attrs["x"] = np.array([0.0])


@pytest.fixture
def folder(tmp_path: Path) -> Path:
    root = tmp_path / "proj"
    root.mkdir()
    manifest(root)
    make_trio(root)
    return root


@pytest.fixture
def app(make_app: MakeApp) -> FastAPI:
    return make_app()


@pytest.fixture
def opened(app: FastAPI, make_client: MakeClient, folder: Path) -> TestClient:
    client = make_client(app)
    assert client.post("/api/project/open", json={"path": str(folder)}).status_code == 200
    return client


def start(client: TestClient, query: dict, path: str = "post.h5"):
    return client.post("/api/jobs", json={"kind": "query", "path": path, "query": query})


def wait(client: TestClient, job_id: str, timeout: float = 60.0, seen: list | None = None) -> dict:
    """Poll until the job is finished; the progress values seen on the way go to `seen`."""
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        status = client.get(f"/api/jobs/{job_id}").json()
        if seen is not None:
            seen.append(status["progress"]["done"])
        if status["state"] in ("done", "failed", "cancelled"):
            return status
        time.sleep(0.05)
    raise AssertionError("the job did not finish")


def run(client: TestClient, query: dict, path: str = "post.h5") -> tuple[dict, dict, np.ndarray]:
    response = start(client, query, path)
    assert response.status_code == 200, response.text
    status = wait(client, response.json()["id"])
    assert status["state"] == "done", status
    served = client.get(f"/api/jobs/{status['id']}/map")
    assert served.status_code == 200
    meta = json.loads(served.headers["x-array-meta"])
    return status, meta, np.frombuffer(served.content, "<f4").reshape(meta["shape"])


# -- the library's semantics: hand computed probabilities ------------------------------------------------


@pytest.mark.parametrize("name", list(EXPECTED))
def test_probability_is_what_the_hand_computation_says(opened: TestClient, name: str):
    query, expected = EXPECTED[name]
    status, meta, data = run(opened, query)
    np.testing.assert_allclose(data[2], expected, atol=1e-6)
    assert status["result"] == {
        "n": N,
        "mean": pytest.approx(sum(expected) / N),
        "n_above_half": sum(p > 0.5 for p in expected),
        "histogram": np.histogram(expected, bins=20, range=(0, 1))[0].tolist(),
        "min": min(expected),
        "max": max(expected),
        "n_not_inverted": 0,  # every sounding has a finite /T (here: no /T at all)
    }
    assert status["progress"] == {
        "done": N,
        "total": N,
        "fraction": 1.0,
        "indeterminate": False,
        **NO_UNIT,
    }
    assert meta["shape"] == [4, N] and meta["columns"] == ["x", "y", "value", "line_id"]
    np.testing.assert_array_equal(data[0], 1000 + 10 * np.arange(N))  # the coordinates of the POST
    np.testing.assert_array_equal(data[1], 2000 + 5 * np.arange(N))
    np.testing.assert_array_equal(data[3], [1, 1, 1, 2, 2, 2])


@pytest.mark.parametrize("name", list(EXPECTED_NEW_LIBRARY))
def test_new_library_modes_and_operators(opened: TestClient, name: str):
    library = importlib.import_module("integrate.integrate_query")
    if not hasattr(library, "THICKNESS_MODES"):
        pytest.skip("the installed integrate_module does not support this query")
    query, expected = EXPECTED_NEW_LIBRARY[name]
    _, _, data = run(opened, query)
    np.testing.assert_allclose(data[2], expected, atol=1e-6)


@pytest.mark.parametrize("name", list(EXPECTED_NEW_LIBRARY))
@pytest.mark.parametrize("kind", ["query", "percentile"])
def test_a_query_an_old_library_would_misread_is_refused(name: str, kind: str):
    """Old versions have no `THICKNESS_MODES` and answer another question without an error."""
    query = EXPECTED_NEW_LIBRARY[name][0]
    request = QueryJobRequest(kind="query", path="post.h5", query=query)
    if kind == "percentile":
        metric = query_worker._metric_of(query["constraints"][0])
        request = PercentileJobRequest(kind="percentile", path="post.h5", metric=metric)
    with pytest.raises(query_worker.LibraryFailed, match="upgrade integrate_module"):
        query_worker._require_supported(request, SimpleNamespace())
    new = SimpleNamespace(
        THICKNESS_MODES=("cumulative", "first_occurrence", "from_surface"),
        COMPARISONS=("<", "<=", ">", ">="),
    )
    query_worker._require_supported(request, new)


def test_an_old_library_still_runs_the_queries_it_knows():
    for query, _ in EXPECTED.values():
        request = QueryJobRequest(kind="query", path="post.h5", query=query)
        query_worker._require_supported(request, SimpleNamespace())


def test_status_and_map_meta_formats(opened: TestClient, folder: Path):
    query, _ = EXPECTED["cumulative"]
    before = listing(folder)
    status, meta, _ = run(opened, query)
    assert sorted(status) == sorted(
        [
            "id",
            "kind",
            "state",
            "error_code",
            "error",
            "error_detail",
            "progress",
            "started",
            "finished",
            "parent",
            "question",
            "question_text",
            "metric",
            "percentiles",
            "region_params",
            "region_job",
            "n_region_indices",
            "voronoi3d_params",
            "library_calls",
            "n_soundings",
            "result",
            "region_result",
            "volume_result",
            "voronoi3d_result",
            "vtu_result",
            "text_query_result",
            "text_query_failure",
            "llm_test_result",
            "percentile_result",
            "demo_download_result",
            "module",
            "module_result",
            "preview_result",
        ]
    )
    assert status["kind"] == "query" and status["error"] is None and status["error_code"] is None
    assert status["error_detail"] is None
    assert status["started"].endswith("Z") and status["finished"].endswith("Z")
    assert status["question_text"] == "P(M2 class 2: cumulative thickness > 10 m in 0-30 m)"
    assert status["question"]["constraints"][0]["classes"] == [2]
    assert status["library_calls"][0].startswith("ig.query(<POST>, query_dict=")
    cmap = importlib.import_module("integrate.integrate_plot").get_colormap_and_limits(
        "temperature"
    )[0]
    assert meta | {"lut": None} == {
        "dtype": "float32", "endianness": "little", "order": "C", "byteAlignment": 4,
        "shape": [4, N], "columns": ["x", "y", "value", "line_id"],
        "clim": [0.0, 1.0], "log": False, "cmap": "hot_r", "lut": None,
        "label": status["question_text"],
        "colour_source": "query_plot: cmap='hot_r', clim (0, 1)",
        "colour_defined_in_prior": False, "clim_defined": False, "cmap_defined": False,
        "colour_rule": "",
        "kind": "continuous", "classes": None, "stride": 1, "n_total": N,
        "prior_file": None, "prior_found_by": None,  # a probability: no PRIOR colours, depths or classes
    }  # fmt: skip
    assert meta["lut"] == lut_of(cmap)
    assert listing(folder) == before  # nothing written into the project, no __pycache__ either
    assert not any(p.name == "__pycache__" for p in folder.rglob("*"))


def test_the_map_is_decimated_like_explore(opened: TestClient, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setattr(query_job, "MAX_MAP_POINTS", 4)
    _, meta, data = run(opened, EXPECTED["cumulative"][0])
    assert meta["stride"] == 2 and meta["n_total"] == N and data.shape == (4, 3)
    np.testing.assert_allclose(data[2], [0.75, 0.75, 0.5], atol=1e-6)


# -- estimate and validation before the start --------------------------------------------------------------


def test_estimate_comes_from_shapes(opened: TestClient):
    query, _ = EXPECTED["and"]
    response = opened.post(
        "/api/jobs/estimate", json={"kind": "query", "path": "post.h5", "query": query}
    )
    assert response.status_code == 200, response.text
    estimate = response.json()
    assert estimate["n_soundings"] == N and estimate["n_post"] == 4 and estimate["n_layers"] == L
    assert estimate["prior_bytes"] == 2 * NP * L * 8 and estimate["post_bytes"] == N * 4 * 8
    assert 0 < estimate["seconds_min"] < estimate["seconds_max"]
    assert estimate["max_bytes"] == query_job.DEFAULT_MAX_BYTES
    first = q(cons(thickness_mode="first_occurrence"))
    slow = opened.post(
        "/api/jobs/estimate", json={"kind": "query", "path": "post.h5", "query": first}
    ).json()
    assert (
        slow["seconds_min"]
        > opened.post(
            "/api/jobs/estimate", json={"kind": "query", "path": "post.h5", "query": A}
        ).json()["seconds_min"]
    )


def test_a_prior_that_is_too_large_is_refused_before_any_start(
    opened: TestClient, app: FastAPI, monkeypatch: pytest.MonkeyPatch
):
    monkeypatch.setenv("INTEGRATE_UI_MAX_QUERY_BYTES", "100")
    for route, body in (
        ("/api/jobs/estimate", {"kind": "query", "path": "post.h5", "query": A}),
        ("/api/jobs", {"kind": "query", "path": "post.h5", "query": A}),
    ):
        response = opened.post(route, json=body)
        assert response.status_code == 409 and response.json() == TOO_LARGE
    assert not app.state.jobs._jobs


@pytest.mark.parametrize(
    "mutate",
    [
        lambda f, root: f.attrs.__setitem__("f5_prior", "missing.h5"),
        lambda f, root: f.attrs.__setitem__(
            "f5_prior", str(root.parent / "elsewhere.h5")
        ),  # absolute
        lambda f, root: f.attrs.__setitem__("f5_prior", "../prior.h5"),
        lambda f, root: f.attrs.__setitem__("f5_prior", "linked.h5"),  # a symlink
        lambda f, root: f.attrs.__setitem__("f5_prior", "folder.h5"),  # a directory
        lambda f, root: f.attrs.__delitem__("f5_prior"),
    ],
    ids=["missing", "absolute", "parent", "symlink", "directory", "no-attribute"],
)
def test_a_prior_that_is_not_a_regular_file_inside_the_project_is_a_constant_409(
    opened: TestClient, app: FastAPI, folder: Path, mutate: Callable
):
    (folder / "linked.h5").symlink_to(folder / "prior.h5")
    (folder / "folder.h5").mkdir()
    (folder.parent / "elsewhere.h5").write_bytes((folder / "prior.h5").read_bytes())
    with h5py.File(folder / "post.h5", "a") as f:
        mutate(f, folder)
    for route, body in (
        ("/api/jobs/estimate", {"kind": "query", "path": "post.h5", "query": A}),
        ("/api/jobs", {"kind": "query", "path": "post.h5", "query": A}),
    ):
        response = opened.post(route, json=body)
        assert response.status_code == 409 and response.json() == NOT_POSTERIOR
    assert not app.state.jobs._jobs


@pytest.mark.slow
def test_a_prior_named_without_extension_is_found_like_explore_does(
    opened: TestClient, folder: Path
):
    """The library opens `f5_prior` as written: the worker gets a symlink at that name to the file explore finds."""
    expected = run(opened, A)[2][2]
    with h5py.File(folder / "post.h5", "a") as f:
        f.attrs["f5_prior"] = "prior"
    explore = opened.get("/api/project/explore/summary", params={"path": "post.h5"}).json()
    assert explore["f5_prior_found"] is True
    np.testing.assert_array_equal(run(opened, A)[2][2], expected)
    assert not (folder / "prior").exists()  # the alias lives in the private directory only


def test_the_model_must_be_in_the_prior_and_the_post_must_be_a_posterior(
    opened: TestClient, folder: Path
):
    assert start(opened, q(cons(5, classes=[2]))).json() == NOT_POSTERIOR  # no /M5
    assert (
        start(opened, q(cons(depth_max_im=6))).json() == NOT_POSTERIOR
    )  # no /M6 for the dynamic bound
    assert start(opened, A, "prior.h5").json() == NOT_POSTERIOR
    with h5py.File(folder / "nogeom.h5", "w") as f:
        f["i_use"] = I_USE
        f.attrs["f5_prior"] = "prior.h5"
    assert start(opened, A, "nogeom.h5").json() == NOT_POSTERIOR
    (folder / "notes.txt").write_text("x")
    assert start(opened, A, "notes.txt").status_code == 415
    assert start(opened, A, "missing.h5").json() == NOT_FOUND
    assert start(opened, A, "../post.h5").status_code == 400
    assert start(opened, A, "/etc/passwd").status_code == 400
    (folder / "link.h5").symlink_to(folder / "post.h5")
    assert start(opened, A, "link.h5").status_code == 400


def test_no_project_open(make_app: MakeApp, make_client: MakeClient):
    client = make_client(make_app())
    assert start(client, A).status_code == 404
    assert (
        client.post(
            "/api/jobs/estimate", json={"kind": "query", "path": "post.h5", "query": A}
        ).status_code
        == 404
    )


GOOD = cons(depth_min=0.0, depth_max=30.0)


def bad(**kw: object) -> dict:
    return {**GOOD, **kw}


INVALID_CONSTRAINTS = [
    bad(unknown=1),
    *(bad(im=v) for v in (0, 100, True, "1", 1.5, None, -1)),
    *(bad(classes=v) for v in ([], list(range(65)), [-1], [1001], ["a"], [1.5], [True], 2, None)),
    bad(value_comparison="<", value_threshold=1.0),  # classes AND a value
    {k: v for k, v in GOOD.items() if k != "classes"},  # neither
    {**{k: v for k, v in GOOD.items() if k != "classes"}, "value_comparison": "<"},
    {**{k: v for k, v in GOOD.items() if k != "classes"}, "value_threshold": 1.0},
    {
        **{k: v for k, v in GOOD.items() if k != "classes"},
        "value_comparison": "==",
        "value_threshold": 1.0,
    },
    {
        **{k: v for k, v in GOOD.items() if k != "classes"},
        "value_comparison": "<",
        "value_threshold": 1e13,
    },
    {
        **{k: v for k, v in GOOD.items() if k != "classes"},
        "value_comparison": "<",
        "value_threshold": "1",
    },
    {
        **{k: v for k, v in GOOD.items() if k != "classes"},
        "value_comparison": "<",
        "value_threshold": float("nan"),
    },
    {
        **{k: v for k, v in GOOD.items() if k != "classes"},
        "value_comparison": "<",
        "value_threshold": float("inf"),
    },
    bad(thickness_mode="last"),
    bad(thickness_comparison="=="),
    *(bad(thickness_threshold=v) for v in (-1.0, 1e6, "5", float("nan"))),
    *(bad(depth_min=v) for v in (-1.0, 1e6, "0", float("inf"))),
    bad(depth_max=-1.0),
    bad(depth_min=30.0, depth_max=10.0),
    *(bad(depth_min_im=v) for v in (0, 100, "1")),
    bad(depth_max_im=0),
    bad(negate="yes"),
    bad(negate=1),
]


@pytest.mark.parametrize("constraint", INVALID_CONSTRAINTS)
def test_an_invalid_constraint_is_a_422_with_its_field_and_starts_nothing(
    opened: TestClient, app: FastAPI, constraint: dict
):
    for route, body in (
        ("/api/jobs", {"kind": "query", "path": "post.h5", "query": {"constraints": [constraint]}}),
        (
            "/api/jobs/estimate",
            {"kind": "query", "path": "post.h5", "query": {"constraints": [constraint]}},
        ),
    ):
        response = opened.post(
            route, content=json.dumps(body), headers={"content-type": "application/json"}
        )  # raw: NaN and Infinity are legal for Python's parser, not for httpx's `json=`
        # the constant detail, plus where (ADR-0018: an edited query is fixed field by field)
        answer = response.json()
        assert response.status_code == 422, constraint
        assert answer["detail"] == CONSTANT_422["detail"] and set(answer) == {"detail", "errors"}
        assert answer["errors"] and all(
            e["loc"][:3] == ["query", "constraints", 0] for e in answer["errors"]
        ), answer
    assert not app.state.jobs._jobs


@pytest.mark.parametrize(
    "body",
    [
        {"kind": "query", "path": "post.h5", "query": {"constraints": []}},
        {"kind": "query", "path": "post.h5", "query": {"constraints": [GOOD] * 4}},
        {"kind": "query", "path": "post.h5", "query": {"constraints": [GOOD], "metric": {}}},
        {"kind": "query", "path": "post.h5", "query": {}},
        {"kind": "region", "path": "post.h5", "query": A},
        {"kind": "query", "path": "post.h5", "query": A, "extra": 1},
        {"kind": "query", "path": 3, "query": A},
        {"kind": "query", "query": A},
        {"path": "post.h5", "query": A},
        {"kind": "query", "path": "post.h5"},
        [],
    ],
)
def test_an_invalid_request_is_a_constant_422(opened: TestClient, body: object):
    answer = opened.post("/api/jobs", json=body).json()
    # a `query` body also says where (`errors`, ADR-0018); the detail stays constant
    assert {k: v for k, v in answer.items() if k != "errors"} == CONSTANT_422
    assert (
        opened.post(
            "/api/jobs", content=b"{not json", headers={"content-type": "application/json"}
        ).json()
        == CONSTANT_422
    )


def test_the_limits_of_the_ranges_are_accepted(opened: TestClient):
    edge = cons(
        im=2,
        classes=list(range(64)),
        depth_min=0.0,
        depth_max=100000.0,
        thickness_threshold=100000.0,
    )
    edge2 = cons(1, value_comparison=">", value_threshold=-1e12, depth_min_im=3)
    response = opened.post(
        "/api/jobs/estimate",
        json={
            "kind": "query",
            "path": "post.h5",
            "query": q(edge, edge2, cons(depth_min=5.0, depth_max=5.0)),
        },
    )
    assert response.status_code == 200, response.text


def test_job_ids_and_results(opened: TestClient):
    for job_id in ("x", "ABCDEF0123456789", "0" * 15, "0" * 17):
        assert opened.get(f"/api/jobs/{job_id}").json() == CONSTANT_422
        assert (
            opened.delete(
                f"/api/jobs/{job_id}", headers={"content-type": "application/json"}
            ).json()
            == CONSTANT_422
        )
    unknown = "0123456789abcdef"
    for call in (
        lambda: opened.get(f"/api/jobs/{unknown}"),
        lambda: opened.get(f"/api/jobs/{unknown}/map"),
        lambda: opened.delete(f"/api/jobs/{unknown}", headers={"content-type": "application/json"}),
    ):
        response = call()
        assert response.status_code == 404 and response.json() == NOT_FOUND


# -- the runner, with fake workers ------------------------------------------------------------------------

FAKE_DONE = (
    "np.save(d / 'P.npy', np.linspace(0, 1, 6)); "
    "(d / 'meta.json').write_text(json.dumps({'n': 6, 'mean': .5, 'n_above_half': 3, 'min': 0., 'max': 1., 'histogram': [0] * 20}))\n"
)
SLEEPER = (
    "child = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(120)'])\n"
    "(d / 'pids.json').write_text(json.dumps({'worker': os.getpid(), 'child': child.pid}))\n"
    "(d / 'progress.json').write_text(json.dumps({'done': 3, 'total': 6}))\n"
    "time.sleep(120)\n"
)


def alive(pid: int) -> bool:
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    try:  # a zombie is gone for our purposes
        return Path(f"/proc/{pid}/stat").read_text().split(") ")[1][0] != "Z"
    except OSError:
        return False


def until(condition: Callable[[], bool], timeout: float = 20.0) -> None:
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        if condition():
            return
        time.sleep(0.05)
    raise AssertionError("condition not met")


def pids_of(app: FastAPI, job_id: str) -> dict:
    path = app.state.jobs._jobs[job_id].private / "pids.json"
    until(path.exists)
    return json.loads(path.read_text())


def test_progress_is_monotonic_within_the_total_and_a_done_job_is_complete(
    opened: TestClient, fake
):
    fake(
        "for k in range(0, 7):\n    (d / 'progress.json').write_text(json.dumps({'done': k if k != 4 else 2, 'total': 6}))\n    time.sleep(.15)\n"
        + FAKE_DONE
    )
    seen: list[int] = []
    status = wait(opened, start(opened, A).json()["id"], seen=seen)
    assert status["state"] == "done" and seen == sorted(seen) and max(seen) <= 6
    assert status["progress"] == {
        "done": 6,
        "total": 6,
        "fraction": 1.0,
        "indeterminate": False,
        **NO_UNIT,
    }


@pytest.mark.posix_only
def test_cancel_kills_the_whole_process_group(opened: TestClient, app: FastAPI, fake):
    fake(SLEEPER)
    job_id = start(opened, A).json()["id"]
    pids = pids_of(app, job_id)
    until(lambda: opened.get(f"/api/jobs/{job_id}").json()["progress"]["done"] == 3)
    assert alive(pids["worker"]) and alive(pids["child"])
    cancelled = opened.delete(
        f"/api/jobs/{job_id}", headers={"content-type": "application/json"}
    ).json()
    assert (
        cancelled["state"] == "cancelled"
        and cancelled["error"] == "cancelled"
        and cancelled["error_code"] == "cancelled"
    )
    until(lambda: not alive(pids["worker"]) and not alive(pids["child"]))
    assert opened.get(f"/api/jobs/{job_id}").json()["state"] == "cancelled"
    assert opened.get(f"/api/jobs/{job_id}/map").json() == {"detail": "the job has no result"}
    private = app.state.jobs._jobs[job_id].private
    removed = opened.delete(
        f"/api/jobs/{job_id}", headers={"content-type": "application/json"}
    )  # a finished job is removed
    assert removed.status_code == 200 and not private.exists()
    assert opened.get(f"/api/jobs/{job_id}").status_code == 404


@pytest.mark.posix_only
def test_timeout_kills_the_worker(
    opened: TestClient, app: FastAPI, fake, monkeypatch: pytest.MonkeyPatch
):
    monkeypatch.setenv("INTEGRATE_UI_QUERY_TIMEOUT", "1")
    fake(SLEEPER)
    job_id = start(opened, A).json()["id"]
    pids = pids_of(app, job_id)
    status = wait(opened, job_id)
    assert (status["state"], status["error"], status["error_code"]) == (
        "failed",
        "timed out",
        "timed_out",
    )
    until(lambda: not alive(pids["worker"]) and not alive(pids["child"]))
    assert query_job.query_timeout() == 1.0
    monkeypatch.delenv("INTEGRATE_UI_QUERY_TIMEOUT")
    assert query_job.query_timeout() == 900.0


@pytest.mark.parametrize(
    ("body", "text", "code"),
    [
        ("print('Traceback ' + str(d)); sys.exit(2)\n", "library error", "library_error"),
        ("raise SystemExit(3)\n", "out of memory", "out_of_memory"),
        pytest.param(
            "os.kill(os.getpid(), signal.SIGKILL)\n",
            "out of memory",
            "out_of_memory",
            marks=pytest.mark.posix_only,
        ),  # the OS out-of-memory killer
        ("pass\n", "library error", "library_error"),  # exit 0 without a result
        (
            "(d / 'meta.json').write_text('{'); np.save(d / 'P.npy', np.zeros(6))\n",
            "library error",
            "library_error",
        ),
        (
            FAKE_DONE.replace("'n': 6", "'n': 7"),
            "library error",
            "library_error",
        ),  # not this posterior
    ],
)
def test_failures_are_constant_texts(opened: TestClient, fake, body: str, text: str, code: str):
    fake(body)
    status = wait(opened, start(opened, A).json()["id"])
    assert (status["state"], status["error"], status["error_code"], status["result"]) == (
        "failed",
        text,
        code,
        None,
    )
    assert "Traceback" not in json.dumps(status)


ERROR_FILE = (
    "(d / 'error.json').write_text(json.dumps({'detail': 'ValueError: bad /M1/Median at ' + str(d) + "
    "'\\nsecond line\\nTraceback (most recent call last):\\n  File x' + 'y' * 900}))\n"
)


@pytest.mark.parametrize(
    ("body", "code", "detail"),
    [
        # a library call raised: exit 2 with error.json -> the detail, made safe again by the parent
        (
            ERROR_FILE + "sys.exit(2)\n",
            "library_error",
            "ValueError: bad /M1/Median at <path> second line",
        ),
        # exit 2 without error.json (our own check failed): the constant text only
        ("sys.exit(2)\n", "library_error", None),
        (ERROR_FILE + "raise SystemExit(3)\n", "out_of_memory", None),
        pytest.param(
            ERROR_FILE + "os.kill(os.getpid(), signal.SIGKILL)\n",
            "out_of_memory",
            None,
            marks=pytest.mark.posix_only,
        ),
        (ERROR_FILE + "sys.exit(4)\n", "seed_not_usable", None),
        (ERROR_FILE + "sys.exit(1)\n", "library_error", None),  # not the worker's error exit
        (ERROR_FILE + "pass\n", "library_error", None),  # exit 0 without a result: our check
        ("(d / 'error.json').write_text('{')\nsys.exit(2)\n", "library_error", None),
        (
            "(d / 'error.json').write_text(json.dumps({'detail': 3}))\nsys.exit(2)\n",
            "library_error",
            None,
        ),
    ],
)
def test_error_detail_only_for_an_exception_of_the_library(
    opened: TestClient, fake, body: str, code: str, detail: str | None
):
    fake(body)
    status = wait(opened, start(opened, A).json()["id"])
    assert (status["state"], status["error_code"]) == ("failed", code)
    assert status["error"] == {
        "library_error": "library error",
        "out_of_memory": "out of memory",
    }.get(code, "seed is not usable")
    assert status["error_detail"] == detail
    assert "Traceback" not in json.dumps(status) and "yyy" not in json.dumps(status)


def test_no_error_detail_on_timeout_or_cancel(
    opened: TestClient, app: FastAPI, fake, monkeypatch: pytest.MonkeyPatch
):
    fake(ERROR_FILE + SLEEPER)
    job_id = start(opened, A).json()["id"]
    pids_of(app, job_id)
    until(lambda: (app.state.jobs._jobs[job_id].private / "error.json").exists())
    cancelled = opened.delete(f"/api/jobs/{job_id}", headers={"content-type": "application/json"})
    assert (
        cancelled.json()["error_code"] == "cancelled" and cancelled.json()["error_detail"] is None
    )
    monkeypatch.setenv("INTEGRATE_UI_QUERY_TIMEOUT", "1")
    status = wait(opened, start(opened, A).json()["id"])
    assert (status["error_code"], status["error_detail"]) == ("timed_out", None)


def test_a_real_worker_failure_is_a_constant_library_error(
    make_app: MakeApp, make_client: MakeClient, folder: Path
):
    make_trio(folder, i_use=I_USE + 100)  # realizations the PRIOR does not have: the library raises
    client = make_client(make_app())
    client.post("/api/project/open", json={"path": str(folder)})
    status = wait(client, start(client, A).json()["id"])
    assert (status["state"], status["error"]) == ("failed", "library error")
    # the library's own exception, without a path or a traceback
    assert status["error_detail"] and status["error_detail"].startswith(
        ("IndexError", "ValueError")
    )
    assert "Traceback" not in status["error_detail"] and str(folder) not in status["error_detail"]


def test_at_most_two_run_the_others_queue_and_a_full_registry_refuses(
    opened: TestClient, app: FastAPI, fake
):
    fake(SLEEPER)
    ids = [start(opened, A).json()["id"] for _ in range(8)]
    states = lambda: [opened.get(f"/api/jobs/{i}").json()["state"] for i in ids]
    assert states() == ["running"] * 2 + ["queued"] * 6
    refused = start(opened, A)
    assert refused.status_code == 429 and refused.json() == {"detail": "too many jobs"}
    opened.delete(
        f"/api/jobs/{ids[0]}", headers={"content-type": "application/json"}
    )  # frees a slot
    until(lambda: states()[2] == "running")
    assert states()[:3] == ["cancelled", "running", "running"] and states()[3:] == ["queued"] * 5
    assert (
        start(opened, A).status_code == 200
    )  # the cancelled job is the finished one that gives way
    assert len(app.state.jobs._jobs) == 8 and ids[0] not in app.state.jobs._jobs
    app.state.jobs.shutdown()


@pytest.mark.slow
def test_finished_jobs_are_evicted_least_recently_used_first_with_their_files(
    opened: TestClient, app: FastAPI, fake
):
    fake(FAKE_DONE)
    ids = []
    for _ in range(8):
        ids.append(start(opened, A).json()["id"])
        wait(opened, ids[-1])
    privates = {i: app.state.jobs._jobs[i].private for i in ids}
    opened.get(f"/api/jobs/{ids[0]}")  # ids[0] is used again: ids[1] is the least recently used
    ninth = start(opened, A).json()["id"]
    wait(opened, ninth)
    assert not privates[ids[1]].exists() and opened.get(f"/api/jobs/{ids[1]}").status_code == 404
    assert all(privates[i].exists() for i in ids if i != ids[1])
    assert len(app.state.jobs._jobs) == 8


@pytest.mark.posix_only
def test_closing_or_replacing_the_project_removes_jobs_and_their_files(
    opened: TestClient, app: FastAPI, fake, folder: Path
):
    fake(SLEEPER)
    job_id = start(opened, A).json()["id"]
    pids = pids_of(app, job_id)
    private = app.state.jobs._jobs[job_id].private
    assert opened.post("/api/project/close", json={}).status_code == 200
    until(lambda: not alive(pids["worker"]) and not alive(pids["child"]))
    assert not private.exists() and not app.state.jobs._jobs
    opened.post("/api/project/open", json={"path": str(folder)})
    other = start(opened, A).json()["id"]
    private = app.state.jobs._jobs[other].private
    opened.post("/api/project/open", json={"path": str(folder)})  # replaced
    assert not private.exists() and opened.get(f"/api/jobs/{other}").status_code == 404


@pytest.mark.posix_only
def test_shutdown_of_the_app_kills_the_workers_and_removes_files(
    app: FastAPI, make_client: MakeClient, fake, folder: Path
):
    fake(SLEEPER)
    with TestClient(app, base_url="http://localhost") as client:
        client.post("/api/project/open", json={"path": str(folder)})
        job_id = start(client, A).json()["id"]
        pids, private = pids_of(app, job_id), app.state.jobs._jobs[job_id].private
    until(lambda: not alive(pids["worker"]) and not alive(pids["child"]))
    assert not private.exists()


def test_the_worker_environment_is_scrubbed(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("SECRET_TOKEN", "x")
    monkeypatch.setenv("ANTHROPIC_API_KEY", "x")
    assert set(query_job.worker_environment(tmp_path)) <= {
        "PATH",
        "HOME",
        "LANG",
        "MPLBACKEND",
        "MPLCONFIGDIR",
        "SYSTEMROOT",
    }


def test_a_changed_posterior_gives_no_map(opened: TestClient, folder: Path):
    status, _, _ = run(opened, A)
    with h5py.File(folder / "post.h5", "a") as f:
        f["more"] = np.arange(3)
    response = opened.get(f"/api/jobs/{status['id']}/map")  # the file is not what was queried
    assert response.status_code == 409 and response.json() == NOT_POSTERIOR


# -- jobs off ------------------------------------------------------------------------------------------------


def test_jobs_are_off_when_disabled(make_app: MakeApp, make_client: MakeClient, folder: Path):
    client = make_client(make_app(enable_jobs=False))
    client.post("/api/project/open", json={"path": str(folder)})
    unknown = "0123456789abcdef"
    json_only = {"content-type": "application/json"}
    assert (
        client.post("/api/jobs", json={"kind": "query", "path": "post.h5", "query": A}).json()
        == NOT_FOUND
    )
    assert (
        client.post(
            "/api/jobs/estimate", json={"kind": "query", "path": "post.h5", "query": A}
        ).json()
        == NOT_FOUND
    )
    assert client.get(f"/api/jobs/{unknown}").json() == NOT_FOUND
    assert client.get(f"/api/jobs/{unknown}/map").json() == NOT_FOUND
    assert client.delete(f"/api/jobs/{unknown}", headers=json_only).json() == NOT_FOUND


def test_a_network_bind_turns_jobs_off():
    assert (
        jobs_enabled("127.0.0.1", False)
        and jobs_enabled("127.0.0.1", True)
        and jobs_enabled("localhost", True)
    )
    assert not jobs_enabled("0.0.0.0", True) and not jobs_enabled("192.168.1.5", True)


def test_the_openapi_documents_the_job_routes(make_app: MakeApp):
    spec = make_app().openapi()
    assert {
        "/api/jobs",
        "/api/jobs/estimate",
        "/api/jobs/{job_id}",
        "/api/jobs/{job_id}/map",
    } <= set(spec["paths"])
    ok = spec["paths"]["/api/jobs/{job_id}/map"]["get"]["responses"]["200"]
    assert (
        ok["content"]["application/octet-stream"]["schema"]
        == {"type": "string", "format": "binary"}
        and "X-Array-Meta" in ok["headers"]
    )
    schemas = spec["components"]["schemas"]
    assert {
        "QueryConstraint",
        "QuerySpec",
        "JobStatus",
        "JobEstimate",
        "QueryJobRequest",
        "RegionJobRequest",
        "VolumeJobRequest",
        "DecisionRecord",
    } <= set(schemas)
    assert schemas["QueryConstraint"]["additionalProperties"] is False


# -- the real library ----------------------------------------------------------------------------------------


def direct_query(
    folder: Path, post: str, query: dict, monkeypatch: pytest.MonkeyPatch
) -> np.ndarray:
    """`integrate_query.query` called in this process, the way the worker calls it (cwd = the POST folder)."""
    integrate_query = importlib.import_module("integrate.integrate_query")
    monkeypatch.chdir(folder)
    monkeypatch.setattr(integrate_query, "tqdm", lambda items, **kw: items)
    P, _ = integrate_query.query(post, query)
    return P


@needs_library_files
@pytest.mark.slow
def test_real_discrete_fixture_matches_a_direct_library_call(
    real,  # noqa: F811
    monkeypatch: pytest.MonkeyPatch,
):
    client, root = real
    before = listing(root)
    for query in (
        q(cons(2, classes=[2], thickness_threshold=10.0, depth_min=0.0, depth_max=30.0)),
        q(
            cons(2, classes=[3, 4], thickness_mode="first_occurrence", thickness_threshold=5.0),
            cons(
                1, value_comparison=">", value_threshold=20.0, negate=True, thickness_threshold=5.0
            ),
        ),
    ):
        status, meta, data = run(client, query)
        expected = direct_query(root, "post.h5", query, monkeypatch)
        np.testing.assert_allclose(data[2], expected, atol=1e-6)
        assert meta["shape"] == [4, len(expected)] and status["result"]["mean"] == pytest.approx(
            float(expected.mean())
        )
        assert status["result"]["n_above_half"] == int((expected > 0.5).sum())
    assert listing(root) == before


@needs_example
@pytest.mark.slow
def test_real_post_type0_continuous_value_threshold(
    make_app: MakeApp, make_client: MakeClient, monkeypatch: pytest.MonkeyPatch
):
    folder = EXAMPLE_POST.parent
    client = make_client(make_app())
    assert client.post("/api/project/open", json={"path": str(folder)}).status_code == 200
    query = q(
        cons(
            1,
            value_comparison="<",
            value_threshold=30.0,
            thickness_threshold=10.0,
            depth_min=0.0,
            depth_max=30.0,
        )
    )
    before = {p.name: (p.stat().st_size, p.stat().st_mtime_ns) for p in folder.iterdir()}
    estimate = client.post(
        "/api/jobs/estimate", json={"kind": "query", "path": EXAMPLE_POST.name, "query": query}
    ).json()
    assert (
        estimate["n_soundings"] == 11693
        and estimate["n_post"] == 1000
        and estimate["n_layers"] == 91
    )
    with h5py.File(EXAMPLE_PRIOR) as f:
        assert estimate["prior_bytes"] == f["M1"].size * f["M1"].dtype.itemsize
    started = time.monotonic()
    seen: list[int] = []
    job_id = start(client, query, EXAMPLE_POST.name).json()["id"]
    status = wait(client, job_id, 300, seen)
    elapsed = time.monotonic() - started
    assert status["state"] == "done" and seen == sorted(seen) and seen[-1] == 11693
    assert (
        elapsed <= 2 * estimate["seconds_max"]
    )  # the calibrated estimate does not badly underestimate
    served = client.get(f"/api/jobs/{job_id}/map")
    meta = json.loads(served.headers["x-array-meta"])
    data = np.frombuffer(served.content, "<f4").reshape(meta["shape"])
    expected = direct_query(folder, EXAMPLE_POST.name, query, monkeypatch)
    np.testing.assert_allclose(data[2], expected, atol=1e-6)
    assert math.isfinite(float(data[2].mean())) and 0.0 <= data[2].min() <= data[2].max() <= 1.0
    try:  # POSIX only: the workers' peak memory, for the record
        import resource

        peak_mb = resource.getrusage(resource.RUSAGE_CHILDREN).ru_maxrss / 1024
    except ImportError:
        peak_mb = float("nan")
    print(
        f"POST_type0: {elapsed:.1f} s, estimate {estimate['seconds_min']:.1f}-{estimate['seconds_max']:.1f} s, children peak {peak_mb:.0f} MB"
    )
    assert peak_mb < 2048
    assert {p.name: (p.stat().st_size, p.stat().st_mtime_ns) for p in folder.iterdir()} == before
