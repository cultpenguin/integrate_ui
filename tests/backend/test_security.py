"""The local server answers only to loopback Host headers, sends no CORS headers, keeps docs under /api."""

import asyncio
from collections.abc import Callable
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from integrate_ui.api.app import create_app
from integrate_ui.api.security import (
    LOOPBACK_HOSTS,
    AllowedHostMiddleware,
    JsonOnlyMutations,
    allowed_hosts,
    is_loopback,
    normalize_allowed_host,
)
from starlette.middleware.base import BaseHTTPMiddleware
from starlette.middleware.trustedhost import TrustedHostMiddleware


@pytest.fixture
def app(tmp_path: Path, make_app: Callable[..., FastAPI]) -> FastAPI:
    root = tmp_path / "dist"
    (root / "assets").mkdir(parents=True)
    (root / "index.html").write_text("<html>UI-SHELL</html>")
    (root / "assets" / "x.js").write_text("console.log(1)")
    return make_app(web_dist=root)


@pytest.fixture
def client(app: FastAPI, make_client: Callable[..., TestClient]) -> TestClient:
    return make_client(app)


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


def _authorised(app: FastAPI, headers: list[tuple[bytes, bytes]]) -> list[tuple[bytes, bytes]]:
    return [*headers, (b"authorization", f"Bearer {app.state.token}".encode())]


def _raw_get(app: FastAPI, headers: list[tuple[bytes, bytes]]) -> int:
    """Call the ASGI app directly (with the test token), so the Host header can be missing or repeated."""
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
        "headers": _authorised(app, headers),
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


def test_extra_allowed_host_is_accepted_and_others_still_are_not(
    tmp_path: Path, make_app: Callable[..., FastAPI], make_client: Callable[..., TestClient]
):
    client = make_client(
        make_app(web_dist=tmp_path, allowed_hosts=allowed_hosts(["Lab.Example"])),
        "http://testserver",
    )

    assert client.get("/api/health", headers={"host": "lab.example:8000"}).status_code == 200
    assert client.get("/api/health", headers={"host": "LAB.EXAMPLE"}).status_code == 200
    assert client.get("/api/health", headers={"host": "localhost"}).status_code == 200
    assert client.get("/api/health", headers={"host": "evil.example"}).status_code == 400
    assert client.get("/api/health", headers={"host": "www.lab.example"}).status_code == 400


def test_allowed_hosts_argument_is_used_verbatim(
    tmp_path: Path, make_app: Callable[..., FastAPI], make_client: Callable[..., TestClient]
):
    client = make_client(
        make_app(web_dist=tmp_path, allowed_hosts=["only.example"]), "http://testserver"
    )

    assert client.get("/api/health", headers={"host": "only.example"}).status_code == 200
    assert client.get("/api/health", headers={"host": "localhost"}).status_code == 400


def test_www_variant_of_an_allowed_host_is_not_redirected(
    tmp_path: Path, make_app: Callable[..., FastAPI], make_client: Callable[..., TestClient]
):
    client = make_client(
        make_app(web_dist=tmp_path, allowed_hosts=["www.lab.example"]), "http://testserver"
    )

    response = client.get("/api/health", headers={"host": "lab.example"}, follow_redirects=False)

    assert response.status_code == 400


def test_wildcard_is_never_taken_from_the_allow_list_helper():
    with pytest.raises(ValueError):
        allowed_hosts(["*"])


def test_create_app_normalizes_programmatic_allowed_hosts(
    tmp_path: Path, make_app: Callable[..., FastAPI], make_client: Callable[..., TestClient]
):
    app = make_app(web_dist=tmp_path, allowed_hosts=["::1", "Lab.Example", "192.168.1.5"])
    client = make_client(app, "http://testserver")

    for host in ["[::1]:9", "lab.example", "LAB.EXAMPLE:80", "192.168.1.5"]:
        assert client.get("/api/health", headers={"host": host}).status_code == 200, host
    assert client.get("/api/health", headers={"host": "localhost"}).status_code == 400


@pytest.mark.parametrize(
    "bad", [["lab.example:80"], ["*"], ["*.example"], ["http://x"], ["999.1.1.1"]]
)
def test_create_app_rejects_invalid_allowed_hosts_up_front(tmp_path: Path, bad: list[str]):
    with pytest.raises(ValueError, match="allowed_hosts"):
        create_app(web_dist=tmp_path, allowed_hosts=bad)


def test_create_app_rejects_an_empty_allow_list_up_front(tmp_path: Path):
    with pytest.raises(ValueError, match="allowed_hosts"):
        create_app(web_dist=tmp_path, allowed_hosts=[])


def test_host_middleware_is_standalone_and_uses_no_private_starlette_api():
    from integrate_ui.api import security

    assert not issubclass(AllowedHostMiddleware, TrustedHostMiddleware)
    source = Path(security.__file__).read_text()
    assert "starlette._utils" not in source
    assert "trustedhost" not in source


@pytest.mark.parametrize("hosts", [[], ["*"], ["localhost", "*.example"], ["a*"]])
def test_host_middleware_refuses_an_empty_or_wildcard_list(hosts: list[str]):
    async def noop(scope: object, receive: object, send: object) -> None: ...

    with pytest.raises(ValueError):
        AllowedHostMiddleware(noop, allowed_hosts=hosts)  # type: ignore[arg-type]


def test_host_middleware_passes_lifespan_through_without_a_host():
    seen: list[str] = []

    async def inner(scope: dict[str, object], receive: object, send: object) -> None:
        seen.append(str(scope["type"]))

    middleware = AllowedHostMiddleware(inner, allowed_hosts=["localhost"])  # type: ignore[arg-type]
    asyncio.run(middleware({"type": "lifespan"}, None, None))  # type: ignore[arg-type]

    assert seen == ["lifespan"]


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
    schema = client.get("/api/openapi.json")

    assert docs.status_code == 200 and "swagger" in docs.text.lower()
    assert "/docs-assets/swagger-initializer.js" in docs.text  # the page loads the initializer
    assert client.get("/api/redoc").status_code == 404  # ReDoc was removed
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
    for path in ("/api/docs", "/api/openapi.json"):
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
        ("127.0.0.2", "127.0.0.2"),
        ("a1.example", "a1.example"),
        ("1a.2b", "1a.2b"),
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
        "999.1.1.1",  # all-numeric labels but not an IPv4 address
        "1.2.3",
        "01.2.3.4",
        "1.2.3.4.5",
        "256.256.256.256",
        "123",
        "\u212a.example",  # Kelvin sign: matches [a-z] under Unicode case folding
        "\u017f.example",  # long s
        "caf\u00e9.example",
    ],
)
def test_normalize_allowed_host_rejects_everything_else(value: str):
    with pytest.raises(ValueError):
        normalize_allowed_host(value)


# --- JSON-only mutating requests ----------------------------------------------------------------

MUTATING = ["POST", "PUT", "PATCH", "DELETE"]
DETAIL = "mutating requests must use Content-Type: application/json"
NOT_JSON = [
    "text/plain",
    "text/plain; charset=utf-8",
    "application/x-www-form-urlencoded",
    "multipart/form-data; boundary=x",
    "application/jsonx",
    "application/json-evil",
    "application/json5",
    "application/problem+json",
    "application/json/",
    "text/json",
    "application/*",
    "*/*",
    "json",
    "",
    " ",
]


@pytest.fixture
def probe_app(tmp_path: Path, make_app: Callable[..., FastAPI]) -> FastAPI:
    """A product app plus test-only routes: the product app itself gets no mutating route."""
    app = make_app(web_dist=tmp_path)

    async def ran() -> dict[str, bool]:
        return {"ran": True}

    before = len(app.router.routes)
    app.add_api_route("/api/_probe", ran, methods=["GET", "HEAD"])
    for method in MUTATING:
        app.add_api_route("/api/_probe", ran, methods=[method])
    # The UI catch-all is registered last in the product app; the probe routes must come before it.
    added = app.router.routes[before:]
    del app.router.routes[before:]
    app.router.routes[0:0] = added
    return app


@pytest.fixture
def probe(probe_app: FastAPI, make_client: Callable[..., TestClient]) -> TestClient:
    return make_client(probe_app)


def _raw(
    app: FastAPI, method: str, path: str, headers: list[tuple[bytes, bytes]]
) -> tuple[int, dict[str, str], bytes]:
    """Call the ASGI app directly (repeated or exotic headers); no request body is ever sent."""
    scope = {
        "type": "http",
        "asgi": {"version": "3.0"},
        "http_version": "1.1",
        "method": method,
        "scheme": "http",
        "path": path,
        "raw_path": path.encode(),
        "query_string": b"",
        "root_path": "",
        "headers": _authorised(app, headers),
        "client": ("127.0.0.1", 1),
        "server": ("127.0.0.1", 8000),
    }
    start: list[tuple[int, dict[str, str]]] = []
    body = bytearray()

    async def receive() -> dict[str, object]:
        return {"type": "http.request", "body": b"", "more_body": False}

    async def send(message: dict[str, object]) -> None:
        if message["type"] == "http.response.start":
            raw_headers = message["headers"]
            start.append(
                (
                    int(message["status"]),  # type: ignore[call-overload]
                    {k.decode().lower(): v.decode() for k, v in raw_headers},  # type: ignore[attr-defined]
                )
            )
        elif message["type"] == "http.response.body":
            body.extend(message.get("body", b""))  # type: ignore[arg-type]

    asyncio.run(app(scope, receive, send))  # type: ignore[arg-type]
    return start[0][0], start[0][1], bytes(body)


@pytest.mark.parametrize("method", MUTATING)
@pytest.mark.parametrize("content_type", NOT_JSON)
def test_non_json_mutations_get_415_json(probe: TestClient, method: str, content_type: str):
    response = probe.request(
        method, "/api/_probe", content="x=1", headers={"content-type": content_type}
    )

    assert response.status_code == 415, (method, content_type)
    assert response.json() == {"detail": DETAIL}
    assert response.headers["content-type"] == "application/json"


@pytest.mark.parametrize("method", MUTATING)
def test_mutation_without_content_type_gets_415(probe: TestClient, method: str):
    response = probe.request(
        method, "/api/_probe"
    )  # no body, no Content-Type: a CORS "simple request"

    assert response.status_code == 415
    assert response.json() == {"detail": DETAIL}
    assert response.headers["content-type"] == "application/json"


@pytest.mark.parametrize("method", MUTATING)
@pytest.mark.parametrize(
    "content_type",
    [
        "application/json",
        "Application/JSON; charset=utf-8",
        "APPLICATION/JSON",
        "application/json;charset=UTF-8",
    ],
)
def test_json_mutations_reach_the_route(probe: TestClient, method: str, content_type: str):
    response = probe.request(
        method, "/api/_probe", content="{}", headers={"content-type": content_type}
    )

    assert response.status_code == 200
    assert response.json() == {"ran": True}


@pytest.mark.parametrize("method", MUTATING)
def test_json_mutation_without_a_body_passes(probe: TestClient, method: str):
    response = probe.request(method, "/api/_probe", headers={"content-type": "application/json"})

    assert response.status_code == 200
    assert response.json() == {"ran": True}


@pytest.mark.parametrize("method", MUTATING)
def test_repeated_content_type_is_rejected_unless_the_only_value_is_json(
    probe_app: FastAPI, method: str
):
    host = (b"host", b"localhost")
    json_ct = (b"content-type", b"application/json")
    plain_ct = (b"content-type", b"text/plain")

    assert _raw(probe_app, method, "/api/_probe", [host, json_ct, plain_ct])[0] == 415
    assert _raw(probe_app, method, "/api/_probe", [host, plain_ct, json_ct])[0] == 415
    assert _raw(probe_app, method, "/api/_probe", [host, json_ct])[0] == 200


@pytest.mark.parametrize("method", MUTATING)
def test_repeated_identical_json_content_type_is_still_rejected(probe_app: FastAPI, method: str):
    """Ambiguity is refused: fail closed on any repeated Content-Type."""
    json_ct = (b"content-type", b"application/json")

    assert (
        _raw(probe_app, method, "/api/_probe", [(b"host", b"localhost"), json_ct, json_ct])[0]
        == 415
    )


@pytest.mark.parametrize("method", MUTATING)
def test_bare_api_path_is_covered(probe: TestClient, method: str):
    response = probe.request(method, "/api", headers={"content-type": "text/plain"})

    assert response.status_code == 415


@pytest.mark.parametrize("method", MUTATING)
def test_unknown_api_path_with_bad_content_type_is_415_and_with_json_is_not(
    probe: TestClient, method: str
):
    assert (
        probe.request(method, "/api/nope", headers={"content-type": "text/plain"}).status_code
        == 415
    )
    assert probe.request(
        method, "/api/nope", headers={"content-type": "application/json"}
    ).status_code in (404, 405)


@pytest.mark.parametrize("method", ["GET", "HEAD"])
def test_safe_methods_are_unaffected(probe: TestClient, method: str):
    response = probe.request(method, "/api/_probe", headers={"content-type": "text/plain"})

    assert response.status_code == 200


def test_options_is_unaffected(probe: TestClient):
    response = probe.options("/api/_probe", headers={"content-type": "text/plain"})

    assert response.status_code != 415


@pytest.mark.parametrize("method", MUTATING)
@pytest.mark.parametrize("path", ["/", "/explore/map", "/apiary", "/apix/y", "/docs"])
def test_ui_paths_keep_answering_405(client: TestClient, method: str, path: str):
    response = client.request(method, path, headers={"content-type": "text/plain"})

    assert response.status_code == 405, (method, path)


def test_bad_host_wins_over_bad_content_type(probe: TestClient):
    response = probe.post(
        "/api/_probe", content="x", headers={"host": "evil.example", "content-type": "text/plain"}
    )

    assert response.status_code == 400
    assert response.text == "Invalid host header"


def test_json_check_runs_after_the_host_check_in_the_stack(app: FastAPI):
    names = [m.cls.__name__ for m in app.user_middleware]  # outermost first

    assert names.index("AllowedHostMiddleware") < names.index("JsonOnlyMutations")


def test_json_only_middleware_is_pure_asgi():
    assert not issubclass(JsonOnlyMutations, BaseHTTPMiddleware)


def test_the_product_app_has_no_mutating_api_route(app: FastAPI):
    """Part 1 adds no route; once one exists, the JSON-only rule above protects it."""
    paths = app.openapi()["paths"]

    assert paths["/api/health"].keys() == {"get"}


# --- health no longer leaks the library path ----------------------------------------------------


def test_health_json_has_no_path_key(client: TestClient):
    library = client.get("/api/health").json()["library"]

    assert "path" not in library
    assert set(library) == {"status", "version", "git_sha", "public_names", "error"}


def test_openapi_library_model_has_no_path(client: TestClient):
    schema = client.get("/api/openapi.json").json()

    assert "path" not in schema["components"]["schemas"]["LibraryInfoModel"]["properties"]
