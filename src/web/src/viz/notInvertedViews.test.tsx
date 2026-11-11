// "Not inverted in this run" in the views (docs/design/inversion-rejection.md §8): the map's rings, hover and summary,
// the section's hatch, summary, legend and readout, the sounding view's notice, the one data plot's caption, the Explore
// region's sentences, the colour bar's legend entry and the file-level line.
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Colorbar } from "./Colorbar";
import { composeSounding } from "./dataArrays";
import { dataCaption } from "./DataPlot";
import { MapView, prepareMap } from "./MapView";
import { notInvertedOf, notInvertedTooltip } from "./notInverted";
import { NotInvertedStatus } from "./NotInvertedNote";
import { RegionPanel } from "./RegionPanel";
import { notInvertedRows, SectionView } from "./SectionView";
import { clear, getSelection, setFocus, setRegion } from "./selection";
import { soundingSummary, SoundingView } from "./SoundingView";
import { arrayResponse, exploreRegionParts, EXPLORE_CONTINUOUS, makeMap, makeSection, makeSounding, stubCanvas, stubSize, type CanvasStub } from "./testUtils";
import { fitView, toScreen, type View } from "./viewMath";
import type { PointsRenderer } from "./webglPoints";

const W = 400;
const H = 300;

// 8 file soundings, the map shows every 2nd (points 0..3 = files 0, 2, 4, 6); files 2..5 were not inverted
const MAP = makeMap({
  x: [612_000, 612_100, 612_200, 612_300],
  y: [6_234_000, 6_234_050, 6_234_100, 6_234_050],
  value: [10, Number.NaN, Number.NaN, 40],
  line: [1, 1, 2, 2],
  clim: [10, 50],
  stride: 2,
  nTotal: 8,
});
const NI = notInvertedOf({ n_soundings: 8, n_not_inverted: 4, not_inverted: [[2, 6]], inverted_source: "provenance" }, "POST_sub4.h5");

function makeRenderer(): { factory: () => PointsRenderer; colours: Uint8Array[] } {
  const colours: Uint8Array[] = [];
  const factory = (): PointsRenderer => ({
    kind: "webgl2",
    setData: vi.fn(),
    setColours: vi.fn((rgba: Uint8Array) => {
      colours.push(Uint8Array.from(rgba));
    }),
    resize: vi.fn(),
    draw: vi.fn((_v: View) => undefined),
    lastStride: () => 1,
    destroy: vi.fn(),
  });
  return { factory, colours };
}

let restoreSize: () => void;
let stub: CanvasStub;
beforeEach(() => {
  restoreSize = stubSize(W, H);
  stub = stubCanvas(null);
  vi.stubGlobal("ResizeObserver", class { observe = vi.fn(); disconnect = vi.fn(); });
  vi.stubGlobal("requestAnimationFrame", (cb: () => void) => globalThis.setTimeout(cb, 0));
  vi.stubGlobal("cancelAnimationFrame", (id: number) => globalThis.clearTimeout(id));
  clear();
});
afterEach(() => {
  cleanup();
  restoreSize();
  stub.restore();
  clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
const flush = async (ms = 5): Promise<void> => {
  await act(async () => {
    await new Promise((r) => globalThis.setTimeout(r, ms));
  });
};
const ctxFn = (name: string): ReturnType<typeof vi.fn> => stub.ctx2d[name] as ReturnType<typeof vi.fn>;

function screenOf(index: number): [number, number] {
  const p = prepareMap(MAP);
  const v = fitView(p.bounds as NonNullable<typeof p.bounds>, W, H);
  return toScreen(v, p.wx[index] as number, p.wy[index] as number, W, H);
}

describe("map", () => {
  it("hides the not-inverted points (alpha 0) and draws their rings beneath, at the map stride", async () => {
    const r = makeRenderer();
    const { container } = render(<MapView map={MAP} createRenderer={r.factory} notInverted={NI} />);
    await flush();
    const alpha = Array.from({ length: 4 }, (_, i) => (r.colours.at(-1) as Uint8Array)[4 * i + 3]);
    expect(alpha).toEqual([255, 0, 0, 255]); // points 1 and 2 are files 2 and 4
    // the underlay canvas comes before the renderer's: the rings are beneath the inverted points
    const canvases = Array.from(container.querySelectorAll(".viz-stage canvas"));
    expect(canvases[0]?.getAttribute("data-testid")).toBe("map-underlay");
    // nothing else on the overlay draws arcs here (no focus, line or profile): every arc is a ring
    const arcs = ctxFn("arc").mock.calls;
    expect(arcs.length).toBeGreaterThanOrEqual(2);
    const [x1, y1] = screenOf(1);
    expect(arcs.some((c) => Math.abs((c[0] as number) - x1) < 1e-6 && Math.abs((c[1] as number) - y1) < 1e-6)).toBe(true);
    expect(container.textContent).toContain("2 points are soundings not inverted in this run, drawn as hollow rings.");
  });

  it("draws nothing special without the info, or with another file's", async () => {
    const r = makeRenderer();
    render(<MapView map={MAP} createRenderer={r.factory} notInverted={notInvertedOf({ n_soundings: 9, n_not_inverted: 1, not_inverted: [[2, 3]], inverted_source: "T" }, "X.h5")} />);
    await flush();
    expect(Array.from({ length: 4 }, (_, i) => (r.colours.at(-1) as Uint8Array)[4 * i + 3])).toEqual([255, 255, 255, 255]);
    expect(ctxFn("arc")).not.toHaveBeenCalled();
    expect(screen.queryByText(/not inverted/)).toBeNull();
  });

  it("explains a hovered not-inverted sounding, keeps it selectable, and says it in the summary", async () => {
    const r = makeRenderer();
    const { container } = render(<MapView map={MAP} createRenderer={r.factory} notInverted={NI} />);
    await flush();
    const stage = container.querySelector(".viz-stage") as HTMLElement;
    const [x, y] = screenOf(2);
    fireEvent.pointerMove(stage, { clientX: x + 2, clientY: y, pointerId: 1, pointerType: "mouse" });
    expect(screen.getByRole("tooltip").textContent).toBe(notInvertedTooltip(4, "POST_sub4.h5"));
    const [x0, y0] = screenOf(0);
    fireEvent.pointerMove(stage, { clientX: x0, clientY: y0, pointerId: 1, pointerType: "mouse" });
    expect(screen.queryByRole("tooltip")).toBeNull(); // an inverted sounding has no such tooltip
    fireEvent.pointerMove(stage, { clientX: x, clientY: y, pointerId: 1, pointerType: "mouse" });
    fireEvent.pointerLeave(stage);
    expect(screen.queryByRole("tooltip")).toBeNull();
    // a click focuses it as any other sounding (the mask is file data, not selection)
    fireEvent.pointerDown(stage, { clientX: x, clientY: y, pointerId: 1, button: 0 });
    fireEvent.pointerUp(stage, { clientX: x, clientY: y, pointerId: 1, button: 0 });
    expect(getSelection()).toEqual({ line: 2, focus: 4 });
    await flush();
    expect(container.textContent).toContain("focus sounding #4 on line 2, not inverted in this run.");
  });
});

describe("Decision probability map", () => {
  // the job map of a probability query: P per point (every 2nd sounding), NaN where the run did not invert the sounding
  const P_MAP = makeMap({
    x: [612_000, 612_100, 612_200, 612_300],
    y: [6_234_000, 6_234_050, 6_234_100, 6_234_050],
    value: [0.9, Number.NaN, Number.NaN, 0],
    line: [1, 1, 2, 2],
    clim: [0, 1],
    stride: 2,
    nTotal: 8,
    label: "P(resistivity > 100)",
  });

  it("draws not-inverted soundings as hollow rings, never as P = 0", async () => {
    const r = makeRenderer();
    render(<MapView map={P_MAP} createRenderer={r.factory} notInverted={NI} />);
    await flush();
    const rgba = r.colours.at(-1) as Uint8Array;
    const colour = (p: number): number[] => Array.from(rgba.slice(4 * p, 4 * p + 4));
    expect([1, 2].map((p) => colour(p)[3])).toEqual([0, 0]); // no disk at all
    expect(colour(1).slice(0, 3)).not.toEqual(colour(3).slice(0, 3)); // and not the colour of P = 0 (point 3)
    expect(colour(3)[3]).toBe(255);
    expect(ctxFn("arc").mock.calls.length).toBeGreaterThanOrEqual(2);
  });
});

describe("section", () => {
  const SECTION = makeSection({
    distance: [0, 10, 20, 30],
    elevation: [20, 20, 20, 20],
    soundingIndex: [1, 2, 3, 6],
    values: [
      [1, 2],
      [Number.NaN, Number.NaN],
      [Number.NaN, Number.NaN],
      [50, 60],
    ],
    z: [0, 5],
    clim: [1, 100],
    line: 7,
  });

  it("finds the rows by file index", () => {
    expect(notInvertedRows(SECTION, NI)).toEqual({ rows: Uint8Array.from([0, 1, 1, 0]), count: 2 });
    expect(notInvertedRows(SECTION, null).count).toBe(0);
  });

  it("hatches the columns, adds the summary sentence and the legend, and explains the readout", () => {
    render(<SectionView section={SECTION} notInverted={NI} />);
    expect(screen.getByText(/2 of 4 soundings not inverted in this run\./)).toBeTruthy();
    expect(screen.getByText("Not inverted in this run (2)")).toBeTruthy();
    expect(document.querySelector(".viz-swatch--not-inverted-hatch")).not.toBeNull();
    const image = stub.ctx2d.images.at(-1);
    expect(image).toBeDefined();
    // hatched cells are drawn opaque even though their values are NaN (the jsdom tokens are empty: fallbacks)
    act(() => setFocus(3, 7));
    expect(screen.getByText(new RegExp(`Sounding #3, 20 m along line 7, elevation 20 m\\. ${notInvertedTooltip(3, "POST_sub4.h5").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`))).toBeTruthy();
  });

  it("says nothing without the info", () => {
    render(<SectionView section={SECTION} />);
    expect(screen.queryByText(/not inverted/i)).toBeNull();
  });
});

describe("sounding view (Explore)", () => {
  const skipped = makeSounding({ dObs: [1, 10, 100], dStd: [0.1, 1, 10], dPrior: [[2, 20, 200]], meta: { inverted: false, T: null, EV: null, CHI2: null, N_UNIQUE: null } });

  it("parses `inverted: false` and nothing else", () => {
    expect(skipped.meta.notInverted).toBe(true);
    expect(makeSounding({ dObs: [1, 2] }).meta.notInverted).toBeUndefined();
  });

  it("draws no posterior panel and shows the notice; the caption says what is left", () => {
    render(<SoundingView data={skipped} log postName="POST_sub4.h5" />);
    const notice = screen.getByTestId("sounding-not-inverted");
    expect(notice.querySelector("[role=status]")?.textContent).toBe(notInvertedTooltip(12, "POST_sub4.h5"));
    expect(screen.queryByRole("img", { name: /Model panel/ })).toBeNull();
    expect(screen.getByRole("img", { name: /Data panel: observed data \(not inverted in this run: no predicted data\)/ })).toBeTruthy();
    const caption = soundingSummary(skipped, true, true, "POST_sub4.h5");
    expect(caption).toBe(
      "Sounding #12 on line 7: not inverted in this run; data panel only. Data panel: observed data with a band of +-2 standard deviations. " +
        "1 prior data curves (a random sample of the prior) are drawn behind the data. " +
        notInvertedTooltip(12, "POST_sub4.h5"),
    );
    expect(soundingSummary(skipped)).toContain("chosen for this posterior file");
  });
});

describe("the Data tab's one data plot", () => {
  const post = makeSounding({ dObs: [1, 10, 100], meta: { inverted: false, index: 12, T: null, EV: null, CHI2: null } });
  const composed = composeSounding({ index: 12, nData: 3, label: "D1", obs: new Float32Array([1, 10, 100]), std: null, noiseSource: "none", posterior: post, prior: null, line: 7, priorFound: true });

  it("carries the flag of the focus's own answer only", () => {
    expect(composed.meta.notInverted).toBe(true);
    const other = composeSounding({ index: 13, nData: 3, label: "D1", obs: null, std: null, noiseSource: "none", posterior: post, prior: null, line: 7, priorFound: true, allowStale: true });
    expect(other.meta.notInverted).toBeUndefined();
  });

  it("replaces the posterior sentence and leaves out T, EV, CHI2", () => {
    const text = dataCaption(composed, true, undefined, "post", 1);
    expect(text).toContain("No posterior data: sounding 12 was not inverted in this run.");
    expect(text).not.toMatch(/T n\/a|accepted realizations of the posterior/);
  });
});

describe("Explore region", () => {
  const RMAP = makeMap({ x: [0, 100, 200, 300], y: [0, 0, 0, 0], value: [1, Number.NaN, Number.NaN, 4], line: [1, 1, 1, 1], clim: [1, 4], stride: 2, nTotal: 8 });

  it("adds the count of the region's not-inverted soundings to the summary", () => {
    render(<RegionPanel map={RMAP} notInverted={NI} />);
    act(() => setRegion(Uint8Array.from([1, 1, 0, 0]), 2, "lasso"));
    expect(screen.getByText(/1 of the region's soundings were not inverted in this run and are left out\./)).toBeTruthy();
  });

  it("asks nothing for a region of only not-inverted soundings and says so", async () => {
    const fetch = vi.fn(() => Promise.resolve(arrayResponse(exploreRegionParts(EXPLORE_CONTINUOUS).meta, exploreRegionParts(EXPLORE_CONTINUOUS).body)));
    vi.stubGlobal("fetch", fetch);
    render(<RegionPanel map={RMAP} path="POST_sub4.h5" model={1} posteriorDelayMs={0} notInverted={NI} />);
    act(() => setRegion(Uint8Array.from([0, 1, 1, 0]), 2, "lasso"));
    await flush(10);
    expect(fetch).not.toHaveBeenCalled();
    expect(screen.getByTestId("region-post-none-inverted").textContent).toBe("No sounding of this region was inverted in this run.");
    expect(screen.getByText(/2 of the region's soundings were not inverted in this run and are left out\./)).toBeTruthy();
    // a region with an inverted sounding is asked as before
    act(() => setRegion(Uint8Array.from([1, 1, 0, 0]), 2, "lasso"));
    await flush(10);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});

describe("colour bar legend and file-level line", () => {
  it("adds `Not inverted in this run (k)` with a ring under the scale", () => {
    render(<Colorbar meta={MAP.meta} notInverted={{ count: 4, swatch: "ring" }} />);
    expect(screen.getByText("Not inverted in this run (4)")).toBeTruthy();
    expect(document.querySelector(".viz-swatch--not-inverted-ring")).not.toBeNull();
    cleanup();
    render(<Colorbar meta={MAP.meta} notInverted={{ count: 0, swatch: "ring" }} />);
    expect(screen.queryByText(/Not inverted/)).toBeNull();
  });

  it("renders the file-level line as a status, with the /T fallback words", () => {
    render(<NotInvertedStatus notInverted={notInvertedOf({ n_soundings: 8, n_not_inverted: 4, not_inverted: [[2, 6]], inverted_source: "T" }, "P.h5")} />);
    const line = screen.getByRole("status");
    expect(line.className).toBe("viz-hint");
    expect(line.textContent).toBe(
      "This run inverted 4 of 8 soundings; the other 4 are shown as not inverted. Decided from non-finite T values (no integrate-ui record of the run's soundings).",
    );
    cleanup();
    render(<NotInvertedStatus notInverted={notInvertedOf({ n_soundings: 8, n_not_inverted: 1, not_inverted: [[2, 3]], inverted_source: "provenance" }, "P.h5")} />);
    expect(screen.getByRole("status").textContent).toBe("This run inverted 7 of 8 soundings; the other 1 is shown as not inverted.");
    cleanup();
    const { container } = render(<NotInvertedStatus notInverted={null} />);
    expect(container.textContent).toBe("");
  });
});

describe("counts in the summaries use thousands separators (§8)", () => {
  it("map: file soundings, region points and rings", async () => {
    // 4 points of a 155,820-sounding file (every 38,955th); files 38,955 and 77,910 lie in a run of 150,534 not inverted
    const big = makeMap({ x: [0, 100, 200, 300], y: [0, 0, 0, 0], value: [1, Number.NaN, Number.NaN, 4], line: [1, 1, 1, 1], clim: [1, 4], stride: 38_955, nTotal: 155_820 });
    const ni = notInvertedOf({ n_soundings: 155_820, n_not_inverted: 150_534, not_inverted: [[1_000, 151_534]], inverted_source: "provenance" }, "P.h5");
    const { container } = render(<MapView map={big} createRenderer={makeRenderer().factory} notInverted={ni} />);
    await flush();
    expect(container.textContent).toContain("Map of 155,820 soundings coloured by");
    expect(container.textContent).toContain("(every 38955th sounding is shown)");
    expect(container.textContent).toContain(" 3 points are soundings not inverted in this run, drawn as hollow rings.");
  });

  it("section: soundings, region marks and not-inverted columns", () => {
    const n = 1_200;
    const section = makeSection({
      distance: Array.from({ length: n }, (_, i) => 10 * i),
      soundingIndex: Array.from({ length: n }, (_, i) => i),
      values: Array.from({ length: n }, () => [1]),
      z: [0],
      clim: [1, 100],
      line: 7,
    });
    const ni = notInvertedOf({ n_soundings: 2_000, n_not_inverted: 1_100, not_inverted: [[100, 1_200]], inverted_source: "provenance" }, "P.h5");
    render(<SectionView section={section} notInverted={ni} />);
    expect(screen.getByText(/Section of line 7: 1,200 soundings/)).toBeTruthy();
    expect(screen.getByText(/1,100 of 1,200 soundings not inverted in this run\./)).toBeTruthy();
    act(() => setFocus(1_150, 7));
    expect(screen.getByText(/position 1,151 of 1,200/)).toBeTruthy();
  });
});
