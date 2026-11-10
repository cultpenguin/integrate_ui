// The "Posterior with depth" plot (docs/design/explore-region.md §3, §7): depth edges, frames, the drawn x values of the
// layers equal the arrays (rule 2: browser half of the golden check), the bar widths equal `p_mean`, the styles of each
// series, the curve pick, the readout, the description and the table.
import { describe, expect, it } from "vitest";
import {
  DEFAULT_POSTERIOR_LAYERS,
  contrastRatio,
  curveReadout,
  drawPosteriorOverlay,
  drawRegionPosterior,
  layerAtPx,
  layerEdges,
  layerReadout,
  nameColour,
  nearestPosteriorCurve,
  posteriorCurveAlpha,
  posteriorCurveRow,
  posteriorDescription,
  posteriorLayout,
  posteriorTable,
  uncertaintyTitle,
} from "./regionPosteriorLayout";
import { EXPLORE_CONTINUOUS, EXPLORE_DISCRETE, fakeContext2d, hexColour, makeExploreRegion } from "./testUtils";
import type { VizTokens } from "./tokens";

const W = 600;
const H = 360;
// Real colours for the contrast checks, built with `hexColour` (no colour literals in web code, AGENT.md rule 7).
const TEXT = hexColour(0x111111);
const MUTED = hexColour(0x666666);
const WHITE = hexColour(0xffffff);
// Token stand-ins (names) for the series; real colours for the contrast checks.
const T: VizTokens = {
  text: TEXT,
  textMuted: MUTED,
  border: "border",
  surface: "surface",
  surfaceRaised: "raised",
  accent: "accent",
  accentText: WHITE,
  post: "post",
  series: "data",
  prior: "prior",
  font: "sans-serif",
  fontSizePx: 12,
};

type Ctx = ReturnType<typeof fakeContext2d>;
interface Stroke {
  style: unknown;
  width: unknown;
  dash: number[];
  alpha: unknown;
  points: [number, number][];
}

/** A fake context that records every stroked path with its style, width, dash and opacity, and every filled rect. */
function recordingCtx(): { ctx: CanvasRenderingContext2D; strokes: Stroke[]; rects: { style: unknown; x: number; y: number; w: number; h: number }[]; fills: { style: unknown; alpha: unknown }[]; texts: string[] } {
  const base: Ctx = fakeContext2d();
  const strokes: Stroke[] = [];
  const rects: { style: unknown; x: number; y: number; w: number; h: number }[] = [];
  const fills: { style: unknown; alpha: unknown }[] = [];
  const texts: string[] = [];
  let points: [number, number][] = [];
  let dash: number[] = [];
  const c = base as unknown as Record<string, unknown>;
  c.beginPath = () => (points = []);
  c.moveTo = (x: number, y: number) => points.push([x, y]);
  c.lineTo = (x: number, y: number) => points.push([x, y]);
  c.setLineDash = (d: number[]) => (dash = [...d]);
  c.stroke = () => strokes.push({ style: c.strokeStyle, width: c.lineWidth, dash, alpha: c.globalAlpha ?? 1, points });
  c.fill = () => fills.push({ style: c.fillStyle, alpha: c.globalAlpha });
  c.fillRect = (x: number, y: number, w: number, h: number) => rects.push({ style: c.fillStyle, x, y, w, h });
  c.fillText = (s: string) => texts.push(s);
  return { ctx: base as unknown as CanvasRenderingContext2D, strokes, rects, fills, texts };
}

const D = makeExploreRegion(EXPLORE_CONTINUOUS);
const C = makeExploreRegion(EXPLORE_DISCRETE);

/** The x of each vertical run of a stepped stroke (layer by layer). */
const runXs = (s: Stroke): number[] => s.points.filter((_, i) => i % 2 === 0).map(([x]) => x);

describe("depth and frames", () => {
  it("takes the layer tops, the last layer as thick as the one above; layer numbers without depths", () => {
    expect(Array.from(layerEdges([0, 10, 20, 40], 4).edges)).toEqual([0, 10, 20, 40, 60]);
    expect(layerEdges([0, 10, 20, 40], 4).isDepth).toBe(true);
    expect(Array.from(layerEdges([5], 1).edges)).toEqual([5, 6]);
    expect(Array.from(layerEdges(null, 3).edges)).toEqual([-0.5, 0.5, 1.5, 2.5]);
    expect(layerEdges([0, 10, 10, 20], 4).isDepth).toBe(false); // not increasing: layer numbers
  });

  it("puts the main panel left and the uncertainty panel right (30 %), sharing the depth axis", () => {
    const l = posteriorLayout(D, W, H);
    expect(l).not.toBeNull();
    if (l === null || l.unc === null) return;
    expect(l.unc.left).toBeGreaterThan(l.main.left + l.main.pw);
    expect(l.unc.pw / (l.main.pw + l.unc.pw)).toBeCloseTo(0.3, 1);
    expect(l.unc.top).toBe(l.main.top);
    expect(l.unc.ph).toBe(l.main.ph);
    // the meta's clim and log (the section's scale)
    expect([l.x.lo, l.x.hi, l.x.log]).toEqual([1, 1000, true]);
    expect(l.uncX?.lo).toBe(0);
    expect(l.edgePx[0]).toBe(l.main.top);
    expect(l.edgePx[4]).toBe(l.main.top + l.main.ph);
    expect(layerAtPx(l, l.edgePx[1] as number)).toBe(1);
    expect(layerAtPx(l, (l.edgePx[0] as number) - 1)).toBe(-1);
    const noUnc = posteriorLayout(makeExploreRegion({ ...EXPLORE_CONTINUOUS, unc: null }), W, H);
    expect(noUnc?.unc).toBeNull();
    expect(posteriorLayout(D, 50, H)).toBeNull();
  });

  it("gives a discrete model a region bar and a narrower outside bar (40 %), entropy 0..1", () => {
    const l = posteriorLayout(C, W, H);
    if (l === null || l.outsideBar === null) throw new Error("no layout");
    expect(l.outsideBar.pw / l.main.pw).toBeCloseTo(0.4, 1);
    expect([l.x.lo, l.x.hi]).toEqual([0, 1]);
    expect([l.uncX?.lo, l.uncX?.hi]).toEqual([0, 1]);
    expect(uncertaintyTitle(C)).toBe("Entropy (0 to 1)");
    expect(uncertaintyTitle(D)).toBe("Posterior uncertainty, LogStd (decades)");
  });
});

describe("drawing a continuous region", () => {
  it("draws the arrays as they are, back to front in their styles", () => {
    const r = recordingCtx();
    const l = drawRegionPosterior(r.ctx, W, H, D, DEFAULT_POSTERIOR_LAYERS, null, T);
    if (l === null || D.kind !== "continuous" || D.outside === null) throw new Error("no layout");
    const at = (values: ArrayLike<number>): number[] => Array.from(values, (v) => l.x.px(v));
    const series = r.strokes.filter((s) => s.points.length === 8); // the stepped series (4 layers, 2 vertices each)
    const find = (xs: number[], style: string, width: number) => series.find((s) => s.style === style && s.width === width && runXs(s).every((x, i) => Math.abs(x - (xs[i] as number)) < 1e-9));
    // 1, 2: outside p5/p95 1 px dashed (4 3), p50 2 px dashed (6 3), muted
    expect(find(at(D.outside.value.p5), MUTED, 1)?.dash).toEqual([4, 3]);
    expect(find(at(D.outside.value.p95), MUTED, 1)?.dash).toEqual([4, 3]);
    expect(find(at(D.outside.value.p50), MUTED, 2)?.dash).toEqual([6, 3]);
    // 3: the curves, 1 px muted at clamp(10 / k, 0.05, 0.4)
    const curve0 = find(at(D.curve(0)), MUTED, 1);
    expect(curve0?.alpha).toBe(0.4);
    // a NaN layer ends the curve's run
    expect(r.strokes.some((s) => s.style === MUTED && s.points.length === 6)).toBe(true);
    // 4: the region band edges 1 px text, filled with kind-post at 0.25
    expect(find(at(D.value.p5), TEXT, 1)?.dash).toEqual([]);
    expect(find(at(D.value.p95), TEXT, 1)).toBeDefined();
    expect(r.fills).toContainEqual({ style: "post", alpha: 0.25 });
    // 5: the region p50 2 px text, solid, after the band
    const p50 = find(at(D.value.p50), TEXT, 2);
    expect(p50?.dash).toEqual([]);
    expect(r.strokes.indexOf(p50 as Stroke)).toBeGreaterThan(r.strokes.indexOf(curve0 as Stroke));
    // the layers' depth pixels are the edges
    expect((p50 as Stroke).points.map(([, y]) => y)).toEqual([0, 1, 1, 2, 2, 3, 3, 4].map((i) => l.edgePx[i]));
    // uncertainty: region p50 2 px text, band muted 0.2, outside p50 2 px dashed muted (on the uncertainty scale)
    const ux = (values: ArrayLike<number>): number[] => Array.from(values, (v) => (l.uncX as NonNullable<typeof l.uncX>).px(v));
    expect(find(ux(D.unc?.p50 ?? []), TEXT, 2)).toBeDefined();
    expect(find(ux(D.outside.unc?.p50 ?? []), MUTED, 2)?.dash).toEqual([6, 3]);
    expect(r.fills).toContainEqual({ style: MUTED, alpha: 0.2 });
    expect(r.texts).toContain("M1 HarmonicMean");
    expect(r.texts).toContain("Depth (m)");
  });

  it("follows the toggles, and draws one sounding without a band (its curve 2 px)", () => {
    const r = recordingCtx();
    drawRegionPosterior(r.ctx, W, H, D, { curves: false, band: false }, null, T);
    expect(r.fills.some((f) => f.style === "post")).toBe(false);
    expect(r.strokes.some((s) => s.alpha === 0.4)).toBe(false);
    const one = makeExploreRegion({ ...EXPLORE_CONTINUOUS, nSelected: 1, nValid: [1, 1, 1, 1], curves: [[15, 30, 50, 70]], curveIndex: [3] });
    const r1 = recordingCtx();
    drawRegionPosterior(r1.ctx, W, H, one, DEFAULT_POSTERIOR_LAYERS, null, T);
    expect(r1.fills.some((f) => f.style === "post")).toBe(false);
    expect(r1.strokes.some((s) => s.style === MUTED && s.width === 2 && s.alpha === 1 && s.dash.length === 0)).toBe(true);
    expect(posteriorCurveAlpha(1)).toBe(1);
    expect(posteriorCurveAlpha(200)).toBe(0.05);
    expect(posteriorCurveAlpha(50)).toBeCloseTo(0.2);
  });

  it("marks the map's layer with a dashed accent line labelled 'map layer'", () => {
    const r = recordingCtx();
    const l = drawRegionPosterior(r.ctx, W, H, D, DEFAULT_POSTERIOR_LAYERS, 2, T);
    const line = r.strokes.find((s) => s.style === "accent");
    expect(line?.dash).toEqual([4, 3]);
    expect(line?.width).toBe(1);
    const mid = ((l?.edgePx[2] as number) + (l?.edgePx[3] as number)) / 2;
    expect(Math.abs((line?.points[0]?.[1] ?? 0) - mid)).toBeLessThanOrEqual(1);
    expect(r.texts).toContain("map layer");
    const none = recordingCtx();
    drawRegionPosterior(none.ctx, W, H, D, DEFAULT_POSTERIOR_LAYERS, 9, T); // not a layer of the model
    expect(none.strokes.some((s) => s.style === "accent")).toBe(false);
  });

  it("highlights curves over a halo and draws the depth cursor in the overlay", () => {
    const r = recordingCtx();
    const l = posteriorLayout(D, W, H);
    if (l === null) throw new Error("no layout");
    drawPosteriorOverlay(r.ctx, D, l, [1], 2, T);
    expect(r.strokes.map((s) => [s.style, s.width])).toEqual([
      [TEXT, 4],
      ["accent", 2],
      [TEXT, 1],
    ]);
  });
});

describe("drawing a discrete region", () => {
  it("stacks the class shares per layer with the class colours; the bar widths equal p_mean", () => {
    const r = recordingCtx();
    const l = drawRegionPosterior(r.ctx, W, H, C, DEFAULT_POSTERIOR_LAYERS, null, T);
    if (l === null || C.kind !== "categorical" || C.outside === null || l.outsideBar === null) throw new Error("no layout");
    const inMain = r.rects.filter((q) => q.x >= l.main.left - 0.01 && q.x + q.w <= l.main.left + l.main.pw + 0.01);
    for (let layer = 0; layer < 4; layer++) {
      const row = inMain.filter((q) => Math.abs(q.y - (l.edgePx[layer] as number)) < 1e-9);
      C.classes.forEach((c, k) => {
        const share = C.pMean[k * 4 + layer] as number;
        const rect = row.find((q) => q.style === c.colour);
        if (share === 0) expect(rect).toBeUndefined();
        else expect((rect?.w ?? 0) / l.main.pw).toBeCloseTo(share, 5);
      });
    }
    const inOutside = r.rects.filter((q) => q.x >= l.outsideBar!.left - 0.01);
    expect(inOutside.length).toBeGreaterThan(0);
    expect(r.texts).toContain("Outside");
    expect(r.texts).toContain("Probability");
    // names inside segments wide enough (>= 28 px), never in a narrow one
    expect(r.texts.some((s) => C.classes.some((c) => c.name.startsWith(s.replace("…", ""))))).toBe(true);
  });

  it("writes class names in the text colour that reaches 4.5:1 on the segment", () => {
    expect(contrastRatio(hexColour(0x000000), WHITE)).toBeCloseTo(21, 0);
    expect(nameColour(hexColour(0xffff00), T)).toBe(TEXT); // dark text on yellow
    expect(nameColour(hexColour(0x000080), T)).toBe(WHITE); // white on navy
  });
});

describe("picking and text", () => {
  it("picks the curve within 6 px of the pointer, on its vertical runs and its jumps", () => {
    const l = posteriorLayout(D, W, H);
    if (l === null || D.kind !== "continuous") throw new Error("no layout");
    const y = ((l.edgePx[1] as number) + (l.edgePx[2] as number)) / 2;
    const x1 = l.x.px(D.curve(1)[1] as number);
    expect(nearestPosteriorCurve(D, l, DEFAULT_POSTERIOR_LAYERS, x1 + 3, y)).toBe(1);
    expect(nearestPosteriorCurve(D, l, DEFAULT_POSTERIOR_LAYERS, x1 + 30, y)).toBe(-1);
    expect(nearestPosteriorCurve(D, l, { curves: false, band: true }, x1, y)).toBe(-1);
    // the jump of curve 0 between layer 0 and 1, at depth edge 1
    const xa = l.x.px(D.curve(0)[0] as number);
    const xb = l.x.px(D.curve(0)[1] as number);
    expect(nearestPosteriorCurve(D, l, DEFAULT_POSTERIOR_LAYERS, (xa + xb) / 2, (l.edgePx[1] as number) + 2)).toBe(0);
    expect(posteriorCurveRow(D, 9)).toBe(1);
    expect(posteriorCurveRow(D, 4)).toBe(-1);
    expect(posteriorCurveRow(C, 3)).toBe(-1);
  });

  it("reads a layer (continuous and discrete) and a curve", () => {
    const g = layerEdges(D.z, D.nLayers);
    expect(layerReadout(D, g, 1)).toBe("Layer 1, 10–20 m: p5 20, p50 40, p95 80; LogStd p50 0.25 (5 of 5); outside p50 50.");
    if (D.kind !== "continuous") return;
    expect(curveReadout(D, 1, 7, g, 2)).toBe("Sounding #9, line 7; layer 2, 20–40 m: 70.");
    expect(curveReadout(D, 1, null, g, 3)).toBe("Sounding #9; layer 3, 40–60 m: no value.");
    const names = C.kind === "categorical" ? C.classes.map((c) => c.name) : [];
    expect(layerReadout(C, g, 2)).toBe(`Layer 2, 20–40 m: ${names[0]} 0.1, ${names[1]} 0.3, ${names[2]} 0.6; most probable ${names[2]}; entropy p50 0.5 (5 of 5); outside most probable ${names[2]}.`);
    const noDepth = layerEdges(null, 4);
    expect(layerReadout(D, noDepth, 0)).toMatch(/^Layer 0: p5 10/);
  });

  it("describes the plot (design §7) and tabulates the same numbers", () => {
    const g = layerEdges(D.z, D.nLayers);
    expect(posteriorDescription(D, g)).toBe(
      "5 soundings, M1 resistivity HarmonicMean, 4 layers from 0 to 60 m. Region p50 from 20 to 80; outside p50 from 30 to 90. Posterior uncertainty (LogStd) p50 from 0.2 to 0.35 decades.",
    );
    const names = C.kind === "categorical" ? C.classes.map((c) => c.name) : [];
    expect(posteriorDescription(C, g)).toBe(
      `5 soundings, M2 lithology class probability, 4 layers from 0 to 60 m. Most probable class: ${names[0]} from 0 to 10 m, ${names[1]} from 10 to 20 m, ${names[2]} from 20 to 60 m. Outside the region, most probable class: ${names[1]} from 0 to 20 m, ${names[2]} from 20 to 60 m. Posterior uncertainty (Entropy) p50 from 0.2 to 0.5.`,
    );
    const t = posteriorTable(D, g);
    expect(t.head).toEqual(["Depth (m)", "n with a value", "p5", "p50", "p95", "LogStd p50", "outside p50"]);
    expect(t.rows[3]).toEqual(["40–60", "4", "40", "80", "160", "0.35", "90"]);
    const tc = posteriorTable(C, g);
    expect(tc.head).toEqual(["Depth (m)", ...names, "most probable class", "entropy p50", "outside most probable class"]);
    expect(tc.rows[0]).toEqual(["0–10", "0.5", "0.3", "0.2", names[0], "0.3", names[1]]);
  });
});
