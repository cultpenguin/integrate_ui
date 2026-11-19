"""Saving decision results into the project (ADR-0010): the writer, the records, staleness, lineage, switches.

One module-scoped project (the synthetic 9 x 7 grid of `test_jobs_decision`) runs the jobs once with the real library
worker; every test starts with an empty `decisions/` and may change the POST/PRIOR files (restored afterwards).
The recorder fixture of `test_explore_api` (no tmp path, library text or traceback in any response) is active.
"""

import hashlib
import json
import os
import re
import shutil
import stat
import threading
from collections.abc import Callable, Iterator
from dataclasses import dataclass
from pathlib import Path

import numpy as np
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from integrate_ui.adapter import results_io
from integrate_ui.api.app import create_app
from integrate_ui.project import results
from integrate_ui.project.paths import ProjectRoot
from integrate_ui.project.results import DecisionStore, slugify
from test_explore_api import (  # noqa: F401 - the autouse recorder fixture must be visible here
    manifest,
    no_secret_in_any_response,
)
from test_jobs_decision import (
    BLOCK,
    CLASS2,
    SEED,
    N,
    done,
    make_grid,
    mask_of,
    query_job_of,
    region_body,
    volume_body,
)

# The module-scoped `world` below runs four real worker jobs; under pytest-xdist all tests of the module go to
# one worker (`--dist loadgroup`), so it is built once, not once per worker.
pytestmark = pytest.mark.xdist_group("decisions_save")

MakeApp = Callable[..., FastAPI]
MakeClient = Callable[..., TestClient]
STEM = re.compile(r"^[a-z0-9][a-z0-9_-]{0,100}$")
CONSTANT_403 = {"detail": "saving is disabled on this server"}
NOT_FOUND = {"detail": "not found"}
CONSTANT_422 = {"detail": "invalid request"}
ID = "0123456789abcdef"
UNIX = os.name == "posix"


@dataclass
class World:
    client: TestClient
    app: FastAPI
    folder: Path
    query: str
    region: str
    volume: str
    lasso: str

    @property
    def decisions(self) -> Path:
        return self.folder / "decisions"

    @property
    def ids(self) -> dict[str, str]:
        return {"query_job": self.query, "region_job": self.region, "volume_job": self.volume}

    def save(self, client: TestClient | None = None, **change: object):
        body = {**self.ids, "title": "Block area", "notes": "checked", **change}
        body = {k: v for k, v in body.items() if v is not None}
        return (client or self.client).post("/api/project/decisions", json=body)

    def files(self) -> list[str]:
        return sorted(p.name for p in self.decisions.iterdir()) if self.decisions.is_dir() else []


@pytest.fixture(scope="module")
def world(tmp_path_factory: pytest.TempPathFactory) -> Iterator[World]:
    folder = tmp_path_factory.mktemp("saved") / "proj"
    folder.mkdir()
    manifest(folder)
    make_grid(folder)
    app = create_app()
    client = TestClient(app, base_url="http://localhost")
    assert client.post("/api/project/open", json={"path": str(folder)}).status_code == 200
    query = query_job_of(client)
    region = done(client, region_body(query, 1.0, seed_index=SEED))["id"]
    volume = done(client, volume_body(region, {"from_region_job": region}))["id"]
    lasso = done(client, volume_body(query, {"indices": BLOCK}))["id"]
    yield World(client, app, folder, query, region, volume, lasso)
    app.state.jobs.shutdown()


@pytest.fixture(autouse=True)
def fresh(world: World) -> Iterator[World]:
    def clear() -> None:
        if world.decisions.is_symlink():
            world.decisions.unlink()
        shutil.rmtree(world.decisions, ignore_errors=True)

    clear()
    yield world
    os.chmod(world.folder, 0o755)
    clear()


def tree(root: Path) -> dict[str, str]:
    return {
        p.relative_to(root).as_posix(): hashlib.sha256(p.read_bytes()).hexdigest()
        for p in sorted(root.rglob("*"))
        if p.is_file()
    }


# -- the saved record and its arrays ----------------------------------------------------------------------------


def test_a_saved_decision_round_trips_the_jobs_results(world: World):
    client, folder = world.client, world.folder
    before = tree(folder)
    response = world.save(title="Block area!", notes="Checked with the field team.")
    assert response.status_code == 200 and response.headers["cache-control"] != ""
    saved = response.json()
    stem = saved["id"]
    assert re.fullmatch(r"block-area-\d{8}-\d{6}-[0-9a-f]{4}", stem) and STEM.match(stem)
    assert (saved["title"], saved["status"], saved["path"]) == (
        "Block area!",
        "current",
        f"decisions/{stem}.json",
    )
    assert world.files() == [f"{stem}.json", f"{stem}.npz"]
    assert set(tree(folder)) - set(before) == {f"decisions/{stem}.json", f"decisions/{stem}.npz"}
    assert {k: v for k, v in tree(folder).items() if k in before} == before  # nothing else changed
    if UNIX:
        for name in world.files():
            assert stat.S_IMODE((world.decisions / name).stat().st_mode) == 0o644
        assert not (world.decisions.stat().st_mode & 0o022)
    # the JSON file is plain JSON: readable without the app
    record = json.loads((world.decisions / f"{stem}.json").read_text())
    jobs = {k: client.get(f"/api/jobs/{v}").json() for k, v in world.ids.items()}
    assert record["schema"] == "integrate-ui-decision/1" and record["id"] == stem
    assert (record["title"], record["notes"]) == ("Block area!", "Checked with the field team.")
    assert record["created"].endswith("Z") and saved["created"] == record["created"]
    assert record["question"]["text"] == "P(M2 class 2: cumulative thickness > 5 m in 0-30 m)"
    assert record["question"]["constraints"][0]["thickness_threshold"] == 5.0
    assert record["question"]["metric"]["classes"] == [2]
    assert record["question"]["percentiles"] == [5.0, 50.0, 95.0]
    assert record["probability"] == jobs["query_job"]["result"]
    assert record["region"] == {
        "kind": "coherent", "n": 12, "area_m2": pytest.approx(1200.0), "p_min": 1.0, "seed": SEED,
        "max_area_m2": None, "polygon_vertices": 15, "simplify_tolerance_m": 0.0,
    }  # fmt: skip
    assert record["volumes"] == jobs["volume_job"]["volume_result"]
    st = (folder / "post.h5").stat()
    assert record["inputs"]["post"] == {
        "path": "post.h5", "size": st.st_size, "mtime_ns": st.st_mtime_ns,
    }  # fmt: skip
    pt = (folder / "prior.h5").stat()
    assert record["inputs"]["prior"] == {
        "path": "prior.h5",
        "size": pt.st_size,
        "mtime_ns": pt.st_mtime_ns,
    }
    assert record["inputs"]["data"] is None  # `elsewhere/data.h5` is not in the project
    assert (record["n_soundings"], record["n_post"]) == (N, 4)
    from integrate_ui import __version__
    from integrate_ui.adapter.library import library_info

    info = library_info()
    assert (record["app_version"], record["library_version"], record["library_git_sha"]) == (
        __version__,
        info.version,
        info.git_sha,
    )
    assert record["library_calls"] == [c for j in jobs.values() for c in j["library_calls"]]
    assert record["parent_id"] is None and record["arrays"] == {
        "file": f"{stem}.npz", "n": N, "has_region_mask": True, "n_rings": 1,
    }  # fmt: skip
    # the arrays: numpy.load, no app
    with np.load(world.decisions / f"{stem}.npz", allow_pickle=False) as z:
        assert set(z.files) == {
            "P", "region_mask_bits", "region_mask_n", "region_mask_n_true", "n_rings", "rings_0",
        }  # fmt: skip
        job_map = client.get(f"/api/jobs/{world.query}/map")
        meta = json.loads(job_map.headers["x-array-meta"])
        job_p = np.frombuffer(job_map.content, "<f4").reshape(meta["shape"])[2]
        assert z["P"].dtype == np.float32 and z["P"].shape == (N,)
        np.testing.assert_array_equal(z["P"], job_p)
        _, job_mask = mask_of(client, world.region)
        n, bits = int(z["region_mask_n"]), z["region_mask_bits"]
        np.testing.assert_array_equal(np.unpackbits(bits)[:n], job_mask)
        assert (n, int(z["region_mask_n_true"]), int(z["n_rings"])) == (N, 12, 1)
        job_polygon = client.get(f"/api/jobs/{world.region}/polygon").json()
        np.testing.assert_array_equal(z["rings_0"], np.array(job_polygon["rings"][0]))
        assert z["rings_0"].dtype == np.float64


def test_a_saved_result_is_served_like_the_job_results(world: World):
    client = world.client
    stem = world.save().json()["id"]
    got = client.get(f"/api/project/decisions/{stem}")
    assert got.status_code == 200 and got.headers["cache-control"] == "no-store"
    record = got.json()
    on_disk = json.loads((world.decisions / f"{stem}.json").read_text())
    assert {
        k: v for k, v in record.items() if k not in ("path", "status", "input_status")
    } == on_disk
    assert (record["status"], record["path"]) == ("current", f"decisions/{stem}.json")
    assert record["input_status"] == {"post": "current", "prior": "current"}
    # map: same bytes and same X-Array-Meta as the job route
    job, saved = (
        client.get(f"/api/jobs/{world.query}/map"),
        client.get(f"/api/project/decisions/{stem}/map"),
    )
    assert saved.status_code == 200 and saved.content == job.content
    assert json.loads(saved.headers["x-array-meta"]) == json.loads(job.headers["x-array-meta"])
    assert saved.headers["cache-control"] == "no-store" and saved.headers["content-type"] == (
        "application/octet-stream"
    )
    meta = json.loads(saved.headers["x-array-meta"])
    assert meta["shape"] == [4, N] and meta["clim"] == [0.0, 1.0] and len(meta["lut"]) == 256
    assert meta["label"] == record["question"]["text"]
    # region mask and polygon
    job, saved = (
        client.get(f"/api/jobs/{world.region}/region"),
        client.get(f"/api/project/decisions/{stem}/region"),
    )
    assert saved.content == job.content
    assert json.loads(saved.headers["x-array-meta"]) == json.loads(job.headers["x-array-meta"])
    job_poly = client.get(f"/api/jobs/{world.region}/polygon").json()
    assert client.get(f"/api/project/decisions/{stem}/polygon").json() == job_poly


def test_a_lasso_and_a_query_alone_are_saved_too(world: World):
    client = world.client
    lasso = world.save(region_job=None, volume_job=world.lasso).json()["id"]
    record = client.get(f"/api/project/decisions/{lasso}").json()
    assert record["region"] == {
        "kind": "indices", "n": 12, "area_m2": pytest.approx(1200.0), "p_min": None, "seed": None,
        "max_area_m2": None, "polygon_vertices": None, "simplify_tolerance_m": None,
    }  # fmt: skip
    assert record["arrays"]["has_region_mask"] and record["arrays"]["n_rings"] == 0
    mask = np.frombuffer(client.get(f"/api/project/decisions/{lasso}/region").content, np.uint8)
    assert np.flatnonzero(mask).tolist() == BLOCK
    assert client.get(f"/api/project/decisions/{lasso}/polygon").json() == NOT_FOUND
    alone = world.save(region_job=None, volume_job=None).json()["id"]
    record = client.get(f"/api/project/decisions/{alone}").json()
    assert (
        record["region"] is None
        and record["volumes"] is None
        and record["question"]["metric"] is None
    )
    assert not record["arrays"]["has_region_mask"]
    assert client.get(f"/api/project/decisions/{alone}/region").json() == NOT_FOUND
    assert client.get(f"/api/project/decisions/{alone}/map").status_code == 200
    # a volume over a region job needs that region job
    assert world.save(region_job=None).json() == CONSTANT_422


def test_the_save_request_is_validated_and_tied_to_the_jobs(world: World):
    client = world.client
    for change in (
        {"query_job": "x"}, {"region_job": "ZZ"}, {"title": "x" * 121}, {"notes": "x" * 2001}, {"extra": 1},
        {"title": 5}, {"parent_id": "../x"}, {"parent_id": "A"}, {"query_job": None},
    ):  # fmt: skip
        body = {**world.ids, **change}
        assert client.post("/api/project/decisions", json=body).json() == CONSTANT_422, change
    assert world.save(query_job=ID).json() == NOT_FOUND
    assert world.save(query_job=world.region).json() == {"detail": "the job has no result"}
    assert world.save(parent_id="no-such-parent").json() == CONSTANT_422
    assert (
        world.save(title="x" * 120).status_code == 200
        and world.save(notes="x" * 2000).status_code == 200
    )
    assert not (world.folder / "decisions" / "..").is_symlink() and len(world.files()) == 4


def test_jobs_of_another_post_are_refused(world: World):
    make_grid(world.folder, "other.h5")
    try:
        other = query_job_of(world.client, CLASS2, "other.h5")
        assert world.save(query_job=other).status_code == 422  # the region job is of post.h5
        assert world.files() == []
        stem = world.save(query_job=other, region_job=None, volume_job=None).json()["id"]
        assert (
            world.client.get("/api/project/decisions?post=other.h5").json()["decisions"][0]["id"]
            == stem
        )
        world.client.delete(f"/api/jobs/{other}", headers={"content-type": "application/json"})
    finally:
        (world.folder / "other.h5").unlink()


def test_a_posterior_changed_since_the_query_is_not_saved(world: World):
    post = world.folder / "post.h5"
    original, info = post.read_bytes(), post.stat()
    try:
        os.utime(post, ns=(info.st_atime_ns, info.st_mtime_ns + 5_000_000_000))
        assert world.save().json() == {"detail": "not a posterior file with the needed arrays"}
        assert world.files() == []
    finally:
        post.write_bytes(original)
        os.utime(post, ns=(info.st_atime_ns, info.st_mtime_ns))


def test_the_parent_makes_a_chain(world: World):
    first = world.save(title="first").json()["id"]
    second = world.save(title="second", parent_id=first).json()["id"]
    assert world.client.get(f"/api/project/decisions/{second}").json()["parent_id"] == first
    lineage = world.client.get("/api/project/lineage").json()
    assert {"from": f"decision:{first}", "to": f"decision:{second}"} in [
        {k: e[k] for k in ("from", "to")} for e in lineage["edges"]
    ]


# -- listing and staleness ------------------------------------------------------------------------------------


def test_the_list_is_newest_first_and_capped(world: World, monkeypatch: pytest.MonkeyPatch):
    ids = [world.save(title=f"t{i}").json()["id"] for i in range(3)]
    # newest first by the stored time; equal seconds fall back to the id (reverse): the order is by (created, id)
    created = {i: json.loads((world.decisions / f"{i}.json").read_text())["created"] for i in ids}
    listed = world.client.get("/api/project/decisions").json()
    assert [d["id"] for d in listed["decisions"]] == sorted(
        ids, key=lambda i: (created[i], i), reverse=True
    )
    assert listed["truncated"] is False
    first = listed["decisions"][0]
    assert set(first) == {
        "id", "title", "created", "path", "status", "post", "question_text", "n_soundings",
        "probability_mean", "region", "volumes", "parent_id",
    }  # fmt: skip
    assert first["post"] == "post.h5" and first["status"] == "current"
    assert (
        world.client.get("/api/project/decisions", params={"post": "post.h5"}).json()["decisions"]
        == listed["decisions"]
    )
    assert world.client.get("/api/project/decisions", params={"post": "nothing.h5"}).json() == {
        "decisions": [], "truncated": False,
    }  # fmt: skip
    for bad in ("../x", "/abs", "a\\b"):
        assert world.client.get("/api/project/decisions", params={"post": bad}).status_code == 400
    monkeypatch.setattr(results, "MAX_RECORDS", 2)
    capped = world.client.get("/api/project/decisions").json()
    assert len(capped["decisions"]) == 2 and capped["truncated"] is True


def test_staleness_follows_the_input_files(world: World):
    stem = world.save().json()["id"]
    post, prior = world.folder / "post.h5", world.folder / "prior.h5"
    saved = {p: (p.read_bytes(), p.stat()) for p in (post, prior)}

    def status() -> tuple[str, dict]:
        record = world.client.get(f"/api/project/decisions/{stem}").json()
        listed = world.client.get("/api/project/decisions").json()["decisions"][0]
        assert listed["status"] == record["status"]
        return record["status"], record["input_status"]

    def restore() -> None:
        for path, (data, info) in saved.items():
            path.unlink(missing_ok=True)
            path.write_bytes(data)
            os.utime(path, ns=(info.st_atime_ns, info.st_mtime_ns))

    try:
        assert status() == ("current", {"post": "current", "prior": "current"})
        for path in (post, prior):  # the same bytes, only touched
            info = saved[path][1]
            os.utime(
                path, ns=(info.st_atime_ns, info.st_mtime_ns + 1_000_000)
            )  # NTFS: 100 ns steps
            expected = {"post": "current", "prior": "current", path.stem: "inputs_changed"}
            assert status() == ("inputs_changed", expected)
            restore()
            assert status()[0] == "current"
        prior.write_bytes(saved[prior][0] + b"x")  # a different size
        assert status() == ("inputs_changed", {"post": "current", "prior": "inputs_changed"})
        restore()
        prior.unlink()
        assert status() == ("input_missing", {"post": "current", "prior": "input_missing"})
        restore()
        post.unlink()
        assert status()[0] == "input_missing"
        if UNIX:  # a link in place of the file is not followed
            post.symlink_to(prior)
            assert status() == ("input_missing", {"post": "input_missing", "prior": "current"})
            post.unlink()
        # changed beats current, missing beats changed
        os.utime(prior, ns=(0, 5))
        restore_post = saved[post]
        post.write_bytes(restore_post[0])
        os.utime(post, ns=(restore_post[1].st_atime_ns, restore_post[1].st_mtime_ns))
        assert status()[0] == "inputs_changed"
    finally:
        restore()
    assert status()[0] == "current"


def test_the_map_of_a_changed_posterior_is_served_when_it_still_fits(world: World):
    stem = world.save().json()["id"]
    post = world.folder / "post.h5"
    original, info = post.read_bytes(), post.stat()
    try:
        os.utime(post, ns=(info.st_atime_ns, info.st_mtime_ns + 7_000_000))  # NTFS: 100 ns steps
        assert (
            world.client.get(f"/api/project/decisions/{stem}").json()["status"] == "inputs_changed"
        )
        assert world.client.get(f"/api/project/decisions/{stem}/map").status_code == 200
        post.unlink()
        assert world.client.get(f"/api/project/decisions/{stem}/map").json() == NOT_FOUND
    finally:
        post.write_bytes(original)
        os.utime(post, ns=(info.st_atime_ns, info.st_mtime_ns))


def test_lineage_has_files_decisions_and_their_state(world: World):
    assert world.client.get("/api/project/lineage").json() == {
        "nodes": [],
        "edges": [],
        "truncated": False,
    }
    first = world.save(title="first").json()["id"]
    second = world.save(title="second", parent_id=first).json()["id"]
    prior = world.folder / "prior.h5"
    info = prior.stat()
    try:
        os.utime(prior, ns=(info.st_atime_ns, info.st_mtime_ns + 3_000_000))  # NTFS: 100 ns steps
        lineage = world.client.get("/api/project/lineage").json()
    finally:
        os.utime(prior, ns=(info.st_atime_ns, info.st_mtime_ns))
    nodes = {n["id"]: n for n in lineage["nodes"]}
    assert set(nodes) == {
        f"decision:{first}",
        f"decision:{second}",
        "file:post.h5",
        "file:prior.h5",
    }
    assert nodes["file:post.h5"] == {
        "id": "file:post.h5", "kind": "file", "role": "post", "path": "post.h5", "title": None,
        "exists": True, "status": "current",
    }  # fmt: skip
    assert (
        nodes["file:prior.h5"]["status"] == "inputs_changed"
        and nodes["file:prior.h5"]["role"] == "prior"
    )
    assert nodes[f"decision:{second}"] == {
        "id": f"decision:{second}", "kind": "decision", "role": None, "path": None, "title": "second",
        "exists": None, "status": "inputs_changed",
    }  # fmt: skip
    edges = {(e["from"], e["to"], e["role"]) for e in lineage["edges"]}
    assert edges == {
        ("file:post.h5", f"decision:{first}", "post"), ("file:prior.h5", f"decision:{first}", "prior"),
        ("file:post.h5", f"decision:{second}", "post"), ("file:prior.h5", f"decision:{second}", "prior"),
        (f"decision:{first}", f"decision:{second}", None),
    }  # fmt: skip
    (world.decisions / f"{first}.json").unlink()  # a deleted parent leaves no dangling edge
    gone = world.client.get("/api/project/lineage").json()
    assert all(f"decision:{first}" not in (e["from"], e["to"]) for e in gone["edges"])
    data = prior.read_bytes()
    prior.unlink()
    try:
        gone_nodes = {n["id"]: n for n in world.client.get("/api/project/lineage").json()["nodes"]}
        assert (gone_nodes["file:prior.h5"]["exists"], gone_nodes["file:prior.h5"]["status"]) == (
            False,
            "input_missing",
        )
    finally:
        prior.write_bytes(data)
        os.utime(prior, ns=(info.st_atime_ns, info.st_mtime_ns))


# -- the writer's safety ---------------------------------------------------------------------------------------


@pytest.mark.parametrize(
    "title",
    [
        "../../etc/passwd",
        "a/b\\c",
        "nul\x00byte",
        "日本語のタイトル",
        "Électricité été",
        "x" * 500,
        "",
        "---",
        "___",
        "Hello World",
        "CON",
        ".hidden",
        "a" * 3 + "\n" + "b",
    ],
)
def test_slugs_are_ascii_and_never_a_path(title: str):
    slug = slugify(title)
    assert re.fullmatch(r"[a-z0-9][a-z0-9_-]*", slug) and len(slug) <= 40
    assert slugify("") == "decision" == slugify("日本語") == slugify("///")
    assert slugify("Électricité été") == "electricite-ete"


def test_hostile_titles_save_inside_decisions_only(world: World):
    before = tree(world.folder)
    for title in ("../../escape", "a/b\\c:d", "nul\x00byte", "日本語", "x" * 120):
        response = world.save(title=title)
        assert response.status_code == 200, title
        stem = response.json()["id"]
        assert STEM.match(stem) and "/" not in stem and ".." not in stem
        assert (world.decisions / f"{stem}.json").is_file()
    assert {k for k in tree(world.folder) if k not in before} == {
        f"decisions/{name}" for name in world.files()
    } and len(world.files()) == 10
    assert not (world.folder.parent / "escape").exists()
    assert world.client.get("/api/project/decisions").json()["decisions"][0]["title"] in {
        "a/b\\c:d", "nul�byte", "../../escape", "日本語", "x" * 120,
    }  # fmt: skip


@pytest.mark.skipif(not UNIX, reason="symlinks")
def test_a_symlinked_decisions_folder_is_refused(world: World, tmp_path: Path):
    target = tmp_path / "elsewhere"
    target.mkdir()
    world.decisions.symlink_to(target, target_is_directory=True)
    response = world.save()
    assert response.status_code == 409 and response.json() == {
        "detail": "the results folder cannot be used"
    }
    assert list(target.iterdir()) == []  # nothing was written through the link
    summary = world.client.get("/api/project").json()
    assert summary["can_save"] is False
    assert world.client.get("/api/project/decisions").json() == {
        "decisions": [],
        "truncated": False,
    }
    world.decisions.unlink()
    (world.folder / "decisions").write_text("a file, not a directory")  # a file in the way
    try:
        assert world.save().status_code in (403, 409)
    finally:
        (world.folder / "decisions").unlink()


@pytest.mark.skipif(not UNIX, reason="symlinks")
def test_an_existing_name_is_never_overwritten_and_a_collision_draws_a_new_suffix(
    world: World, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    outside = tmp_path / "outside.txt"
    outside.write_text("precious")
    world.decisions.mkdir()
    (world.decisions / "fixed.json").symlink_to(outside)  # a link already holds the name
    (world.decisions / "fixed.npz").write_text("mine")  # a plain file holds the other one
    (world.decisions / "taken.json").symlink_to(
        tmp_path / "dangling"
    )  # even a dangling link counts
    names = iter(["fixed", "taken", "fresh-1"])
    monkeypatch.setattr(results, "_stem", lambda title, created: next(names))
    response = world.save()
    assert response.status_code == 200 and response.json()["id"] == "fresh-1"
    assert (
        outside.read_text() == "precious" and (world.decisions / "fixed.npz").read_text() == "mine"
    )
    assert (world.decisions / "fixed.json").is_symlink() and not (tmp_path / "dangling").exists()
    assert sorted(world.files()) == [
        "fixed.json", "fixed.npz", "fresh-1.json", "fresh-1.npz", "taken.json",
    ]  # fmt: skip
    # a link of ours at the second name: the first reservation is rolled back, nothing of ours is left
    (world.decisions / "half.npz").symlink_to(outside)
    names = iter(["half", "fresh-2"])
    assert world.save().json()["id"] == "fresh-2"
    assert not (world.decisions / "half.json").exists() and outside.read_text() == "precious"


@pytest.mark.skipif(not UNIX or os.geteuid() == 0, reason="needs permissions to be enforced")
def test_an_unwritable_folder_is_refused_with_a_constant_403(world: World):
    os.chmod(world.folder, 0o555)
    try:
        assert world.client.get("/api/project").json()["can_save"] is False
        response = world.save()
        assert response.status_code == 403 and response.json() == {"detail": "permission denied"}
        assert not world.decisions.exists()
    finally:
        os.chmod(world.folder, 0o755)
    assert world.client.get("/api/project").json()["can_save"] is True
    world.decisions.mkdir()
    os.chmod(world.decisions, 0o555)  # the existing results folder counts too
    try:
        assert world.client.get("/api/project").json()["can_save"] is False
        assert world.save().status_code == 403
    finally:
        os.chmod(world.decisions, 0o755)


def test_a_failed_write_leaves_no_file(world: World, monkeypatch: pytest.MonkeyPatch):
    def full_disk(target, *args, **kwargs):
        target.write(b"partial bytes")
        raise OSError(28, "No space left on device")

    monkeypatch.setattr(results_io, "write_arrays", full_disk)
    response = world.save()
    assert response.status_code == 500 and response.json() == {"detail": "internal error"}
    assert world.files() == []  # the reservations and the temp file are gone
    monkeypatch.undo()
    # the arrays were written but the JSON cannot be: the arrays of this request go too
    real_replace, calls = os.replace, []

    def replace(src, dst):
        calls.append(dst)
        if len(calls) == 2:
            raise OSError(5, "I/O error")
        return real_replace(src, dst)

    monkeypatch.setattr(results.os, "replace", replace)
    assert world.save().status_code == 500
    assert world.files() == [] and len(calls) == 2
    monkeypatch.undo()
    assert world.save().status_code == 200 and len(world.files()) == 2


def test_the_caps(world: World, monkeypatch: pytest.MonkeyPatch):
    assert (results.MAX_RECORDS, results.MAX_JSON_BYTES, results.MAX_RECORD_BYTES) == (
        500, 1024 * 1024, 20 * 1024 * 1024,
    )  # fmt: skip
    monkeypatch.setattr(results, "MAX_RECORDS", 2)
    assert world.save().status_code == 200 and world.save().status_code == 200
    third = world.save()
    assert third.status_code == 409 and third.json() == {"detail": "too many saved decisions"}
    assert len(world.files()) == 4
    monkeypatch.undo()
    for name in world.files():
        (world.decisions / name).unlink()
    monkeypatch.setattr(results, "MAX_JSON_BYTES", 400)  # the JSON is bigger than that
    response = world.save()
    assert response.status_code == 413 and response.json() == {"detail": "the result is too large"}
    assert world.files() == []
    monkeypatch.undo()
    monkeypatch.setattr(results, "MAX_RECORD_BYTES", 300)  # the arrays are bigger than that
    assert world.save().status_code == 413 and world.files() == []
    monkeypatch.undo()
    monkeypatch.setattr(results, "MAX_RECORD_BYTES", 2500)  # the arrays fit, arrays + JSON do not
    assert world.save().status_code == 413 and world.files() == []


def test_concurrent_saves_make_distinct_files(world: World):
    n = 8
    statuses: list[tuple[int, str]] = []
    gate = threading.Barrier(n)

    def work() -> None:
        client = TestClient(world.app, base_url="http://localhost")
        gate.wait()
        response = world.save(client, title="same title")
        statuses.append((response.status_code, response.json().get("id", "")))

    threads = [threading.Thread(target=work) for _ in range(n)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert [s for s, _ in statuses] == [200] * n
    ids = {i for _, i in statuses}
    assert len(ids) == n and sorted(world.files()) == sorted(
        f"{i}{s}" for i in ids for s in (".json", ".npz")
    )
    assert not [f for f in world.files() if f.startswith(".")]  # no temp file left
    assert len(world.client.get("/api/project/decisions").json()["decisions"]) == n


# -- delete -----------------------------------------------------------------------------------------------------


JSON = {"content-type": "application/json"}


def test_delete_removes_only_the_two_files_of_a_valid_record(world: World):
    keep = world.save(title="keep").json()["id"]
    gone = world.save(title="gone").json()["id"]
    (world.decisions / "notes.txt").write_text("not ours")
    response = world.client.delete(f"/api/project/decisions/{gone}", headers=JSON)
    assert response.status_code == 200 and response.json() == {"deleted": gone}
    assert world.files() == sorted([f"{keep}.json", f"{keep}.npz", "notes.txt"])
    assert world.client.delete(f"/api/project/decisions/{gone}", headers=JSON).json() == NOT_FOUND
    assert world.client.get(f"/api/project/decisions/{gone}").json() == NOT_FOUND
    assert world.client.delete(f"/api/project/decisions/{keep}").status_code == 415  # JSON only


def test_delete_validates_the_id_and_refuses_foreign_files(world: World, tmp_path: Path):
    world.decisions.mkdir()
    canary = world.folder / "canary.json"
    canary.write_text("{}")
    foreign = {"hello": 1}
    (world.decisions / "foreign.json").write_text(json.dumps(foreign))
    (world.decisions / "foreign.npz").write_bytes(b"x")
    stem = world.save().json()["id"]
    wrong_id = json.loads((world.decisions / f"{stem}.json").read_text()) | {"id": "someone-else"}
    (world.decisions / "liar.json").write_text(json.dumps(wrong_id))
    (world.decisions / "broken.json").write_text("{not json")
    (world.decisions / "big.json").write_text(
        json.dumps({"schema": "integrate-ui-decision/1", "pad": "x" * 2_000_000})
    )
    before = tree(world.folder)
    for bad in (
        "..",
        "%2e%2e",
        "a%2Fb",
        "a/b",
        "UPPER",
        "Upper",
        "a.b",
        "a.json",
        ".hidden",
        "-a",
        "a" * 102,
        "a%00b",
        "%2e%2e%2fcanary",
    ):
        response = world.client.delete(f"/api/project/decisions/{bad}", headers=JSON)
        assert response.status_code in (404, 405, 422), bad
    for foreign_id in ("foreign", "liar", "broken", "big", "canary", "missing"):
        response = world.client.delete(f"/api/project/decisions/{foreign_id}", headers=JSON)
        assert response.status_code == 404 and response.json() == NOT_FOUND, foreign_id
    assert tree(world.folder) == before and canary.exists()
    store = DecisionStore(ProjectRoot(world.folder))
    assert [d.id for d in store.list().decisions] == [stem]  # only our valid record is listed
    for bad in ("../canary", "A", "a/b", "", ".."):
        with pytest.raises(FileNotFoundError):
            store.delete(bad)
    assert tree(world.folder) == before


# -- switches ---------------------------------------------------------------------------------------------------


@pytest.mark.parametrize("flags", [{"read_only": True}, {"enable_jobs": False}])
def test_every_write_route_is_refused_when_saving_is_off(
    world: World, make_app: MakeApp, make_client: MakeClient, flags: dict
):
    client = make_client(make_app(**flags))
    assert (
        client.post("/api/project/open", json={"path": str(world.folder)}).json()["can_save"]
        is False
    )
    assert client.get("/api/project").json()["can_save"] is False
    stem = world.save().json()["id"]
    before = tree(world.folder)
    for response in (
        client.post("/api/project/decisions", json={**world.ids, "title": "x"}),
        client.post("/api/project/decisions", json={"query_job": ID}),
        client.post("/api/project/decisions", json={}),
        client.delete(f"/api/project/decisions/{stem}", headers=JSON),
        client.delete(f"/api/project/decisions/{ID}", headers=JSON),
    ):
        assert response.status_code == 403 and response.json() == CONSTANT_403
    assert tree(world.folder) == before
    # reading still works
    assert [d["id"] for d in client.get("/api/project/decisions").json()["decisions"]] == [stem]
    assert client.get(f"/api/project/decisions/{stem}").status_code == 200
    assert client.get("/api/project/lineage").status_code == 200
    assert client.get(f"/api/project/decisions/{stem}/region").status_code == 200


def test_can_save_is_on_by_default_and_the_routes_need_a_project(
    world: World, make_app: MakeApp, make_client: MakeClient
):
    assert world.client.get("/api/project").json()["can_save"] is True
    client = make_client(make_app())
    assert client.get("/api/project/decisions").json() == {"detail": "no project is open"}
    assert client.get("/api/project/lineage").status_code == 404
    assert client.post("/api/project/decisions", json={"query_job": ID}).status_code == 404


# -- nothing else writes, no absolute path ---------------------------------------------------------------------


def test_no_absolute_path_in_any_record_or_response(world: World):
    stem = world.save().json()["id"]
    world.save(title="child", parent_id=stem)
    needles = {
        str(world.folder),
        str(world.folder.parent),
        world.folder.parent.name,
        str(Path.home()),
    }
    texts = [(world.decisions / f"{stem}.json").read_text()]
    for url in (
        "/api/project/decisions", f"/api/project/decisions/{stem}", "/api/project/lineage",
        f"/api/project/decisions/{stem}/polygon", f"/api/project/decisions/{stem}/map",
        f"/api/project/decisions/{stem}/region",
    ):  # fmt: skip
        response = world.client.get(url)
        assert response.status_code == 200
        texts.append(response.content.decode("latin-1"))
        texts.append("\n".join(f"{k}: {v}" for k, v in response.headers.items()))
    for response in (world.save(), world.client.get("/api/project/decisions/zzz-no")):
        texts.append(response.text + str(dict(response.headers)))
    for text in texts:
        for needle in needles:
            assert needle not in text
    with np.load(world.decisions / f"{stem}.npz") as z:
        assert not [k for k in z.files if "path" in k]


def test_no_other_route_writes_into_the_project(world: World):
    client = world.client
    world.save()
    world.save(region_job=None, volume_job=world.lasso, title="lasso")
    stem = world.client.get("/api/project/decisions").json()["decisions"][0]["id"]
    before = tree(world.folder)
    dirs = {p.relative_to(world.folder) for p in world.folder.rglob("*") if p.is_dir()}
    base = {"path": "post.h5"}
    reads = [
        "/api/project", "/api/project/h5-files", "/api/project/h5?path=post.h5", "/api/project/h5?path=prior.h5",
        "/api/project/explore/summary?path=post.h5", "/api/project/explore/map?path=post.h5",
        "/api/project/explore/section?path=post.h5&model=2&line=1.0",
        f"/api/jobs/{world.query}", f"/api/jobs/{world.query}/map", f"/api/jobs/{world.region}/region",
        f"/api/jobs/{world.region}/polygon", f"/api/jobs/{world.volume}",
        "/api/project/decisions", f"/api/project/decisions/{stem}", f"/api/project/decisions/{stem}/map",
        f"/api/project/decisions/{stem}/region", f"/api/project/decisions/{stem}/polygon", "/api/project/lineage",
        f"/api/fs/dirs?path={world.folder}", "/api/health",
    ]  # fmt: skip
    for url in reads:
        client.get(url)
    posts = [
        ("/api/jobs/estimate", {"kind": "query", **base, "query": {"constraints": [CLASS2]}}),
        ("/api/jobs/estimate", region_body(world.query, 0.5)),
        ("/api/decision/record", {"query_job": world.query, "region_job": world.region, "volume_job": world.volume}),
    ]  # fmt: skip
    for url, body in posts:
        assert client.post(url, json=body).status_code == 200, url
    again = done(client, region_body(world.query, 1.0, seed_index=SEED))[
        "id"
    ]  # a job writes in its temp dir only
    client.delete(f"/api/jobs/{again}", headers=JSON)
    assert tree(world.folder) == before
    assert {p.relative_to(world.folder) for p in world.folder.rglob("*") if p.is_dir()} == dirs


def test_opening_and_closing_a_project_writes_nothing(
    world: World, make_app: MakeApp, make_client: MakeClient
):
    world.save()
    before = tree(world.folder)
    client = make_client(make_app())
    assert client.post("/api/project/open", json={"path": str(world.folder)}).status_code == 200
    assert client.get("/api/project/decisions").status_code == 200
    assert client.post("/api/project/close", json={}).status_code == 200
    assert tree(world.folder) == before


def test_the_openapi_documents_the_saved_decision_routes(make_app: MakeApp):
    spec = make_app().openapi()
    for path in (
        "/api/project/decisions", "/api/project/decisions/{record_id}", "/api/project/decisions/{record_id}/map",
        "/api/project/decisions/{record_id}/region", "/api/project/decisions/{record_id}/polygon", "/api/project/lineage",
    ):  # fmt: skip
        assert path in spec["paths"]
    assert {"post", "get"} == set(spec["paths"]["/api/project/decisions"])
    assert "delete" in spec["paths"]["/api/project/decisions/{record_id}"]
    ok = spec["paths"]["/api/project/decisions/{record_id}/map"]["get"]["responses"]["200"]
    assert "X-Array-Meta" in ok["headers"]
    assert {"SavedDecision", "DecisionList", "SaveDecisionRequest", "Lineage"} <= set(
        spec["components"]["schemas"]
    )
    assert "can_save" in spec["components"]["schemas"]["ProjectSummary"]["properties"]
    assert "schema" in spec["components"]["schemas"]["SavedDecision"]["properties"]
