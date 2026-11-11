// The Region block of Explore (docs/design/explore-region.md §1): how many soundings on how many lines and where, then
// two columns (one under 900 px): LEFT (2/3) the posterior with depth of the region's soundings (`PosteriorWithDepth`,
// when the page gives the POST file and the model), RIGHT (1/3) the distribution of the coloured quantity (histogram of
// the region against all points, with a table of the same numbers) and a form that selects by value range. Reads the
// shared selection; writes only `setRegion` / `clearRegion` (and `setFocus` from the plot).
import { useId, useMemo, useState, type FormEvent } from "react";
import type { MapArray } from "./arrays";
import { classOf } from "./lut";
import { regionExtent, summariseRegion, type RegionSummary } from "./regionStats";
import { valueRangeMask } from "./regionSelect";
import type { MapToolControl } from "./mapTool";
import { PosteriorWithDepth } from "./PosteriorWithDepth";
import { countNotInverted, notInvertedRegionSentence, type NotInverted } from "./notInverted";
import { regionIndices } from "./regionData";
import { clearRegion, regionSourceLabel, setRegion, useSelection } from "./selection";
import { PlotCanvas, type Draw } from "./SoundingView";
import { formatTick, niceTicks } from "./ticks";
import "./viz.css";

export interface RegionPanelProps {
  map: MapArray;
  /** CSS height of the histogram. Default 140. */
  height?: number;
  /**
   * The POST file of the map (project-relative). With `model`, the block shows the posterior with depth of the region
   * (left column); without either, only the distribution and the value-range form.
   */
  path?: string | null;
  /**
   * The model summarised (`M{model}`, 1-based): the Explore model control's, kept when the map is coloured by a
   * scalar (the last model chosen, initially the first).
   */
  model?: number | null;
  /** The layer the map shows (0-based) when the map is coloured by a statistic of `model`, else null. */
  mapLayer?: number | null;
  /** The map's tool control (`useMapToolControl`, also passed to that `MapView`): the draw buttons switch its tool. */
  toolControl?: MapToolControl | null;
  /** Test seam: the settle delay before the posterior request. */
  posteriorDelayMs?: number;
  /**
   * The POST's soundings not inverted in this run (`notInvertedOf` of the summary; docs/design/inversion-rejection.md
   * §8): the summary says how many of the region's are left out. Absent or null: none.
   */
  notInverted?: NotInverted | null;
}

const BINS = 20;
const MARGIN = { left: 44, right: 8, top: 6, bottom: 22 } as const;

/** Bars: all points as a muted fill, the region as an accent outline (so the two series differ by more than colour). */
export function drawHistogram(summary: RegionSummary): Draw {
  return (ctx, w, h, t) => {
    const hist = summary.histogram;
    const pw = w - MARGIN.left - MARGIN.right;
    const ph = h - MARGIN.top - MARGIN.bottom;
    if (hist === null || pw < 2 || ph < 2) return;
    const bins = hist.countsAll.length;
    const max = Math.max(1, ...hist.countsAll);
    const yOf = (c: number): number => MARGIN.top + ph - (c / max) * ph;
    ctx.font = `${t.fontSizePx}px ${t.font}`;
    ctx.lineWidth = 1;
    ctx.strokeStyle = t.border;
    ctx.strokeRect(MARGIN.left - 0.5, MARGIN.top - 0.5, pw + 1, ph + 1);
    ctx.fillStyle = t.textMuted;
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    for (const v of niceTicks(0, max, 3)) {
      const y = yOf(v);
      ctx.beginPath();
      ctx.moveTo(MARGIN.left - 4, y);
      ctx.lineTo(MARGIN.left, y);
      ctx.stroke();
      ctx.fillText(formatTick(v), MARGIN.left - 6, y);
    }
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    const labels = Math.max(2, Math.min(5, Math.floor(pw / 70)));
    for (let k = 0; k < labels; k++) {
      const e = Math.round((k / (labels - 1)) * bins);
      ctx.fillText(formatTick(hist.edges[e] as number), MARGIN.left + (e / bins) * pw, MARGIN.top + ph + 4);
    }
    const bw = pw / bins;
    ctx.fillStyle = t.textMuted;
    ctx.globalAlpha = 0.35;
    for (let b = 0; b < bins; b++) {
      const y = yOf(hist.countsAll[b] as number);
      ctx.fillRect(MARGIN.left + b * bw + 0.5, y, Math.max(1, bw - 1), MARGIN.top + ph - y);
    }
    ctx.globalAlpha = 1;
    ctx.strokeStyle = t.accent;
    ctx.lineWidth = 2;
    for (let b = 0; b < bins; b++) {
      const c = hist.countsSelected[b] as number;
      if (c <= 0) continue;
      const y = yOf(c);
      ctx.strokeRect(MARGIN.left + b * bw + 1.5, y + 1, Math.max(1, bw - 3), MARGIN.top + ph - y - 1);
    }
  };
}

export function RegionPanel({
  map,
  height = 140,
  path = null,
  model = null,
  mapLayer = null,
  toolControl = null,
  posteriorDelayMs,
  notInverted = null,
}: RegionPanelProps) {
  const selection = useSelection();
  const ids = useId();
  const [lo, setLo] = useState("");
  const [hi, setHi] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const region = selection.region !== undefined && selection.region.mask.length === map.n ? selection.region : null;
  const categorical = map.meta.kind === "categorical" && map.meta.classes !== null;
  const nClasses = map.meta.classes?.length ?? BINS;

  const summary = useMemo(
    () =>
      region === null
        ? null
        : summariseRegion(map.value, region.mask, region.count, {
            log: map.meta.log && !categorical,
            bins: categorical ? nClasses : BINS,
            clim: map.meta.clim,
            lines: map.line,
          }),
    // the mask is immutable and `version` changes with every new region
    [map, region?.version, categorical, nClasses],
  );
  // the region's soundings not inverted in this run (a count of file data, not a statistic)
  const skipped = useMemo(
    () => (region === null || notInverted === null ? null : countNotInverted(notInverted, regionIndices(region, map.meta.stride))),
    [region, notInverted, map],
  );
  const extent = useMemo(() => (region === null ? null : regionExtent(map.x, map.y, region.mask)), [map, region]);
  // With no region the histogram still shows all points (an empty mask), so the shape of the data is visible.
  const histogramOf = useMemo(
    () => summary ?? summariseRegion(map.value, new Uint8Array(map.n), 0, { log: map.meta.log && !categorical, bins: categorical ? nClasses : BINS, clim: map.meta.clim }),
    [summary, map, categorical, nClasses],
  );
  const draw = useMemo(() => drawHistogram(histogramOf), [histogramOf]);

  const f = formatTick;
  const lineText = summary === null ? "" : `${summary.linesTruncated ? "at least " : ""}${summary.lines.length} line${summary.lines.length === 1 ? "" : "s"}`;
  const text =
    region === null || summary === null
      ? "No region selected. Draw one on the map with the Lasso or Box tool, or select by value range below."
      : `Region of ${summary.n} soundings on ${lineText}` +
        (summary.nNoLine > 0 ? ` (${summary.nNoLine} without a line)` : "") +
        ` out of ${map.n} on the map, selected by ${regionSourceLabel(region.source)}.` +
        (extent === null ? "" : ` Extent: x ${Math.round(extent.minX)} to ${Math.round(extent.maxX)} m, y ${Math.round(extent.minY)} to ${Math.round(extent.maxY)} m.`) +
        (!categorical && summary.min !== null && summary.median !== null && summary.max !== null
          ? ` ${map.meta.label}: minimum ${f(summary.min)}, median ${f(summary.median)}, maximum ${f(summary.max)}` +
            (summary.mean === null ? "" : `, mean ${f(summary.mean)}`) +
            `.`
          : "") +
        (summary.nNaN + summary.nNonPositive > 0
          ? ` ${summary.nNaN + summary.nNonPositive} of them ${summary.nNonPositive > 0 ? "have no usable value (missing or not positive on the log scale)" : "have no value"}.`
          : "") +
        (skipped !== null && skipped.count > 0 ? ` ${notInvertedRegionSentence(skipped.count, skipped.unknown > 0)}` : "");

  const apply = (e: FormEvent): void => {
    e.preventDefault();
    if (lo.trim() === "" || hi.trim() === "") return setMessage("Enter both a lower and an upper value.");
    const a = Number(lo);
    const b = Number(hi);
    if (!Number.isFinite(a) || !Number.isFinite(b)) return setMessage("The values must be finite numbers.");
    if (a > b) return setMessage("The lower value must not exceed the upper value.");
    const { mask, count } = valueRangeMask(map.value, a, b);
    if (count === 0) return setMessage(`No sounding has a value from ${f(a)} to ${f(b)}.`);
    setMessage(null);
    setRegion(mask, count, "range");
  };

  const hist = histogramOf.histogram;
  const posterior = path !== null && path !== "" && model !== null;
  const distribution = (
    <div className="viz-region__distribution">
      {hist !== null && (
        <figure className="viz-region__figure">
          <div role="img" aria-label={`Histogram of ${map.meta.label}: all points (filled) and the region (outlined)`}>
            <PlotCanvas draw={draw} height={height} />
          </div>
          <ul className="viz-legend" aria-label="Legend of the histogram">
            <li className="viz-legend__item">
              <span className="viz-swatch viz-swatch--all" aria-hidden="true" />
              all points
            </li>
            <li className="viz-legend__item">
              <span className="viz-swatch viz-swatch--selected" aria-hidden="true" />
              region
            </li>
          </ul>
          <details>
            <summary>Bins</summary>
            <table className="viz-region__bins">
              <caption>{categorical ? "Soundings per class" : `Soundings per interval of ${map.meta.label}`}</caption>
              <thead>
                <tr>
                  <th scope="col">{categorical ? "Class" : "From to"}</th>
                  <th scope="col">Region</th>
                  <th scope="col">All</th>
                </tr>
              </thead>
              <tbody>
                {hist.countsAll.map((all, b) => (
                  <tr key={b}>
                    <th scope="row">
                      {categorical
                        ? (classOf(map.meta.classes, Math.round(((hist.edges[b] as number) + (hist.edges[b + 1] as number)) / 2))?.name ??
                          `${f(hist.edges[b] as number)} to ${f(hist.edges[b + 1] as number)}`)
                        : `${f(hist.edges[b] as number)} to ${f(hist.edges[b + 1] as number)}`}
                    </th>
                    <td>{hist.countsSelected[b]}</td>
                    <td>{all}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </details>
        </figure>
      )}
      <form className="viz-region__form" onSubmit={apply} aria-label="Select by value range">
        <label htmlFor={`${ids}-lo`}>From (inclusive)</label>
        <input id={`${ids}-lo`} type="number" step="any" value={lo} onChange={(e) => setLo(e.target.value)} placeholder={f(map.meta.clim[0])} />
        <label htmlFor={`${ids}-hi`}>To (inclusive)</label>
        <input id={`${ids}-hi`} type="number" step="any" value={hi} onChange={(e) => setHi(e.target.value)} placeholder={f(map.meta.clim[1])} />
        <button type="submit">Select by value range</button>
        <button type="button" disabled={region === null} onClick={() => clearRegion()}>
          Clear region
        </button>
      </form>
      {message !== null && (
        <p className="viz-notice" role="alert">
          {message}
        </p>
      )}
    </div>
  );
  return (
    <section className="viz-region" aria-label="Region">
      <h4 className="viz-region__title">Region</h4>
      <p className="viz-summary" aria-live="polite">
        {text}
      </p>
      {posterior ? (
        <div className="viz-region__columns">
          <PosteriorWithDepth
            map={map}
            path={path}
            model={model}
            mapLayer={mapLayer}
            toolControl={toolControl}
            delayMs={posteriorDelayMs}
            notInverted={notInverted}
          />
          {distribution}
        </div>
      ) : (
        distribution
      )}
    </section>
  );
}
