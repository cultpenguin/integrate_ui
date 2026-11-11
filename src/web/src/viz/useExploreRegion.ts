// The posterior with depth of the shared region (docs/design/explore-region.md §4–§5): 150 ms after the region settles,
// `POST explore/region` for the file, model, statistic and compare choice. A new region (its `version`), model,
// statistic or compare choice aborts what is in flight; the last answer stays (marked stale, drawn dimmed) until the new
// one arrives, and an answer of an older request is never kept. The panel never blocks.
import { useEffect, useMemo, useState } from "react";
import type { MapArray } from "./arrays";
import { exploreRegionText, fetchExploreRegion, missingStats, type ExploreRegion, type RegionStat } from "./exploreRegion";
import { countNotInverted, type NotInverted } from "./notInverted";
import { regionIndices } from "./regionData";
import type { Region } from "./selection";

/** Wait for the region to settle (a box redrawn quickly must not queue requests). */
export const EXPLORE_REGION_DELAY_MS = 150;

export interface ExploreRegionInput {
  /** The POST file (project-relative); null: nothing to ask. */
  readonly path: string | null;
  /** The model `M{model}` (1-based); null: nothing to ask. */
  readonly model: number | null;
  readonly stat: RegionStat;
  readonly compare: boolean;
  readonly map: MapArray;
  readonly region: Region | undefined;
  /** Test seam: the settle delay (default `EXPLORE_REGION_DELAY_MS`). */
  readonly delayMs?: number;
  /**
   * The POST's soundings not inverted in this run (`notInvertedOf`): counted in the region; a region of only such
   * soundings is not asked for (there is no posterior to summarise). Absent or null: none.
   */
  readonly notInverted?: NotInverted | null;
}

export interface ExploreRegionApi {
  /** The region's file indices (map mask ones x stride); null without a region of this map. */
  readonly indices: Int32Array | null;
  /** The last answer (of the current request, or of the previous one while `stale`). */
  readonly data: ExploreRegion | null;
  readonly loading: boolean;
  /** `data` belongs to an older region, model, statistic or compare choice: a new answer is on the way. */
  readonly stale: boolean;
  /** A constant message (never the server's text). */
  readonly error: string | null;
  /** The statistic asked for `data` (its `meta.stat` may differ: the fallback). */
  readonly asked: RegionStat | null;
  /** The statistics the answers proved missing from this file and model (disabled in the select). */
  readonly missing: ReadonlySet<RegionStat>;
  /** Soundings of the region not inverted in this run (left out of the statistics), and how many the runs cannot tell. */
  readonly notInverted: { readonly count: number; readonly unknown: number };
  /** Every sounding of the region was not inverted in this run: nothing is asked, the panel says so. */
  readonly noneInverted: boolean;
}

interface State {
  readonly key: string | null;
  readonly data: ExploreRegion | null;
  readonly dataKey: string | null;
  readonly asked: RegionStat | null;
  readonly loading: boolean;
  readonly error: string | null;
  /** Of `fileKey` only. */
  readonly missing: ReadonlySet<RegionStat>;
  readonly fileKey: string | null;
}

const NONE: ReadonlySet<RegionStat> = new Set();
const EMPTY: State = { key: null, data: null, dataKey: null, asked: null, loading: false, error: null, missing: NONE, fileKey: null };

export function useExploreRegion({ path, model, stat, compare, map, region, delayMs = EXPLORE_REGION_DELAY_MS, notInverted = null }: ExploreRegionInput): ExploreRegionApi {
  const stride = map.meta.stride;
  const n = map.n;
  // A mask of another map (a different length) is no region here.
  const indices = useMemo(() => (region === undefined || region.mask.length !== n || stride < 1 ? null : regionIndices(region, stride)), [region, n, stride]);
  const skipped = useMemo(() => (indices === null ? { count: 0, unknown: 0 } : countNotInverted(notInverted, indices)), [indices, notInverted]);
  const noneInverted = indices !== null && indices.length > 0 && skipped.count === indices.length;
  const fileKey = path === null || model === null ? null : `${path}|${model}`;
  const key = fileKey === null || indices === null || indices.length === 0 || noneInverted ? null : `${fileKey}|${stat}|${compare}|${region?.version ?? 0}|${stride}`;
  const [state, setState] = useState<State>(EMPTY);

  useEffect(() => {
    if (key === null || indices === null || path === null || model === null) {
      // keep what the file is known to lack while the file and model stay
      setState((s) => ({ ...EMPTY, missing: s.fileKey === fileKey ? s.missing : NONE, fileKey }));
      return;
    }
    const controller = new AbortController();
    const signal = controller.signal;
    // Keep what is drawn (it turns stale); drop an error of the previous request.
    setState((s) => ({ ...s, key, loading: true, error: null, ...(s.fileKey === fileKey ? {} : { missing: NONE, fileKey }) }));
    const timer = setTimeout(() => {
      fetchExploreRegion({ path, model, soundings: indices, stat, compare }, signal).then(
        (data) => {
          if (signal.aborted) return;
          setState((s) => {
            if (s.key !== key) return s;
            const lacking = missingStats(stat, data.meta.stat, data.meta.stat_fallback);
            const missing = lacking.length === 0 ? s.missing : new Set([...s.missing, ...lacking]);
            return { ...s, data, dataKey: key, asked: stat, loading: false, error: null, missing };
          });
        },
        (error: unknown) => {
          if (signal.aborted) return;
          setState((s) => (s.key !== key ? s : { ...s, data: null, dataKey: null, asked: null, loading: false, error: exploreRegionText(error, model) }));
        },
      );
    }, delayMs);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [key, indices, path, model, stat, compare, fileKey, delayMs]);

  const current = key !== null && state.key === key;
  return {
    indices,
    data: key === null ? null : state.data,
    loading: current && state.loading,
    stale: key !== null && state.data !== null && state.dataKey !== key,
    error: current ? state.error : null,
    asked: key === null ? null : state.asked,
    missing: state.fileKey === fileKey ? state.missing : NONE,
    notInverted: skipped,
    noneInverted,
  };
}
