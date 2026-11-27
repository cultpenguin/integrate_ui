# Explore: region posterior summary (design proposal)

Status: **design contract — owner decisions 2026-11-10 folded in; implementation not yet scheduled.** Owner decisions
(2026-11-10): default continuous statistic `HarmonicMean`; inside vs outside comparison on by default; no `Use line {L}`
button or `"line"` region source in this slice (§10 Later); no Copy as Python for this panel (as Decision, now Ask, and 3D,
2026-10-22). Owner feedback that started it, the same day: "the lasso/box tools seem useless in Explore". Today a region (`viz/selection.ts`, drawn with the MapView Lasso or Box) only feeds the Region panel (count,
lines, extent, statistics and histogram of the MAPPED value), ticks on the section, and the Ask tab's "My lasso or box"
(Next steps, `ask.md` §6.1; formerly Decision's "My lasso or box region"). Nothing shows the posterior MODELS of the selected soundings. Implementers once approved: `core-dev` (route §4),
`viz-dev` (plot §3), `web-dev` (panel, controls, captions §5–6), `qa` (golden §8). Tokens: `docs/design/tokens.json`
only; no new token.

## 0. What a geophysicist asks of a set of soundings, and what is kept

Questions: "what does the subsurface look like here, with depth?", "how sure is the inversion here?", "is this area
different from the rest?". Candidates evaluated:

| Candidate | Decision | Why |
|---|---|---|
| A. Continuous model (M1 resistivity...): with depth, p5/p50/p95 across the region of each sounding's posterior `HarmonicMean` (default, owner 2026-11-10; selectable), plus the typical per-sounding posterior uncertainty | **keep** | Answers question 1 in one plot. The uncertainty must be a separate track: the across-sounding spread is LATERAL VARIABILITY, not posterior uncertainty; drawing both as one band would be dishonest. |
| B. Discrete model (M2 lithology...): with depth, the mean over the region of each sounding's `P` (stacked bars), plus the region's typical `Entropy` | **keep** | The mean of the per-sounding `P` equals the class frequency of all the region's accepted realizations pooled (every sounding has the same number of accepted realizations, `i_use` width), i.e. "P(class) of a randomly chosen sounding of the region": an honest, explainable number. |
| B'. Region mode (most probable class per depth) | **keep, as readout/table only** | It is the largest segment of B's bar; a separate strip adds nothing visual. The backend returns it (argmax is still a computation, rule 1 of "no science in the UI"). |
| C. Section of the region's soundings (columns ordered by line and position) | **cut** | Concatenating disjoint line pieces gives an x axis with no physical meaning and hidden jumps; the Profile tool (`explore-profile.md`) already gives the spatial structure along a chosen path. |
| D. Inside vs outside comparison | **keep, as a toggle, on by default (owner 2026-11-10)** | Without a reference the numbers of A and B cannot be judged ("more resistive than what?"). Drawn as muted context, like the "all points" bars of today's histogram. Outside = the file's soundings not in the region (disjoint sets). |

## 1. Where it sits in Explore

Page order (`explore-profile.md` "Layout (2026-11-12)", owner 2026-11-12): controls row; the views row map | section |
sounding; the Region panel (full width) below the three views; everything else below it.
The Region panel becomes a block titled `Region` (h4) with, under its summary sentence (unchanged), two columns (one column
under 900 px): **left, wide (2/3): `Posterior with depth`** (new, §3); **right (1/3):** today's histogram, bins table and
value-range form, unchanged. The Sounding view stays in the views row above the Region panel (it no longer sits below
it): the focus is never replaced, the region adds a view.

- **Model:** the panel follows the Explore model and class controls. When the map is coloured by a scalar (EV, CHI2...),
  it keeps the last model chosen (initially the first model) and its title names it.
- **Statistic (continuous models):** the panel's own `Statistic` select (view state of the Explore tab, not selection), so
  its default can differ from the map's: **`HarmonicMean` (default, owner 2026-11-10)**, `Median`, `Mean`, `LogMean`. All
  four are written by `integrate_posterior_stats` as `/M{k}/HarmonicMean|Median|Mean|LogMean` (checked in
  `integrate/integrate.py`: the continuous loop creates `Mean, Median, Std, LogStd, LogMean, HarmonicMean`). Options absent
  from the file are disabled with the title `Not in this posterior file.` **Fallback** when `/M{k}/HarmonicMean` is missing
  (older POST files): `Median`, then `Mean`, then `LogMean`, the first present; the caption then says `HarmonicMean is not
  in this posterior file: {stat} is shown.` `Std` / `LogStd` are not offered (they have their own track, §3).
- **Map layer link:** the layer shown on the map is drawn as a 1 px dashed `--color-accent` horizontal line at its depth,
  labelled `map layer`.
- **Any region source works:** lasso, box, value range and the Ask tab's coherent area (Next steps; `source: "decision"`): the
  cockpit's area thus also gets its posterior summary.

## 2. Empty state (discoverability)

No region: the left column is not empty but explains and offers a way in (the data browser had the same problem):

> `Select soundings to summarise their posterior with depth: the spread of the {stat} of {model}, how certain the
> inversion is, and how it compares with the rest of the file.` buttons **`Draw with Lasso (L)`** · **`Draw a box (B)`**.

The two draw buttons switch the map's active tool and move keyboard focus to the map (viz-dev exposes the active tool as a
controlled prop or a `setMapTool` call; MapView keeps no private copy of what the toolbar shows). The selection model is
unchanged (no new `RegionSource`). The Explore map purpose lines for Lasso and Box change to:
`Lasso: drag a free shape to select soundings. Their posterior with depth is summarised in the Region panel below, ticked on
the section and offered in Ask under Next steps as "My lasso or box".` (Box: `drag a rectangle`, the rest identical;
`ask.md` §6.5).

## 3. The plot (viz-dev, Tier 2: draws given arrays only)

Depth down, y axis `Depth (m)` from the meta `z` (layer tops; the last layer as thick as the one above, as the section).
Without `z` (`z_source: "none"`): y = layer number, notice `Layer depths are unknown (no z in the PRIOR): one row per
layer.` Height 360 px (280 px under 900 px). Two panels share the y axis:

**Continuous.** Main panel, x = the model value with the meta's `clim` and `log` (the same rule as the section and the
sounding view, `_profile_scale`, so all three agree); x title `meta.label`. Back to front:

| # | Layer | Style | Toggle |
|---|---|---|---|
| 1 | Outside p5–p95 (`out_value_pct` 0, 2) | 1 px dashed (4 3) `--color-text-muted` edges, no fill | `Outside the region ({n_out})` (with 2) |
| 2 | Outside p50 | 2 px dashed (6 3) `--color-text-muted` | (with 1) |
| 3 | Sounding curves (`curves`) | 1 px `--color-text-muted`, alpha `clamp(10 / k, 0.05, 0.4)` | `{k} soundings` |
| 4 | Region p5–p95 (`value_pct` 0, 2) | fill `--color-kind-post` alpha 0.25 + 1 px solid `--color-text` edges | `Region p5–p95 across soundings` |
| 5 | Region p50 | 2 px solid `--color-text` | always; legend key |
| 6 | Focus (if in the region) / hovered curve | 2 px `--color-accent` over a 4 px `--color-text` halo | — |

Uncertainty panel (right, 30 % width): x = `unc_pct` (`LogStd` in decades when stored, else `Std` in the model's unit,
`unc_source`), title `Posterior uncertainty, LogStd (decades)`; region p50 2 px `--color-text` with the p5–p95 band fill
`--color-text-muted` alpha 0.2; outside p50 2 px dashed `--color-text-muted`.

**Discrete.** Main panel: one horizontal stacked bar per layer, x 0..1 `Probability`, segments = `p_mean[c, l]` in class
order, class colours from `meta.classes` (the library's colours from the PRIOR, as the Mode map; data colours, not UI
chrome), 1 px `--color-surface` separators between segments. Segment ≥ 28 px wide: the class name inside (text colour
`--color-text` or `--color-accent-text`, whichever gives ≥ 4.5:1 on the segment). With the outside toggle, a narrower
second bar per layer (40 % of the main width) titled `Outside`. Right panel: `Entropy` (0..1) p50 and p5–p95 as the
continuous uncertainty panel. `ClassLegend` under the plot.

**Hover and click (one selection model, rule 6).** Hover: a horizontal depth cursor; the readout gives the layer
(`{z_top}–{z_bottom} m`) and its numbers (`p5 {..}, p50 {..}, p95 {..}; LogStd p50 {..} ({n_valid} of {n_stats})`;
discrete: every class's share, the region's most probable class, entropy p50). Continuous only: within 6 px of a sounding
curve the curve is highlighted and named (`Sounding #{i}, line {L}`); click = `setFocus(i, line)` (the region stays). No
hover or click on a stale (dimmed) drawing. Keyboard: the plot is `tabIndex=0`; Up/Down move the depth cursor one layer
(Page Up/Down: five), the readout is `aria-live=polite`; Escape clears the region (as the map).

## 4. Backend contract (core-dev): `POST /api/project/explore/region`

Request JSON `{path, model, stat?, soundings: [file indices], compare: bool (default true), seed?}`; `stat` absent =
`HarmonicMean` with the §1 fallback, the statistic used is returned in `meta.stat` (`stat_fallback: true` when it differs
from the one asked). `soundings` = map mask ones × map
stride (as the data browser's `soundingsInRegion`); a mask whose length differs from the map is not sent (no plot). Body:
float32 blocks (ADR-0007, `SoundingMeta`-style `blocks` list); header `X-Array-Meta` = `RegionPosteriorMeta`.

Library arrays read (written by `integrate_posterior_stats`, read with h5py in `adapter/post_arrays.py`, as today's
section; `[N, L]` unless noted):

| View | Dataset(s) | Block (shape) | Aggregation over the region's soundings |
|---|---|---|---|
| A value | `/M{k}/{stat}` | `value_pct [3, L]`, `n_valid [L]` | `np.nanpercentile(rows, [5, 50, 95], axis=0)`; count of finite |
| A curves | `/M{k}/{stat}` | `curves [k, L]`, `curve_index [k]` | rows of a seeded random subsample, k ≤ 200 |
| A uncertainty | `/M{k}/LogStd`, else `/M{k}/Std` | `unc_pct [3, L]` | nanpercentile, as above |
| B classes | `/M{k}/P` `[N, C, L]` | `p_mean [C, L]` | `np.nanmean(rows, axis=0)` (soundings with NaN P skipped) |
| B' mode | (from `p_mean`) | `region_mode [L]` | class id of `argmax_c p_mean[c, l]` (first on ties, as `np.argmax`) |
| B entropy | `/M{k}/Entropy` | `unc_pct [3, L]` | nanpercentile |
| D outside | the same datasets, the complement | `out_value_pct`, `out_unc_pct` / `out_p_mean` | the same over the outside soundings |

Meta: `model, stat, stat_fallback, kind ("continuous"|"categorical"), label, n_layers, z, z_source, clim, log, cmap, lut, colour_source,
classes, unc_source ("LogStd"|"Std"|"Entropy"|null), log_base, n_selected, n_stats, stats_subsampled, n_curves, n_outside,
n_outside_stats, seed, prior_file, prior_found_by`.

- **Caps:** the statistics use all selected soundings while `n_selected × width ≤ 20,000,000` values (`width` = L, or C × L
  for P; the same cap as the data region route); above, a seeded random subsample of `n_stats` soundings,
  `stats_subsampled: true`. The outside set uses the same cap (`n_outside_stats`). Rows are read in sorted index chunks, never
  a whole `P` array (155,820 × 8 × 30 float64 is 300 MB). Budget: < 1 s on the 155,820-sounding example for a full-file
  region with compare; the panel is async (spinner, AbortController), never blocks.
- **Errors:** `/M{k}/{stat}` missing → 409 `This posterior has no statistics for M{k}: run integrate_posterior_stats.`; no
  `LogStd`/`Std`/`Entropy` → the uncertainty block is absent and `unc_source` null (the panel says so, the rest draws);
  empty `soundings` → 422; `NotPosterior` → the existing 409.
- **Rule 1 status:** percentiles and means over soundings are aggregation of library-computed per-sounding arrays, the same
  labelled pattern as `POST /api/project/data/region`. The browser computes no statistic.

## 5. Captions and states

Title (h4 of the left column, `aria-live=polite`): `Posterior with depth of {n_selected} soundings ({model label},
{stat})`; `; statistics of {n_stats}` when subsampled. Caption (`hint`, calls in `--font-mono`): `Across-sounding spread of
each sounding's posterior {stat} (integrate_posterior_stats, /M{k}/{stat}); it shows how the region varies, not how certain
each sounding is: see the uncertainty panel (/M{k}/LogStd).` Discrete: `Mean over the soundings of each one's class
probability /M{k}/P = the share of the region's accepted realizations in each class.` Plus: `No exact library figure; for
one sounding, see the library call below.` Under the caption, the `PythonFold` label `Library call:
integrate.plot_post_stats` (function name in `--font-mono`; the only place the function is named) and the closed `Show
Python` disclosure (summary `aria-label="Show Python for one sounding"`, ADR-0016, `module-form.md` §5 "Folded Python")
holding the full call `integrate.plot_post_stats(f_post_h5, i_plot=i, im={k})`, without a Copy button (§6). The plot's
`aria-label` keeps the full call. Subsample, stride and outside-subsample
sentences as in `data-browser.md` §Where. One sounding: no band (title adds `; one sounding: no spread`), the curve 2 px.
Loading: frame + spinner `Summarising the posterior of {n} soundings…`; region/model change while loading: abort, old
drawing at opacity 0.4. Errors: the server message in `role=alert` inside the panel.

## 6. No Copy as Python (owner decision 2026-11-10)

This panel has no `Copy as Python` button, as 3D (owner decision 2026-10-22; the Ask tab, formerly Decision, has one
for its answer since ADR-0018). Provenance stays visible: the
§5 caption and its `Library call` label name the library function and every dataset read (`/M{k}/{stat}`, `/M{k}/LogStd` or `/M{k}/Std`,
`/M{k}/P`, `/M{k}/Entropy`, written by `integrate_posterior_stats`), the aggregation (p5/p50/p95 across soundings, or the
mean of `P`), the subsample seed when there is one, and `plot_post_stats` as the one-sounding library figure (its full
call folded behind `Show Python`, ADR-0016; the disclosure holds only the text, no Copy button).

## 7. Accessibility

- Plot `role=img`, `aria-describedby` summary: `{n} soundings, {model} {stat}, {L} layers from {z0} to {zL} m. Region p50
  from {min} to {max} {unit}; outside p50 from {..} to {..}. Posterior uncertainty (LogStd) p50 {a} to {b} decades.`
  Discrete: `Most probable class: {class} from {z} to {z} m, ...` (runs of `region_mode`).
- `Show as table` (`<details>`): depth · n with a value · p5/p50/p95 · uncertainty p50 · outside p50; discrete: depth ·
  share per class · most probable class · entropy p50 · outside most probable class.
- Layer toggles: `role=group` `aria-label="Region posterior layers"`, buttons with `aria-pressed` and drawn swatches (as the
  data region panel); empty-state buttons are native buttons in tab order.
- Series differ by dash and fill, not colour alone. Carriers (p50 lines, band edges) are `--color-text` (≥ 16:1) or
  `--color-text-muted` (light 6.9–7.6:1, dark 5.7–6.9:1 on bg/surfaces); `--color-kind-post` is only a translucent fill (it is
  2.3–2.5:1 in light, below 3:1, and must not carry information). Class colours come from the PRIOR and may not be
  colourblind-safe: names inside wide segments, the readout and the table carry the same information.

## 8. Golden test (qa, rule 2)

No library figure aggregates several soundings, so two checks: (1) **one-sounding degenerate case** against the Tier-1
`plot_post_stats(f_post_h5, i_plot=i, im=k)`: for a region of the one sounding `i` and `stat=Median`, `value_pct[1]`
equals the figure's blue `Median` line and `p_mean` equals the discrete middle panel's `P_class` lines (computed by the
library from the realizations; tolerance 1/n_accepted). (2) **numpy reference** on the example POST with a fixed `ii` and seed: every block
equals the §4 formula (NaN at the same places), `curves = rows[curve_index]`, `curve_index ⊂ ii`, the same seed gives the
same subsample, the outside blocks use the complement, `stat` defaults to `HarmonicMean` and falls back as §1 (a fixture
POST without `/M1/HarmonicMean` gets `Median`, `meta.stat` says so).
Browser: the drawn x values of layers 1–5 and the bar widths equal the arrays.

## 9. Parity and upstream (parity-scout)

- Ledger: `plot_post_stats` is `unreviewed`; becomes `partial` (one-sounding golden reference of this panel; Tier-1 figure
  per sounding still not in the Plot workbench).
- Draft upstream request 10: (a) `plot_post_stats(..., i_plot=array)` or `plot_post_stats_region(f_post_h5, ii, im,
  key='HarmonicMean', pct=(5, 50, 95), compare=True)` drawing exactly §3, so the golden test gets a real Tier-1 figure; (b) a
  read accessor `get_post_stat(f_post_h5, im, key, ii=None)` (extends the array-accessor request) so the adapter stops
  reading `/M{k}/*` with h5py; (c) note: the discrete middle panel of `plot_post_stats` recomputes `P_class` from the
  realizations although `/M{k}/P` is stored, and the continuous middle panel's 95 % band is p2.5–p97.5 of realizations
  (UI uses p5–p95 across soundings: a different quantity, labelled so).

## 10. Out of scope and later

Out of scope: per-class thickness or volume of the region (that is the Ask tab's `region_volumes`, Next steps); saving region summaries to
the project; a Tier-1 `plot_post_stats` figure in Explore; Copy as Python (§6).

Later (owner 2026-11-10, not this slice): a `Use line {L}` button in the empty state that sets the region to every map
point of the focused sounding's line, with a new `RegionSource` `"line"` labelled `flight line` (a selection-model change
in `viz/selection.ts`, to be specified again when scheduled).
