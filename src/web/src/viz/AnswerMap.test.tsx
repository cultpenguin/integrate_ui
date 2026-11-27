// The answer map of the Ask tab (docs/design/ask.md §4.3, §12 viz-dev): hot_r / viridis from the server, the shared
// percentile limits, the neutral outline that keeps P = 0 visible in both themes, the not-inverted rings, and a
// percentile switch that recolours one column without a rescale, a refit or a new position upload.
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AnswerMap } from "./AnswerMap";
import { percentileColourbarTitle } from "./answerScale";
import cmapFixture from "./fixtures/cmapGolden.json";
import colourFixture from "./fixtures/colours.json";
import { hexOf } from "./lut";
import { MapView, POINT_OUTLINE_ALPHA } from "./MapView";
import { notInvertedOf } from "./notInverted";
import { clear, getSelection, setRegion } from "./selection";
import { hexColour, makeMap, stubCanvas, stubSize, type CanvasStub } from "./testUtils";
import { parseCssColour } from "./tokens";
import type { View } from "./viewMath";
import type { PointOutline, PointsRenderer } from "./webglPoints";

const W = 400;
const H = 300;
const luts: Record<string, string[]> = cmapFixture.luts;
const PROBABILITY = "query_plot: cmap='hot_r', clim (0, 1)";
const PERCENTILE = "query_percentile_plot: cmap='viridis', clim [min, max] of all percentiles of the job";
// 8 file soundings, every 2nd on the map (points 0..3 = files 0, 2, 4, 6); files 2..5 were not inverted (NaN)
const XY = { x: [612_000, 612_100, 612_200, 612_300], y: [6_234_000, 6_234_050, 6_234_100, 6_234_050], line: [1, 1, 2, 2], stride: 2, nTotal: 8 };
const NI = notInvertedOf({ n_soundings: 8, n_not_inverted: 4, not_inverted: [[2, 6]], inverted_source: "provenance" }, "POST.h5");
const P_MAP = makeMap({ ...XY, value: [0, Number.NaN, Number.NaN, 1], clim: [0, 1], cmap: "hot_r", lut: luts.hot_r, colourSource: PROBABILITY, label: "P(clay > 10 m)" });
/** One column of a percentile job, as `GET /api/jobs/{id}/map?percentile=p` sends it (a fresh body each time). */
const column = (p: number, value: number[], clim: [number, number] = [0, 23.5]) =>
  makeMap({ ...XY, value, clim, cmap: "viridis", lut: luts.viridis, colourSource: PERCENTILE, label: `P${p} of M2 class 2 [m]` });
const SHARED: [number, number] = [0, 23.5];
const THICKNESS = { quantity: "thickness" as const, label: "M2 class 2: cumulative thickness in 0-30 m", unit: "m" };

interface Spy {
  setData: ReturnType<typeof vi.fn<(pos: Float32Array, rgba: Uint8Array) => void>>;
  colours: Uint8Array[];
  outlines: (PointOutline | null)[];
  views: View[];
}

function makeRenderer(): { factory: () => PointsRenderer; spy: Spy } {
  const spy: Spy = { setData: vi.fn<(pos: Float32Array, rgba: Uint8Array) => void>(), colours: [], outlines: [], views: [] };
  const factory = (): PointsRenderer => ({
    kind: "webgl2",
    setData: spy.setData,
    setColours: vi.fn((rgba: Uint8Array) => {
      spy.colours.push(Uint8Array.from(rgba));
    }),
    setOutline: vi.fn((o: PointOutline | null) => {
      spy.outlines.push(o);
    }),
    resize: vi.fn(),
    draw: vi.fn((v: View) => {
      spy.views.push({ ...v });
    }),
    lastStride: () => 1,
    destroy: vi.fn(),
  });
  return { factory, spy };
}

let restoreSize: () => void;
let stub: CanvasStub;
beforeEach(() => {
  restoreSize = stubSize(W, H);
  stub = stubCanvas(null);
  vi.stubGlobal("ResizeObserver", class { observe = vi.fn(); disconnect = vi.fn(); });
  vi.stubGlobal("requestAnimationFrame", (cb: () => void) => globalThis.setTimeout(cb, 0));
  vi.stubGlobal("cancelAnimationFrame", (id: number) => globalThis.clearTimeout(id));
  globalThis.document.documentElement.style.setProperty("--color-text-muted", colourFixture.muted.input);
  clear();
});
afterEach(() => {
  cleanup();
  restoreSize();
  stub.restore();
  clear();
  globalThis.document.documentElement.removeAttribute("style");
  globalThis.document.documentElement.removeAttribute("data-theme");
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
const flush = async (): Promise<void> => {
  await act(async () => {
    await new Promise((r) => globalThis.setTimeout(r, 5));
  });
};
const colourAt = (rgba: Uint8Array, p: number): number[] => Array.from(rgba.slice(4 * p, 4 * p + 4));

describe("the probability answer map", () => {
  it("draws hot_r from the server with a neutral outline under every point (P = 0 is white)", async () => {
    const r = makeRenderer();
    render(<AnswerMap map={P_MAP} createRenderer={r.factory} />);
    await flush();
    const rgba = r.spy.colours.at(-1) as Uint8Array;
    expect(hexOf(rgba, 0)).toBe(luts.hot_r?.[0]); // P = 0: white, the colour of a light background
    expect(hexOf(rgba, 3)).toBe(luts.hot_r?.[255]); // P = 1: near black, the colour of a dark one
    // the outline: --color-text-muted at reduced opacity
    expect(r.spy.outlines.at(-1)).toEqual([...colourFixture.muted.rgb, POINT_OUTLINE_ALPHA]);
    expect(POINT_OUTLINE_ALPHA).toBeGreaterThan(0);
    expect(POINT_OUTLINE_ALPHA).toBeLessThan(255);
  });

  it("follows the theme: the outline is the dark theme's token after a switch", async () => {
    const r = makeRenderer();
    render(<AnswerMap map={P_MAP} createRenderer={r.factory} />);
    await flush();
    const dark = hexColour(0x94a3b8);
    await act(async () => {
      globalThis.document.documentElement.style.setProperty("--color-text-muted", dark);
      globalThis.document.documentElement.setAttribute("data-theme", "dark");
      await new Promise((res) => globalThis.setTimeout(res, 5));
    });
    await flush();
    expect(r.spy.outlines.at(-1)).toEqual([...(parseCssColour(dark) as number[]), POINT_OUTLINE_ALPHA]);
  });

  it("keeps the hollow rings of the soundings not inverted (no disk, no outline) and lists them under the scale", async () => {
    const r = makeRenderer();
    render(<AnswerMap map={P_MAP} createRenderer={r.factory} notInverted={NI} />);
    await flush();
    const rgba = r.spy.colours.at(-1) as Uint8Array;
    // alpha 0: the renderer draws neither the point nor its outline there
    expect([0, 1, 2, 3].map((p) => colourAt(rgba, p)[3])).toEqual([255, 0, 0, 255]);
    expect((stub.ctx2d.arc as ReturnType<typeof vi.fn>).mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText("Not inverted in this run (4)")).toBeTruthy();
  });

  it("titles the colour bar Probability, captions the colours and names the map", async () => {
    const r = makeRenderer();
    const { container } = render(<AnswerMap map={P_MAP} createRenderer={r.factory} headline="Mean probability 0.42 · 4 soundings" />);
    await flush();
    expect(container.querySelector(".viz-colourbar__label")?.textContent).toBe("Probability");
    expect(screen.getByTestId("answer-map-caption").textContent).toBe("Colours: hot_r, 0 to 1, as integrate.query_plot.");
    expect(screen.getByRole("application").getAttribute("aria-label")).toBe(
      "Map of the probability per sounding. Mean probability 0.42 · 4 soundings. Colours: hot_r, 0 to 1.",
    );
  });

  it("takes a caption and a title from the page, or no caption", async () => {
    const r = makeRenderer();
    const { container, rerender } = render(<AnswerMap map={P_MAP} createRenderer={r.factory} label="P(clay)" caption="Own words." />);
    await flush();
    expect(container.querySelector(".viz-colourbar__label")?.textContent).toBe("P(clay)");
    expect(screen.getByTestId("answer-map-caption").textContent).toBe("Own words.");
    rerender(<AnswerMap map={P_MAP} createRenderer={r.factory} caption={null} />);
    expect(screen.queryByTestId("answer-map-caption")).toBeNull();
  });

  it("passes the map props through (the page's tool lines)", async () => {
    const r = makeRenderer();
    render(<AnswerMap map={P_MAP} createRenderer={r.factory} toolPurpose={{ pan: "Pan line of the answer map." }} />);
    await flush();
    expect(screen.getByTestId("map-tool-purpose").textContent).toBe("Pan line of the answer map.");
  });
});

describe("the percentile answer map", () => {
  it("colours a column with the job's shared limits, even when a response says otherwise", async () => {
    const r = makeRenderer();
    const p95 = column(95, [23.5, Number.NaN, Number.NaN, 11.75], [11.75, 23.5]); // a response with its own limits
    render(<AnswerMap map={p95} clim={SHARED} label={percentileColourbarTitle(95, THICKNESS)} percentiles={[5, 50, 95]} unit="m" createRenderer={r.factory} />);
    await flush();
    const rgba = r.spy.colours.at(-1) as Uint8Array;
    expect(hexOf(rgba, 0)).toBe(luts.viridis?.[255]);
    // 11.75 is the middle of 0..23.5 (index 128), not the bottom of 11.75..23.5
    expect(hexOf(rgba, 3)).toBe(luts.viridis?.[128]);
    expect(screen.getByRole("img").getAttribute("aria-label")).toBe("Colour scale for P95 thickness (m): 0 to 23.5, linear");
    expect(screen.getByTestId("answer-map-caption").textContent).toBe(
      "Colours: viridis, 0 to 23.5 m, shared by P5, P50 and P95, as integrate.query_percentile_plot.",
    );
  });

  it("switches P50 -> P95 by recolouring one column: same scale, same view, no new upload, the region stays", async () => {
    const r = makeRenderer();
    const p50 = column(50, [0, Number.NaN, Number.NaN, 11.75]);
    const title = (p: number) => percentileColourbarTitle(p, THICKNESS);
    const { rerender } = render(<AnswerMap map={p50} clim={SHARED} label={title(50)} createRenderer={r.factory} notInverted={NI} />);
    await flush();
    expect(r.spy.setData).toHaveBeenCalledTimes(2); // the renderer's first upload and the data effect: once per map geometry
    // the user pans, and draws a region
    fireEvent.keyDown(screen.getByRole("application"), { key: "ArrowLeft" });
    await flush();
    const panned = r.spy.views.at(-1) as View;
    act(() => setRegion(Uint8Array.from([1, 0, 0, 1]), 2, "lasso"));
    await flush();
    const before = r.spy.colours.at(-1) as Uint8Array;

    // the P95 column: a fresh response body for the same soundings
    rerender(<AnswerMap map={column(95, [11.75, Number.NaN, Number.NaN, 23.5])} clim={SHARED} label={title(95)} createRenderer={r.factory} notInverted={NI} />);
    await flush();
    expect(r.spy.setData).toHaveBeenCalledTimes(2); // positions not uploaded again
    expect(r.spy.views.at(-1)).toEqual(panned); // no refit
    expect(getSelection().region?.count).toBe(2); // the region is kept
    const after = r.spy.colours.at(-1) as Uint8Array;
    // the same value has the same colour in both columns (one scale): P50's 11.75 is P95's point 0
    expect(hexOf(after, 0)).toBe(hexOf(before, 3));
    expect(hexOf(after, 3)).toBe(luts.viridis?.[255]);
    expect(hexOf(before, 0)).toBe(luts.viridis?.[0]);
    // the not-inverted soundings stay rings
    expect([1, 2].map((p) => colourAt(after, p)[3])).toEqual([0, 0]);
    expect(screen.getByRole("img").getAttribute("aria-label")).toBe("Colour scale for P95 thickness (m): 0 to 23.5, linear");
  });

  it("refits for a map of other soundings (another job)", async () => {
    const r = makeRenderer();
    const { rerender } = render(<AnswerMap map={column(50, [0, 1, 2, 3])} clim={SHARED} createRenderer={r.factory} />);
    await flush();
    const other = makeMap({ x: [0, 10], y: [0, 10], line: [1, 1], value: [1, 2], clim: SHARED, cmap: "viridis", lut: luts.viridis, colourSource: PERCENTILE });
    rerender(<AnswerMap map={other} clim={SHARED} createRenderer={r.factory} />);
    await flush();
    expect(r.spy.setData).toHaveBeenCalledTimes(3);
  });
});

describe("MapView without pointOutline", () => {
  it("sets no outline (Explore and the other maps are unchanged)", async () => {
    const r = makeRenderer();
    render(<MapView map={P_MAP} createRenderer={r.factory} />);
    await flush();
    expect(r.spy.outlines.every((o) => o === null)).toBe(true);
    expect(screen.getByRole("application").getAttribute("aria-label")).toBe("Map of soundings");
  });
});
