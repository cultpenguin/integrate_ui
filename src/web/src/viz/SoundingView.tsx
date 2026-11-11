// One sounding of a posterior, as the library's `plot_data_prior_post` shows it: LEFT the observed data
// (with a band of +-2 standard deviations) and the data predicted by the accepted prior realizations,
// RIGHT the models of those realizations as step profiles with the posterior median and its +-std band.
// Canvas2D, device pixels (ADR-0005); only already-computed arrays are drawn (no science here).
import { useCallback, useEffect, useId, useRef, useState } from "react";
import type { SoundingData } from "./arrays";
import { ClassLegend } from "./ClassLegend";
import { axisFromCentres, axisMax, axisMin } from "./sectionLayout";
import {
  axisTicks,
  lineBandRings,
  lineVertices,
  makeScale,
  multiplicativeBand,
  padRange,
  plusMinus,
  stackedRects,
  stepBandRings,
  stepVertices,
  valueRange,
  type Range,
  type Scale,
} from "./soundingLayout";
import { LoadingBadge } from "../ui/loading";
import { formatTick } from "./ticks";
import { readTokens, useThemeVersion, type VizTokens } from "./tokens";
import { NOT_INVERTED_READOUT, notInvertedTooltip } from "./notInverted";
import "./viz.css";

export const SOUNDING_MARGIN = { left: 72, right: 12, top: 8, bottom: 38 } as const;
/** Realizations stroked per path: one state change per batch, and overlap between batches still shows density. */
export const LINES_PER_BATCH = 50;
/** Opacity of the prior data sample (dim) and of the posterior realizations' predicted data in the data panel. */
export const PRIOR_ALPHA = 0.08;
export const POSTERIOR_ALPHA = 0.4;
export const BAND_K = 2; // plot_data_prior_post draws d_obs +- 2 * d_std
/** Curves of the previous sounding, shown while the new ones load, are drawn at this fraction of their opacity. */
export const STALE_FACTOR = 0.35;
/** The library plots `plot_data_prior_post` against the 0-based index (`Data #`): the Tier-1 comparison wins (owner decision). */
export const DATA_NUMBER_BASE = 0;

export interface SoundingViewProps {
  data: SoundingData | null;
  loading?: boolean;
  /** Constant, already user-facing text; shown instead of plots when not null and there is no data. */
  error?: string | null;
  /** Log x axis of the model panel (resistivity-like positive models): pass the section's `meta.log`. */
  log: boolean;
  title?: string;
  /** CSS height of each panel in pixels. Default 300. */
  height?: number;
  /**
   * The POST file's name as the "not inverted in this run" text names it (docs/design/inversion-rejection.md §8), for a
   * sounding whose meta says `inverted: false`. Absent: "this posterior file".
   */
  postName?: string | null;
}

/** The POST name of the texts when the page did not give one. */
export const UNNAMED_POST = "this posterior file";

// ---- text ---------------------------------------------------------------------------------------------

const num = (v: number | null): string => (v === null ? "n/a" : formatTick(v));

/** Caption read by screen readers and shown below the panels; also states what is missing. */
export function soundingSummary(d: SoundingData, log = false, showPrior = true, postName: string | null = null): string {
  const m = d.meta;
  if (m.notInverted === true) return notInvertedSummary(d, showPrior, postName);
  const parts = [
    `Sounding #${m.index}${m.line === null ? "" : ` on line ${m.line}`}: EV ${num(m.ev)}, CHI2 ${num(m.chi2)}, N accepted ${d.nr}` +
      `${m.nUnique === null ? "" : ` (${num(m.nUnique)} unique)`}; data panel and model panel.`,
  ];
  if (!m.dataFound) parts.push("The DATA file was not found: no observed data.");
  else if (d.dObs !== null && (m.noiseSource === "none" || d.dStd === null)) {
    parts.push("No noise estimate in this file: the band of +-2 standard deviations around the observed data is omitted.");
  } else if (d.dObs !== null) parts.push("Data panel: observed data with a band of +-2 standard deviations.");
  if (d.nr === 0) parts.push("No accepted realizations could be read (PRIOR file not found or unusable).");
  else parts.push(`${d.nr} accepted realizations drawn as predicted data and as models.`);
  if (d.nrPrior > 0) {
    parts.push(
      showPrior
        ? `${d.nrPrior} prior data curves (a random sample of the prior) are drawn behind the data.`
        : `A random sample of ${d.nrPrior} prior data curves is available and hidden.`,
    );
  }
  parts.push(modelSentence(d, log));
  if (d.dObs !== null && d.dStd !== null && m.noiseSource !== "none" && d.dObs.some((v, i) => v - BAND_K * ((d.dStd as Float32Array)[i] as number) <= 0)) {
    parts.push("Where the lower edge of the data band would be at or below zero it is drawn to the bottom of the axis.");
  }
  return parts.join(" ");
}

/** The caption of a sounding not inverted in this run: what is left (observed data, prior sample) and why. */
function notInvertedSummary(d: SoundingData, showPrior: boolean, postName: string | null): string {
  const m = d.meta;
  const parts = [`Sounding #${m.index}${m.line === null ? "" : ` on line ${m.line}`}: ${NOT_INVERTED_READOUT}; data panel only.`];
  if (!m.dataFound) parts.push("The DATA file was not found: no observed data.");
  else if (d.dObs !== null && (m.noiseSource === "none" || d.dStd === null)) {
    parts.push("No noise estimate in this file: the band of +-2 standard deviations around the observed data is omitted.");
  } else if (d.dObs !== null) parts.push("Data panel: observed data with a band of +-2 standard deviations.");
  if (d.nrPrior > 0) {
    parts.push(
      showPrior
        ? `${d.nrPrior} prior data curves (a random sample of the prior) are drawn behind the data.`
        : `A random sample of ${d.nrPrior} prior data curves is available and hidden.`,
    );
  }
  parts.push(notInvertedTooltip(m.index, postName ?? UNNAMED_POST));
  return parts.join(" ");
}

/**
 * Which band the model panel draws, decided once for drawing, legend and caption.
 * - "log": LogMean * 10^(+-LogStd) (the library's own statistics of a log-normal quantity; centred on the geometric mean, always > 0), log axis only
 * - "std": median +- std, only where nothing needs clamping (always on a linear axis; on a log axis every lower bound > 0)
 * - "omitted": median +- std would go to or below zero on the log axis: not drawn, and the caption says so
 * - "none": no usable statistics for this axis
 */
export type BandMode = "log" | "std" | "omitted" | "none";

export function bandMode(d: SoundingData, log: boolean): BandMode {
  if (d.meta.kind === "categorical") return "none"; // discrete models have their own panels
  if (log && d.meta.hasLogStats && d.meta.logBase !== "unknown" && d.logMean !== null && d.logStd !== null) return "log";
  const { postMedian: med, postStd: std } = d;
  if (!d.meta.hasStats || med === null || std === null) return "none";
  if (log && med.some((m, i) => Number.isFinite(m) && Number.isFinite(std[i] as number) && m - (std[i] as number) <= 0)) return "omitted";
  return "std";
}

function modelSentence(d: SoundingData, log: boolean): string {
  if (d.meta.kind === "categorical") {
    const n = d.meta.classes?.length ?? 0;
    return d.meta.hasStats
      ? `Model panel: ${d.nr} accepted realizations as class ids (${n} classes) and the posterior mode. ` +
          (d.postP !== null
            ? "Probability panel: class probabilities per layer as stacked bars in the order of the class list, and the entropy from 0 to 1 as a line."
            : "Probability panel: only the entropy is stored, as a line from 0 to 1.")
      : `Model panel: ${d.nr} accepted realizations as class ids (${n} classes); no posterior statistics in this file.`;
  }
  switch (bandMode(d, log)) {
    case "log":
      return "Model panel: posterior median, posterior geometric mean and a band of the geometric mean times and divided by 10^(1 standard deviation of log10).";
    case "std":
      return "Model panel: posterior median with a band of +-1 standard deviation.";
    case "omitted":
      return "Model panel: posterior median; the band of median +- 1 standard deviation is omitted because its lower edge reaches zero or below on the log axis.";
    default:
      return d.meta.hasLogStats || d.meta.hasStats
        ? "Model panel: the posterior statistics cannot be drawn on this axis."
        : "Model panel: no posterior statistics in this file.";
  }
}

// ---- drawing ------------------------------------------------------------------------------------------

export function appendPath(ctx: CanvasRenderingContext2D, buf: Float64Array, count: number): void {
  let open = false;
  for (let i = 0; i < count; i++) {
    const x = buf[2 * i] as number;
    if (Number.isNaN(x)) {
      open = false;
      continue;
    }
    if (open) ctx.lineTo(x, buf[2 * i + 1] as number);
    else ctx.moveTo(x, buf[2 * i + 1] as number);
    open = true;
  }
}

export function fillRings(ctx: CanvasRenderingContext2D, rings: readonly (readonly number[])[]): void {
  ctx.beginPath();
  for (const ring of rings) {
    ring.forEach((v, i) => {
      if (i % 2 === 1) return;
      if (i === 0) ctx.moveTo(v, ring[1] as number);
      else ctx.lineTo(v, ring[i + 1] as number);
    });
    ctx.closePath();
  }
  ctx.fill();
}

export interface Frame {
  readonly left: number;
  readonly top: number;
  readonly pw: number;
  readonly ph: number;
}

export function frameOf(w: number, h: number, margin: { left: number; right: number; top: number; bottom: number } = SOUNDING_MARGIN): Frame | null {
  const { left, right, top, bottom } = margin;
  const pw = w - left - right;
  const ph = h - top - bottom;
  return pw < 2 || ph < 2 ? null : { left, top, pw, ph };
}

export function drawEmpty(ctx: CanvasRenderingContext2D, w: number, h: number, t: VizTokens, text: string): void {
  ctx.fillStyle = t.textMuted;
  ctx.font = `${t.fontSizePx}px ${t.font}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(text, w / 2, h / 2);
}

interface AxisSpec {
  x: Scale;
  y: Scale;
  xLabel: string;
  yLabel: string;
  xFormat?: (v: number) => string;
  yFormat?: (v: number) => string;
  /** Explicit x ticks (class ids), drawn rotated by 45 degrees when `xRotate` (names), with `xLabelGap` px below the plot. */
  xTicks?: readonly number[];
  xRotate?: boolean;
  xLabelGap?: number;
}

/** Plot rectangle, ticks and labels. The scales map data to CSS pixels of the whole canvas. */
export function drawAxes(ctx: CanvasRenderingContext2D, f: Frame, t: VizTokens, a: AxisSpec): void {
  const { left, top, pw, ph } = f;
  ctx.font = `${t.fontSizePx}px ${t.font}`;
  ctx.lineWidth = 1;
  ctx.strokeStyle = t.border;
  ctx.setLineDash([]);
  ctx.strokeRect(left - 0.5, top - 0.5, pw + 1, ph + 1);
  ctx.fillStyle = t.textMuted;
  ctx.textAlign = "center";
  ctx.textBaseline = "top";
  for (const v of a.xTicks ?? axisTicks(a.x.lo, a.x.hi, a.x.log, Math.max(2, Math.floor(pw / 70)))) {
    const px = a.x.px(v);
    if (!(px >= left - 0.5 && px <= left + pw + 0.5)) continue;
    ctx.beginPath();
    ctx.moveTo(px, top + ph);
    ctx.lineTo(px, top + ph + 4);
    ctx.stroke();
    if (a.xRotate === true) {
      ctx.save();
      ctx.translate(px, top + ph + 8);
      ctx.rotate(-Math.PI / 4);
      ctx.textAlign = "right";
      ctx.textBaseline = "middle";
      ctx.fillText((a.xFormat ?? formatTick)(v), 0, 0);
      ctx.restore();
    } else ctx.fillText((a.xFormat ?? formatTick)(v), px, top + ph + 6);
  }
  ctx.textAlign = "right";
  ctx.textBaseline = "middle";
  for (const v of axisTicks(a.y.lo, a.y.hi, a.y.log, Math.max(2, Math.floor(ph / 36)))) {
    const py = a.y.px(v);
    if (!(py >= top - 0.5 && py <= top + ph + 0.5)) continue;
    ctx.beginPath();
    ctx.moveTo(left - 4, py);
    ctx.lineTo(left, py);
    ctx.stroke();
    ctx.fillText((a.yFormat ?? formatTick)(v), left - 6, py);
  }
  ctx.fillStyle = t.text;
  ctx.textAlign = "center";
  ctx.textBaseline = "top";
  ctx.fillText(a.xLabel, left + pw / 2, top + ph + (a.xLabelGap ?? 6 + t.fontSizePx + 4));
  ctx.save();
  ctx.translate(t.fontSizePx, top + ph / 2);
  ctx.rotate(-Math.PI / 2);
  ctx.fillText(a.yLabel, 0, 0);
  ctx.restore();
}

export function clipTo(ctx: CanvasRenderingContext2D, f: Frame): void {
  ctx.beginPath();
  ctx.rect(f.left, f.top, f.pw, f.ph);
  ctx.clip();
}

/** Strokes `rows` polylines in batches of LINES_PER_BATCH with one style (one path, one stroke per batch). */
function strokeBatches(ctx: CanvasRenderingContext2D, rows: number, vertices: (row: number, out: Float64Array) => number, buf: Float64Array): void {
  for (let r0 = 0; r0 < rows; r0 += LINES_PER_BATCH) {
    ctx.beginPath();
    for (let r = r0; r < Math.min(rows, r0 + LINES_PER_BATCH); r++) appendPath(ctx, buf, vertices(r, buf));
    ctx.stroke();
  }
}

/**
 * Data panel. Order, back to front: the random prior sample (thin, faint, the PRIOR type colour), the posterior
 * realizations' predicted data (grey), the +-2 std band of the observed data, the observed data. `showPrior` off leaves the
 * prior curves out of the drawing AND out of the y range (the axis then fits what is drawn).
 */
/** Options of the data panel for a browser that moves from sounding to sounding without the plot jumping. */
export interface DataPanelOptions {
  /** A fixed y range (positive, log axis) instead of the range of this sounding's curves. */
  yRange?: Range | null;
  /** The predicted and prior curves belong to the previous sounding (the new ones are loading): drawn fainter. */
  staleCurves?: boolean;
}

/** Observed data +- 2 std (null without noise), as plot_data_prior_post draws the band. */
export function bandEdges(d: SoundingData): { upper: Float64Array; lower: Float64Array } | null {
  if (d.dObs === null || d.dStd === null || d.meta.noiseSource === "none") return null;
  const obs = d.dObs;
  const std = d.dStd;
  return {
    upper: Float64Array.from(obs, (v, i) => v + BAND_K * (std[i] as number)),
    lower: Float64Array.from(obs, (v, i) => v - BAND_K * (std[i] as number)),
  };
}

/** The y range the data panel needs for `d` (positive values only, for the log axis); null when nothing can be drawn. */
export function dataPanelRange(d: SoundingData, showPrior = true): Range | null {
  const band = bandEdges(d);
  return valueRange([d.dPred, d.dObs, band?.upper ?? null, band?.lower ?? null, showPrior ? d.dPrior : null], true);
}

export function drawDataPanel(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  d: SoundingData,
  t: VizTokens,
  showPrior = true,
  opts: DataPanelOptions = {},
): void {
  const f = frameOf(w, h);
  if (f === null) return;
  const g = d.meta.nGates;
  const band = bandEdges(d);
  const hasBand = band !== null;
  // Observed data +- 2 std, as plot_data_prior_post: the extreme values decide the (log) axis, <= 0 and NaN are skipped.
  const upper = band?.upper ?? null;
  const lower = band?.lower ?? null;
  const yr = opts.yRange ?? dataPanelRange(d, showPrior);
  const fade = opts.staleCurves === true ? STALE_FACTOR : 1;
  if (g === 0 || yr === null) {
    drawEmpty(ctx, w, h, t, "no data to show");
    return;
  }
  const xs = d.meta.gates ?? Array.from({ length: g }, (_, i) => i + DATA_NUMBER_BASE);
  const xr = padRange({ lo: Math.min(...xs), hi: Math.max(...xs) }, false, g > 1 ? 0.03 : 0);
  const yp = opts.yRange ? yr : padRange(yr, true);
  const xScale = makeScale(xr.lo, xr.hi, false, f.left, f.left + f.pw);
  const yScale = makeScale(yp.lo, yp.hi, true, f.top + f.ph, f.top);
  const xPx = Float64Array.from(xs, (v) => xScale.px(v));
  drawAxes(ctx, f, t, {
    x: xScale,
    y: yScale,
    xLabel: d.meta.gates === null ? "data number" : "gate position",
    yLabel: "data value (log scale)",
    xFormat: d.meta.gates === null ? (v) => (Number.isInteger(v) ? String(v) : "") : undefined,
  });

  ctx.save();
  clipTo(ctx, f);
  const buf = new Float64Array(4 * g + 4);
  if (showPrior && d.dPrior !== null && d.nrPrior > 0) {
    const prior = d.dPrior;
    ctx.strokeStyle = t.prior;
    ctx.globalAlpha = PRIOR_ALPHA * fade; // dim: the prior sample is context, the posterior must stand out from it
    ctx.lineWidth = 1;
    strokeBatches(ctx, d.nrPrior, (r, out) => lineVertices(prior, r * g, g, xPx, yScale, out), buf);
    ctx.globalAlpha = 1;
  }
  if (d.dPred !== null && d.nr > 0) {
    const pred = d.dPred;
    ctx.strokeStyle = t.text;
    ctx.globalAlpha = POSTERIOR_ALPHA * fade;
    ctx.lineWidth = 1;
    strokeBatches(ctx, d.nr, (r, out) => lineVertices(pred, r * g, g, xPx, yScale, out), buf);
    ctx.globalAlpha = 1;
  }
  if (hasBand) {
    ctx.fillStyle = t.series;
    ctx.globalAlpha = 0.2;
    fillRings(ctx, lineBandRings(d.dObs as Float32Array, d.dStd as Float32Array, BAND_K, xPx, yScale));
    ctx.globalAlpha = 1;
    ctx.strokeStyle = t.series; // dashed edges: the band is not colour only
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 3]);
    for (const edge of [upper as Float64Array, lower as Float64Array]) {
      ctx.beginPath();
      appendPath(ctx, buf, lineVertices(edge, 0, g, xPx, yScale, buf));
      ctx.stroke();
    }
    ctx.setLineDash([]);
  }
  if (d.dObs !== null) {
    ctx.strokeStyle = t.series;
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    appendPath(ctx, buf, lineVertices(d.dObs, 0, g, xPx, yScale, buf));
    ctx.stroke();
    ctx.fillStyle = t.series;
    for (let i = 0; i < g; i++) {
      const py = yScale.px(d.dObs[i] as number);
      if (!Number.isNaN(py)) ctx.fillRect((xPx[i] as number) - 2, py - 2, 4, 4);
    }
  }
  ctx.restore();
}

/** Layers are laid out by depth when `z` is usable (same helper as the section), else one row per layer. */
function layerLayout(d: SoundingData, f: Frame): { isDepth: boolean; yScale: Scale; edgePx: Float64Array } {
  const nl = d.meta.nLayers;
  const axis = axisFromCentres(d.z ?? Array.from({ length: nl }, (_, i) => i), true, 0);
  const yScale = makeScale(axisMin(axis), axisMax(axis), false, f.top, f.top + f.ph);
  return { isDepth: d.z !== null && !axis.uniform, yScale, edgePx: Float64Array.from(axis.edges, (v) => yScale.px(v)) };
}

export function drawModelPanel(ctx: CanvasRenderingContext2D, w: number, h: number, d: SoundingData, t: VizTokens, log: boolean): void {
  const f = frameOf(w, h);
  if (f === null) return;
  const nl = d.meta.nLayers;
  const mode = bandMode(d, log);
  const hasMedian = d.meta.hasStats && d.postMedian !== null;
  // The band: log statistics are centred on the geometric mean, median +- std on the median; nothing is clamped.
  const band =
    mode === "log"
      ? multiplicativeBand(d.logMean as Float32Array, d.logStd as Float32Array, d.meta.logBase === "e" ? Math.E : 10)
      : mode === "std"
        ? plusMinus(d.postMedian as Float32Array, d.postStd as Float32Array)
        : null;
  const xr = valueRange([d.models, d.postMedian, d.logMean, band?.lo ?? null, band?.hi ?? null], log);
  if (nl === 0 || xr === null) {
    drawEmpty(ctx, w, h, t, "no model to show");
    return;
  }
  const { isDepth, yScale, edgePx } = layerLayout(d, f);
  const xp = padRange(xr, log);
  const xScale = makeScale(xp.lo, xp.hi, log, f.left, f.left + f.pw);
  drawAxes(ctx, f, t, {
    x: xScale,
    y: yScale,
    xLabel: log ? "model value (log scale)" : "model value",
    yLabel: isDepth ? "depth (m)" : "layer",
    yFormat: isDepth ? undefined : (v) => (Number.isInteger(v) ? String(v) : ""),
  });

  ctx.save();
  clipTo(ctx, f);
  const buf = new Float64Array(6 * nl + 4);
  if (band !== null) {
    ctx.fillStyle = t.series;
    ctx.globalAlpha = 0.2;
    fillRings(ctx, stepBandRings(band.lo, band.hi, edgePx, xScale));
    ctx.globalAlpha = 1;
    ctx.strokeStyle = t.series;
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 3]);
    for (const edge of [band.lo, band.hi]) {
      ctx.beginPath();
      appendPath(ctx, buf, stepVertices(edge, 0, nl, edgePx, xScale, buf));
      ctx.stroke();
    }
    ctx.setLineDash([]);
  }
  if (d.models !== null && d.nr > 0) {
    const models = d.models;
    ctx.strokeStyle = t.text;
    ctx.globalAlpha = 0.25;
    ctx.lineWidth = 1;
    strokeBatches(ctx, d.nr, (r, out) => stepVertices(models, r * nl, nl, edgePx, xScale, out), buf);
    ctx.globalAlpha = 1;
  }
  if (mode === "log" && d.logMean !== null) {
    ctx.strokeStyle = t.series; // geometric mean: thin dotted, the centre of the band
    ctx.lineWidth = 1.5;
    ctx.setLineDash([1, 3]);
    ctx.beginPath();
    appendPath(ctx, buf, stepVertices(d.logMean, 0, nl, edgePx, xScale, buf));
    ctx.stroke();
    ctx.setLineDash([]);
  }
  if (hasMedian) {
    ctx.strokeStyle = t.series;
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    appendPath(ctx, buf, stepVertices(d.postMedian as Float32Array, 0, nl, edgePx, xScale, buf));
    ctx.stroke();
  }
  ctx.restore();
}

/** Names are written along the x axis (rotated) up to this many classes; more get plain ids. */
export const MAX_NAMED_CLASSES = 12;
const CLASS_LABEL_BOTTOM = 104;
const NAME_CHARS = 16;

const shortName = (name: string): string => (name.length > NAME_CHARS ? `${name.slice(0, NAME_CHARS - 1)}\u2026` : name);

/** Discrete model: accepted realizations as step profiles of the class id, the posterior mode as a thick line. */
export function drawClassPanel(ctx: CanvasRenderingContext2D, w: number, h: number, d: SoundingData, t: VizTokens): void {
  const classes = d.meta.classes ?? [];
  const nl = d.meta.nLayers;
  const named = classes.length > 0 && classes.length <= MAX_NAMED_CLASSES;
  const f = frameOf(w, h, named ? { ...SOUNDING_MARGIN, bottom: CLASS_LABEL_BOTTOM } : SOUNDING_MARGIN);
  if (f === null) return;
  if (nl === 0 || classes.length === 0) {
    drawEmpty(ctx, w, h, t, "no model to show");
    return;
  }
  const ids = classes.map((c) => c.id).sort((a, b) => a - b);
  const lo = (ids[0] as number) - 0.5;
  const hi = (ids[ids.length - 1] as number) + 0.5;
  const xScale = makeScale(lo, hi, false, f.left, f.left + f.pw);
  const { isDepth, yScale, edgePx } = layerLayout(d, f);
  const byId = new Map(classes.map((c) => [c.id, c.name]));
  drawAxes(ctx, f, t, {
    x: xScale,
    y: yScale,
    xLabel: "class",
    yLabel: isDepth ? "depth (m)" : "layer",
    yFormat: isDepth ? undefined : (v) => (Number.isInteger(v) ? String(v) : ""),
    xTicks: named ? ids : axisTicks(lo, hi, false, Math.max(2, Math.floor(f.pw / 70))).filter(Number.isInteger),
    xRotate: named,
    xFormat: (v) => (named && byId.has(v) ? `${v} ${shortName(byId.get(v) as string)}` : String(v)),
    xLabelGap: named ? CLASS_LABEL_BOTTOM - 18 : undefined,
  });
  ctx.save();
  clipTo(ctx, f);
  const buf = new Float64Array(6 * nl + 4);
  if (d.models !== null && d.nr > 0) {
    const models = d.models;
    ctx.strokeStyle = t.text;
    ctx.globalAlpha = 0.25;
    ctx.lineWidth = 1;
    strokeBatches(ctx, d.nr, (r, out) => stepVertices(models, r * nl, nl, edgePx, xScale, out), buf);
    ctx.globalAlpha = 1;
  }
  if (d.meta.hasStats && d.postMode !== null) {
    ctx.strokeStyle = t.series;
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    appendPath(ctx, buf, stepVertices(d.postMode, 0, nl, edgePx, xScale, buf));
    ctx.stroke();
  }
  ctx.restore();
}

/** Discrete model: class probabilities per layer as stacked bars (x = cumulative probability 0..1), entropy as a line on the same 0..1 axis. */
export function drawProbabilityPanel(ctx: CanvasRenderingContext2D, w: number, h: number, d: SoundingData, t: VizTokens): void {
  const f = frameOf(w, h);
  if (f === null) return;
  const classes = d.meta.classes ?? [];
  const nl = d.meta.nLayers;
  const entropyOk = d.postEntropy !== null && d.postEntropy.some((v) => Number.isFinite(v));
  if (nl === 0 || classes.length === 0 || (d.postP === null && !entropyOk)) {
    drawEmpty(ctx, w, h, t, "no probability statistics");
    return;
  }
  const xScale = makeScale(0, 1, false, f.left, f.left + f.pw);
  const { isDepth, yScale, edgePx } = layerLayout(d, f);
  drawAxes(ctx, f, t, {
    x: xScale,
    y: yScale,
    xLabel: "cumulative class probability, entropy",
    yLabel: isDepth ? "depth (m)" : "layer",
    yFormat: isDepth ? undefined : (v) => (Number.isInteger(v) ? String(v) : ""),
  });
  ctx.save();
  clipTo(ctx, f);
  if (d.postP !== null) {
    const rects = stackedRects(d.postP, classes.length, nl, edgePx, xScale);
    for (let k = 0; k < rects.length; k += 5) {
      const c = rects[k + 4] as number;
      if (k === 0 || c !== rects[k - 1]) ctx.fillStyle = (classes[c] as { colour: string }).colour;
      const x0 = rects[k] as number;
      const y0 = rects[k + 1] as number;
      ctx.fillRect(x0, y0, (rects[k + 2] as number) - x0, (rects[k + 3] as number) - y0);
    }
  }
  if (entropyOk && d.postEntropy !== null) {
    const buf = new Float64Array(6 * nl + 4);
    const n = stepVertices(d.postEntropy, 0, nl, edgePx, xScale, buf);
    for (const [style, width] of [
      [t.surfaceRaised, 3.5],
      [t.text, 1.5],
    ] as const) {
      ctx.strokeStyle = style; // two-tone: readable on any class colour
      ctx.lineWidth = width;
      ctx.beginPath();
      appendPath(ctx, buf, n);
      ctx.stroke();
    }
  }
  ctx.restore();
}

// ---- canvas host --------------------------------------------------------------------------------------

export type Draw = (ctx: CanvasRenderingContext2D, w: number, h: number, tokens: VizTokens) => void;

export function PlotCanvas({ draw, height }: { draw: Draw; height: number }) {
  const theme = useThemeVersion();
  const stageRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState({ w: 0, dpr: 1 });

  useEffect(() => {
    const stage = stageRef.current;
    if (stage === null) return;
    const measure = (): void => setSize({ w: stage.getBoundingClientRect().width, dpr: globalThis.devicePixelRatio || 1 });
    measure();
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(measure) : null;
    observer?.observe(stage);
    globalThis.addEventListener("resize", measure);
    return () => {
      globalThis.removeEventListener("resize", measure);
      observer?.disconnect();
    };
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (canvas === null || canvas === undefined || ctx === null || ctx === undefined) return;
    const { dpr, w } = size;
    const cw = Math.max(1, Math.round(w * dpr));
    const ch = Math.max(1, Math.round(height * dpr));
    // A new backing store only when the size changed: reallocating it on every redraw is slow and can show a blank frame.
    if (canvas.width !== cw) canvas.width = cw;
    if (canvas.height !== ch) canvas.height = ch;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    if (w < 2) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    draw(ctx, w, height, readTokens());
  }, [size, height, draw, theme]);

  return (
    <div ref={stageRef} className="viz-stage" style={{ height }}>
      <canvas ref={canvasRef} className="viz-canvas" aria-hidden="true" />
    </div>
  );
}

function Legend({ label, items }: { label: string; items: readonly { kind: string; text: string }[] }) {
  return (
    <ul className="viz-legend" aria-label={label}>
      {items.map((it) => (
        <li key={it.kind} className="viz-legend__item">
          <span className={`viz-swatch viz-swatch--${it.kind}`} aria-hidden="true" />
          {it.text}
        </li>
      ))}
    </ul>
  );
}

export function SoundingView({ data, loading = false, error = null, log, title, height = 300, postName = null }: SoundingViewProps) {
  const captionId = useId();
  const [showPrior, setShowPrior] = useState(true);
  const prior = data !== null && data.nrPrior > 0;
  const drawData = useCallback<Draw>((ctx, w, h, t) => (data === null ? undefined : drawDataPanel(ctx, w, h, data, t, showPrior)), [data, showPrior]);
  const priorId = useId();
  const drawClasses = useCallback<Draw>((ctx, w, h, t) => (data === null ? undefined : drawClassPanel(ctx, w, h, data, t)), [data]);
  const drawProbability = useCallback<Draw>((ctx, w, h, t) => (data === null ? undefined : drawProbabilityPanel(ctx, w, h, data, t)), [data]);
  const drawModel = useCallback<Draw>((ctx, w, h, t) => (data === null ? undefined : drawModelPanel(ctx, w, h, data, t, log)), [data, log]);

  const name = title ?? (data === null ? "Sounding" : `Sounding #${data.meta.index}`);
  const skipped = data !== null && data.meta.notInverted === true;
  const caption = data !== null ? soundingSummary(data, log, showPrior, postName) : loading ? "Loading sounding." : error !== null ? "" : "No sounding selected.";
  const hasBand = data !== null && data.dObs !== null && data.dStd !== null && data.meta.noiseSource !== "none";
  const mode = data === null ? "none" : bandMode(data, log);
  const hasMedian = data !== null && data.meta.hasStats && data.postMedian !== null;

  return (
    <div className="viz-view" aria-busy={loading}>
      <div className="viz-wrapper viz-sounding" role="group" aria-label={name} aria-describedby={captionId}>
        {title !== undefined && <p className="viz-sounding__title">{title}</p>}
        {error !== null && (
          <p className="viz-notice" role="alert">
            {error}
          </p>
        )}
        {loading && data === null && (
          <p className="viz-notice" role="status">
            Loading sounding.
          </p>
        )}
        {data !== null && (
          <div className="viz-sounding__panels">
            <div className="viz-sounding__panel">
              <p className="viz-sounding__panel-title">Data</p>
              <div role="img" tabIndex={0} aria-label={`Data panel: observed data${skipped ? " (not inverted in this run: no predicted data)" : ` and ${data.nr} predicted data curves`}${prior && showPrior ? ` over a prior sample of ${data.nrPrior} curves` : ""}`} className="viz-sounding__plot">
                <PlotCanvas draw={drawData} height={height} />
              </div>
              <Legend
                label="Legend of the data panel"
                items={[
                  ...(data.dObs !== null ? [{ kind: "obs", text: "observed data" }] : []),
                  ...(hasBand ? [{ kind: "band", text: "observed data +- 2 standard deviations" }] : []),
                  ...(data.nr > 0 ? [{ kind: "pred", text: `predicted data of ${data.nr} accepted realizations` }] : []),
                  ...(prior && showPrior ? [{ kind: "prior", text: `prior data (random sample of ${data.nrPrior})` }] : []),
                ]}
              />
              {prior && (
                <div className="viz-sounding__option">
                  <input id={priorId} type="checkbox" checked={showPrior} onChange={(e) => setShowPrior(e.target.checked)} />
                  <label htmlFor={priorId}>Show prior data sample</label>
                </div>
              )}
            </div>
            {skipped ? (
              <div className="viz-sounding__panel" data-testid="sounding-not-inverted">
                <p className="viz-sounding__panel-title">{data.meta.kind === "categorical" ? "Model (class) and probability" : "Model"}</p>
                <p className="viz-notice" role="status">
                  {notInvertedTooltip(data.meta.index, postName ?? UNNAMED_POST)}
                </p>
              </div>
            ) : data.meta.kind === "categorical" ? (
              <>
                <div className="viz-sounding__panel">
                  <p className="viz-sounding__panel-title">Model (class)</p>
                  <div
                    role="img"
                    tabIndex={0}
                    aria-label={`Model panel: ${data.nr} accepted realizations as class ids${data.meta.hasStats ? " and the posterior mode" : ""}`}
                    className="viz-sounding__plot"
                  >
                    <PlotCanvas draw={drawClasses} height={height} />
                  </div>
                  <Legend
                    label="Legend of the model panel"
                    items={[
                      ...(data.nr > 0 ? [{ kind: "pred", text: `${data.nr} accepted realizations` }] : []),
                      ...(data.meta.hasStats ? [{ kind: "median", text: "posterior mode" }] : []),
                    ]}
                  />
                </div>
                <div className="viz-sounding__panel">
                  <p className="viz-sounding__panel-title">Probability</p>
                  <div role="img" tabIndex={0} aria-label="Probability panel: class probabilities per layer as stacked bars and the entropy as a line" className="viz-sounding__plot">
                    <PlotCanvas draw={drawProbability} height={height} />
                  </div>
                  <Legend label="Legend of the probability panel" items={[{ kind: "entropy", text: "entropy (0 to 1)" }]} />
                </div>
                {data.meta.classes !== null && (
                  <div className="viz-sounding__classes">
                    <ClassLegend classes={data.meta.classes} label="Classes of the model, in stacking order" />
                  </div>
                )}
              </>
            ) : (
              <div className="viz-sounding__panel">
                <p className="viz-sounding__panel-title">Model</p>
                <div role="img" tabIndex={0} aria-label={`Model panel: ${data.nr} accepted model realizations${hasMedian ? " and the posterior median" : ""}`} className="viz-sounding__plot">
                  <PlotCanvas draw={drawModel} height={height} />
                </div>
                <Legend
                  label="Legend of the model panel"
                  items={[
                    ...(data.nr > 0 ? [{ kind: "pred", text: `${data.nr} accepted realizations` }] : []),
                    ...(hasMedian ? [{ kind: "median", text: "posterior median" }] : []),
                    ...(mode === "log"
                      ? [
                          { kind: "geomean", text: "posterior geometric mean" },
                          { kind: "band", text: "geometric mean \u00d7/\u00f7 10^(1 std of log10)" },
                        ]
                      : mode === "std"
                        ? [{ kind: "band", text: "median +- 1 standard deviation" }]
                        : []),
                  ]}
                />
              </div>
            )}
          </div>
        )}
      </div>
      <p id={captionId} className="viz-summary" aria-live="polite">
        {caption}
      </p>
      <LoadingBadge active={loading && data !== null} label="Loading the sounding…" />
    </div>
  );
}
