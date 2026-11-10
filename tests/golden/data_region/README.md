# Golden reference: the data browser's one data plot and the region routes

AGENT.md rule 2 and `docs/design/data-browser.md`, "One data plot: focus and region" (2026-11-10), its §Tests (qa).
The Data tab has ONE data plot. Single mode (no region) shows the focused sounding as the library's
`plot_data_prior_post(f_post_h5, i_plot=i, nr=200, id=id)` does. Region mode (a lasso or box) adds the region's
observed curves, their p5–p95 band and p50 over all the region's soundings, up to 200 posterior predicted
realizations and the prior sample, with the focus on top. Every family is capped at Nshowmax = 200 (`NSHOWMAX` of
`useDataBrowser.ts`). Region mode has no library figure (the closest is `plot_data_prior_post(i_plot=-1)`), so this
folder compares the routes with the library's reads and with the lines of the single-mode figure.

The 2026-11-04 region statistics (the default requests of the region routes) are kept and still checked: the browser
draws the observed band and p50 from `obs_pct`.

| File | What it is |
|---|---|
| `make_region_reference.py` | Generator. It writes a project with the library's own writers and inversions to a temporary folder. It calls the routes through the app (`create_app` + `TestClient`, project opened as the web app opens it) and computes the library side. |
| `region_reference.json` | Output, about 170 KB, deterministic except the prior sample (below). `cases`: the 2026-11-04 default requests (body and `X-Array-Meta`, as sent) with the library numbers. `plot`: the browser's own requests of the one data plot. |
| `conftest.py` | The session fixtures `build`, `fresh`, `committed`: one build per worker, shared by both pytest modules. |
| `test_region_reference.py` | Pytest, the default requests against the library (marked `slow`, xdist group `golden_data_region`). |
| `test_data_plot_reference.py` | Pytest, the browser's requests against the library: single mode against `plot_data_prior_post`, region mode against the PRIOR and POST rows. |
| `region.golden.test.ts` | Vitest, browser side. It sends the stored wire through the browser's parsers and `composeSounding`, draws it with the plot's drawing functions on a canvas that records every path, and compares the drawn layers with the arrays and the library numbers. |
| `../vitest.config.mjs` | The shared vitest config for `tests/golden/**/*.golden.test.ts` (CI: web job). |

## The project (all written by the library)

- `DATA.h5` (`ig.save_data_gaussian`) has 360 soundings on 6 lines.
  - `/D1` has 12 data numbers and `d_std`. Its values are positive over 5 decades. Every 7th sounding is NaN in
    the last two data numbers.
  - `/D2` has 5 data numbers, a 3-D `Cd` with off-diagonal terms, and no `d_std`. The last data number is NaN in
    every sounding.
  - `/D3` has ONE value per sounding (an altitude-like reading, `d_std` 1): the histogram mode.
- `PRIOR.h5` (`ig.save_prior_model`, `ig.save_prior_data`) holds 6000 realizations of a 3-parameter toy model and
  their `/D1` and `/D3`. That is more than the 5000 rows the routes use for their percentiles. It has no `/D2`.
- `POST.h5` is `ig.integrate_rejection(PRIOR, DATA, id_use=[1], nr=60)`.
- `POST_EMH.h5` is a merged posterior over two flight-height intervals:
  `ig.integrate_rejection_em_height(..., height=h, Nbins=2, n_min_bin=100, prior_data_fn=...)`. The library does
  the binning, writes the interval priors and posteriors, and merges them. The interval priors differ, because
  the toy forward depends on the flight height that the library writes into M2.
- `POST_N250.h5` is `ig.integrate_rejection(PRIOR, DATA, id_use=[1, 3], nr=250)`: more accepted realizations than
  Nshowmax, so `i_use[i, :200]` is a real cap. `/D3` and this posterior are written after the two inversions above,
  so the 2026-11-04 answers did not change (their committed bodies are byte-identical; only additive meta fields
  and the additive `noise_band` block were added on regeneration).

Every library call that draws random numbers gets a fixed `np.random.seed` first. The inversions pass
`backend="numpy"`: the library otherwise takes its backend from `REJECTION_BACKEND`, and the jax backend gives
other draws. pytest builds the project in a fresh interpreter (`../golden_isolation.py`), so nothing another golden
build left in the worker (numpy's global random state, imported modules, caches) changes the answer.

## The cases

### `cases`: the default requests (2026-11-04)

| Case | Request | What it covers |
|---|---|---|
| `post_d1` | `POST.h5`, D1, region of 144 soundings (`n_curves` 40); posterior with `max_soundings` 50 and `nr` 30 | curve subsample, NaN values, `prior_source` `first_rows` from the POST's own PRIOR, posterior subsample |
| `data_d1_prior` | `DATA.h5` + `prior` `PRIOR.h5`, D1, same region | the same statistics as through the POST; another seed (the path is part of it) |
| `data_d2_cd` | `DATA.h5` + `PRIOR.h5`, D2, 7 soundings | every curve drawn, noise from `Cd`, a data number without any value (`n_valid` 0), `prior_source` `none` |
| `merged_d1` | `POST_EMH.h5`, D1, same region; posterior as above | `prior_source` `merged`, `n_bins` 2, the posterior subsample spans both intervals |

The region is sent unsorted. Each request is sent a second time in another order and with duplicates.

### `plot`: the browser's requests (Nshowmax 200)

The focus is sounding 73 of `POST_N250.h5`: inside the 144-sounding region, and without a value in the last two
data numbers of `/D1`.

| Name | Requests | Stored | What it covers |
|---|---|---|---|
| `single.d1` | `GET data/sounding?nr=200`, `GET data/prior?nr=200`, D1 | yes | single mode; Tier 1 = `plot_data_prior_post(i_plot=73, nr=200, id=1)` |
| `single.d3` | the same, D3 | yes | single mode, histogram; Tier 1 = the arrays that figure gives `plt.hist` |
| `region.d1` | `POST data/region` (`n_curves` 200), `POST data/region/posterior` (`n_post_curves` 200, `percentiles` false), D1, the 144 soundings | yes | region mode, all layers; 200 rows over 144 soundings: `divmod` gives 56 soundings 2 rows and 88 soundings 1 |
| `region.d3` | the same, D3 | yes | region mode, histogram |
| `region.one` | the same, D1, sounding 73 only | yes | one sounding: no band, and the posterior is `/data/sounding?nr=200` |
| `region.post_d1` | the same on `POST.h5` (60 realizations stored) | no | rule 3 on another posterior |
| `region.merged_d1` | the same on `POST_EMH.h5` | no | each sounding read through its interval posterior and prior |
| `region.big` | the same on `POST.h5`, all 360 soundings | no | more soundings than 200: the observed and posterior soundings are the same seeded subsample |

"Stored" cases are in the JSON for the browser test. The others are checked by pytest on each run only.

## What is compared

1. **Observed data** (pytest, both modules).
   - `obs_pct` and `std_pct` equal `np.nanpercentile([5, 50, 95], axis=0)` over the region's rows, read with
     `ig.load_data(DATA, id_arr=[id], ii=ii)`. NaN appears at the same places. For a `Cd` data type, `d_std` is
     the square root of the diagonal of `Cd[ii]`, as in `plot_data_prior_post`. `n_valid` equals the finite counts.
   - `curves` equals the `ig.load_data` rows of `curve_index`. `curve_index` is the documented subsample:
     `region_subsample` with `region_seed`, re-implemented here from the docstrings (the SHA-256 of path, data
     type and sorted indices).
   - The browser's request (`n_curves` 200) gives the same statistics as the default one.
2. **Prior** (pytest).
   - `prior_pct` of `/data/region` and the p5/p50/p95 rows of `/data/prior` equal the percentiles of the PRIOR's
     first 5000 rows. All 6000 rows give other percentiles. There is no band for D2 (`none`) or for the merged
     posterior (`merged`).
   - The 200 sample rows of `/data/prior?nr=200` are distinct rows of PRIOR `/D{id_prior}`: exactly
     `default_rng(prior_sample_seed).choice(n_prior, 200, replace=False)` (the adapter's docstring). The library's
     own prior lines are random rows drawn with replacement and without a seed (`np.random.randint`), so they are
     only checked to be 200 rows of the same PRIOR.
3. **Single mode against the library figure** (pytest, `POST_N250.h5`, sounding 73, `nr=200`).
   - D1: the black lines of `plot_data_prior_post(i_plot=73, nr=200, id=1)`, read back from its axes, are the
     route's 200 `d_pred` rows in order (`i_use[73, :200]`, duplicates kept). The red dots are `d_obs`, with NaN
     in the same two data numbers. The two red lines are `d_obs ∓ 2·d_std`, to 1e-6 of |d_obs| + 2·|d_std|.
   - D3 (one value): a spy on `plt.hist` records what the library bins: its posterior input equals the route's
     `d_pred` values in order, its prior input has 200 values, and its red line is `d_obs`. The bins are NOT
     compared. The library uses 50 bins over each sample's own range; the browser uses 30 (`HISTOGRAM_BINS`) over
     one shared range, on purpose.
4. **Region posterior curves** (pytest, rule 3 of §Backend).
   - `post_curves[row]` equals PRIOR `/D{id_prior}[i_use[j, c]]` of its sounding `j = post_curve_index[row]` and
     column `c`, read from the files (`f5_prior` of the posterior; for a merged posterior the interval
     posterior's and its own prior). Rows are by sounding, then by `i_use` column.
   - The soundings are the documented draw with count 200, the same as `curve_index` (the sets are equal here,
     because every sounding has predicted data). Each gives `divmod(200, m)` rows. The meta counts agree.
   - `percentiles` false: no `post_pct` or `post_index` block, `n_sampled` and `n_post_soundings` 0.
   - A one-sounding region gives exactly the float32 values of `/data/sounding?nr=200` `d_pred`.
   - The merged check is not vacuous: reading the merged file's shared `f5_prior` (the first interval's) gives
     other rows for the second interval's soundings.
5. **Default posterior percentiles** (pytest, `test_region_reference.py`, unchanged from 2026-11-04).
   - For every `post_index` sounding `j`, the median over the black lines of `ig.plot_data_prior_post(f_post,
     i_plot=j, nr=30, id=1)`, through `f5_post_bin[k]` for the merged posterior. `post_pct` equals the
     p5/p50/p95 across those medians. Each median also equals the median of `GET data/sounding` for `j`.
6. **Additive fields** (pytest). `noise_band` equals p50(d_obs) ∓ 2·p50(d_std); `n_stats` equals `n_selected`,
   `stats_subsampled` false.
7. **Determinism** (pytest). The second default request (other order, duplicates) gives the same bytes.
8. **Browser** (vitest, `region.golden.test.ts`). The stored bytes go through `parseSoundingMeta` /
   `decodeSounding`, `parsePriorDataMeta` / `decodePriorData`, `composeSounding`, `parseRegionData` and
   `parseRegionPosterior`, and are drawn by what `DataPlot` calls: `drawDataPanel` and `drawHistogramPanel`
   (single mode), `drawRegionPlot` and `drawRegionHover` (region mode). The canvas records every stroke, fill and
   rectangle with its token, width, dash, alpha and clip.
   - Each layer's vertices equal its arrays placed by hand on the drawn axis (log y padded 4 %, x the data numbers
     padded 3 %): prior sample, posterior realizations, observed curves and their 3 px squares, focus band and
     d_obs. The observed band (layer 2), its edges (5) and p50 (6) equal the LIBRARY percentiles.
   - Styles are §Layers' numbers, written out in the test: prior alpha 0.08, band fill 0.12, posterior
     `clamp(40/n, 0.15, 0.4)` (0.2 at 200), observed `clamp(15/n, 0.05, 0.5)`, opaque edges, p50 2 px dashes
     (8 4), focus band 0.2 with (4 3) edges, focus 2.5 px over a 6 px surface halo, hover 2 px accent over 4 px
     text. Single mode keeps its posterior alpha 0.4.
   - Layer order: every event of layers 1–6 is drawn before the focus (7, 8); nothing else is drawn in the frame.
     Region mode does not draw the focus's own `d_pred`.
   - Gaps: a data number with `n_valid` 0 (`data_d2_cd`) ends the band, the edges and the p50. The focus's two
     NaN data numbers are gaps.
   - One sounding: no band, no edges, no p50; layer 3 is the focus's `d_pred`, value for value.
   - Histogram mode: the bar tops are the densities of the route's values over the drawn range (30 bins), the
     observed outline is a step path, the p5–p95 span and p50 are the library percentiles, the focus is on top.
   - The tokens are the CSS custom properties of §Colours (`readTokens` with a stub style), and each is defined
     for both themes in `src/web/src/styles/tokens.css`.

### Tolerances

- **Route vs library.** 1e-6 relative. The wire is float32. Counts and indices must match exactly.
- **Drawn positions.** 1e-3 px on an 800 x 340 plot (`DataPlot`'s default height).
- **Fresh run.** Library numbers to 1e-9 relative. The route blocks must be identical, read block by block. In
  `cases` a block or meta field that only one side has does not fail (additive contract changes). In `plot` the
  blocks and meta must be the same, except the `/data/prior` sample: its seed includes the PRIOR's mtime, so a fresh
  project draws another sample. Its quantile rows must be identical, and the committed sample must still be
  distinct rows of the PRIOR.

## Found while building this (not product bugs of this app)

- `plot_data_prior_post` draws NO ±2σ lines for a data type with a 3-D `Cd`: it takes `np.diag(Cd[i_plot])` (1-D)
  and then indexes `d_std[i_plot, :]`, which raises and is swallowed by a bare `except`. The browser draws the
  band from the square root of the diagonal. Upstream parity note for parity-scout; not tested here (the PRIOR
  has no `/D2`, so the library figure cannot be drawn for D2).
- For one value per sounding the library draws the observed value only (no ±2σ lines). The browser adds dashed
  ±2σ lines (§Data plot says "as the library does"; the lines are an addition).

## Not covered

- `plot_data_prior_post` reads the PRIOR's `/D{id}` (its `Dkey`), not `/D{id_prior}`. The routes read
  `/D{id_prior}`, as the inversion does. Here `id_prior` equals the id, so both agree.
- A region over the 20M-value statistics budget (subsampled statistics), and a file with more than 2^24
  soundings: too large for a golden fixture. These belong in a backend test that lowers the budget.
- A merged posterior with a missing interval file, and the `422` of a request with neither percentiles nor
  curves. `tests/backend/test_data_region.py` covers them (core-dev).
- Hover picking, the legend, the caption and the table: unit tests beside the code (`DataPlotRegion.test.tsx`).

## Run and regenerate

```bash
uv run pytest tests/golden -q -W error -n 4
npm --prefix src/web exec -- vitest run --config tests/golden/vitest.config.mjs   # CI: web job
uv run python tests/golden/data_region/make_region_reference.py                  # after review
```

Regenerate after a deliberate change to the wire format, the subsample rule or the sampling of the posterior
curves, so that the browser test reads what the backend now sends. A library change to its random draws in the
inversion also changes the fresh run. Review the diff, then regenerate.
