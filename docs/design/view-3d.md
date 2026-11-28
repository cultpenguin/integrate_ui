# 3D tab: posterior statistic on Voronoi prisms (design contract)

Status: design contract, 2026-11-02 (revised the same day: library message on failed jobs §5.1, duplicate locations line
§2, .vtu export job §6; revised 2026-11-13: transparency from posterior uncertainty §3.1, owner-approved; then a NaN uncertainty stays opaque,
owner decision; then synced with the implementation: server-resolved `"auto"` statistic §0, 3 significant digits,
`aria-disabled` select during a build, panel label in the range legend, K = 16 and the measured triangle counts §8;
then a refused uncertainty read never fails the build, `uncertainty_note` in the rail, focus after a statistic rebuild
without a block §0, §3.1, §4, §8; revised 2026-11-13: probability of one class of a discrete model, owner-approved,
"one class at a time", §0.1, §1, §2, §3, §4, §5, §7, §8).
Implementers: `web-dev` (tab, build form, rail, downloads), `viz-dev` (`src/web/src/viz/` 3D renderer, slicing,
picking), `core-dev` (the `voronoi3d` job and its estimate). Tokens:
`docs/design/tokens.json` only (no new token is needed, also not for §3.1; the canvas background is `--color-surface`).

## 0. What it is and where the science lives

A third tab **"3D"** for POSTERIOR files, after "Explore" and "Data" and before "Ask" (formerly "Decision", ADR-0018) in `PostTabs` (`TabId` gets `"view3d"`, label
`3D`, same tablist semantics, mounted on first visit and then only hidden, like Ask; one instance per selected file,
created with `key={path}`).

- **Library (Tier 1, the science):** the `voronoi3d` job calls `ig.post_to_voronoi_columns(f_post_h5, ii, im, key, r_max,
  iz_step, z_max)`: the Voronoi cells (shapely, clipped to squares of half-width `r_max`), the layer depths, the values,
  `log`, `clim` and the colormap. The browser receives those arrays and does **not** compute any cell, value or colour scale.
- **Browser (Tier 2, geometry only):** extrudes each cell polygon into prisms (`elevation[c] - z[k]` to
  `elevation[c] - z[k+1]`), splits the prisms into the opaque and the outside groups, and cuts planar slices. That is the same
  geometry as `ig.voronoi_columns_to_grid` and `grid.slice`. Changing the threshold, opacity, exaggeration and slices is
  instant and never calls the server.
- **Browser, display option without a library counterpart (§3.1):** when the user ticks `Transparency from uncertainty`
  (off by default), the inside cells fade by the library's stored per-cell uncertainty (`/M{im}/Entropy`, `LogStd` or
  `Std`, written by `integrate_posterior_stats`). It computes no statistic: u is the stored Entropy, or the stored LogStd
  / Std rescaled linearly between two bounds the user sets, and the opacity is `1 - strength * u`. `plot_voronoi_3d` has
  no such kwarg, so this is a Tier-2 display option of the app; the picture is then not the library figure and the
  caption says so (§2). `parity-scout` drafts an upstream proposal. With the option off the view is exactly the
  library-equivalent view of this contract.
- **Golden test (AGENT.md rule 2, owner `qa`):** on a fixture POST file, the browser geometry has the same prism count (NaN
  cells left out), the same vertex positions (within 1e-6 relative) and the same value per prism as
  `ig.post_to_voronoi_grid(...)`. Each slice polygon set has the same area-weighted values as `grid.slice(normal, origin)`
  (positions not on layer boundaries). The LUT equals `cmap_rgb`, and `clim` is the same. The golden runs with
  `Transparency from uncertainty` off and is unchanged by §3.1; with it on there is no Tier-1 reference, and §8 gives the
  unit-level check that replaces it.

### 0.1 Probability of one class (discrete models, owner decision 2026-11-13)

A discrete model's statistic list gains **`Probability of class`** (the `P` of `/M{im}/P`, `[N, classes, layers]`, values 0
to 1), shown **one class at a time**: choosing it adds the `Class` select (§1), and the prisms are coloured by the
probability of that class, 0 to 1, with the colour map Explore uses for `P` (`get_colormap_and_limits('temperature')`,
sequential and linear, `post_arrays.py` header). `P` is not a class id, so the categorical class colours are never used for it.

- **Library status (honest):** `post_to_voronoi_columns` has no class option today (its `key` is a column array
  `/M{im}/{key}`). Until upstream has one (`parity-scout` drafts the request), `core-dev` builds the cells with the library
  and reads the values of `/M{im}/P[:, class_index, iz]` itself (the same labelled deviation as the Explore arrays,
  `post_arrays.py`: the library has no array accessor). The cell geometry, `iz`, the layer depths and the order are always
  the library's. The browser cannot tell the difference: it receives the same `values` block, and computes no probability.
- **What is reused unchanged:** the whole Tier-2 renderer, the opaque range (§3), `Opacity outside the range`, slices,
  picking, `Transparency from uncertainty` (§3.1: Entropy is the discrete model's uncertainty, rows 1, 4, 5 only), the
  `.vtu` export, the focus model. **What is new:** the form's `Class` select and request field, the probability meta, the
  colour bar text, the caption's note, the readout and summary wording, the view state field.
- **Needs of the view (core-dev defines the schema):**
  - The build and estimate requests gain **`class_id: int | null`** (a value of the PRIOR's `class_id`, never an index).
    Rule as in Explore's routes: `(key == "P") != (class_id is not None)` is a malformed request (constant 422); a
    `class_id` that is not one of the model's `class_ids` is refused the same way. `key` is `"P"`.
  - The result is the same float32 `values` `[n_columns, n_layers]`, here the probability, NaN where `/M{im}/P` is NaN; a
    cell exists only where the value is finite (the §0 rule). A cell with a finite Mode but a NaN `P` is a NaN cell (no
    cell), and a column can stay all NaN; if every cell is NaN the job fails with the existing "no finite value" error.
    The `uncertainty` block (Entropy; `"auto"` resolves to it for a discrete model) has exactly the cells of `values`.
  - The meta, in addition to §0: `stat: "P"` (the meta has no `key` field), **`class_id`** (int), **`class_name`** (string,
    may be empty: the PRIOR's `class_name`, `""` when the PRIOR was not found; without a `class_name` in the PRIOR
    Explore's table gives `Class N`, so the label can read `2 Class 2` as in Explore) and **`colour_source`** (text:
    `get_colormap_and_limits('temperature'), 0 to 1 (probability of a class; the library has no 3D probability colours)`),
    all three ABSENT (not null) for every other statistic; `clim: [0, 1]`, `log: false`, `is_discrete: true` (the model's
    kind, used for the uncertainty), `lut` = 256 colours of the temperature map, and a `library_call` of the form given in
    §2. `classes` is not sent: the web derives the class names from the explore summary, and **the UI is categorical only
    for the Mode statistic, never for `P`**; it is a probability when `class_id` is present. The status
    `voronoi3d_params.class_id` is `null` for non-P jobs.
  - The class table order is the PRIOR's `class_id` order (as `P`'s class axis); without the PRIOR the ids are assumed
    `1..n` and the form says so (Explore's note, §1).
  - The estimate is unchanged (`n_prisms`, `bytes`).

### Data the view needs (core-dev defines the schema; these are the needs)

- **Estimate** (`POST /api/jobs/estimate`, kind `voronoi3d`): `n_columns`, `n_layers`, `n_prisms` (upper bound), `bytes`,
  `seconds_min`, `seconds_max`, `suggested_stride` (keeps `n_prisms` at or below the server's drawing budget; the design
  target is 100,000 prisms), `max_prisms` (the refusal limit).
- **Result:** the `post_to_voronoi_columns` arrays `sounding`, `xy`, `elevation`, `poly_xy`, `poly_offset`, `z`, `iz`,
  `values`, sent as raw binary like the map arrays (ADR-0007), plus `line` per column (`null` when the file has no LINE).
  The meta has `im`, `key`, `log`, `is_discrete`, `clim`, `lut` (256 colours from `cmap_rgb`), `classes` (when
  categorical), `colour_source`, the build parameters (`stride`, `iz_step`, `z_max`, `r_max`), `n_total` (soundings in the
  file) and **`library_call`** (the exact call as text). It has no `label`: wherever this contract writes `{label}` (or
  `meta.label`), the text is the panel's label of the shown model, `M{im}`, the model's name when the summary has one,
  then the statistic, for example `M1 resistivity Median`.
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
- **Uncertainty for §3.1** (needs of the view; core-dev defines the schema):
  - The build request gains **`uncertainty_stat: "auto" | "Entropy" | "LogStd" | "Std" | null`**, never shown as a form
    field. The build form sends **`"auto"`** and the **server** resolves it after its first library call, when it knows
    the model's scale and kind (the `log` and `is_discrete` of the meta) and checks the statistics of `/M{im}` in the
    file, in this order: discrete and `Entropy` present: `Entropy`; else log scale and `LogStd` present: `LogStd`; else
    `Std` when present; else none (no block). This is the region panel's source rule (`adapter/post_region.py`: Entropy for discrete, LogStd else
    Std for continuous), except that a linear-scale continuous model prefers `Std`. The browser therefore needs no log
    flag before the first build, and the summary's model has none. While the form's model is the shown model, the Build
    button sends the shown model's `meta.uncertainty_stat` instead (the rail's `Uncertainty statistic`, §3.1, which
    always shows the built one), so an explicit choice survives `Build again`; with another model, or no shown model, it
    sends `"auto"`. An explicit statistic is read as given: when `/M{im}` does not hold it, the build succeeds with no
    block (never a 409, never a failed job).
  - The result gains an optional block **`uncertainty`** float32 `[n_columns, n_layers]` with exactly the cells of
    `values` (the same columns, the same layers `iz`, the same `iz_step` and `z_max`, the same order). Preferably it is
    the library's own read: `post_to_voronoi_columns(..., key=uncertainty_stat, ...)` `values`, so the cell order cannot
    drift. Present exactly when `uncertainty_stat` is not null (after `"auto"` is resolved), `/M{im}/{uncertainty_stat}`
    exists and the library's second call returns it.
  - **A library refusal in the second call never fails the build.** When the library refuses it (it raises, for example because the
    statistic is NaN for every selected sounding: `ValueError: /M1/Std is NaN for all selected soundings`, or a
    `KeyError`), the job **succeeds** with the result of the first call alone: no `uncertainty` block, `uncertainty_stat`
    null, no uncertainty fields, one call in `library_call`. Only a `ValueError` or `KeyError` raised by the library
    counts as a refusal; any other error in that call (out of memory, time-out, cancel) still fails the job, as it would
    in the first call. No text of this contract makes a missing or unreadable uncertainty a failed build.
  - The job status gains an optional **`voronoi3d_result.uncertainty_note`** (beside `n_duplicate`): the library's
    message of that refused second call, written by the server, at most 200 characters, one line, file paths replaced.
    Absent when the second call ran without error, when there was no second call (no statistic, `"auto"` resolved to
    none, or a named statistic missing from the file) and on every other job kind. The UI shows it only in the rail's
    reason (§3.1) and never in a toast, the caption, the summary or the document title.
  - The meta gains **`uncertainty_stat`** (the dataset read, `null` when there is no block), **`uncertainty_range`**
    `[min, max]` and **`uncertainty_percentiles`** `[p5, p95]` (`np.nanpercentile`), both over the cells whose `value` is
    finite and whose uncertainty is finite; `null` when there is no such cell. They are sent for `Entropy` too (the UI
    does not use them there: Entropy is 0..1).
  - A NaN uncertainty where the value is finite is **u = 0**: the cell stays opaque (owner decision 2026-11-13; the
    option only fades cells whose uncertainty is known). The UI says so wherever the cell is read (hover readout, column
    table) and counts such cells (§3.1). A NaN value has no cell, whatever its uncertainty.
  - The estimate's `bytes` includes the block (`n_columns × n_layers × 4`).
- **Failed jobs** (every kind, §5.1): `error_code` as before, plus an optional **`error_detail`** string (the library
  exception type and message, at most about 500 characters, written by the server).

## 1. Build form (always at the top of the tab)

One row of `field field--row` controls, as in `explore-controls` (wraps on narrow screens).

| Field | Control | Default | Validation (inline `field-error`, `aria-invalid`, `aria-describedby`) |
|---|---|---|---|
| Model | `<select>` `M{i} {name}` (shown only when there is more than one model, as in Explore) | M1 | the summary's models |
| Statistic | `<select>`: the model's `stats`, labels as in Explore (`Mode (most probable class)`, `Probability of class` for `P`). `P` is offered for a discrete model (it was hidden before 2026-11-13, §0.1) | `Median` if present, else `Mode` (the library default), else the first; never `P` | |
| Class | `<select>`, shown only for a discrete model while Statistic is `Probability of class`; directly after Statistic in the DOM and the Tab order; options `{id} {name}` (`{id}` alone when the name is empty), the PRIOR's `class_id` order, exactly as Explore's `Class` select | the first class (Explore's `defaultClass`); a model change keeps the class when the new model has that id, else the first; leaving `Probability of class` clears it | required, one of the model's ids: else `Choose a class.` |
| Every n-th sounding | `<input type=number min=1 step=1>` | `suggested_stride` from the first estimate, until the user edits the field | integer, 1 to `n_total` |
| Every n-th layer | number, min 1 | 1 | integer, 1 to the number of layers |
| Max depth [m] | text `inputMode=decimal`, placeholder `full depth ({D} m)` | empty (full depth) | empty, or a number above the depth of the first layer |
| Max cell half-width r_max [m] | text `inputMode=decimal` | 20 (the library default is 150) | number > 0 |

When the model is discrete and its PRIOR was not found, the `hint` `Class names and colours are assumed: the PRIOR file was
not found.` (Explore's text) follows the row. The `Class` field is part of the stale check (§5): a class different from
the built one makes the model stale like any other field.

Below the row:

- **Estimate line** (`role=status`, `aria-live=polite`), re-estimated 300 ms after the last valid change:
  `Estimating the cost...`, then `{n_columns} columns × {n_layers} layers ({n_prisms} prisms at most), about {MB} MB,
  about {formatSeconds(seconds_max)}.` When the stride is below the suggested one, add the hint `Fewer than every
  {suggested_stride}th sounding: building and drawing can be slow.` and a small `Use every {suggested_stride}th` button.
  When `n_prisms > max_prisms`, show the hint `Too large to draw in the browser: use every {suggested_stride}th sounding
  or more, or every n-th layer.` and disable Build.
- **Build button** (`button button--primary`): `Build 3D model`. In the stale state it reads `Build again`. It is disabled
  while the form is invalid or a build runs. A build starts only on this click, never by itself (the one other explicit
  build request is a change of the rail's `Uncertainty statistic`, §3.1). If `seconds_max` is above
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
| "Vertical exaggeration 10×" (and, when   | Volume              |
| §3.1 is on, "Faded by LogStd (app        |  (+ Transparency    |
| option)"); triad (E, N, Up) bottom left; |   from uncertainty) |
| bounding box outline with axis titles    | Slices              |
|                                          | Camera              |
+------------------------------------------+---------------------+
[ Colorbar (the existing component, full canvas width)            ]
[ Library call: integrate.post_to_voronoi_columns  ▸ Show Python   ]
[ build result line                                               ]
[ duplicate locations line (only when n_duplicate > 0)             ]
[ focus line · hover readout                                       ]
[ downloads: Download .vtu · Copy view state                       ]
[ .vtu line: estimate / confirm / progress+Cancel / Save / error   ]
[ <details> Values of the focused column (table)                   ]
```

- CSS grid `minmax(0,1fr) 280px`, gap `--space-3`. Below a 900px container width the rail goes under the canvas.
  The rail is `--color-surface-raised` with a `--color-border` border, `--radius-md` and `--space-3` padding.
  Headings use `inspection-subheading`.
- **Colour bar:** `<Colorbar meta={...}>` unchanged (log ticks when `log`, ClassLegend when categorical, source text from
  `colour_source`). For a probability (`meta.class_id` present) it is the continuous ramp, linear ticks 0 to 1, no class
  legend, and its label is exactly `Probability of class {id} {name}` (`Probability of class {id}` when the name is empty),
  for example `Probability of class 2 sand`. Optional extension (viz-dev): a bracket under the ramp that marks the opaque range.
- **Caption, folded** (ADR-0016; the pattern of `module-form.md` §5 "Folded Python"): the visible label `Library call:
  integrate.post_to_voronoi_columns` (function name in `--font-mono`) + the closed disclosure `Show Python` (summary
  `aria-label="Show Python for the 3D build"`), holding `{meta.library_call}` in the `<pre>` and nothing else (no Copy
  button, §6). Example call text:
  `ig.post_to_voronoi_columns('POST.h5', ii=np.arange(12000)[::4], im=1, key='Median', r_max=150, iz_step=1,
  f_data_h5='DATA.h5', f_prior_h5='PRIOR.h5')` (`z_max` only when set). The label names the call the `voronoi3d` job
  makes; `post_to_voronoi_grid` is the golden-test reference only (§1).
  Under it, visible, the **build result line** (`hint`): `{n_columns} columns × {n_layers} layers, {n_prisms} prisms
  (cells without a value are left out).` Tab order: the `Show Python` summary comes after the colour bar and before the
  downloads row.
- **Probability of a class: caption** (§0.1; only when `meta.class_id` is present). The visible label stays `Library call:
  integrate.post_to_voronoi_columns`. `meta.library_call` holds, one per line: the library call(s) that gave the geometry and
  the cell selection (key `Mode`, else `Entropy`, written as called), then the Entropy call when there is an uncertainty
  block (as in the uncertainty note below), then **one `#` comment line** that is always last and says the values are read
  from `/M{im}/P[:, index, iz]` by the app, for example
  `# values: /M1/P[:, 1, iz] of POST.h5 (class_id 2, sand), read by the app: post_to_voronoi_columns has no class option
  yet`. The `<pre>` shows all of it; the comment is part of the text so a copied call stays honest and nobody mistakes
  the values for a library result. A visible `hint` under the build result line says the same in a sentence:
  `Probability of class {id} {name}: the cells come from post_to_voronoi_columns; the probabilities are read from
  /M{im}/P by this app, because the library has no class option yet. The picture is not a library figure.` (`{name}`
  omitted when empty; the dataset in `--font-mono`). It is not shown for any other statistic.
- **Uncertainty note** (§3.1; only while `Transparency from uncertainty` is on, removed as soon as it is off): a
  visible `hint` paragraph directly under the build result line (the dataset in `--font-mono`): `Transparency from
  {stat} (/M{im}/{stat}, integrate_posterior_stats) is a display option of this app: plot_voronoi_3d has no such option,
  so this picture is not the library figure. Faded colours mix with what is behind them; read values from the hover
  readout.` With an uncertainty block, `meta.library_call` holds both `post_to_voronoi_columns` calls (statistic, then
  `key='{stat}'` with `ii=columns['sounding']`), one per line, and the `Show Python` `<pre>` shows both. The canvas
  overlay (top right, under `Vertical exaggeration 10×`, same `--color-surface` halo) reads `Faded by {stat} (app
  option)` while it is on, so a screenshot carries the note too.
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
  log10 over 200 steps and shows and stores value units. Linear: 200 steps. Categorical (the Mode statistic): integer class ids, step 1, output
  `{id} {class name}`. **Probability** (`meta.class_id` present): linear, 200 steps, extent exactly `[0, 1]`, output
  `{value}` with 3 significant digits, `aria-valuetext` `probability {value}`. Default: the full range, so nothing is
  hidden at first; raising `Lowest value drawn opaque` (for example to 0.5) is how the likely region is isolated. Then a
  `Full range` button.
  A prism is **inside** when `lo <= value <= hi`. Inside prisms are drawn opaque; the others belong to the outside group.
- `Opacity outside the range` range 0 to 1, step 0.05, default 0.05 (the library default), output `0.05`. At 0 the outside
  group is not drawn. Translucency uses vtk.js order-independent translucency.
- `Transparency from uncertainty` (checkbox, default off) and its controls: §3.1.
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
  For a probability `{label}` is the colour bar text with the model in front and `{value}` has 3 significant digits
  (`formatTick`), for example `M1 lithology Probability of class 2 sand: 0.623 (sounding #1204, line 101, layer 7: depth
  12.0 to 15.5 m, elevation 30.1 to 26.6 m)`; with §3.1 on, the Entropy suffix follows unchanged (`; Entropy 0.41, opacity 0.59`).
  The hovered prism gets a thin `--color-text` outline. With nothing under the pointer: `Point at a prism to read its value.`
  While `Transparency from uncertainty` is on (§3.1), the readout appends the cell's uncertainty and the opacity it is
  drawn with: `; {stat} {u_value}, opacity {alpha}`, for example `Resistivity: 43.2 (sounding #1204, line 101, layer 7:
  depth 12.0 to 15.5 m, elevation 30.1 to 26.6 m); LogStd 0.231 decades, opacity 0.54`. `{u_value}`: LogStd and Std with
  3 significant digits (`formatTick`), LogStd followed by ` decades`; Entropy with 2 decimals (`Entropy 0.41`). `{alpha}`
  is the drawn (quantised, §3.1) opacity with 2 decimals. A cell with a NaN uncertainty states that explicitly instead:
  `; uncertainty ({stat}): no value (drawn opaque)`, for example `...elevation 30.1 to 26.6 m); uncertainty (LogStd): no
  value (drawn opaque)`. An outside cell reads `; {stat} {u_value} (outside the opaque range: opacity {opacity_out})`, or
  with a NaN uncertainty `; uncertainty ({stat}): no value (outside the opaque range: opacity {opacity_out})`. When the
  option is off, the readout is as above, unchanged.
- **Focus line** (`aria-live=polite`, like Explore's `FocusLine`): `Focus: sounding #{s}, line {l}, x {x} m, y {y} m.`

### 3.1 Transparency from uncertainty (owner-approved display option, 2026-11-13)

Cells inside the opaque range fade by the posterior uncertainty of the cell, so that a well-resolved structure stays solid
and a poorly resolved one turns see-through. It is a display option of the app (Tier 2, no `plot_voronoi_3d` kwarg, §0).
With the checkbox off nothing in this section applies and the view is exactly as without it.

**Rule** (per cell whose value is finite; `s` = strength):

| Cell | u | Opacity |
|---|---|---|
| inside the opaque range (`lo <= value <= hi`), discrete model | `clamp(Entropy, 0, 1)` (the library's normalised Shannon entropy) | `1 - s * u` |
| inside, continuous model | `clamp((σ - σ_low) / (σ_high - σ_low), 0, 1)`; when `σ_high == σ_low`: 0 for `σ <= σ_low`, else 1 | `1 - s * u` |
| inside, uncertainty NaN | 0 (no uncertainty to fade by: the cell stays opaque, owner decision 2026-11-13) | 1 |
| outside the opaque range | not used | `opacity_out` (unchanged) |

- σ is the block of `meta.uncertainty_stat`: `LogStd` (std of log10 of the realizations, in decades) or `Std` (in the
  model's unit), chosen as in §0. σ, `σ_low` and `σ_high` are always in the statistic's own units (never log10 of Std,
  even when the slider is log-spaced).
- A cell with opacity 0 (`s = 1`, `u = 1`) is not drawn and cannot be picked, like the outside group at opacity 0.
- A NaN uncertainty never fades a cell, so an opaque cell is not proof of a known, low uncertainty. Therefore the browser
  counts, once per build, the built cells with a finite value and a NaN uncertainty (`n_unc_missing`, a plain count of
  cells). When it is above 0 and the option is on, the hint line (row 5) and the summary (§4) name it, and the hover
  readout and the column table show `no value` for each such cell.
- Colours never change: each cell keeps its LUT colour (the library's); only its opacity changes. The colour bar is
  unchanged. Slices stay opaque and ignore this option, as they ignore the threshold.

**Rail** (in the Volume group, directly after `Opacity outside the range`, before `Vertical exaggeration`):

```
Continuous (both LogStd and Std in the file)          Discrete
[x] Transparency from uncertainty                      [x] Transparency from uncertainty
    Uncertainty statistic [LogStd (decades)  ▾]      Strength      [--------o--]  0.80
    Uncertainty range (LogStd, decades)                    Opacity 1 at entropy 0, down to 0.20
      Solid below  [--o---------]  0.05                    at entropy 1.
      Faded above  [--------o---]  0.4
      [Default range]
    Strength       [--------o--]  0.80
    Solid at LogStd 0.05 decades or less; opacity
    0.20 at 0.4 decades or more.
```

The sub-controls are indented by `--space-3` under the checkbox. Top to bottom:

| # | Control | Label (visible `<label>` / legend) | Range, step | Default | `<output>` | `aria-valuetext` |
|---|---|---|---|---|---|---|
| 1 | checkbox | `Transparency from uncertainty` | | off | | |
| 2 | `<select>` (continuous only, only when both `LogStd` and `Std` are among the built model's stats) | `Uncertainty statistic`; options `LogStd (decades)`, `Std (model units)` | | `meta.uncertainty_stat` | | |
| 2' | text (continuous with only one of them) | a `hint` line `From {stat}` instead of the select | | | | |
| 3 | `<fieldset>`, continuous only | legend `Uncertainty range (LogStd, decades)` or `Uncertainty range (Std, unit of {label})`, `{label}` the panel's label of §0 (the meta has none), for example `Uncertainty range (Std, unit of M1 resistivity Median)` | | | | |
| 3a | `input type=range` | `Solid below` (σ_low) | extent `meta.uncertainty_range`, 200 steps (scale below) | `uncertainty_percentiles[0]` (p5), clamped to the extent | `{σ_low}` (3 significant digits, `formatTick`, trailing zeros dropped: `0.05`, `0.4`, `85`, `0.231`) | `LogStd 0.05 decades` / `Std 12.3` |
| 3b | `input type=range` | `Faded above` (σ_high) | as 3a | `uncertainty_percentiles[1]` (p95), clamped | `{σ_high}` | as 3a |
| 3c | button | `Default range` (sets both to p5 / p95) | | | | |
| 4 | `input type=range` | `Strength` | 0 to 1, step 0.05 | 0.8 | `0.80` (2 decimals, as the opacity output) | `strength 0.8`; at 0: `0, no fading` |
| 5 | `hint` line (plain text, not a live region; follows the sliders) | continuous: `Solid at {stat} {σ_low} or less; opacity {1 - s} at {σ_high} or more.` (values with 3 significant digits as the outputs; LogStd values followed by ` decades`); discrete: `Opacity 1 at entropy 0, down to {1 - s} at entropy 1.` At `s = 1` the ends read `hidden at {σ_high} or more.` / `down to hidden at entropy 1.`; at `s = 0` the line is `Strength 0: nothing fades.` When `n_unc_missing > 0` a second sentence follows in every case: `{n_unc_missing} cells have no {stat} value and are never faded.` (`1 cell has no {stat} value and is never faded.` for one; thousands separators as in the caption). | | | | |

- **Range handles:** as the opaque range, two stacked inputs with a dual-handle look; they cannot cross, each clamps at
  the other.
- **Slider scale:** `LogStd`: linear over 200 steps (it is already in decades). `Std`: log10 over 200 steps when
  `uncertainty_range[0] > 0` and `uncertainty_range[1] / uncertainty_range[0] >= 100` (two decades or more: Std is
  unbounded, and a few extreme cells would otherwise squeeze the useful part of the range into a few steps), else linear
  over 200 steps. Both ends map exactly to the extent (the `thresholdSliderScale` pattern). The slider shows and stores
  σ units.
- **Discrete:** only rows 1, 4 and 5 (Entropy is already 0..1; no statistic choice, no range).
- **Changing the uncertainty statistic** (row 2) is itself the request for a new build, the only build that does not
  start from the Build button: a `voronoi3d` job with the **shown model's** build parameters (`grid` of §7, not the
  form's fields: unapplied edits of the form stay unapplied, and the stale banner is unaffected) and the new
  `uncertainty_stat`. It runs in the build form's `JobStatusView` (progress, Cancel, and the confirm step when the shown
  build's `seconds_max` is above `AUTO_SECONDS`). The shown model stays visible and usable while it runs. When it is done
  the view state is rebased (`rebaseVoronoi3dView`, §5): `on` and `strength` are kept, the range resets to the new p5 /
  p95, threshold, slices and camera are kept. On cancel or failure the select shows the shown model's
  `meta.uncertainty_stat` again (it always reflects the shown model, never a pending choice). Focus stays on the select.

**Disabled and hidden states** (a disabled control keeps its value; the reason is visible text tied with
`aria-describedby`, because Tab skips a disabled control):

| Condition | Checkbox | Rows 2 to 5 | Reason (`hint`, directly under the checkbox) |
|---|---|---|---|
| option off | enabled | disabled (shown, values kept) | none |
| `Show volume` off | disabled (value kept) | disabled | none (as the opacity control) |
| no uncertainty block (`meta.uncertainty_stat` null) | disabled, unticked | hidden | without `uncertainty_note`: discrete: `This posterior has no Entropy for M{k}: run integrate_posterior_stats to add it.` Continuous: `This posterior has no LogStd or Std for M{k}: run integrate_posterior_stats to add them.` With `uncertainty_note` (the file has the statistic, the library refused to read it): `No uncertainty for this build.`, then a second `hint` line `The library could not read the uncertainty: {uncertainty_note}` (below). |
| block present, `uncertainty_range` null (no finite uncertainty in the built cells) | disabled, unticked | hidden | `{stat} has no values in the built cells, so nothing can fade.` |
| continuous, `uncertainty_range[0] == uncertainty_range[1]` | enabled | 3a, 3b, 3c disabled | `Every built cell has {stat} {v}: the range cannot be set.` (the rule gives u = 0 for every cell, and a NaN uncertainty also gives u = 0, so nothing fades) |
| a build runs (Build or row 2) | enabled | row 2 `aria-disabled="true"` (not `disabled`: it stays focusable, so focus is not lost when the select itself started the build; a change is ignored while it runs); the others act on the shown model | none |

- **The library's note** (no-block row only): the second line is a separate `<p class="hint">` (muted,
  `--color-text-muted` as every `hint`) directly under the reason, its text exactly `The library could not read the
  uncertainty: ` followed by `voronoi3d_result.uncertainty_note` unchanged, set as text (never as HTML: a `<b>` in the
  note stays literal; no monospace, no truncation in the UI, the server already caps it at 200 characters). It is
  rendered only when the note is present and non-empty, and only in the no-block row (a build with a block has no
  note). The checkbox's `aria-describedby` lists both ids, reason first then note (`"{reasonId} {noteId}"`), so the
  note is read after the reason; without a note it lists the reason alone. Neither line is a live region. A new build
  replaces both with the new build's state.
- **Focus when the block disappears:** when a rebuild started from row 2 comes back done **without** a usable block
  (the no-block row or the no-finite-value row), row 2 is no longer rendered, so the focused control vanishes. Focus
  then moves to the reason paragraph (the first `hint` under the checkbox), which has `tabIndex=-1` (focusable by
  script only, never in the Tab order) and receives `focus()` once, when that build is applied. It shows only the
  shared `:focus-visible` outline every focusable element has (no other style change). Being focused, its text is
  announced, and focus is never lost to the page body. The move happens only when focus is still on row 2 at that
  moment (the user may have moved on while the build ran: then focus is left where it is); a build from the Build
  button, and a row-2 rebuild that keeps a block, move no focus (row 2 keeps it, as above). The reason paragraph has
  `tabIndex=-1` in every disabled row.

**Rendering intent** (`viz-dev`; the exact K and the technique are theirs, within the budgets and tests of §8):

- `buildVolume` today makes the surfaces of two groups (inside opaque, outside at `opacity_out`) and culls the faces
  between cells of one group (header of `src/web/src/viz/voronoi3d/geometry.ts`). Implemented: **quantise u** into K
  levels (K = 16, §8), level `j = round(u * (K - 1))`, drawn opacity `alpha_j = 1 - s * j / (K - 1)`. Each level is
  one region surface with a uniform opacity (one actor); the outside group stays as today; faces are emitted only between
  cells of different groups (both sides, as the inside / outside caps today). The opaque level keeps the exact culling;
  translucent levels show the boundary of their region, not internal walls (the deliberate difference to pyvista that the
  header already documents, extended to the levels).
- Quantising u (not the opacity) means that, for `s > 0`, `Strength` only changes the actor opacities (no geometry: the
  K levels keep distinct opacities, and at `s = 1` the top level is only hidden); the toggle, the range sliders and a
  strength change to or from 0 re-split the groups. The drawn opacity differs from the rule by at most `s / (2 (K - 1))` (0.027 at K = 16, s = 0.8).
- Groups are keyed by drawn opacity: levels with the same opacity are one group. So at `s = 0`, or when every inside cell
  has `j = 0`, the geometry is identical, triangle for triangle, to the option off. Levels at opacity 0 (`s = 1`,
  `j = K - 1`) are not drawn.
- Translucency stays vtk.js order-independent translucency; picking keeps the cell → (column, layer) map.
- The column table (`<details>`, §4) gains the columns `{stat}` and `Opacity` (the drawn one) while the option is on.

## 4. Keyboard and accessibility

- **Focus order:** tablist, build form fields, Build / Run anyway / Cancel, `Copy message` of a failed build (§5.1), canvas
  wrapper, rail (Show volume, low, high, Full range, opacity, then the §3.1 controls in their order: Transparency from
  uncertainty, Uncertainty statistic, Solid below, Faded above, Default range, Strength (disabled and hidden ones are
  skipped); exaggeration, then each slice toggle and position, the four presets, Reset camera), downloads (Download .vtu, Copy view state), then the .vtu line (Run anyway / Do
  not run, Cancel, Save, or Copy message), the column table. Focus is never moved by a state change, except: after `Do not
  run` or `Cancel` of the export, focus returns to `Download .vtu`; and when a rebuild started from `Uncertainty
  statistic` comes back without a usable block, focus moves to the §3.1 reason paragraph (`tabIndex=-1`, the shared
  focus outline), because the select it was on is no longer rendered.
- **Disabled `Transparency from uncertainty`:** its `aria-describedby` is the reason `hint`, plus the library's note
  line when the job status has `uncertainty_note` (§3.1), in that order.
- **Canvas wrapper:** `tabIndex=0`, `role="group"`, `aria-roledescription="3D view"`, `aria-label="3D model of {label}"`,
  `aria-describedby` = summary + key hint (both visible text, as in MapView). Keys: arrows orbit 5° (Shift: 15°), `+` / `-`
  zoom, `0` reset camera, `T` / `S` / `E` / `I` presets, `F` centres on the focused column, `Enter` focuses the column at the
  centre of the view, `[` / `]` move the focus to the previous / next built column (sounding order), Escape cancels a drag.
  The hint text lists exactly these keys.
- **Screen-reader summary** (visible `viz-summary`, refreshed 300 ms after a change):
  `{label}, {n_columns} columns × {n_layers} layers, values {clim0} to {clim1} ({log ? "logarithmic" : "linear"}). Opaque:
  {lo} to {hi}; outside {opacity_out === 0 ? "hidden" : "opacity " + opacity_out}.{transparency} Vertical exaggeration
  {z_scale}×. Slices: {list or "none"}. Volume {shown|hidden}. Focus: sounding #{s}, {value at the layer under the
  surface}|no sounding is focused.` When `n_duplicate > 0`, the duplicate locations sentence of §2 follows. For a probability
  the label carries the class (§0.1) and the values read `0 to 1 (linear)`, for example `M1 lithology Probability of class 2
  sand, 1,200 columns × 30 layers, values 0 to 1 (linear). Opaque: 0.5 to 1; ...`.
  `{transparency}` is empty while §3.1 is off (the summary is then exactly as before); while it is on it is a sentence
  with a leading space: discrete ` Transparency from Entropy, strength 0.8.`; continuous ` Transparency from LogStd 0.05
  to 0.4 decades, strength 0.8.` (Std: ` Transparency from Std 2.1 to 85, strength 0.8.`; values with 3 significant
  digits as the slider outputs, strength as in its `aria-valuetext`). When `n_unc_missing > 0` (§3.1) the hint's sentence follows, for example
  ` Transparency from LogStd 0.05 to 0.4 decades, strength 0.8. 312 cells have no LogStd value and are never faded.`
- **Text alternative to the picture:** `<details>` `Values of the focused column` with a `data-table`: Layer, Depth [m]
  (top to bottom), Elevation [m], Value (`Probability` for a probability, for example `0.623`); while §3.1 is on also `{stat}` and `Opacity` (the drawn opacity, 2 decimals; a
  NaN uncertainty reads `no value` in the `{stat}` column and `1.00 (no value: opaque)` in the `Opacity` column). Empty
  state: `Focus a sounding to list its values.`
- Every slider has a visible `<label>`, an `<output>` and an `aria-valuetext` with units, for example
  `easting 543210 metres`, `opacity 0.05`, `0, hidden`, `10 times`, `43.2 (resistivity)`, `LogStd 0.05 decades`,
  `Std 12.3`, `strength 0.8`.
- **Probability colour honesty (§0.1):** a sequential, perceptually uniform, colourblind-safe ramp (the library's
  `temperature` map) for a quantity from 0 to 1; the class colours are never used for it, so a probability is not read as
  a class. The class is stated in text (label, readout, summary, table), never by colour alone.
- **Transparency and colour honesty (§3.1):** a faded cell's colour mixes with what is behind it, so it no longer matches
  the colour bar exactly; the caption says so and the values stay readable in the hover readout and the column table. The
  option never changes a colour, and it is off by default.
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
| WebGL unavailable / context lost | `3D needs WebGL, which this browser does not provide (or it is switched off). You can still build the model and download it as .vtu.` Context lost: `The 3D view lost its graphics context.` + `Redraw` button (rebuilds from the kept arrays) |

After a rebuild with the same `im` and `key` (and, for `P`, the same `class_id`), the threshold is clamped to the new extent;
with another statistic or another class it resets to the full extent (`[0, 1]` for a probability). Slice positions are clamped and the camera is kept. The first build fits the camera.

`uncertainty_opacity` (§3.1, §7) after a build:
- **First build:** present exactly when the build has a usable block (`meta.uncertainty_stat` not null and
  `meta.uncertainty_range` not null): `{ on: false, stat: meta.uncertainty_stat, range, strength: 0.8 }`, with `range` =
  `uncertainty_percentiles` clamped to `uncertainty_range` (continuous) or `null` (Entropy). Absent otherwise.
- **Rebuild** (`rebaseVoronoi3dView`, also after a change of the uncertainty statistic): when the new build has a usable
  block, `on` and `strength` come from the previous state's field when it had one (else the defaults above); `range` is
  the previous range clamped to the new `uncertainty_range` when `im` and `stat` are unchanged (a new `key` alone keeps
  it: σ belongs to the model, not to the shown statistic), else the new p5 / p95. When the new build has no usable block,
  the field is absent (the checkbox shows the reason of §3.1).
- **Stale detection** (above) does not compare `uncertainty_stat`: it is not a form field. It does compare `class_id`
  (the form's `Class` against `grid.class_id`, `null` equal to `null`): the build request's `class_id` is a build parameter.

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

This applies to the failed phase of `JobStatusView` everywhere: the 3D build, the .vtu export (§6) and the Ask tab's
jobs (`ask.md`), which share that view. `web-dev` implements it once, in `JobStatusView`.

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
  area (the build form row, the .vtu line, or the Ask panel's column).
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
- No `Copy as Python` on the 3D tab: the owner removed it on 2026-10-22, and ADR-0014 limits Copy as Python to
  module run bars. The 3D view is reproduced from `Copy view state` and the caption's library call (folded behind
  `Show Python`, ADR-0016).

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

Field names follow the upstream kwargs (except `uncertainty_opacity`, which has no upstream counterpart, §3.1). Readers
ignore unknown fields and refuse another `version`.

```ts
interface Voronoi3dViewState {
  kind: "integrate_ui.voronoi3d_view";
  version: 1;
  file: string;                        // POST file, relative to the project folder
  grid: {                              // post_to_voronoi_columns kwargs; ii = np.arange(n_total)[::stride]
    im: number; key: string; stride: number; n_total: number;
    iz_step: number; z_max: number | null; r_max: number;
    class_id?: number | null;          // additive (2026-11-13): the PRIOR class id when key is "P", else null or absent.
                                       // NO upstream kwarg yet (post_to_voronoi_columns has no class option, §0.1)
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
  uncertainty_opacity?: {              // §3.1, a display option of the app: NO plot_voronoi_3d kwarg. Absent = off.
    on: boolean;
    stat: "Entropy" | "LogStd" | "Std"; // the dataset /M{grid.im}/{stat} the build read (= meta.uncertainty_stat;
                                        // the server's resolution of the request's
                                        // uncertainty_stat when that was "auto")
    range: [number, number] | null;     // [σ_low, σ_high], lo <= hi, in the stat's own units (LogStd: decades;
                                        // Std: the model's unit, never log10); null if and only if stat is "Entropy"
    strength: number;                   // 0..1, multiple of 0.05
  };
}
```

`grid.class_id` precisely: an integer exactly when `grid.key` is `"P"` (the probability of that class,
`/M{im}/P[:, class index, :]`; `threshold` is then in probability, 0..1, linear), else `null` or absent. It is additive, so the
state stays `version: 1`, but **a reader that does not know `class_id` and reads `key: "P"` cannot reproduce the view** (the
library has no `P` key): it refuses the state with `This view state shows a class probability, which this version cannot
draw.` rather than building another statistic. A reader whose model lacks that id refuses with `The class {id} is not in
this model.` When upstream gets a class option, the field name follows it (a new `version` only if that breaks this one).

`uncertainty_opacity` precisely: when it is present and `on` is true, every cell with a finite value inside `threshold`
(inclusive) is drawn with opacity `1 - strength * u`, where u is `clamp(Entropy, 0, 1)` for `"Entropy"`, else
`clamp((σ - range[0]) / (range[1] - range[0]), 0, 1)` (`range[0] == range[1]`: 0 for `σ <= range[0]`, else 1), and u = 0
(opaque) where the uncertainty is NaN; cells outside `threshold` keep `opacity_out`. The app draws u quantised (§3.1); the state
stores the exact parameters, not the levels. It is absent when the build has no usable uncertainty block. A reader that
does not know the field draws the view without fading, which is the library-equivalent view, so the field is optional and
additive and the state stays `version: 1`. A reader whose build has a different `stat` (or none) treats the field as
off. Readers clamp `range` to their `uncertainty_range` and `strength` to 0..1.

The state lives per file in the tab (not in the project). "Copy view state" is its record. Saving to the project can follow
the ADR-0010 pattern later.

## 8. Budgets and tests

- Threshold, opacity and exaggeration changes: < 100 ms to the next frame at the suggested stride (re-split index buffers
  only; faces shared by two prisms of one column in the same group are culled). Slice drag: < 16 ms of geometry per frame.
  Picking: < 50 ms. These budgets bind on a real GPU only; software WebGL (SwiftShader, CPU rasterising) is expected to be slower, is measured for information and is not a gate (owner decision). Measurements for the uncertainty option: §8, Budgets under transparency.
- Tests: the golden geometry and slices (§0, `qa`); unit tests for extrusion, the inside/outside split (inclusive bounds),
  the slice cuts and log slider mapping (`viz-dev`); form validation, stale detection, state texts, the view state JSON
  (`web-dev`); axe on the built and empty states, and the keyboard path for build → focus → slice (`qa`).
- Added for the probability of a class (§0.1):
  - **Backend** (`core-dev`): `key="P"` with `class_id` returns `values` equal to `/M{im}/P[:, index(class_id), iz]` for the
    same cells in the same order (fixture with 3 classes: each class gives its own array; for the fixture array only, the sum over classes at a cell
    is 1 within 1e-6); `clim [0, 1]`, `log` false, no `classes`, `class_id`, `class_name` (`""` without a PRIOR), `colour_source` (the last three absent for other statistics), `lut` equals the
    temperature map; the cell geometry (`sounding`, `xy`, `poly_*`, `z`, `iz`) equals the library's for the same `ii`;
    `key="P"` without `class_id`, `class_id` with another key, and an id not in the model are 422; a finite Mode with a NaN `P` is no cell, and
    every cell NaN fails with the "no finite value" error; the Entropy block has the same cells; `library_call` has the library call(s)
    and, last, the `#` comment line; the estimate accepts the field; a model without `P` refuses `key="P"`.
  - **Golden** (`qa`): there is no Tier-1 reference for a class (the library has no option), so the test is two-sided: the
    cells equal `post_to_voronoi_columns` on the same file, and the value of each cell at layer `iz` equals the Explore map's
    `P` (`explore_map(stat="P", class_id, layer=iz)`) for the same sounding, within float32; the LUT equals `cmap_rgb` of the
    temperature map and `clim` is `[0, 1]`. When upstream adds the option, this golden is replaced by the library figure.
  - **Web** (`web-dev`): `statsFor3d` keeps `P` for a discrete model and `modelsFor3d` accepts a discrete model whose only
    statistic is `P`; the `Class` select appears only for `Probability of class` (not for Mode, Entropy or a continuous
    model), options `{id} {name}`, default the first class, kept on a model change when valid, cleared on leaving `P`,
    `Choose a class.` when empty; the request carries `key: "P"` and `class_id` (`null` otherwise); a class change makes the
    build stale and `Build again` clears it; the colour bar label `Probability of class 2 sand` (and without a name), no class
    legend; the opaque range `[0, 1]` linear with `probability 0.35` as `aria-valuetext`; the hover readout, summary sentence
    and table header; the caption's comment line and the visible `hint`, absent for other statistics; the view state JSON with
    `grid.class_id` for `P` and without it otherwise, and the refusal texts of §7; `Transparency from uncertainty` uses
    Entropy for a probability (rows 1, 4 and 5).
  - **qa:** axe on the built state with a probability (light and dark); the keyboard path Statistic → Class → Build → opaque
    range; visual regression of the colour bar and canvas with a probability.
- Added for the library message, duplicates and the .vtu export: `JobStatusView` shows `error_detail` in the `<pre>` below
  the alert, only when present, unchanged and as text (a `<b>` in the detail stays literal), with `Copy message` and the
  clipboard fallback (`web-dev`, also in the Ask tab's slots); the duplicate locations line with n = 0, 1 and 77, and its
  sentence in the summary (`web-dev`); each .vtu state of §6 including confirm above `AUTO_SECONDS`, cancel, refused and
  expired (`web-dev`); axe on a failed state with a detail and on the .vtu running and refused states, and the keyboard
  path Download .vtu → Run anyway → Cancel → focus back on Download .vtu (`qa`).
- Added for transparency from uncertainty (§3.1):
  - **Budgets:** toggling the option, moving `Solid below` / `Faded above` and moving `Strength`: < 100 ms to the next
    frame. With u quantised, a strength change between non-zero values is expected to touch no geometry. The gate is the
    < 100 ms to the next frame on a real GPU at the suggested stride (about 100,000 layer cells); software WebGL is not a
    gate. `qa` measures it in a browser (`tests/perf/`). If a fixture misses it on a real GPU, `viz-dev` lowers K (not
    below 8) and notes the K used here.
    Measured (qa + viz-dev, Chromium, 71,151 prisms, about 1.0 M translucent triangles, 16 levels): Intel iGPU re-splits
    (toggle, either range slider step, `Default range`, strength from 0, opaque-range step) 39 to 54 ms; a 2x model 56 to
    92 ms (tight); a 4x model 122 to 134 ms (over, out of scope: the suggested stride now keeps models near 100,000 layer
    cells); SwiftShader 164 to 177 ms (not a gate). Strength between non-zero values and camera rotation: 17 to 49 ms on
    real GPUs. Optional next lever: move `buildVolume` to a worker.
  - **K = 16 levels** (as implemented). Triangle count with the option on (K = 16, default range p5 / p95, s = 0.8), at
    about 71,000 cells, reported in the geometry tests: smooth fixture 81,518 → 986,842, rough fixture 81,582 →
    1,160,840, that is **12 to 14×** the option-off count. This is recorded, not a target (an earlier "at most 2×" target
    is withdrawn). The option-off count is not a fair yardstick: with the option off all inside cells are one group, so
    every shared face is culled and only the outer hull of one solid body is drawn. With the option on, neighbouring
    cells are usually in different levels (u varies from cell to cell), and every face between two levels must be drawn
    from both sides for the translucency to read; the count then grows with the number of level boundaries, which is
    the picture the option asks for, not waste.
    Extra memory: the float32 block (`n_columns × n_layers × 4` bytes) plus one byte per cell for the level.
  - **Unit tests of the rule** (`viz-dev`, a pure function beside `colour.ts`): discrete u = clamp(Entropy) (−0.01 → 0,
    1.2 → 1); continuous u linear between the bounds, 0 at and below σ_low, 1 at and above σ_high; `σ_low == σ_high` gives
    0 / 1 by `σ <= σ_low`; NaN uncertainty with a finite value gives u = 0 and opacity 1 at every strength (also at
    `s = 1`, and also when `σ_low == σ_high`); `n_unc_missing` counts exactly the built cells with a finite value and a
    NaN uncertainty (inside and outside the opaque range); NaN value gives no cell; opacity `1 - s * u`; outside cells
    keep `opacity_out` whatever their uncertainty; opacity 0 is not drawn and not pickable; quantisation
    `j = round(u (K - 1))` with `|alpha_drawn - alpha_rule| <= s / (2 (K - 1))`.
  - **Unit tests of the defaults** (`viz-dev`, `web-dev`): the default range is `uncertainty_percentiles` clamped to
    `uncertainty_range`; `range` is null for Entropy; `Default range` restores it; the Std slider is log-spaced exactly
    when `min > 0` and `max / min >= 100`, linear otherwise, LogStd always linear, both ends exact; the rebuild rules of
    §5 (same `im` and `stat` clamps the range, another `stat` resets it, `on` and `strength` kept, field absent without a
    usable block).
  - **Golden, option off** (`qa`): the existing goldens of §0 run with the option off and stay unchanged (no new
    reference file, no regenerated one).
  - **Unit-level check instead of a golden, option on** (`viz-dev`; there is no Tier-1 reference): on the golden fixture
    with an uncertainty array (the fixture's `/M{im}/LogStd` or `Std`, and `Entropy` for a discrete model; a seeded
    synthetic array with some NaN where the fixture has none; the array must contain NaN at some finite-value cells), an
    independent float64 implementation of the §3.1 rule in the test assigns each cell its level; then (1) every drawn
    inside cell belongs to exactly one group, whose opacity equals the cell's drawn opacity; (2) the cells of all groups
    plus the outside group equal the option-off cells minus the cells at opacity 0; (3) every cell keeps its option-off
    colour (the LUT is untouched); (4) no cap or lateral face lies between two cells of the same group; (5) at `s = 0`,
    and with every u = 0, the geometry equals the option-off geometry triangle for triangle; (6) every inside cell with a
    NaN uncertainty is in the opaque group (opacity 1) at `s = 0.8` and at `s = 1`, and the hover readout of such a cell
    reads `uncertainty ({stat}): no value (drawn opaque)`. A view with every uncertainty NaN therefore equals the
    option-off view.
  - **Backend** (`core-dev`, needs of §0): the `uncertainty` block equals the library's read of `/M{im}/{stat}` for the
    same cells (same order, same NaN mask), `uncertainty_range` and `uncertainty_percentiles` are over the cells with a
    finite value and a finite uncertainty, both null when there is none, no block and `uncertainty_stat` null when the
    request has null or the dataset is missing, `"auto"` resolved after the first library call for a discrete (Entropy),
    a log-scale (LogStd) and a linear-scale (Std) model, with the fallback in the order of §0 and to none for a model
    without any of them, and the estimate's `bytes` includes the block. The second call never fails the build: a
    library refusal there (`ValueError` for a statistic NaN in every selected sounding, `KeyError`) gives a done job with
    the first call's result, no block, `uncertainty_stat` null, one call in `library_call` and
    `voronoi3d_result.uncertainty_note` set (one line, at most 200 characters, no file path); a named `uncertainty_stat`
    missing from `/M{im}` gives a done job with no block and no note (no 409 at estimate or start); a successful second
    call gives no note.
  - **Web** (`web-dev`): every row of the disabled-state table of §3.1 (including both reason texts), the hint line at
    s = 0, 0.8 and 1, the statistic select starting a build with the shown model's `grid` and the new stat (and showing the
    shown stat again after Cancel), the summary sentence, the caption note and the overlay line present only while on,
    the hover readout and column table additions (including the `no value (drawn opaque)` texts for a NaN uncertainty,
    inside and outside the range), the `n_unc_missing` sentence in the hint and the summary at 0, 1 and 312, the view state JSON with and without `uncertainty_opacity`, the
    build request's `uncertainty_stat` (`"auto"` on a first build and for another model than the shown one, the shown
    `meta.uncertainty_stat` while the form's model is the shown one, so `Build again` keeps an explicit choice), and the
    statistic select `aria-disabled` (not `disabled`, focus kept, a change ignored) while a build runs. The library's
    note: in the no-block row with `uncertainty_note`, the reason reads exactly `No uncertainty for this build.` (not the
    `run integrate_posterior_stats` text, which stays when there is no note) and the second `hint` line reads exactly `The library could not read
    the uncertainty: {uncertainty_note}`, a note containing `<b>` renders literally, and the checkbox's
    `aria-describedby` is `"{reasonId} {noteId}"`; without the note there is no second line and `aria-describedby` is the
    reason id alone; with a block there is never a note line. Focus: a rebuild from the statistic select that returns
    without a block leaves `document.activeElement` on the reason paragraph (`tabIndex` -1), not on `body`; one that
    returns with a block keeps focus on the select; a Build-button build without a block moves no focus.
  - **qa:** axe on the built state with the option on (continuous and discrete) and with the checkbox disabled (reason
    shown, with and without the library's note line); the keyboard path Transparency from uncertainty → Solid below →
    Faded above → Strength with `aria-valuetext`; the statistic select → rebuild returning without a block → focus on
    the reason paragraph (announced, not on the page body);
    visual regression of the rail and of the canvas with the option on and off, light and dark.
