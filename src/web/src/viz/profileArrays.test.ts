// The profile route's wire format (docs/design/explore-profile.md §8): float32 LE `[n, 6 + L]` and `ProfileMeta`.
import { afterEach, describe, expect, it, vi } from "vitest";
import { ArrayError, PROFILE_URL, fetchProfile, isProfileArray, parseProfile, parseProfileMeta, sectionColumnOf } from "./arrays";
import { arrayResponse, floatBytes, makeSection, profileBody, profileMetaJson, type ProfileSpec } from "./testUtils";

const SPEC: ProfileSpec = {
  distance: [0, 12.5, 40],
  x: [600000, 600010, 600030],
  y: [6100000, 6100005, 6100020],
  elevation: [21.5, 22, Number.NaN],
  soundingIndex: [17, 4, 250],
  offset: [3, 0.5, 99],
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
    expect(Array.from(p.x)).toEqual([600000, 600010, 600030]);
    expect(Array.from(p.y)).toEqual([6100000, 6100005, 6100020]);
    expect(p.elevation[0]).toBe(21.5);
    expect(Number.isNaN(p.elevation[2])).toBe(true);
    expect(Array.from(p.soundingIndex)).toEqual([17, 4, 250]);
    expect(Array.from(p.offset)).toEqual([3, 0.5, 99]);
    expect(p.layerValue(0, 1)).toBe(2);
    expect(Number.isNaN(p.layerValue(1, 1))).toBe(true);
    expect(p.layerValue(2, 0)).toBe(5);
    expect(p.meta).toMatchObject({ nLayers: 2, z: [0, 4], zSource: "prior", buffer: 100, polylineLength: 812.25, nVertices: 3, shape: [3, 8] });
    expect(isProfileArray(p)).toBe(true);
    expect(sectionColumnOf(p, 250)).toBe(2);
  });

  it("parses n = 0 (no sounding within the buffer) as the empty state", () => {
    const empty: ProfileSpec = { distance: [], soundingIndex: [], values: [], nLayers: 4, z: [0, 1, 2, 3] };
    const p = parseProfile(new ArrayBuffer(0), header(empty));
    expect(p.n).toBe(0);
    expect(p.nLayers).toBe(4);
    expect(p.meta.shape).toEqual([0, 10]);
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
      ["width", { shape: [3, 7] }],
      ["layers", { n_layers: 0 }],
      ["buffer", { buffer: 0 }],
      ["buffer type", { buffer: "100" }],
      ["length", { polyline_length: -1 }],
      ["vertices", { n_vertices: 1 }],
      ["too many vertices", { n_vertices: 201 }],
      ["z length", { z: [0] }],
      ["z with none", { z_source: "none" }],
      ["too many soundings", { shape: [20_001, 8] }],
    ];
    for (const [, patch] of bad) {
      expect(() => parseProfile(body, header(SPEC, patch))).toThrow(ArrayError);
    }
    expect(() => parseProfile(body, "not json")).toThrow(ArrayError);
    expect(() => parseProfile(body.slice(0, body.byteLength - 4), header(SPEC))).toThrow(ArrayError);
    expect(() => parseProfile(floatBytes([0, 1, 2, 3, -1, 0, 1, 2]), header({ ...SPEC, distance: [0], soundingIndex: [-1], values: [[1, 2]] }))).toThrow(ArrayError);
    try {
      parseProfile(body, header(SPEC, { buffer: -5 }));
    } catch (e) {
      expect((e as ArrayError).kind).toBe("meta");
    }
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
