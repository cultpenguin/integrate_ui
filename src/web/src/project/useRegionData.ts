// The data of the map's lasso or box region in the data browser (docs/design/data-browser.md "Region data panel"):
// 150 ms after the region settles, the observed curves and envelope (`/data/region`); for a POST file, once those
// arrived, the posterior predicted band (`/data/region/posterior`, its own loading state). A new region, data type or
// PRIOR aborts what is in flight; the last answer stays (marked stale) until the new one arrives, and an answer of an
// older request is never kept.
import { useEffect, useMemo, useState } from "react";
import { isAbort, type MapArray, type Region } from "../viz";
import { REGION_CURVES, REGION_POSTERIOR_NR, REGION_POSTERIOR_SOUNDINGS } from "./regionPanel";
import { fetchRegionData, fetchRegionPosterior, regionIndices, type RegionData, type RegionPosterior } from "./regionShim";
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
}

export interface RegionDataApi {
  /** The region's file indices; null without a region of this map (no panel). */
  readonly indices: Int32Array | null;
  /** The last observed answer (of the current request, or the previous one while `stale`). */
  readonly data: RegionData | null;
  readonly loading: boolean;
  /** `data` belongs to an older region, data type or PRIOR: a new answer is on the way. */
  readonly stale: boolean;
  readonly error: string | null;
  readonly posterior: RegionPosterior | null;
  readonly posteriorLoading: boolean;
  readonly posteriorError: string | null;
}

interface State {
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

export function useRegionData({ path, prior, dataId, map, region, isPost, enabled }: RegionDataInput): RegionDataApi {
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
    // Keep what is drawn (it turns stale); drop an error of the previous request.
    setState((s) => ({ ...s, key, loading: true, error: null, posteriorLoading: false, posteriorError: null }));
    const timer = setTimeout(() => {
      const ii = indices;
      fetchRegionData({ path, data: dataId, indices: ii, n_curves: REGION_CURVES, ...(prior === null ? {} : { prior }) }, signal).then(
        (data) => {
          if (signal.aborted) return;
          setState((s) =>
            s.key !== key
              ? s
              : { ...s, data, dataKey: key, loading: false, error: null, posterior: null, posteriorKey: null, posteriorLoading: isPost, posteriorError: null },
          );
          if (!isPost) return;
          fetchRegionPosterior(
            { path, data: dataId, indices: ii, n_curves: REGION_CURVES, max_soundings: REGION_POSTERIOR_SOUNDINGS, nr: REGION_POSTERIOR_NR },
            signal,
          ).then(
            (posterior) => {
              if (!signal.aborted) setState((s) => (s.key !== key ? s : { ...s, posterior, posteriorKey: key, posteriorLoading: false }));
            },
            (error: unknown) => {
              if (!isAbort(error) && !signal.aborted) {
                setState((s) => (s.key !== key ? s : { ...s, posteriorLoading: false, posteriorError: exploreText(error) }));
              }
            },
          );
        },
        (error: unknown) => {
          if (!isAbort(error) && !signal.aborted) {
            setState((s) => (s.key !== key ? s : { ...s, data: null, dataKey: null, posterior: null, posteriorKey: null, loading: false, error: exploreText(error) }));
          }
        },
      );
    }, REGION_DELAY_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
    // `key` stands for path, prior, data type, region version and stride; `indices` follows the region
  }, [key]);

  if (key === null) {
    return { indices, data: null, loading: false, stale: false, error: null, posterior: null, posteriorLoading: false, posteriorError: null };
  }
  const stale = state.data !== null && state.dataKey !== key;
  return {
    indices,
    data: state.data,
    loading: state.key !== key || state.loading,
    stale,
    error: state.key === key ? state.error : null,
    // a posterior is drawn only with the observed answer it belongs to
    posterior: state.posterior !== null && state.posteriorKey === state.dataKey ? state.posterior : null,
    posteriorLoading: state.key === key && state.posteriorLoading,
    posteriorError: state.key === key ? state.posteriorError : null,
  };
}
