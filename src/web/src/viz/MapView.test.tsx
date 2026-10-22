import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MapView, pointOfSounding, prepareMap } from "./MapView";
import { clear, getSelection, setFocus, subscriberCount } from "./selection";
import { fitView, toScreen, type View } from "./viewMath";
import { makeMap, stubCanvas, stubSize, type CanvasStub } from "./testUtils";
import type { PointsRenderer } from "./webglPoints";

const W = 400;
const H = 300;

// Absolute UTM-like coordinates on purpose: the renderer must receive origin-subtracted ones.
const MAP = makeMap({
  x: [612_000, 612_100, 612_200, 612_300, 612_400],
  y: [6_234_000, 6_234_050, 6_234_100, 6_234_050, 6_234_000],
  value: [10, 20, Number.NaN, 40, 50],
  line: [1, 1, 1, 2, 2],
  clim: [10, 50],
});

interface Spy extends PointsRenderer {
  views: View[];
  data: { pos: Float32Array; rgba: Uint8Array }[];
  colours: Uint8Array[];
}

function makeRenderer(): { factory: () => PointsRenderer; get: () => Spy } {
  let spy: Spy | null = null;
  const factory = (): PointsRenderer => {
    const views: View[] = [];
    const data: Spy["data"] = [];
    const colours: Uint8Array[] = [];
    spy = {
      kind: "webgl2",
      views,
      data,
      colours,
      setData: vi.fn((pos: Float32Array, rgba: Uint8Array) => {
        data.push({ pos, rgba });
      }),
      setColours: vi.fn((rgba: Uint8Array) => {
        colours.push(Uint8Array.from(rgba));
      }),
      resize: vi.fn(),
      draw: vi.fn((v: View) => {
        views.push({ ...v });
      }),
      lastStride: () => 1,
      destroy: vi.fn(),
    };
    return spy;
  };
  return {
    factory,
    get: () => {
      if (spy === null) throw new Error("renderer not created");
      return spy;
    },
  };
}

class FakeResizeObserver {
  static live = 0;
  observe = (): void => {
    FakeResizeObserver.live++;
  };
  disconnect = (): void => {
    FakeResizeObserver.live--;
  };
}

let restoreSize: () => void;
let stub: CanvasStub;
beforeEach(() => {
  restoreSize = stubSize(W, H);
  stub = stubCanvas(null);
  FakeResizeObserver.live = 0;
  vi.stubGlobal("ResizeObserver", FakeResizeObserver);
  vi.stubGlobal("requestAnimationFrame", (cb: () => void) => globalThis.setTimeout(cb, 0));
  vi.stubGlobal("cancelAnimationFrame", (id: number) => globalThis.clearTimeout(id));
  clear();
});
afterEach(() => {
  cleanup(); // unmount while the canvas stub is still in place
  restoreSize();
  stub.restore();
  clear();
  vi.restoreAllMocks();
});

const flush = async (): Promise<void> => {
  await act(async () => {
    await new Promise((r) => globalThis.setTimeout(r, 5));
  });
};
const stageOf = (c: HTMLElement): HTMLElement => c.querySelector(".viz-stage") as HTMLElement;

function screenOf(index: number): [number, number] {
  const p = prepareMap(MAP);
  const v = fitView(p.bounds as NonNullable<typeof p.bounds>, W, H);
  return toScreen(v, p.wx[index] as number, p.wy[index] as number, W, H);
}

describe("MapView", () => {
  it("hands the renderer origin-subtracted coordinates and LUT colours", async () => {
    const r = makeRenderer();
    render(<MapView map={MAP} createRenderer={r.factory} />);
    await flush();
    const { pos } = r.get().data[0] as Spy["data"][number];
    expect(Array.from(pos.slice(0, 4))).toEqual([0, 0, 100, 50]);
    const colours = r.get().colours.at(-1) as Uint8Array;
    expect(Array.from(colours.slice(0, 4))).toEqual([0, 255, 0, 255]); // value 10 = clim low = LUT[0]
    expect(Array.from(colours.slice(16, 20))).toEqual([255, 0, 249, 255]); // value 50 = clim high = LUT[255]
    expect(r.get().views.length).toBeGreaterThan(0);
  });

  it("selects the nearest dot on click, with its line, and shows a text summary", async () => {
    const r = makeRenderer();
    const { container } = render(<MapView map={MAP} createRenderer={r.factory} />);
    await flush();
    const [x, y] = screenOf(3);
    fireEvent.pointerDown(stageOf(container), { clientX: x + 3, clientY: y - 2, pointerId: 1, button: 0 });
    fireEvent.pointerUp(stageOf(container), { clientX: x + 3, clientY: y - 2, pointerId: 1, button: 0 });
    expect(getSelection()).toEqual({ line: 2, focus: 3 });
    await flush();
    expect(screen.getByText(/focus sounding #3 on line 2, value 40/)).toBeTruthy();
    expect(screen.getByText(/Map of 5 soundings coloured by test value/)).toBeTruthy();
  });

  it("does not select when the click is far from every dot, and not when it was a drag", async () => {
    const r = makeRenderer();
    const { container } = render(<MapView map={MAP} createRenderer={r.factory} />);
    await flush();
    const stage = stageOf(container);
    fireEvent.pointerDown(stage, { clientX: 5, clientY: 5, pointerId: 1, button: 0 });
    fireEvent.pointerUp(stage, { clientX: 5, clientY: 5, pointerId: 1, button: 0 });
    expect(getSelection().focus).toBeNull();
    const [x, y] = screenOf(0);
    const before = r.get().views.at(-1) as View;
    fireEvent.pointerDown(stage, { clientX: x, clientY: y, pointerId: 1, button: 0 });
    fireEvent.pointerMove(stage, { clientX: x + 40, clientY: y + 10, pointerId: 1 });
    fireEvent.pointerUp(stage, { clientX: x + 40, clientY: y + 10, pointerId: 1, button: 0 });
    expect(getSelection().focus).toBeNull();
    await flush();
    const after = r.get().views.at(-1) as View;
    expect(after.cx).toBeLessThan(before.cx);
    expect(after.cy).toBeGreaterThan(before.cy);
    expect(after.scale).toBe(before.scale);
  });

  it("zooms with the wheel and with the keyboard, pans with arrows, refits with 0", async () => {
    const r = makeRenderer();
    const { container } = render(<MapView map={MAP} createRenderer={r.factory} />);
    await flush();
    const start = r.get().views.at(-1) as View;
    fireEvent.wheel(stageOf(container), { deltaY: -200, clientX: 100, clientY: 100 });
    await flush();
    const wheeled = r.get().views.at(-1) as View;
    expect(wheeled.scale).toBeGreaterThan(start.scale);
    const wrapper = screen.getByRole("application");
    fireEvent.keyDown(wrapper, { key: "+" });
    await flush();
    expect((r.get().views.at(-1) as View).scale).toBeCloseTo(wheeled.scale * 1.5, 9);
    fireEvent.keyDown(wrapper, { key: "-" });
    fireEvent.keyDown(wrapper, { key: "ArrowRight" });
    await flush();
    expect((r.get().views.at(-1) as View).cx).toBeGreaterThan(wheeled.cx);
    fireEvent.keyDown(wrapper, { key: "0" });
    await flush();
    expect(r.get().views.at(-1)).toEqual(start);
  });

  it("selects the sounding at the centre with Enter, centres on it with F, clears with Escape", async () => {
    const r = makeRenderer();
    render(<MapView map={MAP} createRenderer={r.factory} />);
    await flush();
    const wrapper = screen.getByRole("application");
    fireEvent.keyDown(wrapper, { key: "Enter" });
    expect(getSelection()).toEqual({ line: 1, focus: 2 }); // the centre of the extent is point 2 (value NaN: still a sounding)
    fireEvent.keyDown(wrapper, { key: "ArrowLeft" });
    fireEvent.keyDown(wrapper, { key: "f" });
    await flush();
    expect((r.get().views.at(-1) as View).cx).toBeCloseTo(100 * 2, 3);
    expect(screen.getByText(/focus sounding #2 on line 1, no data/)).toBeTruthy();
    fireEvent.keyDown(wrapper, { key: "Escape" });
    expect(getSelection().focus).toBeNull();
  });

  it("does not dim other lines when a line is selected (the line is drawn on the overlay instead)", async () => {
    const r = makeRenderer();
    render(<MapView map={MAP} createRenderer={r.factory} />);
    await flush();
    act(() => setFocus(3, 2));
    await flush();
    const alpha = (): (number | undefined)[] => Array.from({ length: 5 }, (_, i) => (r.get().colours.at(-1) as Uint8Array)[4 * i + 3]);
    expect(alpha()).toEqual([255, 255, 255, 255, 255]);
    act(() => setFocus(3, 99)); // a line that no point has
    await flush();
    expect(alpha()).toEqual([255, 255, 255, 255, 255]);
    expect(screen.getByText(/Selected line 99 has no sounding on this map\./)).toBeTruthy();
  });

  it("has a text alternative and a keyboard path", () => {
    const r = makeRenderer();
    render(<MapView map={MAP} createRenderer={r.factory} />);
    const app = screen.getByRole("application");
    expect(app.getAttribute("aria-label")).toBe("Map of soundings");
    expect(app.tabIndex).toBe(0);
    expect(app.getAttribute("aria-describedby")?.split(" ")).toHaveLength(2);
    expect(screen.getByText(/no sounding is focused/)).toBeTruthy();
    expect(screen.getByText(/Keys: \+ and -/)).toBeTruthy();
  });

  it("says so when it falls back to the 2D canvas, and when nothing can draw", async () => {
    const { unmount } = render(<MapView map={MAP} />); // real chooser; getContext("webgl2") is null
    await flush();
    expect(screen.getByRole("status").textContent).toMatch(/WebGL2 is not available/);
    expect(stub.ctx2d.putImageData).toHaveBeenCalled();
    unmount();
    stub.restore();
    stub = stubCanvas(null);
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    render(<MapView map={MAP} />);
    expect(screen.getByRole("status").textContent).toMatch(/cannot be drawn/);
  });

  it("removes every listener, observer and frame on unmount, and never updates state afterwards", async () => {
    const added: string[] = [];
    const removed: string[] = [];
    const add = EventTarget.prototype.addEventListener;
    const remove = EventTarget.prototype.removeEventListener;
    // React delegates its own events on the root and never removes them; only the view's own targets count.
    const ours = (t: EventTarget): boolean => (t instanceof HTMLElement && t.classList.contains("viz-stage"));
    const watched = new Set(["pointerdown", "pointermove", "pointerup", "pointercancel", "wheel", "resize"]);
    vi.spyOn(EventTarget.prototype, "addEventListener").mockImplementation(function (this: EventTarget, type: string, ...rest: unknown[]) {
      if (watched.has(type) && ours(this)) added.push(type);
      return (add as (...a: unknown[]) => void).call(this, type, ...rest);
    });
    vi.spyOn(EventTarget.prototype, "removeEventListener").mockImplementation(function (this: EventTarget, type: string, ...rest: unknown[]) {
      if (watched.has(type) && ours(this)) removed.push(type);
      return (remove as (...a: unknown[]) => void).call(this, type, ...rest);
    });
    const winAdd = globalThis.addEventListener.bind(globalThis);
    const winRemove = globalThis.removeEventListener.bind(globalThis);
    vi.spyOn(globalThis, "addEventListener").mockImplementation(((type: string, ...rest: unknown[]) => {
      if (type === "resize") added.push(type);
      return (winAdd as (...a: unknown[]) => void)(type, ...rest);
    }) as typeof globalThis.addEventListener);
    vi.spyOn(globalThis, "removeEventListener").mockImplementation(((type: string, ...rest: unknown[]) => {
      if (type === "resize") removed.push(type);
      return (winRemove as (...a: unknown[]) => void)(type, ...rest);
    }) as typeof globalThis.removeEventListener);
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const r = makeRenderer();
    const { unmount } = render(<MapView map={MAP} createRenderer={r.factory} />);
    await flush();
    expect(subscriberCount()).toBeGreaterThan(0);
    expect(FakeResizeObserver.live).toBe(1);
    const draws = (r.get().draw as ReturnType<typeof vi.fn>).mock.calls.length;
    fireEvent.wheel(screen.getByRole("application").querySelector(".viz-stage") as HTMLElement, { deltaY: -50 }); // schedules a frame
    unmount();
    expect(added.length).toBe(6);
    expect([...removed].sort()).toEqual([...added].sort());
    expect(FakeResizeObserver.live).toBe(0);
    expect(subscriberCount()).toBe(0);
    expect(r.get().destroy).toHaveBeenCalledTimes(1);
    act(() => setFocus(1, 1)); // the store changes after unmount
    await flush();
    expect((r.get().draw as ReturnType<typeof vi.fn>).mock.calls.length).toBe(draws);
    expect(errors).not.toHaveBeenCalled();
  });

  it("redraws after a context restore through the renderer hook", async () => {
    let hooks: { onRestore(): void } | null = null;
    const r = makeRenderer();
    render(
      <MapView
        map={MAP}
        createRenderer={(_host, h) => {
          hooks = h;
          return r.factory();
        }}
      />,
    );
    await flush();
    const n = (r.get().draw as ReturnType<typeof vi.fn>).mock.calls.length;
    act(() => (hooks as unknown as { onRestore(): void }).onRestore());
    await flush();
    expect((r.get().draw as ReturnType<typeof vi.fn>).mock.calls.length).toBe(n + 1);
  });

  it("tolerates NaN coordinates: they are neither drawn nor picked", async () => {
    const m = makeMap({ x: [0, Number.NaN, 100], y: [0, 5, 100], value: [1, 2, 3], line: [1, 1, 1], clim: [1, 3] });
    const r = makeRenderer();
    render(<MapView map={m} createRenderer={r.factory} />);
    await flush();
    const pos = (r.get().data[0] as Spy["data"][number]).pos;
    expect(pos[2]).toBe(Math.fround(1e20));
    fireEvent.keyDown(screen.getByRole("application"), { key: "Enter" });
    expect(getSelection().focus).not.toBe(1);
  });
});

describe("pointOfSounding", () => {
  it("maps file indices onto decimated points", () => {
    const m = makeMap({ x: [0, 1, 2], y: [0, 1, 2], value: [1, 2, 3], line: [1, 1, 1], stride: 4, nTotal: 12 });
    expect(pointOfSounding(m, 8)).toBe(2);
    expect(pointOfSounding(m, 9)).toBe(2);
    expect(pointOfSounding(m, 40)).toBe(-1);
    expect(pointOfSounding(m, null)).toBe(-1);
  });
});
