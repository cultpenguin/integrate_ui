"""The native 3D viewer (ADR-0012, owner decision 2026-11-19): a pyvistaqt window with the library's own
`plot_voronoi_3d` / `plot_voronoi_slices`, drawn from the columns of a finished voronoi3d job (the same columns as the
3D tab and the `.vtu` export) with the view of the 3D tab (`Voronoi3dViewState`).

`open_viewer` (server side) copies the columns and the view into a private folder and starts this module as its own
process, detached from the server: the window lives until the user closes it, and the folder goes with it. `main`
(the viewer process) imports `integrate`, which is why this module is in the adapter (AGENT.md rule 3). No science
here: `voronoi_columns_to_grid`, `plot_voronoi_3d` and `plot_voronoi_slices` are the library's.
"""

import importlib.util
import json
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path
from typing import Any

COLUMNS = "columns.npz"
VIEW = "view.json"
LOG = "viewer.log"


class NativeViewerMissing(RuntimeError):
    """PySide6 or pyvistaqt is not installed (`uv sync --extra desktop`)."""


class NoDisplay(RuntimeError):
    """The server runs where no window can be shown (no display)."""


def available() -> bool:
    return all(importlib.util.find_spec(m) is not None for m in ("PySide6", "pyvistaqt"))


def has_display() -> bool:
    if sys.platform.startswith("linux"):
        return bool(os.environ.get("DISPLAY") or os.environ.get("WAYLAND_DISPLAY"))
    return True


def open_viewer(columns: Path, view: dict[str, Any], title: str) -> None:
    """Start a viewer window on the columns file `columns` with the view `view` (NativeViewerMissing, NoDisplay)."""
    if not available():
        raise NativeViewerMissing("the native viewer is not installed")
    if not has_display():
        raise NoDisplay("no display")
    private = Path(tempfile.mkdtemp(prefix="integrate-ui-view3d-"))
    try:
        try:  # the job's file is never changed: a hard link saves copying large columns
            os.link(columns, private / COLUMNS)
        except OSError:
            shutil.copyfile(columns, private / COLUMNS)
        (private / VIEW).write_text(json.dumps({"view": view, "title": title}))
        with (private / LOG).open("wb") as log:
            subprocess.Popen(
                [sys.executable, "-m", "integrate_ui.adapter.native_view", str(private)],
                stdin=subprocess.DEVNULL,
                stdout=log,
                stderr=log,
                cwd=private,
                start_new_session=True,  # the window outlives a stopped server
            )
    except Exception:
        shutil.rmtree(private, ignore_errors=True)
        raise


def _camera(view: dict[str, Any]) -> list[list[float]] | None:
    """The web's camera (true elevations) in the exaggerated scene of pyvista (see the view state's docs)."""
    camera = view.get("camera_position")
    if not camera:
        return None
    z_scale = float(view["z_scale"])
    position, focal, up = ([float(v) for v in p] for p in camera)
    return [
        [position[0], position[1], position[2] * z_scale],
        [focal[0], focal[1], focal[2] * z_scale],
        up,
    ]


def show(columns_file: Path, view: dict[str, Any], title: str) -> None:
    """Build the grid and draw it into a pyvistaqt BackgroundPlotter; returns when the window is closed."""
    import integrate as ig
    from pyvistaqt import BackgroundPlotter

    from integrate_ui.adapter.results_io import read_voronoi_columns

    grid = ig.voronoi_columns_to_grid(read_voronoi_columns(columns_file))
    plotter = BackgroundPlotter(title=f"{title} - integrate-ui native 3D", window_size=(1400, 950))
    z_scale = float(view["z_scale"])
    slices = view["slices"]
    cuts = {axis: slices[axis]["pos"] if slices[axis]["on"] else None for axis in ("x", "y", "z")}
    any_cut = any(v is not None for v in cuts.values())
    if view["show_volume"] or not any_cut:
        ig.plot_voronoi_3d(
            grid,
            threshold=list(view["threshold"]),
            opacity_out=float(view["opacity_out"]),
            z_scale=z_scale,
            title=title,
            plotter=plotter,
        )
    if any_cut:
        # the title is on the plot already when the volume is drawn
        shown = "" if view["show_volume"] else title
        ig.plot_voronoi_slices(grid, z_scale=z_scale, title=shown, plotter=plotter, **cuts)
    camera = _camera(view)
    if camera is not None:
        plotter.camera_position = camera
    else:
        plotter.view_isometric()
    plotter.app.exec()


def main(argv: list[str]) -> int:
    if len(argv) != 1:
        print("usage: native_view <private dir>", file=sys.stderr)
        return 2
    private = Path(argv[0])
    try:
        spec = json.loads((private / VIEW).read_text())
        show(private / COLUMNS, spec["view"], str(spec["title"]))
    finally:
        shutil.rmtree(private, ignore_errors=True)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
