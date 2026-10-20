"""HTTP tests for `GET /api/project/h5` (plan "HDF5 inspector, slice 1", Review Focus 1, 2, 5; ADR-0009 checklist).

The whole module records every response: none may contain the tmp directory, its parents' names, the distinctive
external-link secret or any text a (monkeypatched) library printed. The process stdout must stay clean.
"""

import json
import os
import sys
from collections.abc import Callable, Iterator
from datetime import UTC, datetime
from pathlib import Path

import h5_fixtures as fx
import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from integrate_ui.adapter.h5 import MAX_DATASETS, LibraryUnavailable
from integrate_ui.api.app import create_app

MakeClient = Callable[..., TestClient]
MakeApp = Callable[..., FastAPI]

LIBRARY_TEXT = "LIBRARY-CHATTER-9f3a"
EXAMPLE_PRIOR = (
    Path(__file__).resolve().parents[3] / "integrate_module/examples/DAUGAARD_CMP_PRIOR_N1000.h5"
)
SECURITY_HEADER_NAMES = (
    "content-security-policy",
    "x-content-type-options",
    "referrer-policy",
    "x-frame-options",
)
URL = "/api/project/h5"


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
    root = tmp_path / "proj"
    root.mkdir()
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
    fx.make_data(root / "data.h5")
    fx.make_prior(root / "prior.h5")
    fx.make_post(root / "post.h5")
    fx.make_unknown(root / "unknown.h5")
    fx.make_empty(root / "empty.h5")
    (root / "notes.txt").write_text("hello")
    (root / "trunc.h5").write_bytes(fx.SIGNATURE + b"\x00" * 20)
    outside = tmp_path / "outside"
    outside.mkdir()
    fx.make_external_link(root / "ext.h5", outside / "other.h5")
    (root / "link.h5").symlink_to(root / "data.h5")
    (root / "sub").mkdir()
    fx.make_unknown(root / "sub" / "nested.h5")
    return root


@pytest.fixture
def client(make_app: MakeApp, make_client: MakeClient) -> TestClient:
    return make_client(make_app())


@pytest.fixture
def opened(client: TestClient, folder: Path) -> TestClient:
    assert client.post("/api/project/open", json={"path": str(folder)}).status_code == 200
    return client


def inspect(client: TestClient, path: str) -> httpx.Response:
    return client.get(URL, params={"path": path})


# -- success -------------------------------------------------------------------------------------------


def test_data_file(opened: TestClient):
    response = inspect(opened, "data.h5")
    assert response.status_code == 200
    body = response.json()
    assert body["file_name"] == "data.h5"
    assert body["file_type"] == "DATA"
    assert body["root_attributes"] == {"title": "demo"}
    by_name = {d["name"]: d for d in body["datasets"]}
    assert by_name["D1/d_obs"]["shape"] == [5, 3] and by_name["D1/d_obs"]["dtype"] == "float64"
    assert body["prior_models"] is None and body["truncated"] is False
    assert body["source"]["file_type"] == "integrate.integrate_io.hdf5_info"
    for name in SECURITY_HEADER_NAMES:
        assert name in response.headers


def test_prior_file_has_models(opened: TestClient):
    body = inspect(opened, "prior.h5").json()
    assert body["file_type"] == "PRIOR"
    assert [m["index"] for m in body["prior_models"]] == [1, 2]
    assert body["prior_models"][1]["class_names"] == ["Sand", "Clay"]


def test_post_unknown_empty_and_nested(opened: TestClient):
    assert inspect(opened, "post.h5").json()["file_type"] == "POST"
    assert inspect(opened, "unknown.h5").json()["file_type"] == "UNKNOWN"
    empty = inspect(opened, "empty.h5").json()
    assert empty["file_type"] == "UNKNOWN" and empty["datasets"] == []
    nested = inspect(opened, "sub/nested.h5")
    assert nested.status_code == 200 and nested.json()["file_name"] == "nested.h5"


def test_many_datasets_are_truncated(opened: TestClient, folder: Path):
    fx.make_many(folder / "many.h5", MAX_DATASETS + 1000)
    body = inspect(opened, "many.h5").json()
    assert body["truncated"] is True and len(body["datasets"]) == MAX_DATASETS


# -- errors (Review Focus 1) ----------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("path", "status", "detail"),
    [
        ("notes.txt", 415, "not an HDF5 file"),
        ("trunc.h5", 409, "unreadable HDF5 file"),
        ("ext.h5", 409, "unreadable HDF5 file"),
        ("link.h5", 400, "invalid path"),
        ("sub", 400, "invalid path"),
        ("sub/", 400, "invalid path"),
        ("data.h5/inner", 400, "invalid path"),
        ("", 400, "invalid path"),
        (".", 400, "invalid path"),
        ("missing.h5", 404, "not found"),
        ("sub/missing.h5", 404, "not found"),
        ("../x.h5", 400, "invalid path"),
        ("sub/../../x.h5", 400, "invalid path"),
        ("/etc/hostname", 400, "invalid path"),
        ("sub\\nested.h5", 400, "invalid path"),
        ("a\x00b.h5", 400, "invalid path"),
        ("C:\\x.h5", 400, "invalid path"),
        ("~/x.h5", 400, "invalid path"),
        ("x" * 5000, 400, "invalid path"),
    ],
)
def test_error_table(opened: TestClient, path: str, status: int, detail: str):
    response = inspect(opened, path)
    assert response.status_code == status
    assert response.json() == {"detail": detail}
    for name in SECURITY_HEADER_NAMES:
        assert name in response.headers


@pytest.mark.parametrize("raw", ["%2e%2e%2fx.h5", "..%2Fx.h5", "%00", "%5Cx.h5", "%ff"])
def test_encoded_bad_paths_are_400_or_404(opened: TestClient, raw: str):
    response = opened.get(f"{URL}?path={raw}")
    assert response.status_code in (400, 404)
    assert set(response.json()) == {"detail"}


def test_a_missing_path_parameter_is_the_constant_422(opened: TestClient):
    response = opened.get(URL)
    assert response.status_code == 422
    assert response.json() == {"detail": "invalid request"}


def test_no_project_is_404(client: TestClient):
    response = inspect(client, "data.h5")
    assert response.status_code == 404
    assert response.json() == {"detail": "no project is open"}


def test_closed_project_is_404(opened: TestClient):
    assert opened.post("/api/project/close", json={}).status_code == 200
    assert inspect(opened, "data.h5").json() == {"detail": "no project is open"}


def test_a_symlinked_directory_is_refused(opened: TestClient, folder: Path, tmp_path: Path):
    (folder / "dirlink").symlink_to(folder / "sub")
    assert inspect(opened, "dirlink/nested.h5").status_code == 400


def test_a_fifo_is_refused_without_hanging(opened: TestClient, folder: Path):
    os.mkfifo(folder / "pipe.h5")
    assert inspect(opened, "pipe.h5").status_code == 400


def test_permission_denied_is_403(opened: TestClient, folder: Path):
    if os.geteuid() == 0:
        pytest.skip("root ignores permissions")
    target = folder / "secret.h5"
    fx.make_data(target)
    target.chmod(0)
    try:
        response = inspect(opened, "secret.h5")
    finally:
        target.chmod(0o600)
    assert response.status_code == 403
    assert response.json() == {"detail": "permission denied"}


# -- library trouble ----------------------------------------------------------------------------------


@pytest.mark.usefixtures("library_import_fails")
def test_library_unavailable_is_503(opened: TestClient):
    response = inspect(opened, "data.h5")
    assert response.status_code == 503
    assert response.json() == {"detail": "library unavailable"}


def test_library_unavailable_exception_is_503(opened: TestClient, monkeypatch: pytest.MonkeyPatch):
    def unavailable(*args: object) -> None:
        raise LibraryUnavailable("jax missing /some/path")

    monkeypatch.setattr("integrate_ui.api.project.inspect_h5", unavailable)
    response = inspect(opened, "data.h5")
    assert response.status_code == 503
    assert response.json() == {"detail": "library unavailable"}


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
        response = inspect(opened, "data.h5")
    assert response.status_code == 409
    assert response.json() == {"detail": "unreadable HDF5 file"}

    quiet = opened.get(URL, params={"path": "ext.h5"})
    assert quiet.json() == {"detail": "unreadable HDF5 file"}
    captured = capfd.readouterr()
    assert captured.out == ""
    assert LIBRARY_TEXT in caplog.text  # the detail goes to the log only
    assert LIBRARY_TEXT not in captured.err  # not even stderr: the adapter captured it


def test_an_unexpected_error_is_a_constant_500(
    opened: TestClient,
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    caplog: pytest.LogCaptureFixture,
):
    def boom(*args: object) -> None:
        raise RuntimeError(f"boom {tmp_path}")

    monkeypatch.setattr("integrate_ui.api.project.inspect_h5", boom)
    with caplog.at_level("ERROR", logger="integrate_ui.api"):
        response = inspect(opened, "data.h5")
    assert response.status_code == 500
    assert response.json() == {"detail": "internal error"}
    assert any("boom" in str(record.exc_info) for record in caplog.records)


# -- token, host, headers -----------------------------------------------------------------------------


@pytest.mark.parametrize("verb", ["GET", "HEAD", "OPTIONS", "POST", "PUT", "DELETE"])
def test_the_token_is_required(make_app: MakeApp, make_client: MakeClient, verb: str):
    anonymous = make_client(make_app(), authorised=False)
    response = anonymous.request(verb, f"{URL}?path=data.h5")
    assert response.status_code == 401
    assert response.headers["www-authenticate"] == "Bearer"
    for name in SECURITY_HEADER_NAMES:
        assert name in response.headers


def test_a_wrong_token_is_401(make_app: MakeApp, make_client: MakeClient):
    client = make_client(make_app())
    response = client.get(URL, params={"path": "x"}, headers={"authorization": "Bearer nope" * 3})
    assert response.status_code == 401


def test_the_host_check_comes_first(make_app: MakeApp, make_client: MakeClient):
    for client in (make_client(make_app()), make_client(make_app(), authorised=False)):
        response = client.get(URL, params={"path": "x"}, headers={"host": "evil.example"})
        assert response.status_code == 400


# -- the contract --------------------------------------------------------------------------------------


def test_openapi_documents_the_route():
    schema = create_app(token="test-token-0123456789abcdef").openapi()
    operation = schema["paths"][URL]["get"]
    assert {"BearerAuth": []} in operation["security"]
    assert operation["tags"] == ["project"]
    parameter = next(p for p in operation["parameters"] if p["name"] == "path")
    assert parameter["required"] is True
    for code in ("400", "401", "403", "404", "409", "415", "422", "500", "503"):
        assert code in operation["responses"], code
        if code != "401":
            ref = operation["responses"][code]["content"]["application/json"]["schema"]["$ref"]
            assert ref.endswith("/ErrorDetail")
    ok = operation["responses"]["200"]["content"]["application/json"]["schema"]["$ref"]
    assert ok.endswith("/H5Inspection")
    components = schema["components"]["schemas"]
    for name in ("H5Inspection", "H5Dataset", "PriorModel"):
        assert name in components
    text = json.dumps(schema)
    assert "/home/" not in text


# -- the real library -----------------------------------------------------------------------------------


@pytest.mark.skipif(not EXAMPLE_PRIOR.is_file(), reason="sibling integrate_module checkout absent")
def test_real_example_prior(opened: TestClient, folder: Path):
    (folder / "example.h5").write_bytes(EXAMPLE_PRIOR.read_bytes())  # the copy lives in tmp_path
    response = inspect(opened, "example.h5")
    assert response.status_code == 200
    body = response.json()
    assert body["file_type"] == "PRIOR" and body["prior_models"]
    assert body["file_name"] == "example.h5"
    assert str(EXAMPLE_PRIOR.parent) not in response.text
