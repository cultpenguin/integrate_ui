import { act, cleanup, render, screen, fireEvent } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MapView, prepareMap } from "./MapView";
import { clear, setFocus, setLine } from "./selection";
import { toScreen, type View } from "./viewMath";
import { makeMap, stubCanvas, stubSize, type CanvasStub } from "./testUtils";
import type { PointsRenderer } from "./webglPoints";

const W = 400;
const H = 300;
// 10 x 10 grid, 100 m apart; point id = 10 * row + col; line = row + 1
const grid = (n = 100) => ({
  x: Array.from({ length: n }, (_, i) => 5000 + (i % 10) * 100),
  y: Array.from({ length: n }, (_, i) => 7000 + Math.floor(i / 10) * 100),
  value: Array.from({ length: n }, (_, i) => i),
  line: Array.from({ length: n }, (_, i) => Math.floor(i / 10) + 1),
  clim: [0, 99] as [number, number],
});
const MAP = makeMap(grid());

function makeRenderer(): { factory: () => PointsRenderer; views: View[]; colours: Uint8Array[]; uploads: () => number } {
  const views: View[] = [];
  const colours: Uint8Array[] = [];
  let uploads = 0;
  return {
    views,
    colours,
    uploads: () => uploads,
    factory: () => ({
      kind: "webgl2",
      setData: vi.fn(),
      setColours: vi.fn((c: Uint8Array) => {
        uploads++;
        colours.push(Uint8Array.from(c));
      }),
      resize: vi.fn(),
      draw: vi.fn((v: View) => views.push({ ...v })),
      lastStride: () => 1,
      destroy: vi.fn(),
    }),
  };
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

const flush = async (): Promise<void> => {
  await act(async () => {
    await new Promise((r) => globalThis.setTimeout(r, 5));
  });
};
const spy = (name: string): ReturnType<typeof vi.fn> => stub.ctx2d[name] as ReturnType<typeof vi.fn>;
const calls = (name: string): unknown[][] => spy(name).mock.calls;
const clearCalls = (): void => {
  for (const n of ["moveTo", "lineTo", "arc", "fillText", "strokeText", "stroke", "beginPath"]) spy(n).mockClear();
};
function screenOf(map: typeof MAP, view: View, i: number): [number, number] {
  const p = prepareMap(map);
  return toScreen(view, p.wx[i] as number, p.wy[i] as number, W, H);
}
const has = (list: unknown[][], want: [number, number]): boolean =>
  list.some((c) => Math.abs((c[0] as number) - want[0]) < 1e-3 && Math.abs((c[1] as number) - want[1]) < 1e-3);

describe("the selected line on the map", () => {
  it("draws a polyline through the soundings of the line in file order, with a label, and says so in the text", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const r = makeRenderer();
    render(<MapView map={MAP} createRenderer={r.factory} />);
    await flush();
    clearCalls();
    act(() => setLine(4)); // points 30..39
    await flush();
    const view = r.views.at(-1) as View;
    expect(has(calls("moveTo"), screenOf(MAP, view, 30))).toBe(true);
    for (const i of [31, 35, 39]) expect(has(calls("lineTo"), screenOf(MAP, view, i))).toBe(true);
    expect(has(calls("lineTo"), screenOf(MAP, view, 40))).toBe(false); // the next line is not on it
    expect(calls("fillText").map((c) => c[0])).toContain("line 4");
    expect(screen.getByText(/Selected line 4 with 10 soundings is drawn on the map\./)).toBeTruthy();
    expect(errors).not.toHaveBeenCalled();
  });

  it("follows pan and zoom and is drawn in CSS pixels under dpr 2", async () => {
    vi.stubGlobal("devicePixelRatio", 2);
    const r = makeRenderer();
    render(<MapView map={MAP} createRenderer={r.factory} />);
    await flush();
    act(() => setLine(4));
    await flush();
    clearCalls();
    fireEvent.keyDown(screen.getByRole("application"), { key: "ArrowLeft" });
    fireEvent.keyDown(screen.getByRole("application"), { key: "+" });
    await flush();
    const view = r.views.at(-1) as View;
    expect(has(calls("moveTo"), screenOf(MAP, view, 30))).toBe(true);
    expect(calls("setTransform").some((c) => c[0] === 2)).toBe(true);
  });

  it("breaks the polyline where the line is revisited, and draws a ring for a single sounding", async () => {
    const g = grid();
    g.line = g.line.map((l, i) => (i === 33 || i === 34 ? 99 : l)); // line 4 now has a gap at 33 and 34
    const gapped = makeMap(g);
    const r = makeRenderer();
    render(<MapView map={gapped} createRenderer={r.factory} />);
    await flush();
    clearCalls();
    act(() => setLine(4));
    await flush();
    const view = r.views.at(-1) as View;
    const starts = calls("moveTo");
    expect(has(starts, screenOf(gapped, view, 30))).toBe(true);
    expect(has(starts, screenOf(gapped, view, 35))).toBe(true); // the second piece starts again with a moveTo
    expect(has(calls("lineTo"), screenOf(gapped, view, 33))).toBe(false);
    // a line of one sounding: a ring at its position
    const single = makeMap({ ...grid(3), line: [1, 2, 3] });
    cleanup();
    clear();
    const r2 = makeRenderer();
    render(<MapView map={single} createRenderer={r2.factory} />);
    await flush();
    clearCalls();
    act(() => setLine(2));
    await flush();
    const v2 = r2.views.at(-1) as View;
    const [sx, sy] = screenOf(single, v2, 1);
    expect(calls("arc").some((c) => Math.abs((c[0] as number) - sx) < 1e-3 && Math.abs((c[1] as number) - sy) < 1e-3)).toBe(true);
  });

  it("does not dim anything for a line, and a line or focus change redraws the overlay only (no colour upload)", async () => {
    const r = makeRenderer();
    render(<MapView map={MAP} createRenderer={r.factory} />);
    await flush();
    const uploads = r.uploads();
    act(() => setLine(4));
    await flush();
    act(() => setFocus(35, 4));
    await flush();
    act(() => setFocus(12, 2));
    await flush();
    fireEvent.keyDown(screen.getByRole("application"), { key: "+" });
    await flush();
    expect(r.uploads()).toBe(uploads);
    expect(Array.from(r.colours.at(-1) as Uint8Array).filter((_, i) => i % 4 === 3).every((a) => a === 255)).toBe(true);
  });

  it("selecting a line on 155,820 points uploads no colours and builds the line quickly", async () => {
    const n = 155_820;
    const big = makeMap({
      x: Array.from({ length: n }, (_, i) => 5000 + (i % 400) * 10),
      y: Array.from({ length: n }, (_, i) => 7000 + Math.floor(i / 400) * 10),
      value: Array.from({ length: n }, (_, i) => i % 97),
      line: Array.from({ length: n }, (_, i) => Math.floor(i / 400) + 1),
      clim: [0, 96],
    });
    const r = makeRenderer();
    render(<MapView map={big} createRenderer={r.factory} />);
    await flush();
    const uploads = r.uploads();
    const t0 = performance.now();
    act(() => setLine(100));
    await flush();
    const ms = performance.now() - t0;
    expect(r.uploads()).toBe(uploads);
    expect(screen.getByText(/Selected line 100 with 400 soundings is drawn on the map\./)).toBeTruthy();
    expect(ms).toBeLessThan(500);
  });
});

describe("the focus sounding on the map", () => {
  it("draws a ring of 14 px with a crosshair and the label 'sounding #N, line L', above the line", async () => {
    const r = makeRenderer();
    render(<MapView map={MAP} createRenderer={r.factory} />);
    await flush();
    clearCalls();
    act(() => setFocus(23, 3));
    await flush();
    const view = r.views.at(-1) as View;
    const [fx, fy] = screenOf(MAP, view, 23);
    const rings = calls("arc").filter((c) => Math.abs((c[0] as number) - fx) < 1e-3 && Math.abs((c[1] as number) - fy) < 1e-3);
    expect(rings.length).toBeGreaterThan(0);
    expect(rings.every((c) => c[2] === 7)).toBe(true); // constant screen size
    expect(has(calls("moveTo"), [fx + 9, fy])).toBe(true); // crosshair ticks outside the ring
    expect(has(calls("lineTo"), [fx, fy - 17])).toBe(true);
    const labels = calls("fillText").map((c) => c[0]);
    expect(labels).toContain("sounding #23, line 3");
    expect(labels.indexOf("line 3")).toBeLessThan(labels.indexOf("sounding #23, line 3")); // the line first, the focus above it
    expect(screen.getByText(/Selected line 3 with 10 soundings is drawn on the map\./)).toBeTruthy();
    expect(screen.getByText(/focus sounding #23 on line 3/)).toBeTruthy();
  });

  it("keeps the label inside the canvas near the right edge and flips it", async () => {
    const r = makeRenderer();
    render(<MapView map={MAP} createRenderer={r.factory} />);
    await flush();
    act(() => setFocus(99, 10)); // the last point of the grid: right and top of the fit
    await flush();
    const view = r.views.at(-1) as View;
    const [fx] = screenOf(MAP, view, 99);
    const label = calls("fillText").find((c) => c[0] === "sounding #99, line 10") as unknown[];
    const tw = "sounding #99, line 10".length * 6;
    expect(label[1] as number).toBeGreaterThanOrEqual(2);
    expect((label[1] as number) + tw).toBeLessThanOrEqual(W - 2);
    expect(label[1] as number).toBeLessThan(fx + 10 + tw); // inside the canvas either way
  });

  it("is not drawn while the sounding is outside the view", async () => {
    const r = makeRenderer();
    render(<MapView map={MAP} createRenderer={r.factory} />);
    await flush();
    act(() => setFocus(0, 1));
    await flush();
    for (let k = 0; k < 6; k++) fireEvent.keyDown(screen.getByRole("application"), { key: "+" });
    for (let k = 0; k < 6; k++) fireEvent.keyDown(screen.getByRole("application"), { key: "ArrowLeft" }); // away from point 0
    await flush();
    clearCalls();
    fireEvent.keyDown(screen.getByRole("application"), { key: "ArrowLeft" });
    await flush();
    const view = r.views.at(-1) as View;
    const [fx, fy] = screenOf(MAP, view, 0);
    expect(fx < 0 || fx > W || fy < 0 || fy > H).toBe(true);
    expect(calls("fillText").map((c) => c[0])).not.toContain("sounding #0, line 1");
    // F brings it back into view
    fireEvent.keyDown(screen.getByRole("application"), { key: "f" });
    await flush();
    expect(calls("fillText").map((c) => c[0])).toContain("sounding #0, line 1");
  });
});
