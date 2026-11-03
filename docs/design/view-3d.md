# 3D tab: posterior statistic on Voronoi prisms (design contract)

Status: design contract, 2026-11-02 (revised the same day: library message on failed jobs §5.1, duplicate locations line
§2, .vtu export job §6). Implementers: `web-dev` (tab, build form, rail, downloads), `viz-dev`
(`src/web/src/viz/` 3D renderer, slicing, picking), `core-dev` (the `voronoi3d` job and its estimate). Tokens:
`docs/design/tokens.json` only (no new token is needed; the canvas background is `--color-surface`).

## 0. What it is and where the science lives

A third tab **"3D"** for POSTERIOR files, after "Explore" and "Decision" in `PostTabs` (`TabId` gets `"view3d"`, label
`3D`, same tablist semantics, mounted on first visit and then only hidden, like Decision; one instance per selected file,
created with `key={path}`).

- **Library (Tier 1, the science):** the `voronoi3d` job calls `ig.post_to_voronoi_columns(f_post_h5, ii, im, key, r_max,
  iz_step, z_max)`: the Voronoi cells (shapely, clipped to squares of half-width `r_max`), the layer depths, the values,
  `log`, `clim` and the colormap. The browser receives those arrays and does **not** compute any cell, value or colour scale.
- **Browser (Tier 2, geometry only):** extrudes each cell polygon into prisms (`elevation[c] - z[k]` to
  `elevation[c] - z[k+1]`), splits the prisms into the opaque and the outside groups, and cuts planar slices. That is the same
  geometry as `ig.voronoi_columns_to_grid` and `grid.slice`. Changing the threshold, opacity, exaggeration and slices is
  instant and never calls the server.
- **Golden test (AGENT.md rule 2, owner `qa`):** on a fixture POST file, the browser geometry has the same prism count (NaN
  cells left out), the same vertex positions (within 1e-6 relative) and the same value per prism as
  `ig.post_to_voronoi_grid(...)`. Each slice polygon set has the same area-weighted values as `grid.slice(normal, origin)`
  (positions not on layer boundaries). The LUT equals `cmap_rgb`, and `clim` is the same.

### Data the view needs (core-dev defines the schema; these are the needs)

- **Estimate** (`POST /api/jobs/estimate`, kind `voronoi3d`): `n_columns`, `n_layers`, `n_prisms` (upper bound), `bytes`,
  `seconds_min`, `seconds_max`, `suggested_stride` (keeps `n_prisms` at or below the server's drawing budget; the design
  target is 100,000 prisms), `max_prisms` (the refusal limit).
- **Result:** the `post_to_voronoi_columns` arrays `sounding`, `xy`, `elevation`, `poly_xy`, `poly_offset`, `z`, `iz`,
  `values`, sent as raw binary like the map arrays (ADR-0007), plus `line` per column (`null` when the file has no LINE).
  The meta has `im`, `key`, `label`, `log`, `is_discrete`, `clim`, `lut` (256 colours from `cmap_rgb`), `classes` (when
  categorical), `colour_source`, the build parameters (`stride`, `iz_step`, `z_max`, `r_max`), `n_total` (soundings in the
  file) and **`library_call`** (the exact call as text).
- **`n_duplicate`** is not in the meta: it is on the job status, `voronoi3d_result.n_duplicate` (selected soundings left
  out because an earlier sounding in the selection has the identical X, Y; only the first one keeps a column; 0 when none
  or when the library does not report it, see §2 "Duplicate locations line").
- **`.vtu`:** written by the library (`ig.voronoi_columns_to_grid(columns).save(path)`) in an **export job** for a finished
  build (§6). The browser does not write VTK files. Its estimate (`POST /api/jobs/estimate`, kind `voronoi3d_vtu`) is a
  `JobEstimate` with `seconds_min`, `seconds_max` and `vtu: {n_wedges, file_bytes, memory_bytes, max_wedges, over_cap}`
  (`max_wedges` is the refusal cap, about 25 M, the number comes from the server; `over_cap` is `n_wedges > max_wedges`).
  The job then has progress and cancel; the status of a done export has `vtu_result: {n_cells, n_points, file_bytes}`.
  The file is downloaded with `GET /api/jobs/{id}/vtu`, a plain link the browser follows (so a file of several hundred MB
  streams to disk and is not held in memory); the server names it `<POST stem>_<stat>_voronoi3d.vtu` in
  `Content-Disposition`.
- **Failed jobs** (every kind, §5.1): `error_code` as before, plus an optional **`error_detail`** string (the library
  exception type and message, at most about 500 characters, written by the server).

## 1. Build form (always at the top of the tab)

One row of `field field--row` controls, as in `explore-controls` (wraps on narrow screens).

| Field | Control | Default | Validation (inline `field-error`, `aria-invalid`, `aria-describedby`) |
|---|---|---|---|
| Model | `<select>` `M{i} {name}` (shown only when there is more than one model, as in Explore) | M1 | the summary's models |
| Statistic | `<select>`: the model's `stats` except `P` (per class, not a `/M{i}/{key}` column array); labels as in Explore (`Mode (most probable class)`) | `Median` if present, else `Mode` (the library default), else the first | |
| Every n-th sounding | `<input type=number min=1 step=1>` | `suggested_stride` from the first estimate, until the user edits the field | integer, 1 to `n_total` |
| Every n-th layer | number, min 1 | 1 | integer, 1 to the number of layers |
| Max depth [m] | text `inputMode=decimal`, placeholder `full depth ({D} m)` | empty (full depth) | empty, or a number above the depth of the first layer |
| Max cell half-width r_max [m] | text `inputMode=decimal` | 150 (the library default) | number > 0 |

Below the row:

- **Estimate line** (`role=status`, `aria-live=polite`), re-estimated 300 ms after the last valid change:
  `Estimating the cost...`, then `{n_columns} columns × {n_layers} layers ({n_prisms} prisms at most), about {MB} MB,
  about {formatSeconds(seconds_max)}.` When the stride is below the suggested one, add the hint `Fewer than every
  {suggested_stride}th sounding: building and drawing can be slow.` and a small `Use every {suggested_stride}th` button.
  When `n_prisms > max_prisms`, show the hint `Too large to draw in the browser: use every {suggested_stride}th sounding
  or more, or every n-th layer.` and disable Build.
- **Build button** (`button button--primary`): `Build 3D model`. In the stale state it reads `Build again`. It is disabled
  while the form is invalid or a build runs. A build starts only on this click, never by itself. If `seconds_max` is above
  `AUTO_SECONDS` (10 s), the confirm step of `JobStatusView` applies (`Run anyway` / `Do not run`).
- **Progress and Cancel:** reuse `JobStatusView` (`useJobSlot`), with label `3D model`
  (`Running: 3D model: {done} of {total} soundings`, `<progress>`, `Cancel`).

## 2. Layout once built

```
[ build form row ................................................ ]
[ estimate line · Build · progress/Cancel                          ]
[ stale banner (when stale) / error (when failed)                  ]
+------------------------------------------+---------------------+
| 3D canvas (fills; height clamp(480px,    | control rail        |
| 70vh, 900px)), overlay top right:        | (280px)             |
| "Vertical exaggeration 10×"; triad       | Volume              |
| (E, N, Up) bottom left; bounding box     | Slices              |
| outline with axis titles                 | Camera              |
+------------------------------------------+---------------------+
[ Colorbar (the existing component, full canvas width)            ]
[ caption: library call                                            ]
[ duplicate locations line (only when n_duplicate > 0)             ]
[ focus line · hover readout                                       ]
[ downloads: Download .vtu · Copy view state · Copy as Python      ]
[ .vtu line: estimate / confirm / progress+Cancel / Save / error   ]
[ <details> Values of the focused column (table)                   ]
```

- CSS grid `minmax(0,1fr) 280px`, gap `--space-3`. Below a 900px container width the rail goes under the canvas.
  The rail is `--color-surface-raised` with a `--color-border` border, `--radius-md` and `--space-3` padding.
  Headings use `inspection-subheading`.
- **Colour bar:** `<Colorbar meta={...}>` unchanged (log ticks when `log`, ClassLegend when categorical, source text from
  `colour_source`). Optional extension (viz-dev): a bracket under the ramp that marks the opaque range.
- **Caption** (`hint`, `--font-mono` for the call): `Built with {meta.library_call}: {n_columns} columns × {n_layers}
  layers, {n_prisms} prisms (cells without a value are left out).` Example call text:
  `ig.post_to_voronoi_grid('POST.h5', ii=np.arange(12000)[::4], im=1, key='Median', r_max=150, iz_step=1, z_max=None)`.
- **Duplicate locations line** (only when `voronoi3d_result.n_duplicate > 0`, from the job status, not the meta; nothing at all when it is 0). A plain `hint` paragraph
  directly under the caption (`--color-text-muted`, `--size-text-sm`): no icon, no warning or danger colour, no `role=alert`
  and no live region, because it is a fact about the result, not a problem to fix. Exact copy, `{n}` with thousands
  separators as in the caption:
  - n > 1: `{n} soundings share a location with another sounding and are not shown (only the first one at each location
    has a column).`
  - n = 1: `1 sounding shares a location with another sounding and is not shown (only the first one at that location has a
    column).`
  Example (DAUGAARD, every sounding): `77 soundings share a location with another sounding and are not shown (only the first
  one at each location has a column).` The same sentence is appended to the screen-reader summary (§4). When the focus is a
  sounding of the selection that has no column, the focus line reads `Focus sounding #{n} is not in the 3D model (it shares
  a location with another sounding, or it has no value).`
- **Coordinates:** subtract the centre of the xy bounds before the Float32 upload (UTM jitter). All displayed and stored
  positions are absolute (easting, northing, true elevation). The exaggeration is an actor scale `[1, 1, z_scale]`, as in
  pyvista `set_scale`.

## 3. Controls (rail, top to bottom)

**Volume**
- `Show volume` checkbox (default on). When it is off, only the slices and the outline are drawn, and the threshold and
  opacity controls are disabled.
- **Opaque range**, a `<fieldset>` with legend `Opaque range ({meta.label})`. Two stacked `input type=range` (a dual-handle
  look; the handles cannot cross, each clamps at the other): `Lowest value drawn opaque` and `Highest value drawn opaque`,
  each with an `<output>` `{value}` (3 significant digits, `formatTick`). Extent: `[min(clim0, vmin), max(clim1, vmax)]`
  over the finite values, so nothing is hidden by default. Default: the full extent. Log (`meta.log`): the slider runs in
  log10 over 200 steps and shows and stores value units. Linear: 200 steps. Categorical: integer class ids, step 1, output
  `{id} {class name}`. Then a `Full range` button.
  A prism is **inside** when `lo <= value <= hi`. Inside prisms are drawn opaque; the others belong to the outside group.
- `Opacity outside the range` range 0 to 1, step 0.05, default 0.05 (the library default), output `0.05`. At 0 the outside
  group is not drawn. Translucency uses vtk.js order-independent translucency.
- `Vertical exaggeration` range 1 to 50, step 1, default 10, output `10×`.

**Slices** (one row each for X, Y, Z)
- Checkbox `X slice (easting)` / `Y slice (northing)` / `Z slice (elevation)` (default off). The slider beside it is
  labelled `X slice position` etc. It ranges over the model bounds (z: the lowest prism bottom to the highest top), with a
  step of about range/200 rounded to whole metres (0.1 m for z), defaulting to the centre (the library default). Output:
  `x = 543 210 m`, `y = 6 210 450 m`, `z = -42.5 m`. The slider is disabled while its slice is off.
- Slices are always opaque and ignore the threshold (as `plot_voronoi_slices`). They update live on `input`, throttled to
  one animation frame. Exact geometry (cells are convex, layers are flat):
  - Z = e: for each column, depth `d = elevation[c] - e`, layer k with `z[k] <= d < z[k+1]`, finite value. The cell
    polygon at height e.
  - X = x0 (Y alike): the cell polygon cut by the line x = x0 gives 0 or 2 points `[y_a, y_b]`. For each finite layer, one
    quad from `y_a` to `y_b` and from `elevation - z[k]` to `elevation - z[k+1]`.
  - Use a small polygon offset so that slices do not z-fight with prism faces.

**Camera**
- Buttons `Top` (north up), `From south` (looking north, east to the right), `From east` (looking west, north to the right),
  `Isometric` (from the (+1,+1,+1) direction, as pyvista `view_isometric`), `Reset camera` (the initial view: isometric,
  fitted to the bounds). Each one fits the bounds.
- Mouse: drag to orbit, Shift+drag or right-drag to pan, wheel or pinch to zoom. A click (movement under 4 px) picks.

**Picking and focus (the one selection, rule 6)**
- Clicking a prism or a slice face makes that column's sounding the focus: `setFocus(sounding[c], line[c])`. Explore's
  sounding view and map follow. The 3D view keeps no private selection; it reads `useSelection().focus`.
- The focused column is outlined from top to bottom with a two-tone stroke (3 px `--color-surface` halo under 1.5 px
  `--color-text`), drawn on top of the prisms (not depth-tested) so it is always visible. When the focus sounding was not
  built (stride), the focus line says `Focus sounding #{n} is not in the 3D model (every {stride}th sounding was built).`
- `region` is not shown in 3D (out of scope here).
- **Hover readout** (a fixed line under the canvas, updated once per animation frame, not a live region):
  `{label}: {value} (sounding #{s}, line {l}, layer {iz}: depth {z_top} to {z_bot} m, elevation {e_top} to {e_bot} m)`.
  The hovered prism gets a thin `--color-text` outline. With nothing under the pointer: `Point at a prism to read its value.`
- **Focus line** (`aria-live=polite`, like Explore's `FocusLine`): `Focus: sounding #{s}, line {l}, x {x} m, y {y} m.`

## 4. Keyboard and accessibility

- **Focus order:** tablist, build form fields, Build / Run anyway / Cancel, `Copy message` of a failed build (§5.1), canvas
  wrapper, rail (Show volume, low, high, Full range, opacity, exaggeration, then each slice toggle and position, the four
  presets, Reset camera), downloads (Download .vtu, Copy view state, Copy as Python), then the .vtu line (Run anyway / Do
  not run, Cancel, Save, or Copy message), the column table. Focus is never moved by a state change, except: after `Do not
  run` or `Cancel` of the export, focus returns to `Download .vtu`.
- **Canvas wrapper:** `tabIndex=0`, `role="group"`, `aria-roledescription="3D view"`, `aria-label="3D model of {label}"`,
  `aria-describedby` = summary + key hint (both visible text, as in MapView). Keys: arrows orbit 5° (Shift: 15°), `+` / `-`
  zoom, `0` reset camera, `T` / `S` / `E` / `I` presets, `F` centres on the focused column, `Enter` focuses the column at the
  centre of the view, `[` / `]` move the focus to the previous / next built column (sounding order), Escape cancels a drag.
  The hint text lists exactly these keys.
- **Screen-reader summary** (visible `viz-summary`, refreshed 300 ms after a change):
  `{label}, {n_columns} columns × {n_layers} layers, values {clim0} to {clim1} ({log ? "logarithmic" : "linear"}). Opaque:
  {lo} to {hi}; outside {opacity_out === 0 ? "hidden" : "opacity " + opacity_out}. Vertical exaggeration {z_scale}×. Slices:
  {list or "none"}. Volume {shown|hidden}. Focus: sounding #{s}, {value at the layer under the surface}|no sounding is
  focused.` When `n_duplicate > 0`, the duplicate locations sentence of §2 follows.
- **Text alternative to the picture:** `<details>` `Values of the focused column` with a `data-table`: Layer, Depth [m]
  (top to bottom), Elevation [m], Value. Empty state: `Focus a sounding to list its values.`
- Every slider has a visible `<label>`, an `<output>` and an `aria-valuetext` with units, for example
  `easting 543210 metres`, `opacity 0.05`, `0, hidden`, `10 times`, `43.2 (resistivity)`.
- **Contrast:** all text and controls use the tokens (AA in light and dark). The overlay text has a `--color-surface` halo.
  The colours are the library's (from `meta.lut`) and are never substituted (see risks).
- **Reduced motion** (`prefers-reduced-motion: reduce`): presets, reset and `F` jump with no animation. Otherwise they
  animate for at most 300 ms. There is never auto-rotation or inertia.
- No render loop runs while the tab is hidden. The vtk.js render window is deleted on unmount (only one WebGL context).

## 5. States

| State | What shows |
|---|---|
| no geometry / no models | Explore's texts (`This file has no coordinates (UTMX, UTMY)` ...); no form |
| jobs disabled (404) | `JOBS_DISABLED` only |
| empty (not built) | form + estimate; in the canvas area a `hint`: `Choose the settings and press Build 3D model.` |
| estimating | `Estimating the cost...`; Build stays enabled with the last estimate when there is one |
| building | `JobStatusView` progress + Cancel; a model built before stays visible and usable |
| built | layout of §2 |
| stale | any build field differs from the built parameters: banner (`app-status`) `The settings changed since this model was built: press Build again to apply them.` The old model stays visible. |
| built, with duplicates | as built, plus the duplicate locations line under the caption (§2); never shown when `n_duplicate` is 0 |
| error | `role=alert` constant text (below) as the headline, then the library message of §5.1 when the job carries `error_detail`; the last good model stays |
| WebGL unavailable / context lost | `3D needs WebGL, which this browser does not provide (or it is switched off). You can still build the model and download it as .vtu or copy the Python.` Context lost: `The 3D view lost its graphics context.` + `Redraw` button (rebuilds from the kept arrays) |

After a rebuild with the same `im` and `key`, the threshold is clamped to the new extent; with another statistic it resets to
the full extent. Slice positions are clamped and the camera is kept. The first build fits the camera.

Constant error texts (UI-chosen, R67; `core-dev` maps library errors to codes):
- estimate or start 409: `The 3D model cannot be built from this file (the coordinates, the elevation in the DATA file or
  the depth grid of the PRIOR are missing, or the files changed).`
- `library_error`: `The library could not build the 3D model.`
- (Obsolete, removed: `duplicate_locations`. The library no longer raises for duplicate X, Y and the backend never sends
  this code; the build succeeds and the duplicate locations line of §2 shows `voronoi3d_result.n_duplicate`.)
- `all_nan`: `The statistic has no values for the chosen soundings.`
- `too_large`: `Too large to draw in the browser: use every {suggested_stride}th sounding or more.`
- `timed_out`, `out_of_memory`, `cancelled`: the existing `JOB_FAILURE` texts.
- expired result: `This 3D model expired: build it again.`
- browser out of memory while building the geometry: `The browser could not draw this many prisms: use a larger "Every
  n-th sounding" or "Every n-th layer".`

### 5.1 Failed job: the library message (all job kinds)

This applies to the failed phase of `JobStatusView` everywhere: the 3D build, the .vtu export (§6) and the Decision tab's
jobs, which share that view. `web-dev` implements it once, in `JobStatusView`.

```
[ ! The library could not build the 3D model.             ]   <- headline, role=alert (unchanged)
  Library message                              [Copy message]  <- hint label, button
  +----------------------------------------------------------+
  | ValueError: post_to_voronoi_columns: /M1/Median is NaN   |  <- error_detail, monospace,
  | for all selected soundings                               |     selectable, wraps
  +----------------------------------------------------------+
```

- **Headline unchanged:** the constant, UI-chosen text by `error_code` (R67) stays first and stays the only content of the
  `role=alert` element, so a screen reader announces one short sentence, not up to 500 characters.
- **Detail below it,** only when `error_detail` is a non-empty string (no label, no box otherwise). A row with a `hint`
  label `Library message` (id `{slot}-detail-label`) and, at its end, a `button` `Copy message`. Under it a `<pre>` block
  (`aria-labelledby` the label) with the text exactly as received, rendered as a text node (never HTML or Markdown). The
  headline gets `aria-describedby` = the `<pre>` id, so the detail is reachable on demand.
- **Not collapsed.** It is at most about 500 characters (about five lines in the build form width), it is the fact a user
  needs to report the problem, and a disclosure would hide it behind an extra step. The server does the truncation; the UI
  never truncates or adds an ellipsis.
- **Wrapping:** `white-space: pre-wrap` (keeps the library's line breaks) and `overflow-wrap: anywhere` (long file paths
  and dataset names break instead of overflowing); no horizontal scroll, no `max-height`. Width: the width of the status
  area (the build form row, the .vtu line, or the Decision panel's column).
- **Selectable:** `user-select: text` on the block (it must not inherit a `user-select: none` from a button row), so a
  mouse drag or triple-click selects it. Keyboard and screen-reader users use `Copy message`.
- **Copy message** copies `error_detail` verbatim (nothing added). The status `Copied.` appears in a polite live region
  beside the button for 2 s. If the clipboard fails, the `<pre>` content is selected (a `Range` over it) and the status
  reads `Press Ctrl+C to copy (Cmd+C on macOS).`
- **Tokens:** the `<pre>` uses `--font-mono`, `--size-text-sm`, line height 1.4, `--color-text` on `--color-surface-raised`,
  a 1px `--color-border` border, `--radius-sm`, `--space-2` padding, `--space-1` above it. Text colour is `--color-text`, not
  `--color-danger` (the headline carries the error colour; the detail is for reading). AA holds in light and dark because
  only text tokens on surface tokens are used.
- Shown for every `error_code`, including `timed_out` and `out_of_memory`, when the server sends a detail. `cancelled`
  normally has none. A new run clears it (the slot leaves the failed phase).
- The detail is shown only in the failed job state, never in toasts or the document title.

## 6. Downloads (button row, `button`)

- `Download .vtu` writes the library file (rule 1: the library writes it) in an export job, then offers it from
  `GET /api/jobs/{id}/vtu`. The file name is the server's, from `Content-Disposition`: `<POST stem>_<stat>_voronoi3d.vtu`
  (for example `POST_Median_voronoi3d.vtu`); the `Save` link text uses that name. Its states are in "The .vtu export" below.
- `Copy view state` copies the JSON of §7 (pretty, 2 spaces). The status `Copied.` appears in a polite live region. If the
  clipboard fails, show the text in a read-only, selected `<textarea>`.
- `Copy as Python` copies a script that reproduces the view. **Owner gate:** STATUS (2026-10-22) records that the owner
  removed "Copy as Python". The orchestrator confirms with the owner before this button is implemented; everything else
  stands alone. Template (only the parts that are on; slices only when at least one is on, because `plot_voronoi_slices`
  with all `None` draws centre slices):

```python
import numpy as np
import integrate as ig

f_post_h5 = "POST.h5"  # relative to the project folder
grid = ig.post_to_voronoi_grid(
    f_post_h5, ii=np.arange(12000)[::4], im=1, key="Median", r_max=150, iz_step=1, z_max=None
)
# grid.save("POST_Median_voronoi3d.vtu")  # open in ParaView
ig.plot_voronoi_3d(grid, threshold=[20.0, 80.0], opacity_out=0.05, z_scale=10)  # when show_volume
ig.plot_voronoi_slices(grid, x=543210.0, y=None, z=-42.5, z_scale=10)  # when a slice is on
```

  The browser draws the volume and the slices in one scene; the library uses two windows. The script says so in a comment.

### The .vtu export

The .vtu file used to be served at once and was refused above 6 M wedges. It is now an export job of the finished build,
with a higher cap (`max_wedges`, about 25 M, from the server). Wedges are the VTK cells of the file (each prism is cut into
triangular wedges), so `n_wedges` is larger than the prism count of the caption.

Where: the `Download .vtu` button is the first of the downloads row. Directly under the row is the **.vtu line**, a
`JobStatusView` with label `.vtu file` plus the texts below, the same pattern as the build form's estimate, confirm and
progress. While an export runs, the 3D view, the build form and the other downloads stay usable.

| State | `Download .vtu` | .vtu line (exact copy) |
|---|---|---|
| idle (built, estimate known) | enabled | `hint`: `{vtu.n_wedges} wedges, about {MB} MB, about {formatSeconds(seconds_max)} to write. Opens in ParaView or pyvista.` |
| estimating | enabled | `role=status`, polite: `Estimating the .vtu size...` A click while estimating waits for the estimate, then continues as below. The estimate is requested once per finished build, when the build finishes. |
| confirm when large | disabled | when `seconds_max > AUTO_SECONDS` (10 s) or `vtu.file_bytes > 1 GB` (`1e9`), as the build form: the `JobStatusView` confirm group (`aria-label="Cost estimate"`): `Writing the .vtu file takes {formatSeconds(seconds_min)} to {formatSeconds(seconds_max)} and makes a file of about {MB} MB.` with `Run anyway` (`button--primary`) and `Do not run`. Below the limit the export starts on the click, without this step. |
| running | disabled | `Running: .vtu file: {done} of {total} {unit}` (the server's progress unit), `<progress aria-label="Progress of .vtu file">` (indeterminate until the first progress), `Cancel` |
| done | enabled (writes again) | `role=status`, polite: `The .vtu file is ready.` and a primary link styled as a button: `Save {file name} ({MB} MB)` (`{file name}` = `<POST stem>_<stat>_voronoi3d.vtu`, MB from `vtu_result.file_bytes`), an `<a href="/api/jobs/{id}/vtu" download={file name}>` (the browser streams it; no blob in memory). The file is offered, not saved without a click. If the export result expired: `This .vtu file expired: press Download .vtu to write it again.` |
| failed | enabled (tries again) | the §5.1 failed view: headline by `error_code`, then the library message. Headlines: `library_error`: `The library could not write the .vtu file.`; `timed_out`, `out_of_memory`: the `JOB_FAILURE` texts; expired build: `This 3D model expired: build it again.` |
| cancelled | enabled | `hint` (not an alert): `The .vtu export was cancelled.` |
| refused | disabled, `aria-describedby` the line | `vtu.over_cap` (`n_wedges > max_wedges`, from the estimate, or a start refused by the server for size): `Too many cells for a .vtu export ({n_wedges} wedges; the limit is {max_wedges}): use a larger "Every n-th sounding" or "Every n-th layer" and build again.` |

- Numbers: wedges with thousands separators; MB as in the build estimate (`file_bytes / 1e6`, at most 3 significant digits);
  `{max_wedges}` exactly as the server sends it.
- A rebuild while an export runs does not cancel it: the export belongs to the build it started from, and its file name
  carries that build's statistic. After a rebuild the .vtu line returns to idle with the new estimate; a finished
  export of the old build is no longer offered.
- Desktop (`desktop-dev`): the same states; `Save` may open the native save dialog instead of the browser download.

## 7. View state (shared with a later native pyvistaqt viewer)

Field names follow the upstream kwargs. Readers ignore unknown fields and refuse another `version`.

```ts
interface Voronoi3dViewState {
  kind: "integrate_ui.voronoi3d_view";
  version: 1;
  file: string;                        // POST file, relative to the project folder
  grid: {                              // post_to_voronoi_grid kwargs; ii = np.arange(n_total)[::stride]
    im: number; key: string; stride: number; n_total: number;
    iz_step: number; z_max: number | null; r_max: number;
  };
  threshold: [number, number];         // plot_voronoi_3d(threshold=), value units (never log10), lo <= hi
  opacity_out: number;                 // plot_voronoi_3d(opacity_out=), 0..1
  z_scale: number;                     // plot_voronoi_3d / plot_voronoi_slices(z_scale=), 1..50
  show_volume: boolean;
  slices: {                            // plot_voronoi_slices(x=, y=, z=): pos when on, else None
    x: { on: boolean; pos: number };   // easting [m]
    y: { on: boolean; pos: number };   // northing [m]
    z: { on: boolean; pos: number };   // elevation [m], true (not exaggerated)
  };
  camera_position?: [[number, number, number], [number, number, number], [number, number, number]];
  // pyvista order (position, focal point, view up); absolute metres, true elevation:
  // multiply z of position and focal point by z_scale before plotter.camera_position = ...
}
```

The state lives per file in the tab (not in the project). "Copy view state" is its record. Saving to the project can follow
the ADR-0010 pattern later.

## 8. Budgets and tests

- Threshold, opacity and exaggeration changes: < 100 ms to the next frame at the suggested stride (re-split index buffers
  only; faces shared by two prisms of one column in the same group are culled). Slice drag: < 16 ms of geometry per frame.
  Picking: < 50 ms. Measure with software WebGL as well (no GPU in CI).
- Tests: the golden geometry and slices (§0, `qa`); unit tests for extrusion, the inside/outside split (inclusive bounds),
  the slice cuts and log slider mapping (`viz-dev`); form validation, stale detection, state texts, the view state JSON and
  the Python text (`web-dev`); axe on the built and empty states, and the keyboard path for build → focus → slice (`qa`).
- Added for the library message, duplicates and the .vtu export: `JobStatusView` shows `error_detail` in the `<pre>` below
  the alert, only when present, unchanged and as text (a `<b>` in the detail stays literal), with `Copy message` and the
  clipboard fallback (`web-dev`, also in the Decision tab's slots); the duplicate locations line with n = 0, 1 and 77, and its
  sentence in the summary (`web-dev`); each .vtu state of §6 including confirm above `AUTO_SECONDS`, cancel, refused and
  expired (`web-dev`); axe on a failed state with a detail and on the .vtu running and refused states, and the keyboard
  path Download .vtu → Run anyway → Cancel → focus back on Download .vtu (`qa`).
