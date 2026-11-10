// The data of the map's lasso or box region for the data browser's one data plot (docs/design/data-browser.md
// "One data plot: focus and region", §Loading): 150 ms after the region settles, the observed curves and percentiles
// (`/data/region`, `n_curves: NSHOWMAX`) and, for a POST file, the posterior predicted realizations
// (`/data/region/posterior`, `n_post_curves: NSHOWMAX, percentiles: false`) are asked IN PARALLEL, each with its own
// loading state. A new region, data type or PRIOR aborts what is in flight; the last answers stay (marked stale) until
// the new ones arrive, and an answer of an older request is never kept.
import { useEffect, useMemo, useState } from "react";
import {
  fetchRegionData,
  fetchRegionPosterior,
  isAbort,
  regionIndices,
  type DataPlotRegion,
  type MapArray,
  type Region,
  type RegionData,
  type RegionPosterior,
} from "../viz";
import { NSHOWMAX } from "./useDataBrowser";
import { exploreText } from "./useExplore";

/** Wait for the region to settle (a box redrawn quickly must not queue requests). */
export const REGION_DELAY_MS = 150;

export interface RegionDataInput {
  readonly path: string;
  /** The PRIOR chosen for a DATA file (null: none, and always null for a POST file). */
  readonly prior: string | null;
  readonly dataId: number | null;
  readonly map: MapArray | null;
  readonly region: Region | undefined;
  readonly isPost: boolean;
  /** False when there is no observed data to read (a POST whose DATA file is missing). */
  readonly enabled: boolean;
  /** The focused sounding (file index): only `focusInRegion` depends on it, never a request. */
  readonly focus?: number | null;
  /** LINE of a file sounding (`mapLineOf(map)`): the plot's tooltip and the focus of a clicked curve. */
  readonly lineOf?: ((index: number) => number | null) | null;
  /** A merged POST (`f5_post_bin`): the plot draws no prior layer in region mode. */
  readonly merged?: boolean;
}

export interface RegionDataApi {
  /** The region's file indices; null without a region of this map. */
  readonly indices: Int32Array | null;
  /** The last observed answer (of the current request, or the previous one while `stale`). */
  readonly data: RegionData | null;
  readonly loading: boolean;
  /** `data` belongs to an older region, data type or PRIOR: a new answer is on the way. */
  readonly stale: boolean;
  readonly error: string | null;
  /** The last posterior answer (POST files only; of the current request, or the previous one while `posteriorStale`). */
  readonly posterior: RegionPosterior | null;
  readonly posteriorStale: boolean;
  readonly posteriorLoading: boolean;
  readonly posteriorError: string | null;
  /** What the data plot draws: null (single mode) without a region holding at least one sounding. */
  readonly plot: DataPlotRegion | null;
}

interface State {
  /** The request the loading flags and errors belong to. */
  readonly key: string | null;
  readonly data: RegionData | null;
  readonly dataKey: string | null;
  readonly loading: boolean;
  readonly error: string | null;
  readonly posterior: RegionPosterior | null;
  readonly posteriorKey: string | null;
  readonly posteriorLoading: boolean;
  readonly posteriorError: string | null;
}

const EMPTY: State = {
  key: null,
  data: null,
  dataKey: null,
  loading: false,
  error: null,
  posterior: null,
  posteriorKey: null,
  posteriorLoading: false,
  posteriorError: null,
};

/** Whether the file sounding `focus` is one of the region's map points (`mask` over every `stride`th sounding). */
export function focusInRegion(region: Pick<Region, "mask"> | undefined, stride: number, focus: number | null | undefined): boolean {
  if (region === undefined || focus === null || focus === undefined || stride < 1 || focus < 0 || focus % stride !== 0) return false;
  return region.mask[focus / stride] === 1;
}

export function useRegionData({ path, prior, dataId, map, region, isPost, enabled, focus = null, lineOf = null, merged = false }: RegionDataInput): RegionDataApi {
  const stride = map?.meta.stride ?? 0;
  const n = map?.n ?? -1;
  // A mask of another map (a different length) is no region here.
  const indices = useMemo(
    () => (region === undefined || region.mask.length !== n || stride < 1 ? null : regionIndices(region, stride)),
    [region, n, stride],
  );
  const key = indices === null || indices.length === 0 || dataId === null || !enabled ? null : `${path}|${prior ?? ""}|${dataId}|${isPost}|${region?.version ?? 0}|${stride}`;
  const [state, setState] = useState<State>(EMPTY);

  useEffect(() => {
    if (key === null || indices === null || dataId === null) {
      setState(EMPTY);
      return;
    }
    const controller = new AbortController();
    const signal = controller.signal;
    // Keep what is drawn (it turns stale); drop the errors of the previous request.
    setState((s) => ({ ...s, key, loading: true, error: null, posteriorLoading: isPost, posteriorError: null }));
    const timer = setTimeout(() => {
      const ii = indices;
      // Both requests at once: the posterior no longer waits for the observed answer.
      fetchRegionData({ path, data: dataId, indices: ii, n_curves: NSHOWMAX, ...(prior === null ? {} : { prior }) }, signal).then(
        (data) => {
          if (!signal.aborted) setState((s) => (s.key !== key ? s : { ...s, data, dataKey: key, loading: false, error: null }));
        },
        (error: unknown) => {
          if (!isAbort(error) && !signal.aborted) {
            setState((s) => (s.key !== key ? s : { ...s, data: null, dataKey: null, loading: false, error: exploreText(error) }));
          }
        },
      );
      if (!isPost) return;
      fetchRegionPosterior({ path, data: dataId, indices: ii, n_post_curves: NSHOWMAX, percentiles: false }, signal).then(
        (posterior) => {
          if (!signal.aborted) setState((s) => (s.key !== key ? s : { ...s, posterior, posteriorKey: key, posteriorLoading: false, posteriorError: null }));
        },
        (error: unknown) => {
          if (!isAbort(error) && !signal.aborted) {
            setState((s) => (s.key !== key ? s : { ...s, posterior: null, posteriorKey: null, posteriorLoading: false, posteriorError: exploreText(error) }));
          }
        },
      );
    }, REGION_DELAY_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
    // `key` stands for path, prior, data type, file kind, region version and stride; `indices` follows the region
  }, [key]);

  const current = key !== null && state.key === key;
  const data = key === null ? null : state.data;
  const posterior = key === null || !isPost ? null : state.posterior;
  const stale = data !== null && state.dataKey !== key;
  const posteriorStale = posterior !== null && state.posteriorKey !== key;
  const loading = key !== null && (!current || state.loading);
  const posteriorLoading = key !== null && isPost && (!current || state.posteriorLoading);
  const error = current ? state.error : null;
  const posteriorError = current ? state.posteriorError : null;
  const inRegion = focusInRegion(region, stride, focus);
  const version = region?.version ?? 0;
  const nSelected = indices?.length ?? 0;

  const plot = useMemo<DataPlotRegion | null>(
    () =>
      key === null || nSelected < 1
        ? null
        : {
            nSelected,
            version,
            data,
            stale,
            loading,
            error,
            posterior,
            posteriorStale,
            posteriorLoading,
            posteriorError,
            focusInRegion: inRegion,
            lineOf,
            merged: isPost && merged,
          },
    [key, nSelected, version, data, stale, loading, error, posterior, posteriorStale, posteriorLoading, posteriorError, inRegion, lineOf, isPost, merged],
  );

  return { indices, data, loading, stale, error, posterior, posteriorStale, posteriorLoading, posteriorError, plot };
}
