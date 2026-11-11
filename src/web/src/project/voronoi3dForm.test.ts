import { describe, expect, it } from "vitest";
import type { ExploreSummary, Voronoi3dMeta, Voronoi3dViewState } from "../viz";
import { rampLut } from "../viz/testUtils";
import type { JobEstimate } from "./decision/useJobSlot";
import {
  clampThreshold,
  defaultStat3d,
  duplicatesText,
  estimateText,
  groupDigits,
  initialBuildForm,
  isStale,
  modelsFor3d,
  notInverted3dText,
  ordinal,
  overCapHint,
  slicePositionText,
  slowHint,
  summaryText,
  toParams,
  toRequest,
  validateBuild,
  viewStateJson,
  vtuConfirmText,
  vtuFileName,
  vtuIdleText,
  vtuNeedsConfirm,
  withModel,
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
  it("offers the models with a column statistic and never P", () => {
    const summary = { models: [continuous, discrete, onlyP] } as unknown as ExploreSummary;
    expect(modelsFor3d(summary).map((m) => m.index)).toEqual([1, 2]);
    expect(defaultStat3d(continuous)).toBe("Median");
    expect(defaultStat3d(discrete)).toBe("Mode");
    expect(defaultStat3d({ ...continuous, stats: ["Std", "Mean"] } as SummaryModel)).toBe("Std");
    expect(withModel(form(), discrete)).toMatchObject({ model: 2, stat: "Mode" });
  });

  it("starts with the library defaults", () => {
    expect(initialBuildForm([continuous])).toEqual({ model: 1, stat: "Median", stride: "1", izStep: "1", zMax: "", rMax: "150", strideEdited: false });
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
    expect(toRequest(params!, "sub/POST.h5")).toEqual({ kind: "voronoi3d", path: "sub/POST.h5", model: 1, stat: "Median", stride: 5, iz_step: 1, z_max: null, r_max: 150 });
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
