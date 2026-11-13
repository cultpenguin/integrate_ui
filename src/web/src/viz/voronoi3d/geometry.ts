// Prism geometry of the Voronoi columns (Tier 2: geometry of already-computed arrays, no science). Pure TS, no vtk.
//
// The library's grid (`ig.voronoi_columns_to_grid`) has one prism per finite layer cell: the column's convex cell
// polygon extruded from `elevation[c] - z[k]` (top) down to `elevation[c] - z[k + 1]` (bottom). `plot_voronoi_3d`
// draws the cells with `lo <= value <= hi` opaque and the others with opacity `opacity_out`. `buildVolume` makes
// the SURFACES of those two groups, with exactly the same cells and per-cell colours, but far fewer faces:
//
// 1. Caps. Consecutive layers of a column in the same group form a run; a run gets one top cap (at the top of its
//    first layer) and one bottom cap (at the bottom of its last layer). Caps between two layers of a run are interior
//    and are not emitted. Where an inside run meets an outside run, both caps exist (opaque and transparent side).
// 2. Lateral faces. Colours change per layer, so lateral faces stay one quad per layer and edge (as in pyvista), but a
//    face is CULLED when the neighbouring column across that polygon edge covers it completely with cells of the
//    same group: the face then lies between two cells of one group and is interior to that group's solid. Neighbours
//    are found by exact edge matching (the same two float32 vertices in reverse order; Voronoi cells share their
//    edges). Edges that do not match exactly (clipped by `r_max`, the hull) are never culled.
//    Opaque group: culling is exact (the face can not be seen from outside the solid). Transparent group: the
//    walls between two transparent cells are left out, so the transparent shell shows the boundary of the outside
//    region instead of pyvista's stack of internal walls (which, at opacity 0.05, turns opaque after ~50 columns
//    and costs ~12 triangles per cell). That is the one deliberate visual difference to `plot_voronoi_3d`.
//
// 3. Uncertainty levels (design §3.1, an app display option). With `levels` (one byte per cell, the quantised u of
//    `uncertaintyLevels`), the inside group is split into K groups, one per level j (drawn opacity 1 - s j / (K - 1),
//    one actor each); the outside group is unchanged. Caps and lateral faces follow exactly the rules above with
//    "group" = level: a face is emitted only between cells of different groups (both sides), so the opaque level keeps
//    the exact culling and a translucent level shows the boundary of its region, not its internal walls (the
//    difference to pyvista of point 2, extended to the levels). Without `levels`, or when every inside cell is on level
//    0, the output is the two-group output, triangle for triangle (the goldens are unaffected).
//
// Without culling the faces would be ~2 x edges triangles per cell (~12 for hexagon-like cells): 12 M triangles for
// 1 M cells. With it, a smooth field keeps the hull, the terrain steps and the group boundaries only (see the
// numbers in geometry.test.ts). A texture-coordinate scheme (one lateral quad per run, colour looked up per depth in
// the fragment shader) would also be exact, but needs a custom vtk.js shader and a texture per column; culling keeps
// stock vtk.js, direct RGB cell colours (exactly the LUT) and a plain cell -> (column, layer) map for picking.
//
// Output faces are planar convex polygons (lateral quads, cap polygons) in a VTK cell array `[n, i0, .., i(n-1), ...]`;
// vtk.js renders them as triangle fans from the first vertex, so `nTriangles = sum(n - 2)`. Faces are counter-
// clockwise seen from outside. Coordinates are origin-relative metres, z is the true (not exaggerated) elevation.
import { lutRgb, voronoi3dColourIndex } from "./colour";
import type { Voronoi3dData } from "./types";
import { UNCERTAINTY_LEVELS } from "./uncertainty";

/** Per-data precomputation shared by the volume, the slices and picking (built once per fetched model). */
export interface Voronoi3dTopology {
  readonly nc: number;
  readonly nz: number;
  /** Layer depths `meta.z` (n_layers + 1). */
  readonly z: Float64Array;
  /** Surface elevation of each column, origin-relative. */
  readonly elevation: Float64Array;
  /** Per polygon vertex v: the column across the edge v -> next(v) of the same polygon, or -1. */
  readonly neighbour: Int32Array;
  /** Per cell (c * nz + k): 1 when the value is finite (the cell exists). */
  readonly finite: Uint8Array;
  /** Per cell: LUT index 0..255 (0 for absent cells). */
  readonly colour: Uint8Array;
  /** `meta.lut` as 256 x RGB. */
  readonly lut: Uint8Array;
  /** Per column: horizontal bounds of its polygon (origin-relative). */
  readonly xmin: Float64Array;
  readonly xmax: Float64Array;
  readonly ymin: Float64Array;
  readonly ymax: Float64Array;
  /** Per column: first and last finite layer (-1 when none: cannot happen for library output). */
  readonly firstLayer: Int32Array;
  readonly lastLayer: Int32Array;
}

const EMPTY_KEY = -1;

function mix(h: number, v: number): number {
  h = Math.imul(h ^ v, 0x9e3779b1);
  return (h ^ (h >>> 15)) | 0;
}

/** Float32 bit pattern with -0 folded onto +0 (equal coordinates must give equal keys). */
const bitsOf = (bits: Uint32Array, i: number): number => {
  const b = bits[i] as number;
  return b === 0x80000000 ? 0 : b;
};

/** Neighbour column across each polygon edge, by exact matching of reversed directed edges (open addressing). */
function edgeNeighbours(data: Voronoi3dData): Int32Array {
  const { polyOffset, polyXy } = data;
  const nc = data.meta.n_columns;
  const nv = polyXy.length / 2;
  // float32 bit patterns; float64 input is rounded first (vertices equal in float64 stay equal)
  const f32 = polyXy instanceof Float32Array ? polyXy : Float32Array.from(polyXy);
  const bits = new Uint32Array(f32.buffer, f32.byteOffset, f32.length);
  const next = new Uint32Array(nv);
  const owner = new Uint32Array(nv);
  for (let c = 0; c < nc; c++) {
    const a = polyOffset[c] as number;
    const b = polyOffset[c + 1] as number;
    for (let v = a; v < b; v++) {
      next[v] = v + 1 < b ? v + 1 : a;
      owner[v] = c;
    }
  }
  let size = 1;
  while (size < 2 * nv) size <<= 1;
  const mask = size - 1;
  const table = new Int32Array(size).fill(EMPTY_KEY);
  const hash = (p: number, q: number): number =>
    mix(mix(mix(mix(0x2545f491, bitsOf(bits, 2 * p)), bitsOf(bits, 2 * p + 1)), bitsOf(bits, 2 * q)), bitsOf(bits, 2 * q + 1)) & mask;
  const same = (p: number, q: number): boolean => bitsOf(bits, 2 * p) === bitsOf(bits, 2 * q) && bitsOf(bits, 2 * p + 1) === bitsOf(bits, 2 * q + 1);
  for (let v = 0; v < nv; v++) {
    let h = hash(v, next[v] as number);
    while (table[h] !== EMPTY_KEY) h = (h + 1) & mask;
    table[h] = v;
  }
  const out = new Int32Array(nv).fill(-1);
  for (let v = 0; v < nv; v++) {
    const p = v;
    const q = next[v] as number;
    let h = hash(q, p);
    for (;;) {
      const w = table[h] as number;
      if (w === EMPTY_KEY) break;
      if (same(w, q) && same(next[w] as number, p) && owner[w] !== owner[v]) {
        out[v] = owner[w] as number;
        break;
      }
      h = (h + 1) & mask;
    }
  }
  return out;
}

export function buildTopology(data: Voronoi3dData): Voronoi3dTopology {
  const { meta, values, polyOffset, polyXy } = data;
  const nc = meta.n_columns;
  const nz = meta.n_layers;
  const finite = new Uint8Array(nc * nz);
  const colour = new Uint8Array(nc * nz);
  const firstLayer = new Int32Array(nc).fill(-1);
  const lastLayer = new Int32Array(nc).fill(-1);
  for (let c = 0; c < nc; c++) {
    for (let k = 0; k < nz; k++) {
      const i = c * nz + k;
      const v = values[i] as number;
      if (!Number.isFinite(v)) continue;
      finite[i] = 1;
      colour[i] = voronoi3dColourIndex(meta, v);
      if (firstLayer[c] === -1) firstLayer[c] = k;
      lastLayer[c] = k;
    }
  }
  const xmin = new Float64Array(nc);
  const xmax = new Float64Array(nc);
  const ymin = new Float64Array(nc);
  const ymax = new Float64Array(nc);
  for (let c = 0; c < nc; c++) {
    let x0 = Infinity;
    let x1 = -Infinity;
    let y0 = Infinity;
    let y1 = -Infinity;
    for (let v = polyOffset[c] as number, b = polyOffset[c + 1] as number; v < b; v++) {
      const x = polyXy[2 * v] as number;
      const y = polyXy[2 * v + 1] as number;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
    xmin[c] = x0;
    xmax[c] = x1;
    ymin[c] = y0;
    ymax[c] = y1;
  }
  return {
    nc,
    nz,
    z: Float64Array.from(meta.z),
    elevation: Float64Array.from(data.elevation),
    neighbour: edgeNeighbours(data),
    finite,
    colour,
    lut: lutRgb(meta),
    xmin,
    xmax,
    ymin,
    ymax,
    firstLayer,
    lastLayer,
  };
}

/** A face mesh (one group of the volume, or a slice). */
export interface Voronoi3dMesh {
  /** x, y, z per point; origin-relative metres, true elevation. */
  readonly positions: Float32Array;
  /** VTK cell array of convex planar polygons: `[n, i0, .., i(n-1), n, ...]`. */
  readonly polys: Uint32Array;
  readonly nPoints: number;
  readonly nPolys: number;
  /** Triangles when each polygon is fanned (sum of n - 2). */
  readonly nTriangles: number;
  /** RGB per polygon, exactly `meta.lut` of the cell's value. */
  readonly colours: Uint8Array;
  /** Column and layer of each polygon (picking, hover). */
  readonly polyColumn: Uint32Array;
  readonly polyLayer: Uint32Array;
}

/** Growable typed buffers (amortised doubling), trimmed to views at the end. */
export class MeshWriter {
  pos: Float32Array;
  polys: Uint32Array;
  rgb: Uint8Array;
  col: Uint32Array;
  lay: Uint32Array;
  nPoints = 0;
  nPolysLen = 0;
  nPolys = 0;
  nTriangles = 0;
  constructor(points: number, polys: number) {
    this.pos = new Float32Array(Math.max(16, points) * 3);
    this.polys = new Uint32Array(Math.max(16, polys) * 5);
    this.rgb = new Uint8Array(Math.max(16, polys) * 3);
    this.col = new Uint32Array(Math.max(16, polys));
    this.lay = new Uint32Array(Math.max(16, polys));
  }
  point(x: number, y: number, z: number): number {
    let p = this.pos;
    const i = this.nPoints * 3;
    if (i + 3 > p.length) {
      const grown = new Float32Array(p.length * 2);
      grown.set(p);
      this.pos = p = grown;
    }
    p[i] = x;
    p[i + 1] = y;
    p[i + 2] = z;
    return this.nPoints++;
  }
  /** Starts a polygon of n points; returns the write index of its first point id. */
  begin(n: number, rgbIndex: number, lut: Uint8Array, column: number, layer: number): number {
    if (this.nPolysLen + n + 1 > this.polys.length) {
      const grown = new Uint32Array(Math.max(this.polys.length * 2, this.nPolysLen + n + 1));
      grown.set(this.polys);
      this.polys = grown;
    }
    if (this.nPolys + 1 > this.col.length) {
      const m = this.col.length * 2;
      const rgb = new Uint8Array(m * 3);
      rgb.set(this.rgb);
      this.rgb = rgb;
      const col = new Uint32Array(m);
      col.set(this.col);
      this.col = col;
      const lay = new Uint32Array(m);
      lay.set(this.lay);
      this.lay = lay;
    }
    const f = this.nPolys;
    this.rgb[3 * f] = lut[3 * rgbIndex] as number;
    this.rgb[3 * f + 1] = lut[3 * rgbIndex + 1] as number;
    this.rgb[3 * f + 2] = lut[3 * rgbIndex + 2] as number;
    this.col[f] = column;
    this.lay[f] = layer;
    this.nPolys++;
    this.nTriangles += n - 2;
    this.polys[this.nPolysLen] = n;
    const at = this.nPolysLen + 1;
    this.nPolysLen += n + 1;
    return at;
  }
  finish(): Voronoi3dMesh {
    return {
      positions: this.pos.subarray(0, this.nPoints * 3),
      polys: this.polys.subarray(0, this.nPolysLen),
      nPoints: this.nPoints,
      nPolys: this.nPolys,
      nTriangles: this.nTriangles,
      colours: this.rgb.subarray(0, this.nPolys * 3),
      polyColumn: this.col.subarray(0, this.nPolys),
      polyLayer: this.lay.subarray(0, this.nPolys),
    };
  }
}

export interface Voronoi3dVolume {
  /** Surface of the cells with `lo <= value <= hi` (drawn opaque); with `levels`, of the inside cells on level 0. */
  readonly inside: Voronoi3dMesh;
  /** Per level j: the surface of the inside cells on that level (`levels[0] === inside`); `[inside]` without `levels`. */
  readonly levels: readonly Voronoi3dMesh[];
  /** Inside cells per level (sums to `insideCells`). */
  readonly levelCells: readonly number[];
  /** Surface of the other finite cells (drawn with `opacity_out`); empty when `outside: false`. */
  readonly outside: Voronoi3dMesh;
  /** Number of finite cells in each group (equals pyvista's `grid.threshold(...)` / `invert=True` cell counts / wedges per prism). */
  readonly insideCells: number;
  readonly outsideCells: number;
}

export interface BuildVolumeOptions {
  /** Reuse a topology built by `buildTopology` (else one is built). */
  readonly topology?: Voronoi3dTopology;
  /** Build the outside group (default true; false when `opacity_out` is 0). */
  readonly outside?: boolean;
  /** Throw `VolumeTooLargeError` above this many triangles in total (default 20 M). */
  readonly maxTriangles?: number;
  /**
   * Per cell (`c * nz + k`): the uncertainty level 0..nLevels-1 of an inside cell (`uncertaintyLevels`, design §3.1);
   * null / absent: one inside group (the option is off or its strength is 0).
   */
  readonly levels?: Uint8Array | null;
  /** Number of levels K of `levels` (default `UNCERTAINTY_LEVELS`). */
  readonly nLevels?: number;
}

export class VolumeTooLargeError extends Error {
  constructor() {
    super("too many faces to draw");
    this.name = "VolumeTooLargeError";
  }
}

/** Height tolerance [m] of the coverage test (heights are float64 sums of float32 inputs). */
const EPS = 1e-6;

/**
 * Surfaces of the inside group (`lo <= value <= hi`, inclusive, value units) and the outside group of the finite
 * cells. NaN cells are absent. See the header of this file for what is emitted.
 */
export function buildVolume(data: Voronoi3dData, threshold: readonly [number, number], options: BuildVolumeOptions = {}): Voronoi3dVolume {
  const topo = options.topology ?? buildTopology(data);
  const wantOutside = options.outside ?? true;
  const maxTriangles = options.maxTriangles ?? 20_000_000;
  const { nc, nz, z, elevation, neighbour, finite, colour, lut } = topo;
  const { polyOffset, polyXy, values } = data;
  const lo = Math.min(threshold[0], threshold[1]);
  const hi = Math.max(threshold[0], threshold[1]);
  const levels = options.levels ?? null;
  const nLevels = levels === null ? 1 : Math.max(1, Math.min(253, Math.floor(options.nLevels ?? UNCERTAINTY_LEVELS)));
  if (levels !== null && levels.length !== nc * nz) throw new RangeError("levels: one byte per cell");

  // group per cell: 0 absent, 1..K inside level 0..K-1, K + 1 outside (K + 2 = outside but not built: treated like
  // absent for faces). Without levels K = 1: 1 inside, 2 outside, 3 not built.
  const OUT = nLevels + 1;
  const NOT_BUILT = nLevels + 2;
  const group = new Uint8Array(nc * nz);
  const groupCells = new Array<number>(nLevels + 1).fill(0);
  let insideCells = 0;
  let outsideCells = 0;
  for (let i = 0; i < nc * nz; i++) {
    if (finite[i] === 0) continue;
    const v = values[i] as number;
    if (v >= lo && v <= hi) {
      const j = levels === null ? 0 : Math.min(nLevels - 1, levels[i] as number);
      group[i] = 1 + j;
      groupCells[j] = (groupCells[j] as number) + 1;
      insideCells++;
    } else {
      group[i] = wantOutside ? OUT : NOT_BUILT;
      outsideCells++;
    }
  }
  // exclusive end layer of the run containing each cell
  const runEnd = new Uint16Array(nc * nz);
  for (let c = 0; c < nc; c++) {
    const base = c * nz;
    runEnd[base + nz - 1] = nz;
    for (let k = nz - 2; k >= 0; k--) runEnd[base + k] = group[base + k] === group[base + k + 1] ? (runEnd[base + k + 1] as number) : k + 1;
  }

  // capacity guesses (they grow when needed): about one face and two points per cell, as measured on smooth fields
  groupCells[nLevels] = wantOutside ? outsideCells : 0;
  const writers: MeshWriter[] = groupCells.map((n) => new MeshWriter(2 * n + 64, n + 64));
  const check = (): void => {
    let t = 0;
    for (const w of writers) t += w.nTriangles;
    if (t > maxTriangles) throw new VolumeTooLargeError();
  };

  for (let c = 0; c < nc; c++) {
    const base = c * nz;
    const a = polyOffset[c] as number;
    const b = polyOffset[c + 1] as number;
    const n = b - a;
    const elev = elevation[c] as number;
    // caps
    for (let k = 0; k < nz; k++) {
      const g = group[base + k] as number;
      if (g === 0 || g > OUT) continue;
      const w = writers[g - 1] as MeshWriter;
      if (k === 0 || group[base + k - 1] !== g) {
        const h = elev - (z[k] as number);
        const at = w.begin(n, colour[base + k] as number, lut, c, k);
        for (let j = 0; j < n; j++) w.polys[at + j] = w.point(polyXy[2 * (a + j)] as number, polyXy[2 * (a + j) + 1] as number, h);
      }
      if (k === nz - 1 || group[base + k + 1] !== g) {
        const h = elev - (z[k + 1] as number);
        const at = w.begin(n, colour[base + k] as number, lut, c, k);
        for (let j = 0; j < n; j++) w.polys[at + j] = w.point(polyXy[2 * (b - 1 - j)] as number, polyXy[2 * (b - 1 - j) + 1] as number, h);
      }
    }
    // lateral faces, edge by edge
    for (let p = a; p < b; p++) {
      const q = p + 1 < b ? p + 1 : a;
      const px = polyXy[2 * p] as number;
      const py = polyXy[2 * p + 1] as number;
      const qx = polyXy[2 * q] as number;
      const qy = polyXy[2 * q + 1] as number;
      const nb = neighbour[p] as number;
      const nbBase = nb * nz;
      const delta = nb >= 0 ? (elevation[nb] as number) - elev : 0;
      let kb = 0;
      let prevGroup = 0;
      let prevP = 0;
      let prevQ = 0;
      for (let k = 0; k < nz; k++) {
        const g = group[base + k] as number;
        if (g === 0 || g > OUT) {
          prevGroup = 0;
          continue;
        }
        if (nb >= 0) {
          // depth in the neighbour of this face's top; the neighbour layer kb holds it (z[kb] <= dB < z[kb+1])
          const dB = delta + (z[k] as number);
          if (dB >= (z[0] as number) - EPS) {
            while (kb < nz && (z[kb + 1] as number) <= dB + EPS) kb++;
            if (kb < nz && group[nbBase + kb] === g) {
              // covered when the neighbour's run reaches down to this face's bottom
              const limit = (z[runEnd[nbBase + kb] as number] as number) - delta + EPS; // the run's bottom, as a depth of this column
              if ((z[k + 1] as number) <= limit) {
                // skip the following layers of this column's run that the same neighbour run also covers
                const aEnd = runEnd[base + k] as number;
                while (k + 1 < aEnd && (z[k + 2] as number) <= limit) k++;
                prevGroup = 0;
                continue;
              }
            }
          }
        }
        const w = writers[g - 1] as MeshWriter;
        const top = elev - (z[k] as number);
        const bot = elev - (z[k + 1] as number);
        let tp: number;
        let tq: number;
        if (prevGroup === g) {
          tp = prevP;
          tq = prevQ;
        } else {
          tp = w.point(px, py, top);
          tq = w.point(qx, qy, top);
        }
        const bp = w.point(px, py, bot);
        const bq = w.point(qx, qy, bot);
        const at = w.begin(4, colour[base + k] as number, lut, c, k);
        w.polys[at] = bp;
        w.polys[at + 1] = bq;
        w.polys[at + 2] = tq;
        w.polys[at + 3] = tp;
        prevGroup = g;
        prevP = bp;
        prevQ = bq;
      }
    }
    if ((c & 255) === 255) check();
  }
  check();
  const meshes = writers.map((w) => w.finish());
  const levelMeshes = meshes.slice(0, nLevels);
  return {
    inside: levelMeshes[0] as Voronoi3dMesh,
    levels: levelMeshes,
    levelCells: groupCells.slice(0, nLevels),
    outside: meshes[nLevels] as Voronoi3dMesh,
    insideCells,
    outsideCells,
  };
}

/** Top and bottom (origin-relative, true elevation) of a column's finite layers, or null. */
export function columnExtent(topo: Voronoi3dTopology, c: number): [number, number] | null {
  const k0 = topo.firstLayer[c] ?? -1;
  const k1 = topo.lastLayer[c] ?? -1;
  if (k0 < 0 || k1 < 0) return null;
  const e = topo.elevation[c] as number;
  return [e - (topo.z[k0] as number), e - (topo.z[k1 + 1] as number)];
}
