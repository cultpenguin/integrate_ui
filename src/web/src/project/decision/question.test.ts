import { describe, expect, it } from "vitest";
import {
  areaToM2,
  blankConstraint,
  className,
  formatArea,
  formatSeconds,
  formatVolume,
  initialForm,
  isValid,
  metricSentence,
  questionSentence,
  toMetric,
  toQuery,
  validateConstraint,
  validateForm,
  type ConstraintForm,
  type SummaryModel,
} from "./question";

const base = { depth: { z: null, source: "none" as const }, class_source: "prior" as const };
const continuous: SummaryModel = { index: 1, name: "resistivity", n_layers: 90, stats: ["Median"], is_discrete: false, class_ids: [], class_names: [], class_colours: [], ...base };
const discrete: SummaryModel = {
  index: 2,
  name: "Lithology",
  n_layers: 90,
  stats: ["Mode"],
  is_discrete: true,
  class_ids: [1, 2, 3],
  class_names: ["Clay", "Sand", "Till"],
  class_colours: [],
  ...base,
};
const models = [continuous, discrete];

const till = (over: Partial<ConstraintForm> = {}): ConstraintForm => ({
  ...blankConstraint(discrete),
  classIds: [3],
  thicknessThreshold: "5",
  depthMin: "0",
  depthMax: "40",
  ...over,
});
const resist = (over: Partial<ConstraintForm> = {}): ConstraintForm => ({
  ...blankConstraint(continuous),
  valueComparison: "<",
  valueThreshold: "30",
  thicknessThreshold: "10",
  depthMin: "0",
  depthMax: "30",
  ...over,
});

describe("question form", () => {
  it("starts with one condition on the first model, the first class chosen for a discrete model", () => {
    expect(initialForm(models).constraints).toHaveLength(1);
    expect(blankConstraint(discrete).classIds).toEqual([1]);
    expect(blankConstraint(continuous).classIds).toEqual([]);
  });

  it("writes the question in plain language", () => {
    expect(questionSentence({ constraints: [till()] }, models)).toBe("P(Till cumulative thickness > 5 m between 0 and 40 m)");
    expect(questionSentence({ constraints: [resist()] }, models)).toBe(
      "P(M1 resistivity < 30 cumulative thickness > 10 m between 0 and 30 m)",
    );
    expect(
      questionSentence(
        { constraints: [till({ classIds: [2, 3], negate: true, thicknessMode: "first_occurrence", thicknessComparison: "<=", depthMax: "" }), resist()] },
        models,
      ),
    ).toBe(
      "P(not (Sand or Till first-occurrence thickness <= 5 m from 0 m) AND M1 resistivity < 30 cumulative thickness > 10 m between 0 and 30 m)",
    );
    expect(questionSentence({ constraints: [till({ depthMin: "", depthMax: "20" })] }, models)).toContain("down to 20 m");
  });

  it("writes what the volume is the volume of from the first condition", () => {
    expect(metricSentence({ constraints: [till(), resist()] }, models)).toBe("Till (cumulative thickness) between 0 and 40 m");
    expect(metricSentence({ constraints: [resist()] }, models)).toBe("M1 resistivity < 30 (cumulative thickness) between 0 and 30 m");
  });

  it("validates a discrete condition: at least one class, thickness and depth limits", () => {
    expect(validateConstraint(till({ classIds: [] }), discrete).classes).toBe("Choose at least one class");
    expect(validateConstraint(till(), discrete)).toEqual({});
    expect(validateConstraint(till({ thicknessThreshold: "" }), discrete).thicknessThreshold).toBe("Enter a thickness in metres");
    expect(validateConstraint(till({ thicknessThreshold: "abc" }), discrete).thicknessThreshold).toBe("The thickness must be a number");
    expect(validateConstraint(till({ thicknessThreshold: "-1" }), discrete).thicknessThreshold).toBe("The thickness must be between 0 and 100000 m");
    expect(validateConstraint(till({ thicknessThreshold: "100001" }), discrete).thicknessThreshold).toBe("The thickness must be between 0 and 100000 m");
    expect(validateConstraint(till({ depthMin: "-5" }), discrete).depthMin).toBe("The top depth must be between 0 and 100000 m");
    expect(validateConstraint(till({ depthMax: "x" }), discrete).depthMax).toBe("The bottom depth must be between 0 and 100000 m");
    expect(validateConstraint(till({ depthMin: "50", depthMax: "40" }), discrete).depthMax).toBe("The bottom depth must not be above the top depth");
    expect(validateConstraint(till({ depthMin: "40", depthMax: "40" }), discrete)).toEqual({});
  });

  it("validates a continuous condition: a numeric value in range", () => {
    expect(validateConstraint(resist({ valueThreshold: "" }), continuous).valueThreshold).toBe("Enter a value");
    expect(validateConstraint(resist({ valueThreshold: "1e13" }), continuous).valueThreshold).toBe("The value must be between -1e12 and 1e12");
    expect(validateConstraint(resist({ valueThreshold: "nan" }), continuous).valueThreshold).toBe("The value must be a number");
    expect(validateConstraint(resist({ valueThreshold: "-2.5" }), continuous)).toEqual({});
    expect(validateConstraint(resist({ model: 9 }), undefined).classes).toBe("Choose a model of this file");
  });

  it("validates a whole form", () => {
    expect(isValid(validateForm({ constraints: [till(), resist()] }, models))).toBe(true);
    expect(isValid(validateForm({ constraints: [till(), resist({ valueThreshold: "" })] }, models))).toBe(false);
  });

  it("builds the typed request: class ids sorted, value fields only for continuous, empty depth omitted", () => {
    expect(toQuery({ constraints: [till({ classIds: [3, 1], depthMax: "" })] }, models)).toEqual({
      constraints: [
        { im: 2, classes: [1, 3], thickness_mode: "cumulative", thickness_comparison: ">", thickness_threshold: 5, depth_min: 0, negate: false },
      ],
    });
    expect(toQuery({ constraints: [resist({ negate: true })] }, models).constraints[0]).toEqual({
      im: 1,
      value_comparison: "<",
      value_threshold: 30,
      thickness_mode: "cumulative",
      thickness_comparison: ">",
      thickness_threshold: 10,
      depth_min: 0,
      depth_max: 30,
      negate: true,
    });
  });

  it("builds the volume metric from the first condition without comparison fields", () => {
    expect(toMetric({ constraints: [till(), resist()] }, models)).toEqual({
      im: 2,
      classes: [3],
      thickness_mode: "cumulative",
      depth_min: 0,
      depth_max: 40,
    });
    expect(toMetric({ constraints: [resist({ thicknessMode: "first_occurrence" })] }, models)).toEqual({
      im: 1,
      value_comparison: "<",
      value_threshold: 30,
      thickness_mode: "first_occurrence",
      depth_min: 0,
      depth_max: 30,
    });
    expect(toMetric({ constraints: [] }, models)).toBeNull();
  });

  it("names classes, with a fallback", () => {
    expect(className(discrete, 3)).toBe("Till");
    expect(className(discrete, 9)).toBe("class 9");
  });
});

describe("units", () => {
  it("scales volumes", () => {
    expect(formatVolume(850)).toBe("850 m³");
    expect(formatVolume(12_400)).toBe("12.4 thousand m³");
    expect(formatVolume(3_210_000)).toBe("3.21 million m³");
    expect(formatVolume(5_696_413)).toBe("5.7 million m³");
    expect(formatVolume(2.5e9)).toBe("2.5 billion m³");
    expect(formatVolume(Number.NaN)).toBe("-");
  });

  it("scales areas and converts the maximum area", () => {
    expect(formatArea(850)).toBe("850 m²");
    expect(formatArea(655_143.68)).toBe("65.5 ha");
    expect(formatArea(2_400_000)).toBe("2.4 km²");
    expect(areaToM2(2, "ha")).toBe(20_000);
    expect(areaToM2(1.5, "km2")).toBe(1_500_000);
  });

  it("words a time range", () => {
    expect(formatSeconds(0.4)).toBe("under a second");
    expect(formatSeconds(9.27)).toBe("9 s");
    expect(formatSeconds(300)).toBe("5 min");
  });
});
