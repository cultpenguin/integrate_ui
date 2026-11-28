"""The desktop launcher (src/desktop, ADR-0017): the backend child it starts, without opening a window."""

import json
import re
import urllib.request
from pathlib import Path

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


ROOT = Path(__file__).resolve().parents[2]
ISS = ROOT / "src" / "desktop" / "packaging" / "windows" / "integrate-ui.iss"
PACKAGE = ROOT / "src" / "desktop" / "integrate_ui_desktop"  # what the wheel ships (pyproject)


def test_the_logo_and_the_windows_icon_ship_in_the_package():
    assert app.ICON.is_file() and app.ICON.is_relative_to(PACKAGE)
    assert app.ICON.read_bytes()[:8] == b"\x89PNG\r\n\x1a\n"
    image = pytest.importorskip("PIL.Image")
    with image.open(app.RESOURCES / "integrate-ui.ico") as ico:
        assert ico.format == "ICO"
        assert {16, 32, 48, 256} <= {w for w, h in ico.info["sizes"]}


def test_the_installer_uses_the_icon_of_the_package():
    text = ISS.read_text()
    setup_icon = re.search(r"^SetupIconFile=(.+)$", text, re.MULTILINE).group(1).strip()
    resolved = (ISS.parent / setup_icon.replace("\\", "/")).resolve()
    assert resolved == app.RESOURCES / "integrate-ui.ico"
    installed = re.search(r'^#define AppIcon "(.+)"$', text, re.MULTILINE).group(1)
    # build.py installs the wheel into {app}\python; on Windows its purelib is Lib\site-packages
    assert installed == (
        r"{app}\python\Lib\site-packages\integrate_ui_desktop\resources\integrate-ui.ico"
    )
    assert "UninstallDisplayIcon={#AppIcon}" in text
    icons = [line for line in text.splitlines() if line.startswith('Name: "{auto')]
    assert len(icons) == 2 and all('IconFilename: "{#AppIcon}"' in line for line in icons)


def test_a_missing_icon_file_is_not_fatal(monkeypatch, tmp_path):
    monkeypatch.setattr(app, "ICON", tmp_path / "missing.png")
    app._set_icon(object())  # returns before Qt is touched
    app._set_app_user_model_id()  # a no-op off Windows, best effort on it
