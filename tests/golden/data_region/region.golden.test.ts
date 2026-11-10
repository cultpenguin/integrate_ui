// Golden test of the data browser's ONE data plot (docs/design/data-browser.md, "One data plot: focus and region",
// §Layers, §Single-value data and §Tests (qa); AGENT.md rule 2). It replaces the 2026-11-04 test of the retired
// region data panel (`RegionDataPlot`, `regionDataLayout`).
//
// `region_reference.json` (make_region_reference.py, README.md beside it) holds, for a project the library wrote and
// inverted, the answers of the routes AS SENT (body and `X-Array-Meta`) for the browser's own requests (Nshowmax 200):
// `/data/sounding?nr=200` and `/data/prior?nr=200` of the focus (`plot.single`), `/data/region` (`n_curves` 200) and
// `/data/region/posterior` (`n_post_curves` 200, `percentiles` false) of three regions (`plot.region`), and the
// library's numbers (`np.nanpercentile` of the `ig.load_data` rows). pytest (test_data_plot_reference.py,
// test_region_reference.py) proves that those answers are the library's: `plot_data_prior_post`'s lines, the PRIOR
// and POST rows, `ig.load_data`. Here the stored bytes go through the browser's own parsers and `composeSounding`,
// and are drawn by the plot's drawing functions (`drawRegionPlot` in region mode; `drawDataPanel` and
// `drawHistogramPanel` in single mode, what `DataPlot` calls) on a canvas that records every path. Compared:
// - each layer's drawn vertices with its arrays (prior sample, posterior predicted realizations, observed curves,
//   observed p5–p95 band and p50, focus +-2 std band and d_obs), placed by hand on the drawn axis (1e-3 px); the
//   observed band and p50 with the LIBRARY percentiles, with gaps where `n_valid` is 0;
// - the layer order (the focus is drawn after every cloud), and each layer's style: token, width, dash, alpha (the
//   numbers of §Layers);
// - one sounding in the region: no band and no p50, and the posterior layer is `/data/sounding?nr=200` `d_pred`;
// - histogram mode: the bars are densities of the route's values (the library bins differently on purpose: 50 bins
//   over each sample's range against 30 over one shared range; only the values fed to the bins are the library's,
//   which pytest checks);
// - the tokens are the CSS custom properties of §Colours.
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { decodeSounding, parseSoundingMeta, type SoundingData } from "../../../src/web/src/viz/arrays";
import { composeSounding, decodePriorData, parsePriorDataMeta, type ComposeInput, type PriorData } from "../../../src/web/src/viz/dataArrays";
import { drawHistogramPanel } from "../../../src/web/src/viz/DataPlot";
import { HISTOGRAM_BINS, drawRegionHover, drawRegionPlot, regionPlotLayout, type RegionPlotInput } from "../../../src/web/src/viz/dataRegionLayout";
import { parseRegionData, parseRegionPosterior, postCurvesOf, type RegionData, type RegionPosterior } from "../../../src/web/src/viz/regionData";
import { drawDataPanel, type Frame } from "../../../src/web/src/viz/SoundingView";
import { readTokens, type VizTokens } from "../../../src/web/src/viz/tokens";
import reference from "./region_reference.json";

type Num = number | null;

interface Wire {
  header: string;
  body_b64: string;
}

interface PlotRegion {
  request: { path: string; data: number; n_curves: number };
  posterior_request: { path: string; data: number; n_post_curves: number; percentiles: boolean };
  focus: string;
  region: Wire;
  posterior: Wire;
  library: { n_selected: number; obs_pct: Num[][]; n_valid: number[] };
}

interface Reference {
  cases: Record<string, { region: Wire; library: { obs_pct: Num[][]; n_valid: number[]; unique: number[] } }>;
  plot: {
    meta: { post: string; nshowmax: number; nr_stored: number; focus: number; n_prior: number };
    single: Record<string, { request: { index: number; nr: number; data: number }; sounding: Wire; prior: Wire }>;
    region: Record<string, PlotRegion>;
  };
}

const ref = reference as unknown as Reference;
const PX_TOL = 1e-3;
const W = 800;
const H = 340; // DataPlot's default height
// Token stand-ins: the layers are told apart by these names (the drawing reads colours only from tokens).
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

// The numbers of §Layers (data-browser.md), written out here on purpose (not imported from the code under test).
const STYLE = {
  priorAlpha: 0.08,
  obsBandAlpha: 0.12,
  postAlpha: (n: number) => Math.min(0.4, Math.max(0.15, 40 / n)),
  obsAlpha: (n: number) => Math.min(0.5, Math.max(0.05, 15 / n)),
  obsMarkerPx: 3,
  p50Dash: [8, 4],
  focusBandAlpha: 0.2,
  focusDash: [4, 3],
  focusWidth: 2.5,
  focusMarkerPx: 4,
  haloPx: 6,
  singlePostAlpha: 0.4, // single mode's POSTERIOR_ALPHA (layer 3 at <= 100 curves)
  priorHistAlpha: 0.5,
  postHistAlpha: 0.4,
  obsOutlinePx: 1.5,
} as const;

// ---- the wire ---------------------------------------------------------------------------------------------------

function bytesOf(wire: Wire): ArrayBuffer {
  return Uint8Array.from(atob(wire.body_b64), (c) => c.charCodeAt(0)).buffer;
}

const valueOf = (v: Num): number => (v === null ? Number.NaN : v);

const sounding = (name: string): SoundingData => {
  const w = ref.plot.single[name]?.sounding as Wire;
  return decodeSounding(parseSoundingMeta(w.header), bytesOf(w));
};

const priorData = (name: string): PriorData => {
  const w = ref.plot.single[name]?.prior as Wire;
  return decodePriorData(parsePriorDataMeta(w.header), bytesOf(w));
};

/** The focus as the data browser builds it (`composeSounding`): observed data, its noise, d_pred and the prior sample. */
function focusOf(name: string): SoundingData {
  const s = sounding(name);
  return composeSounding({
    index: s.meta.index,
    nData: s.meta.nGates,
    label: s.meta.label,
    obs: s.dObs,
    std: s.dStd,
    noiseSource: s.meta.noiseSource as ComposeInput["noiseSource"],
    posterior: s,
    prior: priorData(name),
    line: s.meta.line,
    priorFound: true,
  });
}

const regionOf = (w: Wire): RegionData => parseRegionData(bytesOf(w), w.header);
const posteriorOf = (w: Wire): RegionPosterior => parseRegionPosterior(bytesOf(w), w.header);

function regionInput(name: string, focus: SoundingData | null = focusOf(ref.plot.region[name]?.focus as string)): RegionPlotInput {
  const c = ref.plot.region[name] as PlotRegion;
  return { focus, showPrior: true, noPrior: false, observed: regionOf(c.region), observedStale: false, posterior: posteriorOf(c.posterior), posteriorStale: false };
}

/** Rows `[n][G]` of a flat `[n * G]` array. */
const rowsOf = (flat: ArrayLike<number>, g: number): number[][] => Array.from({ length: flat.length / g }, (_, r) => Array.from({ length: g }, (_, i) => flat[r * g + i] as number));

// ---- a canvas that records what is drawn ----------------------------------------------------------------------------

type Op = ["M" | "L", number, number] | ["R", number, number, number, number];

interface Event {
  kind: "stroke" | "fill" | "fillRect";
  style: unknown;
  width: number;
  dash: number[];
  alpha: number;
  clip: Frame | null;
  ops: Op[];
}

interface State {
  strokeStyle: unknown;
  fillStyle: unknown;
  lineWidth: number;
  globalAlpha: number;
  dash: number[];
  clip: Frame | null;
}

/** A 2D context that keeps the state stack (save/restore) and records every stroke, fill and fillRect in order. */
function recordingCanvas(): { ctx: CanvasRenderingContext2D; events: Event[] } {
  const events: Event[] = [];
  let ops: Op[] = [];
  let state: State = { strokeStyle: "#000", fillStyle: "#000", lineWidth: 1, globalAlpha: 1, dash: [], clip: null };
  const stack: State[] = [];
  const record = (kind: Event["kind"], style: unknown, path: Op[]): void => {
    events.push({ kind, style, width: state.lineWidth, dash: [...state.dash], alpha: state.globalAlpha, clip: state.clip, ops: path });
  };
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
    },
    moveTo: (x: number, y: number) => ops.push(["M", x, y]),
    lineTo: (x: number, y: number) => ops.push(["L", x, y]),
    closePath: () => undefined,
    rect: (x: number, y: number, w: number, h: number) => ops.push(["R", x, y, w, h]),
    clip: () => {
      const r = ops[ops.length - 1];
      state.clip = r !== undefined && r[0] === "R" ? { left: r[1], top: r[2], pw: r[3], ph: r[4] } : null;
    },
    stroke: () => record("stroke", state.strokeStyle, ops),
    fill: () => record("fill", state.fillStyle, ops),
    fillRect: (x: number, y: number, w: number, h: number) => record("fillRect", state.fillStyle, [["R", x, y, w, h]]),
    strokeRect: () => undefined,
    fillText: () => undefined,
    measureText: (s: string) => ({ width: 6 * s.length }),
    translate: () => undefined,
    rotate: () => undefined,
  };
  return { ctx: c as unknown as CanvasRenderingContext2D, events };
}

/** Events inside the plot frame (the clip), i.e. the data layers, not the axes. */
const inFrame = (events: readonly Event[]): Event[] => events.filter((e) => e.clip !== null);

const sameDash = (a: readonly number[], b: readonly number[]): boolean => a.length === b.length && a.every((v, i) => v === b[i]);
const near = (a: number, b: number, tol = 1e-12): boolean => Math.abs(a - b) <= tol;

interface Pick {
  kind: Event["kind"];
  style: string;
  width?: number;
  dash?: readonly number[];
  alpha: number;
}

/** The indices (into `events`) of the events with this kind, token, width, dash and alpha. */
function find(events: readonly Event[], p: Pick): number[] {
  const out: number[] = [];
  events.forEach((e, i) => {
    if (e.kind !== p.kind || e.style !== p.style || !near(e.alpha, p.alpha)) return;
    if (p.width !== undefined && e.width !== p.width) return;
    if (p.dash !== undefined && !sameDash(e.dash, p.dash)) return;
    out.push(i);
  });
  return out;
}

const opsOf = (events: readonly Event[], idx: readonly number[]): Op[] => idx.flatMap((i) => (events[i] as Event).ops);

// ---- the axes, by hand ------------------------------------------------------------------------------------------

interface Axis {
  lo: number;
  hi: number;
  log: boolean;
  p0: number;
  p1: number;
}

/** The pixel of `v` (NaN when it cannot be placed: not finite, or <= 0 on a log axis). */
function px(a: Axis, v: number): number {
  if (!Number.isFinite(v) || (a.log && !(v > 0))) return Number.NaN;
  const f = a.log ? (Math.log(v) - Math.log(a.lo)) / (Math.log(a.hi) - Math.log(a.lo)) : (v - a.lo) / (a.hi - a.lo);
  return a.p0 + f * (a.p1 - a.p0);
}

/** Min and max of the finite (and, for a log axis, positive) values of `arrays`, padded as the plots pad (4 %). */
function paddedRange(arrays: readonly ArrayLike<number>[], log: boolean): { lo: number; hi: number } {
  let lo = Infinity;
  let hi = -Infinity;
  for (const a of arrays) {
    for (let i = 0; i < a.length; i++) {
      const v = a[i] as number;
      if (!Number.isFinite(v) || (log && !(v > 0))) continue;
      lo = Math.min(lo, v);
      hi = Math.max(hi, v);
    }
  }
  if (log) {
    const f = 10 ** (0.04 * Math.log10(hi / lo));
    return { lo: lo / f, hi: hi * f };
  }
  const d = (hi - lo) * 0.04;
  return { lo: lo - d, hi: hi + d };
}

/** x of the data numbers 0..G-1 (padded 3 %) and y on a log axis over `arrays`, in frame `f`. */
function curveAxes(f: Frame, g: number, arrays: readonly ArrayLike<number>[]): { x: number[]; y: Axis } {
  const pad = (g - 1) * 0.03;
  const xa: Axis = { lo: -pad, hi: g - 1 + pad, log: false, p0: f.left, p1: f.left + f.pw };
  const r = paddedRange(arrays, true);
  return { x: Array.from({ length: g }, (_, i) => px(xa, i)), y: { ...r, log: true, p0: f.top + f.ph, p1: f.top } };
}

/** The path of polylines through `rows`: a move at each start and after each value that cannot be placed. */
function polylines(rows: readonly (readonly number[])[], x: readonly number[], y: Axis): Op[] {
  const out: Op[] = [];
  for (const row of rows) {
    let open = false;
    row.forEach((v, i) => {
      const py = px(y, v);
      if (Number.isNaN(py)) {
        open = false;
        return;
      }
      out.push([open ? "L" : "M", x[i] as number, py]);
      open = true;
    });
  }
  return out;
}

/** Closed rings between `lo` and `hi` per run of data numbers where both exist: `hi` forward, then `lo` backward. */
function bandRings(lo: readonly number[], hi: readonly number[], x: readonly number[], y: Axis): Op[] {
  const out: Op[] = [];
  let run: number[] = [];
  const flush = (): void => {
    if (run.length >= 2) {
      run.forEach((i, k) => out.push([k === 0 ? "M" : "L", x[i] as number, px(y, hi[i] as number)]));
      [...run].reverse().forEach((i) => out.push(["L", x[i] as number, px(y, lo[i] as number)]));
    }
    run = [];
  };
  lo.forEach((v, i) => {
    if (Number.isFinite(v) && Number.isFinite(hi[i] as number) && (hi[i] as number) > 0) run.push(i);
    else flush();
  });
  flush();
  return out;
}

/** Squares of `size` px centred on every value of `rows` that can be placed. */
function markers(rows: readonly (readonly number[])[], x: readonly number[], y: Axis, size: number): Op[] {
  const out: Op[] = [];
  for (const row of rows) {
    row.forEach((v, i) => {
      const py = px(y, v);
      if (!Number.isNaN(py)) out.push(["R", (x[i] as number) - size / 2, py - size / 2, size, size]);
    });
  }
  return out;
}

function expectOps(actual: readonly Op[], expected: readonly Op[], what: string): void {
  expect(actual.length, `${what}: vertices`).toBe(expected.length);
  expected.forEach((e, k) => {
    const a = actual[k] as Op;
    if (a[0] !== e[0]) expect.fail(`${what} vertex ${k}: ${a[0]}, expected ${e[0]} (a gap where a value is missing)`);
    for (let j = 1; j < e.length; j++) {
      if (!(Math.abs((a[j] as number) - (e[j] as number)) <= PX_TOL)) expect.fail(`${what} vertex ${k}[${j}]: ${a[j]} != ${e[j]} px`);
    }
  });
}

const libraryRows = (pct: Num[][]): number[][] => pct.map((row) => row.map(valueOf));
const gatedRows = (pct: number[][], nValid: readonly number[]): number[][] => pct.map((row) => row.map((v, i) => ((nValid[i] as number) > 0 ? v : Number.NaN)));

// ---- the tokens ------------------------------------------------------------------------------------------------

describe("the plot's colours are design tokens (data-browser.md §Colours, AGENT.md rule 7)", () => {
  const g = globalThis as unknown as Record<string, unknown>;
  const saved = { document: g.document, getComputedStyle: g.getComputedStyle };
  afterEach(() => {
    g.document = saved.document;
    g.getComputedStyle = saved.getComputedStyle;
  });

  it("reads prior, posterior, observed, halo and hover colours from the documented custom properties", () => {
    g.document = { documentElement: {} };
    g.getComputedStyle = () => ({ getPropertyValue: (name: string) => name });
    const t = readTokens();
    expect({ prior: t.prior, posterior: t.text, observed: t.series, halo: t.surface, hover: t.accent }).toEqual({
      prior: "--color-kind-prior",
      posterior: "--color-text",
      observed: "--color-kind-data",
      halo: "--color-surface",
      hover: "--color-accent",
    });
    const here = dirname(fileURLToPath(import.meta.url));
    const css = readFileSync(resolve(here, "../../../src/web/src/styles/tokens.css"), "utf8");
    for (const name of ["--color-kind-prior", "--color-text", "--color-kind-data", "--color-surface", "--color-accent"]) {
      // defined for the light theme and again for the dark one
      expect(css.split(`${name}:`).length - 1, name).toBeGreaterThanOrEqual(2);
    }
  });
});

// ---- the reference -----------------------------------------------------------------------------------------------

describe("the stored answers are the browser's requests (Nshowmax 200)", () => {
  it("holds single mode of D1 and D3 and three regions", () => {
    expect(Object.keys(ref.plot.single).sort()).toEqual(["d1", "d3"]);
    expect(Object.keys(ref.plot.region).sort()).toEqual(["d1", "d3", "one"]);
    for (const s of Object.values(ref.plot.single)) expect(s.request.nr).toBe(200);
    for (const r of Object.values(ref.plot.region)) {
      expect(r.request.n_curves).toBe(200);
      expect(r.posterior_request).toMatchObject({ n_post_curves: 200, percentiles: false });
    }
    expect(ref.plot.meta.nr_stored).toBeGreaterThan(200);
  });

  it("decodes the region answers: curves, their soundings, and the posterior rows by divmod", () => {
    const o = regionOf(ref.plot.region.d1?.region as Wire);
    const p = posteriorOf(ref.plot.region.d1?.posterior as Wire);
    const pc = postCurvesOf(p);
    expect(o.meta.n_selected).toBe(144);
    expect(o.nCurves).toBe(144); // fewer soundings than 200: every curve
    expect(pc.n).toBe(200);
    expect(p.hasPercentiles).toBe(false);
    expect([pc.soundings, pc.perMin, pc.perMax]).toEqual([144, 1, 2]); // divmod(200, 144) = (1, 56)
    expect(new Set(pc.index)).toEqual(new Set(o.curveIndex));
  });
});

// ---- single mode -------------------------------------------------------------------------------------------------

describe("single mode (no region): the layers of plot_data_prior_post(i_plot=i, nr=200)", () => {
  const d = focusOf("d1");
  const prior = priorData("d1");
  const g = d.meta.nGates;
  const { ctx, events: all } = recordingCanvas();
  drawDataPanel(ctx, W, H, d, T, true);
  const ev = inFrame(all);
  const frame = (ev[0] as Event).clip as Frame;
  const obs = Array.from(d.dObs as Float32Array);
  const std = Array.from(d.dStd as Float32Array);
  const upper = obs.map((v, i) => v + 2 * (std[i] as number));
  const lower = obs.map((v, i) => v - 2 * (std[i] as number));
  const { x, y } = curveAxes(frame, g, [d.dPred as Float32Array, obs, upper, lower, prior.sample]);

  it("draws the 200 prior rows of /data/prior, faint, in the prior token", () => {
    expect(prior.nr).toBe(200);
    const idx = find(ev, { kind: "stroke", style: "prior", width: 1, alpha: STYLE.priorAlpha });
    expectOps(opsOf(ev, idx), polylines(rowsOf(prior.sample, g), x, y), "prior");
  });

  it("draws the 200 d_pred rows of /data/sounding?nr=200 in order (the figure's black lines)", () => {
    expect(d.nr).toBe(200);
    const idx = find(ev, { kind: "stroke", style: "text", width: 1, alpha: STYLE.singlePostAlpha });
    expectOps(opsOf(ev, idx), polylines(rowsOf(d.dPred as Float32Array, g), x, y), "posterior");
  });

  it("draws d_obs -/+ 2 d_std (the figure's red lines) dashed and d_obs (its red dots) on top, with a gap", () => {
    expect(obs.filter((v) => Number.isNaN(v)).length).toBe(2);
    const fill = find(ev, { kind: "fill", style: "series", alpha: STYLE.focusBandAlpha });
    expectOps(opsOf(ev, fill), bandRings(lower, upper, x, y), "focus band");
    const edges = find(ev, { kind: "stroke", style: "series", width: 1, dash: STYLE.focusDash, alpha: 1 });
    expect(edges.length).toBe(2);
    expectOps(opsOf(ev, [edges[0] as number]), polylines([upper], x, y), "upper edge");
    expectOps(opsOf(ev, [edges[1] as number]), polylines([lower], x, y), "lower edge");
    const line = find(ev, { kind: "stroke", style: "series", width: STYLE.focusWidth, alpha: 1 });
    expectOps(opsOf(ev, line), polylines([obs], x, y), "d_obs");
    const dots = find(ev, { kind: "fillRect", style: "series", alpha: 1 });
    expectOps(opsOf(ev, dots), markers([obs], x, y, STYLE.focusMarkerPx), "d_obs markers");
    // back to front: prior, posterior, band, edges, d_obs
    const first = (i: number[]): number => Math.min(...i);
    const last = (i: number[]): number => Math.max(...i);
    const priorIdx = find(ev, { kind: "stroke", style: "prior", alpha: STYLE.priorAlpha });
    const postIdx = find(ev, { kind: "stroke", style: "text", alpha: STYLE.singlePostAlpha });
    expect(last(priorIdx)).toBeLessThan(first(postIdx));
    expect(last(postIdx)).toBeLessThan(first(fill));
    expect(last(fill)).toBeLessThan(first(edges));
    expect(last(edges)).toBeLessThan(first(line));
  });
});

describe("single mode, one value per sounding: the histograms of plot_data_prior_post", () => {
  const d = focusOf("d3");
  const prior = priorData("d3");
  const { ctx, events: all } = recordingCanvas();
  drawHistogramPanel(ctx, W, H, d, T, true);
  const ev = inFrame(all);
  const f = (ev[0] as Event).clip as Frame;
  const obs = (d.dObs as Float32Array)[0] as number;
  const std = (d.dStd as Float32Array)[0] as number;
  const xr = paddedRange([prior.sample, d.dPred as Float32Array, [obs], [obs - 2 * std, obs + 2 * std]], false);
  const xa: Axis = { ...xr, log: false, p0: f.left, p1: f.left + f.pw };

  it("bins the route's 200 prior values and 200 d_pred values (the arrays the library gives plt.hist)", () => {
    expect([prior.nr, d.nr]).toEqual([200, 200]);
    const hist = (values: ArrayLike<number>): number[] => {
      const out = new Array<number>(HISTOGRAM_BINS).fill(0);
      const width = (xr.hi - xr.lo) / HISTOGRAM_BINS;
      for (let i = 0; i < values.length; i++) out[Math.min(HISTOGRAM_BINS - 1, Math.floor(((values[i] as number) - xr.lo) / width))]! += 1 / (values.length * width);
      return out;
    };
    const hp = hist(prior.sample);
    const hq = hist(d.dPred as Float32Array);
    const top = Math.max(...hp, ...hq) * 1.08;
    const ya: Axis = { lo: 0, hi: top, log: false, p0: f.top + f.ph, p1: f.top };
    for (const [h, style, alpha] of [
      [hp, "prior", STYLE.priorHistAlpha],
      [hq, "text", STYLE.postHistAlpha],
    ] as const) {
      const bars = find(ev, { kind: "fillRect", style, alpha }).map((i) => (ev[i] as Event).ops[0] as Op);
      const expected = h.flatMap((v, b) => (v > 0 ? [{ b, y: px(ya, v), x: px(xa, xr.lo + (b * (xr.hi - xr.lo)) / HISTOGRAM_BINS) }] : []));
      expect(bars.length, `${style} bars`).toBe(expected.length);
      bars.forEach((r, k) => {
        const e = expected[k] as { y: number; x: number };
        expect(Math.abs((r[1] as number) - e.x), `${style} bar ${k} x`).toBeLessThanOrEqual(PX_TOL);
        expect(Math.abs((r[2] as number) - e.y), `${style} bar ${k} top`).toBeLessThanOrEqual(PX_TOL);
      });
    }
  });

  it("draws d_obs as a vertical line with dashed lines at +-2 std", () => {
    const line = find(ev, { kind: "stroke", style: "series", width: STYLE.focusWidth, alpha: 1 });
    expect(line.length).toBe(1);
    const o = (ev[line[0] as number] as Event).ops;
    expect(Math.abs((o[0]?.[1] as number) - px(xa, obs))).toBeLessThanOrEqual(PX_TOL);
    const dashed = find(ev, { kind: "stroke", style: "series", width: 1, dash: STYLE.focusDash, alpha: 1 }).map((i) => (ev[i] as Event).ops[0]?.[1] as number);
    expect(dashed.length).toBe(2);
    expect(Math.abs((dashed[0] as number) - px(xa, obs - 2 * std))).toBeLessThanOrEqual(PX_TOL);
    expect(Math.abs((dashed[1] as number) - px(xa, obs + 2 * std))).toBeLessThanOrEqual(PX_TOL);
  });
});

// ---- region mode -------------------------------------------------------------------------------------------------

describe("region mode: the layers back to front (§Layers in region mode)", () => {
  const c = ref.plot.region.d1 as PlotRegion;
  const input = regionInput("d1");
  const focus = input.focus as SoundingData;
  const o = input.observed as RegionData;
  const pc = postCurvesOf(input.posterior as RegionPosterior);
  const prior = priorData("d1");
  const g = o.nGates;
  const { ctx, events: all } = recordingCanvas();
  const layout = drawRegionPlot(ctx, W, H, input, T, null);
  const ev = inFrame(all);
  const frame = (ev[0] as Event).clip as Frame;
  const lib = libraryRows(c.library.obs_pct);
  const obs = Array.from(focus.dObs as Float32Array);
  const std = Array.from(focus.dStd as Float32Array);
  const upper = obs.map((v, i) => v + 2 * (std[i] as number));
  const lower = obs.map((v, i) => v - 2 * (std[i] as number));
  // the axis covers layers 1 to 8 (prior shown): positive values only
  const { x, y } = curveAxes(frame, g, [prior.sample, obs, upper, lower, o.curves, o.obs.p5, o.obs.p50, o.obs.p95, pc.curves]);

  const layer = {
    prior: find(ev, { kind: "stroke", style: "prior", width: 1, dash: [], alpha: STYLE.priorAlpha }),
    band: find(ev, { kind: "fill", style: "series", alpha: STYLE.obsBandAlpha }),
    post: find(ev, { kind: "stroke", style: "text", width: 1, dash: [], alpha: STYLE.postAlpha(200) }),
    curves: find(ev, { kind: "stroke", style: "series", width: 1, dash: [], alpha: STYLE.obsAlpha(o.nCurves) }),
    curveMarks: find(ev, { kind: "fill", style: "series", alpha: STYLE.obsAlpha(o.nCurves) }),
    edges: find(ev, { kind: "stroke", style: "series", width: 1, dash: [], alpha: 1 }),
    p50: find(ev, { kind: "stroke", style: "series", width: 2, dash: STYLE.p50Dash, alpha: 1 }),
    focusBand: find(ev, { kind: "fill", style: "series", alpha: STYLE.focusBandAlpha }),
    focusEdges: find(ev, { kind: "stroke", style: "series", width: 1, dash: STYLE.focusDash, alpha: 1 }),
    halo: find(ev, { kind: "stroke", style: "surface", width: STYLE.haloPx, alpha: 1 }),
    focus: find(ev, { kind: "stroke", style: "series", width: STYLE.focusWidth, alpha: 1 }),
  };

  it("lays out what DataPlot lays out (the hover pick uses the same scales)", () => {
    expect(layout).not.toBeNull();
    const l = regionPlotLayout(input, W, H);
    expect(l?.y.lo).toBe(layout?.y.lo);
    expect(l?.y.hi).toBe(layout?.y.hi);
    expect(near(layout?.y.lo as number, y.lo, 1e-9 * y.lo) && near(layout?.y.hi as number, y.hi, 1e-9 * y.hi)).toBe(true);
  });

  it("1: the prior sample of /data/prior?nr=200 (the focus's), faint", () => {
    expectOps(opsOf(ev, layer.prior), polylines(rowsOf(prior.sample, g), x, y), "prior");
  });

  it("2 and 5: the observed band is the LIBRARY's p5–p95 over all the region's soundings, edges opaque", () => {
    expect(o.meta.n_selected).toBe(c.library.n_selected);
    expect(Array.from(o.nValid)).toEqual(c.library.n_valid);
    expectOps(opsOf(ev, layer.band), bandRings(lib[0] as number[], lib[2] as number[], x, y), "band fill");
    expect(layer.edges.length).toBe(2);
    expectOps(opsOf(ev, [layer.edges[0] as number]), polylines([lib[0] as number[]], x, y), "p5 edge");
    expectOps(opsOf(ev, [layer.edges[1] as number]), polylines([lib[2] as number[]], x, y), "p95 edge");
  });

  it("6: the observed p50 is the library's median, 2 px long dashes", () => {
    expectOps(opsOf(ev, layer.p50), polylines([lib[1] as number[]], x, y), "p50");
  });

  it("3: the 200 posterior predicted realizations of /data/region/posterior, alpha clamp(40/n, 0.15, 0.4)", () => {
    expect(pc.n).toBe(200);
    expectOps(opsOf(ev, layer.post), polylines(rowsOf(pc.curves, g), x, y), "posterior");
  });

  it("4: the observed curves of /data/region (n_curves 200) as thin lines with 3 px squares", () => {
    expectOps(opsOf(ev, layer.curves), polylines(rowsOf(o.curves, g), x, y), "observed curves");
    expectOps(opsOf(ev, layer.curveMarks), markers(rowsOf(o.curves, g), x, y, STYLE.obsMarkerPx), "observed markers");
  });

  it("7 and 8: the focus's +-2 std band and d_obs over a surface halo, as single mode", () => {
    expectOps(opsOf(ev, layer.focusBand), bandRings(lower, upper, x, y), "focus band");
    expect(layer.focusEdges.length).toBe(2);
    expectOps(opsOf(ev, [layer.focusEdges[0] as number]), polylines([upper], x, y), "focus upper");
    expectOps(opsOf(ev, [layer.focusEdges[1] as number]), polylines([lower], x, y), "focus lower");
    expectOps(opsOf(ev, layer.halo), polylines([obs], x, y), "halo");
    expectOps(opsOf(ev, layer.focus), polylines([obs], x, y), "focus d_obs");
    const marks = find(ev, { kind: "fill", style: "series", alpha: 1 });
    expectOps(opsOf(ev, marks), markers([obs], x, y, STYLE.focusMarkerPx), "focus markers");
  });

  it("draws the layers in the contract's order: the focus on top of every cloud", () => {
    const first = (i: number[]): number => Math.min(...i);
    const last = (i: number[]): number => Math.max(...i);
    const order = [layer.prior, layer.band, layer.post, layer.curves, layer.edges, layer.p50, layer.focusBand, layer.focusEdges, layer.halo, layer.focus];
    for (const l of order) expect(l.length).toBeGreaterThan(0);
    for (let k = 1; k < order.length; k++) expect(last(order[k - 1] as number[]), `layer ${k} after ${k - 1}`).toBeLessThan(first(order[k] as number[]));
    expect(last(layer.curveMarks)).toBeLessThan(first(layer.edges));
    // nothing but layers 1–8 inside the frame
    const known = new Set(Object.values(layer).flat().concat(find(ev, { kind: "fill", style: "surface", alpha: 1 }), find(ev, { kind: "fill", style: "series", alpha: 1 })));
    expect(ev.length).toBe(known.size);
  });

  it("does not draw the focus's own d_pred in region mode (one posterior family)", () => {
    const own = polylines(rowsOf(focus.dPred as Float32Array, g), x, y);
    const drawn = opsOf(ev, layer.post);
    expect(drawn.length).toBe(polylines(rowsOf(pc.curves, g), x, y).length);
    expect(find(ev, { kind: "stroke", style: "text", alpha: STYLE.singlePostAlpha }).length).toBe(0);
    expect(own.length).toBeGreaterThan(0);
  });

  it("9: the hovered curve, 2 px accent over a 4 px text halo", () => {
    const rec = recordingCanvas();
    drawRegionHover(rec.ctx, layout as NonNullable<typeof layout>, o.curve(0), T);
    const hev = inFrame(rec.events);
    const halo = find(hev, { kind: "stroke", style: "text", width: 4, alpha: 1 });
    const line = find(hev, { kind: "stroke", style: "accent", width: 2, alpha: 1 });
    expect(halo.length).toBe(1);
    expect(line.length).toBe(1);
    expect(halo[0] as number).toBeLessThan(line[0] as number);
    expectOps(opsOf(hev, line), polylines([Array.from(o.curve(0))], x, y), "hovered curve");
  });
});

describe("region mode with data numbers no sounding has a value for: gaps, never bridged", () => {
  // the 2026-11-04 case `data_d2_cd`: DATA.h5 /D2 (noise from Cd), 7 soundings, the last data number empty; no
  // posterior (a DATA file), no prior layer (the PRIOR has no /D2), the focus still loading (null)
  const c = ref.cases.data_d2_cd as Reference["cases"][string];
  const o = regionOf(c.region);
  const input: RegionPlotInput = { focus: null, showPrior: true, noPrior: false, observed: o, observedStale: false, posterior: null, posteriorStale: false };
  const { ctx, events: all } = recordingCanvas();
  drawRegionPlot(ctx, W, H, input, T, null);
  const ev = inFrame(all);
  const frame = (ev[0] as Event).clip as Frame;
  const g = o.nGates;
  const lib = gatedRows(libraryRows(c.library.obs_pct), c.library.n_valid);
  const { x, y } = curveAxes(frame, g, [o.curves, ...lib]);

  it("ends the band, its edges and the p50 at the empty data number (the library's NaN)", () => {
    expect(c.library.n_valid[g - 1]).toBe(0);
    expectOps(opsOf(ev, find(ev, { kind: "fill", style: "series", alpha: STYLE.obsBandAlpha })), bandRings(lib[0] as number[], lib[2] as number[], x, y), "band");
    const edges = find(ev, { kind: "stroke", style: "series", width: 1, dash: [], alpha: 1 });
    expectOps(opsOf(ev, edges), polylines([lib[0] as number[], lib[2] as number[]], x, y), "edges");
    expectOps(opsOf(ev, find(ev, { kind: "stroke", style: "series", width: 2, dash: STYLE.p50Dash, alpha: 1 })), polylines([lib[1] as number[]], x, y), "p50");
    expect(opsOf(ev, edges).every((op) => op[1] < (x[g - 1] as number) - 1)).toBe(true);
  });

  it("draws every curve (7 soundings: fewer than 200), and no prior or posterior layer", () => {
    expect(o.nCurves).toBe(7);
    expectOps(opsOf(ev, find(ev, { kind: "stroke", style: "series", width: 1, alpha: STYLE.obsAlpha(7) })), polylines(rowsOf(o.curves, g), x, y), "curves");
    expect(find(ev, { kind: "stroke", style: "prior", alpha: STYLE.priorAlpha }).length).toBe(0);
    expect(ev.filter((e) => e.style === "text").length).toBe(0);
  });
});

describe("region mode with one sounding: no band, and the posterior is /data/sounding?nr=200", () => {
  const input = regionInput("one");
  const focus = input.focus as SoundingData;
  const o = input.observed as RegionData;
  const pc = postCurvesOf(input.posterior as RegionPosterior);
  const g = o.nGates;
  const { ctx, events: all } = recordingCanvas();
  drawRegionPlot(ctx, W, H, input, T, null);
  const ev = inFrame(all);

  it("draws no observed band, band edges or p50 (no spread)", () => {
    expect(o.meta.n_selected).toBe(1);
    expect(find(ev, { kind: "fill", style: "series", alpha: STYLE.obsBandAlpha }).length).toBe(0);
    expect(find(ev, { kind: "stroke", style: "series", width: 1, dash: [], alpha: 1 }).length).toBe(0);
    expect(find(ev, { kind: "stroke", style: "series", width: 2, dash: STYLE.p50Dash, alpha: 1 }).length).toBe(0);
  });

  it("draws as layer 3 exactly the focus's d_pred of /data/sounding?nr=200 (the same float32 values)", () => {
    expect(pc.n).toBe(200);
    expect(Array.from(pc.index).every((i) => i === focus.meta.index)).toBe(true);
    expect(Array.from(pc.curves)).toEqual(Array.from(focus.dPred as Float32Array));
    const frame = (ev[0] as Event).clip as Frame;
    const obs = Array.from(focus.dObs as Float32Array);
    const std = Array.from(focus.dStd as Float32Array);
    const prior = priorData("d1");
    const { x, y } = curveAxes(frame, g, [prior.sample, obs, obs.map((v, i) => v + 2 * (std[i] as number)), obs.map((v, i) => v - 2 * (std[i] as number)), o.curves, pc.curves]);
    expectOps(opsOf(ev, find(ev, { kind: "stroke", style: "text", width: 1, alpha: STYLE.postAlpha(200) })), polylines(rowsOf(focus.dPred as Float32Array, g), x, y), "posterior");
    expectOps(opsOf(ev, find(ev, { kind: "stroke", style: "series", width: 1, alpha: STYLE.obsAlpha(1) })), polylines([obs], x, y), "the one observed curve");
  });
});

describe("region mode, one value per sounding (§Single-value data): histograms over one shared range", () => {
  const c = ref.plot.region.d3 as PlotRegion;
  const input = regionInput("d3");
  const focus = input.focus as SoundingData;
  const o = input.observed as RegionData;
  const pc = postCurvesOf(input.posterior as RegionPosterior);
  const prior = priorData("d3");
  const { ctx, events: all } = recordingCanvas();
  const layout = drawRegionPlot(ctx, W, H, input, T, null);
  const ev = inFrame(all);
  const f = (ev[0] as Event).clip as Frame;
  const obs = (focus.dObs as Float32Array)[0] as number;
  const std = (focus.dStd as Float32Array)[0] as number;
  const lib = libraryRows(c.library.obs_pct).map((r) => r[0] as number);
  const xr = paddedRange([prior.sample, [obs, obs - 2 * std, obs + 2 * std], o.curves, o.obs.p5, o.obs.p50, o.obs.p95, pc.curves], false);
  const xa: Axis = { ...xr, log: false, p0: f.left, p1: f.left + f.pw };
  const width = (xr.hi - xr.lo) / HISTOGRAM_BINS;
  const hist = (values: ArrayLike<number>): number[] => {
    const out = new Array<number>(HISTOGRAM_BINS).fill(0);
    for (let i = 0; i < values.length; i++) out[Math.min(HISTOGRAM_BINS - 1, Math.floor(((values[i] as number) - xr.lo) / width))]! += 1 / (values.length * width);
    return out;
  };
  const hp = hist(prior.sample);
  const hq = hist(pc.curves);
  const ho = hist(o.curves);
  const ya: Axis = { lo: 0, hi: Math.max(...hp, ...hq, ...ho) * 1.08, log: false, p0: f.top + f.ph, p1: f.top };

  it("is the histogram layout", () => {
    expect(layout?.histogram).toBe(true);
    expect([prior.nr, pc.n, o.nCurves]).toEqual([200, 200, 144]);
  });

  it("1 and 2: filled bars of the 200 prior and 200 posterior values (densities of the route's values)", () => {
    for (const [h, style, alpha] of [
      [hp, "prior", STYLE.priorHistAlpha],
      [hq, "text", STYLE.postHistAlpha],
    ] as const) {
      const bars = find(ev, { kind: "fillRect", style, alpha }).map((i) => (ev[i] as Event).ops[0] as Op);
      const expected = h.flatMap((v, b) => (v > 0 ? [{ x: px(xa, xr.lo + b * width), y: px(ya, v) }] : []));
      expect(bars.length, `${style} bars`).toBe(expected.length);
      bars.forEach((r, k) => {
        expect(Math.abs((r[1] as number) - (expected[k]?.x as number)), `${style} bar ${k} x`).toBeLessThanOrEqual(PX_TOL);
        expect(Math.abs((r[2] as number) - (expected[k]?.y as number)), `${style} bar ${k} top`).toBeLessThanOrEqual(PX_TOL);
      });
    }
  });

  it("3: a step outline (no fill) of the 144 observed values", () => {
    const outline = find(ev, { kind: "stroke", style: "series", width: STYLE.obsOutlinePx, alpha: 1 });
    expect(outline.length).toBe(1);
    const bottom = f.top + f.ph;
    const expected: Op[] = [["M", px(xa, xr.lo), bottom]];
    ho.forEach((v, b) => expected.push(["L", px(xa, xr.lo + b * width), px(ya, v)], ["L", px(xa, xr.lo + (b + 1) * width), px(ya, v)]));
    expected.push(["L", px(xa, xr.hi), bottom]);
    expectOps(opsOf(ev, outline), expected, "observed outline");
  });

  it("4: the library's p5–p95 as a span with solid edges and its p50 long-dashed", () => {
    const span = find(ev, { kind: "fillRect", style: "series", alpha: STYLE.obsBandAlpha }).map((i) => (ev[i] as Event).ops[0] as Op);
    expect(span.length).toBe(1);
    expect(Math.abs((span[0]?.[1] as number) - px(xa, lib[0] as number))).toBeLessThanOrEqual(PX_TOL);
    expect(Math.abs((span[0]?.[1] as number) + (span[0]?.[3] as number) - px(xa, lib[2] as number))).toBeLessThanOrEqual(PX_TOL);
    const edges = find(ev, { kind: "stroke", style: "series", width: 1, dash: [], alpha: 1 }).map((i) => (ev[i] as Event).ops[0]?.[1] as number);
    expect(edges.length).toBe(2);
    expect(Math.abs((edges[0] as number) - px(xa, lib[0] as number))).toBeLessThanOrEqual(PX_TOL);
    expect(Math.abs((edges[1] as number) - px(xa, lib[2] as number))).toBeLessThanOrEqual(PX_TOL);
    const p50 = find(ev, { kind: "stroke", style: "series", width: 2, dash: STYLE.p50Dash, alpha: 1 }).map((i) => (ev[i] as Event).ops[0]?.[1] as number);
    expect(p50.length).toBe(1);
    expect(Math.abs((p50[0] as number) - px(xa, lib[1] as number))).toBeLessThanOrEqual(PX_TOL);
  });

  it("5: the focus on top: a vertical d_obs over a surface halo, dashed +-2 std", () => {
    const halo = find(ev, { kind: "stroke", style: "surface", width: STYLE.haloPx, alpha: 1 });
    const line = find(ev, { kind: "stroke", style: "series", width: STYLE.focusWidth, alpha: 1 });
    expect([halo.length, line.length]).toEqual([1, 1]);
    expect(Math.abs(((ev[line[0] as number] as Event).ops[0]?.[1] as number) - px(xa, obs))).toBeLessThanOrEqual(PX_TOL);
    const clouds = [...find(ev, { kind: "fillRect", style: "prior", alpha: STYLE.priorHistAlpha }), ...find(ev, { kind: "fillRect", style: "text", alpha: STYLE.postHistAlpha }), ...find(ev, { kind: "stroke", style: "series", width: STYLE.obsOutlinePx, alpha: 1 })];
    expect(Math.max(...clouds)).toBeLessThan(halo[0] as number);
    expect(halo[0] as number).toBeLessThan(line[0] as number);
    const dashed = find(ev, { kind: "stroke", style: "series", width: 1, dash: STYLE.focusDash, alpha: 1 }).map((i) => (ev[i] as Event).ops[0]?.[1] as number);
    expect(dashed.length).toBe(2);
    expect(Math.abs((dashed[0] as number) - px(xa, obs - 2 * std))).toBeLessThanOrEqual(PX_TOL);
    expect(Math.abs((dashed[1] as number) - px(xa, obs + 2 * std))).toBeLessThanOrEqual(PX_TOL);
  });
});
