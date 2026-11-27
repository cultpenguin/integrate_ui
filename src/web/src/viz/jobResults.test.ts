import { afterEach, describe, expect, it, vi } from "vitest";
import { ArrayError, MAX_POLYGON_VERTICES, fetchJobMap, fetchJobMask, fetchJobPolygon, jobMapUrl, parseMaskMeta, parsePolygon } from "./arrays";
import { regionFromFileMask, setDecisionRegion } from "./regionSelect";
import { clear, getSelection, regionSourceLabel, setRegion } from "./selection";
import { arrayResponse, mapBody, mapMetaJson } from "./testUtils";

afterEach(() => {
  vi.unstubAllGlobals();
  clear();
});

const stub = (r: Response | (() => Promise<Response>)): ReturnType<typeof vi.fn> => {
  const fn = vi.fn(typeof r === "function" ? r : async () => r);
  vi.stubGlobal("fetch", fn);
  return fn;
};

const maskMeta = (n: number, nTrue: number, patch: Record<string, unknown> = {}): Record<string, unknown> => ({
  dtype: "uint8",
  endianness: "little",
  order: "C",
  byteAlignment: 1,
  shape: [n],
  columns: ["in_region"],
  stride: 1,
  n_total: n,
  n_true: nTrue,
  index_space: "file",
  label: "coherent area",
  ...patch,
});
const bytes = (...v: number[]): Uint8Array => Uint8Array.from(v);

describe("job result URLs", () => {
  it("builds the three paths and refuses an id that could leave the path", () => {
    expect(jobMapUrl("0123456789abcdef")).toBe("/api/jobs/0123456789abcdef/map");
    for (const bad of ["", "..", "a/b", "a b", "x".repeat(101), "a?b", "%2e%2e"]) expect(() => jobMapUrl(bad)).toThrowError(ArrayError);
  });

  it("asks for one percentile of a percentile job, and refuses one outside 0..100", () => {
    expect(jobMapUrl("abc", 50)).toBe("/api/jobs/abc/map?percentile=50");
    expect(jobMapUrl("abc", 2.5)).toBe("/api/jobs/abc/map?percentile=2.5");
    expect(jobMapUrl("abc", 0)).toBe("/api/jobs/abc/map?percentile=0");
    for (const bad of [-1, 100.5, Number.NaN, Number.POSITIVE_INFINITY]) expect(() => jobMapUrl("abc", bad)).toThrowError(ArrayError);
    expect(() => jobMapUrl("a/b", 50)).toThrowError(ArrayError);
  });
});

describe("fetchJobMap of a percentile job", () => {
  const Q = { x: [1, 2, 3], y: [4, 5, 6], value: [2, Number.NaN, 23.5], line: [1, 1, 2], clim: [0, 23.5] as [number, number], label: "P95 of M2 class 2 [m]", cmap: "viridis", colourSource: "query_percentile_plot: cmap='viridis', clim [min, max] of all percentiles of the job" };

  it("reads one column with the job's shared clim, NaN where the run did not invert", async () => {
    const fn = stub(arrayResponse(mapMetaJson(Q), mapBody(Q)));
    const m = await fetchJobMap("abc123", undefined, 95);
    expect(fn.mock.calls[0]?.[0]).toBe("/api/jobs/abc123/map?percentile=95");
    expect(m.meta).toMatchObject({ cmap: "viridis", clim: [0, 23.5], label: "P95 of M2 class 2 [m]" });
    expect(m.meta.colourSource.startsWith("query_percentile_plot: cmap='viridis'")).toBe(true);
    expect(Number.isNaN(m.value[1])).toBe(true);
  });
});

describe("fetchJobMap", () => {
  const P = { x: [1, 2, 3], y: [4, 5, 6], value: [0, 0.5, 1], line: [1, 1, 2], clim: [0, 1] as [number, number], label: "P(thickness > 10 m)" };

  it("reads a probability map like explore/map (same validator, same arrays)", async () => {
    const fn = stub(arrayResponse(mapMetaJson(P), mapBody(P)));
    const ctl = new AbortController();
    const m = await fetchJobMap("abc123", ctl.signal);
    expect(m.n).toBe(3);
    expect(m.meta.clim).toEqual([0, 1]);
    expect(m.meta.label).toBe("P(thickness > 10 m)");
    expect(fn.mock.calls[0]?.[0]).toBe("/api/jobs/abc123/map");
    expect((fn.mock.calls[0]?.[1] as RequestInit).signal).toBe(ctl.signal);
  });

  it("applies the map validator and the status handling", async () => {
    stub(arrayResponse({ ...mapMetaJson(P), dtype: "float64" }, mapBody(P)));
    await expect(fetchJobMap("abc")).rejects.toMatchObject({ kind: "meta" });
    stub(new Response("{}", { status: 404 }));
    await expect(fetchJobMap("abc")).rejects.toMatchObject({ kind: "status", status: 404 });
    await expect(fetchJobMap("../x")).rejects.toMatchObject({ kind: "status" });
  });
});

describe("mask meta", () => {
  it("accepts the backend's meta", () => {
    expect(parseMaskMeta(JSON.stringify(maskMeta(11693, 2331)))).toEqual({ n: 11693, nTrue: 2331 });
  });

  const hostile: [string, string | null][] = [
    ["no header", null],
    ["not json", "{x"],
    ["dtype float32", JSON.stringify(maskMeta(4, 1, { dtype: "float32" }))],
    ["big endian", JSON.stringify(maskMeta(4, 1, { endianness: "big" }))],
    ["fortran order", JSON.stringify(maskMeta(4, 1, { order: "F" }))],
    ["alignment 4", JSON.stringify(maskMeta(4, 1, { byteAlignment: 4 }))],
    ["two dims", JSON.stringify(maskMeta(4, 1, { shape: [2, 2] }))],
    ["zero length", JSON.stringify(maskMeta(0, 0))],
    ["fractional length", JSON.stringify(maskMeta(4, 1, { shape: [4.5] }))],
    ["negative length", JSON.stringify(maskMeta(4, 1, { shape: [-4] }))],
    ["huge length", JSON.stringify(maskMeta(4, 1, { shape: [2 ** 53 - 1] }))],
    ["null length (a NaN)", JSON.stringify(maskMeta(4, 1, { shape: [null] }))],
    ["n_true above n", JSON.stringify(maskMeta(4, 5))],
    ["n_true negative", JSON.stringify(maskMeta(4, -1))],
    ["n_true NaN", JSON.stringify(maskMeta(4, 1, { n_true: null }))],
    ["stride 2", JSON.stringify(maskMeta(4, 1, { stride: 2 }))],
    ["stride missing", JSON.stringify(maskMeta(4, 1, { stride: undefined }))],
    ["n_total differs", JSON.stringify(maskMeta(4, 1, { n_total: 5 }))],
  ];
  it.each(hostile)("rejects a mask meta: %s", (_n, h) => {
    expect(() => parseMaskMeta(h)).toThrowError(ArrayError);
  });
});

describe("fetchJobMask", () => {
  it("reads a mask of N bytes whose ones match n_true", async () => {
    const fn = stub(arrayResponse(maskMeta(5, 2), bytes(0, 1, 0, 1, 0)));
    const r = await fetchJobMask("abc");
    expect(Array.from(r.mask)).toEqual([0, 1, 0, 1, 0]);
    expect([r.n, r.nTrue]).toEqual([5, 2]);
    expect(fn.mock.calls[0]?.[0]).toBe("/api/jobs/abc/region");
  });

  it("rejects a wrong length, a wrong count, a value other than 0 or 1, a bad header and HTTP errors", async () => {
    stub(arrayResponse(maskMeta(5, 2), bytes(0, 1, 0, 1)));
    await expect(fetchJobMask("abc")).rejects.toMatchObject({ kind: "body" }); // short
    stub(arrayResponse(maskMeta(5, 2), new Uint8Array(4096)));
    await expect(fetchJobMask("abc")).rejects.toMatchObject({ kind: "body" }); // long
    stub(arrayResponse(maskMeta(5, 3), bytes(0, 1, 0, 1, 0)));
    await expect(fetchJobMask("abc")).rejects.toMatchObject({ kind: "body" }); // n_true differs from the ones
    stub(arrayResponse(maskMeta(5, 2), bytes(0, 2, 0, 0, 0)));
    await expect(fetchJobMask("abc")).rejects.toMatchObject({ kind: "body" }); // a 2 is no mask value
    stub(arrayResponse(undefined, bytes(0, 1, 0, 1, 0)));
    await expect(fetchJobMask("abc")).rejects.toMatchObject({ kind: "meta" });
    stub(new Response('{"detail":"secret /home/x"}', { status: 409 }));
    const e = await fetchJobMask("abc").catch((x: unknown) => x);
    expect(e).toMatchObject({ kind: "status", status: 409 });
    expect((e as Error).message).not.toContain("secret");
    stub(async () => {
      throw new TypeError("down");
    });
    await expect(fetchJobMask("abc")).rejects.toMatchObject({ kind: "network" });
    stub(async () => {
      throw new DOMException("x", "AbortError");
    });
    await expect(fetchJobMask("abc")).rejects.toMatchObject({ kind: "aborted" });
  });
});

describe("polygon", () => {
  const ring = (n: number, x0 = 0): number[][] => Array.from({ length: n }, (_, i) => [x0 + i, i * i]);
  const json = (rings: unknown, extra: Record<string, unknown> = {}): string => JSON.stringify({ rings, n_vertices: 7, simplify_tolerance_m: 0, ...extra });

  it("accepts an exterior ring with holes", () => {
    const p = parsePolygon(json([ring(4), ring(3, 100)]));
    expect(p.rings).toHaveLength(2);
    expect(p.rings[1]?.[0]).toEqual([100, 0]);
  });

  it("fetches the outline from the polygon route", async () => {
    const fn = stub(new Response(json([ring(4)]), { status: 200, headers: { "Content-Type": "application/json" } }));
    expect((await fetchJobPolygon("abc")).rings[0]).toHaveLength(4);
    expect(fn.mock.calls[0]?.[0]).toBe("/api/jobs/abc/polygon");
    stub(new Response("{}", { status: 404 }));
    await expect(fetchJobPolygon("abc")).rejects.toMatchObject({ kind: "status", status: 404 });
    stub(new Response("not json", { status: 200 }));
    await expect(fetchJobPolygon("abc")).rejects.toMatchObject({ kind: "body" });
  });

  const hostile: [string, string][] = [
    ["not json", "{x"],
    ["array", "[]"],
    ["rings missing", "{}"],
    ["rings not a list", json({ a: 1 })],
    ["no rings", json([])],
    ["ring not a list", json([5])],
    ["ring of 2 points", json([ring(2)])],
    ["point of three numbers", json([[[0, 0, 0], [1, 0], [1, 1]]])],
    ["point of one number", json([[[0], [1, 0], [1, 1]]])],
    ["string coordinate", json([[["0", 0], [1, 0], [1, 1]]])],
    ["null coordinate (a NaN)", json([[[null, 0], [1, 0], [1, 1]]])],
    ["infinite coordinate", '{"rings":[[[1e999,0],[1,0],[1,1]]]}'],
    ["too many vertices in one ring", json([ring(MAX_POLYGON_VERTICES + 1)])],
    ["too many vertices over all rings", json([ring(3000), ring(2001)])],
    ["too many rings", json(Array.from({ length: 1001 }, () => ring(3)))],
    ["n_vertices fractional", json([ring(3)], { n_vertices: 1.5 })],
    ["far too long", `{"rings":[],"x":"${"a".repeat(4 * 1024 * 1024)}"}`],
  ];
  it.each(hostile)("rejects a polygon: %s", (_n, text) => {
    expect(() => parsePolygon(text)).toThrowError(ArrayError);
  });

  it("accepts exactly the maximum number of vertices", () => {
    expect(parsePolygon(json([ring(MAX_POLYGON_VERTICES)])).rings[0]).toHaveLength(MAX_POLYGON_VERTICES);
  });
});

describe("a decision mask as the region of the map", () => {
  it("is the identity for stride 1", () => {
    const file = bytes(0, 1, 1, 0, 1);
    const r = regionFromFileMask(file, { stride: 1, nTotal: 5 }, 5);
    expect(r).toMatchObject({ count: 3, source: "decision" });
    expect(Array.from(r?.mask ?? [])).toEqual([0, 1, 1, 0, 1]);
    expect(r?.mask).not.toBe(file);
  });

  it("maps file soundings to map points with stride > 1 (point i is sounding i * stride)", () => {
    // 10 file soundings, stride 3: points 0..3 stand for soundings 0, 3, 6, 9
    const file = bytes(1, 1, 0, 1, 0, 0, 0, 1, 1, 1);
    const r = regionFromFileMask(file, { stride: 3, nTotal: 10 }, 4);
    expect(Array.from(r?.mask ?? [])).toEqual([1, 1, 0, 1]); // soundings 0, 3 and 9 are in; 6 is not; 1, 7 and 8 are not on the map
    expect(r?.count).toBe(3);
  });

  it("refuses a mask that does not belong to this file or map", () => {
    expect(regionFromFileMask(bytes(1, 0), { stride: 1, nTotal: 5 }, 2)).toBeNull(); // length differs
    expect(regionFromFileMask(bytes(1, 0, 1, 0, 1), { stride: 0, nTotal: 5 }, 2)).toBeNull();
    expect(regionFromFileMask(bytes(1, 0, 1, 0, 1), { stride: 1.5, nTotal: 5 }, 2)).toBeNull();
    expect(regionFromFileMask(bytes(1, 0, 1, 0, 1), { stride: 3, nTotal: 5 }, 9)).toBeNull(); // more points than soundings
    expect(regionFromFileMask(new Uint8Array(0), { stride: 1, nTotal: 0 }, 0)?.count).toBe(0);
  });

  it("goes into the store as source 'decision', and clears when no map point is in it", () => {
    expect(setDecisionRegion(bytes(0, 1, 1, 0), { stride: 1, nTotal: 4 }, 4)).toBe(2);
    expect(getSelection().region).toMatchObject({ count: 2, source: "decision" });
    expect(regionSourceLabel("decision")).toBe("coherent area from the decision");
    setRegion(new Uint8Array(2), 0, "lasso");
    expect(setDecisionRegion(bytes(0, 1, 0, 0), { stride: 2, nTotal: 4 }, 2)).toBe(0); // only sounding 1 is in, not on the map
    expect(getSelection().region).toBeUndefined();
    expect(setDecisionRegion(bytes(1, 1), { stride: 1, nTotal: 3 }, 2)).toBe(0); // wrong length
  });
});
