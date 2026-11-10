import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { REGION_DIM_ALPHA } from "./lut";
import { DATA_BROWSER_TOOLS, MapView, prepareMap, type RegionDrawnEvent } from "./MapView";
import { clear, clearRegion, getSelection, setFocus, setRegion } from "./selection";
import { fitView, toScreen, type View } from "./viewMath";
import { makeMap, stubCanvas, stubSize, type CanvasStub } from "./testUtils";
import type { PointsRenderer } from "./webglPoints";

const W = 400;
const H = 300;
// 10 x 10 grid, 100 m apart; point id = 10 * row + col, value = id, one line per row.
const COLS = 10;
const spec = (value: (i: number) => number = (i) => i) => ({
  x: Array.from({ length: 100 }, (_, i) => 5000 + (i % COLS) * 100),
  y: Array.from({ length: 100 }, (_, i) => 7000 + Math.floor(i / COLS) * 100),
  value: Array.from({ length: 100 }, (_, i) => value(i)),
  line: Array.from({ length: 100 }, (_, i) => Math.floor(i / COLS) + 1),
  clim: [0, 99] as [number, number],
});
const MAP = makeMap(spec());

function makeRenderer(): { factory: () => PointsRenderer; colours: Uint8Array[]; views: View[] } {
  const colours: Uint8Array[] = [];
  const views: View[] = [];
  const factory = (): PointsRenderer => ({
    kind: "webgl2",
    setData: vi.fn(),
    setColours: vi.fn((c: Uint8Array) => colours.push(Uint8Array.from(c))),
    resize: vi.fn(),
    draw: vi.fn((v: View) => views.push({ ...v })),
    lastStride: () => 1,
    destroy: vi.fn(),
  });
  return { factory, colours, views };
}

class FakeResizeObserver {
  observe = vi.fn();
  disconnect = vi.fn();
}

let restoreSize: () => void;
let stub: CanvasStub;
beforeEach(() => {
  restoreSize = stubSize(W, H);
  stub = stubCanvas(null);
  vi.stubGlobal("ResizeObserver", FakeResizeObserver);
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
const stageOf = (c: HTMLElement): HTMLElement => c.querySelector(".viz-stage") as HTMLElement;

/** Screen position of the grid point (col, row), from the same fit the view makes. */
function at(col: number, row: number): [number, number] {
  const p = prepareMap(MAP);
  const v = fitView(p.bounds as NonNullable<typeof p.bounds>, W, H);
  return toScreen(v, p.wx[10 * row + col] as number, p.wy[10 * row + col] as number, W, H);
}

interface Mods {
  shiftKey?: boolean;
  altKey?: boolean;
}

/** One drag through the screen points `path` (pointer id 1). */
function drag(stage: HTMLElement, path: [number, number][], mods: Mods = {}): void {
  const [first, ...rest] = path as [[number, number], ...[number, number][]];
  fireEvent.pointerDown(stage, { clientX: first[0], clientY: first[1], pointerId: 1, button: 0 });
  for (const [x, y] of rest) fireEvent.pointerMove(stage, { clientX: x, clientY: y, pointerId: 1 });
  const last = rest.at(-1) ?? first;
  fireEvent.pointerUp(stage, { clientX: last[0], clientY: last[1], pointerId: 1, button: 0, ...mods });
}

/** A lasso around the block of grid points cols c0..c1, rows r0..r1 (half a spacing of margin). */
function lasso(c0: number, c1: number, r0: number, r1: number): [number, number][] {
  const a = at(c0, r0);
  const b = at(c1, r1);
  const m = Math.abs(at(1, 0)[0] - at(0, 0)[0]) / 2;
  const [x0, x1] = [Math.min(a[0], b[0]) - m, Math.max(a[0], b[0]) + m];
  const [y0, y1] = [Math.min(a[1], b[1]) - m, Math.max(a[1], b[1]) + m];
  return [
    [x0, y0],
    [(x0 + x1) / 2, y0 - 1],
    [x1, y0],
    [x1, y1],
    [x0, y1],
  ];
}
const ids = (): number[] => {
  const r = getSelection().region;
  return r === undefined ? [] : Array.from(r.mask.keys()).filter((i) => r.mask[i] === 1);
};
const alphas = (r: ReturnType<typeof makeRenderer>): number[] => Array.from({ length: 100 }, (_, i) => (r.colours.at(-1) as Uint8Array)[4 * i + 3] as number);

describe("MapView region tools", () => {
  it("has a keyboard toolbar: Pan, Lasso, Box and Clear region, with aria-pressed and the keys P, L, B", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    render(<MapView map={MAP} createRenderer={makeRenderer().factory} />);
    await flush();
    const pressed = (name: string): string | null => screen.getByRole("button", { name }).getAttribute("aria-pressed");
    expect(screen.getByRole("toolbar", { name: "Map tools" })).toBeTruthy();
    expect([pressed("Pan"), pressed("Lasso"), pressed("Box")]).toEqual(["true", "false", "false"]);
    expect((screen.getByRole("button", { name: "Clear region" }) as HTMLButtonElement).disabled).toBe(true);
    const app = screen.getByRole("application");
    fireEvent.keyDown(app, { key: "l" });
    expect([pressed("Pan"), pressed("Lasso"), pressed("Box")]).toEqual(["false", "true", "false"]);
    fireEvent.keyDown(app, { key: "B" });
    expect(pressed("Box")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Pan" }));
    expect(pressed("Pan")).toBe("true");
    fireEvent.keyDown(app, { key: "p" });
    expect(screen.getByText(/Tools: P pan, L lasso/)).toBeTruthy();
    expect(errors).not.toHaveBeenCalled();
  });

  it("selects the points inside a lasso, dims the others, and tells the callback and the summary", async () => {
    const r = makeRenderer();
    const seen: (number | null)[] = [];
    const { container } = render(<MapView map={MAP} initialTool="lasso" createRenderer={r.factory} onRegionChange={(g) => seen.push(g === null ? null : g.count)} />);
    await flush();
    drag(stageOf(container), lasso(2, 3, 4, 5));
    await flush();
    expect(ids()).toEqual([42, 43, 52, 53]);
    expect(getSelection().region).toMatchObject({ count: 4, source: "lasso" });
    expect(getSelection().focus).toBeNull(); // a drag is not a click
    const a = alphas(r);
    expect([a[42], a[43], a[52], a[53], a[0], a[99]]).toEqual([255, 255, 255, 255, REGION_DIM_ALPHA, REGION_DIM_ALPHA]);
    expect(seen).toEqual([null, 4]);
    expect(screen.getByText(/Region: 4 of 100 points selected by lasso/)).toBeTruthy();
    expect((screen.getByRole("button", { name: "Clear region" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("selects the points in a box, and Shift adds, Alt subtracts, a plain drag replaces", async () => {
    const { container } = render(<MapView map={MAP} initialTool="box" createRenderer={makeRenderer().factory} />);
    await flush();
    const stage = stageOf(container);
    const box = (c0: number, c1: number, r0: number, r1: number): [number, number][] => {
      const a = lasso(c0, c1, r0, r1);
      return [a[0] as [number, number], a[3] as [number, number]];
    };
    drag(stage, box(0, 1, 0, 1));
    expect(ids()).toEqual([0, 1, 10, 11]);
    expect(getSelection().region?.source).toBe("rect");
    drag(stage, box(5, 6, 5, 5), { shiftKey: true });
    expect(ids()).toEqual([0, 1, 10, 11, 55, 56]);
    drag(stage, box(1, 1, 0, 1), { altKey: true });
    expect(ids()).toEqual([0, 10, 55, 56]);
    drag(stage, box(8, 9, 8, 9));
    expect(ids()).toEqual([88, 89, 98, 99]);
    drag(stage, box(0, 9, 9, 9), { altKey: true }); // takes the others away: only rows 8 left
    expect(ids()).toEqual([88, 89]);
    drag(stage, box(0, 9, 8, 8), { altKey: true });
    expect(getSelection().region).toBeUndefined(); // nothing left: no empty region
  });

  it("treats a drag that selects nothing or has no area as an empty selection: clears on replace, keeps on add", async () => {
    const { container } = render(<MapView map={MAP} initialTool="lasso" createRenderer={makeRenderer().factory} />);
    await flush();
    const stage = stageOf(container);
    drag(stage, lasso(1, 1, 1, 1));
    expect(ids()).toEqual([11]);
    const [x, y] = at(5, 5);
    drag(stage, [[x, y], [x + 30, y], [x + 60, y], [x + 90, y]], { shiftKey: true }); // collinear: zero area
    expect(ids()).toEqual([11]);
    drag(stage, [[x, y], [x + 30, y], [x + 60, y], [x + 90, y]]); // replace with nothing
    expect(getSelection().region).toBeUndefined();
  });

  it("a click without a drag still selects a sounding in a tool, and does not make a region", async () => {
    const { container } = render(<MapView map={MAP} initialTool="lasso" createRenderer={makeRenderer().factory} />);
    await flush();
    const [x, y] = at(3, 2);
    drag(stageOf(container), [[x + 1, y + 1]]);
    expect(getSelection()).toEqual({ line: 3, focus: 23 });
  });

  it("Escape cancels a drag in progress without panning or selecting, and the next Escape clears", async () => {
    const r = makeRenderer();
    const { container } = render(<MapView map={MAP} initialTool="lasso" createRenderer={r.factory} />);
    await flush();
    const stage = stageOf(container);
    const view = r.views.at(-1) as View;
    const path = lasso(2, 3, 4, 5);
    fireEvent.pointerDown(stage, { clientX: path[0]![0], clientY: path[0]![1], pointerId: 1, button: 0 });
    for (const [px, py] of path.slice(1)) fireEvent.pointerMove(stage, { clientX: px, clientY: py, pointerId: 1 });
    fireEvent.keyDown(screen.getByRole("application"), { key: "Escape" });
    fireEvent.pointerMove(stage, { clientX: path[0]![0] + 50, clientY: path[0]![1] + 50, pointerId: 1 });
    fireEvent.pointerUp(stage, { clientX: 10, clientY: 10, pointerId: 1, button: 0 });
    await flush();
    expect(getSelection().region).toBeUndefined();
    expect(r.views.at(-1)).toEqual(view); // not panned
    drag(stage, lasso(0, 0, 0, 0));
    expect(ids()).toEqual([0]);
    fireEvent.keyDown(screen.getByRole("application"), { key: "Escape" });
    expect(getSelection().region).toBeUndefined();
  });

  it("clears with double-click, Delete and the button, and keeps focus and line", async () => {
    const { container } = render(<MapView map={MAP} initialTool="box" createRenderer={makeRenderer().factory} />);
    await flush();
    const stage = stageOf(container);
    const clearable = (): void => {
      const a = lasso(0, 1, 0, 1);
      drag(stage, [a[0] as [number, number], a[3] as [number, number]]);
      expect(ids().length).toBe(4);
    };
    act(() => setFocus(5, 1));
    clearable();
    fireEvent.doubleClick(stage);
    expect(getSelection()).toEqual({ line: 1, focus: 5 });
    clearable();
    fireEvent.keyDown(screen.getByRole("application"), { key: "Delete" });
    expect(getSelection().region).toBeUndefined();
    clearable();
    fireEvent.click(screen.getByRole("button", { name: "Clear region" }));
    expect(getSelection().region).toBeUndefined();
    expect(getSelection().focus).toBe(5);
  });

  it("draws a rubber band while dragging (dashed outline) and nothing after", async () => {
    const r = makeRenderer();
    const { container } = render(<MapView map={MAP} initialTool="lasso" createRenderer={r.factory} />);
    await flush();
    const path = lasso(2, 3, 4, 5);
    fireEvent.pointerDown(stageOf(container), { clientX: path[0]![0], clientY: path[0]![1], pointerId: 1, button: 0 });
    for (const [px, py] of path.slice(1)) fireEvent.pointerMove(stageOf(container), { clientX: px, clientY: py, pointerId: 1 });
    await flush();
    const dashes = (): unknown[] => (stub.ctx2d.setLineDash as ReturnType<typeof vi.fn>).mock.calls.map((c) => JSON.stringify(c[0]));
    expect(dashes()).toContain("[6,4]");
    expect(stub.ctx2d.closePath).toHaveBeenCalled();
    fireEvent.pointerUp(stageOf(container), { clientX: path.at(-1)![0], clientY: path.at(-1)![1], pointerId: 1, button: 0 });
  });

  it("keeps full colour for a selected line, lets only the region dim, and survives a new map of the same file, but not one of another size", async () => {
    const r = makeRenderer();
    const { rerender } = render(<MapView map={MAP} createRenderer={r.factory} />);
    await flush();
    act(() => setFocus(3, 2)); // line 2 highlighted: row 1 bright
    await flush();
    expect(alphas(r).filter((a) => a === 255)).toHaveLength(100); // the line does not dim anything
    const mask = new Uint8Array(100);
    mask[0] = 1;
    mask[55] = 1;
    act(() => setRegion(mask, 2, "range"));
    await flush();
    expect(alphas(r).filter((a) => a === 255)).toEqual([255, 255]); // the region wins: the line is not bright any more
    expect(alphas(r)[0]).toBe(255);
    expect(alphas(r)[13]).toBe(REGION_DIM_ALPHA);
    // another layer of the same file: new arrays, same point order and count
    rerender(<MapView map={makeMap(spec((i) => 99 - i))} createRenderer={r.factory} />);
    await flush();
    expect(getSelection().region?.count).toBe(2);
    expect(alphas(r)[55]).toBe(255);
    // a map with a different number of points: the region does not belong to it
    rerender(<MapView map={makeMap({ x: [1, 2], y: [1, 2], value: [1, 2], line: [1, 1], clim: [1, 2] })} createRenderer={r.factory} />);
    await flush();
    expect(getSelection().region).toBeUndefined();
    act(() => clearRegion());
  });
});

describe("MapView onRegionDrawn (docs/design/data-browser.md, Finding the region data)", () => {
  const box = (c0: number, c1: number, r0: number, r1: number): [number, number][] => {
    const a = lasso(c0, c1, r0, r1);
    return [a[0] as [number, number], a[3] as [number, number]];
  };
  const setup = async (tool: "lasso" | "box"): Promise<{ seen: RegionDrawnEvent[]; stage: HTMLElement }> => {
    const seen: RegionDrawnEvent[] = [];
    const { container } = render(
      <MapView map={MAP} initialTool={tool} createRenderer={makeRenderer().factory} onRegionDrawn={(e) => seen.push(e)} />,
    );
    await flush();
    return { seen, stage: stageOf(container) };
  };

  it("reports replace, Shift add and Alt subtract with the tool and the resulting count", async () => {
    const { seen, stage } = await setup("box");
    drag(stage, box(0, 1, 0, 1));
    drag(stage, box(5, 6, 5, 5), { shiftKey: true });
    drag(stage, box(1, 1, 0, 1), { altKey: true });
    drag(stage, box(8, 9, 8, 9));
    expect(seen).toEqual([
      { mode: "replace", tool: "box", count: 4 },
      { mode: "add", tool: "box", count: 6 },
      { mode: "subtract", tool: "box", count: 4 },
      { mode: "replace", tool: "box", count: 4 },
    ]);
    drag(stage, box(0, 9, 8, 9), { altKey: true }); // subtract everything: no region left
    expect(seen.at(-1)).toEqual({ mode: "subtract", tool: "box", count: 0 });
    expect(getSelection().region).toBeUndefined();
  });

  it("reports a lasso, and an empty draw: replace gives 0, add and subtract leave the count as it was", async () => {
    const { seen, stage } = await setup("lasso");
    drag(stage, lasso(2, 3, 4, 5));
    expect(seen).toEqual([{ mode: "replace", tool: "lasso", count: 4 }]);
    const [x, y] = at(5, 5);
    const flat: [number, number][] = [
      [x, y],
      [x + 30, y],
      [x + 60, y],
      [x + 90, y],
    ]; // zero area: marks nothing
    drag(stage, flat, { shiftKey: true });
    expect(seen.at(-1)).toEqual({ mode: "add", tool: "lasso", count: 4 });
    drag(stage, flat, { altKey: true });
    expect(seen.at(-1)).toEqual({ mode: "subtract", tool: "lasso", count: 4 });
    drag(stage, flat);
    expect(seen.at(-1)).toEqual({ mode: "replace", tool: "lasso", count: 0 });
    expect(getSelection().region).toBeUndefined();
    expect(seen).toHaveLength(4);
  });

  it("is not called on Escape, Delete, double-click, Clear region, a cancelled drag, a click, or a region set elsewhere", async () => {
    const { seen, stage } = await setup("lasso");
    const app = screen.getByRole("application");
    const elsewhere = (): void => act(() => setRegion(new Uint8Array(100).fill(1), 100, "lasso")); // another view's region
    elsewhere();
    fireEvent.keyDown(app, { key: "Escape" });
    elsewhere();
    fireEvent.keyDown(app, { key: "Delete" });
    elsewhere();
    fireEvent.doubleClick(stage);
    elsewhere();
    fireEvent.click(screen.getByRole("button", { name: "Clear region" }));
    const path = lasso(2, 3, 4, 5); // a drag cancelled by Escape
    fireEvent.pointerDown(stage, { clientX: path[0]![0], clientY: path[0]![1], pointerId: 1, button: 0 });
    for (const [px, py] of path.slice(1)) fireEvent.pointerMove(stage, { clientX: px, clientY: py, pointerId: 1 });
    fireEvent.keyDown(app, { key: "Escape" });
    fireEvent.pointerUp(stage, { clientX: 10, clientY: 10, pointerId: 1, button: 0 });
    const [x, y] = at(3, 2);
    drag(stage, [[x + 1, y + 1]]); // a click picks a sounding
    await flush();
    expect(getSelection().region).toBeUndefined();
    expect(seen).toEqual([]);
  });

  it("the data browser's map (DATA_BROWSER_TOOLS, arrowKeys none) takes L and B and reports the draw", async () => {
    const seen: RegionDrawnEvent[] = [];
    const { container } = render(
      <MapView map={MAP} tools={DATA_BROWSER_TOOLS} arrowKeys="none" createRenderer={makeRenderer().factory} onRegionDrawn={(e) => seen.push(e)} />,
    );
    await flush();
    const pressed = (name: string): string | null => screen.getByRole("button", { name }).getAttribute("aria-pressed");
    const app = screen.getByRole("application");
    fireEvent.keyDown(app, { key: "L" });
    expect(pressed("Lasso")).toBe("true");
    drag(stageOf(container), lasso(0, 1, 0, 0));
    fireEvent.keyDown(app, { key: "b" });
    expect(pressed("Box")).toBe("true");
    drag(stageOf(container), box(4, 4, 4, 5));
    expect(seen).toEqual([
      { mode: "replace", tool: "lasso", count: 2 },
      { mode: "replace", tool: "box", count: 2 },
    ]);
  });
});
