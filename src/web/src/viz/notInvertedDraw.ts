// Drawing "not inverted in this run" (docs/design/inversion-rejection.md §8), tokens only and never colour alone:
//   map point     -> hollow ring, 1.5 px `--color-text-muted`, no fill, the data points' radius, BENEATH the inverted
//                    points (the point itself gets alpha 0, so the renderer draws nothing there)
//   section cells -> hatch: `--color-surface` with 1 px `--color-text-muted` lines at 45 degrees, 6 px apart
// Distinct from a NaN value of an inverted sounding (solid `--color-text-muted`) and from a gap (transparent).
import { POINT_CSS_PX } from "./webglPoints";
import type { View } from "./viewMath";

/** Ring stroke width (CSS px). */
export const RING_LINE_PX = 1.5;
/** Ring radius (CSS px, to the middle of the stroke): the data points' radius. */
export const RING_RADIUS_PX = POINT_CSS_PX / 2;
/** Hatch: line width and spacing between lines, measured across them (CSS px). */
export const HATCH_LINE_PX = 1;
export const HATCH_SPACING_PX = 6;

/** Alpha 0 for every point of `mask` (in place): the renderer then draws nothing there. */
export function hideMasked(rgba: Uint8Array, mask: Uint8Array | null): void {
  if (mask === null) return;
  const n = Math.min(mask.length, rgba.length >> 2);
  for (let p = 0; p < n; p++) if (mask[p] === 1) rgba[4 * p + 3] = 0;
}

/**
 * The rings of the points `points` (map point indices) at origin-subtracted world coordinates `wx`, `wy`, on a
 * `w` x `h` (CSS px) canvas whose transform is already set to the device pixel ratio. With a `region` (one byte per
 * point), rings outside it are drawn at `dimAlpha` (0..255) like the dimmed points. Off-screen rings are skipped; one
 * path per pass.
 */
export function drawNotInvertedRings(
  ctx: CanvasRenderingContext2D,
  points: Int32Array,
  wx: Float32Array,
  wy: Float32Array,
  view: View,
  w: number,
  h: number,
  colour: string,
  region: Uint8Array | null = null,
  dimAlpha = 255,
): number {
  const r = RING_RADIUS_PX;
  const pad = r + RING_LINE_PX;
  ctx.save();
  ctx.strokeStyle = colour;
  ctx.lineWidth = RING_LINE_PX;
  let drawn = 0;
  for (const bright of region === null ? [true] : [false, true]) {
    ctx.globalAlpha = bright ? 1 : dimAlpha / 255;
    ctx.beginPath();
    let any = false;
    for (let k = 0; k < points.length; k++) {
      const p = points[k] as number;
      if (region !== null && (region[p] === 1) !== bright) continue;
      const x = wx[p] as number;
      const y = wy[p] as number;
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      const px = w / 2 + (x - view.cx) * view.scale;
      const py = h / 2 - (y - view.cy) * view.scale;
      if (px < -pad || px > w + pad || py < -pad || py > h + pad) continue;
      ctx.moveTo(px + r, py);
      ctx.arc(px, py, r, 0, 2 * Math.PI);
      any = true;
      drawn++;
    }
    if (any) ctx.stroke();
  }
  ctx.restore();
  return drawn;
}

/** The hatch of the section raster: device-pixel period and line width across the diagonal `x + y`. */
export interface Hatch {
  /** One byte per ROW of the section array (1: hatched). */
  readonly rows: Uint8Array;
  readonly surface: readonly [number, number, number];
  readonly line: readonly [number, number, number];
  /** Device pixels per CSS pixel. */
  readonly dpr: number;
}

/**
 * Whether device pixel (x, y) lies on a hatch line: lines `x + y = const` (45 degrees on screen) every
 * `HATCH_SPACING_PX` measured across them, `HATCH_LINE_PX` wide. Anchored to the plot, so neighbouring hatched columns
 * join up.
 */
export function onHatchLine(x: number, y: number, dpr: number): boolean {
  const period = HATCH_SPACING_PX * dpr * Math.SQRT2;
  const width = HATCH_LINE_PX * dpr * Math.SQRT2;
  const t = (x + y) % period;
  return t < width;
}
