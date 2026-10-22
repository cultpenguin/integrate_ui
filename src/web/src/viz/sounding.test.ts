import { afterEach, describe, expect, it, vi } from "vitest";
import { ArrayError, decodeSounding, fetchSounding, parseSoundingMeta, soundingUrl } from "./arrays";
import { arrayResponse, makeSounding, soundingParts, type SoundingSpec } from "./testUtils";

const SPEC: SoundingSpec = {
  dObs: [1, 2, 3],
  dStd: [0.1, 0.2, 0.3],
  dPred: [
    [1, 2, 3],
    [4, 5, 6],
  ],
  models: [
    [10, 20],
    [30, 40],
  ],
  median: [15, 25],
  std: [1, 2],
  z: [1, 5],
  logMean: [14, 24],
  logStd: [0.1, 0.2],
};

afterEach(() => vi.unstubAllGlobals());

const header = (patch: Record<string, unknown>): string => JSON.stringify({ ...soundingParts(SPEC).meta, ...patch });
const withBlocks = (blocks: unknown): string => header({ blocks });
const blocksOf = (): { name: string; offset: number; shape: number[] }[] => structuredClone(soundingParts(SPEC).meta.blocks as never);

describe("sounding meta and decoding", () => {
  it("builds the URL from the generated query names (defaults nr 100, model 1)", () => {
    expect(soundingUrl("a b/POST.h5", { index: 5 })).toBe("/api/project/explore/sounding?path=a+b%2FPOST.h5&index=5&nr=100&model=1");
    expect(soundingUrl("p.h5", { index: 0, nr: 500, model: 2 })).toContain("nr=500&model=2");
  });

  it("decodes blocks as views of the one body, rows without copies", () => {
    const d = makeSounding(SPEC);
    expect(d.nr).toBe(2);
    expect(Array.from(d.dObs as Float32Array)).toEqual([1, 2, 3]);
    expect(Array.from(d.postStd as Float32Array)).toEqual([1, 2]);
    const row = d.dPredRow(1);
    expect(Array.from(row)).toEqual([4, 5, 6]);
    expect(row.buffer).toBe((d.dObs as Float32Array).buffer);
    expect(row.byteOffset).toBe((d.dPred as Float32Array).byteOffset + 3 * 4);
    expect(Array.from(d.modelRow(0))).toEqual([10, 20]);
    expect(() => d.modelRow(2)).toThrowError(RangeError);
    expect(() => d.dPredRow(-1)).toThrowError(RangeError);
    expect(Array.from(d.logMean as Float32Array)).toEqual([14, 24]);
    expect(Array.from(d.logStd as Float32Array).map((v) => Number(v.toFixed(3)))).toEqual([0.1, 0.2]);
    expect(d.meta).toMatchObject({ hasLogStats: true, logBase: "10" });
    expect(makeSounding({ ...SPEC, logMean: null, logStd: null }).meta).toMatchObject({ hasLogStats: false, logBase: "unknown" });
    expect(d.meta).toMatchObject({ ev: 720.1, chi2: 4.985, nUnique: 106, line: 7, noiseSource: "d_std", gates: null, hasStats: true });
  });

  it("accepts missing blocks (no DATA, no PRIOR, no stats, no body at all)", () => {
    const d = makeSounding({ dObs: [1, 2, 3], median: null });
    expect(d.dPred).toBeNull();
    expect(d.nr).toBe(0);
    expect(() => d.dPredRow(0)).toThrowError(RangeError);
    const empty = parseSoundingMeta(header({ blocks: [], nr_returned: 0, n_gates: 0, n_layers: 0, has_stats: false, has_log_stats: false }));
    expect(empty.shape).toEqual([0]);
    expect(decodeSounding(empty, new ArrayBuffer(0)).dObs).toBeNull();
  });

  it("keeps NaN in the body and null scalars", () => {
    const d = makeSounding({ ...SPEC, dObs: [Number.NaN, 2, 3], meta: { EV: null, elevation: null } });
    expect(Number.isNaN((d.dObs as Float32Array)[0] as number)).toBe(true);
    expect(d.meta.ev).toBeNull();
    expect(d.meta.elevation).toBeNull();
  });

  it("refuses a body whose length differs from the blocks", () => {
    const { meta, body } = soundingParts(SPEC);
    const m = parseSoundingMeta(JSON.stringify(meta));
    expect(() => decodeSounding(m, body.slice(0, body.byteLength - 4))).toThrowError(ArrayError);
    expect(() => decodeSounding(m, new ArrayBuffer(body.byteLength + 4))).toThrowError(ArrayError);
  });

  const bad = (i: number, patch: Record<string, unknown>): string => {
    const b = blocksOf();
    Object.assign(b[i] as object, patch);
    return withBlocks(b);
  };
  const hostile: [string, string | null][] = [
    ["no header", null],
    ["not json", "{nope"],
    ["dtype float64", header({ dtype: "float64" })],
    ["big endian", header({ endianness: "big" })],
    ["misaligned", header({ byteAlignment: 8 })],
    ["blocks missing", header({ blocks: undefined })],
    ["blocks not a list", header({ blocks: { d_obs: 1 } })],
    ["block not an object", withBlocks([1])],
    ["unknown block name", bad(0, { name: "d_evil" })],
    ["duplicate block name", bad(1, { name: "d_obs" })],
    ["proto name", bad(0, { name: "__proto__" })],
    ["too many blocks", withBlocks([...blocksOf(), ...blocksOf()])],
    ["overlapping blocks", bad(1, { offset: 1 })],
    ["negative offset", bad(0, { offset: -1 })],
    ["fractional offset", bad(1, { offset: 3.5 })],
    ["huge offset", bad(1, { offset: 9_007_199_254_740_991 })],
    ["offset past any body", bad(1, { offset: 1e9 })],
    ["wrong rank (1-d block with 2 dims)", bad(0, { shape: [1, 3] })],
    ["wrong rank (2-d block with 1 dim)", bad(2, { shape: [6] })],
    ["fractional shape", bad(0, { shape: [2.5] })],
    ["zero shape", bad(0, { shape: [0] })],
    ["negative shape", bad(0, { shape: [-3] })],
    ["null shape (a NaN)", bad(0, { shape: [null] })],
    ["string shape", bad(0, { shape: ["3"] })],
    ["huge shape", bad(0, { shape: [9_007_199_254_740_991] })],
    ["too many gates", header({ n_gates: 1001 })],
    ["too many realizations", bad(2, { shape: [501, 3] })],
    ["d_pred rows differ from nr_returned", bad(2, { shape: [1, 3] })],
    ["d_obs width differs from n_gates", bad(0, { shape: [4] })],
    ["z width differs from n_layers", bad(6, { shape: [3] })],
    ["nr_returned fractional", header({ nr_returned: 1.5 })],
    ["nr_returned negative", header({ nr_returned: -1 })],
    ["nr_returned NaN", header({ nr_returned: null })],
    ["n_layers missing", header({ n_layers: undefined })],
    ["post_logmean without post_logstd", withBlocks(blocksOf().filter((b) => b.name !== "post_logstd"))],
    ["log blocks but has_log_stats false", header({ has_log_stats: false })],
    ["has_log_stats true but no log blocks", header({ blocks: blocksOf().filter((b) => !b.name.startsWith("post_log")) })],
    ["has_log_stats missing", header({ has_log_stats: undefined })],
    ["has_log_stats not boolean", header({ has_log_stats: 1 })],
    ["log_base unknown value", header({ log_base: "2" })],
    ["log_base missing", header({ log_base: undefined })],
    ["log block of the wrong width", bad(8, { shape: [3] })],
    ["log block 2-d", bad(7, { shape: [1, 2] })],
    ["unknown noise_source", header({ noise_source: "magic" })],
    ["noise_source missing", header({ noise_source: undefined })],
    ["data_found missing", header({ data_found: undefined })],
    ["has_stats not boolean", header({ has_stats: "yes" })],
    ["label missing", header({ label: undefined })],
    ["label too long", header({ label: "x".repeat(501) })],
    ["index negative", header({ index: -1 })],
    ["index missing", header({ index: undefined })],
    ["model out of range", header({ model: 100 })],
    ["EV a string", header({ EV: "720" })],
    ["line fractional", header({ line: 1.5 })],
    ["gates of the wrong length", header({ gates: [1, 2] })],
    ["gates with a string", header({ gates: [1, 2, "3"] })],
  ];
  it.each(hostile)("rejects a sounding meta: %s", (_name, h) => {
    expect(() => parseSoundingMeta(h)).toThrowError(ArrayError);
    try {
      parseSoundingMeta(h);
    } catch (e) {
      expect((e as ArrayError).kind).toBe("meta");
    }
  });

  it("accepts gate positions of the right length", () => {
    expect(parseSoundingMeta(header({ gates: [1e-5, 2e-5, 3e-5] })).gates).toEqual([1e-5, 2e-5, 3e-5]);
  });
});

describe("fetchSounding", () => {
  const stub = (r: Response): ReturnType<typeof vi.fn> => {
    const fn = vi.fn(async () => r);
    vi.stubGlobal("fetch", fn);
    return fn;
  };

  it("fetches and decodes, passing the signal", async () => {
    const { meta, body } = soundingParts(SPEC);
    const fn = stub(arrayResponse(meta, body));
    const ctl = new AbortController();
    const d = await fetchSounding("p.h5", { index: 12, nr: 2 }, ctl.signal);
    expect(d.nr).toBe(2);
    expect(fn.mock.calls[0]?.[0]).toBe("/api/project/explore/sounding?path=p.h5&index=12&nr=2&model=1");
    expect((fn.mock.calls[0]?.[1] as RequestInit).signal).toBe(ctl.signal);
  });

  it("reads an empty body when there are no blocks", async () => {
    const { meta } = soundingParts({ dObs: null });
    stub(arrayResponse({ ...meta, blocks: [], n_gates: 0, n_layers: 0, nr_returned: 0 }, new Uint8Array(0)));
    expect((await fetchSounding("p.h5", { index: 0 })).nr).toBe(0);
  });

  it("rejects short and long bodies, bad headers and HTTP errors with constant errors", async () => {
    const { meta, body } = soundingParts(SPEC);
    stub(arrayResponse(meta, body.slice(0, 20)));
    await expect(fetchSounding("p.h5", { index: 12 })).rejects.toMatchObject({ kind: "body" });
    stub(arrayResponse(meta, new Uint8Array(body.byteLength + 4096)));
    await expect(fetchSounding("p.h5", { index: 12 })).rejects.toMatchObject({ kind: "body" });
    stub(arrayResponse(undefined, body));
    await expect(fetchSounding("p.h5", { index: 12 })).rejects.toMatchObject({ kind: "meta" });
    stub(new Response('{"detail":"secret /home/x"}', { status: 409 }));
    const e = await fetchSounding("p.h5", { index: 12 }).catch((x: unknown) => x);
    expect(e).toMatchObject({ kind: "status", status: 409 });
    expect((e as Error).message).not.toContain("secret");
  });
});

describe("prior data sample (d_prior)", () => {
  const WITH: SoundingSpec = { ...SPEC, dPrior: [[10, 20, 30], [11, 21, 31], [12, 22, 32], [13, 23, 33]] };
  const meta = (patch: Record<string, unknown> = {}): Record<string, unknown> => ({ ...soundingParts(WITH).meta, ...patch });
  const hdr = (patch: Record<string, unknown> = {}): string => JSON.stringify(meta(patch));
  const blocks = (): { name: string; offset: number; shape: number[] }[] => structuredClone(soundingParts(WITH).meta.blocks as never);

  it("decodes the last block as flat curves with row views, and the sample fields", () => {
    const d = makeSounding(WITH);
    expect(d.nrPrior).toBe(4);
    expect(d.dPrior).toHaveLength(12);
    expect(Array.from(d.dPriorRow(2))).toEqual([12, 22, 32]);
    expect(d.dPriorRow(1).buffer).toBe((d.dObs as Float32Array).buffer);
    expect(d.meta).toMatchObject({ nrPriorReturned: 4, priorSampleSeed: 12345, priorSampleSource: "random" });
    expect(blocks().at(-1)?.name).toBe("d_prior");
    expect(() => d.dPriorRow(4)).toThrowError(RangeError);
    expect(() => d.dPriorRow(-1)).toThrowError(RangeError);
  });

  it("has no block for 0 rows, and an older server without the fields means no sample", () => {
    const none = makeSounding(SPEC);
    expect(none.dPrior).toBeNull();
    expect(none.nrPrior).toBe(0);
    expect(() => none.dPriorRow(0)).toThrowError(RangeError);
    const old = { ...soundingParts(SPEC).meta };
    delete old.nr_prior_returned;
    delete old.prior_sample_seed;
    delete old.prior_sample_source;
    expect(parseSoundingMeta(JSON.stringify(old)).nrPriorReturned).toBe(0);
  });

  const hostile: [string, string][] = [
    ["wrong width", hdr({ blocks: blocks().map((b) => (b.name === "d_prior" ? { ...b, shape: [4, 2] } : b)) })],
    ["wrong rows", hdr({ nr_prior_returned: 3 })],
    ["1-d block", hdr({ blocks: blocks().map((b) => (b.name === "d_prior" ? { ...b, shape: [12] } : b)) })],
    ["rows reported but no block", hdr({ blocks: blocks().filter((b) => b.name !== "d_prior") })],
    ["block present but 0 rows reported", hdr({ nr_prior_returned: 0 })],
    ["negative rows", hdr({ nr_prior_returned: -1 })],
    ["fractional rows", hdr({ nr_prior_returned: 4.5 })],
    ["NaN rows", hdr({ nr_prior_returned: null })],
    ["501 rows", hdr({ nr_prior_returned: 501, blocks: blocks().map((b) => (b.name === "d_prior" ? { ...b, shape: [501, 3] } : b)) })],
    ["huge shape", hdr({ blocks: blocks().map((b) => (b.name === "d_prior" ? { ...b, shape: [4, 2 ** 53] } : b)) })],
    ["overlapping the previous block", hdr({ blocks: blocks().map((b) => (b.name === "d_prior" ? { ...b, offset: 5 } : b)) })],
    ["unknown source", hdr({ prior_sample_source: "file" })],
    ["seed a string", hdr({ prior_sample_seed: "7" })],
    ["seed negative", hdr({ prior_sample_seed: -1 })],
    ["duplicate block", hdr({ blocks: [...blocks(), { name: "d_prior", offset: 1e5, shape: [4, 3] }] })],
  ];
  it.each(hostile)("rejects a prior sample: %s", (_n, h) => {
    expect(() => parseSoundingMeta(h)).toThrowError(ArrayError);
  });

  it("refuses a body whose length differs", () => {
    const { meta: m, body } = soundingParts(WITH);
    expect(() => decodeSounding(parseSoundingMeta(JSON.stringify(m)), body.slice(0, body.byteLength - 4))).toThrowError(ArrayError);
  });

  it("asks for nr_prior only when the caller does (0 asks for none), within 0..500", () => {
    expect(soundingUrl("p.h5", { index: 5 })).not.toContain("nr_prior");
    expect(soundingUrl("p.h5", { index: 5, nrPrior: 0 })).toBe("/api/project/explore/sounding?path=p.h5&index=5&nr=100&model=1&nr_prior=0");
    expect(soundingUrl("p.h5", { index: 5, nrPrior: 50 })).toContain("nr_prior=50");
    expect(soundingUrl("p.h5", { index: 5, nrPrior: 9999 })).toContain("nr_prior=500");
    expect(soundingUrl("p.h5", { index: 5, nrPrior: -3 })).toContain("nr_prior=0");
  });

  it("reads the colour scale fields when well formed and ignores them when not (never an error)", () => {
    const ok = parseSoundingMeta(
      hdr({ clim: [0.1, 2600], log: true, cmap: "M1 colormap of the PRIOR", colour_source: "h5_get_clim_cmap(PRIOR, '/M1')", colour_defined_in_prior: true, clim_defined: true, cmap_defined: false }),
    );
    expect(ok).toMatchObject({ clim: [0.1, 2600], log: true, colourDefinedInPrior: true, climDefined: true, cmapDefined: false });
    const bad = parseSoundingMeta(hdr({ clim: [null, 2], log: "yes", cmap: 5, colour_source: {}, colour_defined_in_prior: "yes", clim_defined: 1 }));
    expect(bad.clim).toBeUndefined();
    expect(bad.log).toBeUndefined();
    expect(bad.colourDefinedInPrior).toBeUndefined();
    expect(bad.climDefined).toBeUndefined();
  });
});
