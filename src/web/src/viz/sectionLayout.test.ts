import { describe, expect, it } from "vitest";
import {
  axisFromCentres,
  axisMax,
  axisMin,
  cellAt,
  cellAtPixel,
  cellCorners,
  cellToPixel,
  geometryColumnAt,
  layerAtDepth,
  pixelToCell,
  rasterGeometry,
  sectionGeometry,
  surfaceAt,
  type SectionGeometryInput,
} from "./sectionLayout";

const NO = 0xffff;
/** LUT whose entry k is (k, 0, 0): the red channel of a pixel is its colour index. */
const IDENTITY_LUT = (() => {
  const out = new Uint8Array(4 * 256);
  for (let k = 0; k < 256; k++) {
    out[4 * k] = k;
    out[4 * k + 3] = 255;
  }
  return out;
})();
/** Index of row r, layer l: 10 r + l + 1 (so 0 never appears and every cell is told apart). */
const cellIndices = (n: number, L: number): Uint16Array => Uint16Array.from({ length: n * L }, (_, k) => 10 * Math.floor(k / L) + (k % L) + 1);

function raster(input: SectionGeometryInput, w: number, h: number, indices?: Uint16Array) {
  const g = sectionGeometry(input);
  const out = new Uint8ClampedArray(4 * w * h);
  rasterGeometry(g, indices ?? cellIndices(input.n, input.nLayers), NO, IDENTITY_LUT, [200, 201, 202], w, h, out);
  const px = (x: number, y: number): number[] => Array.from(out.slice(4 * (y * w + x), 4 * (y * w + x) + 4));
  return { g, px };
}

// three soundings at 0, 10 and 30 m; the terrain falls from 100 to 90 m, then rises to 95 m; tops at 0, 2 and 6 m
const TERRAIN: SectionGeometryInput = {
  n: 3,
  nLayers: 3,
  position: [0, 10, 30],
  elevation: [100, 90, 95],
  z: [0, 2, 6],
  gapThreshold: null,
};

describe("section geometry against elevation (explore-profile.md §4)", () => {
  it("places columns a_j -> a_{j+1}, the last one the median spacing wide and flat, the last layer as thick as the one above", () => {
    const g = sectionGeometry(TERRAIN);
    expect(g.mode).toBe("elevation");
    expect(Array.from(g.edges)).toEqual([0, 10, 30, 45]); // median of 10 and 20
    expect(Array.from(g.surface)).toEqual([100, 90, 95, 95]);
    expect(Array.from(g.zEdges)).toEqual([0, 2, 6, 10]);
    // cell tops and bottoms are linear between the two soundings: ELEVATION - z on each side
    expect(cellCorners(g, 0, 1)).toEqual([
      [0, 98],
      [10, 88],
      [10, 84],
      [0, 94],
    ]);
    expect(cellCorners(g, 2, 0)).toEqual([
      [30, 95],
      [45, 95],
      [45, 93],
      [30, 93],
    ]);
    // y range: max E to min(E - bottom), on nice ticks
    expect([g.yTop, g.yBottom]).toEqual([100, 80]);
    expect(surfaceAt(g, 0, 5)).toBe(95);
    expect(layerAtDepth(g, 2)).toBe(1);
    expect(layerAtDepth(g, 10)).toBe(2);
    expect(layerAtDepth(g, 10.5)).toBe(-1);
    expect(layerAtDepth(g, -0.1)).toBe(-1);
  });

  it("rasters each pixel column against the interpolated surface (the quad geometry)", () => {
    // 45 px for 45 m, 20 px for 80..100 m: 1 px per metre both ways
    const { px } = raster(TERRAIN, 45, 20);
    // pixel column 4 (x = 4.5 m): surface 100 - 0.45 * 10 = 95.5 m
    expect(px(4, 0)[3]).toBe(0); // 99.5 m: above the surface
    expect(px(4, 3)[3]).toBe(0); // 96.5 m: still above the surface
    expect(px(4, 5)[0]).toBe(1); // 94.5 m, depth 1: layer 0 of row 0
    expect(px(4, 8)[0]).toBe(2); // 91.5 m, depth 4: layer 1
    expect(px(4, 12)[0]).toBe(3); // 87.5 m, depth 8: layer 2
    expect(px(4, 15)[3]).toBe(0); // 84.5 m, depth 11: below the last layer
    // pixel column 20 (x = 20.5 m, second column): surface 90 + 0.525 * 5 = 92.625 m
    expect(px(20, 8)[0]).toBe(11); // 91.5 m, depth 1.1: row 1, layer 0
    expect(px(20, 10)[0]).toBe(12); // 89.5 m, depth 3.1: layer 1
    // the last column is flat at 95 m
    expect(px(40, 6)[0]).toBe(21); // 93.5 m, depth 1.5
    expect(px(40, 7)[0]).toBe(22); // 92.5 m, depth 2.5
  });

  it("blanks gap columns (transparent) but paints no-data cells with the no-data colour", () => {
    const input: SectionGeometryInput = { n: 4, nLayers: 1, position: [0, 10, 200, 210], elevation: [0, 0, 0, 0], z: [0], gapThreshold: 100 };
    const indices = Uint16Array.from([5, NO, 7, 8]);
    const { g, px } = raster(input, 220, 10, indices);
    expect(Array.from(g.gap)).toEqual([0, 1, 0, 0]);
    expect(g.gapCount).toBe(1);
    expect(px(5, 5)[0]).toBe(5);
    expect(px(100, 5)).toEqual([0, 0, 0, 0]); // the gap: transparent, the panel shows through
    expect(px(205, 5)).toEqual([7, 0, 0, 255]);
    expect(cellAtPixel(g, 100, 5, 220, 10)).toBeNull();
    expect(cellAtPixel(g, 205, 5, 220, 10)).toEqual({ column: 2, layer: 0 });
    // the column before the gap with no data: no-data colour, not transparent
    const nd = raster({ ...input, gapThreshold: null }, 220, 10, indices);
    expect(nd.g.gapCount).toBe(0);
    expect(nd.px(100, 5)).toEqual([200, 201, 202, 255]);
    // the threshold is on the active axis: a wider threshold has no gap
    expect(sectionGeometry({ ...input, gapThreshold: 500 }).gapCount).toBe(0);
  });

  it("sorts the columns by the active axis (stable) and maps both ways", () => {
    const g = sectionGeometry({ ...TERRAIN, position: [30, 10, 20] });
    expect(Array.from(g.order)).toEqual([1, 2, 0]);
    expect(Array.from(g.rank)).toEqual([2, 0, 1]);
    expect(Array.from(g.edges)).toEqual([10, 20, 30, 40]);
    expect(Array.from(g.surface)).toEqual([90, 95, 100, 100]); // elevations follow the rows
    const ties = sectionGeometry({ ...TERRAIN, position: [5, 5, 1] });
    expect(Array.from(ties.order)).toEqual([2, 0, 1]); // equal positions keep the array's (distance) order
    // equal positions: a zero-width column, skipped by the pointer, kept in the order
    expect(Array.from(ties.edges)).toEqual([1, 5, 5, 9]);
    expect(geometryColumnAt(ties, 5)).toBe(2);
    expect(geometryColumnAt(ties, 3)).toBe(0);
    expect(geometryColumnAt(ties, 9.5)).toBe(-1);
  });

  it("falls back to depth when an ELEVATION is missing, and to one row per layer without depths", () => {
    const depth = sectionGeometry({ ...TERRAIN, elevation: [100, Number.NaN, 95] });
    expect(depth.mode).toBe("depth");
    expect(depth.missingElevation).toBe(1);
    expect(Array.from(depth.surface)).toEqual([0, 0, 0, 0]);
    expect([depth.yTop, depth.yBottom]).toEqual([0, -10]);
    const layers = sectionGeometry({ ...TERRAIN, z: null });
    expect(layers.mode).toBe("layers");
    expect(Array.from(layers.zEdges)).toEqual([-0.5, 0.5, 1.5, 2.5]);
    expect([layers.yTop, layers.yBottom]).toEqual([0.5, -2.5]);
    expect(sectionGeometry({ ...TERRAIN, z: [0, 2, 2] }).mode).toBe("layers"); // not increasing
  });

  it("draws one sounding as a single column 1 m wide; one layer is 1 m thick; unusable positions are one column each", () => {
    const one = sectionGeometry({ n: 1, nLayers: 1, position: [42], elevation: [10], z: [3], gapThreshold: 100 });
    expect(Array.from(one.edges)).toEqual([42, 43]);
    expect(one.lastWidth).toBe(1);
    expect(Array.from(one.zEdges)).toEqual([3, 4]);
    const odd = sectionGeometry({ ...TERRAIN, position: [0, Number.NaN, 2], gapThreshold: 1 });
    expect(odd.positionsUsable).toBe(false);
    expect(Array.from(odd.order)).toEqual([0, 1, 2]);
    expect(Array.from(odd.edges)).toEqual([0, 1, 2, 3]);
    expect(odd.gapCount).toBe(0);
    const empty = sectionGeometry({ n: 0, nLayers: 2, position: [], elevation: [], z: [0, 1], gapThreshold: 100 });
    expect(empty.n).toBe(0);
    expect(geometryColumnAt(empty, 0)).toBe(-1);
  });

  it("rasters 5,000 columns x 50 layers well inside the budget", () => {
    const n = 5000;
    const L = 50;
    const input: SectionGeometryInput = {
      n,
      nLayers: L,
      position: Float64Array.from({ length: n }, (_, i) => i * 10),
      elevation: Float64Array.from({ length: n }, (_, i) => 50 + 10 * Math.sin(i / 100)),
      z: Array.from({ length: L }, (_, l) => l * 2),
      gapThreshold: 100,
    };
    const indices = new Uint16Array(n * L).fill(3);
    const g = sectionGeometry(input);
    const w = 1600;
    const h = 600;
    const out = new Uint8ClampedArray(4 * w * h);
    const t0 = performance.now();
    rasterGeometry(g, indices, NO, IDENTITY_LUT, [0, 0, 0], w, h, out);
    const ms = performance.now() - t0;
    expect(ms).toBeLessThan(1000); // the budget is 100 ms in a browser; loose here for slow CI machines
  });
});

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
