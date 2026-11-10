import { MAP_TOOL_PURPOSE, type MapTool } from "../../viz";

/**
 * The map tool purpose lines of the Decision probability map. Decision has no region posterior summary, so the lasso and
 * box keep the wording approved before docs/design/explore-region.md §2 changed the Explore defaults; Pan and Profile
 * are the shared default lines. Passed to `MapView` as `toolPurpose`.
 */
export const DECISION_MAP_PURPOSE: Readonly<Record<MapTool, string>> = {
  pan: MAP_TOOL_PURPOSE.pan,
  lasso:
    'Lasso: drag a free shape to select a region. The region is counted in the Region panel, ticked on top of the section and offered in Decision as "My lasso or box region".',
  box: "Box: drag a rectangle to select a region (the same region as the lasso: Region panel, section ticks, Decision).",
  profile: MAP_TOOL_PURPOSE.profile,
};
