// The region data plot (docs/design/data-browser.md, "Region data panel"): layers back to front in their styles, the
// toggles, gaps, the noise bars on a log axis, hover and click focus through the one selection, and the a11y text.
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RegionDataPlot } from "./RegionDataPlot";
import {
  DEFAULT_REGION_LAYERS,
  curveAlpha,
  curvePixels,
  drawRegionData,
  nearestCurve,
  regionFocusNote,
  regionLayout,
  regionSummary,
  statsNote,
  statsTooltip,
  type RegionLayers,
} from "./regionDataLayout";
import { clear, getSelection, setFocus } from "./selection";
import { makeRegionData, makeRegionPosterior, stubSize, type RegionDataSpec } from "./testUtils";
import type { VizTokens } from "./tokens";

const W = 500;
const H = 320;
const NAN = Number.NaN;
// Token stand-ins: names, not colours, so the tests can tell the series apart.
const T: VizTokens = {
  text: "text",
  textMuted: "muted",
  border: "border",
  surface: "surface",
  surfaceRaised: "raised",
  accent: "accent",
  accentText: "accent-text",
  post: "post",
  series: "data",
  prior: "prior",
  font: "sans-serif",
  fontSizePx: 12,
};

const SPEC: RegionDataSpec = {
  curves: [
    [100, 10, 1, 0.1],
    [200, 20, 2, 0.2],
    [400, 40, 4, NAN],
  ],
  curveIndex: [40, 120, 30000],
  obs: [
    [110, 11, 1.1, 0.1],
    [200, 20, 2, 0.15],
    [380, 38, 3.8, 0.2],
  ],
  nValid: [3, 3, 3, 2],
  std: [
    [5, 1, 0.1, 0.01],
    [10, 2, 0.2, 0.1], // the last bar's lower end is <= 0 on the log axis
    [20, 4, 0.4, 0.2],
  ],
  prior: [
    [50, 5, 0.5, 0.05],
    [150, 15, 1.5, 0.15],
    [600, 60, 6, 0.6],
  ],
  nSelected: 5,
};
const DATA = makeRegionData(SPEC);
const POST = makeRegionPosterior({
  post: [
    [120, 12, 1.2, 0.11],
    [210, 21, 2.1, 0.16],
    [360, 36, 3.6, 0.19],
  ],
  postIndex: [40, 120],
  nSelected: 5,
});

// ---- a context that records what is stroked and filled, with the style at that moment ----

interface Op {
  op: "stroke" | "fill" | "rect" | "text";
  style: string;
  width: number;
  alpha: number;
  dash: number[];
  path: [number, number][];
  text?: string;
}

function recorder(): { ctx: CanvasRenderingContext2D; ops: Op[] } {
  const ops: Op[] = [];
  let path: [number, number][] = [];
  let dash: number[] = [];
  const state = { strokeStyle: "", fillStyle: "", lineWidth: 1, globalAlpha: 1, font: "", textAlign: "", textBaseline: "" };
  const noop = (): void => undefined;
  const push = (op: Op["op"], style: string, text?: string): void => {
    ops.push({ op, style, width: state.lineWidth, alpha: state.globalAlpha, dash: [...dash], path, ...(text === undefined ? {} : { text }) });
  };
  const ctx = Object.assign(state, {
    save: noop,
    restore: noop,
    clip: noop,
    rect: noop,
    translate: noop,
    rotate: noop,
    setTransform: noop,
    clearRect: noop,
    strokeRect: noop,
    closePath: noop,
    measureText: (s: string) => ({ width: s.length * 6 }),
    beginPath: () => {
      path = [];
    },
    moveTo: (x: number, y: number) => path.push([x, y]),
    lineTo: (x: number, y: number) => path.push([x, y]),
    setLineDash: (d: number[]) => {
      dash = [...d];
    },
    stroke: () => push("stroke", state.strokeStyle),
    fill: () => push("fill", state.fillStyle),
    fillRect: (x: number, y: number) => {
      path = [[x, y]];
      push("rect", state.fillStyle);
    },
    fillText: (s: string) => push("text", state.fillStyle, s),
  });
  return { ctx: ctx as unknown as CanvasRenderingContext2D, ops };
}

/** The strokes and fills of the plot (no axes, no text). */
const drawn = (ops: Op[]): Op[] => ops.filter((o) => (o.op === "stroke" || o.op === "fill") && o.style !== "border");
const describeOp = (o: Op): string => `${o.op} ${o.style} w${o.width} a${Number(o.alpha.toFixed(3))}${o.dash.length ? ` dash ${o.dash.join(" ")}` : ""}`;

describe("drawRegionData", () => {
  it("draws the layers back to front in the design's styles", () => {
    const { ctx, ops } = recorder();
    drawRegionData(ctx, W, H, DATA, POST, DEFAULT_REGION_LAYERS, T);
    expect(drawn(ops).map(describeOp)).toEqual([
      "fill prior w1 a0.25", // 1 prior p5–p95: fill only
      `stroke data w1 a${Number(curveAlpha(3).toFixed(3))}`, // 2 the curves
      "fill data w1 a0.15", // 3 observed p5–p95 fill ...
      "stroke data w1 a1", // ... and its solid edges
      "stroke data w1 a1",
      "stroke data w1 a1", // 4 noise bars
      "stroke text w1 a1 dash 4 3", // 5 posterior p5–p95, dashed edges, no fill
      "stroke text w1 a1 dash 4 3",
      "stroke text w2 a1 dash 6 3", // 6 posterior p50
      "stroke data w2 a1", // 7 observed p50
    ]);
  });

  it("draws the observed p50 and the posterior p50 at the arrays' own values (no transform but the log axis)", () => {
    const { ctx, ops } = recorder();
    drawRegionData(ctx, W, H, DATA, POST, DEFAULT_REGION_LAYERS, T);
    const l = regionLayout(DATA, POST, DEFAULT_REGION_LAYERS, W, H);
    if (l === null) throw new Error("no layout");
    const strokes = drawn(ops);
    const obs = strokes.at(-1) as Op;
    expect(obs.path.map(([, y]) => y)).toEqual([...DATA.obs.p50].map((v) => l.y.px(v)));
    expect(obs.path.map(([x]) => x)).toEqual([...l.xPx]);
    const post = strokes.at(-2) as Op;
    expect(post.path.map(([, y]) => y)).toEqual([...POST.post.p50].map((v) => l.y.px(v)));
    const envelopeLo = strokes[3] as Op;
    expect(envelopeLo.path.map(([, y]) => y)).toEqual([...DATA.obs.p5].map((v) => l.y.px(v)));
    expect(l.y.log).toBe(true);
  });

  it("leaves out the layers that are toggled off; the observed p50 always stays", () => {
    const { ctx, ops } = recorder();
    const off: RegionLayers = { curves: false, envelope: false, noise: false, prior: false, posterior: false };
    drawRegionData(ctx, W, H, DATA, POST, off, T);
    expect(drawn(ops).map(describeOp)).toEqual(["stroke data w2 a1"]);
    const only = recorder();
    drawRegionData(only.ctx, W, H, DATA, POST, { ...off, posterior: true }, T);
    expect(drawn(only.ops).map((o) => o.style)).toEqual(["text", "text", "text", "data"]);
  });

  it("leaves out the layers with nothing to draw: no PRIOR, no noise, no posterior", () => {
    const bare = makeRegionData({ ...SPEC, std: null, prior: null });
    const { ctx, ops } = recorder();
    drawRegionData(ctx, W, H, bare, null, DEFAULT_REGION_LAYERS, T);
    expect(drawn(ops).map((o) => `${o.op} ${o.style}`)).toEqual(["stroke data", "fill data", "stroke data", "stroke data", "stroke data"]);
  });

  it("ends a noise bar whose lower end is <= 0 at the axis, with no cap there", () => {
    const { ctx, ops } = recorder();
    drawRegionData(ctx, W, H, DATA, null, { curves: false, envelope: false, noise: true, prior: false, posterior: false }, T);
    const l = regionLayout(DATA, null, { curves: false, envelope: false, noise: true, prior: false, posterior: false }, W, H);
    if (l === null) throw new Error("no layout");
    const bars = drawn(ops)[0] as Op;
    // per data number: the bar (2 points), the upper cap (2) and, when the lower end is drawable, the lower cap (2)
    expect(bars.path.length).toBe(6 + 6 + 6 + 4);
    const lastBar = bars.path.slice(18);
    expect(lastBar[1]?.[1]).toBe(l.frame.top + l.frame.ph); // ends at the axis
    const cap = lastBar.slice(2);
    expect((cap[1]?.[0] as number) - (cap[0]?.[0] as number)).toBe(6); // 6 px cap at the upper end
    expect(cap[0]?.[1]).toBeCloseTo(l.y.px(0.15 + 2 * 0.1), 4); // float32 inputs
  });

  it("makes data numbers without any value gaps in the statistics (never bridged)", () => {
    const gappy = makeRegionData({ ...SPEC, nValid: [3, 0, 3, 2], obs: SPEC.obs.map((row) => row.map((v, i) => (i === 1 ? NAN : v))) });
    const { ctx, ops } = recorder();
    drawRegionData(ctx, W, H, gappy, null, { curves: false, envelope: true, noise: false, prior: false, posterior: false }, T);
    const fills = drawn(ops).filter((o) => o.op === "fill");
    expect(fills.length).toBe(1);
    // two runs (0) and (2, 3): only the second has 2 data numbers, so one ring of 4 vertices
    expect((fills[0] as Op).path.length).toBe(4);
    const p50 = drawn(ops).at(-1) as Op;
    // data number 0 alone (a move with no line, so it is marked by a square), then the run 2..3: never joined across 1
    const l = regionLayout(gappy, null, { curves: false, envelope: true, noise: false, prior: false, posterior: false }, W, H);
    expect(p50.path.map(([x]) => x)).toEqual([l?.xPx[0], l?.xPx[2], l?.xPx[3]]);
    expect(ops.filter((o) => o.op === "rect" && o.style === "data").map((o) => o.path[0]?.[0])).toEqual([(l?.xPx[0] as number) - 2.5]);
  });

  it("draws one sounding as a 2 px curve without the p5–p95 layers", () => {
    const one = makeRegionData({
      curves: [[100, 10, 1]],
      curveIndex: [7],
      obs: [
        [100, 10, 1],
        [100, 10, 1],
        [100, 10, 1],
      ],
      nValid: [1, 1, 1],
      nSelected: 1,
    });
    const post = makeRegionPosterior({ post: [[90, 9, 0.9], [90, 9, 0.9], [90, 9, 0.9]], postIndex: [7], nSelected: 1 });
    const { ctx, ops } = recorder();
    drawRegionData(ctx, W, H, one, post, DEFAULT_REGION_LAYERS, T);
    expect(drawn(ops).map(describeOp)).toEqual(["stroke data w2 a1", "stroke text w2 a1 dash 6 3", "stroke data w2 a1"]);
  });

  it("says 'no predicted data' when the posterior has none (m = 0), and draws no posterior line", () => {
    const none = makeRegionPosterior({ post: [[NAN, NAN, NAN, NAN], [NAN, NAN, NAN, NAN], [NAN, NAN, NAN, NAN]], postIndex: [], nSelected: 5 });
    const { ctx, ops } = recorder();
    drawRegionData(ctx, W, H, DATA, none, DEFAULT_REGION_LAYERS, T);
    expect(drawn(ops).some((o) => o.style === "text")).toBe(false);
    expect(ops.some((o) => o.op === "text" && o.text === "no predicted data")).toBe(true);
    expect(regionSummary(DATA, none, DEFAULT_REGION_LAYERS)).toMatch(/No predicted data/);
  });

  it("ignores a posterior of another data type or size", () => {
    const other = makeRegionPosterior({ post: [[1], [2], [3]], postIndex: [40], nSelected: 5 });
    const { ctx, ops } = recorder();
    drawRegionData(ctx, W, H, DATA, other, DEFAULT_REGION_LAYERS, T);
    expect(drawn(ops).some((o) => o.style === "text")).toBe(false);
  });

  it("uses a linear axis when the meta says so", () => {
    const linear = makeRegionData({ ...SPEC, meta: { log: false } });
    expect(regionLayout(linear, null, DEFAULT_REGION_LAYERS, W, H)?.y.log).toBe(false);
  });
});

describe("picking and text", () => {
  it("finds the nearest curve within 6 px, else none", () => {
    const l = regionLayout(DATA, null, DEFAULT_REGION_LAYERS, W, H);
    if (l === null) throw new Error("no layout");
    const px = curvePixels(DATA, l);
    const x = (l.xPx[1] as number) + 2;
    const y = l.y.px(20) - 3;
    expect(nearestCurve(px, 3, 4, x, y)).toBe(1);
    expect(nearestCurve(px, 3, 4, x, l.y.px(20) - 40)).toBe(-1);
  });

  it("gives the statistics at a data number with thousands separators", () => {
    const big = makeRegionData({ ...SPEC, nSelected: 12345, nValid: [12000, 3, 3, 2] });
    expect(statsTooltip(big, 0)).toBe("data number 0: p5 110, p50 200, p95 380 (12,000 of 12,345 with a value)");
  });

  it("summarises the region and the visible layers", () => {
    expect(regionSummary(DATA, POST, DEFAULT_REGION_LAYERS)).toBe(
      "5 soundings in the region, D1, 4 data numbers. Statistics over all 5 soundings. Observed p50 from 0.15 to 200 V/A/m4. Shown: prior data p5–p95, " +
        "observed data of 3 soundings, observed p5–p95, ±2·median d_std (d_std), posterior predicted p5–p95 (2 soundings), posterior predicted p50, observed p50.",
    );
    expect(regionSummary(DATA, null, { ...DEFAULT_REGION_LAYERS, curves: false, prior: false }, true, "Sounding #7 is in the region but not among the drawn curves.")).toBe(
      "5 soundings in the region, D1, 4 data numbers. Statistics over all 5 soundings. Observed p50 from 0.15 to 200 V/A/m4. Shown: observed p5–p95, " +
        "±2·median d_std (d_std), observed p50. Posterior predicted data are loading. Sounding #7 is in the region but not among the drawn curves.",
    );
  });

  it("says when the statistics come from a subsample, and counts the tooltip against it", () => {
    const sub = makeRegionData({ ...SPEC, nSelected: 50000, nStats: 20000, statsSubsampled: true, nValid: [20000, 19999, 20000, 15000] });
    expect(statsNote(sub)).toBe("Statistics over a random subsample of 20,000 of the 50,000 soundings.");
    expect(regionSummary(sub, null, DEFAULT_REGION_LAYERS)).toContain("Statistics over a random subsample of 20,000 of the 50,000 soundings.");
    expect(statsTooltip(sub, 1)).toBe("data number 1: p5 11, p50 20, p95 38 (19,999 of 20,000 with a value)");
  });

  it("notes the focus: highlighted when drawn, in the region but not drawn, else nothing", () => {
    const indices = Int32Array.from([40, 77, 120, 30000, 30001]);
    expect(regionFocusNote(DATA, 40, indices)).toBe("Sounding #40, the focus, is highlighted.");
    expect(regionFocusNote(DATA, 77, indices)).toBe("Sounding #77 is in the region but not among the drawn curves.");
    expect(regionFocusNote(DATA, 78, indices)).toBeNull();
    expect(regionFocusNote(DATA, 77)).toBeNull(); // the region's indices not given
    expect(regionFocusNote(DATA, null, indices)).toBeNull();
  });

  it("draws no noise layer without the route's band (an older server), even with d_std", () => {
    const old = makeRegionData({ ...SPEC, noiseBand: null });
    const { ctx, ops } = recorder();
    drawRegionData(ctx, W, H, old, null, { curves: false, envelope: false, noise: true, prior: false, posterior: false }, T);
    expect(drawn(ops).map(describeOp)).toEqual(["stroke data w2 a1"]);
    expect(regionSummary(old, null, DEFAULT_REGION_LAYERS)).not.toMatch(/d_std/);
  });

  it("draws the noise bars at the route's band values, not computed in the browser", () => {
    const band = makeRegionData({
      ...SPEC,
      noiseBand: [
        [50, 5, 0.5, 0.05],
        [500, 50, 5, 0.5],
      ],
    });
    const layers = { curves: false, envelope: false, noise: true, prior: false, posterior: false };
    const { ctx, ops } = recorder();
    drawRegionData(ctx, W, H, band, null, layers, T);
    const l = regionLayout(band, null, layers, W, H);
    if (l === null) throw new Error("no layout");
    const bars = drawn(ops)[0] as Op;
    expect(bars.path[0]?.[1]).toBeCloseTo(l.y.px(500), 6); // upper end of data number 0
    expect(bars.path[1]?.[1]).toBeCloseTo(l.y.px(50), 6); // lower end
  });
});

// ---- the component ----

// The component reads the tokens from the CSS custom properties: the same names as `T`.
const TOKEN_VARS: Record<string, string> = {
  "--color-text": T.text,
  "--color-text-muted": T.textMuted,
  "--color-border": T.border,
  "--color-accent": T.accent,
  "--color-kind-data": T.series,
  "--color-kind-prior": T.prior,
};
let restoreSize: () => void;
let rec: ReturnType<typeof recorder>;
beforeEach(() => {
  restoreSize = stubSize(W, H);
  rec = recorder();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation((() => rec.ctx) as never);
  for (const [name, value] of Object.entries(TOKEN_VARS)) document.documentElement.style.setProperty(name, value);
  clear();
});
afterEach(() => {
  cleanup();
  restoreSize();
  clear();
  vi.restoreAllMocks();
  for (const name of Object.keys(TOKEN_VARS)) document.documentElement.style.removeProperty(name);
});

const stage = (c: HTMLElement): HTMLElement => c.querySelector(".viz-region-data__stage") as HTMLElement;
const tooltip = (): string | null => screen.queryByTestId("region-data-tooltip")?.textContent ?? null;
const highlights = (): Op[] => rec.ops.filter((o) => o.op === "stroke" && o.style === "accent");
const LINES: Record<number, number> = { 40: 1, 120: 2, 30000: 3 };
const lineOf = (i: number): number | null => LINES[i] ?? null;

describe("RegionDataPlot", () => {
  it("draws the panel on a canvas with role img and a summary as its description", () => {
    render(<RegionDataPlot data={DATA} posterior={POST} posteriorLoading={false} layers={DEFAULT_REGION_LAYERS} stale={false} height={H} />);
    const img = screen.getByRole("img");
    const summary = document.getElementById(img.getAttribute("aria-describedby") ?? "");
    expect(summary?.textContent).toMatch(/^5 soundings in the region, D1, 4 data numbers\./);
    expect(drawn(rec.ops).some((o) => o.style === "prior")).toBe(true);
  });

  it("redraws without a layer when it is toggled off", () => {
    const { rerender } = render(<RegionDataPlot data={DATA} posterior={POST} posteriorLoading={false} layers={DEFAULT_REGION_LAYERS} stale={false} height={H} />);
    rec.ops.length = 0;
    rerender(<RegionDataPlot data={DATA} posterior={POST} posteriorLoading={false} layers={{ ...DEFAULT_REGION_LAYERS, prior: false }} stale={false} height={H} />);
    expect(drawn(rec.ops).length).toBeGreaterThan(0);
    expect(drawn(rec.ops).some((o) => o.style === "prior")).toBe(false);
    expect(screen.getByText(/Shown: observed data of 3 soundings/)).toBeTruthy();
  });

  it("does not redraw when the parent passes equal toggles in a new object", () => {
    const { rerender } = render(<RegionDataPlot data={DATA} posterior={null} posteriorLoading={false} layers={{ ...DEFAULT_REGION_LAYERS }} stale={false} height={H} />);
    rec.ops.length = 0;
    rerender(<RegionDataPlot data={DATA} posterior={null} posteriorLoading={false} layers={{ ...DEFAULT_REGION_LAYERS }} stale={false} height={H} />);
    expect(drawn(rec.ops)).toEqual([]);
  });

  it("highlights the hovered curve and names it; a click focuses its sounding and line", () => {
    const { container } = render(
      <RegionDataPlot data={DATA} posterior={null} posteriorLoading={false} layers={DEFAULT_REGION_LAYERS} stale={false} height={H} lineOf={lineOf} />,
    );
    const l = regionLayout(DATA, null, DEFAULT_REGION_LAYERS, W, H);
    if (l === null) throw new Error("no layout");
    const at = { clientX: l.xPx[2] as number, clientY: l.y.px(4) + 2 };
    rec.ops.length = 0;
    fireEvent.mouseMove(stage(container), at);
    expect(tooltip()).toBe("Sounding #30000, line 3data number 2: 4 V/A/m4");
    const hl = rec.ops.filter((o) => o.op === "stroke" && (o.style === "accent" || o.style === "text"));
    expect(hl.map((o) => `${o.style} ${o.width}`)).toEqual(["text 4", "accent 2"]); // halo, then accent
    expect(stage(container).className).toMatch(/on-curve/);
    fireEvent.click(stage(container), at);
    expect(getSelection().focus).toBe(30000);
    expect(getSelection().line).toBe(3);
    fireEvent.mouseLeave(stage(container));
    expect(tooltip()).toBeNull();
  });

  it("gives the statistics off the curves, and a click there changes nothing", () => {
    const { container } = render(<RegionDataPlot data={DATA} posterior={null} posteriorLoading={false} layers={DEFAULT_REGION_LAYERS} stale={false} height={H} />);
    const l = regionLayout(DATA, null, DEFAULT_REGION_LAYERS, W, H);
    if (l === null) throw new Error("no layout");
    const at = { clientX: (l.xPx[0] as number) + 3, clientY: l.frame.top + 2 };
    fireEvent.mouseMove(stage(container), at);
    expect(tooltip()).toBe("data number 0: p5 110, p50 200, p95 380 (3 of 5 with a value)");
    fireEvent.click(stage(container), at);
    expect(getSelection().focus).toBeNull();
  });

  it("does not pick curves that are hidden", () => {
    const layers = { ...DEFAULT_REGION_LAYERS, curves: false };
    const { container } = render(<RegionDataPlot data={DATA} posterior={null} posteriorLoading={false} layers={layers} stale={false} height={H} />);
    const l = regionLayout(DATA, null, layers, W, H);
    if (l === null) throw new Error("no layout");
    fireEvent.mouseMove(stage(container), { clientX: l.xPx[2] as number, clientY: l.y.px(4) });
    expect(tooltip()).toMatch(/^data number 2: p5/);
  });

  it("draws the focus curve as layer 8 when the focus is one of the curves, without a line it keeps null", () => {
    render(<RegionDataPlot data={DATA} posterior={null} posteriorLoading={false} layers={DEFAULT_REGION_LAYERS} stale={false} height={H} />);
    expect(highlights()).toEqual([]);
    act(() => setFocus(120, 2));
    expect(highlights().length).toBe(1);
    rec.ops.length = 0;
    act(() => setFocus(121, 2)); // in the region perhaps, but not drawn: nothing to highlight
    expect(highlights()).toEqual([]);
  });

  it("focuses without a line when none is known", () => {
    const { container } = render(<RegionDataPlot data={DATA} posterior={null} posteriorLoading={false} layers={DEFAULT_REGION_LAYERS} stale={false} height={H} />);
    const l = regionLayout(DATA, null, DEFAULT_REGION_LAYERS, W, H);
    if (l === null) throw new Error("no layout");
    const at = { clientX: l.xPx[0] as number, clientY: l.y.px(100) };
    fireEvent.mouseMove(stage(container), at);
    expect(tooltip()).toBe("Sounding #40data number 0: 100 V/A/m4");
    fireEvent.click(stage(container), at);
    expect(getSelection()).toMatchObject({ focus: 40, line: null });
  });

  it("dims a stale drawing and says when there is nothing yet", () => {
    const { container, rerender } = render(<RegionDataPlot data={null} posterior={null} posteriorLoading={false} layers={DEFAULT_REGION_LAYERS} stale height={H} />);
    expect(screen.getByText("Loading the data of the region.")).toBeTruthy();
    rerender(<RegionDataPlot data={DATA} posterior={null} posteriorLoading={false} layers={DEFAULT_REGION_LAYERS} stale height={H} />);
    const root = container.querySelector(".viz-region-data") as HTMLElement;
    expect(root.className).toMatch(/viz-region-data--stale/);
    expect(root.getAttribute("aria-busy")).toBe("true");
    rerender(<RegionDataPlot data={DATA} posterior={null} posteriorLoading={false} layers={DEFAULT_REGION_LAYERS} stale={false} height={H} />);
    expect(root.className).not.toMatch(/stale/);
    expect(root.getAttribute("aria-busy")).toBe("false");
  });

  it("drops a hover when the data change under it", () => {
    const { container, rerender } = render(<RegionDataPlot data={DATA} posterior={null} posteriorLoading={false} layers={DEFAULT_REGION_LAYERS} stale={false} height={H} />);
    const l = regionLayout(DATA, null, DEFAULT_REGION_LAYERS, W, H);
    if (l === null) throw new Error("no layout");
    fireEvent.mouseMove(stage(container), { clientX: l.xPx[2] as number, clientY: l.y.px(4) });
    expect(tooltip()).not.toBeNull();
    rerender(<RegionDataPlot data={makeRegionData(SPEC)} posterior={null} posteriorLoading={false} layers={DEFAULT_REGION_LAYERS} stale={false} height={H} />);
    expect(tooltip()).toBeNull();
  });

  it("does not pick while stale: no tooltip, no focus, and a hover from before is hidden", () => {
    const { container, rerender } = render(<RegionDataPlot data={DATA} posterior={null} posteriorLoading={false} layers={DEFAULT_REGION_LAYERS} stale={false} height={H} />);
    const l = regionLayout(DATA, null, DEFAULT_REGION_LAYERS, W, H);
    if (l === null) throw new Error("no layout");
    const at = { clientX: l.xPx[2] as number, clientY: l.y.px(4) };
    fireEvent.mouseMove(stage(container), at);
    expect(tooltip()).not.toBeNull();
    rerender(<RegionDataPlot data={DATA} posterior={null} posteriorLoading={false} layers={DEFAULT_REGION_LAYERS} stale height={H} />);
    expect(tooltip()).toBeNull();
    fireEvent.mouseMove(stage(container), at);
    expect(tooltip()).toBeNull();
    expect(stage(container).className).not.toMatch(/on-curve/);
    fireEvent.click(stage(container), at);
    expect(getSelection().focus).toBeNull();
  });

  it("says in the readout and the summary when the focus is in the region but not drawn", () => {
    const indices = Int32Array.from([40, 77, 120, 30000, 30001]);
    render(<RegionDataPlot data={DATA} posterior={null} posteriorLoading={false} layers={DEFAULT_REGION_LAYERS} stale={false} height={H} indices={indices} />);
    expect(screen.queryByTestId("region-data-focus")).toBeNull();
    act(() => setFocus(77, 2));
    const note = "Sounding #77 is in the region but not among the drawn curves.";
    expect(screen.getByTestId("region-data-focus").textContent).toBe(note);
    const img = screen.getByRole("img");
    expect(document.getElementById(img.getAttribute("aria-describedby") ?? "")?.textContent).toContain(note);
    act(() => setFocus(40, 1));
    expect(screen.getByTestId("region-data-focus").textContent).toBe("Sounding #40, the focus, is highlighted.");
    act(() => setFocus(5, 1)); // outside the region
    expect(screen.queryByTestId("region-data-focus")).toBeNull();
  });
});
