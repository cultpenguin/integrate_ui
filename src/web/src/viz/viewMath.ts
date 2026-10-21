// Pan / zoom arithmetic of the map. World coordinates are metres relative to an origin (the data
// minimum), y up; the screen is in CSS pixels, y down. `scale` is CSS pixels per metre.

export interface View {
  cx: number;
  cy: number;
  scale: number;
}

export interface Bounds {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

/** Bounds of the points with finite coordinates, or `null` when there are none. */
export function boundsOf(x: ArrayLike<number>, y: ArrayLike<number>): Bounds | null {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < x.length; i++) {
    const px = x[i] as number;
    const py = y[i] as number;
    if (!Number.isFinite(px) || !Number.isFinite(py)) continue;
    if (px < minX) minX = px;
    if (px > maxX) maxX = px;
    if (py < minY) minY = py;
    if (py > maxY) maxY = py;
  }
  return minX > maxX ? null : { minX, maxX, minY, maxY };
}

/** The view that shows all of `b` with a margin (fraction of the viewport). */
export function fitView(b: Bounds, w: number, h: number, margin = 0.06): View {
  const spanX = Math.max(b.maxX - b.minX, 1e-6);
  const spanY = Math.max(b.maxY - b.minY, 1e-6);
  const usableW = Math.max(w * (1 - 2 * margin), 1);
  const usableH = Math.max(h * (1 - 2 * margin), 1);
  // A single point (zero span) would give an infinite scale: cap at 1 px per decimetre.
  const scale = Math.min(usableW / spanX, usableH / spanY, 10);
  return { cx: (b.minX + b.maxX) / 2, cy: (b.minY + b.maxY) / 2, scale };
}

export const MIN_ZOOM = 0.25; // relative to the fit scale
export const MAX_ZOOM = 5000;

export function clampScale(scale: number, fitScale: number): number {
  return Math.min(Math.max(scale, fitScale * MIN_ZOOM), fitScale * MAX_ZOOM);
}

export function toScreen(v: View, wx: number, wy: number, w: number, h: number): [number, number] {
  return [w / 2 + (wx - v.cx) * v.scale, h / 2 - (wy - v.cy) * v.scale];
}

export function toWorld(v: View, px: number, py: number, w: number, h: number): [number, number] {
  return [v.cx + (px - w / 2) / v.scale, v.cy - (py - h / 2) / v.scale];
}

/** Zoom by `factor` keeping the world point under screen position (px, py) fixed. */
export function zoomAt(v: View, factor: number, px: number, py: number, w: number, h: number, fitScale: number): View {
  if (!Number.isFinite(factor) || factor <= 0) return v;
  const scale = clampScale(v.scale * factor, fitScale);
  const [wx, wy] = toWorld(v, px, py, w, h);
  return { cx: wx - (px - w / 2) / scale, cy: wy + (py - h / 2) / scale, scale };
}

/** Dragging the content by (dx, dy) CSS pixels. */
export function panBy(v: View, dx: number, dy: number): View {
  return { cx: v.cx - dx / v.scale, cy: v.cy + dy / v.scale, scale: v.scale };
}

/** Length (metres) of a 1, 2 or 5 x 10^k scale bar not longer than `maxPx` CSS pixels. */
export function scaleBarMetres(scale: number, maxPx: number): number {
  const maxM = maxPx / scale;
  if (!(maxM > 0) || !Number.isFinite(maxM)) return 0;
  const mag = 10 ** Math.floor(Math.log10(maxM));
  for (const m of [5, 2, 1]) if (m * mag <= maxM) return m * mag;
  return mag;
}
