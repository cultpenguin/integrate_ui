// The one data plot of the data browser (docs/design/data-browser.md, "Data plot" and "One data plot: focus and
// region"). Single mode: one sounding as the library's `plot_data_prior_post` shows it (a random sample of the prior's
// data behind, the posterior's predicted data, the observed data with +-2 std; one value per sounding as histograms).
// Region mode (a lasso or box region with >= 1 sounding): the region's observed curves, their p5–p95 band and p50, up
// to 200 posterior predicted realizations and the prior sample, with the focus drawn on top; hover names a curve and a
// click focuses its sounding through the one selection (AGENT.md rule 6). Only already-computed arrays are drawn.
import { useCallback, useId, useMemo, useRef, useState, type MouseEvent } from "react";
import PythonFold from "../ui/PythonFold";
import type { SoundingData } from "./arrays";
import {
  HISTOGRAM_BINS,
  densityHistogram,
  drawRegionHover,
  drawRegionPlot,
  fitRegion,
  nearestGate,
  pickRegionCurve,
  regionCaption,
  regionLibraryCall,
  regionCurveTooltip,
  regionGates,
  regionLegend,
  regionNeed,
  regionPickable,
  regionPlotLayout,
  regionStatsTooltip,
  regionTableRows,
  regionTitle,
  soundingOfCurve,
  curveOf,
  formatCount,
  tableValue,
  type CurveFamily,
  type LegendItem,
  type RegionPickable,
  type RegionPlotInput,
  type RegionPlotLayout,
} from "./dataRegionLayout";
import type { RegionData, RegionPosterior } from "./regionData";
import { setFocus } from "./selection";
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
import { noPosteriorDataSentence } from "./notInverted";
import type { VizTokens } from "./tokens";
import { LoadingBadge } from "../ui/loading";
import "./viz.css";

export { HISTOGRAM_BINS, densityHistogram };
const PRIOR_HIST_ALPHA = 0.5;

/**
 * The region of the map (lasso or box) as the plot draws it (data-browser.md §Implementers). null, or `nSelected` 0:
 * single mode. The answers are those of `/data/region` (`n_curves: 200`) and `/data/region/posterior`
 * (`n_post_curves: 200, percentiles: false`); an answer of another data type or size is not drawn.
 */
export interface DataPlotRegion {
  /** Soundings in the region (`indices.length`): the title's count until the observed answer arrives. */
  readonly nSelected: number;
  /** The shared region's `version`: the steady axis restarts with each region. */
  readonly version: number;
  /** The observed answer drawn (of this region, or of the previous one while `stale`); null before the first. */
  readonly data: RegionData | null;
  /** `data` (and, unless `posteriorStale` says otherwise, `posterior`) is an older region's: faded, never picked. */
  readonly stale: boolean;
  /** The observed answer of this region is on its way. */
  readonly loading: boolean;
  /** The backend message of a failed observed request (the plot keeps prior and focus). */
  readonly error?: string | null;
  /** The posterior answer (POST files only); null for a DATA file or before the first. */
  readonly posterior: RegionPosterior | null;
  /** `posterior` is an older region's (default: `stale`). */
  readonly posteriorStale?: boolean;
  readonly posteriorLoading: boolean;
  readonly posteriorError?: string | null;
  /** The focus is one of the region's soundings (else the title says `(outside the region)`). */
  readonly focusInRegion: boolean;
  /** LINE of a file sounding (e.g. `mapLineOf(map)`): the tooltip and the focus of a clicked curve. */
  readonly lineOf?: ((index: number) => number | null) | null;
  /**
   * A merged posterior (`f5_post_bin`): no prior layer (each interval has its own prior). Absent: read from the answers
   * (`prior_source` "merged" or more than one `n_bins`).
   */
  readonly merged?: boolean;
}

export interface DataPlotProps {
  /** The focus sounding (`composeSounding`): observed data, its noise, posterior predicted and prior sample. */
  data: SoundingData | null;
  loading?: boolean;
  error?: string | null;
  /** The focus label (`meta.label`); in region mode the title becomes `Data of n soundings in the region …; focus: {title}`. */
  title?: string;
  /** The y axis label of the data (`label (unit)`), shown in the caption. */
  quantity?: string;
  height?: number;
  /**
   * Keep the value axis steady while the focus moves: within one `rangeKey` (e.g. file, data type and line) the axis
   * only grows, never jumps back. null: fit each sounding. In region mode the plot adds `region:{version}` itself.
   */
  rangeKey?: string | null;
  /** A range the axis should cover from the start (e.g. the observed data +- 2 std of the whole line); single mode only. */
  rangeHint?: Range | null;
  /** The data type `D{id}`: title, library sentences, and only answers of this type are drawn. */
  dataId?: number;
  /** The kind of the browsed file: the caption's closing library sentence. Absent: no such sentence. */
  fileKind?: "post" | "data";
  /** The lasso or box region (§One data plot); null or absent: single mode. */
  region?: DataPlotRegion | null;
  /** A click on a region curve: the file index of its sounding. Default: `setFocus(index, lineOf(index))`. */
  onPickSounding?: (index: number) => void;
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

/** The single mode's library call that draws the same figure, as full text (what `Show Python` holds, ADR-0016). */
export function libraryCall(d: SoundingData, fileKind: "post" | "data" | undefined, dataId: number | undefined): string | null {
  const i = d.meta.index;
  const id = dataId ?? null;
  if (fileKind === "post") return `integrate.plot_data_prior_post(f_post_h5, i_plot=${i}, nr=${Math.max(1, d.nr)}${id === null ? "" : `, id=${id}`})`;
  if (fileKind === "data") return `integrate.plot_data(f_data_h5, i_plot=${i}${id === null ? "" : `, Dkey='D${id}'`})`;
  return null;
}

/**
 * The single mode's closing sentence: the library call that draws the same figure (AGENT.md §9). `folded` (the visible
 * caption, ADR-0016) does not name the function: the `Library call:` label of the `Show Python` disclosure right below
 * names it, the disclosure holds the full call. Null when there is nothing to say.
 */
export function librarySentence(d: SoundingData, fileKind: "post" | "data" | undefined, dataId: number | undefined, folded = false): string | null {
  const call = libraryCall(d, fileKind, dataId);
  if (fileKind === "post") {
    if (folded) return d.nrPrior > 0 ? `The library figure's prior sample is random on each call; here a seeded sample of ${d.nrPrior} distinct realizations.` : null;
    const prior = d.nrPrior > 0 ? `; its prior sample is random on each call, here a seeded sample of ${d.nrPrior} distinct realizations` : "";
    return `Library figure: ${call}${prior}.`;
  }
  if (fileKind === "data") return folded ? "No posterior: observed data only." : `No posterior. Observed data as ${call}.`;
  return null;
}

/**
 * What the plot shows in single mode: in full the plot's `aria-label`; `folded` the paragraph shown below it, which names
 * only the library function (ADR-0016).
 */
export function dataCaption(d: SoundingData, showPrior: boolean, quantity?: string, fileKind?: "post" | "data", dataId?: number, folded = false): string {
  const m = d.meta;
  const single = m.nGates === 1;
  const parts = [
    `Sounding #${m.index}${m.line === null ? "" : ` on line ${m.line}`}: ${m.nGates} data value${single ? "" : "s"}${quantity ? ` of ${quantity}` : ""}.`,
  ];
  if (d.dObs === null) parts.push("No observed data.");
  else if (d.dStd === null) parts.push(single ? "Observed value as a vertical line; no noise estimate." : "Observed data; no noise estimate, so no band.");
  else parts.push(single ? "Observed value as a vertical line with dashed lines at +-2 standard deviations." : "Observed data with a band of +-2 standard deviations.");
  if (m.notInverted === true) parts.push(noPosteriorDataSentence(m.index));
  else if (d.nr > 0 && m.staleCurves === true) parts.push("The predicted and prior data of the previous sounding are shown faded while this sounding's load.");
  else if (d.nr > 0) parts.push(`${d.nr} accepted realizations of the posterior drawn as predicted data${single ? " (dark histogram)" : ""}.`);
  if (d.nrPrior > 0) parts.push(showPrior ? `A random sample of ${d.nrPrior} prior realizations behind${single ? " (light histogram)" : ""}.` : `A prior sample of ${d.nrPrior} is hidden.`);
  if (m.notInverted !== true && (m.t !== null || m.ev !== null || m.chi2 !== null)) parts.push(`T ${fmt(m.t)}, log(EV) ${fmt(m.ev)}, CHI2 ${fmt(m.chi2)}.`);
  const library = librarySentence(d, fileKind, dataId, folded);
  if (library !== null) parts.push(library);
  return parts.join(" ");
}

function Legend({ items }: { items: readonly LegendItem[] }) {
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

/** The region mode's `Show as table` (collapsed): the numbers behind the observed band and p50, all backend arrays. */
function RegionTable({ data, focus }: { data: RegionData; focus: SoundingData | null }) {
  const rows = regionTableRows(data, focus);
  const nStats = data.nStats ?? data.meta.n_stats ?? data.meta.n_selected;
  const hasStd = data.std !== null;
  const hasFocus = rows.some((r) => r.focus !== null);
  return (
    <details className="viz-data-plot__table">
      <summary>Show as table</summary>
      <table className="viz-region__bins">
        <caption>{`Observed data of the region by data number: percentiles over ${formatCount(nStats)} soundings.`}</caption>
        <thead>
          <tr>
            <th scope="col">Data number</th>
            <th scope="col">{`Soundings with a value (of ${formatCount(nStats)})`}</th>
            <th scope="col">Observed p5</th>
            <th scope="col">p50</th>
            <th scope="col">p95</th>
            {hasStd && <th scope="col">Median d_std</th>}
            {hasFocus && <th scope="col">Focus d_obs</th>}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.gate}>
              <th scope="row">{r.gate}</th>
              <td>{formatCount(r.nValid)}</td>
              <td>{tableValue(r.p5)}</td>
              <td>{tableValue(r.p50)}</td>
              <td>{tableValue(r.p95)}</td>
              {hasStd && <td>{r.medianStd === null ? "" : tableValue(r.medianStd)}</td>}
              {hasFocus && <td>{r.focus === null ? "" : tableValue(r.focus)}</td>}
            </tr>
          ))}
        </tbody>
      </table>
    </details>
  );
}

interface Hover {
  /** The drawing the pick was made on: a hover over another drawing is not shown. */
  readonly source: Picking;
  readonly hit: { family: CurveFamily; row: number } | null;
  readonly gate: number;
  readonly px: number;
  readonly py: number;
}

interface Picking {
  readonly input: RegionPlotInput;
  readonly axis: Range | null;
  readonly w: number;
  readonly h: number;
  readonly layout: RegionPlotLayout | null;
  readonly pickable: RegionPickable;
}

const TOOLTIP_GAP_PX = 12;

export function DataPlot({
  data,
  loading = false,
  error = null,
  title,
  quantity,
  height = 340,
  rangeKey = null,
  rangeHint = null,
  dataId,
  fileKind,
  region = null,
  onPickSounding,
}: DataPlotProps) {
  const captionId = useId();
  const priorId = useId();
  const [showPrior, setShowPrior] = useState(true);
  const regionMode = region !== null && region.nSelected >= 1;

  // ---- region mode: the families that fit this data type -------------------------------------------------
  const g = regionMode ? regionGates({ focus: data, observed: region.data, posterior: region.posterior }) : 0;
  const observed = regionMode ? fitRegion(region.data, g, dataId) : null;
  const posterior = regionMode ? fitRegion(region.posterior, g, dataId) : null;
  const observedStale = regionMode && region.stale;
  const posteriorStale = regionMode && (region.posteriorStale ?? region.stale);
  const merged =
    regionMode && (region.merged ?? (observed?.meta.prior_source === "merged" || (posterior?.meta.n_bins ?? 0) > 1));
  const input = useMemo<RegionPlotInput | null>(
    () => (regionMode ? { focus: data, showPrior, noPrior: merged, observed, observedStale, posterior, posteriorStale } : null),
    [regionMode, data, showPrior, merged, observed, observedStale, posterior, posteriorStale],
  );

  const single = regionMode ? g === 1 : data !== null && data.meta.nGates === 1;
  // The steady axis: the union of what was needed since the key last changed (a ref: it never causes a render). In
  // region mode the stale layers widen the drawn axis while they last but are not kept.
  const sticky = useRef<{ key: string; range: Range | null } | null>(null);
  let axis: Range | null = null;
  if (rangeKey !== null && (input !== null || data !== null)) {
    const key = `${rangeKey}|${single ? "hist" : "log"}|${showPrior ? "prior" : ""}${input !== null ? `|region:${region?.version ?? 0}` : ""}`;
    const need =
      input !== null
        ? regionNeed(input, "fresh")
        : data === null
          ? null
          : union(single ? histogramRange(data, showPrior) : dataPanelRange(data, showPrior), single ? null : rangeHint);
    const before = sticky.current !== null && sticky.current.key === key ? sticky.current.range : null;
    const range = union(before, need);
    sticky.current = { key, range };
    const shown = input !== null ? union(range, regionNeed(input, "stale")) : range;
    axis = shown === null ? null : padRange(shown, !single);
  }
  const axisLo = axis?.lo;
  const axisHi = axis?.hi;
  const fixed = useMemo<Range | null>(() => (axisLo === undefined || axisHi === undefined ? null : { lo: axisLo, hi: axisHi }), [axisLo, axisHi]);

  const draw = useCallback<Draw>(
    (ctx, w, h, t) => {
      if (input !== null) {
        drawRegionPlot(ctx, w, h, input, t, fixed);
        return;
      }
      if (data === null) return;
      if (data.meta.nGates === 1) drawHistogramPanel(ctx, w, h, data, t, showPrior, fixed);
      else drawDataPanel(ctx, w, h, data, t, showPrior, { yRange: fixed, staleCurves: data.meta.staleCurves === true });
    },
    [input, data, showPrior, fixed],
  );

  // ---- hover and click (region mode with curves, fresh families only) ----------------------------------------
  const stageRef = useRef<HTMLDivElement>(null);
  const pickingRef = useRef<Picking | null>(null);
  const [hover, setHover] = useState<Hover | null>(null);
  const pickingFor = (inp: RegionPlotInput, w: number): Picking => {
    const p = pickingRef.current;
    if (p !== null && p.input === inp && p.axis === fixed && p.w === w && p.h === height) return p;
    const probe = regionPlotLayout(inp, w, height, fixed);
    const next = { input: inp, axis: fixed, w, h: height, layout: probe, pickable: regionPickable(inp, probe) };
    pickingRef.current = next;
    return next;
  };
  const live = hover !== null && input !== null && hover.source.input === input && hover.source.axis === fixed && hover.source.h === height ? hover : null;
  const hovered = live?.hit ?? null;

  const overlay = useCallback<Draw>(
    (ctx, w, h, t) => {
      if (input === null || hovered === null || live === null) return;
      const l = live.source.layout;
      const curve = curveOf(input, hovered.family, hovered.row);
      if (l !== null && curve !== null && live.source.w === w && h === live.source.h) drawRegionHover(ctx, l, curve, t);
    },
    [input, hovered, live],
  );

  const pick = (e: MouseEvent<HTMLDivElement>): Hover | null => {
    const stage = stageRef.current;
    if (stage === null || input === null) return null;
    const r = stage.getBoundingClientRect();
    const source = pickingFor(input, r.width);
    const l = source.layout;
    if (l === null || l.histogram) return null;
    if (source.pickable.observed === null && source.pickable.posterior === null && (input.observed === null || input.observedStale)) return null;
    const px = e.clientX - r.left;
    const py = e.clientY - r.top;
    const f = l.frame;
    if (px < f.left || px > f.left + f.pw || py < f.top || py > f.top + f.ph) return null;
    return { source, hit: pickRegionCurve(input, source.pickable, l.g, px, py), gate: nearestGate(l.xPx, px), px, py };
  };
  const onMove = (e: MouseEvent<HTMLDivElement>): void => {
    const next = pick(e);
    setHover((h) => (h !== null && next !== null && h.source === next.source && h.hit?.family === next.hit?.family && h.hit?.row === next.hit?.row && h.gate === next.gate && h.px === next.px && h.py === next.py ? h : next));
  };
  const lineOf = region?.lineOf ?? null;
  const onClick = (e: MouseEvent<HTMLDivElement>): void => {
    const p = pick(e);
    if (input === null || p === null || p.hit === null) return;
    const index = soundingOfCurve(input, p.hit.family, p.hit.row);
    if (index === null) return;
    if (onPickSounding !== undefined) onPickSounding(index);
    else setFocus(index, lineOf?.(index) ?? null);
  };

  let tooltip: string[] | null = null;
  if (live !== null && input !== null) {
    if (live.hit !== null) {
      const index = soundingOfCurve(input, live.hit.family, live.hit.row);
      tooltip = regionCurveTooltip(input, live.hit.family, live.hit.row, live.gate, index === null ? null : (lineOf?.(index) ?? null));
    } else if (input.observed !== null && !input.observedStale) tooltip = [regionStatsTooltip(input.observed, live.gate)];
  }
  const right = live !== null && live.px > live.source.w * 0.6;
  const below = live !== null && live.py < height * 0.5;
  const tooltipStyle =
    live === null
      ? undefined
      : {
          ...(right ? { right: live.source.w - live.px + TOOLTIP_GAP_PX } : { left: live.px + TOOLTIP_GAP_PX }),
          ...(below ? { top: live.py + TOOLTIP_GAP_PX } : { bottom: height - live.py + TOOLTIP_GAP_PX }),
        };

  // ---- text ----------------------------------------------------------------------------------------------------
  const typeId = dataId ?? observed?.meta.data ?? posterior?.meta.data ?? null;
  const focusLabel = title ?? (data === null ? "loading" : `Sounding #${data.meta.index}`);
  const nSelected = regionMode ? (observed !== null && !observedStale ? observed.meta.n_selected : region.nSelected) : 0;
  const shownTitle = regionMode ? regionTitle(nSelected, typeId, focusLabel, region.focusInRegion) : title;
  const captionInput =
    input !== null && region !== null
      ? {
          input,
          nSelected,
          dataId: typeId,
          quantity,
          focusInRegion: region.focusInRegion,
          focusLine: data?.meta.line ?? null,
          fileKind,
          posteriorAnswered: posterior !== null,
        }
      : null;
  // In full (the plot's aria-label) and folded (the visible paragraph: the function named, the call behind Show Python).
  const caption = captionInput !== null ? regionCaption(captionInput) : data !== null ? dataCaption(data, showPrior, quantity, fileKind, dataId) : null;
  const shownCaption =
    captionInput !== null ? regionCaption(captionInput, true) : data !== null ? dataCaption(data, showPrior, quantity, fileKind, dataId, true) : null;
  const call = captionInput !== null ? regionLibraryCall(captionInput) : data !== null ? libraryCall(data, fileKind, dataId) : null;
  const legend: LegendItem[] =
    input !== null
      ? regionLegend(input)
      : data === null
        ? []
        : [
            ...(data.dObs !== null ? [{ kind: "obs", text: single ? "observed value" : "observed data" }] : []),
            ...(data.dObs !== null && data.dStd !== null ? [{ kind: "band", text: "+- 2 standard deviations" }] : []),
            ...(data.nr > 0 ? [{ kind: "pred", text: `posterior: predicted data of ${data.nr} accepted realizations` }] : []),
            ...(data.nrPrior > 0 && showPrior ? [{ kind: "prior", text: `prior data (random sample of ${data.nrPrior})` }] : []),
          ];
  const hasPrior = data !== null && data.nrPrior > 0 && !(regionMode && merged);
  const showPlot = data !== null || observed !== null || posterior !== null;
  const errors = [error, regionMode ? (region.error ?? null) : null, regionMode ? (region.posteriorError ?? null) : null].filter((x): x is string => x !== null && x !== "");
  const badge = regionMode && region.loading
    ? `Loading the data of ${formatCount(region.nSelected)} soundings…`
    : regionMode && region.posteriorLoading
      ? "Loading posterior predicted data of the region…"
      : "Loading the sounding…";
  const busy = loading || (regionMode && (region.loading || region.posteriorLoading));

  return (
    <div className="viz-view" aria-busy={busy}>
      <div className="viz-wrapper viz-sounding" role="group" aria-label={shownTitle ?? "Observed data"} aria-describedby={captionId}>
        {shownTitle !== undefined && <p className="viz-sounding__title">{shownTitle}</p>}
        {errors.map((m) => (
          <p key={m} className="viz-notice" role="alert">
            {m}
          </p>
        ))}
        {!showPlot && loading && (
          <p className="viz-notice" role="status">
            Loading the data.
          </p>
        )}
        {showPlot && (
          <>
            <div className="viz-data-plot__frame">
              <div
                ref={stageRef}
                role="img"
                tabIndex={0}
                aria-label={caption ?? "Observed data"}
                className={`viz-sounding__plot viz-data-plot__stage${hovered !== null ? " viz-data-plot__stage--on-curve" : ""}`}
                onMouseMove={input !== null ? onMove : undefined}
                onMouseLeave={input !== null ? () => setHover(null) : undefined}
                onClick={input !== null ? onClick : undefined}
              >
                <PlotCanvas draw={draw} height={height} />
                {input !== null && (
                  <div className="viz-data-plot__layer">
                    <PlotCanvas draw={overlay} height={height} />
                  </div>
                )}
              </div>
              {tooltip !== null && (
                <div className="viz-data-plot__tooltip" role="tooltip" data-testid="data-plot-tooltip" style={tooltipStyle}>
                  {tooltip.map((line) => (
                    <span key={line}>{line}</span>
                  ))}
                </div>
              )}
            </div>
            <Legend items={legend} />
            {hasPrior && (
              <div className="viz-sounding__option">
                <input id={priorId} type="checkbox" checked={showPrior} onChange={(e) => setShowPrior(e.target.checked)} />
                <label htmlFor={priorId}>Show prior data</label>
              </div>
            )}
            {input !== null && observed !== null && <RegionTable data={observed} focus={data} />}
          </>
        )}
      </div>
      <p id={captionId} className="viz-summary data-plot__caption" aria-live="polite">
        {shownCaption ?? (loading ? "Loading the data." : "No sounding selected.")}
      </p>
      {/* ADR-0016: the exact call folded behind Show Python; no Copy as Python in the data browser (owner 2026-11-10). */}
      {call !== null && <PythonFold code={call} subject="the figure" className="data-plot__python" />}
      <LoadingBadge active={busy && showPlot} label={badge} />
    </div>
  );
}
