# Data browser: browse observed data with prior and posterior data behind it

## Context

The owner wants to browse OBSERVED data sounding by sounding. On the left an XY map of all data locations with the selected
sounding marked and named. On the right a plot of that sounding's observed data. PRIOR data is drawn behind it when a PRIOR is
known, and POSTERIOR predicted data on top when a POST file is known, so the data fit is visible.

Interaction (owner, 2026-11-03):
- The default is to **select a point** (click), then use the **arrow keys to move around fast**.
- Optionally select a **line** (flight line) or a **polygon** and plot observed and prior data along or inside it.
- Profiles: flight lines from `LINE` first; a profile drawn on the map comes in a later slice.

What exists already (found by exploration):
- `viz/MapView.tsx` has a WebGL2 map with click-to-select (`pickAt`/`nearestPoint`, `:430`), Enter, lasso, box and the selected
  line drawn (`lineSegments.ts`).
- `viz/selection.ts` holds `{line, focus, region}`.
- `viz/SoundingView.tsx::drawDataPanel` (`:257-331`) already draws prior sample → posterior `d_pred` → ±2·std band → `d_obs`.
  It is modelled on the library's `plot_data_prior_post`.
- Backend `/api/project/explore/sounding` (`adapter/post_arrays.py:1314`) serves `d_obs`, `d_std`, `d_pred = PRIOR/D1[i_use[i,:nr]]`
  and `d_prior`.

What is missing:
- Everything requires a POST file (`_read_info` raises `NotPosterior`, `post_arrays.py:393`).
- `/D1` is hard-coded (`_read_data` `:1223`, `_prior_sample` `:1283`), so `/D2…` cannot be shown.
- Arrow keys do not move the focus on the map.
- There is no plot of data along a profile.
- The sounding plot sits below the map instead of beside it.

## Where it lives in the UI

- **"Data" tab of a POST file:** `PostTabs.tsx` becomes Explore | **Data** | Decision | 3D. DATA and PRIOR come from the POST's
  `f5_data`/`f5_prior` (the existing resolver in `api/explore.py:116-130`).
- **DATA file view:** in `ProjectView.tsx` a DATA file opens the same `DataBrowser` instead of only the PNG. A **"Prior data"** picker
  lists the PRIOR files of the scanned folder. A PRIOR is disabled when its `/D{id_prior}` width differs from `d_obs`. The default
  is none, and the choice is remembered per DATA file.
- The library figure stays below, collapsed, as the Tier-1 reference: `plot_data` for DATA, and `plot_data_prior_post(i_plot=focus)`
  for POST (add it to `render_worker.py` `_FUNCTIONS` as a POST selector).

Layout (`project/DataBrowser.tsx`, two columns, the right column stacked):

```
┌ controls: Data type [D1 dB/dt ▾] · Colour map by [gate 12 ▾ | elevation | CHI2…] · ☑ prior ☑ posterior · nr ┐
├──────────────── MAP (left, ~45%) ─────────┬──── SOUNDING DATA (right top) ───────────────────────┤
│ all soundings, focus ring, selected line, │ prior sample (dim) · posterior d_pred · ±2σ band ·   │
│ polygon outline; tools: point (default) / │ d_obs; T, EV, χ² text (POST); D2 (1 value) → hist    │
│ line / polygon                            ├──── PROFILE / POLYGON DATA (right bottom) ───────────┤
│ readout: "Sounding #12 345 · line 105010 · │ shown only when a line or polygon is selected        │
│ X, Y · elev · (T, χ²)"  + ←→↑↓ hint       │                                                      │
└───────────────────────────────────────────┴──────────────────────────────────────────────────────┘
```

## Interaction

- **Click** picks the nearest sounding (existing `pickAt`). The focus is pinned and its line becomes `selection.line`, as today.
- **Arrow keys** work while the map, sounding plot or profile has focus (keyboard-first, WCAG):
  - `←`/`→`: previous or next sounding **along the flight line** (file order within `LINE`).
  - `↑`/`↓`: the nearest sounding on the **neighbouring line** in that screen direction.
  - `Shift` steps ×10, `PageUp`/`PageDown` step ×100, and `Home`/`End` go to the line ends.
  - Holding a key auto-repeats; the map pans to keep the focus in view.
  - A pure function `viz/stepFocus.ts` computes this from x, y, line and stride, using the existing `gridIndex.ts` for the
    neighbour-line search.
- **Speed while stepping:** observed data does not wait for the server.
  - The client loads the **whole current line** once: `d_obs` and `d_std` for every sounding (LRU of 8 lines). Stepping along a
    line costs no request.
  - The prior sample does not depend on the sounding, so it is fetched once per (prior, data type, nr).
  - Only the posterior `d_pred` is fetched per sounding, with the existing 120 ms debounce and abort. Until it arrives the old
    curves are drawn faded.
- **Optional selections** use map tools next to the existing lasso and box: Point (default), Line, Polygon.
  - *Line:* click a sounding with the Line tool, or use the line select. The profile panel appears.
  - *Polygon:* the existing lasso region (`selection.region`). The bottom panel shows the observed data of every sounding inside
    as a p5/p50/p95 band per gate, with the prior band behind and the posterior median band when a POST is loaded. The focus
    sounding stays drawn on top. (This is my reading of "polygon". The drawn profile in slice 3 is a polyline, not this.)
  - *Hover preview:* an off-by-default toggle "Follow mouse" (key `F`). It sets `selection.preview`, the plots show the preview
    while it is set, and leaving the map returns to the pinned focus.
- Clicking or arrow keys in the profile plot move the focus along the line too (one selection, rule 6).

## Profile plot (data along a line), `viz/ProfileDataView.tsx` (Canvas2D)

- **Curves mode** (default):
  - x is the distance along the line (the same cumulative distance as the section) and y is log data.
  - One thin curve per shown gate (all / every n-th / one), coloured by gate with a perceptually uniform LUT.
  - Behind it, the PRIOR's per-gate p5–p95 band at low alpha for the shown gates. On top, the POST predicted median as dashed lines.
  - A vertical cursor marks the focus, and NaN gates leave gaps.
- **Image mode:** gate × distance image of log `d_obs` (as the library's `plot_data` imshow). With a POST, a second image shows the
  normalized residual `(d_obs − d_post_p50)/d_std` on a diverging map.

## Backend (core-dev): `adapter/data_arrays.py` + router `api/data.py` (`/api/project/data/*`)

**Reuse the library** (rule 1):
- `integrate_io.load_data(f, id_arr=[id], ii=idx, showInfo=0)` for `d_obs`, `d_std`, `id_prior` and `noise_model`. Keep the
  existing `Cd` fallback from `_read_data` for files without `d_std`.
- `integrate_io.get_geometry` for X, Y, LINE and ELEVATION.
- `integrate_io.load_prior_data(f_prior, id_use=[id_prior], idx=…, showInfo=0)` for prior rows.
- Use the `/D{id}/id_prior` mapping, not D1 = D1.

**Refactor:** generalize the existing `_read_data` and `_prior_sample` to take a data id. Move them into `data_arrays.py` and make
`explore_sounding` call them, so the Explore tab keeps working and can later pick a data type.

**Routes.** `path` is a DATA or POST file. For DATA there is an optional `prior=` project-relative path. Path hygiene, constant
errors, `no-store` and the ADR-0007 raw float32 + `X-Array-Meta` encoding are the same as the explore routes (reuse their encoder
and the map stride cap of 200 000 points).

| Route | Returns |
|-------|---------|
| `summary` | `n_soundings`, `extent`, `lines`, `data_types` [{id, name, label, unit, n_data, noise_model, id_prior, prior_compatible}], `data_found`, `prior_found`, `has_post`, `scalars` |
| `map?dkey&gate` or `?scalar` | `[4, M]`: x, y, value, line. Gate colouring follows `plot_data_xy` (its cmap and `uselog`/clim rule) |
| `sounding?index&dkey&nr_post` | `d_obs`, `d_std`; with POST also `d_pred = PRIOR/D{id_prior}[i_use[index,:nr]]`, T, EV, CHI2 |
| `prior_sample?dkey&nr` | `d_prior [nr, n_data]` (seeded) + per-gate p5/p50/p95 over ≤ 5000 rows |
| `line?line&dkey&post` | `[n, 3 + 2·nd (+3·nd)]`: distance, index, elevation, `d_obs`, `d_std` (+ posterior p5/p50/p95 per gate). Capped at 20 000 soundings |
| `region` (POST body: mask) | per-gate p5/p50/p95 of `d_obs` (+ posterior) over the polygon's soundings |

- **Posterior along a line** reads n_line × nr_post PRIOR rows (sorted unique indices, chunked reads). Above about 250 k rows, or a
  measured cost over 300 ms, it runs as a worker job with an estimate, progress and cancel, using the existing jobs registry (rule 9).
- **Contract:** regenerate `src/web/openapi.json` and `src/web/src/api/generated/**` with `tools/gen_api.py`.

## Web / viz

- `viz/selection.ts`: add `preview: number | null` and `setPreview`. Record it in a design note.
- `viz/MapView.tsx`:
  - a `keyboardStep` prop that uses `stepFocus.ts`, plus auto-pan to keep the focus visible;
  - a tool set Point/Line/Polygon (the lasso is reused for Polygon);
  - an optional `followMouse` (rAF-throttled `pointermove` → `nearestPoint` → `setPreview`).
- `viz/DataPlot.tsx`:
  - extract `drawDataPanel` from `SoundingView.tsx`, and make `SoundingView` use it, so Explore is unchanged;
  - add a histogram mode for `n_data == 1` (D2 altitude), as the library does;
  - the x axis is "Data #", as in the library (gate times from the GEX file come later).
- `viz/ProfileDataView.tsx` (above) and `viz/RegionDataView.tsx` (polygon bands).
- `project/DataBrowser.tsx` + `project/useDataBrowser.ts`: layout, controls, line LRU cache, prior cache, debounced posterior and
  stale-response guards. `PostTabs.tsx` gets the Data tab, and `ProjectView.tsx` gets the DATA view and the prior picker.
- Tokens only (rule 7); every canvas has a text alternative ("Sounding 12 345 of line 105010: 37 gates, …").
- Design note `docs/design/data-browser.md` (ux-architect): layout, keys, `preview` field and colour rules.

## Slices (each ends with the gate, a real-browser screenshot and a commit; push only on "push")

1. **Browse one sounding.**
   - Backend: `summary`, `map`, `sounding` and `prior_sample` with data type selection, and the `explore_sounding` refactor.
   - Web: `DataPlot` extraction; the Data tab, the DATA view and the prior picker; click and arrow-key stepping with the line cache;
     the data type select; the D2 histogram.
   - The Tier-1 figure `plot_data_prior_post` added as a POST figure kind.
2. **Line and polygon.** The `line` and `region` routes (posterior job when large), `ProfileDataView` curves and image modes,
   `RegionDataView`, the tools Point/Line/Polygon and the optional Follow mouse.
3. **Drawn profile.** A polyline tool with a corridor width on the map, and a `profile?polyline&width` route. Soundings inside the
   corridor are projected onto the polyline, so distance is the position along it. It reuses `ProfileDataView`.

## Tests and verification

- **Backend (`tests/backend/test_data_api.py`):**
  - Synthetic DATA, PRIOR and POST files built with h5py in `tmp_path`: D1 with 10 gates and D2 with 1, NaN gates, no `d_std`
    (Cd fallback), `id_prior` ≠ id, an incompatible prior, a one-sounding line, a missing DATA or PRIOR.
  - A validation matrix of the query parameters; body length equal to the header shape; no path or library text in responses.
  - Real examples, skip-if-missing: `../integrate_module/examples/DATA.h5` (155 820 × 37 + D2), `POST.h5` and
    `PRIOR_DATA_N250000_anemone_*.h5`. Report the timings of summary, map, sounding and line.
- **Golden (rule 2), `tests/golden/data/`:**
  - The sounding arrays equal what `plot_data_prior_post` uses for the same `i_plot`: `d_obs`, `d_std` ±2σ, and the
    `d_post = PRIOR[i_use[i,:nr]]` rows.
  - The map colours follow `plot_data_xy`'s cmap/clim rule.
  - The image mode values equal `plot_data`'s log `d_obs`.
  - Curves mode has no library counterpart: note it in `docs/parity/PARITY.md` and draft an upstream request ("data along a line")
    in `docs/parity/upstream-requests.md`.
- **Web:** vitest for `stepFocus.ts` (along the line, neighbouring line, line ends, stride), the selection `preview` field,
  `DataPlot` (unchanged Explore output, histogram mode), the profile layout, and cache and stale guards in `useDataBrowser`.
- **Gate:** `uv run ruff check . && uv run ruff format --check . && uv run pytest -n auto -W error -q && uv run python tools/check_boundaries.py . && uv run python tools/gen_api.py --check && uv run python tools/gen_design.py --check && npm --prefix src/web run typecheck && npm --prefix src/web test && npm --prefix src/web run build`.
- **Real browser:** `./run_gui.sh` on the examples folder, read-only, in headless Chromium.
  - Open `DATA.h5` and pick a PRIOR; click a point, hold `→` and `↑`; open `POST.h5` → Data tab; select a line, then a polygon.
  - Take light and dark screenshots; check the console is clean.
  - Measure arrow step → plot update (< 100 ms within a line) and first map (< 2 s on 155 820 soundings).
- **Docs:** STATUS and ROADMAP ticks, and a short user doc note (docs-writer).
