# Golden reference: Explore profile section

AGENT.md rule 2 and `docs/design/explore-profile.md` §9. The Explore section draws a profile along a drawn
polyline against elevation (Tier 2). This folder compares it with the library's own figure: the top panel of
`ig.plot_profile` (`plot_profile_continuous` / `plot_profile_discrete`) for the soundings that
`ig.find_points_along_line_segments(X, Y, Xl, Yl, tolerance=buffer)` selects.

| File | What it is |
|---|---|
| `make_profile_reference.py` | Generator. It writes a synthetic DATA / PRIOR / POST trio to a temporary folder. It runs the library selection and the library figure, and reads the figure back from its QuadMesh: corners, masked array, norm, colormap. It also runs the backend adapter `explore_profile` (the route's body and `X-Array-Meta`). |
| `profile_reference.json` | Output, about 68 KB, deterministic. |
| `test_profile_reference.py` | Pytest, backend side. It compares the adapter with the library: selection, offsets, values, clim, log, lut and class colours. It also checks that a fresh run still matches the committed JSON and that the library still has the §10 quirks. |
| `profile.golden.test.ts` | Vitest, browser side. It sends the wire rows through `sectionGeometry` / `cellCorners` and `colourIndex` / `categoricalIndex` and compares the result with the figure. |
| `../vitest.config.mjs` | The vitest config for `tests/golden/**/*.golden.test.ts`. The web app's own suite only collects `src/web`. |

## The case

- 83 soundings at UTM-size coordinates. The polyline has 3 vertices (2 segments, 449 m and 456 m), with buffer
  100 m and `gap_threshold` 100 m.
- 58 soundings are selected. They lie within 25 m of the line, plus one past each end of the line (the library
  clamps the projection). These are left out: a parallel line 185 m away, two points past the ends, and three
  scattered points. Every sounding is at least 30 m from the buffer edge.
- The chainage from 390 m to 640 m has no soundings. That makes exactly one gap, on both the x axis and the y axis.
  The neighbour spacing differs from the threshold by at least 50 m. Neighbours are at least 2 m apart on both
  axes, so the x and y orders and the gaps survive float32 on the wire.
- The terrain varies by more than 20 m. M1 has 10 irregular layers (tops 0 to 32 m) and NaN from 19 m down in every
  ninth sounding. M2 is discrete, with 6 layers and classes 1, 2 and 3.
- PRIOR `/M1` comes in three variants:
  - `prior_attrs`: `clim` [1, 2000] and `cmap` set to the library's 443 GEUS resistivity colours, stored as a
    (3, N) attribute. All geometry and colour comparisons use this variant.
  - `no_colour_attrs`: neither attribute is set, which is what `prior_model_layered` writes.
  - `clim_under_two_decades`: `clim` [5, 300] and no `cmap`.
- PRIOR `/M2` has `class_id`, `class_name`, `cmap` (3 colours) and `clim` [1, 3].

The library figures are `ig.plot_profile(post, ii=ii, im=1, xaxis='x' | 'y', gap_threshold=100,
panels=['value'], key='HarmonicMean')` and `im=2, xaxis='x', panels=['mode']`.

## What is compared

1. **Selection.** The adapter's `sounding_index` set equals the library's `ii`. Its `offset` equals the library's
   distance (pytest).
2. **Values and colours.**
   - The adapter's rows equal the POST rows, and these equal the figure's array column by column (pytest).
   - `clim`, `log` and the 256-colour `lut` equal the figure's norm and its colormap sampled at
     `linspace(0, 1, 256)` (pytest).
   - Each class colour equals the figure's colour for that id (pytest).
   - In the browser, every cell's `lut[colourIndex(v)]` must be one of the figure's colours for t' within ±1/255 of
     the cell's normalised value t (vitest). One lut step is the most that resampling a 443-colour map to 256 can
     change. On this case 240 of 559 cells show the neighbouring GEUS colour instead of the exact one. Categorical
     cells must match exactly. NaN cells must be "no data".
3. **Geometry** (vitest).
   - The browser's column order equals the library's `ii` sorted by the axis.
   - Cell corners equal `(DDc + 0.5, ZZc)` for every column but the last and every layer but the last, so every
     boundary but the bottom one is compared.
   - Gap columns: the library's mask equals the browser's gap columns plus the column after each one.
   - The parts that are left out are checked against the design contract (§4) instead. The last column is `w`
     wide and flat. The bottom boundary makes the last layer as thick as the one above it.
4. **The library quirks of §10 are still there** (pytest):
   - `DDc = a - 0.5`.
   - `ZZc[-1] = ZZc[-2] + 1`, a 1 m cell above the last top.
   - `ZZc[:-1, -1] = 0`.
   - A gap blanks columns j and j + 1.

   If upstream fixes one of these, that test fails. Then tighten the vitest comparison instead of rewriting the
   reference blindly.

### Known disagreements beyond §10 (reported, not fixed here)

`test_colour_scale_without_prior_colours_is_the_figures` is a strict xfail for two PRIOR variants:

- `no_colour_attrs`: `plot_profile_continuous` uses `get_colormap_and_limits('resistivity')`, which gives the GEUS
  colours and clim [0.1, 2600]. The adapter uses the `h5_get_clim_cmap` default, which gives jet and clim [10, 500].
  This is the variant that `prior_model_layered` produces.
- `clim_under_two_decades`: the library always uses LogNorm with the GEUS colours. The adapter draws a linear
  scale (it uses log only from 2 decades up) with jet.

An XPASS means the view now matches the library. Then remove the mark.

### Tolerances

- **Wire path (vitest).** z is compared to 1e-3 m. x and y are compared to 1e-3 m when the wire has `meta.origin`
  (the origin-relative layout). They are compared to 0.5 m when the wire carries absolute float32 coordinates:
  half a float32 ulp of a UTM northing is 0.25 m. The test reads columns by name from `meta.columns` and adds
  `meta.origin` when present, so it works with both layouts.
- **Float64 path (vitest).** The geometry is built from the library's own X, Y and ELEVATION and compared to
  1e-6 m.
- **Fresh run (pytest).** The library side is compared to 1e-6 relative, with coordinates to 2e-6 m (the JSON
  rounds them to 1e-6 m). The adapter wire is decoded by column name and compared with x and y to 0.5 m, the
  other columns to 1e-3 m, and values to 1e-6 relative. A change of the wire layout alone does not fail it.

## Run and regenerate

```bash
uv run pytest tests/golden -q -W error
npm --prefix src/web exec -- vitest run --config tests/golden/vitest.config.mjs   # CI: web job
uv run python tests/golden/explore_profile/make_profile_reference.py               # after review
```

Regenerate after a deliberate change to the adapter's wire format, so that the browser test reads what the
backend now sends. The generator stops if the fixture breaks one of its margins (buffer edge, neighbour
separation, gap threshold).
