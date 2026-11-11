import { afterEach, describe, expect, it, vi } from "vitest";
import { ArrayError } from "../arrays";
import { arrayResponse, rampLut } from "../testUtils";
import { decodeVoronoi3d, fetchVoronoi3d, parseVoronoi3dMeta } from "./decode";
import { square, voronoiWire, type FixtureSpec } from "./testFixtures";

afterEach(() => vi.unstubAllGlobals());

const SPEC: FixtureSpec = {
  columns: [
    { poly: square(0, 0), elevation: 0, values: [1, 2, 3], sounding: 4 },
    { poly: [[10, 0], [20, 0], [20, 10], [15, 14], [10, 10]], elevation: -5, values: [1, Number.NaN, 3], sounding: 7 },
  ],
  z: [0, 10, 20, 30],
  origin: [550071.18, 6200052.73, 41],
  nSoundings: 12,
};

const metaOf = (over: Record<string, unknown> = {}): string => JSON.stringify({ ...voronoiWire(SPEC).meta, ...over });

describe("parseVoronoi3dMeta", () => {
  it("accepts the backend's meta and drops unknown fields", () => {
    const m = parseVoronoi3dMeta(metaOf({ extra: 1 }));
    expect(m.n_columns).toBe(2);
    expect(m.n_vertices).toBe(9);
    expect(m.blocks.map((b) => b.name)).toEqual(["xy", "elevation", "poly_offset", "poly_xy", "values", "sounding"]);
    expect("extra" in m).toBe(false);
  });

  it("keeps n_not_inverted (soundings the run did not invert, ADR-0015) only when the backend sends it above 0", () => {
    expect(parseVoronoi3dMeta(metaOf({ n_not_inverted: 3 })).n_not_inverted).toBe(3);
    expect("n_not_inverted" in parseVoronoi3dMeta(metaOf())).toBe(false);
    expect("n_not_inverted" in parseVoronoi3dMeta(metaOf({ n_not_inverted: 0 }))).toBe(false);
    expect(() => parseVoronoi3dMeta(metaOf({ n_not_inverted: -1 }))).toThrow(ArrayError);
    expect(() => parseVoronoi3dMeta(metaOf({ n_not_inverted: 1.5 }))).toThrow(ArrayError);
  });

  it.each([
    ["no header", null],
    ["not JSON", "{"],
    ["big endian", metaOf({ endianness: "big" })],
    ["alignment", metaOf({ byteAlignment: 8 })],
    ["z length", metaOf({ z: [0, 10, 20] })],
    ["z decreasing", metaOf({ z: [0, 20, 10, 30] })],
    ["log with clim <= 0", metaOf({ log: true, clim: [0, 10] })],
    ["short lut", metaOf({ lut: rampLut().slice(0, 1) })],
    ["too few vertices", metaOf({ n_vertices: 5 })],
  ])("rejects %s", (_name, header) => {
    expect(() => parseVoronoi3dMeta(header)).toThrow(ArrayError);
  });

  it("rejects blocks out of order, with a wrong shape, size or offset", () => {
    const { meta } = voronoiWire(SPEC);
    const swapped = [...meta.blocks];
    [swapped[0], swapped[1]] = [swapped[1]!, swapped[0]!];
    expect(() => parseVoronoi3dMeta(metaOf({ blocks: swapped }))).toThrow(ArrayError);
    const badShape = meta.blocks.map((b, i) => (i === 4 ? { ...b, shape: [3, 2] } : b));
    expect(() => parseVoronoi3dMeta(metaOf({ blocks: badShape }))).toThrow(ArrayError);
    const badSize = meta.blocks.map((b, i) => (i === 0 ? { ...b, nbytes: b.nbytes + 4 } : b));
    expect(() => parseVoronoi3dMeta(metaOf({ blocks: badSize }))).toThrow(ArrayError);
    const gap = meta.blocks.map((b, i) => (i === 5 ? { ...b, offset_bytes: b.offset_bytes + 4 } : b));
    expect(() => parseVoronoi3dMeta(metaOf({ blocks: gap }))).toThrow(ArrayError);
  });
});

describe("decodeVoronoi3d", () => {
  it("gives typed views of the six blocks", () => {
    const { meta, body } = voronoiWire(SPEC);
    const d = decodeVoronoi3d(parseVoronoi3dMeta(JSON.stringify(meta)), body);
    expect(Array.from(d.polyOffset)).toEqual([0, 4, 9]);
    expect(Array.from(d.sounding)).toEqual([4, 7]);
    expect(Array.from(d.elevation)).toEqual([0, -5]);
    expect(d.polyXy[2 * 7]).toBe(15);
    expect(d.polyXy[2 * 7 + 1]).toBe(14);
    expect(d.values[4]).toBeNaN();
    expect(d.values[5]).toBe(3);
  });

  it("rejects a body of the wrong size, bad offsets, soundings outside the file and non-finite coordinates", () => {
    const { meta, body } = voronoiWire(SPEC);
    expect(() => decodeVoronoi3d(meta, body.slice(0, body.byteLength - 4))).toThrow(ArrayError);
    const off = (b: ArrayBuffer): Uint32Array => new Uint32Array(b, meta.blocks[2]!.offset_bytes, 3);
    const b1 = body.slice(0);
    off(b1)[1] = 2; // a polygon of 2 vertices
    expect(() => decodeVoronoi3d(meta, b1)).toThrow(ArrayError);
    const b2 = body.slice(0);
    new Uint32Array(b2, meta.blocks[5]!.offset_bytes, 2)[1] = 12;
    expect(() => decodeVoronoi3d(meta, b2)).toThrow(ArrayError);
    const b3 = body.slice(0);
    new Float32Array(b3, meta.blocks[3]!.offset_bytes, 18)[3] = Number.NaN;
    expect(() => decodeVoronoi3d(meta, b3)).toThrow(ArrayError);
  });
});

describe("fetchVoronoi3d", () => {
  it("fetches the job route and decodes it", async () => {
    const { meta, body } = voronoiWire(SPEC);
    const fetch = vi.fn(async () => arrayResponse(meta, body));
    vi.stubGlobal("fetch", fetch);
    const d = await fetchVoronoi3d("job_1");
    expect(fetch.mock.calls[0]?.[0 as never]).toBe("/api/jobs/job_1/voronoi3d");
    expect(d.meta.n_columns).toBe(2);
    expect(d.values.length).toBe(6);
  });

  it("rejects a bad job id, an HTTP error, a missing header and a long body", async () => {
    await expect(fetchVoronoi3d("../x")).rejects.toBeInstanceOf(ArrayError);
    const { meta, body } = voronoiWire(SPEC);
    vi.stubGlobal("fetch", vi.fn(async () => arrayResponse(meta, body, 404)));
    await expect(fetchVoronoi3d("j")).rejects.toMatchObject({ kind: "status", status: 404 });
    vi.stubGlobal("fetch", vi.fn(async () => arrayResponse(undefined, body)));
    await expect(fetchVoronoi3d("j")).rejects.toMatchObject({ kind: "meta" });
    const long = new Uint8Array(body.byteLength + 4);
    vi.stubGlobal("fetch", vi.fn(async () => arrayResponse(meta, long)));
    await expect(fetchVoronoi3d("j")).rejects.toMatchObject({ kind: "body" });
  });
});
