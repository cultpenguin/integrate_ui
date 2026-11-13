import { describe, expect, it } from "vitest";
import { defaultVoronoi3dView, rebaseVoronoi3dView } from "./colour";
import { makeVoronoi, square, type FixtureSpec } from "./testFixtures";
import type { Voronoi3dMeta, Voronoi3dViewState } from "./types";
import {
  activeUncertaintyOpacity,
  cellDrawnOpacity,
  countMissingUncertainty,
  defaultUncertaintyOpacity,
  defaultUncertaintyRange,
  hoveredCellDrawn,
  UNCERTAINTY_LEVELS,
  uncertaintyLevel,
  uncertaintyLevelOpacity,
  uncertaintyLevels,
  uncertaintyOpacity,
  uncertaintySliderScale,
  uncertaintyU,
} from "./uncertainty";

const NaN_ = Number.NaN;
const K = UNCERTAINTY_LEVELS;

describe("uncertaintyU (design §3.1 rule)", () => {
  it("clamps Entropy to 0..1 and ignores the range", () => {
    expect(uncertaintyU(-0.01, "Entropy", null)).toBe(0);
    expect(uncertaintyU(0.41, "Entropy", null)).toBe(0.41);
    expect(uncertaintyU(1.2, "Entropy", null)).toBe(1);
    expect(uncertaintyU(0.5, "Entropy", [0.4, 0.45])).toBe(0.5);
  });

  it("rescales LogStd / Std linearly between the bounds: 0 at and below the low bound, 1 at and above the high one", () => {
    for (const stat of ["LogStd", "Std"] as const) {
      expect(uncertaintyU(0.01, stat, [0.05, 0.45])).toBe(0);
      expect(uncertaintyU(0.05, stat, [0.05, 0.45])).toBe(0);
      expect(uncertaintyU(0.25, stat, [0.05, 0.45])).toBeCloseTo(0.5, 12);
      expect(uncertaintyU(0.45, stat, [0.05, 0.45])).toBe(1);
      expect(uncertaintyU(9, stat, [0.05, 0.45])).toBe(1);
      expect(uncertaintyU(0.25, stat, [0.45, 0.05])).toBeCloseTo(0.5, 12); // either order
    }
    expect(uncertaintyU(Number.POSITIVE_INFINITY, "Std", [1, 2])).toBe(1);
  });

  it("gives a step when both bounds are equal", () => {
    expect(uncertaintyU(0.2, "LogStd", [0.2, 0.2])).toBe(0);
    expect(uncertaintyU(0.1, "LogStd", [0.2, 0.2])).toBe(0);
    expect(uncertaintyU(0.2000001, "LogStd", [0.2, 0.2])).toBe(1);
  });

  it("gives u = 0 for a NaN uncertainty (stays opaque, owner decision 2026-11-13), also with equal bounds", () => {
    expect(uncertaintyU(NaN_, "Entropy", null)).toBe(0);
    expect(uncertaintyU(NaN_, "LogStd", [0.05, 0.45])).toBe(0);
    expect(uncertaintyU(NaN_, "Std", [3, 3])).toBe(0);
    for (const s of [0, 0.8, 1]) expect(uncertaintyOpacity(uncertaintyU(NaN_, "LogStd", [0.05, 0.45]), s)).toBe(1);
  });
});

describe("opacity and quantisation", () => {
  it("is 1 - strength * u", () => {
    expect(uncertaintyOpacity(0, 0.8)).toBe(1);
    expect(uncertaintyOpacity(1, 0.8)).toBeCloseTo(0.2, 12);
    expect(uncertaintyOpacity(0.5, 0.8)).toBeCloseTo(0.6, 12);
    expect(uncertaintyOpacity(1, 1)).toBe(0);
    expect(uncertaintyOpacity(1, 0)).toBe(1);
  });

  it("draws level j = round(u (K - 1)) at 1 - s j / (K - 1), within s / (2 (K - 1)) of the rule", () => {
    expect(K).toBeGreaterThanOrEqual(8);
    expect(uncertaintyLevel(0)).toBe(0);
    expect(uncertaintyLevel(1)).toBe(K - 1);
    expect(uncertaintyLevelOpacity(0, 0.8)).toBe(1);
    expect(uncertaintyLevelOpacity(K - 1, 1)).toBe(0); // not drawn, not pickable
    for (const s of [0.05, 0.5, 0.8, 1]) {
      for (let i = 0; i <= 1000; i++) {
        const u = i / 1000;
        const drawn = uncertaintyLevelOpacity(uncertaintyLevel(u), s);
        expect(Math.abs(drawn - uncertaintyOpacity(u, s))).toBeLessThanOrEqual(s / (2 * (K - 1)) + 1e-12);
      }
    }
    // the levels keep distinct opacities for s > 0, so a strength change between non-zero values needs no new groups
    const alphas = Array.from({ length: K }, (_, j) => uncertaintyLevelOpacity(j, 0.05));
    expect(new Set(alphas).size).toBe(K);
  });
});

/** One column, four layers; values 10, 20, 30, NaN; uncertainty per layer as given. */
function oneColumn(uncertainty: number[], stat: "Entropy" | "LogStd" | "Std" = "LogStd", over: Partial<FixtureSpec> = {}) {
  return makeVoronoi({
    columns: [{ poly: square(0, 0), elevation: 0, values: [10, 20, 30, NaN_], uncertainty }],
    z: [0, 1, 2, 3, 4],
    uncertaintyStat: stat,
    ...over,
  });
}

describe("defaults (design §3.1, §5)", () => {
  it("are absent without a usable block, else off with the percentiles clamped to the range and strength 0.8", () => {
    expect(defaultUncertaintyOpacity({})).toBeUndefined();
    expect(defaultUncertaintyOpacity({ uncertainty_stat: "LogStd", uncertainty_range: null, uncertainty_percentiles: null })).toBeUndefined();
    expect(defaultUncertaintyOpacity({ uncertainty_stat: "LogStd", uncertainty_range: [0.1, 0.9], uncertainty_percentiles: [0.05, 0.95] })).toEqual({
      on: false,
      stat: "LogStd",
      range: [0.1, 0.9],
      strength: 0.8,
    });
    expect(defaultUncertaintyOpacity({ uncertainty_stat: "Std", uncertainty_range: [1, 100], uncertainty_percentiles: [2, 80] })?.range).toEqual([2, 80]);
    expect(defaultUncertaintyOpacity({ uncertainty_stat: "Entropy", uncertainty_range: [0, 1], uncertainty_percentiles: [0.1, 0.9] })?.range).toBeNull();
    expect(defaultUncertaintyRange({ uncertainty_stat: "Std", uncertainty_range: [1, 100], uncertainty_percentiles: [2, 80] })).toEqual([2, 80]);
  });

  it("come from the decoded meta (percentiles over the cells with a finite value and uncertainty)", () => {
    const d = oneColumn([0.1, 0.2, 0.3, 5]);
    expect(d.meta.uncertainty_range).toEqual([Math.fround(0.1), Math.fround(0.3)]);
    const uo = defaultUncertaintyOpacity(d.meta);
    expect(uo?.on).toBe(false);
    expect(uo?.range?.[0]).toBeCloseTo(0.11, 6);
    expect(uo?.range?.[1]).toBeCloseTo(0.29, 6);
  });

  it("are carried by defaultVoronoi3dView, and absent without the block", () => {
    const grid = { im: 1, key: "Median", stride: 1, n_total: 1, iz_step: 1, z_max: null, r_max: 150 };
    expect("uncertainty_opacity" in defaultVoronoi3dView(makeVoronoi({ columns: [{ poly: square(0, 0), elevation: 0, values: [1] }], z: [0, 1] }), "P.h5", grid)).toBe(false);
    expect(defaultVoronoi3dView(oneColumn([0.1, 0.2, 0.3, 5]), "P.h5", grid).uncertainty_opacity?.stat).toBe("LogStd");
  });
});

describe("rebaseVoronoi3dView with uncertainty_opacity (design §5)", () => {
  const grid = { im: 1, key: "Median", stride: 1, n_total: 1, iz_step: 1, z_max: null, r_max: 150 };
  const data = (range: [number, number] | null, stat: "LogStd" | "Std" | "Entropy" = "LogStd") =>
    oneColumn([0.1, 0.2, 0.3, NaN_], stat, { uncertaintyRange: range, uncertaintyPercentiles: range === null ? null : [range[0] + 0.01, range[1] - 0.01] });
  const prevOf = (uo: Voronoi3dViewState["uncertainty_opacity"]): Voronoi3dViewState => ({ ...defaultVoronoi3dView(data([0, 1]), "P.h5", grid), uncertainty_opacity: uo });

  it("keeps on and strength and clamps the range when im and stat are unchanged (a new key alone keeps it)", () => {
    const prev = prevOf({ on: true, stat: "LogStd", range: [0.05, 0.9], strength: 0.45 });
    const out = rebaseVoronoi3dView(prev, data([0.1, 0.5]), "P.h5", { ...grid, key: "Mean" });
    expect(out.uncertainty_opacity).toEqual({ on: true, stat: "LogStd", range: [0.1, 0.5], strength: 0.45 });
  });

  it("resets the range to the new p5 / p95 for another statistic or another model", () => {
    const prev = prevOf({ on: true, stat: "LogStd", range: [0.2, 0.3], strength: 0.6 });
    expect(rebaseVoronoi3dView(prev, data([1, 9], "Std"), "P.h5", grid).uncertainty_opacity).toEqual({ on: true, stat: "Std", range: [1.01, 8.99], strength: 0.6 });
    expect(rebaseVoronoi3dView(prev, data([0.1, 0.5]), "P.h5", { ...grid, im: 2 }).uncertainty_opacity?.range).toEqual([0.11, 0.49]);
    expect(rebaseVoronoi3dView(prev, data([0, 1], "Entropy"), "P.h5", grid).uncertainty_opacity).toEqual({ on: true, stat: "Entropy", range: null, strength: 0.6 });
  });

  it("uses the defaults when the previous state had no field, and drops the field without a usable block", () => {
    const prev = defaultVoronoi3dView(makeVoronoi({ columns: [{ poly: square(0, 0), elevation: 0, values: [10, 20, 30, NaN_] }], z: [0, 1, 2, 3, 4] }), "P.h5", grid);
    expect(rebaseVoronoi3dView(prev, data([0.1, 0.5]), "P.h5", grid).uncertainty_opacity).toEqual({ on: false, stat: "LogStd", range: [0.11, 0.49], strength: 0.8 });
    const withField = prevOf({ on: true, stat: "LogStd", range: [0.2, 0.3], strength: 0.6 });
    expect("uncertainty_opacity" in rebaseVoronoi3dView(withField, data(null), "P.h5", grid)).toBe(false);
    const noBlock = makeVoronoi({ columns: [{ poly: square(0, 0), elevation: 0, values: [1] }], z: [0, 1] });
    expect("uncertainty_opacity" in rebaseVoronoi3dView(withField, noBlock, "P.h5", grid)).toBe(false);
  });
});

describe("uncertaintySliderScale (design §3.1 slider scale)", () => {
  const meta = (stat: "LogStd" | "Std" | "Entropy", range: [number, number] | null): Pick<Voronoi3dMeta, "uncertainty_stat" | "uncertainty_range" | "uncertainty_percentiles"> => ({
    uncertainty_stat: stat,
    uncertainty_range: range,
    uncertainty_percentiles: range,
  });

  it("is log-spaced for Std exactly when min > 0 and max / min >= 100", () => {
    expect(uncertaintySliderScale(meta("Std", [0.5, 50])).kind).toBe("log");
    expect(uncertaintySliderScale(meta("Std", [0.5, 49.9])).kind).toBe("linear");
    expect(uncertaintySliderScale(meta("Std", [0, 5000])).kind).toBe("linear");
    expect(uncertaintySliderScale(meta("LogStd", [0.001, 3])).kind).toBe("linear");
  });

  it("maps both ends exactly and stores σ units", () => {
    for (const m of [meta("Std", [0.37, 912.5]), meta("Std", [0.37, 9.1]), meta("LogStd", [0.013, 0.77])]) {
      const s = uncertaintySliderScale(m);
      const [lo, hi] = m.uncertainty_range as [number, number];
      expect(s.steps).toBe(200);
      expect(s.fromSlider(0)).toBe(lo);
      expect(s.fromSlider(200)).toBe(hi);
      expect(s.toSlider(lo)).toBe(0);
      expect(s.toSlider(hi)).toBe(200);
      expect(s.toSlider(hi * 10)).toBe(200);
    }
    const log = uncertaintySliderScale(meta("Std", [1, 10000]));
    expect(log.fromSlider(100)).toBeCloseTo(100, 9);
    expect(log.toSlider(10)).toBe(50);
  });

  it("is a harmless linear 0..1 without a continuous range", () => {
    const s = uncertaintySliderScale(meta("Entropy", [0, 1]));
    expect([s.kind, s.min, s.max]).toEqual(["linear", 0, 1]);
    expect(uncertaintySliderScale({}).max).toBe(1);
  });
});

describe("levels, drawn opacity and the missing count", () => {
  const d = oneColumn([0.05, NaN_, 0.45, NaN_]);
  const uo = { on: true, stat: "LogStd" as const, range: [0.05, 0.45] as [number, number], strength: 0.8 };
  const view = { uncertainty_opacity: uo, threshold: [0, 100] as [number, number], opacity_out: 0.05 };

  it("is active only when on, with a block of the same statistic", () => {
    expect(activeUncertaintyOpacity(d, view)).toBe(uo);
    expect(activeUncertaintyOpacity(d, { uncertainty_opacity: { ...uo, on: false } })).toBeNull();
    expect(activeUncertaintyOpacity(d, { uncertainty_opacity: { ...uo, stat: "Std" } })).toBeNull();
    expect(activeUncertaintyOpacity({ ...d, uncertainty: null }, view)).toBeNull();
    expect(activeUncertaintyOpacity(d, {})).toBeNull();
  });

  it("gives one level byte per cell; none at strength 0", () => {
    expect(Array.from(uncertaintyLevels(d, view) ?? [])).toEqual([0, 0, K - 1, 0]);
    expect(uncertaintyLevels(d, { uncertainty_opacity: { ...uo, strength: 0 } })).toBeNull();
    const ent = oneColumn([-0.01, 0.5, 1.2, NaN_], "Entropy");
    expect(Array.from(uncertaintyLevels(ent, { uncertainty_opacity: { ...uo, stat: "Entropy", range: null } }) ?? [])).toEqual([0, Math.round(0.5 * (K - 1)), K - 1, 0]);
  });

  it("draws inside cells at their level's opacity, NaN uncertainty at 1, outside cells at opacity_out whatever their uncertainty", () => {
    expect(cellDrawnOpacity(d, view, 0)).toBe(1);
    expect(cellDrawnOpacity(d, view, 1)).toBe(1); // NaN: opaque
    expect(cellDrawnOpacity(d, view, 2)).toBeCloseTo(0.2, 12);
    expect(cellDrawnOpacity(d, { ...view, threshold: [0, 25] }, 2)).toBe(0.05);
    expect(cellDrawnOpacity(d, { ...view, threshold: [15, 100] }, 1)).toBe(1);
    expect(cellDrawnOpacity(d, { ...view, threshold: [25, 100], opacity_out: 0.3 }, 1)).toBe(0.3);
    expect(cellDrawnOpacity(d, { ...view, uncertainty_opacity: { ...uo, on: false } }, 2)).toBe(1);
    expect(cellDrawnOpacity(d, { ...view, uncertainty_opacity: { ...uo, strength: 1 } }, 2)).toBe(0);
  });

  it("keeps a hovered cell only while it is drawn where it was picked (hidden level, outside at 0, volume / slice off)", () => {
    const off = { on: false, pos: 0 };
    const full = { ...view, show_volume: true, slices: { x: off, y: off, z: { on: true, pos: 5 } } };
    expect(hoveredCellDrawn(d, full, 2, "volume")).toBe(true); // level K-1 at strength 0.8: 0.2
    expect(hoveredCellDrawn(d, { ...full, uncertainty_opacity: { ...uo, strength: 1 } }, 2, "volume")).toBe(false);
    expect(hoveredCellDrawn(d, { ...full, uncertainty_opacity: { ...uo, strength: 1 } }, 0, "volume")).toBe(true); // level 0
    expect(hoveredCellDrawn(d, { ...full, uncertainty_opacity: { ...uo, strength: 1 } }, 2, "z")).toBe(true); // slices: opaque
    expect(hoveredCellDrawn(d, { ...full, threshold: [0, 25], opacity_out: 0 }, 2, "volume")).toBe(false);
    expect(hoveredCellDrawn(d, { ...full, show_volume: false }, 0, "volume")).toBe(false);
    expect(hoveredCellDrawn(d, full, 0, "x")).toBe(false);
  });

  it("counts the cells with a finite value and a NaN uncertainty, inside and outside the range (0 without a block)", () => {
    expect(countMissingUncertainty(d)).toBe(1); // layer 3 has no value
    expect(countMissingUncertainty(oneColumn([NaN_, NaN_, NaN_, NaN_]))).toBe(3);
    expect(countMissingUncertainty(oneColumn([0.1, 0.2, 0.3, 0.4]))).toBe(0);
    expect(countMissingUncertainty(makeVoronoi({ columns: [{ poly: square(0, 0), elevation: 0, values: [1] }], z: [0, 1] }))).toBe(0);
  });
});
