// TEMPORARY SHIM (web-dev, branch agent/web-dev/explore-profile). DELETE AT MERGE.
//
// viz-dev adds the profile entry of the one selection, `parseProfile` and the profile-aware `SectionView` to
// `src/web/src/viz/**` in parallel (docs/design/explore-profile.md §1, §4). Until that lands, this file re-declares the
// agreed interface so the Explore panel can be built and tested against it. It renders nothing itself.
//
// Merge recipe: in every file that imports from "./profileShim" (useExplore.ts, useProfile.ts, ExplorePanel.tsx,
// profileCaption.ts and their tests), import the same names from "../viz" instead, then delete this file. The names
// and signatures below are the ones viz-dev exports from `viz/index.ts`.
import { useMemo, useSyncExternalStore, type ComponentType } from "react";
import {
  ArrayError,
  clear as vizClear,
  setLine as vizSetLine,
  SectionView as VizSectionView,
  useSelection as useVizSelection,
  type ColourMeta,
  type Selection as VizSelection,
  type SectionArray,
  type SectionViewProps as VizSectionViewProps,
} from "../viz";
import { parseSectionMeta } from "../viz/arrays";

export type SectionXAxis = "distance" | "x" | "y";

export interface Profile {
  readonly polyline: readonly (readonly [number, number])[];
  readonly buffer: number;
  readonly version: number;
}

export interface Selection extends VizSelection {
  readonly profile?: Profile;
}

export interface ProfileMeta extends ColourMeta {
  readonly shape: readonly [number, number];
  readonly nLayers: number;
  readonly z: readonly number[] | null;
  readonly zSource: "prior" | "none";
  readonly buffer: number;
  readonly polylineLength: number;
  readonly nVertices: number;
}

export interface ProfileArray {
  readonly meta: ProfileMeta;
  readonly n: number;
  readonly nLayers: number;
  readonly distance: Float32Array;
  readonly x: Float32Array;
  readonly y: Float32Array;
  readonly elevation: Float32Array;
  readonly soundingIndex: Float32Array;
  readonly offset: Float32Array;
  layerValue(i: number, layer: number): number;
}

export interface SectionViewProps extends Omit<VizSectionViewProps, "section"> {
  section: SectionArray | ProfileArray;
  xAxis?: SectionXAxis;
  gapThreshold?: number | null;
}

export const SectionView = VizSectionView as unknown as ComponentType<SectionViewProps>;

// ---- the profile entry of the selection (the real one lives in viz/selection.ts) ----
let profile: Profile | undefined;
let version = 0;
const listeners = new Set<() => void>();
const emit = () => {
  for (const l of [...listeners]) l();
};
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
};
const getProfile = () => profile;

export function setProfile(polyline: readonly (readonly [number, number])[], buffer: number): void {
  const kept: (readonly [number, number])[] = [];
  for (const p of polyline) {
    if (!Number.isFinite(p[0]) || !Number.isFinite(p[1])) return;
    const last = kept[kept.length - 1];
    if (last !== undefined && Math.hypot(p[0] - last[0], p[1] - last[1]) < 0.5) continue;
    kept.push([p[0], p[1]]);
  }
  if (kept.length < 2 || kept.length > 200 || !(buffer > 0) || !Number.isFinite(buffer)) return;
  profile = Object.freeze({ polyline: kept, buffer, version: ++version });
  emit();
}

export function clearProfile(): void {
  if (profile === undefined) return;
  profile = undefined;
  emit();
}

export function setLine(line: number | null): void {
  clearProfile();
  vizSetLine(line);
}

export function clear(): void {
  clearProfile();
  vizClear();
}

export function useSelection(): Selection {
  const base = useVizSelection();
  const p = useSyncExternalStore(subscribe, getProfile, getProfile);
  return useMemo(() => (p === undefined ? base : { ...base, profile: p }), [base, p]);
}

// ---- decoding (viz/arrays.ts owns the real, fully validated parser) ----
export function parseProfile(body: ArrayBuffer, metaHeader: string): ProfileArray {
  const raw = JSON.parse(metaHeader) as Record<string, unknown>;
  const shape = raw.shape as [number, number];
  const n = shape[0];
  const nLayers = raw.n_layers as number;
  const colour = parseSectionMeta(
    JSON.stringify({ ...raw, shape: [Math.max(1, n), 3 + nLayers], columns: ["distance", "elevation", "sounding_index"], line: 0 }),
  );
  const meta: ProfileMeta = {
    ...colour,
    shape: [n, 6 + nLayers],
    buffer: raw.buffer as number,
    polylineLength: raw.polyline_length as number,
    nVertices: raw.n_vertices as number,
  };
  const width = 6 + nLayers;
  if (body.byteLength !== n * width * 4) throw new ArrayError("body");
  const all = new Float32Array(body);
  const col = (c: number) => Float32Array.from({ length: n }, (_, i) => all[i * width + c] as number);
  return {
    meta,
    n,
    nLayers,
    distance: col(0),
    x: col(1),
    y: col(2),
    elevation: col(3),
    soundingIndex: col(4),
    offset: col(5),
    layerValue: (i, layer) => all[i * width + 6 + layer] as number,
  };
}
