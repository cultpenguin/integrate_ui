import { describe, expect, it } from "vitest";
import { count, DATA_BROWSER_MAP_PURPOSE, ordinal, REGION_DRAW_HINT, REGION_EMPTY, REGION_MERGED_HINT, regionLine, strideHint } from "./regionPanel";

// docs/design/data-browser.md "One data plot: focus and region (2026-11-10)", §Under the map and §Map tool hints
describe("region words of the data browser", () => {
  it("says under the map how to draw a region, with no promise of all data", () => {
    expect(REGION_DRAW_HINT).toBe("Draw a lasso (L) or a box (B) on the map to plot the data of the soundings inside.");
    expect(REGION_EMPTY).toBe("The region holds no soundings of this map.");
  });

  it("names the region's soundings with thousands separators and points at the data plot", () => {
    expect(regionLine(1)).toBe("Region: 1 sounding, shown in the data plot.");
    expect(regionLine(2)).toBe("Region: 2 soundings, shown in the data plot.");
    expect(regionLine(1234)).toBe("Region: 1,234 soundings, shown in the data plot.");
    expect(count(1234567)).toBe("1,234,567");
  });

  it("says the stride of the map in words", () => {
    expect(strideHint(10)).toBe("The map shows every 10th sounding; the region holds the drawn ones.");
    expect([2, 3, 11, 21, 112].map(ordinal)).toEqual(["2nd", "3rd", "11th", "21st", "112th"]);
  });

  it("gives the map tools the data browser's purpose lines", () => {
    expect(DATA_BROWSER_MAP_PURPOSE).toEqual({
      pan: "Pan: drag to move, wheel to zoom. Click a dot to see its data.",
      lasso: "Lasso (L): select soundings to plot their data together. Drag a free shape; the data plot shows the region.",
      box: "Box (B): select soundings to plot their data together. Drag a rectangle; the data plot shows the region.",
    });
  });

  it("says why a merged posterior's region has no prior data", () => {
    expect(REGION_MERGED_HINT).toBe(
      "This posterior is merged from flight-height intervals, each with its own prior: a region has no single prior sample, so no prior data are drawn.",
    );
  });
});
