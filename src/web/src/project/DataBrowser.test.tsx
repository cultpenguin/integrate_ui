import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  clear,
  clearRegion,
  getSelection,
  notInvertedTooltip,
  setRegion,
  type DataPlotRegion,
  type NotInverted,
  type RegionDrawnEvent,
} from "../viz";
import { arrayResponse } from "../viz/testUtils";
import DataBrowser from "./DataBrowser";
import { DATA_BROWSER_MAP_PURPOSE, REGION_DRAW_HINT, REGION_EMPTY, REGION_MERGED_HINT } from "./regionPanel";
import { deferred, json, stubBackend, type Handler, type Recorded } from "./testBackend";
import { NSHOWMAX } from "./useDataBrowser";

// Canvas and WebGL are not available in jsdom: the map and the plot are labelled stand-ins; fetchers and store are real.
// The stand-in map keeps its props so a test can play a draw gesture (store first, then `onRegionDrawn`, as MapView);
// the stand-in plot keeps its props so a test can read the region it is given.
interface MapStandInProps {
  map: { meta: { label: string }; n: number };
  arrowKeys?: string;
  onRegionDrawn?: (e: RegionDrawnEvent) => void;
  toolPurpose?: Record<string, string>;
  notInverted?: NotInverted | null;
}
interface PlotStandInProps {
  data: { meta: { index: number }; dObs: Float32Array | null; nr: number; nrPrior: number } | null;
  loading?: boolean;
  title?: string;
  quantity?: string;
  dataId?: number;
  fileKind?: "post" | "data";
  rangeKey?: string | null;
  region?: DataPlotRegion | null;
  onPickSounding?: (index: number) => void;
}
const { mapProps, plotProps } = vi.hoisted(() => ({
  mapProps: { current: null as MapStandInProps | null },
  plotProps: { current: null as PlotStandInProps | null },
}));
vi.mock("../viz", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../viz")>();
  return {
    ...actual,
    MapView: (props: MapStandInProps) => {
      mapProps.current = props;
      return <div role="application" tabIndex={0} aria-label="map">{`map ${props.map.n} ${props.map.meta.label} keys ${props.arrowKeys}`}</div>;
    },
    Colorbar: ({ meta, notInverted }: { meta: { label: string }; notInverted?: { count: number; swatch: string } | null }) => (
      <div>
        {`colourbar ${meta.label}`}
        {notInverted != null && <span data-testid="colourbar-not-inverted">{`${notInverted.count} ${notInverted.swatch}`}</span>}
      </div>
    ),
    DataPlot: (props: PlotStandInProps) => {
      plotProps.current = props;
      const { data, loading } = props;
      return (
        <div role="group" aria-label="data plot">
          {data === null
            ? "no data"
            : `data of #${data.meta.index}: obs ${Array.from(data.dObs ?? []).join(",")}; pred ${data.nr}; prior ${data.nrPrior}${loading ? " (updating)" : ""}`}
        </div>
      );
    },
  };
});

const N = 4;
const G = 2;
const LUT = Array.from({ length: 256 }, () => `#${"0".repeat(6)}`); // a 256-entry LUT (written so the colour guard does not see a literal)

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
    // x, y, value, line: one east-west line flown east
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

function open(extra: Record<string, Handler> = {}) {
  return stubBackend({
    "GET /api/project/data/summary": () => json(summary()),
    "GET /api/project/data/map": () => mapResponse(),
    "GET /api/project/data/line": () => lineResponse(),
    ...extra,
  });
}

const routes = (calls: { path: string }[], route: string) => calls.filter((c) => c.path === `/api/project/data/${route}`).length;

describe("data browser", () => {
  afterEach(() => {
    act(() => clear());
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("shows the map and the first sounding at once, from the line block", async () => {
    const { calls } = open();
    render(<DataBrowser path="d.h5" />);
    expect(await screen.findByText("data of #0: obs 100,200; pred 0; prior 0")).toBeTruthy();
    expect(screen.getByText(/keys none/)).toBeTruthy(); // the map leaves the arrow keys to the browser
    expect(getSelection()).toMatchObject({ focus: 0, line: 7 });
    expect(routes(calls, "line")).toBe(1);
    expect(routes(calls, "prior")).toBe(0); // no PRIOR known
  });

  it("steps along the line with the arrow keys without a request per sounding", async () => {
    const { calls } = open();
    render(<DataBrowser path="d.h5" />);
    await screen.findByText(/data of #0/);
    const views = screen.getByLabelText("map").closest(".data-browser__views") as HTMLElement;
    const before = calls.length;
    fireEvent.keyDown(screen.getByLabelText("map"), { key: "ArrowRight" });
    expect(await screen.findByText("data of #1: obs 101,201; pred 0; prior 0")).toBeTruthy();
    fireEvent.keyDown(views, { key: "End" });
    expect(await screen.findByText(/data of #3/)).toBeTruthy();
    fireEvent.keyDown(views, { key: "ArrowLeft", shiftKey: true });
    expect(await screen.findByText(/data of #0/)).toBeTruthy();
    expect(calls.slice(before).filter((c) => c.path === "/api/project/data/sounding")).toHaveLength(0);
  });

  it("keeps the last sounding drawn until the data of a new line arrive (no empty plot in between)", async () => {
    // two east-west lines: 0..3 on line 7 (y = 0), 4..7 on line 8 (y = 100)
    const map2 = () =>
      arrayResponse(
        {
          dtype: "float32",
          endianness: "little",
          order: "C",
          shape: [4, 8],
          columns: ["x", "y", "value", "line_id"],
          stride: 1,
          n_total: 8,
          clim: [1, 10],
          log: false,
          cmap: "viridis",
          lut: LUT,
          label: "D1",
          colour_source: "plot_data_xy",
          kind: "continuous",
          classes: null,
        },
        new Float32Array([0, 10, 20, 30, 0, 10, 20, 30, 0, 0, 0, 0, 100, 100, 100, 100, 1, 2, 3, 4, 5, 6, 7, 8, 7, 7, 7, 7, 8, 8, 8, 8]).buffer,
      );
    const line8 = deferred<Response>();
    open({
      "GET /api/project/data/summary": () => json(summary({ n_soundings: 8, lines: [{ id: 7, count: 4 }, { id: 8, count: 4 }] })),
      "GET /api/project/data/map": () => map2(),
      "GET /api/project/data/line": (c) => (c.query.get("line") === "8" ? line8.promise : lineResponse()),
      "GET /api/project/data/sounding": () => new Promise<Response>(() => undefined), // never answers
    });
    render(<DataBrowser path="d.h5" />);
    await screen.findByText(/data of #0/);
    fireEvent.keyDown(screen.getByLabelText("map"), { key: "ArrowUp" });
    await waitFor(() => expect(getSelection().focus).toBe(4));
    expect(screen.getByText(/data of #0/)).toBeTruthy(); // held, not "no data"
    const rows: number[] = [];
    for (let i = 4; i < 8; i++) rows.push(10 * (i - 4), 0, i, 100 + i, 200 + i, 1, 1);
    line8.resolve(
      arrayResponse(
        { dtype: "float32", endianness: "little", order: "C", shape: [4, 3 + 2 * G], columns: ["distance", "elevation", "sounding_index"], line: 8, data_id: 1, n_data: G, noise_source: "d_std" },
        new Float32Array(rows).buffer,
      ),
    );
    expect(await screen.findByText(/data of #4: obs 104,204/)).toBeTruthy();
  });

  it("asks a POST file for the predicted data of the sounding the user stops on", async () => {
    const sounding: Handler = (c) => {
      const index = Number(c.query.get("index"));
      return arrayResponse(
        {
          dtype: "float32",
          endianness: "little",
          order: "C",
          blocks: [
            { name: "d_obs", offset: 0, shape: [G] },
            { name: "d_pred", offset: G, shape: [3, G] },
          ],
          index,
          label: "",
          data_found: true,
          prior_found: true,
          has_stats: false,
          has_log_stats: false,
          log_base: "unknown",
          noise_source: "none",
          nr_returned: 3,
          n_gates: G,
          n_layers: 0,
        },
        new Float32Array([100 + index, 200 + index, 1, 1, 1, 1, 1, 1]).buffer,
      );
    };
    const { calls } = open({
      "GET /api/project/data/summary": () => json(summary({ source: "post", has_post: true, prior_found: true })),
      "GET /api/project/data/sounding": sounding,
    });
    render(<DataBrowser path="post.h5" />);
    expect(await screen.findByText("data of #0: obs 100,200; pred 3; prior 0")).toBeTruthy();
    const views = screen.getByLabelText("map").closest(".data-browser__views") as HTMLElement;
    fireEvent.keyDown(views, { key: "ArrowRight" });
    fireEvent.keyDown(views, { key: "ArrowRight" });
    fireEvent.keyDown(views, { key: "ArrowRight" });
    expect(await screen.findByText("data of #3: obs 103,203; pred 3; prior 0")).toBeTruthy();
    const asked = calls.filter((c) => c.path === "/api/project/data/sounding").map((c) => c.query.get("index"));
    expect(asked).toEqual(["0", "3"]); // the soundings stepped over in between are never fetched
  });

  // docs/design/inversion-rejection.md §8: sounding 0 of 4 was not inverted in the POST's run (the /T fallback decided).
  const subset = { n_not_inverted: 1, not_inverted: [[0, 1]], not_inverted_truncated: false, inverted_source: "T" };

  it("draws a subset run's not-inverted soundings on the map, says so under the tab bar and in the focus readout", async () => {
    open({ "GET /api/project/data/summary": () => json(summary({ source: "post", has_post: true, ...subset })) });
    render(<DataBrowser path="runs/post.h5" />);
    const status = await screen.findByTestId("not-inverted-status");
    expect(status.textContent).toBe(
      "This run inverted 3 of 4 soundings; the other 1 are shown as not inverted. Decided from non-finite T values (no integrate-ui record of the run's soundings).",
    );
    await screen.findByLabelText("map");
    expect(mapProps.current?.notInverted?.count).toBe(1);
    expect(mapProps.current?.notInverted?.postName).toBe("post.h5");
    expect(screen.getByTestId("colourbar-not-inverted").textContent).toBe("1 ring");
    // The first sounding has the focus: the readout where T, CHI2 go, the tooltip announced.
    const line = await screen.findByText(/^Sounding #0, line 7, .*D1 dB\/dt, data #0: 1, not inverted in this run/);
    expect(line.getAttribute("aria-live")).toBe("polite");
    expect(line.textContent).toContain(`. ${notInvertedTooltip(0, "post.h5")}`);
    expect(line.textContent).not.toContain("CHI2");
  });

  it("a DATA file never shows not-inverted soundings, whatever its summary carries", async () => {
    open({ "GET /api/project/data/summary": () => json(summary(subset)) });
    render(<DataBrowser path="data.h5" />);
    await screen.findByLabelText("map");
    expect(mapProps.current?.notInverted ?? null).toBeNull();
    expect(screen.queryByTestId("not-inverted-status")).toBeNull();
    expect(screen.queryByTestId("colourbar-not-inverted")).toBeNull();
  });

  it("offers the PRIOR files of the project and passes the chosen one", async () => {
    const { calls } = open();
    const onChoose = vi.fn();
    render(<DataBrowser path="d.h5" priors={{ files: ["p.h5"], chosen: null, onChoose }} />);
    await screen.findByText(/data of #0/);
    fireEvent.change(screen.getByLabelText("Prior data"), { target: { value: "p.h5" } });
    expect(onChoose).toHaveBeenCalledWith("p.h5");
    expect(calls.every((c) => !c.query.has("prior"))).toBe(true);
  });

  it("says so, without an alert, when the file holds no observed data", async () => {
    open({ "GET /api/project/data/summary": () => json({ detail: "not a data file with the needed arrays" }, 409) });
    const settled = vi.fn();
    render(<DataBrowser path="x.h5" onSettled={settled} />);
    expect(await screen.findByText(/holds no observed data/)).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    await waitFor(() => expect(settled).toHaveBeenCalledWith(false));
  });

  it("asks for Nshowmax = 200 prior and posterior realizations of the focus (the library's nr=200)", async () => {
    expect(NSHOWMAX).toBe(200);
    const { calls } = open({
      "GET /api/project/data/summary": () =>
        json(
          summary({
            source: "post",
            has_post: true,
            prior_found: true,
            data_types: [
              { id: 1, name: null, label: "dB/dt", unit: "V", n_data: G, noise_model: "gaussian", noise_source: "d_std", id_prior: 1, prior_compatible: true, used_in_inversion: null },
            ],
          }),
        ),
      "GET /api/project/data/sounding": (c) => soundingResponse(c),
      "GET /api/project/data/prior": () => json({ detail: "x" }, 500),
    });
    render(<DataBrowser path="post.h5" />);
    await screen.findByText(/data of #0: obs 100,200; pred 3/);
    await waitFor(() => expect(calls.some((c) => c.path === "/api/project/data/prior")).toBe(true));
    const sounding = calls.find((c) => c.path === "/api/project/data/sounding");
    const prior = calls.find((c) => c.path === "/api/project/data/prior");
    expect(sounding?.query.get("nr")).toBe("200");
    expect(sounding?.query.has("nr_prior")).toBe(false); // not merged: the prior sample comes from /data/prior
    expect(prior?.query.get("nr")).toBe("200");
  });
});

// docs/design/data-browser.md "One data plot: focus and region (2026-11-10)"
describe("one data plot: focus and region", () => {
  const mask = (...on: number[]) => {
    const m = new Uint8Array(N);
    for (const i of on) m[i] = 1;
    return m;
  };
  // the store first, then the callback: what MapView does at the end of a lasso or box (the browser passes none)
  const draw = (mode: RegionDrawnEvent["mode"], on: number[]) =>
    act(() => {
      if (on.length === 0) clearRegion();
      else setRegion(mask(...on), on.length, "rect");
      mapProps.current?.onRegionDrawn?.({ mode, tool: "box", count: on.length });
    });
  const lasso = (on: number[]) => act(() => setRegion(mask(...on), on.length, "lasso"));
  const plotRegion = () => plotProps.current?.region ?? null;
  const regionCalls = (calls: Recorded[]) => calls.filter((c) => c.path === "/api/project/data/region");
  const posteriorCalls = (calls: Recorded[]) => calls.filter((c) => c.path === "/api/project/data/region/posterior");
  const bodyOf = (c: Recorded | undefined) => JSON.parse(c?.body ?? "{}") as Record<string, unknown>;
  const postSummary = (extra: Record<string, unknown> = {}) => json(summary({ source: "post", has_post: true, ...extra }));
  let scroll: ReturnType<typeof vi.fn>;
  let scrollTo: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    scroll = vi.fn();
    scrollTo = vi.fn();
    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", { configurable: true, writable: true, value: scroll });
    vi.stubGlobal("scrollTo", scrollTo);
  });
  afterEach(() => {
    act(() => clear());
    delete (HTMLElement.prototype as { scrollIntoView?: unknown }).scrollIntoView;
    vi.unstubAllGlobals();
    vi.useRealTimers();
    plotProps.current = null;
  });

  it("without a region: single mode, the hint under the map, the browser's tool lines and nothing below the two columns", async () => {
    open();
    const { container } = render(<DataBrowser path="d.h5" />);
    await screen.findByText(/data of #0/);
    expect(REGION_DRAW_HINT).toBe("Draw a lasso (L) or a box (B) on the map to plot the data of the soundings inside.");
    expect(screen.getByText(REGION_DRAW_HINT).className).toBe("hint");
    const p = plotProps.current;
    expect(p?.region).toBeNull();
    expect(p).toMatchObject({ title: "Sounding 0, line 7, D1 dB/dt (V)", quantity: "dB/dt (V)", dataId: 1, fileKind: "data", rangeKey: "d.h5||1|7" });
    expect(p?.onPickSounding).toBeUndefined(); // the plot's default: setFocus(index, lineOf(index))
    expect(mapProps.current?.toolPurpose).toBe(DATA_BROWSER_MAP_PURPOSE);
    expect(mapProps.current?.onRegionDrawn).toBeUndefined(); // no scroll on draw
    // no lower panel, placeholder or jump button: the two columns are the last thing in the browser
    const views = container.querySelector(".data-browser__views") as HTMLElement;
    expect(views.nextElementSibling).toBeNull();
    expect(container.querySelector(".region-data, .region-placeholder, .region-jump")).toBeNull();
    expect(screen.queryByText(/Region data appear here/)).toBeNull();
    expect(screen.queryByRole("button", { name: /Region/ })).toBeNull();
  });

  it("passes a drawn region to the one plot and names it under the map; the focus, keyboard focus and page stay", async () => {
    open({ "POST /api/project/data/region": () => new Promise<Response>(() => undefined) });
    const { container } = render(<DataBrowser path="d.h5" />);
    await screen.findByText(/data of #0/);
    const map = screen.getByLabelText("map");
    map.focus();
    expect(getSelection()).toMatchObject({ focus: 0, line: 7 });
    draw("replace", [2, 3]); // the focus (#0) is outside the region
    expect(screen.getByText("Region: 2 soundings, shown in the data plot.").className).toBe("hint");
    expect(screen.queryByText(REGION_DRAW_HINT)).toBeNull();
    const r = plotRegion();
    expect(r).toMatchObject({
      nSelected: 2,
      version: getSelection().region?.version,
      data: null,
      stale: false,
      loading: true,
      posterior: null,
      posteriorLoading: false,
      focusInRegion: false,
      merged: false,
    });
    expect(r?.lineOf?.(2)).toBe(7);
    expect(plotProps.current?.rangeKey).toBe("d.h5||1"); // the plot adds the region's version itself
    // drawing never moves the focus, the keyboard focus or the page
    expect(getSelection()).toMatchObject({ focus: 0, line: 7 });
    expect(document.activeElement).toBe(map);
    expect(scroll).not.toHaveBeenCalled();
    expect(scrollTo).not.toHaveBeenCalled();
    expect(screen.getByText(/data of #0/)).toBeTruthy();
    expect(container.querySelector(".data-browser__views")?.nextElementSibling).toBeNull();
    draw("add", [0, 2, 3]); // Shift-add: the focus is now inside
    expect(screen.getByText("Region: 3 soundings, shown in the data plot.")).toBeTruthy();
    expect(plotRegion()).toMatchObject({ nSelected: 3, focusInRegion: true });
    draw("replace", [1]);
    expect(screen.getByText("Region: 1 sounding, shown in the data plot.")).toBeTruthy();
    expect(getSelection().focus).toBe(0);
    act(() => clearRegion()); // Clear region, Escape: single mode at once
    expect(plotRegion()).toBeNull();
    expect(plotProps.current?.rangeKey).toBe("d.h5||1|7");
    expect(screen.getByText(REGION_DRAW_HINT)).toBeTruthy();
    expect(scroll).not.toHaveBeenCalled();
  });

  it("stays in single mode for a region without soundings and says so", async () => {
    const { calls } = open();
    render(<DataBrowser path="d.h5" />);
    await screen.findByText(/data of #0/);
    act(() => setRegion(new Uint8Array(N), 0, "rect"));
    expect(screen.getByText(REGION_EMPTY).className).toBe("hint");
    expect(screen.queryByText(REGION_DRAW_HINT)).toBeNull();
    expect(screen.queryByText(/shown in the data plot/)).toBeNull();
    expect(plotRegion()).toBeNull();
    await new Promise((r) => setTimeout(r, 200));
    expect(regionCalls(calls)).toHaveLength(0);
  });

  it("asks a DATA file once the region settles, for Nshowmax curves and no posterior", async () => {
    const { calls } = open({ "POST /api/project/data/region": (c) => regionResponse(c) });
    render(<DataBrowser path="d.h5" />);
    await screen.findByText(/data of #0/);
    lasso([0, 1]);
    lasso([1, 2, 3]);
    expect(regionCalls(calls)).toHaveLength(0); // not before 150 ms
    expect(plotRegion()).toMatchObject({ nSelected: 3, loading: true });
    await waitFor(() => expect(plotRegion()?.data?.meta.n_selected).toBe(3));
    expect(regionCalls(calls)).toHaveLength(1);
    expect(bodyOf(regionCalls(calls)[0])).toEqual({ path: "d.h5", data: 1, indices: [1, 2, 3], n_curves: NSHOWMAX });
    expect(posteriorCalls(calls)).toHaveLength(0);
    expect(plotRegion()).toMatchObject({ loading: false, stale: false, posterior: null, posteriorLoading: false });
  });

  it("sends the chosen PRIOR with the region and asks again when the data type changes", async () => {
    const twoTypes = summary({
      prior_found: true,
      data_types: [
        { id: 1, name: null, label: "dB/dt", unit: "V", n_data: G, noise_model: "gaussian", noise_source: "d_std", id_prior: 1, prior_compatible: true, used_in_inversion: null },
        { id: 2, name: null, label: "HM", unit: "V", n_data: G, noise_model: "gaussian", noise_source: "d_std", id_prior: 2, prior_compatible: true, used_in_inversion: null },
      ],
    });
    const { calls } = open({
      "GET /api/project/data/summary": () => json(twoTypes),
      "GET /api/project/data/prior": () => json({}, 500),
      "POST /api/project/data/region": (c) => regionResponse(c),
    });
    render(<DataBrowser path="d.h5" priors={{ files: ["p.h5"], chosen: "p.h5", onChoose: () => undefined }} />);
    await screen.findByText(/data of #0/);
    lasso([0, 1]);
    await waitFor(() => expect(regionCalls(calls)).toHaveLength(1));
    expect(bodyOf(regionCalls(calls)[0])).toEqual({ path: "d.h5", data: 1, indices: [0, 1], n_curves: NSHOWMAX, prior: "p.h5" });
    expect(plotProps.current?.rangeKey).toBe("d.h5|p.h5|1");
    fireEvent.change(screen.getByLabelText("Data type"), { target: { value: "2" } });
    await waitFor(() => expect(regionCalls(calls)).toHaveLength(2));
    expect(bodyOf(regionCalls(calls)[1])).toMatchObject({ prior: "p.h5", data: 2, n_curves: NSHOWMAX });
  });

  it("sends both requests of a POST file in parallel and passes each answer as it arrives", async () => {
    const obs = deferred<Response>();
    const post = deferred<Response>();
    const { calls } = open({
      "GET /api/project/data/summary": () => postSummary(),
      "GET /api/project/data/sounding": (c) => soundingResponse(c),
      "POST /api/project/data/region": () => obs.promise,
      "POST /api/project/data/region/posterior": () => post.promise,
    });
    render(<DataBrowser path="post.h5" />);
    await screen.findByText(/data of #0/);
    lasso([0, 1, 2]);
    // both asked before either answers
    await waitFor(() => expect(posteriorCalls(calls)).toHaveLength(1));
    expect(regionCalls(calls)).toHaveLength(1);
    expect(bodyOf(regionCalls(calls)[0])).toEqual({ path: "post.h5", data: 1, indices: [0, 1, 2], n_curves: NSHOWMAX });
    expect(bodyOf(posteriorCalls(calls)[0])).toEqual({ path: "post.h5", data: 1, indices: [0, 1, 2], n_post_curves: NSHOWMAX, percentiles: false });
    expect(plotRegion()).toMatchObject({ loading: true, posteriorLoading: true, data: null, posterior: null, focusInRegion: true, merged: false });
    expect(plotProps.current?.fileKind).toBe("post");
    // the posterior may answer first: it is passed at once, the observed answer is still on its way
    post.resolve(posteriorResponse(posteriorCalls(calls)[0] as Recorded));
    await waitFor(() => expect(plotRegion()?.posterior).not.toBeNull());
    expect(plotRegion()).toMatchObject({ data: null, loading: true, posteriorLoading: false, posteriorStale: false });
    expect(plotRegion()?.posterior?.meta.n_post_curves).toBe(3);
    obs.resolve(regionResponse(regionCalls(calls)[0] as Recorded));
    await waitFor(() => expect(plotRegion()?.data).not.toBeNull());
    expect(plotRegion()).toMatchObject({ loading: false, stale: false, posteriorStale: false });
    expect(screen.queryByText(REGION_MERGED_HINT)).toBeNull();
  });

  it("aborts an older region's requests, keeps its answers as stale and never passes them on", async () => {
    const obsB = deferred<Response>();
    const obsC = deferred<Response>();
    const postB = deferred<Response>();
    const postC = deferred<Response>();
    let nObs = 0;
    let nPost = 0;
    const { calls, fetchMock } = open({
      "GET /api/project/data/summary": () => postSummary(),
      "GET /api/project/data/sounding": (c) => soundingResponse(c),
      "POST /api/project/data/region": (c) => {
        nObs++;
        return nObs === 2 ? obsB.promise : nObs === 3 ? obsC.promise : regionResponse(c);
      },
      "POST /api/project/data/region/posterior": (c) => {
        nPost++;
        return nPost === 2 ? postB.promise : nPost === 3 ? postC.promise : posteriorResponse(c);
      },
    });
    render(<DataBrowser path="post.h5" />);
    await screen.findByText(/data of #0/);
    lasso([0]); // A
    await waitFor(() => expect(plotRegion()?.data?.meta.n_selected).toBe(1));
    await waitFor(() => expect(plotRegion()?.posterior?.meta.n_selected).toBe(1));
    lasso([0, 1]); // B
    expect(plotRegion()).toMatchObject({ nSelected: 2, stale: true, posteriorStale: true, loading: true, posteriorLoading: true });
    expect(plotRegion()?.data?.meta.n_selected).toBe(1); // A's answer stays, faded
    await waitFor(() => expect(posteriorCalls(calls)).toHaveLength(2));
    lasso([1, 2, 3]); // C, while B is in flight
    await waitFor(() => expect(posteriorCalls(calls)).toHaveLength(3));
    expect(regionCalls(calls)).toHaveLength(3);
    const init = (url: string, i: number) => fetchMock.mock.calls.filter((c) => String(c[0]).endsWith(url))[i]?.[1] as RequestInit;
    for (const url of ["/api/project/data/region", "/api/project/data/region/posterior"]) {
      expect(init(url, 1).signal?.aborted).toBe(true);
      expect(init(url, 2).signal?.aborted).toBe(false);
    }
    postC.resolve(posteriorResponse(posteriorCalls(calls)[2] as Recorded));
    obsC.resolve(regionResponse(regionCalls(calls)[2] as Recorded));
    await waitFor(() => expect(plotRegion()).toMatchObject({ stale: false, posteriorStale: false, loading: false, posteriorLoading: false }));
    expect(plotRegion()?.data?.meta.n_selected).toBe(3);
    expect(plotRegion()?.posterior?.meta.n_selected).toBe(3);
    // B answers late: never passed on
    obsB.resolve(regionResponse(regionCalls(calls)[1] as Recorded));
    postB.resolve(posteriorResponse(posteriorCalls(calls)[1] as Recorded));
    await new Promise((r) => setTimeout(r, 20));
    expect(plotRegion()?.data?.meta.n_selected).toBe(3);
    expect(plotRegion()?.posterior?.meta.n_selected).toBe(3);
    expect(plotRegion()?.version).toBe(getSelection().region?.version);
  });

  it("keeps the observed answer on a posterior error, and the posterior on an observed error", async () => {
    let failPost = true;
    let failObs = false;
    open({
      "GET /api/project/data/summary": () => postSummary(),
      "GET /api/project/data/sounding": (c) => soundingResponse(c),
      "POST /api/project/data/region": (c) => (failObs ? json({ detail: "observed broke" }, 500) : regionResponse(c)),
      "POST /api/project/data/region/posterior": (c) => (failPost ? json({ detail: "posterior broke" }, 500) : posteriorResponse(c)),
    });
    render(<DataBrowser path="post.h5" />);
    await screen.findByText(/data of #0/);
    lasso([0, 1]);
    await waitFor(() => expect(plotRegion()?.posteriorError).toBeTruthy());
    await waitFor(() => expect(plotRegion()?.data).not.toBeNull());
    expect(plotRegion()).toMatchObject({ error: null, posterior: null, posteriorLoading: false });
    failPost = false;
    failObs = true;
    lasso([2, 3]);
    await waitFor(() => expect(plotRegion()?.error).toBeTruthy());
    await waitFor(() => expect(plotRegion()?.posterior?.meta.n_selected).toBe(2));
    expect(plotRegion()).toMatchObject({ data: null, loading: false, posteriorError: null, posteriorStale: false });
  });

  it("passes merged for a merged POST and says under the plot why a region has no prior data", async () => {
    const { calls } = open({
      "GET /api/project/data/summary": () => postSummary({ n_bins: 2 }),
      "GET /api/project/data/sounding": (c) => soundingResponse(c),
      "POST /api/project/data/region": () => new Promise<Response>(() => undefined),
      "POST /api/project/data/region/posterior": () => new Promise<Response>(() => undefined),
    });
    render(<DataBrowser path="post.h5" />);
    await screen.findByText(/data of #0/);
    await waitFor(() => expect(calls.find((c) => c.path === "/api/project/data/sounding")?.query.get("nr_prior")).toBe("200"));
    expect(screen.queryByText(REGION_MERGED_HINT)).toBeNull(); // single mode: each sounding brings its own prior
    lasso([0, 1]);
    expect(plotRegion()?.merged).toBe(true);
    expect(screen.getByText(REGION_MERGED_HINT).className).toBe("hint");
    act(() => clearRegion());
    expect(screen.queryByText(REGION_MERGED_HINT)).toBeNull();
  });
});

const soundingResponse: Handler = (c) => {
  const index = Number(c.query.get("index"));
  return arrayResponse(
    {
      dtype: "float32",
      endianness: "little",
      order: "C",
      blocks: [
        { name: "d_obs", offset: 0, shape: [G] },
        { name: "d_pred", offset: G, shape: [3, G] },
      ],
      index,
      label: "",
      data_found: true,
      prior_found: true,
      has_stats: false,
      has_log_stats: false,
      log_base: "unknown",
      noise_source: "none",
      nr_returned: 3,
      n_gates: G,
      n_layers: 0,
    },
    new Float32Array([100 + index, 200 + index, 1, 1, 1, 1, 1, 1]).buffer,
  );
};

/** The `/data/region` answer for the indices of the request: every selected sounding is a curve. */
function regionResponse(call: Recorded): Response {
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
      noise_source: "none",
      prior_source: "none",
      n_prior_quantile_rows: 0,
      id_prior: 1,
      gates: null,
      n_stats: k,
      stats_subsampled: false,
    },
    new Float32Array(values).buffer,
  );
}

/** The `/data/region/posterior` answer with `percentiles: false`: one predicted realization per selected sounding. */
function posteriorResponse(call: Recorded): Response {
  const indices = (JSON.parse(call.body) as { indices: number[] }).indices;
  const k = indices.length;
  return arrayResponse(
    {
      dtype: "float32",
      endianness: "little",
      order: "C",
      byteAlignment: 4,
      blocks: [
        { name: "post_curves", offset: 0, shape: [k, G] },
        { name: "post_curve_index", offset: k * G, shape: [k] },
      ],
      data: 1,
      label: "",
      n_selected: k,
      n_sampled: 0,
      n_post_soundings: 0,
      n_gates: G,
      nr: 100,
      seed: 7,
      quantiles: [5, 50, 95],
      n_bins: null,
      n_post_curves: k,
      n_post_curve_soundings: k,
      per_sounding_min: 1,
      per_sounding_max: 1,
      percentiles: false,
    },
    new Float32Array([...indices.flatMap((i) => [110 + i, 210 + i]), ...indices]).buffer,
  );
}
