import { describe, expect, it } from "vitest";
import { rampLut } from "../testUtils";
import { defaultVoronoi3dView, rebaseVoronoi3dView, sliceSliderSpec, thresholdExtent, thresholdSliderScale, voronoi3dColour, voronoi3dColourIndex } from "./colour";
import { makeVoronoi, square } from "./testFixtures";

const LUT = rampLut();

describe("voronoi3dColourIndex", () => {
  it("maps linearly with floor(t * 256), clamped to 0..255", () => {
    const m = { clim: [0, 256], log: false };
    expect(voronoi3dColourIndex(m, 0)).toBe(0);
    expect(voronoi3dColourIndex(m, 0.999)).toBe(0);
    expect(voronoi3dColourIndex(m, 1)).toBe(1);
    expect(voronoi3dColourIndex(m, 128.5)).toBe(128);
    expect(voronoi3dColourIndex(m, 256)).toBe(255);
    expect(voronoi3dColourIndex(m, 1e9)).toBe(255);
    expect(voronoi3dColourIndex(m, -5)).toBe(0);
    expect(voronoi3dColourIndex(m, Number.NaN)).toBe(-1);
    expect(voronoi3dColourIndex(m, Number.POSITIVE_INFINITY)).toBe(-1);
  });

  it("maps in log10 when log", () => {
    const m = { clim: [1, 10000], log: true };
    expect(voronoi3dColourIndex(m, 1)).toBe(0);
    expect(voronoi3dColourIndex(m, 100)).toBe(128); // t = 0.5
    expect(voronoi3dColourIndex(m, 10)).toBe(64);
    expect(voronoi3dColourIndex(m, 0.5)).toBe(0);
    expect(voronoi3dColourIndex(m, -1)).toBe(0);
    expect(voronoi3dColourIndex(m, 20000)).toBe(255);
  });

  it("gives index 0 when clim is a single value", () => {
    expect(voronoi3dColourIndex({ clim: [5, 5], log: false }, 7)).toBe(0);
  });

  it("returns the lut colour (and '' without a value)", () => {
    const d = makeVoronoi({ columns: [{ poly: square(0, 0), elevation: 0, values: [5, 500] }], z: [0, 1, 2], clim: [5, 500], log: true });
    expect(voronoi3dColour(d.meta, 5)).toBe(LUT[0]);
    expect(voronoi3dColour(d.meta, 50.5)).toBe(LUT[128]); // t = log10(10.1) / 2 = 0.502
    expect(voronoi3dColour(d.meta, 500)).toBe(LUT[255]);
    expect(voronoi3dColour(d.meta, Number.NaN)).toBe("");
  });
});

describe("threshold slider", () => {
  const meta = { clim: [5, 500], value_range: [10, 1000], log: true, is_discrete: false };

  it("spans [min(clim0, vmin), max(clim1, vmax)]", () => {
    expect(thresholdExtent(meta)).toEqual([5, 1000]);
  });

  it("runs in log10 over 200 steps with exact ends", () => {
    const s = thresholdSliderScale(meta);
    expect(s.kind).toBe("log");
    expect(s.steps).toBe(200);
    expect(s.fromSlider(0)).toBe(5);
    expect(s.fromSlider(200)).toBe(1000);
    expect(s.fromSlider(100)).toBeCloseTo(Math.sqrt(5 * 1000), 9);
    expect(s.toSlider(Math.sqrt(5 * 1000))).toBe(100);
    expect(s.toSlider(1)).toBe(0);
    expect(s.toSlider(1e6)).toBe(200);
    expect(s.fromSlider(-3)).toBe(5);
  });

  it("runs linearly over 200 steps", () => {
    const s = thresholdSliderScale({ ...meta, log: false, clim: [0, 100], value_range: [0, 100] });
    expect(s.kind).toBe("linear");
    expect(s.fromSlider(50)).toBe(25);
    expect(s.toSlider(75)).toBe(150);
  });

  it("steps over integer class ids for a discrete model", () => {
    const s = thresholdSliderScale({ clim: [0.5, 4.5], value_range: [1, 4], log: false, is_discrete: true });
    expect(s.kind).toBe("class");
    expect([s.min, s.max, s.steps]).toEqual([0, 5, 5]);
    expect(s.fromSlider(2)).toBe(2);
    expect(s.toSlider(3)).toBe(3);
  });
});

describe("view state", () => {
  const data = makeVoronoi({
    columns: [
      { poly: square(0, 0), elevation: 0, values: [10, 20] },
      { poly: square(10, 0), elevation: -4, values: [30, Number.NaN] },
    ],
    z: [0, 5, 10],
    origin: [1000, 2000, 50],
    clim: [15, 25],
  });
  const grid = { im: 1, key: "Median", stride: 1, n_total: 2, iz_step: 1, z_max: null, r_max: 150 };

  it("has the documented defaults", () => {
    const v = defaultVoronoi3dView(data, "POST.h5", grid);
    expect(v).toEqual({
      kind: "integrate_ui.voronoi3d_view",
      version: 1,
      file: "POST.h5",
      grid,
      threshold: [10, 30],
      opacity_out: 0.05,
      z_scale: 10,
      show_volume: true,
      slices: { x: { on: false, pos: 1010 }, y: { on: false, pos: 2005 }, z: { on: false, pos: 50 - 7 } },
    });
  });

  it("keeps and clamps the threshold for the same statistic, resets it for another", () => {
    const prev = { ...defaultVoronoi3dView(data, "POST.h5", grid), threshold: [12, 99] as [number, number], z_scale: 20, camera_position: [[1, 2, 3], [4, 5, 6], [0, 0, 1]] as [[number, number, number], [number, number, number], [number, number, number]] };
    const same = rebaseVoronoi3dView(prev, data, "POST.h5", grid);
    expect(same.threshold).toEqual([12, 30]);
    expect(same.z_scale).toBe(20);
    expect(same.camera_position).toEqual(prev.camera_position);
    const other = rebaseVoronoi3dView(prev, data, "POST.h5", { ...grid, key: "Mean" });
    expect(other.threshold).toEqual([10, 30]);
  });

  it("carries class_id and resets the threshold when it changes", () => {
    const g = { ...grid, class_id: 2 };
    const d = defaultVoronoi3dView(data, "POST.h5", g);
    expect(d.grid.class_id).toBe(2);
    expect(defaultVoronoi3dView(data, "POST.h5", grid).grid).not.toHaveProperty("class_id");
    const prev = { ...d, threshold: [12, 99] as [number, number] };
    const same = rebaseVoronoi3dView(prev, data, "POST.h5", g);
    expect(same.threshold).toEqual([12, 30]);
    expect(same.grid.class_id).toBe(2);
    expect(rebaseVoronoi3dView(prev, data, "POST.h5", { ...grid, class_id: 3 }).threshold).toEqual([10, 30]);
    expect(rebaseVoronoi3dView(prev, data, "POST.h5", grid).threshold).toEqual([10, 30]);
    expect(rebaseVoronoi3dView({ ...prev, grid: { ...grid, class_id: null } }, data, "POST.h5", grid).threshold).toEqual([12, 30]);
  });

  it("slice sliders span the bounds", () => {
    expect(sliceSliderSpec(data.meta, "x")).toEqual({ min: 1000, max: 1020, step: 1 });
    expect(sliceSliderSpec(data.meta, "z")).toEqual({ min: 36, max: 50, step: 0.1 });
  });
});

describe("thresholdSliderScale for a class probability", () => {
  it("is linear 0..1 (not one step per class) when class_id is present", () => {
    const sc = thresholdSliderScale({ clim: [0, 1], value_range: [0, 0.9], log: false, is_discrete: true, class_id: 1 });
    expect([sc.kind, sc.min, sc.max, sc.steps]).toEqual(["linear", 0, 1, 200]);
    expect(thresholdSliderScale({ clim: [0, 1], value_range: [0, 1], log: false, is_discrete: true }).kind).toBe("class");
  });
});
