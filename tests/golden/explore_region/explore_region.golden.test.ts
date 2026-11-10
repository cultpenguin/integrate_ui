// Golden test of the Explore Region panel's "Posterior with depth" against the library (docs/design/explore-region.md
// §8; AGENT.md rule 2). `explore_region_reference.json` (make_explore_region_reference.py, README.md beside it) holds,
// for a project the library wrote and inverted:
// - the answers of `POST explore/region` (body and `X-Array-Meta`, as sent) for five requests, and
// - per request the numpy reference of design §4 (np.nanpercentile, np.nanmean, np.argmax over the stored per-sounding
//   statistics, the documented seeded subsamples), and for the one-sounding requests the lines of the Tier-1 figure
//   `ig.plot_post_stats(f_post_h5, i_plot=i, im=k)` read back (blue `Median`, discrete `P_class`, depths, x limits and
//   scale, colormap, class colours).
// The wire goes through the browser's own parser (`parseExploreRegion`) and drawing (`drawRegionPosterior` on a canvas
// that records every path). Compared, as §8 says: the decoded blocks with the reference (float32 wire: 1e-6
// relative, NaN at the same places; counts, indices, class ids exactly); the drawn x of layers 1-5 (outside p5/p95
// and p50, the sounding curves, the region p5-p95 edges, the region p50) and of the uncertainty panel's p50 lines, with
// the reference value placed on the axis by hand from the meta's clim/log and the PRIOR's layer tops (1e-3 px; a gap
// where the reference has NaN); the bar widths with `p_mean`; for one sounding, the drawn p50 with the figure's
// `Median` line and the bars with the figure's `P_class` (tolerance 1/n_accepted of the bar width).
import { describe, expect, it } from "vitest";
import { missingStats, parseExploreRegion, type ExploreRegion, type ExploreRegionCategorical, type ExploreRegionContinuous } from "../../../src/web/src/viz/exploreRegion";
import { DEFAULT_POSTERIOR_LAYERS, drawRegionPosterior, posteriorCurveAlpha, posteriorLayout, type PosteriorLayout } from "../../../src/web/src/viz/regionPosteriorLayout";
import type { Frame } from "../../../src/web/src/viz/SoundingView";
import type { VizTokens } from "../../../src/web/src/viz/tokens";
import reference from "./explore_region_reference.json";

type Num = number | null;

interface Wire {
  header: string;
  body_b64: string;
}

interface Expected {
  stat: string;
  stat_fallback: boolean;
  unc_source: string | null;
  seed: number;
  n_selected: number;
  n_stats: number;
  stats_subsampled: boolean;
  n_curves: number;
  n_outside: number;
  n_outside_stats: number;
  outside_subsampled: boolean;
  value_pct?: Num[][];
  n_valid: Num[];
  curves?: Num[][];
  curve_index?: Num[];
  unc_pct?: Num[][];
  out_value_pct?: Num[][];
  out_n_valid?: Num[];
  out_unc_pct?: Num[][];
  p_mean?: Num[][];
  region_mode?: Num[];
  out_p_mean?: Num[][];
  out_mode?: Num[];
}

interface Case {
  file: string;
  request: { path: string; model: number; stat?: string; soundings: number[]; compare?: boolean; seed?: number };
  wire: Wire;
  expected: Expected;
}

interface Figure {
  call: string;
  xlim: [number, number];
  xscale: "log" | "linear";
  norm: { vmin: number; vmax: number; log: boolean };
  lut: string[];
  z: number[];
  Median?: Num[];
  Mean?: Num[];
  P_class?: number[][];
  class_colours?: string[];
}

interface Reference {
  meta: { n_layers: number; z: number[]; n_accepted: number; clim: [number, number]; region_curves: number; one_sounding: number; classes: { id: number; name: string }[] };
  cases: Record<string, Case>;
  figures: Record<string, Figure>;
}

const ref = reference as unknown as Reference;
const RTOL = 1e-6;
const PX_TOL = 1e-3;
const W = 720;
const H = 360;
// Token stand-ins: the series are told apart by these names (the drawing reads colours only from tokens).
const T: VizTokens = {
  text: "text",
  textMuted: "muted",
  border: "border",
  surface: "surface",
  surfaceRaised: "raised",
  accent: "accent",
  accentText: "accent-text",
  post: "post",
  series: "series",
  prior: "prior",
  font: "sans-serif",
  fontSizePx: 12,
};

// ---- the wire ---------------------------------------------------------------------------------------------------

function bytesOf(wire: Wire): ArrayBuffer {
  return Uint8Array.from(atob(wire.body_b64), (c) => c.charCodeAt(0)).buffer;
}

const parsed = (c: Case): ExploreRegion => parseExploreRegion(bytesOf(c.wire), c.wire.header);
const valueOf = (v: Num): number => (v === null ? Number.NaN : v);

function expectSame(actual: ArrayLike<number>, expected: readonly Num[], what: string, rtol = RTOL): void {
  expect(actual.length, `${what}: length`).toBe(expected.length);
  for (let i = 0; i < expected.length; i++) {
    const a = actual[i] as number;
    const e = expected[i] as Num;
    if (e === null) {
      if (!Number.isNaN(a)) expect.fail(`${what}[${i}]: ${a}, the reference has NaN`);
      continue;
    }
    if (!(Math.abs(a - e) <= rtol * Math.abs(e))) expect.fail(`${what}[${i}]: ${a} != ${e} (rel ${rtol})`);
  }
}

function expectPct(p: { p5: Float32Array; p50: Float32Array; p95: Float32Array } | null, expected: Num[][] | undefined, what: string): void {
  if (expected === undefined) {
    expect(p, `${what}: absent`).toBeNull();
    return;
  }
  if (p === null) throw new Error(`${what}: missing`);
  expectSame(p.p5, expected[0] as Num[], `${what} p5`);
  expectSame(p.p50, expected[1] as Num[], `${what} p50`);
  expectSame(p.p95, expected[2] as Num[], `${what} p95`);
}

/** `[C][L]` as the class-major flat `[C * L]` the browser holds. */
const flat = (rows: readonly (readonly Num[])[]): Num[] => rows.flatMap((r) => [...r]);

// ---- a canvas that records what is drawn -------------------------------------------------------------------------

type Op = ["M" | "L", number, number];

interface Stroke {
  style: unknown;
  width: number;
  dash: number[];
  alpha: number;
  clip: Frame | null;
  ops: Op[];
}

interface Rect {
  style: unknown;
  clip: Frame | null;
  x: number;
  y: number;
  w: number;
  h: number;
}

interface Fill {
  style: unknown;
  alpha: number;
  clip: Frame | null;
}

interface State {
  strokeStyle: unknown;
  fillStyle: unknown;
  lineWidth: number;
  globalAlpha: number;
  dash: number[];
  clip: Frame | null;
}

/** A 2D context that keeps the state stack (save/restore) and records every stroked path, filled rect and fill. */
function recordingCanvas(): { ctx: CanvasRenderingContext2D; strokes: Stroke[]; rects: Rect[]; fills: Fill[] } {
  const strokes: Stroke[] = [];
  const rects: Rect[] = [];
  const fills: Fill[] = [];
  let ops: Op[] = [];
  let pendingRect: Frame | null = null;
  let state: State = { strokeStyle: "#000", fillStyle: "#000", lineWidth: 1, globalAlpha: 1, dash: [], clip: null };
  const stack: State[] = [];
  const c = {
    get strokeStyle() {
      return state.strokeStyle;
    },
    set strokeStyle(v: unknown) {
      state.strokeStyle = v;
    },
    get fillStyle() {
      return state.fillStyle;
    },
    set fillStyle(v: unknown) {
      state.fillStyle = v;
    },
    get lineWidth() {
      return state.lineWidth;
    },
    set lineWidth(v: number) {
      state.lineWidth = v;
    },
    get globalAlpha() {
      return state.globalAlpha;
    },
    set globalAlpha(v: number) {
      state.globalAlpha = v;
    },
    font: "",
    textAlign: "left",
    textBaseline: "alphabetic",
    save: () => stack.push({ ...state, dash: [...state.dash] }),
    restore: () => {
      const s = stack.pop();
      if (s !== undefined) state = s;
    },
    setLineDash: (d: number[]) => {
      state.dash = [...d];
    },
    beginPath: () => {
      ops = [];
      pendingRect = null;
    },
    moveTo: (x: number, y: number) => ops.push(["M", x, y]),
    lineTo: (x: number, y: number) => ops.push(["L", x, y]),
    closePath: () => undefined,
    rect: (left: number, top: number, pw: number, ph: number) => {
      pendingRect = { left, top, pw, ph };
    },
    clip: () => {
      state.clip = pendingRect;
    },
    stroke: () => strokes.push({ style: state.strokeStyle, width: state.lineWidth, dash: [...state.dash], alpha: state.globalAlpha, clip: state.clip, ops }),
    fill: () => fills.push({ style: state.fillStyle, alpha: state.globalAlpha, clip: state.clip }),
    fillRect: (x: number, y: number, w: number, h: number) => rects.push({ style: state.fillStyle, clip: state.clip, x, y, w, h }),
    strokeRect: () => undefined,
    fillText: () => undefined,
    measureText: (s: string) => ({ width: 6 * s.length }),
    translate: () => undefined,
    rotate: () => undefined,
  };
  return { ctx: c as unknown as CanvasRenderingContext2D, strokes, rects, fills };
}

function draw(d: ExploreRegion): { l: PosteriorLayout; strokes: Stroke[]; rects: Rect[]; fills: Fill[] } {
  const rec = recordingCanvas();
  const l = drawRegionPosterior(rec.ctx, W, H, d, DEFAULT_POSTERIOR_LAYERS, null, T);
  if (l === null) throw new Error("no layout");
  return { l, ...rec };
}

const sameFrame = (a: Frame | null, b: Frame | null): boolean => a !== null && b !== null && a.left === b.left && a.top === b.top && a.pw === b.pw && a.ph === b.ph;

/** Strokes inside frame `f` with this style, width and dash. */
function strokesOf(strokes: readonly Stroke[], f: Frame, style: string, width: number, dash: readonly number[]): Stroke[] {
  return strokes.filter((s) => sameFrame(s.clip, f) && s.style === style && s.width === width && s.dash.length === dash.length && s.dash.every((v, i) => v === dash[i]));
}

// ---- the axes, by hand ---------------------------------------------------------------------------------------------

/** Layer edges in metres from the PRIOR's tops (the reference's `z`): the last layer as thick as the one above. */
function edgesOf(z: readonly number[]): number[] {
  const n = z.length;
  return [...z, 2 * (z[n - 1] as number) - (z[n - 2] as number)];
}

/** Pixel rows of the edges in frame `f` (depth down). */
function edgeRows(z: readonly number[], f: Frame): number[] {
  const e = edgesOf(z);
  const lo = e[0] as number;
  const hi = e[e.length - 1] as number;
  return e.map((v) => f.top + ((v - lo) / (hi - lo)) * f.ph);
}

/** The pixel of `v` on an x axis [lo, hi] (log or linear) spanning frame `f`; NaN when it cannot be placed. */
function xPixel(v: number, lo: number, hi: number, log: boolean, f: Frame): number {
  if (!Number.isFinite(v) || (log && !(v > 0))) return Number.NaN;
  const t = log ? (Math.log(v) - Math.log(lo)) / (Math.log(hi) - Math.log(lo)) : (v - lo) / (hi - lo);
  return f.left + t * f.pw;
}

/** The path a stepped profile of `values` must be: per layer with a value a vertical run at its x, a gap otherwise. */
function expectedStep(values: readonly Num[], rows: readonly number[], x: (v: number) => number): Op[] {
  const out: Op[] = [];
  let open = false;
  values.forEach((v, l) => {
    const px = x(valueOf(v));
    if (Number.isNaN(px)) {
      open = false;
      return;
    }
    out.push([open ? "L" : "M", px, rows[l] as number], ["L", px, rows[l + 1] as number]);
    open = true;
  });
  return out;
}

function expectPath(stroke: Stroke | undefined, expected: readonly Op[], what: string): number {
  if (stroke === undefined) throw new Error(`${what}: not drawn`);
  expect(stroke.ops.length, `${what}: vertices`).toBe(expected.length);
  expected.forEach((e, k) => {
    const a = stroke.ops[k] as Op;
    if (a[0] !== e[0]) expect.fail(`${what} vertex ${k}: ${a[0]}, expected ${e[0]} (a gap where the reference has NaN)`);
    if (!(Math.abs(a[1] - e[1]) <= PX_TOL)) expect.fail(`${what} vertex ${k} x: ${a[1]} != ${e[1]} px`);
    if (!(Math.abs(a[2] - e[2]) <= PX_TOL)) expect.fail(`${what} vertex ${k} y: ${a[2]} != ${e[2]} px`);
  });
  return expected.length / 2;
}

/** Expected bars: per class (in order), per layer whose shares are all finite, a rect from the cumulated share. */
function expectedBars(p: readonly (readonly Num[])[], rows: readonly number[], f: Frame): { x: number; w: number; y: number; h: number; c: number }[] {
  const nC = p.length;
  const nL = (p[0] as Num[]).length;
  const valid = Array.from({ length: nL }, (_, l) => p.every((row) => row[l] !== null && (row[l] as number) >= 0));
  const cum = new Array<number>(nL).fill(0);
  const out: { x: number; w: number; y: number; h: number; c: number }[] = [];
  for (let c = 0; c < nC; c++) {
    for (let l = 0; l < nL; l++) {
      if (!valid[l]) continue;
      const v = (p[c] as Num[])[l] as number;
      if (v > 0) out.push({ x: f.left + (cum[l] as number) * f.pw, w: v * f.pw, y: rows[l] as number, h: (rows[l + 1] as number) - (rows[l] as number), c });
      cum[l] = (cum[l] as number) + v;
    }
  }
  return out;
}

function expectBars(rects: readonly Rect[], f: Frame, classes: readonly { colour: string }[], p: readonly (readonly Num[])[], rows: readonly number[], what: string, tolPx = PX_TOL): void {
  const drawn = rects.filter((r) => sameFrame(r.clip, f));
  const expected = expectedBars(p, rows, f);
  expect(drawn.length, `${what}: segments`).toBe(expected.length);
  expected.forEach((e, k) => {
    const r = drawn[k] as Rect;
    expect(r.style, `${what} segment ${k}: class colour`).toBe((classes[e.c] as { colour: string }).colour);
    for (const [name, a, b] of [
      ["x", r.x, e.x],
      ["width", r.w, e.w],
      ["y", r.y, e.y],
      ["height", r.h, e.h],
    ] as const) {
      if (!(Math.abs(a - b) <= tolPx)) expect.fail(`${what} segment ${k} (class ${e.c}) ${name}: ${a} != ${b} px (tol ${tolPx})`);
    }
  });
}

// ---- the tests -----------------------------------------------------------------------------------------------------

const CASES = ref.cases;

describe("Explore region posterior against the library (tests/golden/explore_region)", () => {
  it("the reference holds the five requests and the two figures", () => {
    expect(Object.keys(CASES).sort()).toEqual(["m1_fallback_median", "m1_one_median", "m1_region", "m2_one", "m2_region"]);
    expect(Object.keys(ref.figures).sort()).toEqual(["m1_one_median", "m2_one"]);
  });

  for (const [name, c] of Object.entries(CASES)) {
    describe(`${name}: ${c.file} M${c.request.model}${c.request.stat ? ` ${c.request.stat}` : ""}, ${c.request.soundings.length} soundings`, () => {
      const d = parsed(c);
      const e = c.expected;

      it("decodes the meta to the reference's statistic, seed and counts", () => {
        const m = d.meta;
        expect([m.stat, m.stat_fallback, m.unc_source, m.seed]).toEqual([e.stat, e.stat_fallback, e.unc_source, e.seed]);
        expect([m.n_selected, m.n_stats, m.stats_subsampled, m.n_curves]).toEqual([e.n_selected, e.n_stats, e.stats_subsampled, e.n_curves]);
        expect([m.n_outside, m.n_outside_stats, m.outside_subsampled]).toEqual([e.n_outside, e.n_outside_stats, e.outside_subsampled]);
        expect(d.nLayers).toBe(ref.meta.n_layers);
        expect(d.z).toEqual(ref.meta.z);
      });

      it("decodes every block to the numpy reference (NaN at the same places)", () => {
        expect(Array.from(d.nValid)).toEqual(e.n_valid);
        expectPct(d.unc, e.unc_pct, "unc_pct");
        if (d.kind === "continuous") {
          expectPct(d.value, e.value_pct, "value_pct");
          expect(Array.from(d.curveIndex)).toEqual(e.curve_index);
          const rows = e.curves as Num[][];
          expect(d.nCurves).toBe(rows.length);
          rows.forEach((row, j) => expectSame(d.curve(j), row, `curve ${j} (#${d.curveIndex[j]})`));
          const inRegion = new Set(c.request.soundings);
          for (const i of d.curveIndex) expect(inRegion.has(i), `curve_index ${i} in the region`).toBe(true);
          if (e.out_value_pct === undefined) expect(d.outside).toBeNull();
          else {
            if (d.outside === null) throw new Error("no outside");
            expectPct(d.outside.value, e.out_value_pct, "out_value_pct");
            expect(Array.from(d.outside.nValid)).toEqual(e.out_n_valid);
            expectPct(d.outside.unc, e.out_unc_pct, "out_unc_pct");
          }
        } else {
          expectSame(d.pMean, flat(e.p_mean as Num[][]), "p_mean");
          expectSame(d.mode, e.region_mode as Num[], "region_mode", 0);
          expect(d.classes.map((k) => [k.id, k.name])).toEqual(ref.meta.classes.map((k) => [k.id, k.name]));
          if (e.out_p_mean === undefined) expect(d.outside).toBeNull();
          else {
            if (d.outside === null) throw new Error("no outside");
            expectSame(d.outside.pMean, flat(e.out_p_mean), "out_p_mean");
            expectSame(d.outside.mode, e.out_mode as Num[], "out_mode", 0);
            expect(Array.from(d.outside.nValid)).toEqual(e.out_n_valid);
            expectPct(d.outside.unc, e.out_unc_pct, "out_unc_pct");
          }
        }
      });

      if (d.kind === "continuous") {
        const cd = d as ExploreRegionContinuous;
        it("draws layers 1-5 and the uncertainty p50 lines at the reference values", () => {
          const { l, strokes, fills } = draw(cd);
          const [lo, hi] = cd.colour.clim;
          const rows = edgeRows(ref.meta.z, l.main);
          const x = (v: number): number => xPixel(v, lo, hi, cd.colour.log, l.main);
          const pct = e.value_pct as Num[][];
          const single = e.n_stats === 1;
          // 1, 2: outside p5 / p95 (1 px dashed 4 3) and p50 (2 px dashed 6 3), muted
          const outEdges = strokesOf(strokes, l.main, T.textMuted, 1, [4, 3]);
          const outMid = strokesOf(strokes, l.main, T.textMuted, 2, [6, 3]);
          if (e.out_value_pct !== undefined) {
            expect(outEdges.length).toBe(2);
            expectPath(outEdges[0], expectedStep(e.out_value_pct[0] as Num[], rows, x), "layer 1 outside p5");
            expectPath(outEdges[1], expectedStep(e.out_value_pct[2] as Num[], rows, x), "layer 1 outside p95");
            expect(outMid.length).toBe(1);
            expectPath(outMid[0], expectedStep(e.out_value_pct[1] as Num[], rows, x), "layer 2 outside p50");
          } else expect(outEdges.length + outMid.length).toBe(0);
          // 3: the sounding curves (1 px muted at clamp(10 / k, 0.05, 0.4); one sounding: 2 px)
          const curves = strokesOf(strokes, l.main, T.textMuted, single ? 2 : 1, []);
          const k = e.n_curves;
          expect(curves.length).toBe(k);
          (e.curves as Num[][]).forEach((row, j) => {
            expect(curves[j]?.alpha).toBe(posteriorCurveAlpha(k));
            expectPath(curves[j], expectedStep(row, rows, x), `layer 3 curve ${j}`);
          });
          // 4: the region p5-p95 band (fill kind-post alpha 0.25, 1 px text edges); none for one sounding
          const bandEdges = strokesOf(strokes, l.main, T.text, 1, []);
          const bandFill = fills.filter((f) => sameFrame(f.clip, l.main) && f.style === T.post);
          if (single) expect(bandEdges.length + bandFill.length).toBe(0);
          else {
            expect(bandFill.map((f) => f.alpha)).toEqual([0.25]);
            expect(bandEdges.length).toBe(2);
            expectPath(bandEdges[0], expectedStep(pct[0] as Num[], rows, x), "layer 4 region p5");
            expectPath(bandEdges[1], expectedStep(pct[2] as Num[], rows, x), "layer 4 region p95");
          }
          // 5: the region p50 (2 px text)
          const mid = strokesOf(strokes, l.main, T.text, 2, []);
          expect(mid.length).toBe(1);
          const drawn = expectPath(mid[0], expectedStep(pct[1] as Num[], rows, x), "layer 5 region p50");
          expect(drawn).toBe((pct[1] as Num[]).filter((v) => v !== null).length);
          // the uncertainty panel: region p50 (2 px text), outside p50 (2 px dashed muted), on its own linear axis
          if (e.unc_pct !== undefined && l.unc !== null && l.uncX !== null) {
            const u = l.unc;
            const ux = (v: number): number => xPixel(v, (l.uncX as { lo: number }).lo, (l.uncX as { hi: number }).hi, false, u);
            const urows = edgeRows(ref.meta.z, u);
            expectPath(strokesOf(strokes, u, T.text, 2, [])[0], expectedStep(e.unc_pct[1] as Num[], urows, ux), "uncertainty p50");
            if (e.out_unc_pct !== undefined) expectPath(strokesOf(strokes, u, T.textMuted, 2, [6, 3])[0], expectedStep(e.out_unc_pct[1] as Num[], urows, ux), "uncertainty outside p50");
          }
        });
      } else {
        const cd = d as ExploreRegionCategorical;
        it("draws the region and outside bars with widths p_mean x panel width", () => {
          const { l, rects } = draw(cd);
          expectBars(rects, l.main, cd.classes, e.p_mean as Num[][], edgeRows(ref.meta.z, l.main), "region bars");
          if (e.out_p_mean !== undefined) {
            if (l.outsideBar === null) throw new Error("no outside bar");
            expectBars(rects, l.outsideBar, cd.classes, e.out_p_mean, edgeRows(ref.meta.z, l.outsideBar), "outside bars");
          }
        });
      }
    });
  }

  describe("one sounding against ig.plot_post_stats (Tier 1)", () => {
    it("continuous: the drawn p50 is the figure's blue Median line, on the figure's x limits and scale", () => {
      const c = CASES.m1_one_median as Case;
      const fig = ref.figures.m1_one_median as Figure;
      const d = parsed(c) as ExploreRegionContinuous;
      expect(d.meta.stat).toBe("Median");
      expect(d.meta.n_stats).toBe(1);
      // same arrays: p5 = p50 = p95 = the only curve = the figure's Median, at the figure's depths
      const median = fig.Median as Num[];
      expectPct(d.value, [median, median, median], "value_pct vs plot_post_stats Median");
      expectSame(d.curve(0), median, "curve vs plot_post_stats Median");
      expect(Array.from(d.curveIndex)).toEqual([ref.meta.one_sounding]);
      expect(d.z).toEqual(fig.z);
      // same colormap / clim logic: the x limits and log scale of the middle panel, the colormap of the realizations
      expect([...d.colour.clim]).toEqual(fig.xlim);
      expect(d.colour.log).toBe(fig.xscale === "log");
      expect([fig.norm.vmin, fig.norm.vmax, fig.norm.log]).toEqual([...fig.xlim, true]);
      expect([...d.colour.lut]).toEqual(fig.lut);
      // drawn: the p50 at the Median, on the figure's axis; no band; the one curve 2 px
      const { l, strokes, fills } = draw(d);
      const rows = edgeRows(fig.z, l.main);
      const x = (v: number): number => xPixel(v, fig.xlim[0], fig.xlim[1], fig.xscale === "log", l.main);
      expectPath(strokesOf(strokes, l.main, T.text, 2, [])[0], expectedStep(median, rows, x), "p50 vs Median");
      expect(strokesOf(strokes, l.main, T.text, 1, []).length).toBe(0);
      expect(fills.filter((f) => f.style === T.post).length).toBe(0);
      expect(strokesOf(strokes, l.main, T.textMuted, 2, []).length).toBe(1);
    });

    it("discrete: the bars are the figure's P_class lines (1/n_accepted), in the figure's class colours", () => {
      const c = CASES.m2_one as Case;
      const fig = ref.figures.m2_one as Figure;
      const d = parsed(c) as ExploreRegionCategorical;
      const tol = 1 / ref.meta.n_accepted;
      const pClass = fig.P_class as number[][];
      expect(d.nClasses).toBe(pClass.length);
      pClass.forEach((row, k) =>
        row.forEach((v, li) => {
          const a = d.pMean[k * d.nLayers + li] as number;
          if (!(Math.abs(a - v) <= tol)) expect.fail(`p_mean[${k}, ${li}] ${a} vs P_class ${v} (tol 1/${ref.meta.n_accepted})`);
        }),
      );
      expect(d.classes.map((k) => k.colour)).toEqual(fig.class_colours);
      expect(d.z).toEqual(fig.z);
      // the region's most probable class is the arg-max of the figure's lines (first on ties)
      for (let li = 0; li < d.nLayers; li++) {
        let best = 0;
        pClass.forEach((row, k) => {
          if ((row[li] as number) > ((pClass[best] as number[])[li] as number)) best = k;
        });
        expect(d.mode[li], `mode of layer ${li}`).toBe(ref.meta.classes[best]?.id);
      }
      const { l, rects } = draw(d);
      expectBars(rects, l.main, d.classes, pClass, edgeRows(fig.z, l.main), "bars vs P_class", tol * l.main.pw + PX_TOL);
    });
  });

  it("the fallback answer says which statistics the file lacks", () => {
    const d = parsed(CASES.m1_fallback_median as Case);
    expect([d.meta.stat, d.meta.stat_fallback]).toEqual(["Median", true]);
    expect(missingStats("HarmonicMean", d.meta.stat, d.meta.stat_fallback)).toEqual(["HarmonicMean"]);
    const region = parsed(CASES.m1_region as Case);
    expect([region.meta.stat, region.meta.stat_fallback]).toEqual(["HarmonicMean", false]);
    expect(missingStats("HarmonicMean", region.meta.stat, region.meta.stat_fallback)).toEqual([]);
  });
});
