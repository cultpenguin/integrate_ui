// The region mode of the one data plot (docs/design/data-browser.md, "One data plot: focus and region"): the layers back
// to front in their styles, the single-value histogram variant, the hover pick and every text (title, legend, caption,
// tooltip, table). Already-computed arrays only (AGENT.md rule 2): curves, percentiles and counts come from the routes
// (`/data/region`, `/data/region/posterior`, `/data/prior`, `/data/sounding`); here they are only placed on the axes
// and, in histogram mode, binned for drawing as the single mode already does.
import type { SoundingData } from "./arrays";
import { postCurvesOf, statsOf, type RegionData, type RegionPosterior } from "./regionData";
import {
  BAND_K,
  DATA_NUMBER_BASE,
  LINES_PER_BATCH,
  PRIOR_ALPHA,
  STALE_FACTOR,
  appendPath,
  bandEdges,
  clipTo,
  drawAxes,
  drawEmpty,
  fillRings,
  frameOf,
  type Frame,
} from "./SoundingView";
import { lineBandRings, lineVertices, makeScale, padRange, valueRange, type Range, type Scale } from "./soundingLayout";
import { formatCount, formatTick } from "./ticks";
import { NOT_INVERTED_READOUT, regionNoPosteriorDataSentence, regionPosteriorDataSentence } from "./notInverted";
import type { VizTokens } from "./tokens";

// ---- shared helpers (also used by the region posterior plots) -------------------------------------------

/** A count with thousands separators (`1,234`); defined in `ticks.ts`, re-exported for the region views. */
export { formatCount };

/** Hover picks the nearest curve within this screen distance (CSS px). */
const REGION_PICK_PX = 6;

/** Bins of the single-value histograms (the library uses 50 over each sample's own range; one shared range here). */
export const HISTOGRAM_BINS = 30;

/** Density histogram of `values` over `[lo, hi]` with `bins` bins (finite values only); integral 1, or zeros. */
export function densityHistogram(values: ArrayLike<number> | null, lo: number, hi: number, bins: number): Float64Array {
  const out = new Float64Array(bins);
  if (values === null || !(hi > lo)) return out;
  let n = 0;
  for (let i = 0; i < values.length; i++) {
    const v = values[i] as number;
    if (!Number.isFinite(v) || v < lo || v > hi) continue;
    const b = Math.min(bins - 1, Math.floor(((v - lo) / (hi - lo)) * bins));
    out[b] = (out[b] as number) + 1;
    n += 1;
  }
  const width = (hi - lo) / bins;
  if (n > 0) for (let b = 0; b < bins; b++) out[b] = (out[b] as number) / (n * width);
  return out;
}

/** `values` with NaN at the data numbers no sounding has a value for (gaps, never bridged). */
function gated(values: ArrayLike<number>, nValid: ArrayLike<number>): Float64Array {
  const out = new Float64Array(values.length);
  for (let i = 0; i < values.length; i++) out[i] = (nValid[i] as number) > 0 ? (values[i] as number) : Number.NaN;
  return out;
}

/**
 * Closed rings between `lo` and `hi` per run of data numbers where both can be placed (hi > 0 on a log axis; a lower
 * edge <= 0 is pinned to the axis edge).
 */
function bandBetween(lo: ArrayLike<number>, hi: ArrayLike<number>, xPx: ArrayLike<number>, y: Scale): number[][] {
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
function nearestCurve(pixels: Float32Array, nCurves: number, g: number, px: number, py: number, radius = REGION_PICK_PX): number {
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
export function nearestGate(xPx: ArrayLike<number>, px: number): number {
  let best = 0;
  let bestD = Infinity;
  for (let i = 0; i < xPx.length; i++) {
    const d = Math.abs((xPx[i] as number) - px);
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  }
  return best;
}

// ---- styles (data-browser.md §Layers in region mode) ----------------------------------------------------

/** Layer 2: the observed p5–p95 fill. */
export const OBS_BAND_ALPHA = 0.12;
/** Layer 6: the observed p50, 2 px long dashes. */
export const P50_DASH: readonly number[] = [8, 4];
/** Layer 4: the square marker at each data number of an observed curve. */
export const OBS_MARKER_PX = 3;
/** Layers 7 and 8 (as single mode): the focus band and its dashed edges, the focus line, its markers and halo. */
const FOCUS_BAND_ALPHA = 0.2;
const FOCUS_DASH: readonly number[] = [4, 3];
const FOCUS_WIDTH = 2.5;
const FOCUS_MARKER_PX = 4;
export const FOCUS_HALO_PX = 6;
/** Histogram mode: prior and posterior bars (as single mode), the observed outline. */
const PRIOR_HIST_ALPHA = 0.5;
const POST_HIST_ALPHA = 0.4;
const OBS_OUTLINE_PX = 1.5;

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
/** Layer 3: `clamp(40 / n, 0.15, 0.4)` (0.2 at 200; 0.4, the single mode's value, at <= 100). */
export const postCurveAlpha = (n: number): number => clamp(40 / Math.max(1, n), 0.15, 0.4);
/** Layer 4: `clamp(15 / n, 0.05, 0.5)` for line and markers. */
export const obsCurveAlpha = (n: number): number => clamp(15 / Math.max(1, n), 0.05, 0.5);

// ---- input ------------------------------------------------------------------------------------------------

/** What the region mode draws; the families are already checked to belong to this data type (`fitRegion`). */
export interface RegionPlotInput {
  /** The focus sounding (layers 1, 7, 8: its prior sample, observed data and band); null while it loads. */
  readonly focus: SoundingData | null;
  readonly showPrior: boolean;
  /** No prior layer (a merged posterior: each interval has its own prior). */
  readonly noPrior: boolean;
  /** `/data/region` (layers 2, 4, 5, 6). */
  readonly observed: RegionData | null;
  /** `observed` belongs to an older region: faded, never picked. */
  readonly observedStale: boolean;
  /** `/data/region/posterior` with curves (layer 3). */
  readonly posterior: RegionPosterior | null;
  readonly posteriorStale: boolean;
}

/** Data numbers G of the plot: the focus's, else the region answers'. 0: nothing to place. */
export function regionGates(input: Pick<RegionPlotInput, "focus" | "observed" | "posterior">): number {
  return input.focus?.meta.nGates ?? input.observed?.nGates ?? input.posterior?.nGates ?? 0;
}

/** The answers that fit `g` data numbers and data type `dataId` (an answer of another type is not drawn). */
export function fitRegion<T extends { nGates: number; meta: { data: number } }>(answer: T | null, g: number, dataId: number | undefined): T | null {
  if (answer === null || g < 1 || answer.nGates !== g) return null;
  return dataId === undefined || answer.meta.data === dataId ? answer : null;
}

/** One sounding in the region: no spread, so no observed band and p50 (layers 2, 5, 6). */
const hasSpread = (o: RegionData): boolean => o.meta.n_selected > 1;
const priorShown = (input: RegionPlotInput): Float32Array | null =>
  input.showPrior && !input.noPrior && input.focus !== null && input.focus.nrPrior > 0 ? input.focus.dPrior : null;
const drawnPostCurves = (input: RegionPlotInput): Float32Array | null =>
  input.posterior !== null && postCurvesOf(input.posterior).n > 0 ? postCurvesOf(input.posterior).curves : null;

/**
 * The values the axis must cover (layers 1 to 8), of the `fresh` families or of the `stale` ones only: the steady axis
 * keeps the fresh need and only shows the stale one while it lasts. Log axis (positive values) with curves, linear for a
 * histogram (G = 1).
 */
export function regionNeed(input: RegionPlotInput, which: "fresh" | "stale"): Range | null {
  const single = regionGates(input) === 1;
  const fresh = which === "fresh";
  const arrays: (ArrayLike<number> | null)[] = [];
  if (fresh) {
    arrays.push(priorShown(input));
    const f = input.focus;
    if (f !== null) {
      const band = bandEdges(f);
      arrays.push(f.dObs, band?.upper ?? null, band?.lower ?? null);
    }
  }
  const o = input.observed;
  if (o !== null && input.observedStale !== fresh) {
    arrays.push(o.curves);
    if (hasSpread(o)) arrays.push(gated(o.obs.p5, o.nValid), gated(o.obs.p50, o.nValid), gated(o.obs.p95, o.nValid));
  }
  if (input.posterior !== null && input.posteriorStale !== fresh) arrays.push(drawnPostCurves(input));
  return valueRange(arrays, !single);
}

const union = (a: Range | null, b: Range | null): Range | null =>
  a === null ? b : b === null ? a : { lo: Math.min(a.lo, b.lo), hi: Math.max(a.hi, b.hi) };

export interface RegionPlotLayout {
  readonly frame: Frame;
  readonly x: Scale;
  readonly y: Scale;
  /** Pixel x of each data number (curves mode). */
  readonly xPx: Float64Array;
  readonly g: number;
  /** Histogram mode (one value per sounding): x is the data value, y the density. */
  readonly histogram: boolean;
}

/** x positions of the data numbers: the file's gates, else 0..G-1 (the library's `Data #`). */
function gatePositions(input: RegionPlotInput, g: number): readonly number[] {
  return input.focus?.meta.gates ?? input.observed?.meta.gates ?? Array.from({ length: g }, (_, i) => i + DATA_NUMBER_BASE);
}

/**
 * Scales of the curves mode for a canvas of `w` x `h` CSS px. `yRange`: a fixed (already padded) axis, e.g. the steady
 * one; null: fit what is drawn. null when the canvas is too small or nothing can be drawn.
 */
export function regionCurvesLayout(input: RegionPlotInput, w: number, h: number, yRange: Range | null): RegionPlotLayout | null {
  const frame = frameOf(w, h);
  const g = regionGates(input);
  if (frame === null || g < 1) return null;
  const yp = yRange ?? ((r) => (r === null ? null : padRange(r, true)))(union(regionNeed(input, "fresh"), regionNeed(input, "stale")));
  if (yp === null) return null;
  const xs = gatePositions(input, g);
  const xr = padRange({ lo: Math.min(...xs), hi: Math.max(...xs) }, false, g > 1 ? 0.03 : 0);
  const x = makeScale(xr.lo, xr.hi, false, frame.left, frame.left + frame.pw);
  const y = makeScale(yp.lo, yp.hi, true, frame.top + frame.ph, frame.top);
  return { frame, x, y, xPx: Float64Array.from(xs, (v) => x.px(v)), g, histogram: false };
}

// ---- drawing: curves ---------------------------------------------------------------------------------------

/** `rows` polylines of `flat` (`[rows * g]`) in batches: one path and one stroke per batch. */
function strokeRows(ctx: CanvasRenderingContext2D, flat: ArrayLike<number>, rows: number, l: RegionPlotLayout, buf: Float64Array): void {
  for (let r0 = 0; r0 < rows; r0 += LINES_PER_BATCH) {
    ctx.beginPath();
    for (let r = r0; r < Math.min(rows, r0 + LINES_PER_BATCH); r++) appendPath(ctx, buf, lineVertices(flat, r * l.g, l.g, l.xPx, l.y, buf));
    ctx.stroke();
  }
}

/** A square of `size` px at every value of `rows` curves that can be placed (one path, one fill per batch). */
function markRows(ctx: CanvasRenderingContext2D, flat: ArrayLike<number>, rows: number, l: RegionPlotLayout, size: number): void {
  for (let r0 = 0; r0 < rows; r0 += LINES_PER_BATCH) {
    ctx.beginPath();
    for (let r = r0; r < Math.min(rows, r0 + LINES_PER_BATCH); r++) {
      for (let i = 0; i < l.g; i++) {
        const py = l.y.px(flat[r * l.g + i] as number);
        if (!Number.isNaN(py)) ctx.rect((l.xPx[i] as number) - size / 2, py - size / 2, size, size);
      }
    }
    ctx.fill();
  }
}

function strokeOne(ctx: CanvasRenderingContext2D, values: ArrayLike<number>, l: RegionPlotLayout, buf: Float64Array): void {
  ctx.beginPath();
  appendPath(ctx, buf, lineVertices(values, 0, values.length, l.xPx, l.y, buf));
  ctx.stroke();
}

/** Layers 1–8, back to front, in the contract's styles (they differ by width, markers, dash and opacity, not only hue). */
function drawCurves(ctx: CanvasRenderingContext2D, l: RegionPlotLayout, input: RegionPlotInput, t: VizTokens): void {
  const g = l.g;
  const buf = new Float64Array(4 * g + 4);
  const o = input.observed;
  const post = input.posterior;
  const focus = input.focus;
  const obsFade = input.observedStale ? STALE_FACTOR : 1;
  const postFade = input.posteriorStale ? STALE_FACTOR : 1;
  ctx.save();
  clipTo(ctx, l.frame);
  ctx.setLineDash([]);
  ctx.lineWidth = 1;
  // 1. prior realizations (the focus's sample: the same for every sounding)
  const prior = priorShown(input);
  if (prior !== null && focus !== null) {
    ctx.strokeStyle = t.prior;
    ctx.globalAlpha = PRIOR_ALPHA * (focus.meta.staleCurves === true ? STALE_FACTOR : 1);
    strokeRows(ctx, prior, focus.nrPrior, l, buf);
  }
  const spread = o !== null && hasSpread(o);
  const lo = spread ? gated(o.obs.p5, o.nValid) : null;
  const hi = spread ? gated(o.obs.p95, o.nValid) : null;
  // 2. observed p5–p95 fill (behind the posterior, so the predicted curves read against it)
  if (lo !== null && hi !== null) {
    ctx.fillStyle = t.series;
    ctx.globalAlpha = OBS_BAND_ALPHA * obsFade;
    fillRings(ctx, bandBetween(lo, hi, l.xPx, l.y));
  }
  // 3. posterior predicted realizations
  const pc = drawnPostCurves(input);
  if (pc !== null && post !== null) {
    ctx.strokeStyle = t.text;
    ctx.lineWidth = 1;
    const n = postCurvesOf(post).n;
    ctx.globalAlpha = postCurveAlpha(n) * postFade;
    strokeRows(ctx, pc, n, l, buf);
  }
  // 4. observed curves of the region, with a square marker at each data number
  if (o !== null && o.nCurves > 0) {
    ctx.strokeStyle = t.series;
    ctx.fillStyle = t.series;
    ctx.lineWidth = 1;
    ctx.globalAlpha = obsCurveAlpha(o.nCurves) * obsFade;
    strokeRows(ctx, o.curves, o.nCurves, l, buf);
    markRows(ctx, o.curves, o.nCurves, l, OBS_MARKER_PX);
  }
  // 5. observed band edges (opaque carriers) and 6. observed p50 (2 px long dashes)
  if (o !== null && lo !== null && hi !== null) {
    ctx.strokeStyle = t.series;
    ctx.globalAlpha = obsFade;
    ctx.lineWidth = 1;
    strokeOne(ctx, lo, l, buf);
    strokeOne(ctx, hi, l, buf);
    ctx.lineWidth = 2;
    ctx.setLineDash(P50_DASH as number[]);
    strokeOne(ctx, gated(o.obs.p50, o.nValid), l, buf);
    ctx.setLineDash([]);
  }
  ctx.globalAlpha = 1;
  // 7. focus +-2 sigma band and 8. focus observed data over a surface halo
  if (focus !== null && focus.dObs !== null && focus.meta.nGates === g) {
    const band = bandEdges(focus);
    if (band !== null && focus.dStd !== null) {
      ctx.fillStyle = t.series;
      ctx.globalAlpha = FOCUS_BAND_ALPHA;
      fillRings(ctx, lineBandRings(focus.dObs, focus.dStd, BAND_K, l.xPx, l.y));
      ctx.globalAlpha = 1;
      ctx.strokeStyle = t.series;
      ctx.lineWidth = 1;
      ctx.setLineDash(FOCUS_DASH as number[]);
      strokeOne(ctx, band.upper, l, buf);
      strokeOne(ctx, band.lower, l, buf);
      ctx.setLineDash([]);
    }
    for (const [style, width, marker] of [
      [t.surface, FOCUS_HALO_PX, FOCUS_MARKER_PX + FOCUS_HALO_PX - FOCUS_WIDTH],
      [t.series, FOCUS_WIDTH, FOCUS_MARKER_PX],
    ] as const) {
      ctx.strokeStyle = style;
      ctx.fillStyle = style;
      ctx.lineWidth = width;
      strokeOne(ctx, focus.dObs, l, buf);
      markRows(ctx, focus.dObs, 1, l, marker);
    }
  }
  ctx.restore();
}

// ---- drawing: one value per sounding (histogram mode) --------------------------------------------------

/** The x range of the region histograms: every layer (prior, posterior, observed values, p5–p95, focus +-2 std). */
export function regionHistogramRange(input: RegionPlotInput): Range | null {
  return union(regionNeed(input, "fresh"), regionNeed(input, "stale"));
}

export function regionHistogramLayout(input: RegionPlotInput, w: number, h: number, xRange: Range | null): (RegionPlotLayout & { bins: { prior: Float64Array; post: Float64Array; obs: Float64Array } }) | null {
  const frame = frameOf(w, h);
  const xr = xRange ?? ((r) => (r === null ? null : padRange(r, false)))(regionHistogramRange(input));
  if (frame === null || xr === null) return null;
  const bins = {
    prior: densityHistogram(priorShown(input), xr.lo, xr.hi, HISTOGRAM_BINS),
    post: densityHistogram(drawnPostCurves(input), xr.lo, xr.hi, HISTOGRAM_BINS),
    obs: densityHistogram(input.observed?.curves ?? null, xr.lo, xr.hi, HISTOGRAM_BINS),
  };
  const top = Math.max(...bins.prior, ...bins.post, ...bins.obs, 0);
  const x = makeScale(xr.lo, xr.hi, false, frame.left, frame.left + frame.pw);
  const y = makeScale(0, top > 0 ? top * 1.08 : 1, false, frame.top + frame.ph, frame.top);
  return { frame, x, y, xPx: Float64Array.of(Number.NaN), g: 1, histogram: true, bins };
}

function drawHistograms(ctx: CanvasRenderingContext2D, l: NonNullable<ReturnType<typeof regionHistogramLayout>>, input: RegionPlotInput, t: VizTokens): void {
  const f = l.frame;
  const bottom = f.top + f.ph;
  const lo = l.x.lo;
  const binW = (l.x.hi - lo) / HISTOGRAM_BINS;
  const obsFade = input.observedStale ? STALE_FACTOR : 1;
  const postFade = input.posteriorStale ? STALE_FACTOR : 1;
  const priorFade = input.focus?.meta.staleCurves === true ? STALE_FACTOR : 1;
  ctx.save();
  clipTo(ctx, f);
  ctx.setLineDash([]);
  const bars = (hist: Float64Array, colour: string, alpha: number): void => {
    ctx.fillStyle = colour;
    ctx.globalAlpha = alpha;
    hist.forEach((v, b) => {
      if (!(v > 0)) return;
      const x0 = l.x.px(lo + b * binW);
      const x1 = l.x.px(lo + (b + 1) * binW);
      const y0 = l.y.px(v);
      ctx.fillRect(x0, y0, Math.max(1, x1 - x0 - 1), bottom - y0);
    });
  };
  const vertical = (v: number): void => {
    ctx.beginPath();
    ctx.moveTo(l.x.px(v), f.top);
    ctx.lineTo(l.x.px(v), bottom);
    ctx.stroke();
  };
  // 1. prior and 2. posterior: filled bars
  bars(l.bins.prior, t.prior, PRIOR_HIST_ALPHA * priorFade);
  bars(l.bins.post, t.text, POST_HIST_ALPHA * postFade);
  const o = input.observed;
  // 3. observed values: a step outline, no fill (outline vs fill: not colour only)
  if (o !== null && o.nCurves > 0) {
    ctx.strokeStyle = t.series;
    ctx.lineWidth = OBS_OUTLINE_PX;
    ctx.globalAlpha = obsFade;
    ctx.beginPath();
    ctx.moveTo(l.x.px(lo), bottom);
    l.bins.obs.forEach((v, b) => {
      ctx.lineTo(l.x.px(lo + b * binW), l.y.px(v));
      ctx.lineTo(l.x.px(lo + (b + 1) * binW), l.y.px(v));
    });
    ctx.lineTo(l.x.px(l.x.hi), bottom);
    ctx.stroke();
  }
  // 4. observed p5–p95 span (opaque edges) and p50 (2 px long dashes), over all the region's soundings
  if (o !== null && hasSpread(o) && (o.nValid[0] as number) > 0) {
    const p5 = o.obs.p5[0] as number;
    const p50 = o.obs.p50[0] as number;
    const p95 = o.obs.p95[0] as number;
    if (Number.isFinite(p5) && Number.isFinite(p95)) {
      ctx.fillStyle = t.series;
      ctx.globalAlpha = OBS_BAND_ALPHA * obsFade;
      ctx.fillRect(l.x.px(p5), f.top, l.x.px(p95) - l.x.px(p5), f.ph);
      ctx.globalAlpha = obsFade;
      ctx.strokeStyle = t.series;
      ctx.lineWidth = 1;
      vertical(p5);
      vertical(p95);
    }
    if (Number.isFinite(p50)) {
      ctx.globalAlpha = obsFade;
      ctx.strokeStyle = t.series;
      ctx.lineWidth = 2;
      ctx.setLineDash(P50_DASH as number[]);
      vertical(p50);
      ctx.setLineDash([]);
    }
  }
  ctx.globalAlpha = 1;
  // 5. focus: the observed value over a surface halo, dashed +-2 std lines
  const obs = input.focus?.dObs?.[0];
  const std = input.focus?.dStd?.[0];
  if (obs !== undefined && Number.isFinite(obs)) {
    for (const [style, width] of [
      [t.surface, FOCUS_HALO_PX],
      [t.series, FOCUS_WIDTH],
    ] as const) {
      ctx.strokeStyle = style;
      ctx.lineWidth = width;
      vertical(obs);
    }
    if (std !== undefined && Number.isFinite(std) && input.focus?.meta.noiseSource !== "none") {
      ctx.lineWidth = 1;
      ctx.setLineDash(FOCUS_DASH as number[]);
      vertical(obs - BAND_K * std);
      vertical(obs + BAND_K * std);
      ctx.setLineDash([]);
    }
  }
  ctx.restore();
}

/** The layout `drawRegionPlot` uses for these arguments, without drawing (the hover pick needs the same scales). */
export function regionPlotLayout(input: RegionPlotInput, w: number, h: number, axis: Range | null = null): RegionPlotLayout | null {
  return regionGates(input) === 1 ? regionHistogramLayout(input, w, h, axis) : regionCurvesLayout(input, w, h, axis);
}

/**
 * The region mode's base drawing (layers 1–8, or the histogram variant for one value per sounding). `axis`: a fixed,
 * padded value range (the steady axis); null fits what is drawn. Returns the layout the hover pick uses.
 */
export function drawRegionPlot(ctx: CanvasRenderingContext2D, w: number, h: number, input: RegionPlotInput, t: VizTokens, axis: Range | null = null): RegionPlotLayout | null {
  const g = regionGates(input);
  if (g === 1) {
    const l = regionHistogramLayout(input, w, h, axis);
    if (l === null) {
      if (frameOf(w, h) !== null) drawEmpty(ctx, w, h, t, "no data to show");
      return null;
    }
    drawAxes(ctx, l.frame, t, { x: l.x, y: l.y, xLabel: "data value", yLabel: "density" });
    drawHistograms(ctx, l, input, t);
    return l;
  }
  const l = regionCurvesLayout(input, w, h, axis);
  if (l === null) {
    if (frameOf(w, h) !== null) drawEmpty(ctx, w, h, t, "no data to show");
    return null;
  }
  const gates = input.focus?.meta.gates ?? input.observed?.meta.gates ?? null;
  drawAxes(ctx, l.frame, t, {
    x: l.x,
    y: l.y,
    xLabel: gates === null ? "data number" : "gate position",
    yLabel: "data value (log scale)",
    xFormat: gates === null ? (v) => (Number.isInteger(v) ? String(v) : "") : undefined,
  });
  drawCurves(ctx, l, input, t);
  return l;
}

/** Layer 9: the hovered curve, 2 px accent over a 4 px text-colour halo (accent alone is 2.2:1 on the dark surface). */
export function drawRegionHover(ctx: CanvasRenderingContext2D, l: RegionPlotLayout, curve: ArrayLike<number>, t: VizTokens): void {
  if (l.histogram) return;
  const buf = new Float64Array(4 * l.g + 4);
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
    strokeOne(ctx, curve, l, buf);
    markRows(ctx, curve, 1, l, width + 2);
  }
  ctx.restore();
}

// ---- picking ----------------------------------------------------------------------------------------------

export type CurveFamily = "observed" | "posterior";

/** Screen positions of `rows` curves of `flat`, `[(rows * G) * 2]` (NaN where a value cannot be placed). */
export function curvePixelsOf(flat: ArrayLike<number>, rows: number, l: RegionPlotLayout): Float32Array {
  const g = l.g;
  const out = new Float32Array(rows * g * 2);
  for (let r = 0; r < rows; r++) {
    for (let i = 0; i < g; i++) {
      const o = 2 * (r * g + i);
      out[o] = l.xPx[i] as number;
      out[o + 1] = l.y.px(flat[r * g + i] as number);
    }
  }
  return out;
}

/** The pickable curves of a drawing: only the fresh families, never in histogram mode, never the prior. */
export interface RegionPickable {
  readonly observed: Float32Array | null;
  readonly posterior: Float32Array | null;
}

export function regionPickable(input: RegionPlotInput, l: RegionPlotLayout | null): RegionPickable {
  if (l === null || l.histogram) return { observed: null, posterior: null };
  const o = input.observed;
  const p = input.posterior === null ? null : postCurvesOf(input.posterior);
  return {
    observed: o !== null && !input.observedStale && o.nCurves > 0 ? curvePixelsOf(o.curves, o.nCurves, l) : null,
    posterior: p !== null && !input.posteriorStale && p.n > 0 ? curvePixelsOf(p.curves, p.n, l) : null,
  };
}

/** The curve under `(px, py)`: the nearest observed curve within 6 px, else the nearest posterior realization. */
export function pickRegionCurve(input: RegionPlotInput, pick: RegionPickable, g: number, px: number, py: number): { family: CurveFamily; row: number } | null {
  if (pick.observed !== null && input.observed !== null) {
    const row = nearestCurve(pick.observed, input.observed.nCurves, g, px, py);
    if (row >= 0) return { family: "observed", row };
  }
  if (pick.posterior !== null && input.posterior !== null) {
    const row = nearestCurve(pick.posterior, postCurvesOf(input.posterior).n, g, px, py);
    if (row >= 0) return { family: "posterior", row };
  }
  return null;
}

/** The file sounding of a picked curve (`curve_index` or `post_curve_index`). */
export function soundingOfCurve(input: RegionPlotInput, family: CurveFamily, row: number): number | null {
  const index = family === "observed" ? input.observed?.curveIndex[row] : input.posterior === null ? undefined : postCurvesOf(input.posterior).index[row];
  return index === undefined ? null : index;
}

/** The values of a picked curve (a view `[G]`). */
export function curveOf(input: RegionPlotInput, family: CurveFamily, row: number): Float32Array | null {
  if (family === "observed") return input.observed === null ? null : input.observed.curve(row);
  if (input.posterior === null) return null;
  const p = postCurvesOf(input.posterior);
  if (!Number.isInteger(row) || row < 0 || row >= p.n) return null;
  return p.curves.subarray(row * input.posterior.nGates, (row + 1) * input.posterior.nGates);
}

// ---- text ---------------------------------------------------------------------------------------------------

const value = (v: number): string => (Number.isFinite(v) ? formatTick(v) : "no value");
const soundings = (n: number): string => `${formatCount(n)} ${n === 1 ? "sounding" : "soundings"}`;

/** The hovered curve: `Sounding #i, line L: observed` (or `posterior predicted`) and `data number g: value unit`. */
export function regionCurveTooltip(input: RegionPlotInput, family: CurveFamily, row: number, gate: number, line: number | null): [string, string] {
  const index = soundingOfCurve(input, family, row);
  const v = curveOf(input, family, row)?.[gate] ?? Number.NaN;
  const unit = input.observed?.meta.unit && Number.isFinite(v) ? ` ${input.observed.meta.unit}` : "";
  return [
    `Sounding #${index ?? "?"}${line === null ? "" : `, line ${line}`}: ${family === "observed" ? "observed" : "posterior predicted"}`,
    `data number ${gate}: ${value(v)}${unit}`,
  ];
}

/** Off the curves, at the nearest data number: the observed percentiles over all the region's soundings. */
export function regionStatsTooltip(o: RegionData, gate: number): string {
  const n = o.nValid[gate] as number;
  return `data number ${gate}: observed p5 ${value(o.obs.p5[gate] as number)}, p50 ${value(o.obs.p50[gate] as number)}, p95 ${value(o.obs.p95[gate] as number)} (${formatCount(n)} of ${formatCount(statsOf(o).nStats)} with a value)`;
}

/** `Data of 1,234 soundings in the region (D1); focus: Sounding #1250, line 100201` (+ ` (outside the region)`). */
export function regionTitle(nSelected: number, dataId: number | null, focusLabel: string, focusInRegion: boolean): string {
  return `Data of ${soundings(nSelected)} in the region${dataId === null ? "" : ` (D${dataId})`}; focus: ${focusLabel}${focusInRegion ? "" : " (outside the region)"}`;
}

export interface LegendItem {
  readonly kind: string;
  readonly text: string;
}

/** The static legend of the region mode, in the contract's order; an item only when its layer is drawn. */
export function regionLegend(input: RegionPlotInput): LegendItem[] {
  const histogram = regionGates(input) === 1;
  const o = input.observed;
  const p = input.posterior;
  const f = input.focus;
  const items: LegendItem[] = [];
  if (o !== null && o.nCurves > 0) {
    const all = o.nCurves === o.meta.n_selected ? "all " : "";
    items.push(
      histogram
        ? { kind: "region-hist", text: `observed values of ${all}${soundings(o.nCurves)} (outline histogram)` }
        : { kind: "region-obs", text: `observed data of ${all}${soundings(o.nCurves)}` },
    );
  }
  if (o !== null && hasSpread(o)) {
    const { nStats, subsampled } = statsOf(o);
    const over = subsampled ? `a random ${formatCount(nStats)} of ${soundings(o.meta.n_selected)}` : `all ${soundings(nStats)}`;
    items.push({ kind: "region-band", text: `observed p5–p95, ${over}` });
    items.push({ kind: "region-p50", text: `observed p50, ${over}` });
  }
  if (f !== null && f.dObs !== null) {
    items.push({ kind: "obs", text: `focus: Sounding #${f.meta.index} observed ${histogram ? "value" : "data"}` });
    if (bandEdges(f) !== null) items.push({ kind: "band", text: "+- 2 standard deviations" });
  }
  const pc = p === null ? null : postCurvesOf(p);
  if (pc !== null && pc.n > 0) {
    items.push({
      kind: "pred",
      text: `posterior: predicted data of ${formatCount(pc.n)} accepted realizations from ${soundings(pc.soundings)}${histogram ? " (histogram)" : ""}`,
    });
  }
  const prior = priorShown(input);
  if (prior !== null && f !== null) items.push({ kind: "prior", text: `prior data (random sample of ${formatCount(f.nrPrior)})` });
  return items;
}

const fmt = (v: number | null): string => (v === null ? "n/a" : formatTick(v));

export interface RegionCaptionInput {
  readonly input: RegionPlotInput;
  /** Soundings in the region (the answer's `n_selected`, or the request's count before it). */
  readonly nSelected: number;
  readonly dataId: number | null;
  /** `label (unit)` of the data type. */
  readonly quantity?: string;
  readonly focusInRegion: boolean;
  readonly focusLine: number | null;
  /** "post": a POST file (posterior layer possible); "data": a DATA file; undefined: unknown (no library sentence). */
  readonly fileKind?: "post" | "data";
  /** True when the posterior answer of this region has arrived (sentence 3 then says what it holds). */
  readonly posteriorAnswered: boolean;
}

/**
 * The library call closest to the region plot (sentence 6), as full text: what the folded `Show Python` holds
 * (ADR-0016). Null when the file kind is unknown.
 */
export function regionLibraryCall(c: Pick<RegionCaptionInput, "fileKind" | "dataId">): string | null {
  if (c.fileKind === "post") return `integrate.plot_data_prior_post(f_post_h5, i_plot=-1, nr=200${c.dataId === null ? "" : `, id=${c.dataId}`})`;
  if (c.fileKind === "data") return `integrate.plot_data(f_data_h5, i_plot=ii${c.dataId === null ? "" : `, Dkey='D${c.dataId}'`}, plType='plot')`;
  return null;
}

/**
 * The caption of the region mode: sentences 1–7 of the contract, each when its layer exists. Full (the plot's
 * `aria-label`) it says the whole library call; `folded` (the visible paragraph, ADR-0016) does not name it: the
 * `Library call:` label of the `Show Python` disclosure right below does, the disclosure holds the call.
 */
export function regionCaption(c: RegionCaptionInput, folded = false): string {
  const { input } = c;
  const histogram = regionGates(input) === 1;
  const o = input.observed;
  const p = input.posterior;
  const f = input.focus;
  const id = c.dataId === null ? "" : `D${c.dataId}`;
  const parts = [`Region of ${soundings(c.nSelected)}${id === "" ? "" : `, ${id}`}${c.quantity ? ` of ${c.quantity}` : ""}.`];
  if (o !== null) {
    const seed = o.meta.seed;
    const all = o.nCurves === o.meta.n_selected;
    if (histogram) {
      parts.push(all ? "Observed values of all of them as an outline histogram." : `Observed values of ${formatCount(o.nCurves)} of them (a random sample, seed ${seed}) as an outline histogram.`);
    } else {
      parts.push(all ? "Observed data of all of them as thin lines with dots." : `Observed data of ${formatCount(o.nCurves)} of them (a random sample, seed ${seed}) as thin lines with dots.`);
    }
    if (hasSpread(o)) {
      const { nStats, subsampled } = statsOf(o);
      const over = subsampled
        ? `a random ${formatCount(nStats)} of the ${soundings(o.meta.n_selected)} (seed ${seed})`
        : `all ${soundings(nStats)} of the region`;
      parts.push(
        histogram
          ? `Shaded span: 5th to 95th percentile of the observed values of ${over}; long-dashed line: their median (p50).`
          : `Shaded band: 5th to 95th percentile of the observed data of ${over}, per data number; long-dashed line: their median (p50). Computed on the server over ${subsampled ? "that sample" : "every sounding"}, not only the drawn curves.`,
      );
    }
  }
  if (p !== null && c.posteriorAnswered) {
    const pc = postCurvesOf(p);
    // soundings of the region not inverted in this run: left out by the route, said here (design inversion-rejection §8)
    const skipped = p.meta.n_not_inverted ?? 0;
    if (pc.n > 0) {
      const each = pc.perMin === pc.perMax ? `${formatCount(pc.perMin)} each` : `${formatCount(pc.perMin)} to ${formatCount(pc.perMax)} each`;
      parts.push(`Posterior predicted data: ${formatCount(pc.n)} accepted realizations from ${formatCount(pc.soundings)} of these soundings (${each}, the first of each one's i_use).`);
      if (skipped > 0) parts.push(regionPosteriorDataSentence(pc.soundings, skipped));
    } else if (skipped > 0) parts.push(regionNoPosteriorDataSentence(skipped, p.meta.n_selected));
    else parts.push("None of the region's soundings has posterior predicted data.");
  }
  if (f !== null && f.nrPrior > 0 && !input.noPrior) {
    parts.push(input.showPrior ? `A random sample of ${formatCount(f.nrPrior)} prior realizations behind.` : `A prior sample of ${formatCount(f.nrPrior)} is hidden.`);
  }
  if (f !== null) {
    const m = f.meta;
    const what = f.dObs === null ? "no observed data" : bandEdges(f) !== null ? "observed data with +-2 standard deviations" : "observed data";
    const scalars =
      m.notInverted === true
        ? `; ${NOT_INVERTED_READOUT}`
        : m.t !== null || m.ev !== null || m.chi2 !== null
          ? `; T ${fmt(m.t)}, log(EV) ${fmt(m.ev)}, CHI2 ${fmt(m.chi2)}`
          : "";
    parts.push(`Focus: Sounding #${m.index}${c.focusLine === null ? "" : ` on line ${c.focusLine}`}${c.focusInRegion ? "" : ", outside the region"}, ${what}${scalars}.`);
  }
  if (c.fileKind === "post") {
    parts.push(
      folded
        ? "No exact library figure; the closest, named below, draws the prior and the observed data of 200 random soundings of the whole file, without posterior."
        : `No exact library figure; the closest is ${regionLibraryCall(c)}, which draws the prior and the observed data of 200 random soundings of the whole file, without posterior.`,
    );
  } else if (c.fileKind === "data") {
    parts.push(folded ? "No exact library figure; the closest, named below, draws the observed data." : `No exact library figure; observed data as ${regionLibraryCall(c)}.`);
  }
  if (o !== null) {
    const { nStats, subsampled } = statsOf(o);
    if (subsampled) {
      parts.push(`Band, median and table statistics over a random ${formatCount(nStats)} of the ${soundings(o.meta.n_selected)} (seed ${o.meta.seed}): more than 20 million values.`);
    }
  }
  return parts.join(" ");
}

export interface RegionTableRow {
  /** The data number (0-based, as the x axis). */
  readonly gate: number;
  readonly nValid: number;
  readonly p5: number;
  readonly p50: number;
  readonly p95: number;
  /** `std_pct[1]`; null without noise. */
  readonly medianStd: number | null;
  /** The focus's d_obs at this data number; null without it. */
  readonly focus: number | null;
}

/** `Show as table`: one row per data number; every number is a backend array (no statistic here). */
export function regionTableRows(o: RegionData, focus: SoundingData | null): RegionTableRow[] {
  const obs = focus !== null && focus.meta.nGates === o.nGates ? focus.dObs : null;
  return Array.from({ length: o.nGates }, (_, g) => ({
    gate: g,
    nValid: o.nValid[g] as number,
    p5: o.obs.p5[g] as number,
    p50: o.obs.p50[g] as number,
    p95: o.obs.p95[g] as number,
    medianStd: o.std === null ? null : (o.std.p50[g] as number),
    focus: obs === null ? null : (obs[g] as number),
  }));
}

/** A table cell: the value as the axis writes it, or `no value`. */
export const tableValue = value;
