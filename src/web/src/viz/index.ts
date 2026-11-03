// Public surface of the Tier-2 viz layer. Task 3's Explore panel imports from here only.
export { ArrayError, fetchJobMap, fetchJobMask, fetchJobPolygon, fetchMap, fetchSection, fetchSounding, fetchSummary, isAbort, jobMapUrl } from "./arrays";
export type {
  ClassInfo,
  JobMask,
  JobPolygon,
  ColourMeta,
  ExploreSummary,
  MapArray,
  MapMeta,
  MapSelector,
  SectionArray,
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
export { MapView } from "./MapView";
export type { MapTool, MapViewProps } from "./MapView";
export { RegionPanel } from "./RegionPanel";
export type { RegionPanelProps } from "./RegionPanel";
export { regionExtent, summariseRegion } from "./regionStats";
export type { Extent, Histogram, RegionSummary } from "./regionStats";
export { regionFromFileMask, setDecisionRegion, soundingsInRegion, valueRangeMask } from "./regionSelect";
export { SectionView } from "./SectionView";
export type { SectionViewProps } from "./SectionView";
export { SoundingView } from "./SoundingView";
export type { SoundingViewProps } from "./SoundingView";
export { clear, clearRegion, getSelection, setFocus, setLine, regionSourceLabel, setRegion, useSelection } from "./selection";
export type { Region, RegionSource, Selection } from "./selection";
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
export { DataPlot } from "./DataPlot";
export type { DataPlotProps } from "./DataPlot";
export { pointOfSounding } from "./MapView";
export { buildStepIndex, isStepKey, stepFor } from "./stepFocus";
export type { StepIndex, StepKey } from "./stepFocus";
