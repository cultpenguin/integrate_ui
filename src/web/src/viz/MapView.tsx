// The map: one dot per sounding, coloured from the backend's LUT, pan/zoom, click or Enter to select.
// Draws arrays it is given (no API calls). Selection is the shared store: this view reads it and only
// writes through `setFocus` / `clear`. Points go to the GPU origin-subtracted (x, y are absolute UTM
// float32 in the body; the data minimum is subtracted in float64 before the float32 upload).
import { useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import type { MapArray } from "./arrays";
import { buildGridIndex, nearestPoint, type GridIndex } from "./gridIndex";
import { colourPoints, describeValue, lutToRgba } from "./lut";
import { clear, setFocus, useSelection } from "./selection";
import { formatTick } from "./ticks";
import { readTokens, useThemeVersion } from "./tokens";
import { createPointsRenderer, POINT_CSS_PX, type PointsRenderer, type RendererHooks } from "./webglPoints";
import {
  boundsOf,
  fitView,
  panBy,
  scaleBarMetres,
  toScreen,
  toWorld,
  zoomAt,
  type Bounds,
  type View,
} from "./viewMath";
import "./viz.css";

export const PICK_RADIUS_PX = 12;
const DRAG_THRESHOLD_PX = 4;
const KEY_ZOOM = 1.5;
const KEY_PAN = 0.15;

export interface MapViewProps {
  map: MapArray;
  /** CSS height of the stage in pixels (the width follows the container). Default 420. */
  height?: number;
  /** Test seam: replaces the WebGL2 / Canvas2D choice. */
  createRenderer?: (host: HTMLElement, hooks: RendererHooks) => PointsRenderer | null;
}

/** The point of `map` that stands for file sounding `focus` (exact, or the nearest kept one when decimated), or -1. */
export function pointOfSounding(map: MapArray, focus: number | null): number {
  if (focus === null || focus < 0) return -1;
  const p = Math.round(focus / map.meta.stride);
  return p < map.n ? p : -1;
}

interface Prepared {
  origin: [number, number];
  /** Origin-subtracted coordinates (NaN kept), used for picking and overlays. */
  wx: Float32Array;
  wy: Float32Array;
  /** Interleaved for the renderer; non-finite coordinates are moved far outside the view. */
  pos: Float32Array;
  bounds: Bounds | null;
  grid: GridIndex;
}

const FAR_AWAY = 1e20;

export function prepareMap(map: MapArray): Prepared {
  const b = boundsOf(map.x, map.y);
  const ox = b === null ? 0 : b.minX;
  const oy = b === null ? 0 : b.minY;
  const wx = new Float32Array(map.n);
  const wy = new Float32Array(map.n);
  const pos = new Float32Array(2 * map.n);
  for (let i = 0; i < map.n; i++) {
    const x = (map.x[i] as number) - ox;
    const y = (map.y[i] as number) - oy;
    wx[i] = x;
    wy[i] = y;
    const ok = Number.isFinite(x) && Number.isFinite(y);
    pos[2 * i] = ok ? x : FAR_AWAY;
    pos[2 * i + 1] = ok ? y : FAR_AWAY;
  }
  return {
    origin: [ox, oy],
    wx,
    wy,
    pos,
    bounds: b === null ? null : { minX: 0, maxX: b.maxX - ox, minY: 0, maxY: b.maxY - oy },
    grid: buildGridIndex(wx, wy),
  };
}

export function MapView({ map, height = 420, createRenderer = createPointsRenderer }: MapViewProps) {
  const selection = useSelection();
  const theme = useThemeVersion();
  const summaryId = useId();
  const hintId = useId();
  const wrapperRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const overlayRef = useRef<HTMLCanvasElement>(null);
  const rendererRef = useRef<PointsRenderer | null>(null);
  const viewRef = useRef<View>({ cx: 0, cy: 0, scale: 1 });
  const fitScaleRef = useRef(1);
  const sizeRef = useRef({ w: 0, h: 0, dpr: 1 });
  const rafRef = useRef<number | null>(null);
  const drawRef = useRef<() => void>(() => undefined);
  const [notice, setNotice] = useState<string | null>(null);

  const prepared = useMemo(() => prepareMap(map), [map]);
  const scale = useMemo(() => {
    const categorical = map.meta.kind === "categorical";
    return { clim: map.meta.clim, log: map.meta.log, rgba: lutToRgba(map.meta.lut, categorical), categorical };
  }, [map]);
  const rgba = useMemo(() => new Uint8Array(4 * map.n), [map]);

  // What the draw and the handlers read; refreshed first (effects run in declaration order).
  const preparedRef = useRef(prepared);
  const mapRef = useRef(map);
  const selRef = useRef(selection);
  const rgbaRef = useRef(rgba);
  const pickCentreRef = useRef<() => void>(() => undefined);
  useEffect(() => {
    preparedRef.current = prepared;
    mapRef.current = map;
    rgbaRef.current = rgba;
    selRef.current = selection;
  });

  const schedule = useCallback(() => {
    if (rafRef.current !== null) return;
    const run = (): void => {
      rafRef.current = null;
      drawRef.current();
    };
    rafRef.current =
      typeof globalThis.requestAnimationFrame === "function"
        ? globalThis.requestAnimationFrame(run)
        : (globalThis.setTimeout(run, 16) as unknown as number);
  }, []);

  const fit = useCallback(() => {
    const { w, h } = sizeRef.current;
    const b = preparedRef.current.bounds;
    if (b === null || w <= 0 || h <= 0) return;
    const v = fitView(b, w, h);
    viewRef.current = v;
    fitScaleRef.current = v.scale;
  }, []);

  // Draw: renderer first, then the Canvas2D overlay (selected line, focus marker, scale bar).
  useEffect(() => {
    drawRef.current = () => {
      const renderer = rendererRef.current;
      const { w, h, dpr } = sizeRef.current;
      if (renderer === null || w <= 0 || h <= 0) return;
      const view = viewRef.current;
      renderer.draw(view);
      const canvas = overlayRef.current;
      const ctx = canvas?.getContext("2d");
      if (canvas === null || canvas === undefined || ctx === null || ctx === undefined) return;
      const tokens = readTokens();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.lineJoin = "round";
      ctx.lineCap = "round";
      const sel = selRef.current;
      const { wx, wy } = preparedRef.current;
      const m = mapRef.current;
      const twoTone = (draw: () => void, width: number): void => {
        ctx.strokeStyle = tokens.surfaceRaised;
        ctx.lineWidth = width + 2;
        draw();
        ctx.strokeStyle = tokens.text;
        ctx.lineWidth = width;
        draw();
      };
      if (sel.line !== null) {
        const path = (): void => {
          ctx.beginPath();
          let pen = false;
          for (let i = 0; i < m.n; i++) {
            if (m.line[i] !== sel.line) continue;
            const [px, py] = toScreen(view, wx[i] as number, wy[i] as number, w, h);
            if (!Number.isFinite(px) || !Number.isFinite(py)) continue;
            if (pen) ctx.lineTo(px, py);
            else ctx.moveTo(px, py);
            pen = true;
          }
          ctx.stroke();
        };
        twoTone(path, 1);
      }
      const fp = pointOfSounding(m, sel.focus);
      if (fp >= 0 && Number.isFinite(wx[fp])) {
        const [px, py] = toScreen(view, wx[fp] as number, wy[fp] as number, w, h);
        twoTone(() => {
          ctx.beginPath();
          ctx.arc(px, py, POINT_CSS_PX * 2, 0, 2 * Math.PI);
          ctx.stroke();
        }, 2);
      }
      const metres = scaleBarMetres(view.scale, Math.min(120, w / 3));
      if (metres > 0) {
        const len = metres * view.scale;
        const x0 = 12;
        const y0 = h - 14;
        twoTone(() => {
          ctx.beginPath();
          ctx.moveTo(x0, y0);
          ctx.lineTo(x0 + len, y0);
          ctx.stroke();
        }, 2);
        ctx.font = `${tokens.fontSizePx}px ${tokens.font}`;
        ctx.textBaseline = "bottom";
        ctx.lineWidth = 3;
        ctx.strokeStyle = tokens.surfaceRaised;
        ctx.fillStyle = tokens.text;
        const label = metres >= 1000 ? `${formatTick(metres / 1000)} km` : `${formatTick(metres)} m`;
        ctx.strokeText(label, x0, y0 - 4);
        ctx.fillText(label, x0, y0 - 4);
      }
    };
  }, []);

  // Renderer, size, pointer and wheel handling. Everything added here is removed in the cleanup.
  useEffect(() => {
    const stage = stageRef.current;
    const wrapper = wrapperRef.current;
    if (stage === null || wrapper === null) return;
    const renderer = createRenderer(stage, { onRestore: schedule });
    rendererRef.current = renderer;
    if (renderer === null) setNotice("The map cannot be drawn: this browser offers neither WebGL2 nor a 2D canvas.");
    else if (renderer.kind === "webgl2") setNotice(null);
    else {
      setNotice("WebGL2 is not available: the map is drawn with a 2D canvas and shows only a subset of the points while zoomed out.");
    }
    renderer?.setData(preparedRef.current.pos, rgbaRef.current);

    const measure = (): void => {
      const r = stage.getBoundingClientRect();
      const dpr = globalThis.devicePixelRatio || 1;
      const first = sizeRef.current.w <= 0;
      sizeRef.current = { w: r.width, h: r.height, dpr };
      renderer?.resize(r.width, r.height, dpr);
      const overlay = overlayRef.current;
      if (overlay !== null) {
        overlay.width = Math.max(1, Math.round(r.width * dpr));
        overlay.height = Math.max(1, Math.round(r.height * dpr));
      }
      if (first) fit();
      schedule();
    };
    measure();
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(measure) : null;
    observer?.observe(stage);
    globalThis.addEventListener("resize", measure);

    const local = (e: { clientX: number; clientY: number }): [number, number] => {
      const r = stage.getBoundingClientRect();
      return [e.clientX - r.left, e.clientY - r.top];
    };
    const pointers = new Map<number, [number, number]>();
    let gesture = { moved: 0, multi: false };
    const pickAt = (px: number, py: number, maxDist: number): void => {
      const { w, h } = sizeRef.current;
      const p = preparedRef.current;
      const [wx, wy] = toWorld(viewRef.current, px, py, w, h);
      const i = nearestPoint(p.grid, p.wx, p.wy, wx, wy, maxDist);
      if (i < 0) return;
      const line = mapRef.current.line[i] as number;
      setFocus(i * mapRef.current.meta.stride, Number.isFinite(line) ? line : null);
    };
    const onDown = (e: PointerEvent): void => {
      if (e.pointerType === "mouse" && e.button !== 0) return;
      pointers.set(e.pointerId, local(e));
      if (pointers.size === 1) gesture = { moved: 0, multi: false };
      else gesture.multi = true;
      stage.setPointerCapture?.(e.pointerId);
      wrapper.focus({ preventScroll: true });
    };
    const onMove = (e: PointerEvent): void => {
      const prev = pointers.get(e.pointerId);
      if (prev === undefined) return;
      const cur = local(e);
      const { w, h } = sizeRef.current;
      if (pointers.size === 1) {
        const dx = cur[0] - prev[0];
        const dy = cur[1] - prev[1];
        gesture.moved += Math.abs(dx) + Math.abs(dy);
        if (gesture.moved > DRAG_THRESHOLD_PX) {
          viewRef.current = panBy(viewRef.current, dx, dy);
          schedule();
        }
      } else if (pointers.size === 2) {
        const other = [...pointers.entries()].find(([id]) => id !== e.pointerId)?.[1];
        if (other !== undefined) {
          const before = Math.hypot(prev[0] - other[0], prev[1] - other[1]);
          const after = Math.hypot(cur[0] - other[0], cur[1] - other[1]);
          if (before > 0 && after > 0) {
            viewRef.current = zoomAt(viewRef.current, after / before, (cur[0] + other[0]) / 2, (cur[1] + other[1]) / 2, w, h, fitScaleRef.current);
            schedule();
          }
        }
        gesture.moved = Infinity;
      }
      pointers.set(e.pointerId, cur);
    };
    const onUp = (e: PointerEvent): void => {
      const pos = pointers.get(e.pointerId);
      pointers.delete(e.pointerId);
      stage.releasePointerCapture?.(e.pointerId);
      if (pos !== undefined && !gesture.multi && gesture.moved <= DRAG_THRESHOLD_PX && pointers.size === 0) {
        pickAt(pos[0], pos[1], PICK_RADIUS_PX / viewRef.current.scale);
      }
    };
    const onCancel = (e: PointerEvent): void => {
      pointers.delete(e.pointerId);
    };
    const onWheel = (e: WheelEvent): void => {
      e.preventDefault();
      const [px, py] = local(e);
      const { w, h } = sizeRef.current;
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1;
      viewRef.current = zoomAt(viewRef.current, Math.exp(-e.deltaY * unit * 0.0015), px, py, w, h, fitScaleRef.current);
      schedule();
    };
    stage.addEventListener("pointerdown", onDown);
    stage.addEventListener("pointermove", onMove);
    stage.addEventListener("pointerup", onUp);
    stage.addEventListener("pointercancel", onCancel);
    stage.addEventListener("wheel", onWheel, { passive: false });
    pickCentreRef.current = () => {
      const { w, h } = sizeRef.current;
      pickAt(w / 2, h / 2, Infinity);
    };

    return () => {
      stage.removeEventListener("pointerdown", onDown);
      stage.removeEventListener("pointermove", onMove);
      stage.removeEventListener("pointerup", onUp);
      stage.removeEventListener("pointercancel", onCancel);
      stage.removeEventListener("wheel", onWheel);
      pickCentreRef.current = () => undefined;
      globalThis.removeEventListener("resize", measure);
      observer?.disconnect();
      if (rafRef.current !== null) {
        if (typeof globalThis.cancelAnimationFrame === "function") globalThis.cancelAnimationFrame(rafRef.current);
        else globalThis.clearTimeout(rafRef.current);
        rafRef.current = null;
      }
      renderer?.destroy();
      rendererRef.current = null;
    };
  }, [createRenderer, schedule, fit]);

  // New data: upload positions, refit.
  useEffect(() => {
    rendererRef.current?.setData(prepared.pos, rgba);
    fit();
    schedule();
  }, [prepared, rgba, fit, schedule]);

  // Colours follow the data, the selected line and the theme.
  useEffect(() => {
    const dim = selection.line !== null && map.line.includes(selection.line) ? selection.line : null;
    colourPoints(map.value, map.line, scale, readTokens(), dim, rgba);
    rendererRef.current?.setColours(rgba);
    schedule();
  }, [map, scale, rgba, selection.line, theme, schedule]);

  // The focus marker and the line highlight are overlay-only: redraw without recolouring.
  useEffect(() => {
    schedule();
  }, [selection.focus, selection.line, schedule]);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>): void => {
    const { w, h } = sizeRef.current;
    const view = viewRef.current;
    let handled = true;
    switch (e.key) {
      case "+":
      case "=":
        viewRef.current = zoomAt(view, KEY_ZOOM, w / 2, h / 2, w, h, fitScaleRef.current);
        break;
      case "-":
      case "_":
        viewRef.current = zoomAt(view, 1 / KEY_ZOOM, w / 2, h / 2, w, h, fitScaleRef.current);
        break;
      case "ArrowLeft":
        viewRef.current = panBy(view, w * KEY_PAN, 0);
        break;
      case "ArrowRight":
        viewRef.current = panBy(view, -w * KEY_PAN, 0);
        break;
      case "ArrowUp":
        viewRef.current = panBy(view, 0, h * KEY_PAN);
        break;
      case "ArrowDown":
        viewRef.current = panBy(view, 0, -h * KEY_PAN);
        break;
      case "0":
        fit();
        break;
      case "f":
      case "F": {
        const fp = pointOfSounding(map, selection.focus);
        if (fp >= 0 && Number.isFinite(prepared.wx[fp])) {
          viewRef.current = { ...view, cx: prepared.wx[fp] as number, cy: prepared.wy[fp] as number };
        }
        break;
      }
      case "Enter":
        pickCentreRef.current();
        break;
      case "Escape":
        clear();
        break;
      default:
        handled = false;
    }
    if (handled) {
      e.preventDefault();
      schedule();
    }
  };

  const fp = pointOfSounding(map, selection.focus);
  const focusValue = fp >= 0 ? (map.value[fp] as number) : Number.NaN;
  const summary =
    `Map of ${map.meta.nTotal} soundings coloured by ${map.meta.label}` +
    (map.meta.stride > 1 ? ` (every ${map.meta.stride}th sounding is shown)` : "") +
    (selection.focus === null
      ? "; no sounding is focused."
      : `; focus sounding #${selection.focus}` +
        (selection.line === null ? "" : ` on line ${selection.line}`) +
        (fp >= 0 && !Number.isNaN(focusValue) ? `, value ${describeValue(map.meta, focusValue, formatTick)}` : fp >= 0 ? ", no data" : "") +
        ".");

  return (
    <div className="viz-view">
      {notice !== null && (
        <p className="viz-notice" role="status">
          {notice}
        </p>
      )}
      <div
        ref={wrapperRef}
        className="viz-wrapper"
        role="application"
        tabIndex={0}
        aria-label="Map of soundings"
        aria-describedby={`${summaryId} ${hintId}`}
        onKeyDown={onKeyDown}
      >
        <div ref={stageRef} className="viz-stage viz-map-stage" style={{ height }}>
          <canvas ref={overlayRef} className="viz-canvas viz-overlay" aria-hidden="true" />
        </div>
      </div>
      <p id={summaryId} className="viz-summary">
        {summary}
      </p>
      <p id={hintId} className="viz-hint">
        Drag to pan, wheel or pinch to zoom, click a dot to select it. Keys: + and - zoom, arrows pan, 0 fits all, F centres on the focus,
        Enter selects the sounding at the centre, Escape clears the selection.
      </p>
    </div>
  );
}
