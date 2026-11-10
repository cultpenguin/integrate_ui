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
(golden test). Tokens: `docs/design/tokens.json` only; no new token (light `kind-data` darkened, §A11y). Review outcomes of
2026-11-04 (merge of `feature/data-region`, 389c81a) are folded in below.

**Data in, no science in the browser.** `POST /api/project/data/region` (file, data type, the region's soundings) returns the
blocks `curves [k,G]` (`d_obs` of a seeded random subsample of k ≤ 1000 soundings), `curve_index [k]` (their file indices),
`obs_pct [3,G]` (p5/p50/p95 of `d_obs` over the selected soundings), `n_valid [G]`, `std_pct [3,G]` (the same of `d_std`;
with noise only), `noise_band [2,G]` (lower and upper end of the error bars, `obs_pct[1] ∓ 2·std_pct[1]`; with noise only),
`prior_pct [3,G]` (the `/data/prior` percentiles: the first `n_prior_quantile_rows` = 5,000 realizations of PRIOR
`/D{id_prior}`; with a fitting, non-merged PRIOR only, `prior_source`) and meta `n_selected, n_curves, gates, log, unit, seed,
noise_source, prior_source, n_prior_quantile_rows, id_prior, n_stats, stats_subsampled`. Above 20,000,000 values
(`n_selected × G`) the statistics (`obs_pct`, `n_valid`, `std_pct`, `noise_band`) use a seeded subsample of `n_stats`
soundings and `stats_subsampled` is true; else `n_stats = n_selected`. `POST /api/project/data/region/posterior` (POST only)
returns `post_pct [3,G]` (p5/p50/p95, across a seeded subsample of m ≤ `max_soundings` (default 200) selected soundings, of
each one's median over its first `nr` accepted predicted data), `post_index [m]` and meta `n_post_soundings, nr, seed`. The
browser draws these arrays as given and computes no statistic (rule 2). The soundings sent are the region's file indices
(mask ones × the map stride, as `soundingsInRegion`); a mask whose length differs from the map is ignored (no panel).

### Where

- The panel appears when the selection has a region with ≥ 1 sounding; it spans the full width **below** the two columns
  (map | focus plot). The focused-sounding plot stays where it is and unchanged: the region adds a view, it never replaces
  the focus. `Clear region` (or Escape on the map) removes the panel.
- A region with 0 soundings: no panel; under the map `The region holds no soundings of this map.`
- How the user finds the panel (empty state, scroll on draw, the jump line under the map): §Finding the region data
  (2026-11-10) below. The layout above does not change.

### Finding the region data (2026-11-10)

Owner feedback 2026-11-10: "What is the use of the lasso and box selection tool? I see no use of them." The tools work (a
region opens this panel) but nothing says so: with no region the panel is absent, and when a region is drawn the panel
opens below the map | focus-plot columns, usually below the fold, so the drawing seems to do nothing. This amendment fixes
discoverability only; one slice for `web-dev` (`DataBrowser.tsx`, `DataRegionPanel.tsx`, `regionPanel.ts` strings) plus the
three purpose lines of §Map tool hints (`viz-dev` prop values, or `web-dev` where the override is passed).

**Placement stays.** The panel keeps the full width below the two columns: up to 1,000 curves over G data numbers need the
width, and the right column is the focus plot, which the region must never replace (§Where). Discoverability comes from the
three states below, all shown only when the map is loaded (the panel's own condition: geometry, map data and a data type).

| Region state | Directly under the map (left column, after the focus readout) | Panel slot (full width below the columns) |
|---|---|---|
| none (`region` null) | hint line: `Draw a lasso (L) or a box (B) on the map to plot all data of the soundings inside.` | placeholder: `Region data appear here. Draw a lasso (L) or a box (B) on the map to plot all data of the soundings inside.` |
| 0 soundings | `The region holds no soundings of this map.` (unchanged) | placeholder (as above) |
| ≥ 1 sounding | jump button: `Region: {n} soundings — data below ↓` (one: `Region: 1 sounding — data below ↓`) | the panel |

- `{n}` = the region's sounding count the panel's loading title uses (`indices.length`), thousands separators. It updates
  with every edit (Shift-add, Alt-remove); it is not `aria-live` (the panel title already announces, §A11y).
- **Hint line and placeholder** use the existing `hint` style (`--color-text-muted`, `--size-text-sm`). The placeholder is
  one line in a frame: 1 px dashed `--color-border`, `--radius-md`, padding `--space-3`, margin-top `--space-4`, no
  heading, no fixed height (it must not reserve the 320 px of the plot). The keys named are the map toolbar's
  (`Lasso (L)`, `Box (B)`, `explore-profile.md`); if the data browser's map does not take those keys, the slice wires them
  (same `MapView` toolbar) rather than drop them from the text.
- **Jump button**: a `<button type="button">` styled as a text link: `--color-text`, underline, no background or border,
  `--size-text-sm`; hover thickens the underline; the global focus ring on `:focus-visible`. Not `--color-accent` (accent
  text is 2.2:1 on the dark surface). The arrow `↓` is in an `aria-hidden` span; `aria-label="Region of {n} soundings: go
  to its data plot"`. Activation (click, Enter, Space): scroll the panel into view (`block: "start"`, motion rule below)
  and move keyboard focus to the panel title (`h3` with `tabindex="-1"`, the skip-link pattern), because the user asked
  to go there.

**Scroll on draw (rule).** The panel frame is scrolled into view when, and only when, a region is **created or replaced
by a draw gesture on this browser's map**: a lasso or box completed with no modifier (replace mode), from none, from 0
soundings or from an earlier region. No scroll on: Shift-add or Alt-remove edits (the user is refining on the map and
needs it in view); `Clear region` / Escape; a region set elsewhere (Explore, Decision) or already present when the Data tab
or file opens; a data type or PRIOR change. The trigger is the map's draw-complete event with its mode, not the shared
store's `version` (which also changes for the cases above). Details:
- Scroll when the frame first renders after that event (the loading frame, §Loading), not after the data arrive, so the
  user sees the spinner at once. A replace whose result has 0 soundings does not scroll (no panel; the line under the
  map says why).
- `element.scrollIntoView({ block: "nearest", behavior })`: the smallest scroll that shows the panel, so the map stays in
  view on tall screens. `behavior` is `"smooth"` unless `prefers-reduced-motion: reduce` matches, then `"auto"` (instant).
  The panel has `scroll-margin-top: var(--space-4)`.
- Keyboard focus is not moved: it stays on the map (the user may go on drawing or stepping with the arrows). No scroll if
  the panel's top is already within the viewport.

### Finding the region data: a11y and qa

- A11y: the hint line, the placeholder and the jump button are plain text in DOM order (map → focus readout → hint or
  jump button → focus plot → panel), so a screen reader meets them in reading order. The jump button is reachable by Tab
  and is the keyboard path to the panel; it moves focus, the automatic scroll does not. Drawing a lasso or box still needs
  a pointer (keyboard region drawing is out of scope, as in Explore); the hint names the keys that choose the tool.
  Contrast: muted hint text and `--color-text` on `surface` meet AA for 12 px text in both themes (text-muted light
  `#475569` 7.2:1 on `surface`, 6.9:1 on `bg`; dark `#94a3b8` 6.9:1 on `surface`, 7.3:1 on `bg`); the dashed placeholder border is decorative (the text carries it).
- qa (`tests/e2e/`, `tests/a11y/`, `tests/visual/`): (1) no region: hint line and placeholder with the exact texts above;
  (2) draw a box with the page scrolled to the top: the panel frame's top is inside the viewport within 1 s and
  `document.activeElement` is still the map; (3) then Shift-add and Alt-remove: `scrollY` unchanged, the jump button's
  count changes; (4) scroll to the top, activate the jump button by keyboard: panel title focused and in view; (5) with
  `reducedMotion: "reduce"` emulated, step 2 scrolls with no smooth animation; (6) a region drawn in Explore, then the
  Data tab opened: no scroll, the jump button shown; (7) Escape: back to the hint and placeholder; (8) axe zero serious
  violations in the none and ≥ 1 states; visual screenshots of both states, light and dark.
- Title (h3): `Data of {n_selected} soundings in the region (D{id})` and, after a semicolon, `{n_curves} curves drawn` when
  `n_curves < n_selected`, else `all drawn`. Example: `Data of 1,234 soundings in the region (D1); 1,000 curves drawn`.
  Numbers with thousands separators. With `stats_subsampled`, the title adds `; statistics of {n_stats}` and the caption
  says `Statistics over a random {n_stats} of the {n_selected} soundings (seed {seed}): more than 20 million values.`
  When the map is strided, a hint line: `The map shows every {stride}th sounding; the
  region holds the drawn ones.` One sounding: `Data of 1 sounding in the region (D1)`.
- Axes as the focus plot: x "data number" (0-based, `gates`), y log when `log` (unit from `unit`). Height 320 px (240 px
  under 900 px).

### Layers, back to front (series differ by fill and dash, not only colour)

| # | Layer | Style | Toggle |
|---|-------|-------|--------|
| 1 | Prior p5–p95 (`prior_pct` 0, 2) | fill `--color-kind-prior`, alpha 0.25, no edge | `Prior data p5–p95` |
| 2 | Observed curves (`curves`) | 1 px solid `--color-kind-data`, alpha `clamp(15 / n_curves, 0.05, 0.5)` | `Observed, {n_curves} soundings` |
| 3 | Observed p5–p95 (`obs_pct` 0, 2) | fill `--color-kind-data` alpha 0.15 + 1 px solid edges `--color-kind-data` | `Observed p5–p95 (all {n_selected})`, `(of {n_stats})` when subsampled |
| 4 | Noise (`noise_band`) | error bars at each data number from row 0 to row 1, 1 px `--color-kind-data`, 6 px caps; a lower end ≤ 0 or NaN on a log axis ends at the axis with no cap | `±2·median d_std ({noise_source})` |
| 5 | Posterior p5–p95 (`post_pct` 0, 2; POST only) | 1 px dashed (4 3) `--color-text` edges, no fill | `Posterior predicted p5–p95 and p50 ({m} soundings)`: one toggle for 5 and 6 |
| 6 | Posterior p50 (`post_pct[1]`) | 2 px dashed (6 3) `--color-text` | (with 5) |
| 7 | Observed p50 (`obs_pct[1]`) | 2 px solid `--color-kind-data` | always drawn; a legend key, not a button |
| 8 | Focus (if in the region) / hovered curve | 2 px solid `--color-accent` over a 4 px `--color-text` halo (accent alone is 2.2:1 on the dark surface) | — |

Data numbers with `n_valid = 0` are gaps in layers 3–7 (no interpolation across). One sounding: the curve is drawn 2 px,
layers 3 and 5 are hidden (no spread) and the title says so (`; one sounding: no spread`).

**Legend = 5 layer toggles** (prior, curves, envelope, noise, posterior), in the table's order, then the observed p50 key. A
`role=group` (`aria-label="Region data layers"`) of buttons with `aria-pressed`, each with a swatch drawn in the layer's own
style (fill, solid or dashed line, error bar). Tab reaches each; Space/Enter toggles. A layer that cannot exist is disabled
with the reason as `title`: `Choose a PRIOR file to see its data band.` / `This posterior is merged from flight-height
intervals, each with its own prior: there is no single prior band.` / `This data type has no noise (no d_std): there are no
error bars.` / `Posterior predicted data need a POST file.` / `None of the region's soundings has posterior predicted data.`
The toggles persist for the session (per browser tab), not per region.

### Hover and click (one selection model, AGENT.md rule 6)

- Hover picks the nearest curve within 6 px (screen distance to its segments); it is drawn as layer 8 and a tooltip names it:
  `Sounding #{i}, line {L}` + `data number {g}: {value} {unit}`. Off the curves, the tooltip gives the statistics at the
  nearest data number: `data number {g}: p5 {..}, p50 {..}, p95 {..} ({n_valid[g]} of {n_selected} with a value)`.
- Click on a hovered curve = `setFocus(i, line)`: the map ring, the focus plot and every other view follow. The region stays.
- No hover or click on a stale drawing: while the panel shows an older answer (dimmed, see below) there is no highlight, no
  tooltip and a click does nothing, so a click can never focus a sounding outside the current region.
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
| Lasso | `Lasso (L): select soundings to plot all their data. Drag a free shape; the plot opens below the map and scrolls into view.` |
| Box | `Box (B): select soundings to plot all their data. Drag a rectangle; the plot opens below the map and scrolls into view.` |

Changed 2026-11-10 (owner feedback, §Finding the region data): the lines name the key and say the plot scrolls into view
(was `the data appear below the map`, easy to miss). These purpose lines tell what a tool does once chosen; the hint line
under the map (same section) tells, before any tool is chosen, that the tools exist.

### A11y

- The canvas has `role=img` and an `aria-describedby` summary, updated with the data: `{n_selected} soundings in the region,
  D{id}, {G} data numbers. Observed p50 from {min} to {max} {unit}. Shown: {list of visible layers}.` The title is
  `aria-live=polite` so a new region is announced.
- `Show as table` (a `<details>`): data number · n with a value · observed p5/p50/p95 · median d_std · posterior p50 (POST).
- Contrast: the translucent curves are context; the carriers (p50 lines, band edges, error bars) are opaque. Against the
  light `bg`/`surface`/`surface-raised` and the dark `surface`: `--color-text` ≥ 16:1; `--color-kind-data` light `#0284c7`
  3.7–4.1:1 (was `#0ea5e9`, 2.5–2.8:1, below the 3:1 for graphics; changed 2026-11-04, a token change only: every use is a
  line, border or tinted fill, never text on it), dark 8.3:1. Still below 3:1 in light, for a later token pass:
  `kind-prior` (2.0–2.2:1; here a translucent fill, not a carrier) and `kind-post` (2.3–2.5:1).

### Caption and Copy as Python (AGENT.md §9, rule 10)

No library figure draws this (the closest, `plot_data(..., plType='plot')`, plots against sounding index, not data number).
Caption: `No exact library figure. Raw data: integrate.plot_data(f_data_h5, i_plot=ii, Dkey='D{id}', plType='plot');
statistics: numpy nanpercentile over the region's rows of /D{id}/d_obs.` Provenance clauses, when the layer exists:
`Prior band: p5–p95 of the first {n_prior_quantile_rows} realizations of PRIOR /D{id_prior}.` and `Posterior band: p5/p50/p95
across {m} soundings (seed {seed}) of each one's median over its first {nr} accepted realizations.`, plus the subsample
sentence of §Where. Copy as Python (`ii` written as `np.r_` runs of the region's file indices, short because regions follow
flight lines; `jj` is `post_index` as a literal):

```python
import h5py
import numpy as np
import integrate as ig

f_data_h5, f_prior_h5, f_post_h5 = "DATA.h5", "PRIOR.h5", "POST.h5"
ii = np.r_[1200:1650, 2310:2394]  # the region: 534 soundings (file indices)
# raw data of the region
ig.plot_data(f_data_h5, i_plot=ii, Dkey="D1", plType="plot", hardcopy=False)
D = ig.load_data(f_data_h5, id_arr=[1], ii=ii)
d_obs, d_std = D["d_obs"][0], D["d_std"][0]
pct = [5, 50, 95]
obs_pct = np.nanpercentile(d_obs, pct, axis=0)  # envelope and p50, by data number
std_pct = np.nanpercentile(d_std, pct, axis=0)
noise_band = obs_pct[1] + np.outer([-2, 2], std_pct[1])  # error bars at the p50
with h5py.File(f_prior_h5, "r") as f:
    # first 5,000 realizations of /D{id_prior}
    prior_pct = np.nanpercentile(f["/D1"][:5000], pct, axis=0)
jj = np.array([1203, 1219, 2350])  # post_index: the soundings drawn (seed 123456789)
with h5py.File(f_post_h5, "r") as fp, h5py.File(f_prior_h5, "r") as fr:
    med = []
    for r in fp["/i_use"][jj, :100]:  # first nr accepted realizations of each sounding
        u, inv = np.unique(r, return_inverse=True)
        med.append(np.median(fr["/D1"][u][inv], axis=0))
post_pct = np.nanpercentile(np.array(med), pct, axis=0)
```

Variants: without `d_std` the `plot_data` line is left out (it raises when the file has only `Cd`) and `d_std` is the square
root of the `Cd` diagonal, as the route reads it; no noise at all drops `std_pct` and `noise_band`. The prior lines need a
fitting PRIOR, the posterior lines a POST that is not merged; otherwise they are left out with a `#` comment saying why. With
`stats_subsampled`, a comment gives `n_stats` and the seed (the statistics come from that subsample).

### Golden test (qa, `tests/golden/`)

On the example DATA/POST with a fixed region `ii` and seed: `obs_pct` equals `np.nanpercentile(d_obs[ii], [5, 50, 95],
axis=0)` (NaN at the same places), `std_pct` the same of `d_std[ii]`, `n_valid` equals `np.isfinite(d_obs[ii]).sum(0)`,
`curves` equals `d_obs[curve_index]` with `curve_index ⊂ ii` and the same seed giving the same `curve_index`; `post_pct`
equals `np.nanpercentile` of the medians, and the median of each `j` in `post_index` equals the median predicted data the
sounding route returns for `j`; `noise_band` equals `obs_pct[1] ∓ 2·std_pct[1]`; `prior_pct` equals the `/data/prior`
percentiles (first 5,000 rows of `/D{id_prior}`); above 20M values, the `n_stats` rows drawn with the seed reproduce the
statistics. The Copy as Python snippet, run on the example, reproduces the route's arrays (float32 tolerance). Browser side:
the drawn y values of layers 1 and 3–7 equal the arrays (no transform but the log axis).

## Next slices

2. Line: data along the selected line (curves per data number against distance, prior p5–p95 band, posterior median; image
   mode with the normalized residual), optional "Follow mouse" preview. (The polygon part is the region data panel above.)
3. Drawn profile: polyline with a corridor width.
Also open: the Tier-1 figure `plot_data_prior_post(i_plot=focus)` under the Data tab (render worker needs the PRIOR linked).
