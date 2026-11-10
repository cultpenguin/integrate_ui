// The data side of the data browser (plan "Data browser"): the summary of a DATA file (alone or with a chosen PRIOR)
// or of the DATA a POST file names, the map, the observed data of the selected line (one request per line, kept in a
// small cache, so stepping along a line needs no request), the prior's data (once per data type) and, for a POST
// file, the posterior's predicted data of the focus sounding (after a short pause, so only the sounding the user stops
// on is fetched). The selection (focus, line) lives only in the viz store.
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import {
  ArrayError,
  buildStepIndex,
  clear,
  composeSounding,
  fetchDataLine,
  fetchDataMap,
  fetchDataSounding,
  fetchDataSummary,
  fetchPriorData,
  getSelection,
  isAbort,
  isStepKey,
  pointOfSounding,
  setFocus,
  stepFor,
  useSelection,
  type DataMapSelector,
  type DataSource,
  type DataSummary,
  type LineData,
  type MapArray,
  type PriorData,
  type SoundingData,
} from "../viz";
import { exploreText, type Loaded } from "./useExplore";

const IDLE = { status: "idle", data: null, error: null } as const;
const LOADING = { status: "loading", data: null, error: null } as const;
/** Posterior predicted data: only the sounding the user stops on is fetched. */
export const POSTERIOR_DELAY_MS = 120;
/**
 * Nshowmax (docs/design/data-browser.md §Nshowmax): the cap of every curve family the data plot draws: prior
 * realizations, posterior predicted realizations and, in region mode, observed curves. The library's own
 * `plot_data_prior_post(..., nr=200)` default.
 */
export const NSHOWMAX = 200;
export const LINE_CACHE = 8;

export const NO_DATA_TEXT = "This file holds no observed data that can be shown (no /D1 d_obs, or the arrays are missing)";

export function dataText(error: unknown): string {
  if (error instanceof ArrayError && error.kind === "status" && error.status === 409) return NO_DATA_TEXT;
  return exploreText(error);
}

/** The map is coloured by the observed data at one data number of the chosen data type, or by a scalar. */
export type DataColour = { readonly mode: "gate"; readonly gate: number } | { readonly mode: "scalar"; readonly scalar: string };

export interface DataBrowserApi {
  summary: Loaded<DataSummary>;
  dataId: number | null;
  setDataId: (id: number) => void;
  colour: DataColour | null;
  setColour: (c: DataColour) => void;
  map: Loaded<MapArray>;
  /** The observed (and prior, and posterior) data of the focus, composed for the data plot. */
  sounding: SoundingData | null;
  soundingLoading: boolean;
  soundingError: string | null;
  focus: number | null;
  line: number | null;
  /** The observed data +- 2 std (positive values) of the whole loaded line: where the data plot's axis starts. */
  lineRange: { lo: number; hi: number } | null;
  /** Arrow keys, Page Up/Down, Home, End: move the focus (put it on the element around map and plot). */
  onKeyDown: (e: KeyboardEvent<HTMLElement>) => void;
}

/** The data number a map starts with: a third into the data (early times of a transient are often saturated). */
export const initialGate = (nData: number): number => Math.max(0, Math.min(nData - 1, Math.floor(nData / 3)));

const sameSource = (a: DataSource | null, b: DataSource | null): boolean => a?.path === b?.path && a?.prior === b?.prior;

export function useDataBrowser(source: DataSource | null): DataBrowserApi {
  const selection = useSelection();
  // A stable source object: callers may pass a fresh one per render.
  const sourceRef = useRef<DataSource | null>(source);
  if (!sameSource(sourceRef.current, source)) sourceRef.current = source;
  const src = sourceRef.current;
  const path = src?.path ?? null;

  const [summary, setSummary] = useState<Loaded<DataSummary>>(IDLE);
  const [dataId, setDataIdState] = useState<number | null>(null);
  const [colour, setColour] = useState<DataColour | null>(null);
  const [map, setMap] = useState<Loaded<MapArray>>(IDLE);
  const [line, setLineData] = useState<LineData | null>(null);
  const [prior, setPrior] = useState<PriorData | null>(null);
  const [posterior, setPosterior] = useState<Loaded<SoundingData>>(IDLE);
  const lineCache = useRef(new Map<string, LineData>());

  // A new file drops the selection (one selection model: it does not survive a change of file).
  useEffect(() => {
    lineCache.current.clear();
    return () => clear();
  }, [path]);

  useEffect(() => {
    setLineData(null);
    setPrior(null);
    setPosterior(IDLE);
    if (src === null) {
      setSummary(IDLE);
      setDataIdState(null);
      setColour(null);
      setMap(IDLE);
      return;
    }
    lineCache.current.clear();
    const controller = new AbortController();
    setSummary((s) => (s.data !== null && s.data.n_soundings > 0 ? { status: "loading", data: s.data, error: null } : LOADING));
    fetchDataSummary(src, controller.signal).then(
      (data) => {
        if (controller.signal.aborted) return;
        setSummary({ status: "ok", data, error: null });
        setDataIdState((current) => {
          if (current !== null && data.data_types.some((t) => t.id === current)) return current;
          return (data.data_types.find((t) => t.n_data > 1) ?? data.data_types[0])?.id ?? null;
        });
        setColour((c) => {
          if (c !== null && (c.mode === "gate" ? data.data_types.length > 0 : data.scalars.includes(c.scalar))) return c;
          const first = data.data_types.find((t) => t.n_data > 1) ?? data.data_types[0];
          if (first !== undefined) return { mode: "gate", gate: initialGate(first.n_data) };
          const scalar = data.scalars[0];
          return scalar === undefined ? null : { mode: "scalar", scalar };
        });
      },
      (error: unknown) => {
        if (!isAbort(error) && !controller.signal.aborted) setSummary({ status: "error", data: null, error: dataText(error) });
      },
    );
    return () => controller.abort();
  }, [src]);

  const summaryData = summary.data;
  const type = summaryData?.data_types.find((t) => t.id === dataId) ?? null;
  const nData = type?.n_data ?? 0;

  const mapSelector: DataMapSelector | null = useMemo(() => {
    if (colour === null) return null;
    if (colour.mode === "scalar") return { scalar: colour.scalar };
    if (dataId === null || nData === 0) return null;
    return { data: dataId, gate: Math.min(colour.gate, nData - 1) };
  }, [colour, dataId, nData]);
  const selectorKey = mapSelector === null ? "" : JSON.stringify(mapSelector);

  useEffect(() => {
    if (src === null || summaryData === null || mapSelector === null || !summaryData.has_geometry) return;
    const controller = new AbortController();
    setMap((m) => ({ status: "loading", data: m.data, error: null }));
    fetchDataMap(src, mapSelector, controller.signal).then(
      (data) => {
        if (!controller.signal.aborted) setMap({ status: "ok", data, error: null });
      },
      (error: unknown) => {
        if (!isAbort(error) && !controller.signal.aborted) setMap({ status: "error", data: null, error: dataText(error) });
      },
    );
    return () => controller.abort();
    // `selectorKey` stands for `mapSelector` (a new object per render with the same content)
  }, [src, summaryData, selectorKey]);

  // Start on the first sounding so the plot shows data at once (the user then clicks or steps).
  const mapData = map.data;
  useEffect(() => {
    if (mapData === null || getSelection().focus !== null || mapData.n === 0) return;
    const l = mapData.line[0] as number;
    setFocus(0, Number.isFinite(l) ? l : null);
  }, [mapData]);

  const lineId = selection.line;
  useEffect(() => {
    if (src === null || dataId === null || lineId === null || (summaryData?.lines.length ?? 0) === 0 || !summaryData?.data_found) {
      setLineData(null);
      return;
    }
    const key = `${dataId}:${lineId}`;
    const cached = lineCache.current.get(key);
    if (cached !== undefined) {
      lineCache.current.delete(key); // most recently used last
      lineCache.current.set(key, cached);
      setLineData(cached);
      return;
    }
    const controller = new AbortController();
    fetchDataLine(src, dataId, lineId, controller.signal).then(
      (data) => {
        if (controller.signal.aborted) return;
        lineCache.current.set(key, data);
        while (lineCache.current.size > LINE_CACHE) lineCache.current.delete(lineCache.current.keys().next().value as string);
        setLineData(data);
      },
      () => {
        if (!controller.signal.aborted) setLineData(null); // the sounding route still answers for one sounding
      },
    );
    return () => controller.abort();
  }, [src, summaryData, dataId, lineId]);

  const priorFound = summaryData?.prior_found === true && type?.prior_compatible === true;
  // A merged posterior has one prior per flight-height interval: its curves come with each sounding instead.
  const merged = (summaryData?.n_bins ?? 0) > 0;
  useEffect(() => {
    setPrior(null);
    if (src === null || dataId === null || !priorFound || merged) return;
    const controller = new AbortController();
    fetchPriorData(src, dataId, NSHOWMAX, controller.signal).then(
      (data) => {
        if (!controller.signal.aborted) setPrior(data);
      },
      () => undefined, // no prior curves: the plot shows the observed data alone
    );
    return () => controller.abort();
  }, [src, dataId, priorFound, merged]);

  // One sounding from the server: always with a POST file (predicted data, T, EV, CHI2), else only when the focus
  // is not in the loaded line block (no LINE, or the line is still loading).
  const focus = selection.focus;
  const inLine = line !== null && line.meta.dataId === dataId && focus !== null && line.positionOf(focus) >= 0;
  const needSounding = src !== null && dataId !== null && focus !== null && summaryData?.data_found === true && (summaryData.has_post || !inLine);
  useEffect(() => {
    if (!needSounding || src === null || dataId === null || focus === null) {
      setPosterior((s) => (s.status === "loading" ? { ...s, status: "ok" } : s)); // a cancelled request is not loading
      return;
    }
    const controller = new AbortController();
    setPosterior((s) => ({ status: "loading", data: s.data, error: null }));
    const timer = setTimeout(() => {
      fetchDataSounding(src, dataId, focus, NSHOWMAX, controller.signal, merged ? NSHOWMAX : 0).then(
        (data) => {
          if (!controller.signal.aborted) setPosterior({ status: "ok", data, error: null });
        },
        (error: unknown) => {
          if (!isAbort(error) && !controller.signal.aborted) setPosterior((s) => ({ status: "error", data: s.data, error: exploreText(error, "sounding") }));
        },
      );
    }, POSTERIOR_DELAY_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [needSounding, src, dataId, focus, merged]);

  const sounding = useMemo(() => {
    if (focus === null || type === null) return null;
    const at = inLine && line !== null ? line.positionOf(focus) : -1;
    const fromServer = posterior.data !== null && posterior.data.meta.index === focus && posterior.data.meta.nGates === type.n_data ? posterior.data : null;
    // The previous answer of the same data type: its curves stay (faded) until the new sounding's arrive.
    const previous = posterior.data !== null && posterior.data.meta.nGates === type.n_data ? posterior.data : null;
    const obs = at >= 0 && line !== null ? line.obs(at) : (fromServer?.dObs ?? null);
    const std = at >= 0 && line !== null ? line.std(at) : (fromServer?.dStd ?? null);
    if (obs === null && fromServer === null) return null;
    const what = [type.label ?? type.name ?? `D${type.id}`, type.unit === null || type.unit === undefined ? null : `(${type.unit})`].filter(Boolean).join(" ");
    return composeSounding({
      index: focus,
      nData: type.n_data,
      label: `Sounding ${focus}${selection.line === null ? "" : `, line ${selection.line}`}, D${type.id} ${what}`,
      obs,
      std,
      noiseSource: at >= 0 && line !== null ? line.meta.noiseSource : (fromServer?.meta.noiseSource ?? "none"),
      posterior: fromServer ?? previous,
      allowStale: true,
      prior,
      line: selection.line,
      priorFound,
    });
  }, [focus, type, inLine, line, posterior.data, prior, selection.line, priorFound]);

  // Until the new focus has data (its line block or its answer is still on the way, a few tens of ms after a jump to
  // another line), the plot keeps the last sounding it showed, with that sounding's own title: it never collapses
  // to an empty box and back, which made the page below jump.
  const lastShown = useRef<SoundingData | null>(null);
  if (sounding !== null) lastShown.current = sounding;
  const held = lastShown.current;
  const shown = sounding ?? (focus !== null && type !== null && held !== null && held.meta.nGates === type.n_data ? held : null);

  const lineRange = useMemo(() => {
    if (line === null || line.meta.dataId !== dataId) return null;
    let lo = Infinity;
    let hi = -Infinity;
    for (let i = 0; i < line.n; i++) {
      const obs = line.obs(i);
      const std = line.std(i);
      for (let k = 0; k < obs.length; k++) {
        const v = obs[k] as number;
        const s = Number.isFinite(std[k] as number) ? 2 * (std[k] as number) : 0;
        for (const x of [v - s, v, v + s]) {
          if (!(x > 0) || !Number.isFinite(x)) continue;
          if (x < lo) lo = x;
          if (x > hi) hi = x;
        }
      }
    }
    return lo <= hi ? { lo, hi } : null;
  }, [line, dataId]);

  const stepIndex = useMemo(() => (mapData === null ? null : buildStepIndex(mapData)), [mapData]);
  const onKeyDown = useCallback(
    (e: KeyboardEvent<HTMLElement>) => {
      if (mapData === null || stepIndex === null || e.ctrlKey || e.metaKey || e.altKey || !isStepKey(e.key)) return;
      const target = e.target as HTMLElement | null;
      if (target !== null && ["INPUT", "SELECT", "TEXTAREA"].includes(target.tagName)) return; // a slider keeps its keys
      const p = pointOfSounding(mapData, getSelection().focus);
      if (p < 0) return;
      e.preventDefault();
      const q = stepFor(mapData, stepIndex, p, e.key, e.shiftKey);
      if (q === p) return;
      const l = mapData.line[q] as number;
      setFocus(q * mapData.meta.stride, Number.isFinite(l) ? l : null);
    },
    [mapData, stepIndex],
  );

  return {
    summary,
    dataId,
    setDataId: (id) => {
      setDataIdState(id);
      const t = summaryData?.data_types.find((x) => x.id === id);
      setColour((c) => (c !== null && c.mode === "gate" && t !== undefined ? { mode: "gate", gate: Math.min(c.gate, t.n_data - 1) } : c));
    },
    colour,
    setColour,
    map,
    sounding: shown,
    soundingLoading: posterior.status === "loading" || (shown !== null && shown !== sounding),
    soundingError: shown === null ? posterior.error : null,
    focus,
    line: selection.line,
    lineRange,
    onKeyDown,
  };
}
