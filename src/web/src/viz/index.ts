// Public surface of the Tier-2 viz layer. Task 3's Explore panel imports from here only.
export { ArrayError, fetchMap, fetchSection, fetchSounding, fetchSummary, isAbort } from "./arrays";
export type {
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
export { Colorbar } from "./Colorbar";
export type { ColourbarProps } from "./Colorbar";
export { MapView } from "./MapView";
export type { MapViewProps } from "./MapView";
export { SectionView } from "./SectionView";
export type { SectionViewProps } from "./SectionView";
export { SoundingView } from "./SoundingView";
export type { SoundingViewProps } from "./SoundingView";
export { clear, getSelection, setFocus, setLine, useSelection } from "./selection";
export type { Selection } from "./selection";
