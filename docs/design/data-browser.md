# Data browser (observed data with prior and posterior data)

Status: slice 1 implemented 2026-11-03 (plan `docs/superpowers/plans/2026-11-03-data-browser.md`). Owner request: browse the
OBSERVED data sounding by sounding, with the prior's data behind and the posterior's predicted data on top, to see the fit.
**2026-11-10: one data plot (design contract, §One data plot).** The full-width region data panel of 2026-11-04 and its
discoverability amendment of 2026-11-10 are superseded: a lasso or box region is now drawn in the same plot as the focus.
Their text is in git history (`3194736`, `docs/design/data-browser.md`).

## Where

- **DATA file** in the file list: the browser replaces the plain figure. A "Prior data" picker lists the PRIOR files of the
  project (default none; remembered per DATA file for the session). The library figure (`plot_data`) stays below, collapsed,
  and opens by itself when there is nothing to browse.
- **POST file**: the "Data" tab (Explore | Data | 3D | Ask; Ask was Decision until ADR-0018). DATA and PRIOR are the files the POST names (`f5_data`,
  `f5_prior`).

## Layout

Controls row: Prior data (DATA only) · Data type (`D{id}` with label and number of values; "not used in the inversion" from the
POST's `id_use`) · Colour the map by (observed data | ELEVATION | CHI2, T, EV... of a POST) · Data number slider · Line.
Below, two columns (one column under 900 px): **left** the map (all soundings, focus ring with its label, selected line,
region outline), colour bar, the focus readout ("Sounding #i, line L, x, y, value; T, CHI2") and the region line (§Under the
map); **right** the one data plot (§One data plot). Nothing is drawn below the two columns any more.

## Data plot

The library's `plot_data_prior_post` panel, drawn by the sounding view's `drawDataPanel`, back to front: prior sample (200 random
realizations of `/D{id_prior}`, dim, PRIOR colour), posterior predicted data (`PRIOR/D{id_prior}[i_use[i, :200]]`, grey),
`d_obs` ± 2·`d_std` band (dashed edges), `d_obs`. y log, x "data number" (0-based, as the library). A data type with ONE value
(flight altitude) is drawn as density histograms of prior and posterior with the observed value as a vertical line, as the
library's `plot_data_prior_post` does; the dashed ±2σ lines are our addition (the library's histogram view has none).
"Show prior data" hides the prior sample. 200 (was 100) since 2026-11-10: §Nshowmax. With a lasso or box region the same
plot shows the region (§One data plot).

## Selection and keys (one selection model, AGENT.md rule 6)

- Click a dot: focus and its line (as in Explore). The browser starts on sounding 0, so the plot is never empty. With a region,
  a click on a curve of the plot also sets the focus (§Hover and click).
- Arrow keys move the focus in their screen direction. The main axis of the focus sounding's line (east-west or north-south)
  decides: the two arrows of that axis step along the line (Shift: 10), the other two jump to the nearest sounding of another
  line within ±60° of the arrow. Page Up/Down: 100 along the line; Home/End: line ends. Ctrl + arrows pan the map. The map
  recentres on the focus when it comes within 10 % of an edge (`followFocus`). With a region the keys work the same; the
  focus may leave the region (it is then drawn with `(outside the region)`, §Title).
- The keys work while the map or the plot has keyboard focus (the handler sits on the element around both); sliders and
  selects keep their own keys.

## Speed

Observed data of the whole selected line is fetched once (`/data/line`, LRU of 8 lines): stepping along a line costs no
request. The prior sample is the same for every sounding (fetched once per data type and PRIOR, `nr=200`). Only the
posterior's predicted data is fetched per sounding, 120 ms after the last step (the last focus wins; earlier requests are
aborted). Measured on the 155,820 × 37 example with nr = 100: summary 28 ms, map 26 ms, sounding 15 ms, prior 11 ms (backend
test); first map with focus 0.15 s in the browser. qa re-measures the sounding and prior routes at nr = 200 (budget: sounding
≤ 40 ms, prior ≤ 25 ms on that example). A region adds two requests per region change (§Loading), never per focus step.

## Colours

The map coloured by observed data follows `plot_data_xy` (viridis); limits are the 1st–99th percentile of the values shown,
log when positive over ≥ 2 decades (`colour_rule: data_percentiles`, said in the colour bar caption). Scalars keep the explore
rules (`plot_T_EV`). Plot colours are the tokens `--color-kind-prior` (prior), `--color-text` (posterior), `--color-kind-data`
(observed), `--color-surface` (the halo of the focus in region mode), `--color-accent` over a `--color-text` halo (the hovered
curve). No new token.

## One data plot: focus and region (2026-11-10)

Owner feedback 2026-11-10 on the Data tab: "I do not think we need TWO data figures. Simply use the one at the top right. That
looks nice and should also be able to plot multiple data. It would be nice to plot a maximum of Nshowmax=200 realizations of
prior and posterior data, as this would make the plot fast." Owner decisions the same day:

1. **One data plot, the top-right one.** No region: the focused sounding, as before. A lasso or box region: the same plot shows
   the region (observed data of its soundings, prior and posterior predicted realizations) and the focused sounding on top in
   a stronger style.
2. **Nshowmax = 200 caps every curve family** (§Nshowmax). Percentile statistics, where kept, still use all soundings
   (backend-computed, as now).

Owner answers 2026-11-10 to the questions of this contract: (a) `Copy as Python` dropped, confirmed; (b) region mode draws
the observed band, p5–p95 of `d_obs` over ALL the region's soundings, behind the curves, with its p50 line (§Layers);
(c) drawing a region never moves the focus, confirmed.

Implementers: `core-dev` (route extension, §Backend), `viz-dev` (`DataPlot` region mode; retire `RegionDataPlot`), `web-dev`
(`DataBrowser` wiring; remove `DataRegionPanel` and the panel discoverability), `qa` (§Tests), `docs-writer`
(`docs/user/data-browser.md`, §Implementers), `parity-scout` (ledger row of `plot_data_prior_post`). Order: core-dev merges the
route and the regenerated contract first; viz-dev and web-dev then work in parallel against the `region` prop below.

### Nshowmax

One web constant `NSHOWMAX = 200` (web-dev; replaces `PRIOR_SAMPLE` and `POSTERIOR_REALIZATIONS` of `useDataBrowser.ts` and
`REGION_CURVES`, `REGION_POSTERIOR_*` of `regionPanel.ts`) sets every family's cap:

| Family | Single sounding (no region) | Region |
|---|---|---|
| Prior realizations | `/data/prior?nr=200` (merged POST: `/data/sounding?nr_prior=200`) | the same `/data/prior?nr=200` sample (merged POST: none, §States) |
| Posterior predicted realizations | `/data/sounding?nr=200`: `i_use[i, :200]` | `/data/region/posterior` `n_post_curves=200`: ≤ 200 rows sampled across the region (§Backend) |
| Observed curves | the focus only | `/data/region` `n_curves=200`: ≤ 200 soundings (the existing seeded subsample) |

The library's own default is `plot_data_prior_post(..., nr=200)`, so the single-sounding plot now matches it. Explore's
sounding view is out of scope (keeps its own count).

### The two modes

| | Single mode (`region` null, or 0 soundings, or a mask that does not fit the map) | Region mode (a region with ≥ 1 sounding) |
|---|---|---|
| Title | the focus label, as today (`b.sounding.meta.label`) | §Title |
| Layers | today's four (§Data plot) with 200 realizations | §Layers |
| Hover / click | none (every curve is the focus's) | §Hover and click |
| Legend | today's list + `Show prior data` | §Legend and controls |
| Table | none | `Show as table` (§Table) |

Switching mode never moves the page and never changes the focus: a region adds to the plot, it does not replace the focus.
`Clear region` (map toolbar), Escape or Delete on the map return to single mode at once (the focus's sounding answer is
already there: the sounding request is the same in both modes).

### Layers in region mode, back to front

Series differ by width, markers, dash and opacity, not only by colour (in the dark theme all three hues are light).

| # | Layer (source) | Style |
|---|---|---|
| 1 | Prior realizations (`/data/prior` rows 3…, ≤ 200) | 1 px solid `--color-kind-prior`, alpha 0.08 (single mode's `PRIOR_ALPHA`); hidden by `Show prior data` |
| 2 | Observed band fill: p5–p95 of `d_obs` over all the region's soundings (`obs_pct` rows 0 and 2 of `/data/region`) | fill `--color-kind-data`, alpha 0.12, no edge; behind the posterior so the predicted curves read against it |
| 3 | Posterior predicted realizations (`post_curves`, ≤ 200) | 1 px solid `--color-text`, alpha `clamp(40 / n_post_curves, 0.15, 0.4)` (0.2 at 200; 0.4, single mode's value, at ≤ 100) |
| 4 | Observed curves of the region (`curves`, ≤ 200) | 1 px solid `--color-kind-data` + a 3 px square marker at each data number (the library's `i_plot=-1` draws `'-'` and `'*'`), alpha `clamp(15 / n_curves, 0.05, 0.5)` for line and markers |
| 5 | Observed band edges (`obs_pct` rows 0 and 2) | 1 px solid `--color-kind-data`, opaque, no markers; above the clouds so the envelope stays visible |
| 6 | Observed p50 (`obs_pct` row 1) | 2 px long-dashed (8 4) `--color-kind-data`, opaque, no markers |
| 7 | Focus ±2σ band (`d_obs ∓ 2·d_std` of `/data/sounding`) | as single mode: fill `--color-kind-data` alpha 0.2, 1 px dashed (4 3) edges |
| 8 | Focus observed data (`d_obs`) | as single mode (2.5 px solid `--color-kind-data`, 4 px markers) over a 6 px `--color-surface` halo that cuts it out of the clouds |
| 9 | Hovered curve | 2 px solid `--color-accent` over a 4 px `--color-text` halo (accent alone is 2.2:1 on the dark surface) |

Observed band and p50 (layers 2, 5, 6; owner decision (b) 2026-11-10): the statistics come from the server over **all** the
region's soundings (`n_stats`: every selected sounding, or the seeded subsample above 20 million values, `stats_subsampled`),
not over the ≤ 200 drawn curves; the browser draws `obs_pct` as given (rule 2). They are always drawn when they exist (no
toggle). The kind-data styles differ by more than colour: band = translucent fill with thin solid edges, region curves =
thin translucent lines with markers, p50 = long dashes, focus = thick solid line with markers and a halo, focus band = short
dashes. Data numbers with `n_valid = 0` are gaps in layers 2, 5 and 6 (no interpolation across); on the log axis a p5 ≤ 0
ends the fill at the axis edge. One sounding in the region: layers 2, 5 and 6 are not drawn (no spread; p50 is the curve).

- The focus's own posterior predicted data (`d_pred` of `/data/sounding`) are **not** drawn in region mode: layer 3 is the
  region's sample (which holds the focus's realizations when the focus is one of the sampled soundings). Two posterior
  families in one plot would be ambiguous. Clearing the region shows them again.
- The focus is drawn whether or not it lies in the region.
- Axes as single mode: y log (values ≤ 0 or NaN are gaps, no interpolation), x "data number" (0-based) or "gate position".
  The `log` flag of `/data/region` is not used: one plot, one axis rule. Steady axis: `rangeKey` gains the region `version`
  in region mode (`{path}|{prior}|{dataId}|region:{version}`); within one region the axis only grows as the focus moves, and
  it covers layers 1 (when shown) to 8.
- One sounding in the region: the same layers without the observed band and p50 (one observed curve, up to 200 posterior
  realizations of it).

### Single-value data (one value per sounding, histogram mode)

Region mode keeps the histogram panel and its 30 shared bins (`HISTOGRAM_BINS`) over one range that covers every layer:

| # | Layer | Style |
|---|---|---|
| 1 | Prior: density histogram of the ≤ 200 prior values | filled bars `--color-kind-prior`, alpha 0.5 (as single mode) |
| 2 | Posterior: density histogram of the ≤ 200 `post_curves` values | filled bars `--color-text`, alpha 0.4 (as single mode) |
| 3 | Observed: density histogram of the ≤ 200 `curves` values | step outline, 1.5 px solid `--color-kind-data`, no fill (outline vs fill: not colour only) |
| 4 | Observed p5–p95 and p50 (`obs_pct`, all soundings) | a vertical span from p5 to p95 over the full height, fill `--color-kind-data` alpha 0.12, 1 px solid opaque edges; p50 a vertical 2 px long-dashed (8 4) `--color-kind-data` line |
| 5 | Focus | as single mode: vertical 2.5 px `--color-kind-data` line, dashed ±2σ lines, over a 6 px `--color-surface` halo |

Histograms are a binning of the drawn values, the same Tier-2 drawing single mode already does (no new statistic). No hover
or click in histogram mode (there are no curves to pick); the focus is chosen on the map. The legend uses the same words as
§Legend with "histogram" (`observed values of 200 soundings (outline histogram)`).

### Title (`p.viz-sounding__title`)

- Region mode: `Data of {n_selected} soundings in the region (D{id}); focus: {focus label}` and, when the focus is not in
  the region, ` (outside the region)`. One sounding: `Data of 1 sounding in the region (D{id}); focus: …`. Numbers with
  thousands separators. Before the region answer arrives `{n_selected}` is the request's count (`indices.length`).
- Example: `Data of 1,234 soundings in the region (D1); focus: Sounding #1250, line 100201`.

### Legend and controls (replace the five layer toggles)

The region panel's toggle group is gone. Region mode uses the plot's existing static `Legend` list (`viz-legend`, swatches in
each layer's style; viz-dev adds a swatch kind for the thin line with markers), in this order, an item only when its layer
exists:

- `observed data of {n_curves} soundings` (all: `observed data of all {n_curves} soundings`)
- `observed p5–p95, all {n_stats} soundings` (subsampled: `observed p5–p95, a random {n_stats} of {n_selected} soundings`),
  swatch: tinted fill with solid edges
- `observed p50, all {n_stats} soundings` (subsampled: `observed p50, a random {n_stats} of {n_selected} soundings`),
  swatch: long-dashed line
- `focus: Sounding #{i} observed data` and `+- 2 standard deviations` (as single mode)
- `posterior: predicted data of {n_post_curves} accepted realizations from {m} soundings`
- `prior data (random sample of {nrPrior})` (only while shown)

The one control stays `Show prior data` (checkbox, as single mode; its state is shared by both modes for the session). No
other toggle: with ≤ 200 curves per family the plot stays readable and fast, which is the owner's point.

### Table (kept, compact) and Copy as Python (dropped)

- **Kept:** region mode shows a collapsed `<details>` `Show as table` under the legend: data number · soundings with a value
  (`n_valid`, "of {n_stats}") · observed p5 · p50 · p95 (`obs_pct`, all `n_stats` soundings) · median d_std (`std_pct[1]`,
  only with noise) · focus d_obs. Every number is a backend array; the browser computes none. It is the text alternative to
  the curves and the numbers behind the drawn observed band and p50. Its `<caption>`:
  `Observed data of the region by data number: percentiles over {n_stats} soundings.` Single mode has no table (unchanged).
- **Dropped:** `Copy as Python`. It was kept for the region data panel on 2026-11-04, but the owner removed it from Decision
  and 3D (2026-10-22) and from the Explore region panel (2026-11-10, `explore-region.md` §6); the data browser's single mode
  never had it. Confirmed by the owner 2026-11-10 (answer a). (Decision is now the Ask tab, whose answer has Copy as
  Python again, ADR-0018; the data browser is unchanged.) Provenance stays in the caption.

### Caption (the `data-plot__caption` paragraph, also the plot's `aria-label`; AGENT.md §9)

Single mode: today's `dataCaption` (now `200 accepted realizations`, `random sample of 200`), plus one closing sentence (this full form stays in the plot's `aria-label`; the visible form is "Folded" below):
- POST file: `Library figure: integrate.plot_data_prior_post(f_post_h5, i_plot={i}, nr=200, id={id}); its prior sample is
  random on each call, here a seeded sample of 200 distinct realizations.`
- DATA file: `No posterior. Observed data as integrate.plot_data(f_data_h5, i_plot={i}, Dkey='D{id}').` (prior sentence as
  today when a PRIOR is chosen).
- Folded (ADR-0016, `module-form.md` §5 "Folded Python"; as built by viz-dev): the function is named once, by the
  `PythonFold` label `Library call: integrate.plot_data_prior_post` / `Library call: integrate.plot_data` (function name in
  `--font-mono`), followed by the closed `Show Python` disclosure (summary `aria-label="Show Python for the figure"`, no
  Copy button) holding the full call. The **visible** caption sentence no longer names the function:
  - POST file: `The library figure's prior sample is random on each call; here a seeded sample of {n} distinct
    realizations.` With no prior sample shown, there is no closing sentence (the old `Library figure:
    integrate.plot_data_prior_post.` is dropped; the label names it).
  - DATA file: `No posterior: observed data only.`
  The plot's `aria-label` keeps the full sentence with the call, unchanged.

Region mode, sentences in this order, each only when its layer exists:
1. `Region of {n_selected} soundings, D{id}{ of quantity}.`
2. `Observed data of {n_curves} of them (a random sample, seed {seed}) as thin lines with dots.` or, when
   `n_curves = n_selected`, `Observed data of all of them as thin lines with dots.`
   Then: `Shaded band: 5th to 95th percentile of the observed data of all {n_stats} soundings of the region, per data
   number; long-dashed line: their median (p50). Computed on the server over every sounding, not only the drawn curves.`
   (subsampled: `…of a random {n_stats} of the {n_selected} soundings (seed {seed})…`; one sounding: left out). Histogram
   mode: `Shaded span: 5th to 95th percentile of the observed values of all {n_stats} soundings; long-dashed line: their
   median (p50).`
3. `Posterior predicted data: {n_post_curves} accepted realizations from {m} of these soundings ({per_sounding_min} to
   {per_sounding_max} each, the first of each one's i_use).` (equal counts: `({q} each, …)`) or `None of the region's
   soundings has posterior predicted data.`
4. Prior: `A random sample of {nrPrior} prior realizations behind.` / `A prior sample of {nrPrior} is hidden.`
5. `Focus: Sounding #{i}{ on line L}{, outside the region}, observed data with +-2 standard deviations; T {t}, log(EV) {ev},
   CHI2 {chi2}.` (scalars only with a POST, as today).
6. Folded like single mode (ADR-0016): the visible sentence names no function; the `PythonFold` label below the caption
   names it (`Library call: integrate.plot_data_prior_post` / `Library call: integrate.plot_data`) and the closed `Show
   Python` disclosure (`aria-label="Show Python for the figure"`, no Copy button) holds the full call
   (`integrate.plot_data_prior_post(f_post_h5, i_plot=-1, nr=200, id={id})` /
   `integrate.plot_data(f_data_h5, i_plot=ii, Dkey='D{id}', plType='plot')`). The plot's `aria-label` keeps the full call.
   POST: `No exact library figure; the closest, named below, draws the prior and the observed data of 200 random soundings
   of the whole file, without posterior.`
   DATA: `No exact library figure; the closest, named below, draws the observed data.`
7. With `stats_subsampled`: `Band, median and table statistics over a random {n_stats} of the {n_selected} soundings (seed
   {seed}): more than 20 million values.`

### Hover and click (one selection model, AGENT.md rule 6)

Region mode with curves only (not histogram mode, not on a stale drawing):
- Hover picks the nearest curve within 6 px (screen distance to its segments) among the observed curves (layer 4) and, when
  none is that close, the posterior realizations (layer 3). Prior curves are never picked (they belong to no sounding). The
  picked curve is drawn as layer 9 and a tooltip names it:
  - observed: `Sounding #{i}, line {L}: observed` + `data number {g}: {value} {unit}`
  - posterior: `Sounding #{i}, line {L}: posterior predicted` + `data number {g}: {value} {unit}`
  - off the curves, at the nearest data number: `data number {g}: observed p5 {..}, p50 {..}, p95 {..} ({n_valid[g]} of
    {n_stats} with a value)` (`obs_pct`, all soundings).
- Click on a hovered curve = `setFocus(i, line)` with `i` from `curve_index` (observed) or `post_curve_index` (posterior):
  the map ring, the readout, the focus layers and every other view follow. The region stays.
- No highlight, tooltip or click while the drawing is stale (§Loading), so a click never focuses a sounding of an old region.
- Keyboard: no per-curve picking (400 curves); the keyboard path to a sounding is the map's arrows. The pick and tooltip code
  moves from `RegionDataPlot`/`regionData.ts` into the `DataPlot` region mode (viz-dev).

### Under the map (what replaces the 2026-11-10 discoverability items)

| Region state | Line directly under the map (left column, after the focus readout), `hint` style |
|---|---|
| none | `Draw a lasso (L) or a box (B) on the map to plot the data of the soundings inside.` (stays; "all" dropped: ≤ 200 are drawn) |
| 0 soundings | `The region holds no soundings of this map.` (unchanged) |
| ≥ 1 sounding | `Region: {n} soundings, shown in the data plot.` (one: `Region: 1 sounding, shown in the data plot.`) |

- Plain text, not a button, not `aria-live` (the caption announces the region). The stride hint `The map shows every {k}th
  sounding; the region holds the drawn ones.` stays under it when the map is strided.
- **Removed (obsolete, there is no lower panel):** the dashed placeholder (`REGION_PLACEHOLDER`, `.region-placeholder`); the
  jump button (`regionJumpText`, `regionJumpLabel`, `REGION_JUMP_ARROW`, `.region-jump`, the `titleRef`/`frameRef` focus
  target); scroll on draw (`regionScroll.ts`: `jumpToPanel`, `revealPanel`; `pendingScroll` and the browser's
  `onRegionDrawn` handler). `MapView` keeps its `onRegionDrawn` prop (viz-dev; other views may use it); the browser stops
  passing it. No automatic scroll in either layout: in two columns the plot sits beside the map; in one column (< 900 px) it
  follows the readout directly.

### Map tool hints in the data browser

`MapView` takes a per-view override of `MAP_TOOL_PURPOSE` (`DATA_BROWSER_MAP_PURPOSE`). From 2026-11-10:

| Tool | Purpose line in the data browser |
|---|---|
| Pan | `Pan: drag to move, wheel to zoom. Click a dot to see its data.` (unchanged) |
| Lasso | `Lasso (L): select soundings to plot their data together. Drag a free shape; the data plot shows the region.` |
| Box | `Box (B): select soundings to plot their data together. Drag a rectangle; the data plot shows the region.` |

### Loading, changes, errors

- Requests 150 ms after the region `version` settles: `/data/region` (`n_curves: 200`) and, for a POST,
  `/data/region/posterior` (`n_post_curves: 200, percentiles: false`) **in parallel** (the posterior no longer needs the
  observed answer; the server runs at most two region reads at a time). The prior sample and the focus's sounding are not
  refetched (neither depends on the region).
- While a new region loads, the plot at once switches to region mode with what it has: title with the request's count, prior
  (layer 1) and focus (layers 7–8). The observed band, p50 and curves (layers 2, 4–6) arrive together with the
  observed answer. A `LoadingBadge` says `Loading the data of {n} soundings…` until the observed answer,
  then `Loading posterior predicted data of the region…` until the posterior answer; each layer draws when its answer
  arrives. The badge is a status, not an alert.
- Region edit (Shift-add, Alt-remove, a new draw), data type or PRIOR change while loaded or loading: abort the in-flight
  requests (AbortController); the previous region's layers 2–6 stay at single mode's stale opacity (`STALE_FACTOR` 0.35)
  under the badge until the new answers; the answer of an older `version` is never drawn.
- Errors: the backend message in the plot's `role=alert` notice (`viz-notice`); an observed error leaves prior and focus
  drawn; a posterior error leaves the observed layers drawn.

### States of the prior and posterior layers in region mode

| Situation | Behaviour |
|---|---|
| DATA file, no PRIOR chosen | no layer 1, no checkbox; the controls hint `Choose a PRIOR file above…` stays |
| PRIOR that does not fit `/D{id}` | no layer 1; the existing hint |
| Merged POST (`f5_post_bin`) | no layer 1 (each interval has its own prior); under the plot, `hint`: `This posterior is merged from flight-height intervals, each with its own prior: a region has no single prior sample, so no prior data are drawn.` Layer 2 is read through each sounding's interval |
| DATA file | no layer 3, no posterior request |
| No sampled sounding has predicted data | no layer 3; caption sentence 3's alternative |

### Accessibility

- The plot wrapper keeps `role=img`, `tabIndex=0` and the caption as `aria-label`; the caption paragraph stays
  `aria-live=polite`, so a new region and each arriving layer are announced once (no second live region).
- `Show prior data` and `Show as table` are reachable by Tab in DOM order: map → readout → region line → plot → legend →
  checkbox → table.
- Contrast (unchanged tokens): the carriers are the focus line and markers (`--color-kind-data`, light 3.7–4.1:1, dark
  8.3:1 against `bg`/`surface`/`surface-raised`), the hovered curve (`--color-text` halo ≥ 16:1) and the text. The curve
  clouds are translucent context, as single mode's prior and posterior; the `--color-surface` halo keeps the focus legible
  over them. Known gaps for a later token pass, unchanged: `kind-prior` 2.0–2.2:1 in light (a translucent context layer).
- Colourblind: observed curves carry markers, the observed band is a tinted fill with thin solid edges, its p50 long dashes,
  the focus is thick with a halo, the posterior is plain thin lines and the prior is faint; the histogram's observed layer
  is an outline. No layer depends on hue alone. The band edges and the p50 are opaque carriers: light
  `kind-data` 3.7–4.1:1 meets the 3:1 for graphics (at alpha 0.8 it would drop to 2.9:1, so no alpha on them).
- Drawing a region still needs a pointer (keyboard region drawing is out of scope, as in Explore).

### Backend (core-dev): extend, do not duplicate

- `/data/sounding`, `/data/prior`, `/data/region`: **no change.** The browser sends `nr=200` / `nr_prior=200`, `nr=200` and
  `n_curves: 200` (all within today's limits). `/data/region` keeps every block; the browser uses `curves`, `curve_index`,
  `obs_pct`, `n_valid`, `std_pct` and ignores `prior_pct` and `noise_band`. Its defaults may stay (the 2026-11-04 golden
  test relies on them).
- `POST /data/region/posterior` (`RegionPosteriorRequest`, `data_region_posterior`) gains two request fields:
  - `n_post_curves: StrictInt`, 0 … `MAX_REGION_POSTERIOR` (500), **default 0**: at most this many posterior predicted
    realizations, returned as blocks `post_curves [n, G]` and `post_curve_index [n]` (float32, the file index of each row).
  - `percentiles: StrictBool`, **default true**: false skips the medians, `post_pct` and `post_index` (and `max_soundings`,
    `nr` then play no part; `n_sampled`, `n_post_soundings` are 0). Both off (`n_post_curves = 0`, `percentiles` false):
    the constant `422`.
  - With the defaults the body (blocks and values) is today's. Meta (`RegionPosteriorMeta`) gains `n_post_curves` (rows
    returned, 0 by default), `n_post_curve_soundings` (soundings with rows), `per_sounding_min`, `per_sounding_max`,
    `percentiles`; nothing existing changes meaning.
- **Sampling (seeded, deterministic; N = `n_post_curves`):**
  1. `unique` = the sorted distinct indices; `seed = region_seed(sample_key, data_id, unique)` (as today).
  2. Soundings: exactly the draw `data_region` makes for `curve_index`, with count N: `stats_rows` = `unique`, or
     `region_subsample(np, seed, unique, REGION_STATS_ELEMENTS // G)` when `unique.size × G > REGION_STATS_ELEMENTS`; then
     `chosen = region_subsample(np, seed, stats_rows, min(N, stats_rows.size))`, sorted. Factor it into one helper used by
     both functions, so that **with `n_curves == n_post_curves` the posterior's soundings are the observed curves'
     soundings** (the browser sends 200 for both).
  3. Realizations: `m = chosen.size`, `q, r = divmod(N, m)`; the k-th sounding of `chosen` (k = 0 … m−1) takes its first
     `q + 1` (k < r) or `q` accepted realizations, `i_use[j, :q_k]`, duplicates kept, as `/data/sounding` and the library
     take "the first nr". `i_use` holds independent draws (`np.random.choice` in `integrate_rejection`), so its first
     columns are an unbiased sample. Fewer columns than `q_k`: all of them.
  4. Rows read as `_predicted` / `_accepted_rows` read them (a merged posterior through the sounding's interval, its own
     prior), batched per PRIOR file as `_region_medians` does: refactor its row reader into a shared generator, the medians
     on top of it. Soundings without predicted data give no rows and are not refilled.
  5. Row order: by sounding index, then by `i_use` column.
  Examples: 1 sounding → its `i_use[j, :200]`, identical to `/data/sounding?nr=200` `d_pred`; 50 → 4 each; 300 → 200
  soundings, 1 each. At most 200 rows are read (today's medians read 200 × 100), so the request is faster than today's.
- DATA files stay the constant `409`. Regenerate `openapi.json` and the TS client (core-dev owns both). The Explore region
  route (`/explore/region`) is unaffected.

### Tests (qa)

- **Golden, single mode (Tier 1 = `plot_data_prior_post(f_post_h5, i_plot=i, nr=200, id=id)`)** on the example POST, a
  multi-value type and the single-value type: from the library figure's `Line2D` objects, the black (posterior) lines'
  y-data equal the route's `d_pred` rows in order (`i_use[i, :200]`), the red dots equal `d_obs`, the two red lines equal
  `d_obs ∓ 2·d_std`. The library's prior sample is unseeded and with replacement: assert instead that the 200 prior rows of
  `/data/prior` are distinct rows of PRIOR `/D{id_prior}` and that the seed reproduces them. Histogram mode: the arrays fed to
  the bins equal the library's `d_prior` count and its `d_post` values; the bin layout differs on purpose (library 50 bins
  over each sample's own range, here 30 over one shared range): document, do not compare bins. Browser side: the drawn y
  values of each layer equal the arrays (no transform but the log axis).
- **Golden, region route:** for a fixed `ii` and seed: `post_curves[row]` equals `PRIOR/D{id_prior}[i_use[j, c]]` for its
  `j = post_curve_index[row]` and column `c` by rule 3; per-sounding counts follow `divmod`; with `n_curves =
  n_post_curves = 200` the set of `post_curve_index` is a subset of (normally equal to) `curve_index`; a one-sounding region
  gives exactly `/data/sounding?nr=200` `d_pred`; a merged POST reads each sounding's interval; `percentiles` false returns
  no `post_pct`/`post_index`; the default request equals today's golden answer (`tests/golden/data_region/`, kept).
  `region.golden.test.ts` (the `RegionDataPlot` drawing) is replaced by a `DataPlot` region-mode golden: layer order (the
  focus pixel on top of every cloud), y values equal the arrays, alphas as §Layers. The drawn band edges and p50 equal
  `obs_pct` rows 0, 2 and 1, which equal `np.nanpercentile(d_obs[ii], [5, 50, 95], axis=0)` (the existing region golden),
  with gaps where `n_valid = 0`; a one-sounding region draws no band.
- **e2e:** no region: the hint text exactly; draw a box: within 1 s the plot title starts `Data of`, the line under the map
  reads `Region: {n} soundings, shown in the data plot.`, `scrollY` unchanged and focus still on the map; no element below
  the two columns (no `Region data` heading, no placeholder); hover a curve shows a tooltip with `Sounding #`; click it: the
  readout and the title's focus change, the region stays; Shift-add: title count changes, stale opacity then the new answer;
  Escape: single-mode title and the hint back. Merged POST: the merged hint, no prior layer.
- **a11y:** axe zero serious in both modes and histogram mode; Tab order as §Accessibility. **Visual:** light and dark,
  single, region (curves) and region (histogram). **Perf:** region mode hover highlight < 50 ms with 600 curves × 37
  data numbers; plot complete < 1 s after the draw on the 155,820 × 37 example with a 5,000-sounding box.

### Implementers and removals

- **core-dev:** §Backend; backend tests in `tests/backend/test_data_region.py`; regenerated contract.
- **viz-dev:** `DataPlot` gets a `region` prop (null = single mode) carrying the parsed `/data/region` and
  `/data/region/posterior` answers, `nSelected`, `version`, `stale`, the per-layer loading flags, `focusInRegion` and
  `lineOf`, plus an `onPickSounding(index)` callback; it draws §Layers (and §Single-value), the legend, the table, the
  tooltip and the captions. Retire `viz/RegionDataPlot.tsx` (+ test) and the parts of `viz/regionData.ts` the plot no longer
  needs; export changes in `viz/index.ts`. `DATA_BROWSER_MAP_PURPOSE` strings if they live on the viz side.
- **web-dev:** `DataBrowser.tsx` passes the region to `DataPlot`; `useRegionData.ts` sends §Backend's bodies in parallel;
  `NSHOWMAX`; remove `DataRegionPanel.tsx` (+ test), `regionScroll.ts`, the panel strings of `regionPanel.ts` (toggle
  reasons, `regionPython`, placeholder, jump), and the `.region-placeholder`, `.region-jump`, panel CSS; the line under the
  map per §Under the map; the merged hint.
- **docs-writer:** rewrite "See all data of a region" in `docs/user/data-browser.md`: the region shows in the same plot (no
  panel, no scroll, no jump line, no layer buttons, no Copy as Python), ≤ 200 curves per family, the observed p5–p95 band and p50 of all soundings, click a curve to focus,
  `Show as table`.
- **parity-scout:** the ledger row of `plot_data_prior_post` (single mode now matches `nr=200`; region mode has no Tier-1
  figure, the `i_plot=-1` variant is the closest).

## Next slices

2. Line: data along the selected line (curves per data number against distance, prior p5–p95 band, posterior median; image
   mode with the normalized residual), optional "Follow mouse" preview. (The polygon part is the region mode of the data plot.)
3. Drawn profile: polyline with a corridor width.
Also open: the Tier-1 figure `plot_data_prior_post(i_plot=focus)` under the Data tab (render worker needs the PRIOR linked).
