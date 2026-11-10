# Explore: profile along a drawn polyline, against elevation (design contract)

Status: design contract, 2026-11-04 (owner feedback the same day). Implementers: `viz-dev` (selection store entry, map
Profile tool, section geometry and drawing), `web-dev` (section header controls, Copy as Python), `core-dev` (the profile
route, built in parallel, referenced in §8 and not changed here), `qa` (golden test §9). Tokens: `docs/design/tokens.json`
only; no new token is needed.

## 0. Why and where the science lives

The Explore section (`SectionView.tsx`, `sectionLayout.ts`) draws depth from 0 against cumulative distance along one flight
`LINE`. The library profile (`plot_profile_continuous` / `plot_profile_discrete`, top panel) draws `ELEVATION - z` (the
cells follow the terrain), takes every sounding within a buffer of a user polyline
(`find_points_along_line_segments(X, Y, Xl, Yl, tolerance=buffer)`), and blanks the cells across gaps (`gap_threshold`).
On real data (Daugaard tTEM, about 8 soundings per LINE id) the line section is nearly empty. This contract adds a drawn
profile and redraws every section (profile and flight line) against elevation.

- **Library (Tier 1):** sounding choice (`find_points_along_line_segments`, run by the backend), the posterior statistic, the
  layer depths `z`, ELEVATION, `clim`, colormap and log flag. The browser computes no value and no colour scale.
- **Browser (Tier 2, geometry only):** sorts the rows by the active x axis, builds the cell corners (§4), masks gap columns
  and draws. Changing the x axis or the gap threshold never calls the server.

## 1. Selection model (AGENT.md rule 6)

Add one optional entry to `Selection` in `src/web/src/viz/selection.ts`:

```ts
export interface Profile {
  readonly polyline: readonly (readonly [number, number])[]; // UTM metres, 2..200 vertices, in drawing order
  readonly buffer: number;                                   // metres, > 0
  readonly version: number;                                  // bumps on every setProfile
}
// Selection gets `readonly profile?: Profile` (absent when none, like `region`).
export function setProfile(polyline: readonly (readonly [number, number])[], buffer: number): void;
export function clearProfile(): void;
```

Rules (decided):

- **Section source:** the profile when `profile` is set, else the flight line `line`. There is no third state and no private
  "mode" flag: the store alone says what the section shows.
- `setProfile` keeps `focus`, `line` and `region`. It drops consecutive vertices closer than 0.5 m (a double-click adds the
  last point twice) and refuses (no publish) fewer than 2 or more than 200 vertices, non-finite numbers or `buffer <= 0`.
  Changing only the buffer is a `setProfile` with the same polyline (new object, new version).
- `setLine` (an explicit line choice: the line control, "Show line {L}" in §3) **clears the profile**. Choosing a line is a
  request to see that line.
- `setFocus` **keeps the profile**. A click on a dot while a profile is set only moves the focus: a profile of many
  vertices must not vanish on a stray click. The focus's LINE id is still stored in `line` (the data browser steps by it);
  the section ignores `line` while a profile is set.
- `clearProfile` drops only the profile; the section falls back to the focus's line. `clear()` (file change, Escape in a
  view) drops it with everything else. A profile survives a change of model, statistic or class (same file).
- `region` is independent of the profile: neither clears the other.
- The data browser's planned slice 3 ("drawn profile", `data-browser.md`) reuses this same entry.

## 2. Map: the Profile tool and a purpose line per tool

Toolbar (`role=toolbar`, `aria-label="Map tools"`, renamed from "Selection tools"): `Pan (P)` · `Lasso (L)` · `Box (B)` ·
`Profile (D)` · `Clear region` (renamed from "Clear selection": it only clears the region) · `Clear profile`
(disabled without a profile). Directly under the toolbar, one `viz-hint` line (`aria-live=polite`) says what the active
tool is for. The same text is the button's `title`. Exact copy:

| Tool | Purpose line |
|---|---|
| Pan | `Pan: drag to move, wheel to zoom. Click a dot to focus it; the section shows its flight line unless a profile is drawn.` |
| Lasso | `Lasso: drag a free shape to select soundings. Their posterior with depth is summarised in the Region panel below, ticked on the section and offered in Decision as "My lasso or box region".` (`explore-region.md` §2) |
| Box | `Box: drag a rectangle to select soundings. Their posterior with depth is summarised in the Region panel below, ticked on the section and offered in Decision as "My lasso or box region".` (`explore-region.md` §2) |
| Profile | `Profile: click to add points, double-click or Enter to finish, Backspace removes the last point, Escape cancels. The section shows every sounding within the buffer of the line.` |

**Drawing.** Click adds a vertex; a plain click does not focus a sounding in this tool. A rubber band runs from the last
vertex to the pointer, with its corridor. Double-click or Enter finishes (needs 2 vertices; with fewer, Enter does nothing
and the purpose line adds `Add at least two points.`). Backspace removes the last vertex while drawing (it no longer clears
the region in this tool). Escape cancels the drawing and keeps any earlier profile. Keyboard path: arrows pan the map,
Space adds a vertex at the map centre (a crosshair is drawn while the tool is active), Enter finishes. A new profile
replaces the old one; after finishing, the tool returns to Pan. Dragging a vertex is out of scope.

**Drawing on the map** (overlay canvas, above the points, below the focus ring):
- Corridor: the union of capsules of radius `buffer` around each segment (stroke the polyline with
  `lineWidth = 2 * buffer` in pixels, `lineCap = lineJoin = "round"`, into an offscreen layer), filled `--color-accent` at
  alpha 0.12, outline 1 px dashed `--color-accent`. This is exactly the library's test (distance to the nearest segment, `t`
  clamped to [0, 1]).
- Polyline: 2 px `--color-accent`; vertices 6 px squares, `--color-surface-raised` fill, `--color-accent` border. Labels
  `0 m` at the first vertex and `{length} m` at the last (`--size-text-sm`, `--color-text`, halo `--color-surface`), so the
  section's left edge is findable.
- Soundings in the corridor (the route's `sounding_index`) are redrawn on top with a 1 px `--color-text` outline. Region
  dimming is unchanged. While a profile is set, the selected-line highlight is not drawn.

## 3. Section panel

Header row (`field field--row`, wraps):

| Control | Shown | Default | Notes |
|---|---|---|---|
| Source text | always | | `Profile: {k} points, {length} m, buffer {b} m` or `Flight line {L}` |
| X axis (radio group, `<fieldset>` legend `X axis`) | always | Distance | `Distance along the profile` / `Distance along the line` (by source) · `Easting (X)` · `Northing (Y)` |
| Buffer [m] (`inputMode=decimal`) | profile | 100 | number > 0; inline `field-error`; refetch 300 ms after the last valid change |
| Blank gaps wider than [m] + checkbox `Off` | always | 100, on | number > 0; `Off` = library `gap_threshold=None` |
| `Show line {L}` button | profile, focus has a LINE | | `setLine(L)`: clears the profile |
| `Clear profile` button | profile | | `clearProfile()` |

X axis and gap threshold are view state of the Explore tab (session), not selection. For the flight-line source, `Easting`
and `Northing` are disabled until the section route sends `x, y` (handoff §12), with the hint `Easting and northing need a
drawn profile for now.`

Below the canvas, in order: `Colorbar` (unchanged; categorical models get `ClassLegend`); the colour source line
`colourSourceText(meta)`, always shown under the profile and line sections (when the PRIOR was not found it reads the
library-default sentence, so the fallback is visible); the caption with the library call (§5); the readout line.

Readout (hover, else focus): `Sounding #{i}, {d} m along the profile, {o} m off it, elevation {e} m, {label} {value}` (line
source: `{d} m along line {L}`; no `off` part). Axis titles: y `Elevation (m)` (the library's label); x `Distance along the
profile (m)` / `Distance along line {L} (m)` / `Easting X (m)` / `Northing Y (m)`. Title: `meta.label`. Corner overlay:
`Vertical exaggeration about {r}×` (pixels per metre vertical over horizontal, 2 significant digits).

## 4. Rendering contract

Rows `j = 0..n-1` sorted ascending by the active axis value `a_j` (stable; the route is already sorted by distance; for
X / Y the browser re-sorts, ties keep distance order). `E_j` = elevation, `z_0..z_{L-1}` = layer tops (meta `z`).

- **Columns (pcolormesh convention):** column `j` spans `a_j -> a_{j+1}`; the last column spans `a_{n-1} -> a_{n-1} + w`,
  `w` = median of the positive differences `a_{j+1} - a_j` (1 m when there is none). Equal positions make zero-width
  columns: not visible, still reachable by keys.
- **Layer boundaries:** `t_{j,l} = E_j - z_l` for `l < L`; the last layer is as thick as the one above it,
  `t_{j,L} = E_j - (2 z_{L-1} - z_{L-2})` (L = 1: 1 m). Cell `(j, l)` is the quadrilateral with corners
  `(a_j, t_{j,l})`, `(a_{j+1}, t_{j+1,l})`, `(a_{j+1}, t_{j+1,l+1})`, `(a_j, t_{j,l+1})`: its top and bottom are linear
  between the two soundings, so the cells follow the terrain. The last column uses its own elevation on both sides (flat).
  Value: `v_{j,l}`.
- **Y range:** top = max `E_j`, bottom = min `t_{j,L}` over the shown soundings, rounded outward to the nice ticks.
- **Gaps:** with threshold `g` on, column `j < n-1` is a gap column when `a_{j+1} - a_j > g` (on the active axis, so
  switching the axis changes which columns are gaps). A gap column is transparent: the panel background
  `--color-surface` shows. NaN values keep the existing no-data fill (`noDataRgb`), which must stay distinguishable from a
  gap. The summary counts gaps.
- **Missing elevation:** when the file has no ELEVATION or any shown sounding has a non-finite one, the whole section uses
  depth (`z`, top 0, downwards, y title `Depth (m)`) and a `viz-notice` (`role=status`) says `No ELEVATION for {k} of {n}
  soundings: depth below the surface is shown, not elevation.` (`ELEVATION is not in the data file: ...` when absent).
  Unknown depths (`z_source: "none"`) keep today's one-row-per-layer fallback with the notice `Layer depths are unknown (no
  z in the PRIOR): one row per layer, not elevation.`
- **Marks:** focus = the focus column outlined 2 px `--color-text` over the full height plus a top triangle; region = the
  existing ticks hanging from the top edge (`soundingsInRegion` with the map stride).
- **Drawing:** viz-dev's choice; recommended is a pixel-column raster (per pixel column find `j`, interpolate the boundaries,
  then per pixel row find `l`). Budget: redraw < 100 ms for 5,000 columns × 50 layers; axis or gap changes cost no request.
- **Colours:** unchanged rule. The backend's `meta.lut`, `clim`, `log` (the PRIOR's `clim` / `cmap` attributes when present,
  else the library default); the browser never recomputes limits.

## 5. Library-call label (AGENT.md §9) and Copy as Python

Caption (`hint`, call in `--font-mono`), built by the browser from the meta and the view state:

```
ii, _, _ = ig.find_points_along_line_segments(X, Y, Xl=[...], Yl=[...], tolerance=100)
ig.plot_profile('POST.h5', ii=ii, im=1, xaxis='x', gap_threshold=100, panels=['value'], key='Median')
```

Vertices rounded to 1 m; more than 4 vertices are shortened to `[x0, x1, …, xk]` in the caption (the copy is full).
`gap_threshold=None` when off. Distance axis: `xaxis='index'` with ii in distance order, and the sentence `Columns are
spaced by distance along the profile here; the library spaces them evenly (it has no distance axis).` Line source:
`ii = np.where(LINE == {L})[0]`. Discrete models: `plot_profile` picks `plot_profile_discrete` itself; no `key`. A `Copy
as Python` button copies the full snippet including `X, Y, LINE, ELEVATION = ig.get_geometry(f_data_h5)`.

## 6. Keyboard and accessibility

The section keeps `role=application`, `tabIndex=0`, `aria-label`, `aria-describedby` = summary + hint. Keys unchanged:
Left / Right one column in the shown order (Shift, Page Up / Down: ten), Home / End the ends, Escape clears the
selection. `aria-label`: `Profile section, {k} points` or `Section of line {L}`. Summary (`aria-live=polite`), extended:

`Profile of {n} soundings within {b} m of a {k}-point line {length} m long, {label}, against elevation{ (depth: no
ELEVATION)}. x axis: {axis}. {g} gaps wider than {t} m are blank. Focus: sounding #{i}, {d} m along, {o} m off the
profile, position {p} of {n}.` / `The focused sounding #{i} is not within the buffer.` + the existing region sentence.

Hint: `Click to focus a sounding. Keys: Left and Right move the focus by one sounding (Shift or Page Up and Page Down:
ten), Home and End go to the ends, Escape clears the selection.` The map hint adds `D draw a profile (Space adds a point
at the centre, Enter finishes, Backspace removes the last point, Escape cancels).` All controls in §3 are native inputs in
tab order. Contrast: corridor outline and vertices use `--color-accent` on the map background (AA for non-text, 3:1).

## 7. Empty states and errors

- No profile, no line: `Click a sounding on the map to see its flight line, or draw a profile with the Profile tool (D).`
- No soundings in the corridor: `No soundings within {b} m of the profile. Widen the buffer or draw the profile closer to
  the soundings.` (the corridor stays on the map).
- One sounding: drawn as a single column of width 1 m (§4); the summary says so.
- Loading: existing spinner text; the previous section stays until the new one arrives (no flicker).
- Route error: the server's message in `viz-notice` (`role=alert`), e.g. a 422 for the vertex count.

## 8. Backend contract (core-dev, referenced, not changed here)

`POST /api/project/explore/profile`, JSON `{path, model, stat, class_id?, polyline: [[x, y], ...] (2..200 vertices),
buffer}` returns float32 `[n, 6 + L]`: `distance, x, y, elevation, sounding_index, offset`, then the L layer values; rows
sorted by distance. `X-Array-Meta` = `ProfileMeta`: the `SectionMeta` colour fields plus `n_layers, z, z_source, buffer,
polyline_length`. `distance` is the projected chainage along the polyline; `offset` the distance to it.

## 9. Golden test (AGENT.md rule 2, owner qa)

Fixture POST, a 3-vertex polyline, buffer 100, `xaxis='x'`, `gap_threshold=100`: the set of `sounding_index` equals the
library's `ii`; the browser corners equal the library's `DDc + 0.5` and `ZZc` for every column but the last and every
boundary but the bottom one; the values equal the library's `real_data` / `median_data`; every browser gap column is
masked in the library too; LUT equals the library colormap, `clim` equal.

## 10. Deliberate differences from the library (to report upstream, parity-scout drafts)

1. Column edges at `a_j`, not `a_j - 0.5` (the half unit only makes sense for `xaxis='index'|'id'`).
2. Last layer: the library sets `ZZc[-1] = ZZc[-2] + 1`, a 1 m cell above the last top; here it is the previous thickness.
3. Last column: the library leaves `ZZc[:-1, -1]` at 0 (right corners at elevation 0) and 1 unit wide; here flat at the
   sounding's elevation and `w` wide.
4. Gaps: through the -0.5 shift the library also blanks column `j+1` (a real sounding); here only column `j`.

## 11. Out of scope (later slices)

Std / entropy panel, T / CHI2 strip, borehole overlay, realization panel, saving profiles to the project, editing
vertices by dragging, the Tier-1 `plot_profile` figure in the Plot workbench, the data browser's profile view.

## 12. Handoffs

- core-dev: add `x, y` columns to the line section route so X / Y work for the flight-line source.
- parity-scout: upstream issue for §10 items 2 to 4.
- docs-writer: user note on the Profile tool and the map tool purposes.
