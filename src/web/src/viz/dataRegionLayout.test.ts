// The region mode of the one data plot (docs/design/data-browser.md, "One data plot: focus and region"): layer order
// and styles, the drawn y values equal the arrays (the browser half of the golden check), gaps, one sounding, stale
// fading, the histogram variant, the pick and every text.
import { describe, expect, it } from "vitest";
import {
  OBS_BAND_ALPHA,
  P50_DASH,
  drawRegionHover,
  drawRegionPlot,
  fitRegion,
  obsCurveAlpha,
  pickRegionCurve,
  postCurveAlpha,
  regionCaption,
  regionLibraryCall,
  regionCurveTooltip,
  regionLegend,
  regionNeed,
  regionPickable,
  regionPlotLayout,
  regionStatsTooltip,
  regionTableRows,
  regionTitle,
  soundingOfCurve,
  type RegionCaptionInput,
  type RegionPlotInput,
} from "./dataRegionLayout";
import { PRIOR_ALPHA, STALE_FACTOR } from "./SoundingView";
import { fakeContext2d, makeRegionData, makeRegionPosterior, makeSounding, type RegionDataSpec } from "./testUtils";
import type { VizTokens } from "./tokens";

const W = 600;
const H = 340;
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

interface Op {
  op: "stroke" | "fill" | "fillRect";
  style: unknown;
  width: unknown;
  dash: number[];
  alpha: number;
  points: [number, number][];
  rects: number;
}

/** Records every stroke and fill with its style, width, dash, opacity, path points and the rects of the path. */
function recorder(): { ctx: CanvasRenderingContext2D; ops: Op[] } {
  const base = fakeContext2d();
  const c = base as unknown as Record<string, unknown>;
  const ops: Op[] = [];
  let points: [number, number][] = [];
  let rects = 0;
  let dash: number[] = [];
  c.globalAlpha = 1;
  c.beginPath = () => {
    points = [];
    rects = 0;
  };
  c.moveTo = (x: number, y: number) => points.push([x, y]);
  c.lineTo = (x: number, y: number) => points.push([x, y]);
  c.rect = () => (rects += 1);
  c.setLineDash = (d: number[]) => (dash = [...d]);
  const push = (op: Op["op"], style: unknown): void => {
    ops.push({ op, style, width: c.lineWidth, dash, alpha: c.globalAlpha as number, points, rects });
  };
  c.stroke = () => push("stroke", c.strokeStyle);
  c.fill = () => push("fill", c.fillStyle);
  c.fillRect = () => push("fillRect", c.fillStyle);
  return { ctx: base as unknown as CanvasRenderingContext2D, ops };
}

const FOCUS = makeSounding({
  dObs: [50, 5, 0.5, 0.05],
  dStd: [5, 0.5, 0.05, 0.005],
  dPred: [[49, 4.9, 0.49, 0.049]],
  dPrior: [
    [100, 10, 1, 0.1],
    [80, 8, 0.8, 0.08],
  ],
  meta: { index: 12500, line: 100201, label: "Sounding #12500, line 100201" },
});

const SPEC: RegionDataSpec = {
  curves: [
    [40, 4, 0.4, 0.04],
    [60, 6, 0.6, NAN],
    [70, 7, 0.7, 0.07],
  ],
  curveIndex: [40, 12000, 12500],
  obs: [
    [30, 3, 0.3, 0.03],
    [55, 5.5, 0.55, 0.055],
    [90, 9, 0.9, 0.09],
  ],
  nValid: [10, 10, 10, 0], // the last data number: no sounding has a value (a gap in the band and p50)
  std: [
    [1, 1, 1, 1],
    [2, 2, 2, 2],
    [3, 3, 3, 3],
  ],
  nSelected: 10,
};
const OBS = makeRegionData(SPEC);
const POST = makeRegionPosterior({
  post: null,
  postIndex: [],
  curves: [
    [45, 4.5, 0.45, 0.045],
    [46, 4.6, 0.46, 0.046],
    [65, 6.5, 0.65, 0.2],
  ],
  curveIndex: [40, 40, 12000],
  nSelected: 10,
});

const input = (patch: Partial<RegionPlotInput> = {}): RegionPlotInput => ({
  focus: FOCUS,
  showPrior: true,
  noPrior: false,
  observed: OBS,
  observedStale: false,
  posterior: POST,
  posteriorStale: false,
  ...patch,
});

const isStroke = (style: string, width?: number) => (o: Op) => o.op === "stroke" && o.style === style && (width === undefined || o.width === width);

describe("styles", () => {
  it("clamps the curve opacities as the contract says", () => {
    expect(postCurveAlpha(200)).toBeCloseTo(0.2);
    expect(postCurveAlpha(100)).toBeCloseTo(0.4);
    expect(postCurveAlpha(3)).toBeCloseTo(0.4);
    expect(postCurveAlpha(500)).toBeCloseTo(0.15);
    expect(obsCurveAlpha(200)).toBeCloseTo(0.075);
    expect(obsCurveAlpha(1)).toBeCloseTo(0.5);
    expect(obsCurveAlpha(1000)).toBeCloseTo(0.05);
  });
});

describe("drawing the region with curves", () => {
  it("draws the layers back to front: prior, band fill, posterior, observed curves, edges, p50, focus band, halo, focus", () => {
    const { ctx, ops } = recorder();
    const l = drawRegionPlot(ctx, W, H, input(), T);
    expect(l).not.toBeNull();
    const at = (pred: (o: Op) => boolean): number => ops.findIndex(pred);
    const prior = at((o) => isStroke("prior")(o) && o.alpha === PRIOR_ALPHA);
    const bandFill = at((o) => o.op === "fill" && o.style === "data" && o.alpha === OBS_BAND_ALPHA);
    const post = at((o) => isStroke("text", 1)(o) && o.alpha === postCurveAlpha(3));
    const curves = at((o) => isStroke("data", 1)(o) && o.alpha === obsCurveAlpha(3));
    const markers = at((o) => o.op === "fill" && o.style === "data" && o.alpha === obsCurveAlpha(3) && o.rects > 0);
    const edges = at((o) => isStroke("data", 1)(o) && o.alpha === 1 && o.dash.length === 0);
    const p50 = at((o) => isStroke("data", 2)(o) && o.dash.join() === P50_DASH.join());
    const focusBand = at((o) => o.op === "fill" && o.style === "data" && o.alpha === 0.2);
    const focusEdge = at((o) => isStroke("data", 1)(o) && o.dash.join() === "4,3");
    const halo = at(isStroke("surface", 6));
    const focus = at(isStroke("data", 2.5));
    const order = [prior, bandFill, post, curves, markers, edges, p50, focusBand, focusEdge, halo, focus];
    expect(order.every((i) => i >= 0), JSON.stringify(order)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    // the focus's own posterior predicted data (d_pred) are not drawn in region mode: only the region's sample
    expect(ops.filter((o) => isStroke("text")(o) && o.alpha === 0.4 && o.points.some(([, y]) => l !== null && Math.abs(y - l.y.px(49)) < 1e-9))).toHaveLength(0);
    // three observed curves with a 3 px marker at every value that can be placed (11 of 12)
    expect(ops[markers]?.rects).toBe(11);
  });

  it("places every drawn value at its array value (no transform but the log axis); gaps where n_valid is 0", () => {
    const { ctx, ops } = recorder();
    const l = drawRegionPlot(ctx, W, H, input(), T);
    if (l === null) throw new Error("no layout");
    const ys = (values: number[]): number[] => values.filter((v) => Number.isFinite(v)).map((v) => l.y.px(Math.fround(v)));
    const strokeYs = (o: Op | undefined): number[] => (o === undefined ? [] : o.points.map(([, y]) => y));
    const p50 = ops.find((o) => isStroke("data", 2)(o) && o.dash.join() === P50_DASH.join());
    expect(strokeYs(p50)).toEqual(ys([55, 5.5, 0.55])); // not the 4th: n_valid 0
    const edges = ops.filter((o) => isStroke("data", 1)(o) && o.alpha === 1 && o.dash.length === 0);
    expect(edges.map(strokeYs)).toEqual([ys([30, 3, 0.3]), ys([90, 9, 0.9])]);
    const post = ops.find((o) => isStroke("text", 1)(o));
    expect(strokeYs(post)).toEqual(ys([45, 4.5, 0.45, 0.045, 46, 4.6, 0.46, 0.046, 65, 6.5, 0.65, 0.2]));
    const focus = ops.find(isStroke("data", 2.5));
    expect(strokeYs(focus)).toEqual(ys([50, 5, 0.5, 0.05]));
    expect(l.xPx.length).toBe(4);
    expect(l.y.log).toBe(true);
  });

  it("hides the prior with Show prior data off and for a merged posterior", () => {
    for (const patch of [{ showPrior: false }, { noPrior: true }]) {
      const { ctx, ops } = recorder();
      drawRegionPlot(ctx, W, H, input(patch), T);
      expect(ops.some(isStroke("prior"))).toBe(false);
    }
  });

  it("draws no observed band and p50 for one sounding", () => {
    const one = makeRegionData({ ...SPEC, curves: [[40, 4, 0.4, 0.04]], curveIndex: [40], nValid: [1, 1, 1, 1], nSelected: 1 });
    const { ctx, ops } = recorder();
    drawRegionPlot(ctx, W, H, input({ observed: one }), T);
    expect(ops.some((o) => o.op === "fill" && o.alpha === OBS_BAND_ALPHA)).toBe(false);
    expect(ops.some((o) => isStroke("data", 2)(o) && o.dash.join() === P50_DASH.join())).toBe(false);
    expect(ops.some((o) => isStroke("data", 1)(o) && o.alpha === obsCurveAlpha(1))).toBe(true);
  });

  it("fades a stale family to STALE_FACTOR, layer by layer", () => {
    const { ctx, ops } = recorder();
    drawRegionPlot(ctx, W, H, input({ observedStale: true }), T);
    expect(ops.some((o) => o.op === "fill" && o.alpha === OBS_BAND_ALPHA * STALE_FACTOR)).toBe(true);
    expect(ops.some((o) => isStroke("data", 1)(o) && o.alpha === obsCurveAlpha(3) * STALE_FACTOR)).toBe(true);
    expect(ops.some((o) => isStroke("data", 2)(o) && o.alpha === STALE_FACTOR)).toBe(true);
    // the posterior is fresh, the focus is never faded
    expect(ops.some((o) => isStroke("text", 1)(o) && o.alpha === postCurveAlpha(3))).toBe(true);
    expect(ops.find(isStroke("data", 2.5))?.alpha).toBe(1);
  });

  it("draws the region before the focus arrives, and the focus alone before the region does", () => {
    const a = recorder();
    expect(drawRegionPlot(a.ctx, W, H, input({ focus: null }), T)).not.toBeNull();
    expect(a.ops.some(isStroke("data", 2.5))).toBe(false);
    const b = recorder();
    expect(drawRegionPlot(b.ctx, W, H, input({ observed: null, posterior: null }), T)).not.toBeNull();
    expect(b.ops.some(isStroke("data", 2.5))).toBe(true);
  });

  it("covers the fresh layers with the steady axis and the stale ones only while they last", () => {
    const fresh = regionNeed(input({ observedStale: true, posteriorStale: true }), "fresh");
    const stale = regionNeed(input({ observedStale: true, posteriorStale: true }), "stale");
    // fresh: prior 0.08..100 and the focus +-2 std; stale: the region's curves and percentiles
    expect(fresh?.hi).toBe(100);
    expect(stale).toEqual({ lo: Math.fround(0.04), hi: 90 }); // p5 0.03 is a gap (n_valid 0)
    expect(regionNeed(input(), "stale")).toBeNull();
  });

  it("draws the hovered curve last: 2 px accent over a 4 px text halo", () => {
    const l = regionPlotLayout(input(), W, H);
    if (l === null) throw new Error("no layout");
    const { ctx, ops } = recorder();
    drawRegionHover(ctx, l, OBS.curve(0), T);
    expect(ops.filter((o) => o.op === "stroke").map((o) => [o.style, o.width])).toEqual([
      ["text", 4],
      ["accent", 2],
    ]);
  });
});

describe("one value per sounding (histogram mode)", () => {
  const focus1 = makeSounding({ dObs: [50], dStd: [2], dPred: [[49]], dPrior: [[30], [70], [55]], meta: { index: 7 } });
  const obs1 = makeRegionData({ curves: [[48], [52], [60]], curveIndex: [1, 2, 7], obs: [[45], [52], [59]], nValid: [3], nSelected: 3, std: [[1], [2], [3]] });
  const post1 = makeRegionPosterior({ post: null, postIndex: [], curves: [[47], [51]], curveIndex: [1, 2], nSelected: 3 });
  const hist = (patch: Partial<RegionPlotInput> = {}): RegionPlotInput => input({ focus: focus1, observed: obs1, posterior: post1, ...patch });

  it("bins prior and posterior as filled bars, the observed values as an outline, then the span, p50 and the focus", () => {
    const { ctx, ops } = recorder();
    const l = drawRegionPlot(ctx, W, H, hist(), T);
    expect(l?.histogram).toBe(true);
    const at = (pred: (o: Op) => boolean): number => ops.findIndex(pred);
    const prior = at((o) => o.op === "fillRect" && o.style === "prior" && o.alpha === 0.5);
    const post = at((o) => o.op === "fillRect" && o.style === "text" && o.alpha === 0.4);
    const outline = at(isStroke("data", 1.5));
    const span = at((o) => o.op === "fillRect" && o.style === "data" && o.alpha === OBS_BAND_ALPHA);
    const p50 = at((o) => isStroke("data", 2)(o) && o.dash.join() === P50_DASH.join());
    const halo = at(isStroke("surface", 6));
    const focus = at(isStroke("data", 2.5));
    const order = [prior, post, outline, span, p50, halo, focus];
    expect(order.every((i) => i >= 0), JSON.stringify(order)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    // the p50 line sits at obs_pct row 1
    if (l === null) return;
    expect(ops[p50]?.points.map(([x]) => x)).toEqual([l.x.px(52), l.x.px(52)]);
  });

  it("is not picked (no curves to pick)", () => {
    const l = regionPlotLayout(hist(), W, H);
    const pick = regionPickable(hist(), l);
    expect(pick).toEqual({ observed: null, posterior: null });
  });
});

describe("picking", () => {
  const l = regionPlotLayout(input(), W, H);
  if (l === null) throw new Error("no layout");
  const at = (v: number, gate = 1): [number, number] => [l.xPx[gate] as number, l.y.px(v)];

  it("picks the observed curve first, then a posterior realization; the prior never", () => {
    const p = regionPickable(input(), l);
    const [x, y] = at(6); // observed curve 1
    expect(pickRegionCurve(input(), p, 4, x, y)).toEqual({ family: "observed", row: 1 });
    const [x2, y2] = at(0.2, 3); // posterior row 2 at its last data number (no observed curve within 6 px)
    const hit = pickRegionCurve(input(), p, 4, x2, y2 - 1);
    expect(hit?.family).toBe("posterior");
    expect(hit === null ? null : soundingOfCurve(input(), hit.family, hit.row)).toBe(12000);
    const [x3, y3] = at(10); // only a prior curve here
    expect(pickRegionCurve(input(), p, 4, x3, y3)).toBeNull();
  });

  it("never picks a stale family", () => {
    const stale = input({ observedStale: true, posteriorStale: true });
    expect(regionPickable(stale, l)).toEqual({ observed: null, posterior: null });
    const [x, y] = at(6);
    expect(pickRegionCurve(stale, regionPickable(stale, l), 4, x, y)).toBeNull();
  });
});

describe("text", () => {
  const caption = (patch: Partial<RegionCaptionInput> = {}): string =>
    regionCaption({ input: input(), nSelected: 10, dataId: 1, quantity: "dB/dt (V/A/m4)", focusInRegion: true, focusLine: 100201, fileKind: "post", posteriorAnswered: true, ...patch });

  it("titles the plot with the region's count, the data type and the focus", () => {
    expect(regionTitle(1234, 1, "Sounding #12500, line 100201", true)).toBe("Data of 1,234 soundings in the region (D1); focus: Sounding #12500, line 100201");
    expect(regionTitle(1, 2, "Sounding #3", false)).toBe("Data of 1 sounding in the region (D2); focus: Sounding #3 (outside the region)");
  });

  it("lists the legend in the contract's order, an item only for a drawn layer", () => {
    expect(regionLegend(input()).map((i) => [i.kind, i.text])).toEqual([
      ["region-obs", "observed data of 3 soundings"],
      ["region-band", "observed p5–p95, all 10 soundings"],
      ["region-p50", "observed p50, all 10 soundings"],
      ["obs", "focus: Sounding #12500 observed data"],
      ["band", "+- 2 standard deviations"],
      ["pred", "posterior: predicted data of 3 accepted realizations from 2 soundings"],
      ["prior", "prior data (random sample of 2)"],
    ]);
    const sub = makeRegionData({ ...SPEC, nSelected: 5000, nStats: 4000, statsSubsampled: true });
    const texts = regionLegend(input({ observed: sub, posterior: null, showPrior: false })).map((i) => i.text);
    expect(texts).toContain("observed p5–p95, a random 4,000 of 5,000 soundings");
    expect(texts.some((t) => t.startsWith("posterior") || t.startsWith("prior"))).toBe(false);
    const all = makeRegionData({ ...SPEC, nValid: [3, 3, 3, 0], nSelected: 3 });
    expect(regionLegend(input({ observed: all }))[0]?.text).toBe("observed data of all 3 soundings");
  });

  it("writes the caption's sentences in order", () => {
    const text = caption();
    const order = ["Region of 10 soundings, D1 of dB/dt (V/A/m4).", "Observed data of 3 of them (a random sample, seed 123456789) as thin lines with dots.", "Shaded band: 5th to 95th percentile of the observed data of all 10 soundings of the region", "Posterior predicted data: 3 accepted realizations from 2 of these soundings (1 to 2 each, the first of each one's i_use).", "A random sample of 2 prior realizations behind.", "Focus: Sounding #12500 on line 100201, observed data with +-2 standard deviations; T 23.7", "No exact library figure; the closest is integrate.plot_data_prior_post(f_post_h5, i_plot=-1, nr=200, id=1)"];
    const at = order.map((s) => text.indexOf(s));
    expect(at.every((i) => i >= 0), text).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    expect(caption({ focusInRegion: false })).toContain("Sounding #12500 on line 100201, outside the region,");
    expect(caption({ fileKind: "data", input: input({ posterior: null }), posteriorAnswered: false })).toContain("integrate.plot_data(f_data_h5, i_plot=ii, Dkey='D1', plType='plot')");
    // folded (the visible paragraph, ADR-0016): the function named, the call in regionLibraryCall
    expect(regionCaption({ input: input(), nSelected: 10, dataId: 1, focusInRegion: true, focusLine: null, fileKind: "post", posteriorAnswered: true }, true)).toContain(
      "No exact library figure; the closest, named below, draws the prior and the observed data of 200 random soundings of the whole file, without posterior.",
    );
    expect(regionCaption({ input: input({ posterior: null }), nSelected: 10, dataId: 1, focusInRegion: true, focusLine: null, fileKind: "data", posteriorAnswered: false }, true)).toContain(
      "No exact library figure; the closest, named below, draws the observed data.",
    );
    expect(regionLibraryCall({ fileKind: "post", dataId: 1 })).toBe("integrate.plot_data_prior_post(f_post_h5, i_plot=-1, nr=200, id=1)");
    expect(regionLibraryCall({ fileKind: "data", dataId: null })).toBe("integrate.plot_data(f_data_h5, i_plot=ii, plType='plot')");
    expect(regionLibraryCall({ fileKind: undefined, dataId: 1 })).toBeNull();
    const none = makeRegionPosterior({ post: null, postIndex: [], curves: [], curveIndex: [], nSelected: 10, meta: { n_gates: 4, blocks: [{ name: "post_curves", offset: 0, shape: [0, 4] }, { name: "post_curve_index", offset: 0, shape: [0] }] } });
    expect(caption({ input: input({ posterior: none }) })).toContain("None of the region's soundings has posterior predicted data.");
    const even = makeRegionPosterior({ post: null, postIndex: [], curves: [[1, 1, 1, 1], [2, 2, 2, 2]], curveIndex: [3, 5], nSelected: 10 });
    expect(caption({ input: input({ posterior: even }) })).toContain("(1 each, the first of each one's i_use)");
    expect(caption({ input: input({ showPrior: false }) })).toContain("A prior sample of 2 is hidden.");
  });

  it("says how many of the region's soundings were not inverted in this run (inversion-rejection §8)", () => {
    const some = makeRegionPosterior({ post: null, postIndex: [], curves: [[1, 1, 1, 1], [2, 2, 2, 2]], curveIndex: [3, 5], nSelected: 10, meta: { n_not_inverted: 4 } });
    expect(some.meta.n_not_inverted).toBe(4);
    const text = caption({ input: input({ posterior: some }) });
    expect(text).toContain(
      "Posterior predicted data: 2 accepted realizations from 2 of these soundings (1 each, the first of each one's i_use). Posterior data from 2 soundings; 4 of the region's soundings were not inverted in this run.",
    );
    // none inverted: no posterior layer, and the sentence replaces "None of the region's soundings has posterior predicted data."
    const blocks = [{ name: "post_curves", offset: 0, shape: [0, 4] }, { name: "post_curve_index", offset: 0, shape: [0] }];
    const none = makeRegionPosterior({ post: null, postIndex: [], curves: [], curveIndex: [], nSelected: 10, meta: { n_gates: 4, blocks, n_not_inverted: 10 } });
    const noneText = caption({ input: input({ posterior: none }) });
    expect(noneText).toContain("No posterior data: no sounding of this region was inverted in this run.");
    expect(noneText).not.toContain("None of the region's soundings has posterior predicted data.");
    expect(noneText).not.toContain("Posterior data from 0 soundings");
    // some not inverted, none of the others with predicted data
    const partly = makeRegionPosterior({ post: null, postIndex: [], curves: [], curveIndex: [], nSelected: 10, meta: { n_gates: 4, blocks, n_not_inverted: 4 } });
    expect(caption({ input: input({ posterior: partly }) })).toContain(
      "No posterior data: 4 of the region's soundings were not inverted in this run, and none of the others has posterior predicted data.",
    );
    // an ordinary answer has no such field and no such sentence; a count above the region's is refused
    expect(caption()).not.toContain("not inverted");
    expect(() => makeRegionPosterior({ post: null, postIndex: [], curves: [[1, 1, 1, 1]], curveIndex: [3], nSelected: 10, meta: { n_not_inverted: 11 } })).toThrow();
  });

  it("says a not-inverted focus is not inverted where it gives T, EV and CHI2", () => {
    const f = input().focus;
    if (f === null) throw new Error("no focus");
    const skipped = { ...f, meta: { ...f.meta, notInverted: true, t: null, ev: null, chi2: null } };
    expect(caption({ input: input({ focus: skipped }) })).toContain("Focus: Sounding #12500 on line 100201, observed data with +-2 standard deviations; not inverted in this run.");
  });

  it("says when the statistics are a subsample", () => {
    const sub = makeRegionData({ ...SPEC, nSelected: 5000, nStats: 4000, statsSubsampled: true });
    const text = caption({ input: input({ observed: sub }), nSelected: 5000 });
    expect(text).toContain("of a random 4,000 of the 5,000 soundings (seed 123456789)");
    expect(text).toContain("Band, median and table statistics over a random 4,000 of the 5,000 soundings (seed 123456789): more than 20 million values.");
  });

  it("names a hovered curve and the statistics off the curves", () => {
    expect(regionCurveTooltip(input(), "observed", 1, 2, 7)).toEqual(["Sounding #12000, line 7: observed", "data number 2: 0.6 V/A/m4"]);
    expect(regionCurveTooltip(input(), "posterior", 2, 0, null)).toEqual(["Sounding #12000: posterior predicted", "data number 0: 65 V/A/m4"]);
    expect(regionStatsTooltip(OBS, 1)).toBe("data number 1: observed p5 3, p50 5.5, p95 9 (10 of 10 with a value)");
  });

  it("gives the table rows from the arrays: percentiles, median d_std and the focus", () => {
    const rows = regionTableRows(OBS, FOCUS);
    expect(rows).toHaveLength(4);
    expect(rows[1]).toEqual({ gate: 1, nValid: 10, p5: 3, p50: 5.5, p95: 9, medianStd: 2, focus: 5 });
    expect(regionTableRows(makeRegionData({ ...SPEC, std: null }), null)[0]).toMatchObject({ medianStd: null, focus: null });
  });

  it("draws only answers of the plot's data type and size", () => {
    expect(fitRegion(OBS, 4, 1)).toBe(OBS);
    expect(fitRegion(OBS, 4, 2)).toBeNull();
    expect(fitRegion(OBS, 5, undefined)).toBeNull();
    expect(fitRegion(null, 4, 1)).toBeNull();
  });
});
