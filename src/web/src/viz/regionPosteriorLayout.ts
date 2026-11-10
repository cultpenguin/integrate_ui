// Geometry, drawing and text of the "Posterior with depth" plot of the Explore Region panel (docs/design/
// explore-region.md §3, §5, §7). It draws the arrays of `POST explore/region` as they are: no statistic is computed
// here (AGENT.md rule 2); the min/max in the description only name the drawn range. Colours are tokens, except the
// class colours, which are the library's data colours from the PRIOR.
import type { ExploreRegion, ExploreRegionCategorical, ExploreRegionContinuous } from "./exploreRegion";
import { formatCount } from "./dataRegionLayout";
import type { Percentiles } from "./regionData";
import { appendPath, fillRings, type Frame } from "./SoundingView";
import { axisTicks, makeScale, padRange, stackedRects, stepBandRings, stepVertices, type Scale } from "./soundingLayout";
import { formatTick } from "./ticks";
import { parseCssColour, type VizTokens } from "./tokens";

/** The toggles of the plot (the outside layers follow the panel's compare toggle: they are drawn when sent). */
export interface PosteriorLayers {
  /** `{k} soundings`: the sounding curves (continuous). */
  readonly curves: boolean;
  /** `Region p5–p95 across soundings` (continuous). */
  readonly band: boolean;
}

export const DEFAULT_POSTERIOR_LAYERS: PosteriorLayers = Object.freeze({ curves: true, band: true });

export const POSTERIOR_MARGIN = { left: 60, right: 12, top: 22, bottom: 40 } as const;
/** Space between the main panel and the uncertainty panel (px). */
const PANEL_GAP = 24;
/** The uncertainty panel's share of the width (design §3: 30 %). */
const UNC_SHARE = 0.3;
/** The discrete outside bar is 40 % of the region bar's width (design §3). */
const OUTSIDE_SHARE = 0.4;
const OUTSIDE_GAP = 12;
/** A curve within this distance (CSS px) is picked (design §3). */
export const PICK_PX = 6;
/** A class name is written inside a segment at least this wide (design §3). */
export const NAME_MIN_PX = 28;

/** Opacity of the sounding curves (design §3: `clamp(10 / k, 0.05, 0.4)`), 1 for a single sounding. */
export function posteriorCurveAlpha(k: number): number {
  if (k <= 1) return 1;
  return Math.min(0.4, Math.max(0.05, 10 / k));
}

// ---- depth --------------------------------------------------------------------------------------------

/** Usable layer tops: as many as layers, finite and strictly increasing. */
function usableDepths(z: readonly number[] | null, n: number): z is readonly number[] {
  if (z === null || z.length !== n || n < 1) return false;
  for (let l = 0; l < n; l++) if (!Number.isFinite(z[l] as number) || (l > 0 && (z[l] as number) <= (z[l - 1] as number))) return false;
  return true;
}

/**
 * The `L + 1` layer edges in data units and whether they are depths (m): the tops `z`, the last layer as thick as the one
 * above (as the section, `sectionGeometry`); without usable depths layer `l` spans `l - 0.5 .. l + 0.5` (layer numbers).
 */
export function layerEdges(z: readonly number[] | null, n: number): { edges: Float64Array; isDepth: boolean } {
  const edges = new Float64Array(n + 1);
  if (usableDepths(z, n)) {
    for (let l = 0; l < n; l++) edges[l] = z[l] as number;
    edges[n] = n >= 2 ? 2 * (z[n - 1] as number) - (z[n - 2] as number) : (z[0] as number) + 1;
    return { edges, isDepth: true };
  }
  for (let l = 0; l <= n; l++) edges[l] = l - 0.5;
  return { edges, isDepth: false };
}

// ---- layout -------------------------------------------------------------------------------------------

export interface PosteriorLayout {
  readonly w: number;
  readonly h: number;
  /** The main panel (continuous: the value; discrete: the region's stacked bars). */
  readonly main: Frame;
  readonly x: Scale;
  /** The discrete outside bars (with the outside blocks), else null. */
  readonly outsideBar: Frame | null;
  readonly outsideX: Scale | null;
  /** The uncertainty panel (LogStd, Std or Entropy), null when the file has none. */
  readonly unc: Frame | null;
  readonly uncX: Scale | null;
  readonly y: Scale;
  readonly edges: Float64Array;
  /** Pixel of each layer edge (`L + 1`). */
  readonly edgePx: Float64Array;
  readonly isDepth: boolean;
}

function maxFinite(arrays: readonly (ArrayLike<number> | null | undefined)[]): number | null {
  let hi = -Infinity;
  for (const a of arrays) {
    if (a === null || a === undefined) continue;
    for (let i = 0; i < a.length; i++) {
      const v = a[i] as number;
      if (Number.isFinite(v) && v > hi) hi = v;
    }
  }
  return hi > -Infinity ? hi : null;
}

/** The x range of the uncertainty panel: Entropy 0..1, else 0 to the largest drawn value (padded). */
function uncRange(d: ExploreRegion): [number, number] {
  if (d.meta.unc_source === "Entropy") return [0, 1];
  const outUnc = d.outside?.unc ?? null;
  const hi = maxFinite([d.unc?.p95, d.unc?.p50, outUnc?.p50]);
  return hi === null || !(hi > 0) ? [0, 1] : [0, hi * 1.05];
}

/** Frames and scales at `w` x `h` CSS px; null when there is no room. */
export function posteriorLayout(d: ExploreRegion, w: number, h: number): PosteriorLayout | null {
  const m = POSTERIOR_MARGIN;
  const inner = w - m.left - m.right;
  const ph = h - m.top - m.bottom;
  if (inner < 40 || ph < 20) return null;
  const hasUnc = d.unc !== null;
  const uncW = hasUnc ? Math.max(40, Math.floor((inner - PANEL_GAP) * UNC_SHARE)) : 0;
  const mainW = hasUnc ? inner - PANEL_GAP - uncW : inner;
  if (mainW < 20) return null;
  const top = m.top;
  let main: Frame;
  let outsideBar: Frame | null = null;
  let x: Scale;
  let outsideX: Scale | null = null;
  if (d.kind === "categorical") {
    if (d.outside !== null) {
      const regionW = Math.max(10, Math.floor((mainW - OUTSIDE_GAP) / (1 + OUTSIDE_SHARE)));
      main = { left: m.left, top, pw: regionW, ph };
      outsideBar = { left: m.left + regionW + OUTSIDE_GAP, top, pw: Math.max(4, mainW - regionW - OUTSIDE_GAP), ph };
      outsideX = makeScale(0, 1, false, outsideBar.left, outsideBar.left + outsideBar.pw);
    } else main = { left: m.left, top, pw: mainW, ph };
    x = makeScale(0, 1, false, main.left, main.left + main.pw);
  } else {
    main = { left: m.left, top, pw: mainW, ph };
    // the section's and the sounding view's scale (`_profile_scale`): the meta's clim and log
    const [lo, hi] = d.colour.clim;
    const r = hi > lo ? { lo, hi } : padRange({ lo, hi }, d.colour.log);
    x = makeScale(r.lo, r.hi, d.colour.log, main.left, main.left + main.pw);
  }
  const unc: Frame | null = hasUnc ? { left: m.left + mainW + PANEL_GAP, top, pw: uncW, ph } : null;
  const uncX = unc === null ? null : makeScale(...uncRange(d), false, unc.left, unc.left + unc.pw);
  const { edges, isDepth } = layerEdges(d.z, d.nLayers);
  const y = makeScale(edges[0] as number, edges[d.nLayers] as number, false, top, top + ph);
  return { w, h, main, x, outsideBar, outsideX, unc, uncX, y, edges, edgePx: Float64Array.from(edges, (v) => y.px(v)), isDepth };
}

/** The layer under pixel row `py` (inside the frames' height), or -1. */
export function layerAtPx(l: PosteriorLayout, py: number): number {
  const e = l.edgePx;
  const n = e.length - 1;
  if (n < 1 || !(py >= (e[0] as number)) || !(py <= (e[n] as number))) return -1;
  for (let i = 0; i < n; i++) if (py < (e[i + 1] as number)) return i;
  return n - 1;
}

/** The pixel row of the middle of layer `i`. */
export const layerMidPx = (l: PosteriorLayout, i: number): number => ((l.edgePx[i] as number) + (l.edgePx[i + 1] as number)) / 2;

const within = (f: Frame, px: number, py: number): boolean => px >= f.left && px <= f.left + f.pw && py >= f.top && py <= f.top + f.ph;

/** Whether (px, py) is inside one of the panels. */
export function insidePanels(l: PosteriorLayout, px: number, py: number): boolean {
  return within(l.main, px, py) || (l.outsideBar !== null && within(l.outsideBar, px, py)) || (l.unc !== null && within(l.unc, px, py));
}

/** Distance from (px, py) to the step profile of curve `row` (vertical runs and the jumps between layers). */
function curveDistance(d: ExploreRegionContinuous, l: PosteriorLayout, row: number, px: number, py: number): number {
  const n = d.nLayers;
  const base = row * n;
  let best = Infinity;
  let prevX = Number.NaN;
  for (let i = 0; i < n; i++) {
    const cx = l.x.px(d.curves[base + i] as number);
    const y0 = l.edgePx[i] as number;
    const y1 = l.edgePx[i + 1] as number;
    if (!Number.isNaN(cx)) {
      const dy = py < y0 ? y0 - py : py > y1 ? py - y1 : 0;
      best = Math.min(best, Math.hypot(px - cx, dy));
      if (!Number.isNaN(prevX)) {
        // the jump from the previous layer, at y0
        const lo = Math.min(prevX, cx);
        const hi = Math.max(prevX, cx);
        const dx = px < lo ? lo - px : px > hi ? px - hi : 0;
        best = Math.min(best, Math.hypot(dx, py - y0));
      }
    }
    prevX = cx;
  }
  return best;
}

/** The curve row nearest to (px, py) in the main panel within `PICK_PX`, or -1 (no curves drawn: -1). */
export function nearestPosteriorCurve(d: ExploreRegion, l: PosteriorLayout, layers: PosteriorLayers, px: number, py: number): number {
  if (d.kind !== "continuous" || !layers.curves || d.nCurves === 0 || !within(l.main, px, py)) return -1;
  let best = -1;
  let bestD = PICK_PX;
  for (let r = 0; r < d.nCurves; r++) {
    const dist = curveDistance(d, l, r, px, py);
    if (dist <= bestD) {
      best = r;
      bestD = dist;
    }
  }
  return best;
}

/** The row of `curveIndex` holding file sounding `index`, or -1. */
export function posteriorCurveRow(d: ExploreRegion, index: number | null): number {
  if (d.kind !== "continuous" || index === null) return -1;
  const ci = d.curveIndex;
  let lo = 0;
  let hi = ci.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const v = ci[mid] as number;
    if (v === index) return mid;
    if (v < index) lo = mid + 1;
    else hi = mid - 1;
  }
  return -1;
}

// ---- drawing ------------------------------------------------------------------------------------------

/** Frame, x ticks and label; y ticks (labelled when `yLabels`) and the y title when given. */
function drawPanelAxes(ctx: CanvasRenderingContext2D, f: Frame, t: VizTokens, x: Scale, y: Scale, xLabel: string, yTitle: string | null, isDepth: boolean): void {
  ctx.font = `${t.fontSizePx}px ${t.font}`;
  ctx.lineWidth = 1;
  ctx.globalAlpha = 1;
  ctx.setLineDash([]);
  ctx.strokeStyle = t.border;
  ctx.strokeRect(f.left - 0.5, f.top - 0.5, f.pw + 1, f.ph + 1);
  ctx.fillStyle = t.textMuted;
  ctx.textAlign = "center";
  ctx.textBaseline = "top";
  for (const v of axisTicks(x.lo, x.hi, x.log, Math.max(2, Math.floor(f.pw / 60)))) {
    const px = x.px(v);
    if (!(px >= f.left - 0.5 && px <= f.left + f.pw + 0.5)) continue;
    ctx.beginPath();
    ctx.moveTo(px, f.top + f.ph);
    ctx.lineTo(px, f.top + f.ph + 4);
    ctx.stroke();
    ctx.fillText(formatTick(v), px, f.top + f.ph + 6);
  }
  ctx.textAlign = "right";
  ctx.textBaseline = "middle";
  const ticks = isDepth ? axisTicks(y.lo, y.hi, false, Math.max(2, Math.floor(f.ph / 36))) : axisTicks(y.lo, y.hi, false, Math.max(2, Math.floor(f.ph / 36))).filter(Number.isInteger);
  for (const v of ticks) {
    const py = y.px(v);
    if (!(py >= f.top - 0.5 && py <= f.top + f.ph + 0.5)) continue;
    ctx.beginPath();
    ctx.moveTo(f.left - 4, py);
    ctx.lineTo(f.left, py);
    ctx.stroke();
    if (yTitle !== null) ctx.fillText(formatTick(v), f.left - 6, py);
  }
  ctx.fillStyle = t.text;
  ctx.textAlign = "center";
  ctx.textBaseline = "top";
  let label = xLabel;
  if (typeof ctx.measureText === "function") {
    // a long title in a narrow panel: the part after the last comma (e.g. "LogStd (decades)")
    const cut = label.lastIndexOf(", ");
    if (cut > 0 && ctx.measureText(label).width > f.pw + 40) label = label.slice(cut + 2);
  }
  ctx.fillText(label, f.left + f.pw / 2, f.top + f.ph + 8 + t.fontSizePx);
  if (yTitle !== null) {
    ctx.save();
    ctx.translate(t.fontSizePx, f.top + f.ph / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.fillText(yTitle, 0, 0);
    ctx.restore();
  }
}

function clip(ctx: CanvasRenderingContext2D, f: Frame): void {
  ctx.beginPath();
  ctx.rect(f.left, f.top, f.pw, f.ph);
  ctx.clip();
}

function strokeStep(ctx: CanvasRenderingContext2D, values: ArrayLike<number>, start: number, l: PosteriorLayout, x: Scale, buf: Float64Array): void {
  ctx.beginPath();
  appendPath(ctx, buf, stepVertices(values, start, l.edges.length - 1, l.edgePx, x, buf));
  ctx.stroke();
}

function panelTitle(ctx: CanvasRenderingContext2D, f: Frame, t: VizTokens, text: string): void {
  ctx.fillStyle = t.text;
  ctx.font = `${t.fontSizePx}px ${t.font}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "bottom";
  ctx.fillText(text, f.left + f.pw / 2, f.top - 4);
}

/** The x title of the uncertainty panel (design §3). */
export function uncertaintyTitle(d: ExploreRegion): string {
  switch (d.meta.unc_source) {
    case "LogStd":
      return "Posterior uncertainty, LogStd (decades)";
    case "Std":
      return "Posterior uncertainty, Std (model unit)";
    case "Entropy":
      return "Entropy (0 to 1)";
    default:
      return "";
  }
}

export const depthTitle = (l: Pick<PosteriorLayout, "isDepth">): string => (l.isDepth ? "Depth (m)" : "Layer");

/** The uncertainty panel: region p5–p95 fill (muted, alpha 0.2), region p50 2 px text, outside p50 2 px dashed muted. */
function drawUncertainty(ctx: CanvasRenderingContext2D, d: ExploreRegion, l: PosteriorLayout, t: VizTokens, buf: Float64Array): void {
  if (l.unc === null || l.uncX === null || d.unc === null) return;
  const f = l.unc;
  const x = l.uncX;
  drawPanelAxes(ctx, f, t, x, l.y, uncertaintyTitle(d), null, l.isDepth);
  ctx.save();
  clip(ctx, f);
  if (d.meta.n_stats > 1) {
    ctx.fillStyle = t.textMuted;
    ctx.globalAlpha = 0.2;
    fillRings(ctx, stepBandRings(d.unc.p5, d.unc.p95, l.edgePx, x));
    ctx.globalAlpha = 1;
  }
  const outUnc = d.outside?.unc ?? null;
  if (outUnc !== null) {
    ctx.strokeStyle = t.textMuted;
    ctx.lineWidth = 2;
    ctx.setLineDash([6, 3]);
    strokeStep(ctx, outUnc.p50, 0, l, x, buf);
    ctx.setLineDash([]);
  }
  ctx.strokeStyle = t.text;
  ctx.lineWidth = 2;
  strokeStep(ctx, d.unc.p50, 0, l, x, buf);
  ctx.restore();
}

function drawMapLayer(ctx: CanvasRenderingContext2D, l: PosteriorLayout, t: VizTokens, mapLayer: number | null): void {
  const n = l.edges.length - 1;
  if (mapLayer === null || !Number.isInteger(mapLayer) || mapLayer < 0 || mapLayer >= n) return;
  const py = Math.round(layerMidPx(l, mapLayer)) + 0.5;
  const right = (l.unc ?? l.outsideBar ?? l.main).left + (l.unc ?? l.outsideBar ?? l.main).pw;
  ctx.save();
  ctx.strokeStyle = t.accent;
  ctx.lineWidth = 1;
  ctx.setLineDash([4, 3]);
  ctx.beginPath();
  ctx.moveTo(l.main.left, py);
  ctx.lineTo(right, py);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.fillStyle = t.accent;
  ctx.font = `${t.fontSizePx}px ${t.font}`;
  ctx.textAlign = "right";
  ctx.textBaseline = "bottom";
  ctx.fillText("map layer", l.main.left + l.main.pw - 4, py - 2);
  ctx.restore();
}

function drawContinuous(ctx: CanvasRenderingContext2D, d: ExploreRegionContinuous, l: PosteriorLayout, layers: PosteriorLayers, t: VizTokens, buf: Float64Array): void {
  const f = l.main;
  const n = d.nLayers;
  drawPanelAxes(ctx, f, t, l.x, l.y, d.meta.label, depthTitle(l), l.isDepth);
  ctx.save();
  clip(ctx, f);
  // 1, 2: the outside p5, p95 (1 px dashed 4 3) and p50 (2 px dashed 6 3), muted, no fill
  if (d.outside !== null) {
    ctx.strokeStyle = t.textMuted;
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 3]);
    strokeStep(ctx, d.outside.value.p5, 0, l, l.x, buf);
    strokeStep(ctx, d.outside.value.p95, 0, l, l.x, buf);
    ctx.lineWidth = 2;
    ctx.setLineDash([6, 3]);
    strokeStep(ctx, d.outside.value.p50, 0, l, l.x, buf);
    ctx.setLineDash([]);
  }
  const single = d.meta.n_stats === 1;
  // 3: the sounding curves
  if (layers.curves && d.nCurves > 0) {
    ctx.strokeStyle = t.textMuted;
    ctx.lineWidth = single ? 2 : 1;
    ctx.globalAlpha = posteriorCurveAlpha(d.nCurves);
    for (let r = 0; r < d.nCurves; r++) strokeStep(ctx, d.curves, r * n, l, l.x, buf);
    ctx.globalAlpha = 1;
  }
  // 4: the region p5–p95 (fill kind-post 0.25, 1 px text edges); no band for one sounding
  if (layers.band && !single) {
    ctx.fillStyle = t.post;
    ctx.globalAlpha = 0.25;
    fillRings(ctx, stepBandRings(d.value.p5, d.value.p95, l.edgePx, l.x));
    ctx.globalAlpha = 1;
    ctx.strokeStyle = t.text;
    ctx.lineWidth = 1;
    strokeStep(ctx, d.value.p5, 0, l, l.x, buf);
    strokeStep(ctx, d.value.p95, 0, l, l.x, buf);
  }
  // 5: the region p50 (always)
  ctx.strokeStyle = t.text;
  ctx.lineWidth = 2;
  strokeStep(ctx, d.value.p50, 0, l, l.x, buf);
  ctx.restore();
}

/** Relative luminance of an sRGB colour (WCAG 2). */
function luminance([r, g, b]: readonly [number, number, number]): number {
  const lin = (c: number): number => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

/** WCAG contrast ratio of two CSS colours (1 when one cannot be read). */
export function contrastRatio(a: string, b: string): number {
  const ca = parseCssColour(a);
  const cb = parseCssColour(b);
  if (ca === null || cb === null) return 1;
  const la = luminance(ca);
  const lb = luminance(cb);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/** `--color-text` or `--color-accent-text` on a class colour: the first with at least 4.5:1, else the better one. */
export function nameColour(segment: string, t: Pick<VizTokens, "text" | "accentText">): string {
  const a = contrastRatio(t.text, segment);
  if (a >= 4.5) return t.text;
  const b = contrastRatio(t.accentText, segment);
  return b >= 4.5 || b > a ? t.accentText : t.text;
}

/** One stacked bar per layer in frame `f`: class colours, 1 px surface separators, names inside wide segments. */
function drawBars(ctx: CanvasRenderingContext2D, d: ExploreRegionCategorical, p: Float32Array, f: Frame, x: Scale, l: PosteriorLayout, t: VizTokens): void {
  const rects = stackedRects(p, d.nClasses, d.nLayers, l.edgePx, x);
  ctx.save();
  clip(ctx, f);
  for (let i = 0; i < rects.length; i += 5) {
    const c = d.classes[rects[i + 4] as number];
    if (c === undefined) continue;
    ctx.fillStyle = c.colour;
    const x0 = rects[i] as number;
    const y0 = rects[i + 1] as number;
    ctx.fillRect(x0, y0, (rects[i + 2] as number) - x0, (rects[i + 3] as number) - y0);
  }
  ctx.strokeStyle = t.surface;
  ctx.lineWidth = 1;
  for (let i = 0; i < rects.length; i += 5) {
    const x0 = rects[i] as number;
    const y0 = rects[i + 1] as number;
    ctx.strokeRect(x0 + 0.5, y0 + 0.5, Math.max(0, (rects[i + 2] as number) - x0 - 1), Math.max(0, (rects[i + 3] as number) - y0 - 1));
  }
  ctx.font = `${t.fontSizePx}px ${t.font}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  for (let i = 0; i < rects.length; i += 5) {
    const c = d.classes[rects[i + 4] as number];
    const x0 = rects[i] as number;
    const x1 = rects[i + 2] as number;
    const y0 = rects[i + 1] as number;
    const y1 = rects[i + 3] as number;
    if (c === undefined || x1 - x0 < NAME_MIN_PX || y1 - y0 < t.fontSizePx) continue;
    let name = c.name;
    if (typeof ctx.measureText === "function") {
      while (name.length > 1 && ctx.measureText(name).width > x1 - x0 - 4) name = name.slice(0, -1);
      if (name !== c.name) name = name.length > 1 ? `${name.slice(0, -1)}…` : "";
    }
    if (name === "") continue;
    ctx.fillStyle = nameColour(c.colour, t);
    ctx.fillText(name, (x0 + x1) / 2, (y0 + y1) / 2);
  }
  ctx.restore();
}

function drawCategorical(ctx: CanvasRenderingContext2D, d: ExploreRegionCategorical, l: PosteriorLayout, t: VizTokens): void {
  drawPanelAxes(ctx, l.main, t, l.x, l.y, "Probability", depthTitle(l), l.isDepth);
  drawBars(ctx, d, d.pMean, l.main, l.x, l, t);
  if (d.outside !== null && l.outsideBar !== null && l.outsideX !== null) {
    panelTitle(ctx, l.main, t, "Region");
    drawPanelAxes(ctx, l.outsideBar, t, l.outsideX, l.y, "", null, l.isDepth);
    panelTitle(ctx, l.outsideBar, t, "Outside");
    drawBars(ctx, d, d.outside.pMean, l.outsideBar, l.outsideX, l, t);
  }
}

/** The whole plot (base layer). `mapLayer`: the map's layer of this model (a dashed accent line), or null. */
export function drawRegionPosterior(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  d: ExploreRegion,
  layers: PosteriorLayers,
  mapLayer: number | null,
  t: VizTokens,
): PosteriorLayout | null {
  const l = posteriorLayout(d, w, h);
  if (l === null) return null;
  const buf = new Float64Array(6 * d.nLayers + 4);
  if (d.kind === "continuous") drawContinuous(ctx, d, l, layers, t, buf);
  else drawCategorical(ctx, d, l, t);
  drawUncertainty(ctx, d, l, t, buf);
  drawMapLayer(ctx, l, t, mapLayer);
  return l;
}

/**
 * The overlay: the depth cursor at layer `cursor` (-1: none) and the highlighted curves (focus, hover: 2 px accent over
 * a 4 px text halo).
 */
export function drawPosteriorOverlay(ctx: CanvasRenderingContext2D, d: ExploreRegion, l: PosteriorLayout, rows: readonly number[], cursor: number, t: VizTokens): void {
  const buf = new Float64Array(6 * d.nLayers + 4);
  if (d.kind === "continuous" && rows.length > 0) {
    ctx.save();
    clip(ctx, l.main);
    for (const r of rows) {
      if (r < 0 || r >= d.nCurves) continue;
      ctx.strokeStyle = t.text;
      ctx.lineWidth = 4;
      strokeStep(ctx, d.curves, r * d.nLayers, l, l.x, buf);
      ctx.strokeStyle = t.accent;
      ctx.lineWidth = 2;
      strokeStep(ctx, d.curves, r * d.nLayers, l, l.x, buf);
    }
    ctx.restore();
  }
  if (cursor >= 0 && cursor < d.nLayers) {
    const py = Math.round(layerMidPx(l, cursor)) + 0.5;
    const right = (l.unc ?? l.outsideBar ?? l.main).left + (l.unc ?? l.outsideBar ?? l.main).pw;
    ctx.save();
    ctx.strokeStyle = t.text;
    ctx.lineWidth = 1;
    ctx.setLineDash([2, 2]);
    ctx.beginPath();
    ctx.moveTo(l.main.left, py);
    ctx.lineTo(right, py);
    ctx.stroke();
    ctx.restore();
  }
}

// ---- text ---------------------------------------------------------------------------------------------

const num = (v: number): string => (Number.isFinite(v) ? formatTick(v) : "no value");
const depthNum = (v: number): string => String(Number(v.toPrecision(5)));

/** `M1 resistivity` (the model and its PRIOR name when known). */
export function modelName(d: Pick<ExploreRegion, "meta">): string {
  return `M${d.meta.model}${d.meta.model_name ? ` ${d.meta.model_name}` : ""}`;
}

/** `layer 3, 10–15 m` (or `layer 3` without depths). */
export function layerText(l: Pick<PosteriorLayout, "edges" | "isDepth">, i: number): string {
  return l.isDepth ? `layer ${i}, ${depthNum(l.edges[i] as number)}–${depthNum(l.edges[i + 1] as number)} m` : `layer ${i}`;
}

/** The shortest name of the uncertainty statistic in the readout. */
const uncName = (d: ExploreRegion): string => (d.meta.unc_source === "Entropy" ? "entropy" : (d.meta.unc_source ?? ""));

function pctAt(p: Percentiles, i: number): string {
  return `p5 ${num(p.p5[i] as number)}, p50 ${num(p.p50[i] as number)}, p95 ${num(p.p95[i] as number)}`;
}

function classShare(d: ExploreRegionCategorical, p: Float32Array, i: number): string {
  return d.classes.map((c, k) => `${c.name} ${num(p[k * d.nLayers + i] as number)}`).join(", ");
}

const className = (d: ExploreRegionCategorical, id: number): string => (Number.isNaN(id) ? "none" : (d.classes.find((c) => c.id === id)?.name ?? `class ${id}`));

/** The readout of layer `i` (hover or the keyboard's depth cursor), design §3. */
export function layerReadout(d: ExploreRegion, l: Pick<PosteriorLayout, "edges" | "isDepth">, i: number): string {
  const head = layerText(l, i);
  const counts = `(${formatCount(d.nValid[i] as number)} of ${formatCount(d.meta.n_stats)})`;
  const unc = d.unc === null ? "" : `; ${uncName(d)} p50 ${num(d.unc.p50[i] as number)}`;
  const capital = `${head.charAt(0).toUpperCase()}${head.slice(1)}`;
  if (d.kind === "continuous") {
    const out = d.outside === null ? "" : `; outside p50 ${num(d.outside.value.p50[i] as number)}`;
    return `${capital}: ${pctAt(d.value, i)}${unc} ${counts}${out}.`;
  }
  const out = d.outside === null ? "" : `; outside most probable ${className(d, d.outside.mode[i] as number)}`;
  return `${capital}: ${classShare(d, d.pMean, i)}; most probable ${className(d, d.mode[i] as number)}${unc} ${counts}${out}.`;
}

/** The hovered curve: `Sounding #i, line L` and its value at layer `i`. */
export function curveReadout(d: ExploreRegionContinuous, row: number, line: number | null, l: Pick<PosteriorLayout, "edges" | "isDepth">, i: number): string {
  const index = d.curveIndex[row] as number;
  const at = i >= 0 ? `; ${layerText(l, i)}: ${num(d.curves[row * d.nLayers + i] as number)}` : "";
  return `Sounding #${index}${line === null ? "" : `, line ${line}`}${at}.`;
}

function rangeOf(a: ArrayLike<number>): [number, number] | null {
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = 0; i < a.length; i++) {
    const v = a[i] as number;
    if (!Number.isFinite(v)) continue;
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  return lo <= hi ? [lo, hi] : null;
}

const fromTo = (r: [number, number] | null): string => (r === null ? "no value" : `from ${num(r[0])} to ${num(r[1])}`);

/** The runs of the most probable class with depth: `Sand from 0 to 12 m, Clay from 12 to 40 m`. */
function modeRuns(d: ExploreRegionCategorical, mode: Float32Array, l: Pick<PosteriorLayout, "edges" | "isDepth">): string {
  const runs: string[] = [];
  let start = 0;
  for (let i = 1; i <= d.nLayers; i++) {
    const a = mode[start] as number;
    const b = i < d.nLayers ? (mode[i] as number) : Number.NaN;
    if (i < d.nLayers && (a === b || (Number.isNaN(a) && Number.isNaN(b)))) continue;
    const span = l.isDepth ? `from ${depthNum(l.edges[start] as number)} to ${depthNum(l.edges[i] as number)} m` : start === i - 1 ? `in layer ${start}` : `in layers ${start} to ${i - 1}`;
    runs.push(`${className(d, a)} ${span}`);
    start = i;
  }
  return runs.join(", ");
}

/** The description of the plot (`aria-describedby`, design §7). */
export function posteriorDescription(d: ExploreRegion, l: Pick<PosteriorLayout, "edges" | "isDepth">): string {
  const n = d.meta.n_selected;
  const L = d.nLayers;
  const span = l.isDepth ? `${L} layers from ${depthNum(l.edges[0] as number)} to ${depthNum(l.edges[L] as number)} m` : `${L} layers (depths unknown)`;
  const head = `${formatCount(n)} ${n === 1 ? "sounding" : "soundings"}, ${modelName(d)} ${d.meta.stat === "P" ? "class probability" : d.meta.stat}, ${span}.`;
  const unc = d.unc === null ? "" : ` Posterior uncertainty (${d.meta.unc_source}) p50 ${fromTo(rangeOf(d.unc.p50))}${d.meta.unc_source === "LogStd" ? " decades" : ""}.`;
  if (d.kind === "continuous") {
    const out = d.outside === null ? "" : `; outside p50 ${fromTo(rangeOf(d.outside.value.p50))}`;
    return `${head} Region p50 ${fromTo(rangeOf(d.value.p50))}${out}.${unc}`;
  }
  const out = d.outside === null ? "" : ` Outside the region, most probable class: ${modeRuns(d, d.outside.mode, l)}.`;
  return `${head} Most probable class: ${modeRuns(d, d.mode, l)}.${out}${unc}`;
}

/** Rows of the `Show as table` view (design §7): a header and one row per layer. */
export function posteriorTable(d: ExploreRegion, l: Pick<PosteriorLayout, "edges" | "isDepth">): { head: string[]; rows: string[][] } {
  const depth = (i: number): string => (l.isDepth ? `${depthNum(l.edges[i] as number)}–${depthNum(l.edges[i + 1] as number)}` : String(i));
  const unc = d.unc === null ? [] : [`${uncName(d)} p50`];
  const rows: string[][] = [];
  if (d.kind === "continuous") {
    const head = [l.isDepth ? "Depth (m)" : "Layer", "n with a value", "p5", "p50", "p95", ...unc, ...(d.outside === null ? [] : ["outside p50"])];
    for (let i = 0; i < d.nLayers; i++) {
      rows.push([
        depth(i),
        formatCount(d.nValid[i] as number),
        num(d.value.p5[i] as number),
        num(d.value.p50[i] as number),
        num(d.value.p95[i] as number),
        ...(d.unc === null ? [] : [num(d.unc.p50[i] as number)]),
        ...(d.outside === null ? [] : [num(d.outside.value.p50[i] as number)]),
      ]);
    }
    return { head, rows };
  }
  const head = [l.isDepth ? "Depth (m)" : "Layer", ...d.classes.map((c) => c.name), "most probable class", ...unc, ...(d.outside === null ? [] : ["outside most probable class"])];
  for (let i = 0; i < d.nLayers; i++) {
    rows.push([
      depth(i),
      ...d.classes.map((_, k) => num(d.pMean[k * d.nLayers + i] as number)),
      className(d, d.mode[i] as number),
      ...(d.unc === null ? [] : [num(d.unc.p50[i] as number)]),
      ...(d.outside === null ? [] : [className(d, d.outside.mode[i] as number)]),
    ]);
  }
  return { head, rows };
}
