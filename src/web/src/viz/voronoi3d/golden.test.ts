// Golden test of the 3D tab's browser geometry against pyvista (ADR-0011, AGENT.md rule 2). The reference
// `tests/golden/voronoi3d/reference.json` (qa; see the README beside it) holds the library's Voronoi columns
// (`ig.post_to_voronoi_columns`) and what pyvista makes of `ig.voronoi_columns_to_grid`: `grid.threshold` (cells and
// total volume) and `grid.slice` (cut cells and areas). Here the same columns go through the code the view draws:
// `buildVolume` (opaque group) and `sliceColumns`.
//
// The columns are built twice:
// (a) float64: origin-relative Float64Array inputs. The mesh positions the builders write are float32 by design (the
//     vtk.js buffers), so the outputs carry float32 rounding of origin-relative metres (< 2e-5 m here).
// (b) float32: the wire path. The backend rule (`pack_voronoi` in results_io.py) subtracts `origin` in float64 and
//     rounds to float32; the bytes go through `parseVoronoi3dMeta` and `decodeVoronoi3d` as in the app.
//
// Threshold volume: `buildVolume` emits SURFACES (one top cap and one bottom cap per run of opaque layers, plus the
// lateral faces that are not culled). Its volume is taken with the divergence theorem for F = (0, 0, z):
// V = sum over faces of the integral of z * n_z, i.e. per fanned triangle the mean vertex z times its signed area
// projected on the xy plane. Vertical (lateral) faces contribute exactly zero, so the volume measures the caps the view
// draws: their layers, heights, polygons and orientation. The lateral faces are deliberately out of this integral:
// face culling keeps a face that is partly covered by a neighbour run, so the opaque surface may hold hidden
// internal faces, which do not change the picture but would bias F = (x, y, z) / 3. The opaque CELL SET is read from
// the same caps (top cap of layer k0 + bottom cap of layer k1 of a column = layers k0..k1 opaque) and compared exactly;
// `insideCells` is compared with the pyvista cell count as well. Because the volume integral does not see the
// lateral faces, a separate check asserts that every exposed lateral part of the opaque solid (a wall of an opaque
// cell not backed by an opaque cell of the neighbour across that polygon edge) is covered by an emitted face.
//
// Tolerances: relative 1e-6 (a) and 1e-4 (b) for volumes and total slice areas. A single prism's slice area also gets
// the float32 rounding slack of the output positions (perimeter x max |coordinate| x 2^-24: each coordinate moves by
// at most half an ulp). Without the slack, the y-slice quads of path (a) reach 1e-6 (a 2 m thick layer at z ~ -60 m).
import { describe, expect, it } from "vitest";
import { decodeVoronoi3d, parseVoronoi3dMeta } from "./decode";
import { buildTopology, buildVolume, type Voronoi3dMesh, type Voronoi3dTopology } from "./geometry";
import { sliceColumns } from "./slices";
import { voronoiWire, type ColumnSpec } from "./testFixtures";
import type { Voronoi3dData } from "./types";

interface Reference {
  meta: { n_soundings_in_file: number };
  columns: {
    origin: [number, number, number];
    sounding: number[];
    xy: [number, number][];
    elevation: number[];
    poly_offset: number[];
    poly_xy: [number, number][];
    z: number[];
    iz: number[];
    values: (number | null)[][];
    log: boolean;
    clim: [number, number];
  };
  threshold_cases: { name: string; range: [number, number]; cells: [number, number][]; n_cells: number; volume: number }[];
  slice_cases: { normal: "x" | "y" | "z"; pos: number; cells: [number, number, number][]; n_cells: number; total_area: number }[];
}

// No @types/node in this package: reach node's fs, path and url through `process.getBuiltinModule` (Node >= 22.3).
// The path is resolved from this file (not with `new URL(rel, import.meta.url)`, which Vite rewrites as an asset).
interface NodeModules {
  "node:fs": { readFileSync(path: string, encoding: "utf8"): string };
  "node:path": { resolve(...parts: string[]): string; dirname(path: string): string };
  "node:url": { fileURLToPath(url: string): string };
}
const node = <K extends keyof NodeModules>(id: K): NodeModules[K] =>
  (globalThis as unknown as { process: { getBuiltinModule(id: K): NodeModules[K] } }).process.getBuiltinModule(id);
const HERE = node("node:path").dirname(node("node:url").fileURLToPath(import.meta.url));
const REFERENCE = node("node:path").resolve(HERE, "../../../../../tests/golden/voronoi3d/reference.json");
const ref = JSON.parse(node("node:fs").readFileSync(REFERENCE, "utf8")) as Reference;

/** (b) The wire path: origin-relative float64 -> float32 blocks -> `parseVoronoi3dMeta` + `decodeVoronoi3d`. */
function float32Data(): Voronoi3dData {
  const c = ref.columns;
  const [ox, oy, oz] = c.origin;
  const columns: ColumnSpec[] = c.sounding.map((sounding, i) => {
    const poly: [number, number][] = [];
    for (let v = c.poly_offset[i] as number; v < (c.poly_offset[i + 1] as number); v++) {
      const [x, y] = c.poly_xy[v] as [number, number];
      poly.push([x - ox, y - oy]);
    }
    const [x, y] = c.xy[i] as [number, number];
    return {
      poly,
      elevation: (c.elevation[i] as number) - oz,
      values: (c.values[i] as (number | null)[]).map((v) => (v === null ? Number.NaN : v)),
      sounding,
      xy: [x - ox, y - oy],
    };
  });
  const { meta, body } = voronoiWire({ columns, z: c.z, origin: c.origin, clim: c.clim, log: c.log, nSoundings: ref.meta.n_soundings_in_file });
  return decodeVoronoi3d(parseVoronoi3dMeta(JSON.stringify(meta)), body);
}

/** (a) The same columns in float64 (origin subtracted in float64, never rounded to float32). */
function float64Data(wire: Voronoi3dData): Voronoi3dData {
  const c = ref.columns;
  const [ox, oy, oz] = c.origin;
  return {
    meta: wire.meta,
    xy: Float64Array.from(c.xy.flatMap(([x, y]) => [x - ox, y - oy])),
    elevation: Float64Array.from(c.elevation, (e) => e - oz),
    polyOffset: Uint32Array.from(c.poly_offset),
    polyXy: Float64Array.from(c.poly_xy.flatMap(([x, y]) => [x - ox, y - oy])),
    values: Float64Array.from(c.values.flat(), (v) => (v === null ? Number.NaN : v)),
    sounding: Uint32Array.from(c.sounding),
  };
}

interface Face {
  column: number;
  layer: number;
  pts: [number, number, number][];
}

function faces(m: Voronoi3dMesh): Face[] {
  const out: Face[] = [];
  let i = 0;
  for (let f = 0; f < m.nPolys; f++) {
    const n = m.polys[i] as number;
    const pts: [number, number, number][] = [];
    for (let j = 0; j < n; j++) {
      const p = m.polys[i + 1 + j] as number;
      pts.push([m.positions[3 * p] as number, m.positions[3 * p + 1] as number, m.positions[3 * p + 2] as number]);
    }
    out.push({ column: m.polyColumn[f] as number, layer: m.polyLayer[f] as number, pts });
    i += n + 1;
  }
  return out;
}

/** Signed area of the face projected on the xy plane (> 0: counter-clockwise seen from above). */
function projectedArea(pts: [number, number, number][]): number {
  let a = 0;
  for (let j = 0; j < pts.length; j++) {
    const p = pts[j] as [number, number, number];
    const q = pts[(j + 1) % pts.length] as [number, number, number];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a / 2;
}

/** Area of a planar polygon in 3D (Newell). */
function area3d(pts: [number, number, number][]): number {
  let nx = 0;
  let ny = 0;
  let nz = 0;
  for (let j = 0; j < pts.length; j++) {
    const p = pts[j] as [number, number, number];
    const q = pts[(j + 1) % pts.length] as [number, number, number];
    nx += (p[1] - q[1]) * (p[2] + q[2]);
    ny += (p[2] - q[2]) * (p[0] + q[0]);
    nz += (p[0] - q[0]) * (p[1] + q[1]);
  }
  return Math.hypot(nx, ny, nz) / 2;
}

/** Bound of the area change when every coordinate is rounded to float32 (half an ulp <= |v| * 2^-24). */
function f32Slack(pts: [number, number, number][]): number {
  let perimeter = 0;
  let big = 0;
  for (let j = 0; j < pts.length; j++) {
    const p = pts[j] as [number, number, number];
    const q = pts[(j + 1) % pts.length] as [number, number, number];
    perimeter += Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]);
    big = Math.max(big, Math.abs(p[0]), Math.abs(p[1]), Math.abs(p[2]));
  }
  return 2 * perimeter * big * 2 ** -24;
}

/** Divergence theorem with F = (0, 0, z): per fanned triangle, mean vertex z times projected signed area. */
function zFluxVolume(fs: Face[]): number {
  let v = 0;
  for (const f of fs) {
    const [p0] = f.pts as [[number, number, number]];
    for (let j = 1; j + 1 < f.pts.length; j++) {
      const p1 = f.pts[j] as [number, number, number];
      const p2 = f.pts[j + 1] as [number, number, number];
      const a = ((p1[0] - p0[0]) * (p2[1] - p0[1]) - (p2[0] - p0[0]) * (p1[1] - p0[1])) / 2;
      v += ((p0[2] + p1[2] + p2[2]) / 3) * a;
    }
  }
  return v;
}

const isCap = (f: Face): boolean => f.pts.every((p) => p[2] === f.pts[0]?.[2]);

/** The opaque cells as the caps draw them: per column, top cap of layer k0 + next bottom cap of layer k1 = k0..k1. */
function cellsFromCaps(fs: Face[]): string[] {
  const tops = new Map<number, number[]>();
  const bottoms = new Map<number, number[]>();
  for (const f of fs) {
    if (!isCap(f)) continue;
    const up = projectedArea(f.pts) > 0;
    const m = up ? tops : bottoms;
    m.set(f.column, [...(m.get(f.column) ?? []), f.layer]);
  }
  const out: string[] = [];
  for (const [column, ts] of tops) {
    const t = [...ts].sort((p, q) => p - q);
    const b = [...(bottoms.get(column) ?? [])].sort((p, q) => p - q);
    expect(b.length, `column ${column}: one bottom cap per top cap`).toBe(t.length);
    t.forEach((k0, r) => {
      const k1 = b[r] as number;
      expect(k1 >= k0 && (r + 1 >= t.length || k1 < (t[r + 1] as number)), `column ${column}: runs`).toBe(true);
      for (let k = k0; k <= k1; k++) out.push(`${column},${k}`);
    });
  }
  for (const column of bottoms.keys()) expect(tops.has(column), `column ${column}: bottom cap without top cap`).toBe(true);
  return out.sort();
}

const key = (c: number, k: number): string => `${c},${k}`;

/**
 * Exposed lateral walls of the opaque cells that no emitted face covers, as "column,layer,vertex" (sampled at 39
 * heights per wall). A wall point is exposed when the column across that polygon edge has no opaque cell at that
 * height (or there is no neighbour). Lateral quads are written [bottom p, bottom q, top q, top p] for the edge p -> q,
 * so a face belongs to the edge whose start vertex is its first point (float32, as the mesh stores it).
 */
function uncoveredWalls(data: Voronoi3dData, topo: Voronoi3dTopology, inside: Set<string>, fs: Face[]): string[] {
  const { z, nz, elevation, neighbour } = topo;
  const drawn = new Map<string, [number, number][]>();
  for (const f of fs) {
    if (isCap(f)) continue;
    const zs = f.pts.map((p) => p[2]);
    const [px, py] = f.pts[0] as [number, number, number];
    const id = `${f.column}|${px}|${py}`;
    drawn.set(id, [...(drawn.get(id) ?? []), [Math.min(...zs), Math.max(...zs)]]);
  }
  const opaqueAt = (c: number, h: number): boolean => {
    const d = (elevation[c] as number) - h;
    for (let k = 0; k < nz; k++) if ((z[k] as number) <= d && d < (z[k + 1] as number)) return inside.has(key(c, k));
    return false;
  };
  const out: string[] = [];
  for (let c = 0; c < topo.nc; c++) {
    const e = elevation[c] as number;
    for (let p = data.polyOffset[c] as number; p < (data.polyOffset[c + 1] as number); p++) {
      const nb = neighbour[p] as number;
      const wall = drawn.get(`${c}|${Math.fround(data.polyXy[2 * p] as number)}|${Math.fround(data.polyXy[2 * p + 1] as number)}`) ?? [];
      for (let k = 0; k < nz; k++) {
        if (!inside.has(key(c, k))) continue;
        const top = e - (z[k] as number);
        const bot = e - (z[k + 1] as number);
        for (let i = 1; i < 40; i++) {
          const h = bot + ((top - bot) * i) / 40;
          if (nb >= 0 && opaqueAt(nb, h)) continue;
          if (!wall.some(([lo, hi]) => lo - 1e-4 <= h && h <= hi + 1e-4)) {
            out.push(`${c},${k},${p}`);
            break;
          }
        }
      }
    }
  }
  return out;
}
const relErr = (got: number, want: number): number => Math.abs(got - want) / Math.abs(want);

const WIRE = float32Data();
const PATHS: [string, Voronoi3dData, number][] = [
  ["float64", float64Data(WIRE), 1e-6],
  ["float32 wire", WIRE, 1e-4],
];

describe.each(PATHS)("voronoi3d golden vs pyvista (%s)", (_name, data, tol) => {
  const topo = buildTopology(data);

  it("has the reference's columns", () => {
    expect(data.meta.n_columns).toBe(ref.columns.sounding.length);
    expect(Array.from(data.sounding)).toEqual(ref.columns.sounding);
    let finite = 0;
    for (let i = 0; i < data.values.length; i++) if (Number.isFinite(data.values[i])) finite++;
    expect(finite).toBe(ref.threshold_cases.find((t) => t.name === "all_clim")?.n_cells);
  });

  it.each(ref.threshold_cases)("threshold $name: opaque cells and volume (grid.threshold)", (tc) => {
    const vol = buildVolume(data, tc.range, { topology: topo });
    expect(vol.insideCells).toBe(tc.n_cells);
    const fs = faces(vol.inside);
    expect(cellsFromCaps(fs)).toEqual(tc.cells.map(([c, k]) => key(c, k)).sort());
    const v = zFluxVolume(fs);
    if (tc.volume === 0) expect(vol.inside.nPolys).toBe(0);
    else expect(relErr(v, tc.volume)).toBeLessThan(tol);
  });

  it.each(ref.threshold_cases)("threshold $name: every exposed wall of the opaque solid is drawn", (tc) => {
    const inside = new Set(tc.cells.map(([c, k]) => key(c, k)));
    const fs = faces(buildVolume(data, tc.range, { topology: topo }).inside);
    expect(uncoveredWalls(data, topo, inside, fs)).toEqual([]);
  });

  it.each(ref.slice_cases)("slice $normal = $pos: cut cells and areas (grid.slice)", (sc) => {
    const s = sliceColumns(data, sc.normal, sc.pos, topo);
    const got = new Map<string, number>();
    const slack = new Map<string, number>();
    faces(s).forEach((f) => {
      const k = key(f.column, f.layer);
      expect(got.has(k), `one polygon per prism (${k})`).toBe(false);
      got.set(k, area3d(f.pts));
      slack.set(k, f32Slack(f.pts));
    });
    expect([...got.keys()].sort()).toEqual(sc.cells.map(([c, k]) => key(c, k)).sort());
    let total = 0;
    for (const [c, k, a] of sc.cells) {
      const g = got.get(key(c, k)) as number;
      expect(Math.abs(g - a), `area of prism ${key(c, k)}`).toBeLessThan(tol * a + (slack.get(key(c, k)) as number));
      total += g;
    }
    expect(relErr(total, sc.total_area)).toBeLessThan(tol);
  });
});
