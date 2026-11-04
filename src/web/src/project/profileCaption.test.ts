import { describe, expect, it } from "vitest";
import { profileCaption, pyString, type CaptionInput } from "./profileCaption";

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
};

describe("profileCaption", () => {
  it("writes the design doc's two lines for a drawn profile (vertices rounded to 1 m)", () => {
    const c = profileCaption(base);
    expect(c.short).toBe(
      "ii, _, _ = ig.find_points_along_line_segments(X, Y, Xl=[500000, 500100, 500201], Yl=[6100001, 6100050, 6100000], tolerance=100)\n" +
        "ig.plot_profile('POST.h5', ii=ii, im=1, xaxis='x', gap_threshold=100, panels=['value'], key='Median')",
    );
    expect(c.note).toBeNull();
  });

  it("shortens more than 4 vertices in the caption, never in the copy", () => {
    const poly: [number, number][] = [
      [0, 10],
      [1, 11],
      [2, 12],
      [3, 13],
      [4, 14],
    ];
    const c = profileCaption({ ...base, profile: profile(poly) });
    expect(c.short).toContain("Xl=[0, 1, …, 4], Yl=[10, 11, …, 14]");
    expect(c.full).toContain("Xl=[0, 1, 2, 3, 4], Yl=[10, 11, 12, 13, 14]");
  });

  it("copies a runnable snippet with get_geometry", () => {
    const { full } = profileCaption(base);
    expect(full.split("\n")).toEqual([
      "import integrate as ig",
      "",
      "f_post_h5 = 'POST.h5'",
      "f_data_h5 = f_post_h5  # get_geometry follows the posterior to its DATA file",
      "X, Y, LINE, ELEVATION = ig.get_geometry(f_data_h5)",
      "ii, _, _ = ig.find_points_along_line_segments(X, Y, Xl=[500000, 500100, 500201], Yl=[6100001, 6100050, 6100000], tolerance=100)",
      "ig.plot_profile(f_post_h5, ii=ii, im=1, xaxis='x', gap_threshold=100, panels=['value'], key='Median')",
      "",
    ]);
  });

  it("gap off is gap_threshold=None; the distance axis is xaxis='index' with the spacing sentence", () => {
    const c = profileCaption({ ...base, xAxis: "distance", gapThreshold: null });
    expect(c.short).toContain("xaxis='index', gap_threshold=None");
    expect(c.note).toBe("Columns are spaced by distance along the profile here; the library spaces them evenly (it has no distance axis).");
  });

  it("selects a flight line with np.where and imports numpy", () => {
    const c = profileCaption({ ...base, profile: null, line: 200, xAxis: "distance", gapThreshold: 50.5 });
    expect(c.short.split("\n")[0]).toBe("ii = np.where(LINE == 200)[0]");
    expect(c.short).toContain("gap_threshold=50.5");
    expect(c.full).toContain("import numpy as np");
    expect(c.note).toMatch(/along the line here/);
  });

  it("has no key for a discrete model (plot_profile picks plot_profile_discrete)", () => {
    const c = profileCaption({ ...base, discrete: true, stat: "Mode", model: 2 });
    expect(c.short).toMatch(/im=2, xaxis='x', gap_threshold=100, panels=\['value'\]\)$/);
  });

  it("quotes paths as Python literals", () => {
    expect(pyString("a'b\\c.h5")).toBe("'a\\'b\\\\c.h5'");
  });
});
