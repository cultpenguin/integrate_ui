// The one selection (AGENT.md rule 6, R71): no view keeps a private copy. A tiny external store read
// with `useSyncExternalStore`; every view reads it and writes through `setFocus` / `setLine` / `clear`.
// `focus` is the sounding's index into the POST FILE (not into a decimated map); `line` is its LINE id.
// `region` and `soundings` (lasso) come later and belong here too.
import { useSyncExternalStore } from "react";

export interface Selection {
  readonly line: number | null;
  readonly focus: number | null;
}

const EMPTY: Selection = Object.freeze({ line: null, focus: null });

let current: Selection = EMPTY;
const listeners = new Set<() => void>();

function publish(next: Selection): void {
  if (next.line === current.line && next.focus === current.focus) return;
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
  publish(Object.freeze({ line: asId(line), focus }));
}

/** Choose a line without a focus sounding (the focus is dropped if it is not known to be on that line). */
export function setLine(line: number | null): void {
  publish(Object.freeze({ line: asId(line), focus: null }));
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
