// The map's Profile tool (docs/design/explore-profile.md §2): pointer and keyboard paths, the purpose line, drawing.
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DATA_BROWSER_TOOLS, MAP_TOOL_PURPOSE, MapView, PROFILE_TOO_FEW, prepareMap, type MapTool } from "./MapView";
import { clear, getSelection, setFocus, setProfile, setRegion } from "./selection";
import { fitView, panBy, toScreen } from "./viewMath";
import { makeMap, stubCanvas, stubSize, type CanvasStub } from "./testUtils";
import type { PointsRenderer } from "./webglPoints";
import { createMapToolControl, useMapToolControl } from "./mapTool";
import { RegionPanel } from "./RegionPanel";

const W = 400;
const H = 300;
// 10 x 10 grid, 100 m apart, origin (5000, 7000); one line per row
const MAP = makeMap({
  x: Array.from({ length: 100 }, (_, i) => 5000 + (i % 10) * 100),
  y: Array.from({ length: 100 }, (_, i) => 7000 + Math.floor(i / 10) * 100),
  value: Array.from({ length: 100 }, (_, i) => i),
  line: Array.from({ length: 100 }, (_, i) => Math.floor(i / 10) + 1),
  clim: [0, 99],
});

/** A view's own purpose lines (the data browser passes its own, `project/regionPanel.ts`). */
const VIEW_PURPOSE: Readonly<Partial<Record<MapTool, string>>> = {
  pan: "Pan: drag to move, wheel to zoom. Click a dot to see its data.",
  lasso: "Lasso: select soundings to plot all their data. Drag a free shape; the data appear below the map.",
  box: "Box: select soundings to plot all their data. Drag a rectangle; the data appear below the map.",
};

const renderer = (): PointsRenderer => ({
  kind: "webgl2",
  setData: vi.fn(),
  setColours: vi.fn(),
  resize: vi.fn(),
  draw: vi.fn(),
  lastStride: () => 1,
  destroy: vi.fn(),
});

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
const app = (): HTMLElement => screen.getByRole("application");
const key = (k: string, extra: Record<string, unknown> = {}): void => {
  fireEvent.keyDown(app(), { key: k, ...extra });
};
const purpose = (): string => screen.getByTestId("map-tool-purpose").textContent ?? "";
const pressed = (name: string): string | null => screen.getByRole("button", { name }).getAttribute("aria-pressed");

const FIT = (() => {
  const p = prepareMap(MAP);
  return fitView(p.bounds as NonNullable<typeof p.bounds>, W, H);
})();
/** Screen position of the grid point (col, row). */
const at = (col: number, row: number): [number, number] => toScreen(FIT, col * 100, row * 100, W, H);

function click(stage: HTMLElement, [x, y]: [number, number]): void {
  fireEvent.pointerDown(stage, { clientX: x, clientY: y, pointerId: 1, button: 0 });
  fireEvent.pointerUp(stage, { clientX: x, clientY: y, pointerId: 1, button: 0 });
}

const near = (got: readonly (readonly [number, number])[] | undefined, want: [number, number][]): void => {
  expect(got?.length).toBe(want.length);
  want.forEach(([x, y], i) => {
    expect((got?.[i] as readonly [number, number])[0]).toBeCloseTo(x, 3);
    expect((got?.[i] as readonly [number, number])[1]).toBeCloseTo(y, 3);
  });
};

describe("MapView toolbar and purpose line", () => {
  it("takes per-view purpose lines; a tool left out keeps the default", async () => {
    render(<MapView map={MAP} createRenderer={renderer} toolPurpose={VIEW_PURPOSE} />);
    await flush();
    expect(purpose()).toBe("Pan: drag to move, wheel to zoom. Click a dot to see its data.");
    key("L");
    expect(purpose()).toBe("Lasso: select soundings to plot all their data. Drag a free shape; the data appear below the map.");
    key("B");
    expect(purpose()).toBe("Box: select soundings to plot all their data. Drag a rectangle; the data appear below the map.");
    expect(screen.getByRole("button", { name: "Box" }).getAttribute("title")).toBe(VIEW_PURPOSE.box);
    expect(screen.getByRole("button", { name: "Profile" }).getAttribute("title")).toBe(MAP_TOOL_PURPOSE.profile);
    key("D");
    expect(purpose()).toBe(MAP_TOOL_PURPOSE.profile);
  });

  it("offers only the tools it is given: no button, and the hidden tool's key does nothing", async () => {
    render(<MapView map={MAP} createRenderer={renderer} tools={DATA_BROWSER_TOOLS} toolPurpose={VIEW_PURPOSE} />);
    await flush();
    expect(DATA_BROWSER_TOOLS).toEqual(["pan", "lasso", "box"]);
    const toolbar = screen.getByRole("toolbar", { name: "Map tools" });
    expect([...toolbar.querySelectorAll("button")].map((b) => b.textContent)).toEqual(["Pan", "Lasso", "Box", "Clear region"]);
    key("L");
    expect(pressed("Lasso")).toBe("true");
    key("D"); // the Profile tool is not offered
    expect(pressed("Lasso")).toBe("true");
    expect(purpose()).toBe(VIEW_PURPOSE.lasso);
    expect(screen.queryByRole("button", { name: "Profile" })).toBeNull();
    key(" "); // Space adds no vertex: there is no profile being drawn
    key("Enter");
    expect(getSelection().profile).toBeUndefined();
    expect(screen.queryByText(/D draw a profile/)).toBeNull();
    expect(screen.getByText(/Tools: P pan, L lasso \(drag a free shape\), B box \(drag a rectangle\); a drag in the lasso or box replaces the region/)).toBeTruthy();
  });

  it("shows Clear profile without the Profile tool only while a profile is set (from another view)", async () => {
    render(<MapView map={MAP} createRenderer={renderer} tools={DATA_BROWSER_TOOLS} />);
    await flush();
    expect(screen.queryByRole("button", { name: "Clear profile" })).toBeNull();
    act(() =>
      setProfile(
        [
          [5000, 7000],
          [5500, 7000],
        ],
        50,
      ),
    );
    expect((screen.getByRole("button", { name: "Clear profile" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("starts on the first offered tool when the initial tool is not offered", async () => {
    render(<MapView map={MAP} createRenderer={renderer} tools={["lasso", "box"]} initialTool="profile" />);
    await flush();
    expect(pressed("Lasso")).toBe("true");
    key("P"); // Pan is not offered either
    expect(pressed("Lasso")).toBe("true");
    expect(screen.getByText(/Tools: L lasso \(drag a free shape\), B box \(drag a rectangle\); a drag in the lasso or box/)).toBeTruthy();
  });

  it("has Pan, Lasso, Box, Profile, Clear region and Clear profile, with one purpose line per tool", async () => {
    render(<MapView map={MAP} createRenderer={renderer} />);
    await flush();
    expect(screen.getByRole("toolbar", { name: "Map tools" })).toBeTruthy();
    expect([pressed("Pan"), pressed("Lasso"), pressed("Box"), pressed("Profile")]).toEqual(["true", "false", "false", "false"]);
    expect((screen.getByRole("button", { name: "Clear region" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "Clear profile" }) as HTMLButtonElement).disabled).toBe(true);
    expect(purpose()).toBe(MAP_TOOL_PURPOSE.pan);
    expect(screen.getByTestId("map-tool-purpose").getAttribute("aria-live")).toBe("polite");
    for (const [name, tool] of [["Pan", "pan"], ["Lasso", "lasso"], ["Box", "box"], ["Profile", "profile"]] as const) {
      expect(screen.getByRole("button", { name }).getAttribute("title")).toBe(MAP_TOOL_PURPOSE[tool]);
    }
    expect(screen.getByRole("button", { name: "Profile" }).getAttribute("aria-keyshortcuts")).toBe("D");
    key("d");
    expect(pressed("Profile")).toBe("true");
    expect(purpose()).toBe(
      "Profile: click to add points, double-click or Enter to finish, Backspace removes the last point, Escape cancels. The section shows every sounding within the buffer of the line.",
    );
    key("L");
    expect(purpose()).toBe(MAP_TOOL_PURPOSE.lasso);
    expect(screen.getByText(/D draw a profile \(Space adds a point at the centre, Enter finishes, Backspace removes the last point, Escape cancels\)/)).toBeTruthy();
  });
});

describe("MapView Profile tool", () => {
  it("adds a vertex per click (no focus), skips the second click of a double-click, and finishes on double-click", async () => {
    const { container } = render(<MapView map={MAP} createRenderer={renderer} />);
    await flush();
    key("D");
    const stage = stageOf(container);
    click(stage, at(0, 0));
    click(stage, at(5, 0));
    click(stage, at(5, 5));
    click(stage, at(5, 5)); // the second click of a double-click: the same place
    expect(getSelection().focus).toBeNull(); // a click in this tool does not focus
    expect(getSelection().profile).toBeUndefined();
    expect(screen.getByText(/Drawing a profile: 3 points\./)).toBeTruthy();
    fireEvent.doubleClick(stage);
    near(getSelection().profile?.polyline, [
      [5000, 7000],
      [5500, 7000],
      [5500, 7500],
    ]);
    expect(getSelection().profile?.buffer).toBe(100);
    expect(pressed("Pan")).toBe("true"); // back to Pan after finishing
    expect(screen.queryByText(/Drawing a profile/)).toBeNull();
    expect(screen.getByText(/Profile of 3 points, 1000 m long, buffer 100 m, is drawn with its corridor\./)).toBeTruthy();
    expect((screen.getByRole("button", { name: "Clear profile" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("draws the profile from the keyboard: arrows pan, Space adds at the centre, Enter finishes", async () => {
    render(<MapView map={MAP} createRenderer={renderer} />);
    await flush();
    key("d");
    key(" ");
    key("ArrowRight");
    key("ArrowUp");
    key(" ");
    key(" ", { repeat: true }); // a held key adds nothing more
    expect(screen.getByText(/Drawing a profile: 2 points\./)).toBeTruthy();
    key("Enter");
    const moved = panBy(panBy(FIT, -W * 0.15, 0), 0, H * 0.15);
    near(getSelection().profile?.polyline, [
      [5000 + FIT.cx, 7000 + FIT.cy],
      [5000 + moved.cx, 7000 + moved.cy],
    ]);
    expect(pressed("Pan")).toBe("true");
  });

  it("asks for two points when Enter comes too early; Backspace removes the last point and leaves the region alone", async () => {
    render(<MapView map={MAP} createRenderer={renderer} />);
    await flush();
    const mask = new Uint8Array(100);
    mask[3] = 1;
    act(() => setRegion(mask, 1, "lasso"));
    key("d");
    key("Enter");
    expect(purpose()).toBe(`${MAP_TOOL_PURPOSE.profile} ${PROFILE_TOO_FEW}`);
    key(" ");
    expect(purpose()).toBe(MAP_TOOL_PURPOSE.profile); // a new point clears the request
    key("ArrowRight");
    key(" ");
    key("Backspace");
    expect(getSelection().region?.count).toBe(1);
    expect(screen.getByText(/Drawing a profile: 1 point\./)).toBeTruthy();
    key("Enter");
    expect(getSelection().profile).toBeUndefined();
    expect(purpose()).toMatch(/Add at least two points\.$/);
    expect(pressed("Profile")).toBe("true");
    key("Backspace");
    key("Backspace"); // nothing left: harmless
    expect(screen.queryByText(/Drawing a profile/)).toBeNull();
    expect(getSelection().region?.count).toBe(1);
  });

  it("Escape cancels the drawing and keeps the earlier profile; the next Escape clears the selection", async () => {
    render(<MapView map={MAP} createRenderer={renderer} />);
    await flush();
    act(() => {
      setFocus(5, 1);
      setProfile(
        [
          [5000, 7000],
          [5900, 7900],
        ],
        250,
      );
    });
    const earlier = getSelection().profile;
    key("d");
    key(" ");
    key("ArrowRight");
    key(" ");
    key("Escape");
    expect(getSelection().profile).toBe(earlier);
    expect(screen.queryByText(/Drawing a profile/)).toBeNull();
    expect(pressed("Profile")).toBe("true");
    // a new profile replaces the old one and keeps its buffer
    key(" ");
    key("ArrowDown");
    key(" ");
    key("Enter");
    expect(getSelection().profile).not.toBe(earlier);
    expect(getSelection().profile?.buffer).toBe(250);
    expect(getSelection().focus).toBe(5);
    key("Escape");
    expect(getSelection()).toEqual({ line: null, focus: null });
  });

  it("switching tool drops the drawing; Space does nothing in other tools", async () => {
    render(<MapView map={MAP} createRenderer={renderer} />);
    await flush();
    key(" ");
    expect(screen.queryByText(/Drawing a profile/)).toBeNull();
    key("d");
    key(" ");
    key("p");
    expect(screen.queryByText(/Drawing a profile/)).toBeNull();
    key("d");
    key("Enter");
    expect(getSelection().profile).toBeUndefined();
  });

  it("draws the corridor, the vertices, the labels and the outlined soundings, and hides the line highlight", async () => {
    const { rerender } = render(<MapView map={MAP} createRenderer={renderer} />);
    await flush();
    act(() => setFocus(5, 1)); // line 1 is highlighted
    await flush();
    const texts = (): unknown[] => (stub.ctx2d.fillText as ReturnType<typeof vi.fn>).mock.calls.map((c) => c[0]);
    expect(texts()).toContain("line 1");
    (stub.ctx2d.fillText as ReturnType<typeof vi.fn>).mockClear();
    const arcs = (): number => (stub.ctx2d.arc as ReturnType<typeof vi.fn>).mock.calls.length;
    act(() =>
      setProfile(
        [
          [5000, 7000],
          [5300, 7400],
          [5900, 7400],
        ],
        100,
      ),
    );
    rerender(<MapView map={MAP} createRenderer={renderer} profilePoints={{ n: 2, x: [5000, 5300], y: [7000, 7400] }} />);
    const before = arcs();
    await flush();
    expect(texts()).toContain("0 m");
    expect(texts()).toContain("1100 m"); // 500 m + 600 m
    expect(texts()).not.toContain("line 1"); // no line highlight while a profile is set
    expect(stub.ctx2d.drawImage).toHaveBeenCalled(); // the dashed corridor outline
    expect(stub.ctx2d.fillRect).toHaveBeenCalledTimes(3); // the vertices
    expect(arcs() - before).toBeGreaterThanOrEqual(2 + 2 * 2); // the two outlined soundings, two caps per capsule
    fireEvent.click(screen.getByRole("button", { name: "Clear profile" }));
    expect(getSelection().profile).toBeUndefined();
    expect(getSelection().focus).toBe(5);
  });

  it("draws the rubber band from the last vertex to the pointer, dashed, redrawing the overlay only", async () => {
    let points: PointsRenderer | null = null;
    const factory = (): PointsRenderer => (points = renderer());
    const { container } = render(<MapView map={MAP} createRenderer={factory} />);
    await flush();
    key("d");
    click(stageOf(container), at(1, 1));
    await flush();
    const draws = (): number => ((points as PointsRenderer | null)?.draw as ReturnType<typeof vi.fn>).mock.calls.length;
    const before = draws();
    const overlay = (): number => (stub.ctx2d.clearRect as ReturnType<typeof vi.fn>).mock.calls.length;
    const overlayBefore = overlay();
    for (const [c, r] of [[2, 2], [3, 3], [4, 4]] as const) {
      const [x, y] = at(c, r);
      fireEvent.pointerMove(stageOf(container), { clientX: x, clientY: y, pointerId: 1 });
      await flush();
    }
    expect(draws()).toBe(before); // the points are not redrawn for the rubber band
    expect(overlay()).toBeGreaterThan(overlayBefore);
    const dashes = (stub.ctx2d.setLineDash as ReturnType<typeof vi.fn>).mock.calls.map((c) => JSON.stringify(c[0]));
    expect(dashes).toContain("[6,4]");
    expect(dashes).toContain("[4,3]");
    key("ArrowLeft"); // a pan does redraw them
    await flush();
    expect(draws()).toBeGreaterThan(before);
  });

  it("places the outlined soundings of a profile relative to its origin", async () => {
    render(<MapView map={MAP} createRenderer={renderer} profilePoints={{ n: 1, x: [300], y: [0], origin: [5000, 7000] }} />);
    await flush();
    const arc = stub.ctx2d.arc as ReturnType<typeof vi.fn>;
    arc.mockClear();
    act(() => setProfile([[5000, 7000], [5900, 7000]], 100));
    await flush();
    const [sx, sy] = at(3, 0); // absolute (5300, 7000)
    expect(arc.mock.calls.some(([x, y]) => Math.abs((x as number) - sx) < 1e-6 && Math.abs((y as number) - sy) < 1e-6)).toBe(true);
  });
});

describe("MapView tool control (docs/design/explore-region.md §2)", () => {
  function Page() {
    const control = useMapToolControl();
    return (
      <>
        <MapView map={MAP} createRenderer={renderer} toolControl={control} />
        <RegionPanel map={MAP} path="POST.h5" model={1} toolControl={control} />
      </>
    );
  }

  it("states the Explore lasso and box purposes of the design", () => {
    expect(MAP_TOOL_PURPOSE.lasso).toBe(
      'Lasso: drag a free shape to select soundings. Their posterior with depth is summarised in the Region panel below, ticked on the section and offered in Ask under Next steps as "My lasso or box".',
    );
    expect(MAP_TOOL_PURPOSE.box).toBe(
      'Box: drag a rectangle to select soundings. Their posterior with depth is summarised in the Region panel below, ticked on the section and offered in Ask under Next steps as "My lasso or box".',
    );
  });

  it("switches the map's tool from the Region panel's draw buttons and moves keyboard focus to the map", async () => {
    render(<Page />);
    await flush();
    expect(pressed("Pan")).toBe("true");
    expect(document.activeElement).not.toBe(app()); // no focus on mount
    fireEvent.click(screen.getByRole("button", { name: "Draw with Lasso (L)" }));
    await flush();
    expect(pressed("Lasso")).toBe("true");
    expect(purpose()).toBe(MAP_TOOL_PURPOSE.lasso);
    expect(document.activeElement).toBe(app());
    fireEvent.click(screen.getByRole("button", { name: "Draw a box (B)" }));
    await flush();
    expect(pressed("Box")).toBe("true");
    expect(pressed("Lasso")).toBe("false");
    expect(document.activeElement).toBe(app());
    // the toolbar and the keys write to the same control
    key("P");
    expect(pressed("Pan")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Lasso" }));
    expect(pressed("Lasso")).toBe("true");
  });

  it("drops a profile being drawn when the tool is switched from outside", async () => {
    const control = createMapToolControl();
    const { container } = render(<MapView map={MAP} createRenderer={renderer} toolControl={control} />);
    await flush();
    key("D");
    expect(control.get().tool).toBe("profile");
    click(stageOf(container), at(1, 1));
    await flush();
    expect(screen.getByText(/Drawing a profile: 1 point\./)).toBeTruthy();
    act(() => control.setTool("lasso"));
    await flush();
    expect(pressed("Lasso")).toBe("true");
    expect(screen.queryByText(/Drawing a profile/)).toBeNull();
    // a tool the view does not offer shows as the first offered one
    cleanup();
    const other = createMapToolControl("profile");
    render(<MapView map={MAP} createRenderer={renderer} tools={DATA_BROWSER_TOOLS} toolControl={other} />);
    await flush();
    expect(pressed("Pan")).toBe("true");
  });
});
