import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DATA_NUMBER_BASE, LINES_PER_BATCH, SOUNDING_MARGIN, SoundingView, bandMode, soundingSummary } from "./SoundingView";
import { CLASSES, makeSounding, hexColour, stubCanvas, stubSize, type CanvasStub, type SoundingSpec } from "./testUtils";

const W = 500;
const SPEC: SoundingSpec = {
  dObs: [1, 10, 100],
  dStd: [0.1, 1, 10],
  dPred: [
    [1, 10, 100],
    [2, 20, Number.NaN],
    [3, -1, 300],
  ],
  models: [
    [10, 20, 30],
    [15, 25, 35],
    [12, 22, 32],
  ],
  median: [12, 22, 32],
  std: [2, 3, 4],
  z: [1, 5, 15],
};

let restoreSize: () => void;
let stub: CanvasStub;
beforeEach(() => {
  restoreSize = stubSize(W, 300);
  stub = stubCanvas(null);
});
afterEach(() => {
  cleanup();
  restoreSize();
  stub.restore();
  vi.restoreAllMocks();
});

const fn = (name: string): ReturnType<typeof vi.fn> => stub.ctx2d[name] as ReturnType<typeof vi.fn>;
const texts = (): unknown[] => fn("fillText").mock.calls.map((c) => c[0]);

describe("SoundingView", () => {
  it("draws both panels with axes, labels and a text caption", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    render(<SoundingView data={makeSounding(SPEC)} log title="Sounding 12" />);
    await act(async () => undefined);
    expect(texts()).toEqual(expect.arrayContaining(["data number", "data value (log scale)", "model value (log scale)", "depth (m)"]));
    expect(fn("fill")).toHaveBeenCalledTimes(2); // the two bands
    expect(fn("stroke").mock.calls.length).toBeGreaterThan(5);
    expect(fn("setLineDash")).toHaveBeenCalledWith([4, 3]); // band edges are dashed, not colour only
    expect(screen.getByRole("group", { name: "Sounding 12" })).toBeTruthy();
    expect(screen.getByRole("img", { name: /Data panel/ }).tabIndex).toBe(0);
    expect(screen.getByRole("img", { name: /Model panel/ }).tabIndex).toBe(0);
    const caption = document.querySelector("[aria-live='polite']")?.textContent as string;
    expect(caption).toMatch(/Sounding #12 on line 7: EV 720, CHI2 4\.99, N accepted 3 \(106 unique\); data panel and model panel\./);
    expect(screen.getByText("observed data +- 2 standard deviations")).toBeTruthy();
    expect(errors).not.toHaveBeenCalled();
  });

  it("uses the data numbers from DATA_NUMBER_BASE and layer numbers when z is missing", async () => {
    expect(DATA_NUMBER_BASE).toBe(0);
    render(<SoundingView data={makeSounding({ ...SPEC, z: null })} log={false} />);
    await act(async () => undefined);
    expect(texts()).toContain("layer");
    expect(texts()).toContain("model value");
    expect(texts()).toContain("2"); // 0-based data number: the last of 3 gates
  });

  it("strokes realizations in batches, not one stroke per line", async () => {
    const n = 120;
    const row = (v: number): number[] => [v, v * 2, v * 3];
    const big = makeSounding({ ...SPEC, dPred: Array.from({ length: n }, (_, i) => row(i + 1)), models: Array.from({ length: n }, (_, i) => row(i + 1)) });
    render(<SoundingView data={big} log={false} />);
    await act(async () => undefined);
    const batches = Math.ceil(n / LINES_PER_BATCH);
    // per panel: axis ticks + 2 band edges + batches + obs/median line; far fewer than one per realization
    expect(fn("stroke").mock.calls.length).toBeLessThan(2 * (batches + 40));
    expect(fn("beginPath").mock.calls.length).toBeLessThan(n);
  });

  it("omits the band and says so when there is no noise estimate; says there are no statistics", async () => {
    const d = makeSounding({ ...SPEC, dStd: null, median: null, std: null });
    render(<SoundingView data={d} log />);
    await act(async () => undefined);
    expect(fn("fill")).not.toHaveBeenCalled();
    const caption = document.querySelector("[aria-live='polite']")?.textContent as string;
    expect(caption).toMatch(/No noise estimate in this file: the band of \+-2 standard deviations around the observed data is omitted/);
    expect(caption).toMatch(/no posterior statistics in this file/);
    expect(screen.queryByText("posterior median")).toBeNull();
  });

  it("explains missing DATA and PRIOR files and survives all-NaN and non-positive data", async () => {
    const none = makeSounding({ dObs: [Number.NaN, -1, 0], dStd: null, median: [Number.NaN], std: [Number.NaN], meta: { data_found: false, n_layers: 1 } });
    render(<SoundingView data={none} log />);
    await act(async () => undefined);
    expect(texts()).toEqual(expect.arrayContaining(["no data to show", "no model to show"]));
    expect(soundingSummary(none)).toMatch(/The DATA file was not found/);
    expect(soundingSummary(none)).toMatch(/No accepted realizations could be read/);
  });

  it("shows n/a for missing scalars and no line", () => {
    const d = makeSounding({ ...SPEC, meta: { EV: null, CHI2: null, N_UNIQUE: null, line: null } });
    expect(soundingSummary(d)).toMatch(/^Sounding #12: EV n\/a, CHI2 n\/a, N accepted 3;/);
  });

  it("shows loading, error and empty states without plots", () => {
    const { rerender } = render(<SoundingView data={null} log loading />);
    expect(screen.getByRole("status").textContent).toBe("Loading sounding.");
    rerender(<SoundingView data={null} log error="request failed (HTTP 409)" />);
    expect(screen.getByRole("alert").textContent).toBe("request failed (HTTP 409)");
    rerender(<SoundingView data={null} log />);
    expect(document.querySelector("[aria-live='polite']")?.textContent).toBe("No sounding selected.");
    expect(screen.queryByRole("img")).toBeNull();
  });

  it("is narrower than the margins without throwing", async () => {
    restoreSize();
    restoreSize = stubSize(SOUNDING_MARGIN.left + 2, 300);
    render(<SoundingView data={makeSounding(SPEC)} log />);
    await act(async () => undefined);
    expect(texts()).not.toContain("data number");
  });

  describe("the posterior band", () => {
    const LOG: SoundingSpec = { ...SPEC, logMean: [11.5, 21, 33], logStd: [0.05, 0.1, 0.02] };
    const dashes = (): unknown[] => fn("setLineDash").mock.calls.map((c) => JSON.stringify(c[0]));

    it("chooses the band from the axis and the statistics", () => {
      expect(bandMode(makeSounding(LOG), true)).toBe("log");
      expect(bandMode(makeSounding(LOG), false)).toBe("std"); // linear axis: median +- std, nothing to clamp
      expect(bandMode(makeSounding(SPEC), true)).toBe("std"); // no log statistics, all lower bounds > 0
      expect(bandMode(makeSounding({ ...SPEC, median: [3, 22, 32], std: [5, 3, 4] }), true)).toBe("omitted");
      expect(bandMode(makeSounding({ ...SPEC, median: [3, 22, 32], std: [5, 3, 4] }), false)).toBe("std");
      expect(bandMode(makeSounding({ ...LOG, meta: { log_base: "unknown" } }), true)).toBe("std");
      expect(bandMode(makeSounding({ ...SPEC, median: null, std: null }), true)).toBe("none");
      expect(bandMode(makeSounding({ ...SPEC, median: null, std: null, logMean: [1, 2, 3], logStd: [0, 0, 0] }), false)).toBe("none");
    });

    it("draws the log band, the dotted geometric mean and the median, and says what the band is", async () => {
      render(<SoundingView data={makeSounding(LOG)} log />);
      await act(async () => undefined);
      expect(fn("fill")).toHaveBeenCalledTimes(2); // data band + model band
      expect(dashes()).toContain("[1,3]"); // geometric mean
      expect(screen.getByText("posterior median")).toBeTruthy();
      expect(screen.getByText("posterior geometric mean")).toBeTruthy();
      expect(screen.getByText("geometric mean \u00d7/\u00f7 10^(1 std of log10)")).toBeTruthy();
      expect(document.querySelector("[aria-live='polite']")?.textContent).toMatch(/geometric mean times and divided by 10\^\(1 standard deviation of log10\)/);
    });

    it("omits a band that would be clamped on the log axis and says so, but still draws the median", async () => {
      const d = makeSounding({ ...SPEC, median: [3, 22, 32], std: [5, 3, 4] });
      render(<SoundingView data={d} log />);
      await act(async () => undefined);
      expect(fn("fill")).toHaveBeenCalledTimes(1); // the data band only
      expect(document.querySelector("[aria-live='polite']")?.textContent).toMatch(/band of median \+- 1 standard deviation is omitted because its lower edge reaches zero or below on the log axis/);
      expect(screen.getByText("posterior median")).toBeTruthy();
      expect(screen.queryByText("median +- 1 standard deviation")).toBeNull();
    });

    it("falls back to median +- std without log statistics and keeps the old no-statistics text", () => {
      expect(soundingSummary(makeSounding(SPEC), true)).toMatch(/posterior median with a band of \+-1 standard deviation/);
      expect(soundingSummary(makeSounding({ ...SPEC, median: null, std: null }), true)).toMatch(/no posterior statistics in this file/);
      expect(soundingSummary(makeSounding({ ...SPEC, dStd: [1, 10, 100] }), true)).toMatch(/lower edge of the data band would be at or below zero/);
    });
  });

  it("removes its listeners on unmount and draws nothing afterwards", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const removed: string[] = [];
    const remove = globalThis.removeEventListener.bind(globalThis);
    vi.spyOn(globalThis, "removeEventListener").mockImplementation(((t: string, ...r: unknown[]) => {
      removed.push(t);
      return (remove as (...a: unknown[]) => void)(t, ...r);
    }) as typeof globalThis.removeEventListener);
    const disconnect = vi.fn();
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe = vi.fn();
        disconnect = disconnect;
      },
    );
    const { unmount } = render(<SoundingView data={makeSounding(SPEC)} log />);
    await act(async () => undefined);
    unmount();
    expect(removed.filter((t) => t === "resize")).toHaveLength(2); // one per panel
    expect(disconnect).toHaveBeenCalledTimes(2);
    const calls = fn("beginPath").mock.calls.length;
    await act(async () => undefined);
    expect(fn("beginPath").mock.calls.length).toBe(calls);
    expect(errors).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });
});

describe("SoundingView with a discrete model", () => {
  const DISC: SoundingSpec = {
    dObs: [1, 10, 100],
    dStd: [0.1, 1, 10],
    dPred: [[1, 10, 100], [2, 20, 90]],
    models: [[1, 2, 3], [2, 2, 1]],
    z: [1, 5, 15],
    classes: CLASSES,
    mode: [1, 2, 2],
    entropy: [0.1, 0.5, 0.9],
    p: CLASSES.map((_, c) => [c === 0 ? 0.5 : 0.5 / 7, c === 1 ? 0.5 : 0.5 / 7, 1 / 8]),
  };
  const filled = (): number => fn("fillRect").mock.calls.length;

  it("draws the data, class and probability panels with names, a class legend and a caption", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    render(<SoundingView data={makeSounding(DISC)} log />);
    await act(async () => undefined);
    expect(texts()).toEqual(expect.arrayContaining(["data number", "class", "cumulative class probability, entropy", "depth (m)", "3 Till", "8 Paleogene clay".slice(0, 16)]));
    expect(texts()).not.toContain("model value (log scale)"); // no log axis for classes
    expect(fn("rotate")).toHaveBeenCalledWith(-Math.PI / 4); // names are rotated under the ticks
    expect(filled()).toBeGreaterThan(3 * 8 - 1); // stacked bars: 8 classes x 3 layers, plus the observed-data markers
    expect(screen.getByRole("list", { name: "Classes of the model, in stacking order" }).querySelectorAll("li")).toHaveLength(8);
    expect(screen.getByRole("img", { name: /Probability panel/ }).tabIndex).toBe(0);
    expect(screen.getByRole("img", { name: /Model panel: 2 accepted realizations as class ids and the posterior mode/ })).toBeTruthy();
    expect(screen.getByText("posterior mode")).toBeTruthy();
    expect(screen.getByText("entropy (0 to 1)")).toBeTruthy();
    const caption = document.querySelector("[aria-live='polite']")?.textContent as string;
    expect(caption).toMatch(/2 accepted realizations as class ids \(8 classes\) and the posterior mode\. Probability panel: class probabilities per layer as stacked bars in the order of the class list, and the entropy from 0 to 1 as a line\./);
    expect(errors).not.toHaveBeenCalled();
  });

  it("skips a layer with a NaN probability and writes plain ids for more than 12 classes", async () => {
    const full = makeSounding(DISC);
    cleanup();
    fn("fillRect").mockClear();
    const holes = makeSounding({ ...DISC, p: (DISC.p as number[][]).map((row) => [row[0] as number, Number.NaN, row[2] as number]) });
    render(<SoundingView data={holes} log={false} />);
    await act(async () => undefined);
    const withHole = filled();
    cleanup();
    fn("fillRect").mockClear();
    render(<SoundingView data={full} log={false} />);
    await act(async () => undefined);
    expect(withHole).toBeLessThan(filled());
    expect(withHole).toBeGreaterThan(3); // the other two layers are still drawn

    cleanup();
    fn("rotate").mockClear();
    const many = Array.from({ length: 13 }, (_, i) => ({ id: i + 1, name: `class ${i + 1}`, colour: hexColour(0x336699) }));
    render(<SoundingView data={makeSounding({ ...DISC, classes: many, p: many.map(() => [1 / 13, 1 / 13, 1 / 13]) })} log />);
    await act(async () => undefined);
    expect(fn("rotate")).not.toHaveBeenCalledWith(-Math.PI / 4);
    expect(texts()).not.toContain("1 class 1");
  });

  it("says what is missing: no mode, no P", async () => {
    const noStats = makeSounding({ ...DISC, mode: null, entropy: null, p: null });
    expect(soundingSummary(noStats, true)).toMatch(/2 accepted realizations as class ids \(8 classes\); no posterior statistics in this file\./);
    const noP = makeSounding({ ...DISC, p: null });
    expect(soundingSummary(noP, true)).toMatch(/only the entropy is stored, as a line from 0 to 1/);
    render(<SoundingView data={makeSounding({ ...DISC, p: null, entropy: [Number.NaN, Number.NaN, Number.NaN] })} log />);
    await act(async () => undefined);
    expect(texts()).toContain("no probability statistics");
  });
});

describe("SoundingView with a prior data sample", () => {
  const PRIOR_ROWS = Array.from({ length: 3 }, (_, k) => [1e5 * (k + 1), 2e5 * (k + 1), 3e5 * (k + 1)]);
  const WITH: SoundingSpec = { ...SPEC, dPrior: PRIOR_ROWS };
  /** The stroke style, alpha and width at each stroke() call, in order. */
  const strokes = (): string[] => {
    const log: string[] = [];
    (stub.ctx2d.stroke as ReturnType<typeof vi.fn>).mockImplementation(() => {
      log.push(`${String(stub.ctx2d.strokeStyle)}|${String(stub.ctx2d.globalAlpha)}|${String(stub.ctx2d.lineWidth)}`);
    });
    return log;
  };
  const yTicks = (): string[] => texts().filter((t): t is string => typeof t === "string" && /^1e\d$/.test(t));

  it("draws the prior sample first, then the predicted data, then the band and the observed data", async () => {
    const log = strokes();
    render(<SoundingView data={makeSounding(WITH)} log />);
    await act(async () => undefined);
    const prior = log.findIndex((l) => l.startsWith("Mark|0.08|1")); // the prior colour token (jsdom fallback), faint and thin
    const pred = log.findIndex((l) => l.startsWith("CanvasText|0.4|1"));
    const band = log.findIndex((l) => l.startsWith("Highlight|1|1"));
    const obs = log.findIndex((l) => l.startsWith("Highlight|1|2.5"));
    expect(prior).toBeGreaterThanOrEqual(0);
    expect(prior).toBeLessThan(pred);
    expect(pred).toBeLessThan(band);
    expect(band).toBeLessThan(obs);
  });

  it("shows the legend entry, a labelled checkbox (default on) and mentions the sample in the caption and aria text", async () => {
    render(<SoundingView data={makeSounding(WITH)} log />);
    await act(async () => undefined);
    expect(screen.getByText("prior data (random sample of 3)")).toBeTruthy();
    const box = screen.getByLabelText("Show prior data sample") as HTMLInputElement;
    expect(box.checked).toBe(true);
    expect(screen.getByRole("img", { name: /Data panel: observed data and 3 predicted data curves over a prior sample of 3 curves/ })).toBeTruthy();
    expect(document.querySelector("[aria-live='polite']")?.textContent).toMatch(/3 prior data curves \(a random sample of the prior\) are drawn behind the data\./);
  });

  it("the y axis covers the prior sample while it is shown and fits what is drawn when it is hidden; the strokes follow", async () => {
    const log = strokes();
    render(<SoundingView data={makeSounding(WITH)} log />);
    await act(async () => undefined);
    expect(yTicks()).toContain("1e5"); // the prior curves reach 9e5: the axis runs up to there
    expect(log.some((l) => l.startsWith("Mark|"))).toBe(true);
    fn("fillText").mockClear();
    log.length = 0;
    fireEvent.click(screen.getByLabelText("Show prior data sample"));
    await act(async () => undefined);
    expect(yTicks()).not.toContain("1e5"); // fitted to observed + predicted data (about 1 to 300)
    expect(log.some((l) => l.startsWith("Mark|"))).toBe(false);
    expect(screen.queryByText("prior data (random sample of 3)")).toBeNull();
    expect(document.querySelector("[aria-live='polite']")?.textContent).toMatch(/random sample of 3 prior data curves is available and hidden/);
    fireEvent.click(screen.getByLabelText("Show prior data sample"));
    await act(async () => undefined);
    expect(screen.getByText("prior data (random sample of 3)")).toBeTruthy();
  });

  it("has neither checkbox, legend entry nor caption sentence without a sample, and works for a discrete sounding too", async () => {
    const { unmount } = render(<SoundingView data={makeSounding(SPEC)} log />);
    await act(async () => undefined);
    expect(screen.queryByLabelText("Show prior data sample")).toBeNull();
    expect(document.querySelector("[aria-live='polite']")?.textContent).not.toMatch(/prior data curves/);
    unmount();
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const disc = makeSounding({ dObs: [1, 10, 100], dStd: [0.1, 1, 10], dPred: [[1, 10, 100]], models: [[1, 2, 3]], z: [1, 5, 15], classes: CLASSES, mode: [1, 2, 2], entropy: [0.1, 0.5, 0.9], p: CLASSES.map(() => [0.1, 0.1, 0.1]), dPrior: PRIOR_ROWS });
    render(<SoundingView data={disc} log />);
    await act(async () => undefined);
    expect(screen.getByLabelText("Show prior data sample")).toBeTruthy();
    expect(screen.getByText("prior data (random sample of 3)")).toBeTruthy();
    expect(errors).not.toHaveBeenCalled();
  });

  it("batches the prior strokes like the predicted data (500 curves: ten strokes, not 500)", async () => {
    const log = strokes();
    const many = Array.from({ length: 500 }, (_, k) => [1 + k, 2 + k, 3 + k]);
    render(<SoundingView data={makeSounding({ ...SPEC, dPrior: many })} log />);
    await act(async () => undefined);
    expect(log.filter((l) => l.startsWith("Mark|0.08")).length).toBe(Math.ceil(500 / LINES_PER_BATCH));
  });
});
