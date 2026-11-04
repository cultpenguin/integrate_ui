import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NO_DATA, SECTION_MARGIN, SectionView, geometryOf, sectionHasXY, sectionIndices } from "./SectionView";
import { geometryPx, geometryPy, type SectionGeometry } from "./sectionLayout";
import { clear, getSelection, setFocus, setRegion, subscriberCount } from "./selection";
import { makeProfile, makeSection, stubCanvas, stubSize, type CanvasStub, type ProfileSpec } from "./testUtils";

const W = 400;
const H = 320;
const PLOT_W = W - SECTION_MARGIN.left - SECTION_MARGIN.right;
const PLOT_H = H - SECTION_MARGIN.top - SECTION_MARGIN.bottom;

// a flight line without ELEVATION (the depth fallback) and the same line with it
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
const ELEVATED = makeSection({
  distance: [0, 10, 30, 40],
  elevation: [20, 18, 15, 16],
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

// a drawn profile: easting runs against the distance order (sounding 9 is west of 7)
const PROFILE_SPEC: ProfileSpec = {
  distance: [0, 50, 400],
  x: [600200, 600100, 600900],
  y: [6100000, 6100010, 6100020],
  elevation: [21, 22, 25],
  soundingIndex: [7, 9, 30],
  offset: [12, 3.5, 80],
  values: [
    [10, 20],
    [30, 40],
    [50, 60],
  ],
  z: [0, 10],
  clim: [1, 100],
  buffer: 100,
  polylineLength: 812,
  nVertices: 3,
};
const PROFILE = makeProfile(PROFILE_SPEC);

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
const labels = (): unknown[] => (stub.ctx2d.fillText as ReturnType<typeof vi.fn>).mock.calls.map((c) => c[0]);
const summary = (): string => document.querySelector(".viz-summary")?.textContent ?? "";
/** Client x of the middle of shown column j. */
const columnX = (g: SectionGeometry, j: number): number =>
  SECTION_MARGIN.left + geometryPx(g, ((g.edges[j] as number) + (g.edges[j + 1] as number)) / 2, PLOT_W);

describe("section colour indices", () => {
  it("maps values through clim and the LUT, NaN as no data", () => {
    const idx = sectionIndices(SECTION);
    expect(idx[3]).toBe(NO_DATA);
    expect(idx[0]).toBe(0); // value 1 = clim low
    expect(idx[7]).toBe(255); // 200 is above clim high
  });
});

describe("SectionView of a flight line", () => {
  it("draws against elevation with titles, the vertical exaggeration and a text summary", async () => {
    render(<SectionView section={ELEVATED} />);
    await act(async () => undefined);
    expect(stub.ctx2d.putImageData).toHaveBeenCalled();
    expect(labels()).toContain("Distance along line 7 (m)");
    expect(labels()).toContain("Elevation (m)");
    expect(labels()).toContain("M1 Median, line 7"); // the title
    expect(labels().some((t) => typeof t === "string" && /^Vertical exaggeration about [0-9.]+×$/.test(t))).toBe(true);
    expect(document.querySelector(".viz-notice")).toBeNull();
    expect(summary()).toBe(
      "Section of line 7: 4 soundings, M1 Median, line 7, against elevation. x axis: distance along the line. 0 gaps wider than 100 m are blank. No sounding is focused.",
    );
  });

  it("uses depth and says so when ELEVATION is missing", async () => {
    render(<SectionView section={SECTION} />);
    await act(async () => undefined);
    expect(labels()).toContain("Depth (m)");
    expect(screen.getByRole("status").textContent).toBe("No ELEVATION for 4 of 4 soundings: depth below the surface is shown, not elevation.");
    expect(summary()).toMatch(/against elevation \(depth: no ELEVATION\)/);
  });

  it("paints the image against the terrain: above the surface transparent, the cells below it", async () => {
    render(<SectionView section={ELEVATED} />);
    await act(async () => undefined);
    const image = stub.ctx2d.images.at(-1) as { width: number; height: number; data: Uint8ClampedArray };
    expect([image.width, image.height]).toEqual([PLOT_W, PLOT_H]);
    const g = geometryOf(ELEVATED, "distance", 100);
    const alpha = (x: number, y: number): number => image.data[4 * (Math.round(y) * image.width + Math.round(x)) + 3] as number;
    // column 2 (30..40 m) runs from 15 m to 16 m: its top layer starts 1 m below
    const x = geometryPx(g, 35, PLOT_W);
    expect(alpha(x, geometryPy(g, 18, PLOT_H))).toBe(0); // above the ground
    expect(alpha(x, geometryPy(g, 13, PLOT_H))).toBe(255); // 2.5 m below it: layer 0
    expect(alpha(x, geometryPy(g, 6.5, PLOT_H))).toBe(0); // below the last layer (9 m)
  });

  it("falls back to layer numbers and index positions when depths or distances are unusable", async () => {
    const odd = makeSection({
      distance: [0, Number.NaN, 2],
      soundingIndex: [1, 2, 3],
      values: [[1], [2], [3]],
      z: null,
    });
    render(<SectionView section={odd} />);
    await act(async () => undefined);
    expect(labels()).toContain("Sounding along the line");
    expect(labels()).toContain("Layer");
    expect(screen.getByRole("status").textContent).toBe("Layer depths are unknown (no z in the PRIOR): one row per layer, not elevation.");
  });

  it("moves the focus to the clicked sounding of this line", () => {
    const { container } = render(<SectionView section={SECTION} />);
    const g = geometryOf(SECTION, "distance", 100);
    const x = columnX(g, 2);
    fireEvent.click(stage(container), { clientX: x, clientY: SECTION_MARGIN.top + 20 });
    expect(getSelection()).toEqual({ line: 7, focus: 102 });
    expect(summary()).toMatch(/Focus: sounding \u0023102, position 3 of 4, 30 m along the line\./);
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
    expect(summary()).toMatch(/The focused sounding \u0023999 is not on this line\./);
    fireEvent.keyDown(screen.getByRole("application"), { key: "ArrowLeft" });
    expect(getSelection()).toEqual({ line: 7, focus: 103 });
  });

  it("ignores an X or Y axis for a flight line (no positions yet) and draws distance", async () => {
    expect(sectionHasXY(SECTION)).toBe(false);
    render(<SectionView section={ELEVATED} xAxis="x" />);
    await act(async () => undefined);
    expect(labels()).toContain("Distance along line 7 (m)");
    expect(summary()).toMatch(/x axis: distance along the line\./);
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

describe("SectionView of a drawn profile", () => {
  it("labels the profile, its axis and the focus with the offset", async () => {
    render(<SectionView section={PROFILE} />);
    await act(async () => undefined);
    expect(sectionHasXY(PROFILE)).toBe(true);
    expect(screen.getByRole("application").getAttribute("aria-label")).toBe("Profile section, 3 points");
    expect(labels()).toContain("Distance along the profile (m)");
    expect(labels()).toContain("Elevation (m)");
    expect(summary()).toBe(
      "Profile of 3 soundings within 100 m of a 3-point line 812 m long, M1 Median, profile of 3 vertices, buffer 100 m, against elevation. " +
        "x axis: distance along the profile. 1 gap wider than 100 m is blank. No sounding is focused.",
    );
    act(() => setFocus(9, 4));
    expect(summary()).toMatch(/Focus: sounding #9, 50 m along, 3\.5 m off the profile, position 2 of 3\./);
    act(() => setFocus(55, 4));
    expect(summary()).toMatch(/The focused sounding #55 is not within the buffer\./);
  });

  it("sorts by easting: keys step in the shown order and a click stores the line from lineOf", () => {
    const lineOf = vi.fn((i: number) => (i === 9 ? 3 : 4));
    const { container } = render(<SectionView section={PROFILE} xAxis="x" lineOf={lineOf} />);
    const app = screen.getByRole("application");
    fireEvent.keyDown(app, { key: "Home" });
    expect(getSelection()).toEqual({ line: 3, focus: 9 }); // the westernmost
    fireEvent.keyDown(app, { key: "ArrowRight" });
    expect(getSelection().focus).toBe(7);
    fireEvent.keyDown(app, { key: "ArrowRight" });
    expect(getSelection().focus).toBe(30);
    expect(summary()).toMatch(/x axis: easting \(X\)\./);
    expect(summary()).toMatch(/position 3 of 3/);
    const g = geometryOf(PROFILE, "x", 100);
    fireEvent.click(stage(container), { clientX: columnX(g, 0), clientY: SECTION_MARGIN.top + 30 });
    expect(getSelection()).toEqual({ line: 3, focus: 9 });
  });

  it("stores the focus without a line when no lineOf is given", () => {
    render(<SectionView section={PROFILE} />);
    fireEvent.keyDown(screen.getByRole("application"), { key: "End" });
    expect(getSelection()).toEqual({ line: null, focus: 30 });
  });

  it("stores the profile's own line_id first, then lineOf, and never replaces a known line with null", () => {
    const withLines = makeProfile({ ...PROFILE_SPEC, lineId: [5, Number.NaN, Number.NaN] });
    const lineOf = vi.fn((i: number) => (i === 9 ? 3 : null));
    render(<SectionView section={withLines} lineOf={lineOf} />);
    const app = screen.getByRole("application");
    fireEvent.keyDown(app, { key: "Home" });
    expect(getSelection()).toEqual({ line: 5, focus: 7 }); // line_id of the array; lineOf not needed
    expect(lineOf).not.toHaveBeenCalledWith(7);
    fireEvent.keyDown(app, { key: "ArrowRight" });
    expect(getSelection()).toEqual({ line: 3, focus: 9 }); // no line_id: lineOf
    fireEvent.keyDown(app, { key: "ArrowRight" });
    expect(getSelection()).toEqual({ line: 3, focus: 30 }); // neither knows: the current line stays
  });

  it("labels the X axis in real easting (the body is relative to the origin)", async () => {
    render(<SectionView section={PROFILE} xAxis="x" />);
    await act(async () => undefined);
    expect(labels()).toContain("Easting X (m)");
    expect(labels()).toContain("601000");
    expect(labels()).not.toContain("1000");
  });

  it("does not focus anything on a click in a gap column", () => {
    const { container } = render(<SectionView section={PROFILE} />);
    const g = geometryOf(PROFILE, "distance", 100);
    expect(g.gap[1]).toBe(1);
    fireEvent.click(stage(container), { clientX: columnX(g, 1), clientY: SECTION_MARGIN.top + 30 });
    expect(getSelection().focus).toBeNull();
    fireEvent.click(stage(container), { clientX: columnX(g, 0), clientY: SECTION_MARGIN.top + 30 });
    expect(getSelection().focus).toBe(7);
  });

  it("blanks the gap columns of the active axis, and blanks none when the threshold is off", async () => {
    const { rerender } = render(<SectionView section={PROFILE} xAxis="y" />);
    await act(async () => undefined);
    expect(summary()).toMatch(/0 gaps wider than 100 m are blank\./); // northing steps are 10 m
    rerender(<SectionView section={PROFILE} gapThreshold={null} />);
    expect(summary()).toMatch(/Gaps are not blanked\./);
    rerender(<SectionView section={PROFILE} />);
    await act(async () => undefined);
    const image = stub.ctx2d.images.at(-1) as { width: number; data: Uint8ClampedArray };
    const g = geometryOf(PROFILE, "distance", 100);
    const at = (x: number, y: number): number => image.data[4 * (Math.round(geometryPy(g, y, PLOT_H)) * image.width + Math.round(geometryPx(g, x, PLOT_W))) + 3] as number;
    expect(at(25, 18)).toBe(255); // column 0 (0..50 m)
    expect(at(200, 18)).toBe(0); // column 1 (50..400 m) is a gap: transparent
  });

  it("reads out the hovered cell, else the focus", () => {
    const { container } = render(<SectionView section={PROFILE} />);
    const g = geometryOf(PROFILE, "distance", 100);
    // column 0, 3 m below the ground (layer 0)
    fireEvent.mouseMove(stage(container), {
      clientX: SECTION_MARGIN.left + geometryPx(g, 10, PLOT_W),
      clientY: SECTION_MARGIN.top + geometryPy(g, 21 + 0.2 * 1 - 3, PLOT_H),
    });
    expect(container.querySelector(".viz-readout")?.textContent).toBe(
      "Sounding #7, 0 m along the profile, 12 m off it, elevation 21 m, M1 Median, profile of 3 vertices, buffer 100 m 10",
    );
    fireEvent.mouseLeave(stage(container));
    expect(container.querySelector(".viz-readout")).toBeNull();
    act(() => setFocus(30, null));
    expect(container.querySelector(".viz-readout")?.textContent).toBe("Sounding #30, 400 m along the profile, 80 m off it, elevation 25 m");
  });

  it("hands the readout to onReadout instead of rendering it, so the parent can place it below the caption", () => {
    const onReadout = vi.fn();
    const { container } = render(<SectionView section={PROFILE} onReadout={onReadout} />);
    expect(onReadout).toHaveBeenLastCalledWith("");
    act(() => setFocus(30, null));
    expect(onReadout).toHaveBeenLastCalledWith("Sounding #30, 400 m along the profile, 80 m off it, elevation 25 m");
    expect(container.querySelector(".viz-readout")).toBeNull();
    const calls = onReadout.mock.calls.length;
    act(() => setFocus(30, null)); // the same text: not repeated
    expect(onReadout.mock.calls.length).toBe(calls);
  });

  it("says when there is no sounding within the buffer, and when there is only one", () => {
    const empty = makeProfile({ distance: [], soundingIndex: [], values: [], nLayers: 2, z: [0, 1], buffer: 50 });
    const { rerender } = render(<SectionView section={empty} />);
    expect(screen.getByRole("status").textContent).toBe(
      "No soundings within 50 m of the profile. Widen the buffer or draw the profile closer to the soundings.",
    );
    expect(screen.queryByRole("application")).toBeNull();
    rerender(<SectionView section={makeProfile({ ...PROFILE_SPEC, distance: [5], soundingIndex: [3], elevation: [10], values: [[1, 2]] })} />);
    expect(summary()).toMatch(/One sounding: drawn as a single column 1 m wide\./);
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

  it("counts the soundings of a profile in the region", async () => {
    render(<SectionView section={PROFILE} />);
    act(() => setRegion(mask(40, 9, 30), 2, "lasso"));
    await act(async () => undefined);
    expect(summary()).toMatch(/2 of 3 soundings of this profile are in the region/);
  });

  it("says nothing about a region when there is none, and survives a mask that is too short", async () => {
    render(<SectionView section={SECTION} />);
    expect(document.querySelector("[aria-live='polite']")?.textContent).not.toMatch(/region/);
    act(() => setRegion(mask(3), 0, "range"));
    await act(async () => undefined);
    expect(screen.getByText(/0 of 4 soundings of this line are in the region/)).toBeTruthy();
  });
});
