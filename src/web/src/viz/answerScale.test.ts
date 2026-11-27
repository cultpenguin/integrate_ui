// The texts and the shared scale of the Ask answer map (docs/design/ask.md §4.3).
import { describe, expect, it } from "vitest";
import {
  answerColourCaption,
  answerMapAriaLabel,
  percentileColourbarTitle,
  percentileName,
  sameSoundings,
  shareSoundings,
  withSharedClim,
} from "./answerScale";
import { makeMap } from "./testUtils";

const PROBABILITY = "query_plot: cmap='hot_r', clim (0, 1)";
const PERCENTILE = "query_percentile_plot: cmap='viridis', clim [min, max] of all percentiles of the job";
const XY = { x: [612_000, 612_100, 612_200], y: [6_234_000, 6_234_050, 6_234_100], line: [1, 1, Number.NaN] };
const column = (value: number[], clim: [number, number] = [0, 23.5]) => makeMap({ ...XY, value, clim, cmap: "viridis", colourSource: PERCENTILE, label: "P50 of M2 [m]" });

describe("the shared percentile scale", () => {
  it("colours every column with the job's limits, whatever the response says", () => {
    const m = column([1, 2, 3], [1, 3]);
    expect(withSharedClim(m, [0, 23.5]).meta.clim).toEqual([0, 23.5]);
    expect(withSharedClim(m, [0, 23.5]).value).toBe(m.value);
    // the same limits, none, or malformed ones: the map as it is
    expect(withSharedClim(m, [1, 3])).toBe(m);
    for (const bad of [null, undefined, [], [1], [Number.NaN, 2], [5, 1], [0, Number.POSITIVE_INFINITY]]) expect(withSharedClim(m, bad)).toBe(m);
  });

  it("reuses the soundings of the map shown before (same n, stride, x, y and line, NaN lines included)", () => {
    const p50 = column([1, 2, 3]);
    const p95 = column([4, 5, Number.NaN]);
    expect(p50.x).not.toBe(p95.x);
    expect(sameSoundings(p50, p95)).toBe(true);
    const shared = shareSoundings(p50, p95);
    expect(shared.x).toBe(p50.x);
    expect(shared.y).toBe(p50.y);
    expect(shared.line).toBe(p50.line);
    expect(shared.value).toBe(p95.value);
    expect(shared.meta).toBe(p95.meta);
    expect(shareSoundings(null, p95)).toBe(p95);
    expect(shareSoundings(p95, p95)).toBe(p95);
    expect(shareSoundings(shared, { ...p95, x: shared.x, y: shared.y, line: shared.line })).toMatchObject({ x: shared.x });
  });

  it("keeps a map with other soundings as it is", () => {
    const p50 = column([1, 2, 3]);
    const moved = makeMap({ ...XY, x: [612_000, 612_100, 612_201], value: [1, 2, 3], clim: [0, 23.5] });
    const fewer = makeMap({ x: [1, 2], y: [1, 2], line: [1, 1], value: [1, 2] });
    const strided = makeMap({ ...XY, value: [1, 2, 3], stride: 2 });
    const otherLine = makeMap({ ...XY, line: [1, 1, 2], value: [1, 2, 3] });
    for (const m of [moved, fewer, strided, otherLine]) {
      expect(sameSoundings(p50, m)).toBe(false);
      expect(shareSoundings(p50, m)).toBe(m);
    }
  });
});

describe("texts of the answer map", () => {
  it("names percentiles as the library's titles", () => {
    expect([5, 50, 95, 2.5].map(percentileName)).toEqual(["P5", "P50", "P95", "P2.5"]);
  });

  it("titles the colour bar of a percentile: thickness in metres, or the value's name and unit", () => {
    expect(percentileColourbarTitle(50, { quantity: "thickness", label: "M2 class 2: cumulative thickness in 0-30 m", unit: "m" })).toBe("P50 thickness (m)");
    expect(percentileColourbarTitle(5, { quantity: "thickness", label: "x", unit: null })).toBe("P5 thickness (m)");
    expect(percentileColourbarTitle(95, { quantity: "value", label: "M3 Depth to water", unit: "m" })).toBe("P95 of M3 Depth to water (m)");
    expect(percentileColourbarTitle(10, { quantity: "value", label: "M3", unit: null })).toBe("P10 of M3");
  });

  it("captions the colours from what the server sent", () => {
    const p = makeMap({ ...XY, value: [0, 0.5, 1], clim: [0, 1], cmap: "hot_r", colourSource: PROBABILITY });
    expect(answerColourCaption(p.meta)).toBe("Colours: hot_r, 0 to 1, as integrate.query_plot.");
    expect(answerColourCaption(p.meta, { short: true })).toBe("Colours: hot_r, 0 to 1.");
    const q = column([1, 2, 3], [3.25, 41]).meta;
    expect(answerColourCaption(q, { percentiles: [5, 50, 95], unit: "m" })).toBe(
      "Colours: viridis, 3.25 to 41 m, shared by P5, P50 and P95, as integrate.query_percentile_plot.",
    );
    expect(answerColourCaption(q, { percentiles: [10, 90] })).toBe("Colours: viridis, 3.25 to 41, shared by P10 and P90, as integrate.query_percentile_plot.");
    expect(answerColourCaption(q, { percentiles: [50], unit: "m" })).toBe("Colours: viridis, 3.25 to 41 m, as integrate.query_percentile_plot.");
  });

  it("names the map with the headline and the short caption", () => {
    const p = makeMap({ ...XY, value: [0, 0.5, 1], clim: [0, 1], cmap: "hot_r", colourSource: PROBABILITY });
    expect(answerMapAriaLabel(p.meta, "Probability", "Mean probability 0.42 · 11 693 soundings")).toBe(
      "Map of the probability per sounding. Mean probability 0.42 · 11 693 soundings. Colours: hot_r, 0 to 1.",
    );
    expect(answerMapAriaLabel(p.meta, "Probability")).toBe("Map of the probability per sounding. Colours: hot_r, 0 to 1.");
    const q = column([1, 2, 3]).meta;
    expect(answerMapAriaLabel(q, "P50 thickness (m)", "P50 thickness: median 12.3 m · 11 693 soundings.", { percentiles: [5, 50, 95], unit: "m" })).toBe(
      "Map of P50 thickness (m) per sounding. P50 thickness: median 12.3 m · 11 693 soundings. Colours: viridis, 0 to 23.5 m, shared by P5, P50 and P95.",
    );
  });
});
