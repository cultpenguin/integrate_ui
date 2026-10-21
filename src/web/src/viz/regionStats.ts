// Statistics of the coloured quantity over a region: plain arrays in, numbers out (no DOM). The region is a
// mask over the map points; NaN values are never counted as values, and on a log scale values <= 0 are skipped
// and counted separately (they cannot be placed on the scale, like the colour lookup treats them).

export const MAX_REGION_LINES = 5000;

export interface Histogram {
  /** bins + 1 edges, ascending (geometric on a log scale). */
  edges: number[];
  countsSelected: number[];
  countsAll: number[];
}

export interface RegionSummary {
  /** Points in the region. */
  n: number;
  /** Selected points with a usable value (finite, and > 0 on a log scale). */
  nValid: number;
  /** Selected points without a value (NaN) and, on a log scale, with a value <= 0. */
  nNaN: number;
  nNonPositive: number;
  min: number | null;
  median: number | null;
  max: number | null;
  mean: number | null;
  histogram: Histogram | null;
  /** Distinct LINE ids of the selected points with their counts (ascending id), capped at MAX_REGION_LINES. */
  lines: { id: number; count: number }[];
  linesTruncated: boolean;
  /** Selected points without a LINE (NaN). */
  nNoLine: number;
}

export interface SummariseOptions {
  log?: boolean;
  bins?: number;
  /** Histogram range; default the range of all usable values. */
  clim?: readonly [number, number];
  /** LINE of each point (NaN = none); needed for `lines`. */
  lines?: ArrayLike<number>;
}

const usable = (v: number, log: boolean): boolean => Number.isFinite(v) && (!log || v > 0);

/** Histogram edges: `bins` equal intervals of [lo, hi] (equal in log space on a log scale); lo == hi gets a range of its own. */
export function histogramEdges(lo: number, hi: number, bins: number, log: boolean): number[] {
  let a = lo;
  let b = hi;
  if (!(b > a)) {
    if (log) [a, b] = [a / 2, a * 2];
    else [a, b] = [a - 0.5, a + 0.5];
  }
  const edges: number[] = [];
  for (let k = 0; k <= bins; k++) {
    const t = k / bins;
    edges.push(log ? Math.exp(Math.log(a) + t * (Math.log(b) - Math.log(a))) : a + t * (b - a));
  }
  edges[0] = a;
  edges[bins] = b;
  return edges;
}

/** Bin of `v` (values outside the range go to the first or last bin, as the colour scale clamps). */
export function binOf(v: number, edges: readonly number[], log: boolean): number {
  const bins = edges.length - 1;
  const lo = edges[0] as number;
  const hi = edges[bins] as number;
  const t = log ? (Math.log(v) - Math.log(lo)) / (Math.log(hi) - Math.log(lo)) : (v - lo) / (hi - lo);
  return t > 0 ? Math.min(bins - 1, Math.floor(t * bins)) : 0;
}

export function summariseRegion(values: ArrayLike<number>, mask: Uint8Array, count: number, opts: SummariseOptions = {}): RegionSummary {
  const log = opts.log === true;
  const bins = Math.max(1, Math.min(200, Math.floor(opts.bins ?? 20)));
  const n = Math.min(values.length, mask.length);
  // `count` is the store's number of selected points; the mask is the truth, so a wrong count cannot truncate the statistics.
  let ones = 0;
  for (let i = 0; i < n; i++) if (mask[i] === 1) ones++;
  const selected = new Float64Array(count === ones ? count : ones);
  let ns = 0;
  let nNaN = 0;
  let nNonPositive = 0;
  let nSel = 0;
  let sum = 0;
  let aMin = Infinity;
  let aMax = -Infinity;
  for (let i = 0; i < n; i++) {
    const v = values[i] as number;
    const ok = usable(v, log);
    if (ok) {
      if (v < aMin) aMin = v;
      if (v > aMax) aMax = v;
    }
    if (mask[i] !== 1) continue;
    nSel++;
    if (ok) {
      selected[ns++] = v;
      sum += v;
    } else if (Number.isFinite(v)) nNonPositive++;
    else nNaN++;
  }
  const sorted = selected.subarray(0, ns).sort();
  const k = sorted.length;
  const median = k === 0 ? null : k % 2 === 1 ? (sorted[(k - 1) / 2] as number) : ((sorted[k / 2 - 1] as number) + (sorted[k / 2] as number)) / 2;

  let histogram: Histogram | null = null;
  const range = opts.clim !== undefined && opts.clim[1] > opts.clim[0] && (!log || opts.clim[0] > 0) ? opts.clim : aMin <= aMax ? ([aMin, aMax] as const) : null;
  if (range !== null) {
    const edges = histogramEdges(range[0], range[1], bins, log);
    const all = new Array<number>(bins).fill(0);
    const sel = new Array<number>(bins).fill(0);
    for (let i = 0; i < n; i++) {
      const v = values[i] as number;
      if (!usable(v, log)) continue;
      const b = binOf(v, edges, log);
      all[b] = (all[b] as number) + 1;
      if (mask[i] === 1) sel[b] = (sel[b] as number) + 1;
    }
    histogram = { edges, countsSelected: sel, countsAll: all };
  }

  const byLine = new Map<number, number>();
  let linesTruncated = false;
  let nNoLine = 0;
  if (opts.lines !== undefined) {
    const lines = opts.lines;
    for (let i = 0; i < n; i++) {
      if (mask[i] !== 1) continue;
      const id = lines[i] as number;
      if (!Number.isFinite(id)) {
        nNoLine++;
        continue;
      }
      const c = byLine.get(id);
      if (c !== undefined) byLine.set(id, c + 1);
      else if (byLine.size < MAX_REGION_LINES) byLine.set(id, 1);
      else linesTruncated = true;
    }
  }
  return {
    n: nSel,
    nValid: k,
    nNaN,
    nNonPositive,
    min: k === 0 ? null : (sorted[0] as number),
    median,
    max: k === 0 ? null : (sorted[k - 1] as number),
    mean: ns === 0 ? null : sum / ns,
    histogram,
    lines: [...byLine.entries()].sort((a, b) => a[0] - b[0]).map(([id, c]) => ({ id, count: c })),
    linesTruncated,
    nNoLine,
  };
}

export interface Extent {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  /** Selected points with finite coordinates. */
  n: number;
}

/** Bounding box of the selected points with finite coordinates, or null. */
export function regionExtent(x: ArrayLike<number>, y: ArrayLike<number>, mask: Uint8Array): Extent | null {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let n = 0;
  const len = Math.min(x.length, y.length, mask.length);
  for (let i = 0; i < len; i++) {
    if (mask[i] !== 1) continue;
    const px = x[i] as number;
    const py = y[i] as number;
    if (!Number.isFinite(px) || !Number.isFinite(py)) continue;
    n++;
    if (px < minX) minX = px;
    if (px > maxX) maxX = px;
    if (py < minY) minY = py;
    if (py > maxY) maxY = py;
  }
  return n === 0 ? null : { minX, maxX, minY, maxY, n };
}
