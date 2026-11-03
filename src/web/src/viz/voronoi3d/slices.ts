// Axis-aligned slices through the Voronoi columns: the same cut as pyvista's `grid.slice(normal, origin)` of
// `ig.voronoi_columns_to_grid` (VTK's cutter on the prisms), computed per column because cells are convex prisms with
// flat layers. Slices ignore the threshold (as `plot_voronoi_slices`).
//
// Boundary convention (VTK contouring counts a vertex ON the plane as being on the positive side; checked against
// pyvista 0.49 / VTK 9.7 on a two-column grid):
// - Z = e: column c contributes layer k with `bottom < e <= top`, i.e. depth `d = elevation[c] - e` with
//   `z[k] <= d < z[k + 1]` (design §3), when that layer's value is finite. The polygon is the cell at height e.
// - X = x0: column c contributes when `xmin < x0 <= xmax` of its polygon (a plane through the west-most vertex gives
//   nothing; through the east-most edge, that edge). The polygon cut by the line gives the segment [y_a, y_b]; each
//   finite layer gives the quad y_a..y_b x bottom..top. Y = y0 alike with the roles of x and y swapped.
// Off those boundaries the result is the same set of cells, values and areas as `grid.slice` (pyvista fans each prism
// into wedges, so its polygons are pieces of these).
import type { Voronoi3dMesh, Voronoi3dTopology } from "./geometry";
import { buildTopology, MeshWriter } from "./geometry";
import type { Voronoi3dData, Voronoi3dFloats } from "./types";

export type SliceAxis = "x" | "y" | "z";

export interface Voronoi3dSlice extends Voronoi3dMesh {
  readonly axis: SliceAxis;
  /** The value of each polygon's cell (value units). */
  readonly cellValues: Float32Array;
  /** Same as `polyColumn` (the name of the golden-test contract). */
  readonly cellColumn: Uint32Array;
}

/** A `MeshWriter` that also records the value of each polygon's cell. */
class SliceWriter extends MeshWriter {
  val: Float32Array;
  constructor(
    points: number,
    polys: number,
    private readonly topo: Voronoi3dTopology,
    private readonly values: Voronoi3dFloats,
  ) {
    super(points, polys);
    this.val = new Float32Array(Math.max(16, polys));
  }
  /** Starts the polygon of cell (c, k) with n points; returns the write index of its first point id. */
  cell(n: number, c: number, k: number): number {
    const cell = c * this.topo.nz + k;
    const f = this.nPolys;
    if (f + 1 > this.val.length) {
      const grown = new Float32Array(this.val.length * 2);
      grown.set(this.val);
      this.val = grown;
    }
    this.val[f] = this.values[cell] as number;
    return this.begin(n, this.topo.colour[cell] as number, this.topo.lut, c, k);
  }
  slice(axis: SliceAxis): Voronoi3dSlice {
    const m = this.finish();
    return { ...m, axis, cellValues: this.val.subarray(0, m.nPolys), cellColumn: m.polyColumn };
  }
}

/**
 * The slice of the columns by the plane `axis = pos`. `pos` is ABSOLUTE (easting, northing or true elevation [m]);
 * the output positions are origin-relative metres (add `meta.origin`), true elevation, like `buildVolume`.
 * Polygons face +axis (counter-clockwise seen from the positive side).
 */
export function sliceColumns(data: Voronoi3dData, axis: SliceAxis, pos: number, topology?: Voronoi3dTopology): Voronoi3dSlice {
  const topo = topology ?? buildTopology(data);
  const { nc, nz, z, elevation, finite } = topo;
  const { polyOffset, polyXy, meta } = data;
  const origin = meta.origin;
  const w = new SliceWriter(axis === "z" ? data.polyXy.length / 2 : 256, axis === "z" ? nc : 256, topo, data.values);
  if (axis === "z") {
    const e = pos - (origin[2] as number);
    for (let c = 0; c < nc; c++) {
      const d = (elevation[c] as number) - e;
      if (!(d >= (z[0] as number)) || !(d < (z[nz] as number))) continue;
      let lo = 0;
      let hi = nz; // find k with z[k] <= d < z[k+1]
      while (hi - lo > 1) {
        const mid = (lo + hi) >> 1;
        if ((z[mid] as number) <= d) lo = mid;
        else hi = mid;
      }
      let k = lo;
      while (k + 1 < nz && (z[k + 1] as number) <= d) k++; // zero-thickness layers
      if (finite[c * nz + k] === 0) continue;
      const a = polyOffset[c] as number;
      const b = polyOffset[c + 1] as number;
      const at = w.cell(b - a, c, k);
      for (let v = a; v < b; v++) w.polys[at + v - a] = w.point(polyXy[2 * v] as number, polyXy[2 * v + 1] as number, e);
    }
    return w.slice(axis);
  }
  const u = axis === "x" ? 0 : 1; // the cut coordinate
  const s = 1 - u; // the coordinate along the segment
  const p0 = pos - (origin[u] as number);
  const lowB = u === 0 ? topo.xmin : topo.ymin;
  const highB = u === 0 ? topo.xmax : topo.ymax;
  for (let c = 0; c < nc; c++) {
    if (!((lowB[c] as number) < p0 && p0 <= (highB[c] as number))) continue;
    const a = polyOffset[c] as number;
    const b = polyOffset[c + 1] as number;
    let s0 = Infinity;
    let s1 = -Infinity;
    for (let v = a; v < b; v++) {
      const nx = v + 1 < b ? v + 1 : a;
      const du = (polyXy[2 * v + u] as number) - p0;
      const dn = (polyXy[2 * nx + u] as number) - p0;
      const sv = polyXy[2 * v + s] as number;
      if (du === 0) {
        if (sv < s0) s0 = sv;
        if (sv > s1) s1 = sv;
      } else if ((du < 0 && dn > 0) || (du > 0 && dn < 0)) {
        const t = du / (du - dn);
        const sn = polyXy[2 * nx + s] as number;
        const si = sv + t * (sn - sv);
        if (si < s0) s0 = si;
        if (si > s1) s1 = si;
      }
    }
    if (!(s1 > s0)) continue;
    const elev = elevation[c] as number;
    // two points per layer boundary, shared by consecutive finite layers
    let prevA = -1;
    let prevB = -1;
    let prevK = -2;
    for (let k = 0; k < nz; k++) {
      if (finite[c * nz + k] === 0) continue;
      const top = elev - (z[k] as number);
      const bot = elev - (z[k + 1] as number);
      let ta: number;
      let tb: number;
      if (prevK === k - 1) {
        ta = prevA;
        tb = prevB;
      } else {
        ta = u === 0 ? w.point(p0, s0, top) : w.point(s0, p0, top);
        tb = u === 0 ? w.point(p0, s1, top) : w.point(s1, p0, top);
      }
      const ba = u === 0 ? w.point(p0, s0, bot) : w.point(s0, p0, bot);
      const bb = u === 0 ? w.point(p0, s1, bot) : w.point(s1, p0, bot);
      // facing +x: (y, z) counter-clockwise; facing +y: (z, x) counter-clockwise, i.e. x decreasing first
      const at = w.cell(4, c, k);
      const quad = w.polys;
      quad[at] = u === 0 ? ba : bb;
      quad[at + 1] = u === 0 ? bb : ba;
      quad[at + 2] = u === 0 ? tb : ta;
      quad[at + 3] = u === 0 ? ta : tb;
      prevA = ba;
      prevB = bb;
      prevK = k;
    }
  }
  return w.slice(axis);
}
