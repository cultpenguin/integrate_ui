// Pixel <-> data mapping of the section. Columns are soundings laid out by their distance along the
// line (each owns the interval up to the midpoints to its neighbours), rows are layers laid out by
// depth when the depths are known and strictly increasing, else one row per layer. Same helper for both.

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
