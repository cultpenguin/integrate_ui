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
import { noDataRgb, type VizTokens } from "./tokens";

export const LUT_SIZE = 256;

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

const LUT_ENTRY = /^#[0-9a-fA-F]{6}$/;

/** 256 `#rrggbb` strings -> RGBA bytes (alpha 255). Throws on anything else. */
export function lutToRgba(lut: readonly string[]): Uint8Array {
  if (lut.length !== LUT_SIZE) throw new Error("lut must have 256 entries");
  const out = new Uint8Array(LUT_SIZE * 4);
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
  /** 256 x RGBA from `lutToRgba`. */
  rgba: Uint8Array;
}

/** RGBA of one value; NaN -> the no-data colour. */
export function colourOf(v: number, scale: ColourScale, noData: readonly [number, number, number]): [number, number, number, number] {
  const i = colourIndex(v, scale.clim[0], scale.clim[1], scale.log);
  if (i < 0) return [noData[0], noData[1], noData[2], 255];
  return [scale.rgba[4 * i] ?? 0, scale.rgba[4 * i + 1] ?? 0, scale.rgba[4 * i + 2] ?? 0, 255];
}

/**
 * Per-point RGBA bytes (`out` has 4 * values.length bytes). Points whose `lineIds` entry is not
 * `dimExcept` get alpha `dimAlpha` (pass `dimExcept = null` for no dimming).
 */
export function colourPoints(
  values: Float32Array,
  lineIds: Float32Array,
  scale: ColourScale,
  tokens: VizTokens,
  dimExcept: number | null,
  out: Uint8Array,
  dimAlpha = 130,
): void {
  const noData = noDataRgb(tokens);
  const [lo, hi] = scale.clim;
  const { log, rgba } = scale;
  for (let p = 0; p < values.length; p++) {
    const i = colourIndex(values[p] as number, lo, hi, log);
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
    out[o + 3] = dimExcept === null || lineIds[p] === dimExcept ? 255 : dimAlpha;
  }
}
