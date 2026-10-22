// Where the selected LINE runs on the map: the polylines through its soundings in file order, broken wherever
// joining two neighbours would draw a segment that was not flown (a gap in the file order, or a jump much longer
// than the usual spacing), plus the placement of a text label that must stay inside the canvas.

export interface LineSegments {
  /** Point indices of each polyline, in file order; a run of one point is a single sounding (draw a ring). */
  runs: Uint32Array[];
  /** Soundings of the line with finite coordinates (what is drawn). */
  count: number;
}

/** A jump longer than this many times the median spacing of neighbouring soundings ends the polyline. */
export const MAX_JUMP_FACTOR = 10;

/**
 * Runs of the soundings with `lineIds[i] === lineId` (NaN coordinates are skipped, input order does not matter: the
 * points are visited in index order, which is file order). Map point i is file sounding `i * stride`; consecutive
 * soundings of the line are `stride` apart in the file, so any larger file-index gap means other soundings (another
 * line, or a flight segment visited later) lie between them and the polyline is broken there. A sounding without
 * finite coordinates does not break the line (it is skipped) as long as the line members stay consecutive.
 * Also broken where the distance to the previous drawn sounding exceeds MAX_JUMP_FACTOR times the median distance
 * between index-neighbours of the line.
 */
export function lineSegments(x: ArrayLike<number>, y: ArrayLike<number>, lineIds: ArrayLike<number>, lineId: number, stride: number): LineSegments {
  const n = Math.min(x.length, y.length, lineIds.length);
  const step = Number.isInteger(stride) && stride >= 1 ? stride : 1;
  // pass 1: members and the spacing of neighbours (file index gap of exactly one stride)
  const spacing: number[] = [];
  let prevMember = -1;
  let prevDrawn = -1;
  for (let i = 0; i < n; i++) {
    if (lineIds[i] !== lineId) continue;
    const ok = Number.isFinite(x[i] as number) && Number.isFinite(y[i] as number);
    if (ok && prevDrawn >= 0 && prevMember === prevDrawn && (i - prevDrawn) * step === step) {
      spacing.push(Math.hypot((x[i] as number) - (x[prevDrawn] as number), (y[i] as number) - (y[prevDrawn] as number)));
    }
    if (ok) prevDrawn = i;
    prevMember = i;
  }
  let limit = Infinity;
  if (spacing.length > 0) {
    const sorted = Float64Array.from(spacing).sort();
    const mid = sorted.length >> 1;
    const median = sorted.length % 2 === 1 ? (sorted[mid] as number) : ((sorted[mid - 1] as number) + (sorted[mid] as number)) / 2;
    if (median > 0) limit = median * MAX_JUMP_FACTOR;
  }
  // pass 2: the runs
  const runs: Uint32Array[] = [];
  let current: number[] = [];
  let count = 0;
  const flush = (): void => {
    if (current.length > 0) runs.push(Uint32Array.from(current));
    current = [];
  };
  prevMember = -1;
  prevDrawn = -1;
  for (let i = 0; i < n; i++) {
    if (lineIds[i] !== lineId) continue;
    if (prevMember >= 0 && (i - prevMember) * step > step) flush(); // other soundings lie between: a separate segment
    prevMember = i;
    const px = x[i] as number;
    const py = y[i] as number;
    if (!Number.isFinite(px) || !Number.isFinite(py)) continue;
    if (prevDrawn >= 0 && current.length > 0 && Math.hypot(px - (x[prevDrawn] as number), py - (y[prevDrawn] as number)) > limit) flush();
    current.push(i);
    prevDrawn = i;
    count++;
  }
  flush();
  return { runs, count };
}

/**
 * Top-left corner of a text box (`tw` x `th`) placed next to the anchor (ax, ay) inside a `w` x `h` canvas: right of the
 * anchor and above it (below it when `below`), `dx` and `dy` away; flipped to the left when it would cross the right
 * edge and to the other vertical side when it would cross the top or bottom; then clamped inside the canvas.
 */
export function placeLabel(ax: number, ay: number, tw: number, th: number, w: number, h: number, dx = 10, dy = 10, pad = 2, below = false): { x: number; y: number } {
  let x = ax + dx;
  if (x + tw > w - pad) x = ax - dx - tw;
  let y = below ? ay + dy : ay - dy - th;
  if (below && y + th > h - pad) y = ay - dy - th;
  else if (!below && y < pad) y = ay + dy;
  return { x: Math.max(pad, Math.min(x, w - tw - pad)), y: Math.max(pad, Math.min(y, h - th - pad)) };
}
