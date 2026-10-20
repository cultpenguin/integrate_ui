"""The release wheel carries the built UI (no Node/npm for end users); a missing dist never breaks a build."""

import os
import shutil
import subprocess
import sys
import zipfile
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[2]
DIST_INDEX = REPO / "src" / "web" / "dist" / "index.html"
MAX_FILE_BYTES = 5 * 1024 * 1024
# Everything a wheel build reads, copied into a throwaway tree for the "no dist" build.
BUILD_INPUTS = ("pyproject.toml", "README.md", "LICENSE", "tools/hatch_build.py")
REQUIRE = "INTEGRATE_UI_REQUIRE_WEB_DIST"
MISSING_MSG = "src/web/dist/index.html missing"
# Run in a subprocess whose sys.path starts with the unzipped wheel: proves the installed layout and
# `find_web_dist()` agree, and that the unzipped package (not the editable repo install) was imported.
FIND_IN_SITE = (
    "import sys; sys.path.insert(0, sys.argv[1]); "
    "import integrate_ui; from integrate_ui.api.web_ui import find_web_dist; "
    "print(integrate_ui.__file__); print(find_web_dist())"
)


def _build(args: list[str], project: Path, out: Path, env_extra: dict[str, str] | None = None):
    """Run `uv build` on `project` with an explicit environment (os.environ is never mutated)."""
    env = {k: v for k, v in os.environ.items() if k != REQUIRE}
    env.update(env_extra or {})
    return subprocess.run(
        ["uv", "build", *args, "-o", str(out), str(project)],
        check=False,
        capture_output=True,
        text=True,
        timeout=120,
        env=env,
    )


def _build_wheel(project: Path, out: Path, env_extra: dict[str, str] | None = None) -> Path:
    result = _build(["--wheel"], project, out, env_extra)
    assert result.returncode == 0, result.stdout + result.stderr
    (wheel,) = out.glob("*.whl")
    return wheel


def _copy_project(tmp_path: Path, *, with_dist: bool) -> Path:
    """A throwaway tree with everything a build reads; the real src/web/dist is never touched."""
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
    if with_dist:
        dist = project / "src" / "web" / "dist"
        (dist / "assets").mkdir(parents=True)
        (dist / "index.html").write_text("<html>UI</html>")
        (dist / "assets" / "app.js").write_text("console.log(1)")
    else:
        assert not (project / "src" / "web").exists()
    return project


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

    site = tmp_path / "site"
    with zipfile.ZipFile(wheel) as zf:
        zf.extractall(site)
    env = {k: v for k, v in os.environ.items() if k not in ("PYTHONPATH", "PYTHONHOME")}
    result = subprocess.run(
        [sys.executable, "-c", FIND_IN_SITE, str(site)],
        check=False,
        capture_output=True,
        text=True,
        timeout=60,
        cwd=tmp_path,
        env=env,
    )
    assert result.returncode == 0, result.stdout + result.stderr
    package_file, found = result.stdout.splitlines()
    assert Path(package_file).is_relative_to(site), f"imported {package_file}, not the wheel"
    assert Path(found) == site / "integrate_ui" / "web_dist"
    assert (Path(found) / "index.html").is_file()


def test_wheel_carries_the_docs_initializer_but_not_swagger_ui(tmp_path: Path):
    """Our one-file initializer ships; the Swagger UI files come from the `swagger-ui-bundle` dependency."""
    project = _copy_project(tmp_path, with_dist=False)
    wheel = _build_wheel(project, tmp_path / "out")
    with zipfile.ZipFile(wheel) as zf:
        names = zf.namelist()
        metadata = zf.read(next(n for n in names if n.endswith(".dist-info/METADATA"))).decode()
    assert "integrate_ui/api/docs_assets/swagger-initializer.js" in names
    assert "Requires-Dist: swagger-ui-bundle" in metadata
    assert not [n for n in names if "swagger-ui-bundle" in n or n.endswith("swagger-ui.css")]


def test_wheel_builds_without_dist(tmp_path: Path):
    project = _copy_project(tmp_path, with_dist=False)
    wheel = _build_wheel(project, tmp_path / "out")
    with zipfile.ZipFile(wheel) as zf:
        names = zf.namelist()
    assert "integrate_ui/__init__.py" in names
    assert not [n for n in names if "web_dist" in n]


@pytest.mark.parametrize("value", ["1", "true", "YES"])
def test_require_web_dist_fails_wheel_build_without_dist(tmp_path: Path, value: str):
    project = _copy_project(tmp_path, with_dist=False)
    result = _build(["--wheel"], project, tmp_path / "out", {REQUIRE: value})
    output = result.stdout + result.stderr
    assert result.returncode != 0, output
    assert MISSING_MSG in output
    assert "npm --prefix src/web run build" in output
    assert "uv build --wheel" in output


def test_require_web_dist_fails_plain_uv_build_without_dist(tmp_path: Path):
    """Plain `uv build` builds the wheel from an sdist (which has no git-ignored dist): it must fail loudly."""
    project = _copy_project(tmp_path, with_dist=False)
    result = _build([], project, tmp_path / "out", {REQUIRE: "1"})
    assert result.returncode != 0, result.stdout + result.stderr
    assert MISSING_MSG in result.stdout + result.stderr


@pytest.mark.parametrize("value", ["", "0", "false", "no"])
def test_falsy_require_value_keeps_missing_dist_tolerated(tmp_path: Path, value: str):
    project = _copy_project(tmp_path, with_dist=False)
    wheel = _build_wheel(project, tmp_path / "out", {REQUIRE: value})
    with zipfile.ZipFile(wheel) as zf:
        assert not [n for n in zf.namelist() if "web_dist" in n]


def test_require_web_dist_with_dist_bundles_ui(tmp_path: Path):
    project = _copy_project(tmp_path, with_dist=True)
    wheel = _build_wheel(project, tmp_path / "out", {REQUIRE: "1"})
    with zipfile.ZipFile(wheel) as zf:
        names = zf.namelist()
    assert "integrate_ui/web_dist/index.html" in names
    assert "integrate_ui/web_dist/assets/app.js" in names


def test_require_web_dist_does_not_affect_sdist(tmp_path: Path):
    project = _copy_project(tmp_path, with_dist=False)
    result = _build(["--sdist"], project, tmp_path / "out", {REQUIRE: "1"})
    assert result.returncode == 0, result.stdout + result.stderr
