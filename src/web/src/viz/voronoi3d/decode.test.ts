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

  it("keeps class_id, class_name and colour_source of a class probability, and none otherwise", () => {
    const P = { stat: "P", is_discrete: true, log: false, clim: [0, 1], class_id: 2, class_name: "Sand\n", colour_source: "explore" };
    const m = parseVoronoi3dMeta(metaOf(P));
    expect([m.class_id, m.class_name, m.colour_source]).toEqual([2, "Sand ", "explore"]);
    expect(parseVoronoi3dMeta(metaOf({ ...P, class_name: "" })).class_name).toBe("");
    const none = parseVoronoi3dMeta(metaOf());
    expect(["class_id", "class_name", "colour_source"].some((k) => k in none)).toBe(false);
  });

  it("refuses partial, wrong-stat and badly typed class fields", () => {
    const P = { stat: "P", class_id: 2, class_name: "Sand", colour_source: "explore" };
    for (const k of Object.keys(P).slice(1)) {
      const { [k]: _drop, ...rest } = P as Record<string, unknown>;
      expect(() => parseVoronoi3dMeta(metaOf(rest))).toThrow(ArrayError);
    }
    expect(() => parseVoronoi3dMeta(metaOf({ ...P, stat: "Mode" }))).toThrow(ArrayError);
    expect(() => parseVoronoi3dMeta(metaOf({ ...P, class_id: 1.5 }))).toThrow(ArrayError);
    expect(() => parseVoronoi3dMeta(metaOf({ ...P, class_id: "2" }))).toThrow(ArrayError);
    expect(() => parseVoronoi3dMeta(metaOf({ ...P, class_name: 3 }))).toThrow(ArrayError);
    expect(() => parseVoronoi3dMeta(metaOf({ ...P, class_name: "x".repeat(201) }))).toThrow(ArrayError);
    expect(() => parseVoronoi3dMeta(metaOf({ ...P, colour_source: null }))).toThrow(ArrayError);
  });

  it("keeps n_not_inverted (soundings the run did not invert, ADR-0015) only when the backend sends it above 0", () => {
    expect(parseVoronoi3dMeta(metaOf({ n_not_inverted: 3 })).n_not_inverted).toBe(3);
    expect("n_not_inverted" in parseVoronoi3dMeta(metaOf())).toBe(false);
    expect("n_not_inverted" in parseVoronoi3dMeta(metaOf({ n_not_inverted: 0 }))).toBe(false);
    expect(() => parseVoronoi3dMeta(metaOf({ n_not_inverted: -1 }))).toThrow(ArrayError);
    expect(() => parseVoronoi3dMeta(metaOf({ n_not_inverted: 1.5 }))).toThrow(ArrayError);
  });

  it("keeps the line breaks of a multi-line library_call (statistic + uncertainty call), cleans other controls", () => {
    const two = "integrate.posterior_cumulative_thickness(f_post_h5, im=1)\nintegrate.posterior_std(f_post_h5, im=1)";
    expect(parseVoronoi3dMeta(metaOf({ library_call: two })).library_call).toBe(two);
    const crlf = "a(x=1)\r\nb(y=2)\rc()\t# note\u0007";
    expect(parseVoronoi3dMeta(metaOf({ library_call: crlf })).library_call).toBe("a(x=1)\nb(y=2)\nc() # note ");
    expect(parseVoronoi3dMeta(metaOf({ stat: "mean\nx" })).stat).toBe("mean x");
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

describe("the optional uncertainty block (design §0, §3.1)", () => {
  const U_SPEC: FixtureSpec = {
    ...SPEC,
    columns: SPEC.columns.map((c, i) => ({ ...c, uncertainty: i === 0 ? [0.1, 0.2, Number.NaN] : [0.3, 0.4, 0.5] })),
    uncertaintyStat: "LogStd",
  };
  const uMeta = (over: Record<string, unknown> = {}): Record<string, unknown> => ({ ...voronoiWire(U_SPEC).meta, ...over });
  const without = (m: Record<string, unknown>, ...keys: string[]): Record<string, unknown> => Object.fromEntries(Object.entries(m).filter(([k]) => !keys.includes(k)));

  it("decodes 7 blocks: the uncertainty of exactly the cells of values, and the three meta fields", () => {
    const { meta, body } = voronoiWire(U_SPEC);
    const m = parseVoronoi3dMeta(JSON.stringify(meta));
    expect(m.blocks.map((b) => b.name)).toEqual(["xy", "elevation", "poly_offset", "poly_xy", "values", "sounding", "uncertainty"]);
    expect(m.uncertainty_stat).toBe("LogStd");
    // over the cells with a finite value and a finite uncertainty: (0, 0), (0, 1), (1, 0), (1, 2)
    expect(m.uncertainty_range).toEqual([Math.fround(0.1), Math.fround(0.5)]);
    expect(m.uncertainty_percentiles?.length).toBe(2);
    const d = decodeVoronoi3d(m, body);
    expect(d.uncertainty).toBeInstanceOf(Float32Array);
    expect(Array.from(d.uncertainty ?? []).map((v) => (Number.isNaN(v) ? null : Number(v.toFixed(3))))).toEqual([0.1, 0.2, null, 0.3, 0.4, 0.5]);
  });

  it("decodes 6 blocks with uncertainty null and no uncertainty field", () => {
    const { meta, body } = voronoiWire(SPEC);
    const m = parseVoronoi3dMeta(JSON.stringify(meta));
    expect("uncertainty_stat" in m || "uncertainty_range" in m || "uncertainty_percentiles" in m).toBe(false);
    expect(decodeVoronoi3d(m, body).uncertainty).toBeNull();
  });

  it("accepts null ranges with the block (no cell has both values finite)", () => {
    const m = parseVoronoi3dMeta(JSON.stringify(uMeta({ uncertainty_range: null, uncertainty_percentiles: null })));
    expect(m.uncertainty_range).toBeNull();
    expect(m.uncertainty_percentiles).toBeNull();
    expect(m.uncertainty_stat).toBe("LogStd");
  });

  it.each([
    ["the fields without the block", () => ({ ...voronoiWire(SPEC).meta, uncertainty_stat: "LogStd", uncertainty_range: [0, 1], uncertainty_percentiles: [0, 1] })],
    ["one field without the block (even null)", () => ({ ...voronoiWire(SPEC).meta, uncertainty_range: null })],
    ["the block without the fields", () => without(uMeta(), "uncertainty_stat", "uncertainty_range", "uncertainty_percentiles")],
    ["the block without uncertainty_stat", () => without(uMeta(), "uncertainty_stat")],
    ["the block without uncertainty_percentiles", () => without(uMeta(), "uncertainty_percentiles")],
    ["stat auto", () => uMeta({ uncertainty_stat: "auto" })],
    ["stat null", () => uMeta({ uncertainty_stat: null })],
    ["stat Mean", () => uMeta({ uncertainty_stat: "Mean" })],
    ["range lo > hi", () => uMeta({ uncertainty_range: [0.5, 0.1] })],
    ["range of one number", () => uMeta({ uncertainty_range: [0.5] })],
    ["range not finite", () => uMeta({ uncertainty_range: [0.1, "Infinity"] })],
    ["percentiles lo > hi", () => uMeta({ uncertainty_percentiles: [0.4, 0.2] })],
    ["range null but percentiles not", () => uMeta({ uncertainty_range: null })],
    ["percentiles null but range not", () => uMeta({ uncertainty_percentiles: null })],
  ])("rejects %s", (_name, make) => {
    expect(() => parseVoronoi3dMeta(JSON.stringify(make()))).toThrow(ArrayError);
  });

  it("rejects a 7th block with another name, dtype, shape or offset, and an 8th block", () => {
    const m = uMeta();
    const blocks = m.blocks as { name: string; dtype: string; shape: number[]; offset_bytes: number; nbytes: number }[];
    const last = blocks[6]!;
    const swap = (b: Partial<typeof last>): unknown[] => [...blocks.slice(0, 6), { ...last, ...b }];
    expect(() => parseVoronoi3dMeta(JSON.stringify({ ...m, blocks: swap({ name: "values" }) }))).toThrow(ArrayError);
    expect(() => parseVoronoi3dMeta(JSON.stringify({ ...m, blocks: swap({ dtype: "uint32" }) }))).toThrow(ArrayError);
    expect(() => parseVoronoi3dMeta(JSON.stringify({ ...m, blocks: swap({ shape: [3, 2] }) }))).toThrow(ArrayError);
    expect(() => parseVoronoi3dMeta(JSON.stringify({ ...m, blocks: swap({ offset_bytes: last.offset_bytes + 4 }) }))).toThrow(ArrayError);
    expect(() => parseVoronoi3dMeta(JSON.stringify({ ...m, blocks: [...blocks, { ...last, offset_bytes: last.offset_bytes + last.nbytes }] }))).toThrow(ArrayError);
    // the uncertainty block in place of another one
    const misplaced = blocks.map((b, i) => (i === 5 ? { ...b, name: "uncertainty" } : b));
    expect(() => parseVoronoi3dMeta(JSON.stringify({ ...m, blocks: misplaced }))).toThrow(ArrayError);
  });

  it("needs the body of all seven blocks", () => {
    const { meta, body } = voronoiWire(U_SPEC);
    const m = parseVoronoi3dMeta(JSON.stringify(meta));
    expect(() => decodeVoronoi3d(m, body.slice(0, body.byteLength - 4))).toThrow(ArrayError);
    expect(() => decodeVoronoi3d(m, voronoiWire(SPEC).body)).toThrow(ArrayError);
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
