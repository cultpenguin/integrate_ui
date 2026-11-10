// Typed access to `POST /api/project/explore/region` (docs/design/explore-region.md §4): the posterior with depth of
// the soundings selected on the Explore map. The meta is the generated `ExploreRegionMeta`; nothing from the server
// is trusted: every field, block shape, offset and the body length are checked, and an error is a constant text built
// here (never the server's words). No statistics are computed in the browser (AGENT.md rule 2).
import type { components } from "../api/generated/schema";
import {
  ArrayError,
  MAX_BODY_BYTES,
  MAX_SECTION_LAYERS,
  floats,
  parseColourFields,
  parseDepths,
  parseJsonHeader,
  parsePriorRef,
  readExactly,
  wrapFetchError,
  type ClassInfo,
  type ColourMeta,
  type PriorRef,
} from "./arrays";
import { checkFormat, checkQuantiles, indicesOf, percentiles, readBlocks, view, type Block, type Percentiles } from "./regionData";

export type ExploreRegionRequest = components["schemas"]["ExploreRegionRequest"];
export type ExploreRegionMeta = components["schemas"]["ExploreRegionMeta"];
/** The per-sounding statistic of a continuous model whose spread across the region is shown. */
export type RegionStat = NonNullable<ExploreRegionRequest["stat"]>;
/** The request body: `soundings` may be the `Int32Array` of `regionIndices` (sent as a JSON array). */
export type ExploreRegionRequestBody = Omit<ExploreRegionRequest, "soundings"> & { soundings: readonly number[] | Int32Array };

export const EXPLORE_REGION_URL = "/api/project/explore/region";
/** The statistics the panel offers, in the select's order; the first is the default (owner decision 2026-11-10). */
export const REGION_STATS: readonly RegionStat[] = Object.freeze(["HarmonicMean", "Median", "Mean", "LogMean"]);
export const DEFAULT_REGION_STAT: RegionStat = "HarmonicMean";
/** The backend's fallback when the asked statistic is missing (`adapter/post_region.py` `STAT_FALLBACK`). */
const STAT_FALLBACK: readonly RegionStat[] = ["Median", "Mean", "LogMean"];
/** The route's curve cap (`REGION_CURVES`). */
export const MAX_EXPLORE_CURVES = 200;
/** A file of more soundings than this cannot be asked (indices travel as float32). */
const MAX_FILE_SOUNDINGS = 2 ** 24;
const MAX_NAME_CHARS = 255;
/** The constant `409` detail of a model without statistics (`api/project.py` `NO_POSTERIOR_STATS_DETAIL`). */
export const NO_POSTERIOR_STATS_DETAIL = "no posterior statistics for this model: run integrate_posterior_stats";
const MAX_ERROR_BYTES = 4096;

// ---- decoded arrays -------------------------------------------------------------------------------------

/** The meta as checked, with the colour fields in the viz layer's form. */
export interface ParsedExploreRegionMeta {
  readonly raw: ExploreRegionMeta;
  readonly colour: ColourMeta;
  readonly prior: PriorRef;
  readonly z: readonly number[] | null;
}

interface Common {
  readonly meta: ExploreRegionMeta;
  readonly colour: ColourMeta;
  readonly prior: PriorRef;
  /** L. */
  readonly nLayers: number;
  /** Layer tops (m), or null when the PRIOR gives none. */
  readonly z: readonly number[] | null;
  /** Soundings with a value per layer `[L]`, of the `n_stats`. */
  readonly nValid: Float32Array;
  /** p5/p50/p95 of the per-sounding uncertainty (`unc_source`); null when the file has none. */
  readonly unc: Percentiles | null;
}

export interface OutsideContinuous {
  readonly value: Percentiles;
  readonly nValid: Float32Array;
  readonly unc: Percentiles | null;
}

export interface ExploreRegionContinuous extends Common {
  readonly kind: "continuous";
  /** p5/p50/p95 across the region's soundings of their posterior `meta.stat`, each `[L]`. */
  readonly value: Percentiles;
  readonly nCurves: number;
  /** `[k * L]` the rows of the drawn soundings. */
  readonly curves: Float32Array;
  /** File index of each curve, ascending `[k]`. */
  readonly curveIndex: Int32Array;
  /** The other soundings of the file (with `compare` and `n_outside > 0`), else null. */
  readonly outside: OutsideContinuous | null;
  curve(j: number): Float32Array;
}

export interface OutsideCategorical {
  readonly pMean: Float32Array;
  readonly mode: Float32Array;
  readonly nValid: Float32Array;
  readonly unc: Percentiles | null;
}

export interface ExploreRegionCategorical extends Common {
  readonly kind: "categorical";
  readonly classes: readonly ClassInfo[];
  /** C. */
  readonly nClasses: number;
  /** Mean over the region's soundings of `P`, class-major `[C * L]`. */
  readonly pMean: Float32Array;
  /** The class id of the largest share per layer `[L]` (NaN: no value), computed by the route. */
  readonly mode: Float32Array;
  readonly outside: OutsideCategorical | null;
}

export type ExploreRegion = ExploreRegionContinuous | ExploreRegionCategorical;

// ---- validation ---------------------------------------------------------------------------------------

function fail(): never {
  throw new ArrayError("meta");
}

type Json = Record<string, unknown>;
const isInt = (v: unknown, min: number, max: number): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= min && v <= max;
const isBool = (v: unknown): v is boolean => typeof v === "boolean";
const oneOf = <T extends string>(v: unknown, allowed: readonly T[]): v is T => typeof v === "string" && (allowed as readonly string[]).includes(v);

/** The `X-Array-Meta` of the route checked against the generated `ExploreRegionMeta`, the blocks and the total size. */
export function parseExploreRegionMeta(header: string | null): { meta: ParsedExploreRegionMeta; blocks: Map<string, Block>; total: number } {
  const m: Json = parseJsonHeader(header);
  checkFormat(m);
  checkQuantiles(m.quantiles);
  const colour = parseColourFields(m);
  const prior = parsePriorRef(m);
  const { model, n_layers: L, n_selected: nSel, n_stats: nStats, n_curves: k, n_outside: nOut, n_outside_stats: nOutStats, seed } = m;
  if (!isInt(model, 1, 99) || !isInt(L, 1, MAX_SECTION_LAYERS) || !isInt(nSel, 1, MAX_FILE_SOUNDINGS) || !isInt(nStats, 1, nSel)) fail();
  if (!isInt(nOut, 0, MAX_FILE_SOUNDINGS) || !isInt(nOutStats, 0, nOut) || !isInt(seed, 0, 2 ** 53 - 1)) fail();
  if (!isBool(m.compare) || !isBool(m.stat_fallback) || !isBool(m.stats_subsampled) || !isBool(m.outside_subsampled)) fail();
  if (m.stats_subsampled !== nStats < nSel || m.outside_subsampled !== nOutStats < nOut) fail();
  if (!m.compare && nOut !== 0) fail();
  const kind = colour.kind;
  if (m.kind !== kind) fail();
  if (m.model_name !== null && (typeof m.model_name !== "string" || m.model_name.length > MAX_NAME_CHARS)) fail();
  const { z } = parseDepths(m, L);
  if (m.z_source !== (z === null ? "none" : "prior")) fail();
  const continuous = kind === "continuous";
  if (continuous ? !oneOf(m.stat, REGION_STATS) : m.stat !== "P") fail();
  const unc = m.unc_source;
  if (unc !== null && !(continuous ? oneOf(unc, ["LogStd", "Std"] as const) : unc === "Entropy")) fail();
  if (m.log_base !== (unc === "LogStd" ? "10" : null)) fail();
  if (!isInt(k, 0, continuous ? Math.min(MAX_EXPLORE_CURVES, nStats) : 0)) fail();
  for (const key of ["colour_source", "colour_rule", "cmap"] as const) if (typeof m[key] !== "string") fail();
  for (const key of ["colour_defined_in_prior", "clim_defined", "cmap_defined"] as const) if (!isBool(m[key])) fail();
  const out = nOut > 0;
  if (out && nOutStats < 1) fail();
  const hasUnc = unc !== null;
  const C = colour.classes?.length ?? 0;
  const { blocks, total } = readBlocks(
    m.blocks,
    continuous
      ? {
          value_pct: [3, L],
          n_valid: [L],
          curves: [k, L],
          curve_index: [k],
          unc_pct: hasUnc ? [3, L] : null,
          out_value_pct: out ? [3, L] : null,
          out_n_valid: out ? [L] : null,
          out_unc_pct: out && hasUnc ? [3, L] : null,
        }
      : {
          p_mean: [C, L],
          region_mode: [L],
          n_valid: [L],
          unc_pct: hasUnc ? [3, L] : null,
          out_p_mean: out ? [C, L] : null,
          out_mode: out ? [L] : null,
          out_n_valid: out ? [L] : null,
          out_unc_pct: out && hasUnc ? [3, L] : null,
        },
  );
  // every block that may be there must be there
  const wanted = continuous
    ? ["value_pct", "n_valid", "curves", "curve_index", ...(hasUnc ? ["unc_pct"] : []), ...(out ? ["out_value_pct", "out_n_valid", ...(hasUnc ? ["out_unc_pct"] : [])] : [])]
    : ["p_mean", "region_mode", "n_valid", ...(hasUnc ? ["unc_pct"] : []), ...(out ? ["out_p_mean", "out_mode", "out_n_valid", ...(hasUnc ? ["out_unc_pct"] : [])] : [])];
  if (blocks.size !== wanted.length || wanted.some((name) => !blocks.has(name))) fail();
  if (total * 4 > MAX_BODY_BYTES) fail();
  const raw: ExploreRegionMeta = {
    blocks: [...blocks.entries()].map(([name, b]) => ({ name, offset: b.offset, shape: [...b.shape] })),
    byteAlignment: 4,
    classes: colour.classes === null ? null : colour.classes.map((c) => ({ ...c })),
    clim: [...colour.clim],
    clim_defined: m.clim_defined as boolean,
    cmap: colour.cmap,
    cmap_defined: m.cmap_defined as boolean,
    colour_defined_in_prior: m.colour_defined_in_prior as boolean,
    colour_rule: m.colour_rule as string,
    colour_source: colour.colourSource,
    compare: m.compare,
    dtype: "float32",
    endianness: "little",
    kind,
    label: colour.label,
    log: colour.log,
    log_base: unc === "LogStd" ? "10" : null,
    lut: [...colour.lut],
    model,
    model_name: typeof m.model_name === "string" ? m.model_name.replace(/[\u0000-\u001f\u007f-\u009f]/g, " ").trim() : null,
    n_curves: k,
    n_layers: L,
    n_outside: nOut,
    n_outside_stats: nOutStats,
    n_selected: nSel,
    n_stats: nStats,
    order: "C",
    outside_subsampled: m.outside_subsampled,
    prior_file: prior.priorFile,
    prior_found_by: prior.priorFoundBy,
    quantiles: [5, 50, 95],
    seed,
    stat: m.stat as ExploreRegionMeta["stat"],
    stat_fallback: m.stat_fallback,
    stats_subsampled: m.stats_subsampled,
    unc_source: unc as ExploreRegionMeta["unc_source"],
    z: z === null ? null : [...z],
    z_source: z === null ? "none" : "prior",
  };
  return { meta: { raw, colour, prior, z }, blocks, total };
}

/** Counts are whole numbers from 0 to `max`, else the body is wrong. */
function checkCounts(values: Float32Array, max: number): Float32Array {
  for (const v of values) if (!Number.isInteger(v) || v < 0 || v > max) throw new ArrayError("body");
  return values;
}

/** A mode is a class id of the model or NaN (no value). */
function checkModes(values: Float32Array, classes: readonly ClassInfo[]): Float32Array {
  const ids = new Set(classes.map((c) => c.id));
  for (const v of values) if (!Number.isNaN(v) && !ids.has(v)) throw new ArrayError("body");
  return values;
}

/**
 * Body and `X-Array-Meta` of `POST explore/region`. Continuous: `value_pct [3, L]`, `n_valid [L]`, `curves [k, L]`,
 * `curve_index [k]`, optional `unc_pct [3, L]`, then the outside blocks. Discrete: `p_mean [C, L]`, `region_mode [L]`,
 * `n_valid [L]`, optional `unc_pct`, then the outside blocks. Malformed input is an `ArrayError` ("meta" or "body").
 */
export function parseExploreRegion(body: ArrayBuffer, header: string | null): ExploreRegion {
  const { meta: parsed, blocks, total } = parseExploreRegionMeta(header);
  if (body.byteLength !== total * 4) throw new ArrayError("body");
  const all = floats(body);
  const meta = parsed.raw;
  const L = meta.n_layers;
  const pct = (name: string): Percentiles | null => (blocks.has(name) ? percentiles(view(all, blocks.get(name)), L) : null);
  const common = {
    meta,
    colour: parsed.colour,
    prior: parsed.prior,
    nLayers: L,
    z: parsed.z,
    nValid: checkCounts(view(all, blocks.get("n_valid")), meta.n_stats),
    unc: pct("unc_pct"),
  };
  const hasOut = blocks.has("out_n_valid");
  if (meta.kind === "continuous") {
    const k = meta.n_curves;
    const curves = view(all, blocks.get("curves"));
    const curveIndex = indicesOf(view(all, blocks.get("curve_index")));
    for (let j = 1; j < k; j++) if ((curveIndex[j] as number) <= (curveIndex[j - 1] as number)) throw new ArrayError("body");
    return {
      ...common,
      kind: "continuous",
      value: pct("value_pct") as Percentiles,
      nCurves: k,
      curves,
      curveIndex,
      outside: hasOut
        ? { value: pct("out_value_pct") as Percentiles, nValid: checkCounts(view(all, blocks.get("out_n_valid")), meta.n_outside_stats), unc: pct("out_unc_pct") }
        : null,
      curve: (j) => {
        if (!Number.isInteger(j) || j < 0 || j >= k) throw new RangeError("no such curve");
        return curves.subarray(j * L, (j + 1) * L);
      },
    };
  }
  const classes = parsed.colour.classes as readonly ClassInfo[];
  return {
    ...common,
    kind: "categorical",
    classes,
    nClasses: classes.length,
    pMean: view(all, blocks.get("p_mean")),
    mode: checkModes(view(all, blocks.get("region_mode")), classes),
    outside: hasOut
      ? {
          pMean: view(all, blocks.get("out_p_mean")),
          mode: checkModes(view(all, blocks.get("out_mode")), classes),
          nValid: checkCounts(view(all, blocks.get("out_n_valid")), meta.n_outside_stats),
          unc: pct("out_unc_pct"),
        }
      : null,
  };
}

// ---- the statistic -------------------------------------------------------------------------------------

/**
 * The statistics the answer proves missing from the file: the route takes the first present of `asked`, `Median`,
 * `Mean`, `LogMean`, so every one before the statistic it used is absent. Empty without a fallback.
 */
export function missingStats(asked: RegionStat, used: string, fellBack: boolean): RegionStat[] {
  if (!fellBack) return [];
  const chain = [...new Set<RegionStat>([asked, ...STAT_FALLBACK, ...REGION_STATS])];
  const at = chain.indexOf(used as RegionStat);
  return at < 0 ? chain : chain.slice(0, at);
}

// ---- errors -------------------------------------------------------------------------------------------

/** The route's constant `409` for a model without statistics (the UI words it with the model asked for). */
export class NoPosteriorStatsError extends ArrayError {
  constructor() {
    super("status", 409);
    this.name = "NoPosteriorStatsError";
  }
}

/** The constant message of an error of this route for model `M{model}` (never the server's text). */
export function exploreRegionText(error: unknown, model: number): string {
  if (error instanceof NoPosteriorStatsError) return `This posterior has no statistics for M${model}: run integrate_posterior_stats.`;
  if (error instanceof ArrayError) {
    if (error.kind === "network") return "Backend unavailable";
    if (error.kind === "status") {
      switch (error.status) {
        case 400:
          return "That path is not valid";
        case 403:
          return "Permission denied";
        case 404:
          return "Not found";
        case 409:
          return "This file is not a posterior with the needed arrays, or it could not be read.";
        case 415:
          return "Not an HDF5 file";
        case 422:
          return "The region does not fit this file (a sounding the file does not have).";
        case 503:
          return "The INTEGRATE library cannot be imported.";
        default:
          return `Unexpected response (HTTP ${error.status})`;
      }
    }
    return "The array data could not be read";
  }
  return "Backend unavailable";
}

/** True for a `409` whose JSON `detail` is the constant of a model without statistics (the body is size-capped). */
async function isNoStats(response: Response): Promise<boolean> {
  try {
    const text = new TextDecoder().decode(await readExactlyAtMost(response, MAX_ERROR_BYTES));
    const parsed: unknown = JSON.parse(text);
    return typeof parsed === "object" && parsed !== null && (parsed as { detail?: unknown }).detail === NO_POSTERIOR_STATS_DETAIL;
  } catch {
    return false;
  }
}

async function readExactlyAtMost(response: Response, max: number): Promise<Uint8Array> {
  const reader = response.body?.getReader();
  if (reader === undefined) return new Uint8Array(0);
  const out = new Uint8Array(max);
  let filled = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (filled + value.byteLength > max) {
      await reader.cancel().catch(() => undefined);
      throw new Error("too long");
    }
    out.set(value, filled);
    filled += value.byteLength;
  }
  return out.subarray(0, filled);
}

// ---- fetching -----------------------------------------------------------------------------------------

/** The posterior with depth of the region's soundings (`soundings`: file indices, e.g. `regionIndices`). */
export async function fetchExploreRegion(req: ExploreRegionRequestBody, signal?: AbortSignal): Promise<ExploreRegion> {
  const request: ExploreRegionRequest = { ...req, soundings: Array.from(req.soundings) };
  let response: Response;
  try {
    response = await globalThis.fetch(EXPLORE_REGION_URL, {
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
    if (response.status === 409 && (await isNoStats(response))) throw new NoPosteriorStatsError();
    await response.body?.cancel().catch(() => undefined);
    throw new ArrayError("status", response.status);
  }
  const header = response.headers.get("X-Array-Meta");
  const { total } = parseExploreRegionMeta(header); // the body is never read past the size the header announces
  return parseExploreRegion(await readExactly(response, total * 4), header);
}
