import { describe, expect, it } from "vitest";
import type { Voronoi3dMesh } from "./geometry";
import { stepBuiltSounding } from "./navigation";
import { sliceColumns } from "./slices";
import { makeVoronoi, square } from "./testFixtures";

const NaN_ = Number.NaN;

/** Area of each polygon (Newell's method) and the polygons' points. */
function polygons(m: Voronoi3dMesh): { area: number; pts: number[][]; normal: number[] }[] {
  const out: { area: number; pts: number[][]; normal: number[] }[] = [];
  let i = 0;
  for (let f = 0; f < m.nPolys; f++) {
    const n = m.polys[i] as number;
    const pts: number[][] = [];
    for (let j = 0; j < n; j++) {
      const p = m.polys[i + 1 + j] as number;
      pts.push([m.positions[3 * p] as number, m.positions[3 * p + 1] as number, m.positions[3 * p + 2] as number]);
    }
    const nn: [number, number, number] = [0, 0, 0];
    pts.forEach((a, j) => {
      const b = pts[(j + 1) % n] as number[];
      nn[0] += (a[1]! - b[1]!) * (a[2]! + b[2]!);
      nn[1] += (a[2]! - b[2]!) * (a[0]! + b[0]!);
      nn[2] += (a[0]! - b[0]!) * (a[1]! + b[1]!);
    });
    out.push({ area: Math.hypot(nn[0]!, nn[1]!, nn[2]!) / 2, pts, normal: nn });
    i += n + 1;
  }
  return out;
}

// One diamond column |x| + |y| <= 5 (origin-relative), surface 100 m (relative), layers 0-10-20-30 m deep, the
// middle one without a value; the origin is shifted so that `pos` is absolute.
const ORIGIN: [number, number, number] = [1000, 2000, 10];
const DIAMOND = makeVoronoi({
  columns: [
    { poly: [[0, -5], [5, 0], [0, 5], [-5, 0]], elevation: 100, values: [1, NaN_, 3], sounding: 7 },
    { poly: square(5, -5), elevation: 97, values: [4, NaN_, 6], sounding: 8 },
  ],
  z: [0, 10, 20, 30],
  origin: ORIGIN,
});

describe("sliceColumns: X and Y", () => {
  it("cuts the polygon into a segment and gives one quad per finite layer", () => {
    const s = sliceColumns(DIAMOND, "x", ORIGIN[0] + 2.5);
    expect(s.axis).toBe("x");
    expect(Array.from(s.cellColumn)).toEqual([0, 0]);
    expect(Array.from(s.polyLayer)).toEqual([0, 2]);
    expect(Array.from(s.cellValues)).toEqual([1, 3]);
    const p = polygons(s);
    // segment y in [-2.5, 2.5] (length 5) x 10 m
    expect(p.map((x) => x.area)).toEqual([50, 50]);
    for (const x of p) {
      expect(x.pts.every((q) => q[0] === 2.5)).toBe(true);
      expect(Math.min(...x.pts.map((q) => q[1]!))).toBe(-2.5);
      expect(Math.max(...x.pts.map((q) => q[1]!))).toBe(2.5);
      expect(x.normal[0]).toBeGreaterThan(0); // faces +x
    }
    expect(p[0]!.pts.map((q) => q[2]).sort((a, b) => a! - b!)).toEqual([90, 90, 100, 100]);
  });

  it("follows the pyvista convention on polygon boundaries: xmin < x0 <= xmax", () => {
    expect(sliceColumns(DIAMOND, "x", ORIGIN[0] - 5).nPolys).toBe(0); // the west-most vertex: nothing
    const east = sliceColumns(DIAMOND, "x", ORIGIN[0] + 5); // diamond: one vertex (no area); square: its west edge (x = xmin: no)
    expect(east.nPolys).toBe(0);
    const edge = sliceColumns(DIAMOND, "x", ORIGIN[0] + 15); // the square's east edge
    expect(Array.from(edge.cellColumn)).toEqual([1, 1]);
    expect(polygons(edge).map((x) => x.area)).toEqual([100, 100]);
  });

  it("cuts along y with polygons facing +y", () => {
    const s = sliceColumns(DIAMOND, "y", ORIGIN[1] + 1);
    // diamond: x in [-4, 4]; square [5, 15] x [-5, 5]: x in [5, 15]
    const p = polygons(s);
    expect(Array.from(s.cellColumn)).toEqual([0, 0, 1, 1]);
    expect(p.map((x) => x.area)).toEqual([80, 80, 100, 100]);
    for (const x of p) expect(x.normal[1]).toBeGreaterThan(0);
  });
});

describe("sliceColumns: Z", () => {
  const at = (e: number): [number, number][] => {
    const s = sliceColumns(DIAMOND, "z", ORIGIN[2] + e);
    return Array.from(s.cellColumn, (c, i) => [c, s.polyLayer[i] as number]);
  };

  it("takes the layer with bottom < e <= top (z[k] <= depth < z[k+1]) and skips NaN layers", () => {
    expect(at(95)).toEqual([[0, 0], [1, 0]]);
    expect(at(100)).toEqual([[0, 0]]); // top of the diamond column; above the square's surface (97)
    expect(at(90)).toEqual([[1, 0]]); // diamond: layer 1 (80..90) has no value; square: layer 0 (87..97)
    expect(at(87)).toEqual([]); // diamond layer 1 (NaN), square layer 1 (NaN: its top is at 87)
    expect(at(80)).toEqual([[0, 2]]);
    expect(at(70)).toEqual([[1, 2]]); // diamond bottom (70) is excluded, square layer 2 (67..77)
    expect(at(67)).toEqual([]);
  });

  it("gives the cell polygon at height e, facing up, with the cell's value", () => {
    const s = sliceColumns(DIAMOND, "z", ORIGIN[2] + 95);
    const p = polygons(s);
    expect(p.map((x) => x.area)).toEqual([50, 100]);
    for (const x of p) {
      expect(x.pts.every((q) => q[2] === 95)).toBe(true);
      expect(x.normal[2]).toBeGreaterThan(0);
    }
    expect(Array.from(s.cellValues)).toEqual([1, 4]);
  });
});

describe("stepBuiltSounding", () => {
  const built = [12, 3, 7];
  it("steps in sounding order and wraps", () => {
    expect(stepBuiltSounding(built, 7, 1)).toBe(12);
    expect(stepBuiltSounding(built, 12, 1)).toBe(3);
    expect(stepBuiltSounding(built, 3, -1)).toBe(12);
    expect(stepBuiltSounding(built, 5, 1)).toBe(7); // a focus that was not built: the next built one
    expect(stepBuiltSounding(built, 5, -1)).toBe(3);
    expect(stepBuiltSounding(built, null, 1)).toBe(3);
    expect(stepBuiltSounding([], 1, 1)).toBeNull();
  });
});
