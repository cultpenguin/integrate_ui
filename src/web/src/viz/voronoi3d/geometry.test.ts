import { describe, expect, it } from "vitest";
import { lutRgb, voronoi3dColourIndex } from "./colour";
import { buildTopology, buildVolume, columnExtent, VolumeTooLargeError, type Voronoi3dMesh } from "./geometry";
import { makeVoronoi, square, type FixtureSpec } from "./testFixtures";

const NaN_ = Number.NaN;

/** Two 10 m squares sharing the edge x = 10. */
function twoColumns(valuesA: number[], valuesB: number[], elevB = 0): FixtureSpec {
  return {
    columns: [
      { poly: square(0, 0), elevation: 0, values: valuesA },
      { poly: square(10, 0), elevation: elevB, values: valuesB },
    ],
    z: [0, 10, 20, 30],
  };
}

/** Faces of a mesh as readable records. */
function faces(m: Voronoi3dMesh): { n: number; column: number; layer: number; pts: number[][] }[] {
  const out: { n: number; column: number; layer: number; pts: number[][] }[] = [];
  let i = 0;
  for (let f = 0; f < m.nPolys; f++) {
    const n = m.polys[i] as number;
    const pts: number[][] = [];
    for (let j = 0; j < n; j++) {
      const p = m.polys[i + 1 + j] as number;
      pts.push([m.positions[3 * p] as number, m.positions[3 * p + 1] as number, m.positions[3 * p + 2] as number]);
    }
    out.push({ n, column: m.polyColumn[f] as number, layer: m.polyLayer[f] as number, pts });
    i += n + 1;
  }
  return out;
}

const isCap = (f: { pts: number[][] }): boolean => f.pts.every((p) => p[2] === f.pts[0]?.[2]);
/** Lateral faces of column c on the shared edge x = 10. */
const onSharedEdge = (f: { pts: number[][] }): boolean => !isCap(f) && f.pts.every((p) => p[0] === 10);

describe("buildTopology", () => {
  it("finds neighbours across exactly shared edges", () => {
    const t = buildTopology(makeVoronoi(twoColumns([1, 2, 3], [1, 2, 3])));
    // column 0 vertices 0..3: edge 1 -> 2 is x = 10; column 1 vertices 4..7: edge 7 -> 4 is x = 10
    expect(Array.from(t.neighbour)).toEqual([-1, 1, -1, -1, -1, -1, -1, 0]);
  });

  it("does not match an edge that is only partly shared", () => {
    const d = makeVoronoi({ columns: [{ poly: square(0, 0), elevation: 0, values: [1] }, { poly: square(10, 0, 10, 5), elevation: 0, values: [1] }], z: [0, 1] });
    expect(Array.from(buildTopology(d).neighbour).every((v) => v === -1)).toBe(true);
  });
});

describe("buildVolume", () => {
  it("merges runs, culls covered faces and keeps faces next to NaN gaps (all inside)", () => {
    const d = makeVoronoi(twoColumns([1, 2, 3], [1, NaN_, 3]));
    const v = buildVolume(d, [1, 3]);
    expect([v.insideCells, v.outsideCells]).toEqual([5, 0]);
    expect(v.outside.nPolys).toBe(0);
    const f = faces(v.inside);
    // A: one run -> 2 caps; B: two runs -> 4 caps
    expect(f.filter((x) => x.column === 0 && isCap(x))).toHaveLength(2);
    expect(f.filter((x) => x.column === 1 && isCap(x))).toHaveLength(4);
    // shared edge: A shows only layer 1 (B has no cell there); B shows nothing
    expect(f.filter((x) => x.column === 0 && onSharedEdge(x)).map((x) => x.layer)).toEqual([1]);
    expect(f.filter((x) => x.column === 1 && onSharedEdge(x))).toHaveLength(0);
    // A: 3 free edges x 3 layers + 1; B: 3 free edges x 2 layers
    expect(f.filter((x) => !isCap(x))).toHaveLength(9 + 1 + 6);
    expect(v.inside.nPolys).toBe(22);
    expect(v.inside.nTriangles).toBe(44);
  });

  it("uses inclusive bounds and emits both sides where inside meets outside", () => {
    const d = makeVoronoi(twoColumns([1, 2, 3], [1, NaN_, 3]));
    const v = buildVolume(d, [2, 3]);
    expect([v.insideCells, v.outsideCells]).toEqual([3, 2]);
    const fi = faces(v.inside);
    const fo = faces(v.outside);
    expect(fi.every((x) => (x.column === 0 ? x.layer >= 1 : x.layer === 2))).toBe(true);
    expect(fo.every((x) => x.layer === 0)).toBe(true);
    expect(fi).toHaveLength(14);
    expect(fo).toHaveLength(10);
    // the face at z = -10 of column A exists in both groups (inside top cap, outside bottom cap)
    const capAt = (list: typeof fi, h: number): number => list.filter((x) => x.column === 0 && isCap(x) && x.pts[0]?.[2] === h).length;
    expect(capAt(fi, -10)).toBe(1);
    expect(capAt(fo, -10)).toBe(1);
    // outside layer 0 of A and B cover each other on the shared edge
    expect(fo.filter(onSharedEdge)).toHaveLength(0);
  });

  it("is exclusive just outside the bounds", () => {
    const d = makeVoronoi(twoColumns([1, 2, 3], [1, NaN_, 3]));
    expect(buildVolume(d, [2.0001, 2.9999]).insideCells).toBe(0);
    expect(buildVolume(d, [3, 2]).insideCells).toBe(3); // the order of the bounds does not matter
  });

  it("keeps the parts of side faces that stick out where the surfaces differ", () => {
    const d = makeVoronoi(twoColumns([1, 2, 3], [1, 2, 3], -5));
    const f = faces(buildVolume(d, [0, 10]).inside);
    expect(f.filter((x) => x.column === 0 && onSharedEdge(x)).map((x) => x.layer)).toEqual([0]); // A's top 5 m above B
    expect(f.filter((x) => x.column === 1 && onSharedEdge(x)).map((x) => x.layer)).toEqual([2]); // B's bottom 5 m below A
  });

  it("can leave out the outside group", () => {
    const d = makeVoronoi(twoColumns([1, 2, 3], [1, NaN_, 3]));
    const v = buildVolume(d, [2, 3], { outside: false });
    expect(v.outside.nPolys).toBe(0);
    expect(v.outsideCells).toBe(2);
    expect(v.inside.nPolys).toBe(14);
  });

  it("gives faces the exact lut colour of their cell, counter-clockwise from outside", () => {
    const d = makeVoronoi({ ...twoColumns([10, 50, 90], [20, NaN_, 70]), clim: [0, 100] });
    const v = buildVolume(d, [0, 100]);
    const lut = lutRgb(d.meta);
    for (let f = 0; f < v.inside.nPolys; f++) {
      const c = v.inside.polyColumn[f] as number;
      const k = v.inside.polyLayer[f] as number;
      const i = voronoi3dColourIndex(d.meta, d.values[c * 3 + k] as number);
      expect(Array.from(v.inside.colours.subarray(3 * f, 3 * f + 3))).toEqual(Array.from(lut.subarray(3 * i, 3 * i + 3)));
    }
    for (const x of faces(v.inside)) {
      const [a, b, c] = x.pts as [number[], number[], number[]];
      const u = [b[0]! - a[0]!, b[1]! - a[1]!, b[2]! - a[2]!];
      const w = [c[0]! - a[0]!, c[1]! - a[1]!, c[2]! - a[2]!];
      const n = [u[1]! * w[2]! - u[2]! * w[1]!, u[2]! * w[0]! - u[0]! * w[2]!, u[0]! * w[1]! - u[1]! * w[0]!];
      const cx = x.column === 0 ? 5 : 15;
      const mid = x.pts.reduce((s, p) => [s[0]! + p[0]! / x.n, s[1]! + p[1]! / x.n, s[2]! + p[2]! / x.n], [0, 0, 0]);
      if (isCap(x)) {
        const top = x.pts[0]![2] === -[0, 10, 20, 30][x.layer]!;
        expect(Math.sign(n[2]!)).toBe(top ? 1 : -1);
      } else {
        expect(n[0]! * (mid[0]! - cx) + n[1]! * (mid[1]! - 5)).toBeGreaterThan(0);
      }
    }
  });

  it("refuses beyond the triangle budget", () => {
    const d = makeVoronoi(twoColumns([1, 2, 3], [1, 2, 3]));
    expect(() => buildVolume(d, [0, 10], { maxTriangles: 10 })).toThrow(VolumeTooLargeError);
  });

  it("splits the inside group into uncertainty levels, with faces only between different groups (design §3.1)", () => {
    const d = makeVoronoi(twoColumns([1, 2, 3], [1, 2, 3]));
    const off = buildVolume(d, [0, 10]);
    // every cell on level 0: triangle for triangle the option-off geometry
    const zero = buildVolume(d, [0, 10], { levels: new Uint8Array(6), nLevels: 16 });
    expect(Array.from(zero.inside.polys)).toEqual(Array.from(off.inside.polys));
    expect(Array.from(zero.inside.positions)).toEqual(Array.from(off.inside.positions));
    expect(zero.levels.slice(1).every((m) => m.nPolys === 0)).toBe(true);
    // A: layers 0, 1 on level 0, layer 2 on level 5; B: all on level 0
    const lv = new Uint8Array([0, 0, 5, 0, 0, 0]);
    const v = buildVolume(d, [0, 10], { levels: lv, nLevels: 16 });
    expect(v.levelCells[0]).toBe(5);
    expect(v.levelCells[5]).toBe(1);
    const f0 = faces(v.inside);
    const f5 = faces(v.levels[5]!);
    // the wall between A's level-5 cell and B's level-0 cell exists on both sides; between two level-0 cells it is culled
    expect(f5.filter(onSharedEdge).map((x) => x.layer)).toEqual([2]);
    expect(f0.filter((x) => x.column === 1 && onSharedEdge(x)).map((x) => x.layer)).toEqual([2]);
    expect(f0.filter((x) => x.column === 0 && onSharedEdge(x))).toHaveLength(0);
    // caps: A level 0 run 0..1 (2 caps) + level 5 run 2 (2 caps); the face at z = -20 is in both groups
    expect(f0.filter((x) => x.column === 0 && isCap(x))).toHaveLength(2);
    expect(f5.filter(isCap)).toHaveLength(2);
    expect(() => buildVolume(d, [0, 10], { levels: new Uint8Array(5) })).toThrow(RangeError);
  });

  it("caps the number of levels at 253 so every group id (outside, not built) fits in a byte", () => {
    const d = makeVoronoi(twoColumns([1, 2, 30], [1, 2, 3]));
    const lv = new Uint8Array([0, 0, 0, 0, 0, 252]);
    const v = buildVolume(d, [0, 10], { levels: lv, nLevels: 1000, outside: false });
    expect(v.levels).toHaveLength(253);
    expect(v.levelCells[252]).toBe(1);
    // A's layer 2 is outside and not built: absent for faces, so A's level-0 run 0..1 has a bottom cap
    expect(faces(v.inside).filter((x) => x.column === 0 && isCap(x))).toHaveLength(2);
    expect(v.outside.nPolys).toBe(0);
  });

  it("reports the extent of a column's finite layers", () => {
    const t = buildTopology(makeVoronoi(twoColumns([NaN_, 2, 3], [1, 2, NaN_], -5)));
    expect(columnExtent(t, 0)).toEqual([-10, -30]);
    expect(columnExtent(t, 1)).toEqual([-5, -25]);
  });
});

