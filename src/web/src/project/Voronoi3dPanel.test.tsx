import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  clear,
  getSelection,
  setFocus,
  type ExploreSummary,
  type Voronoi3dData,
  type Voronoi3dHover,
  type Voronoi3dMeta,
  type Voronoi3dViewProps,
} from "../viz";
import { hexColour, rampLut } from "../viz/testUtils";
import { jobStatus } from "./decision/fakeJobs";
import { pollConfig, type JobEstimate, type JobStatus } from "./decision/useJobSlot";
import { deferred, errorResponse, json, stubBackend, type Handler, type Recorded } from "./testBackend";
import { forgetVoronoi3dBuilds } from "./useVoronoi3d";
import Voronoi3dPanel from "./Voronoi3dPanel";
import type { Loaded } from "./useExplore";

const fetchVoronoi3d = vi.fn<(jobId: string, signal?: AbortSignal) => Promise<Voronoi3dData>>();
/** What the stand-in's "hover" button reports (a test may change it). */
const HOVER: Voronoi3dHover = { sounding: 3, column: 1, layer: 1, value: 43.21, top: 0, bottom: 0 };
let hoverPayload: Voronoi3dHover = HOVER;

// vtk.js and WebGL do not run in jsdom: the 3D view is a labelled stand-in with buttons that call its callbacks;
// the fetcher is a stub. The selection store is the real one.
vi.mock("../viz", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../viz")>();
  return {
    ...actual,
    fetchVoronoi3d: (jobId: string, signal?: AbortSignal) => fetchVoronoi3d(jobId, signal),
    voronoi3dColour: () => hexColour(0x123456),
    Colorbar: ({ meta }: { meta: { label: string } }) => <div>{`colourbar ${meta.label}`}</div>,
    Voronoi3dView: (p: Voronoi3dViewProps) => (
      <div role="group" aria-label={p.ariaLabel}>
        <span>{`view columns ${p.data.meta.n_columns} focus ${p.focus ?? "none"} zscale ${p.view.z_scale} threshold ${p.view.threshold.join("-")} camera ${p.camera?.preset ?? "none"}:${p.camera?.nonce ?? 0} fade ${p.view.uncertainty_opacity?.on === true ? p.view.uncertainty_opacity.stat : "off"}`}</span>
        <button type="button" onClick={() => p.onPick?.(3)}>
          pick sounding 3
        </button>
        <button type="button" onClick={() => p.onHover?.(hoverPayload)}>
          hover
        </button>
        <button type="button" onClick={() => p.onError?.("webgl", "no context")}>
          fail webgl
        </button>
        <button type="button" onClick={() => p.onError?.("webgl", "the WebGL context was lost")}>
          lose context
        </button>
      </div>
    ),
  };
});

const depth = { z: [0, 2, 5, 10, 20], source: "prior" as const };
const models = [
  { index: 1, name: "resistivity", n_layers: 4, stats: ["Median", "Mean"], is_discrete: false, class_ids: [], class_names: [], class_colours: [], class_source: "none", depth },
  { index: 2, name: "Lithology", n_layers: 4, stats: ["Mode", "P"], is_discrete: true, class_ids: [1, 2], class_names: ["Clay", "Sand"], class_colours: [hexColour(0xff0000), hexColour(0x00ff00)], class_source: "prior", depth },
];
const summaryData = {
  n_soundings: 5,
  has_geometry: true,
  extent: null,
  lines: [{ id: 1, count: 5 }],
  lines_truncated: false,
  scalars: [],
  f5_prior_found: true,
  models,
} as unknown as ExploreSummary;
const loaded = (data: ExploreSummary): Loaded<ExploreSummary> => ({ status: "ok", data, error: null });

const CALL = "ig.post_to_voronoi_columns('post.h5', ii=np.arange(5)[::3], im=1, key='Median', r_max=150, iz_step=1, z_max=None)";
const meta: Voronoi3dMeta = {
  blocks: [],
  bounds: [500000, 501000, 6100000, 6100500, -40, 25],
  byteAlignment: 4,
  clim: [10, 500],
  endianness: "little",
  is_discrete: false,
  iz: [0, 1, 2, 3],
  iz_step: 1,
  library_call: CALL,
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
  stride: 3,
  value_range: [5, 800],
  z: [0, 2, 5, 10, 20],
  z_max: null,
};
const voronoiData = (over: Partial<Voronoi3dMeta> = {}): Voronoi3dData => ({
  meta: { ...meta, ...over },
  xy: new Float32Array([-100, -50, 100, 50]),
  elevation: new Float32Array([0, -5]),
  polyOffset: new Uint32Array([0, 4, 8]),
  polyXy: new Float32Array(16),
  values: new Float32Array([20, 30, 40, Number.NaN, 43.21, 50, 60, 70]),
  sounding: new Uint32Array([0, 3]),
  uncertainty: null,
});

/** A build with a LogStd block (§0): cells 2 and 5 have a value and no LogStd (n_unc_missing 2); cell 3 has no value. */
const CALL_UNC = "ig.post_to_voronoi_columns('post.h5', ii=columns['sounding'], im=1, key='LogStd', r_max=150, iz_step=1, z_max=None)";
const LOGSTD_META: Partial<Voronoi3dMeta> = {
  uncertainty_stat: "LogStd",
  uncertainty_range: [0.02, 0.6],
  uncertainty_percentiles: [0.05, 0.4],
  library_call: `${CALL}\n${CALL_UNC}`,
};
const withUncertainty = (over: Partial<Voronoi3dMeta> = LOGSTD_META, u: number[] = [0.1, 0.2, Number.NaN, 0.3, 0.231, Number.NaN, 0.5, 0.6]): Voronoi3dData => ({
  ...voronoiData(over),
  uncertainty: new Float32Array(u),
});

const estimateOf = (over: Partial<NonNullable<JobEstimate["voronoi3d"]>> = {}, seconds_max = 2): JobEstimate => ({
  n_soundings: 5,
  n_post: 0,
  n_layers: 4,
  prior_bytes: 0,
  post_bytes: 100,
  seconds_min: 0.5,
  seconds_max,
  max_bytes: 1e9,
  voronoi3d: {
    n_columns: 2,
    n_layers: 4,
    layer_cells: 8,
    transfer_bytes: 2_000_000,
    suggested_stride: 3,
    default_layer_cells: 1_500_000,
    max_layer_cells: 12_000_000,
    over_cap: false,
    ...over,
  },
});

const vtuEstimateOf = (over: Partial<NonNullable<JobEstimate["vtu"]>> = {}, seconds_max = 2, seconds_min = 0.5): JobEstimate => ({
  n_soundings: 5,
  n_post: 0,
  n_layers: 4,
  prior_bytes: 0,
  post_bytes: 0,
  seconds_min,
  seconds_max,
  max_bytes: 1e9,
  vtu: { n_wedges: 28_000, file_bytes: 3_400_000, memory_bytes: 10_000_000, max_wedges: 25_000_000, over_cap: false, ...over },
});

type Result = NonNullable<JobStatus["voronoi3d_result"]>;
const resultOf = (over: Partial<Result> = {}): Result => ({
  body_bytes: 1,
  layer_cells: 8,
  max_vtu_wedges: 25_000_000,
  n_columns: 2,
  n_duplicate: 0,
  n_finite_cells: 7,
  n_layers: 4,
  n_vertices: 8,
  n_wedges: 28_000,
  value_range: [5, 800],
  ...over,
});

const vtuDone = (id: string): JobStatus =>
  jobStatus({
    id,
    kind: "voronoi3d_vtu",
    state: "done",
    parent: "v1",
    progress: { done: 1, total: 1, fraction: 1, indeterminate: true },
    voronoi3d_params: { model: 1, stat: "Median", stride: 3, iz_step: 1, z_max: null, r_max: 150 },
    vtu_result: { n_cells: 28_000, n_points: 30_000, file_bytes: 3_400_000 },
  });

const vtuRunning = (id: string): JobStatus =>
  jobStatus({ id, kind: "voronoi3d_vtu", state: "running", parent: "v1", progress: { done: 0, total: 1, fraction: 0, indeterminate: true } });

function backend(
  opts: {
    estimate?: Handler;
    /** The status of a build job (default: done at once with the posted parameters); undefined falls back to that. */
    done?: (body: Record<string, unknown>, id: string) => JobStatus | undefined;
    result?: Partial<Result>;
    vtuEstimate?: Handler;
    /** The statuses of each .vtu job in turn (the last one repeats); default: done at once. */
    vtu?: (id: string) => JobStatus[];
    routes?: Record<string, Handler>;
  } = {},
) {
  const posted: Record<string, Record<string, unknown>> = {};
  const polled: Record<string, number> = {};
  let n = 0;
  let nVtu = 0;
  const { calls } = stubBackend({
    "POST /api/jobs/estimate": (c) => {
      const body = JSON.parse(c.body) as { kind: string };
      if (body.kind === "voronoi3d_vtu") return opts.vtuEstimate ? opts.vtuEstimate(c) : json(vtuEstimateOf());
      return opts.estimate ? opts.estimate(c) : json(estimateOf());
    },
    "POST /api/jobs": (c) => {
      const body = JSON.parse(c.body) as Record<string, unknown>;
      if (body.kind === "voronoi3d_vtu") {
        nVtu += 1;
        const id = `x${nVtu}`;
        posted[id] = body;
        return json(jobStatus({ id, kind: "voronoi3d_vtu", state: "queued", parent: String(body.parent) }));
      }
      n += 1;
      const id = `v${n}`;
      posted[id] = body;
      return json(jobStatus({ id, kind: "voronoi3d", state: "queued" }));
    },
    "GET /api/jobs/:id": (c) => {
      const id = c.path.split("/").pop() ?? "";
      const body = posted[id] ?? {};
      if (id.startsWith("x")) {
        const steps = opts.vtu ? opts.vtu(id) : [vtuDone(id)];
        const k = polled[id] ?? 0;
        polled[id] = k + 1;
        return json(steps[Math.min(k, steps.length - 1)]);
      }
      const custom = opts.done?.(body, id);
      if (custom !== undefined) return json(custom);
      const { kind: _k, path: _p, ...params } = body;
      return json(
        jobStatus({
          id,
          kind: "voronoi3d",
          state: "done",
          progress: { done: 1, total: 1, fraction: 1, indeterminate: true },
          voronoi3d_params: params as JobStatus["voronoi3d_params"],
          voronoi3d_result: resultOf(opts.result),
        }),
      );
    },
    "GET /api/jobs/:id/vtu": () =>
      new Response(new Uint8Array([1, 2, 3]), {
        status: 200,
        headers: { "content-type": "application/octet-stream", "content-disposition": 'attachment; filename="POST_Median_voronoi3d.vtu"' },
      }),
    "DELETE /api/jobs/:id": () => json({}),
    ...opts.routes,
  });
  const bodies = (path: string): Record<string, unknown>[] =>
    calls.filter((c: Recorded) => c.path === path && c.method === "POST").map((c) => JSON.parse(c.body) as Record<string, unknown>);
  return { calls, bodies };
}

const renderPanel = (summary: Loaded<ExploreSummary> = loaded(summaryData)) => render(<Voronoi3dPanel path="sub/POST.h5" summary={summary} map={null} />);
const strideInput = () => screen.getByRole("spinbutton", { name: "Every n-th sounding" }) as HTMLInputElement;
const buildButton = () => screen.getByRole("button", { name: /Build 3D model|Build again/ }) as HTMLButtonElement;

async function built(summary?: Loaded<ExploreSummary>) {
  renderPanel(summary);
  await waitFor(() => expect(strideInput().value).toBe("3"));
  await screen.findByText(/2 columns × 4 layers \(8 prisms at most\)/);
  fireEvent.click(buildButton());
  await screen.findByText(/view columns 2/);
}

describe("Voronoi3dPanel", () => {
  let errorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    clear();
    forgetVoronoi3dBuilds();
    pollConfig.ms = 10;
    fetchVoronoi3d.mockReset();
    fetchVoronoi3d.mockImplementation(async () => voronoiData());
    hoverPayload = HOVER;
    errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
  });

  afterEach(() => {
    clear();
    pollConfig.ms = 500;
    expect(errorSpy).not.toHaveBeenCalled();
    errorSpy.mockRestore();
  });

  it("shows the form with the defaults, estimates and fills in the suggested stride", async () => {
    const { bodies } = backend();
    renderPanel();
    expect(screen.getByText("Choose the settings and press Build 3D model.")).toBeTruthy();
    expect((screen.getByRole("combobox", { name: "Model" }) as HTMLSelectElement).value).toBe("1");
    const stat = screen.getByRole("combobox", { name: "Statistic" }) as HTMLSelectElement;
    expect(stat.value).toBe("Median");
    expect((screen.getByRole("textbox", { name: "Max cell half-width r_max [m]" }) as HTMLInputElement).value).toBe("150");
    expect((screen.getByRole("textbox", { name: "Max depth [m]" }) as HTMLInputElement).placeholder).toBe("full depth (20 m)");
    await waitFor(() => expect(strideInput().value).toBe("3"));
    expect(bodies("/api/jobs/estimate")[0]).toEqual({ kind: "voronoi3d", path: "sub/POST.h5", model: 1, stat: "Median", stride: 1, iz_step: 1, z_max: null, r_max: 150, uncertainty_stat: "auto" });
    await waitFor(() => expect(bodies("/api/jobs/estimate").at(-1)?.stride).toBe(3));
    expect(await screen.findByText("2 columns × 4 layers (8 prisms at most), about 2.0 MB, about 2 s.")).toBeTruthy();
    expect(buildButton().disabled).toBe(false);
    expect(bodies("/api/jobs")).toHaveLength(0); // a build starts only on the click
  });

  it("offers P for a discrete model and switches the statistic with the model", () => {
    backend();
    renderPanel();
    expect(screen.queryByRole("combobox", { name: "Class" })).toBeNull();
    fireEvent.change(screen.getByRole("combobox", { name: "Model" }), { target: { value: "2" } });
    const stat = screen.getByRole("combobox", { name: "Statistic" }) as HTMLSelectElement;
    expect(Array.from(stat.options).map((o) => o.textContent)).toEqual(["Mode (most probable class)", "Probability of class"]);
    expect(stat.value).toBe("Mode");
    expect(screen.queryByRole("combobox", { name: "Class" })).toBeNull();
  });

  describe("probability of a class (§0.1)", () => {
    const PROB_CALL = "ig.post_to_voronoi_columns('post.h5', ii=np.arange(5)[::3], im=2, key='Mode', r_max=150, iz_step=1, z_max=None)\n# values: /M2/P[:, 1, iz] of POST.h5 (class_id 2, Sand), read by the app: post_to_voronoi_columns has no class option yet";
    const probData = (over: Partial<Voronoi3dMeta> = {}): Voronoi3dData => ({
      ...voronoiData({
        is_discrete: true,
        model: 2,
        stat: "P",
        clim: [0, 1],
        log: false,
        value_range: [0, 1],
        class_id: 2,
        class_name: "Sand",
        colour_source: "get_colormap_and_limits('temperature'), 0 to 1",
        library_call: PROB_CALL,
        ...over,
      }),
      values: new Float32Array([0.2, 0.3, 0.4, Number.NaN, 0.623, 0.5, 0.6, 0.7]),
    });
    const classSelect = () => screen.getByRole("combobox", { name: "Class" }) as HTMLSelectElement;
    const statSelect = () => screen.getByRole("combobox", { name: "Statistic" }) as HTMLSelectElement;
    const summaryText = () => document.querySelector(".viz-summary")?.textContent ?? "";

    async function builtProbability(bodies: (path: string) => Record<string, unknown>[], classId = "2") {
      renderPanel();
      await waitFor(() => expect(strideInput().value).toBe("3"));
      fireEvent.change(screen.getByRole("combobox", { name: "Model" }), { target: { value: "2" } });
      fireEvent.change(statSelect(), { target: { value: "P" } });
      fireEvent.change(classSelect(), { target: { value: classId } });
      await waitFor(() => expect(bodies("/api/jobs/estimate").at(-1)?.class_id).toBe(Number(classId)));
      fireEvent.click(buildButton());
      await screen.findByText(/view columns 2/);
    }

    async function copiedState(): Promise<Record<string, unknown>> {
      const writeText = vi.fn(async () => undefined);
      vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
      fireEvent.click(screen.getByRole("button", { name: "Copy view state" }));
      await screen.findByText("Copied.");
      return JSON.parse((writeText.mock.calls[0] as unknown as [string])[0]) as Record<string, unknown>;
    }

    it("shows the Class select after Statistic only for P, with ids and names, the first class by default", () => {
      backend();
      renderPanel();
      fireEvent.change(screen.getByRole("combobox", { name: "Model" }), { target: { value: "2" } });
      fireEvent.change(statSelect(), { target: { value: "P" } });
      expect(Array.from(classSelect().options).map((o) => o.textContent)).toEqual(["1 Clay", "2 Sand"]);
      expect(classSelect().value).toBe("1");
      fireEvent.change(statSelect(), { target: { value: "Mode" } });
      expect(screen.queryByRole("combobox", { name: "Class" })).toBeNull();
      fireEvent.change(statSelect(), { target: { value: "P" } });
      expect(classSelect().value).toBe("1"); // leaving P cleared it
    });

    it("says the class names are assumed when the PRIOR was not found", () => {
      backend();
      const assumed = loaded({ ...summaryData, models: [models[0], { ...models[1], class_source: "assumed" }] } as unknown as ExploreSummary);
      renderPanel(assumed);
      fireEvent.change(screen.getByRole("combobox", { name: "Model" }), { target: { value: "2" } });
      expect(screen.queryByText("Class names and colours are assumed: the PRIOR file was not found.")).toBeNull();
      fireEvent.change(statSelect(), { target: { value: "P" } });
      expect(screen.getByText("Class names and colours are assumed: the PRIOR file was not found.")).toBeTruthy();
    });

    it("sends class_id with stat P, and none with another statistic", async () => {
      fetchVoronoi3d.mockImplementation(async () => probData());
      const { bodies } = backend();
      await builtProbability(bodies);
      expect(bodies("/api/jobs")[0]).toMatchObject({ kind: "voronoi3d", model: 2, stat: "P", class_id: 2 });
      expect(bodies("/api/jobs/estimate").filter((b) => b.kind === "voronoi3d").at(-1)).toMatchObject({ stat: "P", class_id: 2 });
      fireEvent.change(statSelect(), { target: { value: "Mode" } });
      await waitFor(() => expect(bodies("/api/jobs/estimate").at(-1)?.stat).toBe("Mode"));
      expect("class_id" in (bodies("/api/jobs/estimate").at(-1) ?? {})).toBe(false);
    });

    it("makes the model stale on a class change and Build again clears it", async () => {
      fetchVoronoi3d.mockImplementation(async () => probData());
      const { bodies } = backend();
      await builtProbability(bodies);
      expect(screen.queryByText(/The settings changed since this model was built/)).toBeNull();
      fireEvent.change(classSelect(), { target: { value: "1" } });
      expect(screen.getByText(/The settings changed since this model was built/)).toBeTruthy();
      fetchVoronoi3d.mockImplementation(async () => probData({ class_id: 1, class_name: "Clay" }));
      await waitFor(() => expect(bodies("/api/jobs/estimate").at(-1)?.class_id).toBe(1));
      fireEvent.click(screen.getByRole("button", { name: "Build again" }));
      await waitFor(() => expect(screen.queryByText(/The settings changed since this model was built/)).toBeNull());
      expect(bodies("/api/jobs")[1]).toMatchObject({ stat: "P", class_id: 1 });
    });

    it("labels the colour bar, readout, summary and table with the class, with no class legend", async () => {
      fetchVoronoi3d.mockImplementation(async () => probData());
      const { bodies } = backend();
      await builtProbability(bodies);
      expect(screen.getByText("colourbar Probability of class 2 Sand")).toBeTruthy();
      expect(screen.queryByText(/Classes of/)).toBeNull();
      hoverPayload = { ...HOVER, value: 0.623 };
      fireEvent.click(screen.getByRole("button", { name: "hover" }));
      expect(await screen.findByText(/^M2 Lithology Probability of class 2 Sand: 0\.623 \(sounding #3/)).toBeTruthy();
      await waitFor(() => expect(summaryText()).toContain("M2 Lithology Probability of class 2 Sand, 2 columns × 4 layers, values 0 to 1 (linear). Opaque: 0 to 1;"));
      fireEvent.click(screen.getByText("pick sounding 3"));
      expect(await screen.findByRole("columnheader", { name: "Probability of class 2 Sand" })).toBeTruthy();
    });

    it("uses a 0 to 1 linear opaque range read as a probability", async () => {
      fetchVoronoi3d.mockImplementation(async () => probData());
      const { bodies } = backend();
      await builtProbability(bodies);
      const lo = screen.getByRole("slider", { name: "Lowest value drawn opaque" }) as HTMLInputElement;
      const hi = screen.getByRole("slider", { name: "Highest value drawn opaque" }) as HTMLInputElement;
      expect(lo.max).toBe("200");
      expect(lo.getAttribute("aria-valuetext")).toBe("probability 0");
      expect(hi.getAttribute("aria-valuetext")).toBe("probability 1");
      fireEvent.change(lo, { target: { value: "70" } });
      expect(lo.getAttribute("aria-valuetext")).toBe("probability 0.35");
    });

    it("shows the caption with the app-read comment line and the visible hint, for P only", async () => {
      fetchVoronoi3d.mockImplementation(async () => probData());
      const { bodies } = backend();
      await builtProbability(bodies);
      expect(document.querySelector(".view3d-call pre")?.textContent ?? document.body.textContent).toContain("# values: /M2/P[:, 1, iz] of POST.h5 (class_id 2, Sand), read by the app");
      const hint = document.querySelector(".view3d-probability-note");
      expect(hint?.textContent).toBe(
        "Probability of class 2 Sand: the cells come from post_to_voronoi_columns; the probabilities are read from /M2/P by this app, because the library has no class option yet. The picture is not a library figure.",
      );
      expect(hint?.querySelector("code")?.textContent).toBe("/M2/P");
    });

    it("has no probability hint for another statistic", async () => {
      backend();
      await built();
      expect(document.querySelector(".view3d-probability-note")).toBeNull();
    });

    it("copies grid.class_id for P and none otherwise", async () => {
      fetchVoronoi3d.mockImplementation(async () => probData());
      const { bodies } = backend();
      await builtProbability(bodies);
      const state = await copiedState();
      expect(state).toMatchObject({ version: 1, grid: { im: 2, key: "P", class_id: 2 }, threshold: [0, 1] });
      cleanup();
      forgetVoronoi3dBuilds();
      fetchVoronoi3d.mockImplementation(async () => voronoiData());
      backend();
      await built();
      expect((await copiedState()).grid).not.toHaveProperty("class_id");
    });

    it("uses Entropy for the uncertainty of a probability, with no Std/LogStd select", async () => {
      fetchVoronoi3d.mockImplementation(async () => ({
        ...probData({ uncertainty_stat: "Entropy", uncertainty_range: [0, 0.9], uncertainty_percentiles: [0.1, 0.8] }),
        uncertainty: new Float32Array([0.1, 0.2, Number.NaN, 0.3, 0.41, Number.NaN, 0.5, 0.6]),
      }));
      const { bodies } = backend();
      await builtProbability(bodies);
      const box = screen.getByRole("checkbox", { name: "Transparency from uncertainty" }) as HTMLInputElement;
      expect(box.disabled).toBe(false);
      fireEvent.click(box);
      expect(screen.queryByRole("combobox", { name: "Uncertainty statistic" })).toBeNull();
      expect(screen.queryByRole("slider", { name: "Solid below" })).toBeNull();
      expect((screen.getByRole("slider", { name: "Strength" }) as HTMLInputElement).disabled).toBe(false);
      expect(screen.getByText(/^Opacity 1 at entropy 0, down to 0\.20 at entropy 1\./)).toBeTruthy();
      await waitFor(() => expect(summaryText()).toContain("Transparency from Entropy, strength 0.8."));
      expect(await copiedState()).toMatchObject({ grid: { key: "P", class_id: 2 }, uncertainty_opacity: { on: true, stat: "Entropy", range: null } });
    });
  });

  it("marks invalid fields and disables Build", async () => {
    backend();
    renderPanel();
    await waitFor(() => expect(strideInput().value).toBe("3"));
    fireEvent.change(strideInput(), { target: { value: "0" } });
    expect(strideInput().getAttribute("aria-invalid")).toBe("true");
    const err = screen.getByText("Every n-th sounding must be a whole number from 1 to 5");
    expect(strideInput().getAttribute("aria-describedby")).toBe(err.id);
    expect(buildButton().disabled).toBe(true);
    fireEvent.change(strideInput(), { target: { value: "2" } });
    fireEvent.change(screen.getByRole("textbox", { name: "Max cell half-width r_max [m]" }), { target: { value: "-1" } });
    expect(screen.getByText("r_max must be a number above 0")).toBeTruthy();
    expect(buildButton().disabled).toBe(true);
  });

  it("keeps a typed stride and offers the suggested one when it is smaller", async () => {
    const { bodies } = backend();
    renderPanel();
    fireEvent.change(strideInput(), { target: { value: "2" } });
    await waitFor(() => expect(bodies("/api/jobs/estimate").length).toBeGreaterThan(0));
    await screen.findByText(/building and drawing can be slow/);
    expect(strideInput().value).toBe("2");
    expect(screen.getByText(/Fewer than every 3rd sounding: building and drawing can be slow./)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Use every 3rd" }));
    expect(strideInput().value).toBe("3");
  });

  it("refuses to build over the cap and says what to do", async () => {
    backend({ estimate: () => json(estimateOf({ over_cap: true, suggested_stride: 22, layer_cells: 13_000_000 })) });
    renderPanel();
    expect(await screen.findByText("Too large to draw in the browser: use every 22nd sounding or more, or every n-th layer.")).toBeTruthy();
    expect(buildButton().disabled).toBe(true);
  });

  it("says when the file cannot give a 3D model, and when jobs are switched off", async () => {
    backend({ estimate: () => errorResponse(409) });
    const { unmount } = renderPanel();
    expect(await screen.findByText(/The 3D model cannot be built from this file/)).toBeTruthy();
    unmount();
    backend({ estimate: () => errorResponse(404) });
    renderPanel();
    expect(await screen.findByText("Jobs are disabled on this server")).toBeTruthy();
    expect(screen.queryByRole("form", { name: "Build the 3D model" })).toBeNull();
  });

  it("explains a file without coordinates and builds no form", () => {
    backend();
    renderPanel(loaded({ ...summaryData, has_geometry: false } as ExploreSummary));
    expect(screen.getByText(/This file has no coordinates \(UTMX, UTMY\)/)).toBeTruthy();
    expect(screen.queryByRole("form")).toBeNull();
  });

  it("builds on click, shows the model with the library call and follows the shared focus", async () => {
    const { bodies } = backend();
    await built();
    expect(bodies("/api/jobs")[0]).toEqual({ kind: "voronoi3d", path: "sub/POST.h5", model: 1, stat: "Median", stride: 3, iz_step: 1, z_max: null, r_max: 150, uncertainty_stat: "auto" });
    expect(fetchVoronoi3d).toHaveBeenCalledWith("v1", expect.anything());
    expect(screen.getByRole("group", { name: "3D model of M1 resistivity Median" })).toBeTruthy();
    // ADR-0016 (view-3d §2): the function named; the call folded behind a closed Show Python, no Copy as Python.
    expect(screen.getByText(/^Library call:/).textContent).toBe("Library call: integrate.post_to_voronoi_columns");
    const fold = screen.getByText(CALL).closest("details") as HTMLDetailsElement;
    expect(fold.open).toBe(false);
    expect(fold.querySelector("summary")?.getAttribute("aria-label")).toBe("Show Python for the 3D build");
    expect(fold.querySelector("button")).toBeNull();
    expect(screen.getByText(/2 columns × 4 layers, 7 prisms \(cells without a value are left out\)/)).toBeTruthy();
    expect(screen.getByText("colourbar M1 resistivity Median")).toBeTruthy();
    expect(screen.getByText("Point at a prism to read its value.")).toBeTruthy();
    expect(screen.getByText("Focus a sounding to list its values.")).toBeTruthy();

    // a pick in 3D is the shared focus; the view reads it back
    fireEvent.click(screen.getByRole("button", { name: "pick sounding 3" }));
    expect(getSelection().focus).toBe(3);
    expect(await screen.findByText(/focus 3 zscale/)).toBeTruthy();
    expect(screen.getByText("Focus: sounding #3, line -, x 500600 m, y 6100300 m.")).toBeTruthy();
    const table = screen.getByRole("table");
    expect(table.querySelectorAll("tbody tr")).toHaveLength(4);
    expect(table.querySelector("tbody tr")?.textContent).toBe("00 to 220 to 1843.2");

    // a focus set elsewhere (Explore) on a sounding that was not built
    act(() => setFocus(1, 1));
    expect(screen.getByText("Focus sounding #1 is not in the 3D model (every 3rd sounding was built).")).toBeTruthy();
  });

  it("reads the hovered prism", async () => {
    backend();
    await built();
    fireEvent.click(screen.getByRole("button", { name: "hover" }));
    expect(
      await screen.findByText("M1 resistivity Median: 43.2 (sounding #3, line -, layer 1: depth 2 to 5 m, elevation 18 to 15 m)"),
    ).toBeTruthy();
  });

  it("fills the window and goes back with the button or Esc, without a new build", async () => {
    const { calls } = backend();
    await built();
    const before = calls.length;
    const layout = () => document.querySelector(".view3d-layout") as HTMLElement;
    fireEvent.click(screen.getByRole("button", { name: "Fill window" }));
    expect(layout().classList.contains("view3d-layout--fill")).toBe(true);
    expect(document.documentElement.classList.contains("view3d-filling")).toBe(true);
    expect(layout().textContent).toContain("colourbar "); // the colourbar moves into the enlarged view
    fireEvent.keyDown(document, { key: "Escape" });
    expect(layout().classList.contains("view3d-layout--fill")).toBe(false);
    expect(document.documentElement.classList.contains("view3d-filling")).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Fill window" }));
    fireEvent.click(screen.getByRole("button", { name: "Back to the page (Esc)" }));
    expect(layout().classList.contains("view3d-layout--fill")).toBe(false);
    expect(screen.getByText(/view columns 2/)).toBeTruthy();
    expect(calls.length).toBe(before);
  });

  it("asks the browser for full screen, and fills the window where it refuses", async () => {
    backend();
    await built();
    const layout = document.querySelector(".view3d-layout") as HTMLElement;
    const request = vi.fn(() => Promise.reject(new Error("not allowed")));
    Object.defineProperty(layout, "requestFullscreen", { value: request, configurable: true });
    fireEvent.click(screen.getByRole("button", { name: "Full screen" }));
    expect(request).toHaveBeenCalledTimes(1);
    expect(await screen.findByRole("button", { name: "Back to the page (Esc)" })).toBeTruthy();
    expect(layout.classList.contains("view3d-layout--fill")).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Back to the page (Esc)" }));
    expect(document.documentElement.classList.contains("view3d-filling")).toBe(false);
  });

  it("changes the view from the rail without calling the server", async () => {
    const { calls } = backend();
    await built();
    const before = calls.length;
    fireEvent.change(screen.getByRole("slider", { name: "Vertical exaggeration" }), { target: { value: "25" } });
    expect(screen.getByText(/zscale 25/)).toBeTruthy();
    const low = screen.getByRole("slider", { name: "Lowest value drawn opaque" });
    fireEvent.change(low, { target: { value: "100" } });
    expect(low.getAttribute("aria-valuetext")).toBe("63.2 (M1 resistivity Median)");
    fireEvent.click(screen.getByRole("button", { name: "Full range" }));
    expect(screen.getByText(/threshold 5-800/)).toBeTruthy();
    const x = screen.getByRole("slider", { name: "X slice position" }) as HTMLInputElement;
    expect(x.disabled).toBe(true);
    fireEvent.click(screen.getByRole("checkbox", { name: "X slice (easting)" }));
    expect(x.disabled).toBe(false);
    expect(screen.getByText("x = 500 500 m")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "From south" }));
    expect(screen.getByText(/camera south:1/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Reset camera" }));
    expect(screen.getByText(/camera reset:2/)).toBeTruthy();
    fireEvent.click(screen.getByRole("checkbox", { name: "Show volume" }));
    expect((screen.getByRole("slider", { name: "Lowest value drawn opaque" }) as HTMLInputElement).disabled).toBe(true);
    expect(calls.length).toBe(before);
  });

  it("is stale when a build field changes, and keeps the old model visible", async () => {
    backend();
    await built();
    expect(screen.queryByText(/The settings changed since this model was built/)).toBeNull();
    fireEvent.change(screen.getByRole("textbox", { name: "Max cell half-width r_max [m]" }), { target: { value: "100" } });
    expect(screen.getByText("The settings changed since this model was built: press Build again to apply them.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Build again" })).toBeTruthy();
    expect(screen.getByText(/view columns 2/)).toBeTruthy();
    fireEvent.change(screen.getByRole("textbox", { name: "Max cell half-width r_max [m]" }), { target: { value: "150" } });
    expect(screen.queryByText(/The settings changed since this model was built/)).toBeNull();
  });

  it("says when the library failed", async () => {
    backend({ done: () => jobStatus({ id: "v1", kind: "voronoi3d", state: "failed", error_code: "library_error" }) });
    renderPanel();
    await waitFor(() => expect(strideInput().value).toBe("3"));
    fireEvent.click(buildButton());
    expect(await screen.findByText("The library could not build the 3D model.")).toBeTruthy();
  });

  it("says when the model expired", async () => {
    fetchVoronoi3d.mockImplementation(async () => {
      const { ArrayError } = await import("../viz");
      throw new ArrayError("status", 404);
    });
    backend();
    renderPanel();
    await waitFor(() => expect(strideInput().value).toBe("3"));
    fireEvent.click(buildButton());
    expect(await screen.findByText("This 3D model expired: build it again.")).toBeTruthy();
  });

  it("says when WebGL is missing, and offers a redraw after a lost context", async () => {
    backend();
    await built();
    fireEvent.click(screen.getByRole("button", { name: "lose context" }));
    expect(screen.getByText("The 3D view lost its graphics context.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Redraw" }));
    fireEvent.click(screen.getByRole("button", { name: "fail webgl" }));
    expect(screen.getByText(/3D needs WebGL, which this browser does not provide/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Download .vtu" })).toBeTruthy();
  });

  it("opens the native viewer with the same view state as Copy view state (ADR-0012)", async () => {
    const { calls } = backend({ routes: { "POST /api/jobs/:id/native-view": () => json({ opened: true }) } });
    await built();
    fireEvent.change(screen.getByRole("slider", { name: "Vertical exaggeration" }), { target: { value: "25" } });
    fireEvent.click(screen.getByRole("button", { name: "Open in native viewer" }));
    expect(await screen.findByText(/Opened in a native window/)).toBeTruthy();
    const call = calls.find((c) => c.path.endsWith("/native-view"));
    expect(call?.path).toBe("/api/jobs/v1/native-view");
    expect(call?.contentType).toBe("application/json");
    expect(JSON.parse(call?.body ?? "{}")).toMatchObject({
      kind: "integrate_ui.voronoi3d_view",
      version: 1,
      file: "sub/POST.h5",
      threshold: [5, 800],
      opacity_out: 0.05,
      z_scale: 25,
      show_volume: true,
    });
  });

  it.each([
    [409, "the native viewer is not installed", "The native viewer is not installed on the server: run uv sync --extra desktop, then restart integrate-ui."],
    [409, "the server has no display", "The server has no display: the native viewer opens on the machine that runs integrate-ui."],
    [404, "No such job", "This 3D model has expired: build it again."],
    [500, "boom <b>", "The native viewer could not be opened."],
  ])("explains a refused native viewer (%i %s)", async (status, detail, text) => {
    backend({ routes: { "POST /api/jobs/:id/native-view": () => json({ detail }, status) } });
    await built();
    fireEvent.click(screen.getByRole("button", { name: "Open in native viewer" }));
    expect((await screen.findByRole("alert")).textContent).toBe(text);
  });

  it("copies the view state as JSON and says so", async () => {
    backend();
    await built();
    const writeText = vi.fn(async () => undefined);
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    fireEvent.click(screen.getByRole("button", { name: "Copy view state" }));
    expect(await screen.findByText("Copied.")).toBeTruthy();
    const text = (writeText.mock.calls[0] as unknown as [string])[0];
    expect(text.split("\n")[1]).toBe('  "kind": "integrate_ui.voronoi3d_view",');
    expect(JSON.parse(text)).toMatchObject({
      version: 1,
      file: "sub/POST.h5",
      grid: { im: 1, key: "Median", stride: 3, n_total: 5, iz_step: 1, z_max: null, r_max: 150 },
      threshold: [5, 800],
      opacity_out: 0.05,
      z_scale: 10,
      show_volume: true,
    });
    expect(screen.queryByRole("button", { name: /Copy as Python/ })).toBeNull();
  });

  it("shows the view state in a text box when the clipboard fails", async () => {
    backend();
    await built();
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText: vi.fn(async () => Promise.reject(new Error("denied"))) } });
    fireEvent.click(screen.getByRole("button", { name: "Copy view state" }));
    const box = (await screen.findByRole("textbox", { name: /copy the view state from here/ })) as HTMLTextAreaElement;
    expect(box.readOnly).toBe(true);
    expect(box.value).toContain('"integrate_ui.voronoi3d_view"');
  });

  it("summarises the view for screen readers", async () => {
    backend();
    await built();
    expect(
      await screen.findByText(
        "M1 resistivity Median, 2 columns × 4 layers, values 10 to 500 (logarithmic). Opaque: 5 to 800; outside opacity 0.05. Vertical exaggeration 10×. Slices: none. Volume shown. Focus: no sounding is focused.",
      ),
    ).toBeTruthy();
  });

  describe("library message of a failed build (§5.1)", () => {
    const DETAIL = "ValueError: post_to_voronoi_columns: <b>soundings</b> with identical X, Y in <path>";

    it("shows the library message as text under the constant headline, and copies it", async () => {
      backend({ done: () => jobStatus({ id: "v1", kind: "voronoi3d", state: "failed", error_code: "library_error", error_detail: DETAIL }) });
      renderPanel();
      await waitFor(() => expect(strideInput().value).toBe("3"));
      fireEvent.click(buildButton());
      const alert = await screen.findByRole("alert");
      expect(alert.textContent).toBe("The library could not build the 3D model.");
      const label = screen.getByText("Library message");
      const pre = document.getElementById(alert.getAttribute("aria-describedby") ?? "") as HTMLElement;
      expect(pre.tagName).toBe("PRE");
      expect(pre.textContent).toBe(DETAIL);
      expect(pre.querySelector("b")).toBeNull(); // rendered as text, never HTML
      expect(pre.getAttribute("aria-labelledby")).toBe(label.id);
      expect(label.id.endsWith("-detail-label")).toBe(true);

      const writeText = vi.fn(async () => undefined);
      vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
      fireEvent.click(screen.getByRole("button", { name: "Copy message" }));
      expect(await screen.findByText("Copied.")).toBeTruthy();
      expect(writeText).toHaveBeenCalledWith(DETAIL);
    });

    it("selects the message and says how to copy it when the clipboard fails", async () => {
      backend({ done: () => jobStatus({ id: "v1", kind: "voronoi3d", state: "failed", error_code: "library_error", error_detail: DETAIL }) });
      renderPanel();
      await waitFor(() => expect(strideInput().value).toBe("3"));
      fireEvent.click(buildButton());
      await screen.findByText("Library message");
      vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText: vi.fn(async () => Promise.reject(new Error("denied"))) } });
      fireEvent.click(screen.getByRole("button", { name: "Copy message" }));
      expect(await screen.findByText("Press Ctrl+C to copy (Cmd+C on macOS).")).toBeTruthy();
      expect(window.getSelection()?.rangeCount).toBe(1);
    });

    it("shows no library message for a timeout without one, nor for a cancel", async () => {
      backend({ done: () => jobStatus({ id: "v1", kind: "voronoi3d", state: "failed", error_code: "timed_out", error_detail: null }) });
      const { unmount } = renderPanel();
      await waitFor(() => expect(strideInput().value).toBe("3"));
      fireEvent.click(buildButton());
      expect((await screen.findByRole("alert")).textContent).toBe("The run took too long and was stopped");
      expect(screen.queryByText("Library message")).toBeNull();
      expect(document.querySelector("pre")).toBeNull();
      unmount();

      backend({ done: () => jobStatus({ id: "v1", kind: "voronoi3d", state: "running", progress: { done: 0, total: 1, fraction: 0, indeterminate: true } }) });
      renderPanel();
      await waitFor(() => expect(strideInput().value).toBe("3"));
      fireEvent.click(buildButton());
      fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
      expect((await screen.findByRole("alert")).textContent).toBe("The run was cancelled");
      expect(screen.queryByText("Library message")).toBeNull();
    });
  });

  describe("soundings not inverted in this run (inversion-rejection §8)", () => {
    const NONE = "None of the chosen soundings was inverted in this run, so there is no model to build.";

    it("says in the estimate how many will be left out, and under the caption how many were", async () => {
      backend({ estimate: () => json({ ...estimateOf(), n_not_inverted: 3 }) });
      fetchVoronoi3d.mockImplementation(async () => voronoiData({ n_not_inverted: 3 }));
      renderPanel();
      expect(await screen.findByText(/8 prisms at most.* 3 soundings were not inverted in this run and will be left out\./)).toBeTruthy();
      await waitFor(() => expect(strideInput().value).toBe("3"));
      fireEvent.click(buildButton());
      await screen.findByText(/view columns 2/);
      const line = screen.getByText("3 soundings were not inverted in this run and are left out.");
      expect(line.className).toContain("hint");
    });

    it("has no such line for an ordinary posterior", async () => {
      backend();
      await built();
      expect(screen.queryByText(/not inverted in this run/)).toBeNull();
    });

    it("shows its own text when none of the chosen soundings was inverted: on the estimate", async () => {
      backend({ estimate: () => json({ detail: "no sounding was inverted in this run" }, 409) });
      renderPanel();
      expect(await screen.findByText(NONE)).toBeTruthy();
      expect(screen.queryByText(/cannot be built from this file/)).toBeNull();
    });

    it("and on the start", async () => {
      backend({ routes: { "POST /api/jobs": () => json({ detail: "no sounding was inverted in this run" }, 409) } });
      renderPanel();
      await waitFor(() => expect(strideInput().value).toBe("3"));
      await screen.findByText(/2 columns × 4 layers \(8 prisms at most\)/);
      fireEvent.click(buildButton());
      expect((await screen.findByRole("alert")).textContent).toBe(NONE);
    });
  });

  describe("duplicate locations line (§2)", () => {
    it("is absent when no sounding shares a location", async () => {
      backend({ result: { n_duplicate: 0 } });
      await built();
      expect(screen.queryByText(/share(s)? a location/)).toBeNull();
    });

    it("is singular for one sounding", async () => {
      backend({ result: { n_duplicate: 1 } });
      await built();
      const line = screen.getByText(
        "1 sounding shares a location with another sounding and is not shown (only the first one at that location has a column).",
      );
      expect(line.className).toContain("hint");
      expect(line.getAttribute("role")).toBeNull();
    });

    it("counts with thousands separators, joins the summary and explains a focus without a column", async () => {
      fetchVoronoi3d.mockImplementation(async () => ({ ...voronoiData(), sounding: new Uint32Array([0, 6]) }));
      backend({ result: { n_duplicate: 1234 } });
      await built();
      const sentence = "1,234 soundings share a location with another sounding and are not shown (only the first one at each location has a column).";
      expect(screen.getByText(sentence)).toBeTruthy();
      expect(await screen.findByText((t) => t.endsWith(`Focus: no sounding is focused. ${sentence}`))).toBeTruthy();
      act(() => setFocus(3, 1));
      expect(screen.getByText("Focus sounding #3 is not in the 3D model (it shares a location with another sounding, or it has no value).")).toBeTruthy();
    });
  });

  describe(".vtu export (§6)", () => {
    const download = () => screen.getByRole("button", { name: "Download .vtu" }) as HTMLButtonElement;
    const IDLE = "28,000 wedges, about 3.4 MB, about 2 s to write. Opens in ParaView or pyvista.";

    it("estimates once the build is there and shows the size", async () => {
      const { bodies } = backend();
      await built();
      expect(await screen.findByText(IDLE)).toBeTruthy();
      expect(bodies("/api/jobs/estimate").filter((b) => b.kind === "voronoi3d_vtu")).toEqual([{ kind: "voronoi3d_vtu", parent: "v1" }]);
      expect(bodies("/api/jobs").filter((b) => b.kind === "voronoi3d_vtu")).toHaveLength(0);
      expect(download().disabled).toBe(false);
    });

    it("waits for the estimate when clicked while estimating, then starts", async () => {
      const pending = deferred<Response>();
      const { bodies } = backend({ vtuEstimate: () => pending.promise });
      await built();
      expect(await screen.findByText("Estimating the .vtu size...")).toBeTruthy();
      fireEvent.click(download());
      expect(bodies("/api/jobs").filter((b) => b.kind === "voronoi3d_vtu")).toHaveLength(0);
      pending.resolve(json(vtuEstimateOf()));
      await waitFor(() => expect(bodies("/api/jobs").filter((b) => b.kind === "voronoi3d_vtu")).toEqual([{ kind: "voronoi3d_vtu", parent: "v1" }]));
      expect(await screen.findByText("The .vtu file is ready.")).toBeTruthy();
    });

    it("asks first above AUTO_SECONDS; Do not run returns the focus to Download .vtu", async () => {
      const { bodies } = backend({ vtuEstimate: () => json(vtuEstimateOf({}, 120, 20)) });
      await built();
      await screen.findByText(/28,000 wedges, about 3.4 MB, about 2 min to write/);
      fireEvent.click(download());
      const group = screen.getByRole("group", { name: "Cost estimate" });
      expect(group.textContent).toContain("Writing the .vtu file takes 20 s to 2 min and makes a file of about 3.4 MB.");
      expect(download().disabled).toBe(true);
      fireEvent.click(screen.getByRole("button", { name: "Do not run" }));
      await waitFor(() => expect(document.activeElement).toBe(download()));
      expect(screen.getByText(/28,000 wedges/)).toBeTruthy();
      expect(bodies("/api/jobs").filter((b) => b.kind === "voronoi3d_vtu")).toHaveLength(0);
    });

    it("asks first for a file above 1 GB even when it is quick", async () => {
      backend({ vtuEstimate: () => json(vtuEstimateOf({ file_bytes: 1_500_000_000 }, 5)) });
      await built();
      await screen.findByText(/about 1500 MB, about 5 s to write/);
      fireEvent.click(download());
      expect(screen.getByRole("group", { name: "Cost estimate" }).textContent).toContain("makes a file of about 1500 MB");
    });

    it("runs with progress and cancels; the focus goes back to Download .vtu", async () => {
      const { calls } = backend({ vtuEstimate: () => json(vtuEstimateOf({}, 120, 20)), vtu: (id) => [vtuRunning(id)] });
      await built();
      await screen.findByText(/28,000 wedges/);
      fireEvent.click(download());
      fireEvent.click(screen.getByRole("button", { name: "Run anyway" }));
      expect(await screen.findByText("Running: .vtu file")).toBeTruthy();
      expect(screen.getByRole("progressbar", { name: "Progress of .vtu file" })).toBeTruthy();
      expect(download().disabled).toBe(true);
      expect(screen.getByRole("button", { name: "Build 3D model" })).toBeTruthy(); // the rest stays usable
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      const cancelled = await screen.findByText("The .vtu export was cancelled.");
      expect(cancelled.getAttribute("role")).toBeNull();
      expect(screen.queryByRole("alert")).toBeNull();
      await waitFor(() => expect(calls.some((c) => c.method === "DELETE" && c.path === "/api/jobs/x1")).toBe(true));
      await waitFor(() => expect(document.activeElement).toBe(download()));
    });

    it("offers the finished file as a plain link and checks it is still there", async () => {
      const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
      const { calls } = backend();
      await built();
      await screen.findByText(IDLE);
      fireEvent.click(download());
      expect(await screen.findByText("The .vtu file is ready.")).toBeTruthy();
      const link = screen.getByRole("link", { name: "Save POST_Median_voronoi3d.vtu (3.4 MB)" }) as HTMLAnchorElement;
      expect(link.getAttribute("href")).toBe("/api/jobs/x1/vtu");
      expect(link.getAttribute("download")).toBe("POST_Median_voronoi3d.vtu");
      expect(download().disabled).toBe(false);
      fireEvent.click(link);
      await waitFor(() => expect(click).toHaveBeenCalledTimes(1));
      expect(calls.some((c) => c.method === "GET" && c.path === "/api/jobs/x1/vtu")).toBe(true);
      click.mockRestore();
    });

    it("says when the finished file expired", async () => {
      const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
      backend({ routes: { "GET /api/jobs/:id/vtu": () => errorResponse(404) } });
      await built();
      await screen.findByText(IDLE);
      fireEvent.click(download());
      fireEvent.click(await screen.findByRole("link", { name: /Save POST_Median_voronoi3d.vtu/ }));
      expect(await screen.findByText("This .vtu file expired: press Download .vtu to write it again.")).toBeTruthy();
      expect(click).not.toHaveBeenCalled();
      click.mockRestore();
    });

    it("shows the failure headline and the library message", async () => {
      const detail = "MemoryError: Unable to allocate 3.1 GiB";
      backend({ vtu: (id) => [jobStatus({ id, kind: "voronoi3d_vtu", state: "failed", error_code: "library_error", error_detail: detail })] });
      await built();
      await screen.findByText(IDLE);
      fireEvent.click(download());
      expect((await screen.findByRole("alert")).textContent).toBe("The library could not write the .vtu file.");
      expect(screen.getByText(detail).tagName).toBe("PRE");
      expect(download().disabled).toBe(false);
    });

    it("refuses above the server's cap, before any estimate", async () => {
      const pending = deferred<Response>();
      backend({ result: { n_wedges: 30_000_000, max_vtu_wedges: 25_000_000 }, vtuEstimate: () => pending.promise });
      await built();
      const text = 'Too many cells for a .vtu export (30,000,000 wedges; the limit is 25000000): use a larger "Every n-th sounding" or "Every n-th layer" and build again.';
      const line = screen.getByText(text);
      expect(download().disabled).toBe(true);
      const describedBy = download().getAttribute("aria-describedby") ?? "";
      expect(document.getElementById(describedBy)?.contains(line)).toBe(true);
      pending.resolve(json(vtuEstimateOf({ n_wedges: 30_000_000, over_cap: true })));
      await waitFor(() => expect(screen.getByText(text)).toBeTruthy());
      expect(download().disabled).toBe(true);
    });
  });

  describe("transparency from uncertainty (§3.1)", () => {
    const BOTH = loaded({
      ...summaryData,
      models: [{ ...models[0], stats: ["Median", "Mean", "LogStd", "Std"] }, models[1]],
    } as unknown as ExploreSummary);
    const checkbox = () => screen.getByRole("checkbox", { name: "Transparency from uncertainty" }) as HTMLInputElement;
    const slider = (name: string) => screen.getByRole("slider", { name }) as HTMLInputElement;
    const statSelect = () => screen.getByRole("combobox", { name: "Uncertainty statistic" }) as HTMLSelectElement;
    const summaryText = () => document.querySelector(".viz-summary")?.textContent ?? "";
    const NOTE =
      "Transparency from LogStd (/M1/LogStd, integrate_posterior_stats) is a display option of this app: plot_voronoi_3d has no such option, " +
      "so this picture is not the library figure. Faded colours mix with what is behind them; read values from the hover readout.";
    const BASE_HOVER = "M1 resistivity Median: 43.2 (sounding #3, line -, layer 1: depth 2 to 5 m, elevation 18 to 15 m)";
    const STD_DATA = () =>
      withUncertainty(
        { uncertainty_stat: "Std", uncertainty_range: [1, 300], uncertainty_percentiles: [2, 80], library_call: `${CALL}\n${CALL_UNC.replace("LogStd", "Std")}` },
        [3, 5, 8, Number.NaN, 12, 40, 90, 300],
      );

    async function builtModel2(bodies: (path: string) => Record<string, unknown>[]) {
      renderPanel();
      await waitFor(() => expect(strideInput().value).toBe("3"));
      fireEvent.change(screen.getByRole("combobox", { name: "Model" }), { target: { value: "2" } });
      await waitFor(() => expect(bodies("/api/jobs/estimate").at(-1)?.model).toBe(2));
      fireEvent.click(buildButton());
      await screen.findByText(/view columns 2/);
    }

    async function copiedState(): Promise<Record<string, unknown>> {
      const writeText = vi.fn(async () => undefined);
      vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
      fireEvent.click(screen.getByRole("button", { name: "Copy view state" }));
      await screen.findByText("Copied.");
      return JSON.parse((writeText.mock.calls[0] as unknown as [string])[0]) as Record<string, unknown>;
    }

    it("asks for the statistic automatically and, without LogStd or Std, disables the checkbox with the reason", async () => {
      const { bodies } = backend();
      await built();
      expect(bodies("/api/jobs")[0]?.uncertainty_stat).toBe("auto");
      const box = checkbox();
      expect(box.disabled).toBe(true);
      expect(box.checked).toBe(false);
      const reason = screen.getByText("This posterior has no LogStd or Std for M1: run integrate_posterior_stats to add them.");
      expect(box.getAttribute("aria-describedby")).toBe(reason.id);
      expect(screen.queryByRole("slider", { name: "Strength" })).toBeNull();
      expect(screen.queryByRole("combobox", { name: "Uncertainty statistic" })).toBeNull();
      expect(screen.queryByText(/display option of this app/)).toBeNull();
      expect(await copiedState()).not.toHaveProperty("uncertainty_opacity");
    });

    it("names Entropy in the reason for a discrete model, and asks for it automatically", async () => {
      fetchVoronoi3d.mockImplementation(async () => voronoiData({ is_discrete: true, model: 2, stat: "Mode" }));
      const { bodies } = backend();
      await builtModel2(bodies);
      expect(bodies("/api/jobs")[0]).toMatchObject({ model: 2, stat: "Mode", uncertainty_stat: "auto" });
      expect(checkbox().disabled).toBe(true);
      const reason = screen.getByText("This posterior has no Entropy for M2: run integrate_posterior_stats to add it.");
      expect(checkbox().getAttribute("aria-describedby")).toBe(reason.id);
    });

    it("disables the checkbox when the statistic has no value in the built cells", async () => {
      fetchVoronoi3d.mockImplementation(async () =>
        withUncertainty({ uncertainty_stat: "Std", uncertainty_range: null, uncertainty_percentiles: null }, Array(8).fill(Number.NaN) as number[]),
      );
      backend();
      await built();
      expect(checkbox().disabled).toBe(true);
      expect(checkbox().checked).toBe(false);
      expect(screen.getByText("Std has no values in the built cells, so nothing can fade.")).toBeTruthy();
      expect(screen.queryByRole("slider", { name: "Strength" })).toBeNull();
    });

    it("disables the range when every built cell has the same value, and says so", async () => {
      fetchVoronoi3d.mockImplementation(async () => withUncertainty({ uncertainty_stat: "LogStd", uncertainty_range: [0.1, 0.1], uncertainty_percentiles: [0.1, 0.1] }));
      backend();
      await built();
      expect(checkbox().disabled).toBe(false);
      const reason = screen.getByText("Every built cell has LogStd 0.1 decades: the range cannot be set.");
      // Tab skips the disabled range controls, so the focusable checkbox carries the reason too (on and off)
      expect(checkbox().getAttribute("aria-describedby")).toBe(reason.id);
      fireEvent.click(checkbox());
      expect(checkbox().getAttribute("aria-describedby")).toBe(reason.id);
      for (const name of ["Solid below", "Faded above"]) {
        expect(slider(name).disabled).toBe(true);
        expect(slider(name).getAttribute("aria-describedby")).toBe(reason.id);
      }
      expect((screen.getByRole("button", { name: "Default range" }) as HTMLButtonElement).disabled).toBe(true);
      expect(slider("Strength").disabled).toBe(false);
    });

    it("toggles the option: rows, hint, caption note, summary, overlay; and nothing calls the server", async () => {
      fetchVoronoi3d.mockImplementation(async () => withUncertainty());
      const { calls, bodies } = backend();
      await built();
      // Every estimate is in: stride 1, the build's own, the form's debounced one of the suggested stride, the .vtu one.
      await waitFor(() => expect(bodies("/api/jobs/estimate").filter((b) => b.kind === "voronoi3d")).toHaveLength(3));
      await screen.findByText(/wedges, about/);
      const before = calls.length;
      // Both library calls, one per line, in the Show Python fold (§2).
      expect((screen.getByText(/key='LogStd'/).closest("pre") as HTMLElement).textContent).toBe(`${CALL}\n${CALL_UNC}`);

      // off: the rows are shown but disabled, the values kept; no note, no summary sentence, no fading
      expect(checkbox().checked).toBe(false);
      expect(slider("Strength").disabled).toBe(true);
      expect(slider("Solid below").disabled).toBe(true);
      expect(screen.getByText("From LogStd")).toBeTruthy(); // only LogStd in the file: no select
      expect(screen.queryByRole("combobox", { name: "Uncertainty statistic" })).toBeNull();
      expect(screen.getByText("Solid at LogStd 0.05 decades or less; opacity 0.20 at 0.4 decades or more.")).toBeTruthy();
      expect(screen.queryByText(NOTE)).toBeNull();
      expect(screen.getByText(/fade off/)).toBeTruthy();
      await waitFor(() => expect(summaryText()).toContain("outside opacity 0.05. Vertical exaggeration 10×."));

      expect(checkbox().getAttribute("aria-describedby")).toBeNull(); // no reason when the range can be set
      fireEvent.click(checkbox());
      expect(screen.getByText(/fade LogStd/)).toBeTruthy();
      const note = screen.getByText((_, el) => el?.tagName === "P" && el.textContent === NOTE);
      expect(note.querySelector("code")?.textContent).toBe("/M1/LogStd");
      expect(screen.getByRole("group", { name: "Uncertainty range (LogStd, decades)" })).toBeTruthy();
      expect(
        screen.getByText(
          "Solid at LogStd 0.05 decades or less; opacity 0.20 at 0.4 decades or more. 2 cells have no LogStd value and are never faded.",
        ),
      ).toBeTruthy();
      await waitFor(() =>
        expect(summaryText()).toContain(
          "outside opacity 0.05. Transparency from LogStd 0.05 to 0.4 decades, strength 0.8. 2 cells have no LogStd value and are never faded. Vertical exaggeration 10×.",
        ),
      );

      // the σ range: outputs and aria-valuetext in decades; Default range restores p5 / p95
      expect(slider("Solid below").getAttribute("aria-valuetext")).toBe("LogStd 0.05 decades");
      fireEvent.change(slider("Solid below"), { target: { value: "0" } });
      expect(slider("Solid below").getAttribute("aria-valuetext")).toBe("LogStd 0.02 decades");
      fireEvent.change(slider("Faded above"), { target: { value: "200" } });
      expect(slider("Faded above").getAttribute("aria-valuetext")).toBe("LogStd 0.6 decades");
      fireEvent.click(screen.getByRole("button", { name: "Default range" }));
      expect(slider("Solid below").getAttribute("aria-valuetext")).toBe("LogStd 0.05 decades");
      expect(slider("Faded above").getAttribute("aria-valuetext")).toBe("LogStd 0.4 decades");

      // strength 0.8, 0 and 1
      expect(slider("Strength").getAttribute("aria-valuetext")).toBe("strength 0.8");
      fireEvent.change(slider("Strength"), { target: { value: "0" } });
      expect(slider("Strength").getAttribute("aria-valuetext")).toBe("0, no fading");
      expect(screen.getByText("Strength 0: nothing fades. 2 cells have no LogStd value and are never faded.")).toBeTruthy();
      await waitFor(() =>
        expect(summaryText()).toContain(
          "Transparency from LogStd 0.05 to 0.4 decades, strength 0, no fading. 2 cells have no LogStd value and are never faded. Vertical",
        ),
      );
      fireEvent.change(slider("Strength"), { target: { value: "1" } });
      expect(screen.getByText(/^Solid at LogStd 0.05 decades or less; hidden at 0.4 decades or more\./)).toBeTruthy();

      // Show volume off: the checkbox keeps its value, disabled
      fireEvent.click(screen.getByRole("checkbox", { name: "Show volume" }));
      expect(checkbox().disabled).toBe(true);
      expect(checkbox().checked).toBe(true);
      expect(slider("Strength").disabled).toBe(true);
      fireEvent.click(screen.getByRole("checkbox", { name: "Show volume" }));

      fireEvent.click(checkbox());
      expect(screen.queryByText(NOTE)).toBeNull();
      expect(screen.getByText(/fade off/)).toBeTruthy();
      await waitFor(() => expect(summaryText()).not.toContain("Transparency"));
      expect(calls.slice(before).map((c) => `${c.method} ${c.path}`)).toEqual([]);
    });

    it("reads the uncertainty and the drawn opacity in the hover readout and the column table", async () => {
      fetchVoronoi3d.mockImplementation(async () => withUncertainty());
      backend();
      await built();
      hoverPayload = { ...HOVER, uncertainty: 0.231, opacity: 0.54 };
      fireEvent.click(screen.getByRole("button", { name: "hover" }));
      expect(await screen.findByText(BASE_HOVER)).toBeTruthy(); // off: unchanged

      fireEvent.click(checkbox());
      expect(screen.getByText(`${BASE_HOVER}; LogStd 0.231 decades, opacity 0.54`)).toBeTruthy();
      hoverPayload = { ...HOVER, value: 50, uncertainty: Number.NaN, opacity: 1 };
      fireEvent.click(screen.getByRole("button", { name: "hover" }));
      expect(await screen.findByText(/: 50 \(.*\); uncertainty \(LogStd\): no value \(drawn opaque\)$/)).toBeTruthy();
      hoverPayload = { ...HOVER, value: 1000, uncertainty: Number.NaN, opacity: 0.05 };
      fireEvent.click(screen.getByRole("button", { name: "hover" }));
      expect(await screen.findByText(/; uncertainty \(LogStd\): no value \(outside the opaque range: opacity 0.05\)$/)).toBeTruthy();
      hoverPayload = { ...HOVER, value: 1000, uncertainty: 0.3, opacity: 0.05 };
      fireEvent.click(screen.getByRole("button", { name: "hover" }));
      expect(await screen.findByText(/; LogStd 0.3 decades \(outside the opaque range: opacity 0.05\)$/)).toBeTruthy();

      fireEvent.click(screen.getByRole("button", { name: "pick sounding 3" }));
      const table = await screen.findByRole("table");
      expect(Array.from(table.querySelectorAll("thead th")).map((th) => th.textContent)).toEqual([
        "Layer",
        "Depth [m]",
        "Elevation [m]",
        "Value",
        "LogStd",
        "Opacity",
      ]);
      const rows = Array.from(table.querySelectorAll("tbody tr")).map((tr) => Array.from(tr.querySelectorAll("td")).slice(4).map((td) => td.textContent));
      // u = (0.231 - 0.05) / 0.35 -> level 8 of 16 -> 1 - 0.8 * 8 / 15; NaN: opaque; above σ_high: 1 - 0.8
      expect(rows).toEqual([
        ["0.231", "0.57"],
        ["no value", "1.00 (no value: opaque)"],
        ["0.5", "0.20"],
        ["0.6", "0.20"],
      ]);

      fireEvent.click(checkbox());
      expect(Array.from(table.querySelectorAll("thead th")).map((th) => th.textContent)).toEqual(["Layer", "Depth [m]", "Elevation [m]", "Value"]);
      expect(screen.queryByText(/no value \(outside the opaque range/)).toBeNull();
    });

    it("shows only the strength for a discrete model (Entropy)", async () => {
      fetchVoronoi3d.mockImplementation(async () =>
        withUncertainty({ is_discrete: true, model: 2, stat: "Mode", uncertainty_stat: "Entropy", uncertainty_range: [0, 0.9], uncertainty_percentiles: [0.1, 0.8] }),
      );
      const { bodies } = backend();
      await builtModel2(bodies);
      fireEvent.click(checkbox());
      expect(screen.queryByRole("combobox", { name: "Uncertainty statistic" })).toBeNull();
      expect(screen.queryByRole("slider", { name: "Solid below" })).toBeNull();
      expect(screen.queryByRole("button", { name: "Default range" })).toBeNull();
      expect(slider("Strength").disabled).toBe(false);
      expect(screen.getByText("Opacity 1 at entropy 0, down to 0.20 at entropy 1. 2 cells have no Entropy value and are never faded.")).toBeTruthy();
      await waitFor(() => expect(summaryText()).toContain(" Transparency from Entropy, strength 0.8. 2 cells have no Entropy value and are never faded. Vertical"));
      hoverPayload = { ...HOVER, value: 20, uncertainty: 0.41, opacity: 0.67 };
      fireEvent.click(screen.getByRole("button", { name: "hover" }));
      expect(await screen.findByText(/; Entropy 0.41, opacity 0.67$/)).toBeTruthy();
      expect(await copiedState()).toMatchObject({ uncertainty_opacity: { on: true, stat: "Entropy", range: null, strength: 0.8 } });
    });

    it("copies the option in the view state", async () => {
      fetchVoronoi3d.mockImplementation(async () => withUncertainty());
      backend();
      await built();
      fireEvent.click(checkbox());
      expect((await copiedState()).uncertainty_opacity).toEqual({ on: true, stat: "LogStd", range: [0.05, 0.4], strength: 0.8 });
    });

    it("rebuilds the shown model with the chosen statistic and keeps the view; the form's edits stay unapplied", async () => {
      fetchVoronoi3d.mockImplementation(async (id) => (id === "v1" ? withUncertainty() : STD_DATA()));
      const { bodies } = backend();
      await built(BOTH);
      fireEvent.click(checkbox());
      fireEvent.change(slider("Strength"), { target: { value: "0.5" } });
      const select = statSelect();
      expect(select.value).toBe("LogStd");
      expect(Array.from(select.options).map((o) => o.textContent)).toEqual([
        "LogStd (decades)",
        "Std (model units)",
      ]);
      // an unapplied edit of the form
      fireEvent.change(screen.getByRole("textbox", { name: "Max cell half-width r_max [m]" }), { target: { value: "100" } });
      expect(screen.getByText(/The settings changed since this model was built/)).toBeTruthy();

      select.focus();
      fireEvent.change(select, { target: { value: "Std" } });
      await waitFor(() => expect(bodies("/api/jobs")).toHaveLength(2));
      expect(bodies("/api/jobs")[1]).toEqual({
        kind: "voronoi3d",
        path: "sub/POST.h5",
        model: 1,
        stat: "Median",
        stride: 3,
        iz_step: 1,
        z_max: null,
        r_max: 150,
        uncertainty_stat: "Std",
      });
      await screen.findByRole("group", { name: "Uncertainty range (Std, unit of M1 resistivity Median)" });
      expect(statSelect().value).toBe("Std");
      expect(document.activeElement).toBe(statSelect());
      expect(checkbox().checked).toBe(true); // on and strength kept, the range from the new p5 / p95
      expect(slider("Strength").getAttribute("aria-valuetext")).toBe("strength 0.5");
      expect(slider("Solid below").getAttribute("aria-valuetext")).toBe("Std 2");
      expect(slider("Faded above").getAttribute("aria-valuetext")).toBe("Std 80");
      expect(screen.getByText(/fade Std/)).toBeTruthy();
      expect((screen.getByRole("textbox", { name: "Max cell half-width r_max [m]" }) as HTMLInputElement).value).toBe("100");
      expect(screen.getByText(/The settings changed since this model was built/)).toBeTruthy();

      // Build again sends the shown statistic while the form asks for the same model
      fireEvent.click(screen.getByRole("button", { name: "Build again" }));
      await waitFor(() => expect(bodies("/api/jobs")).toHaveLength(3));
      expect(bodies("/api/jobs")[2]).toMatchObject({ r_max: 100, uncertainty_stat: "Std" });
    });

    it("shows the shown statistic again after Cancel, and after a failure", async () => {
      fetchVoronoi3d.mockImplementation(async () => withUncertainty());
      backend({
        done: (body, id) =>
          body.uncertainty_stat === "Std"
            ? jobStatus({ id, kind: "voronoi3d", state: "running", progress: { done: 0, total: 1, fraction: 0, indeterminate: true } })
            : undefined,
      });
      const { unmount } = await (async () => {
        const r = renderPanel(BOTH);
        await waitFor(() => expect(strideInput().value).toBe("3"));
        fireEvent.click(buildButton());
        await screen.findByText(/view columns 2/);
        return r;
      })();
      fireEvent.click(checkbox());
      fireEvent.change(statSelect(), { target: { value: "Std" } });
      const cancel = await screen.findByRole("button", { name: "Cancel" });
      // while it runs: the select shows the choice, takes no other one, and the shown model stays usable
      expect(statSelect().value).toBe("Std");
      expect(statSelect().getAttribute("aria-disabled")).toBe("true");
      expect(screen.getByText(/fade LogStd/)).toBeTruthy();
      expect(slider("Strength").disabled).toBe(false);
      fireEvent.click(cancel);
      expect((await screen.findByRole("alert")).textContent).toBe("The run was cancelled");
      expect(statSelect().value).toBe("LogStd");
      expect(statSelect().getAttribute("aria-disabled")).toBeNull();
      unmount();

      forgetVoronoi3dBuilds();
      backend({
        done: (body, id) =>
          body.uncertainty_stat === "Std" ? jobStatus({ id, kind: "voronoi3d", state: "failed", error_code: "library_error" }) : undefined,
      });
      renderPanel(BOTH);
      await waitFor(() => expect(strideInput().value).toBe("3"));
      fireEvent.click(buildButton());
      await screen.findByText(/view columns 2/);
      fireEvent.click(checkbox());
      fireEvent.change(statSelect(), { target: { value: "Std" } });
      expect(await screen.findByText("The library could not build the 3D model.")).toBeTruthy();
      expect(statSelect().value).toBe("LogStd");
      expect(screen.getByRole("group", { name: "Uncertainty range (LogStd, decades)" })).toBeTruthy();
    });

    it("shows the no-uncertainty state when the rebuilt model comes back without a block, and can switch again later", async () => {
      // The server may answer a statistic it could not read with no block at all (no failure, no refusal).
      fetchVoronoi3d.mockImplementation(async (id) => (id === "v1" ? withUncertainty() : id === "v2" ? voronoiData() : STD_DATA()));
      const { bodies } = backend();
      await built(BOTH);
      fireEvent.click(checkbox());
      const select = statSelect();
      select.focus();
      fireEvent.change(select, { target: { value: "Std" } });
      await waitFor(() => expect(bodies("/api/jobs")).toHaveLength(2));
      expect(bodies("/api/jobs")[1]).toMatchObject({ uncertainty_stat: "Std" });

      // the no-block state of §3.1: checkbox disabled and unticked, the reason, no rows, no fading, no note
      const reason = await screen.findByText("This posterior has no LogStd or Std for M1: run integrate_posterior_stats to add them.");
      expect(checkbox().disabled).toBe(true);
      expect(checkbox().checked).toBe(false);
      expect(checkbox().getAttribute("aria-describedby")).toBe(reason.id);
      expect(screen.queryByRole("combobox", { name: "Uncertainty statistic" })).toBeNull();
      // the select that had the focus is gone: the focus goes to the reason, not to the body
      await waitFor(() => expect(document.activeElement).toBe(reason));
      expect(reason.tabIndex).toBe(-1);
      expect(screen.queryByText(/The library could not read the uncertainty/)).toBeNull(); // no note in this status
      expect(screen.queryByRole("slider", { name: "Strength" })).toBeNull();
      expect(screen.getByText(/fade off/)).toBeTruthy();
      expect(screen.queryByText(/display option of this app/)).toBeNull();
      await waitFor(() => expect(summaryText()).not.toContain("Transparency"));
      // not stuck: no build is pending, and Build is offered again (it asks for "auto": the shown model has no statistic)
      expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
      expect(await copiedState()).not.toHaveProperty("uncertainty_opacity");
      const again = screen.getByRole("button", { name: /^Build/ }) as HTMLButtonElement;
      expect(again.disabled).toBe(false);
      fireEvent.click(again);
      await waitFor(() => expect(bodies("/api/jobs")).toHaveLength(3));
      expect(bodies("/api/jobs")[2]).toMatchObject({ uncertainty_stat: "auto" });
      // a later build with a block brings the controls back, with the select usable
      await screen.findByRole("group", { name: "Uncertainty range (Std, unit of M1 resistivity Median)" });
      expect(checkbox().disabled).toBe(false);
      expect(statSelect().value).toBe("Std");
      expect(statSelect().getAttribute("aria-disabled")).toBeNull();
    });

    const NO_BLOCK_REASON = "This posterior has no LogStd or Std for M1: run integrate_posterior_stats to add them.";
    const REFUSED_REASON = "No uncertainty for this build.";

    it("replaces the reason with the library's note on an ordinary build, and leaves the focus alone", async () => {
      backend({ result: { uncertainty_note: "LogStd is NaN for every selected sounding" } });
      await built();
      // the file has the statistic: the "run integrate_posterior_stats" reason would mislead
      expect(screen.queryByText(NO_BLOCK_REASON)).toBeNull();
      const reason = screen.getByText(REFUSED_REASON);
      const note = screen.getByText("The library could not read the uncertainty: LogStd is NaN for every selected sounding");
      expect(note.tagName).toBe("P");
      expect(note.className).toContain("hint");
      expect(note.id).not.toBe("");
      expect(reason.tabIndex).toBe(-1);
      expect(checkbox().getAttribute("aria-describedby")).toBe(`${reason.id} ${note.id}`);
      // a build from Build never moves the focus
      expect(document.activeElement).not.toBe(reason);
    });

    it("makes the note text-safe: HTML stays text and control characters are shown as escapes", async () => {
      const hostile = "<b>bad</b><img src=x onerror=alert(1)>\u0007bell\u202Eevil\nline";
      backend({ result: { uncertainty_note: hostile } });
      await built();
      const reason = screen.getByText(REFUSED_REASON);
      const describedBy = (checkbox().getAttribute("aria-describedby") ?? "").split(" ");
      expect(describedBy[0]).toBe(reason.id);
      const note = document.getElementById(describedBy[1] ?? "") as HTMLElement;
      expect(note.textContent).toBe(
        "The library could not read the uncertainty: <b>bad</b><img src=x onerror=alert(1)>\\u0007bell\\u202eevil\\u000aline",
      );
      expect(note.querySelector("b, img")).toBeNull();
      expect(note.children).toHaveLength(0);
    });

    it("moves the focus to the reason when a rebuild from the focused select comes back refused, with the note", async () => {
      fetchVoronoi3d.mockImplementation(async (id) => (id === "v1" ? withUncertainty() : voronoiData()));
      const { bodies } = backend({ result: { uncertainty_note: "Std is NaN for every selected sounding" } });
      await built(BOTH);
      // the first build has a block: the note of the status is not shown
      expect(screen.queryByText(/The library could not read the uncertainty/)).toBeNull();
      fireEvent.click(checkbox());
      const select = statSelect();
      select.focus();
      fireEvent.change(select, { target: { value: "Std" } });
      await waitFor(() => expect(bodies("/api/jobs")).toHaveLength(2));
      const reason = await screen.findByText(REFUSED_REASON);
      const note = screen.getByText("The library could not read the uncertainty: Std is NaN for every selected sounding");
      await waitFor(() => expect(document.activeElement).toBe(reason));
      expect(checkbox().getAttribute("aria-describedby")).toBe(`${reason.id} ${note.id}`);
    });

    it("leaves the focus where the user put it when they left the select while the rebuild ran", async () => {
      const arrays = deferred<Voronoi3dData>();
      fetchVoronoi3d.mockImplementation(async (id) => (id === "v1" ? withUncertainty() : arrays.promise));
      const { bodies } = backend({ result: { uncertainty_note: "Std is NaN for every selected sounding" } });
      await built(BOTH);
      fireEvent.click(checkbox());
      const select = statSelect();
      select.focus();
      fireEvent.change(select, { target: { value: "Std" } });
      await waitFor(() => expect(bodies("/api/jobs")).toHaveLength(2));
      await waitFor(() => expect(fetchVoronoi3d).toHaveBeenCalledTimes(2));
      const top = screen.getByRole("button", { name: "Top" });
      top.focus();
      await act(async () => arrays.resolve(voronoiData()));
      const reason = await screen.findByText(REFUSED_REASON);
      expect(document.activeElement).toBe(top);
      expect(document.activeElement).not.toBe(reason);
    });
  });
});
