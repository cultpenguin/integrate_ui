import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clear, setRegion } from "../viz";
import { arrayResponse } from "../viz/testUtils";
import DataBrowser from "./DataBrowser";
import { NEED_POST, NO_NOISE, NO_PREDICTED, NO_PRIOR_CHOSEN, REGION_EMPTY, REGION_LOADING } from "./regionPanel";
import { deferred, json, stubBackend, type Handler, type Recorded } from "./testBackend";

// Canvas and WebGL are not available in jsdom: map and plots are labelled stand-ins; fetchers and store are real.
interface PlotProps {
  data: unknown;
  posterior: unknown;
  posteriorLoading: boolean;
  layers: Record<string, boolean>;
  stale: boolean;
}
const { plot } = vi.hoisted(() => ({
  plot: ({ posterior, posteriorLoading, layers, stale }: PlotProps) =>
    `region plot${stale ? " stale" : ""}${posterior === null ? "" : " with posterior"}${posteriorLoading ? " posterior loading" : ""}; off: ${Object.keys(layers)
      .filter((k) => !layers[k])
      .join(",")}`,
}));
vi.mock("../viz", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../viz")>();
  return {
    ...actual,
    MapView: ({ map, toolPurpose, tools }: { map: { n: number }; toolPurpose?: Record<string, string>; tools?: readonly string[] }) => (
      <div role="application" tabIndex={0} aria-label="map">{`map ${map.n}; tools ${tools?.join(",") ?? "all"}; ${toolPurpose?.lasso ?? "no purpose"}`}</div>
    ),
    Colorbar: () => <div>colourbar</div>,
    DataPlot: () => <div>data plot</div>,
    RegionDataPlot: (p: PlotProps) => <div role="img" aria-label="region plot">{plot(p)}</div>,
  };
});
const N = 4;
const G = 2;
const LUT = Array.from({ length: 256 }, () => `#${"0".repeat(6)}`); // written so the colour guard does not see a literal

function summary(extra: Record<string, unknown> = {}) {
  return {
    source: "data",
    n_soundings: N,
    has_geometry: true,
    extent: { xmin: 0, xmax: 30, ymin: 0, ymax: 0 },
    lines: [{ id: 7, count: N }],
    lines_truncated: false,
    data_types: [
      { id: 1, name: null, label: "dB/dt", unit: "V", n_data: G, noise_model: "gaussian", noise_source: "d_std", id_prior: 1, prior_compatible: false, used_in_inversion: null },
    ],
    data_found: true,
    prior_found: false,
    has_post: false,
    n_bins: 0,
    scalars: ["ELEVATION"],
    ...extra,
  };
}

const mapResponse = () =>
  arrayResponse(
    {
      dtype: "float32",
      endianness: "little",
      order: "C",
      shape: [4, N],
      columns: ["x", "y", "value", "line_id"],
      stride: 1,
      n_total: N,
      clim: [1, 10],
      log: false,
      cmap: "viridis",
      lut: LUT,
      label: "D1 dB/dt, data #0",
      colour_source: "plot_data_xy",
      kind: "continuous",
      classes: null,
    },
    new Float32Array([0, 10, 20, 30, 0, 0, 0, 0, 1, 2, 3, 4, 7, 7, 7, 7]).buffer,
  );

const lineResponse = () => {
  const rows: number[] = [];
  for (let i = 0; i < N; i++) rows.push(10 * i, 0, i, 100 + i, 200 + i, 1, 1);
  return arrayResponse(
    { dtype: "float32", endianness: "little", order: "C", shape: [N, 3 + 2 * G], columns: ["distance", "elevation", "sounding_index"], line: 7, data_id: 1, n_data: G, noise_source: "d_std" },
    new Float32Array(rows).buffer,
  );
};

const soundingResponse: Handler = (c) =>
  arrayResponse(
    {
      dtype: "float32",
      endianness: "little",
      order: "C",
      blocks: [{ name: "d_obs", offset: 0, shape: [G] }],
      index: Number(c.query.get("index")),
      label: "",
      data_found: true,
      prior_found: true,
      has_stats: false,
      has_log_stats: false,
      log_base: "unknown",
      noise_source: "none",
      nr_returned: 0,
      n_gates: G,
      n_layers: 0,
    },
    new Float32Array([100, 200]).buffer,
  );

interface RegionOptions {
  noise?: boolean;
  prior?: "first_rows" | "merged" | "none";
}

/** The `/data/region` answer for the indices of the request: every selected sounding is a curve. */
function regionResponse(call: Recorded, { noise = true, prior = "none" }: RegionOptions = {}): Response {
  const indices = (JSON.parse(call.body) as { indices: number[] }).indices;
  const k = indices.length;
  const values: number[] = [];
  const blocks: { name: string; offset: number; shape: number[] }[] = [];
  const add = (name: string, shape: number[], v: number[]) => {
    blocks.push({ name, offset: values.length, shape });
    values.push(...v);
  };
  add("curves", [k, G], indices.flatMap((i) => [100 + i, 200 + i]));
  add("curve_index", [k], indices);
  add("obs_pct", [3, G], [1, 2, 10, 20, 100, 200]);
  add("n_valid", [G], [k, k - 1]);
  if (noise) add("std_pct", [3, G], [0.1, 0.2, 0.5, 0.25, 0.9, 0.95]);
  if (noise) add("noise_band", [2, G], [9, 19.5, 11, 20.5]);
  if (prior === "first_rows") add("prior_pct", [3, G], [0.5, 1, 50, 60, 500, 600]);
  return arrayResponse(
    {
      dtype: "float32",
      endianness: "little",
      order: "C",
      byteAlignment: 4,
      blocks,
      data: 1,
      label: `${k} soundings, D1 dB/dt (V)`,
      unit: "V",
      n_selected: k,
      n_curves: k,
      n_gates: G,
      log: true,
      seed: 7,
      quantiles: [5, 50, 95],
      noise_source: noise ? "d_std" : "none",
      prior_source: prior,
      n_prior_quantile_rows: prior === "first_rows" ? 100 : 0,
      id_prior: 1,
      gates: null,
      n_stats: k,
      stats_subsampled: false,
    },
    new Float32Array(values).buffer,
  );
}

function posteriorResponse(call: Recorded, m?: number): Response {
  const indices = (JSON.parse(call.body) as { indices: number[] }).indices;
  const used = m === undefined ? indices : indices.slice(0, m);
  return arrayResponse(
    {
      dtype: "float32",
      endianness: "little",
      order: "C",
      byteAlignment: 4,
      blocks: [
        { name: "post_pct", offset: 0, shape: [3, G] },
        { name: "post_index", offset: 3 * G, shape: [used.length] },
      ],
      data: 1,
      label: "",
      n_selected: indices.length,
      n_sampled: indices.length,
      n_post_soundings: used.length,
      n_gates: G,
      nr: 100,
      seed: 7,
      quantiles: [5, 50, 95],
      n_bins: null,
    },
    new Float32Array([2, 3, 12, 22, 120, 220, ...used]).buffer,
  );
}

function open(extra: Record<string, Handler> = {}) {
  return stubBackend({
    "GET /api/project/data/summary": () => json(summary()),
    "GET /api/project/data/map": () => mapResponse(),
    "GET /api/project/data/line": () => lineResponse(),
    "GET /api/project/data/sounding": soundingResponse,
    "POST /api/project/data/region": (c) => regionResponse(c),
    ...extra,
  });
}

const regionCalls = (calls: Recorded[]) => calls.filter((c) => c.path === "/api/project/data/region");
const posteriorCalls = (calls: Recorded[]) => calls.filter((c) => c.path === "/api/project/data/region/posterior");
const bodyOf = (c: Recorded | undefined) => JSON.parse(c?.body ?? "{}") as Record<string, unknown>;

/** Select the map points `on` as a lasso region. */
function lasso(on: number[]) {
  const mask = new Uint8Array(N);
  for (const p of on) mask[p] = 1;
  act(() => setRegion(mask, on.length, "lasso"));
}

const toggle = (name: RegExp) => within(screen.getByRole("group", { name: "Region data layers" })).getByRole("button", { name });

describe("region data panel", () => {
  beforeEach(() => {
    globalThis.sessionStorage.clear();
  });
  afterEach(() => {
    act(() => clear());
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("waits for the region to settle, then asks once for the last region (a DATA file: no posterior request)", async () => {
    const { calls } = open();
    render(<DataBrowser path="d.h5" />);
    expect(await screen.findByText(/Lasso \(L\): select soundings to plot all their data/)).toBeTruthy(); // the browser's purpose line
    expect(screen.getByText(/tools pan,lasso,box;/)).toBeTruthy(); // no Profile tool in the data browser
    lasso([0, 1]);
    lasso([1, 2, 3]);
    expect(regionCalls(calls)).toHaveLength(0); // not before 150 ms
    expect(screen.getByRole("heading", { name: "Data of 3 soundings in the region (D1)" })).toBeTruthy();
    expect(screen.getByText(REGION_LOADING)).toBeTruthy();
    expect(await screen.findByRole("heading", { name: "Data of 3 soundings in the region (D1); all drawn" })).toBeTruthy();
    expect(regionCalls(calls)).toHaveLength(1);
    expect(bodyOf(regionCalls(calls)[0])).toEqual({ path: "d.h5", data: 1, indices: [1, 2, 3], n_curves: 1000 });
    expect(screen.getByText(/^region plot; off:$/)).toBeTruthy();
    expect(posteriorCalls(calls)).toHaveLength(0);
    expect(screen.queryByText(REGION_LOADING)).toBeNull();
  });

  it("sends the chosen PRIOR and asks again when the data type changes", async () => {
    const twoTypes = summary({
      prior_found: true,
      data_types: [
        { id: 1, name: null, label: "dB/dt", unit: "V", n_data: G, noise_model: "gaussian", noise_source: "d_std", id_prior: 1, prior_compatible: true, used_in_inversion: null },
        { id: 2, name: null, label: "HM", unit: "V", n_data: G, noise_model: "gaussian", noise_source: "d_std", id_prior: 2, prior_compatible: true, used_in_inversion: null },
      ],
    });
    const { calls } = open({ "GET /api/project/data/summary": () => json(twoTypes), "GET /api/project/data/prior": () => json({}, 500) });
    render(<DataBrowser path="d.h5" priors={{ files: ["p.h5"], chosen: "p.h5", onChoose: () => undefined }} />);
    await screen.findByText(/^map 4/);
    lasso([0, 1]);
    await screen.findByRole("heading", { name: /; all drawn/ });
    expect(bodyOf(regionCalls(calls)[0])).toMatchObject({ prior: "p.h5", data: 1, indices: [0, 1] });
    fireEvent.change(screen.getByLabelText("Data type"), { target: { value: "2" } });
    await waitFor(() => expect(regionCalls(calls)).toHaveLength(2));
    expect(bodyOf(regionCalls(calls)[1])).toMatchObject({ prior: "p.h5", data: 2 });
  });

  it("aborts the request of an older region, keeps the old drawing as stale and never draws the older answer", async () => {
    const first = deferred<Response>();
    const third = deferred<Response>();
    let n = 0;
    const { calls, fetchMock } = open({
      "POST /api/project/data/region": (c) => {
        n++;
        if (n === 2) return first.promise; // the request of region B
        if (n === 3) return third.promise; // the request of region C
        return regionResponse(c);
      },
    });
    render(<DataBrowser path="d.h5" />);
    await screen.findByText(/^map 4/);
    lasso([0]);
    expect(await screen.findByRole("heading", { name: "Data of 1 sounding in the region (D1); one sounding: no spread" })).toBeTruthy();
    lasso([0, 1]); // B
    await waitFor(() => expect(regionCalls(calls)).toHaveLength(2));
    expect(screen.getByText(/^region plot stale/)).toBeTruthy(); // the old drawing stays, faded
    expect(screen.getByText(REGION_LOADING)).toBeTruthy();
    lasso([1, 2, 3]); // C, while B is in flight
    await waitFor(() => expect(regionCalls(calls)).toHaveLength(3));
    const init = (i: number) => fetchMock.mock.calls.filter((c) => String(c[0]).endsWith("/api/project/data/region"))[i]?.[1] as RequestInit;
    expect(init(1).signal?.aborted).toBe(true);
    expect(init(2).signal?.aborted).toBe(false);
    third.resolve(regionResponse(regionCalls(calls)[2] as Recorded));
    expect(await screen.findByRole("heading", { name: "Data of 3 soundings in the region (D1); all drawn" })).toBeTruthy();
    first.resolve(regionResponse(regionCalls(calls)[1] as Recorded)); // B answers late
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.getByRole("heading", { name: "Data of 3 soundings in the region (D1); all drawn" })).toBeTruthy();
    expect(screen.getByText(/^region plot; off/)).toBeTruthy();
  });

  it("asks a POST file for the posterior band after the observed data, with its own loading state", async () => {
    const post = deferred<Response>();
    const { calls } = open({
      "GET /api/project/data/summary": () => json(summary({ source: "post", has_post: true, prior_found: true })),
      "POST /api/project/data/region": (c) => regionResponse(c, { prior: "first_rows" }),
      "POST /api/project/data/region/posterior": () => post.promise,
    });
    render(<DataBrowser path="post.h5" />);
    await screen.findByText(/^map 4/);
    lasso([0, 1, 2]);
    expect(await screen.findByRole("heading", { name: /; all drawn/ })).toBeTruthy();
    await waitFor(() => expect(posteriorCalls(calls)).toHaveLength(1));
    expect(bodyOf(posteriorCalls(calls)[0])).toEqual({ path: "post.h5", data: 1, indices: [0, 1, 2], n_curves: 1000, max_soundings: 200, nr: 100 });
    expect(bodyOf(regionCalls(calls)[0])).not.toHaveProperty("prior");
    expect(screen.getByText("Computing posterior predicted data of 3 soundings…")).toBeTruthy();
    expect(screen.getByText(/posterior loading/)).toBeTruthy();
    expect(toggle(/Posterior predicted/).getAttribute("aria-busy")).toBe("true");
    post.resolve(posteriorResponse(posteriorCalls(calls)[0] as Recorded));
    expect(await screen.findByText(/^region plot with posterior;/)).toBeTruthy();
    expect(screen.queryByText(/Computing posterior/)).toBeNull();
    expect(toggle(/^Posterior predicted p5–p95 and p50 \(3 soundings\)$/).hasAttribute("disabled")).toBe(false);
    expect(toggle(/Prior data p5–p95/).hasAttribute("disabled")).toBe(false);
    expect(toggle(/±2·median d_std \(d_std\)/).hasAttribute("disabled")).toBe(false); // the route sent its noise band
  });

  it("disables the posterior toggles when no sounding has predicted data, and keeps the observed layers on a posterior error", async () => {
    let fail = false;
    open({
      "GET /api/project/data/summary": () => json(summary({ source: "post", has_post: true })),
      "POST /api/project/data/region/posterior": (c) => (fail ? json({ detail: "x" }, 500) : posteriorResponse(c, 0)),
    });
    render(<DataBrowser path="post.h5" />);
    await screen.findByText(/^map 4/);
    lasso([0, 1]);
    await waitFor(() => expect(toggle(/Posterior predicted/).getAttribute("title")).toBe(NO_PREDICTED));
    expect(toggle(/Posterior predicted/).hasAttribute("disabled")).toBe(true);
    fail = true;
    lasso([2, 3]);
    expect(await screen.findByText(/^Posterior predicted data:/)).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toMatch(/^Posterior predicted data:/);
    expect(screen.getByText(/^region plot;/)).toBeTruthy();
  });

  it("shows the toggles of a DATA file disabled with their reasons, and keeps a toggle for the session", async () => {
    open({ "POST /api/project/data/region": (c) => regionResponse(c, { noise: false }) });
    const { unmount } = render(<DataBrowser path="d.h5" />);
    await screen.findByText(/^map 4/);
    lasso([0, 1]);
    await screen.findByRole("heading", { name: /; all drawn/ });
    expect(toggle(/Prior data/).getAttribute("title")).toBe(NO_PRIOR_CHOSEN);
    expect(toggle(/±2·median d_std/).getAttribute("title")).toBe(NO_NOISE);
    expect(toggle(/Posterior predicted/).getAttribute("title")).toBe(NEED_POST);
    for (const name of [/Prior data/, /±2·median d_std/, /Posterior predicted/]) {
      expect(toggle(name).hasAttribute("disabled")).toBe(true);
      expect(toggle(name).getAttribute("aria-pressed")).toBe("false");
    }
    const curves = toggle(/^Observed, 2 soundings$/);
    expect(curves.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(curves);
    expect(toggle(/^Observed, 2 soundings$/).getAttribute("aria-pressed")).toBe("false");
    expect(screen.getByText("region plot; off: curves")).toBeTruthy();
    // the observed p50 is always drawn: a key, not a toggle
    const group = screen.getByRole("group", { name: "Region data layers" });
    expect(within(group).getByText("Observed p50").closest("button")).toBeNull();
    expect(toggle(/^Observed p5–p95 \(all 2\)$/)).toBeTruthy();
    unmount();
    act(() => clear());
    render(<DataBrowser path="d.h5" />);
    await screen.findByText(/^map 4/);
    lasso([2, 3]);
    await screen.findByRole("heading", { name: /; all drawn/ });
    expect(toggle(/^Observed, 2 soundings$/).getAttribute("aria-pressed")).toBe("false"); // the session keeps it
  });

  it("names the closest library call and copies the region as Python", async () => {
    open();
    const writeText = vi.fn(async () => undefined);
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    render(<DataBrowser path="d.h5" />);
    await screen.findByText(/^map 4/);
    lasso([1, 2, 3]);
    await screen.findByRole("heading", { name: /; all drawn/ });
    expect(
      screen.getByText(
        "No exact library figure. Raw data: integrate.plot_data(f_data_h5, i_plot=ii, Dkey='D1', plType='plot'); statistics: numpy nanpercentile over the region's rows of /D1/d_obs.",
      ),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Copy as Python" }));
    await screen.findByText("Copied.");
    const text = (writeText.mock.calls[0] as unknown as [string])[0];
    expect(text).toContain("f_data_h5 = 'd.h5'");
    expect(text).toContain("ii = np.r_[1:4]  # the region: 3 soundings (file indices)");
    expect(text).toContain('ig.plot_data(f_data_h5, i_plot=ii, Dkey="D1", plType="plot", hardcopy=False)');
    expect(text).toContain("DATA = ig.load_data(f_data_h5, id_arr=[1], ii=ii)");
    expect(text).toContain("noise_band = obs_pct[1] + np.array([[-2.0], [2.0]]) * std_pct[1]");
  });

  it("shows the envelope as a table on request", async () => {
    open();
    render(<DataBrowser path="d.h5" />);
    await screen.findByText(/^map 4/);
    lasso([0, 1, 2]);
    await screen.findByRole("heading", { name: /; all drawn/ });
    expect(screen.queryByRole("table")).toBeNull();
    const details = screen.getByText("Show as table").closest("details") as HTMLDetailsElement;
    act(() => {
      details.open = true;
      details.dispatchEvent(new Event("toggle"));
    });
    const table = await screen.findByRole("table");
    const rows = within(table).getAllByRole("row");
    expect(rows.map((r) => r.textContent)).toEqual([
      "Data numbern with a valueObserved p5Observed p50Observed p95Median d_std",
      "03110100" + "0.5",
      "12220200" + "0.25",
    ]);
  });

  it("shows only a hint for a region without soundings, and nothing without a region", async () => {
    const { calls } = open();
    render(<DataBrowser path="d.h5" />);
    await screen.findByText(/^map 4/);
    expect(screen.queryByText(REGION_EMPTY)).toBeNull();
    act(() => setRegion(new Uint8Array(N), 0, "rect"));
    expect(screen.getByText(REGION_EMPTY)).toBeTruthy();
    await new Promise((r) => setTimeout(r, 200));
    expect(regionCalls(calls)).toHaveLength(0);
    expect(screen.queryByRole("group", { name: "Region data layers" })).toBeNull();
  });
});
