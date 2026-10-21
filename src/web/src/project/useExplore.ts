// The data side of the Explore panel: summary, the colour choice, the map and the section of the
// selected line. The selection (line, focus) lives only in the viz store (one selection model); this
// hook reads it and resets it when the file changes or closes. Every request carries an AbortSignal,
// so an answer for a file, colour or line the user already left is never applied.
import { useEffect, useState } from "react";
import {
  ArrayError,
  clear,
  fetchMap,
  fetchSection,
  fetchSounding,
  fetchSummary,
  getSelection,
  isAbort,
  setLine,
  useSelection,
  type ExploreSummary,
  type MapArray,
  type SectionArray,
  type SoundingData,
} from "../viz";
import { statusMessage } from "./errors";
import type { Status } from "./useProject";

export interface Loaded<T> {
  status: Status;
  data: T | null;
  error: string | null;
}

const MAP_DELAY_MS = 80;
/** Arrow-key stepping through soundings: only the one the user stops on is fetched. */
const SOUNDING_DELAY_MS = 120;
const SOUNDING_REALIZATIONS = 100;
const IDLE = { status: "idle", data: null, error: null } as const;
const LOADING = { status: "loading", data: null, error: null } as const;

export interface Colour {
  /** `stat`: a statistic of a model at a depth layer; `scalar`: a per-sounding scalar such as EV. */
  mode: "stat" | "scalar";
  model: number;
  stat: string;
  /** The class of stat "P" (discrete models), else null. */
  classId: number | null;
  layer: number;
  scalar: string;
}

export interface ExploreApi {
  summary: Loaded<ExploreSummary>;
  colour: Colour | null;
  setColour: (patch: Partial<Colour>) => void;
  map: Loaded<MapArray>;
  section: Loaded<SectionArray>;
  /** The data and models of the focus sounding; the previous one stays while the next loads. */
  sounding: Loaded<SoundingData>;
  line: number | null;
  focus: number | null;
  /** The summary says there is something to explore (geometry plus a model or a scalar). */
  available: boolean;
}

export function exploreText(error: unknown, kind: "explore" | "sounding" = "explore"): string {
  if (error instanceof ArrayError) {
    if (error.kind === "status") return statusMessage(kind, error.status);
    if (error.kind === "network") return statusMessage(kind, null);
    return "The array data could not be read";
  }
  return statusMessage(kind, null);
}

type SummaryModel = ExploreSummary["models"][number];

/** Mode for a discrete model, Median for a continuous one (else the first statistic the model has). */
export function defaultStat(model: SummaryModel): string {
  const wanted = model.is_discrete ? "Mode" : "Median";
  return model.stats.includes(wanted) ? wanted : (model.stats[0] ?? wanted);
}

/** The class a probability map starts with: the first class of the model. */
export function defaultClass(model: SummaryModel, stat: string): number | null {
  return stat === "P" ? (model.class_ids[0] ?? null) : null;
}

function initialColour(summary: ExploreSummary): Colour | null {
  const model = summary.models[0];
  const scalar = summary.scalars[0] ?? "";
  if (model !== undefined) {
    const stat = defaultStat(model);
    return { mode: "stat", model: model.index, stat, classId: defaultClass(model, stat), layer: Math.min(10, model.n_layers - 1), scalar };
  }
  if (summary.has_geometry && scalar !== "") {
    return { mode: "scalar", model: 1, stat: "Median", classId: null, layer: 0, scalar };
  }
  return null;
}

export function useExplore(path: string | null): ExploreApi {
  const selection = useSelection();
  const [summary, setSummary] = useState<Loaded<ExploreSummary>>(IDLE);
  const [colour, setColourState] = useState<Colour | null>(null);
  const [map, setMap] = useState<Loaded<MapArray>>(IDLE);
  const [section, setSection] = useState<Loaded<SectionArray>>(IDLE);
  const [sounding, setSounding] = useState<Loaded<SoundingData>>(IDLE);

  useEffect(() => {
    setColourState(null);
    setMap(IDLE);
    setSection(IDLE);
    setSounding(IDLE);
    if (path === null) {
      setSummary(IDLE);
      return;
    }
    const controller = new AbortController();
    setSummary(LOADING);
    fetchSummary(path, controller.signal).then(
      (data) => {
        if (controller.signal.aborted) return;
        setSummary({ status: "ok", data, error: null });
        setColourState(initialColour(data));
        const first = data.lines[0];
        if (getSelection().line === null && first !== undefined) setLine(first.id);
      },
      (error: unknown) => {
        if (!isAbort(error) && !controller.signal.aborted) setSummary({ status: "error", data: null, error: exploreText(error) });
      },
    );
    return () => {
      controller.abort();
      clear(); // one selection: it does not survive a change of file or closing the project
    };
  }, [path]);

  const layer = colour?.layer ?? 0;
  const mode = colour?.mode;
  const model = colour?.model;
  const stat = colour?.stat;
  const classId = colour?.classId ?? undefined;
  const scalar = colour?.scalar;
  const summaryData = summary.data;

  useEffect(() => {
    if (path === null || summaryData === null || mode === undefined) return;
    const selector =
      mode === "scalar"
        ? { scalar: scalar ?? "" }
        : { model: model ?? 1, stat: stat ?? "Median", layer, ...(classId === undefined ? {} : { classId }) };
    const controller = new AbortController();
    setMap((m) => ({ status: "loading", data: m.data, error: null }));
    // A short delay collapses a drag of the layer slider into one request.
    const timer = setTimeout(() => {
      fetchMap(path, selector, controller.signal).then(
        (data) => {
          if (!controller.signal.aborted) setMap({ status: "ok", data, error: null });
        },
        (error: unknown) => {
          if (!isAbort(error) && !controller.signal.aborted) {
            setMap({ status: "error", data: null, error: exploreText(error) });
          }
        },
      );
    }, MAP_DELAY_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [path, summaryData, mode, model, stat, classId, scalar, layer]);

  const line = selection.line;
  const hasModels = (summaryData?.models.length ?? 0) > 0;

  useEffect(() => {
    if (path === null || summaryData === null || !hasModels || line === null || model === undefined) {
      setSection(IDLE);
      return;
    }
    const controller = new AbortController();
    setSection((s) => ({ status: "loading", data: s.data, error: null }));
    fetchSection(path, line, model, stat ?? "Median", controller.signal, classId).then(
      (data) => {
        if (!controller.signal.aborted) setSection({ status: "ok", data, error: null });
      },
      (error: unknown) => {
        if (!isAbort(error) && !controller.signal.aborted) setSection({ status: "error", data: null, error: exploreText(error) });
      },
    );
    return () => controller.abort();
  }, [path, summaryData, hasModels, line, model, stat, classId]);

  const focus = selection.focus;
  const soundingModel = model ?? 1;
  const exploring = summaryData !== null && summaryData.has_geometry;

  useEffect(() => {
    if (path === null || !exploring || focus === null) {
      setSounding(IDLE);
      return;
    }
    const controller = new AbortController();
    setSounding((s) => ({ status: "loading", data: s.data, error: null }));
    const timer = setTimeout(() => {
      fetchSounding(path, { index: focus, nr: SOUNDING_REALIZATIONS, model: soundingModel }, controller.signal).then(
        (data) => {
          if (!controller.signal.aborted) setSounding({ status: "ok", data, error: null });
        },
        (error: unknown) => {
          if (!isAbort(error) && !controller.signal.aborted) {
            setSounding((s) => ({ status: "error", data: s.data, error: exploreText(error, "sounding") }));
          }
        },
      );
    }, SOUNDING_DELAY_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [path, exploring, focus, soundingModel]);

  const available =
    summaryData !== null && summaryData.has_geometry && (summaryData.models.length > 0 || summaryData.scalars.length > 0);

  return {
    summary,
    colour,
    setColour: (patch) => setColourState((c) => (c === null ? c : { ...c, ...patch })),
    map,
    section,
    sounding,
    line,
    focus,
    available,
  };
}
