// The map: one dot per sounding, coloured from the backend's LUT, pan/zoom, click or Enter to select.
// Draws arrays it is given (no API calls). Selection is the shared store: this view reads it and only
// writes through `setFocus` / `clear`. Points go to the GPU origin-subtracted (x, y are absolute UTM
// float32 in the body; the data minimum is subtracted in float64 before the float32 upload).
import { useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import type { MapArray } from "./arrays";
import { buildGridIndex, nearestPoint, type GridIndex } from "./gridIndex";
import { colourPoints, DIM_ALPHA, REGION_DIM_ALPHA, describeValue, lutToRgba } from "./lut";
import {
  clear,
  clearProfile,
  clearRegion,
  DEFAULT_PROFILE_BUFFER,
  normaliseProfile,
  polylineLength,
  PROFILE_MAX_VERTICES,
  regionSourceLabel,
  setFocus,
  setProfile,
  setRegion,
  useSelection,
  type Region,
} from "./selection";
import { lineSegments, placeLabel, type LineSegments } from "./lineSegments";
import { useMapToolState, type MapToolControl } from "./mapTool";
import { combineMasks, polygonMask, rectMask, type CombineMode } from "./regionSelect";
import { formatCount, formatTick } from "./ticks";
import { noDataRgb, readTokens, useThemeVersion, type VizTokens } from "./tokens";
import { maskedPoints, notInvertedPointMask, notInvertedTooltip, NOT_INVERTED_READOUT, type NotInverted } from "./notInverted";
import { drawNotInvertedRings, hideMasked } from "./notInvertedDraw";
import { createPointsRenderer, POINT_CSS_PX, type PointOutline, type PointsRenderer, type RendererHooks } from "./webglPoints";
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

export type MapTool = "pan" | "lasso" | "box" | "profile";
/** Every tool, in toolbar order (the default of `tools`). */
export const MAP_TOOLS: readonly MapTool[] = Object.freeze(["pan", "lasso", "box", "profile"]);
/** The key of each tool (either case). */
const TOOL_KEYS: Readonly<Record<string, MapTool>> = { p: "pan", l: "lasso", b: "box", d: "profile" };

/** The keyboard hint for the tools a view offers (all tools: the full text). */
function toolKeysHint(tools: readonly MapTool[]): string {
  const has = (t: MapTool): boolean => tools.includes(t);
  const names = [has("pan") ? "P pan" : null, has("lasso") ? "L lasso (drag a free shape)" : null, has("box") ? "B box (drag a rectangle)" : null].filter((s) => s !== null);
  let text = names.length > 0 ? `Tools: ${names.join(", ")}` : "";
  if (has("lasso") || has("box")) {
    const which = has("lasso") && has("box") ? "the lasso or box" : has("lasso") ? "the lasso" : "the box";
    text += `${text === "" ? "A" : "; a"} drag in ${which} replaces the region, Shift adds to it, Alt removes from it, double-click or Delete clears it.`;
  } else if (text !== "") text += ".";
  if (has("profile")) {
    text += `${text === "" ? "" : " "}D draw a profile (Space adds a point at the centre, Enter finishes, Backspace removes the last point, Escape cancels).`;
  }
  return text === "" ? "" : `${text} `;
}

/**
 * What each tool is for: the line under the toolbar and the button's title (docs/design/explore-profile.md §2; the lasso
 * and box lines of Explore, docs/design/explore-region.md §2). Another view passes its own lines as `toolPurpose`.
 */
export const MAP_TOOL_PURPOSE: Readonly<Record<MapTool, string>> = {
  pan: "Pan: drag to move, wheel to zoom. Click a dot to focus it; the section shows its flight line unless a profile is drawn.",
  lasso:
    'Lasso: drag a free shape to select soundings. Their posterior with depth is summarised in the Region panel below, ticked on the section and offered in Ask under Next steps as "My lasso or box".',
  box: 'Box: drag a rectangle to select soundings. Their posterior with depth is summarised in the Region panel below, ticked on the section and offered in Ask under Next steps as "My lasso or box".',
  profile:
    "Profile: click to add points, double-click or Enter to finish, Backspace removes the last point, Escape cancels. The section shows every sounding within the buffer of the line.",
};
/** The tools of the data browser: no Profile tool yet (docs/design/data-browser.md, slice 3). Pass as `tools`. */
export const DATA_BROWSER_TOOLS: readonly MapTool[] = Object.freeze(["pan", "lasso", "box"]);
/** Added to the purpose line when Enter or a double-click finds fewer than two points. */
export const PROFILE_TOO_FEW = "Add at least two points.";
/** Fill opacity of the profile corridor. */
const CORRIDOR_ALPHA = 0.12;
const VERTEX_PX = 6;
/** Minimum screen distance between two vertices of a freehand lasso (CSS px). */
export const LASSO_MIN_DIST_PX = 3;

/**
 * A lasso or box drawn on this map was committed (docs/design/data-browser.md, "Finding the region data"): the combine
 * mode of the gesture (no modifier "replace", Shift "add", Alt "subtract"), the tool, and the resulting region count
 * (0: no region left). Not sent for Escape, Delete, double-click, the Clear button or a region set by another view.
 */
export interface RegionDrawnEvent {
  readonly mode: CombineMode;
  readonly tool: "lasso" | "box";
  readonly count: number;
}

export interface MapViewProps {
  map: MapArray;
  /**
   * The tool that is active at the start (default "pan"). The buttons and the keys P, L and B change it. Ignored with
   * `toolControl` (the control's tool applies).
   */
  initialTool?: MapTool;
  /**
   * The active tool held outside the map (`useMapToolControl`), so another component can switch it and move keyboard
   * focus to the map (the Region panel's "Draw with Lasso (L)"). The toolbar and the keys write to it; a tool this view
   * does not offer shows as the first offered one. Absent: the map keeps its tool itself.
   */
  toolControl?: MapToolControl | null;
  /**
   * Outline of a region in DATA coordinates (absolute UTM metres, the map's own coordinates): rings of `[x, y]`, exterior
   * first then holes. Drawn on the overlay with a two-tone stroke (halo and line), correct under pan, zoom and dpr.
   */
  outline?: { rings: number[][][] } | null;
  /** A position in data coordinates (a seed) drawn as a cross. */
  marker?: { x: number; y: number } | null;
  /** Called when the region of the shared selection changes (null: no valid region for this map). */
  onRegionChange?: (region: Region | null) => void;
  /**
   * Called after a lasso or box drawn on this map is committed: the combine mode and the resulting region count (0:
   * cleared). Only for draw gestures; `onRegionChange` reports every change.
   */
  onRegionDrawn?: (e: RegionDrawnEvent) => void;
  /** CSS height of the stage in pixels (the width follows the container). Default 420. */
  height?: number;
  /**
   * "pan" (default): the arrow keys pan the map. "none": the arrow keys (and Page Up/Down, Home, End) are left to the
   * page, which steps the focus through the soundings (the data browser); Ctrl + arrow still pans.
   */
  arrowKeys?: "pan" | "none";
  /** Keep the focus sounding in view: when it moves near the edge or out of the map, the map is centred on it. */
  followFocus?: boolean;
  /**
   * The soundings of the drawn profile (the profile route's `x`, `y`: absolute UTM metres; a `ProfileArray` fits), outlined
   * on top of the points while `selection.profile` is set.
   */
  profilePoints?: {
    readonly n: number;
    readonly x: ArrayLike<number>;
    readonly y: ArrayLike<number>;
    /** Absolute UTM metres of the zero of `x, y` (the profile route's `origin`); absent: `x, y` are absolute. */
    readonly origin?: readonly [number, number];
  } | null;
  /**
   * Per-view purpose lines of the tools (the line under the toolbar and the buttons' titles); a tool left out keeps
   * `MAP_TOOL_PURPOSE`. The data browser passes its own lines.
   */
  toolPurpose?: Readonly<Partial<Record<MapTool, string>>>;
  /**
   * The tools this view offers (default: all of `MAP_TOOLS`). A tool left out has no button and its key does nothing;
   * an `initialTool` left out starts on the first tool given. The data browser passes `DATA_BROWSER_TOOLS`.
   */
  tools?: readonly MapTool[];
  /**
   * The soundings of the POST not inverted in this run (`notInvertedOf` of the summary; docs/design/inversion-rejection.md
   * §8): drawn as hollow rings beneath the other points whatever the colour source, explained on hover and in the
   * summary. They stay selectable (the mask is file data, not selection). Ignored when its sounding count is not the
   * map's. Absent or null: none.
   */
  notInverted?: NotInverted | null;
  /**
   * A thin neutral outline under every point (`--color-text-muted` at `POINT_OUTLINE_ALPHA`), so the end of a colour map
   * that matches the background (white P = 0 of `hot_r`, near-black P = 1) stays visible in the light and the dark theme
   * (docs/design/ask.md §4.3; `query_plot` draws grey dots under its points for the same reason). Not-inverted soundings
   * keep their ring and get no outline. Default false.
   */
  pointOutline?: boolean;
  /** The accessible name of the map (default `Map of soundings`); the answer map passes its headline and caption. */
  ariaLabel?: string;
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

/** Alpha (0..255) of the point outline of `pointOutline` at a fully bright point. */
export const POINT_OUTLINE_ALPHA = 170;

/** The outline colour of `pointOutline` from the tokens: `--color-text-muted` at `POINT_OUTLINE_ALPHA`. */
export function pointOutlineOf(tokens: VizTokens): PointOutline {
  const [r, g, b] = noDataRgb(tokens);
  return [r, g, b, POINT_OUTLINE_ALPHA];
}

/** Positions only (x, y, n): a map whose values change but whose points stay (a percentile switch) keeps them. */
export function prepareMap(map: Pick<MapArray, "n" | "x" | "y">): Prepared {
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

/** A lasso or box being dragged. World coordinates (origin-subtracted metres), so panning mid-gesture stays correct. */
interface RegionGesture {
  tool: "lasso" | "box";
  poly: Float64Array;
  n: number;
  /** Start and last screen position (CSS px). */
  sx: number;
  sy: number;
  lx: number;
  ly: number;
  /** Box corners (world). */
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  dragged: boolean;
  cancelled: boolean;
}

/** A profile being drawn: vertices in absolute UTM metres (map coordinates) and the pointer for the rubber band. */
interface ProfileDraft {
  vertices: [number, number][];
  pointer: [number, number] | null;
}

/**
 * The corridor of a polyline (screen points, CSS px) of half-width `r` px: the union of capsules around its segments, the
 * library's test (distance to the nearest segment, t clamped to [0, 1]). The fill is ONE stroke of the whole path with
 * round caps and joins (a single path never paints its overlaps twice); the dashed outline is every capsule's boundary
 * with the corridor's inside erased, drawn on `layer` (resized to `size`, the overlay's device pixels) and copied over.
 */
function drawCorridor(
  ctx: CanvasRenderingContext2D,
  layer: HTMLCanvasElement | null,
  pts: readonly (readonly [number, number])[],
  r: number,
  dpr: number,
  accent: string,
  size: { width: number; height: number },
): void {
  if (pts.length === 0 || !(r > 0) || !Number.isFinite(r)) return;
  const trace = (c: CanvasRenderingContext2D): void => {
    c.beginPath();
    pts.forEach(([x, y], i) => (i === 0 ? c.moveTo(x, y) : c.lineTo(x, y)));
    const [x0, y0] = pts[0] as readonly [number, number];
    if (pts.length === 1) c.lineTo(x0, y0); // one point: the round caps make a disc
  };
  ctx.save();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.globalAlpha = CORRIDOR_ALPHA;
  ctx.strokeStyle = accent;
  ctx.lineWidth = 2 * r;
  trace(ctx);
  ctx.stroke();
  ctx.restore();
  const lc = layer?.getContext("2d");
  if (layer === null || lc === null || lc === undefined || typeof ctx.drawImage !== "function") return;
  if (layer.width !== size.width || layer.height !== size.height) {
    layer.width = size.width;
    layer.height = size.height;
  }
  lc.save();
  lc.setTransform(1, 0, 0, 1, 0, 0);
  lc.clearRect(0, 0, layer.width, layer.height);
  lc.setTransform(dpr, 0, 0, dpr, 0, 0);
  lc.strokeStyle = accent;
  lc.lineWidth = 1;
  lc.setLineDash([4, 3]);
  lc.beginPath();
  for (let k = 0; k < Math.max(1, pts.length - 1); k++) {
    const [ax, ay] = pts[k] as readonly [number, number];
    const [bx, by] = (pts[k + 1] ?? pts[k]) as readonly [number, number];
    const th = Math.atan2(by - ay, bx - ax);
    // a capsule: one side, the cap around b (through the forward direction), the other side, the cap around a
    lc.moveTo(ax + r * Math.cos(th - Math.PI / 2), ay + r * Math.sin(th - Math.PI / 2));
    lc.lineTo(bx + r * Math.cos(th - Math.PI / 2), by + r * Math.sin(th - Math.PI / 2));
    lc.arc(bx, by, r, th - Math.PI / 2, th + Math.PI / 2, false);
    lc.lineTo(ax + r * Math.cos(th + Math.PI / 2), ay + r * Math.sin(th + Math.PI / 2));
    lc.arc(ax, ay, r, th + Math.PI / 2, th + (3 * Math.PI) / 2, false);
    lc.closePath();
  }
  lc.stroke();
  lc.setLineDash([]);
  if (r > 0.5) {
    lc.globalCompositeOperation = "destination-out"; // erase what lies inside the corridor: the union's boundary stays
    lc.lineCap = "round";
    lc.lineJoin = "round";
    lc.lineWidth = 2 * r - 1;
    trace(lc);
    lc.stroke();
  }
  lc.restore();
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.drawImage(layer, 0, 0);
  ctx.restore();
}

const FOCUS_RING_PX = 7;
/** `followFocus` recentres when the focus comes within this fraction of the view size from an edge. */
const FOLLOW_MARGIN = 0.1; // 14 px across, whatever the zoom

/** Text with a halo (surface colour) so it reads on any map colour; the box is kept inside the canvas. */
function drawLabel(
  ctx: CanvasRenderingContext2D,
  text: string,
  ax: number,
  ay: number,
  w: number,
  h: number,
  tokens: { font: string; fontSizePx: number; text: string; surfaceRaised: string },
  away: number,
  below = false,
): void {
  ctx.font = `${tokens.fontSizePx}px ${tokens.font}`;
  const tw = ctx.measureText?.(text)?.width ?? text.length * tokens.fontSizePx * 0.6;
  const { x, y } = placeLabel(ax, ay, tw, tokens.fontSizePx, w, h, away, away, 2, below);
  ctx.textAlign = "left";
  ctx.textBaseline = "top";
  ctx.lineWidth = 3;
  ctx.strokeStyle = tokens.surfaceRaised;
  ctx.strokeText(text, x, y);
  ctx.fillStyle = tokens.text;
  ctx.fillText(text, x, y);
}

export function MapView({
  map,
  initialTool = "pan",
  onRegionChange,
  onRegionDrawn,
  outline = null,
  marker = null,
  height = 420,
  arrowKeys = "pan",
  followFocus = false,
  profilePoints = null,
  toolPurpose,
  tools,
  toolControl = null,
  notInverted = null,
  pointOutline = false,
  ariaLabel,
  createRenderer = createPointsRenderer,
}: MapViewProps) {
  const purposeOf = (t: MapTool): string => toolPurpose?.[t] ?? MAP_TOOL_PURPOSE[t];
  const allowed: readonly MapTool[] = tools !== undefined && tools.length > 0 ? tools : MAP_TOOLS;
  const has = (t: MapTool): boolean => allowed.includes(t);
  const startTool: MapTool = has(initialTool) ? initialTool : (allowed[0] as MapTool);
  const selection = useSelection();
  const theme = useThemeVersion();
  const summaryId = useId();
  const hintId = useId();
  const wrapperRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const overlayRef = useRef<HTMLCanvasElement>(null);
  /** Below the points: the rings of the soundings not inverted in this run. */
  const underlayRef = useRef<HTMLCanvasElement>(null);
  const rendererRef = useRef<PointsRenderer | null>(null);
  const viewRef = useRef<View>({ cx: 0, cy: 0, scale: 1 });
  const fitScaleRef = useRef(1);
  const sizeRef = useRef({ w: 0, h: 0, dpr: 1 });
  const rafRef = useRef<number | null>(null);
  const drawRef = useRef<() => void>(() => undefined);
  const [notice, setNotice] = useState<string | null>(null);
  const [localTool, setLocalTool] = useState<MapTool>(startTool);
  const controlled = useMapToolState(toolControl);
  const wantedTool = toolControl !== null ? controlled.tool : localTool;
  const tool: MapTool = has(wantedTool) ? wantedTool : startTool;
  const toolRef = useRef<MapTool>(tool);
  const gestureRef = useRef<RegionGesture | null>(null);
  const scratchRef = useRef<Uint8Array | null>(null);
  const onRegionChangeRef = useRef(onRegionChange);
  const onRegionDrawnRef = useRef(onRegionDrawn);
  const lineRef = useRef<LineSegments | null>(null);
  const outlineRef = useRef(outline);
  const markerRef = useRef(marker);
  const profilePointsRef = useRef(profilePoints);
  const draftRef = useRef<ProfileDraft | null>(null);
  const corridorLayerRef = useRef<HTMLCanvasElement | null>(null);
  /** Vertices of the profile being drawn (re-renders the summary), and whether Enter found too few. */
  const [draftCount, setDraftCount] = useState(0);
  const [tooFew, setTooFew] = useState(false);

  // The positions (and the refit) follow the x and y arrays, not the map object: a map that shares them with the one
  // before (`AnswerMap` on a percentile switch) only recolours, keeping the view, the upload and the grid index.
  const { x: mapX, y: mapY } = map;
  const prepared = useMemo(() => prepareMap({ n: Math.min(mapX.length, mapY.length), x: mapX, y: mapY }), [mapX, mapY]);
  const scale = useMemo(() => {
    const categorical = map.meta.kind === "categorical";
    return { clim: map.meta.clim, log: map.meta.log, rgba: lutToRgba(map.meta.lut, categorical), categorical };
  }, [map]);
  const rgba = useMemo(() => new Uint8Array(4 * prepared.wx.length), [prepared]);
  const outlineColourRef = useRef<PointOutline | null>(null);
  // The not-inverted soundings of this map (point p is file sounding p * stride); null: none, or another file's.
  const skip = useMemo(() => {
    if (notInverted === null || notInverted.nTotal !== map.meta.nTotal) return null;
    const mask = notInvertedPointMask(notInverted, map.n, map.meta.stride);
    const points = maskedPoints(mask);
    return points.length === 0 ? null : { mask, points, info: notInverted };
  }, [notInverted, map]);
  const skipRef = useRef(skip);
  const [hover, setHover] = useState<{ p: number; px: number; py: number; w: number; h: number } | null>(null);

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
    skipRef.current = skip;
    toolRef.current = tool;
    onRegionChangeRef.current = onRegionChange;
    onRegionDrawnRef.current = onRegionDrawn;
    outlineRef.current = outline;
    markerRef.current = marker;
    profilePointsRef.current = profilePoints;
  });
  // A region is valid for this map when it has one byte per point (the same file keeps its point order).
  const regionMask = selection.region !== undefined && selection.region.mask.length === map.n ? selection.region.mask : null;
  const region = regionMask === null ? null : (selection.region ?? null);
  // Where the selected line runs (computed once per line and map; the overlay only reads it)
  const line = useMemo(
    () => (selection.line === null ? null : lineSegments(prepared.wx, prepared.wy, map.line, selection.line, map.meta.stride)),
    [prepared, map, selection.line],
  );
  useEffect(() => {
    lineRef.current = line;
  }, [line]);

  // The points are redrawn only when something but the overlay changed (view, colours, size, data): the rubber band of
  // a profile being drawn moves with every pointer move and needs the overlay alone.
  const pointsDirtyRef = useRef(true);
  /** One frame: `overlayOnly` leaves the points as drawn (any other request in the same frame redraws them). */
  const schedule = useCallback((overlayOnly = false) => {
    if (!overlayOnly) pointsDirtyRef.current = true;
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

  // ---- drawing a profile (the pointer handlers reach these through refs) ----
  const addVertexRef = useRef<(px: number, py: number) => void>(() => undefined);
  const finishRef = useRef<() => void>(() => undefined);

  /** Drop the profile being drawn (an earlier profile stays). */
  const cancelDraft = useCallback(() => {
    draftRef.current = null;
    setDraftCount(0);
    setTooFew(false);
  }, []);

  const selectTool = useCallback(
    (t: MapTool) => {
      if (t !== "profile") cancelDraft();
      setTooFew(false);
      toolRef.current = t;
      if (toolControl !== null) toolControl.setTool(t);
      else setLocalTool(t);
    },
    [cancelDraft, toolControl],
  );
  // A tool switched from outside (`toolControl`): leaving the profile tool drops the profile being drawn, as the buttons do.
  useEffect(() => {
    toolRef.current = tool;
    if (tool !== "profile" && draftRef.current !== null) {
      cancelDraft();
      schedule();
    }
  }, [tool, cancelDraft, schedule]);
  // `setTool(..., { focus: true })` on the control: keyboard focus to the map (not on mount).
  const focusSeenRef = useRef(controlled.focusRequest);
  useEffect(() => {
    if (toolControl === null || controlled.focusRequest === focusSeenRef.current) return;
    focusSeenRef.current = controlled.focusRequest;
    wrapperRef.current?.focus();
  }, [toolControl, controlled.focusRequest]);

  /** A vertex at screen point (px, py) (CSS px). Within the drag threshold of the last vertex nothing is added (a double-click). */
  const addVertex = useCallback(
    (px: number, py: number) => {
      const { w, h } = sizeRef.current;
      const v = viewRef.current;
      const [ox, oy] = preparedRef.current.origin;
      const draft: ProfileDraft = draftRef.current ?? { vertices: [], pointer: null };
      const last = draft.vertices.at(-1);
      if (last !== undefined) {
        const lx = w / 2 + (last[0] - ox - v.cx) * v.scale;
        const ly = h / 2 - (last[1] - oy - v.cy) * v.scale;
        if (Math.hypot(px - lx, py - ly) <= DRAG_THRESHOLD_PX) return;
      }
      if (draft.vertices.length >= PROFILE_MAX_VERTICES) return;
      const [wx, wy] = toWorld(v, px, py, w, h);
      draft.vertices.push([wx + ox, wy + oy]);
      draftRef.current = draft;
      setDraftCount(draft.vertices.length);
      setTooFew(false);
      schedule();
    },
    [schedule],
  );

  /** Enter or a double-click: publish the profile (two points at least) and return to Pan. */
  const finish = useCallback(() => {
    const draft = draftRef.current;
    const vertices = draft === null ? null : normaliseProfile(draft.vertices);
    if (vertices === null) {
      setTooFew(true);
      return;
    }
    setProfile(vertices, selRef.current.profile?.buffer ?? DEFAULT_PROFILE_BUFFER);
    selectTool("pan");
    schedule();
  }, [selectTool, schedule]);

  useEffect(() => {
    addVertexRef.current = addVertex;
    finishRef.current = finish;
  }, [addVertex, finish]);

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
      if (pointsDirtyRef.current) {
        renderer.draw(view);
        pointsDirtyRef.current = false;
        const under = underlayRef.current;
        const uc = under?.getContext("2d");
        if (under !== null && under !== undefined && uc !== null && uc !== undefined) {
          uc.setTransform(1, 0, 0, 1, 0, 0);
          uc.clearRect(0, 0, under.width, under.height);
          const sk = skipRef.current;
          if (sk !== null) {
            uc.setTransform(dpr, 0, 0, dpr, 0, 0);
            const reg = selRef.current.region;
            const regMask = reg !== undefined && reg.mask.length === mapRef.current.n ? reg.mask : null;
            const p = preparedRef.current;
            drawNotInvertedRings(uc, sk.points, p.wx, p.wy, view, w, h, readTokens().textMuted, regMask, REGION_DIM_ALPHA);
          }
        }
      }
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
      const [ox0, oy0] = preparedRef.current.origin;
      const toPx = (x: number, y: number): [number, number] => [w / 2 + (x - ox0 - view.cx) * view.scale, h / 2 - (y - oy0 - view.cy) * view.scale];
      if (corridorLayerRef.current === null) corridorLayerRef.current = globalThis.document.createElement("canvas");
      // a profile (set or being drawn): corridor, polyline, vertices and the "0 m" / length labels
      const drawProfile = (vertices: readonly (readonly [number, number])[], buffer: number, rubber: [number, number] | null): void => {
        const pts = vertices.map(([x, y]) => toPx(x, y));
        const all = rubber === null || pts.length === 0 ? pts : [...pts, toPx(rubber[0], rubber[1])];
        if (all.length === 0) return;
        drawCorridor(ctx, corridorLayerRef.current, all, buffer * view.scale, dpr, tokens.accent, canvas);
        ctx.strokeStyle = tokens.accent;
        ctx.lineWidth = 2;
        ctx.beginPath();
        pts.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
        ctx.stroke();
        if (all.length > pts.length) {
          // the rubber band from the last vertex to the pointer
          const [lx, ly] = pts[pts.length - 1] as [number, number];
          const [rx, ry] = all[all.length - 1] as [number, number];
          ctx.setLineDash([6, 4]);
          ctx.beginPath();
          ctx.moveTo(lx, ly);
          ctx.lineTo(rx, ry);
          ctx.stroke();
          ctx.setLineDash([]);
        }
        ctx.fillStyle = tokens.surfaceRaised;
        ctx.lineWidth = 1;
        for (const [x, y] of pts) {
          ctx.fillRect(x - VERTEX_PX / 2, y - VERTEX_PX / 2, VERTEX_PX, VERTEX_PX);
          ctx.strokeRect(x - VERTEX_PX / 2, y - VERTEX_PX / 2, VERTEX_PX, VERTEX_PX);
        }
        if (pts.length >= 2) {
          const halo = { ...tokens, surfaceRaised: tokens.surface };
          const [fx, fy] = pts[0] as [number, number];
          const [lx, ly] = pts[pts.length - 1] as [number, number];
          if (fx >= 0 && fx <= w && fy >= 0 && fy <= h) drawLabel(ctx, "0 m", fx, fy, w, h, halo, VERTEX_PX + 2, true);
          if (lx >= 0 && lx <= w && ly >= 0 && ly <= h) drawLabel(ctx, `${Math.round(polylineLength(vertices))} m`, lx, ly, w, h, halo, VERTEX_PX + 2, true);
        }
      };
      const prof = sel.profile;
      if (prof !== undefined) {
        drawProfile(prof.polyline, prof.buffer, null);
        // the soundings in the corridor (the route's), outlined on top of the points
        const pp = profilePointsRef.current;
        const [pox, poy] = pp?.origin ?? [0, 0];
        if (pp !== null && pp !== undefined && pp.n > 0) {
          const rr = POINT_CSS_PX / 2 + 1;
          ctx.strokeStyle = tokens.text;
          ctx.lineWidth = 1;
          ctx.beginPath();
          for (let i = 0; i < pp.n; i++) {
            // (origin - map origin) first: both are large, their difference is small and exact in float64
            const px = w / 2 + (pox - ox0 + (pp.x[i] as number) - view.cx) * view.scale;
            const py = h / 2 - (poy - oy0 + (pp.y[i] as number) - view.cy) * view.scale;
            if (!(px >= -rr && px <= w + rr && py >= -rr && py <= h + rr)) continue;
            ctx.moveTo(px + rr, py);
            ctx.arc(px, py, rr, 0, 2 * Math.PI);
          }
          ctx.stroke();
        }
      }
      const draft = draftRef.current;
      if (draft !== null) drawProfile(draft.vertices, prof?.buffer ?? DEFAULT_PROFILE_BUFFER, draft.pointer);
      if (toolRef.current === "profile") {
        // the crosshair where Space adds a vertex
        const arm = 8;
        twoTone(() => {
          ctx.beginPath();
          ctx.moveTo(w / 2 - arm, h / 2);
          ctx.lineTo(w / 2 + arm, h / 2);
          ctx.moveTo(w / 2, h / 2 - arm);
          ctx.lineTo(w / 2, h / 2 + arm);
          ctx.stroke();
        }, 1.5);
      }
      const ls = lineRef.current;
      // while a profile is set the section does not show the line: neither does the map
      if (prof === undefined && sel.line !== null && ls !== null && ls.count > 0) {
        // the selected line: polylines through its soundings in file order, broken where they were not flown contiguously
        const path = (): void => {
          ctx.beginPath();
          for (const run of ls.runs) {
            if (run.length === 1) {
              const [px, py] = toScreen(view, wx[run[0] as number] as number, wy[run[0] as number] as number, w, h);
              ctx.moveTo(px + POINT_CSS_PX * 1.5, py);
              ctx.arc(px, py, POINT_CSS_PX * 1.5, 0, 2 * Math.PI);
              continue;
            }
            for (let k = 0; k < run.length; k++) {
              const i = run[k] as number;
              const px = w / 2 + ((wx[i] as number) - view.cx) * view.scale;
              const py = h / 2 - ((wy[i] as number) - view.cy) * view.scale;
              if (k === 0) ctx.moveTo(px, py);
              else ctx.lineTo(px, py);
            }
          }
          ctx.stroke();
        };
        twoTone(path, 3);
        const first = (ls.runs[0] as Uint32Array)[0] as number;
        const [fx, fy] = toScreen(view, wx[first] as number, wy[first] as number, w, h);
        if (fx >= 0 && fx <= w && fy >= 0 && fy <= h) drawLabel(ctx, `line ${sel.line}`, fx, fy, w, h, tokens, 8, true); // below the anchor: it never covers the focus label
      }
      const fp = pointOfSounding(m, sel.focus);
      if (fp >= 0 && Number.isFinite(wx[fp])) {
        const [px, py] = toScreen(view, wx[fp] as number, wy[fp] as number, w, h);
        if (px >= 0 && px <= w && py >= 0 && py <= h) {
          // the focus: a ring of constant screen size with a crosshair, above the line (only while it is in view)
          const r = FOCUS_RING_PX;
          twoTone(() => {
            ctx.beginPath();
            ctx.arc(px, py, r, 0, 2 * Math.PI);
            for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
              ctx.moveTo(px + dx * (r + 2), py + dy * (r + 2));
              ctx.lineTo(px + dx * (r + 10), py + dy * (r + 10));
            }
            ctx.stroke();
          }, 2);
          const lid = m.line[fp] as number;
          drawLabel(ctx, `sounding #${sel.focus}${Number.isFinite(lid) ? `, line ${lid}` : sel.line !== null ? `, line ${sel.line}` : ""}`, px, py, w, h, tokens, r + 8);
        }
      }
      // region outline (data coordinates -> origin-subtracted -> screen, computed in place) and the seed cross
      const [ox, oy] = preparedRef.current.origin;
      const o = outlineRef.current;
      if (o !== null) {
        const k0 = view.scale;
        const trace = (): void => {
          ctx.beginPath();
          for (const ring of o.rings) {
            ring.forEach((pt, i) => {
              const px = w / 2 + ((pt[0] as number) - ox - view.cx) * k0;
              const py = h / 2 - ((pt[1] as number) - oy - view.cy) * k0;
              if (i === 0) ctx.moveTo(px, py);
              else ctx.lineTo(px, py);
            });
            ctx.closePath();
          }
        };
        twoTone(() => {
          trace();
          ctx.stroke();
        }, 2.5);
      }
      const mk = markerRef.current;
      if (mk !== null && Number.isFinite(mk.x) && Number.isFinite(mk.y)) {
        const px = w / 2 + (mk.x - ox - view.cx) * view.scale;
        const py = h / 2 - (mk.y - oy - view.cy) * view.scale;
        const arm = POINT_CSS_PX * 2;
        twoTone(() => {
          ctx.beginPath();
          ctx.moveTo(px - arm, py);
          ctx.lineTo(px + arm, py);
          ctx.moveTo(px, py - arm);
          ctx.lineTo(px, py + arm);
          ctx.stroke();
        }, 2);
      }
      const g = gestureRef.current;
      if (g !== null && g.dragged && !g.cancelled) {
        // rubber band: translucent fill and a dashed two-tone outline (computed in place: nothing allocated per frame)
        const k = view.scale;
        ctx.beginPath();
        if (g.tool === "lasso") {
          for (let i = 0; i < g.n; i++) {
            const px = w / 2 + ((g.poly[2 * i] as number) - view.cx) * k;
            const py = h / 2 - ((g.poly[2 * i + 1] as number) - view.cy) * k;
            if (i === 0) ctx.moveTo(px, py);
            else ctx.lineTo(px, py);
          }
          ctx.closePath();
        } else {
          const ax = w / 2 + (g.x0 - view.cx) * k;
          const ay = h / 2 - (g.y0 - view.cy) * k;
          ctx.rect(ax, ay, w / 2 + (g.x1 - view.cx) * k - ax, h / 2 - (g.y1 - view.cy) * k - ay);
        }
        ctx.fillStyle = tokens.accent;
        ctx.globalAlpha = 0.15;
        ctx.fill();
        ctx.globalAlpha = 1;
        ctx.setLineDash([6, 4]);
        ctx.strokeStyle = tokens.surfaceRaised;
        ctx.lineWidth = 3;
        ctx.stroke();
        ctx.strokeStyle = tokens.text;
        ctx.lineWidth = 1.5;
        ctx.stroke();
        ctx.setLineDash([]);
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
    const renderer = createRenderer(stage, { onRestore: () => schedule() });
    rendererRef.current = renderer;
    if (renderer === null) setNotice("The map cannot be drawn: this browser offers neither WebGL2 nor a 2D canvas.");
    else if (renderer.kind === "webgl2") setNotice(null);
    else {
      setNotice("WebGL2 is not available: the map is drawn with a 2D canvas and shows only a subset of the points while zoomed out.");
    }
    renderer?.setData(preparedRef.current.pos, rgbaRef.current);
    renderer?.setOutline?.(outlineColourRef.current);

    const measure = (): void => {
      const r = stage.getBoundingClientRect();
      const dpr = globalThis.devicePixelRatio || 1;
      const first = sizeRef.current.w <= 0;
      sizeRef.current = { w: r.width, h: r.height, dpr };
      renderer?.resize(r.width, r.height, dpr);
      for (const layer of [overlayRef.current, underlayRef.current]) {
        if (layer === null) continue;
        layer.width = Math.max(1, Math.round(r.width * dpr));
        layer.height = Math.max(1, Math.round(r.height * dpr));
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
    const toWorldX = (px: number): number => viewRef.current.cx + (px - sizeRef.current.w / 2) / viewRef.current.scale;
    const toWorldY = (py: number): number => viewRef.current.cy - (py - sizeRef.current.h / 2) / viewRef.current.scale;
    const commitRegion = (g: RegionGesture, shift: boolean, alt: boolean): void => {
      const p = preparedRef.current;
      const m = mapRef.current;
      let scratch = scratchRef.current;
      if (scratch === null || scratch.length !== m.n) scratch = scratchRef.current = new Uint8Array(m.n);
      else scratch.fill(0); // one reused buffer for the membership; the stored mask is a fresh array
      const marked =
        g.tool === "lasso" ? polygonMask(g.poly, g.n, p.grid, p.wx, p.wy, scratch) : rectMask(g.x0, g.y0, g.x1, g.y1, p.grid, p.wx, p.wy, scratch);
      const mode: CombineMode = alt ? "subtract" : shift ? "add" : "replace";
      const prev = selRef.current.region;
      const prevMask = prev !== undefined && prev.mask.length === m.n ? prev.mask : null;
      let count: number;
      if (marked === 0) {
        // nothing inside (or a degenerate shape): replace empties the region, add and subtract leave it as it was
        if (mode === "replace") clearRegion();
        count = mode === "replace" || prevMask === null ? 0 : (prev as Region).count;
      } else {
        const next = combineMasks(mode, prevMask, scratch);
        count = next.count;
        if (count === 0) clearRegion();
        else setRegion(next.mask, count, g.tool === "lasso" ? "lasso" : "rect");
      }
      onRegionDrawnRef.current?.({ mode, tool: g.tool, count });
    };
    // Hover over a not-inverted sounding: its tooltip (the other points have none). Cleared by any press or wheel.
    const hoverAt = (px: number, py: number): void => {
      const sk = skipRef.current;
      if (sk === null) return;
      const { w, h } = sizeRef.current;
      const p = preparedRef.current;
      const [x, y] = toWorld(viewRef.current, px, py, w, h);
      const i = nearestPoint(p.grid, p.wx, p.wy, x, y, PICK_RADIUS_PX / viewRef.current.scale);
      if (i < 0 || sk.mask[i] !== 1) {
        setHover((old) => (old === null ? old : null));
        return;
      }
      const [sx, sy] = toScreen(viewRef.current, p.wx[i] as number, p.wy[i] as number, w, h);
      setHover((old) => (old !== null && old.p === i && old.px === sx && old.py === sy && old.w === w && old.h === h ? old : { p: i, px: sx, py: sy, w, h }));
    };
    const onLeave = (): void => setHover(null);
    const onDown = (e: PointerEvent): void => {
      setHover(null);
      if (e.pointerType === "mouse" && e.button !== 0) return;
      const at = local(e);
      pointers.set(e.pointerId, at);
      if (pointers.size === 1) {
        gesture = { moved: 0, multi: false };
        const t = toolRef.current;
        if (t === "lasso" || t === "box") {
          const wx = toWorldX(at[0]);
          const wy = toWorldY(at[1]);
          const poly = new Float64Array(2048);
          poly[0] = wx;
          poly[1] = wy;
          gestureRef.current = {
            tool: t,
            poly,
            n: 1,
            sx: at[0],
            sy: at[1],
            lx: at[0],
            ly: at[1],
            x0: wx,
            y0: wy,
            x1: wx,
            y1: wy,
            dragged: false,
            cancelled: false,
          };
        }
      } else {
        gesture.multi = true;
        if (gestureRef.current !== null) gestureRef.current.cancelled = true; // a second finger turns it into a pinch
      }
      stage.setPointerCapture?.(e.pointerId);
      wrapper.focus({ preventScroll: true });
    };
    const onMove = (e: PointerEvent): void => {
      const prev = pointers.get(e.pointerId);
      const draft = draftRef.current;
      if (draft !== null && toolRef.current === "profile") {
        // the rubber band follows the pointer (hovering or dragging)
        const at = local(e);
        const [ox, oy] = preparedRef.current.origin;
        draft.pointer = [toWorldX(at[0]) + ox, toWorldY(at[1]) + oy];
        schedule(true); // the rubber band is overlay-only (a drag that pans asks for the points below)
      }
      if (prev === undefined) {
        if (pointers.size === 0 && e.pointerType !== "touch") hoverAt(...local(e));
        return;
      }
      const cur = local(e);
      const { w, h } = sizeRef.current;
      const rg = gestureRef.current;
      if (rg !== null && pointers.size === 1) {
        if (!rg.cancelled) {
          if (!rg.dragged && Math.hypot(cur[0] - rg.sx, cur[1] - rg.sy) > DRAG_THRESHOLD_PX) rg.dragged = true;
          if (rg.tool === "box") {
            rg.x1 = toWorldX(cur[0]);
            rg.y1 = toWorldY(cur[1]);
            schedule();
          } else if (Math.hypot(cur[0] - rg.lx, cur[1] - rg.ly) >= LASSO_MIN_DIST_PX) {
            if (2 * rg.n + 2 > rg.poly.length) {
              const bigger = new Float64Array(rg.poly.length * 2); // rare: the buffer doubles
              bigger.set(rg.poly);
              rg.poly = bigger;
            }
            rg.poly[2 * rg.n] = toWorldX(cur[0]);
            rg.poly[2 * rg.n + 1] = toWorldY(cur[1]);
            rg.n++;
            rg.lx = cur[0];
            rg.ly = cur[1];
            schedule();
          }
        }
        pointers.set(e.pointerId, cur);
        return;
      }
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
      const rg = gestureRef.current;
      if (rg !== null && pointers.size === 0) {
        gestureRef.current = null;
        if (!rg.cancelled && rg.dragged) {
          commitRegion(rg, e.shiftKey, e.altKey);
          schedule();
          return;
        }
        if (rg.cancelled) {
          schedule();
          return;
        }
        // not dragged: a plain click selects a sounding in every tool
      }
      if (pos !== undefined && !gesture.multi && gesture.moved <= DRAG_THRESHOLD_PX && pointers.size === 0) {
        if (toolRef.current === "profile") addVertexRef.current(pos[0], pos[1]); // a click adds a vertex; it does not focus
        else pickAt(pos[0], pos[1], PICK_RADIUS_PX / viewRef.current.scale);
      }
    };
    const onCancel = (e: PointerEvent): void => {
      pointers.delete(e.pointerId);
      if (gestureRef.current !== null) {
        gestureRef.current = null;
        schedule();
      }
    };
    const onDouble = (): void => {
      if (toolRef.current === "profile") finishRef.current();
      else if (toolRef.current !== "pan") clearRegion();
    };
    const onWheel = (e: WheelEvent): void => {
      e.preventDefault();
      setHover(null);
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
    stage.addEventListener("dblclick", onDouble);
    stage.addEventListener("pointerleave", onLeave);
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
      stage.removeEventListener("dblclick", onDouble);
      stage.removeEventListener("pointerleave", onLeave);
      gestureRef.current = null;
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
    // Only a region dims points; the selected line and the focus are overlay-only (no recolour, no upload).
    colourPoints(map.value, map.line, scale, readTokens(), null, rgba, regionMask === null ? DIM_ALPHA : REGION_DIM_ALPHA, regionMask);
    hideMasked(rgba, skip?.mask ?? null); // a not-inverted sounding is its ring (underlay), never a value disk
    rendererRef.current?.setColours(rgba);
    schedule();
  }, [map, scale, rgba, regionMask, theme, skip, schedule]);
  // The neutral outline under every point (a token colour, so it follows the theme).
  useEffect(() => {
    outlineColourRef.current = pointOutline ? pointOutlineOf(readTokens()) : null;
    rendererRef.current?.setOutline?.(outlineColourRef.current);
    schedule();
  }, [pointOutline, theme, schedule]);
  // A hover belongs to one map and mask.
  useEffect(() => setHover(null), [map, skip]);

  // A region of another length does not belong to this map: drop it. Others are told when the region changes.
  useEffect(() => {
    if (selection.region !== undefined && regionMask === null) clearRegion();
  }, [selection.region, regionMask]);
  useEffect(() => {
    onRegionChangeRef.current?.(region);
  }, [region]);

  // The focus marker and the line highlight are overlay-only: redraw without recolouring.
  useEffect(() => {
    schedule();
  }, [selection.focus, selection.line, selection.profile, line, outline, marker, profilePoints, tool, draftCount, schedule]);

  // Follow the focus: centre on it when it leaves the inner part of the view (stepping with the arrow keys).
  useEffect(() => {
    if (!followFocus) return;
    const fp = pointOfSounding(map, selection.focus);
    if (fp < 0) return;
    const wx = prepared.wx[fp] as number;
    const wy = prepared.wy[fp] as number;
    if (!Number.isFinite(wx) || !Number.isFinite(wy)) return;
    const { w, h } = sizeRef.current;
    if (w < 2 || h < 2) return;
    const [sx, sy] = toScreen(viewRef.current, wx, wy, w, h);
    const mx = w * FOLLOW_MARGIN;
    const my = h * FOLLOW_MARGIN;
    if (sx >= mx && sx <= w - mx && sy >= my && sy <= h - my) return;
    viewRef.current = { ...viewRef.current, cx: wx, cy: wy };
    schedule();
  }, [followFocus, map, prepared, selection.focus, schedule]);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>): void => {
    const { w, h } = sizeRef.current;
    const view = viewRef.current;
    let handled = true;
    const pans = arrowKeys === "pan" || e.ctrlKey || e.metaKey;
    if (!pans && ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key)) return; // the page steps the focus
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
        if (tool === "profile") finish();
        else pickCentreRef.current();
        break;
      case " ":
        // the profile tool: a vertex at the centre (the crosshair); a held key adds no more. Other tools leave Space alone.
        if (tool !== "profile") handled = false;
        else if (!e.repeat) addVertex(w / 2, h / 2);
        break;
      case "p":
      case "P":
      case "l":
      case "L":
      case "b":
      case "B":
      case "d":
      case "D": {
        // a tool this view does not offer: its key does nothing
        const t = TOOL_KEYS[e.key.toLowerCase()] as MapTool;
        if (has(t)) selectTool(t);
        else handled = false;
        break;
      }
      case "Backspace":
        if (tool === "profile") {
          // the last vertex of the profile being drawn (never the region in this tool)
          const draft = draftRef.current;
          if (draft !== null) {
            draft.vertices.pop();
            setDraftCount(draft.vertices.length);
            if (draft.vertices.length === 0) draftRef.current = null;
          }
        } else clearRegion();
        break;
      case "Delete":
        clearRegion();
        break;
      case "Escape": {
        const g = gestureRef.current;
        if (g !== null && !g.cancelled) g.cancelled = true; // first cancel the gesture in progress
        else if (draftRef.current !== null) cancelDraft(); // then the profile being drawn (an earlier profile stays)
        else clear();
        break;
      }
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
  const focusSkipped = fp >= 0 && skip !== null && skip.mask[fp] === 1 && fp * map.meta.stride === selection.focus;
  const summary =
    `Map of ${formatCount(map.meta.nTotal)} soundings coloured by ${map.meta.label}` +
    (map.meta.stride > 1 ? ` (every ${map.meta.stride}th sounding is shown)` : "") +
    (selection.focus === null
      ? "; no sounding is focused."
      : `; focus sounding #${selection.focus}` +
        (selection.line === null ? "" : ` on line ${selection.line}`) +
        (focusSkipped
          ? `, ${NOT_INVERTED_READOUT}`
          : fp >= 0 && !Number.isNaN(focusValue)
            ? `, value ${describeValue(map.meta, focusValue, formatTick)}`
            : fp >= 0
              ? ", no data"
              : "") +
        ".") +
    (selection.line === null
      ? ""
      : line !== null && line.count > 0
        ? ` Selected line ${selection.line} with ${formatCount(line.count)} soundings${map.meta.stride > 1 ? " shown" : ""} is drawn on the map.`
        : ` Selected line ${selection.line} has no sounding on this map.`) +
    (region === null ? "" : ` Region: ${formatCount(region.count)} of ${formatCount(map.n)} points selected by ${regionSourceLabel(region.source)}; the others are dimmed.`) +
    (selection.profile === undefined
      ? ""
      : ` Profile of ${selection.profile.polyline.length} points, ${Math.round(polylineLength(selection.profile.polyline))} m long, buffer ${selection.profile.buffer} m, is drawn with its corridor.`) +
    (draftCount > 0 ? ` Drawing a profile: ${draftCount} ${draftCount === 1 ? "point" : "points"}.` : "") +
    (skip === null
      ? ""
      : ` ${formatCount(skip.points.length)} ${skip.points.length === 1 ? "point is a sounding" : "points are soundings"} not inverted in this run, drawn as hollow rings.`);
  const hoverText = hover !== null && skip !== null ? notInvertedTooltip(hover.p * map.meta.stride, skip.info.postName) : null;
  const hoverRight = hover !== null && hover.px > hover.w * 0.6;
  const hoverBelow = hover !== null && hover.py < hover.h * 0.5;

  const toolButton = (t: MapTool, label: string, key: string) => (
    <button type="button" className="viz-tool" aria-pressed={tool === t} aria-keyshortcuts={key} title={purposeOf(t)} onClick={() => selectTool(t)}>
      {label}
    </button>
  );

  return (
    <div className="viz-view">
      {notice !== null && (
        <p className="viz-notice" role="status">
          {notice}
        </p>
      )}
      <div className="viz-toolbar" role="toolbar" aria-label="Map tools">
        {has("pan") && toolButton("pan", "Pan", "P")}
        {has("lasso") && toolButton("lasso", "Lasso", "L")}
        {has("box") && toolButton("box", "Box", "B")}
        {has("profile") && toolButton("profile", "Profile", "D")}
        <button type="button" className="viz-tool" disabled={region === null} onClick={() => clearRegion()} aria-keyshortcuts="Delete">
          Clear region
        </button>
        {(has("profile") || selection.profile !== undefined) && (
          <button type="button" className="viz-tool" disabled={selection.profile === undefined} onClick={() => clearProfile()}>
            Clear profile
          </button>
        )}
      </div>
      <p className="viz-hint" aria-live="polite" data-testid="map-tool-purpose">
        {purposeOf(tool)}
        {tooFew ? ` ${PROFILE_TOO_FEW}` : ""}
      </p>
      <div
        ref={wrapperRef}
        className="viz-wrapper"
        role="application"
        tabIndex={0}
        aria-label={ariaLabel ?? "Map of soundings"}
        aria-describedby={`${summaryId} ${hintId}`}
        onKeyDown={onKeyDown}
      >
        <div ref={stageRef} className={`viz-stage viz-map-stage${tool === "pan" ? "" : " viz-map-stage--select"}`} style={{ height }}>
          <canvas ref={underlayRef} className="viz-canvas" aria-hidden="true" data-testid="map-underlay" />
          <canvas ref={overlayRef} className="viz-canvas viz-overlay" aria-hidden="true" />
          {hoverText !== null && hover !== null && (
            <div
              className="viz-map-tooltip"
              role="tooltip"
              data-testid="map-tooltip"
              style={{
                ...(hoverRight ? { right: hover.w - hover.px + FOCUS_RING_PX } : { left: hover.px + FOCUS_RING_PX }),
                ...(hoverBelow ? { top: hover.py + FOCUS_RING_PX } : { bottom: hover.h - hover.py + FOCUS_RING_PX }),
              }}
            >
              {hoverText}
            </div>
          )}
        </div>
      </div>
      <p id={summaryId} className="viz-summary">
        {summary}
      </p>
      <p id={hintId} className="viz-hint">
        Drag to pan, wheel or pinch to zoom, click a dot to select it. Keys: + and - zoom, {arrowKeys === "pan" ? "arrows pan" : "arrows move the focus (Ctrl + arrows pan)"}, 0 fits all, F centres on the focus,
        Enter selects the sounding at the centre. {toolKeysHint(allowed)}Escape cancels a drag in progress, else clears the selection.
      </p>
    </div>
  );
}
