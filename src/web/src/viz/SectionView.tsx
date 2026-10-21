// The section of one line: columns are the soundings (placed by distance along the line), rows the
// layers (placed by depth when known). Canvas2D ImageData in device pixels (ADR-0005). Reads the
// shared selection; a click or the keyboard moves the focus through `setFocus`.
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import { sectionColumnOf, type SectionArray } from "./arrays";
import { categoricalIndex, colourIndex, lutToRgba } from "./lut";
import { axisFromCentres, axisMax, axisMin, cellToPixel, pixelToCell, type Axis } from "./sectionLayout";
import { soundingsInRegion } from "./regionSelect";
import { clear, setFocus, useSelection } from "./selection";
import { formatTick, niceTicks } from "./ticks";
import { noDataRgb, readTokens, useThemeVersion } from "./tokens";
import "./viz.css";

export const SECTION_MARGIN = { left: 64, right: 12, top: 10, bottom: 38 } as const;
export const NO_DATA = 0xffff;

export interface SectionViewProps {
  section: SectionArray;
  /** CSS height of the whole canvas in pixels. Default 320. */
  height?: number;
  /**
   * `stride` of the map the shared region belongs to (`map.meta.stride`, default 1): map point i is file sounding
   * `i * stride` and a section column carries its file index, so a column is in the region when `index / stride`
   * is a selected point. Only columns on the map's grid can be tested.
   */
  mapStride?: number;
}

/** Colour index (0..255, or 0..classes-1 when categorical; or NO_DATA) of every value, row-major `[sounding][layer]`. */
export function sectionIndices(section: SectionArray): Uint16Array {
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

/** Fills `out` (RGBA, `w` x `h` device pixels) with the section; one source cell per pixel centre. */
export function rasterSection(
  indices: Uint16Array,
  nLayers: number,
  xAxis: Axis,
  yAxis: Axis,
  lutRgba: Uint8Array,
  noData: readonly [number, number, number],
  w: number,
  h: number,
  out: Uint8ClampedArray,
): void {
  const cols = new Int32Array(w);
  for (let x = 0; x < w; x++) cols[x] = pixelToCell(xAxis, x + 0.5, w);
  const rows = new Int32Array(h);
  for (let y = 0; y < h; y++) rows[y] = pixelToCell(yAxis, y + 0.5, h);
  for (let y = 0; y < h; y++) {
    const r = rows[y] as number;
    for (let x = 0; x < w; x++) {
      const c = cols[x] as number;
      const o = 4 * (y * w + x);
      if (c < 0 || r < 0) continue; // outside: stays transparent
      const idx = indices[c * nLayers + r] as number;
      if (idx === NO_DATA) {
        out[o] = noData[0];
        out[o + 1] = noData[1];
        out[o + 2] = noData[2];
      } else {
        out[o] = lutRgba[4 * idx] as number;
        out[o + 1] = lutRgba[4 * idx + 1] as number;
        out[o + 2] = lutRgba[4 * idx + 2] as number;
      }
      out[o + 3] = 255;
    }
  }
}

export function SectionView({ section, height = 320, mapStride = 1 }: SectionViewProps) {
  const selection = useSelection();
  const theme = useThemeVersion();
  const summaryId = useId();
  const hintId = useId();
  const stageRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0, dpr: 1 });

  const xAxis = useMemo(() => axisFromCentres(section.distance, false), [section]);
  const hasDepth = section.meta.z !== null;
  const yAxis = useMemo(
    () =>
      section.meta.z !== null
        ? axisFromCentres(section.meta.z, true, 0)
        : axisFromCentres(Array.from({ length: section.nLayers }, (_, i) => i), true),
    [section],
  );
  const yIsDepth = hasDepth && !yAxis.uniform;
  const indices = useMemo(() => sectionIndices(section), [section]);
  const lut = useMemo(() => lutToRgba(section.meta.lut, section.meta.kind === "categorical"), [section]);
  const column = useMemo(() => sectionColumnOf(section, selection.focus), [section, selection.focus]);

  const marks = useMemo(
    () => (selection.region === undefined ? null : soundingsInRegion(section.soundingIndex, selection.region.mask, mapStride)),
    [section, selection.region, mapStride],
  );

  const plotW = Math.max(0, size.w - SECTION_MARGIN.left - SECTION_MARGIN.right);
  const plotH = Math.max(0, size.h - SECTION_MARGIN.top - SECTION_MARGIN.bottom);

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
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (canvas === null || canvas === undefined || ctx === null || ctx === undefined) return;
    const { dpr } = size;
    canvas.width = Math.max(1, Math.round(size.w * dpr));
    canvas.height = Math.max(1, Math.round(size.h * dpr));
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    if (plotW < 2 || plotH < 2) return;
    const tokens = readTokens();

    const wd = Math.round(plotW * dpr);
    const hd = Math.round(plotH * dpr);
    const image = ctx.createImageData(wd, hd);
    rasterSection(indices, section.nLayers, xAxis, yAxis, lut, noDataRgb(tokens), wd, hd, image.data);
    ctx.putImageData(image, Math.round(SECTION_MARGIN.left * dpr), Math.round(SECTION_MARGIN.top * dpr));

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const { left, top } = SECTION_MARGIN;
    ctx.font = `${tokens.fontSizePx}px ${tokens.font}`;
    ctx.fillStyle = tokens.textMuted;
    ctx.strokeStyle = tokens.border;
    ctx.lineWidth = 1;
    ctx.strokeRect(left - 0.5, top - 0.5, plotW + 1, plotH + 1);

    // x axis: distance along the line (m), or the position when the distances are unusable.
    const x0 = axisMin(xAxis);
    const x1 = axisMax(xAxis);
    ctx.textBaseline = "top";
    ctx.textAlign = "center";
    for (const v of niceTicks(x0, x1, Math.max(2, Math.floor(plotW / 90)))) {
      const px = left + ((v - x0) / (x1 - x0)) * plotW;
      ctx.beginPath();
      ctx.moveTo(px, top + plotH);
      ctx.lineTo(px, top + plotH + 4);
      ctx.stroke();
      ctx.fillText(formatTick(v), px, top + plotH + 6);
    }
    ctx.fillStyle = tokens.text;
    ctx.fillText(xAxis.uniform ? "sounding along the line" : "distance along the line (m)", left + plotW / 2, top + plotH + 6 + tokens.fontSizePx + 4);

    // y axis: depth (m, increasing downwards) or layer index.
    const y0 = axisMin(yAxis);
    const y1 = axisMax(yAxis);
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    ctx.fillStyle = tokens.textMuted;
    for (const v of niceTicks(y0, y1, Math.max(2, Math.floor(plotH / 40)))) {
      const py = top + ((v - y0) / (y1 - y0)) * plotH;
      ctx.beginPath();
      ctx.moveTo(left - 4, py);
      ctx.lineTo(left, py);
      ctx.stroke();
      ctx.fillText(formatTick(yIsDepth ? v : Math.round(v)), left - 6, py);
    }
    ctx.save();
    ctx.translate(tokens.fontSizePx, top + plotH / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    ctx.fillStyle = tokens.text;
    ctx.fillText(yIsDepth ? "depth (m)" : "layer", 0, 0);
    ctx.restore();

    // the soundings of this line that are in the region: ticks hanging from the top edge
    if (marks !== null) {
      for (let j = 0; j < section.n; j++) {
        if (marks.inRegion[j] !== 1) continue;
        const px = left + cellToPixel(xAxis, j, plotW);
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

    // focus marker: two-tone vertical line so it shows on any colour.
    if (column >= 0) {
      const px = left + cellToPixel(xAxis, column, plotW);
      for (const [style, width] of [
        [tokens.surfaceRaised, 4],
        [tokens.text, 2],
      ] as const) {
        ctx.strokeStyle = style;
        ctx.lineWidth = width;
        ctx.beginPath();
        ctx.moveTo(px, top);
        ctx.lineTo(px, top + plotH);
        ctx.stroke();
      }
    }
  }, [size, plotW, plotH, section, indices, lut, xAxis, yAxis, yIsDepth, column, marks, theme]);

  const focusTo = (col: number): void => {
    const c = Math.min(Math.max(col, 0), section.n - 1);
    setFocus(section.soundingIndex[c] as number, section.meta.line);
  };

  const onClick = (e: MouseEvent<HTMLDivElement>): void => {
    const stage = stageRef.current;
    if (stage === null || plotW <= 0) return;
    const r = stage.getBoundingClientRect();
    const px = e.clientX - r.left - SECTION_MARGIN.left;
    const py = e.clientY - r.top - SECTION_MARGIN.top;
    if (py < 0 || py > plotH) return;
    const col = pixelToCell(xAxis, px, plotW);
    if (col >= 0) focusTo(col);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>): void => {
    const step = e.shiftKey ? 10 : 1;
    let target: number | null = null;
    switch (e.key) {
      case "ArrowLeft":
        target = column < 0 ? section.n - 1 : column - step;
        break;
      case "ArrowRight":
        target = column < 0 ? 0 : column + step;
        break;
      case "PageUp":
        target = column < 0 ? section.n - 1 : column - 10;
        break;
      case "PageDown":
        target = column < 0 ? 0 : column + 10;
        break;
      case "Home":
        target = 0;
        break;
      case "End":
        target = section.n - 1;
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

  const line = section.meta.line;
  const summary =
    `Section of line ${line}: ${section.n} soundings, ${section.meta.label}. ` +
    (column >= 0
      ? `Focus: sounding #${section.soundingIndex[column]}, position ${column + 1} of ${section.n}` +
        (xAxis.uniform ? "." : `, ${formatTick(section.distance[column] as number)} m along the line.`)
      : selection.focus === null
        ? "No sounding is focused."
        : `The focused sounding #${selection.focus} is not on this line.`) +
    (marks === null
      ? ""
      : ` ${marks.inside} of ${section.n} soundings of this line are in the region (marked at the top edge)` +
        (marks.tested < section.n ? `; ${marks.tested} of them are on the map and could be tested` : "") +
        ".");

  return (
    <div className="viz-view">
      <div
        className="viz-wrapper"
        role="application"
        tabIndex={0}
        aria-label={`Section of line ${line}`}
        aria-describedby={`${summaryId} ${hintId}`}
        onKeyDown={onKeyDown}
      >
        <div ref={stageRef} className="viz-stage viz-section-stage" style={{ height }} onClick={onClick}>
          <canvas ref={canvasRef} className="viz-canvas" aria-hidden="true" />
        </div>
      </div>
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
