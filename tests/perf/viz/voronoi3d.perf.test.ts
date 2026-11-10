// Budget: the 3D Voronoi volume of about 1 M layer cells (AGENT.md section 6: the UI thread is never blocked for long).
// Moved here from src/web/src/viz/voronoi3d/geometry.test.ts ("builds the topology and the volume within budget"),
// where its wall-clock bound flaked under the parallel unit suite. The structural checks (shared edges, culled faces)
// stay with the timing: they say the work measured is the real one.
import { describe, expect, it } from "vitest";
import { buildTopology, buildVolume } from "../../../src/web/src/viz/voronoi3d/geometry";
import { hexModel } from "../../../src/web/src/viz/voronoi3d/testFixtures";
import { formatRuns, timeMedian } from "../budget";

// The bound of the unit test it replaces (generous for slow CI runners); the measured numbers are in the log line.
const BUDGET_MS = 5000;

describe("3D Voronoi volume budget (about 1 M layer cells)", () => {
  it(`builds the topology and the full and narrow volumes within ${BUDGET_MS} ms (median of 3)`, () => {
    const data = hexModel(128, 128, 64);
    const t = timeMedian(
      () => {
        const topo = buildTopology(data);
        const full = buildVolume(data, [0, 1000], { topology: topo, outside: false });
        const narrow = buildVolume(data, [40, 60], { topology: topo });
        return { topo, full, narrow };
      },
      { warmup: 1, runs: 3 },
    );
    const { topo, full, narrow } = t.result;
    const shared = Array.from(topo.neighbour).filter((v) => v >= 0).length / topo.neighbour.length;
    const cells = full.insideCells;
    const naive = cells * 12;
    console.info(
      `[perf] voronoi3d: cells ${cells} (of ${16384 * 64}), shared edges ${(100 * shared).toFixed(1)}%; topology + full + [40, 60]: ` +
        `${formatRuns(t)} -> ${full.inside.nTriangles} and ${narrow.inside.nTriangles} + ${narrow.outside.nTriangles} triangles ` +
        `(per-layer faces without culling: ~${naive})`,
    );
    expect(shared).toBeGreaterThan(0.9);
    expect(full.inside.nTriangles).toBeLessThan(naive / 4);
    expect(t.median).toBeLessThan(BUDGET_MS);
  });
});
