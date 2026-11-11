import { describe, expect, it } from "vitest";
import {
  countNotInverted,
  maskedPoints,
  NO_REGION_SOUNDING_INVERTED,
  noPosteriorDataSentence,
  notInvertedAt,
  notInvertedFileLine,
  notInvertedFocus,
  notInvertedJobSentence,
  notInvertedLegend,
  notInvertedOf,
  notInvertedPointMask,
  notInvertedRegionSentence,
  notInvertedSectionSentence,
  notInvertedTooltip,
  notInvertedVolumeSentence,
  regionNoPosteriorDataSentence,
  regionPosteriorDataSentence,
  type NotInvertedFields,
} from "./notInverted";

// 12 soundings; 0, 1 and 6..10 were not inverted (7 of them).
const SUMMARY: NotInvertedFields = {
  n_soundings: 12,
  n_not_inverted: 7,
  not_inverted: [
    [0, 2],
    [6, 11],
  ],
  not_inverted_truncated: false,
  inverted_source: "provenance",
};
const NI = notInvertedOf(SUMMARY, "POST_sub5.h5");

describe("notInvertedOf", () => {
  it("keeps the runs, the count and the source", () => {
    expect(NI).not.toBeNull();
    expect(Array.from(NI?.starts ?? [])).toEqual([0, 6]);
    expect(Array.from(NI?.stops ?? [])).toEqual([2, 11]);
    expect(NI?.count).toBe(7);
    expect(NI?.knownUntil).toBe(12);
    expect(NI?.source).toBe("provenance");
  });

  it("is null when there is nothing to show", () => {
    expect(notInvertedOf({ n_soundings: 12 }, "P.h5")).toBeNull(); // an older server, or an ordinary posterior
    expect(notInvertedOf({ ...SUMMARY, inverted_source: null }, "P.h5")).toBeNull();
    expect(notInvertedOf({ ...SUMMARY, n_not_inverted: 0, not_inverted: [] }, "P.h5")).toBeNull();
  });

  it("is null for runs that do not hold together", () => {
    const bad = (runs: number[][], extra: Partial<NotInvertedFields> = {}) => notInvertedOf({ ...SUMMARY, not_inverted: runs, ...extra }, "P.h5");
    expect(bad([[0, 2], [6, 13]])).toBeNull(); // past the file
    expect(bad([[6, 11], [0, 2]])).toBeNull(); // unsorted
    expect(bad([[0, 7], [6, 11]])).toBeNull(); // overlapping
    expect(bad([[0, 2], [2, 7]])).toBeNull(); // touching runs are one run
    expect(bad([[3, 3], [6, 11]])).toBeNull(); // empty
    expect(bad([[0, 2], [6, 10]])).toBeNull(); // the count says 7, the runs 6
    expect(bad([[0.5, 2], [6, 11]])).toBeNull();
    expect(bad([[0, 2, 3], [6, 11]])).toBeNull();
  });

  it("with truncated runs, knows only up to the last listed run", () => {
    const t = notInvertedOf({ ...SUMMARY, n_not_inverted: 9, not_inverted: [[0, 2], [6, 11]], not_inverted_truncated: true }, "P.h5");
    expect(t?.truncated).toBe(true);
    expect(t?.knownUntil).toBe(11);
    expect(notInvertedAt(t, 5)).toBe(false);
    expect(notInvertedAt(t, 10)).toBe(true);
    expect(notInvertedAt(t, 11)).toBeNull(); // the truncated runs do not say
    // the listed runs must leave some of the count to the unlisted ones
    expect(notInvertedOf({ ...SUMMARY, not_inverted_truncated: true }, "P.h5")).toBeNull();
    expect(notInvertedOf({ ...SUMMARY, not_inverted: [], not_inverted_truncated: true }, "P.h5")).toBeNull();
  });
});

describe("lookups and masks", () => {
  it("answers per file sounding", () => {
    expect([0, 1, 2, 5, 6, 10, 11].map((i) => notInvertedAt(NI, i))).toEqual([true, true, false, false, true, true, false]);
    expect(notInvertedAt(NI, 12)).toBeNull();
    expect(notInvertedAt(NI, -1)).toBeNull();
    expect(notInvertedAt(null, 3)).toBe(false);
  });

  it("builds the point mask of a map with stride 1", () => {
    expect(Array.from(notInvertedPointMask(NI!, 12, 1))).toEqual([1, 1, 0, 0, 0, 0, 1, 1, 1, 1, 1, 0]);
  });

  it("respects the map stride: point p is file sounding p * stride", () => {
    // stride 3: points 0..3 are files 0, 3, 6, 9 -> 1, 0, 1, 1
    expect(Array.from(notInvertedPointMask(NI!, 4, 3))).toEqual([1, 0, 1, 1]);
    // stride 4: files 0, 4, 8 -> 1, 0, 1
    expect(Array.from(notInvertedPointMask(NI!, 3, 4))).toEqual([1, 0, 1]);
    // stride 5: files 0, 5, 10 -> 1, 0, 1 (a run that starts between two points)
    expect(Array.from(notInvertedPointMask(NI!, 3, 5))).toEqual([1, 0, 1]);
    expect(maskedPoints(notInvertedPointMask(NI!, 3, 5))).toEqual(new Int32Array([0, 2]));
  });

  it("marks only what the truncated runs say", () => {
    const t = notInvertedOf({ ...SUMMARY, n_not_inverted: 9, not_inverted_truncated: true }, "P.h5");
    expect(Array.from(notInvertedPointMask(t!, 12, 1))).toEqual([1, 1, 0, 0, 0, 0, 1, 1, 1, 1, 1, 0]);
    expect(countNotInverted(t, [0, 3, 6, 11])).toEqual({ count: 2, unknown: 1 });
  });

  it("counts the not-inverted soundings of a set", () => {
    expect(countNotInverted(NI, [0, 3, 6, 9, 11])).toEqual({ count: 3, unknown: 0 });
    expect(countNotInverted(null, [0, 1])).toEqual({ count: 0, unknown: 0 });
  });
});

describe("texts (design inversion-rejection §8)", () => {
  it("tooltip and readout", () => {
    expect(notInvertedTooltip(7, "POST_sub5.h5")).toBe(
      "Not inverted in this run. Sounding 7 was outside the soundings chosen for POST_sub5.h5, so it has no posterior: T, EV and the statistics are empty, and its stored samples are random prior samples, not shown.",
    );
    expect(notInvertedFocus(NI, 7)).toEqual({ readout: "not inverted in this run", tooltip: notInvertedTooltip(7, "POST_sub5.h5") });
    expect(notInvertedFocus(NI, 3)).toBeNull();
    expect(notInvertedFocus(NI, null)).toBeNull();
  });

  it("file-level line, with the /T fallback and with truncated runs", () => {
    expect(notInvertedFileLine(NI!)).toBe("This run inverted 5 of 12 soundings; the other 7 are shown as not inverted.");
    const one = notInvertedOf({ n_soundings: 12, n_not_inverted: 1, not_inverted: [[4, 5]], inverted_source: "provenance" }, "P.h5");
    expect(notInvertedFileLine(one!)).toBe("This run inverted 11 of 12 soundings; the other 1 is shown as not inverted.");
    const t = notInvertedOf({ ...SUMMARY, inverted_source: "T" }, "P.h5");
    expect(notInvertedFileLine(t!)).toBe(
      "This run inverted 5 of 12 soundings; the other 7 are shown as not inverted. Decided from non-finite T values (no integrate-ui record of the run's soundings).",
    );
    const cut = notInvertedOf({ ...SUMMARY, n_not_inverted: 9, not_inverted_truncated: true }, "P.h5");
    expect(notInvertedFileLine(cut!)).toBe(
      "This run inverted 3 of 12 soundings; the other 9 are shown as not inverted. Only the not-inverted soundings before sounding 11 are marked (they form more than 10,000 runs); later ones show as missing values.",
    );
    const big = notInvertedOf({ n_soundings: 120_000, n_not_inverted: 100_000, not_inverted: [[20_000, 120_000]], inverted_source: "provenance" }, "P.h5");
    expect(notInvertedFileLine(big!)).toBe("This run inverted 20,000 of 120,000 soundings; the other 100,000 are shown as not inverted.");
  });

  it("legend, section, region and data plot sentences", () => {
    expect(notInvertedLegend(7)).toBe("Not inverted in this run (7)");
    expect(notInvertedSectionSentence(3, 40)).toBe("3 of 40 soundings not inverted in this run.");
    expect(notInvertedRegionSentence(4)).toBe("4 of the region's soundings were not inverted in this run and are left out.");
    expect(notInvertedRegionSentence(4, true)).toBe("At least 4 of the region's soundings were not inverted in this run and are left out.");
    expect(NO_REGION_SOUNDING_INVERTED).toBe("No sounding of this region was inverted in this run.");
    expect(noPosteriorDataSentence(9)).toBe("No posterior data: sounding 9 was not inverted in this run.");
    expect(regionPosteriorDataSentence(12, 3)).toBe("Posterior data from 12 soundings; 3 of the region's soundings were not inverted in this run.");
    expect(notInvertedVolumeSentence(1200)).toBe("1,200 soundings of the region were not inverted in this run and are left out.");
    expect(notInvertedVolumeSentence(1)).toBe("1 sounding of the region was not inverted in this run and is left out.");
    expect(regionNoPosteriorDataSentence(10, 10)).toBe("No posterior data: no sounding of this region was inverted in this run.");
    expect(regionNoPosteriorDataSentence(1234, 2000)).toBe(
      "No posterior data: 1,234 of the region's soundings were not inverted in this run, and none of the others has posterior predicted data.",
    );
    expect(notInvertedJobSentence(1)).toBe("1 sounding was not inverted in this run and is left out.");
    expect(notInvertedJobSentence(5)).toBe("5 soundings were not inverted in this run and are left out.");
  });
});
