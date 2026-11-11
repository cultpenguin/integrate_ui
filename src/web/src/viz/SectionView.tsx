// The section of a flight line or of a drawn profile, against elevation (docs/design/explore-profile.md §3-§7).
// Columns are the soundings sorted by the active x axis (column j spans a_j -> a_{j+1}), rows the layers, whose
// boundaries `ELEVATION - z_l` follow the terrain linearly between two soundings. Canvas2D ImageData in device
// pixels (ADR-0005): per pixel column the column j and the surface height, per pixel row the depth and its layer.
// Gap columns are transparent. Reads the shared selection; a click or the keyboard moves the focus via `setFocus`.
// Geometry only: the values, the colour scale (`meta.lut`, `clim`, `log`) and the depths come from the backend.
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import { isProfileArray, sectionColumnOf, type SectionSource } from "./arrays";
import { categoricalIndex, colourIndex, describeValue, lutToRgba } from "./lut";
import {
  cellAtPixel,
  geometryColumnAt,
  geometryPx,
  geometryPy,
  geometryX,
  rasterGeometry,
  sectionGeometry,
  type SectionGeometry,
  type SectionXAxis,
} from "./sectionLayout";
import { soundingsInRegion } from "./regionSelect";
import { clear, setFocus, useSelection } from "./selection";
import { formatCount, formatTick, niceTicks } from "./ticks";
import { noDataRgb, parseCssColour, readTokens, useThemeVersion } from "./tokens";
import { notInvertedAt, notInvertedSectionSentence, notInvertedTooltip, type NotInverted } from "./notInverted";
import { NotInvertedLegend } from "./NotInvertedNote";
import "./viz.css";

export const SECTION_MARGIN = { left: 64, right: 12, top: 26, bottom: 38 } as const;
export const NO_DATA = 0xffff;
/**
 * Default of the gap threshold (m): a UI default, not the library's (`plot_profile` defaults to `gap_threshold=None`, no
 * blanking; the caption states the value actually used).
 */
export const DEFAULT_GAP_THRESHOLD = 100;

export interface SectionViewProps {
  /** A flight line (`fetchSection`) or a drawn profile (`parseProfile` / `fetchProfile`). */
  section: SectionSource;
  /** CSS height of the whole canvas in pixels. Default 320. */
  height?: number;
  /**
   * `stride` of the map the shared region belongs to (`map.meta.stride`, default 1): map point i is file sounding
   * `i * stride` and a section column carries its file index, so a column is in the region when `index / stride`
   * is a selected point. Only columns on the map's grid can be tested.
   */
  mapStride?: number;
  /** The x axis (default "distance"). "x" / "y" need a source with positions (`sectionHasXY`); else distance is used. */
  xAxis?: SectionXAxis;
  /** Columns wider than this (m, on the active axis) are blank (transparent); null: no blanking. Default 100. */
  gapThreshold?: number | null;
  /**
   * LINE id of a file sounding, stored with the focus when a profile column is clicked and the profile's own `line_id`
   * is unknown (NaN, or a server without it). When neither knows the line, the selection's current line is kept (a known
   * line is never overwritten with null). Not used for a flight line (its line is known).
   */
  lineOf?: (fileIndex: number) => number | null;
  /**
   * Receives the readout line (hovered cell, else the focus; "" when there is none) whenever it changes. Given: the
   * section does not render the readout itself, so the parent can place it below the colour bar and the caption
   * (design §3). Absent: the readout is rendered under the canvas.
   */
  onReadout?: (text: string) => void;
  /**
   * The soundings of the POST not inverted in this run (`notInvertedOf` of the summary; docs/design/inversion-rejection.md
   * §8): their columns are hatched, the summary counts them, the readout explains them. Absent or null: none.
   */
  notInverted?: NotInverted | null;
}

/** One byte per row of `section` (1: the sounding was not inverted in this run), and how many. */
export function notInvertedRows(section: SectionSource, ni: NotInverted | null): { rows: Uint8Array; count: number } {
  const rows = new Uint8Array(section.n);
  let count = 0;
  if (ni === null) return { rows, count };
  for (let i = 0; i < section.n; i++) {
    if (notInvertedAt(ni, section.soundingIndex[i] as number) === true) {
      rows[i] = 1;
      count++;
    }
  }
  return { rows, count };
}

/** Whether the source carries the soundings' easting and northing (the X / Y axes). */
export const sectionHasXY = (section: SectionSource): boolean => isProfileArray(section);

/** Colour index (0..255, or 0..classes-1 when categorical; or NO_DATA) of every value, row-major `[sounding][layer]`. */
export function sectionIndices(section: SectionSource): Uint16Array {
  const { n, nLayers, meta } = section;
  const [lo, hi] = meta.clim;
  const categorical = meta.kind === "categorical";
  const nColours = meta.lut.length;
  const out = new Uint16Array(n * nLayers);
  for (let i = 0; i < n; i++) {
    for (let l = 0; l < nLayers; l++) {
      const v = section.layerValue(i, l);
      const c = categorical ? categoricalIndex(v, lo, hi, nColours) : colourIndex(v, lo, hi, meta.log);
      out[i * nLayers + l] = c < 0 ? NO_DATA : c;
    }
  }
  return out;
}

/** The geometry of `section` on axis `xAxis` with gap threshold `gapThreshold` (x / y fall back to distance without positions). */
export function geometryOf(section: SectionSource, xAxis: SectionXAxis, gapThreshold: number | null): SectionGeometry {
  const axis = sectionHasXY(section) ? xAxis : "distance";
  const position = axis === "x" && isProfileArray(section) ? section.x : axis === "y" && isProfileArray(section) ? section.y : section.distance;
  return sectionGeometry({
    n: section.n,
    nLayers: section.nLayers,
    position,
    elevation: section.elevation,
    z: section.meta.z,
    gapThreshold: gapThreshold !== null && Number.isFinite(gapThreshold) && gapThreshold > 0 ? gapThreshold : null,
  });
}

/** Metres for text: whole metres from 10 m, one decimal below; "unknown" when not finite. */
export function metres(v: number): string {
  if (!Number.isFinite(v)) return "unknown";
  return Math.abs(v) >= 10 ? String(Math.round(v)) : String(Number(v.toFixed(1)));
}

/** Axis tick text: plain whole numbers for coordinates and long distances (no exponent form for UTM metres). */
const axisTick = (v: number): string => (Math.abs(v) >= 1e4 ? String(Math.round(v)) : formatTick(v));

/** Two significant digits (the vertical exaggeration). */
const twoDigits = (v: number): string => String(Number(v.toPrecision(2)));

function xTitle(section: SectionSource, axis: SectionXAxis, usable: boolean): string {
  const profile = isProfileArray(section);
  if (!usable) return profile ? "Sounding along the profile" : "Sounding along the line";
  if (axis === "x") return "Easting X (m)";
  if (axis === "y") return "Northing Y (m)";
  return profile ? "Distance along the profile (m)" : `Distance along line ${section.meta.line} (m)`;
}

function axisName(section: SectionSource, axis: SectionXAxis): string {
  if (axis === "x") return "easting (X)";
  if (axis === "y") return "northing (Y)";
  return isProfileArray(section) ? "distance along the profile" : "distance along the line";
}

export function SectionView({
  section,
  height = 320,
  mapStride = 1,
  xAxis = "distance",
  gapThreshold = DEFAULT_GAP_THRESHOLD,
  lineOf,
  onReadout,
  notInverted = null,
}: SectionViewProps) {
  const selection = useSelection();
  const theme = useThemeVersion();
  const summaryId = useId();
  const hintId = useId();
  const stageRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0, dpr: 1 });
  const [hover, setHover] = useState<{ column: number; layer: number } | null>(null);

  const profile = isProfileArray(section) ? section : null;
  const axis: SectionXAxis = profile === null ? "distance" : xAxis;
  const geom = useMemo(() => geometryOf(section, axis, gapThreshold), [section, axis, gapThreshold]);
  const indices = useMemo(() => sectionIndices(section), [section]);
  const lut = useMemo(() => lutToRgba(section.meta.lut, section.meta.kind === "categorical"), [section]);
  const skipped = useMemo(() => notInvertedRows(section, notInverted), [section, notInverted]);
  const focusRow = useMemo(() => sectionColumnOf(section, selection.focus), [section, selection.focus]);
  const column = focusRow >= 0 ? (geom.rank[focusRow] as number) : -1;

  const marks = useMemo(
    () => (selection.region === undefined ? null : soundingsInRegion(section.soundingIndex, selection.region.mask, mapStride)),
    [section, selection.region, mapStride],
  );

  const plotW = Math.max(0, size.w - SECTION_MARGIN.left - SECTION_MARGIN.right);
  const plotH = Math.max(0, size.h - SECTION_MARGIN.top - SECTION_MARGIN.bottom);
  const empty = section.n === 0;

  // a new section or axis: a stale hover would point at another cell
  useEffect(() => setHover(null), [geom]);

  useEffect(() => {
    const stage = stageRef.current;
    if (stage === null) return;
    const measure = (): void => {
      const r = stage.getBoundingClientRect();
      setSize({ w: r.width, h: r.height, dpr: globalThis.devicePixelRatio || 1 });
    };
    measure();
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(measure) : null;
    observer?.observe(stage);
    globalThis.addEventListener("resize", measure);
    return () => {
      globalThis.removeEventListener("resize", measure);
      observer?.disconnect();
    };
  }, [empty]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (canvas === null || canvas === undefined || ctx === null || ctx === undefined) return;
    const { dpr } = size;
    canvas.width = Math.max(1, Math.round(size.w * dpr));
    canvas.height = Math.max(1, Math.round(size.h * dpr));
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    if (plotW < 2 || plotH < 2 || geom.n === 0) return;
    const tokens = readTokens();

    const wd = Math.round(plotW * dpr);
    const hd = Math.round(plotH * dpr);
    const image = ctx.createImageData(wd, hd);
    const muted = noDataRgb(tokens);
    const hatch = skipped.count === 0 ? null : { rows: skipped.rows, surface: parseCssColour(tokens.surface) ?? muted, line: muted, dpr };
    rasterGeometry(geom, indices, NO_DATA, lut, muted, wd, hd, image.data, hatch);
    ctx.putImageData(image, Math.round(SECTION_MARGIN.left * dpr), Math.round(SECTION_MARGIN.top * dpr));

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const { left, top } = SECTION_MARGIN;
    const xPx = (v: number): number => left + geometryPx(geom, v, plotW);
    const yPx = (v: number): number => top + geometryPy(geom, v, plotH);
    ctx.font = `${tokens.fontSizePx}px ${tokens.font}`;
    ctx.fillStyle = tokens.textMuted;
    ctx.strokeStyle = tokens.border;
    ctx.lineWidth = 1;
    ctx.strokeRect(left - 0.5, top - 0.5, plotW + 1, plotH + 1);

    // title: the backend's label of the array
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    ctx.fillStyle = tokens.text;
    ctx.fillText(section.meta.label, left, 4);

    // x axis: the active axis (m), or the position along the line when the positions are unusable
    ctx.textBaseline = "top";
    ctx.textAlign = "center";
    ctx.fillStyle = tokens.textMuted;
    // easting / northing are sent relative to the profile's origin: ticks and labels in real UTM metres
    const shift = profile === null || axis === "distance" ? 0 : axis === "x" ? profile.origin[0] : profile.origin[1];
    for (const tick of niceTicks(geom.x0 + shift, geom.x1 + shift, Math.max(2, Math.floor(plotW / 90)))) {
      const v = tick - shift;
      if (!geom.positionsUsable && !Number.isInteger(v)) continue;
      const px = xPx(v);
      ctx.beginPath();
      ctx.moveTo(px, top + plotH);
      ctx.lineTo(px, top + plotH + 4);
      ctx.stroke();
      ctx.fillText(axisTick(tick), px, top + plotH + 6);
    }
    ctx.fillStyle = tokens.text;
    ctx.fillText(xTitle(section, axis, geom.positionsUsable), left + plotW / 2, top + plotH + 6 + tokens.fontSizePx + 4);

    // y axis: elevation (m), depth below the surface (m, shown positive) or the layer number
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    ctx.fillStyle = tokens.textMuted;
    for (const v of niceTicks(geom.yBottom, geom.yTop, Math.max(2, Math.floor(plotH / 40)))) {
      if (geom.mode === "layers" && !Number.isInteger(v)) continue;
      const py = yPx(v);
      ctx.beginPath();
      ctx.moveTo(left - 4, py);
      ctx.lineTo(left, py);
      ctx.stroke();
      ctx.fillText(axisTick(geom.mode === "elevation" ? v : v === 0 ? 0 : -v), left - 6, py);
    }
    ctx.save();
    ctx.translate(tokens.fontSizePx, top + plotH / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    ctx.fillStyle = tokens.text;
    ctx.fillText(geom.mode === "elevation" ? "Elevation (m)" : geom.mode === "depth" ? "Depth (m)" : "Layer", 0, 0);
    ctx.restore();

    // vertical exaggeration: pixels per metre vertical over horizontal (metres on both axes only)
    if (geom.mode !== "layers" && geom.positionsUsable && geom.x1 > geom.x0 && geom.yTop > geom.yBottom) {
      const ratio = plotH / (geom.yTop - geom.yBottom) / (plotW / (geom.x1 - geom.x0));
      const text = `Vertical exaggeration about ${twoDigits(ratio)}×`;
      ctx.textAlign = "right";
      ctx.textBaseline = "top";
      ctx.lineWidth = 3;
      ctx.strokeStyle = tokens.surface;
      ctx.strokeText(text, left + plotW - 4, top + 4);
      ctx.fillStyle = tokens.text;
      ctx.fillText(text, left + plotW - 4, top + 4);
    }

    const spanPx = (j: number): [number, number] => [xPx(geom.edges[j] as number), xPx(geom.edges[j + 1] as number)];

    // the soundings that are in the region: ticks hanging from the top edge, at the middle of their column
    if (marks !== null) {
      for (let j = 0; j < geom.n; j++) {
        if (marks.inRegion[geom.order[j] as number] !== 1) continue;
        const [a, b] = spanPx(j);
        const px = (a + b) / 2;
        for (const [style, width] of [
          [tokens.surfaceRaised, 4],
          [tokens.accent, 2],
        ] as const) {
          ctx.strokeStyle = style;
          ctx.lineWidth = width;
          ctx.beginPath();
          ctx.moveTo(px, top);
          ctx.lineTo(px, top + 8);
          ctx.stroke();
        }
      }
    }

    // focus: the column outlined over the full height (two-tone so it shows on any colour) and a triangle on top
    if (column >= 0) {
      const [a, b] = spanPx(column);
      const mid = (a + b) / 2;
      const x0 = b - a >= 2 ? a : mid - 1;
      const x1 = b - a >= 2 ? b : mid + 1;
      for (const [style, width] of [
        [tokens.surfaceRaised, 4],
        [tokens.text, 2],
      ] as const) {
        ctx.strokeStyle = style;
        ctx.lineWidth = width;
        ctx.strokeRect(x0, top, x1 - x0, plotH);
      }
      ctx.beginPath();
      ctx.moveTo(mid - 5, top - 8);
      ctx.lineTo(mid + 5, top - 8);
      ctx.lineTo(mid, top - 1);
      ctx.closePath();
      ctx.fillStyle = tokens.text;
      ctx.fill();
    }
  }, [size, plotW, plotH, section, axis, geom, indices, lut, column, marks, theme, skipped]);

  /** The LINE of a row: the line's own id; for a profile its `line_id`, else the `lineOf` prop; null when unknown. */
  const lineOfRow = (row: number): number | null => {
    if (!isProfileArray(section)) return section.meta.line;
    return section.lineOf(row) ?? lineOf?.(section.soundingIndex[row] as number) ?? null;
  };

  const focusTo = (col: number): void => {
    if (geom.n === 0) return;
    const c = Math.min(Math.max(col, 0), geom.n - 1);
    const row = geom.order[c] as number;
    // an unknown line keeps the current one: a known line is never overwritten with null
    setFocus(section.soundingIndex[row] as number, lineOfRow(row) ?? selection.line);
  };

  const plotPoint = (e: MouseEvent<HTMLDivElement>): [number, number] | null => {
    const stage = stageRef.current;
    if (stage === null || plotW <= 0) return null;
    const r = stage.getBoundingClientRect();
    return [e.clientX - r.left - SECTION_MARGIN.left, e.clientY - r.top - SECTION_MARGIN.top];
  };

  const onClick = (e: MouseEvent<HTMLDivElement>): void => {
    const p = plotPoint(e);
    if (p === null || p[0] < 0 || p[0] >= plotW || p[1] < 0 || p[1] > plotH) return;
    const col = geometryColumnAt(geom, geometryX(geom, p[0], plotW));
    if (col >= 0 && geom.gap[col] !== 1) focusTo(col); // a gap is blank: nothing to focus there (as for the hover)
  };

  const onMove = (e: MouseEvent<HTMLDivElement>): void => {
    const p = plotPoint(e);
    const cell = p === null ? null : cellAtPixel(geom, p[0], p[1], plotW, plotH);
    setHover((h) => (h === null ? cell : cell === null ? null : h.column === cell.column && h.layer === cell.layer ? h : cell));
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>): void => {
    const step = e.shiftKey ? 10 : 1;
    let target: number | null = null;
    switch (e.key) {
      case "ArrowLeft":
        target = column < 0 ? geom.n - 1 : column - step;
        break;
      case "ArrowRight":
        target = column < 0 ? 0 : column + step;
        break;
      case "PageUp":
        target = column < 0 ? geom.n - 1 : column - 10;
        break;
      case "PageDown":
        target = column < 0 ? 0 : column + 10;
        break;
      case "Home":
        target = 0;
        break;
      case "End":
        target = geom.n - 1;
        break;
      case "Escape":
        clear();
        e.preventDefault();
        return;
      default:
        return;
    }
    e.preventDefault();
    focusTo(target);
  };

  const n = section.n;
  const label = section.meta.label;
  const lineId = isProfileArray(section) ? null : section.meta.line;
  const where = profile === null ? "of this line" : "of this profile";

  // readout: the hovered cell, else the focus (no layer, so no value)
  const readoutColumn = hover?.column ?? column;
  let readout = "";
  if (readoutColumn >= 0 && readoutColumn < geom.n) {
    const row = geom.order[readoutColumn] as number;
    const along = profile !== null ? `${metres(section.distance[row] as number)} m along the profile, ${metres(profile.offset[row] as number)} m off it` : `${metres(section.distance[row] as number)} m along line ${lineId}`;
    readout = `Sounding #${section.soundingIndex[row]}, ${along}, elevation ${metres(section.elevation[row] as number)} m`;
    if (skipped.rows[row] === 1 && notInverted !== null) {
      readout += `. ${notInvertedTooltip(section.soundingIndex[row] as number, notInverted.postName)}`;
    } else if (hover !== null && hover.layer < section.nLayers) {
      const v = section.layerValue(row, hover.layer);
      readout += `, ${label} ${Number.isNaN(v) ? "no data" : describeValue(section.meta, v, formatTick)}`;
    }
  }

  // a parent that places the readout itself (below the colour bar and the caption) is told whenever it changes
  const onReadoutRef = useRef(onReadout);
  useEffect(() => {
    onReadoutRef.current = onReadout;
  });
  useEffect(() => {
    onReadoutRef.current?.(readout);
  }, [readout]);

  if (profile !== null && empty) {
    return (
      <div className="viz-view">
        <p className="viz-notice" role="status">
          No soundings within {metres(profile.meta.buffer)} m of the profile. Widen the buffer or draw the profile closer to the soundings.
        </p>
      </div>
    );
  }

  const against =
    geom.mode === "elevation" ? "against elevation" : geom.mode === "depth" ? "against elevation (depth: no ELEVATION)" : "one row per layer (no layer depths)";
  const gaps =
    gapThreshold === null || !(gapThreshold > 0)
      ? "Gaps are not blanked."
      : `${geom.gapCount} ${geom.gapCount === 1 ? "gap" : "gaps"} wider than ${metres(gapThreshold)} m ${geom.gapCount === 1 ? "is" : "are"} blank.`;
  const one = n === 1 ? ` One sounding: drawn as a single column ${metres(geom.lastWidth)} m wide.` : "";
  const focusRowDistance = focusRow >= 0 ? metres(section.distance[focusRow] as number) : "";
  const focusSentence =
    focusRow >= 0
      ? profile !== null
        ? `Focus: sounding #${section.soundingIndex[focusRow]}, ${focusRowDistance} m along, ${metres(profile.offset[focusRow] as number)} m off the profile, position ${formatCount(column + 1)} of ${formatCount(n)}.`
        : `Focus: sounding #${section.soundingIndex[focusRow]}, position ${formatCount(column + 1)} of ${formatCount(n)}, ${focusRowDistance} m along the line.`
      : selection.focus === null
        ? "No sounding is focused."
        : profile !== null
          ? `The focused sounding #${selection.focus} is not within the buffer.`
          : `The focused sounding #${selection.focus} is not on this line.`;
  const head =
    profile !== null
      ? `Profile of ${formatCount(n)} soundings within ${metres(profile.meta.buffer)} m of a ${profile.meta.nVertices}-point line ${metres(profile.meta.polylineLength)} m long, ${label}, ${against}.`
      : `Section of line ${lineId}: ${formatCount(n)} soundings, ${label}, ${against}.`;
  const summary =
    `${head} x axis: ${axisName(section, axis)}. ${gaps}${one} ${focusSentence}` +
    (marks === null
      ? ""
      : ` ${formatCount(marks.inside)} of ${formatCount(n)} soundings ${where} are in the region (marked at the top edge)` +
        (marks.tested < n ? `; ${formatCount(marks.tested)} of them are on the map and could be tested` : "") +
        ".") +
    (skipped.count > 0 ? ` ${notInvertedSectionSentence(skipped.count, n)}` : "");

  const notice =
    geom.mode === "depth"
      ? `No ELEVATION for ${geom.missingElevation} of ${n} soundings: depth below the surface is shown, not elevation.`
      : geom.mode === "layers"
        ? "Layer depths are unknown (no z in the PRIOR): one row per layer, not elevation."
        : null;

  return (
    <div className="viz-view">
      {notice !== null && (
        <p className="viz-notice" role="status">
          {notice}
        </p>
      )}
      <div
        className="viz-wrapper"
        role="application"
        tabIndex={0}
        aria-label={profile !== null ? `Profile section, ${profile.meta.nVertices} points` : `Section of line ${lineId}`}
        aria-describedby={`${summaryId} ${hintId}`}
        onKeyDown={onKeyDown}
      >
        <div
          ref={stageRef}
          className="viz-stage viz-section-stage"
          style={{ height }}
          onClick={onClick}
          onMouseMove={onMove}
          onMouseLeave={() => setHover(null)}
        >
          <canvas ref={canvasRef} className="viz-canvas" aria-hidden="true" />
        </div>
      </div>
      <NotInvertedLegend count={skipped.count} swatch="hatch" />
      {onReadout === undefined && readout !== "" && <p className="viz-readout">{readout}</p>}
      <p id={summaryId} className="viz-summary" aria-live="polite">
        {summary}
      </p>
      <p id={hintId} className="viz-hint">
        Click to focus a sounding. Keys: Left and Right move the focus by one sounding (Shift or Page Up and Page Down: ten), Home and End go to the
        ends, Escape clears the selection.
      </p>
    </div>
  );
}
