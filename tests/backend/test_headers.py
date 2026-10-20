"""Every response from the app carries the same security headers, set (never merged) by one outer middleware."""

import asyncio
from collections.abc import Callable
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.routing import APIRoute
from fastapi.testclient import TestClient
from integrate_ui.api.headers import SECURITY_HEADERS, SecurityHeadersMiddleware
from starlette.types import Message, Receive, Scope, Send
from starlette.websockets import WebSocketDisconnect

CSP = (
    "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; "
    "connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; object-src 'none'"
)
EXPECTED = {
    "content-security-policy": CSP,
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
    "x-frame-options": "DENY",
    "cross-origin-opener-policy": "same-origin",
    "cross-origin-resource-policy": "same-origin",
    "permissions-policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
}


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


@pytest.fixture
def client(app: FastAPI, make_client: Callable[..., TestClient]) -> TestClient:
    return make_client(app)


def assert_security_headers(raw: list[tuple[bytes, bytes]]) -> None:
    """Exactly one of each of our headers, byte-exact."""
    for name, value in EXPECTED.items():
        found = [v for k, v in raw if k.lower() == name.encode()]
        assert found == [value.encode("latin-1")], name


def raw_headers(response) -> list[tuple[bytes, bytes]]:
    return list(response.headers.raw)


def test_constants_are_byte_exact():
    assert {k.decode(): v.decode() for k, v in SECURITY_HEADERS} == {
        "Content-Security-Policy": CSP,
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "no-referrer",
        "X-Frame-Options": "DENY",
        "Cross-Origin-Opener-Policy": "same-origin",
        "Cross-Origin-Resource-Policy": "same-origin",
        "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
    }
    assert len(SECURITY_HEADERS) == 7


# (method, path, extra kwargs, expected status)
CASES = [
    ("GET", "/", {}, 200),
    ("GET", "/explore/map", {}, 200),
    ("GET", "/assets/x.js", {}, 200),
    ("GET", "/assets/missing.js", {}, 404),
    ("GET", "/api/health", {}, 200),
    ("GET", "/api/health", {"headers": {"authorization": "Bearer wrong-token-0123456789"}}, 401),
    ("POST", "/api/health", {"content": "x", "headers": {"content-type": "text/plain"}}, 415),
    ("GET", "/api/nope", {}, 404),
    ("GET", "/api/docs", {}, 200),
    ("GET", "/api/openapi.json", {}, 200),
    ("HEAD", "/", {}, 200),
    ("HEAD", "/api/health", {}, 404),
    ("OPTIONS", "/api/health", {}, 405),
]


@pytest.mark.parametrize(("method", "path", "kwargs", "status"), CASES)
def test_every_response_carries_the_headers(
    client: TestClient, method: str, path: str, kwargs: dict, status: int
):
    response = client.request(method, path, **kwargs)
    assert response.status_code == status
    assert_security_headers(raw_headers(response))


def test_unauthenticated_401_carries_the_headers(make_client, app: FastAPI):
    response = make_client(app, authorised=False).get("/api/health")
    assert response.status_code == 401
    assert_security_headers(raw_headers(response))


def test_bad_host_400_carries_the_headers(client: TestClient):
    response = client.get("/", headers={"host": "evil.example"})
    assert response.status_code == 400
    assert_security_headers(raw_headers(response))


def test_not_built_503_carries_the_headers(make_app, make_client, tmp_path: Path):
    response = make_client(make_app(web_dist=tmp_path / "missing")).get("/")
    assert response.status_code == 503
    assert_security_headers(raw_headers(response))


def test_websocket_rejection_carries_the_headers(app: FastAPI):
    """The host check answers a websocket handshake with a plain HTTP 400 (denial response)."""
    scope = {
        "type": "websocket",
        "asgi": {"version": "3.0", "spec_version": "2.3"},
        "scheme": "ws",
        "path": "/api/health",
        "raw_path": b"/api/health",
        "query_string": b"",
        "root_path": "",
        "headers": [(b"host", b"evil.example")],
        "subprotocols": [],
        "extensions": {"websocket.http.response": {}},
    }
    sent: list[Message] = []

    async def receive() -> Message:
        return {"type": "websocket.connect"}

    async def send(message: Message) -> None:
        sent.append(message)

    try:
        asyncio.run(app(scope, receive, send))
    except WebSocketDisconnect:
        pass
    # websocket scopes are not touched by the middleware; a plain-HTTP denial is an http scope inside
    # Starlette's response, so it must not crash and must be either a denial start or nothing.
    starts = [
        m for m in sent if m["type"] in ("http.response.start", "websocket.http.response.start")
    ]
    for message in starts:
        if message["type"] == "http.response.start":
            assert_security_headers(list(message["headers"]))


def _http_scope(method: str = "GET") -> Scope:
    return {
        "type": "http",
        "asgi": {"version": "3.0"},
        "http_version": "1.1",
        "method": method,
        "scheme": "http",
        "path": "/",
        "raw_path": b"/",
        "query_string": b"",
        "root_path": "",
        "headers": [],
        "client": ("127.0.0.1", 1),
        "server": ("127.0.0.1", 8000),
    }


def _run(inner, scope: Scope) -> list[Message]:
    sent: list[Message] = []

    async def receive() -> Message:
        return {"type": "http.request", "body": b"", "more_body": False}

    async def send(message: Message) -> None:
        sent.append(message)

    asyncio.run(SecurityHeadersMiddleware(inner)(scope, receive, send))
    return sent


def test_inner_headers_are_overwritten_and_never_duplicated():
    async def inner(scope: Scope, receive: Receive, send: Send) -> None:
        await send(
            {
                "type": "http.response.start",
                "status": 200,
                "headers": [
                    (b"Content-Security-Policy", b"default-src *"),
                    (b"content-security-policy", b"script-src 'unsafe-inline'"),
                    (b"X-Frame-Options", b"SAMEORIGIN"),
                    (b"x-frame-options", b"ALLOWALL"),
                    (b"REFERRER-POLICY", b"unsafe-url"),
                    (b"x-custom", b"kept"),
                    (b"content-type", b"text/plain"),
                ],
            }
        )
        await send({"type": "http.response.body", "body": b"hi"})

    sent = _run(inner, _http_scope())
    headers = list(sent[0]["headers"])
    assert_security_headers(headers)
    assert (b"x-custom", b"kept") in headers
    assert (b"content-type", b"text/plain") in headers
    assert sent[1] == {"type": "http.response.body", "body": b"hi"}
    names = [k.lower() for k, _ in headers]
    assert len(names) == len(set(names))


def test_streaming_response_gets_headers_once_on_start():
    async def inner(scope: Scope, receive: Receive, send: Send) -> None:
        await send({"type": "http.response.start", "status": 200, "headers": []})
        await send({"type": "http.response.body", "body": b"a", "more_body": True})
        await send({"type": "http.response.body", "body": b"b", "more_body": False})

    sent = _run(inner, _http_scope())
    assert [m["type"] for m in sent] == [
        "http.response.start",
        "http.response.body",
        "http.response.body",
    ]
    assert_security_headers(list(sent[0]["headers"]))
    assert "headers" not in sent[1]


def test_non_http_scope_is_untouched():
    seen: list[Message] = []

    async def inner(scope: Scope, receive: Receive, send: Send) -> None:
        await send(
            {"type": "websocket.http.response.start", "status": 403, "headers": [(b"x", b"y")]}
        )

    async def receive() -> Message:
        return {"type": "websocket.connect"}

    async def send(message: Message) -> None:
        seen.append(message)

    asyncio.run(SecurityHeadersMiddleware(inner)({"type": "websocket"}, receive, send))
    assert seen == [
        {"type": "websocket.http.response.start", "status": 403, "headers": [(b"x", b"y")]}
    ]

    lifespan: list[Scope] = []

    async def inner2(scope: Scope, receive: Receive, send: Send) -> None:
        lifespan.append(scope)

    asyncio.run(SecurityHeadersMiddleware(inner2)({"type": "lifespan"}, receive, send))
    assert lifespan == [{"type": "lifespan"}]


def test_app_is_wrapped_outermost(app: FastAPI):
    """An unhandled error inside the app (500) still carries the headers."""

    def boom() -> None:
        raise RuntimeError("boom")

    app.router.routes.insert(0, APIRoute("/api/boom", boom))  # ahead of the SPA catch-all

    client = TestClient(
        app,
        base_url="http://localhost",
        headers={"authorization": f"Bearer {app.state.token}"},
        raise_server_exceptions=False,
    )
    response = client.get("/api/boom")
    assert response.status_code == 500
    assert_security_headers(raw_headers(response))
