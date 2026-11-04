import { describe, expect, it } from "vitest";
import {
  layerStates,
  npRuns,
  ordinal,
  POST_PRIOR_MISSING,
  PRIOR_MERGED,
  PRIOR_UNFIT,
  regionCaption,
  regionPython,
  NO_NOISE,
  type RegionCallInput,
  regionTitle,
  strideHint,
  tableRows,
} from "./regionPanel";
import { statsOf, type RegionData, type RegionDataMeta, type RegionPosterior } from "../viz";

const pct = (a: number[]) => ({ p5: Float32Array.of(a[0] as number, a[1] as number), p50: Float32Array.of(a[2] as number, a[3] as number), p95: Float32Array.of(a[4] as number, a[5] as number) });

function data(meta: Partial<RegionDataMeta> = {}, extra: Partial<RegionData> = {}): RegionData {
  const n = meta.n_curves ?? 10;
  return {
    meta: {
      blocks: [],
      byteAlignment: 4,
      data: 1,
      dtype: "float32",
      endianness: "little",
      order: "C",
      gates: null,
      id_prior: 1,
      label: "",
      log: true,
      n_curves: n,
      n_gates: 2,
      n_prior_quantile_rows: 0,
      n_selected: 10,
      n_stats: meta.n_selected ?? 10,
      stats_subsampled: false,
      noise_source: "d_std",
      prior_source: "none",
      quantiles: [5, 50, 95],
      seed: 1,
      unit: "V",
      ...meta,
    },
    nGates: 2,
    nCurves: n,
    curves: new Float32Array(2 * n),
    curveIndex: new Int32Array(n),
    obs: pct([1, 2, 3, NaN, 5, 6]),
    nValid: new Float32Array([10, 0]),
    std: pct([0, 0, 0.5, 0.6, 1, 1]),
    noiseBand: { lo: Float32Array.of(2, NaN), hi: Float32Array.of(4, NaN) },
    nStats: meta.n_selected ?? 10,
    statsSubsampled: false,
    prior: null,
    curve: () => new Float32Array(2),
    ...extra,
  };
}

function posterior(index: number[], nBins: number | null = null): RegionPosterior {
  return {
    meta: {
      blocks: [],
      byteAlignment: 4,
      data: 1,
      dtype: "float32",
      endianness: "little",
      order: "C",
      label: "",
      n_bins: nBins,
      n_gates: 2,
      n_post_soundings: index.length,
      n_sampled: index.length,
      n_selected: 10,
      nr: 100,
      quantiles: [5, 50, 95],
      seed: 7,
    },
    nGates: 2,
    post: pct([1, 1, 2, 2, 3, 3]),
    postIndex: Int32Array.from(index),
    nPost: index.length,
  };
}

const call = (over: Partial<RegionCallInput> = {}): RegionCallInput => ({
  path: "d.h5",
  isPost: false,
  dataId: 1,
  indices: [1, 2, 3],
  prior: null,
  noiseModel: "gaussian",
  data: data(),
  posterior: null,
  ...over,
});

describe("region panel words", () => {
  it("titles the panel with thousands separators and the curves drawn", () => {
    expect(regionTitle(1234, 1, 1000)).toBe("Data of 1,234 soundings in the region (D1); 1,000 curves drawn");
    expect(regionTitle(12, 2, 12)).toBe("Data of 12 soundings in the region (D2); all drawn");
    expect(regionTitle(1, 1, 1)).toBe("Data of 1 sounding in the region (D1); one sounding: no spread");
    expect(regionTitle(5, 1, null)).toBe("Data of 5 soundings in the region (D1)");
  });

  it("says the stride of the map in words", () => {
    expect(strideHint(10)).toBe("The map shows every 10th sounding; the region holds the drawn ones.");
    expect([2, 3, 11, 21, 112].map(ordinal)).toEqual(["2nd", "3rd", "11th", "21st", "112th"]);
  });

  it("writes the region as short np.r_ runs", () => {
    expect(npRuns([1200, 1201, 1202, 1203, 2310, 2311, 2312])).toBe("np.r_[1200:1204, 2310:2313]");
    expect(npRuns([0, 10, 20, 30, 7])).toBe("np.r_[0, 7, 10:40:10]");
    expect(npRuns([0, 10, 20, 30])).toBe("np.r_[0:40:10]");
    expect(npRuns([5, 9])).toBe("np.r_[5, 9]");
    expect(npRuns([3, 3, 4, 5])).toBe("np.r_[3:6]");
  });

  it("follows a POST file to the DATA file and PRIOR it names", () => {
    const py = regionPython(call({ path: "runs/POST.h5", isPost: true, dataId: 2, indices: [4, 5, 6] }));
    expect(py).toContain("f_post_h5 = 'runs/POST.h5'");
    expect(py).toContain('f_data_h5 = f.attrs["f5_data"]');
    expect(py).toContain('f_prior_h5 = f.attrs["f5_prior"]');
    expect(py).toContain('Dkey="D2"');
    expect(py).toContain("ii = np.r_[4:7]  # the region: 3 soundings (file indices)");
  });

  it("calls plot_data without writing a file, and reproduces the envelope and the noise band", () => {
    const py = regionPython(call());
    expect(py).toContain('ig.plot_data(f_data_h5, i_plot=ii, Dkey="D1", plType="plot", hardcopy=False)  # raw data of the region');
    expect(py).toContain('DATA = ig.load_data(f_data_h5, id_arr=[1], ii=ii)');
    expect(py).toContain("obs_pct = np.nanpercentile(d_obs, [5, 50, 95], axis=0)");
    expect(py).toContain('std_pct = np.nanpercentile(DATA["d_std"][0], [5, 50, 95], axis=0)');
    expect(py).toContain("noise_band = obs_pct[1] + np.array([[-2.0], [2.0]]) * std_pct[1]");
    expect(py).not.toContain("import h5py"); // nothing read by hand
    expect(py).not.toContain("subsample");
  });

  it("leaves plot_data out, saying why, without d_std or without a noise_model", () => {
    const cd = regionPython(call({ data: data({ noise_source: "Cd" }) }));
    expect(cd).toContain('# ig.plot_data(f_data_h5, i_plot=ii, Dkey="D1", plType="plot") is left out: it raises here (/D1 has no d_std (only Cd))');
    expect(cd).toContain("d_std = np.sqrt(np.diagonal(Cd[ii], axis1=1, axis2=2)) if Cd.ndim == 3 else np.sqrt(Cd[ii])");
    expect(cd).toContain("noise_band = obs_pct[1]");
    expect(regionCaption(call({ data: data({ noise_source: "Cd" }) }))).toContain("Raw data: the region's rows of /D1/d_obs (integrate.plot_data needs /D1/d_std and a noise_model)");
    const none = regionPython(call({ data: data({ noise_source: "none" }, { std: null, noiseBand: null }) }));
    expect(none).toContain("is left out: it raises here (/D1 has no d_std)");
    expect(none).not.toContain("noise_band");
    expect(regionPython(call({ noiseModel: null }))).toContain("is left out: it raises here (/D1 has no noise_model attribute)");
  });

  it("reproduces the prior band from the first rows of the PRIOR, and names it in the caption", () => {
    const input = call({ prior: "p.h5", data: data({ prior_source: "first_rows", n_prior_quantile_rows: 5000, id_prior: 3 }, { prior: pct([0, 0, 1, 1, 2, 2]) }) });
    const py = regionPython(input);
    expect(py).toContain("import h5py");
    expect(py).toContain("f_prior_h5 = 'p.h5'");
    expect(py).toContain('    d_prior = f["/D3"][:5000]  # its first 5,000 realizations');
    expect(py).toContain("prior_pct = np.nanpercentile(d_prior, [5, 50, 95], axis=0)");
    expect(regionCaption(input)).toContain("; prior band: PRIOR /D3: p5–p95 of the first 5,000 realizations");
  });

  it("reproduces the posterior band from the soundings it used, and names it in the caption", () => {
    const input = call({ isPost: true, path: "POST.h5", posterior: posterior([2, 5, 9]) });
    const py = regionPython(input);
    expect(py).toContain("post_index = np.r_[2, 5, 9]  # the band's 3 soundings: a seeded subsample (seed 7) of the region");
    expect(py).toContain("nr = 100");
    expect(py).toContain('    i_use = f["i_use"][post_index, :nr]');
    expect(py).toContain('    d_prior_all = f["/D1"]');
    expect(py).toContain("        medians.append(np.nanmedian(d_prior_all[u][back], axis=0))");
    expect(py).toContain("post_pct = np.nanpercentile(medians, [5, 50, 95], axis=0)");
    expect(regionCaption(input)).toMatch(/; posterior band: median predicted data of 3 soundings, 100 realizations each, seed 7\.$/);
  });

  it("does not pretend to reproduce a merged posterior, nor a band without predicted data", () => {
    const m = call({ isPost: true, posterior: posterior([2, 5], 4) });
    expect(regionPython(m)).toContain("# the posterior band is left out: this posterior is merged from 4 flight-height intervals (f5_post_bin),");
    expect(regionPython(m)).not.toContain('f["i_use"]');
    expect(regionCaption(m)).toContain("each from its own flight-height interval (4)");
    const empty = regionPython(call({ isPost: true, posterior: posterior([]) }));
    expect(empty).toContain("# no posterior band: none of the region's soundings has predicted data");
    expect(regionPython(call({ isPost: true }))).toContain("# the posterior band was still being computed when this was copied");
  });

  it("says when the statistics used a subsample", () => {
    const sub = call({ data: data({ n_selected: 10 }, { nStats: 4, statsSubsampled: true }) });
    expect(regionPython(sub)).toContain("# the panel's statistics used a seeded subsample of 4 of these 3 soundings; these lines use them all");
    expect(regionCaption(sub)).toContain("statistics: numpy nanpercentile over the region's rows of /D1/d_obs (a seeded subsample of 4 of the 10 soundings)");
    expect(regionCaption(call())).not.toContain("subsample");
    expect(statsOf(data())).toEqual({ nStats: 10, subsampled: false });
  });

  it("offers the noise toggle only with the route's noise band", () => {
    const noise = (d: RegionData) => layerStates(d, null, { isPost: false, priorChosen: false }).find((x) => x.key === "noise")?.reason;
    expect(noise(data())).toBeNull();
    expect(noise(data({}, { noiseBand: null }))).toBe(NO_NOISE); // d_std, but an older server sent no band
    expect(noise(data({ noise_source: "none" }, { std: null, noiseBand: null }))).toBe(NO_NOISE);
  });

  it("names Cd in the missing-noise reason", () => {
    expect(NO_NOISE).toBe("This data type has no noise (no d_std or Cd): there are no error bars.");
  });

  it("gives the reason a prior band cannot be drawn", () => {
    const reason = (d: RegionData, isPost: boolean, priorChosen: boolean) => layerStates(d, null, { isPost, priorChosen })[0]?.reason;
    expect(reason(data({ prior_source: "merged" }), true, false)).toBe(PRIOR_MERGED);
    expect(reason(data(), true, false)).toBe(POST_PRIOR_MISSING);
    expect(reason(data(), false, true)).toBe(PRIOR_UNFIT);
    expect(reason(data({ prior_source: "first_rows" }, { prior: pct([0, 0, 1, 1, 2, 2]) }), false, true)).toBeNull();
  });

  it("hides the spread of one sounding", () => {
    const states = layerStates(data({ n_selected: 1, n_curves: 1 }), null, { isPost: true, priorChosen: false });
    expect(states.find((s) => s.key === "envelope")?.reason).toBe("One sounding has no spread.");
    expect(states.find((s) => s.key === "posterior")).toMatchObject({ reason: null, label: "Posterior predicted p50 (1 sounding)" });
  });

  it("makes one table row per data number, with gaps as NaN", () => {
    const rows = tableRows(data(), null);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ gate: 0, nValid: 10, p5: 1, p50: 3, p95: 5, std: 0.5 });
    expect(Number.isNaN(rows[1]?.p50)).toBe(true);
    expect(Number.isNaN(rows[0]?.post)).toBe(true);
  });
});
