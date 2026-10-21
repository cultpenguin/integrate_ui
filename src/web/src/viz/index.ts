// Public surface of the Tier-2 viz layer. Task 3's Explore panel imports from here only.
export { ArrayError, fetchMap, fetchSection, fetchSummary, isAbort } from "./arrays";
export type { ColourMeta, ExploreSummary, MapArray, MapMeta, MapSelector, SectionArray, SectionMeta } from "./arrays";
export { Colorbar } from "./Colorbar";
export type { ColourbarProps } from "./Colorbar";
export { MapView } from "./MapView";
export type { MapViewProps } from "./MapView";
export { SectionView } from "./SectionView";
export type { SectionViewProps } from "./SectionView";
export { clear, getSelection, setFocus, setLine, useSelection } from "./selection";
export type { Selection } from "./selection";
