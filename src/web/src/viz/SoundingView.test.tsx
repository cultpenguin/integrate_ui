import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DATA_NUMBER_BASE, LINES_PER_BATCH, SOUNDING_MARGIN, SoundingView, soundingSummary } from "./SoundingView";
import { makeSounding, stubCanvas, stubSize, type CanvasStub, type SoundingSpec } from "./testUtils";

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
