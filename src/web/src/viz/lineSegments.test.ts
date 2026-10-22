import { describe, expect, it } from "vitest";
import { lineSegments, MAX_JUMP_FACTOR, placeLabel } from "./lineSegments";

const nan = Number.NaN;
const runs = (r: ReturnType<typeof lineSegments>): number[][] => r.runs.map((x) => Array.from(x));
/** Soundings 100 m apart along x. */
const along = (n: number): { x: number[]; y: number[] } => ({ x: Array.from({ length: n }, (_, i) => i * 100), y: Array.from({ length: n }, () => 0) });

describe("lineSegments", () => {
  it("runs through the soundings of the line in file order, ignoring other lines", () => {
    const { x, y } = along(6);
    const r = lineSegments(x, y, [1, 1, 1, 2, 2, 2], 2, 1);
    expect(runs(r)).toEqual([[3, 4, 5]]);
    expect(r.count).toBe(3);
    expect(runs(lineSegments(x, y, [1, 1, 1, 2, 2, 2], 3, 1))).toEqual([]); // no such line
  });

  it("breaks where the line is not contiguous in the file (a revisited segment is not joined)", () => {
    const { x, y } = along(8);
    // line 5 in two flight segments with line 6 between them
    const r = lineSegments(x, y, [5, 5, 5, 6, 6, 5, 5, 5], 5, 1);
    expect(runs(r)).toEqual([[0, 1, 2], [5, 6, 7]]);
    expect(r.count).toBe(6);
  });

  it("is stride-aware: map points are `stride` soundings apart, neighbours on the map stay joined", () => {
    const { x, y } = along(6);
    // with stride 3 each map point is 3 file soundings on; a missing map point between line members is still a gap
    expect(runs(lineSegments(x, y, [7, 7, 8, 7, 7, 7], 7, 3))).toEqual([[0, 1], [3, 4, 5]]);
    expect(runs(lineSegments(x, y, [7, 7, 7, 7, 7, 7], 7, 3))).toEqual([[0, 1, 2, 3, 4, 5]]);
    expect(runs(lineSegments(x, y, [7, 7, 7], 7, 0))).toEqual([[0, 1, 2]]); // a bad stride counts as 1
  });

  it("breaks a jump of more than ten times the median spacing, but not one of exactly that", () => {
    const x = [0, 100, 200, 300, 300 + 100 * MAX_JUMP_FACTOR, 300 + 100 * MAX_JUMP_FACTOR + 100, 5000, 5100];
    const y = Array.from({ length: 8 }, () => 0);
    const r = lineSegments(x, y, [1, 1, 1, 1, 1, 1, 1, 1], 1, 1);
    // median spacing 100: 300 -> 1300 is exactly 10 x (joined), 1400 -> 5000 is far more (broken)
    expect(runs(r)).toEqual([[0, 1, 2, 3, 4, 5], [6, 7]]);
  });

  it("draws a single sounding as a run of one (the view draws a ring)", () => {
    expect(runs(lineSegments([5], [6], [9], 9, 1))).toEqual([[0]]);
    const one = lineSegments([0, 100, 200], [0, 0, 0], [1, 2, 3], 2, 1);
    expect(runs(one)).toEqual([[1]]);
    expect(one.count).toBe(1);
  });

  it("skips soundings without finite coordinates without breaking the line", () => {
    const x = [0, 100, nan, 300, 400];
    const y = [0, 0, 0, 0, nan];
    const r = lineSegments(x, y, [1, 1, 1, 1, 1], 1, 1);
    expect(runs(r)).toEqual([[0, 1, 3]]);
    expect(r.count).toBe(3);
    expect(runs(lineSegments([nan, nan], [1, 2], [1, 1], 1, 1))).toEqual([]);
  });

  it("is fine with duplicate positions and with lines of identical coordinates (median 0)", () => {
    expect(runs(lineSegments([5, 5, 5], [5, 5, 5], [1, 1, 1], 1, 1))).toEqual([[0, 1, 2]]);
  });

  it("does not need the points sorted by line: it follows index order, whatever the line ids do", () => {
    const { x, y } = along(6);
    expect(runs(lineSegments(x, y, [3, 1, 3, 1, 3, 3], 3, 1))).toEqual([[0], [2], [4, 5]]);
  });

  it("handles a line of a million soundings (checked by count)", () => {
    const n = 1_000_000;
    const x = new Float32Array(n);
    const y = new Float32Array(n);
    for (let i = 0; i < n; i++) x[i] = i;
    const r = lineSegments(x, y, new Float32Array(n).fill(4), 4, 1);
    expect(r.count).toBe(n);
    expect(r.runs).toHaveLength(1);
    expect(r.runs[0]?.length).toBe(n);
  });
});

describe("placeLabel", () => {
  const W = 400;
  const H = 300;
  it("puts the box right of and above the anchor by default", () => {
    expect(placeLabel(100, 100, 60, 12, W, H, 10, 10)).toEqual({ x: 110, y: 78 });
  });

  it("flips to the left near the right edge and below near the top", () => {
    expect(placeLabel(380, 100, 60, 12, W, H, 10, 10).x).toBe(310); // 380 - 10 - 60
    expect(placeLabel(100, 5, 60, 12, W, H, 10, 10).y).toBe(15); // below the anchor
  });

  it("can sit below the anchor (the line tag, so it never covers the focus label) and flips above near the bottom", () => {
    expect(placeLabel(100, 100, 60, 12, W, H, 10, 10, 2, true)).toEqual({ x: 110, y: 110 });
    expect(placeLabel(100, 295, 60, 12, W, H, 10, 10, 2, true).y).toBe(273); // 295 - 10 - 12
  });

  it("keeps the box inside the canvas in every corner, even when it cannot fit", () => {
    for (const [ax, ay] of [[0, 0], [W, 0], [0, H], [W, H], [-50, -50], [500, 500]] as const) {
      const p = placeLabel(ax, ay, 60, 12, W, H);
      expect(p.x).toBeGreaterThanOrEqual(2);
      expect(p.y).toBeGreaterThanOrEqual(2);
      expect(p.x + 60).toBeLessThanOrEqual(W - 2);
      expect(p.y + 12).toBeLessThanOrEqual(H - 2);
    }
    expect(placeLabel(10, 10, 500, 12, 100, 100).x).toBe(2); // wider than the canvas: pinned to the left edge
  });
});
