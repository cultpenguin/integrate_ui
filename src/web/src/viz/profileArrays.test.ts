// The profile route's wire format (docs/design/explore-profile.md §8): float32 LE `[n, 7 + L]` and `ProfileMeta`.
import { afterEach, describe, expect, it, vi } from "vitest";
import { ArrayError, PROFILE_URL, fetchProfile, isProfileArray, parseProfile, parseProfileMeta, parseSectionMeta, sectionColumnOf } from "./arrays";
import { arrayResponse, floatBytes, makeSection, profileBody, profileMetaJson, sectionMetaJson, type ProfileSpec } from "./testUtils";

const SPEC: ProfileSpec = {
  distance: [0, 12.5, 40],
  x: [600000, 600010, 600030],
  y: [6100000, 6100005, 6100020],
  elevation: [21.5, 22, Number.NaN],
  soundingIndex: [17, 4, 250],
  offset: [3, 0.5, 99],
  lineId: [100, 100, Number.NaN],
  origin: [599990.25, 6099999.5],
  priorFile: "prior/PRIOR.h5",
  priorFoundBy: "reference",
  values: [
    [1, 2],
    [3, Number.NaN],
    [5, 6],
  ],
  z: [0, 4],
  buffer: 100,
  polylineLength: 812.25,
  nVertices: 3,
};
const header = (spec: ProfileSpec, patch: Record<string, unknown> = {}): string => JSON.stringify({ ...profileMetaJson(spec), ...patch });

describe("parseProfile", () => {
  it("reads every column, the layer values and the meta", () => {
    const p = parseProfile(profileBody(SPEC), header(SPEC));
    expect(p.n).toBe(3);
    expect(p.nLayers).toBe(2);
    expect(Array.from(p.distance)).toEqual([0, 12.5, 40]);
    // x, y relative to the float64 origin; absX / absY give real easting and northing
    expect(Array.from(p.x)).toEqual([9.75, 19.75, 39.75]);
    expect(Array.from(p.y)).toEqual([0.5, 5.5, 20.5]);
    expect(p.origin).toEqual([599990.25, 6099999.5]);
    expect([p.absX(0), p.absX(2), p.absY(1)]).toEqual([600000, 600030, 6100005]);
    expect([p.lineOf(0), p.lineOf(1), p.lineOf(2)]).toEqual([100, 100, null]);
    expect(p.elevation[0]).toBe(21.5);
    expect(Number.isNaN(p.elevation[2])).toBe(true);
    expect(Array.from(p.soundingIndex)).toEqual([17, 4, 250]);
    expect(Array.from(p.offset)).toEqual([3, 0.5, 99]);
    expect(p.layerValue(0, 1)).toBe(2);
    expect(Number.isNaN(p.layerValue(1, 1))).toBe(true);
    expect(p.layerValue(2, 0)).toBe(5);
    expect(p.meta).toMatchObject({ nLayers: 2, z: [0, 4], zSource: "prior", buffer: 100, polylineLength: 812.25, nVertices: 3, shape: [3, 9] });
    expect(p.meta).toMatchObject({ priorFile: "prior/PRIOR.h5", priorFoundBy: "reference" });
    expect(isProfileArray(p)).toBe(true);
    expect(sectionColumnOf(p, 250)).toBe(2);
  });

  it("parses n = 0 (no sounding within the buffer) as the empty state", () => {
    const empty: ProfileSpec = { distance: [], soundingIndex: [], values: [], nLayers: 4, z: [0, 1, 2, 3] };
    const p = parseProfile(new ArrayBuffer(0), header(empty));
    expect(p.n).toBe(0);
    expect(p.nLayers).toBe(4);
    expect(p.meta.shape).toEqual([0, 11]);
    expect(p.distance.length).toBe(0);
  });

  it("tells a profile from a flight line", () => {
    const line = makeSection({ distance: [0], soundingIndex: [1], values: [[1]] });
    expect(isProfileArray(line)).toBe(false);
  });

  it("refuses a malformed header or body", () => {
    const body = profileBody(SPEC);
    const bad: [string, Record<string, unknown>][] = [
      ["columns", { columns: ["distance", "elevation", "sounding_index"] }],
      ["width", { shape: [3, 8] }],
      ["no origin", { origin: undefined }],
      ["origin length", { origin: [1] }],
      ["origin type", { origin: ["1", 2] }],
      ["origin too far", { origin: [1e10, 0] }],
      ["prior_found_by", { prior_found_by: "guess" }],
      ["prior_file", { prior_file: 3 }],
      ["columns without line_id", { columns: ["distance", "x", "y", "elevation", "sounding_index", "offset"] }],
      ["layers", { n_layers: 0 }],
      ["buffer", { buffer: 0 }],
      ["buffer type", { buffer: "100" }],
      ["length", { polyline_length: -1 }],
      ["vertices", { n_vertices: 1 }],
      ["too many vertices", { n_vertices: 201 }],
      ["z length", { z: [0] }],
      ["z with none", { z_source: "none" }],
      ["too many soundings", { shape: [20_001, 9] }],
    ];
    for (const [, patch] of bad) {
      expect(() => parseProfile(body, header(SPEC, patch))).toThrow(ArrayError);
    }
    expect(() => parseProfile(body, "not json")).toThrow(ArrayError);
    expect(() => parseProfile(body.slice(0, body.byteLength - 4), header(SPEC))).toThrow(ArrayError);
    expect(() => parseProfile(floatBytes([0, 1, 2, 3, -1, 0, Number.NaN, 1, 2]), header({ ...SPEC, distance: [0], soundingIndex: [-1], values: [[1, 2]] }))).toThrow(ArrayError);
    try {
      parseProfile(body, header(SPEC, { buffer: -5 }));
    } catch (e) {
      expect((e as ArrayError).kind).toBe("meta");
    }
  });

  it("rejects the first 6-column format (no line_id, no origin) like any other bad header", () => {
    const columns = ["distance", "x", "y", "elevation", "sounding_index", "offset"];
    const sixBody = floatBytes(Array.from({ length: 3 * 8 }, (_, i) => i % 8));
    for (const patch of [
      { columns, shape: [3, 8], origin: undefined, prior_file: undefined, prior_found_by: undefined },
      { columns, shape: [3, 8] }, // with an origin: still 6 columns
      { columns, shape: [3, 9] },
    ]) {
      expect(() => parseProfile(sixBody, header(SPEC, patch))).toThrow(ArrayError);
      expect(() => parseProfileMeta(header(SPEC, patch))).toThrow("invalid array header"); // the header itself, not the body
    }
  });

  it("reads the PRIOR reference of a flight-line section, null when an older server does not send it", () => {
    const spec = { distance: [0], soundingIndex: [1], values: [[1]] };
    expect(parseSectionMeta(JSON.stringify({ ...sectionMetaJson(spec), prior_file: "a/PRIOR.h5", prior_found_by: "name" }))).toMatchObject({
      priorFile: "a/PRIOR.h5",
      priorFoundBy: "name",
    });
    expect(parseSectionMeta(JSON.stringify(sectionMetaJson(spec)))).toMatchObject({ priorFile: null, priorFoundBy: null });
    expect(() => parseSectionMeta(JSON.stringify({ ...sectionMetaJson(spec), prior_found_by: 1 }))).toThrow(ArrayError);
  });

  it("parses a profile without depths (z null)", () => {
    const meta = parseProfileMeta(header({ ...SPEC, z: null }));
    expect(meta.z).toBeNull();
    expect(meta.zSource).toBe("none");
  });
});

describe("fetchProfile", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("POSTs the polyline as JSON and decodes the answer", async () => {
    const fetch = vi.fn(async () => arrayResponse(profileMetaJson(SPEC), profileBody(SPEC)));
    vi.stubGlobal("fetch", fetch);
    const request = { path: "POST.h5", model: 1, stat: "Median", polyline: [[0, 0], [100, 0]] as [number, number][], buffer: 50 };
    const p = await fetchProfile(request);
    expect(p.n).toBe(3);
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(PROFILE_URL);
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual(request);
  });

  it("reads an empty profile and maps HTTP errors to a status", async () => {
    const empty: ProfileSpec = { distance: [], soundingIndex: [], values: [], nLayers: 2, z: [0, 1] };
    vi.stubGlobal("fetch", vi.fn(async () => arrayResponse(profileMetaJson(empty), new ArrayBuffer(0))));
    expect((await fetchProfile({ path: "P.h5", model: 1, stat: "Median", polyline: [[0, 0], [1, 1]], buffer: 1 })).n).toBe(0);
    vi.stubGlobal("fetch", vi.fn(async () => new Response("vertex count", { status: 422 })));
    await expect(fetchProfile({ path: "P.h5", model: 1, stat: "Median", polyline: [[0, 0]], buffer: 1 })).rejects.toMatchObject({ kind: "status", status: 422 });
  });
});
