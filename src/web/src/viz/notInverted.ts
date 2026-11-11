// "Not inverted in this run" (docs/design/inversion-rejection.md §8, ADR-0015): the soundings of a subset run's POST
// that have no posterior. The backend decides (the run's recorded subset, else a non-finite `/T`) and sends the indices
// once per POST as half-open runs of file indices with the file facts (`ExploreSummary`, `DataSummary`); this module
// only turns them into lookups and masks, and holds the constant texts. The browser never reads `/i_use` to decide.
// The mask is file data, not selection (AGENT.md rule 6): it never touches the selection store.

/** Counts as the other views write them (`formatCount` of the data browser; kept here to avoid an import cycle). */
const COUNT = new Intl.NumberFormat("en-US");
const formatCount = (n: number): string => COUNT.format(n);

export type InvertedSource = "provenance" | "T";

/** The summary fields the backend sends for a POST (both `ExploreSummary` and `DataSummary` carry them). */
export interface NotInvertedFields {
  readonly n_soundings: number;
  readonly n_not_inverted?: number;
  readonly not_inverted?: readonly (readonly number[])[];
  readonly not_inverted_truncated?: boolean;
  readonly inverted_source?: InvertedSource | null;
}

/** The not-inverted soundings of one POST, checked. Build with `notInvertedOf`. */
export interface NotInverted {
  /** Not-inverted soundings of the whole file (`n_not_inverted`, the backend's count). */
  readonly count: number;
  /** Soundings of the file (`Ndp`). */
  readonly nTotal: number;
  /** Starts and stops of the half-open runs `[start, stop)`, ascending, disjoint, within `[0, nTotal]`. */
  readonly starts: Int32Array;
  readonly stops: Int32Array;
  /** More runs than the backend sends (10,000): only the first runs are listed. */
  readonly truncated: boolean;
  /**
   * The runs describe soundings `[0, knownUntil)`: `nTotal`, or with `truncated` the stop of the last listed run (a
   * later sounding may or may not have been inverted: unknown here).
   */
  readonly knownUntil: number;
  /** `provenance`: the subset integrate-ui recorded; `T`: the fallback (a non-finite `/T`, not a guarantee). */
  readonly source: InvertedSource;
  /** The POST file's name as the texts show it. */
  readonly postName: string;
}

/**
 * The not-inverted soundings of a POST from its summary, or null when there is nothing to show (no such soundings, no
 * source) or the runs do not hold together (out of range, unsorted, overlapping, or a count that disagrees with
 * them): then nothing is drawn as not inverted (their values are NaN and show as missing values).
 */
export function notInvertedOf(summary: NotInvertedFields, postName: string): NotInverted | null {
  const n = summary.n_soundings;
  const count = summary.n_not_inverted ?? 0;
  const source = summary.inverted_source ?? null;
  const runs = summary.not_inverted ?? [];
  const truncated = summary.not_inverted_truncated === true;
  if (source === null || !Number.isSafeInteger(n) || n < 1 || !Number.isSafeInteger(count) || count < 1 || count > n) return null;
  const starts = new Int32Array(runs.length);
  const stops = new Int32Array(runs.length);
  let previous = 0;
  let listed = 0;
  for (let r = 0; r < runs.length; r++) {
    const run = runs[r] as readonly number[];
    const a = run[0];
    const b = run[1];
    if (run.length !== 2 || !Number.isSafeInteger(a) || !Number.isSafeInteger(b)) return null;
    if ((a as number) < previous || (a as number) >= (b as number) || (b as number) > n) return null;
    if (r > 0 && (a as number) === previous) return null; // the backend merges touching runs
    starts[r] = a as number;
    stops[r] = b as number;
    previous = b as number;
    listed += (b as number) - (a as number);
  }
  if (truncated ? runs.length === 0 || listed >= count : listed !== count) return null;
  return {
    count,
    nTotal: n,
    starts,
    stops,
    truncated,
    knownUntil: truncated ? previous : n,
    source,
    postName,
  };
}

/** The run holding file index `i`, or -1 (binary search). */
function runOf(ni: NotInverted, i: number): number {
  let lo = 0;
  let hi = ni.starts.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (i < (ni.starts[mid] as number)) hi = mid - 1;
    else if (i >= (ni.stops[mid] as number)) lo = mid + 1;
    else return mid;
  }
  return -1;
}

/** Was file sounding `i` left out of the run? true / false; null when the truncated runs do not say (or `ni` is null). */
export function notInvertedAt(ni: NotInverted | null, i: number): boolean | null {
  if (ni === null) return false;
  if (!Number.isInteger(i) || i < 0 || i >= ni.nTotal) return null;
  if (runOf(ni, i) >= 0) return true;
  return i < ni.knownUntil ? false : null;
}

/**
 * One byte per map point (1: not inverted), for a map of `nPoints` points where point p is file sounding `p * stride`
 * (`map.meta.stride`). Soundings the truncated runs do not reach are 0 (drawn as values: NaN, the missing colour).
 */
export function notInvertedPointMask(ni: NotInverted, nPoints: number, stride: number): Uint8Array {
  const out = new Uint8Array(Math.max(0, nPoints));
  const s = Math.max(1, Math.round(stride));
  for (let r = 0; r < ni.starts.length; r++) {
    const first = Math.ceil((ni.starts[r] as number) / s);
    const end = Math.min(out.length, Math.ceil((ni.stops[r] as number) / s)); // points p with p * s < stop
    for (let p = first; p < end; p++) out[p] = 1;
  }
  return out;
}

/** Of the file soundings `indices`: how many were not inverted, and how many the truncated runs cannot tell. */
export function countNotInverted(ni: NotInverted | null, indices: ArrayLike<number>): { readonly count: number; readonly unknown: number } {
  if (ni === null) return { count: 0, unknown: 0 };
  let count = 0;
  let unknown = 0;
  for (let k = 0; k < indices.length; k++) {
    const v = notInvertedAt(ni, indices[k] as number);
    if (v === true) count++;
    else if (v === null) unknown++;
  }
  return { count, unknown };
}

/** The indices of the points of a mask that are set (draw loops visit only them). */
export function maskedPoints(mask: Uint8Array): Int32Array {
  let n = 0;
  for (let p = 0; p < mask.length; p++) if (mask[p] === 1) n++;
  const out = new Int32Array(n);
  let k = 0;
  for (let p = 0; p < mask.length; p++) if (mask[p] === 1) out[k++] = p;
  return out;
}

// ---- constant texts (design §8; change them there first) ----------------------------------------------------------

/** Where the focus readout shows `T, CHI2` for an inverted sounding. */
export const NOT_INVERTED_READOUT = "not inverted in this run";

/**
 * For a focus readout (Explore and the Data tab, `aria-live`): null for an inverted sounding (or one the truncated runs
 * cannot tell), else `readout` (shown where `T, CHI2` would be) and `tooltip` (the sentence the readout announces).
 */
export function notInvertedFocus(ni: NotInverted | null, focus: number | null): { readonly readout: string; readonly tooltip: string } | null {
  if (ni === null || focus === null || notInvertedAt(ni, focus) !== true) return null;
  return { readout: NOT_INVERTED_READOUT, tooltip: notInvertedTooltip(focus, ni.postName) };
}

/** Tooltip and readout of one not-inverted sounding. */
export function notInvertedTooltip(index: number, postName: string): string {
  return (
    `Not inverted in this run. Sounding ${index} was outside the soundings chosen for ${postName}, so it has no posterior: ` +
    "T, EV and the statistics are empty, and its stored samples are random prior samples, not shown."
  );
}

/** Added to the file-level line when the `/T` fallback decided. */
export const NOT_INVERTED_T_FALLBACK = " Decided from non-finite T values (no integrate-ui record of the run's soundings).";

/**
 * Added to the file-level line when the backend sent only the first runs (more than 10,000). Not in design §8 yet
 * (wording proposed by viz-dev, for ux-architect to confirm).
 */
export function notInvertedTruncatedText(ni: NotInverted): string {
  return ` Only the not-inverted soundings before sounding ${ni.knownUntil} are marked (they form more than 10,000 runs); later ones show as missing values.`;
}

/** The file-level line (`role=status`, hint style) under the POST view's tab bar, on Explore and Data. */
export function notInvertedFileLine(ni: NotInverted): string {
  const k = ni.count;
  return (
    `This run inverted ${formatCount(ni.nTotal - k)} of ${formatCount(ni.nTotal)} soundings; the other ${formatCount(k)} are shown as not inverted.` +
    (ni.source === "T" ? NOT_INVERTED_T_FALLBACK : "") +
    (ni.truncated ? notInvertedTruncatedText(ni) : "")
  );
}

/** The legend entry (ring swatch on the map, hatch on the section). */
export function notInvertedLegend(k: number): string {
  return `Not inverted in this run (${formatCount(k)})`;
}

/** Added to the section summary. */
export function notInvertedSectionSentence(k: number, n: number): string {
  return `${formatCount(k)} of ${formatCount(n)} soundings not inverted in this run.`;
}

/** Added to the Explore region summary (`atLeast`: the truncated runs could not tell for some of the region). */
export function notInvertedRegionSentence(k: number, atLeast = false): string {
  return `${atLeast ? "At least " : ""}${formatCount(k)} of the region's soundings were not inverted in this run and are left out.`;
}

/** The Explore region posterior when no sounding of the region was inverted (instead of plots). */
export const NO_REGION_SOUNDING_INVERTED = "No sounding of this region was inverted in this run.";

/** The Data tab's one data plot, single mode, for a not-inverted focus: replaces the posterior sentence. */
export function noPosteriorDataSentence(index: number): string {
  return `No posterior data: sounding ${index} was not inverted in this run.`;
}

/** Decision volumes (`VolumeResult.n_not_inverted`): the region's soundings the job left out. */
export function notInvertedVolumeSentence(k: number): string {
  return k === 1
    ? "1 sounding of the region was not inverted in this run and is left out."
    : `${formatCount(k)} soundings of the region were not inverted in this run and are left out.`;
}

/** Decision probability and region (`QueryResult` / `RegionResult.n_not_inverted`) and the 3D view (`Voronoi3dMeta.n_not_inverted`). */
export function notInvertedJobSentence(k: number): string {
  return `${formatCount(k)} ${k === 1 ? "sounding was" : "soundings were"} not inverted in this run and ${k === 1 ? "is" : "are"} left out.`;
}

/**
 * The Data tab's region mode when no posterior layer is left (m = 0): replaces "None of the region's soundings has
 * posterior predicted data." (`k` of the region's `n` soundings were not inverted, `k` > 0).
 */
export function regionNoPosteriorDataSentence(k: number, n: number): string {
  return k >= n
    ? "No posterior data: no sounding of this region was inverted in this run."
    : `No posterior data: ${formatCount(k)} of the region's soundings were not inverted in this run, and none of the others has posterior predicted data.`;
}

/** The Data tab's region mode: the posterior sentence when some of the region's soundings were not inverted (`m` >= 1). */
export function regionPosteriorDataSentence(m: number, k: number): string {
  return `Posterior data from ${formatCount(m)} soundings; ${formatCount(k)} of the region's soundings were not inverted in this run.`;
}
