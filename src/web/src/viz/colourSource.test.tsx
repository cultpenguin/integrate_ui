import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Colorbar, colourSourceText } from "./Colorbar";
import { CLASSES, makeMap, makeSection, stubCanvas, type CanvasStub } from "./testUtils";

const PRIOR = "h5_get_clim_cmap(PRIOR, '/M1')";
const DEFAULT = "get_colormap_and_limits('default'), range of the values, no PRIOR found";
let stub: CanvasStub;
beforeEach(() => {
  stub = stubCanvas(null);
});
afterEach(() => {
  cleanup();
  stub.restore();
  vi.restoreAllMocks();
});

const meta = (extra: Parameters<typeof makeMap>[0] extends infer S ? Partial<S> : never) => makeMap({ x: [1], y: [1], value: [1], line: [1], clim: [0.1, 2600], log: true, ...extra }).meta;

describe("where the colour scale comes from", () => {
  it("says limits and colours from the PRIOR model", () => {
    expect(colourSourceText(meta({ colourSource: PRIOR, climDefined: true, cmapDefined: true }))).toBe("Limits and colours from PRIOR M1: 0.1 to 2600");
  });

  it("says only the limits, or only the colours, are the PRIOR's", () => {
    expect(colourSourceText(meta({ colourSource: PRIOR, climDefined: true, cmapDefined: false }))).toBe("Limits from PRIOR M1 (0.1 to 2600); colours: library default");
    expect(colourSourceText(meta({ colourSource: PRIOR, climDefined: false, cmapDefined: true }))).toBe("Colours from PRIOR M1; limits: library default (0.1 to 2600)");
  });

  it("says the library default applies when the PRIOR defines nothing", () => {
    expect(colourSourceText(meta({ colourSource: PRIOR, climDefined: false, cmapDefined: false, clim: [10, 500] }))).toBe(
      "Library default (the PRIOR defines no colour limits or colours for M1): 10 to 500",
    );
    // no PRIOR at all: no model number is guessed
    expect(colourSourceText(meta({ colourSource: DEFAULT, climDefined: false, cmapDefined: false }))).toBe(
      "Library default (the PRIOR defines no colour limits or colours): 0.1 to 2600",
    );
  });

  it("takes the model number from the colour source text only", () => {
    expect(colourSourceText(meta({ colourSource: "h5_get_clim_cmap(PRIOR, '/M12')", climDefined: true, cmapDefined: true }))).toMatch(/PRIOR M12:/);
    expect(colourSourceText(meta({ colourSource: "h5_get_clim_cmap(PRIOR, ???)", climDefined: true, cmapDefined: true }))).toBe("Limits and colours from PRIOR: 0.1 to 2600");
  });

  it("says nothing when the server did not send the flags, or the scale does not follow the PRIOR", () => {
    expect(colourSourceText(meta({ colourSource: PRIOR }))).toBeNull(); // an older server or a stub
    for (const source of ["plot_T_EV: cmap='jet', clim=(1, 100)", "get_colormap_and_limits('entropy'), clim (0, 1)", "get_colormap_and_limits('temperature'), clim (0, 1)", "test"]) {
      expect(colourSourceText(meta({ colourSource: source, climDefined: false, cmapDefined: false }))).toBeNull();
    }
  });

  it("is a muted line under the label of the colourbar (map and section), and not in a class legend", () => {
    const map = makeMap({ x: [1], y: [1], value: [1], line: [1], clim: [0.1, 2600], log: true, label: "M1 Median, layer 10", colourSource: PRIOR, climDefined: true, cmapDefined: true });
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { container } = render(<Colorbar meta={map.meta} />);
    const line = container.querySelector(".viz-colourbar__source");
    expect(line?.textContent).toBe("Limits and colours from PRIOR M1: 0.1 to 2600");
    expect(line?.previousElementSibling?.textContent).toBe("M1 Median, layer 10");
    cleanup();
    const section = makeSection({ distance: [0, 1], soundingIndex: [1, 2], values: [[1], [2]], z: [1], clim: [10, 500], colourSource: PRIOR, climDefined: false, cmapDefined: false });
    render(<Colorbar meta={section.meta} />);
    expect(screen.getByText("Library default (the PRIOR defines no colour limits or colours for M1): 10 to 500")).toBeTruthy();
    cleanup();
    const cat = makeMap({ x: [1], y: [1], value: [1], line: [1], classes: CLASSES, clim: [0.5, 8.5], colourSource: PRIOR, climDefined: true, cmapDefined: true });
    const r = render(<Colorbar meta={cat.meta} />);
    expect(r.container.querySelector(".viz-colourbar__source")).toBeNull();
    expect(errors).not.toHaveBeenCalled();
  });

  it("parses the flags from the map and section metas, undefined when absent", () => {
    expect(meta({ colourSource: PRIOR, climDefined: true, cmapDefined: false })).toMatchObject({ colourDefinedInPrior: true, climDefined: true, cmapDefined: false });
    expect(meta({ colourSource: PRIOR })).toMatchObject({ colourDefinedInPrior: undefined, climDefined: undefined, cmapDefined: undefined });
  });
});

describe("colourSourceText for models whose PRIOR defines no scale", () => {
  it("says the limits come from the range of the PRIOR's values, with the scale", () => {
    const m = meta({ colourSource: "range of the PRIOR's M3 values (linear); the PRIOR defines no clim", colourRule: "prior_values", clim: [1, 30], log: false });
    expect(colourSourceText(m)).toBe("Limits from the range of the PRIOR's M3 values (it defines none): 1 to 30, linear scale");
  });
  it("says the shown values were used when there is no PRIOR scale", () => {
    const m = meta({ colourSource: "get_colormap_and_limits('default'), range of the values, no PRIOR found", colourRule: "data_range", clim: [10, 59], log: false });
    expect(colourSourceText(m)).toBe("Limits from the values shown (no PRIOR scale available): 10 to 59, linear scale");
  });
});
