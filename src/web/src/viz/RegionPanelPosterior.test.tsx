// The Region block's posterior with depth (docs/design/explore-region.md §1–§7): the empty state and its draw buttons,
// loading, the missing-statistics 409, the fallback caption and disabled option, the compare toggle, a discrete model,
// and the plot's hover, click (focus through the one selection), keyboard and stale behaviour.
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NO_POSTERIOR_STATS_DETAIL } from "./exploreRegion";
import { createMapToolControl } from "./mapTool";
import { RegionPanel } from "./RegionPanel";
import { RegionPosteriorPlot } from "./RegionPosteriorPlot";
import { DEFAULT_POSTERIOR_LAYERS, posteriorLayout } from "./regionPosteriorLayout";
import { clear, getSelection, setFocus, setRegion } from "./selection";
import { EXPLORE_CONTINUOUS, EXPLORE_DISCRETE, arrayResponse, exploreRegionParts, makeExploreRegion, makeMap, stubCanvas, stubSize, type CanvasStub, type ExploreRegionSpec } from "./testUtils";

const MAP = makeMap({
  x: [1000, 1100, 1200, 1300, 1400, 1500],
  y: [2000, 2100, 2200, 2300, 2400, 2500],
  value: [1, 2, 3, 4, Number.NaN, 6],
  line: [10, 10, 20, 20, 20, Number.NaN],
  clim: [1, 6],
  label: "M1 Median, layer 3",
  stride: 3,
  nTotal: 18,
});

const W = 600;
const H = 360;
let restoreSize: () => void;
let stub: CanvasStub;
beforeEach(() => {
  restoreSize = stubSize(W, H);
  stub = stubCanvas(null);
  vi.stubGlobal("ResizeObserver", class { observe = vi.fn(); disconnect = vi.fn(); });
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

const settle = async (ms = 10): Promise<void> => {
  await act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });
};
const mask = (...on: number[]): Uint8Array => {
  const m = new Uint8Array(6);
  for (const i of on) m[i] = 1;
  return m;
};
const answer = (spec: ExploreRegionSpec): Response => {
  const { meta, body } = exploreRegionParts(spec);
  return arrayResponse(meta, body);
};
const requests = (fn: ReturnType<typeof vi.fn>): Record<string, unknown>[] => fn.mock.calls.map((c) => JSON.parse((c[1] as RequestInit).body as string) as Record<string, unknown>);
const panel = (extra: Partial<Parameters<typeof RegionPanel>[0]> = {}) => <RegionPanel map={MAP} path="POST.h5" model={1} posteriorDelayMs={0} {...extra} />;
const title = (): string => screen.getByRole("heading", { level: 4, name: /^Posterior with depth/ }).textContent ?? "";

describe("Region block, posterior with depth", () => {
  it("is two columns under one Region title; without a region it explains and offers the map's lasso and box", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const control = createMapToolControl();
    render(panel({ toolControl: control }));
    expect(screen.getByRole("heading", { level: 4, name: "Region" })).toBeTruthy();
    expect(title()).toBe("Posterior with depth");
    expect(screen.getByTestId("region-post-empty").textContent).toMatch(
      /^Select soundings to summarise their posterior with depth: the spread of the HarmonicMean of M1, how certain the inversion is, and how it compares with the rest of the file\./,
    );
    fireEvent.click(screen.getByRole("button", { name: "Draw with Lasso (L)" }));
    expect(control.get()).toEqual({ tool: "lasso", focusRequest: 1 });
    fireEvent.click(screen.getByRole("button", { name: "Draw a box (B)" }));
    expect(control.get()).toEqual({ tool: "box", focusRequest: 2 });
    // the histogram and the value-range form stay in the right column
    expect(screen.getByRole("img", { name: /Histogram of M1 Median, layer 3/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Select by value range" })).toBeTruthy();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("without a tool control the empty state names the map's tools; without a path or model there is no posterior column", () => {
    render(panel());
    expect(screen.queryByRole("button", { name: "Draw with Lasso (L)" })).toBeNull();
    expect(screen.getByText("Use the Lasso (L) or Box (B) tool of the map, or select by value range.")).toBeTruthy();
    cleanup();
    render(<RegionPanel map={MAP} />);
    expect(screen.queryByText(/Posterior with depth/)).toBeNull();
  });

  it("asks for the region's file soundings with the default statistic and compare, shows loading, then the plot", async () => {
    let resolve: (r: Response) => void = () => undefined;
    const fetch = vi.fn(() => new Promise<Response>((r) => (resolve = r)));
    vi.stubGlobal("fetch", fetch);
    render(panel({ mapLayer: 2 }));
    act(() => setRegion(mask(1, 3), 2, "lasso"));
    await settle();
    expect(requests(fetch)[0]).toEqual({ path: "POST.h5", model: 1, soundings: [3, 9], stat: "HarmonicMean", compare: true });
    expect(screen.getByRole("status").textContent).toBe("Summarising the posterior of 2 soundings…");
    await act(async () => resolve(answer(EXPLORE_CONTINUOUS)));
    await settle();
    expect(screen.queryByText(/Summarising/)).toBeNull();
    expect(title()).toBe("Posterior with depth of 5 soundings (M1 resistivity, HarmonicMean)");
    expect(screen.getByRole("img", { name: "Posterior with depth of the soundings in the region" })).toBeTruthy();
    const caption = document.querySelector(".viz-region-post__caption")?.textContent ?? "";
    expect(caption).toMatch(/Across-sounding spread of each sounding's posterior HarmonicMean \(integrate_posterior_stats, \/M1\/HarmonicMean\); it shows how the region varies, not how certain each sounding is: see the uncertainty panel \(\/M1\/LogStd\)\./);
    expect(caption).toMatch(/No exact library figure; for one sounding, see the library call below\./);
    expect(caption.match(/integrate\.plot_post_stats/g)?.length).toBe(2); // the label and the folded call only
    // ADR-0016: the call folded behind a closed Show Python, no Copy as Python
    const fold = document.querySelector(".viz-region-post__caption details.python-fold") as HTMLDetailsElement;
    expect(fold.open).toBe(false);
    expect(fold.querySelector("pre")?.textContent).toBe("integrate.plot_post_stats(f_post_h5, i_plot=i, im=1)");
    expect(document.querySelector(".viz-region-post__caption .python-fold-label")?.textContent).toBe("Library call: integrate.plot_post_stats");
    expect(screen.getByText("Show Python").getAttribute("aria-label")).toBe("Show Python for one sounding");
    expect(screen.queryByText(/Copy as Python/)).toBeNull();
    expect(caption).toMatch(/Outside the region: the other 100 soundings of the file\./);
    expect(caption).toMatch(/The map shows every 3th sounding; the region holds the drawn ones\./);
    expect(document.querySelectorAll(".viz-code").length).toBeGreaterThan(2);
    expect(screen.getByRole("button", { name: /Outside the region \(100\)/ }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("button", { name: /2 soundings/ }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("group", { name: "Region posterior layers" })).toBeTruthy();
    expect(screen.getByText("Show as table")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Copy as Python/ })).toBeNull();
    // the map layer line is drawn
    expect(stub.ctx2d.fillText).toHaveBeenCalledWith("map layer", expect.any(Number), expect.any(Number));
  });

  it("says when the posterior has no statistics for the model (409), in the panel", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ detail: NO_POSTERIOR_STATS_DETAIL }), { status: 409 })));
    render(panel({ model: 2 }));
    act(() => setRegion(mask(0, 1), 2, "rect"));
    await settle();
    expect(screen.getByRole("alert").textContent).toBe("This posterior has no statistics for M2: run integrate_posterior_stats.");
    expect(screen.queryByRole("img", { name: /Posterior with depth/ })).toBeNull();
  });

  it("captions a fallback and disables the statistics the file lacks", async () => {
    const fetch = vi.fn(async () => answer({ ...EXPLORE_CONTINUOUS, stat: "Median", statFallback: true }));
    vi.stubGlobal("fetch", fetch);
    render(panel());
    act(() => setRegion(mask(0, 1), 2, "lasso"));
    await settle();
    expect(screen.getByText("HarmonicMean is not in this posterior file: Median is shown.")).toBeTruthy();
    expect(title()).toMatch(/\(M1 resistivity, Median\)$/);
    const option = screen.getByRole("option", { name: "HarmonicMean" }) as HTMLOptionElement;
    expect(option.disabled).toBe(true);
    expect(option.title).toBe("Not in this posterior file.");
    expect((screen.getByRole("option", { name: "Median" }) as HTMLOptionElement).disabled).toBe(false);
    // choosing another statistic asks again
    fireEvent.change(screen.getByLabelText("Statistic"), { target: { value: "Mean" } });
    await settle();
    expect(requests(fetch).at(-1)).toMatchObject({ stat: "Mean" });
  });

  it("turns the comparison off and on (a new request each time); the outside is not drawn without it", async () => {
    const fetch = vi.fn(async (_u: string, init: RequestInit) => {
      const compare = (JSON.parse(init.body as string) as { compare: boolean }).compare;
      return answer(compare ? EXPLORE_CONTINUOUS : { ...EXPLORE_CONTINUOUS, outside: undefined });
    });
    vi.stubGlobal("fetch", fetch);
    render(panel());
    act(() => setRegion(mask(0, 1), 2, "lasso"));
    await settle();
    fireEvent.click(screen.getByRole("button", { name: /Outside the region/ }));
    await settle();
    expect(requests(fetch).map((r) => r.compare)).toEqual([true, false]);
    const toggle = screen.getByRole("button", { name: /Outside the region/ });
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    expect(document.querySelector(".viz-region-post__caption")?.textContent).not.toMatch(/Outside the region:/);
    fireEvent.click(toggle);
    await settle();
    expect(requests(fetch).map((r) => r.compare)).toEqual([true, false, true]);
  });

  it("shows a discrete model as class shares: no Statistic select, class legend, P caption", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => answer(EXPLORE_DISCRETE)));
    render(panel({ model: 2 }));
    act(() => setRegion(mask(0, 1, 2), 3, "lasso"));
    await settle();
    expect(screen.queryByLabelText("Statistic")).toBeNull();
    expect(title()).toBe("Posterior with depth of 5 soundings (M2 lithology, class probability)");
    expect(screen.getByRole("list", { name: "Classes of M2 lithology" })).toBeTruthy();
    expect(document.querySelector(".viz-region-post__caption")?.textContent).toMatch(/Mean over the soundings of each one's class probability \/M2\/P = the share of the region's accepted realizations in each class\./);
    expect(screen.queryByRole("button", { name: /soundings$/ })).toBeNull();
  });

  it("keeps the old drawing (stale) while a new region loads, and drops the request of a region left", async () => {
    const pending: ((r: Response) => void)[] = [];
    const fetch = vi.fn(() => new Promise<Response>((r) => pending.push(r)));
    vi.stubGlobal("fetch", fetch);
    render(panel());
    act(() => setRegion(mask(0, 1), 2, "lasso"));
    await settle();
    await act(async () => pending[0]?.(answer(EXPLORE_CONTINUOUS)));
    await settle();
    act(() => setRegion(mask(0, 1, 2), 3, "lasso"));
    await settle();
    expect(document.querySelector(".viz-region-post--stale")).not.toBeNull();
    expect(screen.getByRole("status").textContent).toBe("Summarising the posterior of 3 soundings…");
    act(() => setRegion(mask(4), 1, "lasso"));
    await settle();
    expect(((fetch.mock.calls[1] as unknown as [string, RequestInit])[1].signal as AbortSignal).aborted).toBe(true);
  });
});

describe("RegionPosteriorPlot", () => {
  const D = makeExploreRegion(EXPLORE_CONTINUOUS);
  const geometry = () => {
    const l = posteriorLayout(D, W, H);
    if (l === null || D.kind !== "continuous") throw new Error("no layout");
    return l;
  };

  it("names the hovered curve and focuses its sounding on click (the region stays)", () => {
    setRegion(mask(1, 3), 2, "lasso");
    render(<RegionPosteriorPlot data={D} layers={DEFAULT_POSTERIOR_LAYERS} stale={false} height={H} lineOf={(i) => (i === 9 ? 7 : null)} />);
    const l = geometry();
    const y = ((l.edgePx[1] as number) + (l.edgePx[2] as number)) / 2;
    const x = D.kind === "continuous" ? l.x.px(D.curve(1)[1] as number) : 0;
    const stage = screen.getByRole("img", { name: "Posterior with depth of the soundings in the region" });
    fireEvent.mouseMove(stage, { clientX: x + 2, clientY: y });
    expect(screen.getByTestId("region-post-readout").textContent).toBe("Sounding #9, line 7; layer 1, 10–20 m: 45. Layer 1, 10–20 m: p5 20, p50 40, p95 80; LogStd p50 0.25 (5 of 5); outside p50 50.");
    fireEvent.click(stage, { clientX: x + 2, clientY: y });
    expect(getSelection().focus).toBe(9);
    expect(getSelection().line).toBe(7);
    expect(getSelection().region?.count).toBe(2);
    expect(screen.getByText("The focus sounding #9 is highlighted.")).toBeTruthy();
  });

  it("moves a depth cursor with the keys and clears the region with Escape", () => {
    setRegion(mask(1, 3), 2, "lasso");
    render(<RegionPosteriorPlot data={D} layers={DEFAULT_POSTERIOR_LAYERS} stale={false} height={H} />);
    const stage = screen.getByRole("img", { name: "Posterior with depth of the soundings in the region" });
    expect(stage.tabIndex).toBe(0);
    const readout = screen.getByTestId("region-post-readout");
    expect(readout.getAttribute("aria-live")).toBe("polite");
    fireEvent.keyDown(stage, { key: "ArrowDown" });
    expect(readout.textContent).toMatch(/^Layer 0, 0–10 m: p5 10/);
    fireEvent.keyDown(stage, { key: "PageDown" });
    expect(readout.textContent).toMatch(/^Layer 3, 40–60 m: p5 40/);
    fireEvent.keyDown(stage, { key: "ArrowUp" });
    expect(readout.textContent).toMatch(/^Layer 2,/);
    expect(document.getElementById(stage.getAttribute("aria-describedby") ?? "")?.textContent).toMatch(/^5 soundings, M1 resistivity HarmonicMean, 4 layers from 0 to 60 m\./);
    fireEvent.keyDown(stage, { key: "Escape" });
    expect(getSelection().region).toBeUndefined();
  });

  it("does not pick or click a stale drawing", () => {
    setFocus(3, null);
    render(<RegionPosteriorPlot data={D} layers={DEFAULT_POSTERIOR_LAYERS} stale height={H} />);
    const l = geometry();
    const y = ((l.edgePx[1] as number) + (l.edgePx[2] as number)) / 2;
    const x = D.kind === "continuous" ? l.x.px(D.curve(1)[1] as number) : 0;
    const stage = screen.getByRole("img", { name: "Posterior with depth of the soundings in the region" });
    fireEvent.mouseMove(stage, { clientX: x, clientY: y });
    fireEvent.click(stage, { clientX: x, clientY: y });
    expect(getSelection().focus).toBe(3);
    expect(screen.getByTestId("region-post-readout").textContent).toMatch(/^Hover the plot/);
    expect(document.querySelector(".viz-region-post--stale")).not.toBeNull();
  });
});
