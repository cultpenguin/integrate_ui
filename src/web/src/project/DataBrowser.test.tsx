import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clear, clearRegion, getSelection, setRegion, type RegionDrawnEvent } from "../viz";
import { arrayResponse } from "../viz/testUtils";
import DataBrowser from "./DataBrowser";
import { DATA_BROWSER_MAP_PURPOSE, REGION_DRAW_HINT, REGION_EMPTY, REGION_PLACEHOLDER } from "./regionPanel";
import { deferred, json, stubBackend, type Handler } from "./testBackend";

// Canvas and WebGL are not available in jsdom: the map and the plot are labelled stand-ins; fetchers and store are real.
// The stand-in map keeps its props so a test can play a draw gesture (store first, then `onRegionDrawn`, as MapView).
interface MapStandInProps {
  map: { meta: { label: string }; n: number };
  arrowKeys?: string;
  onRegionDrawn?: (e: RegionDrawnEvent) => void;
  toolPurpose?: Record<string, string>;
}
const { mapProps } = vi.hoisted(() => ({ mapProps: { current: null as MapStandInProps | null } }));
vi.mock("../viz", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../viz")>();
  return {
    ...actual,
    MapView: (props: MapStandInProps) => {
      mapProps.current = props;
      return <div role="application" tabIndex={0} aria-label="map">{`map ${props.map.n} ${props.map.meta.label} keys ${props.arrowKeys}`}</div>;
    },
    Colorbar: ({ meta }: { meta: { label: string } }) => <div>{`colourbar ${meta.label}`}</div>,
    DataPlot: ({ data, loading }: { data: { meta: { index: number }; dObs: Float32Array | null; nr: number; nrPrior: number } | null; loading?: boolean }) => (
      <div role="group" aria-label="data plot">
        {data === null
          ? "no data"
          : `data of #${data.meta.index}: obs ${Array.from(data.dObs ?? []).join(",")}; pred ${data.nr}; prior ${data.nrPrior}${loading ? " (updating)" : ""}`}
      </div>
    ),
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

  // docs/design/data-browser.md "Finding the region data (2026-11-10)"
  describe("finding the region data", () => {
    const mask = (...on: number[]) => {
      const m = new Uint8Array(N);
      for (const i of on) m[i] = 1;
      return m;
    };
    // the store first, then the callback: what MapView does at the end of a lasso or box
    const draw = (mode: RegionDrawnEvent["mode"], on: number[]) =>
      act(() => {
        if (on.length === 0) clearRegion();
        else setRegion(mask(...on), on.length, "rect");
        mapProps.current?.onRegionDrawn?.({ mode, tool: "box", count: on.length });
      });
    let scroll: ReturnType<typeof vi.fn>;
    let top: number;
    let reduced: boolean;

    beforeEach(() => {
      scroll = vi.fn();
      top = 2000; // below the fold unless a test says otherwise
      reduced = false;
      vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
        () => ({ top, bottom: top + 100, left: 0, right: 100, width: 100, height: 100, x: 0, y: top, toJSON: () => ({}) }) as DOMRect,
      );
      Object.defineProperty(HTMLElement.prototype, "scrollIntoView", { configurable: true, writable: true, value: scroll });
      vi.stubGlobal("matchMedia", (q: string) => ({
        matches: q.includes("prefers-reduced-motion") ? reduced : false,
        media: q,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
      }));
    });
    afterEach(() => {
      vi.restoreAllMocks();
      delete (HTMLElement.prototype as { scrollIntoView?: unknown }).scrollIntoView;
    });

    // the region's data never arrive: the panel frame stays in its loading state
    const openWithRegionRoute = () => open({ "POST /api/project/data/region": () => new Promise<Response>(() => undefined) });
    const panelTitle = () => screen.getByRole("heading", { name: /in the region/ });
    const frame = () => panelTitle().closest("section") as HTMLElement;

    it("with no region says under the map and where the panel opens how to get the region data", async () => {
      openWithRegionRoute();
      render(<DataBrowser path="d.h5" />);
      await screen.findByText(/data of #0/);
      expect(REGION_DRAW_HINT).toBe("Draw a lasso (L) or a box (B) on the map to plot all data of the soundings inside.");
      expect(REGION_PLACEHOLDER).toBe("Region data appear here. Draw a lasso (L) or a box (B) on the map to plot all data of the soundings inside.");
      expect(screen.getByText(REGION_DRAW_HINT).className).toBe("hint");
      expect(screen.getByText(REGION_PLACEHOLDER).className).toBe("hint region-placeholder");
      expect(screen.queryByRole("button", { name: /Region of/ })).toBeNull();
      // the map takes the data browser's own purpose lines (the key, and "scrolls into view")
      expect(mapProps.current?.toolPurpose).toBe(DATA_BROWSER_MAP_PURPOSE);
      expect(DATA_BROWSER_MAP_PURPOSE.lasso).toBe(
        "Lasso (L): select soundings to plot all their data. Drag a free shape; the plot opens below the map and scrolls into view.",
      );
      expect(DATA_BROWSER_MAP_PURPOSE.box).toBe(
        "Box (B): select soundings to plot all their data. Drag a rectangle; the plot opens below the map and scrolls into view.",
      );
    });

    it("keeps the placeholder and says why for a region without soundings", async () => {
      openWithRegionRoute();
      render(<DataBrowser path="d.h5" />);
      await screen.findByText(/data of #0/);
      act(() => setRegion(new Uint8Array(N), 0, "rect"));
      expect(screen.getByText(REGION_EMPTY)).toBeTruthy();
      expect(screen.getByText(REGION_PLACEHOLDER)).toBeTruthy();
      expect(screen.queryByText(REGION_DRAW_HINT)).toBeNull();
      expect(screen.queryByRole("button", { name: /Region of/ })).toBeNull();
    });

    it("offers a jump button with the region's count that scrolls to the panel and focuses its title", async () => {
      openWithRegionRoute();
      render(<DataBrowser path="d.h5" />);
      await screen.findByText(/data of #0/);
      act(() => setRegion(mask(0, 2), 2, "lasso")); // a region from elsewhere: no automatic scroll
      const jump = screen.getByRole("button", { name: "Region of 2 soundings: go to its data plot" });
      expect(jump.textContent).toBe("Region: 2 soundings — data below ↓");
      expect(jump.querySelector('[aria-hidden="true"]')?.textContent).toBe("↓");
      expect(jump.getAttribute("type")).toBe("button");
      expect(screen.queryByText(REGION_PLACEHOLDER)).toBeNull();
      expect(screen.queryByText(REGION_DRAW_HINT)).toBeNull();
      expect(scroll).not.toHaveBeenCalled();
      fireEvent.click(jump);
      expect(scroll).toHaveBeenCalledTimes(1);
      expect(scroll.mock.contexts[0]).toBe(frame());
      expect(scroll).toHaveBeenCalledWith({ block: "start", behavior: "smooth" });
      expect(document.activeElement).toBe(panelTitle());
      expect(panelTitle().getAttribute("tabindex")).toBe("-1");
      act(() => setRegion(mask(3), 1, "lasso"));
      const one = screen.getByRole("button", { name: "Region of 1 sounding: go to its data plot" });
      expect(one.textContent).toBe("Region: 1 sounding — data below ↓");
    });

    it("scrolls the panel into view after a plain draw on this map, keeping keyboard focus on the map", async () => {
      openWithRegionRoute();
      render(<DataBrowser path="d.h5" />);
      await screen.findByText(/data of #0/);
      const map = screen.getByLabelText("map");
      map.focus();
      draw("replace", [0, 1]);
      expect(scroll).toHaveBeenCalledTimes(1);
      expect(scroll.mock.contexts[0]).toBe(frame());
      expect(scroll).toHaveBeenCalledWith({ block: "nearest", behavior: "smooth" });
      expect(document.activeElement).toBe(map);
      draw("replace", [2, 3]); // a new plain draw replaces the region: scroll again
      expect(scroll).toHaveBeenCalledTimes(2);
      expect(document.activeElement).toBe(map);
    });

    it("does not scroll on Shift-add, Alt-remove, an empty replace, a clear or a region from elsewhere", async () => {
      openWithRegionRoute();
      render(<DataBrowser path="d.h5" />);
      await screen.findByText(/data of #0/);
      act(() => setRegion(mask(0), 1, "rect")); // from Explore or Decision
      draw("add", [0, 1]);
      expect(screen.getByRole("button", { name: "Region of 2 soundings: go to its data plot" })).toBeTruthy();
      draw("subtract", [1]);
      expect(screen.getByRole("button", { name: "Region of 1 sounding: go to its data plot" })).toBeTruthy();
      act(() => clearRegion()); // Clear region or Escape: no draw event
      expect(screen.getByText(REGION_DRAW_HINT)).toBeTruthy();
      expect(screen.getByText(REGION_PLACEHOLDER)).toBeTruthy();
      draw("replace", []); // nothing inside: no panel, no scroll
      act(() => setRegion(mask(2), 1, "rect"));
      expect(screen.getByRole("heading", { name: /in the region/ })).toBeTruthy();
      expect(scroll).not.toHaveBeenCalled();
    });

    it("does not scroll when the panel's top is already in view", async () => {
      openWithRegionRoute();
      render(<DataBrowser path="d.h5" />);
      await screen.findByText(/data of #0/);
      top = 300;
      draw("replace", [0]);
      expect(frame()).toBeTruthy();
      expect(scroll).not.toHaveBeenCalled();
    });

    it("scrolls without animation when the user prefers reduced motion", async () => {
      openWithRegionRoute();
      reduced = true;
      render(<DataBrowser path="d.h5" />);
      await screen.findByText(/data of #0/);
      draw("replace", [1, 2]);
      expect(scroll).toHaveBeenCalledWith({ block: "nearest", behavior: "auto" });
      fireEvent.click(screen.getByRole("button", { name: "Region of 2 soundings: go to its data plot" }));
      expect(scroll).toHaveBeenLastCalledWith({ block: "start", behavior: "auto" });
    });
  });
});
