// Golden test of the region data panel against the library (docs/design/data-browser.md, "Region data panel" /
// "Golden test"; AGENT.md rule 2). `region_reference.json` (make_region_reference.py, README.md beside it) holds, for
// four regions of a project the library wrote and inverted:
// - the answers of `POST data/region` and `POST data/region/posterior` (body and `X-Array-Meta`, as sent), and
// - the library's numbers: `np.nanpercentile([5, 50, 95])` of the `ig.load_data` rows (d_obs, d_std or sqrt(diag Cd)),
//   the finite counts, the `ig.load_data` rows of `curve_index`, the PRIOR's first 5000 realizations, and the
//   p5/p50/p95 across the median posterior predicted data `ig.plot_data_prior_post` draws for each `post_index`.
// The wire goes through the browser's own parsers (`parseRegionData`, `parseRegionPosterior`) and layout
// (`regionLayout`, `gated`, `lineVertices`: what `drawRegionData` strokes for layers 3, 6 and 7). Compared: the decoded
// p5/p50/p95, counts, curves and indices with the library (float32 wire: 1e-6 relative, NaN at the same places), and
// the drawn y of layers 3, 6 and 7 with the library value placed on the panel's log axis by hand (1e-3 px), gaps where
// no selected sounding has a value.
import { describe, expect, it } from "vitest";
import { parseRegionData, parseRegionPosterior, type Percentiles, type RegionData, type RegionPosterior } from "../../../src/web/src/viz/regionData";
import { DEFAULT_REGION_LAYERS, gated, regionLayout } from "../../../src/web/src/viz/regionDataLayout";
import { lineVertices, type Scale } from "../../../src/web/src/viz/soundingLayout";
import reference from "./region_reference.json";

type Num = number | null;

interface Wire {
  header: string;
  body_b64: string;
}

interface Library {
  unique: number[];
  seed: number;
  id_prior: number;
  n_prior_rows: number;
  obs_pct: Num[][];
  std_pct: Num[][];
  n_valid: number[];
  curves: Num[][] | null;
  prior_pct: Num[][] | null;
  post_median?: Num[][];
  post_pct?: Num[][];
  post_files?: string[];
}

interface Case {
  request: { path: string; data: number; prior?: string; n_curves: number };
  region: Wire;
  posterior?: Wire;
  library: Library;
}

interface Reference {
  meta: { n_curves: number; max_soundings: number; nr: number; post_bin: string[] };
  cases: Record<string, Case>;
}

const ref = reference as unknown as Reference;
const RTOL = 1e-6;
const PX_TOL = 1e-3;
const W = 800;
const H = 320;

function bytesOf(wire: Wire): ArrayBuffer {
  const bytes = Uint8Array.from(atob(wire.body_b64), (c) => c.charCodeAt(0));
  return bytes.buffer;
}

const valueOf = (v: Num): number => (v === null ? Number.NaN : v);

function expectSame(actual: ArrayLike<number>, expected: readonly Num[], what: string): void {
  expect(actual.length, `${what}: length`).toBe(expected.length);
  for (let i = 0; i < expected.length; i++) {
    const a = actual[i] as number;
    const e = expected[i] as Num;
    if (e === null) {
      if (!Number.isNaN(a)) expect.fail(`${what}[${i}]: ${a}, the library has NaN`);
      continue;
    }
    if (!(Math.abs(a - e) <= RTOL * Math.abs(e))) expect.fail(`${what}[${i}]: ${a} != ${e} (rel ${RTOL})`);
  }
}

function expectPercentiles(p: Percentiles, expected: Num[][], what: string): void {
  expect(expected.length).toBe(3);
  expectSame(p.p5, expected[0] as Num[], `${what} p5`);
  expectSame(p.p50, expected[1] as Num[], `${what} p50`);
  expectSame(p.p95, expected[2] as Num[], `${what} p95`);
}

/** The pixel of `v` on the panel's y axis, computed here from the axis ends (NaN when it cannot be placed). */
function yPixel(y: Scale, v: number): number {
  if (!Number.isFinite(v) || (y.log && !(v > 0))) return Number.NaN;
  const f = y.log ? (Math.log(v) - Math.log(y.lo)) / (Math.log(y.hi) - Math.log(y.lo)) : (v - y.lo) / (y.hi - y.lo);
  return y.p0 + f * (y.p1 - y.p0);
}

/**
 * What `drawRegionData` strokes for one line layer (`strokeLine` = `lineVertices` of the gated values) against the
 * library values: the same vertices, x at the data number, y the library value on the axis, a break wherever the
 * library has no value (or none of the region's soundings has one). Returns the number of points drawn.
 */
function expectDrawnLine(data: RegionData, values: ArrayLike<number>, library: readonly Num[], what: string): number {
  const l = regionLayout(data, null, DEFAULT_REGION_LAYERS, W, H);
  if (l === null) throw new Error("no layout");
  return expectDrawnLineOn(l, data, values, library, what);
}

function expectDrawnLineOn(
  l: NonNullable<ReturnType<typeof regionLayout>>,
  data: RegionData,
  values: ArrayLike<number>,
  library: readonly Num[],
  what: string,
): number {
  const g = data.nGates;
  const buf = new Float64Array(4 * g + 4);
  const n = lineVertices(gated(values, data.nValid), 0, g, l.xPx, l.y, buf);
  const expected: number[] = [];
  let open = false;
  for (let i = 0; i < g; i++) {
    const v = (data.nValid[i] as number) > 0 ? valueOf(library[i] as Num) : Number.NaN;
    const py = yPixel(l.y, v);
    if (Number.isNaN(py)) {
      if (open) expected.push(Number.NaN, Number.NaN);
      open = false;
      continue;
    }
    expected.push(l.xPx[i] as number, py);
    open = true;
  }
  expect(2 * n, `${what}: vertices`).toBe(expected.length);
  for (let k = 0; k < expected.length; k++) {
    const a = buf[k] as number;
    const e = expected[k] as number;
    if (Number.isNaN(e)) {
      if (!Number.isNaN(a)) expect.fail(`${what} vertex ${k >> 1}: drawn, the library has a gap`);
    } else if (!(Math.abs(a - e) <= PX_TOL)) expect.fail(`${what} vertex ${k >> 1} ${k % 2 ? "y" : "x"}: ${a} != ${e} px`);
  }
  return expected.filter((v) => !Number.isNaN(v)).length / 2;
}

describe("Region data panel against the library (tests/golden/data_region)", () => {
  it("the reference holds the four cases", () => {
    expect(Object.keys(ref.cases)).toEqual(["post_d1", "data_d1_prior", "data_d2_cd", "merged_d1"]);
  });

  for (const [name, c] of Object.entries(ref.cases)) {
    describe(`${name}: ${c.request.path} D${c.request.data}${c.request.prior ? ` with ${c.request.prior}` : ""}`, () => {
      const lib = c.library;
      const data = parseRegionData(bytesOf(c.region), c.region.header);
      const g = data.nGates;

      it("counts the library's soundings and finite values", () => {
        expect(data.meta.n_selected).toBe(lib.unique.length);
        expect(data.meta.seed).toBe(lib.seed);
        expect(data.meta.id_prior).toBe(lib.id_prior);
        expect(Array.from(data.nValid)).toEqual(lib.n_valid);
      });

      it("decodes obs_pct and std_pct to the library's percentiles", () => {
        expectPercentiles(data.obs, lib.obs_pct, "obs_pct");
        expect(data.std).not.toBeNull();
        expectPercentiles(data.std as Percentiles, lib.std_pct, "std_pct");
      });

      it("decodes the curves to the library rows of curve_index, a subsample of the region", () => {
        const k = Math.min(ref.meta.n_curves, lib.unique.length);
        expect(data.nCurves).toBe(k);
        const unique = new Set(lib.unique);
        const index = Array.from(data.curveIndex);
        index.forEach((v, i) => {
          expect(unique.has(v), `curve_index ${v} in the region`).toBe(true);
          if (i > 0) expect(v).toBeGreaterThan(index[i - 1] as number);
        });
        const rows = lib.curves as Num[][];
        expect(rows.length).toBe(k);
        for (let j = 0; j < k; j++) expectSame(data.curve(j), rows[j] as Num[], `curve ${j} (#${index[j]})`);
      });

      it("decodes prior_pct to the PRIOR's first rows, or has none", () => {
        if (c.request.path === "POST_EMH.h5" || lib.prior_pct === null) {
          expect(data.prior).toBeNull();
          expect(data.meta.prior_source).toBe(c.request.path === "POST_EMH.h5" ? "merged" : "none");
          return;
        }
        expect(data.meta.prior_source).toBe("first_rows");
        expect(data.meta.n_prior_quantile_rows).toBe(lib.n_prior_rows);
        expectPercentiles(data.prior as Percentiles, lib.prior_pct, "prior_pct");
      });

      it("draws layers 3 and 7 (observed p5, p95 edges and p50) at the library values", () => {
        let drawn = 0;
        drawn += expectDrawnLine(data, data.obs.p5, lib.obs_pct[0] as Num[], "observed p5");
        drawn += expectDrawnLine(data, data.obs.p50, lib.obs_pct[1] as Num[], "observed p50");
        drawn += expectDrawnLine(data, data.obs.p95, lib.obs_pct[2] as Num[], "observed p95");
        // every data number with a value is drawn (all values are positive here), one without is a gap
        expect(drawn).toBe(3 * lib.n_valid.filter((v) => v > 0).length);
      });

      if (c.posterior !== undefined) {
        const wire = c.posterior;
        const post: RegionPosterior = parseRegionPosterior(bytesOf(wire), wire.header);

        it("decodes post_pct to the spread of the library's posterior medians", () => {
          expect(post.nGates).toBe(g);
          expect(post.meta.nr).toBe(ref.meta.nr);
          expect(post.nPost).toBe(Math.min(ref.meta.max_soundings, lib.unique.length));
          expect(post.nPost).toBe((lib.post_median as Num[][]).length);
          const unique = new Set(lib.unique);
          for (const j of post.postIndex) expect(unique.has(j), `post_index ${j} in the region`).toBe(true);
          expectPercentiles(post.post, lib.post_pct as Num[][], "post_pct");
          if (c.request.path === "POST_EMH.h5") {
            expect(post.meta.n_bins).toBe(ref.meta.post_bin.length);
            expect(lib.post_files).toEqual(ref.meta.post_bin);
          }
        });

        it("draws layer 6 (posterior p50) at the library value", () => {
          const l = regionLayout(data, post, DEFAULT_REGION_LAYERS, W, H);
          if (l === null) throw new Error("no layout");
          const n = expectDrawnLineOn(l, data, post.post.p50, (lib.post_pct as Num[][])[1] as Num[], "posterior p50");
          expect(n).toBe(g);
          expectDrawnLineOn(l, data, data.obs.p50, lib.obs_pct[1] as Num[], "observed p50 (with the posterior)");
        });
      }
    });
  }
});
