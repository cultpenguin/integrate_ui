"""The Swagger page is self-hosted: same-origin assets from the `swagger-ui-bundle` package, no inline code."""

import asyncio
import re
import tomllib
from collections.abc import Callable
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from integrate_ui.api.headers import SECURITY_HEADERS

REPO = Path(__file__).resolve().parents[2]
ASSETS = ("swagger-ui.css", "swagger-ui-bundle.js", "swagger-initializer.js")
OWN = {"swagger-initializer.js"}
JS_TYPES = ("text/javascript", "application/javascript")
ABSOLUTE_URL = re.compile(r"(?:https?:)?//[A-Za-z0-9._\[-]+", re.IGNORECASE)


@pytest.fixture
def dist(tmp_path: Path) -> Path:
    root = tmp_path / "dist"
    (root / "assets").mkdir(parents=True)
    (root / "index.html").write_text("<html>UI-SHELL</html>")
    return root


@pytest.fixture
def app(dist: Path, make_app: Callable[..., FastAPI]) -> FastAPI:
    return make_app(web_dist=dist)


@pytest.fixture
def client(app: FastAPI, make_client: Callable[..., TestClient]) -> TestClient:
    return make_client(app)


@pytest.fixture
def anonymous(app: FastAPI, make_client: Callable[..., TestClient]) -> TestClient:
    return make_client(app, authorised=False)


def has_security_headers(response) -> bool:
    return all(
        response.headers.get_list(name.decode()) == [value.decode()]
        for name, value in SECURITY_HEADERS
    )


# --- the page -----------------------------------------------------------------------------------


def test_docs_page_is_public_html(anonymous: TestClient, client: TestClient):
    for c in (anonymous, client):
        response = c.get("/api/docs")
        assert response.status_code == 200
        assert response.headers["content-type"].startswith("text/html")
        assert has_security_headers(response)


def test_docs_page_is_get_only_exempt(anonymous: TestClient):
    assert anonymous.head("/api/docs").status_code == 401


def test_docs_page_references_only_same_origin_assets(client: TestClient):
    html = client.get("/api/docs").text
    assert '<link rel="stylesheet" href="/docs-assets/swagger-ui.css">' in html
    assert '<script src="/docs-assets/swagger-ui-bundle.js"></script>' in html
    assert '<script src="/docs-assets/swagger-initializer.js"></script>' in html
    assert '<div id="swagger-ui"></div>' in html


def test_docs_page_has_no_inline_code_or_style_and_no_foreign_origin(client: TestClient):
    html = client.get("/api/docs").text
    scripts = re.findall(r"<script\b[^>]*>", html, re.IGNORECASE)
    assert scripts and all(" src=" in tag for tag in scripts)
    for body in re.findall(r"<script\b[^>]*>(.*?)</script>", html, re.IGNORECASE | re.DOTALL):
        assert body.strip() == ""
    assert not re.search(r"<style|\sstyle\s*=|\son[a-z]+\s*=", html, re.IGNORECASE)
    assert not ABSOLUTE_URL.search(html)


def test_initializer_is_tiny_and_same_origin(client: TestClient):
    source = client.get("/docs-assets/swagger-initializer.js").text
    assert 'url: "/api/openapi.json"' in source
    assert 'dom_id: "#swagger-ui"' in source
    assert "persistAuthorization: false" in source
    assert "validatorUrl: null" in source  # the bundle defaults to validator.swagger.io
    assert len(source) < 2000
    assert "responseInterceptor" in source  # bundled Swagger UI 4.15.5 reads OpenAPI 3.0.n only
    assert not ABSOLUTE_URL.search(source)
    assert "oauth" not in source.lower()


def test_openapi_schema_does_not_list_the_docs_routes(client: TestClient):
    paths = client.get("/api/openapi.json").json()["paths"]
    assert not [p for p in paths if p.startswith(("/docs", "/api/docs", "/api/redoc"))]


def test_redoc_is_gone(anonymous: TestClient, client: TestClient):
    assert anonymous.get("/api/redoc").status_code == 401
    assert client.get("/api/redoc").status_code == 404


def test_oauth_redirect_page_is_not_served(client: TestClient):
    assert client.get("/api/docs/oauth2-redirect").status_code == 404
    assert client.get("/docs-assets/oauth2-redirect.html").status_code == 404


# --- /docs-assets/ ------------------------------------------------------------------------------


@pytest.mark.parametrize("name", ASSETS)
def test_assets_are_served_with_the_right_type_and_cache(anonymous: TestClient, name: str):
    response = anonymous.get(f"/docs-assets/{name}")
    assert response.status_code == 200
    assert response.content
    kind = response.headers["content-type"]
    if name.endswith(".css"):
        assert kind.startswith("text/css")
    else:
        assert kind.startswith(JS_TYPES)
    assert response.headers["cache-control"] == "public, max-age=3600"
    assert has_security_headers(response)
    head = anonymous.head(f"/docs-assets/{name}")
    assert head.status_code == 200
    assert head.content == b""
    assert has_security_headers(head)


def test_the_initializer_is_ours_not_the_packages(client: TestClient):
    source = client.get("/docs-assets/swagger-initializer.js").text
    assert "petstore" not in source.lower()
    assert "unpkg" not in source.lower()


def test_the_bundle_is_the_packages(client: TestClient):
    import swagger_ui_bundle

    expected = (swagger_ui_bundle.swagger_ui_path / "swagger-ui-bundle.js").read_bytes()
    assert client.get("/docs-assets/swagger-ui-bundle.js").content == expected


BAD_PATHS = [
    "/docs-assets/",
    "/docs-assets/nope.js",
    "/docs-assets/index.html",
    "/docs-assets/oauth2-redirect.html",
    "/docs-assets/swagger-ui-bundle.js.map",
    "/docs-assets/swagger-ui.js",
    "/docs-assets/%2e%2e/pyproject.toml",
    "/docs-assets/..%2fpyproject.toml",
    "/docs-assets/%2e%2e%2fpyproject.toml",
    "/docs-assets/..%5cpyproject.toml",
    "/docs-assets/..\\pyproject.toml",
    "/docs-assets/%5cetc%5cpasswd",
    "/docs-assets//etc/passwd",
    "/docs-assets/%2fetc%2fpasswd",
    "/docs-assets/swagger-ui.css%00",
    "/docs-assets/swagger-ui.css/",
    "/docs-assets/swagger-ui.css/x",
    "/docs-assets/SWAGGER-UI.CSS",
    "/docs-assets/vendor/swagger-ui-4.15.5/swagger-ui.css",
]


@pytest.mark.parametrize("path", BAD_PATHS)
def test_nothing_but_the_allow_list_is_served(client: TestClient, path: str):
    response = client.get(path)
    assert response.status_code == 404, path
    assert "UI-SHELL" not in response.text
    assert "[project]" not in response.text
    assert has_security_headers(response)


RAW_PATHS = [
    "/docs-assets/../pyproject.toml",  # the HTTP client would normalise these, so send them raw
    "/docs-assets/./swagger-ui.css",
    "/docs-assets/.",
    "/docs-assets/swagger-ui.css\x00",
    "/docs-assets/swagger-ui.css\x00.js",
    "/docs-assets/\x00",
]


@pytest.mark.parametrize("path", RAW_PATHS)
def test_raw_paths_never_leave_the_allow_list(app: FastAPI, path: str):
    sent: list[dict] = []

    async def receive() -> dict:
        return {"type": "http.request", "body": b"", "more_body": False}

    async def send(message: dict) -> None:
        sent.append(message)

    scope = {
        "type": "http",
        "asgi": {"version": "3.0"},
        "http_version": "1.1",
        "method": "GET",
        "scheme": "http",
        "path": path,
        "raw_path": path.encode(),
        "query_string": b"",
        "root_path": "",
        "headers": [(b"host", b"localhost")],
        "client": ("127.0.0.1", 1),
        "server": ("localhost", 80),
    }
    asyncio.run(app(scope, receive, send))
    start = sent[0]
    body = b"".join(m.get("body", b"") for m in sent if m["type"] == "http.response.body")
    assert start["status"] in (400, 404), path
    assert b"UI-SHELL" not in body and b"[project]" not in body


def test_docs_assets_obey_the_host_allow_list(client: TestClient):
    response = client.get("/docs-assets/swagger-ui.css", headers={"host": "evil.example"})
    assert response.status_code == 400


def test_the_spa_catch_all_does_not_answer_docs_assets(client: TestClient):
    assert "UI-SHELL" in client.get("/docs-assets-other").text  # only the exact prefix is ours
    assert "UI-SHELL" not in client.get("/docs-assets/anything").text


# --- the package and the declaration --------------------------------------------------------------


def test_the_dependency_is_declared():
    data = tomllib.loads((REPO / "pyproject.toml").read_text())
    assert "swagger-ui-bundle" in [
        re.split(r"[<>=!~ ;\[]", d, maxsplit=1)[0] for d in data["project"]["dependencies"]
    ]


def test_the_package_has_the_files_we_serve():
    import swagger_ui_bundle

    root = Path(str(swagger_ui_bundle.swagger_ui_path))
    for name in ASSETS:
        if name not in OWN:
            assert (root / name).is_file(), name


def test_package_assets_hold_no_runtime_cdn_default(client: TestClient):
    """Swagger UI's bundled JS names swagger.io links as text; the served page itself must not load any."""
    page = client.get("/api/docs").text
    assert "swagger.io" not in page
