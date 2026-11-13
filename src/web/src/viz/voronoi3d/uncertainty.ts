// Transparency from uncertainty (design view-3d.md §3.1, §5, §7): a display option of the app, NOT a library figure
// (`plot_voronoi_3d` has no such kwarg). No statistic is computed here: u is the library's stored per-cell
// uncertainty (`/M{im}/Entropy`, `LogStd` or `Std`, the 7th block of the `voronoi3d` job), rescaled:
//
//   Entropy:        u = clamp(H, 0, 1)                                     (already normalised by the library)
//   LogStd / Std:   u = clamp((σ - σ_low) / (σ_high - σ_low), 0, 1)        σ_high == σ_low: 0 for σ <= σ_low, else 1
//   NaN (no value): u = 0                                                  (stays opaque: owner decision 2026-11-13,
//                                                                          overriding the doc's earlier u = 1)
//   opacity = 1 - strength * u                                             (cells inside the opaque range only)
//
// The renderer draws u quantised into K levels, j = round(u (K - 1)), drawn opacity alpha_j = 1 - s j / (K - 1)
// (|alpha_j - (1 - s u)| <= s / (2 (K - 1))). Each level is one surface group of `buildVolume` (geometry.ts), so a
// strength change between non-zero values only changes actor opacities. Pure TS, no vtk.
import type { ThresholdSliderScale } from "./colour";
import type { SliceAxis } from "./slices";
import type { Voronoi3dData, Voronoi3dMeta, Voronoi3dUncertaintyStat, Voronoi3dViewState } from "./types";

export type Voronoi3dUncertaintyOpacity = NonNullable<Voronoi3dViewState["uncertainty_opacity"]>;

/** Levels of the quantised u (design §3.1 suggests 16, not below 8; the budgets of §8 hold at 16, see geometry.test.ts). */
export const UNCERTAINTY_LEVELS = 16;
/** Default strength (design §3.1 row 4). */
export const DEFAULT_UNCERTAINTY_STRENGTH = 0.8;
/** Steps of the σ range sliders (design §3.1: 200 steps). */
export const UNCERTAINTY_STEPS = 200;

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
const clamp01 = (v: number): number => clamp(v, 0, 1);

/**
 * u in 0..1 of a stored uncertainty value (the §3.1 rule). NaN (the cell has no uncertainty) gives 0: the cell stays
 * opaque (owner decision 2026-11-13, overriding the earlier "NaN is u = 1" of the design text); +-Infinity clamps like
 * any other value. `Entropy` is clamped to 0..1 and ignores `range`; `LogStd` / `Std` are rescaled linearly between `range[0]` and
 * `range[1]` (σ units, in either order) and clamped; equal bounds give a step: 0 for σ <= σ_low, else 1. A `null`
 * range with `LogStd` / `Std` cannot occur in a valid state (§7: null iff Entropy); it falls back to the Entropy clamp.
 */
export function uncertaintyU(u: number, stat: Voronoi3dUncertaintyStat, range: readonly [number, number] | null): number {
  if (Number.isNaN(u)) return 0;
  if (stat === "Entropy" || range === null) return clamp01(u);
  const lo = Math.min(range[0], range[1]);
  const hi = Math.max(range[0], range[1]);
  if (!(hi > lo)) return u <= lo ? 0 : 1;
  return clamp01((u - lo) / (hi - lo));
}

/** Opacity of the rule: `1 - strength * u01` (both clamped to 0..1). */
export function uncertaintyOpacity(u01: number, strength: number): number {
  return 1 - clamp01(strength) * clamp01(u01);
}

/** Quantised level j = round(u (K - 1)) of u in 0..1. */
export function uncertaintyLevel(u01: number, levels: number = UNCERTAINTY_LEVELS): number {
  return Math.round(clamp01(u01) * (levels - 1));
}

/** Drawn opacity of level j: `1 - strength * j / (K - 1)`. */
export function uncertaintyLevelOpacity(level: number, strength: number, levels: number = UNCERTAINTY_LEVELS): number {
  return 1 - clamp01(strength) * (clamp(level, 0, levels - 1) / (levels - 1));
}

type UncertaintyMeta = Pick<Voronoi3dMeta, "uncertainty_stat" | "uncertainty_range" | "uncertainty_percentiles">;

/** The build has a usable uncertainty block (design §5): a statistic and a non-null `uncertainty_range`. */
function usable(meta: UncertaintyMeta): meta is UncertaintyMeta & { uncertainty_stat: Voronoi3dUncertaintyStat; uncertainty_range: number[] } {
  return meta.uncertainty_stat !== undefined && meta.uncertainty_stat !== null && Array.isArray(meta.uncertainty_range) && meta.uncertainty_range.length === 2;
}

/** The default σ range (design §3.1 rows 3a, 3b, `Default range`): p5 / p95 clamped to `uncertainty_range`; null for Entropy or without a usable block. */
export function defaultUncertaintyRange(meta: UncertaintyMeta): [number, number] | null {
  if (!usable(meta) || meta.uncertainty_stat === "Entropy") return null;
  const lo = meta.uncertainty_range[0] as number;
  const hi = meta.uncertainty_range[1] as number;
  const p = meta.uncertainty_percentiles;
  if (!Array.isArray(p) || p.length !== 2) return [lo, hi];
  const a = clamp(p[0] as number, lo, hi);
  const b = clamp(p[1] as number, lo, hi);
  return [Math.min(a, b), Math.max(a, b)];
}

/**
 * `uncertainty_opacity` of a first build (design §5): undefined without a usable block (`uncertainty_stat` absent or
 * `uncertainty_range` null); else off, the build's statistic, the default range (null for Entropy), strength 0.8.
 */
export function defaultUncertaintyOpacity(meta: UncertaintyMeta): Voronoi3dViewState["uncertainty_opacity"] | undefined {
  if (!usable(meta)) return undefined;
  return { on: false, stat: meta.uncertainty_stat, range: defaultUncertaintyRange(meta), strength: DEFAULT_UNCERTAINTY_STRENGTH };
}

/**
 * `uncertainty_opacity` after a rebuild (design §5): undefined when the new build has no usable block. Else `on` and
 * `strength` (clamped to 0..1) come from `prev` when it had the field; `range` is the previous range clamped to the new
 * `uncertainty_range` when the model (`sameModel`: same `im`) and the statistic are unchanged, else the new default.
 */
export function rebaseUncertaintyOpacity(prev: Voronoi3dViewState["uncertainty_opacity"] | undefined, meta: UncertaintyMeta, sameModel: boolean): Voronoi3dViewState["uncertainty_opacity"] | undefined {
  const fresh = defaultUncertaintyOpacity(meta);
  if (fresh === undefined || prev === undefined) return fresh;
  let range = fresh.range;
  if (fresh.range !== null && sameModel && prev.stat === fresh.stat && prev.range !== null) {
    const ext = meta.uncertainty_range as number[];
    const lo = ext[0] as number;
    const hi = ext[1] as number;
    const a = clamp(Math.min(prev.range[0], prev.range[1]), lo, hi);
    const b = clamp(Math.max(prev.range[0], prev.range[1]), lo, hi);
    range = [a, b];
  }
  return { on: prev.on, stat: fresh.stat, range, strength: clamp01(prev.strength) };
}

/**
 * Mapping of the σ range sliders (design §3.1 "Slider scale"), over `uncertainty_range`, 200 steps: `Std` is
 * log-spaced when `min > 0` and `max / min >= 100`, every other case (LogStd always) linear. Both ends map exactly
 * to the extent; the slider shows and stores σ units. Without a usable continuous block (Entropy, or no range) the
 * scale is linear over [0, 1] (the controls are hidden then).
 */
export function uncertaintySliderScale(meta: UncertaintyMeta): ThresholdSliderScale {
  const ok = usable(meta) && meta.uncertainty_stat !== "Entropy";
  const min = ok ? (meta.uncertainty_range?.[0] as number) : 0;
  const max = ok ? (meta.uncertainty_range?.[1] as number) : 1;
  const log = ok && meta.uncertainty_stat === "Std" && min > 0 && max / min >= 100;
  const f = log ? Math.log10 : (v: number): number => v;
  const a = f(min);
  const span = f(max) - a;
  const steps = UNCERTAINTY_STEPS;
  const clampS = (s: number): number => Math.min(steps, Math.max(0, Math.round(s)));
  return {
    kind: log ? "log" : "linear",
    min,
    max,
    steps,
    toSlider: (v) => {
      if (!(span > 0)) return 0;
      if (log && !(v > 0)) return 0;
      return clampS(((f(v) - a) / span) * steps);
    },
    fromSlider: (s) => {
      const i = clampS(s);
      if (i === 0) return min;
      if (i === steps) return max;
      const t = a + (span * i) / steps;
      return log ? 10 ** t : t;
    },
  };
}

/**
 * The option as it applies to this build, or null when it does not fade anything: off, absent, no uncertainty block,
 * or a `stat` other than the build's (§7: then treated as off).
 */
export function activeUncertaintyOpacity(data: Pick<Voronoi3dData, "meta" | "uncertainty">, view: Pick<Voronoi3dViewState, "uncertainty_opacity">): Voronoi3dUncertaintyOpacity | null {
  const uo = view.uncertainty_opacity;
  if (uo === undefined || !uo.on) return null;
  if (data.uncertainty === undefined || data.uncertainty === null || data.meta.uncertainty_stat !== uo.stat) return null;
  return uo;
}

/**
 * Level j (0..K-1) of every cell (`c * n_layers + k`) by the §3.1 rule, or null when the geometry must be the
 * option-off geometry: option not active, or strength 0 (every level would have opacity 1, design §3.1 "Groups are
 * keyed by drawn opacity"). Cells without a value get level 0 (they have no cell; `buildVolume` ignores them).
 * One byte per cell (§8 memory budget).
 */
export function uncertaintyLevels(data: Pick<Voronoi3dData, "meta" | "uncertainty" | "values">, view: Pick<Voronoi3dViewState, "uncertainty_opacity">, levels: number = UNCERTAINTY_LEVELS): Uint8Array | null {
  const uo = activeUncertaintyOpacity(data, view);
  if (uo === null || !(uo.strength > 0)) return null;
  const unc = data.uncertainty as NonNullable<Voronoi3dData["uncertainty"]>;
  const { values } = data;
  const n = values.length;
  const out = new Uint8Array(n);
  const k1 = levels - 1;
  if (uo.stat === "Entropy" || uo.range === null) {
    for (let i = 0; i < n; i++) {
      const u = unc[i] as number;
      out[i] = u > 0 ? Math.round((u >= 1 ? 1 : u) * k1) : 0; // NaN and u <= 0: level 0 (opaque)
    }
    return out;
  }
  const lo = Math.min(uo.range[0], uo.range[1]);
  const hi = Math.max(uo.range[0], uo.range[1]);
  const span = hi - lo;
  for (let i = 0; i < n; i++) {
    const u = unc[i] as number;
    if (Number.isNaN(u)) out[i] = 0; // no uncertainty: opaque (owner decision)
    else if (!(span > 0)) out[i] = u <= lo ? 0 : k1;
    else {
      const t = (u - lo) / span;
      out[i] = Math.round((t <= 0 ? 0 : t >= 1 ? 1 : t) * k1);
    }
  }
  return out;
}

/**
 * `n_unc_missing` (design §3.1): the built cells with a finite value and a NaN uncertainty, inside and outside the
 * opaque range. They are never faded (u = 0, owner decision). 0 without an uncertainty block. Count it once per build.
 */
export function countMissingUncertainty(data: Pick<Voronoi3dData, "uncertainty" | "values">): number {
  const unc = data.uncertainty ?? null;
  if (unc === null) return 0;
  const { values } = data;
  let n = 0;
  for (let i = 0; i < values.length; i++) if (Number.isNaN(unc[i] as number) && Number.isFinite(values[i] as number)) n++;
  return n;
}

/**
 * The opacity a finite cell is drawn with in the volume (design §3.1): `opacity_out` outside the threshold, else the
 * level's opacity while the option is active, else 1. (Hover readout, column table.)
 */
export function cellDrawnOpacity(data: Pick<Voronoi3dData, "meta" | "uncertainty" | "values">, view: Pick<Voronoi3dViewState, "uncertainty_opacity" | "threshold" | "opacity_out">, cell: number, levels: number = UNCERTAINTY_LEVELS): number {
  const v = data.values[cell] as number;
  const lo = Math.min(view.threshold[0], view.threshold[1]);
  const hi = Math.max(view.threshold[0], view.threshold[1]);
  if (!(v >= lo && v <= hi)) return view.opacity_out;
  const uo = activeUncertaintyOpacity(data, view);
  if (uo === null) return 1;
  const u = uncertaintyU((data.uncertainty as NonNullable<Voronoi3dData["uncertainty"]>)[cell] as number, uo.stat, uo.range);
  return uncertaintyLevelOpacity(uncertaintyLevel(u, levels), uo.strength, levels);
}

/**
 * Whether a hovered cell is still drawn where it was picked (the hover readout is cleared when not): a slice cell
 * while its slice is on; a volume cell while the volume is shown and the cell's drawn opacity is above 0 (a level
 * hidden at strength 1, or the outside group at `opacity_out` 0, is not drawn).
 */
export function hoveredCellDrawn(data: Pick<Voronoi3dData, "meta" | "uncertainty" | "values">, view: Pick<Voronoi3dViewState, "uncertainty_opacity" | "threshold" | "opacity_out" | "show_volume" | "slices">, cell: number, source: "volume" | SliceAxis, levels: number = UNCERTAINTY_LEVELS): boolean {
  if (source !== "volume") return view.slices[source].on;
  return view.show_volume && cellDrawnOpacity(data, view, cell, levels) > 0;
}
