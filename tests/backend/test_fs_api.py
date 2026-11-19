"""`GET /api/fs/dirs`: the folder browser. The one route allowed to return an absolute path (the browsed directory).

Module recorder: every response that is not a success of this route must be free of the tmp directory, its parents'
names and any traceback.
"""

import os
import socket
import sys
from collections.abc import Callable, Iterator
from pathlib import Path

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from integrate_ui.cli import browse_filesystem_enabled

MakeClient = Callable[..., TestClient]
MakeApp = Callable[..., FastAPI]
URL = "/api/fs/dirs"
POSIX = sys.platform != "win32"


@pytest.fixture(autouse=True)
def no_path_in_any_error(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    seen: list[httpx.Response] = []
    real_request = TestClient.request

    def recording(self: TestClient, *args: object, **kwargs: object) -> httpx.Response:
        response = real_request(self, *args, **kwargs)  # type: ignore[arg-type]
        seen.append(response)
        return response

    monkeypatch.setattr(TestClient, "request", recording)
    yield
    needles = {str(tmp_path), tmp_path.name, tmp_path.parent.name, "Traceback"}
    for response in seen:
        if response.status_code == 200 and response.url.path == URL:
            continue  # the success bodies of this route carry the browsed path on purpose
        text = response.content.decode("utf-8", "replace")
        headers = "\n".join(f"{k}: {v}" for k, v in response.headers.items())
        for needle in needles:
            assert needle not in text, f"error body leaks {needle!r}"
            assert needle not in headers, f"error headers leak {needle!r}"


@pytest.fixture
def client(make_app: MakeApp, make_client: MakeClient) -> TestClient:
    return make_client(make_app())


def names(response: httpx.Response) -> list[str]:
    assert response.status_code == 200, response.text
    return [entry["name"] for entry in response.json()["entries"]]


def test_lists_only_directories_sorted_without_hidden(client: TestClient, tmp_path: Path):
    for name in ("beta", "Alpha", "gamma", ".hidden"):
        (tmp_path / name).mkdir()
    (tmp_path / "file.txt").write_text("x")

    response = client.get(URL, params={"path": str(tmp_path)})

    assert names(response) == ["Alpha", "beta", "gamma"]
    body = response.json()
    assert body["path"] == os.path.realpath(tmp_path)
    assert body["parent"] == os.path.dirname(os.path.realpath(tmp_path))
    assert body["truncated"] is False
    assert all(set(entry) == {"name"} for entry in body["entries"])


def test_hidden_toggle(client: TestClient, tmp_path: Path):
    (tmp_path / ".hidden").mkdir()
    (tmp_path / "shown").mkdir()

    assert names(client.get(URL, params={"path": str(tmp_path), "hidden": "true"})) == [
        ".hidden",
        "shown",
    ]
    assert names(client.get(URL, params={"path": str(tmp_path), "hidden": "false"})) == ["shown"]


@pytest.mark.skipif(not POSIX, reason="symlinks need privileges on Windows")
def test_symlinked_dir_is_listed_and_a_loop_does_not_hang(client: TestClient, tmp_path: Path):
    (tmp_path / "real").mkdir()
    (tmp_path / "link").symlink_to(tmp_path / "real")
    (tmp_path / "loop").symlink_to(tmp_path / "loop")
    (tmp_path / "broken").symlink_to(tmp_path / "missing")

    assert names(client.get(URL, params={"path": str(tmp_path)})) == ["link", "real"]
    assert client.get(URL, params={"path": str(tmp_path / "loop")}).status_code == 400
    # a symlink to a directory resolves to the real one
    assert client.get(URL, params={"path": str(tmp_path / "link")}).json()[
        "path"
    ] == os.path.realpath(tmp_path / "real")


def test_dotdot_is_normalised(client: TestClient, tmp_path: Path):
    (tmp_path / "a" / "b").mkdir(parents=True)

    response = client.get(URL, params={"path": f"{tmp_path}{os.sep}a{os.sep}b{os.sep}..{os.sep}."})

    assert response.json()["path"] == os.path.realpath(tmp_path / "a")
    assert names(response) == ["b"]


@pytest.mark.skipif(not POSIX or os.geteuid() == 0, reason="needs POSIX permissions and not root")
def test_unreadable_directory_is_403(client: TestClient, tmp_path: Path):
    locked = tmp_path / "locked"
    locked.mkdir()
    locked.chmod(0)
    try:
        response = client.get(URL, params={"path": str(locked)})
    finally:
        locked.chmod(0o700)

    assert response.status_code == 403
    assert response.json() == {"detail": "permission denied"}


@pytest.mark.parametrize(
    "path",
    ["relative/dir", ".", "..", "a\0b", "/" + "x" * 5000, "~"],
)
def test_malformed_paths_are_400(client: TestClient, path: str):
    response = client.get(URL, params={"path": path})

    assert response.status_code == 400
    assert response.json() == {"detail": "invalid path"}


def test_a_file_is_400_and_a_missing_directory_404(client: TestClient, tmp_path: Path):
    (tmp_path / "f.txt").write_text("x")

    file_response = client.get(URL, params={"path": str(tmp_path / "f.txt")})
    missing = client.get(URL, params={"path": str(tmp_path / "nope")})

    assert (file_response.status_code, file_response.json()) == (400, {"detail": "invalid path"})
    assert (missing.status_code, missing.json()) == (404, {"detail": "not found"})


@pytest.mark.skipif(sys.platform != "linux", reason="needs a file system that stores raw bytes")
def test_non_utf8_name_is_skipped(client: TestClient, tmp_path: Path):
    try:
        os.mkdir(os.fsencode(tmp_path) + b"/bad\xff")
    except OSError:
        pytest.skip("file system refuses non-UTF-8 names")
    (tmp_path / "good").mkdir()

    assert names(client.get(URL, params={"path": str(tmp_path)})) == ["good"]


def test_more_than_2000_is_truncated(client: TestClient, tmp_path: Path):
    for i in range(2500):
        (tmp_path / f"d{i:04d}").mkdir()

    body = client.get(URL, params={"path": str(tmp_path)}).json()

    assert len(body["entries"]) == 2000
    assert body["truncated"] is True
    listed = [e["name"] for e in body["entries"]]
    assert listed == sorted(listed)


def test_exactly_2000_is_not_truncated(client: TestClient, tmp_path: Path):
    for i in range(2000):
        (tmp_path / f"d{i:04d}").mkdir()

    body = client.get(URL, params={"path": str(tmp_path)}).json()

    assert len(body["entries"]) == 2000
    assert body["truncated"] is False


def test_root_has_no_parent_and_places_are_present(client: TestClient):
    root = os.path.abspath(os.sep)

    body = client.get(URL, params={"path": root}).json()

    assert body["path"] == os.path.realpath(root)
    assert body["parent"] is None
    places = {place["name"]: place["path"] for place in body["places"]}
    assert places["Home"] == str(Path.home())
    assert root in places.values() or sys.platform == "win32"


@pytest.mark.parametrize("params", [{}, {"path": ""}])
def test_empty_path_is_home(
    client: TestClient, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, params: dict[str, str]
):
    home = tmp_path / "home"
    (home / "docs").mkdir(parents=True)
    monkeypatch.setattr(Path, "home", classmethod(lambda cls: home))

    response = client.get(URL, params=params)

    assert response.json()["path"] == os.path.realpath(home)
    assert names(response) == ["docs"]
    assert response.json()["places"][0] == {"name": "Home", "path": str(home)}


def test_malformed_query_is_a_constant_422(client: TestClient, tmp_path: Path):
    response = client.get(URL, params={"path": str(tmp_path), "hidden": "perhaps"})

    assert response.status_code == 422
    assert response.json() == {"detail": "invalid request"}


@pytest.mark.parametrize("method", ["POST", "PUT", "DELETE", "PATCH"])
def test_only_get(client: TestClient, method: str):
    response = client.request(method, URL, json={})

    assert response.status_code == 405


def test_unexpected_error_is_a_constant_500(
    make_app: MakeApp, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    def boom(path: str, hidden: bool) -> object:
        raise OSError(5, f"disk on fire at {tmp_path}")

    monkeypatch.setattr("integrate_ui.api.fs.list_directories", boom)
    client = TestClient(make_app(), base_url="http://localhost", raise_server_exceptions=False)

    response = client.get(URL, params={"path": str(tmp_path)})

    assert response.status_code == 500
    assert response.json() == {"detail": "internal error"}


def test_disabled_answers_a_constant_404(
    make_app: MakeApp, make_client: MakeClient, tmp_path: Path
):
    client = make_client(make_app(browse_filesystem=False))

    for params in ({"path": str(tmp_path)}, {}, {"hidden": "perhaps"}, {"path": "relative"}):
        response = client.get(URL, params=params)
        assert (response.status_code, response.json()) == (404, {"detail": "not found"})


def test_the_contract_keeps_the_route_even_when_disabled(make_app: MakeApp):
    assert "/api/fs/dirs" in make_app(browse_filesystem=False).openapi()["paths"]


@pytest.mark.parametrize(
    ("host", "allow_network", "enabled"),
    [
        ("127.0.0.1", False, True),
        ("localhost", False, True),
        ("::1", False, True),
        ("127.0.0.1", True, True),  # loopback with the flag keeps it
        ("0.0.0.0", True, False),
        ("", True, False),
        ("192.168.1.5", True, False),
        ("myhost.lan", True, False),
    ],
)
def test_the_cli_decides_by_host_and_flag(host: str, allow_network: bool, enabled: bool):
    assert browse_filesystem_enabled(host, allow_network) is enabled


def test_cli_passes_the_decision_to_the_app(monkeypatch: pytest.MonkeyPatch):
    from integrate_ui import cli

    seen: list[object] = []

    def fake_create_app(**kwargs: object) -> None:
        seen.append(kwargs["browse_filesystem"])
        raise SystemExit(0)  # stop before serving

    monkeypatch.setattr(cli, "create_app", fake_create_app)

    def bound(
        host: str, port: int
    ) -> socket.socket:  # Windows refuses getsockname on an unbound socket
        sock = socket.socket()
        sock.bind(("127.0.0.1", 0))
        return sock

    monkeypatch.setattr(cli, "_bind", bound)
    for argv in (
        ["serve", "--host", "0.0.0.0", "--allow-network"],
        ["serve", "--host", "127.0.0.1", "--allow-network"],
        ["serve"],
    ):
        with pytest.raises(SystemExit):
            cli.main(argv)

    assert seen == [False, True, True]


def test_security_headers_and_host_check_apply(
    client: TestClient, make_app: MakeApp, tmp_path: Path
):
    response = client.get(URL, params={"path": str(tmp_path)})

    assert response.headers["x-content-type-options"] == "nosniff"
    assert "content-security-policy" in response.headers
    evil = TestClient(make_app(), base_url="http://evil.example")
    assert evil.get(URL, params={"path": str(tmp_path)}).status_code == 400


def test_the_route_never_imports_the_library(
    client: TestClient, tmp_path: Path, count_library_imports: Callable[[], int]
):
    client.get(URL, params={"path": str(tmp_path)})

    assert count_library_imports() == 0
