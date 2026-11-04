import { describe, expect, it } from "vitest";
import { NO_LIBRARY_CALL, panelFor, profileCaption, pyString, type Caption, type CaptionInput } from "./profileCaption";

const profile = (polyline: [number, number][], buffer = 100) => ({ polyline, buffer, version: 1 });

const base: CaptionInput = {
  path: "POST.h5",
  model: 1,
  stat: "Median",
  discrete: false,
  profile: profile([
    [500000.4, 6100000.6],
    [500100, 6100050],
    [500200.5, 6100000],
  ]),
  line: 100,
  xAxis: "x",
  gapThreshold: 100,
  chainageOrder: null,
};

function call(c: Caption) {
  if (c.kind !== "call") throw new Error("expected a library call");
  return c;
}

describe("profileCaption", () => {
  it("Median: the value panel with key, vertices rounded to 1 m in the caption", () => {
    const c = call(profileCaption(base));
    expect(c.short).toBe(
      "ii, _, _ = ig.find_points_along_line_segments(X, Y, Xl=[500000, 500100, 500201], Yl=[6100001, 6100050, 6100000], tolerance=100)\n" +
        "ig.plot_profile('POST.h5', ii=ii, im=1, xaxis='x', gap_threshold=100, panels=['value'], key='Median')",
    );
    expect(c.note).toBeNull();
  });

  it.each([
    ["Mean", "panels=['value'], key='Mean')"],
    ["HarmonicMean", "panels=['value'], key='HarmonicMean')"],
  ])("continuous %s draws the value panel with its key", (stat, tail) => {
    expect(call(profileCaption({ ...base, stat })).short.endsWith(tail)).toBe(true);
  });

  it("discrete Mode draws the mode panel and Entropy the entropy panel (no key)", () => {
    const mode = call(profileCaption({ ...base, discrete: true, stat: "Mode", model: 2 }));
    expect(mode.short).toMatch(/im=2, xaxis='x', gap_threshold=100, panels=\['mode'\]\)$/);
    const entropy = call(profileCaption({ ...base, discrete: true, stat: "Entropy", model: 2 }));
    expect(entropy.short).toMatch(/panels=\['entropy'\]\)$/);
  });

  it.each([
    ["P", true],
    ["Std", false],
    ["LogStd", false],
    ["LogMean", false],
    ["Mode", false],
  ])("%s (discrete %s) has no library profile panel: no call, a sentence instead", (stat, discrete) => {
    expect(panelFor(stat, discrete)).toBeNull();
    expect(profileCaption({ ...base, stat, discrete })).toEqual({ kind: "none", text: NO_LIBRARY_CALL });
  });

  it("shortens more than 4 vertices in the caption, never in the copy", () => {
    const poly: [number, number][] = [
      [0, 10],
      [1, 11],
      [2, 12],
      [3, 13],
      [4, 14],
    ];
    const c = call(profileCaption({ ...base, profile: profile(poly) }));
    expect(c.short).toContain("Xl=[0, 1, …, 4], Yl=[10, 11, …, 14]");
    expect(c.full).toContain("Xl=[0, 1, 2, 3, 4], Yl=[10, 11, 12, 13, 14]");
  });

  it("copies a runnable snippet with get_geometry and full-precision vertices", () => {
    const { full } = call(profileCaption({ ...base, profile: profile(base.profile?.polyline as [number, number][], 99.75) }));
    expect(full.split("\n")).toEqual([
      "import integrate as ig",
      "",
      "f_post_h5 = 'POST.h5'",
      "f_data_h5 = f_post_h5  # get_geometry follows the posterior to its DATA file",
      "X, Y, LINE, ELEVATION = ig.get_geometry(f_data_h5)",
      "ii, _, _ = ig.find_points_along_line_segments(X, Y, Xl=[500000.4, 500100, 500200.5], Yl=[6100000.6, 6100050, 6100000], tolerance=99.75)",
      "ig.plot_profile(f_post_h5, ii=ii, im=1, xaxis='x', gap_threshold=100, panels=['value'], key='Median')",
      "",
    ]);
  });

  it("distance axis: ii in chainage order with xaxis='index', so the library's columns come in the same order", () => {
    const order = Float32Array.from([12, 10, 11, 40, 7, 3]);
    const c = call(profileCaption({ ...base, xAxis: "distance", gapThreshold: null, chainageOrder: order }));
    const lines = c.full.split("\n");
    expect(lines).toContain("import numpy as np");
    const find = lines.findIndex((l) => l.startsWith("ii, _, _ = ig.find_points_along_line_segments"));
    expect(lines[find + 1]).toBe("ii = np.array([12, 10, 11, 40, 7, 3])  # the same soundings in chainage order");
    expect(lines[find + 2]).toBe("ig.plot_profile(f_post_h5, ii=ii, im=1, xaxis='index', gap_threshold=None, panels=['value'], key='Median')");
    expect(c.short).toContain("ii = np.array([12, 10, …, 3])");
    expect(c.note).toBe("Columns are spaced by distance along the profile here; the library spaces them evenly (it has no distance axis).");
    // Easting / Northing place columns by position: the library's own ii is enough.
    expect(call(profileCaption({ ...base, xAxis: "y", chainageOrder: order })).full).not.toContain("np.array");
  });

  it("selects a flight line with np.where (already in the section's order) and imports numpy", () => {
    const c = call(profileCaption({ ...base, profile: null, line: 200, xAxis: "distance", gapThreshold: 50.5, chainageOrder: null }));
    expect(c.short.split("\n")[0]).toBe("ii = np.where(LINE == 200)[0]");
    expect(c.short).toContain("gap_threshold=50.5");
    expect(c.full).toContain("import numpy as np");
    expect(c.note).toMatch(/along the line here/);
  });

  it("quotes paths as Python literals", () => {
    expect(pyString("a'b\\c.h5")).toBe("'a\\'b\\\\c.h5'");
  });
});
