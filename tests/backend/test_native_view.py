# ruff: noqa: F811 - the fixtures `folder` and `opened` of test_jobs_voronoi3d are imported, then requested by name
"""The native 3D viewer (ADR-0012): `POST /api/jobs/{id}/native-view` and `adapter/native_view.py`.

No window is opened here: the route is tested with `open_viewer` recorded, `open_viewer` with the process start
recorded, and `show` with the library's plot functions and pyvistaqt replaced by recorders, so the mapping of the
view state onto `plot_voronoi_3d` / `plot_voronoi_slices` is checked exactly.
"""

import importlib
import json
import sys
import types
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from integrate_ui.adapter import native_view, results_io
from test_jobs_voronoi3d import (  # noqa: F401 - fixtures and helpers of the 3D jobs
    folder,
    opened,
    run,
)

ID = "0123456789abcdef"


def view(**kw: object) -> dict:
    state = {
        "kind": "integrate_ui.voronoi3d_view",
        "version": 1,
        "file": "post.h5",
        "grid": {
            "im": 1,
            "key": "Median",
            "stride": 1,
            "n_total": 48,
            "iz_step": 1,
            "z_max": None,
            "r_max": 150,
        },
        "threshold": [10.0, 200.0],
        "opacity_out": 0.1,
        "z_scale": 20.0,
        "show_volume": True,
        "slices": {
            "x": {"on": False, "pos": 1.0},
            "y": {"on": True, "pos": 2.0},
            "z": {"on": False, "pos": 3.0},
        },
    }
    return {**state, **kw}


@pytest.fixture
def recorded(monkeypatch: pytest.MonkeyPatch) -> list[tuple[Path, dict, str]]:
    calls: list[tuple[Path, dict, str]] = []
    monkeypatch.setattr(native_view, "open_viewer", lambda c, v, t: calls.append((c, v, t)))
    return calls


def test_the_route_opens_the_columns_of_a_done_build_with_the_view(
    opened: TestClient,
    recorded: list,
):
    job = run(opened)
    assert job["state"] == "done", job
    response = opened.post(f"/api/jobs/{job['id']}/native-view", json=view())
    assert response.status_code == 200 and response.json() == {"opened": True}
    columns, state, title = recorded[0]
    assert columns.name == "voronoi3d_columns.npz" and columns.is_file()
    assert state["threshold"] == [10.0, 200.0] and state["z_scale"] == 20.0
    assert title.startswith("post.h5: ")
    # the 3D tab's camera passes, the uncertainty option of the app is accepted (not drawn natively)
    camera = [[1.0, 2.0, 3.0], [4.0, 5.0, 6.0], [0.0, 0.0, 1.0]]
    more = view(
        camera_position=camera,
        uncertainty_opacity={"on": False, "stat": "LogStd", "range": [0.1, 1.0], "strength": 0.8},
    )
    assert opened.post(f"/api/jobs/{job['id']}/native-view", json=more).status_code == 200
    assert recorded[1][1]["camera_position"] == camera


def test_the_route_refuses_with_constant_texts(
    opened: TestClient,
    monkeypatch: pytest.MonkeyPatch,
):
    job = run(opened)
    url = f"/api/jobs/{job['id']}/native-view"
    monkeypatch.setattr(native_view, "available", lambda: False)
    response = opened.post(url, json=view())
    assert response.status_code == 409 and response.json() == {
        "detail": "the native viewer is not installed"
    }
    monkeypatch.setattr(native_view, "available", lambda: True)
    monkeypatch.setattr(native_view, "has_display", lambda: False)
    response = opened.post(url, json=view())
    assert response.status_code == 409 and response.json() == {
        "detail": "the server has no display"
    }
    assert opened.post(f"/api/jobs/{ID}/native-view", json=view()).status_code == 404
    for bad in (
        view(z_scale=0.5),
        view(threshold=[1.0]),
        view(kind="other"),
        view(extra=1),
        view(opacity_out=2.0),
    ):
        assert opened.post(url, json=bad).status_code == 422


def test_open_viewer_starts_its_own_process_on_a_private_copy(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    columns = tmp_path / "c.npz"
    columns.write_bytes(b"columns")
    started: list[dict] = []

    class Popen:
        def __init__(self, argv: list[str], **kw: object) -> None:
            started.append({"argv": argv, **kw})

    monkeypatch.setattr(native_view, "available", lambda: True)
    monkeypatch.setattr(native_view, "has_display", lambda: True)
    monkeypatch.setattr(native_view.subprocess, "Popen", Popen)
    native_view.open_viewer(columns, view(), "post.h5: M1 Median")
    argv = started[0]["argv"]
    assert argv[:3] == [sys.executable, "-m", "integrate_ui.adapter.native_view"]
    private = Path(argv[3])
    assert started[0]["start_new_session"] is True and started[0]["cwd"] == private
    assert (private / "columns.npz").read_bytes() == b"columns"
    spec = json.loads((private / "view.json").read_text())
    assert spec == {"view": view(), "title": "post.h5: M1 Median"}
    native_view.shutil.rmtree(private)


def test_show_maps_the_view_onto_the_library_calls(monkeypatch: pytest.MonkeyPatch):
    calls: list[tuple[str, tuple, dict]] = []
    ig = importlib.import_module("integrate")

    def recorder(name: str):
        def record(*args: object, **kw: object) -> object:
            calls.append((name, args, kw))
            return "GRID" if name == "voronoi_columns_to_grid" else None

        return record

    for name in ("voronoi_columns_to_grid", "plot_voronoi_3d", "plot_voronoi_slices"):
        monkeypatch.setattr(ig, name, recorder(name))
    monkeypatch.setattr(results_io, "read_voronoi_columns", lambda path: {"columns": str(path)})

    class Plotter:
        def __init__(self, **kw: object) -> None:
            self.kw = kw
            self.camera_position = None
            self.isometric = False
            self.app = types.SimpleNamespace(exec=lambda: calls.append(("exec", (), {})))

        def view_isometric(self) -> None:
            self.isometric = True

    plotters: list[Plotter] = []

    def make(**kw: object) -> Plotter:
        plotters.append(Plotter(**kw))
        return plotters[-1]

    monkeypatch.setitem(sys.modules, "pyvistaqt", types.SimpleNamespace(BackgroundPlotter=make))
    camera = [[1.0, 2.0, 3.0], [4.0, 5.0, 6.0], [0.0, 0.0, 1.0]]
    native_view.show(Path("c.npz"), view(camera_position=camera), "post.h5: M1 Median")
    names = [c[0] for c in calls]
    assert names == ["voronoi_columns_to_grid", "plot_voronoi_3d", "plot_voronoi_slices", "exec"]
    plotter = plotters[0]
    _, args, kw = calls[1]
    assert args == ("GRID",) and kw == {
        "threshold": [10.0, 200.0],
        "opacity_out": 0.1,
        "z_scale": 20.0,
        "title": "post.h5: M1 Median",
        "plotter": plotter,
    }
    _, args, kw = calls[2]
    assert args == ("GRID",) and kw == {
        "z_scale": 20.0,
        "title": "",
        "plotter": plotter,
        "x": None,
        "y": 2.0,
        "z": None,
    }
    # the web camera has true elevations: z of the position and the focal point times z_scale
    assert plotter.camera_position == [[1.0, 2.0, 60.0], [4.0, 5.0, 120.0], [0.0, 0.0, 1.0]]

    # volume off and no slice on: the volume is drawn anyway; no camera: isometric
    calls.clear()
    plotters.clear()
    off = {axis: {"on": False, "pos": 0.0} for axis in ("x", "y", "z")}
    native_view.show(Path("c.npz"), view(show_volume=False, slices=off), "t")
    assert [c[0] for c in calls] == ["voronoi_columns_to_grid", "plot_voronoi_3d", "exec"]
    assert plotters[0].isometric is True


def test_display_and_install_checks(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setattr(native_view.sys, "platform", "linux")
    monkeypatch.delenv("DISPLAY", raising=False)
    monkeypatch.delenv("WAYLAND_DISPLAY", raising=False)
    assert native_view.has_display() is False
    monkeypatch.setenv("WAYLAND_DISPLAY", "wayland-0")
    assert native_view.has_display() is True
    monkeypatch.setattr(native_view.importlib.util, "find_spec", lambda name: None)
    assert native_view.available() is False
