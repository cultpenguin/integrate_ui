import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NO_DATA, SECTION_MARGIN, SectionView, rasterSection, sectionIndices } from "./SectionView";
import { lutToRgba } from "./lut";
import { axisFromCentres, cellToPixel, pixelToCell } from "./sectionLayout";
import { clear, getSelection, setFocus, setRegion, subscriberCount } from "./selection";
import { makeSection, rampLut, stubCanvas, stubSize, type CanvasStub } from "./testUtils";

const W = 400;
const H = 320;
const PLOT_W = W - SECTION_MARGIN.left - SECTION_MARGIN.right;

const SECTION = makeSection({
  distance: [0, 10, 30, 40],
  soundingIndex: [100, 101, 102, 103],
  values: [
    [1, 2],
    [3, Number.NaN],
    [50, 60],
    [100, 200],
  ],
  z: [1, 5],
  clim: [1, 100],
  line: 7,
});

let restoreSize: () => void;
let stub: CanvasStub;
beforeEach(() => {
  restoreSize = stubSize(W, H);
  stub = stubCanvas(null);
  clear();
});
afterEach(() => {
  cleanup(); // unmount while the canvas stub is still in place
  restoreSize();
  stub.restore();
  clear();
  vi.restoreAllMocks();
});

const stage = (c: HTMLElement): HTMLElement => c.querySelector(".viz-stage") as HTMLElement;

describe("section pixel mapping", () => {
  it("a click x gives the sounding index and the focus marker maps back to the same column", () => {
    const axis = axisFromCentres(SECTION.distance, false);
    for (let i = 0; i < SECTION.n; i++) {
      const x = cellToPixel(axis, i, PLOT_W);
      expect(pixelToCell(axis, x, PLOT_W)).toBe(i);
      expect(SECTION.soundingIndex[i]).toBe(100 + i);
    }
  });

  it("rasterises columns by distance and rows by depth with the LUT, NaN as no data", () => {
    const xAxis = axisFromCentres(SECTION.distance, false);
    const yAxis = axisFromCentres(SECTION.meta.z as number[], true, 0);
    const idx = sectionIndices(SECTION);
    expect(idx[3]).toBe(NO_DATA);
    expect(idx[0]).toBe(0); // value 1 = clim low
    expect(idx[7]).toBe(255); // 200 is above clim high
    const lut = lutToRgba(rampLut());
    const w = 90; // 45 m -> 2 px per metre
    const h = 8; // depth 0..7: layer 0 owns 0..3 m, layer 1 owns 3..7 m
    const out = new Uint8ClampedArray(w * h * 4);
    rasterSection(idx, 2, xAxis, yAxis, lut, [9, 9, 9], w, h, out);
    const px = (x: number, y: number): number[] => Array.from(out.slice(4 * (y * w + x), 4 * (y * w + x) + 4));
    expect(px(2, 0)).toEqual([0, 255, 0, 255]); // sounding 0, layer 0
    expect(px(30, 7)).toEqual([9, 9, 9, 255]); // sounding 1 (x 10..25 m -> 5..20 px... centre 20 px), layer 1: NaN
    expect(px(80, 7)).toEqual([255, 0, 249, 255]); // last sounding, deepest layer: clamped to the top LUT entry
    expect(px(62, 0)[0]).toBeGreaterThan(100); // sounding 2 (value 50 on 1..100): about the middle of the ramp
  });
});

describe("SectionView", () => {
  it("draws the image with axes and a text summary", async () => {
    render(<SectionView section={SECTION} />);
    await act(async () => undefined);
    expect(stub.ctx2d.putImageData).toHaveBeenCalled();
    const labels = (stub.ctx2d.fillText as ReturnType<typeof vi.fn>).mock.calls.map((c) => c[0]);
    expect(labels).toContain("distance along the line (m)");
    expect(labels).toContain("depth (m)");
    expect(screen.getByText(/Section of line 7: 4 soundings, M1 Median, line 7\. No sounding is focused/)).toBeTruthy();
  });

  it("falls back to layer numbers and index positions when depths or distances are unusable", async () => {
    const odd = makeSection({
      distance: [5, 5, 5],
      soundingIndex: [1, 2, 3],
      values: [[1], [2], [3]],
      z: null,
    });
    render(<SectionView section={odd} />);
    await act(async () => undefined);
    const labels = (stub.ctx2d.fillText as ReturnType<typeof vi.fn>).mock.calls.map((c) => c[0]);
    expect(labels).toContain("sounding along the line");
    expect(labels).toContain("layer");
  });

  it("moves the focus to the clicked sounding of this line", () => {
    const { container } = render(<SectionView section={SECTION} />);
    const axis = axisFromCentres(SECTION.distance, false);
    const x = SECTION_MARGIN.left + cellToPixel(axis, 2, PLOT_W);
    fireEvent.click(stage(container), { clientX: x, clientY: SECTION_MARGIN.top + 20 });
    expect(getSelection()).toEqual({ line: 7, focus: 102 });
    expect(screen.getByText(/Focus: sounding #\u0031\u0030\u0032, position 3 of 4, 30 m along the line/)).toBeTruthy();
    fireEvent.click(stage(container), { clientX: 2, clientY: 50 }); // in the margin: ignored
    fireEvent.click(stage(container), { clientX: x, clientY: H - 5 }); // below the plot: ignored
    expect(getSelection().focus).toBe(102);
  });

  it("steps with the arrow keys, jumps with Home and End, clamps, and clears with Escape", () => {
    render(<SectionView section={SECTION} />);
    const app = screen.getByRole("application");
    expect(app.tabIndex).toBe(0);
    expect(app.getAttribute("aria-label")).toBe("Section of line 7");
    fireEvent.keyDown(app, { key: "ArrowRight" });
    expect(getSelection()).toEqual({ line: 7, focus: 100 });
    fireEvent.keyDown(app, { key: "ArrowRight" });
    expect(getSelection().focus).toBe(101);
    fireEvent.keyDown(app, { key: "ArrowRight", shiftKey: true });
    expect(getSelection().focus).toBe(103); // clamped to the last
    fireEvent.keyDown(app, { key: "ArrowRight" });
    expect(getSelection().focus).toBe(103);
    fireEvent.keyDown(app, { key: "Home" });
    expect(getSelection().focus).toBe(100);
    fireEvent.keyDown(app, { key: "ArrowLeft" });
    expect(getSelection().focus).toBe(100);
    fireEvent.keyDown(app, { key: "End" });
    expect(getSelection().focus).toBe(103);
    fireEvent.keyDown(app, { key: "a" });
    expect(getSelection().focus).toBe(103);
    fireEvent.keyDown(app, { key: "Escape" });
    expect(getSelection()).toEqual({ line: null, focus: null });
  });

  it("starts from the last sounding with ArrowLeft when nothing is focused, and says when the focus is elsewhere", () => {
    render(<SectionView section={SECTION} />);
    act(() => setFocus(999, 3));
    expect(screen.getByText(/The focused sounding #\u0039\u0039\u0039 is not on this line/)).toBeTruthy();
    fireEvent.keyDown(screen.getByRole("application"), { key: "ArrowLeft" });
    expect(getSelection()).toEqual({ line: 7, focus: 103 });
  });

  it("announces the focus through a polite live region", () => {
    render(<SectionView section={SECTION} />);
    expect(document.querySelector("[aria-live='polite']")?.textContent).toMatch(/Section of line 7/);
  });

  it("removes its listeners and subscription on unmount and does not touch the canvas afterwards", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const removed: string[] = [];
    const remove = globalThis.removeEventListener.bind(globalThis);
    vi.spyOn(globalThis, "removeEventListener").mockImplementation(((t: string, ...r: unknown[]) => {
      removed.push(t);
      return (remove as (...a: unknown[]) => void)(t, ...r);
    }) as typeof globalThis.removeEventListener);
    const { unmount } = render(<SectionView section={SECTION} />);
    await act(async () => undefined);
    unmount();
    expect(removed).toContain("resize");
    expect(subscriberCount()).toBe(0);
    const puts = (stub.ctx2d.putImageData as ReturnType<typeof vi.fn>).mock.calls.length;
    act(() => setFocus(101, 7));
    expect((stub.ctx2d.putImageData as ReturnType<typeof vi.fn>).mock.calls.length).toBe(puts);
    expect(errors).not.toHaveBeenCalled();
  });
});

describe("SectionView and the region", () => {
  // soundings 100..103 on the line; map points are file soundings * stride
  const mask = (n: number, ...on: number[]): Uint8Array => {
    const m = new Uint8Array(n);
    for (const i of on) m[i] = 1;
    return m;
  };

  it("marks the soundings of the line that are in the region and says how many (stride 1)", async () => {
    render(<SectionView section={SECTION} />);
    await act(async () => undefined);
    const strokes = (): number => (stub.ctx2d.stroke as ReturnType<typeof vi.fn>).mock.calls.length;
    const before = strokes();
    act(() => setRegion(mask(110, 101, 103, 5), 3, "lasso"));
    await act(async () => undefined);
    expect(screen.getByText(/2 of 4 soundings of this line are in the region \(marked at the top edge\)\./)).toBeTruthy();
    expect(strokes() - before).toBeGreaterThanOrEqual(4); // two ticks, each two-tone
  });

  it("maps map points to soundings with the stride of the map and says what could not be tested", async () => {
    render(<SectionView section={SECTION} mapStride={2} />);
    // soundings 100, 102 are on the map (points 50, 51); 101 and 103 are not
    act(() => setRegion(mask(60, 51), 1, "rect"));
    await act(async () => undefined);
    expect(screen.getByText(/1 of 4 soundings of this line are in the region \(marked at the top edge\); 2 of them are on the map and could be tested\./)).toBeTruthy();
  });

  it("says nothing about a region when there is none, and survives a mask that is too short", async () => {
    render(<SectionView section={SECTION} />);
    expect(document.querySelector("[aria-live='polite']")?.textContent).not.toMatch(/region/);
    act(() => setRegion(mask(3), 0, "range"));
    await act(async () => undefined);
    expect(screen.getByText(/0 of 4 soundings of this line are in the region/)).toBeTruthy();
  });
});
