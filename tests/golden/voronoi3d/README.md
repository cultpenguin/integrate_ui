# Golden reference: 3D Voronoi view

ADR-0011 makes the browser build the Voronoi prisms of the 3D tab itself
(`src/web/src/viz/voronoi3d/geometry.ts`, `slices.ts`). This folder holds the reference those builders are
compared with: the upstream grid, thresholded and sliced by pyvista.

| File | What it is |
|---|---|
| `make_reference.py` | Generator. It writes a synthetic DATA / PRIOR / POST trio to a temporary folder and calls `ig.post_to_voronoi_columns(post, r_max=30)` and `ig.voronoi_columns_to_grid`. Then it runs `grid.threshold` and `grid.slice` with `compute_cell_sizes`. |
| `reference.json` | Output, about 34 KB, deterministic. |
| `test_reference.py` | Pytest. It regenerates the reference in memory and compares it with the committed file. It also runs sanity checks. |

## The case

- 48 soundings on a jittered 8 x 6 grid with 40 m spacing, at UTM-size coordinates. `r_max` is 30 m, so the
  outer cells are clipped by the square.
- The surface elevation ranges from 25 m to 57 m, so neighbouring prisms hang at different heights.
- There are 8 irregular layers (tops 0, 2, 4.5, 8, 12.5, 18, 25, 33 m). The last one is 8 m thick.
- Some soundings are NaN below the DOI.
- Sounding 20 has a NaN gap in layer 3.
- Sounding 29 is NaN everywhere, so it has no column. From sounding 30 on, the column index is not the
  sounding index. `columns.sounding[c]` maps a column to its sounding.
- The result is 47 columns with 351 finite prisms (1944 wedges). `log` is on and `clim` is [5, 500].

## JSON layout

```text
meta:
  library, library_version, library_git_sha, pyvista_version, generator, upstream_calls[]
  n_soundings_in_file, all_nan_sounding, nan_gap [sounding, layer], r_max
  min_slice_margin_m, min_threshold_margin_log10, n_grid_wedges
columns:
  origin       [x, y, z]   backend rule (results_io.py): mean x, mean y, max elevation. NOT subtracted.
  sounding     [Nc]        sounding index in the file of each column
  xy           [Nc][2]     absolute easting, northing
  elevation    [Nc]        absolute surface elevation [m]
  poly_offset  [Nc+1]      column c has the vertices poly_xy[poly_offset[c] : poly_offset[c+1]]
  poly_xy      [Nv][2]     absolute, counter-clockwise seen from above
  z            [nz+1]      depths [m] of the layer tops plus the bottom of the last layer
  iz           [nz]        depth index in the prior (here 0..nz-1, because iz_step is 1)
  values       [Nc][nz]    null for NaN
  log, clim [lo, hi] (value units), key
threshold_cases[]:         4 cases: value_mid, log_low, none, all_clim
  name, range [lo, hi] (value units, inclusive)
  scalars ("value" | "log10_value"), range_scalars (the range pyvista was given: log10 of range for log10_value)
  cells [[column, layer], ...] sorted
  n_cells, volume (m^3, total), value_margin_log10
slice_cases[]:             7 cases: x and y at two positions, z at three
  normal ("x" | "y" | "z"), pos (absolute; z is the true elevation in metres, not exaggerated)
  cells [[column, layer, area], ...] sorted, area (m^2) summed over the prism's wedges
  n_cells, total_area, margin (m)
```

`column` is the index into the `columns` arrays and `layer` is the index into the layer axis of `values`.

## What is compared

- **Threshold cells.** A threshold case selects the prisms whose value lies in `range`, inclusive
  (`grid.threshold`). The wedges are mapped back to prisms through the `sounding` and `iz` cell data.
  `log_low` and `all_clim` threshold on `log10_value` with the log10 of the range, as `ig.plot_voronoi_3d`
  does. The browser takes the threshold in value units. No value lies within 5e-3 in log10 (about 1.2 %) of
  any bound, so both scales select the same cells, even in float32. `none` selects nothing. `all_clim`
  (the range is `clim`) selects every finite prism.
- **Volumes.** `volume` is the sum of the pyvista wedge volumes. The generator also checks every prism
  against its polygon area times its layer thickness, to 1e-9 relative.
- **Slice cells and areas.** For x and y slices, the area of each cut prism is the chord length times the
  layer thickness. For z slices it is the polygon area. The generator checks pyvista against that to 1e-9
  relative. No slice plane lies within 0.05 m of a polygon vertex, a sounding location (the wedge fan
  centre) or a layer boundary. Each case records its actual margin: at least 0.09 m for z, and at least
  1.8 m for x and y. The z slice at 44.75 m lies above the surface of 27 of the 47 columns, so it cuts
  only the 20 higher ones. Plane-on-vertex conventions therefore do not matter.

### Tolerances for the browser test

- **float64** (building from the JSON numbers directly): cell lists equal, areas and volumes within 1e-6
  relative.
- **float32 relative to `columns.origin`** (the wire format, ADR-0007): cell lists equal, areas and volumes
  within 1e-4 relative. Subtract `origin` from `xy`, `poly_xy` and `elevation` before rounding to float32.
  Keep the slice `pos` absolute, as `sliceColumns` expects.

## Regenerate

```bash
uv run python tests/golden/voronoi3d/make_reference.py
uv run pytest tests/golden -q -W error
```

`test_reference_matches_a_fresh_run` fails when a library or pyvista change alters the reference by more
than 1e-6 relative (coordinates by more than 1 micrometre). Find out why before you regenerate. If the
generator stops on a margin assertion, the geometry has moved onto a slice plane or a threshold bound.
Choose new positions in `SLICES` or new bounds in `THRESHOLDS`. `meta` (versions, SHA) is not compared.
