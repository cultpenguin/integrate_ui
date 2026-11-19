# ADR-0012: Native pyvista (Qt) viewer for the 3D posterior view

## Context

ADR-0001 and PLAN.md dropped Qt and other Python-only UIs, so that UIs do not drift apart (an AGENT.md
anti-goal). ADR-0004 plans Qt only as an optional window that hosts the same web UI. On 2026-11-02 the
owner asked for the 3D posterior view (ADR-0011) to become available later as a **native pyvistaqt
viewer** as well: native VTK rendering, large grids, and ParaView-like interaction on the desktop.

## Decision

Allow one native viewer, limited to the 3D view, on these terms:
1. **No science of its own.** It renders `ig.voronoi_columns_to_grid(...)` (or a `.vtu` from the web
   export) with the upstream `ig.plot_voronoi_3d` / `ig.plot_voronoi_slices`. It passes a
   `pyvistaqt.BackgroundPlotter` as `plotter=`.
2. **One view state.** The web and Qt read and write the same view-state JSON, defined once as a pydantic
   model and its JSON Schema. Its fields are named like the upstream kwargs: `threshold`, `opacity_out`,
   `z_scale`, `x`, `y`, `z`, `show_volume`, camera.
3. **Entry points.** `integrate-ui view3d <POST.h5 | grid.vtu> [--state view.json]`, and later an
   "Open in pyvista" action in the desktop shell.
4. **Optional install.** It ships as the extra `integrate-ui[qt]` (`pyvistaqt`, `PySide6`, both LGPL or
   MIT-compatible, not bundled by default) and is never required by the web app.

This narrows the "Qt dropped" lines of ADR-0001 and PLAN.md to: no general Qt UI. It does not reverse them.

## Consequences

- Desktop users get native 3D at full resolution. The web stays the main UI.
- There are two renderers of one view. The shared upstream functions, the shared view state and a golden
  test on the same fixture keep them in step.
- The Qt viewer is built after the web 3D tab (ADR-0011) is accepted.

## Status

Accepted 2026-11-19 by ADR-0017 (entry point: "Open in native viewer" + `POST /api/jobs/{id}/native-view`;
the `view3d` CLI is not built yet). Originally Proposed, 2026-11-02. It was to become Accepted when the owner approved the terms above
and the `view3d` command opens the fixture with the state written by the web tab.
