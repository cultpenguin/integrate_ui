// Geometry and drawing of the region data panel (docs/design/data-browser.md, "Region data panel"): the layers
// back to front, the hover pick and the text for screen readers. Already-computed arrays only (AGENT.md rule 2): the
// percentiles come from the route; here they are only placed on the axes (y log when the meta says so).
import { statsOf, type RegionData, type RegionPosterior } from "./regionData";
import { DATA_NUMBER_BASE, SOUNDING_MARGIN, appendPath, clipTo, drawAxes, drawEmpty, frameOf, type Frame } from "./SoundingView";
import { lineVertices, makeScale, padRange, valueRange, type Scale } from "./soundingLayout";
import { formatTick } from "./ticks";
import type { VizTokens } from "./tokens";

/** Which layers are drawn (the legend toggles of the panel). The observed p50 is always drawn. */
export interface RegionLayers {
  /** Layer 2: the observed curves. */
  readonly curves: boolean;
  /** Layer 3: observed p5–p95. */
  readonly envelope: boolean;
  /** Layer 4: ±2·median d_std error bars at the observed p50. */
  readonly noise: boolean;
  /** Layer 1: the PRIOR's data p5–p95. */
  readonly prior: boolean;
  /** Layers 5 and 6: posterior predicted p5–p95 and p50. */
  readonly posterior: boolean;
}

export const DEFAULT_REGION_LAYERS: RegionLayers = Object.freeze({ curves: true, envelope: true, noise: true, prior: true, posterior: true });

export const REGION_MARGIN = SOUNDING_MARGIN;
/** Hover picks the nearest curve within this screen distance (CSS px). */
export const REGION_PICK_PX = 6;
/** Half the width of the noise bars' caps (6 px). */
const CAP_HALF_PX = 3;
const PRIOR_FILL_ALPHA = 0.25;
const ENVELOPE_FILL_ALPHA = 0.15;
const BAND_DASH = [4, 3];
const MEDIAN_DASH = [6, 3];
const LINES_PER_BATCH = 50;

/** Opacity of each observed curve: `clamp(15 / n_curves, 0.05, 0.5)` (one sounding: opaque). */
export function curveAlpha(nCurves: number): number {
  if (nCurves <= 1) return 1;
  return Math.min(0.5, Math.max(0.05, 15 / nCurves));
}

/** The posterior when it belongs to `data` (same data type, data numbers and selection), else null. */
export function fittingPosterior(data: RegionData, posterior: RegionPosterior | null): RegionPosterior | null {
  if (posterior === null) return null;
  const same = posterior.nGates === data.nGates && posterior.meta.data === data.meta.data && posterior.meta.n_selected === data.meta.n_selected;
  return same ? posterior : null;
}

/** One sounding in the region: no spread (layers 3 and 5 are hidden, the curve is drawn 2 px). */
export const isSingle = (data: RegionData): boolean => data.meta.n_selected === 1;

/** `values` with NaN at the data numbers no selected sounding has a value for (gaps in layers 3–7, never bridged). */
export function gated(values: ArrayLike<number>, nValid: ArrayLike<number>): Float64Array {
  const out = new Float64Array(values.length);
  for (let i = 0; i < values.length; i++) out[i] = (nValid[i] as number) > 0 ? (values[i] as number) : Number.NaN;
  return out;
}

/**
 * The noise bars' ends as the route computed them (`noise_band`: observed p50 ∓ 2·median d_std), with the data numbers
 * without values blanked; null when the route sent no band (the layer is unavailable). No arithmetic here (rule 2).
 */
export function noiseBars(data: RegionData): { lo: Float64Array; hi: Float64Array } | null {
  if (data.noiseBand === null || data.noiseBand === undefined) return null;
  return { lo: gated(data.noiseBand.lo, data.nValid), hi: gated(data.noiseBand.hi, data.nValid) };
}

export interface RegionLayout {
  readonly frame: Frame;
  readonly x: Scale;
  readonly y: Scale;
  /** Pixel x of each data number. */
  readonly xPx: Float64Array;
  /** The x position of each data number (gates, or 0..G-1). */
  readonly xs: readonly number[];
}

/** The y range of what is drawn (positive values only on a log axis); null when nothing can be drawn. */
export function regionRange(data: RegionData, posterior: RegionPosterior | null, layers: RegionLayers): { lo: number; hi: number } | null {
  const log = data.meta.log;
  const single = isSingle(data);
  const post = fittingPosterior(data, posterior);
  const v = data.nValid;
  const noise = layers.noise ? noiseBars(data) : null;
  return valueRange(
    [
      layers.prior && data.prior !== null ? data.prior.p5 : null,
      layers.prior && data.prior !== null ? data.prior.p95 : null,
      layers.curves ? data.curves : null,
      layers.envelope && !single ? gated(data.obs.p5, v) : null,
      layers.envelope && !single ? gated(data.obs.p95, v) : null,
      noise?.lo ?? null,
      noise?.hi ?? null,
      layers.posterior && post !== null && !single ? gated(post.post.p5, v) : null,
      layers.posterior && post !== null && !single ? gated(post.post.p95, v) : null,
      layers.posterior && post !== null ? gated(post.post.p50, v) : null,
      gated(data.obs.p50, v),
    ],
    log,
  );
}

/** Scales of the panel for a canvas of `w` x `h` CSS px; null when it is too small or nothing can be drawn. */
export function regionLayout(data: RegionData, posterior: RegionPosterior | null, layers: RegionLayers, w: number, h: number): RegionLayout | null {
  const frame = frameOf(w, h, REGION_MARGIN);
  const yr = regionRange(data, posterior, layers);
  if (frame === null || yr === null) return null;
  const g = data.nGates;
  const xs = data.meta.gates ?? Array.from({ length: g }, (_, i) => i + DATA_NUMBER_BASE);
  const xr = padRange({ lo: Math.min(...xs), hi: Math.max(...xs) }, false, g > 1 ? 0.03 : 0);
  const yp = padRange(yr, data.meta.log);
  const x = makeScale(xr.lo, xr.hi, false, frame.left, frame.left + frame.pw);
  const y = makeScale(yp.lo, yp.hi, data.meta.log, frame.top + frame.ph, frame.top);
  return { frame, x, y, xPx: Float64Array.from(xs, (v) => x.px(v)), xs };
}

// ---- drawing ------------------------------------------------------------------------------------------

/** Closed rings between `lo` and `hi` per run of data numbers where both can be placed (hi > 0 on a log axis; a lower
 * edge <= 0 is pinned to the axis). */
export function bandBetween(lo: ArrayLike<number>, hi: ArrayLike<number>, xPx: ArrayLike<number>, y: Scale): number[][] {
  const rings: number[][] = [];
  let run: number[] = [];
  const flush = (): void => {
    if (run.length >= 6) {
      const n = run.length / 3;
      const ring: number[] = [];
      for (let i = 0; i < n; i++) ring.push(run[3 * i] as number, run[3 * i + 1] as number);
      for (let i = n - 1; i >= 0; i--) ring.push(run[3 * i] as number, run[3 * i + 2] as number);
      rings.push(ring);
    }
    run = [];
  };
  const n = Math.min(lo.length, hi.length, xPx.length);
  for (let i = 0; i < n; i++) {
    const a = lo[i] as number;
    const b = hi[i] as number;
    const px = xPx[i] as number;
    if (!Number.isFinite(a) || !Number.isFinite(b) || (y.log && !(b > 0)) || Number.isNaN(px)) {
      flush();
      continue;
    }
    run.push(px, y.pxClamped(b), y.pxClamped(a));
  }
  flush();
  return rings;
}

function fillRings(ctx: CanvasRenderingContext2D, rings: readonly (readonly number[])[]): void {
  if (rings.length === 0) return;
  ctx.beginPath();
  for (const ring of rings) {
    for (let i = 0; i < ring.length; i += 2) {
      if (i === 0) ctx.moveTo(ring[0] as number, ring[1] as number);
      else ctx.lineTo(ring[i] as number, ring[i + 1] as number);
    }
    ctx.closePath();
  }
  ctx.fill();
}

function strokeLine(ctx: CanvasRenderingContext2D, values: ArrayLike<number>, l: RegionLayout, buf: Float64Array): void {
  ctx.beginPath();
  appendPath(ctx, buf, lineVertices(values, 0, values.length, l.xPx, l.y, buf));
  ctx.stroke();
}

/** Small squares at values with no drawable neighbour (a line through one point draws nothing). */
function markIsolated(ctx: CanvasRenderingContext2D, values: ArrayLike<number>, l: RegionLayout, size: number): void {
  const ok = (i: number): boolean => i >= 0 && i < values.length && !Number.isNaN(l.y.px(values[i] as number));
  for (let i = 0; i < values.length; i++) {
    if (!ok(i) || ok(i - 1) || ok(i + 1)) continue;
    ctx.fillRect((l.xPx[i] as number) - size / 2, l.y.px(values[i] as number) - size / 2, size, size);
  }
}

const yLabelOf = (data: RegionData): string => `data value${data.meta.unit ? ` (${data.meta.unit})` : ""}${data.meta.log ? ", log scale" : ""}`;

/** Layers 1–7 of the panel, back to front, in the design's styles (series differ by fill and dash, not only colour). */
export function drawRegionData(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  data: RegionData,
  posterior: RegionPosterior | null,
  layers: RegionLayers,
  t: VizTokens,
): RegionLayout | null {
  const l = regionLayout(data, posterior, layers, w, h);
  if (l === null) {
    if (frameOf(w, h, REGION_MARGIN) !== null) drawEmpty(ctx, w, h, t, "no data to show");
    return null;
  }
  const g = data.nGates;
  const single = isSingle(data);
  const post = fittingPosterior(data, posterior);
  const v = data.nValid;
  drawAxes(ctx, l.frame, t, {
    x: l.x,
    y: l.y,
    xLabel: data.meta.gates === null ? "data number" : "gate position",
    yLabel: yLabelOf(data),
    xFormat: data.meta.gates === null ? (x) => (Number.isInteger(x) ? String(x) : "") : undefined,
  });
  ctx.save();
  clipTo(ctx, l.frame);
  const buf = new Float64Array(4 * g + 4);
  ctx.setLineDash([]);
  // 1. prior p5–p95: fill only
  if (layers.prior && data.prior !== null) {
    ctx.fillStyle = t.prior;
    ctx.globalAlpha = PRIOR_FILL_ALPHA;
    fillRings(ctx, bandBetween(data.prior.p5, data.prior.p95, l.xPx, l.y));
    ctx.globalAlpha = 1;
  }
  // 2. observed curves: thin, translucent (context; the carriers below are opaque)
  if (layers.curves && data.nCurves > 0) {
    ctx.strokeStyle = t.series;
    ctx.lineWidth = single ? 2 : 1;
    ctx.globalAlpha = curveAlpha(data.nCurves);
    for (let r0 = 0; r0 < data.nCurves; r0 += LINES_PER_BATCH) {
      ctx.beginPath();
      for (let r = r0; r < Math.min(data.nCurves, r0 + LINES_PER_BATCH); r++) appendPath(ctx, buf, lineVertices(data.curves, r * g, g, l.xPx, l.y, buf));
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }
  // 3. observed p5–p95: light fill and solid 1 px edges (hidden for one sounding: no spread)
  if (layers.envelope && !single) {
    const lo = gated(data.obs.p5, v);
    const hi = gated(data.obs.p95, v);
    ctx.fillStyle = t.series;
    ctx.globalAlpha = ENVELOPE_FILL_ALPHA;
    fillRings(ctx, bandBetween(lo, hi, l.xPx, l.y));
    ctx.globalAlpha = 1;
    ctx.strokeStyle = t.series;
    ctx.lineWidth = 1;
    strokeLine(ctx, lo, l, buf);
    strokeLine(ctx, hi, l, buf);
  }
  // 4. noise: error bars at the observed p50; a lower end <= 0 on a log axis ends at the axis with no cap
  const noise = layers.noise ? noiseBars(data) : null;
  if (noise !== null) {
    ctx.strokeStyle = t.series;
    ctx.lineWidth = 1;
    const bottom = l.frame.top + l.frame.ph;
    ctx.beginPath();
    for (let i = 0; i < g; i++) {
      const a = noise.lo[i] as number;
      const b = noise.hi[i] as number;
      const px = l.xPx[i] as number;
      if (!Number.isFinite(a) || !Number.isFinite(b) || Number.isNaN(px) || (l.y.log && !(b > 0))) continue;
      const yHi = l.y.pxClamped(b);
      const lowCut = l.y.log && !(a > 0);
      const yLo = lowCut ? bottom : l.y.pxClamped(a);
      ctx.moveTo(px, yHi);
      ctx.lineTo(px, yLo);
      ctx.moveTo(px - CAP_HALF_PX, yHi);
      ctx.lineTo(px + CAP_HALF_PX, yHi);
      if (!lowCut) {
        ctx.moveTo(px - CAP_HALF_PX, yLo);
        ctx.lineTo(px + CAP_HALF_PX, yLo);
      }
    }
    ctx.stroke();
  }
  // 5. and 6. posterior predicted: p5–p95 dashed edges (4 3, no fill), p50 2 px dashed (6 3)
  if (layers.posterior && post !== null && post.nPost > 0) {
    ctx.strokeStyle = t.text;
    if (!single) {
      ctx.lineWidth = 1;
      ctx.setLineDash(BAND_DASH);
      strokeLine(ctx, gated(post.post.p5, v), l, buf);
      strokeLine(ctx, gated(post.post.p95, v), l, buf);
    }
    ctx.lineWidth = 2;
    ctx.setLineDash(MEDIAN_DASH);
    strokeLine(ctx, gated(post.post.p50, v), l, buf);
    ctx.setLineDash([]);
  }
  // 7. observed p50: 2 px solid
  const p50 = gated(data.obs.p50, v);
  ctx.strokeStyle = t.series;
  ctx.fillStyle = t.series;
  ctx.lineWidth = 2;
  strokeLine(ctx, p50, l, buf);
  markIsolated(ctx, p50, l, 5);
  ctx.restore();
  if (layers.posterior && post !== null && post.nPost === 0) {
    ctx.fillStyle = t.textMuted;
    ctx.font = `${t.fontSizePx}px ${t.font}`;
    ctx.textAlign = "right";
    ctx.textBaseline = "top";
    ctx.fillText("no predicted data", l.frame.left + l.frame.pw - 6, l.frame.top + 6);
  }
  return l;
}

/** Layer 8: the focus or hovered curve, 2 px accent over a 4 px text-colour halo (accent alone is 2.2:1 on dark). */
export function drawRegionHighlight(ctx: CanvasRenderingContext2D, l: RegionLayout, curves: readonly Float32Array[], t: VizTokens): void {
  if (curves.length === 0) return;
  const buf = new Float64Array(4 * l.xPx.length + 4);
  ctx.save();
  clipTo(ctx, l.frame);
  ctx.setLineDash([]);
  ctx.globalAlpha = 1;
  for (const [style, width] of [
    [t.text, 4],
    [t.accent, 2],
  ] as const) {
    ctx.strokeStyle = style;
    ctx.fillStyle = style;
    ctx.lineWidth = width;
    for (const c of curves) {
      strokeLine(ctx, c, l, buf);
      markIsolated(ctx, c, l, width + 3);
    }
  }
  ctx.restore();
}

// ---- picking ------------------------------------------------------------------------------------------

/** Screen positions of every curve, flat `[(k * G) * 2]` (NaN where a value cannot be placed). */
export function curvePixels(data: RegionData, l: RegionLayout): Float32Array {
  const g = data.nGates;
  const out = new Float32Array(data.nCurves * g * 2);
  for (let r = 0; r < data.nCurves; r++) {
    for (let i = 0; i < g; i++) {
      const o = 2 * (r * g + i);
      out[o] = l.xPx[i] as number;
      out[o + 1] = l.y.px(data.curves[r * g + i] as number);
    }
  }
  return out;
}

function segmentDistance2(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  const s = len2 > 0 ? Math.min(1, Math.max(0, ((px - ax) * dx + (py - ay) * dy) / len2)) : 0;
  const ex = ax + s * dx - px;
  const ey = ay + s * dy - py;
  return ex * ex + ey * ey;
}

/** Row of the curve nearest to `(px, py)` within `radius` px (distance to its segments, or to a lone point), else -1. */
export function nearestCurve(pixels: Float32Array, nCurves: number, g: number, px: number, py: number, radius = REGION_PICK_PX): number {
  let best = -1;
  let bestD = radius * radius;
  for (let r = 0; r < nCurves; r++) {
    const base = 2 * r * g;
    for (let i = 0; i < g; i++) {
      const ax = pixels[base + 2 * i] as number;
      const ay = pixels[base + 2 * i + 1] as number;
      if (Number.isNaN(ay)) continue;
      const hasNext = i + 1 < g && !Number.isNaN(pixels[base + 2 * i + 3] as number);
      const d = hasNext
        ? segmentDistance2(px, py, ax, ay, pixels[base + 2 * i + 2] as number, pixels[base + 2 * i + 3] as number)
        : (ax - px) ** 2 + (ay - py) ** 2;
      if (d < bestD || (best < 0 && d === bestD)) {
        best = r;
        bestD = d;
      }
    }
  }
  return best;
}

/** The data number whose x pixel is nearest to `px`. */
export function nearestGate(l: RegionLayout, px: number): number {
  let best = 0;
  let bestD = Infinity;
  l.xPx.forEach((x, i) => {
    const d = Math.abs(x - px);
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  });
  return best;
}

/** Row of file sounding `index` among the curves (they are sorted), or -1. */
export function curveRowOf(data: RegionData, index: number | null): number {
  if (index === null) return -1;
  const a = data.curveIndex;
  let lo = 0;
  let hi = a.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const v = a[mid] as number;
    if (v === index) return mid;
    if (v < index) lo = mid + 1;
    else hi = mid - 1;
  }
  return -1;
}

// ---- text ---------------------------------------------------------------------------------------------

const COUNT = new Intl.NumberFormat("en-US");
/** A count with thousands separators (`1,234`). */
export const formatCount = (n: number): string => COUNT.format(n);
const value = (v: number): string => (Number.isFinite(v) ? formatTick(v) : "no value");

/** The hovered curve: `Sounding #i, line L` and `data number g: value unit`. */
export function curveTooltip(data: RegionData, row: number, gate: number, line: number | null): [string, string] {
  const index = data.curveIndex[row] as number;
  const v = data.curves[row * data.nGates + gate] as number;
  const unit = data.meta.unit && Number.isFinite(v) ? ` ${data.meta.unit}` : "";
  return [`Sounding #${index}${line === null ? "" : `, line ${line}`}`, `data number ${gate}: ${value(v)}${unit}`];
}

/** Off the curves: the statistics at the nearest data number. */
export function statsTooltip(data: RegionData, gate: number): string {
  const o = data.obs;
  const n = data.nValid[gate] as number;
  return `data number ${gate}: p5 ${value(o.p5[gate] as number)}, p50 ${value(o.p50[gate] as number)}, p95 ${value(o.p95[gate] as number)} (${formatCount(n)} of ${formatCount(statsOf(data).nStats)} with a value)`;
}

/** The layers drawn now, in drawing order, as the summary names them. */
export function visibleLayerNames(data: RegionData, posterior: RegionPosterior | null, layers: RegionLayers): string[] {
  const single = isSingle(data);
  const post = fittingPosterior(data, posterior);
  const out: string[] = [];
  if (layers.prior && data.prior !== null) out.push("prior data p5–p95");
  if (layers.curves && data.nCurves > 0) out.push(`observed data of ${formatCount(data.nCurves)} ${data.nCurves === 1 ? "sounding" : "soundings"}`);
  if (layers.envelope && !single) out.push("observed p5–p95");
  if (layers.noise && noiseBars(data) !== null) out.push(`±2·median d_std (${data.meta.noise_source})`);
  if (layers.posterior && post !== null && post.nPost > 0) {
    if (!single) out.push(`posterior predicted p5–p95 (${formatCount(post.nPost)} soundings)`);
    out.push("posterior predicted p50");
  }
  out.push("observed p50");
  return out;
}

/** Over which soundings the statistics were computed (the route's `n_stats`, `stats_subsampled`). */
export function statsNote(data: RegionData): string {
  const n = data.meta.n_selected;
  const { nStats, subsampled } = statsOf(data);
  if (subsampled) return `Statistics over a random subsample of ${formatCount(nStats)} of the ${formatCount(n)} soundings.`;
  return n === 1 ? "Statistics of the one sounding." : `Statistics over all ${formatCount(nStats)} soundings.`;
}

/** True when `index` is in `sorted` (ascending, as `regionIndices` gives them). */
function sortedHas(sorted: ArrayLike<number>, index: number): boolean {
  let lo = 0;
  let hi = sorted.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const v = sorted[mid] as number;
    if (v === index) return true;
    if (v < index) lo = mid + 1;
    else hi = mid - 1;
  }
  return false;
}

/**
 * What the plot says about the focus: highlighted when it is one of the drawn curves, else a note when it is in the
 * region (`indices`: the region's file indices, ascending) but not drawn; null otherwise.
 */
export function regionFocusNote(data: RegionData, focus: number | null, indices: ArrayLike<number> | null = null): string | null {
  if (focus === null) return null;
  if (curveRowOf(data, focus) >= 0) return `Sounding #${focus}, the focus, is highlighted.`;
  if (indices !== null && sortedHas(indices, focus)) return `Sounding #${focus} is in the region but not among the drawn curves.`;
  return null;
}

/** The canvas description (`aria-describedby`): what is in the region, what is drawn and, when given, the focus note. */
export function regionSummary(
  data: RegionData,
  posterior: RegionPosterior | null,
  layers: RegionLayers,
  posteriorLoading = false,
  focusNote: string | null = null,
): string {
  const m = data.meta;
  const r = valueRange([gated(data.obs.p50, data.nValid)], false);
  const unit = m.unit ? ` ${m.unit}` : "";
  const parts = [
    `${formatCount(m.n_selected)} ${m.n_selected === 1 ? "sounding" : "soundings"} in the region, D${m.data}, ${formatCount(data.nGates)} data ${data.nGates === 1 ? "number" : "numbers"}.`,
    statsNote(data),
    r === null ? "No observed values." : `Observed p50 from ${formatTick(r.lo)} to ${formatTick(r.hi)}${unit}.`,
    `Shown: ${visibleLayerNames(data, posterior, layers).join(", ")}.`,
  ];
  const post = fittingPosterior(data, posterior);
  if (posteriorLoading) parts.push("Posterior predicted data are loading.");
  else if (layers.posterior && post !== null && post.nPost === 0) parts.push("No predicted data: no sounding of the region has accepted realizations.");
  if (focusNote !== null) parts.push(focusNote);
  return parts.join(" ");
}
