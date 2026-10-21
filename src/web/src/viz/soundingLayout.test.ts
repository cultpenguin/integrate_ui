import { describe, expect, it } from "vitest";
import { axisFromCentres } from "./sectionLayout";
import { axisTicks, lineBandRings, lineVertices, makeScale, multiplicativeBand, padRange, plusMinus, stackedRects, stepBandRings, stepVertices, valueRange } from "./soundingLayout";

describe("scales and ranges", () => {
  it("maps linearly and logarithmically, NaN for what cannot be placed, clamped at the edges", () => {
    const lin = makeScale(0, 10, false, 100, 200);
    expect(lin.px(5)).toBe(150);
    expect(lin.px(Number.NaN)).toBeNaN();
    expect(lin.pxClamped(20)).toBe(200);
    expect(lin.pxClamped(-5)).toBe(100);
    const log = makeScale(1, 1000, true, 300, 0); // value grows upwards
    expect(log.px(10)).toBeCloseTo(200);
    expect(log.px(1000)).toBeCloseTo(0);
    expect(log.px(0)).toBeNaN();
    expect(log.px(-3)).toBeNaN();
    expect(log.pxClamped(-3)).toBe(300);
    expect(log.pxClamped(5000)).toBe(0);
    expect(log.pxClamped(Number.NaN)).toBeNaN();
  });

  it("takes the range of the finite (positive) values and pads it", () => {
    expect(valueRange([[3, Number.NaN, -1, 0, 9], null, new Float32Array([5])], true)).toEqual({ lo: 3, hi: 9 });
    expect(valueRange([[-3, 9]], false)).toEqual({ lo: -3, hi: 9 });
    expect(valueRange([[0, -1, Number.NaN]], true)).toBeNull();
    expect(valueRange([], false)).toBeNull();
    const p = padRange({ lo: 1, hi: 100 }, true);
    expect(p.lo).toBeLessThan(1);
    expect(p.hi).toBeGreaterThan(100);
    expect(Math.log10(p.hi / 100)).toBeCloseTo(Math.log10(1 / p.lo));
    expect(padRange({ lo: 5, hi: 5 }, true)).toEqual({ lo: 2.5, hi: 10 });
    expect(padRange({ lo: 0, hi: 0 }, false)).toEqual({ lo: -1, hi: 1 });
    expect(padRange({ lo: 0, hi: 10 }, false, 0.1)).toEqual({ lo: -1, hi: 11 });
  });

  it("uses 1-2-5 log ticks and nice linear ticks", () => {
    expect(axisTicks(1, 100, true, 5)).toEqual([1, 2, 5, 10, 20, 50, 100]);
    expect(axisTicks(0, 10, false, 5)).toEqual([0, 2, 4, 6, 8, 10]);
  });
});

describe("polylines, steps and bands", () => {
  const nan = Number.NaN;
  const pairs = (out: Float64Array, n: number): number[][] => Array.from({ length: n }, (_, i) => [out[2 * i] as number, out[2 * i + 1] as number]);

  it("breaks a data line at <= 0 and NaN values on a log axis", () => {
    const y = makeScale(1, 100, true, 100, 0);
    const out = new Float64Array(40);
    const n = lineVertices([10, 0, 100, nan, 1], 0, 5, [0, 10, 20, 30, 40], y, out);
    const v = pairs(out, n);
    expect(v).toHaveLength(5); // (0,50) | break | (20,0) | break | (40,100)
    expect(v[0]?.[0]).toBe(0);
    expect(v[0]?.[1]).toBeCloseTo(50);
    expect(v[1]?.every(Number.isNaN)).toBe(true);
    expect(v[2]?.[1]).toBeCloseTo(0);
    expect(v[3]?.every(Number.isNaN)).toBe(true);
    expect(v[4]?.[1]).toBeCloseTo(100);
    expect(lineVertices([nan, nan], 0, 2, [0, 1], y, out)).toBe(0);
    expect(lineVertices([5, 6, 7], 1, 2, [0, 1], makeScale(1, 10, false, 0, 9), out)).toBe(2); // honours `start`
  });

  it("builds a step profile: vertical in the layer, horizontal at the layer boundary", () => {
    const x = makeScale(0, 100, false, 0, 100);
    const out = new Float64Array(24);
    const n = stepVertices([20, 60, 80], 0, 3, [0, 10, 30, 60], x, out);
    expect(pairs(out, n)).toEqual([
      [20, 0],
      [20, 10],
      [60, 10],
      [60, 30],
      [80, 30],
      [80, 60],
    ]);
  });

  it("breaks the step profile at an unusable layer and starts at the right row of a flat array", () => {
    const x = makeScale(1, 100, true, 0, 100);
    const out = new Float64Array(24);
    const n = stepVertices([9, 9, 9, -1, 10], 3, 2, [0, 1, 2], x, out); // row starts at index 3: -1 skipped, 10 drawn
    expect(n).toBe(2);
    expect(out[0]).toBeCloseTo(50);
    expect([out[1], out[3]]).toEqual([1, 2]);
    const m = stepVertices([10, nan, 10], 0, 3, [0, 1, 2, 3], x, out);
    expect(m).toBe(5); // 2 vertices, break, 2 vertices
  });

  it("makes the data band as one ring per run, pinning a log lower edge <= 0 to the axis", () => {
    const y = makeScale(1, 1000, true, 300, 0);
    const rings = lineBandRings([100, 100, nan, 100], [10, 60, 1, 10], 2, [0, 10, 20, 30], y);
    expect(rings).toHaveLength(1); // the NaN splits the run; the single-point run (index 3) has no area and is dropped
    const ring = rings[0] as number[];
    expect(ring).toHaveLength(8); // 2 points up, 2 points back
    expect(ring[1]).toBeCloseTo(y.px(120));
    expect(ring[3]).toBeCloseTo(y.px(220));
    expect(ring[5]).toBe(300); // 100 - 2*60 < 0: pinned to the bottom edge
    expect(ring[7]).toBeCloseTo(y.px(80));
    expect(ring.filter((_, i) => i % 2 === 0)).toEqual([0, 10, 10, 0]);
    expect(lineBandRings([100, 100], [10, -1], 2, [0, 1], y)).toHaveLength(0);
  });

  it("makes a stepped ring between lo and hi, one per run, never clamping", () => {
    const x = makeScale(0, 100, false, 0, 100);
    const rings = stepBandRings([40, 40], [60, 80], [0, 10, 30], x);
    expect(rings).toEqual([[40, 0, 40, 10, 40, 10, 40, 30, 80, 30, 80, 10, 60, 10, 60, 0]]);
    expect(stepBandRings([40, nan, 40], [60, 1, 60], [0, 1, 2, 3], x)).toHaveLength(2);
    expect(stepBandRings([nan], [nan], [0, 1], x)).toEqual([]);
    expect(stepBandRings([70], [60], [0, 1], x)).toEqual([]); // lo > hi is not a band
    const log = makeScale(1, 100, true, 0, 100);
    expect(stepBandRings([0.5, 5], [2, 20], [0, 1, 2], log)).toHaveLength(1); // layer 0 (lo <= 0.. not <= 0): drawn from its true position
    expect(stepBandRings([-1, 5], [2, 20], [0, 1, 2], log)).toHaveLength(1); // layer 0 dropped, layer 1 kept
    expect((stepBandRings([-1, 5], [2, 20], [0, 1, 2], log)[0] as number[]).length).toBe(8);
    const { lo, hi } = plusMinus([5, nan], [1, 1]);
    expect([lo[0], hi[0]]).toEqual([4, 6]);
    expect(lo[1]).toBeNaN();
  });

  it("builds the log band as centre * base^(+-spread)", () => {
    const { lo, hi } = multiplicativeBand([100, 10, nan], [1, 0.5, 1], 10);
    expect([lo[0], hi[0]]).toEqual([10, 1000]);
    expect(lo[1]).toBeCloseTo(10 / Math.sqrt(10));
    expect(hi[1]).toBeCloseTo(10 * Math.sqrt(10));
    expect(lo[2]).toBeNaN();
    expect(multiplicativeBand([1], [1], Math.E).hi[0]).toBeCloseTo(Math.E);
  });

  it("lays layers out by depth like the section", () => {
    const axis = axisFromCentres([1, 5, 15], true, 0);
    const y = makeScale(axis.edges[0] as number, axis.edges[3] as number, false, 10, 110);
    const edgePx = Float64Array.from(axis.edges, (v) => y.px(v));
    expect(edgePx[0]).toBe(10);
    expect(edgePx[3]).toBe(110);
    expect(edgePx[1]).toBeLessThan(edgePx[2] as number);
  });

  it("stacks class probabilities: widths sum to the full bar, NaN layers are skipped, zero classes make no bar", () => {
    const x = makeScale(0, 1, false, 100, 200);
    // 3 classes x 3 layers, class-major; layer 1 has a NaN, layer 2 has an empty class
    const p = [0.5, nan, 0.25, 0.25, 0.5, 0.75, 0.25, 0.5, 0];
    const r = stackedRects(p, 3, 3, [0, 10, 20, 30], x);
    expect(r).toHaveLength(5 * 5); // layer 0: 3 bars, layer 1: none, layer 2: 2 bars
    const byLayer = new Map<number, number>();
    const classes: number[] = [];
    for (let k = 0; k < r.length; k += 5) {
      const width = (r[k + 2] as number) - (r[k] as number);
      byLayer.set(r[k + 1] as number, (byLayer.get(r[k + 1] as number) ?? 0) + width);
      classes.push(r[k + 4] as number);
    }
    expect(byLayer.get(0)).toBeCloseTo(100);
    expect(byLayer.has(10)).toBe(false);
    expect(byLayer.get(20)).toBeCloseTo(100);
    expect(classes).toEqual([0, 0, 1, 1, 2]); // class-major, class 2 of layer 2 has probability 0
    expect(r.slice(0, 5)).toEqual([100, 0, 150, 10, 0]); // class 0, layer 0: [0, 0.5]
    expect(r.slice(10, 15)).toEqual([150, 0, 175, 10, 1]); // class 1, layer 0 starts where class 0 ends
    expect(stackedRects([-0.1, 1.1], 2, 1, [0, 1], x)).toEqual([]); // negative probability: invalid layer
    expect(stackedRects([], 0, 0, [0], x)).toEqual([]);
  });
});
