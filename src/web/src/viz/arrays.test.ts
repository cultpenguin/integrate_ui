import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ArrayError,
  decodeMap,
  fetchMap,
  fetchSection,
  fetchSummary,
  isAbort,
  mapUrl,
  parseMapMeta,
  parseSectionMeta,
  sectionColumnOf,
  sectionUrl,
} from "./arrays";
import {
  arrayResponse,
  floatBytes,
  makeMap,
  makeSection,
  mapBody,
  mapMetaJson,
  rampLut,
  sectionBody,
  sectionMetaJson,
  type MapSpec,
  type SectionSpec,
} from "./testUtils";

const MAP: MapSpec = { x: [1, 2, 3], y: [4, 5, 6], value: [10, Number.NaN, 30], line: [1, 1, 2] };
const SECTION: SectionSpec = {
  distance: [0, 10, 20],
  soundingIndex: [5, 6, 7],
  values: [
    [1, 2],
    [3, 4],
    [5, Number.NaN],
  ],
  z: [1, 3],
};

afterEach(() => vi.unstubAllGlobals());

describe("URL builders", () => {
  it("encode the path and use the generated query names", () => {
    expect(mapUrl("a b/POST.h5", { scalar: "EV" })).toBe("/api/project/explore/map?path=a+b%2FPOST.h5&scalar=EV");
    expect(mapUrl("p.h5", { model: 1, stat: "Median", layer: 12 })).toBe("/api/project/explore/map?path=p.h5&model=1&stat=Median&layer=12");
    expect(sectionUrl("p.h5", 150, 1, "Median")).toBe("/api/project/explore/section?path=p.h5&line=150&model=1&stat=Median");
  });
});

describe("X-Array-Meta validation", () => {
  it("accepts the backend's map and section metas", () => {
    const m = parseMapMeta(JSON.stringify(mapMetaJson(MAP)));
    expect(m.shape).toEqual([4, 3]);
    expect(m.lut).toHaveLength(256);
    const s = parseSectionMeta(JSON.stringify(sectionMetaJson(SECTION)));
    expect(s.nLayers).toBe(2);
    expect(s.z).toEqual([1, 3]);
    expect(s.zSource).toBe("prior");
  });

  const mutate = (patch: Record<string, unknown>): string => JSON.stringify({ ...mapMetaJson(MAP), ...patch });
  const hostileMap: [string, string | null][] = [
    ["no header", null],
    ["not json", "{nope"],
    ["json array", "[]"],
    ["json null", "null"],
    ["header far too long", `{"label":"${"x".repeat(70_000)}"}`],
    ["dtype float64", mutate({ dtype: "float64" })],
    ["big endian", mutate({ endianness: "big" })],
    ["fortran order", mutate({ order: "F" })],
    ["misaligned", mutate({ byteAlignment: 8 })],
    ["wrong rows", mutate({ shape: [3, 3], columns: ["x", "y", "value"] })],
    ["fractional shape", mutate({ shape: [4, 2.5] })],
    ["negative shape", mutate({ shape: [4, -3] })],
    ["huge shape", mutate({ shape: [4, 9_007_199_254_740_991] })],
    ["three dims", mutate({ shape: [4, 3, 1] })],
    ["short lut", mutate({ lut: rampLut().slice(1) })],
    ["bad lut entry", mutate({ lut: [...rampLut().slice(1), "javascript:alert(1)"] })],
    ["lut with number", mutate({ lut: [...rampLut().slice(1), 5] })],
    ["clim with null (a NaN)", mutate({ clim: [null, 5] })],
    ["clim string", mutate({ clim: ["1", "5"] })],
    ["clim reversed", mutate({ clim: [5, 1] })],
    ["log with non-positive lo", mutate({ clim: [0, 5], log: true })],
    ["log not boolean", mutate({ log: "yes" })],
    ["wrong columns", mutate({ columns: ["x", "y", "v", "l"] })],
    ["stride zero", mutate({ stride: 0 })],
    ["n_total inconsistent with stride", mutate({ stride: 2, n_total: 100 })],
    ["label not a string", mutate({ label: { a: 1 } })],
  ];
  it.each(hostileMap)("rejects a map meta: %s", (_name, header) => {
    expect(() => parseMapMeta(header)).toThrowError(ArrayError);
    try {
      parseMapMeta(header);
    } catch (e) {
      expect((e as ArrayError).kind).toBe("meta");
    }
  });

  const sec = (patch: Record<string, unknown>): string => JSON.stringify({ ...sectionMetaJson(SECTION), ...patch });
  it.each([
    ["layers disagree with the shape", sec({ n_layers: 5 })],
    ["z of the wrong length", sec({ z: [1, 2, 3] })],
    ["z with a string", sec({ z: [1, "2"] })],
    ["z_source none but z given", sec({ z_source: "none" })],
    ["bad z_source", sec({ z_source: "disk" })],
    ["too many soundings", sec({ shape: [20_001, 5], n_layers: 2 })],
    ["too many layers", sec({ shape: [3, 1004], n_layers: 1001 })],
    ["line not an integer", sec({ line: 1.5 })],
    ["wrong first columns", sec({ columns: ["elevation", "distance", "sounding_index"] })],
  ])("rejects a section meta: %s", (_name, header) => {
    expect(() => parseSectionMeta(header)).toThrowError(ArrayError);
  });
});

describe("decoding", () => {
  it("gives column views of a map and keeps NaN", () => {
    const map = makeMap(MAP);
    expect(map.n).toBe(3);
    expect(Array.from(map.x)).toEqual([1, 2, 3]);
    expect(Array.from(map.line)).toEqual([1, 1, 2]);
    expect(Number.isNaN(map.value[1])).toBe(true);
  });

  it("refuses a body whose length differs from the shape", () => {
    const meta = parseMapMeta(JSON.stringify(mapMetaJson(MAP)));
    expect(() => decodeMap(meta, floatBytes([1, 2, 3]))).toThrowError(ArrayError);
    expect(() => decodeMap(meta, new ArrayBuffer(48 + 4))).toThrowError(ArrayError);
  });

  it("reads section columns and layer values", () => {
    const s = makeSection(SECTION);
    expect(Array.from(s.distance)).toEqual([0, 10, 20]);
    expect(Array.from(s.soundingIndex)).toEqual([5, 6, 7]);
    expect(s.layerValue(1, 1)).toBe(4);
    expect(Number.isNaN(s.layerValue(2, 1))).toBe(true);
    expect(sectionColumnOf(s, 6)).toBe(1);
    expect(sectionColumnOf(s, 99)).toBe(-1);
    expect(sectionColumnOf(s, null)).toBe(-1);
  });
});

describe("fetching", () => {
  const stubFetch = (response: Response | (() => Promise<Response>)): ReturnType<typeof vi.fn> => {
    const fn = vi.fn(typeof response === "function" ? response : async () => response);
    vi.stubGlobal("fetch", fn);
    return fn;
  };

  it("fetches and decodes a map", async () => {
    const fn = stubFetch(arrayResponse(mapMetaJson(MAP), mapBody(MAP)));
    const map = await fetchMap("p.h5", { scalar: "EV" });
    expect(map.n).toBe(3);
    expect(fn.mock.calls[0]?.[0]).toBe("/api/project/explore/map?path=p.h5&scalar=EV");
  });

  it("fetches a section", async () => {
    stubFetch(arrayResponse(sectionMetaJson(SECTION), sectionBody(SECTION)));
    const s = await fetchSection("p.h5", 7, 1, "Median");
    expect(s.n).toBe(3);
  });

  it("maps HTTP errors to a status without echoing the body", async () => {
    stubFetch(new Response('{"detail":"secret /home/x"}', { status: 409 }));
    const error = await fetchMap("p.h5", { scalar: "EV" }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ArrayError);
    expect((error as ArrayError).status).toBe(409);
    expect((error as ArrayError).message).not.toContain("secret");
  });

  it("rejects a missing or hostile header before reading the body", async () => {
    stubFetch(arrayResponse(undefined, mapBody(MAP)));
    await expect(fetchMap("p.h5", { scalar: "EV" })).rejects.toMatchObject({ kind: "meta" });
  });

  it("rejects a body shorter than announced", async () => {
    stubFetch(arrayResponse(mapMetaJson(MAP), mapBody(MAP).slice(0, 20)));
    await expect(fetchMap("p.h5", { scalar: "EV" })).rejects.toMatchObject({ kind: "body" });
  });

  it("stops reading a body longer than announced", async () => {
    const big = new Uint8Array(mapBody(MAP).byteLength + 4096);
    stubFetch(arrayResponse(mapMetaJson(MAP), big));
    await expect(fetchMap("p.h5", { scalar: "EV" })).rejects.toMatchObject({ kind: "body" });
  });

  it("reports a network failure and an abort", async () => {
    stubFetch(async () => {
      throw new TypeError("failed");
    });
    await expect(fetchMap("p.h5", { scalar: "EV" })).rejects.toMatchObject({ kind: "network", status: null });
    stubFetch(async () => {
      throw new DOMException("aborted", "AbortError");
    });
    const e = await fetchMap("p.h5", { scalar: "EV" }).catch((x: unknown) => x);
    expect(isAbort(e)).toBe(true);
  });

  it("passes the AbortSignal to fetch", async () => {
    const fn = stubFetch(arrayResponse(mapMetaJson(MAP), mapBody(MAP)));
    const ctl = new AbortController();
    await fetchMap("p.h5", { scalar: "EV" }, ctl.signal);
    expect((fn.mock.calls[0]?.[1] as RequestInit).signal).toBe(ctl.signal);
  });

  it("fetches the summary through the typed client", async () => {
    const body = { n_soundings: 3, has_geometry: true, extent: null, lines: [], lines_truncated: false, scalars: [], models: [], f5_prior_found: false };
    const fn = stubFetch(new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } }));
    const summary = await fetchSummary("p.h5");
    expect(summary.n_soundings).toBe(3);
    expect(fn).toHaveBeenCalled();
    stubFetch(new Response("{}", { status: 404, headers: { "Content-Type": "application/json" } }));
    await expect(fetchSummary("p.h5")).rejects.toMatchObject({ kind: "status", status: 404 });
  });
});
