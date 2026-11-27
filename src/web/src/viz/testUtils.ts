// Test support for the viz layer (not imported by product code): synthetic bodies and headers in the
// backend's format, and stubs for canvas contexts and WebGL2 (jsdom has neither).
import { vi } from "vitest";
import classFixture from "./fixtures/classColours.json";
import type { ClassInfo, MapArray, ProfileArray, SectionArray, SoundingData } from "./arrays";
import { decodeMap, decodeSection, decodeSounding, parseMapMeta, parseProfile, parseSectionMeta, parseSoundingMeta } from "./arrays";
import { parseExploreRegion, type ExploreRegion } from "./exploreRegion";
import { parseRegionData, parseRegionPosterior, type RegionData, type RegionPosterior } from "./regionData";

export function rampLut(): string[] {
  const h = (n: number): string => n.toString(16).padStart(2, "0");
  return Array.from({ length: 256 }, (_, i) => `#${h(i)}${h(255 - i)}${h((7 * i) % 256)}`);
}

/** Categorical colours of the examples of the backend report (8 classes, ids 1..8). */
export const CLASS_LUT: string[] = classFixture.lut;
export const CLASSES: ClassInfo[] = CLASS_LUT.map((colour, i) => ({ id: i + 1, name: classFixture.names[i] as string, colour }));
/** `#rrggbb` of a number (tests use this instead of colour literals). */
export const hexColour = (n: number): string => `#${n.toString(16).padStart(6, "0")}`;

export interface ColourSourceSpec {
  /** The backend's `colour_source` text; with `climDefined`/`cmapDefined` the flags of the PRIOR attributes are sent too. */
  colourSource?: string;
  climDefined?: boolean;
  cmapDefined?: boolean;
  /** The backend's `colour_rule` (`prior_attrs` | `library_default` | `prior_values` | `data_range`). */
  colourRule?: string;
}

/** `colour_defined_in_prior`, `clim_defined`, `cmap_defined` as the backend sends them (nothing when the spec leaves them out). */
export function colourFlags(spec: ColourSourceSpec): Record<string, unknown> {
  const rule = spec.colourRule === undefined ? {} : { colour_rule: spec.colourRule };
  if (spec.climDefined === undefined && spec.cmapDefined === undefined) return rule;
  return {
    ...rule,
    colour_defined_in_prior: spec.climDefined === true || spec.cmapDefined === true,
    clim_defined: spec.climDefined === true,
    cmap_defined: spec.cmapDefined === true,
  };
}

export interface CategoricalSpec {
  /** Categorical: `lut` has one colour per entry (default CLASS_LUT) and `clim` the class range. */
  classes?: ClassInfo[];
  lut?: string[];
}

export interface MapSpec extends CategoricalSpec, ColourSourceSpec {
  x: number[];
  y: number[];
  value: number[];
  line: number[];
  stride?: number;
  nTotal?: number;
  clim?: [number, number];
  log?: boolean;
  label?: string;
  /** The `cmap` name (default "ramp"); a continuous map with `lut` uses that LUT instead of `rampLut()`. */
  cmap?: string;
}

export function floatBytes(values: ArrayLike<number>): ArrayBuffer {
  const f = new Float32Array(values.length);
  for (let i = 0; i < values.length; i++) f[i] = values[i] as number;
  return f.buffer;
}

export function mapMetaJson(spec: MapSpec): Record<string, unknown> {
  const n = spec.x.length;
  const stride = spec.stride ?? 1;
  return {
    dtype: "float32",
    endianness: "little",
    order: "C",
    byteAlignment: 4,
    shape: [4, n],
    columns: ["x", "y", "value", "line_id"],
    clim: spec.clim ?? [1, 100],
    log: spec.log ?? false,
    cmap: spec.cmap ?? "ramp",
    lut: spec.classes ? (spec.lut ?? CLASS_LUT) : (spec.lut ?? rampLut()),
    kind: spec.classes ? "categorical" : "continuous",
    classes: spec.classes ?? null,
    label: spec.label ?? "test value",
    colour_source: spec.colourSource ?? "test",
    ...colourFlags(spec),
    stride,
    n_total: spec.nTotal ?? n * stride,
  };
}

export function mapBody(spec: MapSpec): ArrayBuffer {
  return floatBytes([...spec.x, ...spec.y, ...spec.value, ...spec.line]);
}

export function makeMap(spec: MapSpec): MapArray {
  return decodeMap(parseMapMeta(JSON.stringify(mapMetaJson(spec))), mapBody(spec));
}

export interface SectionSpec extends CategoricalSpec, ColourSourceSpec {
  distance: number[];
  elevation?: number[];
  soundingIndex: number[];
  /** `[sounding][layer]` */
  values: number[][];
  line?: number;
  z?: number[] | null;
  clim?: [number, number];
  log?: boolean;
}

export function sectionMetaJson(spec: SectionSpec): Record<string, unknown> {
  const n = spec.distance.length;
  const layers = (spec.values[0] ?? []).length;
  return {
    dtype: "float32",
    endianness: "little",
    order: "C",
    byteAlignment: 4,
    shape: [n, 3 + layers],
    columns: ["distance", "elevation", "sounding_index"],
    clim: spec.clim ?? [1, 100],
    log: spec.log ?? false,
    cmap: "ramp",
    lut: spec.classes ? (spec.lut ?? CLASS_LUT) : rampLut(),
    kind: spec.classes ? "categorical" : "continuous",
    classes: spec.classes ?? null,
    label: "M1 Median, line 7",
    colour_source: spec.colourSource ?? "test",
    ...colourFlags(spec),
    line: spec.line ?? 7,
    n_layers: layers,
    z: spec.z === undefined ? null : spec.z,
    z_source: spec.z ? "prior" : "none",
  };
}

export function sectionBody(spec: SectionSpec): ArrayBuffer {
  const rows: number[] = [];
  spec.distance.forEach((d, i) => {
    rows.push(d, spec.elevation?.[i] ?? Number.NaN, spec.soundingIndex[i] as number, ...(spec.values[i] as number[]));
  });
  return floatBytes(rows);
}

export function makeSection(spec: SectionSpec): SectionArray {
  return decodeSection(parseSectionMeta(JSON.stringify(sectionMetaJson(spec))), sectionBody(spec));
}

export interface ProfileSpec extends CategoricalSpec, ColourSourceSpec {
  distance: number[];
  /** ABSOLUTE easting / northing (m); the body carries them relative to `origin`. */
  x?: number[];
  y?: number[];
  /** Default [600000, 6100000]. */
  origin?: [number, number];
  /** LINE of each sounding; default NaN (no LINE in the file). */
  lineId?: number[];
  priorFile?: string | null;
  priorFoundBy?: "reference" | "name" | null;
  elevation?: number[];
  soundingIndex: number[];
  offset?: number[];
  /** `[sounding][layer]` */
  values: number[][];
  /** Layers when there is no sounding (n = 0). */
  nLayers?: number;
  z?: number[] | null;
  clim?: [number, number];
  log?: boolean;
  buffer?: number;
  polylineLength?: number;
  nVertices?: number;
  label?: string;
}

const PROFILE_ORIGIN: [number, number] = [600000, 6100000];

/** `X-Array-Meta` of `POST explore/profile` as the backend's `ProfileMeta` sends it. */
export function profileMetaJson(spec: ProfileSpec): Record<string, unknown> {
  const n = spec.distance.length;
  const layers = spec.values[0]?.length ?? spec.nLayers ?? 1;
  const columns = ["distance", "x", "y", "elevation", "sounding_index", "offset", "line_id"];
  const current = { origin: spec.origin ?? PROFILE_ORIGIN, prior_file: spec.priorFile ?? null, prior_found_by: spec.priorFoundBy ?? null };
  return {
    dtype: "float32",
    endianness: "little",
    order: "C",
    byteAlignment: 4,
    shape: [n, columns.length + layers],
    columns,
    ...current,
    clim: spec.clim ?? [1, 100],
    log: spec.log ?? false,
    cmap: "ramp",
    lut: spec.classes ? (spec.lut ?? CLASS_LUT) : rampLut(),
    kind: spec.classes ? "categorical" : "continuous",
    classes: spec.classes ?? null,
    label: spec.label ?? "M1 Median, profile of 3 vertices, buffer 100 m",
    colour_source: spec.colourSource ?? "test",
    ...colourFlags(spec),
    n_layers: layers,
    z: spec.z === undefined ? null : spec.z,
    z_source: spec.z ? "prior" : "none",
    buffer: spec.buffer ?? 100,
    polyline_length: spec.polylineLength ?? 1000,
    n_vertices: spec.nVertices ?? 3,
  };
}

export function profileBody(spec: ProfileSpec): ArrayBuffer {
  const rows: number[] = [];
  const [ox, oy] = spec.origin ?? PROFILE_ORIGIN;
  spec.distance.forEach((d, i) => {
    rows.push(
      d,
      (spec.x?.[i] ?? PROFILE_ORIGIN[0] + d) - ox,
      (spec.y?.[i] ?? PROFILE_ORIGIN[1]) - oy,
      spec.elevation?.[i] ?? Number.NaN,
      spec.soundingIndex[i] as number,
      spec.offset?.[i] ?? 0,
      spec.lineId?.[i] ?? Number.NaN,
      ...(spec.values[i] as number[]),
    );
  });
  return floatBytes(rows);
}

export function makeProfile(spec: ProfileSpec): ProfileArray {
  return parseProfile(profileBody(spec), JSON.stringify(profileMetaJson(spec)));
}

export interface SoundingSpec {
  dObs?: number[] | null;
  dStd?: number[] | null;
  /** `[realization][gate]` */
  dPred?: number[][];
  /** `[realization][layer]` */
  models?: number[][];
  median?: number[] | null;
  std?: number[] | null;
  z?: number[] | null;
  logMean?: number[] | null;
  logStd?: number[] | null;
  /** Discrete model: class-major probabilities `[class][layer]`, the mode and entropy per layer. */
  classes?: ClassInfo[];
  mode?: number[] | null;
  entropy?: number[] | null;
  p?: number[][] | null;
  /** Random prior data curves `[curve][gate]` (the last block, as the backend sends it). */
  dPrior?: number[][];
  meta?: Record<string, unknown>;
}

/** Header and body in the backend's format: blocks contiguous in the documented order. */
export function soundingParts(spec: SoundingSpec): { meta: Record<string, unknown>; body: ArrayBuffer } {
  const nr = spec.dPred?.length ?? spec.models?.length ?? 0;
  const g = spec.dObs?.length ?? spec.dPred?.[0]?.length ?? 0;
  const l = spec.models?.[0]?.length ?? spec.median?.length ?? 0;
  const blocks: { name: string; offset: number; shape: number[] }[] = [];
  const flat: number[] = [];
  const add = (name: string, values: number[] | null | undefined, shape: number[]): void => {
    if (values === null || values === undefined) return;
    blocks.push({ name, offset: flat.length, shape });
    flat.push(...values);
  };
  add("d_obs", spec.dObs, [g]);
  add("d_std", spec.dStd, [g]);
  add("d_pred", spec.dPred?.flat(), [nr, g]);
  add("models", spec.models?.flat(), [nr, l]);
  add("post_median", spec.median, [l]);
  add("post_std", spec.std, [l]);
  add("z", spec.z, [l]);
  add("post_logmean", spec.logMean, [l]);
  add("post_logstd", spec.logStd, [l]);
  add("post_mode", spec.mode, [l]);
  add("post_entropy", spec.entropy, [l]);
  add("post_p", spec.p?.flat(), [spec.p?.length ?? 0, l]);
  if (spec.dPrior !== undefined && spec.dPrior.length > 0) add("d_prior", spec.dPrior.flat(), [spec.dPrior.length, g]);
  const meta = {
    dtype: "float32",
    endianness: "little",
    order: "C",
    byteAlignment: 4,
    blocks,
    index: 12,
    model: 1,
    label: "Sounding 12, line 7, dB/dt",
    data_found: spec.dObs != null,
    prior_found: nr > 0,
    has_stats: (spec.classes ? spec.mode : spec.median) != null,
    has_std: spec.std != null,
    kind: spec.classes ? "categorical" : "continuous",
    classes: spec.classes ?? null,
    has_log_stats: spec.logMean != null && spec.logStd != null,
    log_base: spec.logMean != null ? "10" : "unknown",
    noise_source: spec.dStd != null ? "d_std" : "none",
    gates: null,
    nr_returned: nr,
    nr_prior_returned: spec.dPrior?.length ?? 0,
    prior_sample_seed: spec.dPrior !== undefined && spec.dPrior.length > 0 ? 12345 : null,
    prior_sample_source: spec.dPrior !== undefined && spec.dPrior.length > 0 ? "random" : null,
    n_gates: g,
    n_layers: l,
    EV: 720.1,
    CHI2: 4.985,
    T: 23.7,
    N_UNIQUE: 106,
    x: 599482.4,
    y: 6189488,
    line: 7,
    elevation: 20.7,
    ...spec.meta,
  };
  return { meta, body: floatBytes(flat) };
}

export function makeSounding(spec: SoundingSpec): SoundingData {
  const { meta, body } = soundingParts(spec);
  return decodeSounding(parseSoundingMeta(JSON.stringify(meta)), body);
}

/** Blocks contiguous in the given order, as the backend's `_pack` writes them. */
function packBlocks(parts: readonly (readonly [string, number[], number[]])[]): { blocks: { name: string; offset: number; shape: number[] }[]; body: ArrayBuffer } {
  const blocks: { name: string; offset: number; shape: number[] }[] = [];
  const flat: number[] = [];
  for (const [name, values, shape] of parts) {
    blocks.push({ name, offset: flat.length, shape });
    flat.push(...values);
  }
  return { blocks, body: floatBytes(flat) };
}

export interface RegionDataSpec {
  /** `[curve][gate]` */
  curves: number[][];
  curveIndex: number[];
  /** `[p5, p50, p95][gate]` */
  obs: number[][];
  nValid: number[];
  std?: number[][] | null;
  /**
   * `[lower, upper][gate]` as the route computes it. Default with `std`: observed p50 ∓ 2·median d_std (what the server
   * sends); null: no block (an older server).
   */
  noiseBand?: number[][] | null;
  prior?: number[][] | null;
  nSelected?: number;
  /** Soundings of the statistics (default `nSelected`) and whether they are a subsample (default false). */
  nStats?: number;
  statsSubsampled?: boolean;
  log?: boolean;
  unit?: string | null;
  data?: number;
  meta?: Record<string, unknown>;
}

/** `X-Array-Meta` and body of `POST data/region` in the backend's format. */
export function regionDataParts(spec: RegionDataSpec): { meta: Record<string, unknown>; body: ArrayBuffer } {
  const g = spec.obs[0]?.length ?? 0;
  const k = spec.curves.length;
  const parts: [string, number[], number[]][] = [
    ["curves", spec.curves.flat(), [k, g]],
    ["curve_index", spec.curveIndex, [k]],
    ["obs_pct", spec.obs.flat(), [3, g]],
    ["n_valid", spec.nValid, [g]],
  ];
  if (spec.std) {
    parts.push(["std_pct", spec.std.flat(), [3, g]]);
    const p50 = spec.obs[1] as number[];
    const s = spec.std[1] as number[];
    const band = spec.noiseBand === undefined ? [p50.map((v, i) => v - 2 * (s[i] as number)), p50.map((v, i) => v + 2 * (s[i] as number))] : spec.noiseBand;
    if (band !== null) parts.push(["noise_band", band.flat(), [2, g]]);
  }
  if (spec.prior) parts.push(["prior_pct", spec.prior.flat(), [3, g]]);
  const { blocks, body } = packBlocks(parts);
  const nSelected = spec.nSelected ?? Math.max(1, k);
  const meta = {
    dtype: "float32",
    endianness: "little",
    order: "C",
    byteAlignment: 4,
    blocks,
    data: spec.data ?? 1,
    label: `${nSelected} soundings, D1 dB/dt (V/A/m4)`,
    unit: spec.unit === undefined ? "V/A/m4" : spec.unit,
    n_selected: nSelected,
    n_stats: spec.nStats ?? nSelected,
    stats_subsampled: spec.statsSubsampled ?? false,
    n_curves: k,
    n_gates: g,
    gates: null,
    log: spec.log ?? true,
    seed: 123456789,
    quantiles: [5.0, 50.0, 95.0],
    noise_source: spec.std ? "d_std" : "none",
    prior_source: spec.prior ? "first_rows" : "none",
    n_prior_quantile_rows: spec.prior ? 5000 : 0,
    id_prior: 1,
    ...spec.meta,
  };
  return { meta, body };
}

export function makeRegionData(spec: RegionDataSpec): RegionData {
  const { meta, body } = regionDataParts(spec);
  return parseRegionData(body, JSON.stringify(meta));
}

export interface RegionPosteriorSpec {
  /** `[p5, p50, p95][gate]`; null: `percentiles: false` (no `post_pct`, `post_index`). */
  post: number[][] | null;
  postIndex: number[];
  /** Posterior predicted realizations `[row][gate]` and the sounding of each row (blocks `post_curves`, `post_curve_index`). */
  curves?: number[][];
  curveIndex?: number[];
  nSelected?: number;
  nSampled?: number;
  data?: number;
  meta?: Record<string, unknown>;
}

/** Soundings, fewest and most rows of one sounding of an ascending curve index (as the backend's meta says them). */
function curveRuns(index: readonly number[]): { soundings: number; min: number; max: number } {
  const counts = new Map<number, number>();
  for (const i of index) counts.set(i, (counts.get(i) ?? 0) + 1);
  const c = [...counts.values()];
  return { soundings: c.length, min: c.length === 0 ? 0 : Math.min(...c), max: c.length === 0 ? 0 : Math.max(...c) };
}

/** `X-Array-Meta` and body of `POST data/region/posterior` in the backend's format. */
export function regionPosteriorParts(spec: RegionPosteriorSpec): { meta: Record<string, unknown>; body: ArrayBuffer } {
  const g = spec.post?.[0]?.length ?? spec.curves?.[0]?.length ?? 0;
  const m = spec.postIndex.length;
  const pct = spec.post !== null;
  const parts: [string, number[], number[]][] = pct
    ? [
        ["post_pct", (spec.post as number[][]).flat(), [3, g]],
        ["post_index", spec.postIndex, [m]],
      ]
    : [];
  const curves = spec.curves;
  const curveIndex = spec.curveIndex ?? [];
  if (curves !== undefined) {
    parts.push(["post_curves", curves.flat(), [curves.length, g]]);
    parts.push(["post_curve_index", curveIndex, [curves.length]]);
  }
  const { blocks, body } = packBlocks(parts);
  const runs = curveRuns(curveIndex);
  const nSelected = spec.nSelected ?? Math.max(1, m, runs.soundings);
  const meta = {
    dtype: "float32",
    endianness: "little",
    order: "C",
    byteAlignment: 4,
    blocks,
    data: spec.data ?? 1,
    label: `${nSelected} soundings, D1 dB/dt (V/A/m4)`,
    n_selected: nSelected,
    n_sampled: pct ? (spec.nSampled ?? Math.min(nSelected, 200)) : 0,
    n_post_soundings: m,
    n_gates: g,
    nr: 100,
    seed: 123456789,
    quantiles: [5.0, 50.0, 95.0],
    n_bins: null,
    n_post_curves: curves?.length ?? 0,
    n_post_curve_soundings: runs.soundings,
    per_sounding_min: runs.min,
    per_sounding_max: runs.max,
    percentiles: pct,
    ...spec.meta,
  };
  return { meta, body };
}

export function makeRegionPosterior(spec: RegionPosteriorSpec): RegionPosterior {
  const { meta, body } = regionPosteriorParts(spec);
  return parseRegionPosterior(body, JSON.stringify(meta));
}

export interface ExploreRegionSpec {
  /** Continuous: `[p5, p50, p95][layer]`. Leave out for a discrete model. */
  value?: number[][];
  /** Continuous: `[curve][layer]` and their file indices (ascending). */
  curves?: number[][];
  curveIndex?: number[];
  /** Discrete: `[class][layer]` (classes default CLASSES' first `pMean.length`) and the mode per layer. */
  pMean?: number[][];
  mode?: number[];
  classes?: ClassInfo[];
  nValid: number[];
  /** `[p5, p50, p95][layer]`, null: no uncertainty (`unc_source` null). */
  unc?: number[][] | null;
  /** The outside blocks; absent: none (`n_outside` 0). */
  outside?: { value?: number[][]; pMean?: number[][]; mode?: number[]; nValid: number[]; unc?: number[][] | null; nOutside: number; nOutsideStats?: number };
  z?: number[] | null;
  stat?: string;
  statFallback?: boolean;
  uncSource?: "LogStd" | "Std" | "Entropy" | null;
  nSelected?: number;
  nStats?: number;
  model?: number;
  modelName?: string | null;
  clim?: [number, number];
  log?: boolean;
  meta?: Record<string, unknown>;
}

/** `X-Array-Meta` and body of `POST explore/region` in the backend's format (`adapter/post_region.py`). */
export function exploreRegionParts(spec: ExploreRegionSpec): { meta: Record<string, unknown>; body: ArrayBuffer } {
  const continuous = spec.pMean === undefined;
  const L = spec.nValid.length;
  const unc = spec.unc ?? null;
  const out = spec.outside;
  const parts: [string, number[], number[]][] = [];
  let classes: ClassInfo[] | null = null;
  if (continuous) {
    const curves = spec.curves ?? [];
    parts.push(["value_pct", (spec.value as number[][]).flat(), [3, L]], ["n_valid", spec.nValid, [L]], ["curves", curves.flat(), [curves.length, L]], ["curve_index", spec.curveIndex ?? [], [curves.length]]);
  } else {
    const p = spec.pMean as number[][];
    classes = spec.classes ?? CLASSES.slice(0, p.length);
    parts.push(["p_mean", p.flat(), [p.length, L]], ["region_mode", spec.mode ?? [], [L]], ["n_valid", spec.nValid, [L]]);
  }
  if (unc !== null) parts.push(["unc_pct", unc.flat(), [3, L]]);
  if (out !== undefined) {
    if (continuous) parts.push(["out_value_pct", (out.value as number[][]).flat(), [3, L]], ["out_n_valid", out.nValid, [L]]);
    else {
      const p = out.pMean as number[][];
      parts.push(["out_p_mean", p.flat(), [p.length, L]], ["out_mode", out.mode ?? [], [L]], ["out_n_valid", out.nValid, [L]]);
    }
    if (unc !== null && out.unc) parts.push(["out_unc_pct", out.unc.flat(), [3, L]]);
  }
  const { blocks, body } = packBlocks(parts);
  const nSelected = spec.nSelected ?? Math.max(1, ...spec.nValid);
  const nStats = spec.nStats ?? nSelected;
  const nOutside = out?.nOutside ?? 0;
  const nOutsideStats = out?.nOutsideStats ?? nOutside;
  const stat = spec.stat ?? (continuous ? "HarmonicMean" : "P");
  const uncSource = spec.uncSource !== undefined ? spec.uncSource : unc === null ? null : continuous ? "LogStd" : "Entropy";
  const clim = spec.clim ?? (continuous ? [1, 1000] : [0.5, (classes?.length ?? 1) + 0.5]);
  const meta = {
    dtype: "float32",
    endianness: "little",
    order: "C",
    byteAlignment: 4,
    blocks,
    model: spec.model ?? 1,
    model_name: spec.modelName === undefined ? "resistivity" : spec.modelName,
    stat,
    stat_fallback: spec.statFallback ?? false,
    kind: continuous ? "continuous" : "categorical",
    label: `M${spec.model ?? 1} ${stat}`,
    n_layers: L,
    z: spec.z === undefined ? null : spec.z,
    z_source: spec.z === undefined || spec.z === null ? "none" : "prior",
    clim,
    log: spec.log ?? continuous,
    cmap: continuous ? "jet" : "classes",
    lut: continuous ? rampLut() : (classes as ClassInfo[]).map((c) => c.colour),
    colour_source: "test",
    colour_defined_in_prior: false,
    clim_defined: false,
    cmap_defined: false,
    colour_rule: "library_default",
    classes,
    unc_source: uncSource,
    log_base: uncSource === "LogStd" ? "10" : null,
    quantiles: [5.0, 50.0, 95.0],
    n_selected: nSelected,
    n_stats: nStats,
    stats_subsampled: nStats < nSelected,
    n_curves: continuous ? (spec.curves ?? []).length : 0,
    compare: out !== undefined,
    n_outside: nOutside,
    n_outside_stats: nOutsideStats,
    outside_subsampled: nOutsideStats < nOutside,
    seed: 4242,
    prior_file: "PRIOR.h5",
    prior_found_by: "reference",
    ...spec.meta,
  };
  return { meta, body };
}

export function makeExploreRegion(spec: ExploreRegionSpec): ExploreRegion {
  const { meta, body } = exploreRegionParts(spec);
  return parseExploreRegion(body, JSON.stringify(meta));
}

/** A fetch `Response` with a raw body and `X-Array-Meta`. */
export function arrayResponse(meta: unknown, body: ArrayBuffer | Uint8Array, status = 200): Response {
  const headers = new Headers({ "Content-Type": "application/octet-stream" });
  if (meta !== undefined) headers.set("X-Array-Meta", typeof meta === "string" ? meta : JSON.stringify(meta));
  return new Response(body as BodyInit, { status, headers });
}

export interface FakeCtx {
  [key: string]: unknown;
  putImageData: ReturnType<typeof vi.fn>;
  fillText: ReturnType<typeof vi.fn>;
  images: { width: number; height: number; data: Uint8ClampedArray }[];
}

export function fakeContext2d(): FakeCtx {
  const images: FakeCtx["images"] = [];
  const noop = (): void => undefined;
  const base: Record<string, unknown> = {};
  for (const name of [
    "setTransform",
    "clearRect",
    "strokeRect",
    "beginPath",
    "moveTo",
    "lineTo",
    "stroke",
    "arc",
    "fillText",
    "strokeText",
    "save",
    "restore",
    "translate",
    "rotate",
    "fillRect",
    "fill",
    "clip",
    "rect",
    "closePath",
    "setLineDash",
    "drawImage",
  ]) {
    base[name] = vi.fn(noop);
  }
  base.measureText = vi.fn((text: string) => ({ width: text.length * 6 }));
  base.createImageData = vi.fn((width: number, height: number) => {
    const image = { width, height, data: new Uint8ClampedArray(width * height * 4) };
    images.push(image);
    return image;
  });
  base.putImageData = vi.fn();
  return Object.assign(base, { images }) as FakeCtx;
}

/** A WebGL2 stand-in: constants are numbers, calls are spies, compile and link succeed. */
export function fakeGl(): Record<string, unknown> {
  const calls: Record<string, ReturnType<typeof vi.fn>> = {};
  const lose = { loseContext: vi.fn() };
  const target: Record<string, unknown> = { calls, lose };
  return new Proxy(target, {
    get(t, key: string) {
      if (key in t) return t[key];
      if (/^[A-Z][A-Z0-9_]*$/.test(key)) return key.length * 1000 + key.charCodeAt(1);
      if (key === "getShaderParameter" || key === "getProgramParameter") return () => true;
      if (key === "getExtension") return (name: string) => (name === "WEBGL_lose_context" ? lose : null);
      if (key === "getAttribLocation") return (_p: unknown, name: string) => (name === "a_pos" ? 0 : 1);
      if (key.startsWith("create")) {
        const fn = vi.fn(() => ({ kind: key }));
        calls[key] = fn;
        return fn;
      }
      const fn = vi.fn();
      calls[key] = fn;
      t[key] = fn;
      return fn;
    },
  });
}

export interface CanvasStub {
  ctx2d: FakeCtx;
  gl: Record<string, unknown> | null;
  restore(): void;
}

/** Makes `canvas.getContext` return the fake 2D context, and `gl` (or null) for "webgl2". */
export function stubCanvas(gl: Record<string, unknown> | null): CanvasStub {
  const ctx2d = fakeContext2d();
  const spy = vi
    .spyOn(HTMLCanvasElement.prototype, "getContext")
    .mockImplementation(((kind: string) => (kind === "2d" ? ctx2d : kind === "webgl2" ? gl : null)) as never);
  return { ctx2d, gl, restore: () => spy.mockRestore() };
}

export function stubSize(width: number, height: number): () => void {
  const spy = vi
    .spyOn(Element.prototype, "getBoundingClientRect")
    .mockReturnValue({ width, height, left: 0, top: 0, right: width, bottom: height, x: 0, y: 0, toJSON: () => ({}) });
  return () => spy.mockRestore();
}

/** A continuous region answer: 4 layers (tops 0, 10, 20, 40 m), 5 soundings, 2 curves, LogStd, 100 soundings outside. */
export const EXPLORE_CONTINUOUS: ExploreRegionSpec = {
  value: [
    [10, 20, 30, 40],
    [20, 40, 60, 80],
    [40, 80, 120, 160],
  ],
  nValid: [5, 5, 5, 4],
  curves: [
    [15, 30, 50, 70],
    [25, 45, 70, Number.NaN],
  ],
  curveIndex: [3, 9],
  unc: [
    [0.1, 0.1, 0.2, 0.2],
    [0.2, 0.25, 0.3, 0.35],
    [0.3, 0.4, 0.5, 0.6],
  ],
  outside: {
    value: [
      [5, 10, 15, 20],
      [30, 50, 70, 90],
      [100, 200, 300, 400],
    ],
    nValid: [100, 100, 100, 90],
    unc: [
      [0.1, 0.1, 0.1, 0.1],
      [0.3, 0.3, 0.3, 0.3],
      [0.5, 0.5, 0.5, 0.5],
    ],
    nOutside: 100,
  },
  z: [0, 10, 20, 40],
  nSelected: 5,
};

/** A discrete region answer (M2, classes 1..3 of CLASSES), with Entropy and 50 soundings outside. */
export const EXPLORE_DISCRETE: ExploreRegionSpec = {
  pMean: [
    [0.5, 0.2, 0.1, 0],
    [0.3, 0.5, 0.3, 0.2],
    [0.2, 0.3, 0.6, 0.8],
  ],
  mode: [1, 2, 3, 3],
  nValid: [5, 5, 5, 5],
  unc: [
    [0.1, 0.2, 0.2, 0.1],
    [0.3, 0.4, 0.5, 0.2],
    [0.5, 0.6, 0.7, 0.3],
  ],
  outside: {
    pMean: [
      [0.1, 0.1, 0.1, 0.1],
      [0.8, 0.8, 0.2, 0.2],
      [0.1, 0.1, 0.7, 0.7],
    ],
    mode: [2, 2, 3, 3],
    nValid: [50, 50, 50, 50],
    unc: [
      [0.1, 0.1, 0.1, 0.1],
      [0.2, 0.2, 0.2, 0.2],
      [0.3, 0.3, 0.3, 0.3],
    ],
    nOutside: 50,
  },
  z: [0, 10, 20, 40],
  nSelected: 5,
  model: 2,
  modelName: "lithology",
};

