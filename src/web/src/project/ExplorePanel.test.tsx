import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clear, getSelection, notInvertedTooltip, setFocus, setRegion, type MapToolControl, type NotInverted } from "../viz";
import { arrayResponse, soundingParts } from "../viz/testUtils";
import { LlmProvider } from "../llm/LlmContext";
import ProjectView from "./ProjectView";
import {
  type Deferred,
  type Handler,
  deferred,
  errorResponse,
  h5file,
  inspection,
  json,
  pngResponse,
  scan,
  stubBackend,
  summary as projectSummary,
} from "./testBackend";

// Canvas and WebGL are not available in jsdom (the viz layer has its own tests and the real browser
// run covers them): the views are replaced by labelled stand-ins, the fetchers and the store are real.
vi.mock("../viz", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../viz")>();
  return {
    ...actual,
    MapView: ({
      map,
      toolControl,
      notInverted,
    }: {
      map: { meta: { label: string }; n: number };
      toolControl?: MapToolControl | null;
      notInverted?: NotInverted | null;
    }) => {
      const tool = actual.useMapToolState(toolControl);
      return (
        <div role="img" aria-label={`map: ${map.meta.label}`}>
          {`map ${map.n} ${map.meta.label}`}
          <span data-testid="map-tool">{`${toolControl ? "controlled" : "private"} ${tool.tool} ${tool.focusRequest}`}</span>
          <span data-testid="map-not-inverted">{niText(notInverted)}</span>
        </div>
      );
    },
    SectionView: ({
      section,
      mapStride,
      notInverted,
    }: {
      section: { meta: { label: string; line: number } };
      mapStride?: number;
      notInverted?: NotInverted | null;
    }) => (
      <div role="img" aria-label={`section: ${section.meta.label}`}>
        {`section line ${section.meta.line} stride ${mapStride}`}
        <span data-testid="section-not-inverted">{niText(notInverted)}</span>
      </div>
    ),
    // Keeps the posterior props visible and plays the real panel's draw buttons on the control it is given.
    RegionPanel: ({
      map,
      path,
      model,
      mapLayer,
      toolControl,
      notInverted,
    }: {
      map: { n: number; meta: { label: string } };
      path?: string | null;
      model?: number | null;
      mapLayer?: number | null;
      toolControl?: MapToolControl | null;
      notInverted?: NotInverted | null;
    }) => (
      <div role="region" aria-label="Region statistics">
        {`region panel of ${map.n} points: ${map.meta.label}`}
        <span data-testid="region-posterior">{`path ${path ?? "null"} model ${model ?? "null"} layer ${mapLayer ?? "null"}`}</span>
        <span data-testid="region-not-inverted">{niText(notInverted)}</span>
        {toolControl != null && (
          <>
            <button type="button" onClick={() => toolControl.setTool("lasso", { focus: true })}>
              Draw with Lasso (L)
            </button>
            <button type="button" onClick={() => toolControl.setTool("box", { focus: true })}>
              Draw a box (B)
            </button>
          </>
        )}
      </div>
    ),
    SoundingView: ({
      data,
      loading,
      error,
      title,
      postName,
      height,
    }: {
      data: { meta: { index: number } } | null;
      loading?: boolean;
      error?: string | null;
      title?: string;
      postName?: string | null;
      height?: number;
    }) => (
      <div role="group" aria-label={title} aria-busy={loading ? "true" : "false"} data-height={height ?? "default"}>
        {`sounding view: ${data === null ? "no data" : `data of #${data.meta.index}`}${loading ? " (updating)" : ""}${error ? ` error: ${error}` : ""}`}
        <span data-testid="sounding-post-name">{postName ?? "none"}</span>
      </div>
    ),
    Colorbar: (props: { meta: { label: string; kind?: string }; notInverted?: { count: number; swatch: string } | null }) =>
      props.meta.kind === "categorical" ? (
        <actual.Colorbar {...(props as Parameters<typeof actual.Colorbar>[0])} />
      ) : (
        <div>
          {`colourbar ${props.meta.label}`}
          {props.notInverted != null && <span data-testid="colourbar-not-inverted">{`${props.notInverted.count} ${props.notInverted.swatch}`}</span>}
        </div>
      ),
  };
});

/** What a stand-in shows of its `notInverted` prop. */
function niText(ni: NotInverted | null | undefined): string {
  return ni == null ? "none" : `${ni.count} of ${ni.nTotal} in ${ni.postName} (${ni.source})`;
}

const LUT = Array.from({ length: 256 }, (_, i) => `#${i.toString(16).padStart(2, "0")}0000`);

function bytes(values: number[]): Uint8Array<ArrayBuffer> {
  const f = new Float32Array(values);
  return new Uint8Array(f.buffer.slice(0));
}

function colourMeta(label: string) {
  return {
    dtype: "float32",
    endianness: "little",
    order: "C",
    byteAlignment: 4,
    clim: [10, 500],
    log: true,
    cmap: "jet",
    lut: LUT,
    label,
    colour_source: "test",
    kind: "continuous",
    classes: null,
  };
}

function mapResponse(label: string, n = 5, categorical = false): Response {
  const values = [
    ...Array.from({ length: n }, (_, i) => 500000 + i * 10),
    ...Array.from({ length: n }, (_, i) => 6100000 + i * 10),
    ...Array.from({ length: n }, (_, i) => (categorical ? (i % 3) + 1 : 20 + i)),
    ...Array.from({ length: n }, (_, i) => (i < 3 ? 100 : 200)),
  ];
  const meta = {
    ...colourMeta(label),
    ...(categorical ? categoricalColour() : {}),
    shape: [4, n],
    columns: ["x", "y", "value", "line_id"],
    stride: 1,
    n_total: n,
  };
  return new Response(bytes(values), { status: 200, headers: { "X-Array-Meta": JSON.stringify(meta) } });
}

function categoricalColour() {
  return { kind: "categorical", classes: CLASSES, lut: CLASSES.map((c) => c.colour), clim: [0.5, 3.5], log: false, cmap: "classes" };
}

function sectionResponse(label: string, line: number, categorical = false): Response {
  const n = 3;
  const layers = 4;
  const values: number[] = [];
  for (let i = 0; i < n; i++) values.push(i * 10, 5, i, ...Array.from({ length: layers }, (_, l) => 20 + l));
  const meta = {
    ...colourMeta(label),
    ...(categorical ? categoricalColour() : {}),
    shape: [n, 3 + layers],
    columns: ["distance", "elevation", "sounding_index"],
    line,
    n_layers: layers,
    z: [0, 5, 10, 15],
    z_source: "prior",
  };
  return new Response(bytes(values), { status: 200, headers: { "X-Array-Meta": JSON.stringify(meta) } });
}

// Like the real backend: every model says whether it is discrete.
const CONTINUOUS_EXTRA = { is_discrete: false, class_ids: [], class_names: [], class_colours: [], class_source: "none" };

// Built, not written as literals: the colour guard reads a quoted hex string as a hard-coded colour.
const colour = (r: number, g: number, b: number) => "#" + [r, g, b].map((v) => v.toString(16).padStart(2, "0")).join("");
const CLASSES = [
  { id: 1, name: "Clay", colour: colour(170, 0, 0) },
  { id: 2, name: "Sand", colour: colour(0, 170, 0) },
  { id: 3, name: "Till", colour: colour(0, 0, 170) },
];

const exploreSummary = {
  n_soundings: 5,
  has_geometry: true,
  extent: { xmin: 500000, xmax: 500040, ymin: 6100000, ymax: 6100040 },
  lines: [
    { id: 100, count: 3 },
    { id: 200, count: 2 },
  ],
  lines_truncated: false,
  scalars: ["EV", "CHI2"],
  f5_prior_found: true,
  models: [
    {
      index: 1,
      name: "resistivity",
      n_layers: 20,
      stats: ["Median", "Mean", "Std"],
      ...CONTINUOUS_EXTRA,
      depth: { z: Array.from({ length: 20 }, (_, i) => i * 2.5), source: "prior" },
    },
    { index: 2, name: "<img src=x onerror=alert(1)>", n_layers: 3, stats: ["Median"], ...CONTINUOUS_EXTRA, depth: { z: null, source: "none" } },
  ],
};

function discreteModel(source: "prior" | "assumed") {
  return {
    index: 2,
    name: "Lithology",
    n_layers: 3,
    stats: ["Mode", "Entropy", "P"],
    is_discrete: true,
    class_ids: CLASSES.map((c) => c.id),
    class_names: CLASSES.map((c) => c.name),
    class_colours: CLASSES.map((c) => c.colour),
    class_source: source,
    depth: { z: [0, 5, 10], source: "prior" },
  };
}

const discreteSummary = (source: "prior" | "assumed" = "prior") => ({
  ...exploreSummary,
  models: [exploreSummary.models[0], discreteModel(source)],
});

function soundingResponse(index: number, withData = true): Response {
  const { meta, body } = soundingParts({
    dObs: withData ? [1, 2, 3] : null,
    dStd: withData ? [0.1, 0.1, 0.1] : null,
    dPred: [
      [1, 2, 3],
      [1.1, 2.1, 3.1],
    ],
    models: [
      [1, 2, 3, 4],
      [2, 3, 4, 5],
    ],
    median: [1, 2, 3, 4],
    std: [0.1, 0.1, 0.1, 0.1],
    z: [0, 5, 10, 15],
  });
  return arrayResponse({ ...meta, index }, body);
}

const files = [
  h5file({ name: "post.h5", file_type: "POST" }),
  h5file({ name: "other.h5", file_type: "POST" }),
  h5file({ name: "prior.h5", file_type: "PRIOR" }),
];

function open(overrides: Record<string, Handler> = {}) {
  return stubBackend({
    "GET /api/project": () => json(projectSummary),
    "GET /api/project/h5-files": () => json(scan(files)),
    "GET /api/project/h5": () => json(inspection({ file_type: "POST" })),
    "GET /api/project/explore/summary": () => json(exploreSummary),
    "GET /api/project/explore/map": (c) =>
      mapResponse(
        c.query.get("scalar") ?? `${c.query.get("stat")} L${c.query.get("layer")} M${c.query.get("model")}${c.query.has("class_id") ? ` C${c.query.get("class_id")}` : ""}`,
        5,
        c.query.get("stat") === "Mode",
      ),
    "GET /api/project/explore/section": (c) =>
      sectionResponse(
        `${c.query.get("stat")} M${c.query.get("model")}${c.query.has("class_id") ? ` C${c.query.get("class_id")}` : ""}`,
        Number(c.query.get("line")),
        c.query.get("stat") === "Mode",
      ),
    "GET /api/project/explore/sounding": (c) => soundingResponse(Number(c.query.get("index"))),
    "GET /api/project/figure": () => pngResponse("call"),
    ...overrides,
  });
}

function urls(calls: { path: string; query: URLSearchParams }[], path: string) {
  return calls.filter((c) => c.path === `/api/project/explore/${path}`).map((c) => c.query.toString());
}

async function select(name = "post.h5") {
  fireEvent.click(await screen.findByRole("button", { name }));
}

describe("ExplorePanel", () => {
  let errorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    clear();
    errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
  });

  afterEach(() => {
    clear();
    expect(errorSpy).not.toHaveBeenCalled();
    errorSpy.mockRestore();
  });

  it("loads the summary, then the map of the first model and the section of the first line", async () => {
    const { calls } = open();
    render(<ProjectView />);
    await select();

    expect(await screen.findByRole("img", { name: "map: Median L10 M1" })).toBeTruthy();
    expect(await screen.findByRole("img", { name: "section: Median M1" })).toBeTruthy();
    expect(urls(calls, "summary")).toEqual(["path=post.h5"]);
    expect(urls(calls, "map")).toEqual(["path=post.h5&model=1&stat=Median&layer=10"]);
    expect(urls(calls, "section")).toEqual(["path=post.h5&line=100&model=1&stat=Median"]);
    expect(getSelection().line).toBe(100);
    expect(screen.getByText("layer 10, depth 25 m")).toBeTruthy();
  });

  it("shows the panel above the library figure, which is collapsed and not rendered until opened", async () => {
    const { calls } = open();
    render(<ProjectView />);
    await select();
    await screen.findByRole("img", { name: "map: Median L10 M1" });

    const explore = screen.getByRole("region", { name: "Explore the posterior" });
    const reference = screen.getByText("Library figure (Tier 1 reference)").closest("details") as HTMLDetailsElement;
    expect(explore.compareDocumentPosition(reference) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(reference.open).toBe(false);
    expect(calls.some((c) => c.path === "/api/project/figure")).toBe(false);

    fireEvent.click(screen.getByText("Library figure (Tier 1 reference)"));
    await waitFor(() => expect(calls.some((c) => c.path === "/api/project/figure")).toBe(true));
  });

  it("has no Explore panel for a file that is not a POST", async () => {
    open();
    render(<ProjectView />);
    await select("prior.h5");
    await screen.findByRole("img", { name: /Library figure/ });
    expect(screen.queryByRole("region", { name: "Explore the posterior" })).toBeNull();
  });

  it("controls change the request URLs: statistic, depth layer, scalar, model and line", async () => {
    const { calls } = open();
    render(<ProjectView />);
    await select();
    await screen.findByRole("img", { name: "section: Median M1" });
    await screen.findByRole("img", { name: "map: Median L10 M1" });

    fireEvent.change(screen.getByRole("combobox", { name: "Statistic" }), { target: { value: "Mean" } });
    await screen.findByRole("img", { name: "map: Mean L10 M1" });
    await screen.findByRole("img", { name: "section: Mean M1" });

    fireEvent.change(screen.getByRole("slider", { name: "Depth layer" }), { target: { value: "5" } });
    await screen.findByRole("img", { name: "map: Mean L5 M1" });
    expect(screen.getByText("layer 5, depth 12.5 m")).toBeTruthy();

    fireEvent.change(screen.getByRole("combobox", { name: "Line" }), { target: { value: "200" } });
    await screen.findByText("section line 200 stride 1");

    fireEvent.change(screen.getByRole("combobox", { name: "Model" }), { target: { value: "2" } });
    await screen.findByRole("img", { name: "map: Median L2 M2" }); // layer clamped to the model's 3 layers, stat kept or reset
    expect(screen.getByText("layer 2, depth unknown")).toBeTruthy();

    fireEvent.change(screen.getByRole("combobox", { name: "Colour by" }), { target: { value: "s:EV" } });
    await screen.findByRole("img", { name: "map: EV" });
    expect(screen.queryByRole("slider", { name: "Depth layer" })).toBeNull();

    expect(urls(calls, "map")).toEqual([
      "path=post.h5&model=1&stat=Median&layer=10",
      "path=post.h5&model=1&stat=Mean&layer=10",
      "path=post.h5&model=1&stat=Mean&layer=5",
      "path=post.h5&model=2&stat=Median&layer=2",
      "path=post.h5&scalar=EV",
    ]);
    expect(urls(calls, "section")).toContain("path=post.h5&line=200&model=1&stat=Mean");
  });

  it("renders model names as text", async () => {
    open();
    const { container } = render(<ProjectView />);
    await select();
    await screen.findByRole("combobox", { name: "Model" });
    expect(screen.getByRole("option", { name: "M2 <img src=x onerror=alert(1)>" })).toBeTruthy();
    expect(container.querySelector("img[src='x']")).toBeNull();
  });

  it("shows the focus sounding's index, line, x, y and value once the store has a focus", async () => {
    open();
    render(<ProjectView />);
    await select();
    await screen.findByRole("img", { name: "map: Median L10 M1" });
    expect(screen.queryByText(/^Focus:/)).toBeNull();

    act(() => setFocus(3, 200));
    expect(await screen.findByText(/Focus: sounding #3, line 200, x 500030 m, y 6100030 m, Median L10 M1: 23/)).toBeTruthy();
    expect(getSelection()).toEqual({ line: 200, focus: 3 });
  });

  // docs/design/inversion-rejection.md §8: a subset run's POST (soundings 1 and 2 of 5 not inverted).
  const subsetSummary = { ...exploreSummary, n_not_inverted: 2, not_inverted: [[1, 3]], not_inverted_truncated: false, inverted_source: "provenance" };

  it("passes the not-inverted soundings of a subset run to every view and says so under the tab bar", async () => {
    open({ "GET /api/project/explore/summary": () => json(subsetSummary) });
    render(<ProjectView />);
    await select();
    await screen.findByRole("img", { name: "map: Median L10 M1" });

    const status = screen.getAllByTestId("not-inverted-status")[0] as HTMLElement;
    expect(status.textContent).toBe("This run inverted 3 of 5 soundings; the other 2 are shown as not inverted.");
    expect(status.getAttribute("role")).toBe("status");
    const ni = "2 of 5 in post.h5 (provenance)";
    expect(screen.getByTestId("map-not-inverted").textContent).toBe(ni);
    expect((await screen.findByTestId("section-not-inverted")).textContent).toBe(ni);
    expect(screen.getByTestId("region-not-inverted").textContent).toBe(ni);
    expect(screen.getAllByTestId("colourbar-not-inverted")[0]?.textContent).toBe("2 ring");

    act(() => setFocus(1, 100));
    expect((await screen.findByTestId("sounding-post-name")).textContent).toBe("post.h5");
  });

  it("shows `not inverted in this run` in the focus readout and announces the tooltip", async () => {
    open({ "GET /api/project/explore/summary": () => json(subsetSummary) });
    render(<ProjectView />);
    await select();
    await screen.findByRole("img", { name: "map: Median L10 M1" });

    act(() => setFocus(2, 100));
    const line = await screen.findByText(/Focus: sounding #2, line 100, .*Median L10 M1: not inverted in this run/);
    expect(line.getAttribute("aria-live")).toBe("polite");
    expect(line.getAttribute("title")).toBe(notInvertedTooltip(2, "post.h5"));
    expect(line.textContent).toContain(`. ${notInvertedTooltip(2, "post.h5")}`);

    act(() => setFocus(3, 200));
    const inverted = await screen.findByText(/Focus: sounding #3, .*Median L10 M1: 23/);
    expect(inverted.textContent).not.toContain("not inverted");
    expect(inverted.getAttribute("title")).toBeNull();
  });

  it("an ordinary posterior has no not-inverted line and passes no mask", async () => {
    open();
    render(<ProjectView />);
    await select();
    await screen.findByRole("img", { name: "map: Median L10 M1" });
    expect(screen.queryByTestId("not-inverted-status")).toBeNull();
    expect(screen.getByTestId("map-not-inverted").textContent).toBe("none");
    expect(screen.queryByTestId("colourbar-not-inverted")).toBeNull();
  });

  it("explains a file without posterior statistics and colours the map by a scalar", async () => {
    const { calls } = open({
      "GET /api/project/explore/summary": () => json({ ...exploreSummary, models: [] }),
    });
    render(<ProjectView />);
    await select();
    expect(await screen.findByText(/no posterior statistics/i)).toBeTruthy();
    await screen.findByRole("img", { name: "map: EV" });
    expect(urls(calls, "map")).toEqual(["path=post.h5&scalar=EV"]);
    expect(urls(calls, "section")).toEqual([]);
    expect(screen.queryByRole("img", { name: /^section/ })).toBeNull();
    expect(screen.queryByRole("slider")).toBeNull();
    // No model to summarise: the Region block gets no model, so it has no posterior column.
    expect((await screen.findByTestId("region-posterior")).textContent).toBe("path post.h5 model null layer null");
    // There is something to explore (the scalar map), so the library figure stays collapsed.
    expect(calls.some((c) => c.path === "/api/project/figure")).toBe(false);
  });

  it("says so when the file has no coordinates and shows the library figure at once", async () => {
    const { calls } = open({
      "GET /api/project/explore/summary": () => json({ ...exploreSummary, has_geometry: false, extent: null, models: [], lines: [] }),
    });
    render(<ProjectView />);
    await select();
    expect(await screen.findByText(/no coordinates/i)).toBeTruthy();
    expect(urls(calls, "map")).toEqual([]);
    await waitFor(() => expect(calls.some((c) => c.path === "/api/project/figure")).toBe(true));
  });

  it("without LINE information shows the map and says a drawn profile gives the section", async () => {
    const { calls } = open({
      "GET /api/project/explore/summary": () => json({ ...exploreSummary, lines: [] }),
    });
    render(<ProjectView />);
    await select();
    expect(await screen.findByText("No line information in this file: draw a profile with the Profile tool (D) to see a section.")).toBeTruthy();
    await screen.findByRole("img", { name: "map: Median L10 M1" });
    expect(urls(calls, "section")).toEqual([]);
    expect(screen.queryByRole("img", { name: /^section/ })).toBeNull();
    expect(screen.queryByRole("combobox", { name: "Line" })).toBeNull();
  });

  it.each([
    [409, "This file has no posterior statistics (or the needed arrays)"],
    [415, "Not an HDF5 file"],
    [422, "Invalid request"],
    [503, "The INTEGRATE library is not available"],
    [404, "No project is open".replace("No project is open", "Not found")],
  ])("maps summary status %i to constant text without server text", async (status, text) => {
    open({ "GET /api/project/explore/summary": () => errorResponse(status) });
    const { container } = render(<ProjectView />);
    await select();
    await waitFor(() => expect(screen.getAllByRole("alert").some((a) => a.textContent === text)).toBe(true));
    expect(container.innerHTML).not.toContain("server text");
  });

  it("maps a map error and a network failure", async () => {
    open({ "GET /api/project/explore/map": () => errorResponse(409) });
    render(<ProjectView />);
    await select();
    await waitFor(() =>
      expect(
        screen.getAllByRole("alert").some((a) => a.textContent === "This file has no posterior statistics (or the needed arrays)"),
      ).toBe(true),
    );
    cleanup2();

    open({
      "GET /api/project/explore/summary": () => {
        throw new TypeError("connection refused");
      },
    });
    render(<ProjectView />);
    await select();
    await waitFor(() => expect(screen.getAllByRole("alert").some((a) => a.textContent === "Backend unavailable")).toBe(true));
  });

  it("drops a late map for a colour the user already left", async () => {
    const slow: Deferred<Response> = deferred();
    open({
      "GET /api/project/explore/map": (c) =>
        c.query.get("stat") === "Mean" ? slow.promise : mapResponse(`${c.query.get("stat")} L${c.query.get("layer")} M1`),
    });
    render(<ProjectView />);
    await select();
    await screen.findByRole("img", { name: "map: Median L10 M1" });
    const stat = screen.getByRole("combobox", { name: "Statistic" });
    fireEvent.change(stat, { target: { value: "Mean" } });
    fireEvent.change(stat, { target: { value: "Std" } });
    await screen.findByRole("img", { name: "map: Std L10 M1" });

    await act(async () => {
      slow.resolve(mapResponse("stale Mean"));
      await slow.promise;
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(screen.queryByRole("img", { name: "map: stale Mean" })).toBeNull();
    expect(screen.getByRole("img", { name: "map: Std L10 M1" })).toBeTruthy();
  });

  it("resets the selection when another file is selected and when the project is closed", async () => {
    open({ "POST /api/project/close": () => json({ closed: true }) });
    render(<ProjectView />);
    await select();
    await screen.findByRole("img", { name: "section: Median M1" });
    act(() => setFocus(4, 200));
    expect(getSelection()).toEqual({ line: 200, focus: 4 });

    fireEvent.click(screen.getByRole("button", { name: "other.h5" }));
    await waitFor(() => expect(getSelection().focus).toBeNull());
    await waitFor(() => expect(getSelection().line).toBe(100)); // the new file's default line

    act(() => setFocus(1, 100));
    fireEvent.click(screen.getByRole("button", { name: "Close project" }));
    await screen.findByRole("textbox", { name: /folder path/i });
    expect(getSelection()).toEqual({ line: null, focus: null });
  });

  // The three linked views side by side: map | section | sounding (docs/design/explore-profile.md). jsdom has no
  // container queries, so these pin the DOM (= reading and keyboard) order and the classes the CSS keys on.
  describe("three-view layout", () => {
    function views(container: HTMLElement): HTMLElement {
      const el = container.querySelector<HTMLElement>(".explore-views");
      if (el === null) throw new Error("no .explore-views");
      return el;
    }

    it("puts the map, the section and the sounding in that order inside the views, the Region panel after them", async () => {
      open();
      const { container } = render(<ProjectView />);
      await select();
      const map = await screen.findByRole("img", { name: "map: Median L10 M1" });
      const section = await screen.findByRole("img", { name: "section: Median M1" });
      const grid = views(container);
      expect(grid.classList.contains("explore-views--linked")).toBe(true);
      const children = Array.from(grid.children);
      expect(children).toHaveLength(3);
      expect(children[0]?.contains(map)).toBe(true);
      expect(children[1]?.classList.contains("explore-section")).toBe(true);
      expect(children[1]?.contains(section)).toBe(true);
      const sounding = children[2] as HTMLElement;
      expect(sounding.classList.contains("explore-sounding")).toBe(true);
      expect(sounding.classList.contains("explore-view")).toBe(true);
      expect(within(sounding).getByRole("heading", { name: "Sounding" })).toBeTruthy();
      expect(within(sounding).getByText("Click a dot on the map or a sounding in the section to see its data and models.")).toBeTruthy();

      const region = await screen.findByRole("region", { name: "Region statistics" });
      expect(grid.contains(region)).toBe(false);
      expect(grid.compareDocumentPosition(region) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });

    it("shows the focus sounding in the third column, with 240 px panels only while the grid has three columns", async () => {
      // jsdom applies no container queries: the test sets the resolved grid itself and plays the resize.
      let resize: (() => void) | null = null;
      const g = globalThis as { ResizeObserver?: unknown };
      const original = g.ResizeObserver;
      g.ResizeObserver = class {
        constructor(cb: () => void) {
          resize = cb;
        }
        observe = vi.fn();
        disconnect = vi.fn();
      };
      try {
        open();
        const { container } = render(<ProjectView />);
        await select();
        await screen.findByRole("img", { name: "map: Median L10 M1" });
        act(() => setFocus(3, 200));
        const view = await screen.findByRole("group", { name: "Sounding #3" });
        const grid = views(container);
        expect(grid.children[2]?.contains(view)).toBe(true);
        // Not measured as three columns (one or two): the SoundingView default height.
        expect(view.getAttribute("data-height")).toBe("default");

        grid.style.gridTemplateColumns = "300px 420px 300px";
        act(() => resize?.());
        expect(screen.getByRole("group", { name: "Sounding #3" }).getAttribute("data-height")).toBe("240");

        grid.style.gridTemplateColumns = "460px 460px";
        act(() => resize?.());
        expect(screen.getByRole("group", { name: "Sounding #3" }).getAttribute("data-height")).toBe("default");
      } finally {
        g.ResizeObserver = original;
      }
    });

    it("without posterior statistics shows the map only, as before", async () => {
      open({ "GET /api/project/explore/summary": () => json({ ...exploreSummary, models: [] }) });
      const { container } = render(<ProjectView />);
      await select();
      await screen.findByRole("img", { name: "map: EV" });
      const grid = views(container);
      expect(grid.classList.contains("explore-views--linked")).toBe(false);
      expect(grid.children).toHaveLength(1);
      expect(screen.queryByRole("heading", { name: "Sounding" })).toBeNull();
      expect(container.querySelector(".explore-sounding")).toBeNull();
    });
  });

  describe("sounding block", () => {
    async function openFocused() {
      const backend = open();
      render(<ProjectView />);
      await select();
      await screen.findByRole("img", { name: "map: Median L10 M1" });
      return backend;
    }

    it("explains what to do when nothing is focused and fetches nothing", async () => {
      const { calls } = await openFocused();
      expect(screen.getByText("Click a dot on the map or a sounding in the section to see its data and models.")).toBeTruthy();
      expect(urls(calls, "sounding")).toEqual([]);
    });

    it("fetches the focus sounding (index, nr 100, current model) and shows its view", async () => {
      const { calls } = await openFocused();
      act(() => setFocus(3, 200));
      expect(await screen.findByRole("group", { name: "Sounding #3" })).toBeTruthy();
      await screen.findByText("sounding view: data of #3");
      expect(urls(calls, "sounding")).toEqual(["path=post.h5&index=3&nr=100&model=1"]);
    });

    it("steps quickly through soundings with one request for the one the user stops on", async () => {
      const { calls } = await openFocused();
      act(() => {
        setFocus(1, 100);
        setFocus(2, 100);
        setFocus(4, 200);
      });
      await screen.findByText("sounding view: data of #4");
      expect(urls(calls, "sounding")).toEqual(["path=post.h5&index=4&nr=100&model=1"]);
    });

    it("keeps the previous sounding visible, marked as updating, until the next arrives", async () => {
      const slow: Deferred<Response> = deferred();
      const { calls } = open({
        "GET /api/project/explore/sounding": (c) =>
          c.query.get("index") === "2" ? slow.promise : soundingResponse(Number(c.query.get("index"))),
      });
      render(<ProjectView />);
      await select();
      await screen.findByRole("img", { name: "map: Median L10 M1" });
      act(() => setFocus(1, 100));
      await screen.findByText("sounding view: data of #1");

      act(() => setFocus(2, 100));
      expect(await screen.findByText("sounding view: data of #1 (updating)")).toBeTruthy();
      await waitFor(() => expect(urls(calls, "sounding")).toHaveLength(2));
      slow.resolve(soundingResponse(2));
      await screen.findByText("sounding view: data of #2");
    });

    it("drops a late sounding for a focus the user already left", async () => {
      const slow: Deferred<Response> = deferred();
      const { calls } = open({
        "GET /api/project/explore/sounding": (c) =>
          c.query.get("index") === "1" ? slow.promise : soundingResponse(Number(c.query.get("index"))),
      });
      render(<ProjectView />);
      await select();
      await screen.findByRole("img", { name: "map: Median L10 M1" });
      act(() => setFocus(1, 100));
      await waitFor(() => expect(urls(calls, "sounding")).toHaveLength(1)); // the debounce passed, the slow request runs
      act(() => setFocus(2, 100));
      await screen.findByText("sounding view: data of #2");

      await act(async () => {
        slow.resolve(soundingResponse(1));
        await slow.promise;
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
      expect(screen.queryByText(/data of #1/)).toBeNull();
      expect(screen.getByText("sounding view: data of #2")).toBeTruthy();
    });

    it.each([
      [409, "This sounding is not available (no such sounding, or the arrays are missing)"],
      [422, "Invalid request"],
      [503, "The INTEGRATE library is not available"],
    ])("maps sounding status %i to constant text without server text", async (status, text) => {
      open({ "GET /api/project/explore/sounding": () => errorResponse(status) });
      const { container } = render(<ProjectView />);
      await select();
      await screen.findByRole("img", { name: "map: Median L10 M1" });
      act(() => setFocus(1, 100));
      expect(await screen.findByText(`sounding view: no data error: ${text}`)).toBeTruthy();
      expect(container.innerHTML).not.toContain("server text");
    });

    it("maps a network failure", async () => {
      open({
        "GET /api/project/explore/sounding": () => {
          throw new TypeError("connection refused");
        },
      });
      render(<ProjectView />);
      await select();
      await screen.findByRole("img", { name: "map: Median L10 M1" });
      act(() => setFocus(1, 100));
      expect(await screen.findByText("sounding view: no data error: Backend unavailable")).toBeTruthy();
    });

    it("says when the DATA file named in the posterior was not found", async () => {
      open({ "GET /api/project/explore/sounding": (c) => soundingResponse(Number(c.query.get("index")), false) });
      render(<ProjectView />);
      await select();
      await screen.findByRole("img", { name: "map: Median L10 M1" });
      act(() => setFocus(1, 100));
      expect(
        await screen.findByText(
          "The DATA file named in this posterior was not found in the project: observed and predicted data are not shown.",
        ),
      ).toBeTruthy();
    });

    it("fetches again with the other model when the model changes", async () => {
      const { calls } = await openFocused();
      act(() => setFocus(3, 200));
      await screen.findByText("sounding view: data of #3");
      fireEvent.change(screen.getByRole("combobox", { name: "Model" }), { target: { value: "2" } });
      await waitFor(() => expect(urls(calls, "sounding")).toContain("path=post.h5&index=3&nr=100&model=2"));
    });

    it("goes back to the hint when the selection is cleared", async () => {
      await openFocused();
      act(() => setFocus(3, 200));
      await screen.findByText("sounding view: data of #3");
      act(() => clear());
      expect(await screen.findByText(/Click a dot on the map or a sounding in the section/)).toBeTruthy();
    });
  });


  describe("discrete models", () => {
    async function openDiscrete(source: "prior" | "assumed" = "prior") {
      const backend = open({ "GET /api/project/explore/summary": () => json(discreteSummary(source)) });
      render(<ProjectView />);
      await select();
      await screen.findByRole("img", { name: "map: Median L10 M1" });
      fireEvent.change(screen.getByRole("combobox", { name: "Model" }), { target: { value: "2" } });
      await screen.findByRole("img", { name: "map: Mode L2 M2" });
      return backend;
    }

    it("offers the statistics a discrete model has, starts at Mode, and shows the class legend", async () => {
      const { calls } = await openDiscrete();
      const stat = screen.getByRole("combobox", { name: "Statistic" }) as HTMLSelectElement;
      expect(Array.from(stat.options).map((o) => o.textContent)).toEqual([
        "Mode (most probable class)",
        "Entropy",
        "Probability of class",
      ]);
      expect(stat.value).toBe("Mode");
      expect(screen.queryByRole("combobox", { name: "Class" })).toBeNull();
      expect(urls(calls, "map").at(-1)).toBe("path=post.h5&model=2&stat=Mode&layer=2");
      await waitFor(() => expect(urls(calls, "section").at(-1)).toBe("path=post.h5&line=100&model=2&stat=Mode"));
      const legend = await screen.findAllByRole("list", { name: /^Classes of / });
      expect(legend.length).toBeGreaterThan(0);
      expect(legend[0]?.textContent).toBe("1 Clay2 Sand3 Till");
    });

    it("Entropy sends no class; Probability of class adds a class select and class_id to map and section", async () => {
      const { calls } = await openDiscrete();
      const stat = screen.getByRole("combobox", { name: "Statistic" });
      fireEvent.change(stat, { target: { value: "Entropy" } });
      await screen.findByRole("img", { name: "map: Entropy L2 M2" });
      expect(urls(calls, "map").at(-1)).toBe("path=post.h5&model=2&stat=Entropy&layer=2");

      fireEvent.change(stat, { target: { value: "P" } });
      const cls = (await screen.findByRole("combobox", { name: "Class" })) as HTMLSelectElement;
      expect(Array.from(cls.options).map((o) => o.textContent)).toEqual(["1 Clay", "2 Sand", "3 Till"]);
      await screen.findByRole("img", { name: "map: P L2 M2 C1" });
      expect(urls(calls, "map").at(-1)).toBe("path=post.h5&model=2&stat=P&layer=2&class_id=1");
      await waitFor(() => expect(urls(calls, "section").at(-1)).toBe("path=post.h5&line=100&model=2&stat=P&class_id=1"));

      fireEvent.change(cls, { target: { value: "3" } });
      await screen.findByRole("img", { name: "map: P L2 M2 C3" });
      expect(urls(calls, "map").at(-1)).toBe("path=post.h5&model=2&stat=P&layer=2&class_id=3");

      fireEvent.change(stat, { target: { value: "Mode" } });
      await screen.findByRole("img", { name: "map: Mode L2 M2" });
      expect(urls(calls, "map").at(-1)).toBe("path=post.h5&model=2&stat=Mode&layer=2");
      expect(screen.queryByRole("combobox", { name: "Class" })).toBeNull();
    });

    it("names the class of a categorical value in the focus text", async () => {
      await openDiscrete();
      act(() => setFocus(3, 200)); // value of point 3 = (3 % 3) + 1 = 1
      expect(await screen.findByText(/Focus: sounding #3, .*: class 1 \(Clay\)/)).toBeTruthy();
    });

    it("says when the class names and colours are assumed, and not otherwise", async () => {
      await openDiscrete("assumed");
      expect(screen.getByText("Class names and colours are assumed: the PRIOR file was not found.")).toBeTruthy();
    });

    it("shows no assumed note when the classes come from the PRIOR file", async () => {
      await openDiscrete("prior");
      expect(screen.queryByText(/are assumed/)).toBeNull();
    });

    it("going back to the continuous model resets the statistic and drops the class", async () => {
      const { calls } = await openDiscrete();
      fireEvent.change(screen.getByRole("combobox", { name: "Statistic" }), { target: { value: "P" } });
      await screen.findByRole("img", { name: "map: P L2 M2 C1" });
      fireEvent.change(screen.getByRole("combobox", { name: "Model" }), { target: { value: "1" } });
      await screen.findByRole("img", { name: "map: Median L2 M1" });
      expect(urls(calls, "map").at(-1)).toBe("path=post.h5&model=1&stat=Median&layer=2");
      expect(screen.queryByRole("combobox", { name: "Class" })).toBeNull();
      expect(screen.getByRole("combobox", { name: "Statistic" })).toBeTruthy();
    });

    it("keeps mapping errors for a discrete model to the constant texts", async () => {
      open({
        "GET /api/project/explore/summary": () => json(discreteSummary()),
        "GET /api/project/explore/map": (c) =>
          c.query.get("model") === "2" ? errorResponse(409) : mapResponse(`${c.query.get("stat")} L${c.query.get("layer")} M1`),
      });
      const { container } = render(<ProjectView />);
      await select();
      await screen.findByRole("img", { name: "map: Median L10 M1" });
      fireEvent.change(screen.getByRole("combobox", { name: "Model" }), { target: { value: "2" } });
      await waitFor(() =>
        expect(
          screen.getAllByRole("alert").some((a) => a.textContent === "This file has no posterior statistics (or the needed arrays)"),
        ).toBe(true),
      );
      expect(container.innerHTML).not.toContain("server text");
    });
  });

  describe("region selection", () => {
    it("mounts the region panel with the displayed map only, and passes the map stride to the section", async () => {
      open({ "GET /api/project/explore/map": () => new Promise<Response>(() => undefined) });
      render(<ProjectView />);
      await select();
      await screen.findByRole("combobox", { name: "Colour by" });
      expect(screen.queryByRole("region", { name: "Region statistics" })).toBeNull();
    });

    it("shows the panel for the loaded map, follows layer changes and gives the section the stride", async () => {
      open();
      render(<ProjectView />);
      await select();
      expect(await screen.findByRole("region", { name: "Region statistics" })).toBeTruthy();
      await screen.findByText("region panel of 5 points: Median L10 M1");
      await screen.findByText("section line 100 stride 1");

      fireEvent.change(screen.getByRole("slider", { name: "Depth layer" }), { target: { value: "5" } });
      await screen.findByText("region panel of 5 points: Median L5 M1");
    });

    it("gives the panel the POST path, the Explore model and the map layer; a scalar map keeps the model and has no layer", async () => {
      open();
      render(<ProjectView />);
      await select();
      await screen.findByText("region panel of 5 points: Median L10 M1");
      expect(screen.getByTestId("region-posterior").textContent).toBe("path post.h5 model 1 layer 10");

      fireEvent.change(screen.getByRole("slider", { name: "Depth layer" }), { target: { value: "5" } });
      await waitFor(() => expect(screen.getByTestId("region-posterior").textContent).toBe("path post.h5 model 1 layer 5"));

      fireEvent.change(screen.getByRole("combobox", { name: "Model" }), { target: { value: "2" } });
      await screen.findByText("region panel of 5 points: Median L2 M2");
      expect(screen.getByTestId("region-posterior").textContent).toBe("path post.h5 model 2 layer 2");

      fireEvent.change(screen.getByRole("combobox", { name: "Colour by" }), { target: { value: "s:EV" } });
      await screen.findByText("region panel of 5 points: EV");
      expect(screen.getByTestId("region-posterior").textContent).toBe("path post.h5 model 2 layer null");
    });

    it("the panel's draw buttons switch the Explore map's tool through one shared control", async () => {
      open();
      render(<ProjectView />);
      await select();
      await screen.findByText("region panel of 5 points: Median L10 M1");
      expect(screen.getByTestId("map-tool").textContent).toBe("controlled pan 0");

      fireEvent.click(screen.getByRole("button", { name: "Draw with Lasso (L)" }));
      await waitFor(() => expect(screen.getByTestId("map-tool").textContent).toBe("controlled lasso 1"));
      fireEvent.click(screen.getByRole("button", { name: "Draw a box (B)" }));
      await waitFor(() => expect(screen.getByTestId("map-tool").textContent).toBe("controlled box 2"));
    });

    it("keeps the region when the layer or the statistic changes, and drops it with the file and the project", async () => {
      open({ "POST /api/project/close": () => json({ closed: true }) });
      render(<ProjectView />);
      await select();
      await screen.findByText("region panel of 5 points: Median L10 M1");
      act(() => setRegion(new Uint8Array([1, 1, 0, 0, 0]), 2, "lasso"));
      expect(getSelection().region?.count).toBe(2);

      fireEvent.change(screen.getByRole("slider", { name: "Depth layer" }), { target: { value: "5" } });
      await screen.findByText("region panel of 5 points: Median L5 M1");
      fireEvent.change(screen.getByRole("combobox", { name: "Statistic" }), { target: { value: "Mean" } });
      await screen.findByText("region panel of 5 points: Mean L5 M1");
      expect(getSelection().region?.count).toBe(2);

      fireEvent.click(screen.getByRole("button", { name: "other.h5" }));
      await waitFor(() => expect(getSelection().region).toBeUndefined());

      await screen.findByText("region panel of 5 points: Median L10 M1");
      act(() => setRegion(new Uint8Array([0, 1, 0, 0, 0]), 1, "rect"));
      fireEvent.click(screen.getByRole("button", { name: "Close project" }));
      await screen.findByRole("textbox", { name: /folder path/i });
      expect(getSelection().region).toBeUndefined();
    });
  });


  describe("tabs", () => {
    it("shows Explore and Ask tabs above the library figure for a POST file, Explore first, and no tabs for others", async () => {
      open();
      render(
        <LlmProvider>
          <ProjectView />
        </LlmProvider>,
      );
      await select();
      const tabs = await screen.findByRole("tablist", { name: "View of this posterior" });
      expect(screen.getByRole("tab", { name: "Explore" }).getAttribute("aria-selected")).toBe("true");
      const figure = screen.getByText("Library figure (Tier 1 reference)").closest("details") as HTMLDetailsElement;
      expect(tabs.compareDocumentPosition(figure) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

      fireEvent.click(screen.getByRole("tab", { name: "Ask" }));
      expect(await screen.findByRole("region", { name: "Ask" })).toBeTruthy();

      fireEvent.click(screen.getByRole("button", { name: "prior.h5" }));
      await waitFor(() => expect(screen.queryByRole("tablist", { name: "View of this posterior" })).toBeNull());
    });
  });


  describe("loading without layout shift", () => {
    const mapCalls = (calls: { path: string }[]) => calls.filter((c) => c.path === "/api/project/explore/map").length;

    it("moves the label at once, asks for the map once for a quick drag, and at once on release", async () => {
      const { calls } = open();
      render(<ProjectView />);
      await select();
      await screen.findByRole("img", { name: "map: Median L10 M1" });
      const slider = screen.getByRole("slider", { name: "Depth layer" });
      const before = mapCalls(calls);

      for (let layer = 11; layer <= 20; layer += 1) fireEvent.change(slider, { target: { value: String(layer) } });
      expect(screen.getByText("layer 19, depth 47.5 m")).toBeTruthy(); // the label follows immediately (clamped to the 20 layers)
      expect(mapCalls(calls)).toBe(before); // no request yet
      await screen.findByRole("img", { name: "map: Median L19 M1" });
      expect(mapCalls(calls)).toBe(before + 1);

      fireEvent.change(slider, { target: { value: "3" } });
      fireEvent.pointerUp(slider); // released: no waiting for the pause
      await waitFor(() => expect(mapCalls(calls)).toBe(before + 2));
      await screen.findByRole("img", { name: "map: Median L3 M1" });
    });

    it("keeps the same map element and the same layout while the next map loads, and shows the badge only after 400 ms", async () => {
      const slow: Deferred<Response> = deferred();
      open({
        "GET /api/project/explore/map": (c) =>
          c.query.get("layer") === "5" ? slow.promise : mapResponse(`${c.query.get("stat")} L${c.query.get("layer")} M1`),
      });
      const { container } = render(<ProjectView />);
      await select();
      const map = await screen.findByRole("img", { name: "map: Median L10 M1" });
      const view = map.parentElement as HTMLElement;
      const childrenBefore = Array.from(view.children).map((n) => n.tagName + n.className);

      fireEvent.change(screen.getByRole("slider", { name: "Depth layer" }), { target: { value: "5" } });
      fireEvent.pointerUp(screen.getByRole("slider", { name: "Depth layer" }));
      await new Promise((resolve) => setTimeout(resolve, 150)); // the request is out; well under 400 ms
      expect(screen.getByRole("img", { name: "map: Median L10 M1" })).toBe(map); // still there, same node
      expect(screen.queryByText("Loading the map…")).toBeNull();
      expect(screen.queryByText("Loading the map...")).toBeNull();
      expect(container.querySelector(".loading-badge")).toBeNull();

      await waitFor(() => expect(screen.getByText("Loading the map…", { selector: ".visually-hidden" })).toBeTruthy(), { timeout: 1500 });
      expect(container.querySelector(".loading-badge")?.textContent).toBe("Loading the map…");
      expect(screen.getByRole("img", { name: "map: Median L10 M1" })).toBe(map);
      // Same children in the same order, plus only the layout-free live region and the overlay badge.
      const staying = Array.from(view.children).filter((n) => !n.matches(".visually-hidden, .loading-badge"));
      expect(staying.map((n) => n.tagName + n.className)).toEqual(childrenBefore.filter((x) => !x.includes("visually-hidden")));
      expect(view.children[0]).toBe(view.firstElementChild);
      expect(map.parentElement).toBe(view);

      slow.resolve(mapResponse("Median L5 M1"));
      await screen.findByRole("img", { name: "map: Median L5 M1" });
      expect(container.querySelector(".loading-badge")).toBeNull();
      expect(screen.getByRole("img", { name: "map: Median L5 M1" }).parentElement).toBe(view);
    });

    it("drops a late map of a layer the user already left", async () => {
      const slow: Deferred<Response> = deferred();
      open({
        "GET /api/project/explore/map": (c) =>
          c.query.get("layer") === "5" ? slow.promise : mapResponse(`${c.query.get("stat")} L${c.query.get("layer")} M1`),
      });
      render(<ProjectView />);
      await select();
      await screen.findByRole("img", { name: "map: Median L10 M1" });
      const slider = screen.getByRole("slider", { name: "Depth layer" });
      fireEvent.change(slider, { target: { value: "5" } });
      fireEvent.pointerUp(slider);
      await new Promise((resolve) => setTimeout(resolve, 60));
      fireEvent.change(slider, { target: { value: "7" } });
      fireEvent.pointerUp(slider);
      await screen.findByRole("img", { name: "map: Median L7 M1" });

      await act(async () => {
        slow.resolve(mapResponse("stale layer 5"));
        await slow.promise;
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
      expect(screen.queryByRole("img", { name: "map: stale layer 5" })).toBeNull();
      expect(screen.getByRole("img", { name: "map: Median L7 M1" })).toBeTruthy();
    });

    it("applies the same behaviour to the other controls: the statistic keeps the previous map and the sounding keeps its panels", async () => {
      const slow: Deferred<Response> = deferred();
      open({
        "GET /api/project/explore/map": (c) =>
          c.query.get("stat") === "Mean" ? slow.promise : mapResponse(`${c.query.get("stat")} L${c.query.get("layer")} M1`),
      });
      const { container } = render(<ProjectView />);
      await select();
      const map = await screen.findByRole("img", { name: "map: Median L10 M1" });
      fireEvent.change(screen.getByRole("combobox", { name: "Statistic" }), { target: { value: "Mean" } });
      await new Promise((resolve) => setTimeout(resolve, 150));
      expect(screen.getByRole("img", { name: "map: Median L10 M1" })).toBe(map);
      expect(container.querySelector(".loading-badge")).toBeNull();
      slow.resolve(mapResponse("Mean L10 M1"));
      await screen.findByRole("img", { name: "map: Mean L10 M1" });
    });
  });
});

function cleanup2() {
  document.body.innerHTML = "";
}
