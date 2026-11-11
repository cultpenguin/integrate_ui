// Typed access to the data browser routes `/api/project/data/*` (plan "Data browser"). `map` and `sounding` answer
// the same `X-Array-Meta` formats as the explore routes and reuse their validators; `line` and `prior` have their
// own small validators here. Nothing from the server is trusted: shapes, byte lengths and every field are checked.
import { api } from "../api/client";
import type { components, paths } from "../api/generated/schema";
import {
  ArrayError,
  MAX_BODY_BYTES,
  MAX_SOUNDING_DIM,
  MAX_SOUNDING_NR,
  decodeMap,
  decodeSounding,
  fetchRaw,
  floats,
  parseJsonHeader,
  parseMapMeta,
  parseSoundingMeta,
  wrapFetchError,
  type MapArray,
  type SoundingData,
  type SoundingMeta,
} from "./arrays";

export type DataSummary = components["schemas"]["DataSummary"];
export type DataType = DataSummary["data_types"][number];

type Query<P extends keyof paths> = NonNullable<
  paths[P] extends { get: { parameters: { query?: infer Q } } } ? Q : never
>;
type MapQuery = Query<"/api/project/data/map">;
type LineQuery = Query<"/api/project/data/line">;
type SoundingQuery = Query<"/api/project/data/sounding">;
type PriorQuery = Query<"/api/project/data/prior">;

export const DATA_SUMMARY_URL = "/api/project/data/summary";
export const DATA_MAP_URL = "/api/project/data/map";
export const DATA_LINE_URL = "/api/project/data/line";
export const DATA_SOUNDING_URL = "/api/project/data/sounding";
export const DATA_PRIOR_URL = "/api/project/data/prior";
const MAX_LINE_SOUNDINGS = 20_000;

/** The files the routes read: a DATA or POST file and, for a DATA file, an optional PRIOR file. */
export interface DataSource {
  readonly path: string;
  readonly prior: string | null;
}

/** The map is coloured by observed data at one data number, or by a per-sounding scalar. */
export type DataMapSelector = { readonly data: number; readonly gate: number } | { readonly scalar: string };

function search(query: Record<string, string | number | null | undefined>): string {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) if (v !== null && v !== undefined) p.set(k, String(v));
  return p.toString();
}

const base = (s: DataSource): { path: string; prior?: string } => (s.prior === null ? { path: s.path } : { path: s.path, prior: s.prior });

export function dataMapUrl(s: DataSource, sel: DataMapSelector): string {
  const query: MapQuery = "scalar" in sel ? { ...base(s), scalar: sel.scalar } : { ...base(s), data: sel.data, gate: sel.gate };
  return `${DATA_MAP_URL}?${search(query)}`;
}

export function dataLineUrl(s: DataSource, data: number, line: number): string {
  const query: LineQuery = { ...base(s), data, line };
  return `${DATA_LINE_URL}?${search(query)}`;
}

export function dataSoundingUrl(s: DataSource, data: number, index: number, nr = 100, nrPrior = 0): string {
  const query: SoundingQuery = { ...base(s), data, index, nr, ...(nrPrior > 0 ? { nr_prior: Math.min(MAX_SOUNDING_NR, Math.floor(nrPrior)) } : {}) };
  return `${DATA_SOUNDING_URL}?${search(query)}`;
}

export function dataPriorUrl(s: DataSource, data: number, nr: number): string {
  const query: PriorQuery = { ...base(s), data, nr: Math.max(0, Math.min(MAX_SOUNDING_NR, Math.floor(nr))) };
  return `${DATA_PRIOR_URL}?${search(query)}`;
}

// ---- validators -----------------------------------------------------------------------------------

function fail(): never {
  throw new ArrayError("meta");
}

const isInt = (v: unknown, min: number, max: number): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= min && v <= max;
const NOISE = ["d_std", "Cd", "none"] as const;
type Noise = (typeof NOISE)[number];

export interface LineMeta {
  readonly shape: readonly [number, number];
  readonly line: number;
  readonly dataId: number;
  readonly nData: number;
  readonly noiseSource: Noise;
}

export function parseLineMeta(header: string | null): LineMeta {
  const m = parseJsonHeader(header);
  if (m.dtype !== "float32" || m.endianness !== "little" || m.order !== "C") fail();
  const shape = m.shape;
  const nData = m.n_data;
  if (!Array.isArray(shape) || shape.length !== 2 || !isInt(shape[0], 1, MAX_LINE_SOUNDINGS) || !isInt(nData, 1, MAX_SOUNDING_DIM)) fail();
  if (shape[1] !== 3 + 2 * nData) fail();
  const cols = m.columns;
  if (!Array.isArray(cols) || cols[0] !== "distance" || cols[1] !== "elevation" || cols[2] !== "sounding_index") fail();
  if (!isInt(m.line, -1e12, 1e12) || !isInt(m.data_id, 1, 99)) fail();
  if (typeof m.noise_source !== "string" || !(NOISE as readonly string[]).includes(m.noise_source)) fail();
  if (shape[0] * shape[1] * 4 > MAX_BODY_BYTES) fail();
  return { shape: [shape[0], shape[1]], line: m.line, dataId: m.data_id, nData, noiseSource: m.noise_source as Noise };
}

export interface PriorDataMeta {
  readonly shape: readonly [number, number];
  readonly dataId: number;
  readonly idPrior: number;
  readonly nData: number;
  readonly nReturned: number;
  readonly nQuantileRows: number;
  readonly nPrior: number;
  readonly seed: number | null;
}

export function parsePriorDataMeta(header: string | null): PriorDataMeta {
  const m = parseJsonHeader(header);
  if (m.dtype !== "float32" || m.endianness !== "little" || m.order !== "C") fail();
  const shape = m.shape;
  const nData = m.n_data;
  const nr = m.nr_returned;
  if (!isInt(nData, 1, MAX_SOUNDING_DIM) || !isInt(nr, 0, MAX_SOUNDING_NR)) fail();
  if (!Array.isArray(shape) || shape.length !== 2 || shape[0] !== 3 + nr || shape[1] !== nData) fail();
  const q = m.quantiles;
  if (!Array.isArray(q) || q.length !== 3 || q[0] !== 5 || q[1] !== 50 || q[2] !== 95) fail();
  if (!isInt(m.data_id, 1, 99) || !isInt(m.id_prior, 1, 99) || !isInt(m.n_quantile_rows, 0, 1e9) || !isInt(m.n_prior, 1, 1e12)) fail();
  const seed = m.prior_sample_seed;
  if (seed !== null && seed !== undefined && !isInt(seed, 0, 2 ** 53 - 1)) fail();
  return {
    shape: [3 + nr, nData],
    dataId: m.data_id,
    idPrior: m.id_prior,
    nData,
    nReturned: nr,
    nQuantileRows: m.n_quantile_rows,
    nPrior: m.n_prior,
    seed: typeof seed === "number" ? seed : null,
  };
}

// ---- decoded arrays -------------------------------------------------------------------------------

/** The observed data of every sounding of one line (file order), for stepping without a request per sounding. */
export interface LineData {
  readonly meta: LineMeta;
  readonly n: number;
  readonly distance: Float32Array;
  readonly elevation: Float32Array;
  readonly soundingIndex: Float32Array;
  /** Position in the line of file sounding `index`, or -1. */
  positionOf(index: number): number;
  /** `d_obs` and `d_std` of the sounding at position `i` (fresh arrays of length G; `d_std` NaN when there is no noise). */
  obs(i: number): Float32Array;
  std(i: number): Float32Array;
}

export function decodeLine(meta: LineMeta, buffer: ArrayBuffer): LineData {
  const [n, width] = meta.shape;
  if (buffer.byteLength !== n * width * 4) throw new ArrayError("body");
  const all = floats(buffer);
  const g = meta.nData;
  const column = (c: number): Float32Array => Float32Array.from({ length: n }, (_, i) => all[i * width + c] as number);
  const soundingIndex = column(2);
  const where = new Map<number, number>();
  soundingIndex.forEach((v, i) => where.set(v, i));
  const slice = (i: number, from: number): Float32Array => {
    if (!Number.isInteger(i) || i < 0 || i >= n) throw new RangeError("no such sounding in the line");
    return all.slice(i * width + from, i * width + from + g);
  };
  return {
    meta,
    n,
    distance: column(0),
    elevation: column(1),
    soundingIndex,
    positionOf: (index) => where.get(index) ?? -1,
    obs: (i) => slice(i, 3),
    std: (i) => slice(i, 3 + g),
  };
}

/** The PRIOR's data for one data type: p5, p50, p95 per data number and a random sample of realizations. */
export interface PriorData {
  readonly meta: PriorDataMeta;
  readonly p5: Float32Array;
  readonly p50: Float32Array;
  readonly p95: Float32Array;
  /** Flat `[nr * G]`. */
  readonly sample: Float32Array;
  readonly nr: number;
}

export function decodePriorData(meta: PriorDataMeta, buffer: ArrayBuffer): PriorData {
  const [rows, g] = meta.shape;
  if (buffer.byteLength !== rows * g * 4) throw new ArrayError("body");
  const all = floats(buffer);
  return { meta, p5: all.subarray(0, g), p50: all.subarray(g, 2 * g), p95: all.subarray(2 * g, 3 * g), sample: all.subarray(3 * g), nr: meta.nReturned };
}

// ---- fetching -------------------------------------------------------------------------------------

export async function fetchDataSummary(s: DataSource, signal?: AbortSignal): Promise<DataSummary> {
  try {
    const query = base(s);
    const { data, response } = await api.GET(DATA_SUMMARY_URL, { params: { query }, signal });
    if (!response.ok || data === undefined) throw new ArrayError("status", response.status);
    return data;
  } catch (e) {
    throw wrapFetchError(e);
  }
}

export async function fetchDataMap(s: DataSource, sel: DataMapSelector, signal?: AbortSignal): Promise<MapArray> {
  const { meta, buffer } = await fetchRaw(dataMapUrl(s, sel), parseMapMeta, signal);
  return decodeMap(meta, buffer);
}

export async function fetchDataLine(s: DataSource, data: number, line: number, signal?: AbortSignal): Promise<LineData> {
  const { meta, buffer } = await fetchRaw(dataLineUrl(s, data, line), parseLineMeta, signal);
  return decodeLine(meta, buffer);
}

/** `nrPrior > 0` only for a merged posterior (summary `n_bins > 0`): the prior curves of the sounding's interval come with it. */
export async function fetchDataSounding(s: DataSource, data: number, index: number, nr = 100, signal?: AbortSignal, nrPrior = 0): Promise<SoundingData> {
  const { meta, buffer } = await fetchRaw(dataSoundingUrl(s, data, index, nr, nrPrior), parseSoundingMeta, signal);
  return decodeSounding(meta, buffer);
}

export async function fetchPriorData(s: DataSource, data: number, nr: number, signal?: AbortSignal): Promise<PriorData> {
  const { meta, buffer } = await fetchRaw(dataPriorUrl(s, data, nr), parsePriorDataMeta, signal);
  return decodePriorData(meta, buffer);
}

// ---- composing one sounding for the data panel ----------------------------------------------------

export interface ComposeInput {
  readonly index: number;
  readonly nData: number;
  readonly label: string;
  /** Observed data and noise `[G]` (from the line block or the sounding route); null when unknown. */
  readonly obs: Float32Array | null;
  readonly std: Float32Array | null;
  readonly noiseSource: Noise;
  /** The posterior's predicted data `[nr * G]` of this sounding (POST only), with its sounding meta for T, EV, CHI2. */
  readonly posterior: SoundingData | null;
  readonly prior: PriorData | null;
  readonly line: number | null;
  readonly priorFound: boolean;
  /**
   * The posterior of the PREVIOUS sounding may stand in for its curves while the focus's own loads (no blank frame
   * while stepping): they are marked `meta.staleCurves`, and its scalars (T, EV, CHI2, interval) are never used.
   */
  readonly allowStale?: boolean;
}

const NO_ROW = (): Float32Array => {
  throw new RangeError("no such row");
};

/**
 * A `SoundingData` for the data panel of the sounding view (`drawDataPanel`) built from the pieces the data browser
 * loads separately: the observed data of the focus (line block), the posterior's predicted data (per sounding) and the
 * prior sample (once). No values are changed; only arrays are put side by side.
 */
export function composeSounding(c: ComposeInput): SoundingData {
  const g = c.nData;
  const fits = c.posterior !== null && c.posterior.meta.nGates === g;
  const fresh = fits && c.posterior?.meta.index === c.index;
  const stale = fits && !fresh && c.allowStale === true;
  const post = fresh || stale ? c.posterior : null;
  // A merged posterior sends the prior curves of the sounding's own interval with the sounding: they win.
  const own = post !== null && post.nrPrior > 0 && post.dPrior !== null ? { sample: post.dPrior, nr: post.nrPrior, seed: post.meta.priorSampleSeed } : null;
  const shared = c.prior !== null && c.prior.meta.nData === g && c.prior.nr > 0 ? { sample: c.prior.sample, nr: c.prior.nr, seed: c.prior.meta.seed } : null;
  const prior = own ?? shared;
  const nr = post?.nr ?? 0;
  const nrPrior = prior?.nr ?? 0;
  const hasStd = c.std !== null && c.noiseSource !== "none" && c.std.some((v) => Number.isFinite(v));
  const pm = fresh ? post?.meta : undefined; // the scalars only of the focus's own answer
  const meta: SoundingMeta = {
    shape: [0],
    blocks: [],
    index: c.index,
    model: 1,
    label: c.label,
    dataFound: c.obs !== null,
    priorFound: c.priorFound,
    hasStats: false,
    hasLogStats: false,
    logBase: "unknown",
    kind: "continuous",
    classes: null,
    noiseSource: hasStd ? c.noiseSource : "none",
    nrReturned: nr,
    nrPriorReturned: nrPrior,
    priorSampleSeed: prior?.seed ?? null,
    priorSampleSource: prior === null ? null : "random",
    nGates: g,
    nLayers: 0,
    gates: null,
    ev: pm?.ev ?? null,
    chi2: pm?.chi2 ?? null,
    t: pm?.t ?? null,
    nUnique: pm?.nUnique ?? null,
    x: pm?.x ?? null,
    y: pm?.y ?? null,
    line: c.line,
    elevation: pm?.elevation ?? null,
    bin: pm?.bin ?? null,
    nBins: pm?.nBins ?? null,
    binEdges: pm?.binEdges ?? null,
    staleCurves: stale,
    // not inverted in this run: said only by the focus's own answer (design inversion-rejection §8)
    ...(pm?.notInverted === true ? { notInverted: true } : {}),
  };
  const dPred = post?.dPred ?? null;
  const dPrior = prior?.sample ?? null;
  return {
    meta,
    dObs: c.obs,
    dStd: hasStd ? c.std : null,
    postMedian: null,
    postStd: null,
    z: null,
    logMean: null,
    logStd: null,
    postMode: null,
    postEntropy: null,
    postP: null,
    nr,
    dPred,
    models: null,
    dPrior,
    nrPrior,
    dPriorRow: (i) => {
      if (dPrior === null || !Number.isInteger(i) || i < 0 || i >= nrPrior) throw new RangeError("no such prior curve");
      return dPrior.subarray(i * g, (i + 1) * g);
    },
    postPRow: NO_ROW,
    dPredRow: (i) => {
      if (dPred === null || !Number.isInteger(i) || i < 0 || i >= nr) throw new RangeError("no such realization");
      return dPred.subarray(i * g, (i + 1) * g);
    },
    modelRow: NO_ROW,
  };
}
