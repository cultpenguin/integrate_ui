import { describe, expect, it } from "vitest";
import type { ExploreSummary, Voronoi3dMeta, Voronoi3dViewState } from "../viz";
import { rampLut } from "../viz/testUtils";
import type { JobEstimate } from "./decision/useJobSlot";
import {
  buildUncertaintyStat,
  clampThreshold,
  columnUncertaintyCells,
  defaultStat3d,
  duplicatesText,
  estimateText,
  flatUncertaintyReason,
  groupDigits,
  hoverUncertaintyText,
  initialBuildForm,
  isStale,
  libraryCallLines,
  missingUncertaintyText,
  modelsFor3d,
  noUncertaintyReason,
  noUncertaintyValuesReason,
  notInverted3dText,
  ordinal,
  overCapHint,
  probabilityClass,
  probabilityLabel,
  probabilityNoteParts,
  sigmaValueText,
  slicePositionText,
  slowHint,
  statsFor3d,
  strengthValueText,
  summaryText,
  toParams,
  toRequest,
  transparencySentence,
  uncertaintyHintText,
  uncertaintyNumber,
  uncertaintyRangeLegend,
  validateBuild,
  viewStateJson,
  vtuConfirmText,
  vtuFileName,
  vtuIdleText,
  vtuNeedsConfirm,
  withModel,
  withStat,
  type BuildForm,
  type SummaryModel,
} from "./voronoi3dForm";

const depth = { z: [0, 2, 5, 10, 20], source: "prior" as const };
const continuous = {
  index: 1,
  name: "resistivity",
  n_layers: 4,
  stats: ["Mean", "Median", "Std"],
  is_discrete: false,
  class_ids: [],
  class_names: [],
  class_colours: [],
  class_source: "none",
  depth,
} as unknown as SummaryModel;
const discrete = {
  index: 2,
  name: "Lithology",
  n_layers: 4,
  stats: ["Entropy", "Mode", "P"],
  is_discrete: true,
  class_ids: [1, 2],
  class_names: ["Clay", "Sand"],
  class_colours: [],
  class_source: "prior",
  depth,
} as unknown as SummaryModel;
const onlyP = { ...discrete, index: 3, stats: ["P"] } as unknown as SummaryModel;

const META: Voronoi3dMeta = {
  blocks: [],
  bounds: [500000, 501000, 6100000, 6100500, -40, 25],
  byteAlignment: 4,
  clim: [10, 500],
  endianness: "little",
  is_discrete: false,
  iz: [0, 1, 2, 3],
  iz_step: 1,
  library_call: "ig.post_to_voronoi_columns('post.h5', ii=np.arange(5)[::1], im=1, key='Median', r_max=150, iz_step=1, z_max=None)",
  log: true,
  lut: rampLut(),
  model: 1,
  n_columns: 2,
  n_layers: 4,
  n_soundings: 5,
  n_vertices: 8,
  order: "C",
  origin: [500500, 6100250, 25],
  r_max: 150,
  stat: "Median",
  stride: 1,
  value_range: [5, 800],
  z: [0, 2, 5, 10, 20],
  z_max: null,
};

const form = (over: Partial<BuildForm> = {}): BuildForm => ({ ...(initialBuildForm([continuous]) as BuildForm), ...over });

describe("build form", () => {
  it("offers P for a discrete model that stores it, and the models whose only statistic is P", () => {
    const summary = { models: [continuous, discrete, onlyP] } as unknown as ExploreSummary;
    expect(modelsFor3d(summary).map((m) => m.index)).toEqual([1, 2, 3]);
    expect(statsFor3d(discrete)).toEqual(["Entropy", "Mode", "P"]);
    // a continuous model, or a discrete one without classes, never offers P
    expect(statsFor3d({ ...continuous, stats: ["Median", "P"] } as SummaryModel)).toEqual(["Median"]);
    expect(statsFor3d({ ...discrete, class_ids: [] } as unknown as SummaryModel)).toEqual(["Entropy", "Mode"]);
    expect(defaultStat3d(continuous)).toBe("Median");
    expect(defaultStat3d(discrete)).toBe("Mode");
    expect(defaultStat3d(onlyP)).toBe("P");
    expect(defaultStat3d({ ...continuous, stats: ["Std", "Mean"] } as SummaryModel)).toBe("Std");
    expect(withModel(form(), discrete)).toMatchObject({ model: 2, stat: "Mode", classId: null });
  });

  it("keeps the class of P on a model change when the model has it, else takes the first; leaving P drops it", () => {
    const p = withStat(form({ model: 2, stat: "Mode" }), discrete, "P");
    expect(p).toMatchObject({ stat: "P", classId: 1 });
    const two = { ...p, classId: 2 };
    expect(withModel(two, { ...discrete, index: 4 } as SummaryModel)).toMatchObject({ stat: "P", classId: 2 });
    expect(withModel(two, { ...discrete, index: 4, class_ids: [5, 6] } as SummaryModel)).toMatchObject({ stat: "P", classId: 5 });
    expect(withModel(two, continuous)).toMatchObject({ stat: "Median", classId: null });
    expect(withStat(two, discrete, "Mode")).toMatchObject({ stat: "Mode", classId: null });
    expect(initialBuildForm([onlyP])).toMatchObject({ stat: "P", classId: 1 });
  });

  it("requires a class of the model with P and sends class_id exactly with P", () => {
    const f = form({ model: 2, stat: "P", classId: 2 });
    expect(validateBuild(f, discrete, 100)).toEqual({});
    expect(validateBuild({ ...f, classId: null }, discrete, 100).classId).toBe("Choose a class.");
    expect(validateBuild({ ...f, classId: 9 }, discrete, 100).classId).toBe("Choose a class.");
    expect(validateBuild(form({ model: 2, stat: "Mode" }), discrete, 100).classId).toBeUndefined();
    const params = toParams(f, {})!;
    expect(params).toMatchObject({ stat: "P", class_id: 2 });
    expect(toRequest(params, "p.h5")).toMatchObject({ stat: "P", class_id: 2 });
    const mode = toRequest(toParams(form({ model: 2, stat: "Mode" }), {})!, "p.h5");
    expect(mode.stat).toBe("Mode");
    expect("class_id" in mode).toBe(false);
  });

  it("makes the model stale when the class changes", () => {
    const built = toParams(form({ model: 2, stat: "P", classId: 1 }), {})!;
    expect(isStale(built, { ...built })).toBe(false);
    expect(isStale(built, { ...built, class_id: 2 })).toBe(true);
  });

  it("words the class probability", () => {
    const m = { ...META, class_id: 2, class_name: "sand" } as Voronoi3dMeta;
    expect(probabilityClass(m, toParams(form(), {})!, discrete)).toEqual({ id: 2, name: "sand" });
    expect(probabilityClass(META, toParams(form(), {})!, discrete)).toBeNull();
    expect(probabilityLabel(2, "sand")).toBe("Probability of class 2 sand");
    expect(probabilityLabel(2, "")).toBe("Probability of class 2");
    const n = probabilityNoteParts(2, "sand", 1);
    expect(n.before + n.dataset + n.after).toBe(
      "Probability of class 2 sand: the cells come from post_to_voronoi_columns; the probabilities are read from /M1/P by this app, because the library has no class option yet. The picture is not a library figure.",
    );
  });

  it("starts with the library defaults", () => {
    expect(initialBuildForm([continuous])).toEqual({ model: 1, stat: "Median", classId: null, stride: "1", izStep: "1", zMax: "", rMax: "150", strideEdited: false });
    expect(initialBuildForm([])).toBeNull();
  });

  it("validates every field", () => {
    expect(validateBuild(form(), continuous, 100)).toEqual({});
    expect(validateBuild(form({ stride: "0" }), continuous, 100).stride).toBe("Every n-th sounding must be a whole number from 1 to 100");
    expect(validateBuild(form({ stride: "2.5" }), continuous, 100).stride).toBeDefined();
    expect(validateBuild(form({ stride: "101" }), continuous, 100).stride).toBeDefined();
    expect(validateBuild(form({ izStep: "5" }), continuous, 100).izStep).toBe("Every n-th layer must be a whole number from 1 to 4");
    expect(validateBuild(form({ zMax: "0" }), continuous, 100).zMax).toBe("Max depth must be empty (full depth) or a number above 0 m");
    expect(validateBuild(form({ zMax: "abc" }), continuous, 100).zMax).toBeDefined();
    expect(validateBuild(form({ zMax: " 12.5 " }), continuous, 100).zMax).toBeUndefined();
    expect(validateBuild(form({ rMax: "0" }), continuous, 100).rMax).toBe("r_max must be a number above 0");
    expect(validateBuild(form({ rMax: "" }), continuous, 100).rMax).toBeDefined();
  });

  it("makes the strict request body of the job", () => {
    const f = form({ stride: "5", zMax: "", rMax: "150" });
    const params = toParams(f, validateBuild(f, continuous, 100));
    expect(params).not.toBeNull();
    expect(toRequest(params!, "sub/POST.h5")).toEqual({ kind: "voronoi3d", path: "sub/POST.h5", model: 1, stat: "Median", stride: 5, iz_step: 1, z_max: null, r_max: 150, uncertainty_stat: "auto" });
    const g = form({ zMax: "12.5", rMax: "75.5", izStep: "2" });
    expect(toRequest(toParams(g, {})!, "p.h5")).toMatchObject({ z_max: 12.5, r_max: 75.5, iz_step: 2 });
    expect(toParams(form({ stride: "x" }), { stride: "bad" })).toBeNull();
  });

  it("is stale when any build field differs from the built one", () => {
    const built = { model: 1, stat: "Median", stride: 5, iz_step: 1, z_max: null, r_max: 150 };
    expect(isStale(null, built)).toBe(false);
    expect(isStale(built, { ...built })).toBe(false);
    expect(isStale(built, { ...built, z_max: undefined })).toBe(false);
    expect(isStale(built, { ...built, r_max: 100 })).toBe(true);
    expect(isStale(built, { ...built, stat: "Mean" })).toBe(true);
    expect(isStale(built, { ...built, stride: 4 })).toBe(true);
    expect(isStale(built, null)).toBe(true); // an invalid form does not ask for the built model
  });
});

describe("texts", () => {
  const estimate: JobEstimate = {
    n_soundings: 12000,
    n_post: 0,
    n_layers: 90,
    prior_bytes: 0,
    post_bytes: 1,
    seconds_min: 0.5,
    seconds_max: 4,
    max_bytes: 1,
    voronoi3d: {
      n_columns: 3000,
      n_layers: 90,
      layer_cells: 270000,
      transfer_bytes: 4_300_000,
      suggested_stride: 4,
      default_layer_cells: 1_500_000,
      max_layer_cells: 12_000_000,
      over_cap: false,
    },
  };

  it("says the size and time of the estimate", () => {
    expect(estimateText(estimate)).toBe("3,000 columns × 90 layers (270,000 prisms at most), about 4.3 MB, about 4 s.");
    expect(estimateText({ ...estimate, voronoi3d: null })).toBeNull();
  });

  it("writes ordinals and the hints", () => {
    expect([1, 2, 3, 4, 11, 12, 13, 21, 22, 104].map(ordinal)).toEqual(["1st", "2nd", "3rd", "4th", "11th", "12th", "13th", "21st", "22nd", "104th"]);
    expect(slowHint(4)).toBe("Fewer than every 4th sounding: building and drawing can be slow.");
    expect(overCapHint(22)).toBe("Too large to draw in the browser: use every 22nd sounding or more, or every n-th layer.");
  });

  it("formats positions in metres", () => {
    expect(groupDigits(543210)).toBe("543 210");
    expect(groupDigits(6210450)).toBe("6 210 450");
    expect(slicePositionText("x", 543210.4)).toBe("x = 543 210 m");
    expect(slicePositionText("y", 6210450)).toBe("y = 6 210 450 m");
    expect(slicePositionText("z", -42.54)).toBe("z = -42.5 m");
    expect(slicePositionText("z", -0.01)).toBe("z = 0.0 m");
  });
});

describe("threshold", () => {
  it("keeps a threshold ordered and inside the extent", () => {
    expect(clampThreshold([1, 1000], [5, 800])).toEqual([5, 800]);
    expect(clampThreshold([300, 20], [5, 800])).toEqual([20, 300]);
  });
});

describe("view state", () => {
  const fresh = (over: Partial<Voronoi3dViewState> = {}): Voronoi3dViewState => ({
    kind: "integrate_ui.voronoi3d_view",
    version: 1,
    file: "sub/POST.h5",
    grid: { im: 1, key: "Median", stride: 5, n_total: 5, iz_step: 1, z_max: null, r_max: 150 },
    threshold: [5, 800],
    opacity_out: 0.05,
    z_scale: 10,
    show_volume: true,
    slices: { x: { on: false, pos: 500500 }, y: { on: false, pos: 6100250 }, z: { on: false, pos: -7.5 } },
    ...over,
  });

  it("is the JSON of design §7, 2-space indented", () => {
    const text = viewStateJson(fresh());
    expect(text.split("\n")[1]).toBe('  "kind": "integrate_ui.voronoi3d_view",');
    expect(JSON.parse(text)).toEqual(fresh());
  });

  it("summarises the view for screen readers", () => {
    const text = summaryText({
      label: "M1 resistivity Median",
      meta: META,
      view: fresh({ slices: { x: { on: true, pos: 500500 }, y: { on: false, pos: 0 }, z: { on: false, pos: 0 } } }),
      describe: (v) => String(Number(v.toPrecision(3))),
      focus: { sounding: 3, value: 43.21 },
    });
    expect(text).toBe(
      "M1 resistivity Median, 2 columns × 4 layers, values 10 to 500 (logarithmic). Opaque: 5 to 800; outside opacity 0.05. " +
        "Vertical exaggeration 10×. Slices: x = 500 500 m. Volume shown. Focus: sounding #3, 43.2.",
    );
    const none = summaryText({ label: "L", meta: META, view: fresh({ opacity_out: 0 }), describe: String, focus: null });
    expect(none).toContain("outside hidden");
    expect(none).toContain("Slices: none");
    expect(none).toContain("Focus: no sounding is focused.");
  });

  it("adds the soundings the run did not invert (inversion-rejection §8) to the estimate, the caption and the summary", () => {
    const estimate: JobEstimate = {
      n_soundings: 12000,
      n_post: 0,
      n_layers: 90,
      prior_bytes: 0,
      post_bytes: 1,
      seconds_min: 0.5,
      seconds_max: 4,
      max_bytes: 1,
      voronoi3d: {
        n_columns: 3000,
        n_layers: 90,
        layer_cells: 270000,
        transfer_bytes: 4_300_000,
        suggested_stride: 4,
        default_layer_cells: 1_500_000,
        max_layer_cells: 12_000_000,
        over_cap: false,
      },
    };
    expect(estimateText({ ...estimate, n_not_inverted: 1500 })).toBe(
      "3,000 columns × 90 layers (270,000 prisms at most), about 4.3 MB, about 4 s. 1,500 soundings were not inverted in this run and will be left out.",
    );
    expect(estimateText({ ...estimate, n_not_inverted: 0 })).not.toContain("inverted");
    expect(notInverted3dText(META)).toBeNull();
    expect(notInverted3dText({ ...META, n_not_inverted: 1 })).toBe("1 sounding was not inverted in this run and is left out.");
    const text = summaryText({ label: "L", meta: { ...META, n_not_inverted: 2345 }, view: fresh(), describe: String, focus: null });
    expect(text.endsWith("Focus: no sounding is focused. 2,345 soundings were not inverted in this run and are left out.")).toBe(true);
  });
});

describe("duplicates and the .vtu export texts", () => {
  it("words the duplicate locations line for 0, 1 and many", () => {
    expect(duplicatesText(0)).toBeNull();
    expect(duplicatesText(1)).toBe(
      "1 sounding shares a location with another sounding and is not shown (only the first one at that location has a column).",
    );
    expect(duplicatesText(77)).toBe(
      "77 soundings share a location with another sounding and are not shown (only the first one at each location has a column).",
    );
  });

  const vtu = (seconds_max: number, file_bytes: number): JobEstimate => ({
    n_soundings: 1,
    n_post: 0,
    n_layers: 1,
    prior_bytes: 0,
    post_bytes: 0,
    seconds_min: 1,
    seconds_max,
    max_bytes: 1,
    vtu: { n_wedges: 6_000_000, file_bytes, memory_bytes: 1, max_wedges: 25_000_000, over_cap: false },
  });

  it("asks first above AUTO_SECONDS or above 1 GB", () => {
    expect(vtuNeedsConfirm(vtu(10, 1e9))).toBe(false);
    expect(vtuNeedsConfirm(vtu(11, 1e6))).toBe(true);
    expect(vtuNeedsConfirm(vtu(2, 1.2e9))).toBe(true);
  });

  it("writes the idle and confirm lines and the server's file name", () => {
    expect(vtuIdleText(vtu(30, 345_600_000))).toBe("6,000,000 wedges, about 346 MB, about 30 s to write. Opens in ParaView or pyvista.");
    expect(vtuConfirmText(vtu(30, 345_600_000))).toBe("Writing the .vtu file takes 1 s to 30 s and makes a file of about 346 MB.");
    expect(vtuFileName("sub dir/My POST.h5", "Median")).toBe("My_POST_Median_voronoi3d.vtu");
    expect(vtuFileName("..h5", "Mode")).toBe("posterior_Mode_voronoi3d.vtu");
  });
});

describe("transparency from uncertainty (§3.1)", () => {
  const params = { model: 1, stat: "Median", stride: 5, iz_step: 1, z_max: null, r_max: 150 };
  const LOGSTD = { on: true, stat: "LogStd" as const, range: [0.05, 0.4] as [number, number], strength: 0.8 };
  const STD = { on: true, stat: "Std" as const, range: [2.1, 85] as [number, number], strength: 0.8 };
  const ENTROPY = { on: true, stat: "Entropy" as const, range: null, strength: 0.8 };

  it("asks the server to choose the statistic (auto) for every kind of model, and keeps the shown one for the same model", () => {
    // Discrete, log-scale, linear-scale and a model without any of them: the web sends `auto`; the server resolves it
    // (Entropy, LogStd, Std or none, design §0), so no model flag is needed in the browser.
    for (const model of [1, 2, 3, 4]) expect(buildUncertaintyStat(model, null)).toBe("auto");
    expect(toRequest(params, "p.h5").uncertainty_stat).toBe("auto");
    expect(toRequest({ ...params, uncertainty_stat: "Std" }, "p.h5").uncertainty_stat).toBe("Std");
    expect(toRequest({ ...params, uncertainty_stat: "auto" }, "p.h5", "LogStd").uncertainty_stat).toBe("LogStd");
    const shown = { params, meta: { ...META, uncertainty_stat: "Std" as const, uncertainty_range: [1, 9], uncertainty_percentiles: [2, 8] } };
    expect(buildUncertaintyStat(1, shown)).toBe("Std"); // the rail's choice, while the form's model is the shown one
    expect(buildUncertaintyStat(2, shown)).toBe("auto");
    expect(buildUncertaintyStat(1, { params, meta: META })).toBe("auto"); // the shown build had no block
  });

  it("never makes the model stale for the uncertainty statistic", () => {
    expect(isStale({ ...params, uncertainty_stat: "Std" }, { ...params })).toBe(false);
    expect(isStale({ ...params, uncertainty_stat: "LogStd" }, { ...params, uncertainty_stat: "auto" })).toBe(false);
  });

  it("writes the hint line at strength 0, 0.8 and 1, continuous and discrete", () => {
    expect(uncertaintyHintText(LOGSTD, 0)).toBe("Solid at LogStd 0.05 decades or less; opacity 0.20 at 0.4 decades or more.");
    expect(uncertaintyHintText({ ...LOGSTD, strength: 1 }, 0)).toBe("Solid at LogStd 0.05 decades or less; hidden at 0.4 decades or more.");
    expect(uncertaintyHintText({ ...LOGSTD, strength: 0 }, 0)).toBe("Strength 0: nothing fades.");
    expect(uncertaintyHintText(STD, 0)).toBe("Solid at Std 2.1 or less; opacity 0.20 at 85 or more.");
    expect(uncertaintyHintText(ENTROPY, 0)).toBe("Opacity 1 at entropy 0, down to 0.20 at entropy 1.");
    expect(uncertaintyHintText({ ...ENTROPY, strength: 1 }, 0)).toBe("Opacity 1 at entropy 0, down to hidden at entropy 1.");
    expect(uncertaintyHintText({ ...ENTROPY, strength: 0 }, 0)).toBe("Strength 0: nothing fades.");
  });

  it("adds the missing-count sentence at 1 and 312, never at 0, in every case", () => {
    expect(missingUncertaintyText(0, "LogStd")).toBeNull();
    expect(missingUncertaintyText(1, "LogStd")).toBe("1 cell has no LogStd value and is never faded.");
    expect(missingUncertaintyText(312, "LogStd")).toBe("312 cells have no LogStd value and are never faded.");
    expect(missingUncertaintyText(12345, "Std")).toBe("12,345 cells have no Std value and are never faded.");
    expect(uncertaintyHintText({ ...LOGSTD, strength: 0 }, 312)).toBe("Strength 0: nothing fades. 312 cells have no LogStd value and are never faded.");
    expect(uncertaintyHintText(ENTROPY, 1)).toBe("Opacity 1 at entropy 0, down to 0.20 at entropy 1. 1 cell has no Entropy value and is never faded.");
  });

  it("formats the slider outputs and aria-valuetext", () => {
    expect(sigmaValueText("LogStd", 0.05)).toBe("LogStd 0.05 decades");
    expect(sigmaValueText("Std", 12.34)).toBe("Std 12.3");
    expect(uncertaintyNumber("Entropy", 0.413)).toBe("0.41");
    expect(strengthValueText(0.8)).toBe("strength 0.8");
    expect(strengthValueText(0.15000000000000002)).toBe("strength 0.15");
    expect(strengthValueText(0)).toBe("0, no fading");
    expect(uncertaintyRangeLegend("LogStd", "M1 rho Median")).toBe("Uncertainty range (LogStd, decades)");
    expect(uncertaintyRangeLegend("Std", "M1 rho Median")).toBe("Uncertainty range (Std, unit of M1 rho Median)");
  });

  it("words the reasons of the disabled states", () => {
    expect(noUncertaintyReason(true, 2)).toBe("This posterior has no Entropy for M2: run integrate_posterior_stats to add it.");
    expect(noUncertaintyReason(false, 1)).toBe("This posterior has no LogStd or Std for M1: run integrate_posterior_stats to add them.");
    expect(noUncertaintyValuesReason("Std")).toBe("Std has no values in the built cells, so nothing can fade.");
    expect(flatUncertaintyReason("LogStd", 0.1)).toBe("Every built cell has LogStd 0.1 decades: the range cannot be set.");
    expect(flatUncertaintyReason("Std", 12.3)).toBe("Every built cell has Std 12.3: the range cannot be set.");
  });

  it("adds the uncertainty and the drawn opacity to the hover readout, with the no-value texts inside and outside", () => {
    expect(hoverUncertaintyText("LogStd", 0.231, 0.54, true, 0.05)).toBe("; LogStd 0.231 decades, opacity 0.54");
    expect(hoverUncertaintyText("Entropy", 0.41, 0.67, true, 0.05)).toBe("; Entropy 0.41, opacity 0.67");
    expect(hoverUncertaintyText("LogStd", Number.NaN, 1, true, 0.05)).toBe("; uncertainty (LogStd): no value (drawn opaque)");
    expect(hoverUncertaintyText("Std", 12.3, 0.05, false, 0.05)).toBe("; Std 12.3 (outside the opaque range: opacity 0.05)");
    expect(hoverUncertaintyText("Std", Number.NaN, 0.05, false, 0.05)).toBe("; uncertainty (Std): no value (outside the opaque range: opacity 0.05)");
  });

  it("fills the column table cells", () => {
    expect(columnUncertaintyCells("LogStd", 43, 0.231, 0.54, true)).toEqual(["0.231", "0.54"]);
    expect(columnUncertaintyCells("LogStd", 43, Number.NaN, 1, true)).toEqual(["no value", "1.00 (no value: opaque)"]);
    expect(columnUncertaintyCells("LogStd", 43, Number.NaN, 0.05, false)).toEqual(["no value", "0.05"]);
    expect(columnUncertaintyCells("LogStd", Number.NaN, 0.2, 0.05, false)).toEqual(["-", "-"]);
  });

  it("adds the transparency sentence to the summary only while on, with the missing count", () => {
    const base = {
      label: "L",
      meta: META,
      view: {
        kind: "integrate_ui.voronoi3d_view" as const,
        version: 1 as const,
        file: "p.h5",
        grid: { im: 1, key: "Median", stride: 1, n_total: 5, iz_step: 1, z_max: null, r_max: 150 },
        threshold: [5, 800] as [number, number],
        opacity_out: 0.05,
        z_scale: 10,
        show_volume: true,
        slices: { x: { on: false, pos: 0 }, y: { on: false, pos: 0 }, z: { on: false, pos: 0 } },
      },
      describe: String,
      focus: null,
    };
    const off = summaryText(base);
    expect(off).toContain("outside opacity 0.05. Vertical exaggeration 10×.");
    expect(summaryText({ ...base, uncertainty: null })).toBe(off);
    expect(summaryText({ ...base, uncertainty: { uo: LOGSTD, nMissing: 0 } })).toContain(
      "outside opacity 0.05. Transparency from LogStd 0.05 to 0.4 decades, strength 0.8. Vertical exaggeration 10×.",
    );
    expect(summaryText({ ...base, uncertainty: { uo: STD, nMissing: 1 } })).toContain(
      "Transparency from Std 2.1 to 85, strength 0.8. 1 cell has no Std value and is never faded. Vertical",
    );
    expect(transparencySentence(ENTROPY, 0)).toBe(" Transparency from Entropy, strength 0.8.");
    expect(transparencySentence(LOGSTD, 312)).toBe(" Transparency from LogStd 0.05 to 0.4 decades, strength 0.8. 312 cells have no LogStd value and are never faded.");
    // strength 0 reads as the slider's aria-valuetext does
    expect(transparencySentence({ ...ENTROPY, strength: 0 }, 0)).toBe(" Transparency from Entropy, strength 0, no fading.");
    expect(transparencySentence({ ...LOGSTD, strength: 0 }, 2)).toBe(
      " Transparency from LogStd 0.05 to 0.4 decades, strength 0, no fading. 2 cells have no LogStd value and are never faded.",
    );
    expect(transparencySentence({ ...LOGSTD, strength: 0.15 }, 0)).toBe(" Transparency from LogStd 0.05 to 0.4 decades, strength 0.15.");
  });

  it("keeps both library calls on their own lines", () => {
    expect(libraryCallLines("a(1)\nb(2)", (l) => `[${l}]`)).toBe("[a(1)]\n[b(2)]");
  });
});
