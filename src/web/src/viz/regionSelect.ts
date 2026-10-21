// Region membership on the CPU: which map points lie inside a freehand polygon or a box, and how a new
// selection combines with the existing region. Pure functions over the arrays of `prepareMap` and the
// picking grid (candidates come from the grid cells under the polygon's bounding box, and the edges are
// bucketed by grid row, so a point is tested against the few edges that cross its row, not all of them).
import type { GridIndex } from "./gridIndex";
import { clearRegion, setRegion } from "./selection";

export type CombineMode = "replace" | "add" | "subtract";

/** Twice the signed area of the polygon (flat `[x, y, ...]`, `n` vertices). */
export function polygonArea2(poly: ArrayLike<number>, n: number): number {
  let a = 0;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    a += (poly[2 * j] as number) * (poly[2 * i + 1] as number) - (poly[2 * i] as number) * (poly[2 * j + 1] as number);
  }
  return a;
}

/**
 * A polygon that can select anything: at least 3 finite vertices that are not all on one line. (The signed area is
 * no test: a figure of eight has area 0 and still encloses two lobes.)
 */
export function isUsablePolygon(poly: ArrayLike<number>, n: number): boolean {
  if (n < 3) return false;
  for (let i = 0; i < 2 * n; i++) if (!Number.isFinite(poly[i] as number)) return false;
  const x0 = poly[0] as number;
  const y0 = poly[1] as number;
  let dx = 0;
  let dy = 0;
  let k = 1;
  for (; k < n; k++) {
    dx = (poly[2 * k] as number) - x0;
    dy = (poly[2 * k + 1] as number) - y0;
    if (dx !== 0 || dy !== 0) break;
  }
  for (k++; k < n; k++) {
    if (dx * ((poly[2 * k + 1] as number) - y0) - dy * ((poly[2 * k] as number) - x0) !== 0) return true;
  }
  return false;
}

/**
 * Even-odd test of one point. An edge counts when it straddles the point's y with the half-open rule
 * `(yi > y) !== (yj > y)`, and the point is left of its crossing: a point exactly on an edge is decided the same way
 * every time (inside on lower and left edges, outside on upper and right ones), and a vertex is never counted twice.
 */
export function pointInPolygon(poly: ArrayLike<number>, n: number, x: number, y: number): boolean {
  let inside = false;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = poly[2 * i] as number;
    const yi = poly[2 * i + 1] as number;
    const xj = poly[2 * j] as number;
    const yj = poly[2 * j + 1] as number;
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

export interface MaskResult {
  /** Points marked in `out` by this call. */
  count: number;
}

const rowOf = (g: GridIndex, v: number): number => Math.min(g.ny - 1, Math.max(0, Math.floor((v - g.minY) / g.cell)));
const colOf = (g: GridIndex, v: number): number => Math.min(g.nx - 1, Math.max(0, Math.floor((v - g.minX) / g.cell)));

/**
 * Marks in `out` (zeroed by the caller, length = number of points) every indexed point inside the polygon `poly`
 * (flat world coordinates, `n` vertices; open: the closing edge is implied). Self-intersecting polygons follow the
 * even-odd rule (a lobe that is crossed an even number of times is outside). Returns the number marked.
 */
export function polygonMask(poly: ArrayLike<number>, n: number, g: GridIndex, wx: Float32Array, wy: Float32Array, out: Uint8Array): number {
  if (!isUsablePolygon(poly, n) || g.count === 0) return 0;
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < n; i++) {
    const x = poly[2 * i] as number;
    const y = poly[2 * i + 1] as number;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  if (maxX < g.minX || maxY < g.minY) return 0;
  const cx0 = colOf(g, minX);
  const cx1 = colOf(g, maxX);
  const cy0 = rowOf(g, minY);
  const cy1 = rowOf(g, maxY);
  const rows = cy1 - cy0 + 1;
  // Edge buckets per grid row (CSR): an edge is listed in every row its y extent touches; horizontal edges never straddle a y.
  const counts = new Int32Array(rows + 1);
  const rowRange = (i: number, j: number): [number, number] | null => {
    const ya = poly[2 * i + 1] as number;
    const yb = poly[2 * j + 1] as number;
    if (ya === yb) return null;
    return [Math.max(cy0, rowOf(g, Math.min(ya, yb))), Math.min(cy1, rowOf(g, Math.max(ya, yb)))];
  };
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const r = rowRange(i, j);
    if (r !== null) for (let k = r[0]; k <= r[1]; k++) counts[k - cy0 + 1] = (counts[k - cy0 + 1] as number) + 1;
  }
  for (let k = 0; k < rows; k++) counts[k + 1] = (counts[k + 1] as number) + (counts[k] as number);
  const fill = counts.slice(0, rows);
  const edges = new Int32Array(counts[rows] as number);
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const r = rowRange(i, j);
    if (r !== null) {
      for (let k = r[0]; k <= r[1]; k++) {
        edges[fill[k - cy0] as number] = i;
        fill[k - cy0] = (fill[k - cy0] as number) + 1;
      }
    }
  }
  let marked = 0;
  for (let cy = cy0; cy <= cy1; cy++) {
    const e0 = counts[cy - cy0] as number;
    const e1 = counts[cy - cy0 + 1] as number;
    if (e0 === e1) continue; // no edge crosses this row: nothing in it can be inside
    for (let cx = cx0; cx <= cx1; cx++) {
      const c = cy * g.nx + cx;
      for (let k = g.start[c] as number; k < (g.start[c + 1] as number); k++) {
        const p = g.items[k] as number;
        const x = wx[p] as number;
        const y = wy[p] as number;
        if (x < minX || x > maxX || y < minY || y > maxY) continue;
        let inside = false;
        for (let q = e0; q < e1; q++) {
          const i = edges[q] as number;
          const j = i === 0 ? n - 1 : i - 1;
          const xi = poly[2 * i] as number;
          const yi = poly[2 * i + 1] as number;
          const xj = poly[2 * j] as number;
          const yj = poly[2 * j + 1] as number;
          if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
        }
        if (inside) {
          out[p] = 1;
          marked++;
        }
      }
    }
  }
  return marked;
}

/** Marks every indexed point in the closed box (corners in any order). */
export function rectMask(x0: number, y0: number, x1: number, y1: number, g: GridIndex, wx: Float32Array, wy: Float32Array, out: Uint8Array): number {
  const minX = Math.min(x0, x1);
  const maxX = Math.max(x0, x1);
  const minY = Math.min(y0, y1);
  const maxY = Math.max(y0, y1);
  if (g.count === 0 || ![minX, maxX, minY, maxY].every(Number.isFinite) || maxX < g.minX || maxY < g.minY) return 0;
  let marked = 0;
  for (let cy = rowOf(g, minY); cy <= rowOf(g, maxY); cy++) {
    for (let cx = colOf(g, minX); cx <= colOf(g, maxX); cx++) {
      const c = cy * g.nx + cx;
      for (let k = g.start[c] as number; k < (g.start[c + 1] as number); k++) {
        const p = g.items[k] as number;
        const x = wx[p] as number;
        const y = wy[p] as number;
        if (x >= minX && x <= maxX && y >= minY && y <= maxY) {
          out[p] = 1;
          marked++;
        }
      }
    }
  }
  return marked;
}

/**
 * New region from the points just selected (`next`) and the existing one (`prev`, same length or null):
 * replace = next, add = union, subtract = prev without next. Always a fresh array (regions are never mutated).
 */
export function combineMasks(mode: CombineMode, prev: Uint8Array | null, next: Uint8Array): { mask: Uint8Array; count: number } {
  const out = new Uint8Array(next.length);
  let count = 0;
  const usePrev = prev !== null && prev.length === next.length;
  for (let i = 0; i < next.length; i++) {
    const n = next[i] === 1;
    const p = usePrev && prev[i] === 1;
    const v = mode === "replace" ? n : mode === "add" ? n || p : p && !n;
    if (v) {
      out[i] = 1;
      count++;
    }
  }
  return { mask: out, count };
}

/** Mask of the points whose value lies in [lo, hi] (inclusive); NaN is never inside. */
export function valueRangeMask(values: ArrayLike<number>, lo: number, hi: number): { mask: Uint8Array; count: number } {
  const mask = new Uint8Array(values.length);
  let count = 0;
  for (let i = 0; i < values.length; i++) {
    const v = values[i] as number;
    if (v >= lo && v <= hi) {
      mask[i] = 1;
      count++;
    }
  }
  return { mask, count };
}

/** Drops vertices closer than `minDist` to the previously kept one (the first and the last are kept). Flat in, flat out. */
export function simplifyPath(poly: ArrayLike<number>, n: number, minDist: number): number[] {
  const out: number[] = [];
  const d2 = minDist * minDist;
  for (let i = 0; i < n; i++) {
    const x = poly[2 * i] as number;
    const y = poly[2 * i + 1] as number;
    const k = out.length;
    if (k === 0 || (x - (out[k - 2] as number)) ** 2 + (y - (out[k - 1] as number)) ** 2 >= d2) out.push(x, y);
    else if (i === n - 1 && (x !== out[k - 2] || y !== out[k - 1])) out.push(x, y);
  }
  return out;
}

/**
 * Which soundings of a section line are in the region. Map point `i` stands for file sounding `i * stride`
 * (`MapArray.meta.stride`) and a section column carries its file index in `soundingIndex`, so column j is in the
 * region when `soundingIndex[j] / stride` is an integer point of the mask. With stride > 1 only every stride-th
 * sounding is on the map: the others cannot be tested (`tested` counts the columns that can).
 */
export function soundingsInRegion(
  soundingIndex: ArrayLike<number>,
  mask: Uint8Array,
  stride: number,
): { inRegion: Uint8Array; tested: number; inside: number } {
  const inRegion = new Uint8Array(soundingIndex.length);
  let tested = 0;
  let inside = 0;
  if (!Number.isInteger(stride) || stride < 1) return { inRegion, tested, inside };
  for (let j = 0; j < soundingIndex.length; j++) {
    const s = soundingIndex[j] as number;
    if (!Number.isInteger(s) || s < 0 || s % stride !== 0) continue;
    const p = s / stride;
    if (p >= mask.length) continue;
    tested++;
    if (mask[p] === 1) {
      inRegion[j] = 1;
      inside++;
    }
  }
  return { inRegion, tested, inside };
}

/**
 * A FILE-index mask (one byte per sounding of the file, as a decision job returns it) as a MAP-point mask: map point i
 * is file sounding `i * stride` (identity for stride 1), so point i is selected when `fileMask[i * stride] === 1`.
 * `nTotal` is the number of soundings of the file; a mask of another length is refused (null). With stride > 1 the
 * soundings between the map's points cannot be shown, so `count` can be smaller than the mask's own count.
 */
export function regionFromFileMask(
  fileMask: Uint8Array,
  mapMeta: { stride: number; nTotal: number },
  pointCount: number,
): { mask: Uint8Array; count: number; source: "decision" } | null {
  const { stride, nTotal } = mapMeta;
  if (!Number.isInteger(stride) || stride < 1 || !Number.isInteger(pointCount) || pointCount < 0) return null;
  if (fileMask.length !== nTotal || (pointCount > 0 && (pointCount - 1) * stride >= nTotal)) return null;
  const mask = new Uint8Array(pointCount);
  let count = 0;
  for (let i = 0; i < pointCount; i++) {
    if (fileMask[i * stride] === 1) {
      mask[i] = 1;
      count++;
    }
  }
  return { mask, count, source: "decision" };
}

/**
 * Puts a decision job's FILE mask into the shared selection as the region (source "decision"). Returns the number of
 * map points selected; 0 (and no region) when the mask does not fit this map or no map point is in it.
 */
export function setDecisionRegion(fileMask: Uint8Array, mapMeta: { stride: number; nTotal: number }, pointCount: number): number {
  const r = regionFromFileMask(fileMask, mapMeta, pointCount);
  if (r === null || r.count === 0) {
    clearRegion();
    return 0;
  }
  setRegion(r.mask, r.count, "decision");
  return r.count;
}
