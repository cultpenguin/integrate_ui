# Golden reference: the Ask tab's answer map

AGENT.md rule 2, `docs/design/ask.md` §4.3 and §12 "qa", ADR-0018. The Ask tab draws a job's answer per sounding on
the map (Tier 2). This folder compares it with the library's own figures on the same arrays:

| Answer | App (Tier 2) | Library figure (Tier 1) | Colormap | Limits |
|---|---|---|---|---|
| Probability | `query` job, `GET /api/jobs/{id}/map` | `ig.query_plot(P, meta)` | `hot_r` | 0 to 1 |
| Percentile | `percentile` job, `GET /api/jobs/{id}/map?percentile=p` | panel p of `ig.query_percentile_plot(values, meta)` | `viridis` | `[min, max]` over all percentiles, shared |

| File | What it is |
|---|---|
| `make_ask_reference.py` | Generator. It writes a small project to a temporary folder, runs the two jobs on two POST files through the app (`create_app` + `TestClient`, the real workers), fetches every map, runs `ig.query` with the query dict each job records in `library_calls`, draws the two library figures, and reads each scatter back. |
| `ask_reference.json` | Output, about 85 KB, deterministic. |
| `test_ask_reference.py` | Pytest, backend side (marked `slow`, one xdist group). It compares a fresh build: values, NaN positions, colormap, table, limits, positions and every point's colour; the job summaries; the library quirks; and that the committed JSON still matches. |
| `ask_map.golden.test.ts` | Vitest, browser side. It sends the stored wire through `parseMapMeta` / `decodeMap`, `withSharedClim` / `shareSoundings` (what `AnswerMap` does) and `colourPoints`, and compares every point's colour with the figure's. |
| `../vitest.config.mjs` | The shared vitest config for `tests/golden/**/*.golden.test.ts` (CI: web job). |

## The project

- `PRIOR.h5`, written by the library (`ig.save_prior_model`): `/M2`, discrete (classes 1 Sand, 2 Clay, 3 Till), 40
  layers of 1 m. Realization r has one Clay block of `r % 31` m inside 0-30 m (random top), sometimes more Clay below
  30 m (outside the window), and Till at the bottom. 310 realizations.
- `POST.h5`, written with h5py: 96 soundings on a sheared 12 x 8 grid at UTM-size coordinates, 20 realizations each,
  `/T` finite everywhere (all inverted). Sounding i has `K[i]` rows from the "thick" pool (Clay 11 to 26 m) and the
  rest from the "thin" pool (3 to 10 m). `K` is a smooth field from 0 to 20.
- `POST_sub.h5`: the same, but 18 soundings (two grid columns and two corners) were not inverted in the run (`/T`
  NaN, ADR-0015). Their rows are half 0 m and half 30 m realizations.

The POST files are hand-written because the queries read only `/i_use`, the coordinates and `f5_prior`. The
hand-chosen rows make the answers known in advance:

- P(Clay > 10 m in 0-30 m) = `K[i] / 20` exactly, and it includes both 0 (white in `hot_r`) and 1.
- Every percentile of an inverted sounding lies in [3, 26] m. A leaked not-inverted sounding would show as P = 0.5,
  and it would widen the percentile limits to [0, 30].

Queries: `{"constraints": [{"im": 2, "classes": [2], "thickness_comparison": ">", "thickness_threshold": 10,
"depth_min": 0, "depth_max": 30}]}` and `{"metric": {"im": 2, "classes": [2], "depth_min": 0, "depth_max": 30},
"percentiles": [5, 50, 95]}`.

## What is compared

1. **Values.** The served value row is the float32 of the array the figure draws, bit for bit. That array is the
   library's `ig.query` answer, with NaN at the not-inverted soundings and nothing else changed (the app's rule,
   ADR-0015). The NaN positions are exactly the not-inverted soundings. P equals `K / 20`.
2. **Colours.** `cmap` is the figure's colormap name and `lut` its colormap sampled at 0..255. `clim` is the
   figure's norm (a linear `Normalize`, so `log` is false). All percentile maps of a job share one `clim`, which is
   the job's `percentile_result.clim`.
3. **Every point.** The documented lookup (`lut[floor(t * 256)]` of the float32 value, `src/web/src/viz/lut.ts`)
   gives each point the colour the figure drew there. A NaN point gets no colour, and the figure draws none.
   Pytest checks this with a Python copy of the rule. Vitest checks it with the browser's own `colourPoints` after
   `withSharedClim`. Vitest also checks that one column's own range would recolour points, so the shared limits
   matter. The generator stops if float32 rounding would move any point to the neighbouring table entry.
4. **Positions.** x and y are the float32 of the figure's positions, which are the file's UTMX / UTMY. Switching
   the percentile reuses the same position arrays (`shareSoundings`).
5. **Summaries.** The query `result` (mean, `n_above_half`, `n_not_inverted`) and `percentile_result.stats` (min,
   max, mean, median per percentile) come from the library's arrays over the inverted soundings. On the fully
   inverted file, the median is the one in the library's panel title.
6. **The library calls.** The library side runs the exact dict the job recorded: the request plus the library's
   defaults (`thickness_mode: cumulative`, `negate: false`).

### Not-inverted soundings and the percentile limits

`query_percentile_plot` defaults to `clim = [values.min(), values.max()]`. With NaN rows that is NaN
(`docs/parity/upstream-requests.md` draft 20). With matplotlib 3.11 the colour bar then turns the limits into
[-0.1, 0.1], and every point is drawn in the top colour. For `POST_sub.h5` the generator therefore passes
`clim=[min, max]` of the finite values to the library call. These are the numbers the library's default gives when
every sounding is inverted, and they are what the app serves. On `POST.h5` the figure is the library's default, with
no clim passed.

`test_the_library_default_clim_still_fails_on_nan` records the quirk. If upstream makes the default NaN-safe, that
test fails. Then drop the explicit clim in the generator and compare with the default figure.

The library's panel titles on that file read `median=nan` for the same reason. The app's headline median uses the
inverted soundings only (`ask.md` §4.2).

## Run and regenerate

```bash
uv run pytest tests/golden/ask_map -q -W error
npm --prefix src/web exec -- vitest run --config tests/golden/vitest.config.mjs   # CI: web job
uv run python tests/golden/ask_map/make_ask_reference.py                          # after review
```

Regenerate after a deliberate change to the map's wire or colours, or after a library or matplotlib update that
the fresh-run test reports. Review the diff of `ask_reference.json` before committing it.
