// The soundings of the shared selection as file indices (docs/design/inversion-rejection.md §4) and the carry-over of
// the selection when the page opens from (or returns to) a DATA file view (§1: "the page keeps that file's shared
// selection"). Everything goes through the one selection store (AGENT.md rule 6); nothing here keeps its own copy.
import { useEffect, useMemo, useState } from "react";
import { fetchDataLine, isAbort, regionIndices, setFocus, setLine, setProfile, setRegion, type DataSource, type MapArray, type Region, type Selection } from "../../viz";

/** The file indices of the region, when it is a region of this map (one byte per map point), else `null`. */
export function regionSoundings(map: MapArray | null, region: Region | undefined): Int32Array | null {
  if (map === null || region === undefined || region.mask.length !== map.n) return null;
  return regionIndices(region, map.meta.stride);
}

/** The soundings of `line` read from an undecimated map (`null` when the map is decimated or has no such line). */
export function lineFromMap(map: MapArray, line: number): number[] | null {
  if (map.meta.stride !== 1) return null;
  const out: number[] = [];
  for (let i = 0; i < map.n; i++) if (map.line[i] === line) out.push(i);
  return out.length > 0 ? out : null;
}

/**
 * The file indices of the soundings of `line` (`wanted` false: none): from the map when it shows every sounding, else
 * from the data browser's line route (one request per line).
 */
export function useLineSoundings(source: DataSource | null, map: MapArray | null, dataId: number | null, line: number | null, wanted: boolean): { indices: number[] | null; loading: boolean } {
  const fromMap = useMemo(() => (wanted && map !== null && line !== null ? lineFromMap(map, line) : null), [wanted, map, line]);
  const decimated = map !== null && map.meta.stride !== 1;
  const [fetched, setFetched] = useState<{ key: string; indices: number[] | null } | null>(null);
  const key = source === null || dataId === null || line === null ? null : `${source.path}|${dataId}|${line}`;
  useEffect(() => {
    if (!wanted || !decimated || source === null || dataId === null || line === null || key === null) return;
    const controller = new AbortController();
    fetchDataLine(source, dataId, line, controller.signal).then(
      (data) => {
        if (!controller.signal.aborted) setFetched({ key, indices: Array.from(data.soundingIndex, (v) => Math.round(v)) });
      },
      (error: unknown) => {
        if (!isAbort(error) && !controller.signal.aborted) setFetched({ key, indices: null });
      },
    );
    return () => controller.abort();
  }, [wanted, decimated, source, dataId, line, key]);
  if (!wanted) return { indices: null, loading: false };
  if (!decimated) return { indices: fromMap, loading: false };
  const hit = fetched !== null && fetched.key === key;
  return { indices: hit ? fetched.indices : null, loading: !hit && key !== null };
}

/** Publish a saved selection again (after a view change dropped it with `clear()`). */
export function restoreSelection(s: Selection): void {
  if (s.focus !== null) setFocus(s.focus, s.line);
  else setLine(s.line);
  if (s.region !== undefined) setRegion(s.region.mask, s.region.count, s.region.source);
  if (s.profile !== undefined) setProfile(s.profile.polyline, s.profile.buffer);
}
