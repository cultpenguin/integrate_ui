"""A POST file without coordinates reads them from the DATA file named by `f5_data` (`post_arrays._geometry`).

Older POST files keep only the statistics (`EV, M1, M2, T, i_use`): the library's `integrate_io.get_geometry(f_post)`
and `integrate_query` then read `UTMX`, `UTMY`, `LINE` and `ELEVATION` from the DATA file the POST names. The Tier-2
views (explore summary, map, section, profile, sounding) and the jobs (query map, region, volume) do the same: the
POST's own vectors first, else the DATA's when they have the POST's length; a DATA file of another length, or none
found, gives no geometry (unchanged message). The recorder fixture of `test_explore_api` is active.
"""

import json
from collections.abc import Callable
from pathlib import Path

import h5py
import numpy as np
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from integrate_ui.adapter import post_arrays, query_job
from integrate_ui.adapter.post_arrays import NotPosterior
from test_explore_api import (  # noqa: F401 - the autouse recorder fixture must be visible here
    CONSTANT_409,
    L,
    N,
    array,
    fetch,
    make_explore_prior,
    make_posterior,
    manifest,
    no_secret_in_any_response,
)
from test_jobs_decision import (
    BLOCK,
    CLASS2,
    SEED,
    done,
    make_grid,
    mask_of,
    query_job_of,
    region_body,
    volume_body,
)
from test_jobs_decision import NX as GRID_NX
from test_jobs_decision import N as GRID_N

MakeApp = Callable[..., FastAPI]
MakeClient = Callable[..., TestClient]

I = np.arange(N, dtype="f8")
X = 1000.0 + 10 * np.where(I < 30, I, I - 30)
Y = 2000.0 + 5 * np.where(I < 30, I, I - 30) + 500 * (I >= 30)
LINE = np.where(I < 30, 1.0, 2.0)
ELEVATION = 20.0 - 0.1 * I
EXTENT = {"xmin": 1000.0, "xmax": 1290.0, "ymin": 2000.0, "ymax": 2595.0}


def bare_posterior(path: Path, f5_data: str | None = "data.h5", keep: tuple[str, ...] = ()) -> Path:
    """`make_posterior` without UTMX, UTMY, LINE and ELEVATION (except `keep`), naming `f5_data`."""
    make_posterior(path, geometry="UTMX" in keep)
    with h5py.File(path, "a") as f:
        for name in ("LINE", "ELEVATION"):
            if name not in keep:
                del f[name]
        if f5_data is not None:
            f.attrs["f5_data"] = f5_data
    return path


def geometry_data(path: Path, n: int = N, with_line: bool = True) -> Path:
    """A DATA file with the coordinates of `make_posterior` (offset by 1 m when `n` differs, never used then)."""
    with h5py.File(path, "w") as f:
        i = np.arange(n)
        f["UTMX"] = X[i % N][:, None]
        f["UTMY"] = Y[i % N][:, None]
        f["ELEVATION"] = ELEVATION[i % N][:, None]
        if with_line:
            f["LINE"] = LINE[i % N][:, None]
        f["D1/d_obs"] = np.ones((n, 3))
    return path


def finder(folder: Path) -> Callable[[str], Path | None]:
    """The file `name` (as written or with `.h5`, as the project's resolver tries it) in `folder`."""

    def find(name: str) -> Path | None:
        for candidate in (folder / name, folder / f"{name}.h5"):
            if candidate.is_file():
                return candidate
        return None

    return find


@pytest.fixture
def folder(tmp_path: Path) -> Path:
    root = tmp_path / "proj"
    root.mkdir()
    manifest(root)
    make_explore_prior(root / "prior.h5")
    geometry_data(root / "data.h5")
    geometry_data(root / "short.h5", n=N - 1)
    bare_posterior(root / "post.h5")
    bare_posterior(root / "short_post.h5", f5_data="short.h5")
    bare_posterior(root / "lost_post.h5", f5_data="missing.h5")
    bare_posterior(root / "unnamed_post.h5", f5_data=None)
    return root


# -- the adapter -------------------------------------------------------------------------------------------


def test_summary_reads_the_extent_and_lines_from_the_data_file(folder: Path):
    summary = post_arrays.summarize(folder / "post.h5", finder(folder))
    assert summary.has_geometry is True
    assert summary.extent is not None and summary.extent.model_dump() == EXTENT
    assert [(line.id, line.count) for line in summary.lines] == [(1, 30), (2, 20)]
    assert "ELEVATION" not in summary.scalars  # the scalar map stays the POST's own


@pytest.mark.parametrize("name", ["short_post.h5", "lost_post.h5", "unnamed_post.h5"])
def test_no_usable_data_file_means_no_geometry(folder: Path, name: str):
    summary = post_arrays.summarize(folder / name, finder(folder))
    assert summary.has_geometry is False and summary.extent is None and summary.lines == []
    with pytest.raises(NotPosterior):
        post_arrays.explore_map(folder / name, finder(folder), scalar="EV")
    with pytest.raises(NotPosterior):
        post_arrays.explore_section(folder / name, finder(folder), line=1, model=1, stat="Median")


def test_map_section_profile_and_sounding_use_the_data_coordinates(folder: Path):
    post, find = folder / "post.h5", finder(folder)
    result = post_arrays.explore_map(post, find, scalar="EV")
    body = np.frombuffer(result.body, "<f4").reshape(result.meta.shape)
    np.testing.assert_array_equal(body[0], X.astype("f4"))
    np.testing.assert_array_equal(body[1], Y.astype("f4"))
    np.testing.assert_array_equal(body[3], LINE.astype("f4"))

    section = post_arrays.explore_section(post, find, line=2, model=1, stat="Median")
    rows = np.frombuffer(section.body, "<f4").reshape(section.meta.shape)
    assert rows[:, 2].tolist() == list(range(30, 50))
    np.testing.assert_allclose(rows[:, 0], np.hypot(10, 5) * np.arange(20), rtol=1e-6)
    np.testing.assert_allclose(rows[:, 1], ELEVATION[30:].astype("f4"))

    profile = post_arrays.explore_profile(
        post,
        find,
        model=1,
        stat="Median",
        polyline=[(1000.0, 2000.0), (1290.0, 2145.0)],
        buffer=1.0,
    )
    columns = np.frombuffer(profile.body, "<f4").reshape(profile.meta.shape)
    assert columns[:, 4].tolist() == list(range(30))
    np.testing.assert_allclose(columns[:, 3], ELEVATION[:30].astype("f4"))
    assert set(columns[:, 6].tolist()) == {1.0}

    meta = post_arrays.explore_sounding(post, find, index=33).meta
    assert isinstance(meta, post_arrays.SoundingMeta)
    assert (meta.x, meta.y, meta.line) == (X[33], Y[33], 2)
    assert meta.elevation == pytest.approx(ELEVATION[33])
    assert meta.data_found is True


def test_the_post_file_s_own_coordinates_come_first_and_missing_fields_come_from_the_data(
    folder: Path,
):
    # POST with UTMX/UTMY of its own (make_posterior's) and a DATA file with other coordinates: the POST wins
    bare_posterior(folder / "own.h5", f5_data="other.h5", keep=("UTMX",))
    with h5py.File(geometry_data(folder / "other.h5"), "a") as f:
        f["UTMX"][...] = f["UTMX"][...] + 7.0
    summary = post_arrays.summarize(folder / "own.h5", finder(folder))
    assert summary.extent is not None and summary.extent.model_dump() == EXTENT
    # ... and LINE, ELEVATION, which it lacks, are the DATA's
    assert [(line.id, line.count) for line in summary.lines] == [(1, 30), (2, 20)]
    meta = post_arrays.explore_sounding(folder / "own.h5", finder(folder), index=40).meta
    assert isinstance(meta, post_arrays.SoundingMeta)
    assert (meta.x, meta.line) == (X[40], 2) and meta.elevation == pytest.approx(ELEVATION[40])


def test_a_data_file_without_line_gives_coordinates_but_no_section(folder: Path):
    geometry_data(folder / "noline.h5", with_line=False)
    bare_posterior(folder / "noline_post.h5", f5_data="noline.h5")
    summary = post_arrays.summarize(folder / "noline_post.h5", finder(folder))
    assert summary.has_geometry is True and summary.lines == []
    with pytest.raises(NotPosterior):
        post_arrays.explore_section(
            folder / "noline_post.h5", finder(folder), line=1, model=1, stat="Median"
        )


def test_a_data_file_with_an_external_link_is_not_read(folder: Path):
    geometry_data(folder / "linked.h5")
    with h5py.File(folder / "linked.h5", "a") as f:
        f["elsewhere"] = h5py.ExternalLink("data.h5", "/UTMX")
    bare_posterior(folder / "linked_post.h5", f5_data="linked.h5")
    assert post_arrays.summarize(folder / "linked_post.h5", finder(folder)).has_geometry is False


def test_query_plan_needs_and_records_the_geometry_file(folder: Path):
    plan = query_job.plan_text_query(folder / "post.h5", finder(folder))
    assert plan.geometry_target == folder / "data.h5"
    with pytest.raises(NotPosterior):
        query_job.plan_text_query(folder / "short_post.h5", finder(folder))
    # a POST with its own coordinates: the worker reads the POST (no geometry file)
    make_posterior(folder / "full.h5")
    assert query_job.plan_text_query(folder / "full.h5", finder(folder)).geometry_target is None


def test_value_map_reads_the_data_coordinates(folder: Path):
    result = query_job.probability_map_of(
        folder / "post.h5", lambda np_, n: np_.linspace(0, 1, n), "P", finder(folder)
    )
    body = np.frombuffer(result.body, "<f4").reshape(result.meta.shape)
    np.testing.assert_array_equal(body[0], X.astype("f4"))
    np.testing.assert_array_equal(body[3], LINE.astype("f4"))
    with pytest.raises(NotPosterior):  # without a resolver only the POST's own coordinates count
        query_job.probability_map_of(folder / "post.h5", lambda np_, n: np_.zeros(n), "P")


# -- the routes --------------------------------------------------------------------------------------------


@pytest.fixture
def opened(make_app: MakeApp, make_client: MakeClient, folder: Path) -> TestClient:
    client = make_client(make_app())
    assert client.post("/api/project/open", json={"path": str(folder)}).status_code == 200
    return client


def test_explore_routes_show_the_data_coordinates(opened: TestClient):
    body = fetch(opened, "summary").json()
    assert body["has_geometry"] is True and body["extent"] == EXTENT
    _, data = array(fetch(opened, "map", scalar="EV"))
    np.testing.assert_array_equal(data[0], X.astype("f4"))
    _, rows = array(fetch(opened, "section", line=1, model=1, stat="Median"))
    assert rows.shape == (30, 3 + L)
    sounding = fetch(opened, "sounding", index=5)
    assert sounding.status_code == 200, sounding.text
    meta = json.loads(sounding.headers["x-array-meta"])
    assert (meta["x"], meta["y"], meta["line"]) == (X[5], Y[5], 1)


def test_explore_routes_without_usable_data_are_unchanged(opened: TestClient):
    assert fetch(opened, "summary", "short_post.h5").json()["has_geometry"] is False
    response = fetch(opened, "map", "short_post.h5", scalar="EV")
    assert response.status_code == 409 and response.json() == CONSTANT_409


# -- the jobs (real workers) -------------------------------------------------------------------------------


@pytest.fixture
def grid_opened(make_app: MakeApp, make_client: MakeClient, tmp_path: Path) -> TestClient:
    """`test_jobs_decision`'s grid, its coordinates moved from the POST to the DATA file named by `f5_data`."""
    root = tmp_path / "grid"
    root.mkdir()
    manifest(root)
    make_grid(root)
    with h5py.File(root / "post.h5", "a") as post, h5py.File(root / "data.h5", "w") as data:
        for name in ("UTMX", "UTMY", "LINE"):
            data[name] = post[name][...]
            del post[name]
        post.attrs["f5_data"] = "data.h5"
    client = make_client(make_app())
    assert client.post("/api/project/open", json={"path": str(root)}).status_code == 200
    return client


@pytest.mark.slow
def test_query_region_and_volume_jobs_use_the_data_coordinates(grid_opened: TestClient):
    queried = query_job_of(grid_opened, CLASS2)
    served = grid_opened.get(f"/api/jobs/{queried}/map")
    assert served.status_code == 200, served.text
    meta = json.loads(served.headers["x-array-meta"])
    body = np.frombuffer(served.content, "<f4").reshape(meta["shape"])
    i = np.arange(GRID_N)
    np.testing.assert_array_equal(body[0], (1000.0 + 10 * (i % GRID_NX)).astype("f4"))
    np.testing.assert_array_equal(body[3], (1.0 + i // GRID_NX).astype("f4"))

    region = done(grid_opened, region_body(queried, 1.0, seed_index=SEED))
    assert region["region_result"]["n"] == 12
    assert np.flatnonzero(mask_of(grid_opened, region["id"])[1]).tolist() == BLOCK
    # a lasso volume without a region job: the worker builds the cell areas from the same coordinates
    volume = done(grid_opened, volume_body(queried, {"indices": BLOCK}))["volume_result"]
    assert volume["n_in_region"] == 12 and volume["area_m2"] == pytest.approx(1200.0)
