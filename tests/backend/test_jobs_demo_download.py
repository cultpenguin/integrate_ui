"""The demo data download (`demo_download` jobs, `GET /api/demo`; owner decision 2026-11-28). No network.

The library call is never made: in-process tests pass a fake library module to `demo_data.run_download`, and the
worker-process tests start the REAL worker (`query_worker.main`) with a fake `integrate` module in `sys.modules` and
small "expected" sizes (patched in the server and in the worker alike).
"""

import os
import sys
import time
from collections.abc import Callable, Iterator
from pathlib import Path
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from integrate_ui.adapter import demo_data, query_job
from integrate_ui.adapter.demo_data import (
    HDF5_SIGNATURE,
    TEMP_FOLDER,
    DemoFile,
    DownloadFailed,
    DownloadFolderRefused,
    resolve_target,
)
from integrate_ui.project.paths import InvalidProjectPath

MakeClient = Callable[..., TestClient]
MakeApp = Callable[..., FastAPI]
SMALL = (
    DemoFile("DATA", demo_data.DAUGAARD_DATA, 64),
    DemoFile("PRIOR", demo_data.DAUGAARD_PRIOR, 128),
    DemoFile("POST", demo_data.DAUGAARD_POST, 96),
)
SIZES = {f.name: f.bytes for f in SMALL}
NAMES = [f.name for f in SMALL]


def hdf5_bytes(n: int) -> bytes:
    return HDF5_SIGNATURE + b"\0" * (n - len(HDF5_SIGNATURE))


@pytest.fixture
def small(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setitem(demo_data.DEMO_CASES, "DAUGAARD", SMALL)


@pytest.fixture
def no_leak(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[list[Any]]:
    """Every error body and every header is free of the test folder (only a 200 body may carry the absolute folder
    the client sent, checked per test)."""
    seen: list[Any] = []
    real = TestClient.request

    def recording(self: TestClient, *args: object, **kwargs: object) -> Any:
        response = real(self, *args, **kwargs)  # type: ignore[arg-type]
        seen.append(response)
        return response

    monkeypatch.setattr(TestClient, "request", recording)
    yield seen
    for response in seen:
        headers = "\n".join(f"{k}: {v}" for k, v in response.headers.items())
        assert str(tmp_path) not in headers
        assert "Traceback" not in response.text
        if response.status_code != 200:
            assert str(tmp_path) not in response.text, response.text


# -- the folder ----------------------------------------------------------------------------------------------


def test_project_folder_is_project_relative(tmp_path: Path):
    target = resolve_target("DAUGAARD", tmp_path, absolute_allowed=False)
    assert (target.path, target.shown, target.in_project) == (
        tmp_path / "DAUGAARD",
        "DAUGAARD",
        True,
    )
    assert resolve_target("./a/b/", tmp_path, False).shown == "a/b"
    assert resolve_target("", tmp_path, False).path == tmp_path


@pytest.mark.parametrize(
    "folder",
    ["../x", "a/../b", "/abs", "~/x", "a\\b", ".integrate-ui-download", "x/.integrate-ui-staging"],
)
def test_project_folder_refuses_unsafe_text(tmp_path: Path, folder: str):
    with pytest.raises(InvalidProjectPath):
        resolve_target(folder, tmp_path, absolute_allowed=True)


@pytest.mark.posix_only
def test_project_folder_refuses_a_symlink_on_the_path(tmp_path: Path):
    root = tmp_path / "root"
    (root / "real").mkdir(parents=True)
    (root / "link").symlink_to(root / "real")  # even one that stays inside
    with pytest.raises(InvalidProjectPath):
        resolve_target("link/DAUGAARD", root, False)
    (root / "file").write_text("x")
    with pytest.raises(InvalidProjectPath):
        resolve_target("file/DAUGAARD", root, False)


def test_absolute_folder_only_without_project_and_on_loopback(tmp_path: Path):
    folder = str(tmp_path / "demo" / "DAUGAARD")
    target = resolve_target(folder, None, absolute_allowed=True)
    assert (target.shown, target.in_project) == (folder, False)
    assert target.path == (tmp_path / "demo" / "DAUGAARD").resolve()
    with pytest.raises(DownloadFolderRefused):
        resolve_target(folder, None, absolute_allowed=False)
    for bad in ("relative/x", "", str(tmp_path / "a" / ".." / "b"), "/"):
        with pytest.raises(InvalidProjectPath):
            resolve_target(bad, None, absolute_allowed=True)
    (tmp_path / "file").write_text("x")
    with pytest.raises(InvalidProjectPath):
        resolve_target(str(tmp_path / "file" / "x"), None, absolute_allowed=True)


# -- the worker logic, in process ------------------------------------------------------------------------------


class FakeLibrary:
    """`get_case_data` that writes into the working directory what `make(name)` returns (None: nothing, `''`).

    Like the library: the `filelist` entry is `<remote folder>/<name>`, the file is saved and answered under its
    basename `name`."""

    def __init__(self, make: Callable[[str], bytes | None] | None = None) -> None:
        self.make = make or (lambda name: hdf5_bytes(SIZES[name]))
        self.calls: list[tuple[str, list[str], int, str]] = []

    def get_case_data(self, case: str, filelist: list[str], showInfo: int) -> list[str]:
        self.calls.append((case, list(filelist), showInfo, os.getcwd()))
        name = filelist[0].split("/")[-1]
        content = self.make(name)
        if content is None:
            return [""]
        Path(name).write_bytes(content)
        return [name]


def download(tmp_path: Path, library: FakeLibrary, target: Path | None = None) -> list[dict]:
    work = tmp_path / "work"
    work.mkdir(exist_ok=True)
    os.chdir(work)
    labels: list[tuple[int, int, str]] = []
    rows = demo_data.run_download(
        work, target or tmp_path / "target", "DAUGAARD", library, lambda *a: labels.append(a)
    )
    assert Path.cwd() == work
    assert labels[-1][:2] == (3, 3)
    return rows


@pytest.fixture
def in_tmp(tmp_path: Path) -> Iterator[None]:
    here = Path.cwd()
    yield
    os.chdir(here)


def test_download_moves_every_file_and_removes_the_temp_folder(tmp_path: Path, small, in_tmp):
    library = FakeLibrary()
    rows = download(tmp_path, library)
    target = tmp_path / "target"
    assert rows == [
        {"role": f.role, "name": f.name, "bytes": f.bytes, "skipped": False} for f in SMALL
    ]
    assert sorted(p.name for p in target.iterdir()) == sorted(NAMES)  # no temp folder left
    assert [c[:3] for c in library.calls] == [("DAUGAARD", [f"UI/{n}"], -1) for n in NAMES]
    assert {Path(c[3]) for c in library.calls} == {(target / TEMP_FOLDER).resolve()}
    for f in SMALL:
        assert (target / f.name).stat().st_size == f.bytes


def test_present_files_are_skipped_and_a_wrong_size_one_is_replaced(tmp_path: Path, small, in_tmp):
    target = tmp_path / "target"
    target.mkdir()
    (target / NAMES[0]).write_bytes(hdf5_bytes(SIZES[NAMES[0]]))  # complete
    (target / NAMES[1]).write_bytes(b"partial")  # an old partial file: downloaded again
    library = FakeLibrary()
    rows = download(tmp_path, library)
    assert [r["skipped"] for r in rows] == [True, False, False]
    assert [c[1] for c in library.calls] == [[f"UI/{NAMES[1]}"], [f"UI/{NAMES[2]}"]]
    assert (target / NAMES[1]).stat().st_size == SIZES[NAMES[1]]


def test_a_leftover_temp_folder_is_removed_first(tmp_path: Path, small, in_tmp):
    temp = tmp_path / "target" / TEMP_FOLDER
    temp.mkdir(parents=True)
    (temp / NAMES[1]).write_bytes(
        b"left by a killed run"
    )  # the library would skip it as 'already there'
    library = FakeLibrary()
    download(tmp_path, library)
    assert len(library.calls) == 3
    assert not temp.exists()
    assert (tmp_path / "target" / NAMES[1]).read_bytes() == hdf5_bytes(SIZES[NAMES[1]])


@pytest.mark.parametrize(
    ("make", "reason"),
    [
        (lambda name: None, "could not be downloaded"),  # the library answered ''
        (lambda name: hdf5_bytes(SIZES[name] - 1), "has 127 bytes, expected 128"),  # partial
        (lambda name: b"<html>" + b" " * (SIZES[name] - 6), "is not an HDF5 file"),
    ],
)
def test_a_bad_file_is_deleted_never_moved(tmp_path: Path, small, in_tmp, make, reason):
    library = FakeLibrary(lambda name: make(name) if name == NAMES[1] else hdf5_bytes(SIZES[name]))
    with pytest.raises(DownloadFailed) as caught:
        download(tmp_path, library)
    assert reason in str(caught.value) and NAMES[1] in str(caught.value)
    assert str(tmp_path) not in str(caught.value)
    target = tmp_path / "target"
    assert sorted(p.name for p in target.iterdir()) == [
        NAMES[0]
    ]  # DATA moved before; no PRIOR, no temp
    assert len(library.calls) == 2  # stops at the failed file
    assert Path.cwd() == tmp_path / "work"


def test_a_library_exception_leaves_no_file(tmp_path: Path, small, in_tmp):
    def broken(name: str) -> bytes:
        Path(name).write_bytes(b"half")
        raise ConnectionError("no route to host")

    with pytest.raises(ConnectionError):
        download(tmp_path, FakeLibrary(broken))
    assert list((tmp_path / "target").iterdir()) == []
    assert Path.cwd() == tmp_path / "work"


def test_the_library_call_text():
    """The files come from the remote sub-folder `UI` of the case: `<share>/DAUGAARD/UI/<name>`."""
    call = demo_data.download_call("DAUGAARD", demo_data.DAUGAARD_DATA)
    assert (
        call.text()
        == 'ig.get_case_data(case="DAUGAARD", filelist=["UI/DAUGAARD_AVG.h5"], showInfo=-1)'
    )
    assert call.arguments({}) == (
        [],
        {"case": "DAUGAARD", "filelist": ["UI/DAUGAARD_AVG.h5"], "showInfo": -1},
    )
    for f in demo_data.DEMO_CASES["DAUGAARD"]:
        (entry,) = dict(demo_data.download_call("DAUGAARD", f.name).kwargs)["filelist"]
        assert entry == f"UI/{f.name}" and demo_data.local_name(entry) == f.name


def test_a_case_without_a_remote_folder_asks_for_the_plain_name(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.delitem(demo_data.DEMO_REMOTE_FOLDERS, "DAUGAARD")
    call = demo_data.download_call("DAUGAARD", demo_data.DAUGAARD_DATA)
    assert dict(call.kwargs)["filelist"] == ["DAUGAARD_AVG.h5"]


def test_the_real_sizes_and_names():
    files = demo_data.DEMO_CASES["DAUGAARD"]
    assert [f.role for f in files] == ["DATA", "PRIOR", "POST"]
    assert [f.name for f in files] == [
        demo_data.DAUGAARD_DATA,
        demo_data.DAUGAARD_PRIOR,
        demo_data.DAUGAARD_POST,
    ]
    # Content-Length on ERDA (`DAUGAARD/UI/`, the gzip-compressed files), 2026-11-29
    assert [f.bytes for f in files] == [7_880_648, 809_674_515, 31_586_579]


# -- the routes ------------------------------------------------------------------------------------------------


@pytest.fixture
def project(tmp_path: Path) -> Path:
    root = tmp_path / "project"
    root.mkdir()
    return root


def opened_client(
    make_app: MakeApp, make_client: MakeClient, root: Path | None, **kw: Any
) -> TestClient:
    client = make_client(make_app(**kw))
    if root is not None:
        assert client.post("/api/project/open", json={"path": str(root)}).status_code == 200
    return client


def body(folder: str) -> dict:
    return {"kind": "demo_download", "case": "DAUGAARD", "folder": folder}


def test_demo_info(make_app: MakeApp, make_client: MakeClient, no_leak):
    info = opened_client(make_app, make_client, None).get("/api/demo").json()
    (case,) = info["cases"]
    assert case["case"] == "DAUGAARD" and case["source"] == "ERDA (anon.erda.au.dk)"
    assert [f["role"] for f in case["files"]] == ["DATA", "PRIOR", "POST"]
    assert case["total_bytes"] == 7_880_648 + 809_674_515 + 31_586_579
    assert info["default_folder"] == str(Path.home() / "integrate_demo" / "DAUGAARD")
    assert info["project_default_folder"] == "DAUGAARD"
    assert info["download_enabled"] is True
    network = opened_client(make_app, make_client, None, browse_filesystem=False, enable_jobs=False)
    remote = network.get("/api/demo").json()
    assert remote["default_folder"] is None and remote["download_enabled"] is False
    read_only = opened_client(make_app, make_client, None, read_only=True).get("/api/demo").json()
    assert read_only["download_enabled"] is False


def test_estimate_counts_what_is_missing(make_app, make_client, project: Path, small, no_leak):
    (project / "DAUGAARD").mkdir()
    (project / "DAUGAARD" / NAMES[2]).write_bytes(hdf5_bytes(SIZES[NAMES[2]]))
    client = opened_client(make_app, make_client, project)
    estimate = client.post("/api/jobs/estimate", json=body("DAUGAARD"))
    assert estimate.status_code == 200, estimate.text
    demo = estimate.json()["demo_download"]
    assert [f["present"] for f in demo["files"]] == [False, False, True]
    assert demo["total_bytes"] == 288 and demo["download_bytes"] == 192
    assert demo["needed_disk_bytes"] == int(192 * 1.1)
    assert demo["largest_file_bytes"] == 128 and demo["memory_bytes"] == 256
    assert demo["free_disk_bytes"] > 0 and demo["refused"] is None
    assert "RAM" in demo["note"]
    assert estimate.json()["n_soundings"] == 0


def test_estimate_and_start_refuse_too_little_disk(
    make_app, make_client, project: Path, monkeypatch: pytest.MonkeyPatch, no_leak
):
    real = demo_data.shutil.disk_usage
    monkeypatch.setattr(
        demo_data.shutil, "disk_usage", lambda p: real(p)._replace(free=900_000_000)
    )
    client = opened_client(make_app, make_client, project)
    demo = client.post("/api/jobs/estimate", json=body("DAUGAARD")).json()["demo_download"]
    assert (
        demo["download_bytes"] == 849_141_742 and demo["refused"] == "disk"
    )  # 0.90 GB < 0.85 GB + 10 % (0.93 GB)
    assert demo["largest_file_bytes"] == 809_674_515
    started = client.post("/api/jobs", json=body("DAUGAARD"))
    assert (started.status_code, started.json()) == (409, {"detail": "not enough free disk space"})
    assert not (project / "DAUGAARD").exists()


@pytest.mark.parametrize(
    "folder", ["../outside", "a/../b", "/abs/olute", "DAUGAARD/.integrate-ui-download"]
)
def test_project_folder_errors(make_app, make_client, project: Path, folder: str, no_leak):
    client = opened_client(make_app, make_client, project)
    for route in ("/api/jobs/estimate", "/api/jobs"):
        answer = client.post(route, json=body(folder))
        assert (answer.status_code, answer.json()) == (400, {"detail": "invalid path"})


def test_no_project_needs_an_absolute_folder_on_loopback(
    make_app, make_client, tmp_path: Path, no_leak
):
    folder = str(tmp_path / "demo")
    client = opened_client(make_app, make_client, None)
    assert client.post("/api/jobs/estimate", json=body(folder)).status_code == 200
    relative = client.post("/api/jobs/estimate", json=body("DAUGAARD"))
    assert (relative.status_code, relative.json()) == (400, {"detail": "invalid path"})
    # a server not bound to loopback without the folder browser (jobs on only in a test)
    remote = opened_client(make_app, make_client, None, browse_filesystem=False)
    for route in ("/api/jobs/estimate", "/api/jobs"):
        refused = remote.post(route, json=body(folder))
        assert refused.status_code == 403
        assert refused.json() == {"detail": "a folder outside a project needs a local server"}
    # `--allow-network` on a non-loopback host: jobs are off altogether
    off = opened_client(make_app, make_client, None, browse_filesystem=False, enable_jobs=False)
    assert off.post("/api/jobs", json=body(folder)).status_code == 404
    assert not (tmp_path / "demo").exists()


def test_read_only_refuses_the_start(make_app, make_client, project: Path, no_leak):
    client = opened_client(make_app, make_client, project, read_only=True)
    assert client.post("/api/jobs/estimate", json=body("DAUGAARD")).status_code == 200
    started = client.post("/api/jobs", json=body("DAUGAARD"))
    assert (started.status_code, started.json()) == (
        403,
        {"detail": "saving is disabled on this server"},
    )


def test_malformed_request_is_the_constant_422(make_app, make_client, project: Path, no_leak):
    client = opened_client(make_app, make_client, project)
    for bad in (
        {"kind": "demo_download", "case": "ESBJERG", "folder": "x"},
        {"kind": "demo_download", "folder": "x"},
        {"kind": "demo_download", "case": "DAUGAARD", "folder": "x", "url": "http://elsewhere"},
    ):
        answer = client.post("/api/jobs", json=bad)
        assert (answer.status_code, answer.json()) == (422, {"detail": "invalid request"})


# -- the worker process (a fake `integrate` module, the real worker) ---------------------------------------------

WORKER = """
import os, sys, time, types
from pathlib import Path
from integrate_ui.adapter import demo_data, query_worker
from integrate_ui.adapter.demo_data import DemoFile
SIZES = {sizes!r}
demo_data.DEMO_CASES["DAUGAARD"] = tuple(DemoFile(r, n, b) for r, n, b in {files!r})
MODE = {mode!r}
def get_case_data(case, filelist, showInfo):
    entry = filelist[0]
    assert case == "DAUGAARD" and entry.startswith("UI/"), (case, entry)
    name = entry.split("/")[-1]  # the library saves under the URL's basename
    if MODE == "missing" and name.startswith("prior"):
        return [""]
    if MODE == "hang" and name.startswith("prior"):
        Path(name).write_bytes(b"half a file")
        time.sleep(60)
    Path(name).write_bytes(b"\\x89HDF\\r\\n\\x1a\\n" + b"\\0" * (SIZES[name] - 8))
    return [name]
sys.modules["integrate"] = types.SimpleNamespace(get_case_data=get_case_data)
sys.exit(query_worker.main(sys.argv[1:]))
"""


@pytest.fixture
def worker(monkeypatch: pytest.MonkeyPatch, small) -> Callable[[str], None]:
    def use(mode: str) -> None:
        script = WORKER.format(
            sizes=SIZES, files=[(f.role, f.name, f.bytes) for f in SMALL], mode=mode
        )
        monkeypatch.setattr(
            query_job, "worker_argv", lambda private: [sys.executable, "-c", script, str(private)]
        )

    return use


def wait(client: TestClient, job_id: str, until: Callable[[dict], bool] | None = None) -> dict:
    end = time.monotonic() + 60
    while time.monotonic() < end:
        status = client.get(f"/api/jobs/{job_id}").json()
        if (until or (lambda s: s["state"] in ("done", "failed", "cancelled")))(status):
            return status
        time.sleep(0.05)
    raise AssertionError("the job did not finish")


def test_a_run_in_the_project(make_app, make_client, project: Path, worker, no_leak):
    worker("ok")
    client = opened_client(make_app, make_client, project)
    started = client.post("/api/jobs", json=body("demo/DAUGAARD"))
    assert started.status_code == 200, started.text
    assert started.json()["kind"] == "demo_download"
    assert started.json()["progress"]["total"] == 3
    status = wait(client, started.json()["id"])
    assert status["state"] == "done", status
    assert status["progress"] == {
        "done": 3,
        "total": 3,
        "fraction": 1.0,
        "indeterminate": False,
        "unit": None,
        "phase": None,
        "label": None,
    }
    assert status["library_calls"] == [demo_data.download_call("DAUGAARD", n).text() for n in NAMES]
    result = status["demo_download_result"]
    assert result == {
        "case": "DAUGAARD",
        "folder": "demo/DAUGAARD",
        "files": [
            {"role": f.role, "name": f.name, "bytes": f.bytes, "skipped": False} for f in SMALL
        ],
        "post_path": f"demo/DAUGAARD/{demo_data.DAUGAARD_POST}",
    }
    assert sorted(p.name for p in (project / "demo" / "DAUGAARD").iterdir()) == sorted(NAMES)
    assert str(project) not in started.text + str(status)
    # again: every file is there, nothing is downloaded
    again = wait(client, client.post("/api/jobs", json=body("demo/DAUGAARD")).json()["id"])
    assert [f["skipped"] for f in again["demo_download_result"]["files"]] == [True, True, True]


def test_a_run_without_a_project_answers_the_folder_it_was_given(
    make_app, make_client, tmp_path: Path, worker
):
    worker("ok")
    folder = str(tmp_path / "integrate_demo" / "DAUGAARD")
    client = opened_client(make_app, make_client, None)
    status = wait(client, client.post("/api/jobs", json=body(folder)).json()["id"])
    assert status["state"] == "done", status
    result = status["demo_download_result"]
    assert result["folder"] == folder and result["post_path"] == demo_data.DAUGAARD_POST
    opened = client.post("/api/project/open", json={"path": result["folder"]})
    assert opened.status_code == 200


def test_a_file_the_library_could_not_get_fails_with_a_reason(
    make_app, make_client, project: Path, worker, no_leak
):
    worker("missing")
    client = opened_client(make_app, make_client, project)
    status = wait(client, client.post("/api/jobs", json=body("DAUGAARD")).json()["id"])
    assert status["state"] == "failed" and status["error_code"] == "library_error"
    assert status["error_detail"].startswith(f"{demo_data.DAUGAARD_PRIOR} could not be downloaded")
    assert status["demo_download_result"] is None
    assert sorted(p.name for p in (project / "DAUGAARD").iterdir()) == [NAMES[0]]


def test_cancel_leaves_no_file_in_the_folder(make_app, make_client, project: Path, worker, no_leak):
    worker("hang")
    client = opened_client(make_app, make_client, project)
    job = client.post("/api/jobs", json=body("DAUGAARD")).json()["id"]
    temp = project / "DAUGAARD" / TEMP_FOLDER

    def hanging(status: dict) -> bool:
        label = status["progress"].get("label") or ""
        return status["state"] != "running" or ("file 2" in label and (temp / NAMES[1]).exists())

    running = wait(client, job, hanging)
    assert running["state"] == "running"
    assert running["progress"]["label"] == f"Downloading {NAMES[1]} (128 B), file 2 of 3"
    assert running["progress"]["done"] == 1
    busy = client.post("/api/jobs", json=body("DAUGAARD"))
    assert (busy.status_code, busy.json()) == (
        409,
        {"detail": "a download into this folder is running"},
    )
    cancelled = client.delete(f"/api/jobs/{job}", headers={"content-type": "application/json"})
    assert cancelled.json()["state"] == "cancelled"
    end = time.monotonic() + 30
    while temp.exists() and time.monotonic() < end:
        time.sleep(0.05)
    assert sorted(p.name for p in (project / "DAUGAARD").iterdir()) == [NAMES[0]]
