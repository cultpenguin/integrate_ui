// Typed access to the region data routes `POST /api/project/data/region` and `/region/posterior` (docs/design/
// data-browser.md, "One data plot: focus and region"): observed data of the soundings selected with the map's lasso or
// box, their p5/p50/p95 per data number and the posterior's predicted data (up to `n_post_curves` realizations; the
// percentiles of the retired region panel only with `percentiles`). The metas are the generated OpenAPI types; nothing from
// the server is trusted: every field, block shape, offset and the body length are checked. No statistics here.
import type { components } from "../api/generated/schema";
import type { MapArray } from "./arrays";
import { ArrayError, MAX_BODY_BYTES, MAX_MAP_POINTS, MAX_SOUNDING_DIM, MAX_SOUNDING_NR, floats, parseJsonHeader, readExactly, wrapFetchError } from "./arrays";
import type { Region } from "./selection";

export type RegionRequest = components["schemas"]["RegionRequest"];
export type RegionPosteriorRequest = components["schemas"]["RegionPosteriorRequest"];
/**
 * The generated meta plus the statistics fields `n_stats` (soundings the percentiles were computed over) and
 * `stats_subsampled`, which the parser always sets (an older server leaves them out: then all `n_selected` soundings
 * were used). Optional in the type until the generated contract carries them.
 */
export type RegionDataMeta = components["schemas"]["RegionDataMeta"] & { n_stats?: number; stats_subsampled?: boolean };
type ParsedRegionDataMeta = RegionDataMeta & { n_stats: number; stats_subsampled: boolean };
/**
 * The generated meta; its posterior-curve fields (`n_post_curves`, `n_post_curve_soundings`, `per_sounding_min`,
 * `per_sounding_max`, `percentiles`) are optional in the contract, and `parseRegionPosterior` always sets them (an older
 * server without them: no curves, percentiles on).
 */
export type RegionPosteriorMeta = components["schemas"]["RegionPosteriorMeta"];
type ParsedRegionPosteriorMeta = RegionPosteriorMeta &
  Required<Pick<RegionPosteriorMeta, "n_post_curves" | "n_post_curve_soundings" | "per_sounding_min" | "per_sounding_max" | "percentiles">>;

/**
 * A request body: the fields the route defaults (`n_curves`, `max_soundings`, `nr`) may be left out, and `indices` may
 * be the `Int32Array` of `regionIndices` (sent as a JSON array).
 */
type WithDefaults<T extends { indices: number[] }, K extends keyof T> = Omit<T, K | "indices"> & Partial<Pick<T, K>> & { indices: readonly number[] | Int32Array };
export type RegionRequestBody = WithDefaults<RegionRequest, "n_curves">;
export type RegionPosteriorRequestBody = WithDefaults<RegionPosteriorRequest, "n_curves" | "max_soundings" | "nr">;

export const DATA_REGION_URL = "/api/project/data/region";
export const DATA_REGION_POSTERIOR_URL = "/api/project/data/region/posterior";
/** The route's bounds (`MAX_REGION_CURVES`, `MAX_REGION_POSTERIOR`, the 1-based data type id). */
export const MAX_REGION_CURVES = 2000;
export const MAX_REGION_POSTERIOR = 500;
/** The backend's largest sounding index (`SoundingIndex`). */
const MAX_SOUNDING_INDEX = 2_000_000_000;
const MAX_LABEL_CHARS = 500;
const QUANTILES = [5, 50, 95] as const;

// ---- the region's soundings ---------------------------------------------------------------------------

/**
 * The file sounding indices of the shared region, ascending: map point `i` is file sounding `i * stride` (as
 * `soundingsInRegion`). An invalid stride gives none; so does an index past the backend's bound.
 */
export function regionIndices(region: Pick<Region, "mask">, stride: number): Int32Array {
  const mask = region.mask;
  if (!Number.isInteger(stride) || stride < 1) return new Int32Array(0);
  let count = 0;
  for (let i = 0; i < mask.length; i++) if (mask[i] === 1 && i * stride <= MAX_SOUNDING_INDEX) count++;
  const out = new Int32Array(count);
  let k = 0;
  for (let i = 0; i < mask.length; i++) if (mask[i] === 1 && i * stride <= MAX_SOUNDING_INDEX) out[k++] = i * stride;
  return out;
}

/**
 * The LINE of a file sounding read from the map (`null` when the sounding is not a map point or the file has no LINE).
 * Every curve of the region panel is a map point (the region's indices come from the map), so the lookup is exact.
 */
export function mapLineOf(map: MapArray): (index: number) => number | null {
  const stride = map.meta.stride;
  return (index) => {
    if (!Number.isInteger(index) || index < 0 || index % stride !== 0) return null;
    const v = map.line[index / stride];
    return v === undefined || !Number.isFinite(v) ? null : v;
  };
}

// ---- decoded arrays -------------------------------------------------------------------------------------

/** p5, p50, p95 per data number, each a view `[G]`. */
export interface Percentiles {
  readonly p5: Float32Array;
  readonly p50: Float32Array;
  readonly p95: Float32Array;
}

export interface RegionData {
  readonly meta: RegionDataMeta;
  /** Data numbers G. */
  readonly nGates: number;
  /** Rows of `curves` (= `meta.n_curves`). */
  readonly nCurves: number;
  /** `d_obs` of the drawn soundings, flat `[nCurves * G]`. */
  readonly curves: Float32Array;
  /** File index of each curve, ascending `[nCurves]`. */
  readonly curveIndex: Int32Array;
  /** p5, p50, p95 of `d_obs` over the `nStats` soundings of the statistics (NaN where none has a value). */
  readonly obs: Percentiles;
  /** Finite values per data number `[G]` among the `nStats` soundings. */
  readonly nValid: Float32Array;
  /**
   * Soundings the statistics were computed over (`n_selected` unless `statsSubsampled`). `parseRegionData` always sets
   * it and `statsSubsampled`; absent (a hand-built value) means `meta.n_selected` and false. Read through `statsOf`.
   */
  readonly nStats?: number;
  /** The statistics come from a random subsample of the selected soundings. */
  readonly statsSubsampled?: boolean;
  /** The same percentiles of `d_std`; null when the data type has no noise. */
  readonly std: Percentiles | null;
  /**
   * The noise bars, computed by the route (`noise_band [2, G]`): lower and upper = observed p50 ∓ 2·median d_std.
   * null or absent when the route sends none (no noise, or an older server): then the noise layer is unavailable.
   */
  readonly noiseBand?: { readonly lo: Float32Array; readonly hi: Float32Array } | null;
  /** The PRIOR's data percentiles; null without a fitting PRIOR (`prior_source` `none` or `merged`). */
  readonly prior: Percentiles | null;
  /** The curve of row `j` (a view `[G]`). */
  curve(j: number): Float32Array;
}

/** The statistics' sounding count and whether it is a subsample (defaults for a value without the fields). */
export function statsOf(data: RegionData): { nStats: number; subsampled: boolean } {
  return { nStats: data.nStats ?? data.meta.n_stats ?? data.meta.n_selected, subsampled: data.statsSubsampled ?? data.meta.stats_subsampled ?? false };
}

/**
 * The posterior answer. `parseRegionPosterior` always sets the curve fields (`hasPercentiles`, `nPostCurves`,
 * `postCurves`, `postCurveIndex`) and the meta's curve fields; absent (a hand-built value) means percentiles on and no
 * curves. Read the curves through `postCurvesOf`.
 */
export interface RegionPosterior {
  readonly meta: RegionPosteriorMeta;
  readonly nGates: number;
  /**
   * The request asked for the percentiles (`percentiles`, default true). Without them `post` is all NaN, `postIndex`
   * empty and `nPost` 0: nothing to draw, not "no predicted data" (read `nPostCurves` then).
   */
  readonly hasPercentiles?: boolean;
  /** p5, p50, p95 across the soundings' median predicted data (all NaN when `nPost` is 0). */
  readonly post: Percentiles;
  /** The soundings that had predicted data `[m]`. */
  readonly postIndex: Int32Array;
  /** m = `meta.n_post_soundings`; 0 means "no predicted data", not an error. */
  readonly nPost: number;
  /** Rows of `postCurves` (`meta.n_post_curves`): posterior predicted realizations; 0 when none were asked or found. */
  readonly nPostCurves?: number;
  /** The predicted data of each realization, flat `[nPostCurves * G]`, rows by sounding then `i_use` column. */
  readonly postCurves?: Float32Array;
  /** The file sounding index of each row `[nPostCurves]`, ascending (repeats: several rows of one sounding). */
  readonly postCurveIndex?: Int32Array;
}

/** The posterior predicted realizations of an answer and what the meta says of them (none for a value without them). */
export interface PostCurves {
  /** Rows. */
  readonly n: number;
  /** Flat `[n * G]`. */
  readonly curves: Float32Array;
  /** The file sounding of each row `[n]`. */
  readonly index: Int32Array;
  /** Soundings with rows, and the fewest and most rows of one of them. */
  readonly soundings: number;
  readonly perMin: number;
  readonly perMax: number;
}

const NO_CURVES: PostCurves = Object.freeze({ n: 0, curves: new Float32Array(0), index: new Int32Array(0), soundings: 0, perMin: 0, perMax: 0 });

export function postCurvesOf(p: RegionPosterior): PostCurves {
  const n = p.nPostCurves ?? 0;
  if (n === 0 || p.postCurves === undefined || p.postCurveIndex === undefined) return NO_CURVES;
  const m = p.meta;
  return { n, curves: p.postCurves, index: p.postCurveIndex, soundings: m.n_post_curve_soundings ?? 0, perMin: m.per_sounding_min ?? 0, perMax: m.per_sounding_max ?? 0 };
}

// ---- validation ---------------------------------------------------------------------------------------

function fail(): never {
  throw new ArrayError("meta");
}

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const isInt = (v: unknown, min: number, max: number): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= min && v <= max;
const oneOf = <T extends string>(v: unknown, allowed: readonly T[]): v is T => typeof v === "string" && (allowed as readonly string[]).includes(v);

/** A block of a float32 body: its offset (float32 elements) and shape. Shared with `exploreRegion.ts`. */
export interface Block {
  readonly offset: number;
  readonly shape: readonly number[];
}

export function checkFormat(m: Record<string, unknown>): void {
  if (m.dtype !== "float32" || m.endianness !== "little" || m.order !== "C") fail();
  if (m.byteAlignment !== undefined && m.byteAlignment !== 4) fail();
}

export function checkQuantiles(q: unknown): void {
  if (!Array.isArray(q) || q.length !== 3 || q.some((v, i) => v !== QUANTILES[i])) fail();
}

/**
 * The blocks by name: known names only, each once, the expected shape, no overlap and no gap at the end. Returns
 * them and the total number of float32 elements of the body.
 */
export function readBlocks(raw: unknown, expected: Readonly<Record<string, readonly number[] | null>>): { blocks: Map<string, Block>; total: number } {
  if (!Array.isArray(raw) || raw.length > Object.keys(expected).length) fail();
  const blocks = new Map<string, Block>();
  for (const b of raw as unknown[]) {
    if (!isObject(b)) fail();
    const { name, shape, offset } = b;
    if (typeof name !== "string" || !Object.hasOwn(expected, name) || blocks.has(name)) fail();
    const want = expected[name];
    if (want === null || want === undefined) fail(); // a block that must not be there
    if (!Array.isArray(shape) || shape.length !== want.length || shape.some((d, k) => d !== want[k])) fail();
    if (!isInt(offset, 0, MAX_BODY_BYTES / 4)) fail();
    blocks.set(name, { offset, shape: want });
  }
  const sorted = [...blocks.values()].sort((a, b) => a.offset - b.offset);
  let end = 0;
  for (const b of sorted) {
    if (b.offset < end) fail();
    end = b.offset + b.shape.reduce((a, d) => a * d, 1);
  }
  if (end * 4 > MAX_BODY_BYTES) fail();
  return { blocks, total: end };
}

function checkLabel(v: unknown): asserts v is string {
  if (typeof v !== "string" || v.length > MAX_LABEL_CHARS) fail();
}

/** The `X-Array-Meta` of the region route, checked against the generated `RegionDataMeta`; `total` float32 elements. */
export function parseRegionDataMeta(header: string | null): { meta: ParsedRegionDataMeta; blocks: Map<string, Block>; total: number } {
  const m = parseJsonHeader(header);
  checkFormat(m);
  const { data, n_selected: nSel, n_curves: k, n_gates: g, seed, id_prior: idPrior, n_prior_quantile_rows: nRows } = m;
  if (!isInt(data, 1, 99) || !isInt(idPrior, 1, 99) || !isInt(nSel, 1, MAX_MAP_POINTS) || !isInt(g, 1, MAX_SOUNDING_DIM)) fail();
  if (!isInt(k, 0, Math.min(nSel, MAX_REGION_CURVES)) || !isInt(seed, 0, 2 ** 53 - 1) || !isInt(nRows, 0, 1e12)) fail();
  checkLabel(m.label);
  if (m.unit !== null && m.unit !== undefined) checkLabel(m.unit);
  if (typeof m.log !== "boolean") fail();
  checkQuantiles(m.quantiles);
  if (!oneOf(m.noise_source, ["d_std", "Cd", "none"] as const)) fail();
  if (!oneOf(m.prior_source, ["first_rows", "merged", "none"] as const)) fail();
  let gates: number[] | null = null;
  if (m.gates !== null && m.gates !== undefined) {
    if (!Array.isArray(m.gates) || m.gates.length !== g || m.gates.some((v) => typeof v !== "number" || !Number.isFinite(v))) fail();
    gates = m.gates as number[];
  }
  // The statistics fields: absent (an older server) means all selected soundings were used.
  const nStats = m.n_stats === undefined || m.n_stats === null ? nSel : m.n_stats;
  if (!isInt(nStats, 1, nSel)) fail();
  const subsampled = m.stats_subsampled === undefined || m.stats_subsampled === null ? false : m.stats_subsampled;
  if (typeof subsampled !== "boolean") fail();
  const hasStd = m.noise_source !== "none";
  const hasPrior = m.prior_source === "first_rows";
  const { blocks, total } = readBlocks(m.blocks, {
    curves: [k, g],
    curve_index: [k],
    obs_pct: [3, g],
    n_valid: [g],
    std_pct: hasStd ? [3, g] : null,
    // optional even with noise (an older server sends none): the noise layer is then unavailable
    noise_band: hasStd ? [2, g] : null,
    prior_pct: hasPrior ? [3, g] : null,
  });
  for (const name of ["curves", "curve_index", "obs_pct", "n_valid"]) if (!blocks.has(name)) fail();
  if (blocks.has("std_pct") !== hasStd || blocks.has("prior_pct") !== hasPrior) fail();
  const meta: ParsedRegionDataMeta = {
    blocks: (m.blocks as Json[]).map((b) => ({ name: b.name as string, offset: b.offset as number, shape: [...(b.shape as number[])] })),
    byteAlignment: 4,
    data,
    dtype: "float32",
    endianness: "little",
    gates,
    id_prior: idPrior,
    label: m.label,
    log: m.log,
    n_curves: k,
    n_gates: g,
    n_prior_quantile_rows: nRows,
    n_selected: nSel,
    n_stats: nStats,
    stats_subsampled: subsampled,
    noise_source: m.noise_source,
    order: "C",
    prior_source: m.prior_source,
    quantiles: [...QUANTILES],
    seed,
    unit: typeof m.unit === "string" ? m.unit : null,
  };
  return { meta, blocks, total };
}

/** The `X-Array-Meta` of the region posterior route, checked against the generated `RegionPosteriorMeta`. */
export function parseRegionPosteriorMeta(header: string | null): { meta: ParsedRegionPosteriorMeta; blocks: Map<string, Block>; total: number } {
  const m = parseJsonHeader(header);
  checkFormat(m);
  const { data, n_selected: nSel, n_sampled: nSampled, n_post_soundings: nPost, n_gates: g, nr, seed } = m;
  if (!isInt(data, 1, 99) || !isInt(nSel, 1, MAX_MAP_POINTS) || !isInt(g, 1, MAX_SOUNDING_DIM) || !isInt(nr, 1, MAX_SOUNDING_NR)) fail();
  if (!isInt(nSampled, 0, Math.min(nSel, MAX_REGION_POSTERIOR)) || !isInt(nPost, 0, nSampled) || !isInt(seed, 0, 2 ** 53 - 1)) fail();
  checkLabel(m.label);
  checkQuantiles(m.quantiles);
  const nBins = m.n_bins;
  if (nBins !== null && nBins !== undefined && !isInt(nBins, 0, 1000)) fail();
  // The posterior curves (2026-11-10): absent fields are an older server (no curves, percentiles on).
  const pct = m.percentiles === undefined || m.percentiles === null ? true : m.percentiles;
  if (typeof pct !== "boolean") fail();
  const opt = (v: unknown): unknown => (v === undefined || v === null ? 0 : v);
  const nCurves = opt(m.n_post_curves);
  const nCurveSoundings = opt(m.n_post_curve_soundings);
  const perMin = opt(m.per_sounding_min);
  const perMax = opt(m.per_sounding_max);
  if (!isInt(nCurves, 0, MAX_REGION_POSTERIOR) || !isInt(nCurveSoundings, 0, Math.min(MAX_REGION_POSTERIOR, nSel))) fail();
  if (!isInt(perMin, 0, nCurves) || !isInt(perMax, perMin, nCurves)) fail();
  if (nCurves > 0 && (nCurveSoundings < 1 || perMax < 1 || perMin * nCurveSoundings > nCurves || perMax * nCurveSoundings < nCurves)) fail();
  if (!pct && (nSampled !== 0 || nPost !== 0)) fail();
  const { blocks, total } = readBlocks(m.blocks, {
    post_pct: pct ? [3, g] : null,
    post_index: pct ? [nPost] : null,
    post_curves: [nCurves, g],
    post_curve_index: [nCurves],
  });
  if (pct && (!blocks.has("post_pct") || !blocks.has("post_index"))) fail();
  // The curve blocks come together; with rows they must be there (a request without curves leaves them out).
  if (blocks.has("post_curves") !== blocks.has("post_curve_index") || (nCurves > 0 && !blocks.has("post_curves"))) fail();
  if (!pct && !blocks.has("post_curves")) fail(); // neither percentiles nor curves: the route answers 422, never this
  const meta: ParsedRegionPosteriorMeta = {
    blocks: (m.blocks as Json[]).map((b) => ({ name: b.name as string, offset: b.offset as number, shape: [...(b.shape as number[])] })),
    byteAlignment: 4,
    data,
    dtype: "float32",
    endianness: "little",
    label: m.label,
    n_bins: typeof nBins === "number" ? nBins : null,
    n_gates: g,
    n_post_soundings: nPost,
    n_sampled: nSampled,
    n_selected: nSel,
    nr,
    order: "C",
    quantiles: [...QUANTILES],
    seed,
    n_post_curves: nCurves,
    n_post_curve_soundings: nCurveSoundings,
    per_sounding_min: perMin,
    per_sounding_max: perMax,
    percentiles: pct,
  };
  return { meta, blocks, total };
}

// ---- decoding -----------------------------------------------------------------------------------------

export function view(all: Float32Array, b: Block | undefined): Float32Array {
  if (b === undefined) throw new ArrayError("body");
  return all.subarray(b.offset, b.offset + b.shape.reduce((a, d) => a * d, 1));
}

export function percentiles(flat: Float32Array, g: number): Percentiles {
  return { p5: flat.subarray(0, g), p50: flat.subarray(g, 2 * g), p95: flat.subarray(2 * g, 3 * g) };
}

/** Sounding indices sent as float32: whole numbers within the backend's bound, else the body is wrong. */
export function indicesOf(values: Float32Array): Int32Array {
  const out = new Int32Array(values.length);
  for (let i = 0; i < values.length; i++) {
    const v = values[i] as number;
    if (!Number.isInteger(v) || v < 0 || v > MAX_SOUNDING_INDEX) throw new ArrayError("body");
    out[i] = v;
  }
  return out;
}

/**
 * Body and `X-Array-Meta` of `POST data/region`: float32 LE blocks `curves [k, G]`, `curve_index [k]`, `obs_pct [3, G]`,
 * `n_valid [G]`, optional `std_pct [3, G]`, `noise_band [2, G]` and `prior_pct [3, G]`. Malformed input is an
 * `ArrayError` ("meta" for the header, "body" for the bytes).
 */
export function parseRegionData(body: ArrayBuffer, header: string | null): RegionData {
  const { meta, blocks, total } = parseRegionDataMeta(header);
  if (body.byteLength !== total * 4) throw new ArrayError("body");
  const all = floats(body);
  const g = meta.n_gates;
  const k = meta.n_curves;
  const curves = view(all, blocks.get("curves"));
  const nValid = view(all, blocks.get("n_valid"));
  for (const v of nValid) if (!Number.isInteger(v) || v < 0 || v > meta.n_stats) throw new ArrayError("body");
  const stdBlock = blocks.get("std_pct");
  const bandBlock = blocks.get("noise_band");
  const band = bandBlock === undefined ? null : view(all, bandBlock);
  const priorBlock = blocks.get("prior_pct");
  return {
    meta,
    nGates: g,
    nCurves: k,
    curves,
    curveIndex: indicesOf(view(all, blocks.get("curve_index"))),
    obs: percentiles(view(all, blocks.get("obs_pct")), g),
    nValid,
    nStats: meta.n_stats,
    statsSubsampled: meta.stats_subsampled,
    std: stdBlock === undefined ? null : percentiles(view(all, stdBlock), g),
    noiseBand: band === null ? null : { lo: band.subarray(0, g), hi: band.subarray(g, 2 * g) },
    prior: priorBlock === undefined ? null : percentiles(view(all, priorBlock), g),
    curve: (j) => {
      if (!Number.isInteger(j) || j < 0 || j >= k) throw new RangeError("no such curve");
      return curves.subarray(j * g, (j + 1) * g);
    },
  };
}

/**
 * Body and `X-Array-Meta` of `POST data/region/posterior`: `post_pct [3, G]` and `post_index [m]` (with `percentiles`;
 * m = 0 parses), `post_curves [n, G]` and `post_curve_index [n]` (with `n_post_curves`). The curve index must be
 * ascending and name exactly `n_post_curve_soundings` soundings of `per_sounding_min` to `per_sounding_max` rows each
 * (a check of the answer against its meta, not a statistic).
 */
export function parseRegionPosterior(body: ArrayBuffer, header: string | null): RegionPosterior {
  const { meta, blocks, total } = parseRegionPosteriorMeta(header);
  if (body.byteLength !== total * 4) throw new ArrayError("body");
  const all = floats(body);
  const g = meta.n_gates;
  const n = meta.n_post_curves;
  const pct = meta.percentiles;
  const curves = blocks.has("post_curves") ? view(all, blocks.get("post_curves")) : new Float32Array(0);
  const curveIndex = blocks.has("post_curve_index") ? indicesOf(view(all, blocks.get("post_curve_index"))) : new Int32Array(0);
  let runs = 0;
  let shortest = Infinity;
  let longest = 0;
  for (let j = 1, start = 0; j <= n; j++) {
    if (j < n && (curveIndex[j] as number) < (curveIndex[j - 1] as number)) throw new ArrayError("body");
    if (j === n || curveIndex[j] !== curveIndex[j - 1]) {
      runs += 1;
      shortest = Math.min(shortest, j - start);
      longest = Math.max(longest, j - start);
      start = j;
    }
  }
  // A sounding of the meta's count may have given no rows (it then has no run here): runs <= soundings, shortest >= min.
  if (runs > meta.n_post_curve_soundings || (n > 0 && (shortest < meta.per_sounding_min || longest !== meta.per_sounding_max))) {
    throw new ArrayError("body");
  }
  return {
    meta,
    nGates: g,
    hasPercentiles: pct,
    post: pct ? percentiles(view(all, blocks.get("post_pct")), g) : percentiles(new Float32Array(3 * g).fill(Number.NaN), g),
    postIndex: pct ? indicesOf(view(all, blocks.get("post_index"))) : new Int32Array(0),
    nPost: meta.n_post_soundings,
    nPostCurves: n,
    postCurves: curves,
    postCurveIndex: curveIndex,
  };
}

// ---- fetching -----------------------------------------------------------------------------------------

const asJson = <R extends { indices: readonly number[] | Int32Array }>(req: R): Omit<R, "indices"> & { indices: number[] } => ({ ...req, indices: Array.from(req.indices) });

async function postArrays<T>(url: string, request: unknown, parse: (body: ArrayBuffer, header: string | null) => T, totalOf: (header: string | null) => number, signal?: AbortSignal): Promise<T> {
  let response: Response;
  try {
    response = await globalThis.fetch(url, {
      method: "POST",
      signal,
      cache: "no-store",
      headers: { Accept: "application/octet-stream", "Content-Type": "application/json" },
      body: JSON.stringify(request),
    });
  } catch (e) {
    throw wrapFetchError(e);
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw new ArrayError("status", response.status);
  }
  const header = response.headers.get("X-Array-Meta");
  const total = totalOf(header); // the body is never read past the size the header announces
  return parse(await readExactly(response, total * 4), header);
}

/** All observed data of the region's soundings (`indices`: file indices, e.g. `regionIndices`). */
export async function fetchRegionData(req: RegionRequestBody, signal?: AbortSignal): Promise<RegionData> {
  return postArrays(DATA_REGION_URL, asJson(req), parseRegionData, (h) => parseRegionDataMeta(h).total, signal);
}

/** The posterior's predicted data of the region (a POST file only; the route answers 409 for any other). */
export async function fetchRegionPosterior(req: RegionPosteriorRequestBody, signal?: AbortSignal): Promise<RegionPosterior> {
  return postArrays(DATA_REGION_POSTERIOR_URL, asJson(req), parseRegionPosterior, (h) => parseRegionPosteriorMeta(h).total, signal);
}
