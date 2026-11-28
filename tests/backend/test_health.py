"""GET /api/health reports app liveness and the state of the INTEGRATE library."""

from collections.abc import Callable

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from integrate_ui import __version__


def test_health_ok(make_app: Callable[..., FastAPI], make_client: Callable[..., TestClient]):
    response = make_client(make_app()).get("/api/health")

    assert response.status_code == 200
    body = response.json()
    assert body["status"] == "ok"
    assert body["app_version"] == __version__
    assert body["library"]["status"] == "ok"
    assert body["library"]["version"] == "1.0.3"


@pytest.mark.usefixtures("library_import_fails")
def test_health_survives_library_failure(
    make_app: Callable[..., FastAPI], make_client: Callable[..., TestClient]
):
    response = make_client(make_app()).get("/api/health")

    assert response.status_code == 200
    body = response.json()
    assert body["status"] == "ok"
    assert body["library"]["status"] == "unavailable"
    assert "jax missing" in body["library"]["error"]
