# Golden reference: region data panel

AGENT.md rule 2 and `docs/design/data-browser.md`, "Region data panel" (its "Golden test" section). The data
browser's region panel draws all observed data of the soundings selected with the map's lasso or box, their
p5/p50/p95 per data number, the PRIOR's data band and the posterior predicted data (Tier 2). No library figure
draws this panel. This folder therefore compares the two routes with the library's own reads and with the
posterior predicted data of the library's own figure.

| File | What it is |
|---|---|
| `make_region_reference.py` | Generator. It writes a project with the library's own writers and inversion to a temporary folder. It calls both routes through the app (`create_app` + `TestClient`, project opened as the web app opens it) and computes the library side. |
| `region_reference.json` | Output, about 86 KB, deterministic. It holds the route answers (body and `X-Array-Meta`, as sent) and the library numbers. |
| `test_region_reference.py` | Pytest, backend side (marked `slow`, one xdist group). It compares the routes with the library and checks that a fresh run still matches the committed JSON. |
| `region.golden.test.ts` | Vitest, browser side. It sends the stored wire through `parseRegionData` / `parseRegionPosterior` and the layout (`regionLayout`, `gated`, `lineVertices`), and compares the result with the library numbers. |
| `../vitest.config.mjs` | The shared vitest config for `tests/golden/**/*.golden.test.ts` (CI: web job). |

## The project (all written by the library)

- `DATA.h5` (`ig.save_data_gaussian`) has 360 soundings on 6 lines.
  - `/D1` has 12 data numbers and `d_std`. Its values are positive over 5 decades (the route sets `log`). Every 7th
    sounding is NaN in the last two data numbers.
  - `/D2` has 5 data numbers, a 3-D `Cd` with off-diagonal terms, and no `d_std`. The last data number is NaN in
    every sounding.
- `PRIOR.h5` (`ig.save_prior_model`, `ig.save_prior_data`) holds 6000 realizations of a 3-parameter toy model and
  their `/D1`. That is more than the 5000 rows the route uses for its band. It has no `/D2`.
- `POST.h5` is `ig.integrate_rejection(PRIOR, DATA, id_use=[1], nr=60)`.
- `POST_EMH.h5` is a merged posterior over two flight-height intervals:
  `ig.integrate_rejection_em_height(..., height=h, Nbins=2, n_min_bin=100, prior_data_fn=...)`. The library does
  the binning, writes the interval priors and posteriors, and merges them. The interval priors differ, because
  the toy forward depends on the flight height that the library writes into M2.

Every library call that draws random numbers gets a fixed `np.random.seed` first.

## The cases

| Case | Request | What it covers |
|---|---|---|
| `post_d1` | `POST.h5`, D1, region of 144 soundings (`n_curves` 40); posterior with `max_soundings` 50 and `nr` 30 | curve subsample, NaN values, `prior_source` `first_rows` from the POST's own PRIOR, posterior subsample |
| `data_d1_prior` | `DATA.h5` + `prior` `PRIOR.h5`, D1, same region | the same statistics as through the POST; another seed (the path is part of it) |
| `data_d2_cd` | `DATA.h5` + `PRIOR.h5`, D2, 7 soundings | every curve drawn, noise from `Cd`, a data number without any value (`n_valid` 0), `prior_source` `none` |
| `merged_d1` | `POST_EMH.h5`, D1, same region; posterior as above | `prior_source` `merged`, `n_bins` 2, the posterior subsample spans both intervals |

The region is sent unsorted. Each request is sent a second time in another order and with duplicates.

## What is compared

1. **Observed data** (pytest and vitest).
   - `obs_pct` and `std_pct` equal `np.nanpercentile([5, 50, 95], axis=0)` over the region's rows, read with
     `ig.load_data(DATA, id_arr=[id], ii=ii)`. NaN appears at the same places. For a `Cd` data type, `d_std` is
     the square root of the diagonal of `Cd[ii]`, as in `plot_data_prior_post`.
   - `n_valid` equals the finite counts.
   - `curves` equals the `ig.load_data` rows of `curve_index`.
   - `curve_index` is distinct, sorted and inside the region. It is the documented subsample: `region_subsample`
     with `region_seed`, re-implemented here from the docstrings (the SHA-256 of path, data type and sorted
     indices).
2. **Prior band** (pytest and vitest). `prior_pct` equals the percentiles of
   `ig.load_prior_data(PRIOR, id_use=[id_prior], N_use=5000)`, which reads the first 5000 rows. The meta says
   `prior_source` `first_rows` and `n_prior_quantile_rows` 5000. The rule matters for this file: all 6000 rows
   give other percentiles (1.7e-2 relative). There is no band for D2 (`none`) or for the merged posterior
   (`merged`).
3. **Posterior** (pytest and vitest).
   - For every `post_index` sounding `j`, the library side is the median over the black lines (the posterior
     curves) of `ig.plot_data_prior_post(f_post, i_plot=j, nr=30, id=1)`, read back from the figure's axes.
     `post_pct` equals the p5/p50/p95 across those medians.
   - For the merged posterior, `f_post` is `f5_post_bin[k]`, the interval posterior, as the docstring of
     `integrate_rejection_em_height` says. `k` comes from `ig.em_height_bins` on the same heights.
   - The test is not vacuous: plotting the merged file itself (its shared `f5_prior` is the first interval's)
     gives other medians for the 26 sampled soundings of the second interval (at least 0.39 relative).
   - The design's own wording is also checked: each median equals the median of what `GET data/sounding` returns
     for `j`.
4. **Additive fields** (pytest, skipped while the route does not send them).
   - `noise_band [2, G]` equals the library's p50(d_obs) ∓ 2·p50(d_std), with NaN at the same places. The
     tolerance is 1e-6 of |p50| + 2·|p50 std|, because the subtraction may cancel.
   - `n_stats` equals `n_selected` and `stats_subsampled` is false. These regions are far below the 20M-value
     budget.
5. **Determinism** (pytest). The second request (other order, duplicates) gives the same bytes: the same seed,
   `curve_index` and `post_index`.
6. **Browser** (vitest).
   - The parsers decode the stored bytes to the library numbers above.
   - The y that `drawRegionData` strokes for layers 3 (observed p5 and p95 edges), 6 (posterior p50) and 7
     (observed p50) is `lineVertices` of the gated values. It equals the library value placed on the panel's log
     axis, computed in the test from the axis ends.
   - A data number with `n_valid` 0 is a gap.

### Tolerances

- **Route vs library.** 1e-6 relative. The wire is float32, and the adapter casts its inputs to float32 before
  the percentiles. The largest error measured on this case is 8.4e-8. Counts and indices must match exactly.
- **Drawn y.** 1e-3 px on an 800 x 320 panel.
- **Fresh run.** Library numbers to 1e-9 relative. The route blocks must be identical, read block by block (a
  change of block order alone does not fail). The meta must be equal except for `blocks`. A block or meta field
  that only one side has does not fail. This is for additive contract changes (`noise_band`, `n_stats`,
  `stats_subsampled`), so the committed wire keeps working before and after them. The tests on the fresh run
  check those.

## Not covered

- `plot_data_prior_post` reads the PRIOR's `/D{id}` (its `Dkey`), not `/D{id_prior}`. The route reads
  `/D{id_prior}`, as the inversion does. Here `id_prior` equals the id, so both agree. With a remapped
  `id_prior`, the library figure would disagree with the route (and with the inversion).
- A region over the 20M-value statistics budget (subsampled statistics), and a file with more than 2^24
  soundings. Either needs a file of 80 MB or more (for example 20,001 soundings x 1000 data numbers), which is
  too large for a golden fixture. These belong in a backend test that lowers the budget.
- A merged posterior with a missing interval file. `tests/backend/test_data_region.py` covers it (core-dev).

## Run and regenerate

```bash
uv run pytest tests/golden -q -W error
npm --prefix src/web exec -- vitest run --config tests/golden/vitest.config.mjs   # CI: web job
uv run python tests/golden/data_region/make_region_reference.py                  # after review
```

Regenerate after a deliberate change to the wire format or the subsample rule, so that the browser test reads
what the backend now sends. A library change to its random draws in the inversion also changes the fresh run.
Review the diff, then regenerate.
