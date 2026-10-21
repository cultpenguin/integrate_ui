import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RegionPanel } from "./RegionPanel";
import { clear, getSelection, setRegion } from "./selection";
import { CLASSES, makeMap, stubCanvas, stubSize, type CanvasStub } from "./testUtils";

const MAP = makeMap({
  x: [1000, 1100, 1200, 1300, 1400, 1500],
  y: [2000, 2100, 2200, 2300, 2400, 2500],
  value: [1, 2, 3, 4, Number.NaN, 6],
  line: [10, 10, 20, 20, 20, Number.NaN],
  clim: [1, 6],
  label: "M1 Median, layer 3",
});

let restoreSize: () => void;
let stub: CanvasStub;
beforeEach(() => {
  restoreSize = stubSize(300, 140);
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

const mask = (...on: number[]): Uint8Array => {
  const m = new Uint8Array(6);
  for (const i of on) m[i] = 1;
  return m;
};
const live = (): string => document.querySelector("[aria-live='polite']")?.textContent ?? "";

describe("RegionPanel", () => {
  it("explains what to do when there is no region, and still shows the distribution of all points", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    render(<RegionPanel map={MAP} />);
    await act(async () => undefined);
    expect(live()).toMatch(/No region selected\. Draw one on the map with the Lasso or Box tool, or select by value range/);
    expect(screen.getByRole("img", { name: /Histogram of M1 Median, layer 3/ })).toBeTruthy();
    expect((screen.getByRole("button", { name: "Clear region" }) as HTMLButtonElement).disabled).toBe(true);
    expect(errors).not.toHaveBeenCalled();
  });

  it("states count, lines, extent and min, median and max of the coloured quantity, and lists the bins", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    render(<RegionPanel map={MAP} />);
    act(() => setRegion(mask(1, 2, 3, 4, 5), 5, "lasso"));
    await act(async () => undefined);
    const t = live();
    expect(t).toMatch(/Region of 5 soundings on 2 lines \(1 without a line\) out of 6 on the map, selected by lasso\./);
    expect(t).toMatch(/Extent: x 1100 to 1500 m, y 2100 to 2500 m\./);
    expect(t).toMatch(/M1 Median, layer 3: minimum 2, median 3\.5, maximum 6, mean 3\.75\./);
    expect(t).toMatch(/1 of them have no value\./);
    expect(stub.ctx2d.fillRect).toHaveBeenCalled(); // "all" bars are filled
    expect(stub.ctx2d.strokeRect).toHaveBeenCalled(); // the region is outlined
    const rows = screen.getAllByRole("row");
    expect(rows).toHaveLength(21); // header + 20 bins
    const total = (col: number): number => rows.slice(1).reduce((a, r) => a + Number(r.querySelectorAll("td")[col]?.textContent), 0);
    expect([total(0), total(1)]).toEqual([4, 5]); // 4 usable region values; all 5 usable values of the map
    expect(screen.getByText("Bins")).toBeTruthy();
    expect(errors).not.toHaveBeenCalled();
  });

  it("selects by value range (inclusive, NaN excluded) with source 'range'", () => {
    render(<RegionPanel map={MAP} />);
    fireEvent.change(screen.getByLabelText("From (inclusive)"), { target: { value: "2" } });
    fireEvent.change(screen.getByLabelText("To (inclusive)"), { target: { value: "4" } });
    fireEvent.click(screen.getByRole("button", { name: "Select by value range" }));
    expect(getSelection().region).toMatchObject({ count: 3, source: "range" });
    expect(Array.from(getSelection().region?.mask ?? [])).toEqual([0, 1, 1, 1, 0, 0]);
    expect(live()).toMatch(/Region of 3 soundings on 2 lines/);
    fireEvent.click(screen.getByRole("button", { name: "Clear region" }));
    expect(getSelection().region).toBeUndefined();
  });

  it.each([
    ["", "3", "Enter both a lower and an upper value."],
    ["2", "", "Enter both a lower and an upper value."],
    ["5", "2", "The lower value must not exceed the upper value."],
    ["50", "60", "No sounding has a value from 50 to 60."],
    ["1e999", "3", "Enter both a lower and an upper value."], // a number input drops what is not a number
  ])("validates the range form: from %j to %j", (lo, hi, message) => {
    render(<RegionPanel map={MAP} />);
    fireEvent.change(screen.getByLabelText("From (inclusive)"), { target: { value: lo } });
    fireEvent.change(screen.getByLabelText("To (inclusive)"), { target: { value: hi } });
    fireEvent.click(screen.getByRole("button", { name: "Select by value range" }));
    expect(screen.getByRole("alert").textContent).toBe(message);
    expect(getSelection().region).toBeUndefined();
  });

  it("ignores a region of another size and bins a categorical map by class with names", async () => {
    render(<RegionPanel map={MAP} />);
    act(() => setRegion(new Uint8Array(3).fill(1), 3, "lasso"));
    expect(live()).toMatch(/No region selected/);
    cleanup();
    clear();
    const cat = makeMap({ x: [1, 2, 3, 4], y: [1, 2, 3, 4], value: [1, 3, 3, 8], line: [1, 1, 1, 1], classes: CLASSES, clim: [0.5, 8.5] });
    render(<RegionPanel map={cat} />);
    act(() => setRegion(Uint8Array.from([0, 1, 1, 1]), 3, "lasso"));
    await act(async () => undefined);
    expect(live()).not.toMatch(/minimum/); // class ids have no min or median
    const rows = screen.getAllByRole("row");
    expect(rows).toHaveLength(9);
    expect(rows[3]?.textContent).toMatch(/Till/);
    expect(rows[3]?.querySelectorAll("td")[0]?.textContent).toBe("2");
    expect(rows[3]?.querySelectorAll("td")[1]?.textContent).toBe("2");
  });
});
