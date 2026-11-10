// `POST explore/region` (docs/design/explore-region.md §4): the parser (continuous, discrete, optional and outside
// blocks, malformed input), the statistics proven missing by a fallback, the constant error texts and the fetcher.
import { afterEach, describe, expect, it, vi } from "vitest";
import { ArrayError } from "./arrays";
import {
  EXPLORE_REGION_URL,
  NO_POSTERIOR_STATS_DETAIL,
  NoPosteriorStatsError,
  exploreRegionText,
  fetchExploreRegion,
  missingStats,
  parseExploreRegion,
} from "./exploreRegion";
import { CLASSES, EXPLORE_CONTINUOUS, EXPLORE_DISCRETE, arrayResponse, exploreRegionParts, type ExploreRegionSpec } from "./testUtils";

const NAN = Number.NaN;

const parse = (spec: ExploreRegionSpec, patch: (meta: Record<string, unknown>) => void = () => undefined, body?: ArrayBuffer) => {
  const parts = exploreRegionParts(spec);
  patch(parts.meta);
  return parseExploreRegion(body ?? parts.body, JSON.stringify(parts.meta));
};

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("parseExploreRegion", () => {
  it("decodes a continuous answer: percentiles, counts, curves, uncertainty and the outside", () => {
    const d = parse(EXPLORE_CONTINUOUS);
    expect(d.kind).toBe("continuous");
    if (d.kind !== "continuous") return;
    expect(d.nLayers).toBe(4);
    expect(Array.from(d.value.p50)).toEqual([20, 40, 60, 80]);
    expect(Array.from(d.value.p95)).toEqual([40, 80, 120, 160]);
    expect(Array.from(d.nValid)).toEqual([5, 5, 5, 4]);
    expect(d.nCurves).toBe(2);
    expect(Array.from(d.curveIndex)).toEqual([3, 9]);
    expect(Array.from(d.curve(1)).slice(0, 3)).toEqual([25, 45, 70]);
    expect(Number.isNaN(d.curve(1)[3])).toBe(true);
    expect(() => d.curve(2)).toThrow(RangeError);
    expect(Array.from(d.unc?.p50 ?? []).map((v) => Number(v.toFixed(3)))).toEqual([0.2, 0.25, 0.3, 0.35]);
    expect(Array.from(d.outside?.value.p50 ?? [])).toEqual([30, 50, 70, 90]);
    expect(d.outside?.unc).not.toBeNull();
    expect(d.z).toEqual([0, 10, 20, 40]);
    expect(d.meta).toMatchObject({ stat: "HarmonicMean", stat_fallback: false, unc_source: "LogStd", log_base: "10", n_outside: 100, compare: true, model_name: "resistivity" });
    expect(d.colour.log).toBe(true);
    expect(d.prior.priorFile).toBe("PRIOR.h5");
  });

  it("decodes a discrete answer: class shares, the mode, entropy and the outside", () => {
    const d = parse(EXPLORE_DISCRETE);
    expect(d.kind).toBe("categorical");
    if (d.kind !== "categorical") return;
    expect(d.nClasses).toBe(3);
    expect(d.classes.map((c) => c.id)).toEqual([1, 2, 3]);
    expect(Array.from(d.pMean).map((v) => Number(v.toFixed(2)))).toEqual([0.5, 0.2, 0.1, 0, 0.3, 0.5, 0.3, 0.2, 0.2, 0.3, 0.6, 0.8]);
    expect(Array.from(d.mode)).toEqual([1, 2, 3, 3]);
    expect(Array.from(d.outside?.mode ?? [])).toEqual([2, 2, 3, 3]);
    expect(d.meta).toMatchObject({ stat: "P", unc_source: "Entropy", log_base: null, n_curves: 0 });
  });

  it("parses without uncertainty, without the outside (compare off) and without depths", () => {
    const d = parse({ ...EXPLORE_CONTINUOUS, unc: null, outside: undefined, z: null });
    expect(d.unc).toBeNull();
    expect(d.outside).toBeNull();
    expect(d.z).toBeNull();
    expect(d.meta).toMatchObject({ unc_source: null, compare: false, n_outside: 0, z_source: "none" });
  });

  it("parses a fallback and a subsample", () => {
    const d = parse({ ...EXPLORE_CONTINUOUS, stat: "Median", statFallback: true, nSelected: 50_000, nStats: 40_000 });
    expect(d.meta).toMatchObject({ stat: "Median", stat_fallback: true, n_selected: 50_000, n_stats: 40_000, stats_subsampled: true });
  });

  it.each<[string, (m: Record<string, unknown>) => void]>([
    ["a missing block", (m) => (m.blocks = (m.blocks as { name: string }[]).filter((b) => b.name !== "n_valid"))],
    ["an unknown block", (m) => (m.blocks as unknown[]).push({ name: "extra", offset: 1000, shape: [4] })],
    ["a wrong shape", (m) => ((m.blocks as { name: string; shape: number[] }[])[0] as { shape: number[] }).shape.splice(1, 1, 5)],
    ["an uncertainty block without unc_source", (m) => ((m.unc_source = null), (m.log_base = null))],
    ["a statistic of another kind", (m) => (m.stat = "P")],
    ["an unknown statistic", (m) => (m.stat = "Std")],
    ["a wrong log base", (m) => (m.log_base = null)],
    ["outside blocks without compare", (m) => ((m.compare = false), (m.n_outside = 0), (m.n_outside_stats = 0))],
    ["n_stats above n_selected", (m) => (m.n_stats = 6)],
    ["a subsample flag that lies", (m) => (m.stats_subsampled = true)],
    ["kind and classes that disagree", (m) => (m.kind = "categorical")],
    ["z of another length", (m) => (m.z = [0, 10])],
    ["z_source that disagrees", (m) => (m.z_source = "none")],
    ["a wrong dtype", (m) => (m.dtype = "float64")],
    ["other quantiles", (m) => (m.quantiles = [2.5, 50, 97.5])],
    ["too many curves", (m) => (m.n_curves = 201)],
  ])("refuses %s as a meta error", (_name, patch) => {
    expect(() => parse(EXPLORE_CONTINUOUS, patch)).toThrow(new ArrayError("meta"));
  });

  it("refuses a body of the wrong length, counts above n_stats, a mode that is no class and unsorted curves", () => {
    const parts = exploreRegionParts(EXPLORE_CONTINUOUS);
    expect(() => parseExploreRegion(parts.body.slice(0, parts.body.byteLength - 4), JSON.stringify(parts.meta))).toThrow(new ArrayError("body"));
    expect(() => parse({ ...EXPLORE_CONTINUOUS, nValid: [5, 5, 6, 4] })).toThrow(new ArrayError("body"));
    expect(() => parse({ ...EXPLORE_CONTINUOUS, curveIndex: [9, 3] })).toThrow(new ArrayError("body"));
    expect(() => parse({ ...EXPLORE_CONTINUOUS, curveIndex: [3, 3.5] })).toThrow(new ArrayError("body"));
    expect(() => parse({ ...EXPLORE_DISCRETE, mode: [1, 2, 7, 3] })).toThrow(new ArrayError("body"));
    // NaN is "no value", not an error
    expect(parse({ ...EXPLORE_DISCRETE, mode: [1, 2, NAN, 3], classes: CLASSES.slice(0, 3) }).kind).toBe("categorical");
  });

  it("refuses a header that is not JSON", () => {
    expect(() => parseExploreRegion(new ArrayBuffer(0), "{not json")).toThrow(new ArrayError("meta"));
    expect(() => parseExploreRegion(new ArrayBuffer(0), null)).toThrow(new ArrayError("meta"));
  });
});

describe("missingStats", () => {
  it("names every statistic before the one used in the backend's fallback chain", () => {
    expect(missingStats("HarmonicMean", "HarmonicMean", false)).toEqual([]);
    expect(missingStats("HarmonicMean", "Median", true)).toEqual(["HarmonicMean"]);
    expect(missingStats("HarmonicMean", "LogMean", true)).toEqual(["HarmonicMean", "Median", "Mean"]);
    expect(missingStats("Mean", "Median", true)).toEqual(["Mean"]);
    expect(missingStats("LogMean", "HarmonicMean", true)).toEqual(["LogMean", "Median", "Mean"]);
  });
});

describe("errors", () => {
  it("words each error as a constant, the missing statistics with the model asked for", () => {
    expect(exploreRegionText(new NoPosteriorStatsError(), 2)).toBe("This posterior has no statistics for M2: run integrate_posterior_stats.");
    expect(exploreRegionText(new ArrayError("status", 409), 2)).toBe("This file is not a posterior with the needed arrays, or it could not be read.");
    expect(exploreRegionText(new ArrayError("status", 422), 1)).toBe("The region does not fit this file (a sounding the file does not have).");
    expect(exploreRegionText(new ArrayError("network"), 1)).toBe("Backend unavailable");
    expect(exploreRegionText(new ArrayError("meta"), 1)).toBe("The array data could not be read");
    expect(exploreRegionText(new ArrayError("status", 500), 1)).toBe("Unexpected response (HTTP 500)");
  });
});

describe("fetchExploreRegion", () => {
  it("posts the request (soundings as a JSON array, stat and compare explicit) and parses the answer", async () => {
    const { meta, body } = exploreRegionParts(EXPLORE_CONTINUOUS);
    const fn = vi.fn(async (_url: string, _init: RequestInit) => arrayResponse(meta, body));
    vi.stubGlobal("fetch", fn);
    const d = await fetchExploreRegion({ path: "POST.h5", model: 1, soundings: Int32Array.from([3, 9, 12]), stat: "HarmonicMean", compare: true });
    expect(d.kind).toBe("continuous");
    const [url, init] = fn.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(EXPLORE_REGION_URL);
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({ path: "POST.h5", model: 1, soundings: [3, 9, 12], stat: "HarmonicMean", compare: true });
  });

  it("tells the missing statistics 409 from any other, and never echoes the server", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ detail: NO_POSTERIOR_STATS_DETAIL }), { status: 409 })));
    const e = await fetchExploreRegion({ path: "POST.h5", model: 3, soundings: [1], compare: true }).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(NoPosteriorStatsError);
    expect(exploreRegionText(e, 3)).toBe("This posterior has no statistics for M3: run integrate_posterior_stats.");
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ detail: "not a posterior file with the needed arrays" }), { status: 409 })));
    const other = await fetchExploreRegion({ path: "DATA.h5", model: 1, soundings: [1], compare: true }).catch((x: unknown) => x);
    expect(other).not.toBeInstanceOf(NoPosteriorStatsError);
    expect(other).toEqual(new ArrayError("status", 409));
    vi.stubGlobal("fetch", vi.fn(async () => new Response("secret path /home/x".repeat(1000), { status: 409 })));
    const long = await fetchExploreRegion({ path: "DATA.h5", model: 1, soundings: [1], compare: true }).catch((x: unknown) => x);
    expect(long).toEqual(new ArrayError("status", 409));
    expect(String((long as Error).message)).not.toMatch(/secret/);
  });

  it("refuses a body longer than announced and maps an abort", async () => {
    const { meta, body } = exploreRegionParts(EXPLORE_CONTINUOUS);
    const longer = new Uint8Array(body.byteLength + 8);
    longer.set(new Uint8Array(body));
    vi.stubGlobal("fetch", vi.fn(async () => arrayResponse(meta, longer)));
    await expect(fetchExploreRegion({ path: "POST.h5", model: 1, soundings: [1], compare: true })).rejects.toEqual(new ArrayError("body"));
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new DOMException("aborted", "AbortError");
      }),
    );
    await expect(fetchExploreRegion({ path: "POST.h5", model: 1, soundings: [1], compare: true })).rejects.toEqual(new ArrayError("aborted"));
  });
});
