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
MIT, ISC or BSD-2-Clause for most of them, and the lockfile also contains Apache-2.0 (`apache-arrow`,
`flatbuffers`; `playwright` is Apache-2.0 and a spike tool only), BSD-3-Clause (`@webgpu/types`),
Unlicense (`robust-predicates`) and 0BSD (`tslib`); none of them is copyleft. None of it is bundled
into anything distributed.

GPU: software rendering. The required numbers below were taken with SwiftShader forced
(`--use-gl=angle --use-angle=swiftshader --enable-unsafe-swiftshader`), and every result records the
renderer string, which reads `ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) ...))`.
They are lower bounds for a machine with a GPU. They also depend on the CPU, because SwiftShader uses
all the cores (16 here); the same run restricted to 4 logical CPUs is recorded below. The load average
was 5.8 (1 minute) at the start of the required run, so something else was already running, and 11.7 at
the end; how much of the rise is the benchmark's own threads was not established. A `top` taken right
after it showed the CPU 98 % idle and no other busy process, but what else ran during the run was not
logged.

Decision rule, fixed before measuring (`spikes/s2-render/README.md`): a candidate passes a view at 10^5
if, under software rendering, the median brush latency is below 100 ms for every rectangle size and
pan is at least 30 fps by both frame-rate measures. Among the candidates that pass every view prefer
one renderer for all three views (one view-state model, one selection interface), then the least custom
rendering code, then better behaviour at 10^6. A candidate that was not measured is "not evaluated".
Meeting the criteria is necessary for accepting the ADR, not sufficient: see Status. (This sentence
was added after the review, not before measuring; the rule itself was fixed before.)

How it was measured. Each configuration ran 1 discarded warm-up run and then 5 measured runs, every
run in a fresh page of a browser that was already running (new GL context, cold shaders, warm
process); reported values are medians over the measured runs. Exception: a configuration whose
first run had a median frame cost above 1 s keeps that run and adds one, so n = 2 (deck.gl at 10^6, and
deck.gl points and cells in the 4-CPU run).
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
  recorded too. It is within 1 ms of it in most configurations; the exceptions are all deck.gl under
  software rendering, where the `event.timeStamp` figure is higher by 3.0 ms (points 10^5, medium), 7.15 and
  1.15 ms (points 10^6, small and large), and 1.2 and 10.7 ms (cells, small and medium), out of
  latencies of 1,000 ms and more (source: `results/swiftshader.json`; the 10.7 ms is the largest). deck.gl re-renders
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
misses the points pan by 6 fps (24 against 30; the Canvas2D subsection below shows that this number
depends on how the canvas is backed and that no backing reaches 30) and the cells by a wide one. deck.gl passes
the section only. At 10^6 under software rendering nothing is interactive: custom WebGL2 draws at about
7 fps and brushes in about 155 ms, of which the CPU scan is 7 to 10 ms and the rest is the draw and the
frame wait; Canvas2D is at 3 fps, deck.gl at 0.1 to 0.3 fps with a first frame at 18 s. The two pan
measures agree within a few percent wherever the frame cost is above 17 ms, so the rAF figures were
not overstating here. Where one frame takes a second or more, the brush latency is about two frames:
the release waits behind the live-preview frame still in flight (deck.gl at 10^5: 884 ms of waiting plus
884 ms of drawing). deck.gl on points at 10^5 and on cells used one drag per size after the first drag
took over 1 s, so those brush medians rest on 5 or 6 drags instead of 15; at 10^6 on 2 runs of 1 drag.
Frame counts behind the slow medians (`aggregate.frames` in `results/swiftshader.json`, points): deck.gl
at 10^5 had 7 to 8 frames in pan measure A and 4 to 5 in measure B, and at 10^6 4 and 3, so those medians
rest on few frames. The Canvas2D first-usable figures for cells (1,151 ms) and
for 10^6 points (9,124 ms) are probably also affected by the harness readbacks, as the points figure is
shown to be below; only the points case was re-measured.
The bundles, including the harness and the data generator, are 930 KB (265 KB gzip) for deck.gl, 33 KB
(12.8 KB gzip) for Canvas2D and 39 KB (14.2 KB gzip) for WebGL2; `load` is 64 to 68 ms for deck.gl and 14
to 16 ms for the others. The Canvas2D rows are affected by the harness, which the next subsection tests.

Canvas2D and the harness (a review finding, then re-measured). The harness times Canvas2D with
`getImageData` of one pixel, read a whole frame back before the measured passes, and probed the 15
warm-up frames. Chrome moves a canvas that is read back repeatedly from GPU-accelerated to CPU-backed
(the console warning "Multiple readback operations using getImageData are faster with the
willReadFrequently attribute" is that heuristic), and the page cannot observe the backing, so the default
Canvas2D rows are probably for a CPU-backed canvas, which an application that never reads pixels back
would not get. Two variants test it at 10^5 points and 10^4 cells (n = 3 after one discarded warm-up
each, or n = 5 on the GPU; `results/swiftshader-diag-canvas2d-*.json`,
`results/gpu-diag-canvas2d-bitmap.json`). The rows labelled software below are GPU: software rendering
(SwiftShader forced); the rows labelled GPU are the integrated GPU. `wrf` creates the context with `willReadFrequently: true`, an
explicitly CPU-backed canvas, with the same probe; `bitmap` has no `getImageData` in any timed path (the
probe is an awaited `createImageBitmap(canvas, 0, 0, 1, 1)` and the full-frame readbacks move to the end
of the run), so Chrome keeps the canvas accelerated. The backing in the `bitmap` rows is inferred from
the numbers.

| Canvas2D variant | Rendering | Points 10^5 pan fps A / B | Cells 10^4 pan fps A / B | First usable ms (points) |
|------------------|-----------|---------------------------|--------------------------|--------------------------|
| default (the rows above and in the GPU table) | software | 23.7 / 24.0 | 3.05 / 3.4 | 952 |
| `wrf`, explicit CPU backing | software | 22.9 / 23.0 | 3.2 / 3.6 | 73 |
| `bitmap`, no readback in timed paths | software | 1.1 / 1.1 | 1.4 / 1.6 | 56 |
| default | GPU | 24.9 / 24.8 | 3.1 / 3.5 | 120 |
| `bitmap`, no readback in timed paths | GPU | 17.1 / 17.2 | 3.7 / 4.1 | 53 |

The verdict does not change: at 10^5 points Canvas2D is below 30 fps in every variant (best committed
number 24.9 fps). One further figure is not backed by a committed file: the Task 10 fix report records a GPU
`wrf` run (n = 5) at 26.2 / 26.8 fps; the run file was not kept and the figure was not reproduced, so it is
not used in any range here (it would also be below 30),
and the cells are at 1.4 to 4.1 fps, so both rows stay "fail". What the variants change is what the
24 fps means. It is a CPU-backed figure; without readbacks the canvas stays accelerated, and then
software rendering costs 1.1 fps at 10^5 points and the integrated GPU 17 fps, which is slower than the
CPU-backed canvas. The default 0.9 s first frame and the 952 ms "first usable" are harness artefacts (56
to 73 ms in both variants). Brush latencies follow the same pattern (small / medium / large, ms):
`wrf` 47 / 59 / 80 like the default's 46 / 52 / 80, `bitmap` 910 / 1,020 / 1,738 under software
rendering and 57 / 79 / 132 on the GPU. Not re-measured: Canvas2D at 10^6 under software rendering
without readbacks (the 2.8 fps row is the default harness; on the GPU without readbacks 10^6 runs at
2.0 fps, n = 5), and Canvas2D on the section, which passes in the default harness.

Four logical CPUs, GPU: software rendering. A CI runner has fewer cores than this machine. The same
harness was run under `taskset -c 0-3` (4 logical CPUs, which are 2 physical cores as SMT pairs;
`os.availableParallelism()` 4), 10^5 only, for custom WebGL2 and deck.gl; Canvas2D was not run
(not evaluated at 4 CPUs). n = 5, except deck.gl on points and cells with n = 2 (frame cost above 1 s,
warm-up kept; their four passes (pan A, zoom A, pan B, zoom B) covered 6, 3, 3 and 4 frames for points
and 5, 3, 3 and 3 for cells).
Raw numbers: `spikes/s2-render/results/swiftshader-4core.json`.

| Candidate | View | n | Pan fps A | Pan fps B | cost ms | Brush ms (S / M / L) | First usable ms | 10^5 criteria |
|-----------|------|---|-----------|-----------|---------|----------------------|-----------------|---------------|
| custom WebGL2 | points 10^5 | 5 | 29.1 | 29.5 | 33.9 | 38 / 41 / 40 | 78 | fail (pan, 29.5 against 30) |
| custom WebGL2 | cells 10^4 | 5 | 22.4 | 22.3 | 44.9 | 46 / 45 / 44 | 126 | fail (pan) |
| custom WebGL2 | section 2000x100 | 5 | 59.5 | 61.0 | 16.4 | 18 / 18 / 20 | 81 | pass |
| deck.gl | points 10^5 | 2 | 0.99 | 0.59 | 1,684 | 3,389 / 2,539 / 3,375 | 3,866 | fail |
| deck.gl | cells 10^4 | 2 | 0.78 | 0.39 | 2,579 | 5,174 / 5,175 / 5,180 | 6,352 | fail |
| deck.gl | section 2000x100 | 5 | 26.6 | 27.1 | 36.9 | 93 / 96 / 104 | 460 | fail (pan, large brush) |

With a quarter of the logical CPUs the frame cost of custom WebGL2 rises from 20.6 to 33.9 ms for points
and from 19.3 to 44.9 ms for cells, and it misses the 30 fps pan bar for both (points by 0.5 fps), so on
a runner of this size no candidate passes every 10^5 criterion. The cells runs were bimodal (measure B
30.5, 30.3, 22.1, 22.2, 22.3 fps over the five runs; a drop partway through the sequence, cause not
logged), so the median 22.3 understates the best case. deck.gl is 43 to 57 times slower than custom
WebGL2 on points and cells at both core counts (884 against 20.6 and 902 against 19.3 ms on 16 threads;
1,684 against 33.9 and 2,579 against 44.9 ms on 4 logical CPUs).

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
not pass the points or the cells pan at either size, in the default harness or without readbacks (see
the Canvas2D subsection). deck.gl's 51 to 55 ms brush at 10^5 is about 30 ms of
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
software renderer other than SwiftShader (for example llvmpipe, which is what WebKitGTK uses without a
GPU), a real CI runner, a VM or a remote desktop, Canvas2D at 4 CPUs, a renderer built on luma.gl, a Web
Worker brush, hover by proximity, lasso, a basemap, data transfer from the backend, and any GPU other
than the one above.

Exact commands to re-run, on a GPU machine or any other:

```bash
cd spikes/s2-render && npm ci && node build.mjs
node run.mjs --mode swiftshader --reps 5 --out /tmp/rerun-swiftshader.json   # required numbers, about 50 minutes
node run.mjs --mode gpu --reps 5 --out /tmp/rerun-gpu.json                   # GPU, add --angle d3d11 or metal off Linux
node run.mjs --mode swiftshader --candidates webgl,canvas2d --sizes 100000 --reps 5 --out /tmp/quick.json  # about 10 minutes
taskset -c 0-3 node run.mjs --mode swiftshader --candidates webgl,deck --sizes 100000 --reps 5 --note "taskset -c 0-3" --out /tmp/rerun-4core.json  # Linux, about 20 minutes
# Canvas2D variants (GPU: software rendering for the first two, GPU for the third); n = 3 / 3 / 5
node run.mjs --mode swiftshader --candidates canvas2d --views points,polygons --sizes 100000 --reps 3 --query "?c2d=wrf" --out /tmp/rerun-wrf.json
node run.mjs --mode swiftshader --candidates canvas2d --views points,polygons --sizes 100000 --reps 3 --query "?c2d=bitmap" --out /tmp/rerun-bitmap.json
node run.mjs --mode gpu --candidates canvas2d --views points,polygons --sizes 100000,1000000 --reps 5 --query "?c2d=bitmap" --out /tmp/rerun-gpu-bitmap.json
```

The commands above write to `/tmp` on purpose: the committed evidence files in `spikes/s2-render/results/`
(`swiftshader.json`, `gpu.json`, `swiftshader-4core.json`, the `*-diag-*.json` files) must not be
overwritten by a re-run. `node build.mjs` writes `dist/bundle_sizes.json` unless `--record` is given.

## Decision

Proposed (Status says what settles it): Tier-2 views in `src/web/src/viz/` are drawn by a small custom
WebGL2 layer (points, convex cells, image/section), with the selection (brush) computed on the CPU from
typed arrays. deck.gl is not adopted for Tier 2 now, and Canvas2D is kept only as the fallback renderer
and for overlays.

Why, by the rule fixed before measuring: custom WebGL2 is the only candidate that passed every view at
10^5 in the required run (headless Chromium 145, SwiftShader, 16 threads): pan 48 to 52 fps by both
measures for points and cells and 60 or more for the section, where the criterion is 30; brush 28 ms at
worst against 100; first usable paint 64 ms for points against deck.gl's 2.1 s, which is already over the
2 s budget (custom WebGL2 has the lowest first usable time on points and cells only; on the section
Canvas2D is faster, 28 ms against 51 ms); and it is the fastest at 10^6 (about 7 fps against 3 for Canvas2D and 0.3 for deck.gl). That
pick is scoped to that configuration. The 4-CPU run weakens the practical argument: custom WebGL2 itself
falls to 29.5 fps for points and 22 fps for cells there, so a CI budget of 30 fps at 10^5 on a runner of
that size is not met by any candidate, and has to be set for the runner (a point budget, decimation, or
a lower bar). What the 4-CPU run does support is narrower: under SwiftShader, deck.gl is 43 to 57 times
slower than custom WebGL2 on points and cells at both core counts (on the section it is only 2.2 to 2.7
times slower and passes on 16 threads) (deck.gl points: 1.1 fps on 16 threads, 0.6 fps on 4
logical CPUs, measure B), so deck.gl-based performance tests on a GPU-less runner would be impractical. That is measured for headless Chromium with
SwiftShader only. That tests on CI machines without a GPU, or users on a VM or remote desktop, run
SwiftShader is a hypothesis: llvmpipe (the Mesa software path WebKitGTK would use), a real runner, a VM
and a remote desktop were not evaluated.

The GPU run does not change the pick by the rule, but it shows the choice has a price: deck.gl would also
have met the budgets on a GPU (brush about 51 ms against 14 ms, bundle 930 KB against 39 KB). What custom
WebGL2 costs is code we own: shaders, buffers, context loss, device pixel ratio and, later, hover and
text, none of which this spike built. What was measured is also a reduced renderer: aliased 4 px squares
(no round markers), 1 px `GL_LINES` outlines, device pixel ratio 1, and `preserveDrawingBuffer: true`. The
one measurement of round markers by instanced quads was 1,105 ms per frame at 10^5 under software
rendering; round markers by `gl.POINTS` with a fragment `discard` were not evaluated. The product
renderer may be slower than the numbers above.

Two mitigations are part of the proposal. (1) Build the thin layer on luma.gl (MIT, already a deck.gl
dependency: `@luma.gl/core`, `engine` and `webgl` 9.4.2 are in the lockfile) instead of raw WebGL calls,
to shrink the amount of hand-written GL; its cost against raw WebGL was not evaluated. (2) Keep a
deck.gl-backed renderer behind the same renderer interface (see Consequences) for GPU environments, chosen
by the capability probe or a setting.

Not preferred, and why. deck.gl: fails points and cells at 10^5 under software rendering, and the
diagnostic suggests the reason is the software renderer's cost for instanced draws and not deck.gl, so
this is about where tests and software-rendered users run, not a verdict on the library. Canvas2D:
passes only the section; at 10^5 points it is below 30 fps in every backing tried (17 to 25 fps
CPU-backed or GPU-accelerated, committed numbers only; 1.1 fps accelerated through SwiftShader; a GPU `wrf`
run reported at 26.2 / 26.8 fps in the Task 10 fix report, run file not kept, not reproduced, is also below 30) and at 1.4 to 4.1 fps for
10^4 cells.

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
- Ownership. AGENT.md section 1 lists "a UI only its author can change" as an anti-goal, and a custom
  WebGL layer is that kind of code: GLSL, buffer management and context loss, owned by viz-dev in a
  TypeScript codebase whose owner works mainly in Python. The spike's WebGL file for the three views is
  about 290 lines including a 50-line diagnostic variant, with no context-loss handling and no device
  pixel ratio support. The mitigations are the two in the Decision (luma.gl, and a deck.gl-backed
  renderer behind the interface) plus keeping the layer small; whether they are enough is the owner's
  call (Status, item 1).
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
  rendering custom WebGL2 costs 20.6 ms per frame at 10^5 and 149 ms at 10^6 on 16 threads, and 33.9 ms
  at 10^5 on 4 logical CPUs, so a software budget for 30 fps is about 10^5 points per frame or somewhat
  fewer depending on the cores; calibrate it at start-up. Server-side decimation by viewport (PLAN
  section 4.5) supplies the rest. (2) If WebGL2 is unavailable or the context is lost and cannot be
  restored, use the Canvas2D renderer behind the same interface with a lower budget. It ran at 23 to 24 fps
  for 10^5 when CPU-backed and 2.8 fps for 10^6, so by linear extrapolation (not measured) about 8 x 10^4
  points holds 30 fps; create its context with `willReadFrequently: true` when a software renderer is
  detected, because the accelerated canvas measured 1.1 fps at 10^5 under SwiftShader against 23 fps
  CPU-backed. (3) Sections and
  any image-like view can use Canvas2D `drawImage` anywhere: 40 fps (measure B) under software rendering
  and 476 fps on the GPU.
- qa: CI performance tests run in headless Chromium with software rendering, as here, with thresholds
  taken from the required table (16 threads) or the 4-CPU table, whichever matches the runner, plus a
  margin, and valid for that class of machine only (SwiftShader speed scales with the core count: custom
  WebGL2 at 10^5 points was 48.5 fps on 16 threads and 29.5 on 4 logical CPUs). Thresholds taken from a GPU run would fail on a CI runner, and the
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
- Re-open this ADR if: the CI performance budget must hold 30 fps at 10^5 on a runner like the 4-CPU
  one measured, where custom WebGL2 reached 29.5 fps for points and 22 fps for cells; viz-dev's maintenance cost of the custom layer turns out higher than a deck.gl dependency
  would be (the GPU numbers show deck.gl as a workable alternative then, but CI performance tests would
  need a GPU runner or looser thresholds, and the PathLayer outlines and instanced circles would need
  to be avoided under software rendering); a basemap, tiled raster or 3-D need arises, for which deck.gl
  is the likely tool; or the desktop shell's engine fails the budgets.
- The spike stays under `spikes/s2-render/` as evidence and can be deleted once nobody needs to
  re-run it (the spike's own README says "Delete or ignore once the ADR is accepted" and still
  describes `build.mjs` as writing `results/bundle_sizes.json`; both are out of date and this ADR
  governs: keep the spike as evidence, and the build writes `dist/bundle_sizes.json` unless `--record`); `node_modules/`, `dist/` and `data/` are git-ignored, and `results/` (small JSON files,
  see the commit) is committed.

## Status

Proposed, 2026-10-19. By the decision rule the candidate is custom WebGL2: it met every 10^5 criterion
in the required run (headless Chromium 145, SwiftShader, 16 threads). The rule is necessary but not
sufficient to accept, and three things settle it:

1. The owner confirms the ownership trade-off of a custom WebGL layer in a TypeScript codebase: it is
   the AGENT.md section 1 anti-goal "a UI only its author can change", set against deck.gl, which
   measured fine on a GPU and 43 to 57 times slower on points and cells under software rendering
(headless Chromium with SwiftShader only).
2. The same harness is run in WebKitGTK and WKWebView, the engines ADR-0004 (itself Proposed) proposes
   for the desktop shell. Not evaluated: this spike ran Chromium 145 only, and nothing was installed to
   run the others.
3. The 4-CPU software run, recorded above, is answered: custom WebGL2 misses the 30 fps pan bar there
   (29.5 fps for points, 22 fps for cells), so the CI budget at 10^5 (a point budget, decimation, or a
   lower bar for CI) is decided before this is accepted.

It reopens on the triggers listed under Consequences.
