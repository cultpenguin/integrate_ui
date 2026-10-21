// Geometry of the sounding panels: scales, ranges, polylines, step profiles and bands. Plain numbers
// in, pixel coordinates out; no drawing and no DOM. A vertex buffer is `[x0, y0, x1, y1, ...]` in which
// a pair `(NaN, NaN)` ends a run (a value that cannot be drawn, such as <= 0 on a log axis, breaks the line).
import { logTicks, niceTicks } from "./ticks";

export interface Scale {
  readonly lo: number;
  readonly hi: number;
  readonly log: boolean;
  /** Pixel of `lo` and of `hi` (may be reversed: depth grows downwards). */
  readonly p0: number;
  readonly p1: number;
  /** Pixel of `v`, NaN when `v` cannot be placed (not finite, or <= 0 on a log axis). */
  px(v: number): number;
  /** Like `px`, but values outside [lo, hi] (and <= 0 on a log axis) go to the edge; NaN stays NaN. */
  pxClamped(v: number): number;
}

export function makeScale(lo: number, hi: number, log: boolean, p0: number, p1: number): Scale {
  const a = log ? Math.log(lo) : lo;
  const k = (p1 - p0) / ((log ? Math.log(hi) : hi) - a);
  const px = (v: number): number => (log ? (v > 0 ? p0 + (Math.log(v) - a) * k : Number.NaN) : p0 + (v - a) * k);
  return {
    lo,
    hi,
    log,
    p0,
    p1,
    px,
    pxClamped: (v) => {
      if (Number.isNaN(v)) return Number.NaN;
      if (v <= lo || (log && !(v > 0))) return p0;
      return v >= hi ? p1 : px(v);
    },
  };
}

export interface Range {
  lo: number;
  hi: number;
}

/** Min and max of the finite values (the positive ones when `positive`) over `arrays`; null when there are none. */
export function valueRange(arrays: readonly (ArrayLike<number> | null)[], positive: boolean): Range | null {
  let lo = Infinity;
  let hi = -Infinity;
  for (const a of arrays) {
    if (a === null) continue;
    for (let i = 0; i < a.length; i++) {
      const v = a[i] as number;
      if (v < lo && Number.isFinite(v) && (!positive || v > 0)) lo = v;
      if (v > hi && Number.isFinite(v) && (!positive || v > 0)) hi = v;
    }
  }
  return lo <= hi ? { lo, hi } : null;
}

/** A little room around the range; a single value gets a range of its own (x2 / 2 on a log axis, +-1 or +-10% linear). */
export function padRange(r: Range, log: boolean, fraction = 0.04): Range {
  if (log) {
    if (r.hi > r.lo) {
      const f = 10 ** (fraction * Math.log10(r.hi / r.lo));
      return { lo: r.lo / f, hi: r.hi * f };
    }
    return { lo: r.lo / 2, hi: r.hi * 2 };
  }
  if (r.hi > r.lo) {
    const d = (r.hi - r.lo) * fraction;
    return { lo: r.lo - d, hi: r.hi + d };
  }
  const d = r.lo === 0 ? 1 : Math.abs(r.lo) * 0.1;
  return { lo: r.lo - d, hi: r.hi + d };
}

export const axisTicks = (lo: number, hi: number, log: boolean, count: number): number[] =>
  log ? logTicks(lo, hi) : niceTicks(lo, hi, count);

/** Polyline of `n` values from `values[start]` at pixel positions `xPx` (data on y). Returns the vertex count. */
export function lineVertices(values: ArrayLike<number>, start: number, n: number, xPx: ArrayLike<number>, y: Scale, out: Float64Array): number {
  let k = 0;
  let open = false;
  for (let i = 0; i < n; i++) {
    const py = y.px(values[start + i] as number);
    const px = xPx[i] as number;
    if (Number.isNaN(py) || Number.isNaN(px)) {
      if (open) {
        out[k++] = Number.NaN;
        out[k++] = Number.NaN;
      }
      open = false;
      continue;
    }
    out[k++] = px;
    out[k++] = py;
    open = true;
  }
  return k / 2;
}

/**
 * Step profile of one model: layer `l` holds `values[start + l]` from depth pixel `edgePx[l]` to `edgePx[l + 1]`.
 * Two vertices per layer (top, bottom); the horizontal jump to the next layer is the line between them.
 * `out` needs room for `6 * n` numbers (a break marker may be added between runs).
 */
export function stepVertices(values: ArrayLike<number>, start: number, n: number, edgePx: ArrayLike<number>, x: Scale, out: Float64Array): number {
  let k = 0;
  let open = false;
  for (let l = 0; l < n; l++) {
    const px = x.px(values[start + l] as number);
    if (Number.isNaN(px)) {
      if (open) {
        out[k++] = Number.NaN;
        out[k++] = Number.NaN;
      }
      open = false;
      continue;
    }
    out[k++] = px;
    out[k++] = edgePx[l] as number;
    out[k++] = px;
    out[k++] = edgePx[l + 1] as number;
    open = true;
  }
  return k / 2;
}

/**
 * Closed polygons of the band `centre +- k * spread` along a polyline: one ring per run of finite `centre` and
 * `spread >= 0`. The lower edge of a log axis that would be <= 0 is pinned to the axis edge. Rings are flat `[x, y, ...]`.
 */
export function lineBandRings(
  centre: ArrayLike<number>,
  spread: ArrayLike<number>,
  k: number,
  xPx: ArrayLike<number>,
  y: Scale,
): number[][] {
  const rings: number[][] = [];
  let run: number[] = [];
  const flush = (): void => {
    if (run.length >= 4) {
      const n = run.length / 3;
      const ring: number[] = [];
      for (let i = 0; i < n; i++) ring.push(run[3 * i] as number, run[3 * i + 1] as number); // upper edge
      for (let i = n - 1; i >= 0; i--) ring.push(run[3 * i] as number, run[3 * i + 2] as number); // lower edge back
      rings.push(ring);
    }
    run = [];
  };
  const n = Math.min(centre.length, spread.length, xPx.length);
  for (let i = 0; i < n; i++) {
    const c = centre[i] as number;
    const s = spread[i] as number;
    const px = xPx[i] as number;
    if (!Number.isFinite(c) || (y.log && !(c > 0)) || !(s >= 0) || !Number.isFinite(s) || Number.isNaN(px)) {
      flush();
      continue;
    }
    run.push(px, y.pxClamped(c + k * s), y.pxClamped(c - k * s));
  }
  flush();
  return rings;
}

/**
 * Rings of a stepped band between `lo[l]` and `hi[l]` (layer l between `edgePx[l]` and `edgePx[l + 1]`), one per run of
 * usable layers (finite, lo <= hi, lo > 0 on a log axis). Nothing is clamped: an unusable layer ends the run.
 */
export function stepBandRings(lo: ArrayLike<number>, hi: ArrayLike<number>, edgePx: ArrayLike<number>, x: Scale): number[][] {
  const rings: number[][] = [];
  const n = Math.min(lo.length, hi.length);
  let from = -1;
  const close = (to: number): void => {
    if (from < 0) return;
    const ring: number[] = [];
    for (let l = from; l < to; l++) {
      const px = x.px(lo[l] as number);
      ring.push(px, edgePx[l] as number, px, edgePx[l + 1] as number);
    }
    for (let l = to - 1; l >= from; l--) {
      const px = x.px(hi[l] as number);
      ring.push(px, edgePx[l + 1] as number, px, edgePx[l] as number);
    }
    rings.push(ring);
    from = -1;
  };
  for (let l = 0; l < n; l++) {
    const a = lo[l] as number;
    const b = hi[l] as number;
    if (Number.isFinite(a) && Number.isFinite(b) && a <= b && (!x.log || a > 0)) {
      if (from < 0) from = l;
    } else close(l);
  }
  close(n);
  return rings;
}

/** `centre * f^-s` and `centre * f^s` per layer (`f` = 10 for a spread in decades): the log band, always positive for centre > 0. */
export function multiplicativeBand(centre: ArrayLike<number>, spread: ArrayLike<number>, base: number): { lo: Float64Array; hi: Float64Array } {
  const n = Math.min(centre.length, spread.length);
  const lo = new Float64Array(n);
  const hi = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const f = base ** (spread[i] as number);
    lo[i] = (centre[i] as number) / f;
    hi[i] = (centre[i] as number) * f;
  }
  return { lo, hi };
}

/** `lo = median - std` and `hi = median + std` (NaN where either is NaN), for the dashed edges of the band. */
export function plusMinus(median: ArrayLike<number>, std: ArrayLike<number>): { lo: Float64Array; hi: Float64Array } {
  const n = Math.min(median.length, std.length);
  const lo = new Float64Array(n);
  const hi = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    lo[i] = (median[i] as number) - (std[i] as number);
    hi[i] = (median[i] as number) + (std[i] as number);
  }
  return { lo, hi };
}

/**
 * Stacked probability bars of a discrete model: `p` is class-major `[nClasses][nLayers]`. For every layer whose
 * probabilities are all finite and >= 0, class `c` owns the x interval between its cumulative sum before and after it.
 * Returns flat `[x0, y0, x1, y1, class]` records (class-major, so one fill style per class); a layer with a NaN is skipped
 * entirely, never drawn as a partial stack; empty (zero-probability) classes make no record. Widths of a layer sum to `px(1) - px(0)` when P sums to 1.
 */
export function stackedRects(p: ArrayLike<number>, nClasses: number, nLayers: number, edgePx: ArrayLike<number>, x: Scale): number[] {
  const valid: boolean[] = [];
  for (let l = 0; l < nLayers; l++) {
    let ok = true;
    for (let c = 0; c < nClasses && ok; c++) {
      const v = p[c * nLayers + l] as number;
      ok = Number.isFinite(v) && v >= 0;
    }
    valid.push(ok);
  }
  const cum = new Float64Array(nLayers);
  const out: number[] = [];
  for (let c = 0; c < nClasses; c++) {
    for (let l = 0; l < nLayers; l++) {
      if (valid[l] !== true) continue;
      const v = p[c * nLayers + l] as number;
      if (v > 0) out.push(x.px(cum[l] as number), edgePx[l] as number, x.px((cum[l] as number) + v), edgePx[l + 1] as number, c);
      cum[l] = (cum[l] as number) + v;
    }
  }
  return out;
}
