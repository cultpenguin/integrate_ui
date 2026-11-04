// The data side of the Explore panel: summary, the colour choice, the map and the section of the
// selected line, or of the drawn profile when the selection holds one (docs/design/explore-profile.md §1: the store alone
// says what the section shows). The selection (line, focus, profile) lives only in the viz store (one selection model);
// this hook reads it and resets it when the file changes or closes. Every request carries an AbortSignal,
// so an answer for a file, colour or line the user already left is never applied.
import { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrayError,
  clear,
  fetchMap,
  fetchProfile,
  fetchSection,
  fetchSounding,
  fetchSummary,
  getSelection,
  isAbort,
  setLine,
  useSelection,
  type ExploreSummary,
  type MapArray,
  type Profile,
  type ProfileArray,
  type ProfileRequest,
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

/** A drag of the depth slider moves the label at once but asks for the map only when it pauses. */
const LAYER_DEBOUNCE_MS = 120;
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
  /** The POST file explored (relative to the project root), or null. */
  path: string | null;
  summary: Loaded<ExploreSummary>;
  colour: Colour | null;
  setColour: (patch: Partial<Colour>) => void;
  /** Ask for the map of the layer now (the slider was released or a key step ended). */
  commitLayer: () => void;
  map: Loaded<MapArray>;
  section: Loaded<SectionArray>;
  /** The section along the drawn profile (fetched only while the selection holds a profile). */
  profileSection: Loaded<ProfileArray>;
  /**
   * The corridor soundings to outline on the map: `profileSection.data` only while it belongs to the selection's current
   * profile version (a redrawn or re-buffered profile shows no stale outline while it loads), else null.
   */
  profilePoints: ProfileArray | null;
  /** The drawn profile of the selection, or null: when set, the section shows `profileSection`, else `section`. */
  profile: Profile | null;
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

/** The body of `POST explore/profile` for the selection's profile and the colour choice. */
export function profileRequest(path: string, profile: Profile, model: number, stat: string, classId?: number): ProfileRequest {
  return {
    path,
    model,
    stat,
    ...(classId === undefined ? {} : { class_id: classId }),
    polyline: profile.polyline.map(([x, y]) => [x, y] as [number, number]),
    buffer: profile.buffer,
  };
}

export const PROFILE_INVALID = "The profile is not valid: it needs 2 to 200 points and a buffer above 0 m.";

/** A refused profile (422: vertex count, coordinates or buffer) gets its own constant text; the rest as any explore request. */
export function profileText(error: unknown): string {
  if (error instanceof ArrayError && error.kind === "status" && error.status === 422) return PROFILE_INVALID;
  return exploreText(error);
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
  // The layer the map is requested for: follows `colour.layer` after a short pause (or at once on release).
  const [committedLayer, setCommittedLayer] = useState<number | null>(null);
  const colourRef = useRef<Colour | null>(null);
  colourRef.current = colour;
  const commitTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clearCommitTimer = useCallback(() => {
    if (commitTimer.current !== null) clearTimeout(commitTimer.current);
    commitTimer.current = null;
  }, []);
  useEffect(() => clearCommitTimer, [clearCommitTimer]);
  const [map, setMap] = useState<Loaded<MapArray>>(IDLE);
  const mapStatusRef = useRef<Status>("idle");
  mapStatusRef.current = map.status;
  const [section, setSection] = useState<Loaded<SectionArray>>(IDLE);
  const [profileSection, setProfileSection] = useState<Loaded<ProfileArray>>(IDLE);
  // The `version` of the selection's profile that `profileSection.data` was fetched for (null: none).
  const [profileSectionVersion, setProfileSectionVersion] = useState<number | null>(null);
  // JSON of (file, line, model, stat, class) of the line section held in `section.data` (null: none).
  const sectionKey = useRef<string | null>(null);
  const [sounding, setSounding] = useState<Loaded<SoundingData>>(IDLE);

  useEffect(() => {
    setColourState(null);
    setCommittedLayer(null);
    setMap(IDLE);
    sectionKey.current = null;
    setSection(IDLE);
    setProfileSection(IDLE);
    setProfileSectionVersion(null);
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
        const initial = initialColour(data);
        setColourState(initial);
        setCommittedLayer(initial?.layer ?? null);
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

  const layer = committedLayer ?? colour?.layer ?? 0;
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
    return () => controller.abort();
  }, [path, summaryData, mode, model, stat, classId, scalar, layer]);

  const line = selection.line;
  const profile = selection.profile ?? null;
  const profileActive = profile !== null;
  const hasModels = (summaryData?.models.length ?? 0) > 0;

  useEffect(() => {
    // While a profile is drawn the section ignores `line` (a click on a dot still moves it): nothing to fetch, and the
    // last line section stays for when the profile is cleared. A line request cut off by the profile is not left
    // "loading": the section goes back to what it holds.
    if (profileActive) {
      setSection((s) => (s.status === "loading" ? { status: s.data === null ? "idle" : "ok", data: s.data, error: null } : s));
      return;
    }
    if (path === null || summaryData === null || !hasModels || line === null || model === undefined) {
      sectionKey.current = null;
      setSection(IDLE);
      return;
    }
    // The line section on screen is kept by (file, line, model, statistic, class): clearing a profile over an
    // unchanged choice shows it again without a request.
    const key = JSON.stringify([path, line, model, stat ?? "Median", classId ?? null]);
    if (key === sectionKey.current) return;
    const controller = new AbortController();
    setSection((s) => ({ status: "loading", data: s.data, error: null }));
    fetchSection(path, line, model, stat ?? "Median", controller.signal, classId).then(
      (data) => {
        if (controller.signal.aborted) return;
        sectionKey.current = key;
        setSection({ status: "ok", data, error: null });
      },
      (error: unknown) => {
        if (!isAbort(error) && !controller.signal.aborted) {
          sectionKey.current = null;
          setSection({ status: "error", data: null, error: exploreText(error) });
        }
      },
    );
    return () => controller.abort();
  }, [path, summaryData, hasModels, line, model, stat, classId, profileActive]);

  useEffect(() => {
    if (path === null || summaryData === null || !hasModels || profile === null || model === undefined) {
      setProfileSection(IDLE);
      setProfileSectionVersion(null);
      return;
    }
    const controller = new AbortController();
    // The previous profile stays on screen until the new one arrives (no flicker).
    setProfileSection((s) => ({ status: "loading", data: s.data, error: null }));
    fetchProfile(profileRequest(path, profile, model, stat ?? "Median", classId), controller.signal).then(
      (data) => {
        if (controller.signal.aborted) return;
        setProfileSection({ status: "ok", data, error: null });
        setProfileSectionVersion(profile.version);
      },
      (error: unknown) => {
        if (!isAbort(error) && !controller.signal.aborted) {
          setProfileSection({ status: "error", data: null, error: profileText(error) });
          setProfileSectionVersion(null);
        }
      },
    );
    return () => controller.abort();
  }, [path, summaryData, hasModels, profile, model, stat, classId]);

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
    path,
    summary,
    colour,
    setColour: (patch) => {
      setColourState((c) => (c === null ? c : { ...c, ...patch }));
      if (patch.layer === undefined) return;
      const layerValue = patch.layer;
      clearCommitTimer();
      if (Object.keys(patch).length === 1) {
        commitTimer.current = setTimeout(() => setCommittedLayer(layerValue), LAYER_DEBOUNCE_MS);
      } else {
        setCommittedLayer(layerValue); // a change of model also changes the layer range: no waiting
      }
    },
    commitLayer: () => {
      // Released or a key step ended: ask now, unless a request is already out (then the pending pause does it).
      if (mapStatusRef.current === "loading" && commitTimer.current !== null) return;
      clearCommitTimer();
      const c = colourRef.current;
      if (c !== null) setCommittedLayer(c.layer);
    },
    map,
    section,
    profileSection,
    profilePoints: profile !== null && profileSectionVersion === profile.version ? profileSection.data : null,
    profile,
    sounding,
    line,
    focus,
    available,
  };
}
