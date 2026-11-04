# Golden reference: Explore profile section

AGENT.md rule 2 and `docs/design/explore-profile.md` §9. The Explore section draws a profile along a drawn
polyline against elevation (Tier 2). This folder compares it with the library's own figure: the top panel of
`ig.plot_profile` (`plot_profile_continuous` / `plot_profile_discrete`) for the soundings that
`ig.find_points_along_line_segments(X, Y, Xl, Yl, tolerance=buffer)` selects.

| File | What it is |
|---|---|
| `make_profile_reference.py` | Generator. It writes a synthetic DATA / PRIOR / POST trio to a temporary folder. It runs the library selection and the library figure, and reads the figure back from its QuadMesh: corners, masked array, norm, colormap. It also runs the backend adapter `explore_profile` (the route's body and `X-Array-Meta`). |
| `profile_reference.json` | Output, about 69 KB, deterministic. |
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

### PRIORs without colour attributes (resolved)

Two PRIOR variants used to disagree with the library beyond §10. Both were strict xfails until c366e33. Since
then, the adapter's section and profile colour rule (`_profile_scale` in `adapter/post_arrays.py`) follows
`plot_profile_continuous`, and both are ordinary tests:

- `no_colour_attrs` is the variant that `prior_model_layered` produces. The library uses
  `get_colormap_and_limits('resistivity')`: the GEUS colours, clim [0.1, 2600], LogNorm. The adapter used to draw
  jet with [10, 500].
- `clim_under_two_decades`: the library uses the PRIOR's clim [5, 300] with LogNorm and the GEUS colours. The
  adapter used to draw a linear scale (log only from 2 decades up) with jet.

`test_colour_scale_without_prior_colours_is_the_figures` compares clim, log and lut with the figure.
`test_the_colour_variants_reach_the_library_defaults` guards that comparison. Each variant must still reach the
library path it is named after, and the three scales must differ. Neither variant's lut may be jet. Run against
the adapter before c366e33, these tests and the fresh-run check fail.

**Labelled deviation, not covered by this fixture.** A model that is clearly not a resistivity keeps the map's
rule (`_model_scale`). Such a model has a name without "resistiv" and integer or non-positive PRIOR values, for
example Number of layers or Waterlevel. It gets the range of the PRIOR's values on a linear scale, or the PRIOR's
clim with log only from two decades up. The library would draw it with the resistivity defaults and LogNorm.
Without a PRIOR, the range of the shown values decides (the library cannot draw the profile then). A clim that
LogNorm cannot use falls back to the library default limits. M1 here is named Resistivity, so none of these paths
runs here. The rule is tested in `tests/backend/test_colour_scale_rule.py` (core-dev). Mode and Entropy are
unchanged.

### Tolerances

- **Wire path (vitest).** The wire has 7 columns (`..., offset, line_id`) and x / y relative to `meta.origin`
  (the first vertex in whole metres). The test reads columns by name from `meta.columns` and adds `meta.origin`.
  z, x and y are compared to 1e-3 m. A wire without `meta.origin` (absolute float32) would get 0.5 m for x and y:
  half a float32 ulp of a UTM northing is 0.25 m.
- **Float64 path (vitest).** The geometry is built from the library's own X, Y and ELEVATION and compared to
  1e-6 m.
- **Positions (pytest).** The decoded x, y and elevation equal the file's X, Y and ELEVATION to 1e-3 m.
- **Fresh run (pytest).** The library side is compared to 1e-6 relative, with coordinates to 2e-6 m (the JSON
  rounds them to 1e-6 m). The adapter wire is decoded by column name and compared to 1e-3 m (0.5 m for x and y
  if one side has no origin), with values to 1e-6 relative. A change of the column layout alone does not fail it.

## Run and regenerate

```bash
uv run pytest tests/golden -q -W error
npm --prefix src/web exec -- vitest run --config tests/golden/vitest.config.mjs   # CI: web job
uv run python tests/golden/explore_profile/make_profile_reference.py               # after review
```

Regenerate after a deliberate change to the adapter's wire format, so that the browser test reads what the
backend now sends. The generator stops if the fixture breaks one of its margins (buffer edge, neighbour
separation, gap threshold).
