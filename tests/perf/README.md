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
