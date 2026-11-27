import { MAP_TOOL_PURPOSE, type MapTool } from "../../viz";

/**
 * The map tool purpose lines of the Ask answer map (docs/design/ask.md §6.5). The answer map has no region posterior
 * summary, so the lasso and box name the Region panel and Next steps; Pan and Profile are the shared default lines.
 * Passed to `MapView` as `toolPurpose`.
 */
export const ASK_MAP_PURPOSE: Readonly<Record<MapTool, string>> = {
  pan: MAP_TOOL_PURPOSE.pan,
  lasso: 'Lasso: drag a free shape to select a region. The region is counted in the Region panel and offered in Next steps as "My lasso or box".',
  box: "Box: drag a rectangle to select a region (the same region as the lasso: Region panel, Next steps).",
  profile: MAP_TOOL_PURPOSE.profile,
};
