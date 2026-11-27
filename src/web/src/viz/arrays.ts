// Typed access to the three explore routes (ADR-0007, R69). The two array routes return raw
// little-endian float32 bytes plus an `X-Array-Meta` header; openapi-fetch cannot stream binary, so
// the URLs are built here from the generated query types and the header is validated at run time:
// nothing from the server is trusted (dtype, shape, byte length, LUT and clim are all checked) and a
// body is never read past the size the header announces (no unbounded memory).
import { api } from "../api/client";
import type { components, paths } from "../api/generated/schema";

export type ExploreSummary = components["schemas"]["ExploreSummary"];

type Query<P extends keyof paths> = NonNullable<
  paths[P] extends { get: { parameters: { query?: infer Q } } } ? Q : never
>;
export type MapQuery = Query<"/api/project/explore/map">;
export type SectionQuery = Query<"/api/project/explore/section">;
export type SoundingQuery = Query<"/api/project/explore/sounding">;

/** A map is coloured by a per-sounding scalar, or by a statistic of a model at a depth layer (0-based). */
export type MapSelector =
  | { readonly scalar: string }
  | { readonly model: number; readonly stat: string; readonly layer: number; /** Required for stat "P" of a discrete model. */ readonly classId?: number };

export const MAP_URL = "/api/project/explore/map";
export const SECTION_URL = "/api/project/explore/section";
export const SUMMARY_URL = "/api/project/explore/summary";
export const JOBS_URL = "/api/jobs";
export const SOUNDING_URL = "/api/project/explore/sounding";
/** `POST`: a profile along a drawn polyline (docs/design/explore-profile.md §8). */
export const PROFILE_URL = "/api/project/explore/profile";
export type ProfileRequest = components["schemas"]["ProfileRequest"];

export const MAX_MAP_POINTS = 2_000_000;
export const MAX_SECTION_SOUNDINGS = 20_000;
export const MAX_SECTION_LAYERS = 1_000;
/** Hard ceiling for any body: far above the contract's largest (about 80 MB), well below "unbounded". */
export const MAX_BODY_BYTES = 128 * 1024 * 1024;
/** Bounds of the sounding route (nr 1..500; G and L at most 1000). */
export const MAX_SOUNDING_NR = 500;
export const MAX_SOUNDING_DIM = 1_000;
const MAX_META_CHARS = 64 * 1024;
const MAX_LABEL_CHARS = 500;

export type ArrayErrorKind = "status" | "meta" | "body" | "network" | "aborted";

/** Constant messages only: nothing from the server is echoed. `status` is the HTTP status when there was one. */
export class ArrayError extends Error {
  readonly kind: ArrayErrorKind;
  readonly status: number | null;
  constructor(kind: ArrayErrorKind, status: number | null = null) {
    super(
      kind === "status"
        ? `request failed (HTTP ${status})`
        : kind === "meta"
          ? "invalid array header"
          : kind === "body"
            ? "invalid array body"
            : kind === "aborted"
              ? "request cancelled"
              : "backend unavailable",
    );
    this.name = "ArrayError";
    this.kind = kind;
    this.status = status;
  }
}

export function isAbort(e: unknown): boolean {
  return (e instanceof ArrayError && e.kind === "aborted") || (e instanceof DOMException && e.name === "AbortError");
}

// ---- URL builders (query names are checked against the generated types) --------------------------

function search(query: Record<string, string | number>): string {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) p.set(k, String(v));
  return p.toString();
}

export function mapUrl(path: string, sel: MapSelector): string {
  const query: MapQuery =
    "scalar" in sel
      ? { path, scalar: sel.scalar }
      : {
          path,
          model: sel.model,
          stat: sel.stat,
          layer: sel.layer,
          ...(sel.classId === undefined ? {} : { class_id: sel.classId }),
        };
  return `${MAP_URL}?${search(query as Record<string, string | number>)}`;
}

export function sectionUrl(path: string, line: number, model: number, stat: string, classId?: number): string {
  const query: SectionQuery = { path, line, model, stat, ...(classId === undefined ? {} : { class_id: classId }) };
  return `${SECTION_URL}?${search(query)}`;
}


export interface SoundingRequest {
  /** File index of the sounding (the selection's `focus`). */
  index: number;
  /** Accepted realizations to return (1..500, default 100). */
  nr?: number;
  /** Model number (1..99, default 1). */
  model?: number;
  /** Random prior data curves to return (0..500). Omitted: the server default (100) applies; 0 asks for none. */
  nrPrior?: number;
}

export function soundingUrl(path: string, req: SoundingRequest): string {
  const query: SoundingQuery = { path, index: req.index, nr: req.nr ?? 100, model: req.model ?? 1 };
  if (req.nrPrior !== undefined) query.nr_prior = Math.max(0, Math.min(MAX_SOUNDING_NR, Math.floor(req.nrPrior)));
  return `${SOUNDING_URL}?${search(query)}`;
}

// Result routes of a job (probability map, region mask, region outline): the id comes from the backend but is
// checked before it goes into a path (no `/`, no `..`).
const JOB_ID = /^[A-Za-z0-9_-]{1,100}$/;

function jobUrl(jobId: string, what: "map" | "region" | "polygon" | "voronoi3d"): string {
  if (!JOB_ID.test(jobId)) throw new ArrayError("status", 404);
  return `${JOBS_URL}/${jobId}/${what}`;
}

/**
 * Same arrays and `X-Array-Meta` as `explore/map`: the probability map of a finished `query` job, or (with `percentile`)
 * one percentile of a finished `percentile` job (`?percentile=50`; one of the job's `percentiles`, 0..100).
 */
export function jobMapUrl(jobId: string, percentile?: number): string {
  const url = jobUrl(jobId, "map");
  if (percentile === undefined) return url;
  // the server answers 422 for a percentile outside 0..100: refused here before any request
  if (!Number.isFinite(percentile) || percentile < 0 || percentile > 100) throw new ArrayError("status", 422);
  return `${url}?${new URLSearchParams({ percentile: String(percentile) }).toString()}`;
}
export const jobMaskUrl = (jobId: string): string => jobUrl(jobId, "region");
export const jobPolygonUrl = (jobId: string): string => jobUrl(jobId, "polygon");
/** The Voronoi columns of a finished `voronoi3d` job (`voronoi3d/decode.ts`). */
export const jobVoronoi3dUrl = (jobId: string): string => jobUrl(jobId, "voronoi3d");

// ---- X-Array-Meta validation ----------------------------------------------------------------------

/** One class of a categorical array (a discrete model). `colour` is what the library draws for `id`. */
export interface ClassInfo {
  readonly id: number;
  readonly name: string;
  readonly colour: string;
}

export interface ColourMeta {
  readonly clim: readonly [number, number];
  readonly log: boolean;
  readonly cmap: string;
  /** Continuous: 256 colours. Categorical: one colour per entry of the classes' colormap (1..256, see `lut.ts`). */
  readonly lut: readonly string[];
  readonly kind: "continuous" | "categorical";
  /** Categorical arrays only (else null). */
  readonly classes: readonly ClassInfo[] | null;
  readonly label: string;
  readonly colourSource: string;
  /**
   * Whether the PRIOR's `/M<k>` defines the colour limits (`clim`) and/or the colours (`cmap`) of this scale. Undefined when
   * the server did not say (an older server or a test stub): nothing may be claimed then.
   */
  readonly colourDefinedInPrior?: boolean;
  readonly climDefined?: boolean;
  readonly cmapDefined?: boolean;
  /** Which rule chose the scale: `prior_attrs` | `library_default` | `prior_values` | `data_range` (undefined: not said). */
  readonly colourRule?: string;
}

export interface MapMeta extends ColourMeta {
  readonly shape: readonly [4, number];
  /** Point i of the body is sounding `i * stride` of the file. */
  readonly stride: number;
  readonly nTotal: number;
}

/** How the backend found the PRIOR file of a posterior: its reference in the POST file, or by the file name. */
export type PriorFoundBy = "reference" | "name";

/** The PRIOR file the colours and depths came from (both null when none was found or an older server did not say). */
export interface PriorRef {
  /** Path of the PRIOR file as the backend reports it (shown as text only). */
  readonly priorFile: string | null;
  readonly priorFoundBy: PriorFoundBy | null;
}

export interface SectionMeta extends ColourMeta, PriorRef {
  readonly shape: readonly [number, number];
  readonly line: number;
  readonly nLayers: number;
  readonly z: readonly number[] | null;
  readonly zSource: "prior" | "none";
}

/**
 * The `X-Array-Meta` of `POST explore/profile` (mirrors the backend's `ProfileMeta` in `adapter/post_arrays.py` by hand:
 * it is a header, not part of OpenAPI). The section's colour fields and depths without `line`, plus the polyline.
 */
export interface ProfileMeta extends ColourMeta, PriorRef {
  /** `[n, 7 + nLayers]`; `n` may be 0 (no sounding within the buffer). */
  readonly shape: readonly [number, number];
  /** Absolute UTM metres of the body's `x, y` zero (float64): absolute = origin + column. */
  readonly origin: readonly [number, number];
  readonly nLayers: number;
  readonly z: readonly number[] | null;
  readonly zSource: "prior" | "none";
  /** Half-width of the corridor (m) the soundings were chosen with. */
  readonly buffer: number;
  /** Length of the polyline (m). */
  readonly polylineLength: number;
  readonly nVertices: number;
}

type Json = Record<string, unknown>;

function fail(): never {
  throw new ArrayError("meta");
}

const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const isInt = (v: unknown, min: number, max: number): v is number =>
  typeof v === "number" && Number.isSafeInteger(v) && v >= min && v <= max;

function parseJson(header: string | null): Json {
  if (header === null || header.length === 0 || header.length > MAX_META_CHARS) fail();
  let raw: unknown;
  try {
    raw = JSON.parse(header);
  } catch {
    fail();
  }
  if (!isObject(raw)) fail();
  return raw;
}

/** The `X-Array-Meta` header as a JSON object (size-capped); anything else is `ArrayError("meta")`. */
export const parseJsonHeader = (header: string | null): Record<string, unknown> => parseJson(header);

const MAX_CLASSES = 256;
const MAX_CLASS_NAME = 200;

/** Control characters out of a name (it is shown as text only, never as markup). */
const plainText = (s: string): string => s.replace(/[\u0000-\u001f\u007f-\u009f]/g, " ").trim();

function parseClasses(raw: unknown): ClassInfo[] {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > MAX_CLASSES) fail();
  const ids = new Set<number>();
  return raw.map((c: unknown) => {
    if (!isObject(c)) fail();
    const { id, name, colour } = c;
    if (!isInt(id, -1_000_000, 1_000_000) || ids.has(id)) fail();
    if (typeof name !== "string" || name.length > MAX_CLASS_NAME) fail();
    if (typeof colour !== "string" || !/^#[0-9a-fA-F]{6}$/.test(colour)) fail();
    ids.add(id);
    return { id, name: plainText(name), colour };
  });
}

/** `kind` and `classes` of any meta: a categorical array needs its classes, a continuous one has none. */
function parseKind(m: Json): { kind: "continuous" | "categorical"; classes: ClassInfo[] | null } {
  const { kind, classes } = m;
  if (kind === "categorical") return { kind, classes: parseClasses(classes) };
  // `kind` is sent by every current backend response; a missing one means a pre-discrete backend or a test stub.
  if ((kind !== "continuous" && kind !== undefined) || (classes !== null && classes !== undefined)) fail();
  return { kind: "continuous", classes: null };
}

/** A flag that an older server may not send: anything but a boolean is "not said" (never an error). */
const optionalBool = (v: unknown): boolean | undefined => (typeof v === "boolean" ? v : undefined);

function parseCommon(m: Json, shape: readonly number[]): ColourMeta {
  if (m.dtype !== "float32" || m.endianness !== "little" || m.order !== "C") fail();
  if (m.byteAlignment !== undefined && m.byteAlignment !== 4) fail();
  const dims = m.shape;
  if (!Array.isArray(dims) || dims.length !== shape.length) fail();
  return parseColourFields(m);
}

/**
 * The colour fields of a header (`clim`, `log`, `lut`, `kind`, `classes`, `label`, `cmap`, `colour_source` and the
 * PRIOR flags), checked as every array header checks them; anything malformed is `ArrayError("meta")`.
 */
export function parseColourFields(m: Record<string, unknown>): ColourMeta {
  const { clim, log, lut, label, cmap } = m;
  if (!Array.isArray(clim) || clim.length !== 2) fail();
  const lo = clim[0];
  const hi = clim[1];
  if (typeof lo !== "number" || typeof hi !== "number" || !Number.isFinite(lo) || !Number.isFinite(hi) || lo > hi) fail();
  if (typeof log !== "boolean" || (log && !(lo > 0))) fail();
  const { kind, classes } = parseKind(m);
  // categorical: a ListedColormap of 1..256 entries and a real range; continuous: the 256-entry LUT
  if (!Array.isArray(lut) || (kind === "categorical" ? lut.length < 1 || lut.length > 256 || !(lo < hi) || log : lut.length !== 256)) fail();
  for (const c of lut) if (typeof c !== "string" || !/^#[0-9a-fA-F]{6}$/.test(c)) fail();
  if (typeof label !== "string" || label.length > MAX_LABEL_CHARS) fail();
  if (typeof cmap !== "string" || cmap.length > 100) fail();
  const source = m.colour_source;
  if (source !== undefined && (typeof source !== "string" || source.length > MAX_LABEL_CHARS)) fail();
  return {
    clim: [lo, hi],
    log,
    cmap,
    lut: lut as string[],
    kind,
    classes,
    label,
    colourSource: typeof source === "string" ? source : "",
    colourDefinedInPrior: optionalBool(m.colour_defined_in_prior),
    climDefined: optionalBool(m.clim_defined),
    cmapDefined: optionalBool(m.cmap_defined),
    colourRule: optionalRule(m.colour_rule),
  };
}

function sameColumns(columns: unknown, names: readonly string[]): boolean {
  return Array.isArray(columns) && columns.length >= names.length && names.every((n, i) => columns[i] === n);
}

export function parseMapMeta(header: string | null): MapMeta {
  const m = parseJson(header);
  const common = parseCommon(m, [4, 0]);
  const shape = m.shape as unknown[];
  if (shape[0] !== 4 || !isInt(shape[1], 1, MAX_MAP_POINTS)) fail();
  if (!Array.isArray(m.columns) || m.columns.length !== 4 || !sameColumns(m.columns, ["x", "y", "value", "line_id"])) fail();
  if (!isInt(m.stride, 1, MAX_MAP_POINTS) || !isInt(m.n_total, 1, 1e9)) fail();
  if (m.n_total > shape[1] * m.stride || m.n_total <= (shape[1] - 1) * m.stride) fail();
  if (shape[1] * 4 * 4 > MAX_BODY_BYTES) fail();
  return { ...common, shape: [4, shape[1]], stride: m.stride, nTotal: m.n_total };
}

export function parseSectionMeta(header: string | null): SectionMeta {
  const m = parseJson(header);
  const common = parseCommon(m, [0, 0]);
  const shape = m.shape as unknown[];
  const nLayers = m.n_layers;
  if (!isInt(shape[0], 1, MAX_SECTION_SOUNDINGS) || !isInt(nLayers, 1, MAX_SECTION_LAYERS) || shape[1] !== 3 + nLayers) fail();
  if (!sameColumns(m.columns, ["distance", "elevation", "sounding_index"])) fail();
  if (!isInt(m.line, -1e12, 1e12)) fail();
  const { z, zSource } = parseDepths(m, nLayers);
  if (shape[0] * shape[1] * 4 > MAX_BODY_BYTES) fail();
  return { ...common, ...parsePriorRef(m), shape: [shape[0], shape[1]], line: m.line, nLayers, z, zSource };
}

const MAX_PATH_CHARS = 4096;

/** `prior_file` and `prior_found_by`; absent (an older server) reads as null, anything malformed is an error. */
export function parsePriorRef(m: Record<string, unknown>): PriorRef {
  const file = m.prior_file;
  const by = m.prior_found_by;
  if (file !== undefined && file !== null && (typeof file !== "string" || file.length > MAX_PATH_CHARS)) fail();
  if (by !== undefined && by !== null && by !== "reference" && by !== "name") fail();
  return { priorFile: typeof file === "string" ? plainText(file) : null, priorFoundBy: by === "reference" || by === "name" ? by : null };
}

/** Layer depths `z` and their source, shared by the section, the profile and the explore region headers. */
export function parseDepths(m: Record<string, unknown>, nLayers: number): { z: number[] | null; zSource: "prior" | "none" } {
  let z: number[] | null = null;
  if (m.z !== null && m.z !== undefined) {
    if (!Array.isArray(m.z) || m.z.length !== nLayers) fail();
    for (const v of m.z) if (typeof v !== "number" || !Number.isFinite(v)) fail();
    z = m.z as number[];
  }
  if (m.z_source !== undefined && m.z_source !== "prior" && m.z_source !== "none") fail();
  if (z !== null && m.z_source === "none") fail();
  return { z, zSource: z === null ? "none" : "prior" };
}

export const PROFILE_COLUMNS = ["distance", "x", "y", "elevation", "sounding_index", "offset", "line_id"] as const;
const MAX_COORDINATE = 1e9;
/** The route's limits (2..200 vertices; the buffer at most 1e7 m). */
export const MAX_PROFILE_VERTICES = 200;
const MAX_PROFILE_BUFFER = 1e7;

export function parseProfileMeta(header: string | null): ProfileMeta {
  const m = parseJson(header);
  const common = parseCommon(m, [0, 0]);
  const shape = m.shape as unknown[];
  const nLayers = m.n_layers;
  // n = 0 is the empty state (no sounding within the buffer), not an error
  const columns = m.columns;
  if (!Array.isArray(columns) || columns.length !== PROFILE_COLUMNS.length || !sameColumns(columns, PROFILE_COLUMNS)) fail();
  if (!isInt(shape[0], 0, MAX_SECTION_SOUNDINGS) || !isInt(nLayers, 1, MAX_SECTION_LAYERS) || shape[1] !== PROFILE_COLUMNS.length + nLayers) fail();
  const o = m.origin;
  if (!Array.isArray(o) || o.length !== 2) fail();
  for (const v of o) if (typeof v !== "number" || !Number.isFinite(v) || Math.abs(v) > MAX_COORDINATE) fail();
  const origin: [number, number] = [o[0] as number, o[1] as number];
  const { z, zSource } = parseDepths(m, nLayers);
  const { buffer, polyline_length: length, n_vertices: vertices } = m;
  if (typeof buffer !== "number" || !Number.isFinite(buffer) || !(buffer > 0) || buffer > MAX_PROFILE_BUFFER) fail();
  if (typeof length !== "number" || !Number.isFinite(length) || length < 0) fail();
  if (!isInt(vertices, 2, MAX_PROFILE_VERTICES)) fail();
  if (shape[0] * shape[1] * 4 > MAX_BODY_BYTES) fail();
  return {
    ...common,
    ...parsePriorRef(m),
    shape: [shape[0], shape[1]],
    origin,
    nLayers,
    z,
    zSource,
    buffer,
    polylineLength: length,
    nVertices: vertices,
  };
}

export const SOUNDING_BLOCKS = ["d_obs", "d_std", "d_pred", "models", "post_median", "post_std", "z", "post_logmean", "post_logstd", "post_mode", "post_entropy", "post_p", "d_prior"] as const;
export type SoundingBlockName = (typeof SOUNDING_BLOCKS)[number];
/** 1: `[G]` or `[L]`; 2: `[nr, G]` or `[nr, L]`. */
const BLOCK_RANK: Record<SoundingBlockName, 1 | 2> = { d_obs: 1, d_std: 1, d_pred: 2, models: 2, post_median: 1, post_std: 1, z: 1, post_logmean: 1, post_logstd: 1, post_mode: 1, post_entropy: 1, post_p: 2, d_prior: 2 };
const NOISE_SOURCES = ["d_std", "Cd", "none"] as const;
export type NoiseSource = (typeof NOISE_SOURCES)[number];
const LOG_BASES = ["e", "10", "unknown"] as const;
/** Base of `LogStd` (the library writes decades: "10"); `LogMean` is always the geometric mean in model units. */
export type LogBase = (typeof LOG_BASES)[number];

export interface SoundingBlock {
  readonly name: SoundingBlockName;
  /** In float32 elements from the start of the body. */
  readonly offset: number;
  readonly shape: readonly number[];
}

export interface SoundingMeta {
  /** `[total float32 elements]`, so the generic body reader applies. */
  readonly shape: readonly [number];
  readonly blocks: readonly SoundingBlock[];
  readonly index: number;
  readonly model: number;
  readonly label: string;
  readonly dataFound: boolean;
  readonly priorFound: boolean;
  readonly hasStats: boolean;
  /** `post_logmean` (geometric mean, model units) and `post_logstd` (std of log, base `logBase`) are present. */
  readonly hasLogStats: boolean;
  readonly logBase: LogBase;
  /** Discrete models: `models` holds class ids and `post_mode`, `post_entropy`, `post_p` replace the continuous statistics. */
  readonly kind: "continuous" | "categorical";
  readonly classes: readonly ClassInfo[] | null;
  readonly noiseSource: NoiseSource;
  /** Rows of `d_pred` and `models` (0 when the PRIOR could not supply them). */
  readonly nrReturned: number;
  /** Rows of `d_prior` (random PRIOR data curves); 0 when there is none (block absent). */
  readonly nrPriorReturned: number;
  readonly priorSampleSeed: number | null;
  readonly priorSampleSource: "random" | null;
  /** The colour scale the server used for this model (read-only information; undefined when the server did not send it). */
  readonly clim?: readonly [number, number];
  readonly log?: boolean;
  readonly cmap?: string;
  readonly colourSource?: string;
  readonly colourDefinedInPrior?: boolean;
  readonly climDefined?: boolean;
  readonly cmapDefined?: boolean;
  /** Which rule chose the scale: `prior_attrs` | `library_default` | `prior_values` | `data_range` (undefined: not said). */
  readonly colourRule?: string;
  readonly nGates: number;
  readonly nLayers: number;
  /** Gate positions (length G) or null: the library plots against the data number. */
  readonly gates: readonly number[] | null;
  /** Scalars of the sounding; null when absent. */
  readonly ev: number | null;
  readonly chi2: number | null;
  readonly t: number | null;
  readonly nUnique: number | null;
  readonly x: number | null;
  readonly y: number | null;
  readonly line: number | null;
  readonly elevation: number | null;
  /** A merged posterior (`f5_post_bin`): the 0-based flight-height interval whose posterior and prior gave the realizations. */
  readonly bin?: number | null;
  readonly nBins?: number | null;
  readonly binEdges?: readonly [number, number] | null;
  /** Set by the data browser only: the predicted and prior curves are the previous sounding's (the new ones load). */
  readonly staleCurves?: boolean;
  /**
   * The sounding was not inverted in the run that wrote the POST (meta `inverted: false`, ADR-0015): no posterior
   * blocks, `nrReturned` 0 (docs/design/inversion-rejection.md §8). Absent or false: an ordinary sounding.
   */
  readonly notInverted?: boolean;
}

/** The interval fields of a merged posterior, each only when well formed (information, never an error). */
function binFields(m: Json): Pick<SoundingMeta, "bin" | "nBins" | "binEdges"> {
  const nBins = isInt(m.n_bins, 1, 1000) ? m.n_bins : null;
  const bin = nBins !== null && isInt(m.bin, 0, nBins - 1) ? m.bin : null;
  const e = m.bin_edges;
  const binEdges =
    Array.isArray(e) && e.length === 2 && e.every((v) => typeof v === "number" && Number.isFinite(v)) ? ([e[0], e[1]] as [number, number]) : null;
  return { bin, nBins, binEdges };
}

const blockSize = (shape: readonly number[]): number => shape.reduce((a, b) => a * b, 1);

function optionalNumber(m: Json, key: string): number | null {
  const v = m[key];
  if (v === undefined || v === null) return null;
  if (typeof v !== "number" || !Number.isFinite(v)) fail();
  return v;
}

function requiredBool(m: Json, key: string): boolean {
  const v = m[key];
  if (typeof v !== "boolean") fail();
  return v;
}

/** The colour scale fields of a sounding meta, each only when well formed (never an error: they are information). */
const COLOUR_RULES = new Set(["prior_attrs", "library_default", "prior_values", "data_range", "data_percentiles"]);

/** The rule that chose a colour scale, only when it is one we know (never an error: it is information). */
function optionalRule(v: unknown): string | undefined {
  return typeof v === "string" && COLOUR_RULES.has(v) ? v : undefined;
}

function soundingColours(m: Json): Partial<Pick<SoundingMeta, "clim" | "log" | "cmap" | "colourSource" | "colourDefinedInPrior" | "climDefined" | "cmapDefined" | "colourRule">> {
  const out: { -readonly [K in keyof SoundingMeta]?: SoundingMeta[K] } = {};
  const { clim } = m;
  if (Array.isArray(clim) && clim.length === 2 && clim.every((v) => typeof v === "number" && Number.isFinite(v))) out.clim = [clim[0] as number, clim[1] as number];
  if (typeof m.log === "boolean") out.log = m.log;
  if (typeof m.cmap === "string" && m.cmap.length <= 100) out.cmap = m.cmap;
  if (typeof m.colour_source === "string" && m.colour_source.length <= MAX_LABEL_CHARS) out.colourSource = m.colour_source;
  const a = optionalBool(m.colour_defined_in_prior);
  const b = optionalBool(m.clim_defined);
  const c = optionalBool(m.cmap_defined);
  if (a !== undefined) out.colourDefinedInPrior = a;
  if (b !== undefined) out.climDefined = b;
  if (c !== undefined) out.cmapDefined = c;
  const rule = optionalRule(m.colour_rule);
  if (rule !== undefined) out.colourRule = rule;
  return out;
}

export function parseSoundingMeta(header: string | null): SoundingMeta {
  const m = parseJson(header);
  if (m.dtype !== "float32" || m.endianness !== "little" || m.order !== "C") fail();
  if (m.byteAlignment !== undefined && m.byteAlignment !== 4) fail();
  const { nr_returned: nr, n_gates: nGates, n_layers: nLayers, label, noise_source: noise } = m;
  if (!isInt(nr, 0, MAX_SOUNDING_NR) || !isInt(nGates, 0, MAX_SOUNDING_DIM) || !isInt(nLayers, 0, MAX_SOUNDING_DIM)) fail();
  if (!isInt(m.index, 0, 2e9)) fail();
  if (m.model !== undefined && !isInt(m.model, 1, 99)) fail();
  if (typeof label !== "string" || label.length > MAX_LABEL_CHARS) fail();
  if (typeof noise !== "string" || !(NOISE_SOURCES as readonly string[]).includes(noise)) fail();
  const dataFound = requiredBool(m, "data_found");
  const priorFound = requiredBool(m, "prior_found");
  const hasStats = requiredBool(m, "has_stats");
  const hasLogStats = requiredBool(m, "has_log_stats");
  const { kind, classes } = parseKind(m);
  const logBase = m.log_base;
  if (typeof logBase !== "string" || !(LOG_BASES as readonly string[]).includes(logBase)) fail();
  const line = optionalNumber(m, "line");
  if (line !== null && !Number.isSafeInteger(line)) fail();
  let gates: number[] | null = null;
  if (m.gates !== null && m.gates !== undefined) {
    if (!Array.isArray(m.gates) || m.gates.length !== nGates) fail();
    for (const v of m.gates) if (typeof v !== "number" || !Number.isFinite(v)) fail();
    gates = m.gates as number[];
  }

  const raw = m.blocks;
  if (!Array.isArray(raw) || raw.length > SOUNDING_BLOCKS.length) fail();
  const blocks: SoundingBlock[] = [];
  const seen = new Set<string>();
  for (const b of raw as unknown[]) {
    if (!isObject(b)) fail();
    const name = b.name;
    if (typeof name !== "string" || !(SOUNDING_BLOCKS as readonly string[]).includes(name) || seen.has(name)) fail();
    seen.add(name);
    const rank = BLOCK_RANK[name as SoundingBlockName];
    const shape = b.shape;
    if (!Array.isArray(shape) || shape.length !== rank) fail();
    shape.forEach((d: unknown, k) => {
      if (!isInt(d, 1, rank === 2 && k === 0 ? MAX_SOUNDING_NR : MAX_SOUNDING_DIM)) fail();
    });
    if (!isInt(b.offset, 0, MAX_BODY_BYTES / 4)) fail();
    blocks.push({ name: name as SoundingBlockName, offset: b.offset, shape: shape as number[] });
  }
  // Every block must agree with the scalars: G gates, L layers, nr realizations.
  const gatesOf = (n: SoundingBlockName): boolean => n === "d_obs" || n === "d_std" || n === "d_pred" || n === "d_prior";
  // The random prior sample: a missing field means "none"; rows must match `nr_prior_returned` and 0 rows has no block.
  const nrPrior = m.nr_prior_returned === undefined ? 0 : m.nr_prior_returned;
  if (!isInt(nrPrior, 0, MAX_SOUNDING_NR)) fail();
  if (m.prior_sample_seed !== undefined && m.prior_sample_seed !== null && !isInt(m.prior_sample_seed, 0, 2 ** 53 - 1)) fail();
  if (m.prior_sample_source !== undefined && m.prior_sample_source !== null && m.prior_sample_source !== "random") fail();
  for (const b of blocks) {
    const cols = b.shape[b.shape.length - 1] as number;
    if (cols !== (gatesOf(b.name) ? nGates : nLayers)) fail();
    if (b.name === "d_prior") {
      if (b.shape[0] !== nrPrior) fail();
    } else if (b.shape.length === 2 && b.name !== "post_p" && b.shape[0] !== nr) fail();
    if (b.name === "post_p" && b.shape[0] !== (classes?.length ?? -1)) fail(); // one row per class
  }
  if ((nrPrior > 0) !== seen.has("d_prior")) fail();
  // Discrete: mode and entropy come together, P may be missing, and no continuous statistics; continuous: none of them.
  const discrete = ["post_mode", "post_entropy", "post_p"].some((n) => seen.has(n));
  if (seen.has("post_mode") !== seen.has("post_entropy") || (seen.has("post_p") && !seen.has("post_mode"))) fail();
  if (discrete && kind !== "categorical") fail();
  if (kind === "categorical" && ["post_median", "post_std", "post_logmean", "post_logstd"].some((n) => seen.has(n))) fail();
  // The two log blocks come together, and exactly when the meta says so.
  if (seen.has("post_logmean") !== seen.has("post_logstd") || seen.has("post_logmean") !== hasLogStats) fail();
  // No overlap, nothing past the announced body, no gaps at the end: total = end of the last block.
  const sorted = [...blocks].sort((a, b) => a.offset - b.offset);
  let end = 0;
  for (const b of sorted) {
    if (b.offset < end) fail();
    end = b.offset + blockSize(b.shape);
  }
  if (end * 4 > MAX_BODY_BYTES) fail();
  return {
    shape: [end],
    blocks,
    index: m.index,
    model: typeof m.model === "number" ? m.model : 1,
    label,
    dataFound,
    priorFound,
    hasStats,
    hasLogStats,
    logBase: logBase as LogBase,
    kind,
    classes,
    noiseSource: noise as NoiseSource,
    nrReturned: nr,
    nrPriorReturned: nrPrior,
    priorSampleSeed: typeof m.prior_sample_seed === "number" ? m.prior_sample_seed : null,
    priorSampleSource: m.prior_sample_source === "random" ? "random" : null,
    ...soundingColours(m),
    nGates,
    nLayers,
    gates,
    ev: optionalNumber(m, "EV"),
    chi2: optionalNumber(m, "CHI2"),
    t: optionalNumber(m, "T"),
    nUnique: optionalNumber(m, "N_UNIQUE"),
    x: optionalNumber(m, "x"),
    y: optionalNumber(m, "y"),
    line,
    elevation: optionalNumber(m, "elevation"),
    ...binFields(m),
    ...(m.inverted === false ? { notInverted: true } : {}),
  };
}

/** Exact byte length the header announces; the body must match it. */
export const bodyBytes = (shape: readonly number[]): number => shape.reduce((a, b) => a * b, 1) * 4;

// ---- decoding --------------------------------------------------------------------------------------

const HOST_LITTLE = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;

/** Float32 view of little-endian bytes (a copy that swaps bytes on a big-endian host). */
export function floats(buffer: ArrayBuffer): Float32Array {
  if (buffer.byteLength % 4 !== 0) throw new ArrayError("body");
  if (HOST_LITTLE) return new Float32Array(buffer);
  const view = new DataView(buffer);
  const out = new Float32Array(buffer.byteLength / 4);
  for (let i = 0; i < out.length; i++) out[i] = view.getFloat32(4 * i, true);
  return out;
}

export interface MapArray {
  readonly meta: MapMeta;
  /** Number of points M. */
  readonly n: number;
  /** Absolute UTM metres in float32 (subtract an origin before use as WebGL coordinates). */
  readonly x: Float32Array;
  readonly y: Float32Array;
  readonly value: Float32Array;
  /** LINE of each point; NaN when the file has no LINE. */
  readonly line: Float32Array;
}

export function decodeMap(meta: MapMeta, buffer: ArrayBuffer): MapArray {
  if (buffer.byteLength !== bodyBytes(meta.shape)) throw new ArrayError("body");
  const all = floats(buffer);
  const n = meta.shape[1];
  return {
    meta,
    n,
    x: all.subarray(0, n),
    y: all.subarray(n, 2 * n),
    value: all.subarray(2 * n, 3 * n),
    line: all.subarray(3 * n, 4 * n),
  };
}

export interface SectionArray {
  readonly meta: SectionMeta;
  /** Number of soundings n (columns of the section). */
  readonly n: number;
  readonly nLayers: number;
  /** Cumulative metres along the line, per sounding. */
  readonly distance: Float32Array;
  readonly elevation: Float32Array;
  /** File index of each sounding (the selection's `focus`). */
  readonly soundingIndex: Float32Array;
  /** Value of layer `layer` of sounding `i` (row-major body). */
  layerValue(i: number, layer: number): number;
}

export function decodeSection(meta: SectionMeta, buffer: ArrayBuffer): SectionArray {
  if (buffer.byteLength !== bodyBytes(meta.shape)) throw new ArrayError("body");
  const all = floats(buffer);
  const [n, width] = meta.shape;
  const distance = new Float32Array(n);
  const elevation = new Float32Array(n);
  const soundingIndex = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    distance[i] = all[i * width] as number;
    elevation[i] = all[i * width + 1] as number;
    soundingIndex[i] = all[i * width + 2] as number;
  }
  return {
    meta,
    n,
    nLayers: meta.nLayers,
    distance,
    elevation,
    soundingIndex,
    layerValue: (i, layer) => (all[i * width + 3 + layer] as number),
  };
}

/**
 * The soundings within the buffer of a drawn polyline, in the route's order (by `distance`, ties by sounding index).
 * Same per-sounding fields as `SectionArray` plus the position and the offset; `meta` has no `line`.
 */
export interface ProfileArray {
  readonly meta: ProfileMeta;
  /** Number of soundings n (0: none within the buffer). */
  readonly n: number;
  readonly nLayers: number;
  /** Chainage (m) of each sounding's projection onto the polyline. */
  readonly distance: Float32Array;
  /** Easting and northing RELATIVE to `origin` (m, float32 keeps centimetres): absolute = origin + value (`absX`, `absY`). */
  readonly x: Float32Array;
  readonly y: Float32Array;
  /** Absolute UTM metres of the zero of `x, y` (float64, `meta.origin`). */
  readonly origin: readonly [number, number];
  /** m; NaN where the file has none. */
  readonly elevation: Float32Array;
  /** File index of each sounding (the selection's `focus`). */
  readonly soundingIndex: Float32Array;
  /** Distance (m) from the sounding to the polyline (its closest segment). */
  readonly offset: Float32Array;
  /** LINE of each sounding; NaN when the file has no LINE. */
  readonly lineId: Float32Array;
  /** Absolute easting / northing (m) of row `i`. */
  absX(i: number): number;
  absY(i: number): number;
  /** LINE id of row `i`, or null when unknown. */
  lineOf(i: number): number | null;
  layerValue(i: number, layer: number): number;
}

/** What the section view draws: a flight line or a drawn profile. */
export type SectionSource = SectionArray | ProfileArray;

export const isProfileArray = (s: SectionSource): s is ProfileArray => "offset" in s;

export function decodeProfile(meta: ProfileMeta, buffer: ArrayBuffer): ProfileArray {
  if (buffer.byteLength !== bodyBytes(meta.shape)) throw new ArrayError("body");
  const all = floats(buffer);
  const [n, width] = meta.shape;
  const column = (c: number): Float32Array => {
    const out = new Float32Array(n);
    for (let i = 0; i < n; i++) out[i] = all[i * width + c] as number;
    return out;
  };
  const soundingIndex = column(4);
  for (let i = 0; i < n; i++) {
    const v = soundingIndex[i] as number;
    if (!Number.isInteger(v) || v < 0) throw new ArrayError("body");
  }
  const x = column(1);
  const y = column(2);
  const lineId = column(6);
  const [ox, oy] = meta.origin;
  const first = PROFILE_COLUMNS.length;
  return {
    meta,
    n,
    nLayers: meta.nLayers,
    distance: column(0),
    x,
    y,
    origin: meta.origin,
    elevation: column(3),
    soundingIndex,
    offset: column(5),
    lineId,
    absX: (i) => ox + (x[i] as number),
    absY: (i) => oy + (y[i] as number),
    lineOf: (i) => {
      const v = lineId[i];
      return v !== undefined && Number.isFinite(v) ? v : null;
    },
    layerValue: (i, layer) => (all[i * width + first + layer] as number),
  };
}

/**
 * Body and `X-Array-Meta` of `POST explore/profile`: float32 LE `[n, 6 + L]` (`distance, x, y, elevation,
 * sounding_index, offset`, then the L layer values). `n = 0` parses (the empty state). Anything malformed is an
 * `ArrayError` ("meta" for the header, "body" for the bytes).
 */
export function parseProfile(body: ArrayBuffer, metaHeader: string): ProfileArray {
  return decodeProfile(parseProfileMeta(metaHeader), body);
}

/** POSTs the polyline and reads the profile (the body is never read past the size the header announces). */
export async function fetchProfile(request: ProfileRequest, signal?: AbortSignal): Promise<ProfileArray> {
  let response: Response;
  try {
    response = await globalThis.fetch(PROFILE_URL, {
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
  const meta = parseProfileMeta(response.headers.get("X-Array-Meta"));
  return decodeProfile(meta, await readExactly(response, bodyBytes(meta.shape)));
}

export interface SoundingData {
  readonly meta: SoundingMeta;
  /** Observed data and its standard deviation `[G]`; null when the DATA file or the noise is missing. */
  readonly dObs: Float32Array | null;
  readonly dStd: Float32Array | null;
  /** Posterior statistics `[L]` (NaN-filled when the file has none: see `meta.hasStats`) and layer depths. */
  readonly postMedian: Float32Array | null;
  readonly postStd: Float32Array | null;
  readonly z: Float32Array | null;
  /** Geometric mean of the posterior in model units (`LogMean`) and std of its log (`LogStd`, base `meta.logBase`) `[L]`. */
  readonly logMean: Float32Array | null;
  readonly logStd: Float32Array | null;
  /** Discrete models: class id of the most probable class and the entropy (0..1) per layer `[L]`; P is flat `[C * L]`. */
  readonly postMode: Float32Array | null;
  readonly postEntropy: Float32Array | null;
  readonly postP: Float32Array | null;
  /** Realizations returned (rows of `d_pred` and `models`). */
  readonly nr: number;
  /** Flat row-major `[nr * G]` and `[nr * L]`; null when absent. Row access is a subarray view. */
  readonly dPred: Float32Array | null;
  readonly models: Float32Array | null;
  /** Random PRIOR data curves, flat `[nrPrior * G]` (null when there is none); the library draws them as "d_prior". */
  readonly dPrior: Float32Array | null;
  readonly nrPrior: number;
  dPriorRow(i: number): Float32Array;
  /** Probability of the class with index `c` (position in `meta.classes`) over the layers, a view `[L]`. */
  postPRow(c: number): Float32Array;
  dPredRow(i: number): Float32Array;
  modelRow(i: number): Float32Array;
}

export function decodeSounding(meta: SoundingMeta, buffer: ArrayBuffer): SoundingData {
  if (buffer.byteLength !== bodyBytes(meta.shape)) throw new ArrayError("body");
  const all = floats(buffer);
  const view = (name: SoundingBlockName): Float32Array | null => {
    const b = meta.blocks.find((x) => x.name === name);
    return b === undefined ? null : all.subarray(b.offset, b.offset + blockSize(b.shape));
  };
  const dPred = view("d_pred");
  const postP = view("post_p");
  const models = view("models");
  const dPrior = view("d_prior");
  const row = (flat: Float32Array | null, width: number, i: number): Float32Array => {
    if (flat === null || !Number.isInteger(i) || i < 0 || i >= meta.nrReturned) throw new RangeError("no such realization");
    return flat.subarray(i * width, (i + 1) * width);
  };
  return {
    meta,
    dObs: view("d_obs"),
    dStd: view("d_std"),
    postMedian: view("post_median"),
    postStd: view("post_std"),
    z: view("z"),
    logMean: view("post_logmean"),
    logStd: view("post_logstd"),
    postMode: view("post_mode"),
    postEntropy: view("post_entropy"),
    postP,
    nr: meta.nrReturned,
    dPred,
    models,
    dPrior,
    nrPrior: meta.nrPriorReturned,
    dPriorRow: (i) => {
      if (dPrior === null || !Number.isInteger(i) || i < 0 || i >= meta.nrPriorReturned) throw new RangeError("no such prior curve");
      return dPrior.subarray(i * meta.nGates, (i + 1) * meta.nGates);
    },
    postPRow: (c) => {
      const n = meta.classes?.length ?? 0;
      if (postP === null || !Number.isInteger(c) || c < 0 || c >= n) throw new RangeError("no such class");
      return postP.subarray(c * meta.nLayers, (c + 1) * meta.nLayers);
    },
    dPredRow: (i) => row(dPred, meta.nGates, i),
    modelRow: (i) => row(models, meta.nLayers, i),
  };
}

// ---- fetching --------------------------------------------------------------------------------------

/** Reads at most `expected` bytes; any more (or fewer) is an error. */
export async function readExactly(response: Response, expected: number): Promise<ArrayBuffer> {
  if (expected > MAX_BODY_BYTES) throw new ArrayError("body");
  const out = new Uint8Array(expected);
  const reader = response.body?.getReader();
  if (reader === undefined) {
    if (expected === 0) return out.buffer; // no blocks at all: an empty body has no stream
    throw new ArrayError("body");
  }
  let filled = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (filled + value.byteLength > expected) {
        await reader.cancel().catch(() => undefined);
        throw new ArrayError("body");
      }
      out.set(value, filled);
      filled += value.byteLength;
    }
  } catch (e) {
    if (e instanceof ArrayError) throw e;
    throw wrapFetchError(e);
  }
  if (filled !== expected) throw new ArrayError("body");
  return out.buffer;
}

export function wrapFetchError(e: unknown): ArrayError {
  if (e instanceof ArrayError) return e;
  if (e instanceof DOMException && e.name === "AbortError") return new ArrayError("aborted");
  return new ArrayError("network");
}

export async function fetchRaw<M extends { shape: readonly number[] }>(
  url: string,
  parse: (header: string | null) => M,
  signal: AbortSignal | undefined,
): Promise<{ meta: M; buffer: ArrayBuffer }> {
  let response: Response;
  try {
    response = await globalThis.fetch(url, { signal, cache: "no-store", headers: { Accept: "application/octet-stream" } });
  } catch (e) {
    throw wrapFetchError(e);
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw new ArrayError("status", response.status);
  }
  const meta = parse(response.headers.get("X-Array-Meta"));
  const buffer = await readExactly(response, bodyBytes(meta.shape));
  return { meta, buffer };
}

export async function fetchMap(path: string, selector: MapSelector, signal?: AbortSignal): Promise<MapArray> {
  const { meta, buffer } = await fetchRaw(mapUrl(path, selector), parseMapMeta, signal);
  return decodeMap(meta, buffer);
}

/** `classId` is required for stat "P" of a discrete model (the signal stays in its place for existing callers). */
export async function fetchSection(
  path: string,
  line: number,
  model: number,
  stat: string,
  signal?: AbortSignal,
  classId?: number,
): Promise<SectionArray> {
  const { meta, buffer } = await fetchRaw(sectionUrl(path, line, model, stat, classId), parseSectionMeta, signal);
  return decodeSection(meta, buffer);
}

export async function fetchSounding(path: string, req: SoundingRequest, signal?: AbortSignal): Promise<SoundingData> {
  const { meta, buffer } = await fetchRaw(soundingUrl(path, req), parseSoundingMeta, signal);
  return decodeSounding(meta, buffer);
}

/**
 * The map of a finished job: a `query` job's probability map, or with `percentile` one column of a `percentile` job
 * (every column carries the job's shared `clim`, so swapping columns never rescales; docs/design/ask.md §4.3).
 */
export async function fetchJobMap(jobId: string, signal?: AbortSignal, percentile?: number): Promise<MapArray> {
  const { meta, buffer } = await fetchRaw(jobMapUrl(jobId, percentile), parseMapMeta, signal);
  return decodeMap(meta, buffer);
}

// ---- region mask and outline of a decision job -------------------------------------------------------

/** Mask over the FILE soundings (never decimated): `mask[i] === 1` for sounding i in the region. */
export interface JobMask {
  readonly mask: Uint8Array;
  readonly n: number;
  readonly nTrue: number;
}

export const MAX_MASK_POINTS = 50_000_000;

export function parseMaskMeta(header: string | null): { n: number; nTrue: number } {
  const m = parseJson(header);
  if (m.dtype !== "uint8" || m.order !== "C") fail();
  if (m.endianness !== undefined && m.endianness !== "little") fail();
  if (m.byteAlignment !== undefined && m.byteAlignment !== 1) fail();
  const shape = m.shape;
  if (!Array.isArray(shape) || shape.length !== 1 || !isInt(shape[0], 1, MAX_MASK_POINTS)) fail();
  const n = shape[0];
  if (!isInt(m.n_true, 0, n) || m.stride !== 1) fail(); // always the file index space
  if (m.n_total !== undefined && m.n_total !== n) fail();
  return { n, nTrue: m.n_true };
}

export async function fetchJobMask(jobId: string, signal?: AbortSignal): Promise<JobMask> {
  const url = jobMaskUrl(jobId);
  let response: Response;
  try {
    response = await globalThis.fetch(url, { signal, cache: "no-store", headers: { Accept: "application/octet-stream" } });
  } catch (e) {
    throw wrapFetchError(e);
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw new ArrayError("status", response.status);
  }
  const { n, nTrue } = parseMaskMeta(response.headers.get("X-Array-Meta"));
  const mask = new Uint8Array(await readExactly(response, n));
  let ones = 0;
  for (let i = 0; i < n; i++) {
    const v = mask[i] as number;
    if (v > 1) throw new ArrayError("body"); // a mask holds 0 and 1 only
    ones += v;
  }
  if (ones !== nTrue) throw new ArrayError("body");
  return { mask, n, nTrue };
}

/** Rings of the region outline: exterior first, then holes; closed; `[x, y]` in absolute UTM metres. */
export interface JobPolygon {
  readonly rings: number[][][];
}

export const MAX_POLYGON_VERTICES = 5_000;
const MAX_POLYGON_RINGS = 1_000;
const MAX_POLYGON_CHARS = 4 * 1024 * 1024;

export function parsePolygon(text: string): JobPolygon {
  if (text.length > MAX_POLYGON_CHARS) throw new ArrayError("body");
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new ArrayError("body");
  }
  if (!isObject(raw) || !Array.isArray(raw.rings) || raw.rings.length < 1 || raw.rings.length > MAX_POLYGON_RINGS) throw new ArrayError("body");
  if (raw.n_vertices !== undefined && !isInt(raw.n_vertices, 0, 1e9)) throw new ArrayError("body");
  let total = 0;
  const rings: number[][][] = [];
  for (const ring of raw.rings as unknown[]) {
    if (!Array.isArray(ring) || ring.length < 3) throw new ArrayError("body");
    total += ring.length;
    if (total > MAX_POLYGON_VERTICES) throw new ArrayError("body");
    const out: number[][] = [];
    for (const p of ring as unknown[]) {
      if (!Array.isArray(p) || p.length !== 2) throw new ArrayError("body");
      const [x, y] = p as unknown[];
      if (typeof x !== "number" || typeof y !== "number" || !Number.isFinite(x) || !Number.isFinite(y)) throw new ArrayError("body");
      out.push([x, y]);
    }
    rings.push(out);
  }
  return { rings };
}

export async function fetchJobPolygon(jobId: string, signal?: AbortSignal): Promise<JobPolygon> {
  const url = jobPolygonUrl(jobId);
  let response: Response;
  try {
    response = await globalThis.fetch(url, { signal, cache: "no-store", headers: { Accept: "application/json" } });
  } catch (e) {
    throw wrapFetchError(e);
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw new ArrayError("status", response.status);
  }
  let text: string;
  try {
    text = await response.text();
  } catch (e) {
    throw wrapFetchError(e);
  }
  return parsePolygon(text);
}

export async function fetchSummary(path: string, signal?: AbortSignal): Promise<ExploreSummary> {
  try {
    const { data, response } = await api.GET(SUMMARY_URL, { params: { query: { path } }, signal });
    if (!response.ok || data === undefined) throw new ArrayError("status", response.status);
    return data;
  } catch (e) {
    throw wrapFetchError(e);
  }
}

/** Column of the section (in the array's own row order) whose sounding is the file index `fileIndex`, or -1. */
export function sectionColumnOf(section: SectionSource, fileIndex: number | null): number {
  if (fileIndex === null) return -1;
  for (let i = 0; i < section.n; i++) if (section.soundingIndex[i] === fileIndex) return i;
  return -1;
}
