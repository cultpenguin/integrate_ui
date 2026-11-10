// The region data routes (docs/design/data-browser.md, "Region data panel"): the region's file indices, the two
// parsers (optional blocks, m = 0, malformed input) and the fetchers.
import { afterEach, describe, expect, it, vi } from "vitest";
import { ArrayError } from "./arrays";
import {
  DATA_REGION_POSTERIOR_URL,
  DATA_REGION_URL,
  fetchRegionData,
  fetchRegionPosterior,
  mapLineOf,
  parseRegionData,
  parseRegionPosterior,
  postCurvesOf,
  regionIndices,
} from "./regionData";
import { arrayResponse, makeMap, regionDataParts, regionPosteriorParts, type RegionDataSpec } from "./testUtils";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const NAN = Number.NaN;
const SPEC: RegionDataSpec = {
  curves: [
    [10, 5, 1],
    [20, 8, NAN],
  ],
  curveIndex: [40, 120],
  obs: [
    [9, 4, 1],
    [15, 6, 1],
    [21, 9, 1],
  ],
  nValid: [3, 3, 1],
  nSelected: 3,
};

const parse = (spec: RegionDataSpec, patch: Record<string, unknown> = {}) => {
  const { meta, body } = regionDataParts(spec);
  return parseRegionData(body, JSON.stringify({ ...meta, ...patch }));
};

describe("regionIndices", () => {
  it("gives the file indices of the region's map points (point i is sounding i * stride), ascending", () => {
    const mask = Uint8Array.from([0, 1, 1, 0, 1]);
    expect([...regionIndices({ mask }, 1)]).toEqual([1, 2, 4]);
    expect([...regionIndices({ mask }, 10)]).toEqual([10, 20, 40]);
    expect(regionIndices({ mask }, 10)).toBeInstanceOf(Int32Array);
  });

  it("gives none for an empty mask or an invalid stride", () => {
    expect(regionIndices({ mask: new Uint8Array(4) }, 1).length).toBe(0);
    expect(regionIndices({ mask: Uint8Array.from([1]) }, 0).length).toBe(0);
    expect(regionIndices({ mask: Uint8Array.from([1]) }, 1.5).length).toBe(0);
  });
});

describe("mapLineOf", () => {
  it("reads the LINE of a map point; a sounding off the map or without LINE is null", () => {
    const map = makeMap({ x: [0, 1, 2], y: [0, 0, 0], value: [1, 2, 3], line: [7, 8, NAN], stride: 10 });
    const lineOf = mapLineOf(map);
    expect(lineOf(0)).toBe(7);
    expect(lineOf(10)).toBe(8);
    expect(lineOf(20)).toBeNull(); // NaN LINE
    expect(lineOf(15)).toBeNull(); // not a map point
    expect(lineOf(30)).toBeNull(); // past the map
  });
});

describe("parseRegionData", () => {
  it("decodes the four required blocks; std and prior are null when the route leaves them out", () => {
    const d = parse(SPEC);
    expect(d.nGates).toBe(3);
    expect(d.nCurves).toBe(2);
    expect([...d.curve(1)]).toEqual([20, 8, NAN]);
    expect([...d.curveIndex]).toEqual([40, 120]);
    expect(d.curveIndex).toBeInstanceOf(Int32Array);
    expect([...d.obs.p5]).toEqual([9, 4, 1]);
    expect([...d.obs.p50]).toEqual([15, 6, 1]);
    expect([...d.obs.p95]).toEqual([21, 9, 1]);
    expect([...d.nValid]).toEqual([3, 3, 1]);
    expect(d.std).toBeNull();
    expect(d.prior).toBeNull();
    expect(d.meta.noise_source).toBe("none");
    expect(d.meta.prior_source).toBe("none");
    expect(d.meta.unit).toBe("V/A/m4");
    expect(d.meta.quantiles).toEqual([5, 50, 95]);
    expect(() => d.curve(2)).toThrow(RangeError);
  });

  it("decodes std_pct and prior_pct when present", () => {
    const d = parse({
      ...SPEC,
      std: [
        [1, 0.5, 0.1],
        [2, 0.6, 0.2],
        [3, 0.7, 0.3],
      ],
      prior: [
        [1, 1, 1],
        [10, 10, 10],
        [100, 100, 100],
      ],
    });
    expect([...(d.std?.p50 ?? [])]).toEqual([2, 0.6000000238418579, 0.20000000298023224]);
    expect([...(d.prior?.p95 ?? [])]).toEqual([100, 100, 100]);
    expect(d.meta.noise_source).toBe("d_std");
    expect(d.meta.prior_source).toBe("first_rows");
  });

  it("decodes the route's noise_band as it is (no arithmetic), and none when an older server leaves it out", () => {
    const std = [
      [1, 0.5, 0.1],
      [2, 0.6, 0.2],
      [3, 0.7, 0.3],
    ];
    const d = parse({
      ...SPEC,
      std,
      noiseBand: [
        [11, 4.5, 0.5],
        [19, 7.5, 1.5],
      ],
    });
    expect([...(d.noiseBand?.lo ?? [])]).toEqual([11, 4.5, 0.5]);
    expect([...(d.noiseBand?.hi ?? [])]).toEqual([19, 7.5, 1.5]);
    expect(parse({ ...SPEC, std, noiseBand: null }).noiseBand).toBeNull();
    expect(parse(SPEC).noiseBand).toBeNull(); // no noise
  });

  it("refuses a noise_band without noise or of the wrong shape", () => {
    const withBand = regionDataParts({ ...SPEC, std: SPEC.obs, noiseBand: [SPEC.obs[0] as number[], SPEC.obs[2] as number[]] });
    expect(() => parseRegionData(withBand.body, JSON.stringify({ ...withBand.meta, noise_source: "none" }))).toThrow(ArrayError);
    const blocks = (withBand.meta.blocks as { name: string; offset: number; shape: number[] }[]).map((b) => (b.name === "noise_band" ? { ...b, shape: [3, 3] } : b));
    expect(() => parseRegionData(withBand.body, JSON.stringify({ ...withBand.meta, blocks }))).toThrow(ArrayError);
  });

  it("reads n_stats and stats_subsampled; an older server without them means all selected soundings", () => {
    const sub = parse({ ...SPEC, nSelected: 50000, nStats: 20000, statsSubsampled: true, nValid: [20000, 19000, 3] });
    expect(sub.nStats).toBe(20000);
    expect(sub.statsSubsampled).toBe(true);
    const old = parse(SPEC, { n_stats: undefined, stats_subsampled: undefined }); // JSON leaves undefined out
    expect(old.nStats).toBe(3);
    expect(old.statsSubsampled).toBe(false);
    expect(() => parse(SPEC, { n_stats: 4 })).toThrow(ArrayError); // more than selected
    expect(() => parse(SPEC, { n_stats: 0 })).toThrow(ArrayError);
    expect(() => parse(SPEC, { stats_subsampled: "yes" })).toThrow(ArrayError);
    // n_valid counts among the statistics' soundings
    expect(() => parse({ ...SPEC, nStats: 2, nValid: [3, 3, 1] })).toThrow(new ArrayError("body"));
  });

  it("parses a merged posterior's region (prior left out, prior_source 'merged') and zero curves", () => {
    const d = parse({ ...SPEC, curves: [], curveIndex: [] }, { prior_source: "merged" });
    expect(d.nCurves).toBe(0);
    expect(d.curves.length).toBe(0);
    expect(d.prior).toBeNull();
  });

  it("refuses a header that disagrees with the blocks", () => {
    const { meta, body } = regionDataParts(SPEC);
    const bad = (patch: Record<string, unknown>): unknown => {
      try {
        parseRegionData(body, JSON.stringify({ ...meta, ...patch }));
      } catch (e) {
        return e;
      }
      return null;
    };
    for (const patch of [
      { n_curves: 3 }, // curves has 2 rows
      { n_gates: 4 },
      { noise_source: "d_std" }, // says noise, sends none
      { prior_source: "first_rows" },
      { quantiles: [10, 50, 90] },
      { dtype: "float64" },
      { n_selected: 0 },
      { data: 0 },
      { log: "yes" },
      { noise_source: "guess" },
      { gates: [1, 2] },
      { blocks: [...(meta.blocks as object[]), { name: "extra", offset: 99, shape: [1] }] },
    ]) {
      const e = bad(patch);
      expect(e, JSON.stringify(patch)).toBeInstanceOf(ArrayError);
      expect((e as ArrayError).kind).toBe("meta");
    }
    expect(() => parseRegionData(body, null)).toThrow(ArrayError);
    expect(() => parseRegionData(body, "not json")).toThrow(ArrayError);
  });

  it("refuses overlapping blocks and a std block when there is no noise", () => {
    const { meta, body } = regionDataParts(SPEC);
    const blocks = (meta.blocks as { name: string; offset: number; shape: number[] }[]).map((b) => (b.name === "n_valid" ? { ...b, offset: 0 } : b));
    expect(() => parseRegionData(body, JSON.stringify({ ...meta, blocks }))).toThrow(ArrayError);
    const withStd = regionDataParts({ ...SPEC, std: SPEC.obs });
    expect(() => parseRegionData(withStd.body, JSON.stringify({ ...withStd.meta, noise_source: "none" }))).toThrow(ArrayError);
  });

  it("refuses a body of the wrong length and indices or counts that are not whole numbers", () => {
    const { meta, body } = regionDataParts(SPEC);
    const header = JSON.stringify(meta);
    expect(() => parseRegionData(body.slice(4), header)).toThrow(ArrayError);
    const fractional = regionDataParts({ ...SPEC, curveIndex: [40.5, 120] });
    expect(() => parseRegionData(fractional.body, JSON.stringify(fractional.meta))).toThrow(new ArrayError("body"));
    const negative = regionDataParts({ ...SPEC, nValid: [3, -1, 1] });
    expect(() => parseRegionData(negative.body, JSON.stringify(negative.meta))).toThrow(new ArrayError("body"));
    const tooMany = regionDataParts({ ...SPEC, nValid: [3, 4, 1] }); // more values than selected soundings
    expect(() => parseRegionData(tooMany.body, JSON.stringify(tooMany.meta))).toThrow(new ArrayError("body"));
  });
});

describe("parseRegionPosterior", () => {
  it("decodes post_pct and post_index", () => {
    const { meta, body } = regionPosteriorParts({
      post: [
        [8, 4, 1],
        [14, 5, 1],
        [20, 8, 1],
      ],
      postIndex: [40, 80],
      nSelected: 3,
    });
    const p = parseRegionPosterior(body, JSON.stringify(meta));
    expect(p.nPost).toBe(2);
    expect([...p.postIndex]).toEqual([40, 80]);
    expect([...p.post.p50]).toEqual([14, 5, 1]);
    expect(p.meta.n_bins).toBeNull();
  });

  it("parses m = 0 (no sounding had predicted data) as all-NaN percentiles, not an error", () => {
    const { meta, body } = regionPosteriorParts({ post: [[NAN, NAN], [NAN, NAN], [NAN, NAN]], postIndex: [], nSelected: 5 });
    const p = parseRegionPosterior(body, JSON.stringify(meta));
    expect(p.nPost).toBe(0);
    expect(p.postIndex.length).toBe(0);
    expect([...p.post.p50].every(Number.isNaN)).toBe(true);
  });

  it("refuses a header that disagrees with the blocks", () => {
    const { meta, body } = regionPosteriorParts({ post: [[1], [2], [3]], postIndex: [7], nSelected: 2 });
    for (const patch of [{ n_post_soundings: 2 }, { n_sampled: 3 }, { nr: 0 }, { n_gates: 2 }, { n_bins: -1 }]) {
      expect(() => parseRegionPosterior(body, JSON.stringify({ ...meta, ...patch })), JSON.stringify(patch)).toThrow(ArrayError);
    }
    expect(() => parseRegionPosterior(body.slice(4), JSON.stringify(meta))).toThrow(ArrayError);
  });

  it("reads an older server's meta (no curve fields) as percentiles on and no curves", () => {
    const { meta, body } = regionPosteriorParts({ post: [[1], [2], [3]], postIndex: [7], nSelected: 2 });
    const old: Record<string, unknown> = { ...meta };
    for (const k of ["n_post_curves", "n_post_curve_soundings", "per_sounding_min", "per_sounding_max", "percentiles"]) delete old[k];
    const p = parseRegionPosterior(body, JSON.stringify(old));
    expect(p.hasPercentiles).toBe(true);
    expect(p.nPostCurves).toBe(0);
    expect(postCurvesOf(p).curves.length).toBe(0);
    expect(p.meta).toMatchObject({ n_post_curves: 0, n_post_curve_soundings: 0, per_sounding_min: 0, per_sounding_max: 0, percentiles: true });
  });

  it("decodes post_curves and post_curve_index without percentiles (the data plot's request)", () => {
    const curves = [
      [10, 5, 1],
      [11, 6, 2],
      [12, 7, 3],
      [20, 8, NAN],
      [21, 9, 1],
    ];
    const { meta, body } = regionPosteriorParts({ post: null, postIndex: [], curves, curveIndex: [40, 40, 40, 120, 120], nSelected: 3 });
    expect(meta).toMatchObject({ percentiles: false, n_post_curves: 5, n_post_curve_soundings: 2, per_sounding_min: 2, per_sounding_max: 3, n_sampled: 0 });
    const p = parseRegionPosterior(body, JSON.stringify(meta));
    expect(p.hasPercentiles).toBe(false);
    expect(p.nPost).toBe(0);
    expect(p.postIndex.length).toBe(0);
    expect([...p.post.p50].every(Number.isNaN)).toBe(true);
    expect(p.nPostCurves).toBe(5);
    const pc = postCurvesOf(p);
    expect([...pc.index]).toEqual([40, 40, 40, 120, 120]);
    expect([...pc.curves.subarray(9, 12)]).toEqual([20, 8, NAN]);
    expect(pc).toMatchObject({ n: 5, soundings: 2, perMin: 2, perMax: 3 });
    // a hand-built value without the curve fields has none
    expect(postCurvesOf({ ...p, nPostCurves: undefined }).n).toBe(0);
  });

  it("decodes both families together, and none found (n = 0 with the blocks)", () => {
    const both = regionPosteriorParts({ post: [[1], [2], [3]], postIndex: [7], curves: [[4], [5]], curveIndex: [7, 7], nSelected: 2 });
    const p = parseRegionPosterior(both.body, JSON.stringify(both.meta));
    expect(p.nPost).toBe(1);
    expect([...postCurvesOf(p).curves]).toEqual([4, 5]);
    const none = regionPosteriorParts({ post: null, postIndex: [], curves: [], curveIndex: [], nSelected: 4 });
    const q = parseRegionPosterior(none.body, JSON.stringify({ ...none.meta, n_gates: 3, blocks: [
      { name: "post_curves", offset: 0, shape: [0, 3] },
      { name: "post_curve_index", offset: 0, shape: [0] },
    ] }));
    expect(q.nPostCurves).toBe(0);
    expect(q.nGates).toBe(3);
  });

  it("refuses curve metas and bodies that disagree", () => {
    const { meta, body } = regionPosteriorParts({ post: null, postIndex: [], curves: [[1], [2], [3]], curveIndex: [7, 7, 9], nSelected: 2 });
    const bad = (patch: Record<string, unknown>, b: ArrayBuffer = body) => () => parseRegionPosterior(b, JSON.stringify({ ...meta, ...patch }));
    for (const patch of [
      { n_post_curves: 2 }, // the blocks say 3
      { n_post_curves: 501 },
      { n_post_curve_soundings: 0 },
      { per_sounding_max: 1 },
      { per_sounding_min: 3 },
      { percentiles: "no" },
      { n_sampled: 2 }, // no percentiles: nothing sampled
      { blocks: (meta.blocks as unknown[]).slice(0, 1) }, // curves without their index
    ]) {
      expect(bad(patch), JSON.stringify(patch)).toThrow(ArrayError);
    }
    // percentiles off and no curves at all: the route never answers that
    const empty = regionPosteriorParts({ post: null, postIndex: [], nSelected: 2 });
    expect(() => parseRegionPosterior(empty.body, JSON.stringify(empty.meta))).toThrow(ArrayError);
    // an index that is not ascending, or runs that disagree with the meta
    const unsorted = regionPosteriorParts({ post: null, postIndex: [], curves: [[1], [2], [3]], curveIndex: [9, 7, 7], nSelected: 2 });
    expect(() => parseRegionPosterior(unsorted.body, JSON.stringify({ ...unsorted.meta, per_sounding_min: 1, per_sounding_max: 2 }))).toThrow(ArrayError);
    expect(bad({ per_sounding_min: 1, per_sounding_max: 3 })).toThrow(ArrayError);
  });
});

describe("fetching", () => {
  it("POSTs the request as JSON and decodes the answer", async () => {
    const { meta, body } = regionDataParts(SPEC);
    const fn = vi.fn(async () => arrayResponse(meta, body));
    vi.stubGlobal("fetch", fn);
    const d = await fetchRegionData({ path: "DATA.h5", data: 1, indices: [40, 80, 120] });
    expect(d.nCurves).toBe(2);
    const [url, init] = fn.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(DATA_REGION_URL);
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({ path: "DATA.h5", data: 1, indices: [40, 80, 120] });
  });

  it("sends the Int32Array of regionIndices as a JSON array", async () => {
    const { meta, body } = regionDataParts(SPEC);
    const fn = vi.fn(async () => arrayResponse(meta, body));
    vi.stubGlobal("fetch", fn);
    const indices = regionIndices({ mask: Uint8Array.from([1, 0, 1]) }, 20);
    await fetchRegionData({ path: "DATA.h5", data: 1, indices, n_curves: 500, prior: "PRIOR.h5" });
    const [, init] = fn.mock.calls[0] as unknown as [string, RequestInit];
    expect(JSON.parse(init.body as string)).toEqual({ path: "DATA.h5", data: 1, indices: [0, 40], n_curves: 500, prior: "PRIOR.h5" });
  });

  it("fetches the posterior and reports an HTTP error as a constant ArrayError", async () => {
    const { meta, body } = regionPosteriorParts({ post: [[1], [2], [3]], postIndex: [7], nSelected: 2 });
    const fn = vi.fn(async () => arrayResponse(meta, body));
    vi.stubGlobal("fetch", fn);
    const p = await fetchRegionPosterior({ path: "POST.h5", data: 1, indices: [7, 9], max_soundings: 200 });
    expect(p.nPost).toBe(1);
    expect((fn.mock.calls[0] as unknown as [string])[0]).toBe(DATA_REGION_POSTERIOR_URL);
    vi.stubGlobal("fetch", vi.fn(async () => new Response("secret path /home/x", { status: 409 })));
    const e = await fetchRegionPosterior({ path: "DATA.h5", data: 1, indices: [7] }).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(ArrayError);
    expect((e as ArrayError).status).toBe(409);
    expect((e as ArrayError).message).not.toMatch(/secret/);
  });

  it("sends the data plot's posterior body: n_post_curves 200, percentiles false", async () => {
    const { meta, body } = regionPosteriorParts({ post: null, postIndex: [], curves: [[1], [2]], curveIndex: [7, 9], nSelected: 2 });
    const fn = vi.fn(async () => arrayResponse(meta, body));
    vi.stubGlobal("fetch", fn);
    const p = await fetchRegionPosterior({ path: "POST.h5", data: 1, indices: Int32Array.from([7, 9]), n_post_curves: 200, percentiles: false });
    expect(p.nPostCurves).toBe(2);
    const [, init] = fn.mock.calls[0] as unknown as [string, RequestInit];
    expect(JSON.parse(init.body as string)).toEqual({ path: "POST.h5", data: 1, indices: [7, 9], n_post_curves: 200, percentiles: false });
  });

  it("refuses a body longer than the header announces, and turns an abort into kind 'aborted'", async () => {
    const { meta, body } = regionDataParts(SPEC);
    const longer = new Uint8Array(body.byteLength + 4);
    longer.set(new Uint8Array(body));
    vi.stubGlobal("fetch", vi.fn(async () => arrayResponse(meta, longer)));
    await expect(fetchRegionData({ path: "DATA.h5", data: 1, indices: [1] })).rejects.toEqual(new ArrayError("body"));
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new DOMException("aborted", "AbortError");
      }),
    );
    const e = await fetchRegionData({ path: "DATA.h5", data: 1, indices: [1] }).catch((x: unknown) => x);
    expect((e as ArrayError).kind).toBe("aborted");
  });
});
