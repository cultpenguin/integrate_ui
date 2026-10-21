// One sounding of a posterior, as the library's `plot_data_prior_post` shows it: LEFT the observed data
// (with a band of +-2 standard deviations) and the data predicted by the accepted prior realizations,
// RIGHT the models of those realizations as step profiles with the posterior median and its +-std band.
// Canvas2D, device pixels (ADR-0005); only already-computed arrays are drawn (no science here).
import { useCallback, useEffect, useId, useRef, useState } from "react";
import type { SoundingData } from "./arrays";
import { axisFromCentres, axisMax, axisMin } from "./sectionLayout";
import {
  axisTicks,
  lineBandRings,
  lineVertices,
  makeScale,
  multiplicativeBand,
  padRange,
  plusMinus,
  stepBandRings,
  stepVertices,
  valueRange,
  type Scale,
} from "./soundingLayout";
import { formatTick } from "./ticks";
import { readTokens, useThemeVersion, type VizTokens } from "./tokens";
import "./viz.css";

export const SOUNDING_MARGIN = { left: 72, right: 12, top: 8, bottom: 38 } as const;
/** Realizations stroked per path: one state change per batch, and overlap between batches still shows density. */
export const LINES_PER_BATCH = 50;
const BAND_K = 2; // plot_data_prior_post draws d_obs +- 2 * d_std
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
}

// ---- text ---------------------------------------------------------------------------------------------

const num = (v: number | null): string => (v === null ? "n/a" : formatTick(v));

/** Caption read by screen readers and shown below the panels; also states what is missing. */
export function soundingSummary(d: SoundingData, log = false): string {
  const m = d.meta;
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
  parts.push(modelSentence(d, log));
  if (d.dObs !== null && d.dStd !== null && m.noiseSource !== "none" && d.dObs.some((v, i) => v - BAND_K * ((d.dStd as Float32Array)[i] as number) <= 0)) {
    parts.push("Where the lower edge of the data band would be at or below zero it is drawn to the bottom of the axis.");
  }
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
  if (log && d.meta.hasLogStats && d.meta.logBase !== "unknown" && d.logMean !== null && d.logStd !== null) return "log";
  const { postMedian: med, postStd: std } = d;
  if (!d.meta.hasStats || med === null || std === null) return "none";
  if (log && med.some((m, i) => Number.isFinite(m) && Number.isFinite(std[i] as number) && m - (std[i] as number) <= 0)) return "omitted";
  return "std";
}

function modelSentence(d: SoundingData, log: boolean): string {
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

function appendPath(ctx: CanvasRenderingContext2D, buf: Float64Array, count: number): void {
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

function fillRings(ctx: CanvasRenderingContext2D, rings: readonly (readonly number[])[]): void {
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

interface Frame {
  readonly left: number;
  readonly top: number;
  readonly pw: number;
  readonly ph: number;
}

function frameOf(w: number, h: number): Frame | null {
  const { left, right, top, bottom } = SOUNDING_MARGIN;
  const pw = w - left - right;
  const ph = h - top - bottom;
  return pw < 2 || ph < 2 ? null : { left, top, pw, ph };
}

function drawEmpty(ctx: CanvasRenderingContext2D, w: number, h: number, t: VizTokens, text: string): void {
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
}

/** Plot rectangle, ticks and labels. The scales map data to CSS pixels of the whole canvas. */
function drawAxes(ctx: CanvasRenderingContext2D, f: Frame, t: VizTokens, a: AxisSpec): void {
  const { left, top, pw, ph } = f;
  ctx.font = `${t.fontSizePx}px ${t.font}`;
  ctx.lineWidth = 1;
  ctx.strokeStyle = t.border;
  ctx.setLineDash([]);
  ctx.strokeRect(left - 0.5, top - 0.5, pw + 1, ph + 1);
  ctx.fillStyle = t.textMuted;
  ctx.textAlign = "center";
  ctx.textBaseline = "top";
  for (const v of axisTicks(a.x.lo, a.x.hi, a.x.log, Math.max(2, Math.floor(pw / 70)))) {
    const px = a.x.px(v);
    if (!(px >= left - 0.5 && px <= left + pw + 0.5)) continue;
    ctx.beginPath();
    ctx.moveTo(px, top + ph);
    ctx.lineTo(px, top + ph + 4);
    ctx.stroke();
    ctx.fillText((a.xFormat ?? formatTick)(v), px, top + ph + 6);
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
  ctx.fillText(a.xLabel, left + pw / 2, top + ph + 6 + t.fontSizePx + 4);
  ctx.save();
  ctx.translate(t.fontSizePx, top + ph / 2);
  ctx.rotate(-Math.PI / 2);
  ctx.fillText(a.yLabel, 0, 0);
  ctx.restore();
}

function clipTo(ctx: CanvasRenderingContext2D, f: Frame): void {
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

export function drawDataPanel(ctx: CanvasRenderingContext2D, w: number, h: number, d: SoundingData, t: VizTokens): void {
  const f = frameOf(w, h);
  if (f === null) return;
  const g = d.meta.nGates;
  const hasBand = d.dObs !== null && d.dStd !== null && d.meta.noiseSource !== "none";
  // Observed data +- 2 std, as plot_data_prior_post: the extreme values decide the (log) axis, <= 0 and NaN are skipped.
  const upper = hasBand ? Float64Array.from(d.dObs as Float32Array, (v, i) => v + BAND_K * ((d.dStd as Float32Array)[i] as number)) : null;
  const lower = hasBand ? Float64Array.from(d.dObs as Float32Array, (v, i) => v - BAND_K * ((d.dStd as Float32Array)[i] as number)) : null;
  const yr = valueRange([d.dPred, d.dObs, upper, lower], true);
  if (g === 0 || yr === null) {
    drawEmpty(ctx, w, h, t, "no data to show");
    return;
  }
  const xs = d.meta.gates ?? Array.from({ length: g }, (_, i) => i + DATA_NUMBER_BASE);
  const xr = padRange({ lo: Math.min(...xs), hi: Math.max(...xs) }, false, g > 1 ? 0.03 : 0);
  const yp = padRange(yr, true);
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
  if (d.dPred !== null && d.nr > 0) {
    const pred = d.dPred;
    ctx.strokeStyle = t.text;
    ctx.globalAlpha = 0.25;
    ctx.lineWidth = 1;
    strokeBatches(ctx, d.nr, (r, out) => lineVertices(pred, r * g, g, xPx, yScale, out), buf);
    ctx.globalAlpha = 1;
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
  // Layers are laid out by depth when `z` is usable (same helper as the section), else one row per layer.
  const axis = axisFromCentres(d.z ?? Array.from({ length: nl }, (_, i) => i), true, 0);
  const isDepth = d.z !== null && !axis.uniform;
  const xp = padRange(xr, log);
  const xScale = makeScale(xp.lo, xp.hi, log, f.left, f.left + f.pw);
  const yScale = makeScale(axisMin(axis), axisMax(axis), false, f.top, f.top + f.ph);
  const edgePx = Float64Array.from(axis.edges, (v) => yScale.px(v));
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

// ---- canvas host --------------------------------------------------------------------------------------

type Draw = (ctx: CanvasRenderingContext2D, w: number, h: number, tokens: VizTokens) => void;

function PlotCanvas({ draw, height }: { draw: Draw; height: number }) {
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
    canvas.width = Math.max(1, Math.round(w * dpr));
    canvas.height = Math.max(1, Math.round(height * dpr));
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

export function SoundingView({ data, loading = false, error = null, log, title, height = 300 }: SoundingViewProps) {
  const captionId = useId();
  const drawData = useCallback<Draw>((ctx, w, h, t) => (data === null ? undefined : drawDataPanel(ctx, w, h, data, t)), [data]);
  const drawModel = useCallback<Draw>((ctx, w, h, t) => (data === null ? undefined : drawModelPanel(ctx, w, h, data, t, log)), [data, log]);

  const name = title ?? (data === null ? "Sounding" : `Sounding #${data.meta.index}`);
  const caption = data !== null ? soundingSummary(data, log) : loading ? "Loading sounding." : error !== null ? "" : "No sounding selected.";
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
        {loading && (
          <p className="viz-notice" role="status">
            Loading sounding.
          </p>
        )}
        {data !== null && (
          <div className="viz-sounding__panels">
            <div className="viz-sounding__panel">
              <p className="viz-sounding__panel-title">Data</p>
              <div role="img" tabIndex={0} aria-label={`Data panel: observed data and ${data.nr} predicted data curves`} className="viz-sounding__plot">
                <PlotCanvas draw={drawData} height={height} />
              </div>
              <Legend
                label="Legend of the data panel"
                items={[
                  ...(data.dObs !== null ? [{ kind: "obs", text: "observed data" }] : []),
                  ...(hasBand ? [{ kind: "band", text: "observed data +- 2 standard deviations" }] : []),
                  ...(data.nr > 0 ? [{ kind: "pred", text: `predicted data of ${data.nr} accepted realizations` }] : []),
                ]}
              />
            </div>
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
          </div>
        )}
      </div>
      <p id={captionId} className="viz-summary" aria-live="polite">
        {caption}
      </p>
    </div>
  );
}
