"""Tests for tools/gen_api.py: the deterministic OpenAPI snapshot that feeds the generated TS client."""

import json
import subprocess
import sys
from pathlib import Path

from integrate_ui.api.app import create_app

from tools import gen_api
from tools.gen_api import dump_openapi, main

REPO = Path(__file__).resolve().parents[2]


def test_dump_is_deterministic(tmp_path: Path):
    first, second = tmp_path / "a.json", tmp_path / "b.json"

    dump_openapi(first)
    dump_openapi(second)

    assert first.read_bytes() == second.read_bytes()
    expected = json.dumps(create_app().openapi(), indent=2, sort_keys=True) + "\n"
    assert first.read_text(encoding="utf-8") == expected


def test_check_detects_drift(tmp_path: Path):
    out = tmp_path / "openapi.json"
    dump_openapi(out)
    assert main(["--out", str(out), "--check"]) == 0

    drifted = out.read_text(encoding="utf-8").replace('"integrate-ui"', '"renamed"')
    out.write_text(drifted, encoding="utf-8")

    assert main(["--out", str(out), "--check"]) == 1
    assert out.read_text(encoding="utf-8") == drifted  # --check never rewrites the file


def test_check_fails_when_snapshot_is_missing(tmp_path: Path):
    out = tmp_path / "missing" / "openapi.json"

    assert main(["--out", str(out), "--check"]) == 1
    assert not out.exists()


def test_main_writes_snapshot(tmp_path: Path):
    out = tmp_path / "nested" / "openapi.json"

    assert main(["--out", str(out)]) == 0

    assert out.read_text(encoding="utf-8").endswith("}\n")
    assert main(["--out", str(out), "--check"]) == 0


def test_default_output_is_the_web_snapshot():
    assert gen_api.DEFAULT_OUT == REPO / "src" / "web" / "openapi.json"


def test_contains_health_path(tmp_path: Path):
    out = tmp_path / "openapi.json"
    dump_openapi(out)

    spec = json.loads(out.read_text(encoding="utf-8"))

    assert "/api/health" in spec["paths"]
    assert "HealthResponse" in spec["components"]["schemas"]


def test_generation_does_not_import_the_library():
    code = (
        "import sys; from tools.gen_api import render_openapi; render_openapi(); "
        "assert 'integrate' not in sys.modules, 'integrate was imported'"
    )
    result = subprocess.run(
        [sys.executable, "-c", code], check=False, capture_output=True, text=True, cwd=REPO
    )
    assert result.returncode == 0, result.stderr
