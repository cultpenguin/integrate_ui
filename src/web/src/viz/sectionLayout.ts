// Pixel <-> data mapping of the section. Columns are soundings laid out by their distance along the
// line (each owns the interval up to the midpoints to its neighbours), rows are layers laid out by
// depth when the depths are known and strictly increasing, else one row per layer. Same helper for both.
import { onHatchLine, type Hatch } from "./notInvertedDraw";

export interface Axis {
  /** n + 1 cell edges in data units, non-decreasing. */
  edges: Float64Array;
  /** Cell centres in data units (the values the axis is labelled with). */
  centres: Float64Array;
  /** `true` when the data were not usable as positions and cells are laid out one per index. */
  uniform: boolean;
}

function uniformAxis(n: number): Axis {
  const edges = new Float64Array(n + 1);
  const centres = new Float64Array(n);
  for (let i = 0; i <= n; i++) edges[i] = i - 0.5;
  for (let i = 0; i < n; i++) centres[i] = i;
  return { edges, centres, uniform: true };
}

/**
 * `centres` are cell positions (distance or depth). Not finite, decreasing or all equal -> uniform layout.
 * `strict` demands strictly increasing centres (depths); distances may repeat (duplicate coordinates).
 * `floor` clamps the first edge (depth never starts above 0 m).
 */
export function axisFromCentres(centres: ArrayLike<number>, strict: boolean, floor: number | null = null): Axis {
  const n = centres.length;
  if (n === 0) return uniformAxis(0);
  for (let i = 0; i < n; i++) {
    const v = centres[i] as number;
    if (!Number.isFinite(v)) return uniformAxis(n);
    if (i > 0 && (strict ? v <= (centres[i - 1] as number) : v < (centres[i - 1] as number))) return uniformAxis(n);
  }
  if ((centres[n - 1] as number) <= (centres[0] as number) && n > 1) return uniformAxis(n);
  const c = Float64Array.from(centres as ArrayLike<number>);
  const edges = new Float64Array(n + 1);
  if (n === 1) {
    edges[0] = c[0] as number - 0.5;
    edges[1] = (c[0] as number) + 0.5;
  } else {
    edges[0] = (c[0] as number) - ((c[1] as number) - (c[0] as number)) / 2;
    for (let i = 1; i < n; i++) edges[i] = ((c[i - 1] as number) + (c[i] as number)) / 2;
    edges[n] = (c[n - 1] as number) + ((c[n - 1] as number) - (c[n - 2] as number)) / 2;
  }
  if (floor !== null && (c[0] as number) >= floor && (edges[0] as number) < floor) edges[0] = floor;
  return { edges, centres: c, uniform: false };
}

/** Cell holding data position `pos` (edges[i] <= pos < edges[i+1]; the last edge is inclusive), or -1. */
export function cellAt(axis: Axis, pos: number): number {
  const e = axis.edges;
  const n = e.length - 1;
  if (n < 1 || !Number.isFinite(pos) || pos < (e[0] as number) || pos > (e[n] as number)) return -1;
  let lo = 0;
  let hi = n; // invariant: e[lo] <= pos
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if ((e[mid] as number) <= pos) lo = mid;
    else hi = mid;
  }
  // `lo` is the last cell starting at or before pos, so a zero-width cell (duplicate position) is skipped.
  return lo;
}

export const axisMin = (a: Axis): number => a.edges[0] as number;
export const axisMax = (a: Axis): number => a.edges[a.edges.length - 1] as number;

/** Cell at pixel `px` of a plot `size` pixels wide (0 .. size), or -1 outside. */
export function pixelToCell(axis: Axis, px: number, size: number): number {
  if (!(size > 0) || px < 0 || px >= size) return -1;
  const lo = axisMin(axis);
  return cellAt(axis, lo + (px / size) * (axisMax(axis) - lo));
}

/** Pixel position of the centre of cell `i`. */
export function cellToPixel(axis: Axis, i: number, size: number): number {
  const lo = axisMin(axis);
  const span = axisMax(axis) - lo;
  return span > 0 ? (((axis.centres[i] as number) - lo) / span) * size : size / 2;
}

// ---- the section against elevation (docs/design/explore-profile.md §4) -------------------------------------------
// Geometry only: the browser sorts the rows by the active x axis, places the column edges (pcolormesh convention:
// column j spans a_j -> a_{j+1}), follows the terrain with the layer boundaries `E - z_l` (linear between two
// soundings) and masks gap columns. No value and no colour is computed here.

/** The x axis of a section: chainage along the line or profile, or the sounding's easting / northing. */
export type SectionXAxis = "distance" | "x" | "y";

/**
 * "elevation": the cells follow the terrain (y = ELEVATION - z). "depth": an ELEVATION is missing, y = -z (top 0).
 * "layers": the depths are unknown, one row per layer (y = -layer index).
 */
export type SectionYMode = "elevation" | "depth" | "layers";

export interface SectionGeometryInput {
  /** Rows in the array's own order. */
  readonly n: number;
  readonly nLayers: number;
  /** The active axis value `a` of every row (m). */
  readonly position: ArrayLike<number>;
  /** ELEVATION of every row (m), NaN where unknown. */
  readonly elevation: ArrayLike<number>;
  /** Layer tops (m below the surface), or null when unknown. */
  readonly z: readonly number[] | null;
  /** Columns wider than this (m, on the active axis) are blank; null: no blanking. */
  readonly gapThreshold: number | null;
}

export interface SectionGeometry {
  readonly n: number;
  readonly nLayers: number;
  /** Shown column j -> row of the array (sorted by the axis, stable). */
  readonly order: Int32Array;
  /** Row of the array -> shown column. */
  readonly rank: Int32Array;
  /** n + 1 column edges (data units of the axis): a_0..a_{n-1}, a_{n-1} + w. */
  readonly edges: Float64Array;
  /** n + 1 surface heights at the edges: E_0..E_{n-1} and E_{n-1} again (the last column is flat); 0 unless "elevation". */
  readonly surface: Float64Array;
  /** nLayers + 1 depth offsets below the surface, increasing: z_0..z_{L-1}, then the bottom of the last layer. */
  readonly zEdges: Float64Array;
  /** 1 for a gap column (transparent). */
  readonly gap: Uint8Array;
  readonly gapCount: number;
  readonly mode: SectionYMode;
  /** false when an axis value is not finite: the columns are then one per row, 1 unit wide, in the array's order. */
  readonly positionsUsable: boolean;
  /** Number of rows whose ELEVATION is not finite. */
  readonly missingElevation: number;
  /** Width of the last column (median positive spacing, 1 when there is none). */
  readonly lastWidth: number;
  /** Data range of the plot: x from `x0` to `x1`, y from `yTop` (top edge) down to `yBottom`. */
  readonly x0: number;
  readonly x1: number;
  readonly yTop: number;
  readonly yBottom: number;
}

function median(values: number[]): number {
  values.sort((a, b) => a - b);
  const m = values.length >> 1;
  return values.length % 2 === 1 ? (values[m] as number) : ((values[m - 1] as number) + (values[m] as number)) / 2;
}

/** Usable layer tops: as many as layers, finite and strictly increasing. */
function usableDepths(z: readonly number[] | null, nLayers: number): boolean {
  if (z === null || z.length !== nLayers || nLayers < 1) return false;
  for (let l = 0; l < nLayers; l++) {
    const v = z[l] as number;
    if (!Number.isFinite(v) || (l > 0 && v <= (z[l - 1] as number))) return false;
  }
  return true;
}

/** `lo..hi` widened outward to the nice tick step (about five ticks). */
function niceRange(lo: number, hi: number): [number, number] {
  if (!(hi > lo)) return [lo - 0.5, hi + 0.5];
  const raw = (hi - lo) / 5;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const norm = raw / mag;
  const step = (norm < 1.5 ? 1 : norm < 3.5 ? 2 : norm < 7.5 ? 5 : 10) * mag;
  return [Math.floor(lo / step + 1e-9) * step + 0, Math.ceil(hi / step - 1e-9) * step + 0]; // + 0: no -0
}

export function sectionGeometry(input: SectionGeometryInput): SectionGeometry {
  const { n, nLayers, position, elevation, z, gapThreshold } = input;
  let positionsUsable = true;
  for (let i = 0; i < n; i++) if (!Number.isFinite(position[i] as number)) positionsUsable = false;
  const order = new Int32Array(n);
  for (let i = 0; i < n; i++) order[i] = i;
  if (positionsUsable) {
    // stable: ties keep the array's order (the route's distance order)
    const sorted = Array.from(order).sort((a, b) => (position[a] as number) - (position[b] as number) || a - b);
    order.set(sorted);
  }
  const rank = new Int32Array(n);
  for (let j = 0; j < n; j++) rank[order[j] as number] = j;

  const edges = new Float64Array(n + 1);
  for (let j = 0; j < n; j++) edges[j] = positionsUsable ? (position[order[j] as number] as number) : j;
  const steps: number[] = [];
  for (let j = 0; j + 1 < n; j++) {
    const d = (edges[j + 1] as number) - (edges[j] as number);
    if (d > 0) steps.push(d);
  }
  const lastWidth = steps.length > 0 ? median(steps) : 1;
  if (n > 0) edges[n] = (edges[n - 1] as number) + lastWidth;

  const gap = new Uint8Array(n);
  let gapCount = 0;
  if (positionsUsable && gapThreshold !== null && gapThreshold > 0) {
    for (let j = 0; j + 1 < n; j++) {
      if ((edges[j + 1] as number) - (edges[j] as number) > gapThreshold) {
        gap[j] = 1;
        gapCount++;
      }
    }
  }

  let missingElevation = 0;
  for (let i = 0; i < n; i++) if (!Number.isFinite(elevation[i] as number)) missingElevation++;
  const depthsKnown = usableDepths(z, nLayers);
  const mode: SectionYMode = !depthsKnown ? "layers" : n > 0 && missingElevation === 0 ? "elevation" : "depth";

  const surface = new Float64Array(n + 1);
  if (mode === "elevation") {
    for (let j = 0; j < n; j++) surface[j] = elevation[order[j] as number] as number;
    if (n > 0) surface[n] = surface[n - 1] as number;
  }

  const zEdges = new Float64Array(nLayers + 1);
  if (depthsKnown) {
    const zz = z as readonly number[];
    for (let l = 0; l < nLayers; l++) zEdges[l] = zz[l] as number;
    // the last layer is as thick as the one above it (1 m when there is a single layer)
    zEdges[nLayers] = nLayers >= 2 ? 2 * (zz[nLayers - 1] as number) - (zz[nLayers - 2] as number) : (zz[0] as number) + 1;
  } else {
    for (let l = 0; l <= nLayers; l++) zEdges[l] = l - 0.5; // layer l centred on "depth" l
  }

  let top = -Infinity;
  let bottom = Infinity;
  for (let k = 0; k <= n; k++) {
    const s = surface[k] as number;
    top = Math.max(top, s - Math.min(0, zEdges[0] as number));
    bottom = Math.min(bottom, s - (zEdges[nLayers] as number));
  }
  const [yBottom, yTop] = mode === "layers" ? [bottom, top] : niceRange(bottom, top);

  return {
    n,
    nLayers,
    order,
    rank,
    edges,
    surface,
    zEdges,
    gap,
    gapCount,
    mode,
    positionsUsable,
    missingElevation,
    lastWidth,
    x0: n > 0 ? (edges[0] as number) : 0,
    x1: n > 0 ? (edges[n] as number) : 1,
    yTop,
    yBottom,
  };
}

/** Shown column whose span holds axis position `pos` (the last one starting at or before it: zero-width columns are skipped), or -1. */
export function geometryColumnAt(g: SectionGeometry, pos: number): number {
  const e = g.edges;
  const n = g.n;
  if (n < 1 || !Number.isFinite(pos) || pos < (e[0] as number) || pos > (e[n] as number)) return -1;
  let lo = 0;
  let hi = n; // invariant: e[lo] <= pos
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if ((e[mid] as number) <= pos) lo = mid;
    else hi = mid;
  }
  return lo;
}

/** Surface height inside column `j` at axis position `pos` (linear between the two soundings). */
export function surfaceAt(g: SectionGeometry, j: number, pos: number): number {
  const a = g.edges[j] as number;
  const b = g.edges[j + 1] as number;
  const s0 = g.surface[j] as number;
  const s1 = g.surface[j + 1] as number;
  const t = b > a ? Math.min(1, Math.max(0, (pos - a) / (b - a))) : 0;
  return s0 + t * (s1 - s0);
}

/** Layer holding `depth` below the surface (zEdges[l] <= depth < zEdges[l + 1]; the bottom edge is inclusive), or -1. */
export function layerAtDepth(g: SectionGeometry, depth: number): number {
  const e = g.zEdges;
  const L = g.nLayers;
  if (!Number.isFinite(depth) || depth < (e[0] as number) || depth > (e[L] as number)) return -1;
  let lo = 0;
  let hi = L;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if ((e[mid] as number) <= depth) lo = mid;
    else hi = mid;
  }
  return lo;
}

/** Axis position at pixel `px` of a plot `w` pixels wide, and back. */
export const geometryX = (g: SectionGeometry, px: number, w: number): number => g.x0 + (px / w) * (g.x1 - g.x0);
export const geometryPx = (g: SectionGeometry, x: number, w: number): number => (g.x1 > g.x0 ? ((x - g.x0) / (g.x1 - g.x0)) * w : w / 2);
/** Height (y data) at pixel row `py` of a plot `h` pixels high (0 = top), and back. */
export const geometryY = (g: SectionGeometry, py: number, h: number): number => g.yTop - (py / h) * (g.yTop - g.yBottom);
export const geometryPy = (g: SectionGeometry, y: number, h: number): number =>
  g.yTop > g.yBottom ? ((g.yTop - y) / (g.yTop - g.yBottom)) * h : h / 2;

/** The cell (shown column and layer) under pixel (px, py) of a `w` x `h` plot, or null outside every cell or in a gap. */
export function cellAtPixel(g: SectionGeometry, px: number, py: number, w: number, h: number): { column: number; layer: number } | null {
  if (!(w > 0 && h > 0) || px < 0 || px >= w || py < 0 || py >= h) return null;
  const pos = geometryX(g, px, w);
  const column = geometryColumnAt(g, pos);
  if (column < 0 || g.gap[column] === 1) return null;
  const layer = layerAtDepth(g, surfaceAt(g, column, pos) - geometryY(g, py, h));
  return layer < 0 ? null : { column, layer };
}

/**
 * Corners of cell (shown column j, layer l) in data units, the quad of the rendering contract: top-left, top-right,
 * bottom-right, bottom-left. The raster fills exactly this shape (for tests and the golden comparison).
 */
export function cellCorners(g: SectionGeometry, j: number, l: number): [number, number][] {
  const a = g.edges[j] as number;
  const b = g.edges[j + 1] as number;
  const s0 = g.surface[j] as number;
  const s1 = g.surface[j + 1] as number;
  const t = g.zEdges[l] as number;
  const u = g.zEdges[l + 1] as number;
  return [
    [a, s0 - t],
    [b, s1 - t],
    [b, s1 - u],
    [a, s0 - u],
  ];
}

/**
 * Fills `out` (RGBA, `w` x `h` device pixels) with the section: per pixel column the shown column j and the surface
 * height at that position, per pixel row the depth below that surface and its layer. `indices` holds one colour index
 * (or `noDataIndex`) per row of the ARRAY, `[row][layer]`; `order` maps shown columns to rows. Gap columns and
 * everything outside the cells stay transparent; `noDataIndex` cells get the `noData` colour. With `hatch`, every cell
 * of a hatched row (a sounding not inverted in this run) is `hatch.surface` with `hatch.line` lines at 45 degrees
 * instead of its value (docs/design/inversion-rejection.md §8), terrain-following as the other cells.
 */
export function rasterGeometry(
  g: SectionGeometry,
  indices: Uint16Array,
  noDataIndex: number,
  lutRgba: Uint8Array,
  noData: readonly [number, number, number],
  w: number,
  h: number,
  out: Uint8ClampedArray,
  hatch: Hatch | null = null,
): void {
  const L = g.nLayers;
  const zEdges = g.zEdges;
  const top = zEdges[0] as number;
  const ys = new Float64Array(h);
  for (let y = 0; y < h; y++) ys[y] = geometryY(g, y + 0.5, h);
  for (let x = 0; x < w; x++) {
    const pos = geometryX(g, x + 0.5, w);
    const j = geometryColumnAt(g, pos);
    if (j < 0 || g.gap[j] === 1) continue;
    const s = surfaceAt(g, j, pos);
    const row = g.order[j] as number;
    const base = row * L;
    const hatched = hatch !== null && hatch.rows[row] === 1;
    let l = 0;
    for (let y = 0; y < h; y++) {
      const depth = s - (ys[y] as number);
      if (depth < top) continue; // above the surface
      while (l < L && depth >= (zEdges[l + 1] as number)) l++;
      if (l >= L) break; // below the last layer: so is the rest of the column
      const idx = indices[base + l] as number;
      const o = 4 * (y * w + x);
      if (hatched) {
        const c = onHatchLine(x, y, (hatch as Hatch).dpr) ? (hatch as Hatch).line : (hatch as Hatch).surface;
        out[o] = c[0];
        out[o + 1] = c[1];
        out[o + 2] = c[2];
      } else if (idx === noDataIndex) {
        out[o] = noData[0];
        out[o + 1] = noData[1];
        out[o + 2] = noData[2];
      } else {
        out[o] = lutRgba[4 * idx] as number;
        out[o + 1] = lutRgba[4 * idx + 1] as number;
        out[o + 2] = lutRgba[4 * idx + 2] as number;
      }
      out[o + 3] = 255;
    }
  }
}
