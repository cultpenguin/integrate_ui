// The one data plot in both modes (docs/design/data-browser.md, "One data plot: focus and region"): single mode as before
// (+ the library sentence), region mode's title, legend, caption, table, hover tooltip, click focus through the one
// selection, no pick on a stale drawing, errors and the merged posterior.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DataPlot, type DataPlotRegion } from "./DataPlot";
import { regionPlotLayout, type RegionPlotInput } from "./dataRegionLayout";
import { clear, getSelection } from "./selection";
import { fakeContext2d, makeRegionData, makeRegionPosterior, makeSounding, stubSize } from "./testUtils";

const W = 600;
const H = 340;
const NAN = Number.NaN;

interface Op {
  style: unknown;
  width: unknown;
}

function recorder(): { ctx: CanvasRenderingContext2D; ops: Op[] } {
  const base = fakeContext2d();
  const c = base as unknown as Record<string, unknown>;
  const ops: Op[] = [];
  c.stroke = () => ops.push({ style: c.strokeStyle, width: c.lineWidth });
  return { ctx: base as unknown as CanvasRenderingContext2D, ops };
}

const FOCUS = makeSounding({
  dObs: [50, 5, 0.5, 0.05],
  dStd: [5, 0.5, 0.05, 0.005],
  dPred: [[49, 4.9, 0.49, 0.049]],
  dPrior: [
    [100, 10, 1, 0.1],
    [80, 8, 0.8, 0.08],
  ],
  meta: { index: 12500, line: 100201, label: "Sounding #12500, line 100201" },
});
const OBS = makeRegionData({
  curves: [
    [40, 4, 0.4, 0.04],
    [60, 6, 0.6, NAN],
    [70, 7, 0.7, 0.07],
  ],
  curveIndex: [40, 12000, 12500],
  obs: [
    [30, 3, 0.3, 0.03],
    [55, 5.5, 0.55, 0.055],
    [90, 9, 0.9, 0.09],
  ],
  nValid: [10, 10, 10, 0],
  std: [
    [1, 1, 1, 1],
    [2, 2, 2, 2],
    [3, 3, 3, 3],
  ],
  nSelected: 10,
});
const POST = makeRegionPosterior({
  post: null,
  postIndex: [],
  curves: [
    [45, 4.5, 0.45, 0.045],
    [46, 4.6, 0.46, 0.046],
    [65, 6.5, 0.65, 0.2],
  ],
  curveIndex: [40, 40, 12000],
  nSelected: 10,
});
const LINES: Record<number, number> = { 40: 1, 12000: 2, 12500: 100201 };
const lineOf = (i: number): number | null => LINES[i] ?? null;

const region = (patch: Partial<DataPlotRegion> = {}): DataPlotRegion => ({
  nSelected: 10,
  version: 3,
  data: OBS,
  stale: false,
  loading: false,
  posterior: POST,
  posteriorLoading: false,
  focusInRegion: true,
  lineOf,
  ...patch,
});
const inputOf = (patch: Partial<RegionPlotInput> = {}): RegionPlotInput => ({
  focus: FOCUS,
  showPrior: true,
  noPrior: false,
  observed: OBS,
  observedStale: false,
  posterior: POST,
  posteriorStale: false,
  ...patch,
});

let restoreSize: () => void;
let rec: ReturnType<typeof recorder>;
beforeEach(() => {
  restoreSize = stubSize(W, H);
  rec = recorder();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation((() => rec.ctx) as never);
  clear();
});
afterEach(() => {
  cleanup();
  restoreSize();
  clear();
  vi.restoreAllMocks();
});

const stage = (c: HTMLElement): HTMLElement => c.querySelector(".viz-data-plot__stage") as HTMLElement;
const tooltip = (): string | null => screen.queryByTestId("data-plot-tooltip")?.textContent ?? null;
const title = (c: HTMLElement): string | null => c.querySelector(".viz-sounding__title")?.textContent ?? null;
const layout = (patch: Partial<RegionPlotInput> = {}) => {
  const l = regionPlotLayout(inputOf(patch), W, H);
  if (l === null) throw new Error("no layout");
  return l;
};

describe("single mode", () => {
  it("draws the focus as before and closes the caption with the library call", () => {
    const { container } = render(<DataPlot data={FOCUS} title="Sounding #12500, line 100201" height={H} dataId={1} fileKind="post" />);
    expect(title(container)).toBe("Sounding #12500, line 100201");
    const caption = container.querySelector(".data-plot__caption")?.textContent ?? "";
    expect(caption).toContain("1 accepted realizations of the posterior drawn as predicted data.");
    // ADR-0016: the visible caption names the function; the plot's label keeps the full call.
    expect(caption).toMatch(/The library figure's prior sample is random on each call; here a seeded sample of 2 distinct realizations\.$/);
    expect(caption).not.toContain("integrate.");
    const label = screen.getByRole("img").getAttribute("aria-label") ?? "";
    expect(label).toContain(
      "Library figure: integrate.plot_data_prior_post(f_post_h5, i_plot=12500, nr=1, id=1); its prior sample is random on each call, here a seeded sample of 2 distinct realizations.",
    );
    // the exact call folded behind a closed Show Python, no Copy as Python
    const fold = container.querySelector("details.python-fold") as HTMLDetailsElement;
    expect(fold.open).toBe(false);
    expect(container.querySelector(".python-fold-label")?.textContent).toBe("Library call: integrate.plot_data_prior_post");
    expect(fold.querySelector("pre")?.textContent).toBe("integrate.plot_data_prior_post(f_post_h5, i_plot=12500, nr=1, id=1)");
    expect(screen.getByText("Show Python").getAttribute("aria-label")).toBe("Show Python for the figure");
    expect(screen.queryByText(/Copy as Python/)).toBeNull();
    expect(screen.queryByText("Show as table")).toBeNull();
    // no pick in single mode
    fireEvent.mouseMove(stage(container), { clientX: 200, clientY: 100 });
    expect(tooltip()).toBeNull();
  });

  it("says the DATA file's library call", () => {
    const { container } = render(<DataPlot data={FOCUS} height={H} dataId={2} fileKind="data" />);
    expect(container.querySelector(".data-plot__caption")?.textContent).toMatch(/No posterior: observed data only\.$/);
    expect(container.querySelector(".python-fold-label")?.textContent).toBe("Library call: integrate.plot_data");
    expect(screen.getByRole("img").getAttribute("aria-label")).toContain("No posterior. Observed data as integrate.plot_data(f_data_h5, i_plot=12500, Dkey='D2').");
    expect(container.querySelector("details.python-fold pre")?.textContent).toBe("integrate.plot_data(f_data_h5, i_plot=12500, Dkey='D2')");
  });

  it("stays in single mode with a region of no soundings", () => {
    const { container } = render(<DataPlot data={FOCUS} title="Sounding #12500" height={H} region={region({ nSelected: 0 })} />);
    expect(title(container)).toBe("Sounding #12500");
  });
});

describe("region mode", () => {
  it("titles the plot with the region and the focus; outside the region it says so", () => {
    const { container, rerender } = render(<DataPlot data={FOCUS} title="Sounding #12500, line 100201" height={H} dataId={1} region={region()} />);
    expect(title(container)).toBe("Data of 10 soundings in the region (D1); focus: Sounding #12500, line 100201");
    rerender(<DataPlot data={FOCUS} title="Sounding #12500, line 100201" height={H} dataId={1} region={region({ focusInRegion: false })} />);
    expect(title(container)).toBe("Data of 10 soundings in the region (D1); focus: Sounding #12500, line 100201 (outside the region)");
    // before the observed answer: the request's count, and the plot still shows prior and focus
    rerender(<DataPlot data={FOCUS} title="Sounding #12500, line 100201" height={H} dataId={1} region={region({ nSelected: 1234, data: null, posterior: null, loading: true })} />);
    expect(title(container)).toBe("Data of 1,234 soundings in the region (D1); focus: Sounding #12500, line 100201");
    expect(screen.getByRole("img")).toBeTruthy();
  });

  it("shows the legend, the caption as the plot's label, Show prior data and the table; no Copy as Python", () => {
    const { container } = render(<DataPlot data={FOCUS} title="Sounding #12500" height={H} dataId={1} fileKind="post" region={region()} />);
    const legend = screen.getByRole("list", { name: "Legend of the data plot" }).textContent ?? "";
    expect(legend).toContain("observed data of 3 soundings");
    expect(legend).toContain("observed p5–p95, all 10 soundings");
    expect(legend).toContain("posterior: predicted data of 3 accepted realizations from 2 soundings");
    const caption = container.querySelector(".data-plot__caption")?.textContent ?? "";
    expect(caption).toMatch(/^Region of 10 soundings, D1\./);
    expect(caption).toContain("No exact library figure; the closest, named below, draws the prior");
    expect(caption).not.toContain("integrate.");
    expect(screen.getByRole("img").getAttribute("aria-label")).toBe(
      caption.replace("the closest, named below, draws", "the closest is integrate.plot_data_prior_post(f_post_h5, i_plot=-1, nr=200, id=1), which draws"),
    );
    expect(container.querySelector(".python-fold-label")?.textContent).toBe("Library call: integrate.plot_data_prior_post");
    expect(container.querySelector("details.python-fold pre")?.textContent).toBe("integrate.plot_data_prior_post(f_post_h5, i_plot=-1, nr=200, id=1)");
    expect(screen.getByLabelText("Show prior data")).toBeTruthy();
    expect(screen.getByText("Show as table")).toBeTruthy();
    expect(container.querySelector("caption")?.textContent).toBe("Observed data of the region by data number: percentiles over 10 soundings.");
    expect(screen.queryByText(/Copy as Python/)).toBeNull();
  });

  it("hides the prior of a merged posterior", () => {
    render(<DataPlot data={FOCUS} height={H} dataId={1} region={region({ merged: true })} />);
    expect(screen.queryByLabelText("Show prior data")).toBeNull();
    expect(rec.ops.some((o) => o.style === "")).toBe(false);
  });

  it("names the hovered observed curve and highlights it; a click focuses its sounding and line, the region stays", () => {
    const { container } = render(<DataPlot data={FOCUS} height={H} dataId={1} region={region()} />);
    const l = layout();
    const at = { clientX: l.xPx[1] as number, clientY: l.y.px(6) + 1 };
    rec.ops.length = 0;
    fireEvent.mouseMove(stage(container), at);
    expect(tooltip()).toBe("Sounding #12000, line 2: observeddata number 1: 6 V/A/m4");
    expect(rec.ops.filter((o) => o.width === 4 || o.width === 2).slice(-2).map((o) => o.width)).toEqual([4, 2]);
    expect(stage(container).className).toMatch(/on-curve/);
    fireEvent.click(stage(container), at);
    expect(getSelection().focus).toBe(12000);
    expect(getSelection().line).toBe(2);
    fireEvent.mouseLeave(stage(container));
    expect(tooltip()).toBeNull();
  });

  it("picks a posterior realization when no observed curve is near, through onPickSounding when given", () => {
    const pick = vi.fn();
    const { container } = render(<DataPlot data={FOCUS} height={H} dataId={1} region={region()} onPickSounding={pick} />);
    const l = layout();
    const at = { clientX: l.xPx[3] as number, clientY: l.y.px(0.2) - 1 };
    fireEvent.mouseMove(stage(container), at);
    expect(tooltip()).toBe("Sounding #12000, line 2: posterior predicteddata number 3: 0.2 V/A/m4");
    fireEvent.click(stage(container), at);
    expect(pick).toHaveBeenCalledWith(12000);
    expect(getSelection().focus).toBeNull();
  });

  it("shows the observed percentiles off the curves", () => {
    const { container } = render(<DataPlot data={FOCUS} height={H} dataId={1} region={region()} />);
    const l = layout();
    fireEvent.mouseMove(stage(container), { clientX: (l.xPx[1] as number) + 2, clientY: l.y.px(20) }); // no curve within 6 px
    expect(tooltip()).toBe("data number 1: observed p5 3, p50 5.5, p95 9 (10 of 10 with a value)");
  });

  it("neither highlights, names nor focuses a curve of a stale drawing", () => {
    const { container } = render(<DataPlot data={FOCUS} height={H} dataId={1} region={region({ stale: true, loading: true })} />);
    const l = layout({ observedStale: true, posteriorStale: true });
    const at = { clientX: l.xPx[1] as number, clientY: l.y.px(6) + 1 };
    fireEvent.mouseMove(stage(container), at);
    fireEvent.click(stage(container), at);
    expect(tooltip()).toBeNull();
    expect(getSelection().focus).toBeNull();
  });

  it("does not draw an answer of another data type", () => {
    const { container } = render(<DataPlot data={FOCUS} title="F" height={H} dataId={2} region={region()} />);
    expect(screen.queryByText("Show as table")).toBeNull();
    expect(container.querySelector(".data-plot__caption")?.textContent).not.toContain("Observed data of");
  });

  it("shows the backend messages of the two requests as alerts and keeps the plot", () => {
    render(<DataPlot data={FOCUS} height={H} dataId={1} region={region({ data: null, error: "The DATA file is missing.", posteriorError: "No posterior." })} />);
    expect(screen.getAllByRole("alert").map((e) => e.textContent)).toEqual(["The DATA file is missing.", "No posterior."]);
    expect(screen.getByRole("img")).toBeTruthy();
  });

  it("draws one value per sounding as histograms without a pick", () => {
    const focus1 = makeSounding({ dObs: [50], dStd: [2], dPred: [[49]], dPrior: [[30], [70]], meta: { index: 7 } });
    const obs1 = makeRegionData({ curves: [[48], [52]], curveIndex: [1, 2], obs: [[45], [50], [59]], nValid: [2], nSelected: 2 });
    const { container } = render(<DataPlot data={focus1} height={H} dataId={1} region={region({ data: obs1, posterior: null, nSelected: 2 })} />);
    expect(screen.getByRole("list", { name: "Legend of the data plot" }).textContent).toContain("observed values of all 2 soundings (outline histogram)");
    fireEvent.mouseMove(stage(container), { clientX: 300, clientY: 150 });
    expect(tooltip()).toBeNull();
  });
});
