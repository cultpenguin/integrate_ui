// Arrow-key stepping through the soundings of a map (plan "Data browser"). Arrows move in their SCREEN direction. The
// main axis of the focus sounding's flight line decides which pair steps along it: a line that runs more east-west
// than north-south there is followed with Left / Right (Up / Down jump to the nearest sounding of another line in that
// direction), a north-south line with Up / Down (Left / Right jump across). Page Up / Page Down step 100 along the line, Home / End go to
// its ends; Shift makes an along-line step 10. Pure functions on the map's arrays (map points, not file indices:
// point i is file sounding i * stride); no drawing, no DOM.
import type { MapArray } from "./arrays";

export type StepKey = "ArrowLeft" | "ArrowRight" | "ArrowUp" | "ArrowDown" | "PageUp" | "PageDown" | "Home" | "End";
export const STEP_KEYS: readonly StepKey[] = ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End"];
export const isStepKey = (key: string): key is StepKey => (STEP_KEYS as readonly string[]).includes(key);

/** A sounding of another line counts as "in that direction" within +-60 degrees of the arrow. */
const ACROSS_COS = 0.5;
export const SHIFT_STEP = 10;
export const PAGE_STEP = 100;

export interface StepIndex {
  /** Map points of each line in file order (points without a finite LINE form one sequence, key NaN). */
  readonly lines: Map<number, Int32Array>;
  /** Position of each point inside its line's sequence. */
  readonly position: Int32Array;
  /** The line key of each point. */
  readonly key: Float64Array;
}

export function buildStepIndex(map: MapArray): StepIndex {
  const n = map.n;
  const key = new Float64Array(n);
  const counts = new Map<number, number>();
  for (let i = 0; i < n; i++) {
    const v = map.line[i] as number;
    const k = Number.isFinite(v) ? v : Number.NaN;
    key[i] = k;
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  const lines = new Map<number, Int32Array>();
  const fill = new Map<number, number>();
  for (const [k, c] of counts) {
    lines.set(k, new Int32Array(c));
    fill.set(k, 0);
  }
  const position = new Int32Array(n);
  for (let i = 0; i < n; i++) {
    const k = key[i] as number;
    const at = fill.get(k) as number;
    (lines.get(k) as Int32Array)[at] = i;
    position[i] = at;
    fill.set(k, at + 1);
  }
  return { lines, position, key };
}

const finitePoint = (map: MapArray, i: number): boolean => Number.isFinite(map.x[i] as number) && Number.isFinite(map.y[i] as number);

/** Unit direction of the line at point `p` (next minus previous neighbour in the line), or null (one point, no coordinates). */
export function lineDirection(map: MapArray, idx: StepIndex, p: number): [number, number] | null {
  const seq = idx.lines.get(idx.key[p] as number);
  if (seq === undefined || seq.length < 2) return null;
  const at = idx.position[p] as number;
  const a = seq[Math.max(0, at - 1)] as number;
  const b = seq[Math.min(seq.length - 1, at + 1)] as number;
  if (!finitePoint(map, a) || !finitePoint(map, b)) return null;
  const dx = (map.x[b] as number) - (map.x[a] as number);
  const dy = (map.y[b] as number) - (map.y[a] as number);
  const len = Math.hypot(dx, dy);
  return len > 0 ? [dx / len, dy / len] : null;
}

/** `delta` steps along the line of point `p` (clamped to the line's ends). */
export function stepAlong(idx: StepIndex, p: number, delta: number): number {
  const seq = idx.lines.get(idx.key[p] as number);
  if (seq === undefined) return p;
  const at = Math.max(0, Math.min(seq.length - 1, (idx.position[p] as number) + delta));
  return seq[at] as number;
}

/**
 * The nearest point of ANOTHER line (any other point when the map has no lines) within +-60 degrees of the unit
 * direction `(ux, uy)` from point `p`; `p` itself when there is none. Linear in the number of points (about a
 * millisecond for 10^5 points: once per key press).
 */
export function stepAcross(map: MapArray, idx: StepIndex, p: number, ux: number, uy: number): number {
  if (!finitePoint(map, p)) return p;
  const px = map.x[p] as number;
  const py = map.y[p] as number;
  const own = idx.key[p] as number;
  const noLines = idx.lines.size === 1 && Number.isNaN(own);
  let best = p;
  let bestD = Infinity;
  for (let i = 0; i < map.n; i++) {
    if (i === p || (!noLines && Object.is(idx.key[i], own))) continue;
    const dx = (map.x[i] as number) - px;
    const dy = (map.y[i] as number) - py;
    const d = Math.hypot(dx, dy);
    if (!(d > 0) || d >= bestD) continue;
    if ((dx * ux + dy * uy) / d < ACROSS_COS) continue;
    best = i;
    bestD = d;
  }
  return best;
}

const ARROWS: Record<"ArrowLeft" | "ArrowRight" | "ArrowUp" | "ArrowDown", [number, number]> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, 1], // map y grows to the north, the top of the screen
  ArrowDown: [0, -1],
};

/** The map point to focus after `key` from point `p` (`shift`: an along-line arrow step is 10). */
export function stepFor(map: MapArray, idx: StepIndex, p: number, key: StepKey, shift = false): number {
  if (p < 0 || p >= map.n) return p;
  switch (key) {
    case "PageUp":
      return stepAlong(idx, p, -PAGE_STEP);
    case "PageDown":
      return stepAlong(idx, p, PAGE_STEP);
    case "Home":
      return stepAlong(idx, p, -Number.MAX_SAFE_INTEGER);
    case "End":
      return stepAlong(idx, p, Number.MAX_SAFE_INTEGER);
    default: {
      const [ux, uy] = ARROWS[key];
      const dir = lineDirection(map, idx, p);
      const c = dir === null ? 0 : dir[0] * ux + dir[1] * uy; // component of the line along the arrow
      const across = dir === null ? 1 : Math.abs(dir[0] * uy - dir[1] * ux); // and across it
      if (c !== 0 && Math.abs(c) >= across) return stepAlong(idx, p, Math.sign(c) * (shift ? SHIFT_STEP : 1));
      return stepAcross(map, idx, p, ux, uy);
    }
  }
}
