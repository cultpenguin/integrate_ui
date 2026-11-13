# Performance budgets (browser side)

AGENT.md section 6 sets the quality bars; these tests measure the browser-side ones with wall-clock budgets. They live
here, not beside the code in `src/web`, because the unit suite runs its files in parallel and a budget measured under
that load flakes. Here vitest runs one file at a time in one worker (`vitest.config.mjs`), and each timing is the
median of several runs after a warm-up (`budget.ts`).

| Test | Budget | Moved from |
|---|---|---|
| `viz/regionSelect.perf.test.ts`: commit a 400-vertex lasso on 155,820 points (polygon mask + combine) | median < 100 ms | `src/web/src/viz/regionSelect.test.ts`, "commits a lasso on 155,820 points within 100 ms" |
| `viz/voronoi3d.perf.test.ts`: topology + full + narrow volume of about 1 M layer cells, with the shared-edge and face-culling checks | median < 5000 ms | `src/web/src/viz/voronoi3d/geometry.test.ts`, "builds the topology and the volume within budget" |

Run from the project root (`--silent=false` prints the measured numbers):

```bash
npm --prefix src/web exec -- vitest run --config tests/perf/vitest.config.mjs --silent=false
```

CI runs them in the web job after the unit and golden suites.

## Real-browser frame budgets (Playwright, `tests/perf/browser`)

The Playwright project `perf` of `tests/e2e/playwright.config.ts` (setup and server as in `tests/e2e/README.md`)
times what the user sees: a real build by the server, the real vtk.js scene in Chromium, the time from a change to
the frame that shows it. Not run by CI, and skipped unless `QA_PERF_GL` names the renderer.

| Test | Budget | Model |
|---|---|---|
| `browser/view3d-uncertainty.perf.spec.ts`: 3D "Transparency from uncertainty" (view-3d §8): toggle, Strength, Solid below / Faded above, Default range, an orbit step, drag-orbit frame time; the same option-off changes for reference | median < 100 ms to the next frame | `make_view3d_project.py --perf 40 40 64`: viz-dev's `hexModel`, 1,600 columns, 71,151 prisms, suggested stride 1 |

```bash
QA_PERF_GL=swiftshader npm --prefix tests/e2e run e2e -- --project=perf           # software WebGL (SwiftShader)
QA_PERF_GL=intel npm --prefix tests/e2e run e2e -- --project=perf                  # or nvidia; ANGLE on the GPU
QA_PERF_GL=intel QA_PERF_GRID="80 80 64" npm --prefix tests/e2e run e2e -- --project=perf   # a larger model
```

It prints one line per change (median and max, triangles and draw calls of the frame, the load average, and where
the time goes: React, the scene's re-split, vtk.js's buffer build and upload, the GPU) and attaches them as JSON.
The budgets are soft assertions: every number is printed before the test fails.

Measured 2026-11-13 on main 7237edb, load average about 1 to 3 (one laptop: 16 CPUs, Intel Panther Lake iGPU, NVIDIA RTX PRO 2000; 1400 x 1000 px), median ms
to the next frame. The budget is **missed** wherever the groups are re-split (toggle on, Solid below / Faded above,
Default range, Strength from 0, the threshold while on), on every renderer; with software WebGL also by the
opacity-only Strength change and by orbiting:

| Change (option on unless noted) | SwiftShader | Intel (ANGLE GL) | NVIDIA (ANGLE EGL) |
|---|---|---|---|
| toggle on | 291 | 164 | 163 |
| toggle off | 37 | 21 | 57 |
| Strength 0.8 <-> 0.75 (opacities only) | 143 | 18 | 49 |
| Strength 0 -> 0.8 | 295 | 156 | 162 |
| Solid below, one step | 291 | 164 | 160 |
| Faded above, one step | 297 | 168 | 164 |
| Default range | 295 | 168 | 163 |
| orbit step (key) | 132 (off: 20) | 17 (off: 4) | 31 (off: 65) |
| drag orbit, frame time | 117 (off: 17) | 17 (off: 17) | 17 (off: 17) |

About 1.0 M triangles per frame while on (64,676 off: 15.7x), in 20 draw calls. A re-split costs about 50 ms in the
scene's geometry, about 100 ms in vtk.js's vertex-buffer build (the upload itself, 46 MB, about 3 ms) and 15 ms (GPU)
to 140 ms (SwiftShader) to draw. At 4x the model (`QA_PERF_GRID="80 80 64"`, 283,537 prisms, 4.1 M triangles; Intel)
a re-split takes about 600 ms. The NVIDIA option-off numbers include a slow 1-pixel readback on this hybrid laptop.
