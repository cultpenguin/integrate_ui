import { describe, expect, it } from "vitest";
import { binOf, histogramEdges, MAX_REGION_LINES, regionExtent, summariseRegion } from "./regionStats";

const nan = Number.NaN;
const mask = (...on: number[]): Uint8Array => {
  const m = new Uint8Array(10);
  for (const i of on) m[i] = 1;
  return m;
};
const VALUES = [1, 2, 3, 4, 5, nan, 7, 8, 9, 10];

describe("summariseRegion", () => {
  it("gives n, min, median, max and mean of the usable selected values (NaN skipped)", () => {
    const s = summariseRegion(VALUES, mask(1, 2, 3, 5, 9), 5, {});
    expect(s.n).toBe(5);
    expect(s.nValid).toBe(4);
    expect(s.nNaN).toBe(1);
    expect([s.min, s.median, s.max, s.mean]).toEqual([2, 3.5, 10, 4.75]);
    expect(summariseRegion(VALUES, mask(0, 1, 2), 3).median).toBe(2); // odd count
  });

  it("handles an empty region and a region of only NaN", () => {
    const e = summariseRegion(VALUES, mask(), 0, {});
    expect([e.n, e.nValid, e.min, e.median, e.max, e.mean]).toEqual([0, 0, null, null, null, null]);
    expect(e.histogram?.countsSelected.every((c) => c === 0)).toBe(true);
    const n = summariseRegion([nan, nan], Uint8Array.from([1, 1]), 2, {});
    expect([n.n, n.nValid, n.nNaN, n.min, n.mean]).toEqual([2, 0, 2, null, null]);
    expect(n.histogram).toBeNull(); // nothing to scale the bins on
  });

  it("trusts the mask over a wrong count", () => {
    expect(summariseRegion(VALUES, mask(0, 1, 2), 1).nValid).toBe(3);
    expect(summariseRegion(VALUES, mask(0), 9).nValid).toBe(1);
  });

  it("bins selected and all values on the same edges, values outside the range going to the end bins", () => {
    const s = summariseRegion([0, 1, 2, 3, 4, 5, 6, 7, 8, 9], mask(0, 1, 9), 3, { bins: 5, clim: [2, 8] });
    const h = s.histogram;
    expect(h?.edges.map((e) => Number(e.toFixed(9)))).toEqual([2, 3.2, 4.4, 5.6, 6.8, 8]);
    expect(h?.countsAll.reduce((a, b) => a + b, 0)).toBe(10); // every usable value is in some bin
    expect(h?.countsAll).toEqual([4, 1, 1, 1, 3]); // 0,1,2,3 | 4 | 5 | 6 | 7,8,9
    expect(h?.countsSelected).toEqual([2, 0, 0, 0, 1]);
  });

  it("uses the range of the data when no clim is given, and gives a constant a range of its own", () => {
    expect(summariseRegion([1, 2, 3], Uint8Array.from([1, 1, 1]), 3, { bins: 2 }).histogram?.edges).toEqual([1, 2, 3]);
    const c = summariseRegion([5, 5], Uint8Array.from([1, 0]), 1, { bins: 2 }).histogram;
    expect(c?.edges).toEqual([4.5, 5, 5.5]);
    expect(c?.countsAll).toEqual([0, 2]);
  });

  it("skips values <= 0 on a log scale, counts them, and bins geometrically", () => {
    const s = summariseRegion([0, -2, 1, 10, 100, nan], Uint8Array.from([1, 1, 1, 1, 1, 1]), 6, { log: true, bins: 2, clim: [1, 100] });
    expect([s.nValid, s.nNonPositive, s.nNaN]).toEqual([3, 2, 1]);
    expect([s.min, s.max]).toEqual([1, 100]);
    expect(s.histogram?.edges.map((e) => Number(e.toPrecision(6)))).toEqual([1, 10, 100]);
    expect(s.histogram?.countsAll).toEqual([1, 2]); // 1 | 10 and 100 (10 sits on the edge: upper bin)
    // a clim that cannot be a log range falls back to the data
    expect(summariseRegion([1, 100], Uint8Array.from([1, 1]), 2, { log: true, bins: 2, clim: [0, 100] }).histogram?.edges[0]).toBe(1);
  });

  it("lists the distinct lines with counts, skipping soundings without a line, and caps them", () => {
    const lines = [10, 10, 20, nan, 20, 20, 30, 30, 30, 30];
    const s = summariseRegion(VALUES, mask(0, 1, 2, 3, 4, 5, 9), 7, { lines });
    expect(s.lines).toEqual([
      { id: 10, count: 2 },
      { id: 20, count: 3 },
      { id: 30, count: 1 },
    ]);
    expect(s.nNoLine).toBe(1);
    expect(s.linesTruncated).toBe(false);
    const n = MAX_REGION_LINES + 5;
    const big = summariseRegion(new Float32Array(n), new Uint8Array(n).fill(1), n, { lines: Float32Array.from({ length: n }, (_, i) => i) });
    expect(big.lines).toHaveLength(MAX_REGION_LINES);
    expect(big.linesTruncated).toBe(true);
    expect(summariseRegion(VALUES, mask(0), 1).lines).toEqual([]); // no line column
  });

  it("has helpers for edges and bins", () => {
    expect(histogramEdges(0, 10, 2, false)).toEqual([0, 5, 10]);
    expect(binOf(10, [0, 5, 10], false)).toBe(1);
    expect(binOf(-3, [0, 5, 10], false)).toBe(0);
    expect(binOf(99, [0, 5, 10], false)).toBe(1);
  });
});

describe("regionExtent", () => {
  it("is the box of the selected points with finite coordinates", () => {
    const x = [1, 5, nan, 9, 3];
    const y = [2, 6, 3, nan, 8];
    expect(regionExtent(x, y, Uint8Array.from([1, 1, 1, 1, 0]))).toEqual({ minX: 1, maxX: 5, minY: 2, maxY: 6, n: 2 });
    expect(regionExtent(x, y, Uint8Array.from([0, 0, 1, 1, 0]))).toBeNull();
    expect(regionExtent([], [], new Uint8Array(0))).toBeNull();
  });
});
