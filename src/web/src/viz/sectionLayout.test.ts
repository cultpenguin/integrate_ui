import { describe, expect, it } from "vitest";
import { axisFromCentres, axisMax, axisMin, cellAt, cellToPixel, pixelToCell } from "./sectionLayout";

describe("section axes", () => {
  it("lays columns out by distance and maps pixel to column and back", () => {
    const axis = axisFromCentres([0, 10, 30, 40], false);
    expect(axis.uniform).toBe(false);
    expect(axisMin(axis)).toBe(-5);
    expect(axisMax(axis)).toBe(45);
    const w = 500; // 10 px per metre
    expect(pixelToCell(axis, 0, w)).toBe(0);
    expect(pixelToCell(axis, 99, w)).toBe(0); // edge between columns 0 and 1 is at distance 5 m = pixel 100
    expect(pixelToCell(axis, 101, w)).toBe(1);
    expect(pixelToCell(axis, 200, w)).toBe(1);
    expect(pixelToCell(axis, 300, w)).toBe(2);
    expect(pixelToCell(axis, 499, w)).toBe(3);
    expect(pixelToCell(axis, 500, w)).toBe(-1);
    expect(pixelToCell(axis, -1, w)).toBe(-1);
    for (let i = 0; i < 4; i++) expect(pixelToCell(axis, cellToPixel(axis, i, w), w)).toBe(i);
  });

  it("falls back to one cell per index when positions are unusable", () => {
    for (const bad of [[3, 2, 1], [5, 5, 5], [0, Number.NaN, 2]]) {
      const axis = axisFromCentres(bad, false);
      expect(axis.uniform).toBe(true);
      expect(pixelToCell(axis, 0, 300)).toBe(0);
      expect(pixelToCell(axis, 299, 300)).toBe(2);
    }
  });

  it("skips zero-width cells of duplicate distances but keeps them reachable by index", () => {
    const axis = axisFromCentres([0, 10, 10, 20], false);
    expect(axis.uniform).toBe(false);
    const hit = new Set([0, 1, 2, 3].map((i) => pixelToCell(axis, cellToPixel(axis, i, 400), 400)));
    expect(hit.has(0)).toBe(true);
    expect(hit.has(3)).toBe(true);
    expect(cellAt(axis, 1e9)).toBe(-1);
  });

  it("a single sounding fills the plot; strict axes reject repeated depths; depth floor at 0", () => {
    const one = axisFromCentres([42], false);
    expect(pixelToCell(one, 10, 100)).toBe(0);
    expect(cellToPixel(one, 0, 100)).toBe(50);
    expect(axisFromCentres([1, 1, 2], true).uniform).toBe(true);
    const depth = axisFromCentres([0, 2, 6], true, 0);
    expect(axisMin(depth)).toBe(0);
    expect(axisMax(depth)).toBe(8);
  });

  it("empty input is harmless", () => {
    const axis = axisFromCentres([], false);
    expect(pixelToCell(axis, 5, 100)).toBe(-1);
  });
});
