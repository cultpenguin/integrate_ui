# ADR-0005: Rendering stack for Tier-2 views

## Context

AGENT.md section 3 rule 2 splits visualization in two tiers. Tier 2 draws already-computed arrays
(map points, Voronoi or polygon cells, sections) in `src/web/src/viz/` with linked brushing, zoom and
hover, and section 6 sets the budgets: selection, brush and pan under 100 ms on 10^5 soundings, pan at
30 fps or better, first usable paint under 2 s. Phase 0 spike S2 (`spikes/s2-render/`, throwaway, not
product code) compared three ways to draw them: deck.gl (`ScatterplotLayer`, `PolygonLayer`,
`BitmapLayer`), plain Canvas2D, and custom WebGL2 (`gl.POINTS`, triangles plus lines, a textured quad).
All three draw the same data into a 1200 x 800 canvas at device pixel ratio 1.

Data, generated at run time from a seed (`src/common.js`), nothing committed:

- Points: about 10^5 and about 10^6 soundings on rotated survey lines (the generator makes 100,000 and
  999,824 points: 100 lines of 1,000 and 316 lines of 3,164), each with a value and a flag (about 6 %
  flagged, in runs of 20). Coordinates are generated in float64 around a UTM-like origin
  (612345, 6234567) and stored as float32 relative to it.
- Cells: 10^4 real Voronoi cells (`d3-delaunay`) from jittered seeds.
- Section: a 2000 x 100 grid (soundings x depth cells).

Machine and software, all on this one Linux machine on 2026-10-19: AMD Ryzen 7 PRO 6860Z, 16 threads,
30 GB; Node 22.23.2; Chromium 145.0.7632.6 from the Playwright build already cached in
`~/.cache/ms-playwright` (`chromium-1208`, launched with `channel: "chromium"` and `headless: true`, which
runs the full `chrome-linux64/chrome` binary and not the headless shell, as `ps` confirmed); `playwright` 1.58.2 installed only inside `spikes/s2-render/`, because
its `browsers.json` pins exactly revision 1208, so nothing was downloaded, `PLAYWRIGHT_BROWSERS_PATH`
was not set and `/usr/bin/google-chrome` was not used. No sudo, no system package. Pinned packages
(exact, in `spikes/s2-render/package.json` and its lockfile): `@deck.gl/core` 9.4.0, `@deck.gl/layers`
9.4.0 (pulling `@luma.gl/*` 9.4.2, `@loaders.gl/*` 4.5.4, `@math.gl/*` 4.1.0, `earcut` 2.2.4),
`d3-delaunay` 6.0.4, `esbuild` 0.28.2 (build only). Licences of everything the candidates pull in:
MIT, ISC or BSD-2-Clause; `playwright` is Apache-2.0 and a spike tool only. None of it is bundled
into anything distributed.

GPU: software rendering. The required numbers below were taken with SwiftShader forced
(`--use-gl=angle --use-angle=swiftshader --enable-unsafe-swiftshader`), and every result records the
renderer string, which reads `ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) ...))`.
They are lower bounds for a machine with a GPU. They also depend on the CPU, because SwiftShader uses
all the cores (16 here). The load average was 6 at the start and 12 at the end of the required run,
from the benchmark's own threads; a `top` taken right after it showed the CPU 98 % idle and no other
busy process, but what else ran during it was not logged.

Decision rule, fixed before measuring (`spikes/s2-render/README.md`): a candidate passes a view at 10^5
if, under software rendering, the median brush latency is below 100 ms for every rectangle size and
pan is at least 30 fps by both frame-rate measures. Among the candidates that pass every view prefer
one renderer for all three views (one view-state model, one selection interface), then the least custom
rendering code, then better behaviour at 10^6. A candidate that was not measured is "not evaluated".
The ADR is Accepted only if the chosen candidate's 10^5 criteria were all measured passing.

How it was measured. Each configuration ran 1 discarded warm-up run and then 5 measured runs, every
run in a fresh page of a browser that was already running (new GL context, cold shaders, warm
process); reported values are medians over the measured runs. Exception: a configuration whose
first run had a median frame cost above 1 s keeps that run and adds one, so n = 2 (deck.gl at 10^6).
Inside a page, 15 unmeasured frames warm the pipeline first.

- Pan and zoom, measure A (paced): a scripted view change per `requestAnimationFrame`, the draw issued
  in the callback, no forced completion; fps from the rAF timestamps over up to 120 pan frames (zoom: 90)
  or 4 s, at least 3 frames. Headless rAF can overstate throughput if the GPU or raster work falls
  behind without pushing back on the main thread, so it is never trusted alone, and it is capped at
  60 fps by the 60 Hz frame clock.
- Pan and zoom, measure B (cost): the same scripted views, each draw followed by a forced completion
  of the pending GPU or raster work (`gl.readPixels` of one pixel; `getImageData` of one pixel for
  Canvas2D), back to back without vsync pacing, up to 60 frames or 6 s, at least 3. Implied fps is 1000
  divided by the median per-frame cost. It includes stalls a real pipeline would overlap, so it is the
  conservative figure, and it does not include compositing to a screen. It is what shows headroom
  above 60 fps. Pan is the criterion; zoom (a 2.5x zoom in and out) is reported as a check.
- Brush: a rectangle dragged with real pointer events (Playwright mouse: down, three moves, up) over a
  transparent overlay. Three sizes, about 1 %, 9 % and 49 % of the viewport area, three drags per size
  per run. Selection is computed on the CPU from the typed arrays (scan into a mask and an index
  array), the highlight is drawn in the next animation frame and forced to complete, and the move
  events do the same live. Latency is from the start of the pointerup handler to that completion, so
  it includes the wait for the next animation frame (up to 16.7 ms at 60 Hz) and any live-preview frame
  still in flight. The latency from `event.timeStamp`, which also includes main-thread queueing, was
  recorded too and is within 1 ms of it in every configuration but one (deck.gl cells under software
  rendering: 11 ms more, out of 1,822). deck.gl re-renders
  by itself on the frame after `setProps({layers})`, so its brush waits for that frame rather than forcing
  a second one.
- Initial render: `load` is navigation start to DOMContentLoaded end (bundle download from localhost,
  parse, evaluate); `first` is typed arrays ready to first frame completed (renderer creation, any format
  conversion, upload, first draw, forced completion, one rAF). "First usable" is their sum. Data
  generation (22 to 210 ms) and any transfer from a backend are excluded. deck.gl's `first` has a 16.7 ms
  polling granularity.

What this does not measure: real input hardware, compositing and presentation to a display, device
pixel ratio above 1, any engine other than Chromium 145, long sessions, memory, hover and picking by
proximity, lasso brushes, text and axes, and round point markers (the custom WebGL and Canvas2D
points are 4 px squares; deck.gl draws 4 px circles). Both WebGL contexts (custom and deck.gl) use
`antialias: false` and `preserveDrawingBuffer: true` (deck.gl's default is `true`).
The colormap is a 9-stop viridis approximation, so colour fidelity against the library's figures was
not tested.

Results (GPU: software rendering), the required numbers. `A` and `B` are the two pan measures, `cost` is
the median frame cost of measure B, brush is the median latency in ms for the small, medium and large
rectangle, `first usable` is in ms. Raw numbers: `spikes/s2-render/results/swiftshader.json`.
"10^5 criteria" applies the decision rule; the 10^6 rows are not part of it.

| Candidate | View | n | Pan fps A | Pan fps B | cost ms | Zoom fps B | Brush ms (S / M / L) | First usable ms | 10^5 criteria |
|-----------|------|---|-----------|-----------|---------|------------|----------------------|-----------------|---------------|
| deck.gl | points 10^5 | 5 | 1.6 | 1.1 | 884 | 1.1 | 1,768 / 1,767 / 1,772 | 2,124 | fail |
| Canvas2D | points 10^5 | 5 | 23.7 | 24.0 | 41.7 | 26.0 | 46 / 52 / 80 | 952 | fail (pan) |
| custom WebGL2 | points 10^5 | 5 | 47.9 | 48.5 | 20.6 | 51.8 | 18 / 27 / 27 | 64 | pass |
| deck.gl | cells 10^4 | 5 | 1.3 | 1.1 | 902 | 1.1 | 1,838 / 1,822 / 1,813 | 2,611 | fail |
| Canvas2D | cells 10^4 | 5 | 3.05 | 3.4 | 294 | 7.8 | 358 / 366 / 556 | 1,151 | fail |
| custom WebGL2 | cells 10^4 | 5 | 52.1 | 51.8 | 19.3 | 53.2 | 18 / 28 / 19 | 77 | pass |
| deck.gl | section 2000x100 | 5 | 60 | 76.9 | 13.0 | 61.7 | 59 / 60 / 61 | 248 | pass |
| Canvas2D | section 2000x100 | 5 | 60 | 40.0 | 25.0 | 42.7 | 14 / 15 / 15 | 28 | pass |
| custom WebGL2 | section 2000x100 | 5 | 60 | 204 | 4.9 | 161 | 15 / 15 / 15 | 51 | pass |
| deck.gl | points 10^6 | 2 | 0.3 | 0.1 | 8,851 | 0.1 | 17,654 / 8,877 / 8,866 | 18,030 | not a criterion |
| Canvas2D | points 10^6 | 5 | 2.8 | 2.8 | 352 | 3.1 | 401 / 482 / 629 | 9,124 | not a criterion |
| custom WebGL2 | points 10^6 | 5 | 7.1 | 6.7 | 149 | 7.8 | 153 / 158 / 156 | 230 | not a criterion |

Reading the table. Only custom WebGL2 passes all three views at 10^5. Canvas2D passes the section and
misses the points pan by a small margin (24 fps against 30) and the cells by a wide one. deck.gl passes
the section only. At 10^6 under software rendering nothing is interactive: custom WebGL2 draws at about
7 fps and brushes in about 155 ms, of which the CPU scan is 7 to 10 ms and the rest is the draw and the
frame wait; Canvas2D is at 3 fps, deck.gl at 0.1 to 0.3 fps with a first frame at 18 s. The two pan
measures agree within a few percent wherever the frame cost is above 17 ms, so the rAF figures were
not overstating here. Where one frame takes a second or more, the brush latency is about two frames:
the release waits behind the live-preview frame still in flight (deck.gl at 10^5: 884 ms of waiting plus
884 ms of drawing). deck.gl on points at 10^5 and on cells used one drag per size after the first drag
took over 1 s, so those brush medians rest on 5 or 6 drags instead of 15; at 10^6 on 2 runs of 1 drag.
The bundles, including the harness and the data generator, are 930 KB (265 KB gzip) for deck.gl, 33 KB
(12.8 KB gzip) for Canvas2D and 39 KB (14.2 KB gzip) for WebGL2; `load` is 64 to 68 ms for deck.gl and 14
to 16 ms for the others. Unexplained: Canvas2D's first frame takes 0.9 s at 10^5 here and 0.1 s in the
GPU run below; not investigated.

Why deck.gl is slow here, a diagnostic and not a candidate (`results/swiftshader-diag-*.json`, n = 2 and
3). The same points drawn by a hand-written instanced-quad WebGL program (the technique deck.gl's
scatterplot uses) cost 1,105 ms per frame at 10^5 under SwiftShader, against deck.gl's 884 ms and the
20.6 ms of `gl.POINTS`; deck.gl's own JavaScript is about 1.6 ms of each frame. So on software
rendering the cost tracks instanced drawing in SwiftShader and not deck.gl's code (a diagnostic: the
SwiftShader internals were not inspected). Likewise the cells: with the outline layer off
(`?deck=nostroke`) deck.gl's `PolygonLayer` runs at 36 fps (A) and 37 fps (B) with a 64 ms brush, which
would pass; the outline is a `PathLayer`, which draws instanced segments. These variants are not part of
the table because the rule was fixed on the layers as shipped.

Supplementary, GPU, not part of the required table and not mixed into it. The same harness with
`--mode gpu`: Chromium with `--use-gl=angle --use-angle=gl-egl`, renderer `ANGLE (AMD, AMD Radeon
Graphics (radeonsi rembrandt ACO), OpenGL ES 3.2 Mesa 26.0.8)`, the machine's integrated GPU, headless,
nothing presented to a display. n = 5 everywhere. Raw numbers: `spikes/s2-render/results/gpu.json`.

| Candidate | View | Pan fps A | Pan fps B | cost ms | Brush ms (S / M / L) | First usable ms |
|-----------|------|-----------|-----------|---------|----------------------|-----------------|
| deck.gl | points 10^5 | 60 | 909 | 1.1 | 51 / 51 / 51 | 118 |
| Canvas2D | points 10^5 | 24.9 | 24.8 | 40.4 | 47 / 50 / 81 | 120 |
| custom WebGL2 | points 10^5 | 60 | 3,333 | 0.3 | 14 / 15 / 15 | 32 |
| deck.gl | cells 10^4 | 60 | 769 | 1.3 | 55 / 54 / 55 | 263 |
| Canvas2D | cells 10^4 | 3.1 | 3.5 | 282 | 348 / 362 / 548 | 380 |
| custom WebGL2 | cells 10^4 | 60 | 2,500 | 0.4 | 15 / 15 / 15 | 40 |
| deck.gl | section | 60 | 1,111 | 0.9 | 51 / 51 / 51 | 146 |
| Canvas2D | section | 60 | 476 | 2.1 | 15 / 15 / 15 | 21 |
| custom WebGL2 | section | 60 | 3,333 | 0.3 | 15 / 15 / 15 | 27 |
| deck.gl | points 10^6 | 60 | 104 | 9.6 | 52 / 49 / 47 | 205 |
| Canvas2D | points 10^6 | 2.8 | 2.8 | 361 | 392 / 486 / 664 | 613 |
| custom WebGL2 | points 10^6 | 60 | 667 | 1.5 | 14 / 14 / 14 | 72 |

On a GPU, deck.gl and custom WebGL2 both pass every criterion at 10^5 and at 10^6, and Canvas2D does
not pass the points or the cells pan at either size (its frame cost is the same with and without the
GPU, which suggests CPU raster; not confirmed). deck.gl's 51 to 55 ms brush at 10^5 is about 30 ms of
waiting (the animation-frame alignment and the live-preview frame still in flight) plus 20 ms to apply
the selection, which includes the extra frame deck.gl schedules after `setProps`; the 14 to 15 ms of the
custom renderer is about 12 ms of waiting plus a draw of 2 ms. One integrated GPU on one machine is
one data point, not a survey.

Brush by CPU scan against GPU picking (deck.gl `pickObjects` on the same rectangles, 2 or 3 per size).
CPU scan plus index extraction, median, small / medium / large rectangle: 1.0 / 1.2 / 1.7 ms at 10^5 and
6.8 / 8.2 / 9.6 ms at 10^6 under software rendering (0.6 / 1.0 / 1.5 and 5.2 / 6.2 / 6.9 ms on the GPU).
GPU picking: 534 / 696 / 975 ms at 10^5 and 5,107 / 6,299 / 8,384 ms at 10^6 under software rendering,
and 7.8 / 44.7 / 133 ms and 25 / 69 / 135 ms on the GPU. It is also lossy on dense data, because the
picking pass records one object per pixel: at 10^6 the small rectangle holds 56,351 to 56,498 points by
CPU scan (and 120 x 80 = 9,600 pixels) and picking returned 9,146 objects (software) or 9,289 (GPU);
the large rectangle holds 837,495 to 843,068 and picking returned 133,778 or 136,113. At 10^5 it
returned within about 5 % of the scan. An exact rectangle brush on dense data cannot be done by
picking.

Float32 coordinates. At a northing of 6.2 x 10^6 m a float32 step is 0.5 m (the value lies between
2^22 and 2^23), and at an easting of 6.1 x 10^5 m it is 0.0625 m; relative to a survey origin and a 30 km
extent it is about 2 mm. Arithmetic, not measured. The harness stores relative float32 and the
renderers never see the origin.

Not evaluated: Windows, macOS, Safari and WebKit engines (including the WebKitGTK and WKWebView shells
ADR-0004 proposes, which that ADR already says must be benchmarked), device pixel ratio above 1, a
software renderer other than SwiftShader (for example llvmpipe), a Web Worker brush, hover by
proximity, lasso, a basemap, data transfer from the backend, and any GPU other than the one above.

Exact commands to re-run, on a GPU machine or any other:

```bash
cd spikes/s2-render && npm ci && node build.mjs
node run.mjs --mode swiftshader --reps 5 --out results/swiftshader.json   # required numbers, about 50 minutes
node run.mjs --mode gpu --reps 5 --out results/gpu.json                   # GPU, add --angle d3d11 or metal off Linux
node run.mjs --mode swiftshader --candidates webgl,canvas2d --sizes 100000 --reps 5 --out /tmp/quick.json  # about 10 minutes
```

## Decision

Accepted: Tier-2 views in `src/web/src/viz/` are drawn by a small custom WebGL2 layer (points,
convex cells, image/section), with the selection (brush) computed on the CPU from typed arrays. deck.gl
is not adopted for Tier 2 now, and Canvas2D is kept only as the fallback renderer and for overlays.

Why, by the rule fixed before measuring: custom WebGL2 is the only candidate that passed every view
at 10^5 under software rendering (pan 48 to 52 fps by both measures for points and cells and 60 or
more for the section, where the criterion is 30; brush 28 ms at worst against 100), at the lowest
first-paint cost (64 ms for points against deck.gl's 2.1 s, which is already over the 2 s budget), and it
is the fastest at 10^6 (about 7 fps against 3 for Canvas2D and 0.3 for deck.gl). Judging on software
rendering is a practical choice as well as a procedural one: the end-to-end and performance tests that
qa will run in headless Chromium on CI machines without a GPU, and any user on a remote desktop or a
VM, are in exactly this situation, and there deck.gl's points and cells ran at about one frame per
second. The GPU run does not change the pick by the rule, but it shows the choice has a price: deck.gl
would also have met the budgets on a GPU (brush about 51 ms against 14 ms, bundle 930 KB against 39
KB). What custom WebGL2 costs is code we own: shaders, buffers, context loss, device pixel ratio and,
later, hover and text, none of which this spike built.

Not chosen, and why. deck.gl: fails points and cells at 10^5 under software rendering, and the
diagnostic suggests the reason is the software renderer's cost for instanced draws and not deck.gl, so
this is a decision about where tests and software-rendered users run, not a verdict on the library. Canvas2D:
passes only the section; 24 fps at 10^5 points and 3 fps for 10^4 cells, on a GPU as well.

## Consequences

- Selection store interface (a proposal: ux-architect specifies the store in `interaction.md`,
  viz-dev implements it; this ADR only fixes what the renderers need).
  - `soundings` is held as a sorted `Uint32Array` of indices into the dataset's sounding axis, with a
    `version` counter, and a `Uint8Array` mask derived lazily and cached per version. Never a `Set`,
    an array of objects, or React state: React reads the version and the count; renderers read the arrays.
  - Renderers subscribe to the store imperatively and get `setSelection(mask, version)`. The
    draw is scheduled once per animation frame by one shared scheduler, which coalesces the brush's live
    updates. The custom WebGL points renderer uploads the mask (1 byte per point, 1 MB at 10^6) with
    `bufferSubData`; Canvas2D redraws the selected indices on top.
  - The brush is computed on the main thread by a CPU scan over the same typed arrays the view already
    holds (`x`, `y` as origin-relative float32): 1 to 2 ms at 10^5 and 5 to 10 ms at 10^6 here, less than a
    frame. GPU picking is not used for brushing: it is 500 to 900 times slower under software
    rendering and returns one object per pixel. The brush's durable result is the region geometry in
    world coordinates (a rectangle or polygon) plus the derived indices, so other views can re-derive.
    Lasso or polygon tests and sets above about 10^6 should move to a Worker with transferable arrays; not
    measured, so not a commitment.
  - A renderer keeps no selection of its own (rule 6): its mask mirrors the store and is replaced on
    every version change. The rubber-band rectangle while dragging is transient interaction state, not
    selection.
  - `focus` is one index, drawn as an overlay or uniform and not part of the mask. `line` maps to a
    per-sounding line id and the same mask path. Identity is the integer index into the DATA/POST
    sounding axis, so no per-view translation of ids exists: the section turns a `soundings` selection into
    column intervals, and its own brush (the interval it selects, measured here at 14 to 15 ms) writes
    sounding indices back.
  - Decimated or level-of-detail data from the backend must carry each point's original sounding
    index, so selection stays in the full index space whatever is on screen.
- Proposed layout for `src/web/src/viz/` (viz-dev to confirm, it owns the directory):

  ```
  core/        renderer interface, origin-relative view transform, colormap LUT upload, shared
               rAF scheduler, capability probe (WebGL2 present, software renderer, point budget)
  gl/          WebGL2 renderers: points, cells, image; shaders; context-loss handling
  canvas2d/    the same interface, used when WebGL2 is missing, with decimation; overlays and axes
  selection/   typed-array adapter between the selection store and the renderers (brush scan, mask)
  views/       Map, Section, Sounding, QC views composing renderers, overlays and interaction
  ```

  The renderer interface is the one the spike harness used, as a starting point: `create(data)`,
  `setView({cx, cy, sx, sy})` (world centre and pixels per world unit, world y up),
  `setSelection(mask | null, version)`, `draw()`, and, for tests only, `sync()` and `readFrame()`.
  Everything above the interface is renderer-independent, so a deck.gl-backed renderer can be added
  behind it without touching views or the store.
- Rule 7: the spike hard-codes the selection, flag and background colours. Product renderers take them
  from the generated design-token variables and pass them as uniforms (the custom WebGL points
  renderer already does), so a theme change does not rebuild buffers.
- Data contract for core-dev and web-dev. Coordinates reach the browser as float32 relative to an
  origin that travels as float64 metadata (preferably subtracted by the backend), values as float32 or
  uint8 plus the colormap and clim, the colormap as a 256-entry table generated from the same
  source as the library's figure, which the golden tests then compare (rule 2). The spike's viridis was
  approximate and proves nothing about that.
- Fallbacks. (1) Above the point budget, or when the capability probe reports a software renderer
  (`WEBGL_debug_renderer_info` naming SwiftShader or llvmpipe), draw a decimated set: on software
  rendering custom WebGL2 costs 20.6 ms per frame at 10^5 and 149 ms at 10^6, so a software budget for
  30 fps or better is of the order of 10^5 points per frame, and server-side decimation by viewport (PLAN section 4.5)
  supplies the rest. (2) If WebGL2 is unavailable or the context is lost and cannot be restored, use the
  Canvas2D renderer behind the same interface with a lower budget: it ran at 24 fps for 10^5, 2.8 fps
  for 10^6, so by linear extrapolation (not measured) about 8 x 10^4 points holds 30 fps. (3) Sections and
  any image-like view can use Canvas2D `drawImage` anywhere: 40 fps (measure B) under software rendering
  and 476 fps on the GPU.
- qa: CI performance tests run in headless Chromium with software rendering, as here, with thresholds
  taken from the required table plus a margin and valid for this class of machine only (SwiftShader
  speed scales with the core count). Thresholds taken from a GPU run would fail on a CI runner, and the
  software numbers would hide regressions on a GPU machine, so keep the two apart. The harness is a
  starting point (`spikes/s2-render/run.mjs` and `src/measure.js`: scripted pan and zoom, real-event
  brush, forced completion). A slow renderer at 10^6 makes a full run long (the deck.gl runs took 7 and
  13 minutes each), so keep a quick profile at 10^5.
- Open items for viz-dev before the first view ships: round markers (a fragment `discard` per point on
  `gl.POINTS`, or instanced quads, whose software cost is the 1.1 s measured above), hover by proximity
  over a grid index, device pixel ratio 2, the maximum `gl_PointSize` on the hardware in use, antialiased
  edges, a measurement of `preserveDrawingBuffer: false` (this spike kept it `true` for parity with
  deck.gl), and a benchmark inside the real shell (ADR-0004: WebKitGTK, WKWebView, WebView2), because
  the numbers here are Chromium only.
- Re-open this ADR if: a GPU-less test run shows custom WebGL2 under 30 fps at 10^5 on the CI
  runner; viz-dev's maintenance cost of the custom layer turns out higher than a deck.gl dependency
  would be (the GPU numbers show deck.gl as a workable alternative then, but CI performance tests would
  need a GPU runner or looser thresholds, and the PathLayer outlines and instanced circles would need
  to be avoided under software rendering); a basemap, tiled raster or 3-D need arises, for which deck.gl
  is the likely tool; or the desktop shell's engine fails the budgets.
- The spike stays under `spikes/s2-render/` as evidence and can be deleted once nobody needs to
  re-run it; `node_modules/`, `dist/` and `data/` are git-ignored, and `results/` (about 80 KB of JSON)
  is committed.

## Status

Accepted, 2026-10-19. The chosen candidate, custom WebGL2, met every 10^5 criterion in the required
software-rendering run (points, cells, section), and nothing larger was claimed. That is Chromium 145
on one machine under SwiftShader, so it is a lower bound for a GPU and says nothing about Safari-family
engines. It is reopened by the triggers listed under Consequences.
