"""GET /api/health reports app liveness and the state of the INTEGRATE library."""

import pytest
from fastapi.testclient import TestClient
from integrate_ui import __version__
from integrate_ui.api.app import create_app


def test_health_ok():
    response = TestClient(create_app(), base_url="http://localhost").get("/api/health")

    assert response.status_code == 200
    body = response.json()
    assert body["status"] == "ok"
    assert body["app_version"] == __version__
    assert body["library"]["status"] == "ok"
    assert body["library"]["version"] == "1.0.0"


@pytest.mark.usefixtures("library_import_fails")
def test_health_survives_library_failure():
    response = TestClient(create_app(), base_url="http://localhost").get("/api/health")

    assert response.status_code == 200
    body = response.json()
    assert body["status"] == "ok"
    assert body["library"]["status"] == "unavailable"
    assert "jax missing" in body["library"]["error"]
