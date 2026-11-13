// Fetch and decode `GET /api/jobs/{id}/voronoi3d` (ADR-0011): raw little-endian blocks plus an `X-Array-Meta` header.
// Nothing from the server is trusted: the header is validated field by field, the blocks must be exactly the six
// documented ones (names, dtypes, shapes, contiguous 4-byte aligned offsets), optionally followed by the 7th block
// `uncertainty` float32 [n_columns, n_layers] (design §0, §3.1), the body is never read past the size the header
// announces, and the decoded indices are checked (polygon offsets, sounding indices, finite coordinates). The three
// uncertainty meta fields (`uncertainty_stat`, `uncertainty_range`, `uncertainty_percentiles`) are all present with
// the 7th block and all absent without it; anything else is refused.
import { ArrayError, MAX_BODY_BYTES, jobVoronoi3dUrl, readExactly, wrapFetchError } from "../arrays";
import type { Voronoi3dData, Voronoi3dFloats, Voronoi3dMeta } from "./types";

export const MAX_VORONOI_COLUMNS = 2_000_000;
export const MAX_VORONOI_LAYERS = 4_096;
const MAX_META_CHARS = 256 * 1024; // the meta carries z, iz and a 256-entry LUT
const MAX_CALL_CHARS = 4_000;

type Json = Record<string, unknown>;
type Block = Voronoi3dMeta["blocks"][number];

const BLOCKS: readonly { name: Block["name"]; dtype: Block["dtype"] }[] = [
  { name: "xy", dtype: "float32" },
  { name: "elevation", dtype: "float32" },
  { name: "poly_offset", dtype: "uint32" },
  { name: "poly_xy", dtype: "float32" },
  { name: "values", dtype: "float32" },
  { name: "sounding", dtype: "uint32" },
  { name: "uncertainty", dtype: "float32" }, // optional (the 7th block): only with the uncertainty meta fields
];
const N_REQUIRED_BLOCKS = 6;
const UNCERTAINTY_STATS: readonly string[] = ["Entropy", "LogStd", "Std"];
const UNCERTAINTY_FIELDS = ["uncertainty_stat", "uncertainty_range", "uncertainty_percentiles"] as const;

function fail(): never {
  throw new ArrayError("meta");
}

const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const isInt = (v: unknown, min: number, max: number): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= min && v <= max;
const isFiniteNumber = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

function finiteArray(v: unknown, length: number): number[] {
  if (!Array.isArray(v) || v.length !== length || !v.every(isFiniteNumber)) fail();
  return v as number[];
}

/** `null`, or a finite `[lo, hi]` with lo <= hi. */
function rangeOrNull(v: unknown): [number, number] | null {
  if (v === null) return null;
  const r = finiteArray(v, 2);
  if (!((r[0] as number) <= (r[1] as number))) fail();
  return [r[0] as number, r[1] as number];
}

function shortText(v: unknown, max: number): string {
  if (typeof v !== "string" || v.length > max) fail();
  return v.replace(/[\u0000-\u001f\u007f-\u009f]/g, " ");
}

/**
 * Like `shortText`, but keeps line breaks: a library call can span several lines (one call per line, e.g. the
 * statistic call plus the uncertainty call). `\r\n` and lone `\r` become `\n`; other control characters a space.
 */
function multilineText(v: unknown, max: number): string {
  if (typeof v !== "string" || v.length > max) fail();
  return v.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/g, " ");
}

/** The validated header (a clean copy: unknown fields are dropped). Throws `ArrayError("meta")`. */
export function parseVoronoi3dMeta(header: string | null): Voronoi3dMeta {
  if (header === null || header.length === 0 || header.length > MAX_META_CHARS) fail();
  let raw: unknown;
  try {
    raw = JSON.parse(header);
  } catch {
    fail();
  }
  if (!isObject(raw)) fail();
  const m = raw;
  if (m.endianness !== "little" || m.order !== "C" || m.byteAlignment !== 4) fail();
  const nc = m.n_columns;
  const nz = m.n_layers;
  const nv = m.n_vertices;
  const ns = m.n_soundings;
  if (!isInt(nc, 1, MAX_VORONOI_COLUMNS) || !isInt(nz, 1, MAX_VORONOI_LAYERS)) fail();
  if (!isInt(nv, 3 * nc, MAX_BODY_BYTES / 8) || !isInt(ns, 1, 2e9)) fail();
  if (!isInt(m.stride, 1, 2e9) || !isInt(m.iz_step, 1, 1e6) || !isInt(m.model, 1, 999)) fail();
  const rMax = m.r_max;
  if (!isFiniteNumber(rMax) || !(rMax > 0)) fail();
  const zMax = m.z_max;
  if (zMax !== null && !isFiniteNumber(zMax)) fail();
  const origin = finiteArray(m.origin, 3);
  const z = finiteArray(m.z, nz + 1);
  for (let k = 0; k < nz; k++) if (!((z[k] as number) <= (z[k + 1] as number))) fail();
  const iz = m.iz;
  if (!Array.isArray(iz) || iz.length !== nz || !iz.every((v) => isInt(v, 0, 1e7))) fail();
  if (typeof m.log !== "boolean" || typeof m.is_discrete !== "boolean") fail();
  const clim = finiteArray(m.clim, 2);
  const lo = clim[0] as number;
  const hi = clim[1] as number;
  if (!(lo <= hi) || (m.log && !(lo > 0))) fail();
  const lut = m.lut;
  if (!Array.isArray(lut) || lut.length !== 256 || !lut.every((c) => typeof c === "string" && /^#[0-9a-fA-F]{6}$/.test(c))) fail();
  const valueRange = finiteArray(m.value_range, 2);
  if (!((valueRange[0] as number) <= (valueRange[1] as number))) fail();
  const bounds = finiteArray(m.bounds, 6);
  const blocks = m.blocks;
  if (!Array.isArray(blocks) || (blocks.length !== N_REQUIRED_BLOCKS && blocks.length !== BLOCKS.length)) fail();
  const withUncertainty = blocks.length === BLOCKS.length;
  // the uncertainty fields: all present with the 7th block, all absent without it
  const present = UNCERTAINTY_FIELDS.filter((k) => Object.prototype.hasOwnProperty.call(m, k));
  if (present.length !== (withUncertainty ? UNCERTAINTY_FIELDS.length : 0)) fail();
  let uncertainty: Pick<Voronoi3dMeta, "uncertainty_stat" | "uncertainty_range" | "uncertainty_percentiles"> = {};
  if (withUncertainty) {
    const stat = m.uncertainty_stat;
    if (typeof stat !== "string" || !UNCERTAINTY_STATS.includes(stat)) fail();
    const range = rangeOrNull(m.uncertainty_range);
    const percentiles = rangeOrNull(m.uncertainty_percentiles);
    if ((range === null) !== (percentiles === null)) fail(); // both over the same cells: null together
    uncertainty = { uncertainty_stat: stat as NonNullable<Voronoi3dMeta["uncertainty_stat"]>, uncertainty_range: range, uncertainty_percentiles: percentiles };
  }
  const shapes: number[][] = [[nc, 2], [nc], [nc + 1], [nv, 2], [nc, nz], [nc], [nc, nz]];
  let at = 0;
  const cleanBlocks: Block[] = blocks.map((b: unknown, i): Block => {
    const want = BLOCKS[i];
    const shape = shapes[i];
    if (!isObject(b) || want === undefined || shape === undefined) fail();
    if (b.name !== want.name || b.dtype !== want.dtype || b.offset_bytes !== at) fail();
    const s = b.shape;
    if (!Array.isArray(s) || s.length !== shape.length || !s.every((d, j) => d === shape[j])) fail();
    const nbytes = shape.reduce((a, d) => a * d, 1) * 4;
    if (b.nbytes !== nbytes) fail();
    at += nbytes;
    return { name: want.name, dtype: want.dtype, shape: [...shape], offset_bytes: at - nbytes, nbytes };
  });
  if (at > MAX_BODY_BYTES) fail();
  // selected soundings left out because the run of this POST did not invert them (ADR-0015; sent only when > 0)
  const classFields = ["class_id", "class_name", "colour_source"].filter((k) => Object.prototype.hasOwnProperty.call(m, k));
  if (classFields.length !== 0 && classFields.length !== 3) fail(); // all three together or none
  let classMeta: Pick<Voronoi3dMeta, "class_id" | "class_name" | "colour_source"> = {};
  if (classFields.length === 3) {
    if (m.stat !== "P" || !isInt(m.class_id, -2e9, 2e9)) fail();
    classMeta = { class_id: m.class_id, class_name: shortText(m.class_name, 200), colour_source: shortText(m.colour_source, 200) };
  }
  const skipped = m.n_not_inverted;
  if (skipped !== undefined && skipped !== null && !isInt(skipped, 0, 2e9)) fail();
  return {
    endianness: "little",
    order: "C",
    byteAlignment: 4,
    n_columns: nc,
    n_vertices: nv,
    n_layers: nz,
    n_soundings: ns,
    stride: m.stride,
    iz_step: m.iz_step,
    r_max: rMax,
    z_max: zMax,
    origin,
    z,
    iz: iz as number[],
    stat: shortText(m.stat, 100),
    model: m.model,
    log: m.log,
    is_discrete: m.is_discrete,
    clim,
    lut: lut as string[],
    value_range: valueRange,
    bounds,
    blocks: cleanBlocks,
    library_call: multilineText(m.library_call, MAX_CALL_CHARS),
    ...uncertainty,
    ...classMeta,
    ...(typeof skipped === "number" && skipped > 0 ? { n_not_inverted: skipped } : {}),
  };
}

/** Total body bytes the meta announces. */
export const voronoi3dBodyBytes = (meta: Voronoi3dMeta): number => meta.blocks.reduce((a, b) => a + b.nbytes, 0);

const HOST_LITTLE = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;

function view<T extends Float32Array | Uint32Array>(buffer: ArrayBuffer, block: Block, make: new (b: ArrayBuffer, o: number, n: number) => T, big: (dv: DataView, o: number) => number): T {
  const n = block.nbytes / 4;
  if (HOST_LITTLE) return new make(buffer, block.offset_bytes, n);
  const out = new make(new ArrayBuffer(block.nbytes), 0, n);
  const dv = new DataView(buffer, block.offset_bytes, block.nbytes);
  for (let i = 0; i < n; i++) out[i] = big(dv, 4 * i);
  return out;
}

function allFinite(a: Voronoi3dFloats): boolean {
  for (let i = 0; i < a.length; i++) if (!Number.isFinite(a[i] as number)) return false;
  return true;
}

/** Typed views of the body (no copy on a little-endian host). Throws `ArrayError("body")` on any inconsistency. */
export function decodeVoronoi3d(meta: Voronoi3dMeta, buffer: ArrayBuffer): Voronoi3dData {
  if (buffer.byteLength !== voronoi3dBodyBytes(meta)) throw new ArrayError("body");
  const f32 = (b: Block): Float32Array => view(buffer, b, Float32Array, (dv, o) => dv.getFloat32(o, true));
  const u32 = (b: Block): Uint32Array => view(buffer, b, Uint32Array, (dv, o) => dv.getUint32(o, true));
  const [bXy, bElev, bOff, bPoly, bValues, bSounding, bUncertainty] = meta.blocks as [Block, Block, Block, Block, Block, Block, Block | undefined];
  const data: Voronoi3dData = {
    meta,
    xy: f32(bXy),
    elevation: f32(bElev),
    polyOffset: u32(bOff),
    polyXy: f32(bPoly),
    values: f32(bValues),
    sounding: u32(bSounding),
    uncertainty: bUncertainty === undefined ? null : f32(bUncertainty),
  };
  const { polyOffset, sounding } = data;
  const nc = meta.n_columns;
  if (polyOffset[0] !== 0 || polyOffset[nc] !== meta.n_vertices) throw new ArrayError("body");
  for (let c = 0; c < nc; c++) {
    if ((polyOffset[c + 1] as number) - (polyOffset[c] as number) < 3) throw new ArrayError("body");
    if ((sounding[c] as number) >= meta.n_soundings) throw new ArrayError("body");
  }
  if (!allFinite(data.xy) || !allFinite(data.elevation) || !allFinite(data.polyXy)) throw new ArrayError("body");
  return data;
}

/** The Voronoi columns of a finished `voronoi3d` job. Errors are `ArrayError` (constant messages). */
export async function fetchVoronoi3d(jobId: string, signal?: AbortSignal): Promise<Voronoi3dData> {
  const url = jobVoronoi3dUrl(jobId);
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
  let meta: Voronoi3dMeta;
  try {
    meta = parseVoronoi3dMeta(response.headers.get("X-Array-Meta"));
  } catch (e) {
    await response.body?.cancel().catch(() => undefined);
    throw e;
  }
  const buffer = await readExactly(response, voronoi3dBodyBytes(meta));
  return decodeVoronoi3d(meta, buffer);
}
