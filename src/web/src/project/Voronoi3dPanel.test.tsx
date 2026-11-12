import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clear, getSelection, setFocus, type ExploreSummary, type Voronoi3dData, type Voronoi3dMeta, type Voronoi3dViewProps } from "../viz";
import { hexColour, rampLut } from "../viz/testUtils";
import { jobStatus } from "./decision/fakeJobs";
import { pollConfig, type JobEstimate, type JobStatus } from "./decision/useJobSlot";
import { deferred, errorResponse, json, stubBackend, type Handler, type Recorded } from "./testBackend";
import { forgetVoronoi3dBuilds } from "./useVoronoi3d";
import Voronoi3dPanel from "./Voronoi3dPanel";
import type { Loaded } from "./useExplore";

const fetchVoronoi3d = vi.fn<(jobId: string, signal?: AbortSignal) => Promise<Voronoi3dData>>();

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
        <span>{`view columns ${p.data.meta.n_columns} focus ${p.focus ?? "none"} zscale ${p.view.z_scale} threshold ${p.view.threshold.join("-")} camera ${p.camera?.preset ?? "none"}:${p.camera?.nonce ?? 0}`}</span>
        <button type="button" onClick={() => p.onPick?.(3)}>
          pick sounding 3
        </button>
        <button type="button" onClick={() => p.onHover?.({ sounding: 3, column: 1, layer: 1, value: 43.21, top: 0, bottom: 0 })}>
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
    done?: (body: Record<string, unknown>) => JobStatus;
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
      if (opts.done) return json(opts.done(body));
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

async function built() {
  renderPanel();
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
    expect(bodies("/api/jobs/estimate")[0]).toEqual({ kind: "voronoi3d", path: "sub/POST.h5", model: 1, stat: "Median", stride: 1, iz_step: 1, z_max: null, r_max: 150 });
    await waitFor(() => expect(bodies("/api/jobs/estimate").at(-1)?.stride).toBe(3));
    expect(await screen.findByText("2 columns × 4 layers (8 prisms at most), about 2.0 MB, about 2 s.")).toBeTruthy();
    expect(buildButton().disabled).toBe(false);
    expect(bodies("/api/jobs")).toHaveLength(0); // a build starts only on the click
  });

  it("never offers P and switches the statistic with the model", () => {
    backend();
    renderPanel();
    fireEvent.change(screen.getByRole("combobox", { name: "Model" }), { target: { value: "2" } });
    const stat = screen.getByRole("combobox", { name: "Statistic" }) as HTMLSelectElement;
    expect(Array.from(stat.options).map((o) => o.textContent)).toEqual(["Mode (most probable class)"]);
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
    expect(bodies("/api/jobs")[0]).toEqual({ kind: "voronoi3d", path: "sub/POST.h5", model: 1, stat: "Median", stride: 3, iz_step: 1, z_max: null, r_max: 150 });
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
});
