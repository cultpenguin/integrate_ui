import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Colorbar } from "./Colorbar";
import { REGION_DIM_ALPHA } from "./lut";
import { MapView, prepareMap } from "./MapView";
import { RegionPanel } from "./RegionPanel";
import { clear, setFocus } from "./selection";
import { setDecisionRegion } from "./regionSelect";
import { toScreen, type View } from "./viewMath";
import { makeMap, stubCanvas, stubSize, type CanvasStub } from "./testUtils";
import type { PointsRenderer } from "./webglPoints";

const W = 400;
const H = 300;
const spec = {
  x: Array.from({ length: 100 }, (_, i) => 5000 + (i % 10) * 100),
  y: Array.from({ length: 100 }, (_, i) => 7000 + Math.floor(i / 10) * 100),
  value: Array.from({ length: 100 }, (_, i) => i / 99),
  line: Array.from({ length: 100 }, (_, i) => Math.floor(i / 10) + 1),
  clim: [0, 1] as [number, number],
  label: "P(M1 < 30 ohm.m, thickness > 10 m)",
};
const MAP = makeMap(spec);

// exterior ring around grid columns 2..5, rows 2..4 with a hole at the middle; absolute UTM like the backend sends
const OUTLINE = {
  rings: [
    [[5150, 7150], [5550, 7150], [5550, 7450], [5150, 7450], [5150, 7150]],
    [[5300, 7250], [5400, 7250], [5400, 7350], [5300, 7350], [5300, 7250]],
  ],
};

function makeRenderer(): { factory: () => PointsRenderer; views: View[]; colours: Uint8Array[] } {
  const views: View[] = [];
  const colours: Uint8Array[] = [];
  return {
    views,
    colours,
    factory: () => ({
      kind: "webgl2",
      setData: vi.fn(),
      setColours: vi.fn((c: Uint8Array) => colours.push(Uint8Array.from(c))),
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
const calls = (name: string): number[][] => (stub.ctx2d[name] as ReturnType<typeof vi.fn>).mock.calls as number[][];

/** Screen position of a data point under `view` (the map's own origin-subtracting arithmetic). */
function screenOf(view: View, x: number, y: number): [number, number] {
  const p = prepareMap(MAP);
  return toScreen(view, x - p.origin[0], y - p.origin[1], W, H);
}
const near = (call: number[] | undefined, want: [number, number]): void => {
  expect(call?.[0]).toBeCloseTo(want[0], 4);
  expect(call?.[1]).toBeCloseTo(want[1], 4);
};

describe("MapView outline and marker", () => {
  it("draws every ring (holes included) at the screen position of its data coordinates, two-tone", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const r = makeRenderer();
    render(<MapView map={MAP} outline={OUTLINE} createRenderer={r.factory} />);
    await flush();
    const view = r.views.at(-1) as View;
    const starts = calls("moveTo");
    near(starts.find((c) => Math.abs((c[0] as number) - screenOf(view, 5150, 7150)[0]) < 1e-3 && Math.abs((c[1] as number) - screenOf(view, 5150, 7150)[1]) < 1e-3), screenOf(view, 5150, 7150)); // exterior
    expect(starts.some((c) => Math.abs((c[0] as number) - screenOf(view, 5300, 7250)[0]) < 1e-3 && Math.abs((c[1] as number) - screenOf(view, 5300, 7250)[1]) < 1e-3)).toBe(true); // hole
    expect(calls("closePath").length).toBeGreaterThanOrEqual(2); // each ring is closed
    expect(calls("stroke").length).toBeGreaterThanOrEqual(2); // two strokes (halo and line) per drawing
    expect(errors).not.toHaveBeenCalled();
  });

  it("follows pan and zoom, and draws in CSS pixels under a device pixel ratio of 2", async () => {
    vi.stubGlobal("devicePixelRatio", 2);
    const r = makeRenderer();
    render(<MapView map={MAP} outline={OUTLINE} createRenderer={r.factory} />);
    await flush();
    expect(calls("setTransform").some((c) => c[0] === 2 && c[3] === 2)).toBe(true); // the overlay is scaled by dpr, coordinates stay CSS px
    const before = r.views.at(-1) as View;
    spy("moveTo").mockClear();
    fireEvent.keyDown(screen.getByRole("application"), { key: "ArrowRight" });
    fireEvent.keyDown(screen.getByRole("application"), { key: "+" });
    await flush();
    const after = r.views.at(-1) as View;
    expect(after.scale).toBeGreaterThan(before.scale);
    expect(after.cx).not.toBe(before.cx);
    const want = screenOf(after, 5150, 7150);
    expect(calls("moveTo").some((c) => Math.abs((c[0] as number) - want[0]) < 1e-3 && Math.abs((c[1] as number) - want[1]) < 1e-3)).toBe(true);
  });

  it("draws the seed as a cross at its data position, and nothing when both are absent or the marker is not finite", async () => {
    const r = makeRenderer();
    const { rerender } = render(<MapView map={MAP} marker={{ x: 5450, y: 7250 }} createRenderer={r.factory} />);
    await flush();
    const view = r.views.at(-1) as View;
    const [sx, sy] = screenOf(view, 5450, 7250);
    const arms = calls("moveTo").filter((c) => Math.abs((c[0] as number) - sx) < 20 && Math.abs((c[1] as number) - sy) < 20);
    expect(arms.length).toBeGreaterThanOrEqual(2); // horizontal and vertical arm
    expect(arms.some((c) => Math.abs((c[1] as number) - sy) < 1e-3)).toBe(true);
    expect(arms.some((c) => Math.abs((c[0] as number) - sx) < 1e-3)).toBe(true);
    // replaced by another position: redrawn there
    spy("moveTo").mockClear();
    rerender(<MapView map={MAP} marker={{ x: 5050, y: 7050 }} createRenderer={r.factory} />);
    await flush();
    const [nx] = screenOf(view, 5050, 7050);
    expect(calls("moveTo").some((c) => Math.abs((c[0] as number) - nx) < 20)).toBe(true);
    spy("moveTo").mockClear();
    spy("lineTo").mockClear();
    rerender(<MapView map={MAP} marker={{ x: Number.NaN, y: 1 }} outline={null} createRenderer={r.factory} />);
    await flush();
    expect(calls("moveTo").some((c) => Math.abs((c[0] as number) - sx) < 20)).toBe(false);
  });

  it("redraws when the outline changes and removes it when set to null", async () => {
    const r = makeRenderer();
    const { rerender } = render(<MapView map={MAP} createRenderer={r.factory} />);
    await flush();
    expect(calls("closePath")).toHaveLength(0);
    rerender(<MapView map={MAP} outline={OUTLINE} createRenderer={r.factory} />);
    await flush();
    expect(calls("closePath").length).toBeGreaterThanOrEqual(2);
    const n = calls("closePath").length;
    rerender(<MapView map={MAP} outline={null} createRenderer={r.factory} />);
    await flush();
    spy("closePath").mockClear();
    fireEvent.keyDown(screen.getByRole("application"), { key: "+" });
    await flush();
    expect(calls("closePath")).toHaveLength(0);
    expect(n).toBeGreaterThan(0);
  });
});

describe("a job's probability map through the same path", () => {
  it("colours P with clim [0, 1] from the LUT, and the summary names the map by its label", async () => {
    const r = makeRenderer();
    render(<MapView map={MAP} createRenderer={r.factory} />);
    await flush();
    const colours = r.colours.at(-1) as Uint8Array;
    expect(Array.from(colours.slice(0, 4))).toEqual([0, 255, 0, 255]); // P = 0: LUT[0]
    expect(Array.from(colours.slice(4 * 99, 4 * 99 + 4))).toEqual([255, 0, 249, 255]); // P = 1: LUT[255]
    act(() => setFocus(50, 6));
    await flush();
    expect(screen.getByText(/Map of 100 soundings coloured by P\(M1 < 30 ohm\.m, thickness > 10 m\); focus sounding #50 on line 6, value 0\.505/)).toBeTruthy();
    render(<Colorbar meta={MAP.meta} />);
    expect(screen.getByText("P(M1 < 30 ohm.m, thickness > 10 m)", { selector: ".viz-colourbar__label" })).toBeTruthy();
    expect(screen.getByRole("img", { name: /Colour scale for P\(.*\): 0 to 1, linear/ })).toBeTruthy();
  });
});

describe("a decision region on the map", () => {
  it("dims everything outside the coherent area and says so in the summary and the panel", async () => {
    const r = makeRenderer();
    render(
      <>
        <MapView map={MAP} createRenderer={r.factory} />
        <RegionPanel map={MAP} />
      </>,
    );
    await flush();
    const file = new Uint8Array(100);
    for (const i of [22, 23, 32, 33]) file[i] = 1;
    act(() => {
      setDecisionRegion(file, { stride: MAP.meta.stride, nTotal: MAP.meta.nTotal }, MAP.n);
    });
    await flush();
    const alpha = (i: number): number => (r.colours.at(-1) as Uint8Array)[4 * i + 3] as number;
    expect([alpha(22), alpha(33), alpha(0), alpha(99)]).toEqual([255, 255, REGION_DIM_ALPHA, REGION_DIM_ALPHA]);
    expect(screen.getByText(/Region: 4 of 100 points selected by coherent area from the decision/)).toBeTruthy();
    const live = Array.from(document.querySelectorAll("[aria-live='polite']"), (e) => e.textContent ?? "");
    expect(live.some((t) => /selected by coherent area from the decision/.test(t))).toBe(true);
  });
});
