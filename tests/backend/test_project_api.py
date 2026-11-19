"""HTTP tests for the project routes: open a folder, summary, close (ADR-0009 checklist); the scan is in test_scan.py.

For the whole module an autouse fixture records every response made through `TestClient` and fails the test if
any body or header contains the test's temporary directory (or the names of its parents): the server must never
return an absolute path, whatever the request was.
"""

import json
import os
import sys
from collections.abc import Callable, Iterator
from datetime import UTC, datetime
from pathlib import Path

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from integrate_ui.api.app import create_app
from integrate_ui.project.service import ProjectService

MakeClient = Callable[..., TestClient]
MakeApp = Callable[..., FastAPI]

ROUTES = [
    ("POST", "/api/project/open"),
    ("GET", "/api/project"),
    ("GET", "/api/project/h5-files"),
    ("POST", "/api/project/close"),
]


@pytest.fixture(autouse=True)
def no_path_in_any_response(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    """Record every response of the test; afterwards none may mention the tmp dir or its parents' names."""
    seen: list[httpx.Response] = []
    real_request = TestClient.request

    def recording(self: TestClient, *args: object, **kwargs: object) -> httpx.Response:
        response = real_request(self, *args, **kwargs)  # type: ignore[arg-type]
        seen.append(response)
        return response

    monkeypatch.setattr(TestClient, "request", recording)
    yield
    needles = {str(tmp_path), tmp_path.name, tmp_path.parent.name, tmp_path.parent.parent.name}
    needles.discard("")
    for response in seen:
        text = response.content.decode("utf-8", "replace")
        headers = "\n".join(f"{k}: {v}" for k, v in response.headers.items())
        for needle in needles:
            assert needle not in text, f"response body leaks {needle!r}"
            assert needle not in headers, f"response headers leak {needle!r}"


@pytest.fixture
def client(make_app: MakeApp, make_client: MakeClient) -> TestClient:
    return make_client(make_app())


@pytest.fixture
def folder(tmp_path: Path) -> Path:
    """A project-to-be: no manifest yet."""
    path = tmp_path / "proj"
    path.mkdir()
    return path


def write_manifest(folder: Path, files: dict[str, str] | None = None) -> None:
    (folder / "integrate_project.json").write_text(
        json.dumps(
            {
                "schema_version": 1,
                "name": "demo",
                "created": datetime.now(UTC).isoformat(timespec="seconds"),
                "app_version": "0",
                "files": files or {},
            }
        )
    )


@pytest.fixture
def project(folder: Path) -> Path:
    """A folder with a manifest, a few files, a subdirectory and a symlink out of the project."""
    write_manifest(folder, {"data.h5": "data", "sub/post.hdf5": "posterior", "a.txt": "other"})
    (folder / "a.txt").write_text("hello")
    (folder / "data.h5").write_bytes(b"")
    (folder / "UP.HDF5").write_bytes(b"")
    (folder / ".hidden").write_text("x")
    (folder / "sub").mkdir()
    (folder / "sub" / "post.hdf5").write_bytes(b"")
    (folder / "sub" / "inner.txt").write_text("i")
    (folder / "out_file").symlink_to("/etc/hostname")
    (folder / "out_dir").symlink_to("/etc")
    return folder


@pytest.fixture
def opened(client: TestClient, project: Path) -> TestClient:
    response = client.post("/api/project/open", json={"path": str(project)})
    assert response.status_code == 200
    return client


def open_body(path: object, **extra: object) -> dict[str, object]:
    return {"path": path, **extra}


# -- host, content type ----------------------------------------------------------------------------


@pytest.mark.parametrize(("method", "path"), ROUTES)
def test_a_foreign_host_is_400(client: TestClient, method: str, path: str):
    response = client.request(method, path, headers={"host": "evil.example"})
    assert response.status_code == 400


@pytest.mark.parametrize("path", ["/api/project/open", "/api/project/close"])
def test_posts_need_json(client: TestClient, path: str):
    assert client.post(path).status_code == 415
    assert (
        client.post(path, content="{}", headers={"content-type": "text/plain"}).status_code == 415
    )
    assert (
        client.post(
            path,
            content="path=1",
            headers={"content-type": "application/x-www-form-urlencoded"},
        ).status_code
        == 415
    )


# -- open ----------------------------------------------------------------------------------------------


def test_open_a_plain_folder_writes_nothing_and_reports_the_summary(
    client: TestClient, folder: Path
):
    (folder / "a.h5").write_bytes(b"")
    response = client.post("/api/project/open", json=open_body(str(folder)))
    assert response.status_code == 200
    assert response.json() == {
        "name": "proj",
        "folder_name": "proj",
        "has_manifest": False,
        "can_save": True,
    }
    assert [p.name for p in folder.iterdir()] == ["a.h5"]


def test_open_a_folder_with_a_manifest(client: TestClient, project: Path):
    before = (project / "integrate_project.json").read_bytes()
    response = client.post("/api/project/open", json=open_body(str(project)))
    assert response.status_code == 200
    assert response.json() == {
        "name": "demo",
        "folder_name": "proj",
        "has_manifest": True,
        "can_save": True,
    }
    assert (project / "integrate_project.json").read_bytes() == before


@pytest.mark.parametrize("extra", [{"create": True}, {"name": "Mine"}])
def test_create_and_name_are_no_longer_accepted(client: TestClient, folder: Path, extra: dict):
    response = client.post("/api/project/open", json=open_body(str(folder), **extra))
    assert response.status_code == 422
    assert not (folder / "integrate_project.json").exists()


def test_open_a_missing_folder_is_404(client: TestClient, tmp_path: Path):
    response = client.post("/api/project/open", json=open_body(str(tmp_path / "nope")))
    assert response.status_code == 404
    assert response.json() == {"detail": "not found"}


def test_open_a_file_is_400(client: TestClient, tmp_path: Path):
    a_file = tmp_path / "f.txt"
    a_file.write_text("x")
    response = client.post("/api/project/open", json=open_body(str(a_file)))
    assert response.status_code == 400
    assert response.json() == {"detail": "invalid path"}


# `C:\x` is a relative name on POSIX (refused) and an absolute path on Windows (then simply not found)
BAD_PATHS = ["rel/dir", ".", "~", "~/x", "", "a\x00b", "x" * 5000] + (
    [] if sys.platform == "win32" else ["C:\\x"]
)


@pytest.mark.parametrize("path", BAD_PATHS)
def test_open_bad_paths_are_400(client: TestClient, path: str):
    response = client.post("/api/project/open", json=open_body(path))
    assert response.status_code == 400
    assert response.json() == {"detail": "invalid path"}


@pytest.mark.skipif(
    os.name != "posix" or os.geteuid() == 0, reason="needs POSIX permissions, not root"
)
def test_open_without_permission_is_403(client: TestClient, folder: Path):
    folder.chmod(0o000)
    try:
        response = client.post("/api/project/open", json=open_body(str(folder)))
    finally:
        folder.chmod(0o755)
    assert response.status_code == 403
    assert response.json() == {"detail": "permission denied"}


def test_open_twice_replaces_the_open_project(client: TestClient, project: Path, tmp_path: Path):
    other = tmp_path / "other"
    other.mkdir()
    assert client.post("/api/project/open", json=open_body(str(project))).json()["name"] == "demo"
    assert client.post("/api/project/open", json=open_body(str(other))).status_code == 200
    summary = client.get("/api/project").json()
    assert summary["folder_name"] == "other"
    assert client.get("/api/project/h5-files").json()["files"] == []


def test_a_failed_open_keeps_the_open_project(
    client: TestClient, opened: TestClient, tmp_path: Path
):
    response = opened.post("/api/project/open", json=open_body(str(tmp_path / "nope")))
    assert response.status_code == 404
    assert opened.get("/api/project").json()["name"] == "demo"


def test_open_through_a_symlink_names_the_real_directory(
    client: TestClient, project: Path, tmp_path: Path
):
    link = tmp_path / "linked"
    link.symlink_to(project, target_is_directory=True)
    response = client.post("/api/project/open", json=open_body(str(link)))
    assert response.status_code == 200
    assert response.json()["folder_name"] == "proj"


# -- an unusable manifest never blocks opening --------------------------------------------------------


@pytest.mark.parametrize(
    "text",
    ["not json", "[]", "{}", '{"name": 5}', json.dumps({"schema_version": 1, "extra": 1})],
)
def test_a_bad_manifest_opens_without_one(client: TestClient, folder: Path, text: str):
    (folder / "integrate_project.json").write_text(text)
    response = client.post("/api/project/open", json=open_body(str(folder)))
    assert response.status_code == 200
    assert response.json() == {
        "name": "proj",
        "folder_name": "proj",
        "has_manifest": False,
        "can_save": True,
    }
    assert (folder / "integrate_project.json").read_text() == text


def test_a_newer_manifest_opens_without_one(client: TestClient, folder: Path):
    write_manifest(folder)
    data = json.loads((folder / "integrate_project.json").read_text())
    data["schema_version"] = 2
    (folder / "integrate_project.json").write_text(json.dumps(data))
    response = client.post("/api/project/open", json=open_body(str(folder)))
    assert response.status_code == 200
    assert response.json()["has_manifest"] is False


def test_a_symlinked_or_directory_manifest_opens_without_one(
    client: TestClient, folder: Path, tmp_path: Path
):
    write_manifest(tmp_path)
    (folder / "integrate_project.json").symlink_to(tmp_path / "integrate_project.json")
    assert (
        client.post("/api/project/open", json=open_body(str(folder))).json()["has_manifest"]
        is False
    )
    other = tmp_path / "other"
    (other / "integrate_project.json").mkdir(parents=True)
    assert (
        client.post("/api/project/open", json=open_body(str(other))).json()["has_manifest"] is False
    )


# -- 422: constant, never an echo ----------------------------------------------------------------------


@pytest.mark.parametrize(
    "body",
    [
        {},
        {"path": 5},
        {"path": None},
        {"path": "/secret/dir/x", "create": "yes"},
        {"path": "/secret/dir/x", "unknown": 1},
        [],
        "just text",
    ],
)
def test_malformed_open_bodies_are_422_without_an_echo(client: TestClient, body: object):
    response = client.post("/api/project/open", json=body)
    assert response.status_code == 422
    assert response.json() == {"detail": "invalid request"}


def test_invalid_json_is_422_without_an_echo(client: TestClient):
    response = client.post(
        "/api/project/open",
        content='{"path": "/secret/dir/x",',
        headers={"content-type": "application/json"},
    )
    assert response.status_code == 422
    assert response.json() == {"detail": "invalid request"}
    assert "secret" not in response.text


def test_the_submitted_path_is_not_echoed_on_a_422(client: TestClient, tmp_path: Path):
    submitted = str(tmp_path / "private-name")
    response = client.post("/api/project/open", json={"path": submitted, "create": "maybe"})
    assert response.status_code == 422
    assert "private-name" not in response.text


# -- GET /api/project and close ------------------------------------------------------------------------


def test_summary_before_open_is_404(client: TestClient):
    response = client.get("/api/project")
    assert response.status_code == 404
    assert response.json() == {"detail": "no project is open"}


def test_summary_after_open(opened: TestClient):
    response = opened.get("/api/project")
    assert response.status_code == 200
    assert response.json()["name"] == "demo"
    assert response.json()["folder_name"] == "proj"


def test_close_is_idempotent(opened: TestClient):
    assert opened.post("/api/project/close", json={}).json() == {"closed": True}
    assert opened.post("/api/project/close", json={}).json() == {"closed": True}
    assert opened.get("/api/project").status_code == 404
    assert opened.get("/api/project/h5-files").status_code == 404


def test_close_without_any_project(client: TestClient):
    response = client.post("/api/project/close", json={})
    assert response.status_code == 200
    assert response.json() == {"closed": True}


def test_close_with_an_empty_body_is_accepted(opened: TestClient):
    response = opened.post(
        "/api/project/close", content="", headers={"content-type": "application/json"}
    )
    assert response.status_code == 200
    assert response.json() == {"closed": True}


# -- errors that are not the client's fault -------------------------------------------------------------


def test_an_unexpected_error_is_a_constant_500_and_is_logged(
    make_app: MakeApp,
    make_client: MakeClient,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
):
    app = make_app()

    def boom(*args: object, **kwargs: object) -> None:
        raise RuntimeError(f"boom {tmp_path}")

    monkeypatch.setattr(ProjectService, "open", boom)
    monkeypatch.setattr(ProjectService, "summary", boom)
    monkeypatch.setattr(ProjectService, "root", boom)
    client = make_client(app)
    with caplog.at_level("ERROR", logger="integrate_ui.api"):
        responses = [
            client.post("/api/project/open", json=open_body(str(tmp_path))),
            client.get("/api/project"),
            client.get("/api/project/h5-files"),
        ]
    for response in responses:
        assert response.status_code == 500
        assert response.json() == {"detail": "internal error"}
        assert str(tmp_path) not in response.text
        assert str(tmp_path) not in str(dict(response.headers))
    assert any("boom" in record.getMessage() or record.exc_info for record in caplog.records)


def test_an_unexpected_error_during_close_is_a_constant_500(
    make_app: MakeApp, make_client: MakeClient, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    def boom(*args: object, **kwargs: object) -> None:
        raise RuntimeError(f"boom {tmp_path}")

    monkeypatch.setattr(ProjectService, "close", boom)
    response = make_client(make_app()).post("/api/project/close", json={})
    assert response.status_code == 500
    assert response.json() == {"detail": "internal error"}


# -- state -------------------------------------------------------------------------------------------


def test_two_apps_do_not_share_the_open_project(
    make_app: MakeApp, make_client: MakeClient, project: Path
):
    first_app, second_app = make_app(), make_app()
    assert first_app.state.project is not second_app.state.project
    first, second = make_client(first_app), make_client(second_app)
    assert first.post("/api/project/open", json=open_body(str(project))).status_code == 200
    assert first.get("/api/project").status_code == 200
    assert second.get("/api/project").status_code == 404
    assert second.get("/api/project/h5-files").status_code == 404


def test_the_service_is_per_app_and_starts_closed(make_app: MakeApp):
    app = make_app()
    assert isinstance(app.state.project, ProjectService)
    assert app.state.project.current() is None


# -- the contract --------------------------------------------------------------------------------------


def test_openapi_documents_the_routes_models_and_errors():
    schema = create_app().openapi()
    paths = schema["paths"]
    assert set(paths["/api/project/open"]) == {"post"}
    assert set(paths["/api/project"]) == {"get"}
    assert "/api/project/files" not in paths
    assert set(paths["/api/project/h5-files"]) == {"get"}
    assert set(paths["/api/project/close"]) == {"post"}
    expected = {
        ("/api/project/open", "post"): {"200", "400", "403", "404", "422", "500"},
        ("/api/project", "get"): {"200", "404", "500"},
        ("/api/project/h5-files", "get"): {"200", "404", "500", "503"},
        ("/api/project/close", "post"): {"200", "422", "500"},
    }
    for (path, method), codes in expected.items():
        operation = paths[path][method]
        assert codes <= set(operation["responses"]), (path, method)
        assert "security" not in operation
        assert operation["tags"] == ["project"]
        for code in codes - {"200"}:
            ref = operation["responses"][code]["content"]["application/json"]["schema"]["$ref"]
            assert ref.endswith("/ErrorDetail")
    components = schema["components"]["schemas"]
    for name in (
        "ProjectSummary",
        "H5FileList",
        "H5File",
        "OpenProjectRequest",
        "CloseResponse",
        "ErrorDetail",
    ):
        assert name in components
    assert set(components["ErrorDetail"]["properties"]) == {"detail"}
    assert "securitySchemes" not in schema["components"]
    assert "401" not in json.dumps(schema)
    assert set(components["ProjectSummary"]["properties"]) == {
        "name",
        "folder_name",
        "has_manifest",
        "can_save",
    }
    assert set(components["OpenProjectRequest"]["properties"]) == {"path"}
    text = json.dumps(schema)
    assert str(Path.home()) not in text
    assert "/home/" not in text
