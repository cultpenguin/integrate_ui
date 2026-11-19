"""`GET /api/project/h5-files`: the automatic scan of the open folder for HDF5 files, and `scan_h5_files` itself.

Module recorder: every response made through `TestClient` must be free of the tmp directory, its parents' names, the
distinctive outside secret and any text a (monkeypatched) library printed.
"""

import os
import sys
from collections.abc import Callable, Iterator
from pathlib import Path

import h5_fixtures as fx
import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from integrate_ui.adapter.h5 import LibraryUnavailable, NotHdf5, UnreadableHdf5
from integrate_ui.project import scan as scan_module
from integrate_ui.project.paths import ProjectRoot
from integrate_ui.project.scan import MAX_DEPTH, scan_h5_files

MakeClient = Callable[..., TestClient]
MakeApp = Callable[..., FastAPI]

URL = "/api/project/h5-files"
LIBRARY_TEXT = "LIBRARY-CHATTER-7c1e"
EXAMPLE_PRIOR = (
    Path(__file__).resolve().parents[3] / "integrate_module/examples/DAUGAARD_CMP_PRIOR_N1000.h5"
)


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
        tmp_path.parent.parent.name,
        fx.OUTSIDE_SECRET,
        LIBRARY_TEXT,
        "Traceback",
    }
    needles.discard("")
    for response in seen:
        text = response.content.decode("utf-8", "replace")
        headers = "\n".join(f"{k}: {v}" for k, v in response.headers.items())
        for needle in needles:
            assert needle not in text, f"response body leaks {needle!r}"
            assert needle not in headers, f"response headers leak {needle!r}"


@pytest.fixture
def folder(tmp_path: Path) -> Path:
    """No manifest, on purpose: the scan never needs one."""
    root = tmp_path / "proj"
    root.mkdir()
    fx.make_data(root / "data.h5")
    fx.make_prior(root / "prior.h5")
    fx.make_post(root / "post.H5")
    fx.make_unknown(root / "unknown.hdf5")
    (root / "notes.txt").write_text("hello")
    (root / "fake.txt.h5").write_text("this is text, not HDF5")
    (root / "trunc.h5").write_bytes(fx.SIGNATURE + b"\x00" * 20)
    outside = tmp_path / "outside"
    outside.mkdir()
    fx.make_external_link(root / "ext.h5", outside / "other.h5")
    (root / "sub" / "deeper").mkdir(parents=True)
    fx.make_prior(root / "sub" / "p2.hdf5")
    fx.make_data(root / "sub" / "deeper" / "d2.h5")
    fx.make_data(outside / "outside.h5")
    (root / "link.h5").symlink_to(root / "data.h5")
    (root / "linked_dir").symlink_to(outside, target_is_directory=True)
    (root / ".hidden").mkdir()
    fx.make_data(root / ".hidden" / "h.h5")
    fx.make_data(root / ".dot.h5")
    return root


@pytest.fixture
def client(make_app: MakeApp, make_client: MakeClient) -> TestClient:
    return make_client(make_app())


@pytest.fixture
def opened(client: TestClient, folder: Path) -> TestClient:
    assert client.post("/api/project/open", json={"path": str(folder)}).status_code == 200
    return client


def scan(client: TestClient) -> dict:
    response = client.get(URL)
    assert response.status_code == 200
    return response.json()


# -- what is listed ------------------------------------------------------------------------------------


def test_only_hdf5_named_regular_files_are_listed_and_classified(opened: TestClient):
    body = scan(opened)
    by_path = {f["path"]: f for f in body["files"]}
    assert set(by_path) == {
        "data.h5",
        "prior.h5",
        "post.H5",
        "unknown.hdf5",
        "fake.txt.h5",
        "trunc.h5",
        "ext.h5",
        "sub/p2.hdf5",
        "sub/deeper/d2.h5",
    }
    assert {p: f["file_type"] for p, f in by_path.items()} == {
        "data.h5": "DATA",
        "prior.h5": "PRIOR",
        "post.H5": "POST",
        "unknown.hdf5": "UNKNOWN",
        "fake.txt.h5": "UNKNOWN",
        "trunc.h5": "UNKNOWN",
        "ext.h5": "UNKNOWN",
        "sub/p2.hdf5": "PRIOR",
        "sub/deeper/d2.h5": "DATA",
    }
    assert {p: f["error"] for p, f in by_path.items() if f["error"]} == {
        "fake.txt.h5": "not an HDF5 file",
        "trunc.h5": "unreadable HDF5 file",
        "ext.h5": "unreadable HDF5 file",
    }
    assert body["truncated"] is False
    assert (
        body["scanned_dirs"] == 3
    )  # the root, sub and sub/deeper; not .hidden, not the symlinked one
    sample = by_path["sub/p2.hdf5"]
    assert set(sample) == {"path", "name", "size", "modified", "file_type", "error"}
    assert sample["name"] == "p2.hdf5" and sample["size"] > 0
    assert sample["modified"].endswith("+00:00")


def test_the_list_is_sorted_by_type_then_path(opened: TestClient):
    files = scan(opened)["files"]
    order = {"PRIOR": 0, "DATA": 1, "POST": 2, "FORWARD": 3, "UNKNOWN": 4}
    keys = [(order[f["file_type"]], f["path"]) for f in files]
    assert keys == sorted(keys)
    assert [f["path"] for f in files][:2] == ["prior.h5", "sub/p2.hdf5"]


def test_symlinks_and_hidden_entries_are_not_listed_or_followed(opened: TestClient):
    paths = {f["path"] for f in scan(opened)["files"]}
    assert "link.h5" not in paths and ".dot.h5" not in paths
    assert not any(p.startswith((".hidden", "linked_dir")) for p in paths)
    assert "outside.h5" not in " ".join(paths)


def test_a_folder_without_a_manifest_is_scanned_and_nothing_is_written(
    opened: TestClient, folder: Path
):
    before = sorted(p.name for p in folder.iterdir())
    scan(opened)
    assert sorted(p.name for p in folder.iterdir()) == before
    assert "integrate_project.json" not in before


def test_an_empty_folder_gives_an_empty_list(client: TestClient, tmp_path: Path):
    empty = tmp_path / "empty"
    empty.mkdir()
    client.post("/api/project/open", json={"path": str(empty)})
    assert scan(client) == {"files": [], "truncated": False, "scanned_dirs": 1}


@pytest.mark.posix_only
def test_hostile_names_never_break_the_scan(opened: TestClient, folder: Path):
    fx.make_data(folder / "é ü.h5")
    fx.make_data(
        folder / "new\nline.h5"
    )  # control character: the path rules refuse it, it is skipped
    fx.make_data(folder / "tab\there.h5")
    fx.make_data(folder / "nul.h5")  # a reserved device name on Windows: refused on every platform
    with open(os.path.join(os.fsencode(folder), b"bad-\xff-byte.h5"), "wb") as handle:
        handle.write(fx.SIGNATURE)
    fx.make_data(folder / ("l" * 200 + ".h5"))
    paths = [f["path"] for f in scan(opened)["files"]]
    assert "é ü.h5" in paths and ("l" * 200 + ".h5") in paths
    assert not [p for p in paths if "\n" in p or "\t" in p or "\xff" in p or "�" in p]
    assert "nul.h5" not in paths


def test_a_file_that_is_removed_after_the_walk_is_skipped(folder: Path):
    def classify(path: os.PathLike[str]) -> str:
        if Path(path).name == "data.h5":
            raise FileNotFoundError("not found")
        return "DATA"

    names = [f.path for f in scan_h5_files(ProjectRoot(folder), classify).files]
    assert "data.h5" not in names and "prior.h5" in names


# -- the limits ----------------------------------------------------------------------------------------


def _classify_any(path: os.PathLike[str]) -> str:
    return "DATA"


def test_depth_is_capped(tmp_path: Path):
    root = tmp_path / "deep"
    current = root
    for level in range(MAX_DEPTH + 3):
        current = current / f"d{level}"
        current.mkdir(parents=True)
        (current / f"f{level}.h5").write_bytes(b"x")
    result = scan_h5_files(ProjectRoot(root), _classify_any)
    levels = sorted(f.path.count("/") for f in result.files)
    assert levels == list(
        range(1, MAX_DEPTH + 1)
    )  # the directory 8 levels below the root is the last read
    assert result.truncated is False
    assert result.scanned_dirs == MAX_DEPTH + 1  # the root and 8 levels


def test_the_file_count_is_capped(folder: Path, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setattr(scan_module, "MAX_FILES", 3)
    result = scan_h5_files(ProjectRoot(folder), _classify_any)
    assert len(result.files) == 3
    assert result.truncated is True


def test_exactly_the_file_cap_is_not_truncated(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    for index in range(3):
        (tmp_path / f"f{index}.h5").write_bytes(b"x")
    monkeypatch.setattr(scan_module, "MAX_FILES", 3)
    result = scan_h5_files(ProjectRoot(tmp_path), _classify_any)
    assert len(result.files) == 3
    assert result.truncated is False


def test_the_directory_entry_cap_stops_the_walk(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    for index in range(10):
        (tmp_path / f"n{index}.txt").touch()
    monkeypatch.setattr(scan_module, "MAX_DIR_ENTRIES", 5)
    result = scan_h5_files(ProjectRoot(tmp_path), _classify_any)
    assert result.truncated is True


def test_the_time_budget_stops_classification(folder: Path):
    ticks = iter(
        range(0, 1000, 4)
    )  # every clock read advances 4 s: the 10 s budget lasts a few reads

    result = scan_h5_files(ProjectRoot(folder), _classify_any, clock=lambda: float(next(ticks)))

    assert result.truncated is True
    assert len(result.files) < 9


def test_the_clock_starts_after_the_preparation(folder: Path):
    now = [0.0]

    def prepare() -> None:
        now[0] += 1000.0  # loading the library may take long; it is not part of the budget

    result = scan_h5_files(
        ProjectRoot(folder), _classify_any, prepare=prepare, clock=lambda: now[0]
    )
    assert result.truncated is False and len(result.files) == 9


# -- errors --------------------------------------------------------------------------------------------


def test_no_project_is_404(client: TestClient):
    response = client.get(URL)
    assert response.status_code == 404
    assert response.json() == {"detail": "no project is open"}


def test_the_old_listing_route_is_gone(opened: TestClient):
    assert opened.get("/api/project/files").status_code == 404


@pytest.mark.usefixtures("library_import_fails")
def test_library_unavailable_is_503(opened: TestClient):
    response = opened.get(URL)
    assert response.status_code == 503
    assert response.json() == {"detail": "library unavailable"}


def test_library_unavailable_while_classifying_is_503(
    opened: TestClient, monkeypatch: pytest.MonkeyPatch
):
    def unavailable(*args: object) -> None:
        raise LibraryUnavailable("jax missing /some/path")

    monkeypatch.setattr("integrate_ui.api.project.classify_h5", unavailable)
    assert opened.get(URL).json() == {"detail": "library unavailable"}


def test_an_unexpected_error_is_a_constant_500(
    opened: TestClient,
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    caplog: pytest.LogCaptureFixture,
):
    def boom(*args: object) -> None:
        raise RuntimeError(f"boom {tmp_path}")

    monkeypatch.setattr("integrate_ui.api.project.classify_h5", boom)
    with caplog.at_level("ERROR", logger="integrate_ui.api"):
        response = opened.get(URL)
    assert response.status_code == 500
    assert response.json() == {"detail": "internal error"}
    assert any("boom" in str(record.exc_info) for record in caplog.records)


def test_library_text_never_reaches_a_client_or_stdout(
    opened: TestClient,
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    capfd: pytest.CaptureFixture[str],
    caplog: pytest.LogCaptureFixture,
):
    import integrate.integrate_io as io_module

    def chatty(path: str, *args: object, **kwargs: object) -> None:
        print(f"{LIBRARY_TEXT} {path}")
        print(f"{LIBRARY_TEXT} {tmp_path}", file=sys.stderr)
        raise ValueError(f"{LIBRARY_TEXT} {path}")

    monkeypatch.setattr(io_module, "hdf5_info", chatty)
    with caplog.at_level("WARNING", logger="integrate_ui.adapter"):
        body = scan(opened)
    readable = [f for f in body["files"] if f["error"] != "not an HDF5 file"]
    assert readable and {f["file_type"] for f in readable} == {"UNKNOWN"}
    assert {f["error"] for f in readable} == {"unreadable HDF5 file"}
    captured = capfd.readouterr()
    assert captured.out == ""
    assert LIBRARY_TEXT in caplog.text  # the detail goes to the log only
    assert LIBRARY_TEXT not in captured.err


def test_classification_uses_the_same_guards_as_the_inspector(folder: Path):
    from integrate_ui.adapter.h5 import classify_h5

    assert classify_h5(folder / "prior.h5") == "PRIOR"
    with pytest.raises(NotHdf5):
        classify_h5(folder / "fake.txt.h5")
    with pytest.raises(NotHdf5):
        classify_h5(folder / "link.h5")  # a final symlink is refused without being read
    with pytest.raises(UnreadableHdf5):
        classify_h5(folder / "ext.h5")  # an external link: the library never sees it


def test_a_scan_reads_no_dataset_contents(opened: TestClient, monkeypatch: pytest.MonkeyPatch):
    import h5py

    def refuse(*args: object, **kwargs: object) -> None:
        raise AssertionError("dataset contents must not be read")

    monkeypatch.setattr(h5py.Dataset, "__getitem__", refuse)
    monkeypatch.setattr(h5py.Dataset, "read_direct", refuse)
    assert scan(opened)["files"]


# -- the contract and the real library -------------------------------------------------------------------


def test_openapi_documents_the_route():
    from integrate_ui.api.app import create_app

    operation = create_app().openapi()["paths"][URL]["get"]
    assert operation["tags"] == ["project"] and not operation.get("parameters")
    assert operation["responses"]["200"]["content"]["application/json"]["schema"]["$ref"].endswith(
        "/H5FileList"
    )
    for code in ("404", "500", "503"):
        ref = operation["responses"][code]["content"]["application/json"]["schema"]["$ref"]
        assert ref.endswith("/ErrorDetail")


@pytest.mark.skipif(not EXAMPLE_PRIOR.is_file(), reason="sibling integrate_module checkout absent")
def test_real_example_prior_is_classified_prior(client: TestClient, tmp_path: Path):
    folder = tmp_path / "survey"
    (folder / "nested").mkdir(parents=True)
    (folder / "example.h5").write_bytes(EXAMPLE_PRIOR.read_bytes())
    (folder / "nested" / "copy.h5").write_bytes(EXAMPLE_PRIOR.read_bytes())
    assert client.post("/api/project/open", json={"path": str(folder)}).status_code == 200
    body = scan(client)
    assert [(f["path"], f["file_type"], f["error"]) for f in body["files"]] == [
        ("example.h5", "PRIOR", None),
        ("nested/copy.h5", "PRIOR", None),
    ]
    assert str(EXAMPLE_PRIOR.parent) not in str(body)
