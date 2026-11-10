// Public surface of the Tier-2 viz layer. Task 3's Explore panel imports from here only.
export {
  ArrayError,
  fetchJobMap,
  fetchJobMask,
  fetchJobPolygon,
  fetchMap,
  fetchProfile,
  fetchSection,
  fetchSounding,
  fetchSummary,
  isAbort,
  isProfileArray,
  jobMapUrl,
  parseProfile,
  PROFILE_URL,
} from "./arrays";
export type {
  ClassInfo,
  JobMask,
  JobPolygon,
  ColourMeta,
  ExploreSummary,
  MapArray,
  MapMeta,
  MapSelector,
  PriorFoundBy,
  PriorRef,
  ProfileArray,
  ProfileMeta,
  ProfileRequest,
  SectionArray,
  SectionSource,
  SectionMeta,
  SoundingBlock,
  SoundingData,
  SoundingMeta,
  SoundingRequest,
} from "./arrays";
export { ClassLegend } from "./ClassLegend";
export type { ClassLegendProps } from "./ClassLegend";
export { Colorbar } from "./Colorbar";
export { classOf, describeValue } from "./lut";
export type { ColourbarProps } from "./Colorbar";
export { DATA_BROWSER_TOOLS, MAP_TOOL_PURPOSE, MAP_TOOLS, MapView, PROFILE_TOO_FEW } from "./MapView";
export type { MapTool, MapViewProps, RegionDrawnEvent } from "./MapView";
export type { CombineMode } from "./regionSelect";
export { RegionPanel } from "./RegionPanel";
export type { RegionPanelProps } from "./RegionPanel";
export { regionExtent, summariseRegion } from "./regionStats";
export type { Extent, Histogram, RegionSummary } from "./regionStats";
export { regionFromFileMask, setDecisionRegion, soundingsInRegion, valueRangeMask } from "./regionSelect";
export { DEFAULT_GAP_THRESHOLD, SectionView, sectionHasXY } from "./SectionView";
export type { SectionXAxis } from "./sectionLayout";
export type { SectionViewProps } from "./SectionView";
export { SoundingView } from "./SoundingView";
export type { SoundingViewProps } from "./SoundingView";
export {
  clear,
  clearProfile,
  clearRegion,
  DEFAULT_PROFILE_BUFFER,
  getSelection,
  polylineLength,
  setFocus,
  setLine,
  setProfile,
  regionSourceLabel,
  setRegion,
  useSelection,
} from "./selection";
export type { Profile, ProfileVertex, Region, RegionSource, Selection } from "./selection";
// 3D Voronoi view (ADR-0011, docs/design/view-3d.md). vtk.js is loaded lazily inside Voronoi3dView.
export { fetchVoronoi3d } from "./voronoi3d/decode";
export {
  defaultVoronoi3dView,
  rebaseVoronoi3dView,
  sliceSliderSpec,
  thresholdExtent,
  thresholdSliderScale,
  voronoi3dColour,
} from "./voronoi3d/colour";
export type { ThresholdSliderScale } from "./voronoi3d/colour";
export { Voronoi3dView, VORONOI3D_KEY_HINT } from "./voronoi3d/Voronoi3dView";
export { VORONOI3D_CONTEXT_LOST, VORONOI3D_NO_WEBGL, VORONOI3D_TOO_MANY_FACES } from "./voronoi3d/webgl";
export type {
  Voronoi3dCamera,
  Voronoi3dCameraCommand,
  Voronoi3dData,
  Voronoi3dHover,
  Voronoi3dMeta,
  Voronoi3dViewProps,
  Voronoi3dViewState,
} from "./voronoi3d/types";
// ---- the data browser (plan "Data browser") ----
export {
  composeSounding,
  fetchDataLine,
  fetchDataMap,
  fetchDataSounding,
  fetchDataSummary,
  fetchPriorData,
} from "./dataArrays";
export type { DataMapSelector, DataSource, DataSummary, DataType, LineData, PriorData } from "./dataArrays";
// The one data plot: single mode and region mode (docs/design/data-browser.md, "One data plot: focus and region").
export { DataPlot } from "./DataPlot";
export type { DataPlotProps, DataPlotRegion } from "./DataPlot";
export { formatCount } from "./dataRegionLayout";
export { pointOfSounding } from "./MapView";
export { buildStepIndex, isStepKey, stepFor } from "./stepFocus";
export type { StepIndex, StepKey } from "./stepFocus";
// ---- the region routes of the data browser (docs/design/data-browser.md) ----
export {
  DATA_REGION_POSTERIOR_URL,
  DATA_REGION_URL,
  fetchRegionData,
  fetchRegionPosterior,
  mapLineOf,
  parseRegionData,
  parseRegionPosterior,
  postCurvesOf,
  regionIndices,
  statsOf,
} from "./regionData";
export type {
  Percentiles,
  PostCurves,
  RegionData,
  RegionDataMeta,
  RegionPosterior,
  RegionPosteriorMeta,
  RegionPosteriorRequest,
  RegionPosteriorRequestBody,
  RegionRequest,
  RegionRequestBody,
} from "./regionData";
// OBSOLETE (2026-11-10): the region data panel; kept only while project/DataRegionPanel.tsx and regionPanel.ts import
// it. Delete these exports with RegionDataPlot.tsx, regionDataLayout.ts and their tests in the same change.
export { DEFAULT_REGION_LAYERS, regionFocusNote, regionSummary, statsNote, visibleLayerNames } from "./regionDataLayout";
export type { RegionLayers } from "./regionDataLayout";
export { RegionDataPlot } from "./RegionDataPlot";
export type { RegionDataPlotProps } from "./RegionDataPlot";
// ---- the Explore region posterior (docs/design/explore-region.md) ----
export {
  DEFAULT_REGION_STAT,
  EXPLORE_REGION_URL,
  exploreRegionText,
  fetchExploreRegion,
  NoPosteriorStatsError,
  parseExploreRegion,
  REGION_STATS,
} from "./exploreRegion";
export type {
  ExploreRegion,
  ExploreRegionCategorical,
  ExploreRegionContinuous,
  ExploreRegionMeta,
  ExploreRegionRequest,
  ExploreRegionRequestBody,
  RegionStat,
} from "./exploreRegion";
export { createMapToolControl, useMapToolControl, useMapToolState } from "./mapTool";
export type { MapToolControl, MapToolState } from "./mapTool";
export { PosteriorWithDepth, posteriorTitle } from "./PosteriorWithDepth";
export type { PosteriorWithDepthProps } from "./PosteriorWithDepth";
export { RegionPosteriorPlot } from "./RegionPosteriorPlot";
export type { RegionPosteriorPlotProps } from "./RegionPosteriorPlot";
export { useExploreRegion } from "./useExploreRegion";
export type { ExploreRegionApi, ExploreRegionInput } from "./useExploreRegion";
