# Data browser (observed data with prior and posterior data)

Status: slice 1 implemented 2026-11-03 (plan `docs/superpowers/plans/2026-11-03-data-browser.md`). Owner request: browse the
OBSERVED data sounding by sounding, with the prior's data behind and the posterior's predicted data on top, to see the fit.

## Where

- **DATA file** in the file list: the browser replaces the plain figure. A "Prior data" picker lists the PRIOR files of the
  project (default none; remembered per DATA file for the session). The library figure (`plot_data`) stays below, collapsed,
  and opens by itself when there is nothing to browse.
- **POST file**: the "Data" tab (Explore | Data | Decision | 3D). DATA and PRIOR are the files the POST names (`f5_data`,
  `f5_prior`).

## Layout

Controls row: Prior data (DATA only) · Data type (`D{id}` with label and number of values; "not used in the inversion" from the
POST's `id_use`) · Colour the map by (observed data | ELEVATION | CHI2, T, EV... of a POST) · Data number slider · Line.
Below, two columns (one column under 900 px): **left** the map (all soundings, focus ring with its label, selected line),
colour bar and the focus readout ("Sounding #i, line L, x, y, value; T, CHI2"); **right** the data plot of the focus.

## Data plot

The library's `plot_data_prior_post` panel, drawn by the sounding view's `drawDataPanel`, back to front: prior sample (100 random
realizations of `/D{id_prior}`, dim, PRIOR colour), posterior predicted data (`PRIOR/D{id_prior}[i_use[i, :100]]`, grey),
`d_obs` ± 2·`d_std` band (dashed edges), `d_obs`. y log, x "data number" (0-based, as the library). A data type with ONE value
(flight altitude) is drawn as the library does: density histograms of prior and posterior, the observed value as a vertical
line with dashed ±2σ lines. "Show prior data" hides the prior sample.

## Selection and keys (one selection model, AGENT.md rule 6)

- Click a dot: focus and its line (as in Explore). The browser starts on sounding 0, so the plot is never empty.
- Arrow keys move the focus in their screen direction. The main axis of the focus sounding's line (east-west or north-south)
  decides: the two arrows of that axis step along the line (Shift: 10), the other two jump to the nearest sounding of another
  line within ±60° of the arrow. Page Up/Down: 100 along the line; Home/End: line ends. Ctrl + arrows pan the map. The map
  recentres on the focus when it comes within 10 % of an edge (`followFocus`).
- The keys work while the map or the plot has keyboard focus (the handler sits on the element around both); sliders and
  selects keep their own keys.

## Speed

Observed data of the whole selected line is fetched once (`/data/line`, LRU of 8 lines): stepping along a line costs no
request. The prior sample is the same for every sounding (fetched once per data type). Only the posterior's predicted data is
fetched per sounding, 120 ms after the last step (the last focus wins; earlier requests are aborted). Measured on the 155,820 ×
37 example: summary 28 ms, map 26 ms, sounding 15 ms, prior 11 ms (backend test); first map with focus 0.15 s in the browser.

## Colours

The map coloured by observed data follows `plot_data_xy` (viridis); limits are the 1st–99th percentile of the values shown,
log when positive over ≥ 2 decades (`colour_rule: data_percentiles`, said in the colour bar caption). Scalars keep the explore
rules (`plot_T_EV`). Plot colours are the tokens `--color-kind-prior` (prior), `--color-text` (posterior), `--color-kind-data`
(observed).

## Region data panel (all data of a lasso or box region)

Status: design contract 2026-11-04. Owner request the same day: "use the lasso tool to select some data and then show ALL
these data responses". Until now the lasso and box set the shared `region` (points outside dimmed) but the browser plotted only
the focus, so nothing seemed to happen. Implementers: `web-dev` (panel, controls, Copy as Python), `viz-dev` (the region plot,
hover/pick, the per-view purpose lines), `core-dev` (the routes below, built in parallel, referenced not changed), `qa`
(golden test). Tokens: `docs/design/tokens.json` only; no new token.

**Data in, no science in the browser.** `POST /api/project/data/region` (file, data type, the region's soundings) returns the
blocks `curves [k,G]` (`d_obs` of a seeded random subsample of k ≤ 1000 soundings), `curve_index [k]` (their file indices),
`obs_pct [3,G]` (p5/p50/p95 of `d_obs` over ALL selected soundings), `n_valid [G]`, `std_pct [3,G]` (the same of `d_std`) and
meta `n_selected, n_curves, gates, log, unit, seed, noise_source`. `POST /api/project/data/region/posterior` (POST only)
returns `post_pct [3,G]` (p5/p50/p95, across a seeded subsample of m ≤ `max_soundings` selected soundings, of each one's median
predicted data), `post_index [m]` and meta `n_post_soundings, nr, seed`. The prior band is the per-data-number p5–p95 of the
prior sample the focus plot already uses (`/data/prior`, same data type). The soundings sent are the region's file indices
(mask ones × the map stride, as `soundingsInRegion`); a mask whose length differs from the map is ignored (no panel).

### Where

- The panel appears when the selection has a region with ≥ 1 sounding; it spans the full width **below** the two columns
  (map | focus plot). The focused-sounding plot stays where it is and unchanged: the region adds a view, it never replaces
  the focus. `Clear region` (or Escape on the map) removes the panel.
- A region with 0 soundings: no panel; under the map `The region holds no soundings of this map.`
- Title (h3): `Data of {n_selected} soundings in the region (D{id})` and, after a semicolon, `{n_curves} curves drawn` when
  `n_curves < n_selected`, else `all drawn`. Example: `Data of 1,234 soundings in the region (D1); 1,000 curves drawn`.
  Numbers with thousands separators. When the map is strided, a hint line: `The map shows every {stride}th sounding; the
  region holds the drawn ones.` One sounding: `Data of 1 sounding in the region (D1)`.
- Axes as the focus plot: x "data number" (0-based, `gates`), y log when `log` (unit from `unit`). Height 320 px (240 px
  under 900 px).

### Layers, back to front (series differ by fill and dash, not only colour)

| # | Layer | Style | Legend label |
|---|-------|-------|--------------|
| 1 | Prior p5–p95 (a PRIOR chosen, or the POST's) | fill `--color-kind-prior`, alpha 0.25, no edge | `Prior data p5–p95` |
| 2 | Observed curves (`curves`) | 1 px solid `--color-kind-data`, alpha `clamp(15 / n_curves, 0.05, 0.5)` | `Observed, {n_curves} soundings` |
| 3 | Observed p5–p95 (`obs_pct` 0, 2) | fill `--color-kind-data` alpha 0.15 + 1 px solid edges `--color-kind-data` | `Observed p5–p95 (all {n_selected})` |
| 4 | Noise | error bars at the observed p50: ±2·median `d_std` (`std_pct[1]`), 1 px `--color-kind-data`, 6 px caps; a lower end ≤ 0 on a log axis ends at the axis with no cap | `±2·median d_std ({noise_source})` |
| 5 | Posterior p5–p95 (POST only) | 1 px dashed (4 3) `--color-text` edges, no fill | `Posterior predicted p5–p95 ({m} soundings)` |
| 6 | Posterior p50 | 2 px dashed (6 3) `--color-text` | `Posterior predicted p50` |
| 7 | Observed p50 (`obs_pct[1]`) | 2 px solid `--color-kind-data` | `Observed p50` |
| 8 | Focus (if in the region) / hovered curve | 2 px solid `--color-accent` over a 4 px `--color-text` halo (accent alone is 2.2:1 on the dark surface) | — |

Data numbers with `n_valid = 0` are gaps in layers 3–7 (no interpolation across). One sounding: the curve is drawn 2 px,
layers 3 and 5 are hidden (no spread) and the title says so (`; one sounding: no spread`).

**Legend = layer toggles.** A `role=group` (`aria-label="Region data layers"`) of buttons with `aria-pressed`, each with a
swatch drawn in the layer's own style (fill, solid or dashed line, error bar). Tab reaches each; Space/Enter toggles. A layer
that cannot exist is shown disabled with the reason as `title`: `Choose a PRIOR file to see its data band.` /
`Posterior predicted data need a POST file.` The toggles persist for the session (per browser tab), not per region.

### Hover and click (one selection model, AGENT.md rule 6)

- Hover picks the nearest curve within 6 px (screen distance to its segments); it is drawn as layer 8 and a tooltip names it:
  `Sounding #{i}, line {L}` + `data number {g}: {value} {unit}`. Off the curves, the tooltip gives the statistics at the
  nearest data number: `data number {g}: p5 {..}, p50 {..}, p95 {..} ({n_valid[g]} of {n_selected} with a value)`.
- Click on a hovered curve = `setFocus(i, line)`: the map ring, the focus plot and every other view follow. The region stays.
- Keyboard: per-curve keyboard picking is out of scope (1000 curves); the keyboard path to a sounding is the map's arrows.

### Loading, changes, errors

- Request 150 ms after the region `version` settles (lasso drags publish once, but a box redrawn quickly must not queue
  requests). The observed route first; the posterior route starts when the observed answer arrives, so curves and envelope
  never wait for the posterior.
- Observed loading: the panel frame with title `Data of {count} soundings in the region (D{id})` and a spinner `Loading the
  data of the region…`. Posterior loading: its own small spinner inside the posterior toggle plus
  `Computing posterior predicted data of {m} soundings…` in the caption; the rest is already interactive.
- Region, data type or PRIOR changes while loading: abort the in-flight requests (AbortController), keep the old drawing at
  opacity 0.4 under a spinner until the new answer; the answer of an older region `version` is never drawn.
- Errors: the backend message in a `role=alert` line inside the panel; a posterior error leaves the observed layers drawn.

### Map tool hints in the data browser

`MapView` takes a per-view override of `MAP_TOOL_PURPOSE` (a prop; viz-dev). The data browser has no Profile tool yet
(slice 3) and uses:

| Tool | Purpose line in the data browser |
|---|---|
| Pan | `Pan: drag to move, wheel to zoom. Click a dot to see its data.` |
| Lasso | `Lasso: select soundings to plot all their data. Drag a free shape; the data appear below the map.` |
| Box | `Box: select soundings to plot all their data. Drag a rectangle; the data appear below the map.` |

### A11y

- The canvas has `role=img` and an `aria-describedby` summary, updated with the data: `{n_selected} soundings in the region,
  D{id}, {G} data numbers. Observed p50 from {min} to {max} {unit}. Shown: {list of visible layers}.` The title is
  `aria-live=polite` so a new region is announced.
- `Show as table` (a `<details>`): data number · n with a value · observed p5/p50/p95 · median d_std · posterior p50 (POST).
- Contrast: the translucent curves are context; the carriers (p50 lines, band edges) are opaque. Measured against
  `--color-surface`: `--color-text` ≥ 16:1 both themes; `--color-kind-data` 8.3:1 dark but **2.65:1 light** (below the 3:1
  for graphics, the same in the focus plot today). Mitigated here by the 2 px width, the legend and the table; the token fix
  (a darker light `kind-data`, checked against the file-kind badges) is a separate ux-architect change.

### Caption and Copy as Python (AGENT.md §9, rule 10)

No library figure draws this (the closest, `plot_data(..., plType='plot')`, plots against sounding index, not data number).
Caption: `No exact library figure. Raw data: integrate.plot_data(f_data_h5, i_plot=ii, Dkey='D{id}', plType='plot');
statistics: numpy nanpercentile over the region's rows of /D{id}/d_obs.` Copy as Python (`ii` written as `np.r_` runs of the
region's file indices, which stay short because regions follow flight lines):

```python
import numpy as np
import integrate as ig

f_data_h5 = "DATA.h5"
ii = np.r_[1200:1650, 2310:2394]  # the region: 534 soundings (file indices)
ig.plot_data(f_data_h5, i_plot=ii, Dkey="D1", plType="plot")  # raw data of the region
d_obs = ig.load_data(f_data_h5, id_arr=[1], ii=ii)["d_obs"][0]
obs_pct = np.nanpercentile(d_obs, [5, 50, 95], axis=0)  # the panel's envelope, by data number
```

### Golden test (qa, `tests/golden/`)

On the example DATA/POST with a fixed region `ii` and seed: `obs_pct` equals `np.nanpercentile(d_obs[ii], [5, 50, 95],
axis=0)` (NaN at the same places), `std_pct` the same of `d_std[ii]`, `n_valid` equals `np.isfinite(d_obs[ii]).sum(0)`,
`curves` equals `d_obs[curve_index]` with `curve_index ⊂ ii` and the same seed giving the same `curve_index`; `post_pct`
equals `np.nanpercentile` of the medians, and the median of each `j` in `post_index` equals the median predicted data the
sounding route returns for `j`. Browser side: the drawn y values of layers 3, 6 and 7 equal the arrays (no transform but
the log axis).

## Next slices

2. Line: data along the selected line (curves per data number against distance, prior p5–p95 band, posterior median; image
   mode with the normalized residual), optional "Follow mouse" preview. (The polygon part is the region data panel above.)
3. Drawn profile: polyline with a corridor width.
Also open: the Tier-1 figure `plot_data_prior_post(i_plot=focus)` under the Data tab (render worker needs the PRIOR linked).
