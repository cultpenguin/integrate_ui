import { describe, expect, it } from "vitest";
import {
  layerStates,
  npRuns,
  ordinal,
  POST_PRIOR_MISSING,
  PRIOR_MERGED,
  PRIOR_UNFIT,
  regionPython,
  regionTitle,
  strideHint,
  tableRows,
} from "./regionPanel";
import type { RegionData, RegionDataMeta } from "./regionShim";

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
    prior: null,
    curve: () => new Float32Array(2),
    ...extra,
  };
}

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

  it("follows a POST file to the DATA file it names", () => {
    const py = regionPython("runs/POST.h5", true, 2, [4, 5, 6]);
    expect(py).toContain("f_post_h5 = 'runs/POST.h5'");
    expect(py).toContain('f_data_h5 = f.attrs["f5_data"]');
    expect(py).toContain('Dkey="D2"');
    expect(py).toContain("ii = np.r_[4:7]  # the region: 3 soundings (file indices)");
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
