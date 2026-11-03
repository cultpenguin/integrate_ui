# ADR-0011: 3D posterior view with vtk.js, prisms built in the browser

## Context

The owner asked (2026-11-02) for a tool that shows a POSTERIOR statistic as a 3D volume, with
transparency and thresholding, and with interactive slices through it. The method comes from
`integrate_module_experimental/marokko/marokko_inversion_multiple_height.py`:
- every sounding gets its 2D Voronoi cell (shapely), clipped to a square of half-width `r_max`;
- the cell is extruded below the surface elevation along the depth grid of the prior;
- each prism is built from VTK wedges into a `pyvista.UnstructuredGrid`.

The owner made four decisions:
1. the Voronoi code goes upstream into `integrate_plot.py`;
2. the web renders with vtk.js;
3. the prisms are shown exactly, not resampled to voxels;
4. a native pyvistaqt viewer follows later (ADR-0012).

ADR-0005 chose a small custom WebGL2 layer for the 2D Tier-2 views. It said nothing about 3D, and PLAN.md
§88 left "three.js or vtk.js for 3-D later" open.

Measurement on a real file (66,870 soundings × 126 layers, Marokko; 2026-11-02, this machine), every 5th
sounding and every 2nd layer:

| Step | Size | Time |
|---|---|---|
| upstream grid | 5.0 M wedges | 2.0 s |
| `grid.threshold(...).extract_surface().triangulate()` | 5.3 M triangles (about 100 MB as float32) | 1.3 s |
| `grid.slice(normal='x')` | 18k polygons | 0.08 s |

Neighbouring prisms hang from different terrain elevations, so their side faces do not line up. The
surface therefore keeps nearly every lateral face. Thresholding on the server would send about 100 MB per
slider move. Merging the in-range layers of a column into one tall prism cuts the triangles about tenfold,
to about 0.5 M.

## Decision

The 3D view draws the exact Voronoi prisms with **vtk.js** (`@kitware/vtk.js`, BSD-3-Clause, pinned to an
exact version at least two weeks old). It is loaded with a dynamic `import()`, so it only enters the bundle
of the 3D tab. The geometry is built **in the browser** from compact column data:
- Upstream adds `ig.post_to_voronoi_columns()`. It returns:
  - the cell polygons and sounding locations
  - the surface elevations and the layer depths
  - the values (`[columns, layers]`)
  - the colour limits and colormap
- `ig.voronoi_columns_to_grid()` turns columns into the pyvista grid, and `ig.post_to_voronoi_grid()`
  composes the two.
- The backend computes the columns in a job (`kind: "voronoi3d"`). It sends them once as raw little-endian
  blocks (ADR-0007), with the coordinates relative to a float64 origin. On Marokko at stride 5 that is
  about 4 MB as float32.
- The browser builds triangles for threshold, opacity and axis-aligned x/y/z slices. Consecutive in-range
  layers of a column are merged. No server round trip is needed, so a slider moves within the < 100 ms
  budget (AGENT.md §6).
- The `.vtu` export is the hand-off to ParaView, pyvista and the later native viewer. It is a job of its own
  (`voronoi3d_vtu`): a worker process runs `ig.voronoi_columns_to_grid` on the stored columns and saves the
  file, with an estimate, cancel and a cap set by memory (about 450 bytes per wedge at peak; 25 M wedges,
  lower on small machines).

This is a Tier-2 view. Its golden reference is the upstream grid: the same cells, values and colours as
`ig.plot_voronoi_3d` / `ig.plot_voronoi_slices`. `tests/golden/voronoi3d/` holds the pyvista result of
`grid.threshold` / `grid.slice` on a fixture, and `src/web/src/viz/voronoi3d/golden.test.ts` checks the
browser geometry against it.

The see-through (outside the range) group is drawn as surfaces, not as every internal wall: pyvista's
`plot_voronoi_3d` draws all walls of the transparent cells, which looks nearly solid at low opacity. The
opaque group and the slices are identical to pyvista.

ADR-0005 still holds for the 2D views. vtk.js is used only for 3D.

## Consequences

- Interaction is instant. The server work is a sub-second library call plus one transfer.
- The browser holds the prism geometry code: a column is cut by a threshold range or an axis plane. That is
  geometry of already-computed arrays, not science. Golden tests keep it identical to pyvista.
- Bundle: vtk.js is large (about 15 MB unpacked). It loads only when the 3D tab opens, and only the modules
  used are imported.
- The full resolution of large surveys (here 8.4 M layer cells, 34 MB) is possible but heavy. The job
  estimate suggests a stride that keeps the layer cells ≤ 1.5 M.
- The column form is the shared contract for any future 3D viewer, and the `.vtu` is its file form.

## Status

Proposed, 2026-11-02. It becomes Accepted when the 3D tab passes its tests and the manual check on the
Marokko file: threshold, opacity and slices must update without a server request, and the same cells must
show as in `ig.plot_voronoi_3d`.
