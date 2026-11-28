"""Smoke test of an installed copy (ADR-0017), run with the INSTALLED Python:

    "<install dir>\\python\\python.exe" smoke.py <fixtures module dir>

Builds a small posterior (tests/backend/h5_fixtures.py, h5py and numpy only), starts the backend the way the desktop
window does, and checks Explore (summary, map), a 3D build (voronoi3d job: pyvista, shapely) and a Decision question
(query job) end to end. Also checks that the trimmed package set is what was meant: no jax, no GA-AEM, and that
the icon the shortcuts and the uninstall entry point at (integrate-ui.iss, AppIcon) is where the script says.
"""

import importlib.util
import json
import sys
import tempfile
import time
import urllib.request
from pathlib import Path


def call(url: str, body: dict | None = None) -> dict:
    data = None if body is None else json.dumps(body).encode()
    request = urllib.request.Request(url, data=data, headers={"content-type": "application/json"})
    with urllib.request.urlopen(request, timeout=120) as response:  # loopback only
        return json.loads(response.read())


def finish(base: str, body: dict) -> dict:
    job = call(f"{base}/api/jobs", body)
    end = time.monotonic() + 600
    while time.monotonic() < end:
        status = call(f"{base}/api/jobs/{job['id']}")
        if status["state"] in ("done", "failed", "cancelled"):
            return status
        time.sleep(0.5)
    raise SystemExit(f"{body['kind']} job did not finish")


# integrate-ui.iss, AppIcon: {app}\python\Lib\site-packages\integrate_ui_desktop\resources\integrate-ui.ico
ICON = (
    Path(sys.executable).parent
    / "Lib"
    / "site-packages"
    / "integrate_ui_desktop"
    / "resources"
    / "integrate-ui.ico"
)


def main() -> int:
    assert ICON.is_file(), f"the shortcut icon is not where integrate-ui.iss expects it: {ICON}"
    for absent in ("jax", "jaxlib", "gaaem", "simpeg"):
        if importlib.util.find_spec(absent) is not None:
            raise SystemExit(f"{absent} is installed but should not be")
    sys.path.insert(0, sys.argv[1])
    import h5_fixtures as fx
    from integrate_ui_desktop.app import start_backend, stop_backend

    root = Path(tempfile.mkdtemp(prefix="integrate-ui-smoke-"))
    fx.make_voronoi_trio(root)
    process, base = start_backend(str(root), read_only=True)
    try:
        assert call(f"{base}/api/health")["library"]["status"] == "ok", "the library does not load"
        summary = call(f"{base}/api/project/explore/summary?path=post.h5")
        assert summary["n_soundings"] == fx.VORONOI_N, summary
        with urllib.request.urlopen(
            f"{base}/api/project/explore/map?path=post.h5&model=1&stat=Median&layer=0"
        ) as r:
            assert r.status == 200 and len(r.read()) > 0
        with urllib.request.urlopen(f"{base}/") as r:
            assert b'<div id="root">' in r.read(), "the built UI is not served"
        view3d = finish(
            base, {"kind": "voronoi3d", "path": "post.h5", "model": 1, "stat": "Median"}
        )
        assert view3d["state"] == "done", view3d
        constraint = {
            "im": 1,
            "value_comparison": ">",
            "value_threshold": 50.0,
            "thickness_mode": "cumulative",
            "thickness_comparison": ">",
            "thickness_threshold": 1.0,
            "negate": False,
        }
        query = finish(
            base, {"kind": "query", "path": "post.h5", "query": {"constraints": [constraint]}}
        )
        assert query["state"] == "done", query
    finally:
        stop_backend(process)
    print("smoke test passed: UI served, Explore, 3D build and a question work")
    return 0


if __name__ == "__main__":
    sys.exit(main())
