# Spike S2: interactive rendering at scale (throwaway)

Evidence for `docs/decisions/ADR-0005-rendering-stack.md`. Not product code; exempt from the `integrate`
import boundary check and from TDD. Delete or ignore once the ADR is accepted.

Question: which stack renders the Tier-2 views (map points, Voronoi/polygon cells, sections) in
`src/web/src/viz/` within the AGENT.md section 6 budgets?

Candidates (all drawn on a 1200 x 800 canvas, device pixel ratio 1):

| Id | Points | Polygon cells | Section image |
|----|--------|---------------|---------------|
| `deck` | `ScatterplotLayer` (binary attributes) | `PolygonLayer` (accessor data) | `BitmapLayer` |
| `canvas2d` | `fillRect`, colour-bucketed | one path fill per colour bucket, one stroke | `drawImage`, smoothing off |
| `webgl` | WebGL2 `gl.POINTS` | WebGL2 triangles + `gl.LINES` | WebGL2 texture + LUT texture |

## Decision rule (written before any measurement was run)

1. A candidate passes a view at 10^5 if, under software rendering, the median brush latency is below
   100 ms for every rectangle size, and pan is at least 30 fps by both frame-rate measures below.
2. Among the candidates that pass all views, prefer one renderer for all three views (one view-state
   model, one selection interface), then the least custom rendering code, then better behaviour at 10^6.
3. If no single candidate passes all views, choose per view and say so. A candidate that was not
   measured is "not evaluated", never assumed. The ADR is Accepted only if the chosen candidate's
   10^5 criteria were all measured passing.

## What is measured, and how

Everything runs inside headless Chromium driven by Playwright. Data is generated at run time from a
seed (`src/common.js`), never stored. Per configuration: 1 discarded warm-up run, then 5 measured
runs, each in a fresh page (new GL context, cold shaders, warm browser process). Reported value is the
median over the 5 runs. A configuration whose first run has a median frame cost above 1 s is not repeated
five times: that run is kept (no discard) and one more is made, so n = 2 (marked in the results).

- Initial render: `load_ms` (navigation start to DOMContentLoaded end: bundle download, parse, eval)
  and `first_ms` (typed arrays ready to first frame completed: renderer creation, any format
  conversion, upload, first draw, forced completion, one `requestAnimationFrame`). Data generation
  and data transfer from a backend are excluded.
- Pan/zoom, measure A (paced): a scripted view change per `requestAnimationFrame`, draw in the callback,
  no forced completion. fps = frames / elapsed using the rAF timestamps. Headless rAF can overstate
  throughput if the GPU process falls behind without back-pressure on the main thread, so this is
  not trusted alone.
- Pan/zoom, measure B (cost): scripted view change, draw, then a forced completion of the GPU or raster
  work (`gl.readPixels` of one pixel, or `getImageData` of one pixel for Canvas2D), back to back with
  no vsync pacing. Implied fps = 1000 / median per-frame cost. This includes stalls a real pipeline
  would overlap, so it is the conservative one. It does not include compositing to a screen.
- Brush: a rectangle dragged with real pointer events (Playwright mouse) over a transparent overlay;
  selection is computed on the CPU from the typed arrays (`src/common.js`), the highlight is drawn in
  the next animation frame and forced to complete. Latency = pointerup handler start to completion
  (also recorded: from `event.timeStamp`, which includes main-thread queueing). Three rectangle sizes
  (about 1 %, 9 % and 49 % of the viewport area).
- GPU: software rendering. The browser is launched with SwiftShader forced and the WebGL renderer
  string is recorded in every result. Numbers are lower bounds for a machine with a GPU, and depend on
  the number of CPU cores because SwiftShader is multi-threaded.

## Run

```bash
cd spikes/s2-render
npm ci                       # pinned versions; installs only into this directory
node build.mjs               # bundles each candidate into dist/ (git-ignored), writes results/bundle_sizes.json
# The required numbers: software rendering (SwiftShader forced). About 50 minutes, nearly all of it
# deck.gl and Canvas2D at 10^6 points, where one frame takes 0.3 to 9 s. Use --sizes 100000 to skip 10^6.
node run.mjs --mode swiftshader --reps 5 --out results/swiftshader.json
# Optional, on a machine with a GPU (labelled GPU in the ADR, never mixed into the required table).
# --angle selects the ANGLE backend: gl-egl (Linux default here), d3d11 (Windows), metal (macOS).
node run.mjs --mode gpu --reps 5 --out results/gpu.json
# Smoke test (one candidate, one view, one size, 2 runs)
node run.mjs --mode swiftshader --candidates webgl --views points --sizes 100000 --reps 2 --out /tmp/smoke.json
```

Diagnostic switches (read from the page URL, set with `--query`): `?gl=instanced` draws the custom WebGL points
as instanced quads (the technique deck.gl uses) instead of `gl.POINTS`; `?deck=nostroke` draws the deck.gl
`PolygonLayer` without the outline `PathLayer`; `?deck=nopick|noaa|noblend` switch off picking, circle
anti-aliasing and blending in the `ScatterplotLayer`.

```bash
node run.mjs --mode swiftshader --candidates webgl --views points --sizes 100000 --reps 3 --query "?gl=instanced" --out results/swiftshader-diag-webgl-instanced.json
node run.mjs --mode swiftshader --candidates deck --views polygons --reps 3 --query "?deck=nostroke" --out results/swiftshader-diag-deck-nostroke.json
```

Canvas2D readback variants (added in review round 1). The default Canvas2D candidate uses `getImageData`
of one pixel as its completion probe, and the harness also reads a whole frame back before the measured
passes; Chrome moves a canvas that is read back repeatedly to CPU backing, so the default numbers are
probably for a CPU-backed canvas. `?c2d=wrf` creates the context with `willReadFrequently: true`
(explicitly CPU-backed, same probe). `?c2d=bitmap` uses no `getImageData` anywhere in a timed path (the
probe is an awaited `createImageBitmap(canvas, 0, 0, 1, 1)` and the full-frame checks move to the end of
the run). `build.mjs` no longer overwrites `results/bundle_sizes.json` (it writes `dist/bundle_sizes.json`;
`--record` writes the results file).

```bash
node run.mjs --mode swiftshader --candidates canvas2d --views points,polygons --sizes 100000 --reps 3 --query "?c2d=bitmap" --out results/swiftshader-diag-canvas2d-bitmap.json
node run.mjs --mode swiftshader --candidates canvas2d --views points,polygons --sizes 100000 --reps 3 --query "?c2d=wrf" --out results/swiftshader-diag-canvas2d-wrf.json
node run.mjs --mode gpu --candidates canvas2d --views points,polygons --sizes 100000,1000000 --reps 5 --query "?c2d=bitmap" --out results/gpu-diag-canvas2d-bitmap.json
# a CI-class core count: 4 logical CPUs (2 physical cores with SMT) instead of 16
taskset -c 0-3 node run.mjs --mode swiftshader --candidates webgl,deck --sizes 100000 --reps 5 --note "taskset -c 0-3" --out results/swiftshader-4core.json
```

`results/*.json` hold the aggregated numbers (median, min, max over the measured runs) and the per-run
summaries of the runs that the ADR quotes; the per-frame samples were not kept. Chromium is the Playwright
build already cached in `~/.cache/ms-playwright` (`chromium-1208`, Chromium 145.0.7632.6, launched with
`channel: "chromium"`, headless, the full `chrome-linux64/chrome` binary and not the headless shell), which matches `playwright@1.58.2` exactly. Nothing is downloaded
and no system package is installed; on a machine without that cache run `npx playwright install chromium`
inside this directory (no `--with-deps`, no sudo).

Not part of the spike: nothing here is imported by `src/`, and the screenshots used to check that each
candidate draws the same picture are not kept.
