# ADR-0017: Qt desktop window around the one UI, and the native 3D viewer

## Context

On 2026-11-19 the owner asked for "a Qt desktop version that can do Explore and 3D". Three readings were offered with
previews: (a) a Qt window around the same web UI plus a native pyvistaqt 3D viewer (ADR-0012), (b) the Qt window only,
(c) a second, fully native Qt UI. The owner chose **(a)**. ADR-0001 (one UI codebase) stands; (c) was not chosen.

## Decision

1. **Desktop shell = PySide6 Qt WebEngine** (`src/desktop/integrate_ui_desktop`, entry `integrate-ui-desktop
   [FOLDER] [--read-only]`). It replaces ADR-0004's choice of pywebview (whose Qt backend was already the fallback):
   Qt ships its own Chromium, the engine the WebGL/vtk.js views are tested with. The shell starts `integrate-ui serve
   --host 127.0.0.1 --port 0` as a child, reads the printed URL, waits for `/api/health`, shows the page; the child
   ends with the window (Linux: also on a kill, `PR_SET_PDEATHSIG`). Downloads use a native save dialog; the page's
   full screen fills the screen. The shell imports neither `integrate` nor the backend (rule 3).
2. **ADR-0012 is accepted** with one change of entry point: "Open in native viewer" in the 3D tab posts the tab's
   view state (`Voronoi3dViewState`, now a backend model as ADR-0012 asked) to `POST /api/jobs/{id}/native-view`;
   the server opens a pyvistaqt `BackgroundPlotter` in its own process on the columns of that finished voronoi3d job
   (the same columns as the tab and the `.vtu`), drawn by the library's `voronoi_columns_to_grid`, `plot_voronoi_3d`
   and `plot_voronoi_slices`. It works from the desktop window and from a browser on a local server. The
   `integrate-ui view3d` command of ADR-0012 is not built yet.
3. **Optional install:** extra `desktop` = `PySide6` (LGPL) + `pyvistaqt` (MIT): `uv sync --extra desktop`. The web
   app never needs it (rule 13: nothing GPL).

## Consequences

- One UI still: Explore, 3D and Decision in the desktop window are the web code. New views reach the desktop at once.
- The native viewer is a second renderer of the 3D view only, kept in step by the shared view state and the
  library's own plot functions (no science in the app). The uncertainty transparency (an app option) is not drawn
  natively; resolution is the build's (stride), as in the tab.
- Windows installer (2026-11-19, `src/desktop/packaging/windows`, built and smoke-tested in `windows.yml`): a
  standalone Python with the trimmed runtime set (no jax, no GA-AEM), per-user Inno Setup. Not code-signed yet.
- Not done: macOS/Linux installers, Windows/macOS child lifetime (ADR-0004 notes), the `view3d` CLI, a
  golden test web vs native on one fixture.

## Status

Accepted, 2026-11-19 (owner's choice (a) in the session). Supersedes ADR-0004's engine choice; accepts ADR-0012.
