// The one place that owns the open project, its scanned HDF5 files and the selected file
// (AGENT.md rule 6: no view keeps a private selection). Every request is guarded by a generation
// counter, so a late answer for a project or file the user already left is dropped, and nothing
// is set after unmount (R66).
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../api/client";
import type { components } from "../api/generated/schema";
import { statusMessage, type RequestKind } from "./errors";
import { isSafeRelative } from "./format";
import { addRecent } from "./recent";

export type ProjectSummary = components["schemas"]["ProjectSummary"];
export type H5FileList = components["schemas"]["H5FileList"];
export type H5Inspection = components["schemas"]["H5Inspection"];

export type Status = "idle" | "loading" | "ok" | "error";

interface State {
  project: ProjectSummary | null;
  projectStatus: Status;
  projectError: string | null;
  openStatus: Status;
  openError: string | null;
  scan: H5FileList | null;
  scanStatus: Status;
  scanError: string | null;
  selectedFile: string | null;
  /** The figure selectors of the selected file (part of the one selection); `null` means the default. */
  model: number | null;
  dataKey: string | null;
  /** DATA figure: the 0-based sounding the window of soundings is centred on. */
  sounding: number | null;
  inspection: H5Inspection | null;
  inspectionStatus: Status;
  inspectionError: string | null;
}

const BELOW_PROJECT = {
  scan: null,
  scanStatus: "idle",
  scanError: null,
  selectedFile: null,
  model: null,
  dataKey: null,
  sounding: null,
  inspection: null,
  inspectionStatus: "idle",
  inspectionError: null,
} as const satisfies Partial<State>;

const INITIAL: State = {
  project: null,
  projectStatus: "loading",
  projectError: null,
  openStatus: "idle",
  openError: null,
  ...BELOW_PROJECT,
};

type Outcome<T> = { ok: true; data: T } | { ok: false; status: number | null };

async function call<T>(run: () => Promise<{ data?: T; response: Response }>): Promise<Outcome<T>> {
  try {
    const { data, response } = await run();
    if (response.ok && data !== undefined) return { ok: true, data };
    return { ok: false, status: response.ok ? null : response.status };
  } catch {
    // The exception text is never shown or logged: only "no answer".
    return { ok: false, status: null };
  }
}

export interface ProjectApi extends State {
  openProject: (path: string) => Promise<void>;
  closeProject: () => Promise<void>;
  rescan: () => void;
  selectFile: (relativePath: string | null) => void;
  /** PRIOR figure: the 1-based model index (`/M{index}`), 1..99. */
  setModel: (index: number | null) => void;
  /** DATA figure: the data group, `D1`, `D2`, ... */
  setDataKey: (key: string | null) => void;
  /** DATA figure: a whole number 0..10_000_000 (the range check against the file's N is the form's job). */
  setSounding: (index: number | null) => void;
}

const DATA_KEY = /^D[0-9]{1,3}$/;

export function useProject(): ProjectApi {
  const [state, setState] = useState<State>(INITIAL);
  const alive = useRef(false);
  // project: initial summary, adoption of a project, close. open: the newest open request.
  const generation = useRef({ project: 0, open: 0, scan: 0, inspection: 0 });

  const isCurrent = useCallback(
    (kind: keyof typeof generation.current, id: number) => alive.current && generation.current[kind] === id,
    [],
  );

  const loadScan = useCallback(() => {
    generation.current.scan += 1;
    const id = generation.current.scan;
    setState((s) => ({ ...s, scanStatus: "loading", scanError: null }));
    void call<H5FileList>(() => api.GET("/api/project/h5-files")).then((outcome) => {
      if (!isCurrent("scan", id)) return;
      setState((s) =>
        outcome.ok
          ? { ...s, scan: outcome.data, scanStatus: "ok", scanError: null }
          : { ...s, scan: null, scanStatus: "error", scanError: statusMessage("scan", outcome.status) },
      );
    });
  }, [isCurrent]);

  /** Make `summary` the open project: everything below it starts over, late answers are dropped. */
  const adopt = useCallback(
    (summary: ProjectSummary) => {
      generation.current.project += 1;
      generation.current.scan += 1;
      generation.current.inspection += 1;
      setState((s) => ({
        ...s,
        ...BELOW_PROJECT,
        project: summary,
        projectStatus: "ok",
        projectError: null,
        openStatus: "ok",
        openError: null,
      }));
      loadScan();
    },
    [loadScan],
  );

  useEffect(() => {
    alive.current = true;
    generation.current.project += 1;
    const id = generation.current.project;
    setState((s) => (s.projectStatus === "loading" ? s : { ...s, projectStatus: "loading", projectError: null }));
    void call<ProjectSummary>(() => api.GET("/api/project")).then((outcome) => {
      if (!isCurrent("project", id)) return;
      if (outcome.ok) {
        adopt(outcome.data);
      } else if (outcome.status === 404) {
        setState((s) => ({ ...s, project: null, projectStatus: "idle", projectError: null }));
      } else {
        const kind: RequestKind = "project";
        setState((s) => ({ ...s, projectStatus: "error", projectError: statusMessage(kind, outcome.status) }));
      }
    });
    const gen = generation.current;
    return () => {
      alive.current = false;
      gen.project += 1;
      gen.open += 1;
      gen.scan += 1;
      gen.inspection += 1;
    };
  }, [adopt, isCurrent]);

  const openProject = useCallback(
    async (path: string) => {
      generation.current.open += 1;
      const id = generation.current.open;
      setState((s) => ({ ...s, openStatus: "loading", openError: null }));
      const outcome = await call<ProjectSummary>(() => api.POST("/api/project/open", { body: { path } }));
      if (!isCurrent("open", id)) return;
      if (outcome.ok) {
        addRecent(path); // only a successful open is remembered
        adopt(outcome.data);
      } else {
        setState((s) => ({ ...s, openStatus: "error", openError: statusMessage("open", outcome.status) }));
      }
    },
    [adopt, isCurrent],
  );

  const closeProject = useCallback(async () => {
    const gen = generation.current;
    gen.project += 1;
    gen.open += 1;
    gen.scan += 1;
    gen.inspection += 1;
    const id = gen.project;
    setState({ ...INITIAL, projectStatus: "idle" });
    const outcome = await call<components["schemas"]["CloseResponse"]>(() =>
      // The backend refuses a mutating request without a JSON content type (415), even with no body.
      api.POST("/api/project/close", { headers: { "Content-Type": "application/json" } }),
    );
    if (!isCurrent("project", id) || outcome.ok) return;
    setState((s) => ({ ...s, projectError: statusMessage("close", outcome.status) }));
  }, [isCurrent]);

  const selectFile = useCallback(
    (relativePath: string | null) => {
      if (relativePath !== null && (relativePath === "" || !isSafeRelative(relativePath))) return;
      generation.current.inspection += 1;
      const id = generation.current.inspection;
      if (relativePath === null) {
        setState((s) => ({
          ...s,
          selectedFile: null,
          model: null,
          dataKey: null,
          sounding: null,
          inspection: null,
          inspectionStatus: "idle",
          inspectionError: null,
        }));
        return;
      }
      setState((s) => ({
        ...s,
        selectedFile: relativePath,
        model: null,
        dataKey: null,
        sounding: null,
        inspection: null,
        inspectionStatus: "loading",
        inspectionError: null,
      }));
      void call<H5Inspection>(() => api.GET("/api/project/h5", { params: { query: { path: relativePath } } })).then(
        (outcome) => {
          if (!isCurrent("inspection", id)) return;
          setState((s) =>
            outcome.ok
              ? { ...s, inspection: outcome.data, inspectionStatus: "ok", inspectionError: null }
              : {
                  ...s,
                  inspection: null,
                  inspectionStatus: "error",
                  inspectionError: statusMessage("h5", outcome.status),
                },
          );
        },
      );
    },
    [isCurrent],
  );

  const setModel = useCallback((index: number | null) => {
    if (index !== null && !(Number.isInteger(index) && index >= 1 && index <= 99)) return;
    setState((s) => ({ ...s, model: index }));
  }, []);

  const setDataKey = useCallback((key: string | null) => {
    if (key !== null && !DATA_KEY.test(key)) return;
    // N can differ per data group, so a chosen sounding does not carry over to another group.
    setState((s) => ({ ...s, dataKey: key, sounding: null }));
  }, []);

  const setSounding = useCallback((index: number | null) => {
    if (index !== null && !(Number.isInteger(index) && index >= 0 && index <= 10_000_000)) return;
    setState((s) => ({ ...s, sounding: index }));
  }, []);

  return { ...state, openProject, closeProject, rescan: loadScan, selectFile, setModel, setDataKey, setSounding };
}
