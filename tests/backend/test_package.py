"""Smoke test: the package and the pinned upstream library are importable."""

import json
import re
import tomllib
from importlib.metadata import version
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
MIN_LIBRARY_VERSION = (1, 0, 0)


def _release_tuple(text: str) -> tuple[int, ...]:
    """Leading numeric release segment of a version string, e.g. '1.0.0.dev2' -> (1, 0, 0)."""
    match = re.match(r"\d+(?:\.\d+)*", text)
    assert match, f"unparseable version: {text!r}"
    return tuple(int(part) for part in match.group().split("."))


def test_version_and_library_importable():
    import integrate_ui

    # one source: pyproject's static `version`, read back through the installed metadata
    assert integrate_ui.__version__ == version("integrate-ui")
    pyproject = tomllib.loads((REPO_ROOT / "pyproject.toml").read_text(encoding="utf-8"))
    app_version = pyproject["project"]["version"]
    # No hard-coded number here (a version bump must not break this test): a plain release X.Y.Z, the same in the
    # installed metadata and in the committed API contract (tools/gen_api.py writes it into openapi.json).
    assert re.fullmatch(r"\d+\.\d+\.\d+", app_version), app_version
    assert app_version == integrate_ui.__version__
    contract = json.loads((REPO_ROOT / "src" / "web" / "openapi.json").read_text(encoding="utf-8"))
    assert contract["info"]["version"] == app_version, "run: uv run python tools/gen_api.py"

    import integrate  # noqa: F401

    # Contract: the installed library is at least 1.0.0, whether it came from the local path
    # source or from a git install. Never assert on the checkout directory name.
    installed = version("integrate-module")
    assert _release_tuple(installed) >= MIN_LIBRARY_VERSION, installed
