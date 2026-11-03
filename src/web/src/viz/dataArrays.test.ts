import { describe, expect, it } from "vitest";
import { ArrayError, decodeSounding, parseSoundingMeta } from "./arrays";
import {
  composeSounding,
  dataLineUrl,
  dataMapUrl,
  dataPriorUrl,
  decodeLine,
  decodePriorData,
  parseLineMeta,
  parsePriorDataMeta,
} from "./dataArrays";
import { densityHistogram } from "./DataPlot";

const F = (v: number[]): ArrayBuffer => new Float32Array(v).buffer;

const lineMeta = (n: number, g: number, extra: Record<string, unknown> = {}) =>
  JSON.stringify({
    dtype: "float32",
    endianness: "little",
    order: "C",
    byteAlignment: 4,
    shape: [n, 3 + 2 * g],
    columns: ["distance", "elevation", "sounding_index"],
    line: 10,
    data_id: 1,
    n_data: g,
    noise_source: "d_std",
    ...extra,
  });

describe("data browser arrays", () => {
  it("puts the prior in the query only when one is chosen", () => {
    expect(dataMapUrl({ path: "d.h5", prior: null }, { data: 1, gate: 3 })).toBe("/api/project/data/map?path=d.h5&data=1&gate=3");
    expect(dataLineUrl({ path: "d.h5", prior: "p.h5" }, 2, 7)).toBe("/api/project/data/line?path=d.h5&prior=p.h5&data=2&line=7");
    expect(dataPriorUrl({ path: "d.h5", prior: null }, 1, 9999)).toBe("/api/project/data/prior?path=d.h5&data=1&nr=500");
  });

  it("decodes a line block: rows per sounding, d_obs then d_std", () => {
    const meta = parseLineMeta(lineMeta(2, 2));
    // distance, elevation, index, obs0, obs1, std0, std1
    const line = decodeLine(meta, F([0, 5, 40, 1, 2, 0.1, 0.2, 10, 6, 41, 3, 4, 0.3, 0.4]));
    expect(line.n).toBe(2);
    expect(line.positionOf(41)).toBe(1);
    expect(line.positionOf(7)).toBe(-1);
    expect(Array.from(line.obs(1))).toEqual([3, 4]);
    expect(Array.from(line.std(0))).toEqual([Math.fround(0.1), Math.fround(0.2)]);
    expect(() => line.obs(2)).toThrow(RangeError);
    expect(() => decodeLine(meta, F([0]))).toThrow(ArrayError);
  });

  it.each([
    { shape: [2, 6] },
    { n_data: 0 },
    { columns: ["x"] },
    { noise_source: "magic" },
    { dtype: "float64" },
  ])("refuses a malformed line header %j", (bad) => {
    expect(() => parseLineMeta(lineMeta(2, 2, bad))).toThrow(ArrayError);
  });

  it("decodes the prior's quantiles and sample", () => {
    const header = JSON.stringify({
      dtype: "float32",
      endianness: "little",
      order: "C",
      shape: [5, 2],
      data_id: 1,
      id_prior: 1,
      n_data: 2,
      quantiles: [5, 50, 95],
      n_quantile_rows: 5000,
      nr_returned: 2,
      prior_sample_seed: 7,
      n_prior: 100,
    });
    const meta = parsePriorDataMeta(header);
    const prior = decodePriorData(meta, F([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]));
    expect(Array.from(prior.p95)).toEqual([5, 6]);
    expect(Array.from(prior.sample)).toEqual([7, 8, 9, 10]);
    expect(() => parsePriorDataMeta(header.replace('"nr_returned":2', '"nr_returned":3'))).toThrow(ArrayError);
  });

  it("composes one sounding from the line block, the posterior and the prior sample", () => {
    const g = 2;
    const posteriorMeta = parseSoundingMeta(
      JSON.stringify({
        dtype: "float32",
        endianness: "little",
        order: "C",
        blocks: [
          { name: "d_obs", offset: 0, shape: [g] },
          { name: "d_pred", offset: 2, shape: [1, g] },
        ],
        index: 41,
        label: "",
        data_found: true,
        prior_found: true,
        has_stats: false,
        has_log_stats: false,
        log_base: "unknown",
        noise_source: "none",
        nr_returned: 1,
        n_gates: g,
        n_layers: 0,
        CHI2: 1.5,
      }),
    );
    const posterior = decodeSounding(posteriorMeta, F([1, 2, 8, 9]));
    const prior = decodePriorData(
      parsePriorDataMeta(
        JSON.stringify({
          dtype: "float32",
          endianness: "little",
          order: "C",
          shape: [4, g],
          data_id: 1,
          id_prior: 1,
          n_data: g,
          quantiles: [5, 50, 95],
          n_quantile_rows: 10,
          nr_returned: 1,
          prior_sample_seed: 1,
          n_prior: 10,
        }),
      ),
      F([0, 0, 0, 0, 0, 0, 5, 6]),
    );
    const base = {
      nData: g,
      label: "s",
      obs: Float32Array.from([3, 4]),
      std: Float32Array.from([0.1, 0.1]),
      noiseSource: "d_std" as const,
      prior,
      line: 10,
      priorFound: true,
    };
    const d = composeSounding({ ...base, index: 41, posterior });
    expect(Array.from(d.dObs ?? [])).toEqual([3, 4]); // the line block, not the server's copy
    expect(d.nr).toBe(1);
    expect(Array.from(d.dPredRow(0))).toEqual([8, 9]);
    expect(Array.from(d.dPriorRow(0))).toEqual([5, 6]);
    expect(d.meta.chi2).toBe(1.5);
    // a posterior of another sounding (the user moved on) is not drawn
    expect(composeSounding({ ...base, index: 40, posterior }).nr).toBe(0);
    // ... unless it may stand in while the new one loads: its curves stay, marked stale, but never its CHI2
    const stale = composeSounding({ ...base, index: 40, posterior, allowStale: true });
    expect(stale.nr).toBe(1);
    expect(stale.meta.staleCurves).toBe(true);
    expect(stale.meta.chi2).toBeNull();
    expect(composeSounding({ ...base, index: 41, posterior, allowStale: true }).meta.staleCurves).toBe(false);
    // no finite noise: no band
    expect(composeSounding({ ...base, index: 41, posterior, std: Float32Array.from([NaN, NaN]) }).dStd).toBeNull();
  });

  it("a merged posterior's own prior curves win over the shared prior sample", () => {
    const g = 2;
    const meta = parseSoundingMeta(
      JSON.stringify({
        dtype: "float32",
        endianness: "little",
        order: "C",
        blocks: [
          { name: "d_obs", offset: 0, shape: [g] },
          { name: "d_prior", offset: 2, shape: [1, g] },
        ],
        index: 5,
        label: "",
        data_found: true,
        prior_found: true,
        has_stats: false,
        has_log_stats: false,
        log_base: "unknown",
        noise_source: "none",
        nr_returned: 0,
        nr_prior_returned: 1,
        prior_sample_seed: 3,
        n_gates: g,
        n_layers: 0,
        bin: 2,
        n_bins: 7,
        bin_edges: [24.5, 30.5],
      }),
    );
    expect(meta).toMatchObject({ bin: 2, nBins: 7, binEdges: [24.5, 30.5] });
    const posterior = decodeSounding(meta, F([1, 2, 7, 7]));
    const d = composeSounding({ index: 5, nData: g, label: "s", obs: null, std: null, noiseSource: "none", posterior, prior: null, line: null, priorFound: true });
    expect(Array.from(d.dPriorRow(0))).toEqual([7, 7]);
    expect(d.meta.bin).toBe(2);
  });

  it("density histograms integrate to one", () => {
    const h = densityHistogram([1, 2, 2, 3, NaN, 99], 0, 4, 4);
    expect(Array.from(h)).toEqual([0, 0.25, 0.5, 0.25]);
    expect(Array.from(densityHistogram(null, 0, 1, 2))).toEqual([0, 0]);
  });
});
