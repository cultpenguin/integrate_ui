// `buildVolume({ flat: true })` (the scene's fast-upload form) draws exactly what the polygon form draws: the same
// triangles in the same order (vtk.js fans a polygon from its first vertex), the same cell colours and cell ids. Plus
// the buffer recycling and the fast vertex upload of vtkFastUpload.ts against fake vtk.js objects.
import { describe, expect, it } from "vitest";
import { buildVolume, sequentialTrianglePolys, type FlatBuffers, type Voronoi3dMesh } from "./geometry";
import { hexModel } from "./testFixtures";
import { UNCERTAINTY_LEVELS, uncertaintyLevels } from "./uncertainty";
import { installFastUpload, markFlat } from "./vtkFastUpload";
import type { Voronoi3dViewState } from "./types";

/** Triangles of a polygon mesh as vtk.js fans them: positions (9 floats), colour (3), column, layer. */
function fan(m: Voronoi3dMesh): { pos: number[]; rgb: number[]; col: number[]; lay: number[] } {
  const out = { pos: [] as number[], rgb: [] as number[], col: [] as number[], lay: [] as number[] };
  let at = 0;
  for (let f = 0; f < m.nPolys; f++) {
    const n = m.polys[at] as number;
    const p = (i: number): number[] => {
      const id = m.polys[at + 1 + i] as number;
      return [m.positions[3 * id] as number, m.positions[3 * id + 1] as number, m.positions[3 * id + 2] as number];
    };
    for (let i = 0; i < n - 2; i++) {
      out.pos.push(...p(0), ...p(i + 1), ...p(i + 2));
      out.rgb.push(m.colours[3 * f] as number, m.colours[3 * f + 1] as number, m.colours[3 * f + 2] as number);
      out.col.push(m.polyColumn[f] as number);
      out.lay.push(m.polyLayer[f] as number);
    }
    at += n + 1;
  }
  return out;
}

const view = (strength: number): Pick<Voronoi3dViewState, "uncertainty_opacity"> => ({
  uncertainty_opacity: { on: true, stat: "Entropy", range: null, strength },
});

function leveled() {
  const data = hexModel(12, 12, 24, 50, { uncertainty: "Entropy", rough: true });
  const levels = uncertaintyLevels(data, view(0.8), UNCERTAINTY_LEVELS);
  expect(levels).not.toBeNull();
  return { data, levels };
}

describe("flat volume meshes", () => {
  it("equal the polygon meshes triangle for triangle, per level, inside and outside", () => {
    const data = hexModel(12, 12, 24, 50, { uncertainty: "Entropy", rough: true });
    const lv = uncertaintyLevels(data, { uncertainty_opacity: { on: true, stat: "Entropy", range: null, strength: 0.8 } }, UNCERTAINTY_LEVELS) as Uint8Array;
    const thr: [number, number] = [30, 70];
    const poly = buildVolume(data, thr, { levels: lv, nLevels: UNCERTAINTY_LEVELS });
    const flat = buildVolume(data, thr, { levels: lv, nLevels: UNCERTAINTY_LEVELS, flat: true });
    expect(flat.levelCells).toEqual(poly.levelCells);
    const pairs: [Voronoi3dMesh, Voronoi3dMesh][] = [...poly.levels.map((m, j): [Voronoi3dMesh, Voronoi3dMesh] => [m, flat.levels[j] as Voronoi3dMesh]), [poly.outside, flat.outside]];
    let nonEmpty = 0;
    for (const [p, f] of pairs) {
      const e = fan(p);
      expect(f.flat).toBe(true);
      expect(f.nTriangles).toBe(p.nTriangles);
      expect(f.nPolys).toBe(p.nTriangles);
      expect(f.nPoints).toBe(3 * p.nTriangles);
      expect(Array.from(f.positions)).toEqual(e.pos);
      expect(Array.from(f.colours)).toEqual(e.rgb);
      expect(Array.from(f.polyColumn)).toEqual(e.col);
      expect(Array.from(f.polyLayer)).toEqual(e.lay);
      expect(Array.from(f.polys)).toEqual(Array.from({ length: p.nTriangles }, (_, t) => [3, 3 * t, 3 * t + 1, 3 * t + 2]).flat());
      if (p.nTriangles > 0) nonEmpty++;
    }
    expect(nonEmpty).toBeGreaterThan(8); // the rough fixture fills most levels
  });

  it("equal the polygon meshes without levels (the option-off geometry)", () => {
    const data = hexModel(8, 8, 16, 50, { rough: true });
    const poly = buildVolume(data, [20, 80]);
    const flat = buildVolume(data, [20, 80], { flat: true });
    expect(Array.from(flat.inside.positions)).toEqual(fan(poly.inside).pos);
    expect(Array.from(flat.outside.positions)).toEqual(fan(poly.outside).pos);
  });

  it("recycle: a second build reuses the buffers (same arrays) and gives the same meshes", () => {
    const { data, levels } = leveled();
    const recycle: (FlatBuffers | undefined)[] = [];
    const first = buildVolume(data, [10, 90], { levels, nLevels: UNCERTAINTY_LEVELS, flat: true, recycle, outside: false });
    const kept = recycle.map((b) => b?.pos);
    const copy = first.levels.map((m) => Float32Array.from(m.positions));
    const second = buildVolume(data, [10, 90], { levels, nLevels: UNCERTAINTY_LEVELS, flat: true, recycle, outside: false });
    second.levels.forEach((m, j) => {
      expect(Array.from(m.positions)).toEqual(Array.from(copy[j] as Float32Array));
      if (m.nTriangles > 0) expect(m.positions.buffer).toBe((kept[j] as Float32Array).buffer);
    });
  });

  it("sequentialTrianglePolys is the shared [3, 3t, 3t + 1, 3t + 2] list, grown on demand", () => {
    expect(Array.from(sequentialTrianglePolys(2))).toEqual([3, 0, 1, 2, 3, 3, 4, 5]);
    const big = sequentialTrianglePolys(1000);
    expect(big.length).toBe(4000);
    expect(Array.from(big.subarray(3996))).toEqual([3, 2997, 2998, 2999]);
    expect(Array.from(sequentialTrianglePolys(1))).toEqual([3, 0, 1, 2]);
  });
});

// ---- the fast upload against fake vtk.js objects ------------------------------------------------------------------

interface Upload {
  data: ArrayBufferView;
  type: unknown;
}

function fakeScene() {
  const calls: Record<string, unknown[]> = {};
  const record = (name: string) => (...a: unknown[]): boolean => {
    calls[name] = a;
    return true;
  };
  const posUploads: Upload[] = [];
  const colourUploads: Upload[] = [];
  let original = 0;
  const colorBO = { setOpenGLRenderWindow: record("colorBO.setWin"), upload: (data: ArrayBufferView, type: unknown): boolean => (colourUploads.push({ data, type }), true) };
  const cabo = {
    createVBO: (): number => (original++, -1),
    upload: (data: ArrayBufferView, type: unknown): boolean => (posUploads.push({ data, type }), true),
    getColorBO: () => colorBO,
    setColorBO: record("setColorBO"),
    getOpenGLRenderWindow: () => "win",
    getIndexBO: () => null,
    setIndexed: record("setIndexed"),
    setIndexElementType: record("setIndexElementType"),
    setElementCount: record("setElementCount"),
    setStride: record("setStride"),
    setColorBOStride: record("setColorBOStride"),
    setVertexOffset: record("setVertexOffset"),
    setNormalOffset: record("setNormalOffset"),
    setTCoordOffset: record("setTCoordOffset"),
    setTCoordComponents: record("setTCoordComponents"),
    setColorOffset: record("setColorOffset"),
    setColorComponents: record("setColorComponents"),
    setCustomData: record("setCustomData"),
    setCoordShiftAndScale: record("setCoordShiftAndScale"),
  };
  const model = { CABO: cabo as unknown };
  const helper = { get: () => model };
  const mapperNode = { isA: (n: string) => n === "vtkOpenGLPolyDataMapper", get: () => ({ primitives: [helper] }), setMyFactory: () => undefined };
  const factory = { createNode: () => mapperNode };
  const winModel = { myFactory: factory as unknown };
  const win = { get: () => winModel };
  installFastUpload(win);
  const nodeFactory = win.get().myFactory as typeof factory;
  nodeFactory.createNode();
  const patched = (model.CABO as typeof cabo).createVBO as unknown as (cells: unknown, inRep: string, outRep: number, options: unknown, maps?: unknown) => number;
  return { calls, posUploads, colourUploads, patched, original: () => original, cabo: model.CABO as typeof cabo };
}

function flatInput(nTri: number) {
  const pos = new Float32Array(9 * nTri).map((_, i) => i);
  const rgba = new Uint8Array(4 * nTri);
  for (let t = 0; t < nTri; t++) rgba.set([t + 1, 2 * t + 1, 3 * t + 1, 255], 4 * t);
  const points = { getData: () => pos, getNumberOfComponents: () => 3 };
  const colors = { getData: () => rgba, getNumberOfComponents: () => 4 };
  const cells = { getNumberOfCells: () => nTri };
  return { pos, rgba, points, colors, cells };
}

describe("vtkFastUpload", () => {
  const SURFACE = 2;

  it("uploads the positions as they are and the cell colours repeated per vertex", () => {
    const s = fakeScene();
    const f = flatInput(5);
    markFlat(f.points);
    const n = s.patched(f.cells, "polys", SURFACE, { points: f.points, colors: f.colors, haveCellScalars: true, cellOffset: 0, vertexOffset: 0 }, null);
    expect(n).toBe(5);
    expect(s.original()).toBe(0);
    expect(s.posUploads).toHaveLength(1);
    expect(s.posUploads[0]?.data).toBe(f.pos);
    const vc = new Uint8Array((s.colourUploads[0]?.data as Uint32Array).buffer, (s.colourUploads[0]?.data as Uint32Array).byteOffset, 60);
    for (let t = 0; t < 5; t++) for (let v = 0; v < 3; v++) expect(Array.from(vc.subarray(4 * (3 * t + v), 4 * (3 * t + v) + 4))).toEqual(Array.from(f.rgba.subarray(4 * t, 4 * t + 4)));
    expect(s.calls["setElementCount"]).toEqual([15]);
    expect(s.calls["setStride"]).toEqual([12]);
    expect(s.calls["setColorBOStride"]).toEqual([4]);
    expect(s.calls["setIndexed"]).toEqual([false]);
    expect(s.calls["setColorComponents"]).toEqual([4]);
  });

  it("fills the selector's id maps like vtk.js (point = vertex, cell = triangle)", () => {
    const s = fakeScene();
    const f = flatInput(3);
    markFlat(f.points);
    const maps: { points: Int32Array | null; cells: Int32Array | null } = { points: null, cells: null };
    s.patched(f.cells, "polys", SURFACE, { points: f.points, colors: f.colors, haveCellScalars: true, cellOffset: 0, vertexOffset: 0 }, maps);
    expect(Array.from(maps.points as Int32Array)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8]);
    expect(Array.from(maps.cells as Int32Array)).toEqual([0, 0, 0, 1, 1, 1, 2, 2, 2]);
  });

  it("falls back to vtk.js for meshes that are not flat, with normals, or after other primitives", () => {
    const s = fakeScene();
    const f = flatInput(2);
    const base = { points: f.points, colors: f.colors, haveCellScalars: true, cellOffset: 0, vertexOffset: 0 };
    s.patched(f.cells, "polys", SURFACE, base, null); // not marked
    markFlat(f.points);
    s.patched(f.cells, "polys", SURFACE, { ...base, normals: {} }, null);
    s.patched(f.cells, "polys", SURFACE, { ...base, cellOffset: 4 }, null);
    s.patched(f.cells, "lines", SURFACE, base, null);
    s.patched(f.cells, "polys", 1, base, null); // wireframe
    s.patched(f.cells, "polys", SURFACE, base, { points: new Int32Array(1), cells: null });
    expect(s.original()).toBe(6);
    expect(s.posUploads).toHaveLength(0);
  });
});
