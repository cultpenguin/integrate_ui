// The one place that owns the open project, the folder being browsed and the selected file
// (AGENT.md rule 6: no view keeps a private selection). Every request is guarded by a generation
// counter, so a late answer for a project, folder or file the user already left is dropped, and
// nothing is set after unmount (R66).
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../api/client";
import type { components } from "../api/generated/schema";
import { statusMessage, type RequestKind } from "./errors";
import { isSafeRelative } from "./format";

export type ProjectSummary = components["schemas"]["ProjectSummary"];
export type DirListing = components["schemas"]["DirListing"];
export type H5Inspection = components["schemas"]["H5Inspection"];

export type Status = "idle" | "loading" | "ok" | "error";

interface State {
  project: ProjectSummary | null;
  projectStatus: Status;
  projectError: string | null;
  openStatus: Status;
  openError: string | null;
  dir: string;
  listing: DirListing | null;
  listingStatus: Status;
  listingError: string | null;
  selectedFile: string | null;
  inspection: H5Inspection | null;
  inspectionStatus: Status;
  inspectionError: string | null;
}

const BELOW_PROJECT: Pick<
  State,
  | "dir"
  | "listing"
  | "listingStatus"
  | "listingError"
  | "selectedFile"
  | "inspection"
  | "inspectionStatus"
  | "inspectionError"
> = {
  dir: "",
  listing: null,
  listingStatus: "idle",
  listingError: null,
  selectedFile: null,
  inspection: null,
  inspectionStatus: "idle",
  inspectionError: null,
};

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

/** The text to show, or `null` for a 401 (the app shell already asks for the printed link). */
function failureText(kind: RequestKind, status: number | null): string | null {
  return status === 401 ? null : statusMessage(kind, status);
}

export interface ProjectApi extends State {
  openProject: (path: string, create: boolean, name: string) => Promise<void>;
  closeProject: () => Promise<void>;
  openDir: (relative: string) => void;
  selectFile: (relativePath: string | null) => void;
}

export function useProject(): ProjectApi {
  const [state, setState] = useState<State>(INITIAL);
  const alive = useRef(false);
  // project: initial summary, adoption of a project, close. open: the newest open request.
  const generation = useRef({ project: 0, open: 0, listing: 0, inspection: 0 });

  const isCurrent = useCallback(
    (kind: keyof typeof generation.current, id: number) => alive.current && generation.current[kind] === id,
    [],
  );

  const loadListing = useCallback(
    (dir: string) => {
      generation.current.listing += 1;
      const id = generation.current.listing;
      setState((s) => ({ ...s, dir, listing: null, listingStatus: "loading", listingError: null }));
      void call<DirListing>(() =>
        api.GET("/api/project/files", { params: { query: dir === "" ? {} : { dir } } }),
      ).then((outcome) => {
        if (!isCurrent("listing", id)) return;
        setState((s) =>
          outcome.ok
            ? { ...s, listing: outcome.data, listingStatus: "ok", listingError: null }
            : { ...s, listing: null, listingStatus: "error", listingError: failureText("files", outcome.status) },
        );
      });
    },
    [isCurrent],
  );

  /** Make `summary` the open project: everything below it starts over, late answers are dropped. */
  const adopt = useCallback(
    (summary: ProjectSummary) => {
      generation.current.project += 1;
      generation.current.listing += 1;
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
      loadListing("");
    },
    [loadListing],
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
        setState((s) => ({
          ...s,
          projectStatus: "error",
          projectError: failureText("project", outcome.status),
        }));
      }
    });
    const gen = generation.current;
    return () => {
      alive.current = false;
      gen.project += 1;
      gen.open += 1;
      gen.listing += 1;
      gen.inspection += 1;
    };
  }, [adopt, isCurrent]);

  const openProject = useCallback(
    async (path: string, create: boolean, name: string) => {
      generation.current.open += 1;
      const id = generation.current.open;
      setState((s) => ({ ...s, openStatus: "loading", openError: null }));
      const trimmed = name.trim();
      const outcome = await call<ProjectSummary>(() =>
        api.POST("/api/project/open", {
          body: { path, create, ...(trimmed === "" ? {} : { name: trimmed }) },
        }),
      );
      if (!isCurrent("open", id)) return;
      if (outcome.ok) {
        adopt(outcome.data);
      } else {
        setState((s) => ({ ...s, openStatus: "error", openError: failureText("open", outcome.status) }));
      }
    },
    [adopt, isCurrent],
  );

  const closeProject = useCallback(async () => {
    const gen = generation.current;
    gen.project += 1;
    gen.open += 1;
    gen.listing += 1;
    gen.inspection += 1;
    const id = gen.project;
    setState({ ...INITIAL, projectStatus: "idle" });
    const outcome = await call<components["schemas"]["CloseResponse"]>(() =>
      // The backend refuses a mutating request without a JSON content type (415), even with no body.
      api.POST("/api/project/close", { headers: { "Content-Type": "application/json" } }),
    );
    if (!isCurrent("project", id) || outcome.ok) return;
    setState((s) => ({ ...s, projectError: failureText("close", outcome.status) }));
  }, [isCurrent]);

  const openDir = useCallback(
    (relative: string) => {
      if (!isSafeRelative(relative)) return;
      loadListing(relative);
    },
    [loadListing],
  );

  const selectFile = useCallback(
    (relativePath: string | null) => {
      if (relativePath !== null && (relativePath === "" || !isSafeRelative(relativePath))) return;
      generation.current.inspection += 1;
      const id = generation.current.inspection;
      if (relativePath === null) {
        setState((s) => ({
          ...s,
          selectedFile: null,
          inspection: null,
          inspectionStatus: "idle",
          inspectionError: null,
        }));
        return;
      }
      setState((s) => ({
        ...s,
        selectedFile: relativePath,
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
                  inspectionError: failureText("h5", outcome.status),
                },
          );
        },
      );
    },
    [isCurrent],
  );

  return { ...state, openProject, closeProject, openDir, selectFile };
}
