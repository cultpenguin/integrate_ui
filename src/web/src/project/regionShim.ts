// TEMPORARY SHIM (web-dev, branch agent/web-dev/data-region). DELETE AT MERGE.
//
// viz-dev adds the region data fetchers, `regionIndices`, `mapLineOf`, `RegionDataPlot` and MapView's per-view purpose
// lines to `src/web/src/viz/**` in parallel (docs/design/data-browser.md "Region data panel"). Until that lands, this
// file re-declares the interface (names and shapes copied from viz-dev's work in progress, `viz/regionData.ts`,
// `viz/regionDataLayout.ts`, `viz/RegionDataPlot.tsx`) so the data browser's region panel can be built and tested
// against it. It draws nothing itself.
//
// Merge recipe: in every file that imports from "./regionShim" (useRegionData.ts, regionPanel.ts, DataRegionPanel.tsx,
// DataBrowser.tsx and the tests), import the same names from "../viz" instead, drop the `vi.mock("./regionShim")` in
// DataRegionPanel.test.tsx, then delete this file.
import { createElement, type ComponentType } from "react";
import type { components } from "../api/generated/schema";
import { ArrayError, MapView as VizMapView, type MapArray, type MapTool, type MapViewProps, type Region } from "../viz";
import { MAX_BODY_BYTES, parseJsonHeader, readExactly, wrapFetchError } from "../viz/arrays";

export type RegionRequest = components["schemas"]["RegionRequest"];
export type RegionPosteriorRequest = components["schemas"]["RegionPosteriorRequest"];
export type RegionDataMeta = components["schemas"]["RegionDataMeta"];
export type RegionPosteriorMeta = components["schemas"]["RegionPosteriorMeta"];
type WithDefaults<T extends { indices: number[] }, K extends keyof T> = Omit<T, K | "indices"> &
  Partial<Pick<T, K>> & { indices: readonly number[] | Int32Array };
export type RegionRequestBody = WithDefaults<RegionRequest, "n_curves">;
export type RegionPosteriorRequestBody = WithDefaults<RegionPosteriorRequest, "n_curves" | "max_soundings" | "nr">;

export const DATA_REGION_URL = "/api/project/data/region";
export const DATA_REGION_POSTERIOR_URL = "/api/project/data/region/posterior";

/** The file indices of a region, ascending: map point i is file sounding `i * stride`. */
export function regionIndices(region: Pick<Region, "mask">, stride: number): Int32Array {
  const out: number[] = [];
  if (Number.isInteger(stride) && stride >= 1) {
    const m = region.mask;
    for (let i = 0; i < m.length; i++) if (m[i] === 1) out.push(i * stride);
  }
  return Int32Array.from(out);
}

/** The LINE of a file sounding read from the map (null when it is not a map point or has no LINE). */
export function mapLineOf(map: MapArray): (index: number) => number | null {
  const stride = map.meta.stride;
  return (index) => {
    if (!Number.isInteger(index) || index < 0 || index % stride !== 0) return null;
    const v = map.line[index / stride];
    return v === undefined || !Number.isFinite(v) ? null : v;
  };
}

export interface Percentiles {
  readonly p5: Float32Array;
  readonly p50: Float32Array;
  readonly p95: Float32Array;
}

export interface RegionData {
  readonly meta: RegionDataMeta;
  readonly nGates: number;
  readonly nCurves: number;
  readonly curves: Float32Array;
  readonly curveIndex: Int32Array;
  readonly obs: Percentiles;
  readonly nValid: Float32Array;
  readonly std: Percentiles | null;
  readonly prior: Percentiles | null;
  curve(j: number): Float32Array;
}

export interface RegionPosterior {
  readonly meta: RegionPosteriorMeta;
  readonly nGates: number;
  readonly post: Percentiles;
  readonly postIndex: Int32Array;
  readonly nPost: number;
}

/** POST the request, read `X-Array-Meta` and the float32 blocks (minimal checks: the stand-in of viz-dev's parser). */
async function postBlocks(url: string, req: { indices: readonly number[] | Int32Array }, signal: AbortSignal | undefined) {
  let response: Response;
  try {
    response = await globalThis.fetch(url, {
      method: "POST",
      signal,
      cache: "no-store",
      headers: { Accept: "application/octet-stream", "Content-Type": "application/json" },
      body: JSON.stringify({ ...req, indices: Array.from(req.indices) }),
    });
  } catch (e) {
    throw wrapFetchError(e);
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw new ArrayError("status", response.status);
  }
  const header = parseJsonHeader(response.headers.get("X-Array-Meta"));
  if (!Array.isArray(header.blocks)) throw new ArrayError("meta");
  const described = new Map<string, { offset: number; size: number }>();
  let total = 0;
  for (const b of header.blocks as { name?: unknown; offset?: unknown; shape?: unknown }[]) {
    if (typeof b.name !== "string" || typeof b.offset !== "number" || !Array.isArray(b.shape)) throw new ArrayError("meta");
    const size = (b.shape as number[]).reduce((a, v) => a * v, 1);
    if (!Number.isSafeInteger(size) || size < 0) throw new ArrayError("meta");
    described.set(b.name, { offset: b.offset, size });
    total = Math.max(total, b.offset + size);
  }
  if (total * 4 > MAX_BODY_BYTES) throw new ArrayError("meta");
  const all = new Float32Array(await readExactly(response, total * 4));
  const block = (name: string): Float32Array | null => {
    const d = described.get(name);
    return d === undefined ? null : all.subarray(d.offset, d.offset + d.size);
  };
  return { header, block };
}

function percentiles(a: Float32Array | null, g: number): Percentiles | null {
  return a === null ? null : { p5: a.subarray(0, g), p50: a.subarray(g, 2 * g), p95: a.subarray(2 * g, 3 * g) };
}

export async function fetchRegionData(req: RegionRequestBody, signal?: AbortSignal): Promise<RegionData> {
  const { header, block } = await postBlocks(DATA_REGION_URL, req, signal);
  const meta = header as unknown as RegionDataMeta;
  const g = meta.n_gates;
  const curves = block("curves");
  const index = block("curve_index");
  const obs = percentiles(block("obs_pct"), g);
  const nValid = block("n_valid");
  if (curves === null || index === null || obs === null || nValid === null) throw new ArrayError("meta");
  return {
    meta,
    nGates: g,
    nCurves: meta.n_curves,
    curves,
    curveIndex: Int32Array.from(index),
    obs,
    nValid,
    std: percentiles(block("std_pct"), g),
    prior: percentiles(block("prior_pct"), g),
    curve: (j) => curves.subarray(j * g, (j + 1) * g),
  };
}

export async function fetchRegionPosterior(req: RegionPosteriorRequestBody, signal?: AbortSignal): Promise<RegionPosterior> {
  const { header, block } = await postBlocks(DATA_REGION_POSTERIOR_URL, req, signal);
  const meta = header as unknown as RegionPosteriorMeta;
  const post = percentiles(block("post_pct"), meta.n_gates);
  const index = block("post_index");
  if (post === null || index === null) throw new ArrayError("meta");
  return { meta, nGates: meta.n_gates, post, postIndex: Int32Array.from(index), nPost: meta.n_post_soundings };
}

/** The legend toggles (viz-dev's `RegionLayers`); the observed p50 is always drawn. */
export interface RegionLayers {
  readonly curves: boolean;
  readonly envelope: boolean;
  readonly noise: boolean;
  readonly prior: boolean;
  readonly posterior: boolean;
}

export const DEFAULT_REGION_LAYERS: RegionLayers = Object.freeze({ curves: true, envelope: true, noise: true, prior: true, posterior: true });

export interface RegionDataPlotProps {
  data: RegionData | null;
  posterior: RegionPosterior | null;
  posteriorLoading: boolean;
  layers: RegionLayers;
  stale: boolean;
  height?: number;
  lineOf?: ((index: number) => number | null) | null;
}

/** Stand-in: viz-dev's canvas plot replaces it (no drawing here). */
export function RegionDataPlot({ stale }: RegionDataPlotProps) {
  return createElement("div", { role: "img", "aria-label": "Region data plot", style: { opacity: stale ? 0.4 : 1 } });
}

/** The data browser's purpose lines of the map tools (viz-dev's `DATA_BROWSER_TOOL_PURPOSE`, passed as `toolPurpose`). */
export const DATA_BROWSER_TOOL_PURPOSE: Readonly<Partial<Record<MapTool, string>>> = {
  pan: "Pan: drag to move, wheel to zoom. Click a dot to see its data.",
  lasso: "Lasso: select soundings to plot all their data. Drag a free shape; the data appear below the map.",
  box: "Box: select soundings to plot all their data. Drag a rectangle; the data appear below the map.",
};

/** MapView with the per-view override of the tool purpose lines (viz-dev's `toolPurpose` prop). */
export type MapViewWithPurposeProps = MapViewProps & { toolPurpose?: Readonly<Partial<Record<MapTool, string>>> };
export const MapView = VizMapView as ComponentType<MapViewWithPurposeProps>;
