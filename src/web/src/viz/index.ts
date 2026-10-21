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
