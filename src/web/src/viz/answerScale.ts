// The answer map of the Ask tab (docs/design/ask.md §4.3), the Tier-2 view of the library's `query_plot` (probability)
// and `query_percentile_plot` (one percentile column). The colours are the server's (`X-Array-Meta`: `hot_r` 0..1, or
// `viridis` with the job's shared limits); nothing here computes a value. What this file adds:
//   * the shared limits of a percentile job win over a response's own, so switching P5 / P50 / P95 never rescales;
//   * a map that has the same soundings as the one shown before reuses its x, y and line arrays, so `MapView` only
//     recolours (no refit, no position upload, the region mask and the focus stay);
//   * the texts of the colour bar title, the colour caption and the map's accessible name.
import type { ColourMeta, MapArray } from "./arrays";
import { formatTick } from "./ticks";

/** The colour map of `query_plot` (its `cmap` default; the library's `temperature` map). */
export const PROBABILITY_CMAP = "hot_r";
/** The colour map of `query_percentile_plot` (its `cmap` default). */
export const PERCENTILE_CMAP = "viridis";

export type AnswerKind = "probability" | "percentile";

/**
 * Which library figure a job map stands for, from its `colour_source` (`query_plot: ...` or `query_percentile_plot:
 * ...`); null for any other map (an Explore map, an older server).
 */
export function answerKindOf(meta: Pick<ColourMeta, "colourSource">): AnswerKind | null {
  if (meta.colourSource.startsWith("query_percentile_plot")) return "percentile";
  if (meta.colourSource.startsWith("query_plot")) return "probability";
  return null;
}

function sameFloats(a: Float32Array, b: Float32Array): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  // bit patterns, so NaN (no LINE, no position) compares equal to NaN
  const ua = new Uint32Array(a.buffer, a.byteOffset, a.length);
  const ub = new Uint32Array(b.buffer, b.byteOffset, b.length);
  for (let i = 0; i < ua.length; i++) if (ua[i] !== ub[i]) return false;
  return true;
}

/** Whether two maps have the same soundings in the same order (n, stride, file size, x, y and line). */
export function sameSoundings(a: MapArray, b: MapArray): boolean {
  return (
    a.n === b.n &&
    a.meta.stride === b.meta.stride &&
    a.meta.nTotal === b.meta.nTotal &&
    sameFloats(a.x, b.x) &&
    sameFloats(a.y, b.y) &&
    sameFloats(a.line, b.line)
  );
}

/**
 * `next`, with the x, y and line arrays of `prev` when both have the same soundings (`sameSoundings`): `MapView` then
 * keeps its view and only recolours. Otherwise `next` itself.
 */
export function shareSoundings(prev: MapArray | null, next: MapArray): MapArray {
  if (prev === null || prev === next || !sameSoundings(prev, next)) return next;
  if (prev.x === next.x && prev.y === next.y && prev.line === next.line) return next;
  return { ...next, x: prev.x, y: prev.y, line: prev.line };
}

/**
 * `map` coloured with `clim` (a percentile job's `percentile_result.clim`, the same for every column): the limits the
 * server computed over the full result. A missing or malformed `clim` (not finite, low above high) leaves the map's own.
 */
export function withSharedClim(map: MapArray, clim: readonly number[] | null | undefined): MapArray {
  if (clim === null || clim === undefined || clim.length !== 2) return map;
  const lo = clim[0] as number;
  const hi = clim[1] as number;
  if (!Number.isFinite(lo) || !Number.isFinite(hi) || lo > hi || (map.meta.log && !(lo > 0))) return map;
  if (map.meta.clim[0] === lo && map.meta.clim[1] === hi) return map;
  return { ...map, meta: { ...map.meta, clim: [lo, hi] } };
}

/** `P50`, `P2.5`: a percentile as the library's titles write it. */
export function percentileName(p: number): string {
  return `P${String(p)}`;
}

/** `P5, P50 and P95`. */
function listPercentiles(percentiles: readonly number[]): string {
  const names = percentiles.map(percentileName);
  return names.length <= 1 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1] as string}`;
}

/** What a `percentile` job measured (the fields of its `percentile_result`). */
export interface PercentileQuantity {
  /** `thickness` (metres of the matching layers) or `value` (the model's own value). */
  readonly quantity: "thickness" | "value";
  /** The metric's label (`percentile_result.label`), the name of a `value` metric. */
  readonly label: string;
  /** `m` for a thickness; the PRIOR's unit of a value; null when not known. */
  readonly unit?: string | null;
}

/**
 * The colour bar title of one percentile (ask.md §4.3): `P50 thickness (m)`, or `P50 of {label} ({unit})` for a value
 * (`P50 of {label}` without a unit).
 */
export function percentileColourbarTitle(percentile: number, q: PercentileQuantity): string {
  const unit = q.unit === null || q.unit === undefined || q.unit === "" ? null : q.unit;
  if (q.quantity === "thickness") return `${percentileName(percentile)} thickness (${unit ?? "m"})`;
  return `${percentileName(percentile)} of ${q.label}${unit === null ? "" : ` (${unit})`}`;
}

/** The colour bar title of a probability map: `Probability` (the library's `colorbar_label`). */
export const PROBABILITY_COLOURBAR_TITLE = "Probability";

export interface CaptionOptions {
  /** A percentile map: the job's percentiles (`P5, P50 and P95` share the scale) and the unit. */
  readonly percentiles?: readonly number[];
  readonly unit?: string | null;
  /** Leave out ` as integrate.query_plot` (the accessible name of the map is shorter). */
  readonly short?: boolean;
}

/**
 * The colour caption under the colour bar (ask.md §4.3), from what the server sent (`cmap`, `clim`) and its
 * `colour_source`: `Colours: hot_r, 0 to 1, as integrate.query_plot.` or `Colours: viridis, 0 to 23.5 m, shared by P5,
 * P50 and P95, as integrate.query_percentile_plot.` Null for a map that is neither.
 */
export function answerColourCaption(meta: Pick<ColourMeta, "cmap" | "clim" | "colourSource">, options: CaptionOptions = {}): string | null {
  const kind = answerKindOf(meta);
  if (kind === null) return null;
  const unit = options.unit === null || options.unit === undefined || options.unit === "" ? "" : ` ${options.unit}`;
  const range = `${formatTick(meta.clim[0])} to ${formatTick(meta.clim[1])}${kind === "percentile" ? unit : ""}`;
  const pcts = options.percentiles ?? [];
  const shared = kind === "percentile" && pcts.length > 1 ? `, shared by ${listPercentiles(pcts)}` : "";
  const source = options.short === true ? "" : `, as integrate.${kind === "percentile" ? "query_percentile_plot" : "query_plot"}`;
  return `Colours: ${meta.cmap}, ${range}${shared}${source}.`;
}

/**
 * The accessible name of the answer map (ask.md §4.3): `Map of the probability per sounding. {headline}. Colours: hot_r,
 * 0 to 1.`; a percentile map names its colour bar title (`Map of P50 thickness (m) per sounding. ...`).
 */
export function answerMapAriaLabel(meta: Pick<ColourMeta, "cmap" | "clim" | "colourSource">, title: string, headline?: string | null, options: CaptionOptions = {}): string {
  const kind = answerKindOf(meta);
  const what = kind === "probability" ? "the probability" : title;
  const caption = answerColourCaption(meta, { ...options, short: true });
  const head = headline === null || headline === undefined || headline.trim() === "" ? "" : ` ${headline.trim().replace(/\.$/, "")}.`;
  return `Map of ${what} per sounding.${head}${caption === null ? "" : ` ${caption}`}`;
}
