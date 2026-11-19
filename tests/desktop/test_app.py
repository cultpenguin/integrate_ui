"""The desktop launcher (src/desktop, ADR-0017): the backend child it starts, without opening a window."""

import json
import urllib.request

import pytest

app = pytest.importorskip("integrate_ui_desktop.app")


def test_the_backend_child_starts_on_loopback_answers_and_stops(tmp_path):
    process, url = app.start_backend(str(tmp_path), read_only=True)
    try:
        assert url.startswith("http://127.0.0.1:")
        with urllib.request.urlopen(f"{url}/api/health", timeout=5) as response:
            assert json.load(response)["status"] == "ok"
        with urllib.request.urlopen(f"{url}/api/project", timeout=5) as response:
            assert json.load(response)["can_save"] is False  # --read-only reached the backend
    finally:
        app.stop_backend(process)
    assert process.poll() is not None


def test_a_backend_that_cannot_start_is_reported(tmp_path):
    with pytest.raises(RuntimeError, match="the backend did not start"):
        app.start_backend(str(tmp_path / "missing"), read_only=False)


def test_the_serving_line_is_recognised():
    line = "integrate-ui serving on http://127.0.0.1:43123\n"
    assert app.SERVING.search(line).group(1) == "http://127.0.0.1:43123"
