// Budget: committing a lasso on the map (AGENT.md section 6: selection < 100 ms on 10^5 soundings). Moved here from
// src/web/src/viz/regionSelect.test.ts ("commits a lasso on 155,820 points within 100 ms"), where it flaked under the
// parallel unit suite. The size is the 155,820-sounding example of the data browser.
import { describe, expect, it } from "vitest";
import { buildGridIndex } from "../../../src/web/src/viz/gridIndex";
import { combineMasks, polygonMask } from "../../../src/web/src/viz/regionSelect";
import { formatRuns, timeMedian } from "../budget";

const BUDGET_MS = 100;

/** `n` points spread uniformly over 1000 x 1000 (a fixed linear congruential sequence). */
function points(n: number, seed: number): { x: Float32Array; y: Float32Array } {
  let s = seed;
  const rnd = (): number => {
    s = (s * 1664525 + 1013904223) % 4294967296;
    return s / 4294967296;
  };
  const x = new Float32Array(n);
  const y = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    x[i] = rnd() * 1000;
    y[i] = rnd() * 1000;
  }
  return { x, y };
}

describe("map region selection budget", () => {
  it(`commits a lasso of 400 vertices on 155,820 points within ${BUDGET_MS} ms (median of 5)`, () => {
    const n = 155_820;
    const { x, y } = points(n, 7);
    const g = buildGridIndex(x, y);
    // a freehand-like shape of 400 vertices: a wobbly circle covering about a third of the map
    const poly: number[] = [];
    for (let k = 0; k < 400; k++) {
      const a = (k / 400) * 2 * Math.PI;
      const r = 300 + 40 * Math.sin(9 * a);
      poly.push(500 + r * Math.cos(a), 500 + r * Math.sin(a));
    }
    const scratch = new Uint8Array(n);
    const prev = combineMasks("replace", null, scratch).mask; // an earlier (empty) region: Shift adds to it
    // the commit: the polygon mask, then the combination with the previous region (what a drawn lasso costs)
    const t = timeMedian(
      () => {
        const count = polygonMask(poly, 400, g, x, y, scratch);
        return { count, combined: combineMasks("add", prev, scratch) };
      },
      { warmup: 2, runs: 5, before: () => scratch.fill(0) },
    );
    console.info(`[perf] region commit: ${n} points, ${t.result.count} selected, 400 vertices: ${formatRuns(t)}`);
    expect(t.result.combined.count).toBe(t.result.count);
    expect(t.result.count).toBeGreaterThan(n / 5);
    expect(t.median).toBeLessThan(BUDGET_MS);
  });
});
