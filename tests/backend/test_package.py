"""Smoke test: the package and the pinned upstream library are importable."""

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
    assert pyproject["project"]["version"] == "0.2.2"

    import integrate  # noqa: F401

    # Contract: the installed library is at least 1.0.0, whether it came from the local path
    # source or from a git install. Never assert on the checkout directory name.
    installed = version("integrate-module")
    assert _release_tuple(installed) >= MIN_LIBRARY_VERSION, installed
