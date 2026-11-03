import { describe, expect, it } from "vitest";
import type { MapArray, MapMeta } from "./arrays";
import { buildStepIndex, stepAcross, stepAlong, stepFor } from "./stepFocus";

/** Three east-west lines (y = 0, 100, 200) of 5 soundings, flown alternately east and west, plus a north-south line. */
function grid(): MapArray {
  const x: number[] = [];
  const y: number[] = [];
  const line: number[] = [];
  for (let l = 0; l < 3; l++) {
    for (let k = 0; k < 5; k++) {
      x.push(l % 2 === 0 ? 10 * k : 40 - 10 * k);
      y.push(100 * l);
      line.push(l + 1);
    }
  }
  for (let k = 0; k < 4; k++) {
    x.push(500);
    y.push(50 * k);
    line.push(9);
  }
  const n = x.length;
  return {
    meta: { stride: 1, nTotal: n } as unknown as MapMeta,
    n,
    x: Float32Array.from(x),
    y: Float32Array.from(y),
    value: new Float32Array(n),
    line: Float32Array.from(line),
  };
}

describe("stepFocus", () => {
  const map = grid();
  const idx = buildStepIndex(map);

  it("indexes each line in file order", () => {
    expect(Array.from(idx.lines.get(2) ?? [])).toEqual([5, 6, 7, 8, 9]);
    expect(idx.position[7]).toBe(2);
  });

  it("steps along a line and stops at its ends", () => {
    expect(stepAlong(idx, 2, 1)).toBe(3);
    expect(stepAlong(idx, 4, 1)).toBe(4);
    expect(stepAlong(idx, 1, -5)).toBe(0);
  });

  it("follows the screen direction along a line, whichever way it was flown", () => {
    // line 1 is flown east: right is the next sounding; line 2 is flown west: right is the previous one
    expect(stepFor(map, idx, 2, "ArrowRight")).toBe(3);
    expect(stepFor(map, idx, 7, "ArrowRight")).toBe(6);
    expect(stepFor(map, idx, 7, "ArrowLeft")).toBe(8);
  });

  it("jumps to the nearest sounding of another line across the line", () => {
    expect(stepFor(map, idx, 2, "ArrowUp")).toBe(7); // (20, 0) -> (20, 100) on line 2
    expect(stepFor(map, idx, 7, "ArrowUp")).toBe(12);
    expect(stepFor(map, idx, 7, "ArrowDown")).toBe(2);
    expect(stepFor(map, idx, 12, "ArrowUp")).toBe(12); // nothing further north within 60 degrees
  });

  it("steps along a north-south line with up and down", () => {
    expect(stepFor(map, idx, 16, "ArrowUp")).toBe(17);
    expect(stepFor(map, idx, 16, "ArrowDown")).toBe(15);
  });

  it("a diagonal line is followed by the pair of arrows of its main axis only", () => {
    const n = 6;
    const diag: MapArray = {
      meta: { stride: 1, nTotal: n } as unknown as MapMeta,
      n,
      // line 1 runs north-west (more north than west), line 2 lies to its east
      x: Float32Array.from([0, -4, -8, 50, 50, 50]),
      y: Float32Array.from([0, 6, 12, 0, 6, 12]),
      value: new Float32Array(n),
      line: Float32Array.from([1, 1, 1, 2, 2, 2]),
    };
    const di = buildStepIndex(diag);
    expect(stepFor(diag, di, 1, "ArrowUp")).toBe(2);
    expect(stepFor(diag, di, 1, "ArrowDown")).toBe(0);
    expect(stepFor(diag, di, 1, "ArrowRight")).toBe(4);
    expect(stepFor(diag, di, 1, "ArrowLeft")).toBe(1); // nothing to the west
  });

  it("Shift steps 10, Home and End go to the ends", () => {
    expect(stepFor(map, idx, 0, "ArrowRight", true)).toBe(4);
    expect(stepFor(map, idx, 7, "Home")).toBe(5);
    expect(stepFor(map, idx, 7, "End")).toBe(9);
    expect(stepFor(map, idx, 7, "PageDown")).toBe(9);
  });

  it("without lines every point is one sequence and across picks any point in the direction", () => {
    const flat = { ...map, line: new Float32Array(map.n).fill(Number.NaN) };
    const fi = buildStepIndex(flat);
    expect(fi.lines.size).toBe(1);
    expect(stepAcross(flat, fi, 2, 0, 1)).toBe(7);
  });
});
