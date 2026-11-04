// The one selection (AGENT.md rule 6, R71): no view keeps a private copy. A tiny external store read
// with `useSyncExternalStore`; every view reads it and writes through `setFocus` / `setLine` / `clear`.
// `focus` is the sounding's index into the POST FILE (not into a decimated map); `line` is its LINE id.
// `region` (R74) is a mask over the points of the MAP of one file: one byte per map point, point i being file
// sounding `i * stride`. It survives a change of layer, statistic or model (same file, same point order) and is
// dropped with everything else by `clear()` when the file changes; a mask whose length differs from the current
// point count is not valid for that map and views ignore it.
// `profile` (docs/design/explore-profile.md §1) is a polyline drawn on the map with its buffer: while it is set the
// section shows the soundings within the buffer instead of the flight line `line`. `setLine` clears it, `setFocus`
// and the region keep it, `clearProfile` drops only it and `clear()` drops it with everything else.
import { useSyncExternalStore } from "react";

/** "decision": the coherent area found by a region job. */
export type RegionSource = "lasso" | "rect" | "range" | "decision";

export const regionSourceLabel = (source: RegionSource): string =>
  source === "rect" ? "box" : source === "lasso" ? "lasso" : source === "range" ? "value range" : "coherent area from the decision";

export interface Region {
  /** One byte per map point, 1 = selected. Never mutated after `setRegion` (a new region gets a new array). */
  readonly mask: Uint8Array;
  /** Number of selected points (ones in `mask`). */
  readonly count: number;
  readonly source: RegionSource;
  /** Bumps with every change, so views can tell a new region from the same one. */
  readonly version: number;
}

/** One vertex of a drawn profile: `[x, y]` in absolute UTM metres. */
export type ProfileVertex = readonly [number, number];

export interface Profile {
  /** UTM metres, 2..200 vertices in drawing order (consecutive vertices at least 0.5 m apart). Frozen. */
  readonly polyline: readonly ProfileVertex[];
  /** Half-width of the corridor in metres, > 0. */
  readonly buffer: number;
  /** Bumps on every `setProfile` (a new buffer on the same polyline is a new version). */
  readonly version: number;
}

/** Bounds of a profile polyline (the route refuses others with a 422). */
export const PROFILE_MIN_VERTICES = 2;
export const PROFILE_MAX_VERTICES = 200;
/** Consecutive vertices closer than this (metres) are one vertex (a double-click adds the last point twice). */
export const PROFILE_MIN_SPACING = 0.5;
/** Buffer of a new profile when none was set before (metres; the section header's default). */
export const DEFAULT_PROFILE_BUFFER = 100;

export interface Selection {
  readonly line: number | null;
  readonly focus: number | null;
  /** Absent (undefined) when there is no region, so `{line, focus}` snapshots stay comparable. */
  readonly region?: Region;
  /** Absent (undefined) when no profile is drawn: the section then shows the flight line `line`. */
  readonly profile?: Profile;
}

const EMPTY: Selection = Object.freeze({ line: null, focus: null });

let current: Selection = EMPTY;
const listeners = new Set<() => void>();

/** A frozen selection without the absent optional entries (so plain `{line, focus}` snapshots stay comparable). */
function make(line: number | null, focus: number | null, region: Region | undefined, profile: Profile | undefined): Selection {
  const s: { line: number | null; focus: number | null; region?: Region; profile?: Profile } = { line, focus };
  if (region !== undefined) s.region = region;
  if (profile !== undefined) s.profile = profile;
  return Object.freeze(s);
}

function publish(next: Selection): void {
  if (next.line === current.line && next.focus === current.focus && next.region === current.region && next.profile === current.profile) return;
  current = next;
  for (const listener of [...listeners]) listener();
}

const asId = (v: number | null): number | null => (v !== null && Number.isFinite(v) ? v : null);

export function getSelection(): Selection {
  return current;
}

/**
 * Focus the sounding `index` (file index) on `line` (`null` when the file has no LINE). The region and the profile stay:
 * a click on a dot while a profile is drawn only moves the focus.
 */
export function setFocus(index: number, line: number | null): void {
  const focus = asId(index);
  if (focus === null) return;
  publish(make(asId(line), focus, current.region, current.profile));
}

/**
 * Choose a line without a focus sounding (the region stays). An explicit line choice is a request to see that line:
 * it clears the profile.
 */
export function setLine(line: number | null): void {
  publish(make(asId(line), null, current.region, undefined));
}

let regionVersion = 0;

/** Make `mask` (one byte per map point; `count` ones) the region. The array is kept, not copied: do not change it afterwards. */
export function setRegion(mask: Uint8Array, count: number, source: RegionSource): void {
  if (!Number.isInteger(count) || count < 0 || count > mask.length) return;
  const region: Region = Object.freeze({ mask, count, source, version: ++regionVersion });
  publish(make(current.line, current.focus, region, current.profile));
}

/** Drop the region only; focus, line and profile stay. */
export function clearRegion(): void {
  if (current.region === undefined) return;
  publish(make(current.line, current.focus, undefined, current.profile));
}

let profileVersion = 0;

/**
 * The polyline as a profile vertex list: consecutive vertices closer than `PROFILE_MIN_SPACING` merged (the first kept),
 * or `null` when it is not usable (a non-finite coordinate, fewer than 2 or more than 200 vertices after merging).
 */
export function normaliseProfile(polyline: readonly (readonly [number, number])[]): ProfileVertex[] | null {
  const out: ProfileVertex[] = [];
  for (const vertex of polyline) {
    if (!Array.isArray(vertex) || vertex.length !== 2) return null;
    const [x, y] = vertex;
    if (typeof x !== "number" || typeof y !== "number" || !Number.isFinite(x) || !Number.isFinite(y)) return null;
    const last = out.at(-1);
    if (last !== undefined && Math.hypot(x - last[0], y - last[1]) < PROFILE_MIN_SPACING) continue;
    out.push(Object.freeze([x, y]) as ProfileVertex);
  }
  return out.length < PROFILE_MIN_VERTICES || out.length > PROFILE_MAX_VERTICES ? null : out;
}

/**
 * Make the polyline (absolute UTM metres, drawing order) with half-width `buffer` (m) the profile. Focus, line and region
 * stay. Refused (nothing is published) for fewer than 2 or more than 200 vertices (after merging the ones closer than
 * 0.5 m), a non-finite coordinate or `buffer <= 0`. A new buffer on the same polyline is a new profile (new version).
 */
export function setProfile(polyline: readonly (readonly [number, number])[], buffer: number): void {
  if (typeof buffer !== "number" || !Number.isFinite(buffer) || !(buffer > 0)) return;
  const vertices = normaliseProfile(polyline);
  if (vertices === null) return;
  const profile: Profile = Object.freeze({ polyline: Object.freeze(vertices), buffer, version: ++profileVersion });
  publish(make(current.line, current.focus, current.region, profile));
}

/** Drop the profile only (the section falls back to the focus's line); focus, line and region stay. */
export function clearProfile(): void {
  if (current.profile === undefined) return;
  publish(make(current.line, current.focus, current.region, undefined));
}

/** Length of a polyline in metres (the sum of its segments). */
export function polylineLength(polyline: readonly (readonly [number, number])[]): number {
  let total = 0;
  for (let i = 1; i < polyline.length; i++) {
    const a = polyline[i - 1] as readonly [number, number];
    const b = polyline[i] as readonly [number, number];
    total += Math.hypot(b[0] - a[0], b[1] - a[1]);
  }
  return total;
}

/** Drop everything: focus, line, region and profile (a file change, Escape in a view). */
export function clear(): void {
  publish(EMPTY);
}

/** Returns the unsubscribe function. */
export function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useSelection(): Selection {
  return useSyncExternalStore(subscribe, getSelection, getSelection);
}

/** Test support: number of live subscribers. */
export function subscriberCount(): number {
  return listeners.size;
}
