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
export { DATA_BROWSER_TOOLS, MAP_TOOL_PURPOSE, MAP_TOOLS, MapView, POINT_OUTLINE_ALPHA, PROFILE_TOO_FEW } from "./MapView";
// ---- the answer map of the Ask tab (docs/design/ask.md §4.3, ADR-0018) ----
export { AnswerMap } from "./AnswerMap";
export type { AnswerMapProps } from "./AnswerMap";
export {
  answerColourCaption,
  answerKindOf,
  answerMapAriaLabel,
  PERCENTILE_CMAP,
  percentileColourbarTitle,
  percentileName,
  PROBABILITY_CMAP,
  PROBABILITY_COLOURBAR_TITLE,
  sameSoundings,
  shareSoundings,
  withSharedClim,
} from "./answerScale";
export type { AnswerKind, CaptionOptions, PercentileQuantity } from "./answerScale";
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
// Transparency from uncertainty (view-3d.md §3.1), an app display option: the rule, the defaults and the σ slider.
export {
  activeUncertaintyOpacity,
  cellDrawnOpacity,
  countMissingUncertainty,
  DEFAULT_UNCERTAINTY_STRENGTH,
  defaultUncertaintyOpacity,
  defaultUncertaintyRange,
  UNCERTAINTY_LEVELS,
  uncertaintyLevel,
  uncertaintyLevelOpacity,
  uncertaintyOpacity,
  uncertaintySliderScale,
  uncertaintyU,
} from "./voronoi3d/uncertainty";
export type { Voronoi3dUncertaintyOpacity } from "./voronoi3d/uncertainty";
export { Voronoi3dView, VORONOI3D_KEY_HINT } from "./voronoi3d/Voronoi3dView";
export { VORONOI3D_CONTEXT_LOST, VORONOI3D_NO_WEBGL, VORONOI3D_TOO_MANY_FACES } from "./voronoi3d/webgl";
export type {
  Voronoi3dCamera,
  Voronoi3dCameraCommand,
  Voronoi3dData,
  Voronoi3dHover,
  Voronoi3dMeta,
  Voronoi3dUncertaintyStat,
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
export type { DataPlotRegion } from "./DataPlot";
export { pointOfSounding } from "./MapView";
export { buildStepIndex, isStepKey, stepFor } from "./stepFocus";
export type { StepIndex, StepKey } from "./stepFocus";
// ---- the region routes of the data browser (docs/design/data-browser.md) ----
export { fetchRegionData, fetchRegionPosterior, mapLineOf, regionIndices } from "./regionData";
export type { RegionData, RegionPosterior } from "./regionData";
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
// ---- "not inverted in this run" (docs/design/inversion-rejection.md §8, ADR-0015) ----
// Build once per POST with `notInvertedOf(summary, postName)` and pass the result as `notInverted` to MapView,
// SectionView, RegionPanel and Colorbar (`{ count, swatch: "ring" }`); SoundingView takes `postName`.
export {
  countNotInverted,
  NO_REGION_SOUNDING_INVERTED,
  NOT_INVERTED_READOUT,
  NOT_INVERTED_T_FALLBACK,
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
  notInvertedTruncatedText,
  notInvertedVolumeSentence,
  regionNoPosteriorDataSentence,
  regionPosteriorDataSentence,
} from "./notInverted";
export type { InvertedSource, NotInverted, NotInvertedFields } from "./notInverted";
export { NotInvertedLegend, NotInvertedStatus } from "./NotInvertedNote";
export type { NotInvertedLegendProps, NotInvertedStatusProps, NotInvertedSwatch } from "./NotInvertedNote";
