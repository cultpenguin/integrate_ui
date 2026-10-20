"""The release wheel carries the built UI (no Node/npm for end users); a missing dist never breaks a build."""

import shutil
import subprocess
import zipfile
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[2]
DIST_INDEX = REPO / "src" / "web" / "dist" / "index.html"
MAX_FILE_BYTES = 5 * 1024 * 1024
# Everything a wheel build reads, copied into a throwaway tree for the "no dist" build.
BUILD_INPUTS = ("pyproject.toml", "README.md", "LICENSE", "tools/hatch_build.py")


def _build_wheel(project: Path, out: Path) -> Path:
    result = subprocess.run(
        ["uv", "build", "--wheel", "--no-build-logs", "-o", str(out), str(project)],
        check=False,
        capture_output=True,
        text=True,
        timeout=120,
    )
    assert result.returncode == 0, result.stdout + result.stderr
    (wheel,) = out.glob("*.whl")
    return wheel


def test_wheel_contains_built_ui(tmp_path: Path):
    if not DIST_INDEX.is_file():
        pytest.skip("src/web/dist/index.html is absent: run `npm --prefix src/web run build` first")
    wheel = _build_wheel(REPO, tmp_path)
    with zipfile.ZipFile(wheel) as zf:
        infos = {i.filename: i for i in zf.infolist()}
    assert "integrate_ui/web_dist/index.html" in infos
    assets = [
        n for n in infos if n.startswith("integrate_ui/web_dist/assets/") and not n.endswith("/")
    ]
    assert assets, "integrate_ui/web_dist/assets/ has no files"
    too_big = {n: i.file_size for n, i in infos.items() if i.file_size > MAX_FILE_BYTES}
    assert not too_big, f"files over 5 MB in the wheel: {too_big}"


def test_wheel_builds_without_dist(tmp_path: Path):
    project = tmp_path / "project"
    project.mkdir()
    for name in BUILD_INPUTS:
        if (REPO / name).exists():
            (project / name).parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(REPO / name, project / name)
    shutil.copytree(
        REPO / "src" / "backend",
        project / "src" / "backend",
        ignore=shutil.ignore_patterns("__pycache__", "web_dist"),
    )
    assert not (project / "src" / "web").exists()
    wheel = _build_wheel(project, tmp_path / "out")
    with zipfile.ZipFile(wheel) as zf:
        names = zf.namelist()
    assert "integrate_ui/__init__.py" in names
    assert not [n for n in names if "web_dist" in n]
