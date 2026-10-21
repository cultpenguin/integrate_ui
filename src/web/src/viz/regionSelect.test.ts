import { describe, expect, it } from "vitest";
import { buildGridIndex } from "./gridIndex";
import { combineMasks, isUsablePolygon, pointInPolygon, polygonArea2, polygonMask, rectMask, simplifyPath, soundingsInRegion, valueRangeMask } from "./regionSelect";

const SQUARE = [0, 0, 10, 0, 10, 10, 0, 10];

function points(n: number, seed = 1): { x: Float32Array; y: Float32Array } {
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

const brute = (poly: number[], x: Float32Array, y: Float32Array): number[] => {
  const out: number[] = [];
  for (let i = 0; i < x.length; i++) if (pointInPolygon(poly, poly.length / 2, x[i] as number, y[i] as number)) out.push(i);
  return out;
};
const marked = (mask: Uint8Array): number[] => Array.from(mask.keys()).filter((i) => mask[i] === 1);

describe("point in polygon (even-odd)", () => {
  it("decides interior, exterior and boundary points deterministically", () => {
    const inside = (x: number, y: number): boolean => pointInPolygon(SQUARE, 4, x, y);
    expect(inside(5, 5)).toBe(true);
    expect(inside(-1, 5)).toBe(false);
    expect(inside(11, 5)).toBe(false);
    expect(inside(5, 11)).toBe(false);
    // boundary: lower and left edges are inside, upper and right outside (half-open rule), vertices never twice
    expect([inside(0, 5), inside(10, 5), inside(5, 0), inside(5, 10)]).toEqual([true, false, true, false]);
    expect([inside(0, 0), inside(10, 0), inside(10, 10), inside(0, 10)]).toEqual([true, false, false, false]);
    for (let k = 0; k < 3; k++) expect(inside(0, 5)).toBe(true); // same answer every time
  });

  it("follows even-odd for a self-intersecting lasso: a figure of eight selects both lobes, a doubled loop none", () => {
    const eight = [0, 0, 10, 10, 10, 0, 0, 10]; // bow-tie: two triangles
    expect(pointInPolygon(eight, 4, 8, 5)).toBe(true); // right lobe
    expect(pointInPolygon(eight, 4, 2, 5)).toBe(true); // left lobe
    expect(pointInPolygon(eight, 4, 5, 1)).toBe(false); // below the crossing, outside both lobes
    const twice = [...SQUARE, ...SQUARE]; // the same loop drawn twice: crossed an even number of times
    expect(pointInPolygon(twice, 8, 5, 5)).toBe(false);
  });

  it("knows what is a usable polygon", () => {
    expect(isUsablePolygon(SQUARE, 4)).toBe(true);
    expect(isUsablePolygon([0, 0, 5, 5], 2)).toBe(false); // two points
    expect(isUsablePolygon([0, 0, 5, 5, 10, 10], 3)).toBe(false); // collinear: zero area
    expect(isUsablePolygon([0, 0, 0, 0, 0, 0], 3)).toBe(false);
    expect(isUsablePolygon([0, 0, 10, 10, 10, 0, 0, 10], 4)).toBe(true); // a figure of eight has area 0 but encloses two lobes
    expect(isUsablePolygon([0, 0, 5, 5, 5, Number.NaN], 3)).toBe(false);
    expect(Math.abs(polygonArea2(SQUARE, 4))).toBe(200);
  });
});

describe("membership through the picking grid", () => {
  it("equals the brute-force test for random polygons, including concave and self-intersecting ones", () => {
    const { x, y } = points(5000);
    const g = buildGridIndex(x, y);
    const polys = [
      [100, 100, 900, 150, 800, 800, 500, 300, 200, 900], // concave
      [100, 100, 900, 900, 900, 100, 100, 900], // bow-tie
      [-500, -500, 2000, -500, 2000, 2000, -500, 2000], // covers everything
      [300.5, 300.5, 301, 300.5, 301, 301], // tiny
      [5000, 5000, 6000, 5000, 6000, 6000], // far outside the data
    ];
    for (const poly of polys) {
      const out = new Uint8Array(x.length);
      const n = polygonMask(poly, poly.length / 2, g, x, y, out);
      expect(marked(out)).toEqual(brute(poly, x, y));
      expect(n).toBe(marked(out).length);
    }
  });

  it("selects nothing for a degenerate polygon (zero area, fewer than 3 points) and skips NaN coordinates", () => {
    const x = new Float32Array([1, 2, Number.NaN, 4]);
    const y = new Float32Array([1, 2, 3, Number.NaN]);
    const g = buildGridIndex(x, y);
    const out = new Uint8Array(4);
    expect(polygonMask([0, 0, 10, 10], 2, g, x, y, out)).toBe(0);
    expect(polygonMask([0, 0, 5, 5, 10, 10], 3, g, x, y, out)).toBe(0);
    expect(polygonMask([-1, -1, 9, -1, 9, 9, -1, 9], 4, g, x, y, out)).toBe(2);
    expect(Array.from(out)).toEqual([1, 1, 0, 0]);
    const empty = buildGridIndex(new Float32Array(0), new Float32Array(0));
    expect(polygonMask(SQUARE, 4, empty, new Float32Array(0), new Float32Array(0), new Uint8Array(0))).toBe(0);
  });

  it("selects the points in a closed box in any corner order", () => {
    const x = new Float32Array([0, 5, 10, 11, 5]);
    const y = new Float32Array([0, 5, 10, 5, 11]);
    const g = buildGridIndex(x, y);
    const out = new Uint8Array(5);
    expect(rectMask(10, 10, 0, 0, g, x, y, out)).toBe(3); // the corners are inside (closed box)
    expect(Array.from(out)).toEqual([1, 1, 1, 0, 0]);
    expect(rectMask(Number.NaN, 0, 1, 1, g, x, y, new Uint8Array(5))).toBe(0);
    expect(rectMask(100, 100, 200, 200, g, x, y, new Uint8Array(5))).toBe(0);
  });

  it("commits a lasso on 155,820 points within 100 ms", () => {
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
    polygonMask(poly, 400, g, x, y, scratch); // warm up
    scratch.fill(0);
    const prev = combineMasks("replace", null, scratch).mask;
    const t0 = performance.now();
    const count = polygonMask(poly, 400, g, x, y, scratch);
    const res = combineMasks("add", prev, scratch);
    const ms = performance.now() - t0;
    console.info(`region commit: ${n} points, ${count} selected, 400 vertices: ${ms.toFixed(1)} ms`);
    expect(res.count).toBe(count);
    expect(count).toBeGreaterThan(n / 5);
    expect(ms).toBeLessThan(100);
  });

  it("keeps the memory of a mask at one byte per point (1M points, by size only)", () => {
    const next = new Uint8Array(1_000_000);
    next[5] = 1;
    const r = combineMasks("replace", null, next);
    expect(r.mask.byteLength).toBe(1_000_000);
    expect(r.mask === next).toBe(false); // a fresh array: regions are never mutated
    expect(r.count).toBe(1);
  });
});

describe("combining regions", () => {
  it("replaces, adds and subtracts, ignoring a previous mask of another length", () => {
    const prev = Uint8Array.from([1, 1, 0, 0]);
    const next = Uint8Array.from([0, 1, 1, 0]);
    expect(combineMasks("replace", prev, next)).toEqual({ mask: Uint8Array.from([0, 1, 1, 0]), count: 2 });
    expect(combineMasks("add", prev, next)).toEqual({ mask: Uint8Array.from([1, 1, 1, 0]), count: 3 });
    expect(combineMasks("subtract", prev, next)).toEqual({ mask: Uint8Array.from([1, 0, 0, 0]), count: 1 });
    expect(combineMasks("add", Uint8Array.from([1]), next).count).toBe(2);
    expect(combineMasks("subtract", null, next).count).toBe(0);
  });

  it("selects a value range inclusively and never NaN", () => {
    const r = valueRangeMask([1, 2, Number.NaN, 3, 4], 2, 3);
    expect(Array.from(r.mask)).toEqual([0, 1, 0, 1, 0]);
    expect(r.count).toBe(2);
    expect(valueRangeMask([Number.NaN], -Infinity, Infinity).count).toBe(0);
  });

  it("drops lasso vertices closer than the minimum distance, keeping the first and the last", () => {
    const path = [0, 0, 1, 0, 2, 0, 3, 0, 4, 0, 5, 0, 5.5, 0];
    expect(simplifyPath(path, 7, 3)).toEqual([0, 0, 3, 0, 5.5, 0]);
    expect(simplifyPath([], 0, 3)).toEqual([]);
  });
});

describe("soundings of a section line in the region", () => {
  it("maps map points to file soundings: point i is sounding i * stride (stride 1)", () => {
    const mask = Uint8Array.from([0, 1, 1, 0, 1]);
    const r = soundingsInRegion([4, 2, 0, 9], mask, 1);
    expect(Array.from(r.inRegion)).toEqual([1, 1, 0, 0]);
    expect({ tested: r.tested, inside: r.inside }).toEqual({ tested: 3, inside: 2 }); // 9 is past the map
  });

  it("with stride 3 only multiples of 3 are on the map", () => {
    const mask = Uint8Array.from([0, 1, 0, 1]); // soundings 0, 3, 6, 9
    const r = soundingsInRegion([3, 4, 9, 6, 5], mask, 3);
    expect(Array.from(r.inRegion)).toEqual([1, 0, 1, 0, 0]);
    expect({ tested: r.tested, inside: r.inside }).toEqual({ tested: 3, inside: 2 });
    expect(soundingsInRegion([3], mask, 0).tested).toBe(0); // a bad stride tests nothing
    expect(soundingsInRegion([-3, 1.5, Number.NaN], mask, 3).tested).toBe(0);
  });
});
