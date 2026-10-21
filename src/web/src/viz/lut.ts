// Value -> colour exactly as the backend's `X-Array-Meta` defines it (R72):
//
//   t     = (v - lo) / (hi - lo)                       linear
//   t     = (ln v - ln lo) / (ln hi - ln lo)           when `log` (lo > 0 is guaranteed by the backend)
//   t     = clamp(t, 0, 1)
//   index = min(255, floor(t * 256))                   matplotlib's own LUT indexing
//   colour = lut[index];  NaN = missing value = "no data" colour.
//
// Edge cases the backend does not spell out: with `log`, a non-positive v is below the range and
// counts as t = 0; lo == hi gives index 0. `fixtures/colorGolden.json` holds (value, expected colour)
// pairs produced independently in Python; `colorGolden.test.ts` checks this file against them.
//
// CATEGORICAL arrays (`kind: "categorical"`, discrete models) use the colormap of the classes as a
// ListedColormap with n = lut.length entries (1..256) and NO interpolation or blending:
//
//   index = clamp(floor((v - clim[0]) / (clim[1] - clim[0]) * n), 0, n - 1);   colour = lut[index]
//
// For ids 1..n and clim [0.5, n + 0.5] that is lut[v - 1]; for non-contiguous ids it is NOT, so a class's
// colour is `classes[].colour` or this formula, never `lut[id - 1]`. NaN = no data.
import type { ClassInfo } from "./arrays";
import { noDataRgb, type VizTokens } from "./tokens";

export const LUT_SIZE = 256;
/** Alpha of the points that are not highlighted (other lines, or outside the region). */
export const DIM_ALPHA = 130;
/** Points outside a region: fainter than the other lines of the line highlight, so the selection stands out on a busy map. */
export const REGION_DIM_ALPHA = 36;

/** Index 0..255, or -1 for NaN (no data). */
export function colourIndex(v: number, lo: number, hi: number, log: boolean): number {
  if (Number.isNaN(v)) return -1;
  if (!(hi > lo)) return 0;
  let t: number;
  if (log) t = v > 0 ? (Math.log(v) - Math.log(lo)) / (Math.log(hi) - Math.log(lo)) : 0;
  else t = (v - lo) / (hi - lo);
  if (!(t > 0)) return 0; // also catches NaN from an infinite v
  if (t >= 1) return LUT_SIZE - 1;
  return Math.min(LUT_SIZE - 1, Math.floor(t * LUT_SIZE));
}

/** Index 0..n-1 of a categorical value (n = lut length), or -1 for NaN. */
export function categoricalIndex(v: number, lo: number, hi: number, n: number): number {
  if (Number.isNaN(v)) return -1;
  if (!(hi > lo) || !(n >= 1)) return 0;
  const i = Math.floor(((v - lo) / (hi - lo)) * n);
  return i > 0 ? Math.min(n - 1, i) : 0; // also catches NaN from an infinite v
}

const LUT_ENTRY = /^#[0-9a-fA-F]{6}$/;

/** 256 `#rrggbb` strings (a categorical lut: 1..256) -> RGBA bytes (alpha 255). Throws on anything else. */
export function lutToRgba(lut: readonly string[], categorical = false): Uint8Array {
  if (categorical ? lut.length < 1 || lut.length > LUT_SIZE : lut.length !== LUT_SIZE) throw new Error("lut must have 256 entries");
  const out = new Uint8Array(lut.length * 4);
  lut.forEach((c, i) => {
    if (!LUT_ENTRY.test(c)) throw new Error("lut entry is not #rrggbb");
    out[4 * i] = Number.parseInt(c.slice(1, 3), 16);
    out[4 * i + 1] = Number.parseInt(c.slice(3, 5), 16);
    out[4 * i + 2] = Number.parseInt(c.slice(5, 7), 16);
    out[4 * i + 3] = 255;
  });
  return out;
}

export function hexOf(rgba: Uint8Array, index: number): string {
  const h = (b: number | undefined): string => (b ?? 0).toString(16).padStart(2, "0");
  return `#${h(rgba[4 * index])}${h(rgba[4 * index + 1])}${h(rgba[4 * index + 2])}`;
}

export interface ColourScale {
  clim: readonly [number, number];
  log: boolean;
  /** n x RGBA from `lutToRgba` (n = 256, or the number of classes when categorical). */
  rgba: Uint8Array;
  /** `kind: "categorical"`: ListedColormap lookup (see the top of this file), `log` is ignored. */
  categorical?: boolean;
}

/** Palette index of a value under `scale` (-1 for NaN). */
export function scaleIndex(v: number, scale: ColourScale): number {
  return scale.categorical === true
    ? categoricalIndex(v, scale.clim[0], scale.clim[1], scale.rgba.length / 4)
    : colourIndex(v, scale.clim[0], scale.clim[1], scale.log);
}

/** RGBA of one value; NaN -> the no-data colour. */
export function colourOf(v: number, scale: ColourScale, noData: readonly [number, number, number]): [number, number, number, number] {
  const i = scaleIndex(v, scale);
  if (i < 0) return [noData[0], noData[1], noData[2], 255];
  return [scale.rgba[4 * i] ?? 0, scale.rgba[4 * i + 1] ?? 0, scale.rgba[4 * i + 2] ?? 0, 255];
}

/**
 * Per-point RGBA bytes (`out` has 4 * values.length bytes). Points whose `lineIds` entry is not
 * `dimExcept` get alpha `dimAlpha` (pass `dimExcept = null` for no dimming). With a `region` mask (same length) only the
 * selected points stay bright and `dimExcept` is ignored.
 */
export function colourPoints(
  values: Float32Array,
  lineIds: Float32Array,
  scale: ColourScale,
  tokens: VizTokens,
  dimExcept: number | null,
  out: Uint8Array,
  dimAlpha = DIM_ALPHA,
  region: Uint8Array | null = null,
): void {
  const noData = noDataRgb(tokens);
  const { rgba } = scale;
  for (let p = 0; p < values.length; p++) {
    const i = scaleIndex(values[p] as number, scale);
    const o = 4 * p;
    if (i < 0) {
      out[o] = noData[0];
      out[o + 1] = noData[1];
      out[o + 2] = noData[2];
    } else {
      out[o] = rgba[4 * i] as number;
      out[o + 1] = rgba[4 * i + 1] as number;
      out[o + 2] = rgba[4 * i + 2] as number;
    }
    // a region wins over the line highlight: its points are bright, every other point is dimmed
    out[o + 3] = region !== null ? (region[p] === 1 ? 255 : dimAlpha) : dimExcept === null || lineIds[p] === dimExcept ? 255 : dimAlpha;
  }
}


/** The class with this id, or undefined (also for NaN and non-integers). */
export function classOf(classes: readonly ClassInfo[] | null, v: number): ClassInfo | undefined {
  return Number.isInteger(v) ? classes?.find((c) => c.id === v) : undefined;
}

/** Text for a value of a map or section: `class 3 (Till)` for a categorical array, else the number. */
export function describeValue(meta: { kind: "continuous" | "categorical"; classes: readonly ClassInfo[] | null }, v: number, format: (v: number) => string): string {
  if (meta.kind !== "categorical") return format(v);
  const c = classOf(meta.classes, v);
  return c === undefined ? `class ${format(v)}` : `class ${c.id} (${c.name})`;
}
