"""HTTP tests for the project routes: open a project folder, summary, list files, close (ADR-0009 checklist).

For the whole module an autouse fixture records every response made through `TestClient` and fails the test if
any body or header contains the test's temporary directory (or the names of its parents): the server must never
return an absolute path, whatever the request was.
"""

import json
import os
from collections.abc import Callable, Iterator
from datetime import UTC, datetime
from pathlib import Path

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from integrate_ui.api.app import create_app
from integrate_ui.project.service import MAX_ENTRIES, ProjectService

MakeClient = Callable[..., TestClient]
MakeApp = Callable[..., FastAPI]

ROUTES = [
    ("POST", "/api/project/open"),
    ("GET", "/api/project"),
    ("GET", "/api/project/files"),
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


# -- token, host, content type ----------------------------------------------------------------------------


@pytest.mark.parametrize(("method", "path"), ROUTES)
@pytest.mark.parametrize("verb", ["GET", "POST", "HEAD", "OPTIONS", "PUT", "PATCH", "DELETE"])
def test_every_method_needs_the_token(
    make_app: MakeApp, make_client: MakeClient, method: str, path: str, verb: str
):
    anonymous = make_client(make_app(), authorised=False)
    response = anonymous.request(verb, path)
    assert response.status_code == 401
    assert response.headers["www-authenticate"] == "Bearer"
    if verb != "HEAD":
        assert response.json() == {"detail": "missing or invalid token"}


@pytest.mark.parametrize(("method", "path"), ROUTES)
def test_a_wrong_token_is_401(make_app: MakeApp, make_client: MakeClient, method: str, path: str):
    client = make_client(make_app())
    response = client.request(
        method, path, headers={"authorization": "Bearer wrong-token-0123456789"}
    )
    assert response.status_code == 401


@pytest.mark.parametrize(("method", "path"), ROUTES)
def test_host_check_comes_first(make_app: MakeApp, make_client: MakeClient, method: str, path: str):
    for client in (make_client(make_app()), make_client(make_app(), authorised=False)):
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


def test_open_create_writes_a_manifest_and_reports_the_summary(client: TestClient, folder: Path):
    response = client.post("/api/project/open", json=open_body(str(folder), create=True))
    assert response.status_code == 200
    body = response.json()
    assert body["name"] == "proj"
    assert body["folder_name"] == "proj"
    assert body["schema_version"] == 1
    assert body["file_count"] == 0
    assert set(body) == {"name", "folder_name", "schema_version", "created", "file_count"}
    assert (folder / "integrate_project.json").is_file()


def test_open_create_with_a_name(client: TestClient, folder: Path):
    response = client.post(
        "/api/project/open", json=open_body(str(folder), create=True, name="Mine")
    )
    assert response.status_code == 200
    assert response.json()["name"] == "Mine"
    assert response.json()["folder_name"] == "proj"


def test_open_existing_project(client: TestClient, project: Path):
    response = client.post("/api/project/open", json=open_body(str(project)))
    assert response.status_code == 200
    assert response.json()["name"] == "demo"
    assert response.json()["file_count"] == 3


def test_open_existing_project_with_create_does_not_overwrite(client: TestClient, project: Path):
    before = (project / "integrate_project.json").read_bytes()
    response = client.post("/api/project/open", json=open_body(str(project), create=True, name="X"))
    assert response.status_code == 200
    assert response.json()["name"] == "demo"
    assert (project / "integrate_project.json").read_bytes() == before


def test_open_a_folder_without_manifest_is_409(client: TestClient, folder: Path):
    response = client.post("/api/project/open", json=open_body(str(folder)))
    assert response.status_code == 409
    assert response.json() == {"detail": "not an integrate-ui project"}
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


@pytest.mark.parametrize("path", ["rel/dir", ".", "~", "~/x", "", "C:\\x", "a\x00b", "x" * 5000])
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
        response = client.post("/api/project/open", json=open_body(str(folder), create=True))
    finally:
        folder.chmod(0o755)
    assert response.status_code == 403
    assert response.json() == {"detail": "permission denied"}


def test_open_twice_replaces_the_open_project(client: TestClient, project: Path, tmp_path: Path):
    other = tmp_path / "other"
    other.mkdir()
    assert client.post("/api/project/open", json=open_body(str(project))).json()["name"] == "demo"
    assert (
        client.post("/api/project/open", json=open_body(str(other), create=True)).status_code == 200
    )
    summary = client.get("/api/project").json()
    assert summary["folder_name"] == "other"
    names = [e["name"] for e in client.get("/api/project/files").json()["entries"]]
    assert names == ["integrate_project.json"]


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


# -- manifest problems --------------------------------------------------------------------------------


@pytest.mark.parametrize(
    "text",
    ["not json", "[]", "{}", '{"name": 5}', json.dumps({"schema_version": 1, "extra": 1})],
)
def test_a_bad_manifest_is_409(client: TestClient, folder: Path, text: str):
    (folder / "integrate_project.json").write_text(text)
    response = client.post("/api/project/open", json=open_body(str(folder)))
    assert response.status_code == 409
    assert response.json() == {"detail": "invalid project manifest"}


def test_a_newer_manifest_is_409(client: TestClient, folder: Path):
    write_manifest(folder)
    data = json.loads((folder / "integrate_project.json").read_text())
    data["schema_version"] = 2
    (folder / "integrate_project.json").write_text(json.dumps(data))
    response = client.post("/api/project/open", json=open_body(str(folder)))
    assert response.status_code == 409
    assert response.json() == {"detail": "project manifest is newer than this app"}


def test_a_symlinked_manifest_is_409(client: TestClient, folder: Path, tmp_path: Path):
    write_manifest(tmp_path)
    (folder / "integrate_project.json").symlink_to(tmp_path / "integrate_project.json")
    response = client.post("/api/project/open", json=open_body(str(folder)))
    assert response.status_code == 409
    assert response.json() == {"detail": "invalid project manifest"}


def test_a_directory_named_like_the_manifest_is_409(client: TestClient, folder: Path):
    (folder / "integrate_project.json").mkdir()
    response = client.post("/api/project/open", json=open_body(str(folder), create=True))
    assert response.status_code == 409
    assert response.json() == {"detail": "invalid project manifest"}


# -- 422: constant, never an echo ----------------------------------------------------------------------


@pytest.mark.parametrize(
    "body",
    [
        {},
        {"path": 5},
        {"path": None},
        {"path": "/secret/dir/x", "create": "yes"},
        {"path": "/secret/dir/x", "name": ["a"]},
        {"path": "/secret/dir/x", "name": "bad\x00name"},
        {"path": "/secret/dir/x", "name": ""},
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
    assert opened.get("/api/project/files").status_code == 404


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


# -- files --------------------------------------------------------------------------------------------


def test_files_before_open_is_404(client: TestClient):
    response = client.get("/api/project/files")
    assert response.status_code == 404
    assert response.json() == {"detail": "no project is open"}


def test_files_lists_the_root_with_roles_and_h5_flags(opened: TestClient):
    body = opened.get("/api/project/files").json()
    assert body["truncated"] is False
    entries = {e["name"]: e for e in body["entries"]}
    assert [e["name"] for e in body["entries"]] == sorted(entries)
    assert set(entries) == {
        ".hidden",
        "UP.HDF5",
        "a.txt",
        "data.h5",
        "integrate_project.json",
        "out_dir",
        "out_file",
        "sub",
    }
    assert entries["data.h5"] == {
        "name": "data.h5",
        "kind": "file",
        "size": 0,
        "modified": entries["data.h5"]["modified"],
        "role": "data",
        "is_h5": True,
    }
    assert entries["data.h5"]["modified"].endswith("+00:00")
    assert entries["UP.HDF5"]["is_h5"] is True
    assert entries["UP.HDF5"]["role"] is None
    assert entries["a.txt"]["role"] == "other"
    assert entries["a.txt"]["size"] == 5
    assert entries["a.txt"]["is_h5"] is False
    assert entries["sub"]["kind"] == "dir"
    assert entries["sub"]["size"] is None
    assert entries["sub"]["role"] is None
    assert entries["integrate_project.json"]["kind"] == "file"
    assert entries[".hidden"]["kind"] == "file"
    for link in ("out_file", "out_dir"):
        assert entries[link]["kind"] == "other"
        assert entries[link]["size"] is None
        assert entries[link]["role"] is None
        assert entries[link]["is_h5"] is False


@pytest.mark.parametrize("dir_value", ["", ".", "./"])
def test_files_root_variants(opened: TestClient, dir_value: str):
    response = opened.get("/api/project/files", params={"dir": dir_value})
    assert response.status_code == 200
    assert "data.h5" in [e["name"] for e in response.json()["entries"]]


def test_files_in_a_subdirectory_uses_project_relative_roles(opened: TestClient):
    response = opened.get("/api/project/files", params={"dir": "sub"})
    assert response.status_code == 200
    entries = {e["name"]: e for e in response.json()["entries"]}
    assert set(entries) == {"inner.txt", "post.hdf5"}
    assert entries["post.hdf5"]["role"] == "posterior"
    assert entries["post.hdf5"]["is_h5"] is True
    assert entries["inner.txt"]["role"] is None
    assert opened.get("/api/project/files", params={"dir": "sub/"}).status_code == 200


@pytest.mark.parametrize(
    "dir_value",
    [
        "..",
        "sub/../..",
        "../x",
        "/",
        "/etc",
        "a//b",
        "sub//",
        "sub\\inner",
        "C:\\x",
        "C:x",
        "~",
        "~/x",
        "CON",
        "sub/nul.txt",
        "...",
        "a.txt",  # a file used as a directory
        "sub/inner.txt",
        "out_dir",  # a symlink to a directory outside the project
        "out_file",  # a symlink to a file outside the project
        "x" * 300,
    ],
)
def test_files_bad_dirs_are_400(opened: TestClient, dir_value: str):
    response = opened.get("/api/project/files", params={"dir": dir_value})
    assert response.status_code == 400, dir_value
    assert response.json() == {"detail": "invalid path"}


@pytest.mark.parametrize("raw", ["%00", "a%00b", "%2e%2e", "%2e%2e%2fx", "%5c", "sub%5c..", "%0a"])
def test_files_encoded_bad_dirs_are_400(opened: TestClient, raw: str):
    response = opened.get(f"/api/project/files?dir={raw}")
    assert response.status_code == 400
    assert response.json() == {"detail": "invalid path"}


def test_files_missing_directory_is_404(opened: TestClient):
    response = opened.get("/api/project/files", params={"dir": "nope"})
    assert response.status_code == 404
    assert response.json() == {"detail": "not found"}


def test_files_of_an_unreadable_directory_is_403(opened: TestClient, project: Path):
    if os.geteuid() == 0:
        pytest.skip("root ignores permissions")
    (project / "locked").mkdir()
    (project / "locked").chmod(0o000)
    try:
        response = opened.get("/api/project/files", params={"dir": "locked"})
    finally:
        (project / "locked").chmod(0o755)
    assert response.status_code == 403
    assert response.json() == {"detail": "permission denied"}


def test_files_truncates_a_huge_directory(opened: TestClient, project: Path):
    big = project / "big"
    big.mkdir()
    for index in range(MAX_ENTRIES + 1):
        (big / f"f{index:05d}.txt").touch()
    body = opened.get("/api/project/files", params={"dir": "big"}).json()
    assert body["truncated"] is True
    assert len(body["entries"]) == MAX_ENTRIES
    names = [e["name"] for e in body["entries"]]
    assert names == sorted(names)


def test_files_exactly_at_the_cap_is_not_truncated(opened: TestClient, project: Path):
    exact = project / "exact"
    exact.mkdir()
    for index in range(MAX_ENTRIES):
        (exact / f"f{index:05d}").touch()
    body = opened.get("/api/project/files", params={"dir": "exact"}).json()
    assert body["truncated"] is False
    assert len(body["entries"]) == MAX_ENTRIES


def test_files_with_odd_names_never_500(opened: TestClient, project: Path):
    odd = project / "odd"
    odd.mkdir()
    (odd / "tab\there").write_text("x")
    (odd / "new\nline").write_text("x")
    (odd / "é ü.h5").write_text("x")
    (odd / ("l" * 200)).write_text("x")
    with open(os.path.join(os.fsencode(odd), b"bad-\xff-byte"), "wb") as handle:
        handle.write(b"x")
    response = opened.get("/api/project/files", params={"dir": "odd"})
    assert response.status_code == 200
    names = [e["name"] for e in response.json()["entries"]]
    assert len(names) == 5
    assert all("\n" not in n and "\t" not in n and "\xff" not in n for n in names)
    assert "é ü.h5" in names


def test_files_with_a_symlink_loop_is_400(opened: TestClient, project: Path):
    (project / "loop").symlink_to("loop")
    assert opened.get("/api/project/files", params={"dir": "loop"}).status_code == 400
    # and the listing of the parent still works and shows it as `other`
    entries = {e["name"]: e for e in opened.get("/api/project/files").json()["entries"]}
    assert entries["loop"]["kind"] == "other"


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
    monkeypatch.setattr(ProjectService, "list_dir", boom)
    client = make_client(app)
    with caplog.at_level("ERROR", logger="integrate_ui.api"):
        responses = [
            client.post("/api/project/open", json=open_body(str(tmp_path))),
            client.get("/api/project"),
            client.get("/api/project/files"),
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
    assert second.get("/api/project/files").status_code == 404


def test_the_service_is_per_app_and_starts_closed(make_app: MakeApp):
    app = make_app()
    assert isinstance(app.state.project, ProjectService)
    assert app.state.project.current() is None


# -- the contract --------------------------------------------------------------------------------------


def test_openapi_documents_the_routes_models_and_errors():
    schema = create_app(token="test-token-0123456789abcdef").openapi()
    paths = schema["paths"]
    assert set(paths["/api/project/open"]) == {"post"}
    assert set(paths["/api/project"]) == {"get"}
    assert set(paths["/api/project/files"]) == {"get"}
    assert set(paths["/api/project/close"]) == {"post"}
    expected = {
        ("/api/project/open", "post"): {"200", "400", "401", "403", "404", "409", "422", "500"},
        ("/api/project", "get"): {"200", "401", "404", "500"},
        ("/api/project/files", "get"): {"200", "400", "401", "403", "404", "422", "500"},
        ("/api/project/close", "post"): {"200", "401", "422", "500"},
    }
    for (path, method), codes in expected.items():
        operation = paths[path][method]
        assert codes <= set(operation["responses"]), (path, method)
        assert {"BearerAuth": []} in operation["security"]
        assert operation["tags"] == ["project"]
        for code in codes - {"200", "401"}:
            ref = operation["responses"][code]["content"]["application/json"]["schema"]["$ref"]
            assert ref.endswith("/ErrorDetail")
    components = schema["components"]["schemas"]
    for name in (
        "ProjectSummary",
        "DirListing",
        "DirEntry",
        "OpenProjectRequest",
        "CloseResponse",
        "ErrorDetail",
    ):
        assert name in components
    assert set(components["ErrorDetail"]["properties"]) == {"detail"}
    text = json.dumps(schema)
    assert str(Path.home()) not in text
    assert "/home/" not in text
