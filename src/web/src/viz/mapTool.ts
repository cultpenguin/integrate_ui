// The active tool of one map, settable from outside the map (docs/design/explore-region.md §2: the Region panel's
// "Draw with Lasso (L)" and "Draw a box (B)" switch the Explore map's tool and move keyboard focus to it). A page
// creates one control per map with `useMapToolControl` and passes it to that `MapView` (`toolControl`) and to whatever
// sets the tool; the map then reads its tool from the control and keeps no private copy of what its toolbar shows.
// It is view state of one map, not selection: the one selection model (`selection.ts`) is unchanged.
import { useState, useSyncExternalStore } from "react";
import type { MapTool } from "./MapView";

export interface MapToolState {
  readonly tool: MapTool;
  /** Bumps on every `setTool(..., { focus: true })`: the map moves keyboard focus to itself. */
  readonly focusRequest: number;
}

export interface MapToolControl {
  get(): MapToolState;
  /** Switch the map's tool; `focus` also moves keyboard focus to the map. */
  setTool(tool: MapTool, options?: { focus?: boolean }): void;
  subscribe(listener: () => void): () => void;
}

export function createMapToolControl(initial: MapTool = "pan"): MapToolControl {
  let state: MapToolState = Object.freeze({ tool: initial, focusRequest: 0 });
  const listeners = new Set<() => void>();
  return {
    get: () => state,
    setTool(tool, options) {
      const focus = options?.focus === true;
      if (tool === state.tool && !focus) return;
      state = Object.freeze({ tool, focusRequest: state.focusRequest + (focus ? 1 : 0) });
      for (const l of [...listeners]) l();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

/** One control for the lifetime of the calling component (a page that renders a map and its tool buttons). */
export function useMapToolControl(initial: MapTool = "pan"): MapToolControl {
  const [control] = useState(() => createMapToolControl(initial));
  return control;
}

const NONE: MapToolControl = createMapToolControl();

/** The state of `control` (re-renders on change); without a control a constant "pan" that never changes. */
export function useMapToolState(control: MapToolControl | null | undefined): MapToolState {
  const c = control ?? NONE;
  return useSyncExternalStore(c.subscribe, c.get, c.get);
}
