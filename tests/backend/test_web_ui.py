"""The built web app is served same-origin; API routes keep priority and the contract is unchanged."""

from collections.abc import Callable
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from integrate_ui.api import web_ui
from integrate_ui.api.web_ui import find_web_dist

SECRET = "TOP-SECRET-OUTSIDE-DIST"


@pytest.fixture
def dist(tmp_path: Path) -> Path:
    root = tmp_path / "dist"
    (root / "assets").mkdir(parents=True)
    (root / "index.html").write_text("<html>UI-SHELL</html>")
    (root / "assets" / "app.abc123.js").write_text("console.log(1)")
    (root / "favicon.svg").write_text("<svg/>")
    (tmp_path / "secret.txt").write_text(SECRET)
    return root


@pytest.fixture
def client(
    dist: Path, make_app: Callable[..., FastAPI], make_client: Callable[..., TestClient]
) -> TestClient:
    return make_client(make_app(web_dist=dist))


def test_root_serves_index_no_cache(client: TestClient):
    response = client.get("/")

    assert response.status_code == 200
    assert "UI-SHELL" in response.text
    assert response.headers["cache-control"] == "no-cache"


def test_hashed_asset_is_immutable(client: TestClient):
    response = client.get("/assets/app.abc123.js")

    assert response.status_code == 200
    assert response.headers["cache-control"] == "public, max-age=31536000, immutable"


def test_missing_asset_is_404_not_index(client: TestClient):
    response = client.get("/assets/nope.js")

    assert response.status_code == 404
    assert "UI-SHELL" not in response.text


def test_root_level_file_is_served(client: TestClient):
    response = client.get("/favicon.svg")

    assert response.status_code == 200
    assert response.text == "<svg/>"


def test_spa_fallback_serves_index_for_unknown_ui_path(client: TestClient):
    response = client.get("/explore/map")

    assert response.status_code == 200
    assert "UI-SHELL" in response.text
    assert response.headers["cache-control"] == "no-cache"


def test_head_on_ui_path_is_ok(client: TestClient):
    assert client.head("/explore/map").status_code == 200


def test_api_unknown_is_json_404(client: TestClient):
    for path in ("/api/nope", "/api", "/api/"):
        response = client.get(path)

        assert response.status_code == 404, path
        assert response.headers["content-type"].startswith("application/json"), path
        assert "UI-SHELL" not in response.text, path


def test_api_health_still_served(client: TestClient):
    response = client.get("/api/health")

    assert response.status_code == 200
    assert response.json()["status"] == "ok"


@pytest.mark.parametrize("method", ["post", "put", "delete", "patch"])
def test_write_methods_to_ui_path_are_405(client: TestClient, method: str):
    response = getattr(client, method)("/explore/map")

    assert response.status_code == 405
    assert "UI-SHELL" not in response.text


@pytest.mark.parametrize(
    "url",
    [
        "/..%2f..%2fsecret.txt",
        "/%2e%2e/secret.txt",
        "/%2e%2e%2fsecret.txt",
        "/assets/..%2f..%2fsecret.txt",
        "/../secret.txt",
        "/....//secret.txt",
        "//etc/passwd",
    ],
)
def test_path_traversal_never_leaves_dist(client: TestClient, url: str):
    response = client.get(url)

    assert SECRET not in response.text
    assert "root:" not in response.text


def test_symlink_pointing_outside_dist_is_not_followed(client: TestClient, dist: Path):
    (dist / "leak.txt").symlink_to(dist.parent / "secret.txt")
    (dist / "assets" / "leak.js").symlink_to(dist.parent / "secret.txt")

    for url in ("/leak.txt", "/assets/leak.js"):
        assert SECRET not in client.get(url).text, url


def test_missing_dist_gives_503_message_and_api_works(
    tmp_path: Path, make_app: Callable[..., FastAPI], make_client: Callable[..., TestClient]
):
    client = make_client(make_app(web_dist=tmp_path / "missing"))

    response = client.get("/")
    assert response.status_code == 503
    assert response.headers["content-type"].startswith("text/plain")
    assert "npm --prefix src/web run build" in response.text
    assert client.get("/explore/map").status_code == 503
    assert client.get("/api/health").status_code == 200
    assert client.get("/api/nope").status_code == 404


def test_dist_without_index_is_not_built(
    tmp_path: Path, make_app: Callable[..., FastAPI], make_client: Callable[..., TestClient]
):
    (tmp_path / "assets").mkdir()
    client = make_client(make_app(web_dist=tmp_path))

    assert client.get("/").status_code == 503
    assert client.get("/api/health").status_code == 200


def test_openapi_has_no_ui_routes(client: TestClient):
    paths = client.get("/api/openapi.json").json()["paths"]

    assert paths
    assert all(path.startswith("/api") for path in paths)


def _fake_layout(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> tuple[Path, Path]:
    """A fake `<root>/src/backend/integrate_ui` package dir; returns (bundled web_dist, checkout dist)."""
    package = tmp_path / "src" / "backend" / "integrate_ui"
    package.mkdir(parents=True)
    monkeypatch.setattr(web_ui, "_PACKAGE_DIR", package)
    return package / "web_dist", tmp_path / "src" / "web" / "dist"


def _make_dist(root: Path) -> None:
    root.mkdir(parents=True)
    (root / "index.html").write_text("<html/>")


def test_find_web_dist_finds_the_bundled_web_dist(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    bundled, _ = _fake_layout(tmp_path, monkeypatch)
    _make_dist(bundled)

    assert find_web_dist() == bundled


def test_find_web_dist_prefers_bundled_over_checkout_dist(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    bundled, checkout = _fake_layout(tmp_path, monkeypatch)
    _make_dist(bundled)
    _make_dist(checkout)

    assert find_web_dist() == bundled


def test_find_web_dist_falls_back_to_checkout_dist(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    _, checkout = _fake_layout(tmp_path, monkeypatch)
    _make_dist(checkout)

    assert find_web_dist() == checkout


def test_find_web_dist_is_none_without_index_html(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    bundled, checkout = _fake_layout(tmp_path, monkeypatch)
    bundled.mkdir()  # a directory without index.html does not count
    assert find_web_dist() is None

    _make_dist(checkout)
    checkout.joinpath("index.html").unlink()
    assert find_web_dist() is None


@pytest.mark.parametrize(
    "url",
    ["/" + "a" * 5000, "/" + "a" * 300, "/assets/" + "a" * 300, "/x/" + "a" * 300 + "/y"],
    ids=["5000-chars", "300-char-segment", "300-char-asset", "300-char-inner-segment"],
)
def test_very_long_path_is_not_a_server_error(client: TestClient, url: str):
    response = client.get(url)

    assert response.status_code < 500
    assert SECRET not in response.text
    if not url.startswith("/assets/"):
        assert "UI-SHELL" in response.text
