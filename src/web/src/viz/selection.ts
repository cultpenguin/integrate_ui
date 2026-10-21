// The one selection (AGENT.md rule 6, R71): no view keeps a private copy. A tiny external store read
// with `useSyncExternalStore`; every view reads it and writes through `setFocus` / `setLine` / `clear`.
// `focus` is the sounding's index into the POST FILE (not into a decimated map); `line` is its LINE id.
// `region` (R74) is a mask over the points of the MAP of one file: one byte per map point, point i being file
// sounding `i * stride`. It survives a change of layer, statistic or model (same file, same point order) and is
// dropped with everything else by `clear()` when the file changes; a mask whose length differs from the current
// point count is not valid for that map and views ignore it.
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

export interface Selection {
  readonly line: number | null;
  readonly focus: number | null;
  /** Absent (undefined) when there is no region, so `{line, focus}` snapshots stay comparable. */
  readonly region?: Region;
}

const EMPTY: Selection = Object.freeze({ line: null, focus: null });

let current: Selection = EMPTY;
const listeners = new Set<() => void>();

function publish(next: Selection): void {
  if (next.line === current.line && next.focus === current.focus && next.region === current.region) return;
  current = next;
  for (const listener of [...listeners]) listener();
}

const asId = (v: number | null): number | null => (v !== null && Number.isFinite(v) ? v : null);

export function getSelection(): Selection {
  return current;
}

/** Focus the sounding `index` (file index) on `line` (`null` when the file has no LINE). */
export function setFocus(index: number, line: number | null): void {
  const focus = asId(index);
  if (focus === null) return;
  publish(keepRegion(asId(line), focus));
}

const keepRegion = (line: number | null, focus: number | null): Selection =>
  Object.freeze(current.region === undefined ? { line, focus } : { line, focus, region: current.region });

/** Choose a line without (the region stays) a focus sounding (the focus is dropped if it is not known to be on that line). */
export function setLine(line: number | null): void {
  publish(keepRegion(asId(line), null));
}

let regionVersion = 0;

/** Make `mask` (one byte per map point; `count` ones) the region. The array is kept, not copied: do not change it afterwards. */
export function setRegion(mask: Uint8Array, count: number, source: RegionSource): void {
  if (!Number.isInteger(count) || count < 0 || count > mask.length) return;
  const region: Region = Object.freeze({ mask, count, source, version: ++regionVersion });
  publish(Object.freeze({ line: current.line, focus: current.focus, region }));
}

/** Drop the region only; focus and line stay. */
export function clearRegion(): void {
  if (current.region === undefined) return;
  publish(Object.freeze({ line: current.line, focus: current.focus }));
}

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
