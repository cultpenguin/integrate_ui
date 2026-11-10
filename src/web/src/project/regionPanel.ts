// The words of the data browser's region (docs/design/data-browser.md "One data plot: focus and region (2026-11-10)",
// §Under the map, §Map tool hints, §States): the line under the map and the map's tool purpose lines. The region itself
// is drawn by the one data plot (`DataPlot` region mode), which writes its own title, legend and caption.
import type { MapTool } from "../viz";

/** Thousands separators, the same in every locale (the design's `1,234`). */
export const count = (n: number): string => n.toLocaleString("en-US");

export const ordinal = (n: number): string => {
  const t = n % 100;
  if (t >= 11 && t <= 13) return `${n}th`;
  return `${n}${n % 10 === 1 ? "st" : n % 10 === 2 ? "nd" : n % 10 === 3 ? "rd" : "th"}`;
};

/** Under the map while there is no region: the lasso and box exist and what they do. */
export const REGION_DRAW_HINT = "Draw a lasso (L) or a box (B) on the map to plot the data of the soundings inside.";
/** Under the map for a region that holds no soundings of this map. */
export const REGION_EMPTY = "The region holds no soundings of this map.";

/** Under the map for a region of `n` >= 1 soundings: `Region: 1,234 soundings, shown in the data plot.` */
export const regionLine = (n: number): string => `Region: ${count(n)} ${n === 1 ? "sounding" : "soundings"}, shown in the data plot.`;

export const strideHint = (stride: number): string => `The map shows every ${ordinal(stride)} sounding; the region holds the drawn ones.`;

/** Under the plot in region mode for a merged POST (`f5_post_bin`): why there is no prior layer. */
export const REGION_MERGED_HINT =
  "This posterior is merged from flight-height intervals, each with its own prior: a region has no single prior sample, so no prior data are drawn.";

/**
 * The map tool purpose lines of the data browser (docs/design/data-browser.md "Map tool hints in the data browser",
 * 2026-11-10: the region shows in the one data plot). Passed to `MapView` as `toolPurpose`.
 */
export const DATA_BROWSER_MAP_PURPOSE: Readonly<Partial<Record<MapTool, string>>> = {
  pan: "Pan: drag to move, wheel to zoom. Click a dot to see its data.",
  lasso: "Lasso (L): select soundings to plot their data together. Drag a free shape; the data plot shows the region.",
  box: "Box (B): select soundings to plot their data together. Drag a rectangle; the data plot shows the region.",
};
