// Colours, threshold slider mapping and view-state defaults of the 3D view. The colour rule is exactly the one of
// `Voronoi3dMeta.lut` (and of the VTK lookup table pyvista builds from `cmap_rgb` and `clim` in `plot_voronoi_3d`):
//
//   t     = (v - clim0) / (clim1 - clim0)                                  linear
//   t     = (log10 v - log10 clim0) / (log10 clim1 - log10 clim0)          when meta.log
//   index = min(255, max(0, floor(t * 256)));   colour = lut[index]
//
// Edge cases: clim0 == clim1 gives index 0; with `log` a value <= 0 counts as below the range (index 0); a non-finite
// value has no cell (no colour, "").
import type { Voronoi3dData, Voronoi3dMeta, Voronoi3dViewState } from "./types";
import { defaultUncertaintyOpacity, rebaseUncertaintyOpacity } from "./uncertainty";

export const LUT_SIZE = 256;

/** LUT index 0..255 of a finite value; -1 when v is not finite (no cell). */
export function voronoi3dColourIndex(meta: Pick<Voronoi3dMeta, "clim" | "log">, v: number): number {
  if (!Number.isFinite(v)) return -1;
  const lo = meta.clim[0] as number;
  const hi = meta.clim[1] as number;
  if (!(hi > lo)) return 0;
  let t: number;
  if (meta.log) {
    if (!(v > 0)) return 0;
    const l0 = Math.log10(lo);
    t = (Math.log10(v) - l0) / (Math.log10(hi) - l0);
  } else t = (v - lo) / (hi - lo);
  if (!(t > 0)) return 0;
  return Math.min(LUT_SIZE - 1, Math.floor(t * LUT_SIZE));
}

/** `#rrggbb` of a value for readouts and legends ("" when v is not finite: there is no cell). */
export function voronoi3dColour(meta: Voronoi3dMeta, v: number): string {
  const i = voronoi3dColourIndex(meta, v);
  return i < 0 ? "" : (meta.lut[i] ?? "");
}

/** 256 x RGB bytes of `meta.lut` (checked by `parseVoronoi3dMeta`). */
export function lutRgb(meta: Pick<Voronoi3dMeta, "lut">): Uint8Array {
  const out = new Uint8Array(LUT_SIZE * 3);
  for (let i = 0; i < LUT_SIZE; i++) {
    const c = meta.lut[i];
    if (c === undefined) continue; // cannot happen: parseVoronoi3dMeta requires 256 entries
    out[3 * i] = Number.parseInt(c.slice(1, 3), 16);
    out[3 * i + 1] = Number.parseInt(c.slice(3, 5), 16);
    out[3 * i + 2] = Number.parseInt(c.slice(5, 7), 16);
  }
  return out;
}

/** Extent of the opaque-range sliders (design §3): `[min(clim0, vmin), max(clim1, vmax)]`, so nothing is hidden by default. */
export function thresholdExtent(meta: Pick<Voronoi3dMeta, "clim" | "value_range">): [number, number] {
  return [Math.min(meta.clim[0] as number, meta.value_range[0] as number), Math.max(meta.clim[1] as number, meta.value_range[1] as number)];
}

/**
 * Mapping between an `<input type=range min=0 max={steps} step=1>` position and a threshold value (value units).
 * `log`: 200 steps in log10; `linear`: 200 steps; `class` (a discrete model): one step per integer class id.
 * The two ends map exactly to the extent, so the full range always includes every value.
 */
export interface ThresholdSliderScale {
  readonly kind: "log" | "linear" | "class";
  readonly min: number;
  readonly max: number;
  readonly steps: number;
  /** Slider position 0..steps (an integer) of a value; values outside the extent clamp. */
  toSlider(v: number): number;
  /** Value of a slider position (clamped to 0..steps). */
  fromSlider(s: number): number;
}

export const THRESHOLD_STEPS = 200;

export function thresholdSliderScale(meta: Pick<Voronoi3dMeta, "clim" | "value_range" | "log" | "is_discrete" | "class_id">): ThresholdSliderScale {
  const [min, max] = thresholdExtent(meta);
  const clampS = (s: number, steps: number): number => Math.min(steps, Math.max(0, Math.round(s)));
  // the probability of one class (`class_id` present) is discrete data but a continuous 0..1 value
  if (meta.is_discrete && meta.class_id === undefined) {
    const lo = Math.floor(min);
    const hi = Math.ceil(max);
    const steps = Math.max(1, hi - lo);
    return {
      kind: "class",
      min: lo,
      max: lo + steps,
      steps,
      toSlider: (v) => clampS(v - lo, steps),
      fromSlider: (s) => lo + clampS(s, steps),
    };
  }
  const log = meta.log && min > 0;
  const f = log ? Math.log10 : (v: number): number => v;
  const a = f(min);
  const b = f(max);
  const span = b - a;
  return {
    kind: log ? "log" : "linear",
    min,
    max,
    steps: THRESHOLD_STEPS,
    toSlider: (v) => {
      if (!(span > 0)) return 0;
      if (log && !(v > 0)) return 0;
      return clampS(((f(v) - a) / span) * THRESHOLD_STEPS, THRESHOLD_STEPS);
    },
    fromSlider: (s) => {
      const i = clampS(s, THRESHOLD_STEPS);
      if (i === 0) return min;
      if (i === THRESHOLD_STEPS) return max;
      const u = a + (span * i) / THRESHOLD_STEPS;
      return log ? 10 ** u : u;
    },
  };
}

/** Range and step of a slice-position slider (design §3): the model bounds, step about range/200 in whole metres (0.1 m for z). */
export function sliceSliderSpec(meta: Pick<Voronoi3dMeta, "bounds">, axis: "x" | "y" | "z"): { min: number; max: number; step: number } {
  const i = axis === "x" ? 0 : axis === "y" ? 2 : 4;
  const min = meta.bounds[i] as number;
  const max = meta.bounds[i + 1] as number;
  const raw = (max - min) / 200;
  const step = axis === "z" ? Math.max(0.1, Math.round(raw * 10) / 10) : Math.max(1, Math.round(raw));
  return { min, max, step };
}

/**
 * Default view state of freshly built columns (design §3, §5, §7). Slices are off, at the centre of the bounds.
 * `uncertainty_opacity` is present exactly when the build has a usable uncertainty block (off, strength 0.8, §5).
 */
export function defaultVoronoi3dView(data: Voronoi3dData, file: string, grid: Voronoi3dViewState["grid"]): Voronoi3dViewState {
  const b = data.meta.bounds;
  const mid = (i: number): number => ((b[i] as number) + (b[i + 1] as number)) / 2;
  const uo = defaultUncertaintyOpacity(data.meta);
  return {
    kind: "integrate_ui.voronoi3d_view",
    version: 1,
    file,
    grid: { ...grid },
    threshold: thresholdExtent(data.meta),
    opacity_out: 0.05,
    z_scale: 10,
    show_volume: true,
    slices: { x: { on: false, pos: mid(0) }, y: { on: false, pos: mid(2) }, z: { on: false, pos: mid(4) } },
    ...(uo === undefined ? {} : { uncertainty_opacity: uo }),
  };
}

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

/**
 * The view state after a rebuild (design §5): with the same `im`, `key` and `class_id` the threshold is clamped to the new extent,
 * otherwise it resets to the full extent; slice positions are clamped; opacity, exaggeration, toggles and camera are kept.
 * `uncertainty_opacity` follows `rebaseUncertaintyOpacity` (§5: `on` and `strength` kept, the range clamped when `im`
 * and the statistic are unchanged, else the new default; absent without a usable block).
 */
export function rebaseVoronoi3dView(prev: Voronoi3dViewState, data: Voronoi3dData, file: string, grid: Voronoi3dViewState["grid"]): Voronoi3dViewState {
  const fresh = defaultVoronoi3dView(data, file, grid);
  const same = prev.grid.im === grid.im && prev.grid.key === grid.key && (prev.grid.class_id ?? null) === (grid.class_id ?? null);
  const [lo, hi] = fresh.threshold;
  const b = data.meta.bounds;
  const slice = (s: { on: boolean; pos: number }, i: number): { on: boolean; pos: number } => ({ on: s.on, pos: clamp(s.pos, b[i] as number, b[i + 1] as number) });
  const out: Voronoi3dViewState = {
    ...fresh,
    threshold: same ? [clamp(prev.threshold[0], lo, hi), clamp(prev.threshold[1], lo, hi)] : fresh.threshold,
    opacity_out: prev.opacity_out,
    z_scale: prev.z_scale,
    show_volume: prev.show_volume,
    slices: { x: slice(prev.slices.x, 0), y: slice(prev.slices.y, 2), z: slice(prev.slices.z, 4) },
  };
  if (prev.camera_position !== undefined) out.camera_position = prev.camera_position;
  const uo = rebaseUncertaintyOpacity(prev.uncertainty_opacity, data.meta, prev.grid.im === grid.im);
  if (uo === undefined) delete out.uncertainty_opacity;
  else out.uncertainty_opacity = uo;
  return out;
}
