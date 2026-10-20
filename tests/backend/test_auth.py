"""Every `/api` call needs the per-launch bearer token; UI files stay public; websockets under /api are refused.

Failure messages here never contain the token: tests assert on names and statuses, not on header values.
"""

import asyncio
import hmac
import socket
import threading
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest
import uvicorn
from fastapi import FastAPI, WebSocket
from fastapi.testclient import TestClient
from integrate_ui.api import auth
from integrate_ui.api.app import create_app
from integrate_ui.api.auth import TokenAuthMiddleware, generate_token, validate_token
from starlette.websockets import WebSocketDisconnect

DETAIL = {"detail": "missing or invalid token"}
Header = tuple[bytes, bytes]
Message = dict[str, Any]


@pytest.fixture
def dist(tmp_path: Path) -> Path:
    root = tmp_path / "dist"
    (root / "assets").mkdir(parents=True)
    (root / "index.html").write_text("<html>UI-SHELL</html>")
    (root / "assets" / "x.js").write_text("console.log(1)")
    return root


@pytest.fixture
def app(dist: Path, make_app: Callable[..., FastAPI]) -> FastAPI:
    return make_app(web_dist=dist)


def call(
    app: Any,
    method: str,
    path: str,
    headers: list[Header] | None = None,
    query: bytes = b"",
    host: bytes | None = b"localhost",
) -> tuple[int, list[Header], bytes]:
    """Call the ASGI app directly: repeated, odd or exact header values, and no body ever sent."""
    scope = {
        "type": "http",
        "asgi": {"version": "3.0", "spec_version": "2.4"},
        "http_version": "1.1",
        "method": method,
        "scheme": "http",
        "path": path,
        "raw_path": path.encode(),
        "query_string": query,
        "root_path": "",
        "headers": ([(b"host", host)] if host is not None else []) + (headers or []),
        "client": ("127.0.0.1", 1),
        "server": ("127.0.0.1", 8000),
    }
    start: list[tuple[int, list[Header]]] = []
    body = bytearray()

    async def receive() -> Message:
        return {"type": "http.request", "body": b"", "more_body": False}

    async def send(message: Message) -> None:
        if message["type"] == "http.response.start":
            start.append((message["status"], list(message["headers"])))
        elif message["type"] == "http.response.body":
            body.extend(message.get("body", b""))

    asyncio.run(app(scope, receive, send))
    return start[0][0], start[0][1], bytes(body)


def bearer(value: str) -> list[Header]:
    return [(b"authorization", value.encode())]


def header_values(headers: list[Header], name: str) -> list[str]:
    return [v.decode() for k, v in headers if k.decode().lower() == name]


# --- generate_token / validate_token ------------------------------------------------------------


def test_generate_token_is_random_and_valid():
    tokens = {generate_token() for _ in range(20)}

    assert len(tokens) == 20
    for value in tokens:
        assert validate_token(value) == value
        assert len(value) >= 43  # token_urlsafe(32)


@pytest.mark.parametrize(
    ("value", "ok"),
    [
        ("a" * 15, False),
        ("a" * 16, True),
        ("a" * 128, True),
        ("a" * 129, False),
        ("", False),
        ("AZaz09._~-AZaz09._~-", True),
        ("a" * 15 + "#", False),
        ("a" * 15 + "&", False),
        ("a" * 15 + "%", False),
        ("a" * 15 + "+", False),
        ("a" * 15 + "=", False),
        ("a" * 15 + "/", False),
        ("a" * 15 + " ", False),
        ("a" * 15 + "\n", False),
        ("a" * 15 + "\t", False),
        ("a" * 15 + "é", False),
        ("a" * 15 + "١", False),  # Arabic-Indic digit: str.isdigit() but not [0-9]
        ("a" * 15 + "\x00", False),
    ],
    ids=lambda v: "ok" if v is True else "bad" if v is False else f"len{len(v)}",
)
def test_validate_token_table(value: str, ok: bool):
    if ok:
        assert validate_token(value) == value
        return
    with pytest.raises(ValueError) as caught:
        validate_token(value)
    assert value not in str(caught.value) or value == ""
    assert "\n" not in str(caught.value)


def test_validate_token_error_never_contains_the_value():
    secret = "SECRET-VALUE-WITH-A-BAD-CHAR-#"
    with pytest.raises(ValueError) as caught:
        validate_token(secret)
    assert "SECRET" not in str(caught.value)
    assert "SECRET" not in repr(caught.value)


# --- header parsing (Review Focus 1) ------------------------------------------------------------

GOOD_HEADERS: dict[str, Callable[[str], str]] = {
    "Bearer": lambda t: f"Bearer {t}",
    "bearer": lambda t: f"bearer {t}",
    "BEARER": lambda t: f"BEARER {t}",
    "mixed-case": lambda t: f"bEaReR {t}",
}
BAD_HEADERS: dict[str, Callable[[str], str]] = {
    "two-spaces": lambda t: f"Bearer  {t}",
    "tab": lambda t: f"Bearer\t{t}",
    "trailing-space": lambda t: f"Bearer {t} ",
    "leading-space": lambda t: f" Bearer {t}",
    "trailing-tab": lambda t: f"Bearer {t}\t",
    "scheme-only": lambda t: "Bearer",
    "empty-token": lambda t: "Bearer ",
    "space-token": lambda t: "Bearer  ",
    "basic": lambda t: f"Basic {t}",
    "token-scheme": lambda t: f"Token {t}",
    "token-only": lambda t: t,
    "prefix-of-token": lambda t: f"Bearer {t[:12]}",
    "one-char-short": lambda t: f"Bearer {t[:-1]}",
    "token-plus-char": lambda t: f"Bearer {t}x",
    "char-then-token": lambda t: f"Bearer x{t}",
    "same-length-wrong": lambda t: "Bearer " + "A" * len(t),
    "much-longer": lambda t: "Bearer " + "z" * 500,
    "much-shorter": lambda t: "Bearer a",
    "empty-header": lambda t: "",
    "scheme-and-token-glued": lambda t: f"Bearer{t}",
}


@pytest.mark.parametrize("name", GOOD_HEADERS)
def test_valid_authorization_headers_pass(app: FastAPI, token: str, name: str):
    status, _, _ = call(app, "GET", "/api/health", bearer(GOOD_HEADERS[name](token)))

    assert status == 200, name


@pytest.mark.parametrize("name", BAD_HEADERS)
def test_malformed_or_wrong_authorization_is_401(app: FastAPI, token: str, name: str):
    status, headers, body = call(app, "GET", "/api/health", bearer(BAD_HEADERS[name](token)))

    assert status == 401, name
    assert body == b'{"detail":"missing or invalid token"}'
    assert header_values(headers, "www-authenticate") == ["Bearer"]
    assert header_values(headers, "content-type") == ["application/json"]


def test_missing_authorization_is_401(app: FastAPI):
    status, headers, body = call(app, "GET", "/api/health")

    assert status == 401
    assert body == b'{"detail":"missing or invalid token"}'
    assert header_values(headers, "www-authenticate") == ["Bearer"]


@pytest.mark.parametrize("order", ["good-good", "good-bad", "bad-good", "bad-bad"], ids=lambda s: s)
def test_more_than_one_authorization_header_is_401(app: FastAPI, token: str, order: str):
    values = {"good": f"Bearer {token}", "bad": "Bearer nope"}
    headers = [(b"authorization", values[kind].encode()) for kind in order.split("-")]

    assert call(app, "GET", "/api/health", headers)[0] == 401, order


@pytest.mark.parametrize("name", ["token", "access_token", "authorization", "api_key"])
def test_token_in_the_query_string_is_not_accepted(app: FastAPI, token: str, name: str):
    status, _, _ = call(app, "GET", "/api/health", query=f"{name}={token}".encode())

    assert status == 401, name


def test_authorization_in_the_query_string_is_not_accepted(app: FastAPI, token: str):
    query = f"authorization=Bearer%20{token}".encode()

    assert call(app, "GET", "/api/health", query=query)[0] == 401


@pytest.mark.parametrize("cookie", ["token={t}", "authorization=Bearer {t}", "session={t}"])
def test_token_in_a_cookie_is_not_accepted(app: FastAPI, token: str, cookie: str):
    headers = [(b"cookie", cookie.format(t=token).encode())]

    assert call(app, "GET", "/api/health", headers)[0] == 401, cookie.split("=")[0]


def test_valid_header_still_works_next_to_a_query_string_and_cookie(app: FastAPI, token: str):
    headers = [*bearer(f"Bearer {token}"), (b"cookie", b"a=b")]

    assert call(app, "GET", "/api/health", headers, query=b"x=1")[0] == 200


@pytest.mark.parametrize("supplied", ["CANARY-wrong-token-value", "CANARYéü-non-ascii"])
def test_the_401_never_echoes_what_the_client_sent(app: FastAPI, supplied: str):
    raw = f"Bearer {supplied}".encode()

    status, headers, body = call(app, "GET", "/api/health", [(b"authorization", raw)])

    assert status == 401
    blob = body + b" ".join(k + v for k, v in headers)
    assert b"CANARY" not in blob


def test_the_401_does_not_contain_the_real_token(app: FastAPI, token: str):
    status, headers, body = call(app, "GET", "/api/health", bearer(f"Bearer {token}x"))

    assert status == 401
    assert token.encode() not in body + b" ".join(k + v for k, v in headers)


def test_the_token_is_compared_in_constant_time_whatever_the_length(
    app: FastAPI, token: str, monkeypatch: pytest.MonkeyPatch
):
    seen: list[tuple[bytes, bytes]] = []
    real = hmac.compare_digest

    def spy(a: bytes, b: bytes) -> bool:
        seen.append((a, b))
        return real(a, b)

    monkeypatch.setattr(auth.hmac, "compare_digest", spy)

    for supplied in ("a", token[:5], token + "x" * 200, token):
        call(app, "GET", "/api/health", bearer(f"Bearer {supplied}"))

    assert len(seen) == 4
    assert all(isinstance(a, bytes) and isinstance(b, bytes) for a, b in seen)
    assert all(len(a) == len(b) for a, b in seen)  # equal-length operands: no length leak


def test_the_body_is_never_read_before_the_decision(token: str):
    async def inner(scope: Any, receive: Any, send: Any) -> None:
        raise AssertionError("reached the app")

    async def receive() -> Message:
        raise AssertionError("the middleware read the request body")

    sent: list[Message] = []

    async def send(message: Message) -> None:
        sent.append(message)

    scope = {"type": "http", "method": "POST", "path": "/api/x", "headers": []}
    asyncio.run(TokenAuthMiddleware(inner, token)(scope, receive, send))

    assert sent[0]["status"] == 401


# --- exempt paths (Review Focus 3) --------------------------------------------------------------

EXEMPT = ["/api/docs", "/api/openapi.json"]


@pytest.mark.parametrize("path", EXEMPT)
def test_the_two_docs_paths_are_public_for_get(app: FastAPI, path: str):
    assert call(app, "GET", path)[0] == 200


def test_the_exempt_set_is_exactly_two_get_paths():
    assert auth.EXEMPT_PATHS == frozenset({"/api/docs", "/api/openapi.json"})


NOT_EXEMPT = [
    ("GET", "/api/docs/"),
    ("GET", "/api/redoc"),  # ReDoc is gone: an unknown /api path, protected like the rest
    ("GET", "/api/redoc/"),
    ("GET", "/api/openapi.json/"),
    ("GET", "/api/docs/oauth2-redirect"),
    ("GET", "/api/openapi.jsonx"),
    ("GET", "/api/docsx"),
    ("GET", "/api/DOCS"),
    ("GET", "/api/Redoc"),
    ("GET", "/api/OpenAPI.json"),
    ("GET", "/api/docs/x"),
    ("GET", "/api/health"),
    ("GET", "/api/nope"),
    ("GET", "/api"),
    ("GET", "/api/"),
    ("POST", "/api/openapi.json"),
    ("POST", "/api/docs"),
    ("PUT", "/api/docs"),
    ("PATCH", "/api/redoc"),
    ("DELETE", "/api/openapi.json"),
    ("HEAD", "/api/docs"),
    ("HEAD", "/api/openapi.json"),
    ("OPTIONS", "/api/docs"),
    ("OPTIONS", "/api/openapi.json"),
]


@pytest.mark.parametrize(("method", "path"), NOT_EXEMPT)
def test_everything_else_under_api_needs_the_token(app: FastAPI, method: str, path: str):
    status, headers, body = call(app, method, path)

    assert status == 401, (method, path)
    assert header_values(headers, "www-authenticate") == ["Bearer"]
    if method != "HEAD":
        assert body == b'{"detail":"missing or invalid token"}'


@pytest.mark.parametrize(("method", "path"), [("GET", "/api/nope"), ("GET", "/api/docs/")])
def test_with_the_token_those_paths_reach_the_router(
    app: FastAPI, token: str, method: str, path: str
):
    status, _, _ = call(app, method, path, bearer(f"Bearer {token}"))

    assert status != 401


@pytest.mark.parametrize(
    "path", ["/", "/explore/map", "/assets/x.js", "/apiary", "/apix/y", "/docs"]
)
def test_ui_paths_stay_public(app: FastAPI, path: str):
    assert call(app, "GET", path)[0] == 200


def test_the_docs_page_loads_the_schema_without_a_token(app: FastAPI):
    schema = call(app, "GET", "/api/openapi.json")

    assert schema[0] == 200


# --- order: host (400), token (401), JSON-only (415) (Review Focus 2) ---------------------------


def test_bad_host_without_a_token_is_400(app: FastAPI):
    for method in ("GET", "POST"):
        status, _, body = call(app, method, "/api/health", host=b"evil.example")

        assert status == 400, method
        assert body == b"Invalid host header"


def test_bad_host_with_a_good_token_is_still_400(app: FastAPI, token: str):
    assert (
        call(app, "GET", "/api/health", bearer(f"Bearer {token}"), host=b"evil.example")[0] == 400
    )


def test_good_host_no_token_bad_content_type_is_401_not_415(app: FastAPI):
    headers = [(b"content-type", b"text/plain")]

    for method in ("POST", "PUT", "PATCH", "DELETE"):
        assert call(app, method, "/api/health", headers)[0] == 401, method
        assert call(app, method, "/api/health")[0] == 401, method


def test_good_token_bad_content_type_is_415(app: FastAPI, token: str):
    headers = [*bearer(f"Bearer {token}"), (b"content-type", b"text/plain")]

    for method in ("POST", "PUT", "PATCH", "DELETE"):
        assert call(app, method, "/api/health", headers)[0] == 415, method
        assert call(app, method, "/api/health", bearer(f"Bearer {token}"))[0] == 415, method


def test_wrong_token_bad_content_type_is_401(app: FastAPI):
    headers = [*bearer("Bearer wrong"), (b"content-type", b"text/plain")]

    assert call(app, "POST", "/api/health", headers)[0] == 401


def test_middleware_order_outermost_first(app: FastAPI):
    names = [m.cls.__name__ for m in app.user_middleware]

    assert names.index("AllowedHostMiddleware") < names.index("TokenAuthMiddleware")
    assert names.index("TokenAuthMiddleware") < names.index("JsonOnlyMutations")


# --- OPTIONS (Review Focus 4) -------------------------------------------------------------------


@pytest.mark.parametrize("path", ["/api/health", "/api/nope", "/api"])
def test_options_without_a_token_is_401_with_no_cors_headers(app: FastAPI, path: str):
    headers = [
        (b"origin", b"http://evil.example"),
        (b"access-control-request-method", b"GET"),
        (b"access-control-request-headers", b"authorization"),
    ]

    status, response_headers, _ = call(app, "OPTIONS", path, headers)

    assert status == 401
    assert not [k for k, _ in response_headers if k.decode().lower().startswith("access-control-")]


def test_options_with_a_token_is_not_401(app: FastAPI, token: str):
    status, response_headers, _ = call(app, "OPTIONS", "/api/health", bearer(f"Bearer {token}"))

    assert status != 401
    assert not [k for k, _ in response_headers if k.decode().lower().startswith("access-control-")]


# --- websocket and lifespan scopes (Review Focus 4) ---------------------------------------------


class Recorder:
    def __init__(self) -> None:
        self.scopes: list[str] = []

    async def __call__(self, scope: Any, receive: Any, send: Any) -> None:
        self.scopes.append(scope["type"])


def ws_scope(path: str, headers: list[Header] | None = None) -> dict[str, Any]:
    return {
        "type": "websocket",
        "asgi": {"version": "3.0"},
        "scheme": "ws",
        "path": path,
        "raw_path": path.encode(),
        "query_string": b"",
        "root_path": "",
        "headers": [(b"host", b"localhost"), *(headers or [])],
        "subprotocols": [],
    }


def run_ws(app: Any, scope: dict[str, Any]) -> list[Message]:
    sent: list[Message] = []

    async def receive() -> Message:
        return {"type": "websocket.connect"}

    async def send(message: Message) -> None:
        sent.append(message)

    asyncio.run(app(scope, receive, send))
    return sent


@pytest.mark.parametrize("path", ["/api", "/api/", "/api/ws", "/api/jobs/1/events", "/api/docs"])
@pytest.mark.parametrize("with_token", [False, True], ids=["no-token", "valid-token"])
def test_websocket_under_api_is_closed_before_accept(token: str, path: str, with_token: bool):
    inner = Recorder()
    headers = [(b"authorization", f"Bearer {token}".encode())] if with_token else []

    sent = run_ws(TokenAuthMiddleware(inner, token), ws_scope(path, headers))

    assert inner.scopes == []
    assert [m["type"] for m in sent] == ["websocket.close"]
    assert sent[0]["code"] in (1008, 403)


@pytest.mark.parametrize("path", ["/ws", "/apix", "/apiary/ws", "/"])
def test_websocket_outside_api_is_not_touched(token: str, path: str):
    inner = Recorder()

    sent = run_ws(TokenAuthMiddleware(inner, token), ws_scope(path))

    assert inner.scopes == ["websocket"]
    assert sent == []


def test_lifespan_passes_through(token: str):
    inner = Recorder()

    asyncio.run(TokenAuthMiddleware(inner, token)({"type": "lifespan"}, None, None))  # type: ignore[arg-type]

    assert inner.scopes == ["lifespan"]


@pytest.mark.parametrize("with_token", [False, True], ids=["no-token", "valid-token"])
def test_a_websocket_route_under_api_is_unreachable_through_the_app(
    app: FastAPI, token: str, with_token: bool
):
    async def echo(websocket: WebSocket) -> None:
        await websocket.accept()
        await websocket.send_text("hello")

    app.add_api_websocket_route("/api/_ws", echo)
    app.add_api_websocket_route("/outside", echo)
    client = TestClient(app)
    headers = {"host": "localhost"}  # `websocket_connect` ignores the client's base_url
    if with_token:
        headers["authorization"] = f"Bearer {token}"

    # closed before accept (a real server answers HTTP 403)
    with (
        pytest.raises(WebSocketDisconnect) as caught,
        client.websocket_connect("/api/_ws", headers=headers) as ws,
    ):
        ws.receive_text()

    assert caught.value.code in (1008, 403)

    with client.websocket_connect("/outside", headers={"host": "localhost"}) as ws:
        assert ws.receive_text() == "hello"


def test_a_real_server_answers_a_websocket_under_api_with_http_403(app: FastAPI, token: str):
    websockets = pytest.importorskip("websockets")
    sync_client = pytest.importorskip("websockets.sync.client")

    async def echo(websocket: WebSocket) -> None:
        await websocket.accept()
        await websocket.send_text("hello")

    app.add_api_websocket_route("/api/_ws", echo)
    app.add_api_websocket_route("/outside", echo)
    probe = socket.socket()
    probe.bind(("127.0.0.1", 0))
    port = probe.getsockname()[1]
    server = uvicorn.Server(uvicorn.Config(app, log_level="error", ws="websockets-sansio"))
    thread = threading.Thread(target=lambda: server.run(sockets=[probe]), daemon=True)
    thread.start()
    try:
        deadline = time.monotonic() + 20
        while not server.started and time.monotonic() < deadline:
            time.sleep(0.05)
        assert server.started
        for extra in ({}, {"Authorization": f"Bearer {token}"}):
            with pytest.raises(websockets.exceptions.InvalidStatus) as caught:
                sync_client.connect(f"ws://127.0.0.1:{port}/api/_ws", additional_headers=extra)
            assert caught.value.response.status_code == 403
        # outside /api the token middleware does not interfere (the connection is accepted)
        with sync_client.connect(f"ws://127.0.0.1:{port}/outside") as ws:
            assert ws.recv() == "hello"
    finally:
        server.should_exit = True
        thread.join(20)
        probe.close()


# --- create_app and the contract ----------------------------------------------------------------


def test_create_app_generates_a_fresh_valid_token_by_default(dist: Path):
    first, second = create_app(web_dist=dist), create_app(web_dist=dist)

    assert first.state.token != second.state.token
    assert validate_token(first.state.token) == first.state.token


def test_a_generated_token_protects_the_app_and_works(dist: Path):
    app = create_app(web_dist=dist)

    assert call(app, "GET", "/api/health")[0] == 401
    assert call(app, "GET", "/api/health", bearer(f"Bearer {app.state.token}"))[0] == 200


def test_create_app_uses_and_stores_a_given_token(dist: Path, token: str):
    app = create_app(web_dist=dist, token=token)

    assert app.state.token == token


@pytest.mark.parametrize("bad", ["", "short", "a" * 129, "a" * 15 + "#"])
def test_create_app_rejects_an_invalid_token_without_echoing_it(dist: Path, bad: str):
    with pytest.raises(ValueError) as caught:
        create_app(web_dist=dist, token=bad)

    assert bad not in str(caught.value) or bad == ""


def test_the_middleware_refuses_an_invalid_token(dist: Path):
    async def inner(scope: Any, receive: Any, send: Any) -> None: ...

    with pytest.raises(ValueError):
        TokenAuthMiddleware(inner, "short")


def test_auth_cannot_be_switched_off(dist: Path):
    # `token=None` means "generate one", never "no auth"
    app = create_app(web_dist=dist, token=None)

    assert call(app, "GET", "/api/health")[0] == 401


def test_openapi_documents_the_bearer_scheme_and_the_401(app: FastAPI, token: str):
    schema = app.openapi()

    schemes = schema["components"]["securitySchemes"]
    assert [(s["type"], s["scheme"]) for s in schemes.values()] == [("http", "bearer")]
    (name,) = schemes
    operation = schema["paths"]["/api/health"]["get"]
    assert operation["security"] == [{name: []}]
    assert "401" in operation["responses"]
    assert token not in str(schema)


def test_the_served_schema_is_the_same_and_has_no_token(app: FastAPI, token: str):
    status, _, body = call(app, "GET", "/api/openapi.json")

    assert status == 200
    assert token.encode() not in body
    assert b"securitySchemes" in body


def test_the_bearer_documentation_dependency_does_not_read_the_header(token: str, dist: Path):
    """A wrong-token request is stopped by the middleware, never by the documentation dependency."""
    app = create_app(web_dist=dist, token=token)
    from integrate_ui.api.app import router

    assert router.dependencies  # the documented scheme
    status, _, _ = call(app, "GET", "/api/health", bearer(f"Bearer {token}"))
    assert status == 200
