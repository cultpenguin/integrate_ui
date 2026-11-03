// The observed data of one sounding, as the library's `plot_data_prior_post` shows it: a random sample of the prior's
// data behind, the posterior's predicted data (when a POST file is known), the observed data with +-2 std. One value
// per sounding (such as the flight altitude) is drawn as the library does it: histograms of the prior and posterior
// data and the observed value as a vertical line. Only already-computed arrays are drawn (no science here).
import { useCallback, useId, useRef, useState } from "react";
import type { SoundingData } from "./arrays";
import {
  BAND_K,
  POSTERIOR_ALPHA,
  PlotCanvas,
  STALE_FACTOR,
  clipTo,
  dataPanelRange,
  drawAxes,
  drawDataPanel,
  drawEmpty,
  frameOf,
  type Draw,
} from "./SoundingView";
import { makeScale, padRange, valueRange, type Range } from "./soundingLayout";
import { formatTick } from "./ticks";
import type { VizTokens } from "./tokens";
import { LoadingBadge } from "../ui/loading";
import "./viz.css";

/** Bins of the single-value histograms (the library uses 50 over each sample's own range; one shared range here). */
export const HISTOGRAM_BINS = 30;
const PRIOR_HIST_ALPHA = 0.5;

export interface DataPlotProps {
  data: SoundingData | null;
  loading?: boolean;
  error?: string | null;
  title?: string;
  /** The y axis label of the data (`label (unit)`), shown in the caption. */
  quantity?: string;
  height?: number;
  /**
   * Keep the value axis steady while the focus moves: within one `rangeKey` (e.g. file, data type and line) the axis
   * only grows, never jumps back. null: fit each sounding.
   */
  rangeKey?: string | null;
  /** A range the axis should cover from the start (e.g. the observed data +- 2 std of the whole line). */
  rangeHint?: Range | null;
}

const union = (a: Range | null, b: Range | null): Range | null =>
  a === null ? b : b === null ? a : { lo: Math.min(a.lo, b.lo), hi: Math.max(a.hi, b.hi) };

/** The x range of the single-value histograms: prior, posterior, observed value and its +-2 std. */
export function histogramRange(d: SoundingData, showPrior = true): Range | null {
  const obs = d.dObs?.[0];
  const std = d.dStd?.[0];
  const band = obs !== undefined && std !== undefined && Number.isFinite(std) ? [obs - BAND_K * std, obs + BAND_K * std] : null;
  return valueRange([showPrior ? d.dPrior : null, d.dPred, obs === undefined ? null : [obs], band], false);
}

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

/** One value per sounding: prior and posterior histograms (density) and the observed value with +-2 std. */
export function drawHistogramPanel(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  d: SoundingData,
  t: VizTokens,
  showPrior = true,
  xRange: Range | null = null,
): void {
  const f = frameOf(w, h);
  if (f === null) return;
  const obs = d.dObs?.[0];
  const std = d.dStd?.[0];
  const band = obs !== undefined && std !== undefined && Number.isFinite(std) ? [obs - BAND_K * std, obs + BAND_K * std] : null;
  const xr = xRange ?? histogramRange(d, showPrior);
  if (xr === null) {
    drawEmpty(ctx, w, h, t, "no data to show");
    return;
  }
  const xp = xRange ?? padRange(xr, false);
  const fade = d.meta.staleCurves === true ? STALE_FACTOR : 1;
  const prior = densityHistogram(showPrior ? d.dPrior : null, xp.lo, xp.hi, HISTOGRAM_BINS);
  const post = densityHistogram(d.dPred, xp.lo, xp.hi, HISTOGRAM_BINS);
  const top = Math.max(...prior, ...post, 0);
  const x = makeScale(xp.lo, xp.hi, false, f.left, f.left + f.pw);
  const y = makeScale(0, top > 0 ? top * 1.08 : 1, false, f.top + f.ph, f.top);
  drawAxes(ctx, f, t, { x, y, xLabel: "data value", yLabel: "density" });
  ctx.save();
  clipTo(ctx, f);
  const binW = (xp.hi - xp.lo) / HISTOGRAM_BINS;
  const bars = (hist: Float64Array, colour: string, alpha: number): void => {
    ctx.fillStyle = colour;
    ctx.globalAlpha = alpha;
    hist.forEach((v, b) => {
      if (!(v > 0)) return;
      const x0 = x.px(xp.lo + b * binW);
      const x1 = x.px(xp.lo + (b + 1) * binW);
      const y0 = y.px(v);
      ctx.fillRect(x0, y0, Math.max(1, x1 - x0 - 1), f.top + f.ph - y0);
    });
    ctx.globalAlpha = 1;
  };
  bars(prior, t.prior, PRIOR_HIST_ALPHA * fade);
  bars(post, t.text, POSTERIOR_ALPHA * fade);
  if (obs !== undefined && Number.isFinite(obs)) {
    ctx.strokeStyle = t.series;
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.moveTo(x.px(obs), f.top);
    ctx.lineTo(x.px(obs), f.top + f.ph);
    ctx.stroke();
    if (band !== null) {
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 3]);
      for (const v of band) {
        ctx.beginPath();
        ctx.moveTo(x.px(v), f.top);
        ctx.lineTo(x.px(v), f.top + f.ph);
        ctx.stroke();
      }
      ctx.setLineDash([]);
    }
  }
  ctx.restore();
}

const fmt = (v: number | null): string => (v === null ? "n/a" : formatTick(v));

/** What the plot shows, read by screen readers and shown below it. */
export function dataCaption(d: SoundingData, showPrior: boolean, quantity?: string): string {
  const m = d.meta;
  const single = m.nGates === 1;
  const parts = [
    `Sounding #${m.index}${m.line === null ? "" : ` on line ${m.line}`}: ${m.nGates} data value${single ? "" : "s"}${quantity ? ` of ${quantity}` : ""}.`,
  ];
  if (d.dObs === null) parts.push("No observed data.");
  else if (d.dStd === null) parts.push(single ? "Observed value as a vertical line; no noise estimate." : "Observed data; no noise estimate, so no band.");
  else parts.push(single ? "Observed value as a vertical line with dashed lines at +-2 standard deviations." : "Observed data with a band of +-2 standard deviations.");
  if (d.nr > 0 && m.staleCurves === true) parts.push("The predicted and prior data of the previous sounding are shown faded while this sounding's load.");
  else if (d.nr > 0) parts.push(`${d.nr} accepted realizations of the posterior drawn as predicted data${single ? " (dark histogram)" : ""}.`);
  if (d.nrPrior > 0) parts.push(showPrior ? `A random sample of ${d.nrPrior} prior realizations behind${single ? " (light histogram)" : ""}.` : `A prior sample of ${d.nrPrior} is hidden.`);
  if (m.t !== null || m.ev !== null || m.chi2 !== null) parts.push(`T ${fmt(m.t)}, log(EV) ${fmt(m.ev)}, CHI2 ${fmt(m.chi2)}.`);
  return parts.join(" ");
}

function Legend({ items }: { items: readonly { kind: string; text: string }[] }) {
  return (
    <ul className="viz-legend" aria-label="Legend of the data plot">
      {items.map((it) => (
        <li key={it.kind} className="viz-legend__item">
          <span className={`viz-swatch viz-swatch--${it.kind}`} aria-hidden="true" />
          {it.text}
        </li>
      ))}
    </ul>
  );
}

export function DataPlot({ data, loading = false, error = null, title, quantity, height = 340, rangeKey = null, rangeHint = null }: DataPlotProps) {
  const captionId = useId();
  const priorId = useId();
  const [showPrior, setShowPrior] = useState(true);
  const single = data !== null && data.meta.nGates === 1;
  // The steady axis: the union of what was needed since the key last changed (a ref: it never causes a render).
  const sticky = useRef<{ key: string; range: Range | null } | null>(null);
  let axis: Range | null = null;
  if (data !== null && rangeKey !== null) {
    const key = `${rangeKey}|${single ? "hist" : "log"}|${showPrior ? "prior" : ""}`;
    const need = union(single ? histogramRange(data, showPrior) : dataPanelRange(data, showPrior), single ? null : rangeHint);
    const before = sticky.current !== null && sticky.current.key === key ? sticky.current.range : null;
    const range = union(before, need);
    sticky.current = { key, range };
    axis = range === null ? null : padRange(range, !single);
  }
  const axisLo = axis?.lo;
  const axisHi = axis?.hi;
  const draw = useCallback<Draw>(
    (ctx, w, h, t) => {
      if (data === null) return;
      const fixed = axisLo === undefined || axisHi === undefined ? null : { lo: axisLo, hi: axisHi };
      if (data.meta.nGates === 1) drawHistogramPanel(ctx, w, h, data, t, showPrior, fixed);
      else drawDataPanel(ctx, w, h, data, t, showPrior, { yRange: fixed, staleCurves: data.meta.staleCurves === true });
    },
    [data, showPrior, axisLo, axisHi],
  );
  const hasBand = data !== null && data.dObs !== null && data.dStd !== null;
  return (
    <div className="viz-view" aria-busy={loading}>
      <div className="viz-wrapper viz-sounding" role="group" aria-label={title ?? "Observed data"} aria-describedby={captionId}>
        {title !== undefined && <p className="viz-sounding__title">{title}</p>}
        {error !== null && (
          <p className="viz-notice" role="alert">
            {error}
          </p>
        )}
        {data === null && loading && (
          <p className="viz-notice" role="status">
            Loading the data.
          </p>
        )}
        {data !== null && (
          <>
            <div role="img" tabIndex={0} aria-label={dataCaption(data, showPrior, quantity)} className="viz-sounding__plot">
              <PlotCanvas draw={draw} height={height} />
            </div>
            <Legend
              items={[
                ...(data.dObs !== null ? [{ kind: "obs", text: single ? "observed value" : "observed data" }] : []),
                ...(hasBand ? [{ kind: "band", text: "+- 2 standard deviations" }] : []),
                ...(data.nr > 0 ? [{ kind: "pred", text: `posterior: predicted data of ${data.nr} accepted realizations` }] : []),
                ...(data.nrPrior > 0 && showPrior ? [{ kind: "prior", text: `prior data (random sample of ${data.nrPrior})` }] : []),
              ]}
            />
            {data.nrPrior > 0 && (
              <div className="viz-sounding__option">
                <input id={priorId} type="checkbox" checked={showPrior} onChange={(e) => setShowPrior(e.target.checked)} />
                <label htmlFor={priorId}>Show prior data</label>
              </div>
            )}
          </>
        )}
      </div>
      <p id={captionId} className="viz-summary data-plot__caption" aria-live="polite">
        {data === null ? (loading ? "Loading the data." : "No sounding selected.") : dataCaption(data, showPrior, quantity)}
      </p>
      <LoadingBadge active={loading && data !== null} label="Loading the sounding…" />
    </div>
  );
}
