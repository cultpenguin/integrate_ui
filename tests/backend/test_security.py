"""The local server answers only to loopback Host headers, sends no CORS headers, keeps docs under /api."""

import asyncio
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from integrate_ui.api.app import create_app
from integrate_ui.api.security import (
    LOOPBACK_HOSTS,
    allowed_hosts,
    is_loopback,
    normalize_allowed_host,
)


@pytest.fixture
def app(tmp_path: Path) -> FastAPI:
    root = tmp_path / "dist"
    (root / "assets").mkdir(parents=True)
    (root / "index.html").write_text("<html>UI-SHELL</html>")
    (root / "assets" / "x.js").write_text("console.log(1)")
    return create_app(web_dist=root)


@pytest.fixture
def client(app: FastAPI) -> TestClient:
    return TestClient(app, base_url="http://localhost")


PATHS = ["/", "/api/health", "/assets/x.js", "/explore/map"]
GOOD_HOSTS = [
    "127.0.0.1:8000",
    "127.0.0.1",
    "localhost:5173",
    "localhost",
    "[::1]:8000",
    "[::1]",
    "LOCALHOST:8000",
    "LocalHost",
]
BAD_HOSTS = [
    "evil.example",
    "evil.example:8000",
    "127.0.0.1.evil.example",
    "localhost.",
    "localhost.:8000",
    "localhost.evil.example",
    "evil.example:80@localhost",
    "user@localhost",
    "localhost,evil.example",
    "localhost:abc",
    "[0:0:0:0:0:0:0:1]:8000",  # equivalent literal, not listed: fail closed
    "127.0.0.2",
    "0.0.0.0:8000",
    "",
    "   ",
]


def test_loopback_hosts_constant():
    assert LOOPBACK_HOSTS == ("127.0.0.1", "localhost", "[::1]")


@pytest.mark.parametrize("path", PATHS)
@pytest.mark.parametrize("host", GOOD_HOSTS)
def test_loopback_hosts_are_accepted(client: TestClient, host: str, path: str):
    response = client.get(path, headers={"host": host})

    assert response.status_code == 200, (host, path)


@pytest.mark.parametrize("path", PATHS)
@pytest.mark.parametrize("host", BAD_HOSTS)
def test_other_hosts_are_rejected_with_400(client: TestClient, host: str, path: str):
    response = client.get(path, headers={"host": host})

    assert response.status_code == 400, (host, path)
    assert "UI-SHELL" not in response.text


@pytest.mark.parametrize("path", PATHS)
def test_forwarded_host_does_not_override_a_bad_host(client: TestClient, path: str):
    response = client.get(
        path,
        headers={
            "host": "evil.example",
            "x-forwarded-host": "localhost",
            "forwarded": "host=localhost",
        },
    )

    assert response.status_code == 400


def test_bad_forwarded_host_does_not_reject_a_good_host(client: TestClient):
    response = client.get("/api/health", headers={"host": "localhost", "x-forwarded-host": "evil"})

    assert response.status_code == 200


def _raw_get(app: FastAPI, headers: list[tuple[bytes, bytes]]) -> int:
    """Call the ASGI app directly, so the Host header can be missing or repeated."""
    scope = {
        "type": "http",
        "asgi": {"version": "3.0"},
        "http_version": "1.1",
        "method": "GET",
        "scheme": "http",
        "path": "/api/health",
        "raw_path": b"/api/health",
        "query_string": b"",
        "root_path": "",
        "headers": headers,
        "client": ("127.0.0.1", 1),
        "server": ("127.0.0.1", 8000),
    }
    status: list[int] = []

    async def receive() -> dict[str, object]:
        return {"type": "http.request", "body": b"", "more_body": False}

    async def send(message: dict[str, object]) -> None:
        if message["type"] == "http.response.start":
            status.append(int(message["status"]))  # type: ignore[call-overload]

    asyncio.run(app(scope, receive, send))  # type: ignore[arg-type]
    return status[0]


def test_missing_host_header_is_rejected(app: FastAPI):
    assert _raw_get(app, []) == 400


def test_repeated_host_header_is_rejected_even_if_each_is_loopback(app: FastAPI):
    assert _raw_get(app, [(b"host", b"localhost"), (b"host", b"localhost")]) == 400
    assert _raw_get(app, [(b"host", b"localhost"), (b"host", b"evil.example")]) == 400


def test_single_loopback_host_passes_the_raw_call(app: FastAPI):
    assert _raw_get(app, [(b"host", b"localhost")]) == 200


def test_rejection_body_does_not_echo_the_host(client: TestClient):
    response = client.get("/api/health", headers={"host": "evil.example"})

    assert response.text == "Invalid host header"


def test_extra_allowed_host_is_accepted_and_others_still_are_not(tmp_path: Path):
    client = TestClient(create_app(web_dist=tmp_path, allowed_hosts=allowed_hosts(["Lab.Example"])))

    assert client.get("/api/health", headers={"host": "lab.example:8000"}).status_code == 200
    assert client.get("/api/health", headers={"host": "LAB.EXAMPLE"}).status_code == 200
    assert client.get("/api/health", headers={"host": "localhost"}).status_code == 200
    assert client.get("/api/health", headers={"host": "evil.example"}).status_code == 400
    assert client.get("/api/health", headers={"host": "www.lab.example"}).status_code == 400


def test_allowed_hosts_argument_is_used_verbatim(tmp_path: Path):
    client = TestClient(create_app(web_dist=tmp_path, allowed_hosts=["only.example"]))

    assert client.get("/api/health", headers={"host": "only.example"}).status_code == 200
    assert client.get("/api/health", headers={"host": "localhost"}).status_code == 400


def test_www_variant_of_an_allowed_host_is_not_redirected(tmp_path: Path):
    client = TestClient(create_app(web_dist=tmp_path, allowed_hosts=["www.lab.example"]))

    response = client.get("/api/health", headers={"host": "lab.example"}, follow_redirects=False)

    assert response.status_code == 400


def test_wildcard_is_never_taken_from_the_allow_list_helper():
    with pytest.raises(ValueError):
        allowed_hosts(["*"])


# --- CORS ---------------------------------------------------------------------------------------


def test_no_cors_middleware_in_the_app(app: FastAPI):
    names = [m.cls.__name__ for m in app.user_middleware]

    assert "CORSMiddleware" not in names


def test_cross_origin_request_gets_no_cors_headers(client: TestClient):
    response = client.get("/api/health", headers={"origin": "http://evil.example"})

    assert not [h for h in response.headers if h.lower().startswith("access-control-")]


@pytest.mark.parametrize("path", ["/api/health", "/", "/explore/map"])
def test_preflight_gets_no_cors_headers(client: TestClient, path: str):
    response = client.options(
        path,
        headers={
            "origin": "http://evil.example",
            "access-control-request-method": "POST",
            "access-control-request-headers": "content-type",
        },
    )

    assert not [h for h in response.headers if h.lower().startswith("access-control-")]
    assert response.status_code in (400, 404, 405)


# --- API docs under /api ------------------------------------------------------------------------


def test_docs_live_under_api(client: TestClient):
    docs = client.get("/api/docs")
    redoc = client.get("/api/redoc")
    schema = client.get("/api/openapi.json")

    assert docs.status_code == 200 and "swagger" in docs.text.lower()
    assert "/api/openapi.json" in docs.text
    assert redoc.status_code == 200 and "redoc" in redoc.text.lower()
    assert schema.status_code == 200
    assert "/api/health" in schema.json()["paths"]


@pytest.mark.parametrize("path", ["/docs", "/redoc", "/openapi.json", "/docs/oauth2-redirect"])
def test_old_docs_paths_are_the_spa_now(client: TestClient, path: str):
    response = client.get(path)

    assert response.status_code == 200
    assert "UI-SHELL" in response.text
    assert "swagger" not in response.text.lower()
    assert "openapi" not in response.text.lower()


def test_docs_obey_the_host_allow_list(client: TestClient):
    for path in ("/api/docs", "/api/redoc", "/api/openapi.json"):
        assert client.get(path, headers={"host": "evil.example"}).status_code == 400, path


# --- is_loopback / normalize --------------------------------------------------------------------


@pytest.mark.parametrize(
    ("host", "expected"),
    [
        ("127.0.0.1", True),
        ("127.1.2.3", True),
        ("localhost", True),
        ("LOCALHOST", True),
        ("::1", True),
        ("[::1]", True),
        ("0.0.0.0", False),
        ("::", False),
        ("[::]", False),
        ("192.168.1.5", False),
        ("10.0.0.1", False),
        ("evil.example", False),
        ("localhost.evil.example", False),
        ("127.0.0.1.evil.example", False),
        ("localhost.", False),
        ("", False),
        ("   ", False),
    ],
)
def test_is_loopback(host: str, expected: bool):
    assert is_loopback(host) is expected


def test_allowed_hosts_defaults_to_loopback_and_appends_extras_once():
    assert allowed_hosts() == list(LOOPBACK_HOSTS)
    assert allowed_hosts(["lab.example", "LAB.example", "localhost"]) == [
        *LOOPBACK_HOSTS,
        "lab.example",
    ]


@pytest.mark.parametrize(
    ("value", "expected"),
    [
        ("lab.example", "lab.example"),
        ("Lab.Example", "lab.example"),
        ("my-host", "my-host"),
        ("192.168.1.5", "192.168.1.5"),
        ("::1", "[::1]"),
        ("[::1]", "[::1]"),
        ("fe80::1", "[fe80::1]"),
    ],
)
def test_normalize_allowed_host_accepts_bare_names_and_ips(value: str, expected: str):
    assert normalize_allowed_host(value) == expected


@pytest.mark.parametrize(
    "value",
    [
        "",
        " ",
        "http://lab.example",
        "https://lab.example",
        "lab.example:8000",
        "192.168.1.5:80",
        "[::1]:8000",
        "lab.example/path",
        "lab.example?x=1",
        "lab example",
        " lab.example",
        "lab.example\n",
        "user@lab.example",
        "*",
        "*.example",
        "lab.example.",
        "-bad.example",
        "a..b",
    ],
)
def test_normalize_allowed_host_rejects_everything_else(value: str):
    with pytest.raises(ValueError):
        normalize_allowed_host(value)
