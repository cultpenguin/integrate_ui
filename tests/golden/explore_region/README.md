# Golden reference: Explore Region "Posterior with depth"

AGENT.md rule 2 and `docs/design/explore-region.md` §8. The Explore Region panel draws, for the soundings selected on
the map, the p5/p50/p95 across those soundings of their posterior statistic with depth, the sounding curves, the
typical posterior uncertainty, and the same over the rest of the file (continuous); or the mean of the per-sounding
class probabilities `P` as stacked bars (discrete). Route: `POST /api/project/explore/region`. No library figure
aggregates several soundings, so this folder makes the two checks of §8.

| File | What it is |
|---|---|
| `make_explore_region_reference.py` | Generator. It writes a project with the library's own writers, inversion and statistics to a temporary folder, calls the route through the app (`create_app` + `TestClient`, project opened as the web app opens it) for 20 requests, computes the numpy reference of §4 for each, and reads back the Tier-1 figure `ig.plot_post_stats`. |
| `explore_region_reference.json` | Output, about 75 KB, deterministic. It holds 5 of the requests (wire as sent, numpy reference) and 2 figures. |
| `test_explore_region_reference.py` | Pytest, backend side (marked `slow`, one xdist group). All 20 requests, the figures, the errors, a fresh-run check of the JSON, and the real example POST when it is on the machine. |
| `explore_region.golden.test.ts` | Vitest, browser side. It sends the stored wire through `parseExploreRegion` and `drawRegionPosterior` (on a canvas that records every path) and compares the decoded blocks and the drawn pixels with the reference and the figure lines. |
| `../vitest.config.mjs` | The shared vitest config for `tests/golden/**/*.golden.test.ts` (CI: web job). |

## The project (written by the library)

- `DATA.h5` (`ig.save_data_gaussian`): 420 soundings on 6 lines, `/D1` 10 data numbers with `d_std`.
- `PRIOR.h5` (`ig.save_prior_model`, `ig.save_prior_data`): 5000 realizations.
  - `/M1` Resistivity, 12 layers (tops 0 to 46 m), 0.2 to 3.2 decades, with `clim` [1, 2000] and `cmap` = the
    library's 443 GEUS colours as a (3, N) attribute.
  - `/M2` Lithology, discrete: M1 classified (Clay < 30, Sand < 300, Gravel), `class_id` [1, 2, 3], `class_name`,
    `clim` [1, 3], `cmap` (3 colours).
- `POST.h5`: `ig.integrate_rejection(..., nr=40)`, then `ig.integrate_posterior_stats('POST.h5', ip_range=...)`.
  Every 17th sounding (`j % 17 == 3`) is left out of `ip_range`: the library writes NaN in all its statistics.
- One labelled edit: the six M1 statistics are NaN from layer 9 (31 m) down in every 13th sounding (`j % 13 == 6`),
  a depth-of-investigation blank, so that the per-layer counts `n_valid` differ.
- Copies of `POST.h5` with statistics deleted, for the fallbacks: without `HarmonicMean` (an older file); without
  `HarmonicMean`, `Median`; without those and `Mean`; without `Mean`; without `LogStd`; without `LogStd` and `Std`;
  M2 without `Entropy`; M1 without any value statistic.

## What is compared

1. **One sounding against `ig.plot_post_stats(f_post_h5, i_plot=i, im=k)`** (Tier 1, sounding 222).
   - `stat='Median'`: `value_pct` p5 = p50 = p95, the one curve, = the figure's blue `Median` line; `stat='Mean'`:
     its red `Mean` line (pytest). The drawn p50 lies on that line, placed on the figure's x limits and scale; no
     band; the curve is 2 px (vitest).
   - Same colormap and clim logic: the meta's `clim` and `log` are the middle panel's x limits and log scale, the
     meta's 256-colour `lut` is the realization panel's colormap with the same LogNorm (pytest, vitest).
   - Depths: the meta's `z` are the y of the figure's lines.
   - Discrete: `p_mean` = the middle panel's `P_class` lines, which the library computes from the realizations
     (tolerance 1/n_accepted = 0.025; the actual difference is below 1e-6). `region_mode` is the arg-max of those
     lines; the class colours are the lines' colours. The bars are drawn `P_class x panel width` wide (vitest).
   - A sounding blanked below 31 m: NaN at the same layers as the figure's `Median`, `n_valid` 0 there (pytest).
2. **Numpy reference of every block** (§4), NaN at the same places, float32 wire to 1e-6 relative:
   - continuous `value_pct`, `n_valid`, `curves`, `curve_index`, `unc_pct`, `out_value_pct`, `out_n_valid`,
     `out_unc_pct`; discrete `p_mean`, `region_mode`, `n_valid`, `unc_pct`, `out_p_mean`, `out_mode`,
     `out_n_valid`, `out_unc_pct`. No other block is sent. The meta's statistic, seed and counts are the
     reference's.
   - `curves = rows[curve_index]`, `curve_index` sorted, inside the region; at most 200 (a 234-sounding region
     gets 200). The seed is `region_seed` (SHA-256 of the project-relative path, the model and the sorted distinct
     soundings) when the request has none.
   - Subsamples: the statistics `unique[sort(default_rng(seed).choice(unique.size, count, replace=False))]`; the
     outside `complement[sort(default_rng([seed, 1]).choice(complement.size, count, replace=False))]`. The fixture
     is far below the 20,000,000-value cap, so two requests patch `REGION_STATS_ELEMENTS` to 60 x L and 50 x C x L
     to reach both subsample paths; the adapter's `outside_subsample` (ranks, no complement) is also compared with
     the complement formula on random regions.
   - The same region in another order and with duplicates gives the same bytes. `compare: false` sends no `out_*`.
   - Discrete: `p_mean` is the class frequency of the region's accepted realizations pooled (PRIOR `/M2` rows of
     `i_use`), design §0 B.
   - In the browser: the decoded blocks equal the reference; the drawn x of layers 1-5 (outside p5/p95 dashed 4 3,
     outside p50 dashed 6 3, the curves at `clamp(10 / k, 0.05, 0.4)`, the region p5/p95 band edges and fill, the
     region p50) and of the uncertainty panel's p50 lines, placed on the axis by hand (1e-3 px; a gap where the
     reference has NaN); bar positions and widths `p_mean x panel width`, region and outside.
   - **The real example** (`../integrate_module/examples/POST.h5`, 155,820 soundings, M1 150 layers): a fixed
     5056-sounding region and seed; every block equals the numpy reference. The outside (150,764 x 150 values) is
     above the cap and is the seeded complement subsample of 133,333 soundings. Skipped when the file is not on the
     machine; nothing of it is committed.
3. **Fallbacks and errors.** `stat` absent = `HarmonicMean`; without it `Median`, then `Mean`, then `LogMean`
   (`meta.stat` and `stat_fallback` say so, the label names it); `stat='Mean'` without `Mean` gets `Median`. The
   uncertainty is `LogStd`, else `Std`, else absent (`unc_source` null, no `unc_pct` / `out_unc_pct`); discrete
   without `Entropy` likewise. A model without any value statistic is the constant 409
   `no posterior statistics for this model: run integrate_posterior_stats`; an empty region or an index the file
   does not have is the constant 422. In the browser, `missingStats` names `HarmonicMean` as missing.

### A library inconsistency the golden records (not a product bug)

Without PRIOR `/M1` `clim` and `cmap` (as `prior_model_layered` writes it), `plot_post_stats` takes
`h5_get_clim_cmap`'s defaults, [10, 500] with jet, while `plot_profile_continuous` takes
`get_colormap_and_limits('resistivity')`, [0.1, 2600] with the GEUS colours. The region plot follows the section
(design §3, `_profile_scale`), so for such a PRIOR its x axis differs from `plot_post_stats`' middle panel.
`plot_post_stats` also chooses log only when the realizations span more than 1.3 decades; the region plot is always
log for a resistivity. The fixture sets `clim` and `cmap` and spans more than 1.3 decades, so the Tier-1 comparison
above holds; `test_plot_post_stats_colour_defaults_differ_from_the_section` fails when upstream unifies the
defaults.

## Run and regenerate

```bash
uv run pytest tests/golden -q -W error
npm --prefix src/web exec -- vitest run --config tests/golden/vitest.config.mjs   # CI: web job
uv run python tests/golden/explore_region/make_explore_region_reference.py         # after review
```

Regenerate after a deliberate change to the route's wire format, so that the browser test reads what the backend
now sends.

The inversion passes `backend="numpy"` (meta `rejection_backend`): the library otherwise takes its backend from
`REJECTION_BACKEND`, and the jax backend gives other draws (importing jax even draws from numpy's global random
state). pytest builds the project in a fresh interpreter (`../golden_isolation.py`), so the answer does not depend
on what other golden builds ran in the same worker. Regenerated 2026-11-10 for this: the earlier reference had been
written with `REJECTION_BACKEND=jax` set, and a run without it (CI) did not match.
