// The "Posterior with depth" plot of the Explore Region panel (docs/design/explore-region.md §3, §7): two panels sharing
// the depth axis, drawn on Canvas2D from the arrays of `POST explore/region` (no statistic here, AGENT.md rule 2).
// Hover moves a depth cursor and names the curve under the pointer; a click on a curve focuses its sounding through the
// one selection model (rule 6; the region stays). Keyboard: Up/Down move the cursor one layer, Page Up/Down five, Escape
// clears the region (as the map). A stale drawing (a new answer is on the way) is dimmed and not picked.
import { useCallback, useId, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import type { ExploreRegion } from "./exploreRegion";
import {
  curveReadout,
  drawPosteriorOverlay,
  drawRegionPosterior,
  insidePanels,
  layerAtPx,
  layerEdges,
  layerReadout,
  nearestPosteriorCurve,
  posteriorCurveRow,
  posteriorDescription,
  posteriorLayout,
  type PosteriorLayers,
} from "./regionPosteriorLayout";
import { clearRegion, setFocus, useSelection } from "./selection";
import { PlotCanvas, type Draw } from "./SoundingView";
import "./viz.css";

export interface RegionPosteriorPlotProps {
  data: ExploreRegion;
  layers: PosteriorLayers;
  /** A new answer is loading: the drawing is dimmed and not picked. */
  stale: boolean;
  /** The map's layer of this model (0-based), drawn as a dashed accent line `map layer`; null: none. */
  mapLayer?: number | null;
  /** CSS height (design: 360 px, 280 px under 900 px). */
  height?: number;
  /** LINE of a file sounding (e.g. `mapLineOf(map)`), for the readout and the focus of a clicked curve. */
  lineOf?: (index: number) => number | null;
}

interface Hover {
  readonly data: ExploreRegion;
  readonly w: number;
  readonly row: number;
  readonly layer: number;
}

const PAGE = 5;

export function RegionPosteriorPlot({ data, layers, stale, mapLayer = null, height = 360, lineOf }: RegionPosteriorPlotProps) {
  const selection = useSelection();
  const descriptionId = useId();
  const stageRef = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState<Hover | null>(null);
  /** The keyboard's depth cursor (a layer of `data`), or -1. */
  const [cursor, setCursor] = useState<{ data: ExploreRegion; layer: number } | null>(null);

  const base = useCallback<Draw>(
    (ctx, w, h, t) => {
      drawRegionPosterior(ctx, w, h, data, layers, mapLayer, t);
    },
    [data, layers, mapLayer],
  );

  const live = !stale && hover !== null && hover.data === data ? hover : null;
  const keyLayer = !stale && cursor !== null && cursor.data === data ? cursor.layer : -1;
  const cursorLayer = live !== null ? live.layer : keyLayer;
  const focusRow = posteriorCurveRow(data, selection.focus);
  const hoverRow = live?.row ?? -1;

  const overlay = useCallback<Draw>(
    (ctx, w, h, t) => {
      const l = posteriorLayout(data, w, h);
      if (l === null) return;
      const rows = layers.curves ? [...new Set([focusRow, hoverRow])].filter((r) => r >= 0) : [];
      drawPosteriorOverlay(ctx, data, l, rows, stale ? -1 : cursorLayer, t);
    },
    [data, layers.curves, focusRow, hoverRow, cursorLayer, stale],
  );

  const pick = (e: MouseEvent<HTMLDivElement>): Hover | null => {
    const stage = stageRef.current;
    if (stage === null || stale) return null;
    const r = stage.getBoundingClientRect();
    const l = posteriorLayout(data, r.width, height);
    if (l === null) return null;
    const px = e.clientX - r.left;
    const py = e.clientY - r.top;
    if (!insidePanels(l, px, py)) return null;
    return { data, w: r.width, row: nearestPosteriorCurve(data, l, layers, px, py), layer: layerAtPx(l, py) };
  };

  const onMove = (e: MouseEvent<HTMLDivElement>): void => {
    const next = pick(e);
    setHover((h) => (h !== null && next !== null && h.data === next.data && h.row === next.row && h.layer === next.layer && h.w === next.w ? h : next));
  };

  const onClick = (e: MouseEvent<HTMLDivElement>): void => {
    const p = pick(e);
    if (p === null || p.row < 0 || data.kind !== "continuous") return;
    const index = data.curveIndex[p.row] as number;
    setFocus(index, lineOf?.(index) ?? null);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>): void => {
    if (e.key === "Escape") {
      clearRegion();
      e.preventDefault();
      return;
    }
    if (stale) return;
    const last = data.nLayers - 1;
    const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : e.key === "PageDown" ? PAGE : e.key === "PageUp" ? -PAGE : e.key === "Home" ? -last - 1 : e.key === "End" ? last + 1 : 0;
    if (step === 0) return;
    e.preventDefault();
    const from = keyLayer < 0 ? (step > 0 ? -1 : data.nLayers) : keyLayer;
    setCursor({ data, layer: Math.max(0, Math.min(last, from + step)) });
  };

  const geometry = layerEdges(data.z, data.nLayers);
  let readout = "";
  if (cursorLayer >= 0) readout = layerReadout(data, geometry, cursorLayer);
  if (live !== null && live.row >= 0 && data.kind === "continuous") {
    const index = data.curveIndex[live.row] as number;
    readout = `${curveReadout(data, live.row, lineOf?.(index) ?? null, geometry, live.layer)} ${readout}`.trim();
  }
  const focusDrawn = focusRow >= 0 && layers.curves;

  return (
    <div className={`viz-view viz-region-post${stale ? " viz-region-post--stale" : ""}`} aria-busy={stale}>
      <div
        ref={stageRef}
        role="img"
        tabIndex={0}
        aria-label="Posterior with depth of the soundings in the region"
        aria-describedby={descriptionId}
        aria-keyshortcuts="ArrowUp ArrowDown PageUp PageDown Home End Escape"
        className={`viz-wrapper viz-region-post__stage${live !== null && live.row >= 0 ? " viz-region-post__stage--on-curve" : ""}`}
        onMouseMove={onMove}
        onMouseLeave={() => setHover(null)}
        onClick={onClick}
        onKeyDown={onKeyDown}
      >
        <PlotCanvas draw={base} height={height} />
        <div className="viz-region-post__layer">
          <PlotCanvas draw={overlay} height={height} />
        </div>
      </div>
      <p className="viz-readout" aria-live="polite" data-testid="region-post-readout">
        {readout === "" ? "Hover the plot, or focus it and press Up or Down, to read a layer." : readout}
      </p>
      {focusDrawn && <p className="viz-hint">{`The focus sounding #${selection.focus ?? ""} is highlighted.`}</p>}
      <p id={descriptionId} className="visually-hidden">
        {posteriorDescription(data, geometry)}
      </p>
    </div>
  );
}
