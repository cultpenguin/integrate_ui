import { describe, expect, it } from "vitest";
import {
  areaToM2,
  blankConstraint,
  className,
  defaultAreaQuestion,
  defaultMetricForm,
  formatArea,
  formatSeconds,
  formatVolume,
  formOfMetric,
  formOfQuery,
  initialForm,
  isValid,
  metricSentence,
  questionSentence,
  toMetric,
  toQuery,
  validateConstraint,
  validateForm,
  volumeSentence,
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

  it("keeps the thickness mode and the comparison of an answer, so the form asks the same question", () => {
    const query = {
      constraints: [
        { im: 2, classes: [1, 3], thickness_mode: "from_surface" as const, thickness_comparison: "<=" as const, thickness_threshold: 3, depth_min: 0, negate: false },
        { im: 1, value_comparison: "<=" as const, value_threshold: 30, thickness_mode: "first_occurrence" as const, thickness_comparison: ">=" as const, thickness_threshold: 5, negate: false },
      ],
    };
    const form = formOfQuery(query, models);
    if (typeof form === "string") throw new Error(form);
    expect(toQuery(form, models)).toEqual(query);
    expect(questionSentence(form, models)).toBe(
      "P(Clay or Till top-layer thickness <= 3 m from 0 m AND M1 resistivity <= 30 first-occurrence thickness >= 5 m)",
    );
    const metric = { im: 2, classes: [1, 3], thickness_mode: "from_surface" as const, depth_min: 0 };
    const metricForm = formOfMetric(metric, models);
    if (typeof metricForm === "string") throw new Error(metricForm);
    expect(toMetric(metricForm, models)).toEqual(metric);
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

describe("default questions of the two steps", () => {
  const rho = { index: 1, name: "Resistivity", is_discrete: false, class_ids: [], class_names: [] } as unknown as SummaryModel;
  const lith = { index: 2, name: "Lithology", is_discrete: true, class_ids: [1, 4, 5, 6], class_names: ["Organic rich", "Fine sand", "Coarse sand/Gravel/Stone", "Miocene sand"] } as unknown as SummaryModel;
  const clay = { ...lith, class_ids: [1, 2], class_names: ["Clay", "Till"] } as unknown as SummaryModel;

  it("step 1: resistivity above 200 for more than 10 m", () => {
    expect(questionSentence(defaultAreaQuestion([lith, rho]), [lith, rho])).toBe("P(M1 Resistivity > 200 cumulative thickness > 10 m from 0 m)");
    // no continuous model: the first model's first class
    expect(defaultAreaQuestion([clay]).constraints[0]?.classIds).toEqual([1]);
  });

  it("step 2: the coarse classes by name, else resistivity above 300", () => {
    const coarse = defaultMetricForm([rho, lith]);
    expect(coarse.constraints[0]).toMatchObject({ model: 2, classIds: [5] });
    expect(volumeSentence(coarse, [rho, lith])).toBe("cumulative thickness of Coarse sand/Gravel/Stone from 0 m");
    const fallback = defaultMetricForm([clay, rho]);
    expect(volumeSentence(fallback, [clay, rho])).toBe("cumulative thickness of M1 Resistivity > 300 from 0 m");
    expect(toMetric(fallback, [clay, rho])).toEqual({ im: 1, value_comparison: ">", value_threshold: 300, thickness_mode: "cumulative", depth_min: 0 });
  });
});
