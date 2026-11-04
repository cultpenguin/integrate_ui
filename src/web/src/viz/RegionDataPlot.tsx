// All data responses of the soundings selected with the map's lasso or box (docs/design/data-browser.md, "Region data
// panel"): the layers back to front on a Canvas2D (the focus plot's axes and ticks), a hover pick with a tooltip and a
// click that focuses the curve's sounding through the one selection (AGENT.md rule 6). The panel title, legend toggles,
// caption and table belong to the page; this view draws already-computed arrays only (rule 2).
import { useCallback, useId, useMemo, useRef, useState, type MouseEvent } from "react";
import type { RegionData, RegionPosterior } from "./regionData";
import {
  curvePixels,
  curveRowOf,
  curveTooltip,
  drawRegionData,
  drawRegionHighlight,
  nearestCurve,
  nearestGate,
  regionFocusNote,
  regionLayout,
  regionSummary,
  statsTooltip,
  type RegionLayers,
  type RegionLayout,
} from "./regionDataLayout";
import { setFocus, useSelection } from "./selection";
import { PlotCanvas, type Draw } from "./SoundingView";
import "./viz.css";

export interface RegionDataPlotProps {
  /** The region route's answer; null before the first one. */
  data: RegionData | null;
  /** The posterior route's answer (POST files only); null when there is none (yet). */
  posterior: RegionPosterior | null;
  /** The posterior route is running: said in the description, the observed layers stay interactive. */
  posteriorLoading: boolean;
  /** The legend toggles. */
  layers: RegionLayers;
  /** A new region is loading: the old drawing is dimmed until the answer arrives. */
  stale: boolean;
  /** CSS height of the plot (default 320; the design uses 240 under 900 px). */
  height?: number;
  /**
   * LINE of a file sounding (e.g. `mapLineOf(map)`), for the tooltip and the focus of a clicked curve; absent or null:
   * the line is not known and the focus is set without one.
   */
  lineOf?: (index: number) => number | null;
  /**
   * The region's file indices, ascending (`regionIndices`): lets the plot say that the focus is in the region but not
   * among the drawn curves. Absent: only a drawn focus is mentioned.
   */
  indices?: ArrayLike<number> | null;
}

interface Hover {
  /** What the pick was made on: a hover over an older drawing is not shown. */
  readonly source: Picking;
  readonly row: number;
  readonly gate: number;
  readonly px: number;
  readonly py: number;
}

interface Picking {
  readonly data: RegionData;
  readonly posterior: RegionPosterior | null;
  readonly layers: RegionLayers;
  readonly w: number;
  readonly h: number;
  readonly layout: RegionLayout | null;
  /** Screen positions of the curves (only when the curves are drawn). */
  readonly pixels: Float32Array | null;
}

const TOOLTIP_GAP_PX = 12;

export function RegionDataPlot({ data, posterior, posteriorLoading, layers, stale, height = 320, lineOf, indices = null }: RegionDataPlotProps) {
  const selection = useSelection();
  const summaryId = useId();
  const stageRef = useRef<HTMLDivElement>(null);
  const pickingRef = useRef<Picking | null>(null);
  const [hover, setHover] = useState<Hover | null>(null);
  // One object per combination of toggles, so a parent that builds a new `layers` each render costs no redraw.
  const { curves, envelope, noise, prior, posterior: showPosterior } = layers;
  const shown = useMemo<RegionLayers>(() => ({ curves, envelope, noise, prior, posterior: showPosterior }), [curves, envelope, noise, prior, showPosterior]);

  const base = useCallback<Draw>(
    (ctx, w, h, t) => {
      if (data !== null) drawRegionData(ctx, w, h, data, posterior, shown, t);
    },
    [data, posterior, shown],
  );

  /** The layout of the drawing at width `w` and the curves' screen positions, computed once per drawing. */
  const pickingFor = (d: RegionData, w: number): Picking => {
    const p = pickingRef.current;
    if (p !== null && p.data === d && p.posterior === posterior && p.layers === shown && p.w === w && p.h === height) return p;
    const layout = regionLayout(d, posterior, shown, w, height);
    const next = { data: d, posterior, layers: shown, w, h: height, layout, pixels: layout !== null && shown.curves ? curvePixels(d, layout) : null };
    pickingRef.current = next;
    return next;
  };

  // A stale drawing (a new region loads) is not picked: its curves may not be in the region any more.
  const live = !stale && hover !== null && data !== null && hover.source.data === data && hover.source.posterior === posterior && hover.source.layers === shown && hover.source.h === height ? hover : null;
  const focusRow = data === null ? -1 : curveRowOf(data, selection.focus);
  const hoverRow = live?.row ?? -1;

  const overlay = useCallback<Draw>(
    (ctx, w, h, t) => {
      if (data === null) return;
      const rows = [...new Set([focusRow, hoverRow])].filter((r) => r >= 0);
      if (rows.length === 0) return;
      const l = regionLayout(data, posterior, shown, w, h);
      if (l !== null) drawRegionHighlight(ctx, l, rows.map((r) => data.curve(r)), t);
    },
    [data, posterior, shown, focusRow, hoverRow],
  );

  const pick = (e: MouseEvent<HTMLDivElement>): Hover | null => {
    const stage = stageRef.current;
    if (stage === null || data === null || stale) return null;
    const r = stage.getBoundingClientRect();
    const source = pickingFor(data, r.width);
    const l = source.layout;
    if (l === null) return null;
    const px = e.clientX - r.left;
    const py = e.clientY - r.top;
    const f = l.frame;
    if (px < f.left || px > f.left + f.pw || py < f.top || py > f.top + f.ph) return null;
    const row = source.pixels === null ? -1 : nearestCurve(source.pixels, data.nCurves, data.nGates, px, py);
    return { source, row, gate: nearestGate(l, px), px, py };
  };

  const onMove = (e: MouseEvent<HTMLDivElement>): void => {
    const next = pick(e);
    setHover((h) => (h !== null && next !== null && h.source === next.source && h.row === next.row && h.gate === next.gate && h.px === next.px && h.py === next.py ? h : next));
  };

  const onClick = (e: MouseEvent<HTMLDivElement>): void => {
    const p = pick(e);
    if (data === null || p === null || p.row < 0) return;
    const index = data.curveIndex[p.row] as number;
    setFocus(index, lineOf?.(index) ?? null);
  };

  let tooltip: string[] | null = null;
  if (live !== null && data !== null) {
    if (live.row >= 0) {
      const index = data.curveIndex[live.row] as number;
      tooltip = curveTooltip(data, live.row, live.gate, lineOf?.(index) ?? null);
    } else tooltip = [statsTooltip(data, live.gate)];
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

  const focusNote = data === null ? null : regionFocusNote(data, selection.focus, indices);
  const summary = data === null ? (stale ? "Loading the data of the region." : "No region data.") : regionSummary(data, posterior, shown, posteriorLoading, focusNote);

  return (
    <div className={`viz-view viz-region-data${stale ? " viz-region-data--stale" : ""}`} aria-busy={stale || posteriorLoading}>
      <div className="viz-wrapper viz-region-data__frame">
        <div
          ref={stageRef}
          role="img"
          aria-label="All data of the soundings in the region"
          aria-describedby={summaryId}
          className={`viz-region-data__stage${live !== null && live.row >= 0 ? " viz-region-data__stage--on-curve" : ""}`}
          onMouseMove={onMove}
          onMouseLeave={() => setHover(null)}
          onClick={onClick}
        >
          <PlotCanvas draw={base} height={height} />
          <div className="viz-region-data__layer">
            <PlotCanvas draw={overlay} height={height} />
          </div>
        </div>
        {tooltip !== null && (
          <div className="viz-region-data__tooltip" role="tooltip" data-testid="region-data-tooltip" style={tooltipStyle}>
            {tooltip.map((line) => (
              <span key={line}>{line}</span>
            ))}
          </div>
        )}
      </div>
      {focusNote !== null && (
        <p className="viz-readout" data-testid="region-data-focus">
          {focusNote}
        </p>
      )}
      <p id={summaryId} className="viz-summary">
        {summary}
      </p>
    </div>
  );
}
